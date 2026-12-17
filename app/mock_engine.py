"""Deterministic mock inference engine strictly for development & UI verification."""

from __future__ import annotations

import hashlib
import time
from pathlib import Path
from typing import Any

from PIL import Image

from contracts.validator import sort_defects

_REPO_ROOT = Path(__file__).resolve().parent.parent
_FIXTURES_DIR = _REPO_ROOT / "contracts" / "fixtures"


def _rgb_digest(image: Image.Image) -> str:
    rgb = image if image.mode == "RGB" else image.convert("RGB")
    header = f"{rgb.width}x{rgb.height}:".encode("ascii")
    return hashlib.sha256(header + rgb.tobytes()).hexdigest()


def _file_rgb_digest(path: Path) -> str | None:
    if not path.is_file():
        return None
    try:
        with Image.open(path) as img:
            return _rgb_digest(img.convert("RGB"))
    except OSError:
        return None


def _clamp_box(x1: int, y1: int, x2: int, y2: int, width: int, height: int) -> list[int]:
    cx1 = max(0, min(x1, width - 2))
    cy1 = max(0, min(y1, height - 2))
    cx2 = max(cx1 + 1, min(x2, width))
    cy2 = max(cy1 + 1, min(y2, height))
    return [cx1, cy1, cx2, cy2]


class MockAuditEngine:
    """Explicitly labeled mock engine matching B's predict(image, rule) contract."""

    def __init__(self, *, delay_ms: int = 0, cases_dir: Path | None = None) -> None:
        self.delay_ms = max(0, int(delay_ms))
        self._hash_map: dict[str, str] = {}

        fixture_keys = {
            "button.png": "fixture:button",
            "normal_clean.png": "fixture:normal_clean",
            "dual_defect.png": "fixture:dual_defect",
            "align_left_group.png": "fixture:align_left_group",
            "edge_box.png": "fixture:edge_box",
            "mobile_tall.png": "fixture:mobile_tall",
        }
        for filename, tag in fixture_keys.items():
            digest = _file_rgb_digest(_FIXTURES_DIR / filename)
            if digest:
                self._hash_map[digest] = tag

        if cases_dir is not None and cases_dir.is_dir():
            for case_id in (
                "case-checkout-mobile",
                "case-notice-desktop-align",
                "case-membership-mobile-overlap",
            ):
                digest = _file_rgb_digest(cases_dir / case_id / "input.png")
                if digest:
                    self._hash_map[digest] = f"case:{case_id}"

    def predict(self, image: Image.Image, rule: str = "none") -> dict[str, Any]:
        """Generate deterministic Contract v1 defects for fixtures, demo inputs, or arbitrary sizes."""
        if self.delay_ms > 0:
            time.sleep(self.delay_ms / 1000.0)

        w, h = image.size
        tag = self._hash_map.get(_rgb_digest(image))

        if tag == "fixture:normal_clean":
            return {"defects": []}

        if tag == "fixture:button":
            defects = [
                {
                    "type": "text_clipping",
                    "bbox": _clamp_box(100, 240, 300, 292, w, h),
                    "explanation": "按钮右侧的文字被截断，可能是可用宽度不足。",
                    "repair_advice": "按内容扩展按钮，检查窄屏换行。",
                    "css_hint": "width: auto; white-space: normal;",
                }
            ]
            return {"defects": sort_defects(defects)}

        if tag == "fixture:dual_defect":
            defects = [
                {
                    "type": "text_clipping",
                    "bbox": _clamp_box(100, 240, 300, 292, w, h),
                    "explanation": "按钮右侧的文字被截断，可能是可用宽度不足。",
                    "repair_advice": "按内容扩展按钮，检查窄屏换行。",
                    "css_hint": "width: auto; white-space: normal;",
                },
                {
                    "type": "low_contrast",
                    "bbox": _clamp_box(100, 350, 490, 382, w, h),
                    "explanation": "优惠说明与背景接近，可能难以辨认。",
                    "repair_advice": "加深文字颜色后核对实际对比度。",
                    "css_hint": None,
                },
            ]
            return {"defects": sort_defects(defects)}

        if tag == "fixture:align_left_group":
            defects = [
                {
                    "type": "text_clipping",
                    "bbox": _clamp_box(80, 180, 260, 224, w, h),
                    "explanation": "操作按钮内文案在右侧被裁剪，部分字符不可见。",
                    "repair_advice": "移除固定宽度或改用自动换行以完整显示按钮文字。",
                    "css_hint": "width: auto; white-space: normal;",
                }
            ]
            if rule == "left_group":
                defects.append(
                    {
                        "type": "element_misalignment",
                        "bbox": _clamp_box(132, 320, 312, 368, w, h),
                        "explanation": "主按钮左边缘明显向右偏移，未与同组标题及正文左对齐。",
                        "repair_advice": "清除按钮左侧外边距或位移，使其与正文同轴对齐。",
                        "css_hint": "margin-left: 0;",
                    }
                )
            return {"defects": sort_defects(defects)}

        if tag == "fixture:edge_box":
            defects = [
                {
                    "type": "text_overlap",
                    "bbox": _clamp_box(0, 0, 120, 48, w, h),
                    "explanation": "左上角贴边标题与副标题存在行间重叠，影响阅读。",
                    "repair_advice": "增加段落垂直间距并检查负外边距设置。",
                    "css_hint": "margin-top: 8px;",
                },
                {
                    "type": "image_distortion",
                    "bbox": _clamp_box(520, 432, 640, 480, w, h),
                    "explanation": "右下角贴边配图被非等比拉伸，图形比例明显失真。",
                    "repair_advice": "保持图片原始纵横比或使用等比裁剪填充。",
                    "css_hint": "object-fit: cover; height: auto;",
                },
            ]
            return {"defects": sort_defects(defects)}

        if tag == "fixture:mobile_tall":
            defects = [
                {
                    "type": "text_clipping",
                    "bbox": _clamp_box(32, 220, 164, 264, w, h),
                    "explanation": "窄屏下按钮容器宽度受限，右侧文字被裁切。",
                    "repair_advice": "改为自适应宽度并允许必要时换行。",
                    "css_hint": "width: auto; white-space: normal;",
                },
                {
                    "type": "low_contrast",
                    "bbox": _clamp_box(32, 310, 340, 346, w, h),
                    "explanation": "提示说明与浅色背景接近，视觉对比偏弱。",
                    "repair_advice": "提高文字前景色深浅反差并复测可读性。",
                    "css_hint": None,
                },
            ]
            return {"defects": sort_defects(defects)}

        if tag == "case:case-checkout-mobile":
            defects = [
                {
                    "type": "text_clipping",
                    "bbox": _clamp_box(27, 405, 124, 442, w, h),
                    "explanation": "【模拟结果】结算按钮文字右侧疑似截断，按钮宽度不足。",
                    "repair_advice": "尝试放宽按钮宽度并允许窄屏换行。",
                    "css_hint": "width: auto; white-space: normal;",
                },
                {
                    "type": "low_contrast",
                    "bbox": _clamp_box(27, 473, 357, 515, w, h),
                    "explanation": "【模拟结果】优惠说明文字与浅色底面接近，可能影响辨认。",
                    "repair_advice": "加深文本颜色并核对界面可读性。",
                    "css_hint": "color: #334155;",
                },
            ]
            return {"defects": sort_defects(defects)}

        if tag == "case:case-notice-desktop-align":
            defects = [
                {
                    "type": "image_distortion",
                    "bbox": _clamp_box(437, 173, 616, 339, w, h),
                    "explanation": "【模拟结果】配图疑似存在非等比拉伸变形，几何比例失真。",
                    "repair_advice": "保持固有纵横比或改用等比裁剪。",
                    "css_hint": "object-fit: cover; height: auto;",
                }
            ]
            if rule == "left_group":
                defects.append(
                    {
                        "type": "element_misalignment",
                        "bbox": _clamp_box(846, 370, 951, 411, w, h),
                        "explanation": "【模拟结果】主按钮未与同组标题及正文左对齐。",
                        "repair_advice": "取消按钮左侧多余偏移，对齐左侧内容边线。",
                        "css_hint": "margin-left: 0;",
                    }
                )
            return {"defects": sort_defects(defects)}

        if tag == "case:case-membership-mobile-overlap":
            defects = [
                {
                    "type": "text_overlap",
                    "bbox": _clamp_box(27, 130, 248, 143, w, h),
                    "explanation": "【模拟结果】标题与正文首行疑似发生纵向重叠。",
                    "repair_advice": "移除异常负边距或位移并保留合适行高。",
                    "css_hint": "margin-top: 10px; position: static;",
                },
                {
                    "type": "text_clipping",
                    "bbox": _clamp_box(27, 228, 117, 265, w, h),
                    "explanation": "【模拟结果】确认按钮文案在右侧边缘出现截断。",
                    "repair_advice": "放宽按钮容器宽度并允许文本完整展示。",
                    "css_hint": "width: auto; white-space: normal;",
                },
            ]
            return {"defects": sort_defects(defects)}

        # Generic deterministic proportional mock boxes for arbitrary uploaded images
        defects: list[dict[str, Any]] = [
            {
                "type": "text_clipping",
                "bbox": _clamp_box(
                    int(round(w * 0.10)),
                    int(round(h * 0.36)),
                    int(round(w * 0.34)),
                    int(round(h * 0.45)),
                    w,
                    h,
                ),
                "explanation": "【模拟结果】交互按钮区域疑似存在文字空间不足或截断现象。",
                "repair_advice": "检查按钮固定宽度与 nowrap 设置，确保文案完整显示。",
                "css_hint": "width: auto; white-space: normal;",
            }
        ]
        if rule == "left_group":
            defects.append(
                {
                    "type": "element_misalignment",
                    "bbox": _clamp_box(
                        int(round(w * 0.15)),
                        int(round(h * 0.56)),
                        int(round(w * 0.42)),
                        int(round(h * 0.65)),
                        w,
                        h,
                    ),
                    "explanation": "【模拟结果】操作按钮与同组标题及正文左边界存在视觉偏移。",
                    "repair_advice": "核对左侧外边距与定位属性，使按钮回归同组左对齐。",
                    "css_hint": "margin-left: 0;",
                }
            )
        return {"defects": sort_defects(defects)}
