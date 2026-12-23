"""Built-in demo case registry and strict reference replay isolation."""

from __future__ import annotations

import hashlib
import json
import math
from pathlib import Path
from typing import Any

from app.errors import AppError
from contracts.validator import ContractValidationError, validate_demo_cases, validate_result

_ALLOWED_ASSETS = frozenset({"image", "normal", "fixed"})
_METRICS = {
    "text_clipping": ("scrollWidth", "clientWidth", "scrollOverflow"),
    "text_overlap": ("intersectionWidth", "intersectionHeight"),
    "low_contrast": ("wcagContrastRatio", "wcagThreshold"),
    "image_distortion": ("intrinsicRatio", "renderedRatio"),
    "element_misalignment": ("deltaPx",),
}


def read_evidence(image_path: Path, case_id: str) -> dict[str, Any]:
    """Read the sidecar for mock, explicit reference or the guided gallery only."""
    sidecar = image_path.with_name("replay_verification.json")
    if sidecar.is_symlink():
        return {}
    try:
        data = json.loads(sidecar.read_text(encoding="utf-8"))
        if not isinstance(data, dict) or data.get("id") != case_id:
            return {}
        if "inputSha256" in data and hashlib.sha256(image_path.read_bytes()).hexdigest() != data["inputSha256"]:
            return {}
        validate_result(data["referenceTarget"], width=data["width"], height=data["height"], rule=data["rule"])
    except (KeyError, TypeError, OSError, ValueError, ContractValidationError):
        return {}
    return data


def _measurement_summary(data: dict[str, Any]) -> dict[str, Any]:
    """Expose only bounded reference coordinates and the measured numbers the UI uses."""
    raw = data.get("measurements")
    if not isinstance(raw, dict):
        return {}
    summary = {}
    for defect in data["referenceTarget"]["defects"]:
        kind = defect["type"]
        row = raw.get(kind)
        if not isinstance(row, dict) or row.get("bbox") != defect["bbox"] or row.get("detected") is not True:
            continue
        metrics = row.get("metrics")
        keys = _METRICS[kind]
        if isinstance(metrics, dict) and all(
            type(metrics.get(k)) in (int, float) and 0 <= metrics[k] <= 1e8 and math.isfinite(metrics[k])
            for k in keys
        ):
            summary[kind] = {"bbox": defect["bbox"], "metrics": {k: metrics[k] for k in keys}}
    return summary


def _confirmed(kind: str, m: dict[str, float]) -> bool:
    """Recheck measured values against the gallery generator's defect criteria."""
    if kind == "text_clipping":
        return m["scrollWidth"] - m["clientWidth"] == m["scrollOverflow"] >= 2
    if kind == "text_overlap":
        return min(m["intersectionWidth"], m["intersectionHeight"]) > 0
    if kind == "low_contrast":
        return 1 <= m["wcagContrastRatio"] < m["wcagThreshold"]
    if kind == "image_distortion":
        a, b = m["renderedRatio"], m["intrinsicRatio"]
        return min(a, b) > 0 and max(a, b) >= 1.25 * min(a, b)
    return kind == "element_misalignment" and m["deltaPx"] >= 24


class CaseRegistry:
    """Loads registered Agent A demo cases and guards asset access against traversal."""

    def __init__(self, cases_dir: Path | None, replay_dir: Path | None = None) -> None:
        self._cases_dir = cases_dir.resolve() if cases_dir is not None else None
        self._replay_dir = replay_dir.resolve() if replay_dir is not None else None
        self._cases: list[dict[str, Any]] = []
        self._by_id: dict[str, dict[str, Any]] = {}
        self._load()

    def _safe_asset_path(self, rel_path: str) -> Path:
        if self._cases_dir is None:
            raise AppError(404, "CASE_NOT_FOUND", "未配置内置演示样例目录。")
        candidate = (self._cases_dir / rel_path).resolve()
        if not candidate.is_relative_to(self._cases_dir):
            raise AppError(404, "CASE_NOT_FOUND", "演示样例路径无效。")
        if not candidate.is_file():
            raise AppError(404, "CASE_NOT_FOUND", "演示样例图像文件不存在。")
        return candidate

    def _load(self) -> None:
        if self._cases_dir is None:
            return
        index_path = self._cases_dir / "index.json"
        if not index_path.is_file():
            return
        try:
            raw = json.loads(index_path.read_text(encoding="utf-8"))
            items = validate_demo_cases(raw)
        except (OSError, ValueError, ContractValidationError):
            return

        valid_items: list[dict[str, Any]] = []
        for item in items:
            try:
                for field in ("image", "normal", "fixed"):
                    self._safe_asset_path(item[field])
            except AppError:
                continue
            valid_items.append(item)
        self._cases = valid_items
        self._by_id = {item["id"]: item for item in valid_items}

    def list_cases(self) -> list[dict[str, str]]:
        """Return only public case metadata and fault image URLs (no reference CSS or fixed images)."""
        return [
            {
                "id": item["id"],
                "title": item["title"],
                "rule": item["rule"],
                "image_url": f"/api/v1/cases/{item['id']}/assets/image",
            }
            for item in self._cases
        ]

    def get_asset_path(self, case_id: str, asset: str) -> Path:
        """Resolve an asset file strictly registered under case_id."""
        if asset not in _ALLOWED_ASSETS:
            raise AppError(404, "CASE_NOT_FOUND", "请求的样例资源类型不存在。")
        item = self._by_id.get(case_id)
        if item is None:
            raise AppError(404, "CASE_NOT_FOUND", "未找到指定的内置样例。")
        return self._safe_asset_path(item[asset])

    def guided_case(self, case_id: str) -> tuple[bytes, dict[str, Any]]:
        """Bind a demo to its exact screenshot. Never use this for user uploads."""
        path = self.get_asset_path(case_id, "image")
        item = self._by_id[case_id]
        evidence = read_evidence(path, case_id)
        image = path.read_bytes()
        measured = _measurement_summary(evidence)
        defects = evidence.get("referenceTarget", {}).get("defects", [])
        control = item["image"] == item["normal"] == item["fixed"]
        if (
            evidence.get("inputSha256") != hashlib.sha256(image).hexdigest()
            or evidence.get("rule") != item["rule"]
            or evidence.get("recoveryDiffPixels") != 0
            or control != (len(defects) == 0)
            or len(measured) != len(defects)
            or not all(_confirmed(kind, row["metrics"]) for kind, row in measured.items())
        ):
            raise AppError(409, "INVALID_CASE_EVIDENCE", "案例实测数据不完整或与截图不符，请关闭目标引导后重试。")
        return image, {
            "id": case_id, "rule": item["rule"], "width": evidence["width"], "height": evidence["height"],
            "changed_pixels": evidence.get("bugDiffPixels"),
            "targets": list(measured),
            "measurements": [{**d, "metrics": measured[d["type"]]["metrics"]} for d in defects],
        }

    def _lookup_model_replay(
        self,
        case_id: str,
        *,
        engine: str | None,
        rule: str | None,
        image_sha256: str | None,
    ) -> dict[str, Any]:
        default_unverified = {
            "status": "unverified",
            "label": "模型候选离线回放：未验证",
            "detail": "尚未提供与当前模型版本、规则和图像匹配的离线回放记录。",
        }
        if self._replay_dir is None or not engine or not rule:
            return default_unverified
        replay_file = (self._replay_dir / f"{case_id}.json").resolve()
        if not replay_file.is_relative_to(self._replay_dir) or not replay_file.is_file():
            return default_unverified
        try:
            data = json.loads(replay_file.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return default_unverified
        if (
            data.get("engine") != engine
            or data.get("rule") != rule
            or (image_sha256 and data.get("image_sha256") != image_sha256)
        ):
            return default_unverified
        return {
            "status": str(data.get("status", "unverified")),
            "label": str(data.get("label", "模型候选离线回放")),
            "detail": str(data.get("detail", "")),
            "matched_node": data.get("matched_node"),
            "attempted_css": data.get("attempted_css"),
            "failure_reason": data.get("failure_reason"),
        }

    def get_reference(
        self,
        case_id: str,
        *,
        engine: str | None = None,
        rule: str | None = None,
        image_sha256: str | None = None,
    ) -> dict[str, Any]:
        """Return verified Agent A reference repair details only when explicitly expanded."""
        item = self._by_id.get(case_id)
        if item is None:
            raise AppError(404, "CASE_NOT_FOUND", "未找到指定的内置样例。")
        normal = item["image"] == item["normal"] == item["fixed"]
        evidence = read_evidence(self.get_asset_path(case_id, "image"), case_id)
        return {
            "id": item["id"],
            "title": item["title"],
            "rule": item["rule"],
            "fault_url": f"/api/v1/cases/{item['id']}/assets/image",
            "normal_url": f"/api/v1/cases/{item['id']}/assets/normal",
            "fixed_url": f"/api/v1/cases/{item['id']}/assets/fixed",
            "measurements": _measurement_summary(evidence),
            "reference_css": "" if normal else item["reference_css"],
            "verification_badge": "正常对照" if normal else "由数据生成器应用已知补丁后复测",
            "verification_note": (
                "该页面未注入缺陷，三张图为同一原图，供检查误报使用。"
                if normal else "该对比展示数据生成器在有源码受控页面上应用已知补丁后的零像素差复测结果，不代表当前模型预测修复成功。"
            ),
            "model_replay": self._lookup_model_replay(
                case_id,
                engine=engine,
                rule=rule,
                image_sha256=image_sha256,
            ),
        }
