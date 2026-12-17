"""Standalone Contract v1 validation utilities for UI-Audit (A / B / C).

Intentionally free of FastAPI, web, or ML runtime imports so Agent B and
standalone verification scripts can import it directly.
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

CONTRACTS_DIR = Path(__file__).resolve().parent

CONTRACT_VERSION = "1.0"
DEFECT_TYPES: tuple[str, ...] = (
    "text_overlap",
    "text_clipping",
    "low_contrast",
    "image_distortion",
    "element_misalignment",
)
DEFECT_TYPE_SET = frozenset(DEFECT_TYPES)
ALLOWED_RULES = frozenset({"none", "left_group"})
ALLOWED_PLATFORMS = frozenset({"web", "app"})
ALLOWED_ENGINES = frozenset({"base", "qlora", "mock"})

REQUIRED_DEFECT_KEYS = ("type", "bbox", "explanation", "repair_advice", "css_hint")
REQUIRED_DEFECT_KEY_SET = frozenset(REQUIRED_DEFECT_KEYS)
REQUIRED_ROW_KEYS = ("id", "family", "image", "width", "height", "rule", "target")
REQUIRED_ROW_KEY_SET = frozenset(REQUIRED_ROW_KEYS)
REQUIRED_RESPONSE_KEYS = (
    "version",
    "width",
    "height",
    "platform",
    "rule",
    "engine",
    "elapsed_ms",
    "result",
)
REQUIRED_RESPONSE_KEY_SET = frozenset(REQUIRED_RESPONSE_KEYS)
REQUIRED_DEMO_KEYS = ("id", "title", "image", "rule", "normal", "fixed", "reference_css")
REQUIRED_DEMO_KEY_SET = frozenset(REQUIRED_DEMO_KEYS)

_FORBIDDEN_CONTRAST_RATIO_RE = re.compile(r"\b\d+(?:\.\d+)?\s*[:∶]\s*1\b")
_FORBIDDEN_VERIFIED_RE = re.compile(r"已验证修复|已修复验证|修复成功")
_FORBIDDEN_SELECTOR_IN_HINT_RE = re.compile(r"(?:^|\s)[.#][a-zA-Z_-]|[{}\n\r]")
_CSS_DECL_RE = re.compile(r"^[a-z-]+\s*:\s*[^:;{}]+$", re.IGNORECASE)
_ID_TOKEN_RE = re.compile(r"^[a-zA-Z0-9_-]+$")
_IMAGE_REL_RE = re.compile(r"^images/[a-zA-Z0-9_.-]+\.png$")

_LEAKY_FILENAME_TOKENS = (
    "overlap",
    "clip",
    "contrast",
    "distort",
    "misalign",
    "align",
    "defect",
    "bug",
    "normal",
    "clean",
    "dual",
    "single",
)


class ContractValidationError(ValueError):
    """Raised when a payload fails UI-Audit Contract v1 validation."""

    def __init__(self, errors: list[str]) -> None:
        self.errors = list(errors)
        super().__init__("; ".join(self.errors))


def is_strict_int(value: Any) -> bool:
    """Return True only for exact Python int (excluding bool and float)."""
    return type(value) is int


def _no_duplicate_keys_hook(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    obj: dict[str, Any] = {}
    for key, val in pairs:
        if key in obj:
            raise ValueError(f"Duplicate JSON key: {key!r}")
        obj[key] = val
    return obj


def parse_strict_json(raw_text: str) -> Any:
    """Parse stripped JSON strictly, rejecting fences, trailing tokens, and duplicate keys."""
    if not isinstance(raw_text, str):
        raise ContractValidationError(["raw_text must be a string"])
    stripped = raw_text.strip()
    if not stripped:
        raise ContractValidationError(["empty JSON output"])
    if "```" in stripped:
        raise ContractValidationError(["markdown code fences are not allowed"])
    if not stripped.startswith("{"):
        raise ContractValidationError(["JSON output must start with '{'"])
    try:
        parsed = json.loads(stripped, object_pairs_hook=_no_duplicate_keys_hook)
    except ValueError as exc:
        raise ContractValidationError([f"invalid JSON: {exc}"]) from exc
    if not isinstance(parsed, dict):
        raise ContractValidationError(["top-level JSON value must be an object"])
    return parsed


def compare_defect_key(defect: dict[str, Any]) -> tuple[int, int, str, int, int]:
    """Return the canonical sort key (y1, x1, type, y2, x2) for a defect dict."""
    bbox = defect["bbox"]
    return (bbox[1], bbox[0], defect["type"], bbox[3], bbox[2])


def sort_defects(defects: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Return a new list of defects sorted by (y1, x1, type, y2, x2)."""
    return sorted((dict(item) for item in defects), key=compare_defect_key)


def validate_bbox(bbox: Any, width: int, height: int) -> list[str]:
    """Validate [x1, y1, x2, y2] as strict integers inside [0, width] x [0, height]."""
    if not isinstance(bbox, list) or len(bbox) != 4:
        return ["bbox must be an array of 4 integers"]
    if not all(is_strict_int(v) for v in bbox):
        return ["bbox elements must be strict integers (no floats or booleans)"]
    x1, y1, x2, y2 = bbox
    errors: list[str] = []
    if x1 < 0 or y1 < 0:
        errors.append(f"bbox has negative coordinate: {bbox}")
    if x1 >= x2 or y1 >= y2:
        errors.append(f"bbox has non-positive width/height: {bbox}")
    if x2 > width or y2 > height:
        errors.append(f"bbox {bbox} exceeds image dimensions {width}x{height}")
    return errors


def validate_css_hint(css_hint: Any) -> list[str]:
    """Validate css_hint as null or selector-less single-line CSS declarations."""
    if css_hint is None:
        return []
    if not isinstance(css_hint, str):
        return ["css_hint must be a string or null"]
    trimmed = css_hint.strip()
    if not trimmed:
        return ["css_hint must be a non-empty string or null"]
    if _FORBIDDEN_SELECTOR_IN_HINT_RE.test(trimmed) if hasattr(_FORBIDDEN_SELECTOR_IN_HINT_RE, "test") else _FORBIDDEN_SELECTOR_IN_HINT_RE.search(trimmed):
        return [f"css_hint must be selector-less single-line declarations, got: {trimmed}"]
    decls = [d.strip() for d in trimmed.split(";") if d.strip()]
    if not decls:
        return ["css_hint contains no valid CSS declarations"]
    for decl in decls:
        if not _CSS_DECL_RE.match(decl):
            return [f"invalid CSS declaration in css_hint: {decl!r}"]
    return []


def validate_result(
    result: Any,
    *,
    width: int,
    height: int,
    rule: str,
    require_sorted: bool = False,
) -> dict[str, Any]:
    """Validate a Contract v1 result/target dictionary and return it if valid."""
    errors: list[str] = []
    if not is_strict_int(width) or width <= 0 or not is_strict_int(height) or height <= 0:
        raise ContractValidationError([f"invalid image dimensions {width!r}x{height!r}"])
    if rule not in ALLOWED_RULES:
        raise ContractValidationError([f"invalid rule: {rule!r}"])
    if not isinstance(result, dict):
        raise ContractValidationError(["result must be a JSON object"])

    top_keys = set(result.keys())
    if top_keys != {"defects"}:
        errors.append(f"result must have only top-level key 'defects', got {sorted(top_keys)}")
    defects = result.get("defects")
    if not isinstance(defects, list):
        errors.append("defects must be an array")
        raise ContractValidationError(errors)

    for idx, defect in enumerate(defects):
        prefix = f"defects[{idx}]"
        if not isinstance(defect, dict):
            errors.append(f"{prefix} must be an object")
            continue
        keys = set(defect.keys())
        if keys != REQUIRED_DEFECT_KEY_SET:
            errors.append(
                f"{prefix} keys must be exactly {list(REQUIRED_DEFECT_KEYS)}, got {sorted(keys)}"
            )
        dtype = defect.get("type")
        if dtype not in DEFECT_TYPE_SET:
            errors.append(f"{prefix}.type invalid: {dtype!r}")
        if dtype == "element_misalignment" and rule != "left_group":
            errors.append(
                f"{prefix}.type is element_misalignment but rule is {rule!r} (requires 'left_group')"
            )
        for err in validate_bbox(defect.get("bbox"), width, height):
            errors.append(f"{prefix}.{err}")

        explanation = defect.get("explanation")
        if not isinstance(explanation, str) or len(explanation.strip()) < 4:
            errors.append(f"{prefix}.explanation must be a non-empty short Chinese sentence")
        else:
            if _FORBIDDEN_CONTRAST_RATIO_RE.search(explanation):
                errors.append(
                    f"{prefix}.explanation must not fabricate or cite exact contrast ratios"
                )
            if _FORBIDDEN_VERIFIED_RE.search(explanation):
                errors.append(f"{prefix}.explanation must not claim verified fix")

        advice = defect.get("repair_advice")
        if not isinstance(advice, str) or len(advice.strip()) < 4:
            errors.append(f"{prefix}.repair_advice must be a non-empty short Chinese sentence")
        else:
            if _FORBIDDEN_CONTRAST_RATIO_RE.search(advice):
                errors.append(
                    f"{prefix}.repair_advice must not fabricate or cite exact contrast ratios"
                )
            if _FORBIDDEN_VERIFIED_RE.search(advice):
                errors.append(f"{prefix}.repair_advice must not claim verified fix")

        for err in validate_css_hint(defect.get("css_hint")):
            errors.append(f"{prefix}.{err}")

    if require_sorted and not errors:
        for idx in range(1, len(defects)):
            if compare_defect_key(defects[idx - 1]) > compare_defect_key(defects[idx]):
                errors.append(f"defects not sorted by (y1, x1, type) at index {idx}")

    if errors:
        raise ContractValidationError(errors)
    return result


def filename_leaks_defect_type(image_rel_path: str) -> bool:
    """Return True if an image filename exposes defect category or label polarity."""
    lower = str(image_rel_path or "").lower()
    return any(tok in lower for tok in _LEAKY_FILENAME_TOKENS)


def validate_jsonl_row(row: Any) -> dict[str, Any]:
    """Validate a single dataset JSONL row against Contract v1."""
    if not isinstance(row, dict):
        raise ContractValidationError(["row must be a JSON object"])
    errors: list[str] = []
    keys = set(row.keys())
    if keys != REQUIRED_ROW_KEY_SET:
        errors.append(
            f"row keys must be exactly {list(REQUIRED_ROW_KEYS)}, got {sorted(keys)}"
        )
    row_id = row.get("id")
    if not isinstance(row_id, str) or not _ID_TOKEN_RE.match(row_id):
        errors.append(f"invalid id: {row_id!r}")
    family = row.get("family")
    if not isinstance(family, str) or not _ID_TOKEN_RE.match(family):
        errors.append(f"invalid family: {family!r}")
    image = row.get("image")
    if not isinstance(image, str) or not _IMAGE_REL_RE.match(image):
        errors.append(f"image path must be relative 'images/<name>.png', got: {image!r}")
    elif filename_leaks_defect_type(image):
        errors.append(f"image filename must not expose defect category: {image!r}")

    width = row.get("width")
    height = row.get("height")
    rule = row.get("rule")
    if not is_strict_int(width) or width <= 0:
        errors.append(f"invalid width: {width!r}")
    if not is_strict_int(height) or height <= 0:
        errors.append(f"invalid height: {height!r}")
    if rule not in ALLOWED_RULES:
        errors.append(f"invalid rule: {rule!r}")

    if not errors:
        validate_result(
            row.get("target"),
            width=width,
            height=height,
            rule=rule,
            require_sorted=True,
        )
    else:
        raise ContractValidationError(errors)
    return row


def validate_response(response: Any) -> dict[str, Any]:
    """Validate a full HTTP /api/v1/audit response envelope against Contract v1."""
    if not isinstance(response, dict):
        raise ContractValidationError(["response must be a JSON object"])
    errors: list[str] = []
    keys = set(response.keys())
    if keys != REQUIRED_RESPONSE_KEY_SET:
        errors.append(
            f"response keys must be exactly {list(REQUIRED_RESPONSE_KEYS)}, got {sorted(keys)}"
        )
    if response.get("version") != CONTRACT_VERSION:
        errors.append(f"version must be {CONTRACT_VERSION!r}, got {response.get('version')!r}")
    width = response.get("width")
    height = response.get("height")
    if not is_strict_int(width) or width <= 0:
        errors.append(f"invalid width: {width!r}")
    if not is_strict_int(height) or height <= 0:
        errors.append(f"invalid height: {height!r}")
    platform = response.get("platform")
    if platform not in ALLOWED_PLATFORMS:
        errors.append(f"invalid platform: {platform!r}")
    rule = response.get("rule")
    if rule not in ALLOWED_RULES:
        errors.append(f"invalid rule: {rule!r}")
    engine = response.get("engine")
    if engine not in ALLOWED_ENGINES:
        errors.append(f"invalid engine: {engine!r}")
    elapsed_ms = response.get("elapsed_ms")
    if not is_strict_int(elapsed_ms) or elapsed_ms < 0:
        errors.append(f"invalid elapsed_ms: {elapsed_ms!r}")

    if errors:
        raise ContractValidationError(errors)

    result = validate_result(
        response.get("result"),
        width=width,
        height=height,
        rule=rule,
        require_sorted=True,
    )
    if platform == "app":
        for idx, defect in enumerate(result["defects"]):
            if defect["css_hint"] is not None:
                raise ContractValidationError(
                    [f"defects[{idx}].css_hint must be null when platform is 'app'"]
                )
    return response


def validate_demo_cases(items: Any) -> list[dict[str, Any]]:
    """Validate demo/cases/index.json array against Contract v1."""
    if not isinstance(items, list):
        raise ContractValidationError(["demo cases index must be a JSON array"])
    errors: list[str] = []
    seen_ids: set[str] = set()
    for idx, item in enumerate(items):
        prefix = f"cases[{idx}]"
        if not isinstance(item, dict):
            errors.append(f"{prefix} must be an object")
            continue
        keys = set(item.keys())
        if keys != REQUIRED_DEMO_KEY_SET:
            errors.append(
                f"{prefix} keys must be {list(REQUIRED_DEMO_KEYS)}, got {sorted(keys)}"
            )
        if item.get("rule") not in ALLOWED_RULES:
            errors.append(f"{prefix}.rule invalid: {item.get('rule')!r}")
        for field in ("id", "title", "image", "normal", "fixed", "reference_css"):
            val = item.get(field)
            if not isinstance(val, str) or not val.strip():
                errors.append(f"{prefix}.{field} must be a non-empty string")
        cid = item.get("id")
        if isinstance(cid, str):
            if cid in seen_ids:
                errors.append(f"duplicate demo case id: {cid!r}")
            seen_ids.add(cid)
    if errors:
        raise ContractValidationError(errors)
    return items


def load_schema(name: str) -> dict[str, Any]:
    """Load a JSON Schema file from contracts/ by filename or stem."""
    filename = name if name.endswith(".json") else f"{name}.schema.json"
    schema_path = CONTRACTS_DIR / filename
    return json.loads(schema_path.read_text(encoding="utf-8"))
