"""Built-in demo case registry and strict reference replay isolation."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from app.errors import AppError
from contracts.validator import ContractValidationError, validate_demo_cases

_ALLOWED_ASSETS = frozenset({"image", "normal", "fixed"})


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
        return {
            "id": item["id"],
            "title": item["title"],
            "rule": item["rule"],
            "fault_url": f"/api/v1/cases/{item['id']}/assets/image",
            "normal_url": f"/api/v1/cases/{item['id']}/assets/normal",
            "fixed_url": f"/api/v1/cases/{item['id']}/assets/fixed",
            "reference_css": item["reference_css"],
            "verification_badge": "由数据生成器应用已知补丁后复测",
            "verification_note": "该对比展示数据生成器在有源码受控页面上应用已知补丁后的零像素差复测结果，不代表当前模型预测修复成功。",
            "model_replay": self._lookup_model_replay(
                case_id,
                engine=engine,
                rule=rule,
                image_sha256=image_sha256,
            ),
        }
