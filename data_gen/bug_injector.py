"""
Programmatic CSS Bug Injector for UI-Audit.
Injects realistic, controllable visual & accessibility bugs into HTML templates,
tracks exact affected element IDs for post-render DOM bounding box extraction,
and generates ground-truth explanations & CSS patches.
"""

from __future__ import annotations

import random
import re
from dataclasses import dataclass
from typing import Dict, List, Tuple


BUG_TYPES = [
    "text_overlap",
    "text_truncation",
    "low_contrast",
    "layout_overflow",
    "image_distortion",
    "misalignment",
]


@dataclass
class InjectedBugSpec:
    bug_type: str
    severity: str
    target_ids: List[str]  # DOM data-audit-id(s) whose union forms the ground-truth bbox
    element_desc: str
    reason: str
    css_rule: str
    css_fix: str


def _parse_audit_elements(html: str) -> Dict[str, List[str]]:
    """Extract all data-audit-id elements grouped by data-audit-role."""
    role_map: Dict[str, List[str]] = {}
    pattern = re.compile(
        r'data-audit-id="([^"]+)"[^>]*data-audit-role="([^"]+)"'
    )
    for elem_id, role in pattern.findall(html):
        role_map.setdefault(role, []).append(elem_id)
    return role_map


def _find_overlap_pairs(html: str) -> List[Tuple[str, str]]:
    """Pair adjacent overlap_target and overlap_sibling elements."""
    pairs: List[Tuple[str, str]] = []
    targets = re.findall(r'data-audit-id="([^"]+)"[^>]*data-audit-role="overlap_target"', html)
    siblings = re.findall(r'data-audit-id="([^"]+)"[^>]*data-audit-role="overlap_sibling"', html)
    for t, s in zip(targets, siblings):
        pairs.append((t, s))
    return pairs


def _build_bug_candidate(
    bug_type: str,
    html: str,
    role_map: Dict[str, List[str]],
    used_ids: set,
    rng: random.Random,
) -> InjectedBugSpec | None:
    if bug_type == "text_overlap":
        pairs = [p for p in _find_overlap_pairs(html) if p[0] not in used_ids and p[1] not in used_ids]
        if not pairs:
            return None
        t_id, s_id = rng.choice(pairs)
        neg_margin = rng.choice([-22, -26, -30])
        css_rule = (
            f'[data-audit-id="{s_id}"] {{\n'
            f'  margin-top: {neg_margin}px !important;\n'
            f'  position: relative !important;\n'
            f'  z-index: 5 !important;\n'
            f'}}'
        )
        css_fix = (
            f'/* 修复文字重叠：移除负外边距并恢复正常行高 */\n'
            f'[data-audit-id="{s_id}"] {{\n'
            f'  margin-top: 6px;\n'
            f'  line-height: 1.5;\n'
            f'  position: static;\n'
            f'}}'
        )
        return InjectedBugSpec(
            bug_type="text_overlap",
            severity="high",
            target_ids=[t_id, s_id],
            element_desc=f"标题与说明文字区域 ({t_id} / {s_id})",
            reason="相邻文本块存在异常的负 margin-top 偏移，导致说明文字向上侵入标题区域并发生文字重叠，严重影响可读性。",
            css_rule=css_rule,
            css_fix=css_fix,
        )

    if bug_type == "text_truncation":
        buttons = [b for b in role_map.get("button", []) if b not in used_ids]
        if not buttons:
            return None
        b_id = rng.choice(buttons)
        narrow_w = rng.choice([54, 62, 70])
        css_rule = (
            f'[data-audit-id="{b_id}"] {{\n'
            f'  width: {narrow_w}px !important;\n'
            f'  max-width: {narrow_w}px !important;\n'
            f'  flex: none !important;\n'
            f'  white-space: nowrap !important;\n'
            f'  overflow: hidden !important;\n'
            f'  justify-content: flex-start !important;\n'
            f'  padding-left: 8px !important;\n'
            f'  padding-right: 4px !important;\n'
            f'}}'
        )
        css_fix = (
            f'/* 修复按钮文字截断：取消过窄固定宽度并允许自适应 */\n'
            f'[data-audit-id="{b_id}"] {{\n'
            f'  width: auto;\n'
            f'  max-width: none;\n'
            f'  min-width: fit-content;\n'
            f'  white-space: nowrap;\n'
            f'  overflow: visible;\n'
            f'  padding: 10px 18px;\n'
            f'}}'
        )
        return InjectedBugSpec(
            bug_type="text_truncation",
            severity="high",
            target_ids=[b_id],
            element_desc=f"操作按钮 ({b_id})",
            reason="按钮被施加了过窄的固定宽度与 overflow: hidden，导致按钮文案在右侧被生硬裁切，用户无法辨识完整操作含义。",
            css_rule=css_rule,
            css_fix=css_fix,
        )

    if bug_type == "low_contrast":
        cands = [c for c in role_map.get("contrast_text", []) + role_map.get("button", []) if c not in used_ids]
        if not cands:
            return None
        c_id = rng.choice(cands)
        is_btn = c_id in role_map.get("button", [])
        if is_btn:
            css_rule = (
                f'[data-audit-id="{c_id}"] {{\n'
                f'  background-color: #e2e8f0 !important;\n'
                f'  color: #cbd5e1 !important;\n'
                f'  border-color: #e2e8f0 !important;\n'
                f'}}'
            )
            css_fix = (
                f'/* 修复无障碍低对比度：满足 WCAG AA (>= 4.5:1) */\n'
                f'[data-audit-id="{c_id}"] {{\n'
                f'  background-color: #1d4ed8;\n'
                f'  color: #ffffff;\n'
                f'}}'
            )
            reason = "按钮文字颜色 (#cbd5e1) 与浅灰背景 (#e2e8f0) 对比度不足 1.3:1，远低于 WCAG AA 4.5:1 无障碍标准，视觉辨识困难。"
        else:
            css_rule = (
                f'[data-audit-id="{c_id}"] {{\n'
                f'  color: #e2e8f0 !important;\n'
                f'  background-color: #ffffff !important;\n'
                f'}}'
            )
            css_fix = (
                f'/* 修复文字对比度不足：提升前景文字深色度至 WCAG AA 标准 */\n'
                f'[data-audit-id="{c_id}"] {{\n'
                f'  color: #334155;\n'
                f'}}'
            )
            reason = "前景文本颜色过浅 (#e2e8f0) 且位于纯白背景上，对比度远低于 WCAG 2.1 AA 标准（4.5:1），存在严重无障碍阅读缺陷。"
        return InjectedBugSpec(
            bug_type="low_contrast",
            severity="medium",
            target_ids=[c_id],
            element_desc=f"文本/按钮元素 ({c_id})",
            reason=reason,
            css_rule=css_rule,
            css_fix=css_fix,
        )

    if bug_type == "layout_overflow":
        cands = [c for c in role_map.get("overflow_text", []) if c not in used_ids]
        if not cands:
            return None
        o_id = rng.choice(cands)
        css_rule = (
            f'[data-audit-id="{o_id}"] {{\n'
            f'  display: inline-block !important;\n'
            f'  white-space: nowrap !important;\n'
            f'  width: 155% !important;\n'
            f'  background: rgba(239, 68, 68, 0.08) !important;\n'
            f'  border: 1px dashed #ef4444 !important;\n'
            f'  padding: 2px 6px !important;\n'
            f'}}'
        )
        css_fix = (
            f'/* 修复容器横向越界溢出：约束最大宽度并允许自动换行 */\n'
            f'[data-audit-id="{o_id}"] {{\n'
            f'  display: block;\n'
            f'  width: auto;\n'
            f'  max-width: 100%;\n'
            f'  white-space: normal;\n'
            f'  overflow-wrap: anywhere;\n'
            f'}}'
        )
        return InjectedBugSpec(
            bug_type="layout_overflow",
            severity="high",
            target_ids=[o_id],
            element_desc=f"卡片内文本块 ({o_id})",
            reason="内部文本元素被强制设置 white-space: nowrap 与超出父容器的宽度，导致内容冲出卡片边界破坏整体栅格布局。",
            css_rule=css_rule,
            css_fix=css_fix,
        )

    if bug_type == "image_distortion":
        imgs = [i for i in role_map.get("image", []) if i not in used_ids]
        if not imgs:
            return None
        img_id = rng.choice(imgs)
        stretch_mode = rng.choice(["squish_y", "stretch_x"])
        if stretch_mode == "squish_y":
            css_rule = (
                f'[data-audit-id="{img_id}"] {{\n'
                f'  width: 100% !important;\n'
                f'  height: 72px !important;\n'
                f'  object-fit: fill !important;\n'
                f'}}'
            )
            reason = "图片被强制压缩高度为 72px 且使用 object-fit: fill，导致画面在垂直方向严重压扁失真。"
        else:
            css_rule = (
                f'[data-audit-id="{img_id}"] {{\n'
                f'  width: 95px !important;\n'
                f'  height: 210px !important;\n'
                f'  object-fit: fill !important;\n'
                f'}}'
            )
            reason = "图片宽高比例与原始素材严重不匹配且设置了 object-fit: fill，导致水平方向被明显挤压变形。"
        css_fix = (
            f'/* 修复图片拉伸变形：使用 object-fit: cover 保持宽高比 */\n'
            f'[data-audit-id="{img_id}"] {{\n'
            f'  width: 100%;\n'
            f'  height: 185px;\n'
            f'  object-fit: cover;\n'
            f'  aspect-ratio: 16 / 10;\n'
            f'}}'
        )
        return InjectedBugSpec(
            bug_type="image_distortion",
            severity="medium",
            target_ids=[img_id],
            element_desc=f"页面配图/缩略图 ({img_id})",
            reason=reason,
            css_rule=css_rule,
            css_fix=css_fix,
        )

    if bug_type == "misalignment":
        navs = [n for n in role_map.get("nav_item", []) if n not in used_ids]
        if not navs:
            return None
        n_id = rng.choice(navs)
        shift_y = rng.choice([12, 15, -11])
        css_rule = (
            f'[data-audit-id="{n_id}"] {{\n'
            f'  transform: translateY({shift_y}px) !important;\n'
            f'  display: inline-block !important;\n'
            f'}}'
        )
        css_fix = (
            f'/* 修复导航/控件垂直错位：移除异常位移并统一基线对齐 */\n'
            f'[data-audit-id="{n_id}"] {{\n'
            f'  transform: none;\n'
            f'  vertical-align: middle;\n'
            f'}}'
        )
        return InjectedBugSpec(
            bug_type="misalignment",
            severity="low",
            target_ids=[n_id],
            element_desc=f"导航栏/控件项 ({n_id})",
            reason=f"该元素存在异常垂直位移（translateY({shift_y}px)），与同行其他导航项/控件不在同一水平基线上，视觉对齐破坏。",
            css_rule=css_rule,
            css_fix=css_fix,
        )

    return None


def inject_bugs(
    html: str,
    rng: random.Random,
    num_bugs: int,
    forced_bug_types: List[str] | None = None,
) -> Tuple[str, List[InjectedBugSpec]]:
    """
    Inject `num_bugs` distinct visual/accessibility bugs into `html`.
    Returns `(mutated_html, list_of_injected_bug_specs)`.
    """
    if num_bugs <= 0:
        return html, []

    role_map = _parse_audit_elements(html)
    used_ids: set = set()
    injected: List[InjectedBugSpec] = []

    candidate_types = list(forced_bug_types) if forced_bug_types else list(BUG_TYPES)
    if not forced_bug_types:
        rng.shuffle(candidate_types)

    for btype in candidate_types:
        if len(injected) >= num_bugs:
            break
        spec = _build_bug_candidate(btype, html, role_map, used_ids, rng)
        if spec is not None:
            injected.append(spec)
            for tid in spec.target_ids:
                used_ids.add(tid)

    css_block = "\n".join(b.css_rule for b in injected)
    mutated_html = html.replace("/* __INJECTED_BUG_CSS__ */", css_block)
    return mutated_html, injected
