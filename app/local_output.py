"""Display local Qwen predictions without changing strict training or evaluation."""

from __future__ import annotations

import json
import re

from contracts.validator import ContractValidationError, parse_strict_json, validate_css_hint, validate_result
from model.qwen_io import resize_result

_FENCE = re.compile(r"^```(?:json)?\s*", re.IGNORECASE)
# Qwen emits a list of items, {"defects": [...]}, or [{"defects": [...]}].
_ARRAY_START = re.compile(r'(?:(?:\[\s*)?\{\s*"defects"\s*:\s*)?\[\s*')
_HEX_COLOR = re.compile(r":[ \t]+(?=#(?:[a-f0-9]{3,4}|[a-f0-9]{6}|[a-f0-9]{8})[ \t]*(?:;|$))", re.I)


def _complete_prefix(body: str) -> dict:
    """Read only whole JSON objects at the start of a known, length-limited array."""
    match = _ARRAY_START.match(body)
    if not match:
        raise ValueError("unknown array prefix")
    remaining = body[match.end():]
    items = []
    decoder = json.JSONDecoder()
    while remaining.startswith("{"):
        try:
            _, end = decoder.raw_decode(remaining)
        except json.JSONDecodeError:
            break
        # Reuse the contract parser to reject duplicate keys, even in partial output.
        items.append(parse_strict_json(remaining[:end]))
        remaining = remaining[end:].lstrip()
        if not remaining or remaining.startswith("]"):
            break
        if not remaining.startswith(","):
            raise ValueError("missing item separator")
        remaining = remaining[1:].lstrip()
    if not items:
        raise ValueError("no complete items")
    return {"defects": items}


def _unwrap(body: str) -> dict:
    if body.startswith("```"):
        if not body.endswith("```"):
            raise ValueError("unclosed code fence")
        body = _FENCE.sub("", body[:-3]).strip()
    if not body.startswith("["):
        return parse_strict_json(body)
    # Parse the entire array with duplicate-key detection. Only unwrap one result.
    result = parse_strict_json('{"defects":' + body + '}')
    items = result.get("defects")
    if set(result) != {"defects"} or not isinstance(items, list) or not items:
        raise ValueError("unknown result shape")
    if len(items) == 1 and isinstance(items[0], dict) and set(items[0]) == {"defects"}:
        return items[0]
    return result


def recover_local_output(trace: dict, original_size: tuple[int, int], rule: str,
                         *, allow_partial: bool) -> dict | None:
    """Only present validated model items. Never infer boxes or use case labels."""
    raw, size = trace.get("raw_text"), trace.get("processed_size")
    reason = trace.get("failure_reason")
    partial = reason == "truncated"
    if reason not in {"invalid_structure", "truncated"} or (partial and not allow_partial):
        return None
    if not isinstance(raw, str) or trace.get("has_special_tokens") or not size:
        return None
    try:
        body = raw.strip()
        result = _complete_prefix(_FENCE.sub("", body)) if partial else _unwrap(body)
        if not isinstance(result.get("defects"), list):
            return None
        usable = []
        for item in result["defects"]:
            if not isinstance(item, dict) or not isinstance(item.get("type"), str):
                if partial:
                    continue
                return None
            hint = item.get("css_hint")
            if isinstance(hint, str):
                # Keep hex colors distinct from CSS ID selectors in Contract v1.
                hint = _HEX_COLOR.sub(":", hint)
                item["css_hint"] = None if validate_css_hint(hint) else hint
            if partial:
                try:
                    validate_result({"defects": [item]}, width=size[0], height=size[1], rule=rule)
                except ContractValidationError:
                    continue
                usable.append(item)
        if partial:
            if not usable:
                return None
            result = {"defects": usable}
        return resize_result(result, size, original_size, rule)
    except (ValueError, RecursionError):
        return None
