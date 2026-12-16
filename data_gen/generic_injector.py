"""
Generic Real-HTML DOM Bug Injector & Batch Dataset Builder for UI-Audit.

Unlike template-only synthesis, this pipeline accepts ANY arbitrary HTML/CSS files
(e.g., fetched from Design2Code, WebSight, Tailwind/Bootstrap templates, or saved websites),
runs a smart in-browser DOM Inspector + Bug Mutator inside Headless Chrome,
injects realistic visual & accessibility defects with exact post-layout bounding boxes,
and writes standard Qwen2.5-VL multimodal training/val/test JSONL datasets.

Key capabilities:
  - Works on ANY HTML structure (no hand-crafted `data-audit-id` required!)
  - Offline image guard: replaces broken external `<img>` URLs with crisp inline SVG graphics
  - Dynamic WCAG 2.1 contrast calculation: injects realistic low-contrast text on BOTH light & dark themes
  - Real CSS selector generation: outputs directly usable `css_fix` patches referencing real selectors
  - Multi-viewport rendering: randomly renders Desktop (1280x800), Laptop (1024x768), or Mobile (540x820)
  - Clean negative sampling (~20% bug-free pages) to train zero-false-positive restraint

Usage:
  python -m data_gen.generic_injector \
      --html-dir data/raw_html \
      --output-dir data/real_generated \
      --num-samples 1500 \
      --clean-ratio 0.2
"""

from __future__ import annotations

import argparse
import concurrent.futures
import html as html_lib
import json
import random
import re
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Any, Dict, List, Tuple

from data_gen.generate_dataset import (
    _draw_vis_overlay,
    _find_local_browser,
    _format_target_json,
    _to_qwen_vl_record,
)

# Viewports covering desktop, compact laptop, and mobile widths (>= 540px avoids Windows Chrome clipping)
VIEWPORTS: List[Tuple[int, int]] = [
    (1280, 800),
    (1120, 760),
    (960, 720),
    (540, 820),
]


def _build_in_browser_mutator_js(
    seed: int,
    num_bugs: int,
    vw: int,
    vh: int,
) -> str:
    """
    Returns an inline JavaScript payload injected into ANY arbitrary HTML page.
    It runs after DOM load inside Headless Chrome:
      1) Sanitizes broken offline images with clean SVG data URIs
      2) Discovers visible viewport elements across all 6 defect roles
      3) Injects `num_bugs` non-overlapping visual/accessibility defects
      4) Computes post-mutation normalized bbox_1000 + real CSS selector + CSS fix
      5) Stores JSON metadata into <meta id="__ui_audit_generic_result__" content="...">
    """
    return f"""
<script>
(function() {{
  const SEED = {seed};
  const TARGET_BUGS = {num_bugs};
  const VW = {vw};
  const VH = {vh};

  // Seeded PRNG (Mulberry32) for 100% reproducible synthesis
  let _s = SEED >>> 0;
  function rand() {{
    _s += 0x6D2B79F5;
    let t = Math.imul(_s ^ (_s >>> 15), 1 | _s);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }}
  function pick(arr) {{ return arr[Math.floor(rand() * arr.length)]; }}
  function shuffle(arr) {{
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {{
      const j = Math.floor(rand() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }}
    return a;
  }}

  // Replace broken external images with crisp offline SVG placeholders
  function sanitizeBrokenImages() {{
    const palettes = [
      ["#eef2ff", "#4f46e5"],
      ["#ecfdf5", "#059669"],
      ["#fffbeb", "#d97706"],
      ["#f0f9ff", "#0284c7"],
      ["#fff1f2", "#e11d48"],
    ];
    document.querySelectorAll("img").forEach((img, idx) => {{
      const broken = !img.complete || img.naturalWidth === 0 || (img.src && /^https?:\\/\\//i.test(img.src));
      if (broken) {{
        const [bg, fg] = palettes[idx % palettes.length];
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="300" viewBox="0 0 480 300">
          <rect width="480" height="300" rx="10" fill="${{bg}}"/>
          <circle cx="240" cy="130" r="56" fill="${{fg}}" fill-opacity="0.22"/>
          <rect x="180" y="96" width="120" height="68" rx="12" fill="${{fg}}"/>
          <circle cx="240" cy="130" r="18" fill="#ffffff" fill-opacity="0.9"/>
          <rect x="150" y="210" width="180" height="14" rx="7" fill="${{fg}}" fill-opacity="0.35"/>
        </svg>`;
        img.removeAttribute("srcset");
        img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
      }}
    }});
  }}

  function cssSelectorFor(el) {{
    if (!el || !el.tagName) return "element";
    if (el.id && /^[A-Za-z_][\\w-]*$/.test(el.id)) return "#" + el.id;
    const tag = el.tagName.toLowerCase();
    const cls = (typeof el.className === "string" ? el.className : "")
      .trim()
      .split(/\\s+/)
      .filter((c) => c && /^[A-Za-z_][\\w-]*$/.test(c) && !c.startsWith("hover:") && !c.startsWith("focus:"))
      .slice(0, 2);
    if (cls.length) return tag + "." + cls.join(".");
    const parent = el.parentElement;
    if (parent) {{
      const sameTag = Array.from(parent.children).filter((c) => c.tagName === el.tagName);
      if (sameTag.length > 1) {{
        const idx = sameTag.indexOf(el) + 1;
        return `${{parent.tagName.toLowerCase()}} > ${{tag}}:nth-of-type(${{idx}})`;
      }}
    }}
    return tag;
  }}

  function isVisibleInViewport(el) {{
    if (!el || !el.getBoundingClientRect) return false;
    const st = getComputedStyle(el);
    if (st.display === "none" || st.visibility === "hidden" || parseFloat(st.opacity) < 0.2) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 18 || r.height < 12) return false;
    if (r.left < 0 || r.top < 0 || r.right > VW + 8 || r.bottom > VH - 4) return false;
    return true;
  }}

  function parseRgb(str) {{
    const m = str && str.match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)(?:,\\s*([\\d.]+))?\\)/);
    if (!m) return null;
    return {{ r: +m[1], g: +m[2], b: +m[3], a: m[4] !== undefined ? parseFloat(m[4]) : 1 }};
  }}

  function effectiveBgRgb(el) {{
    let cur = el;
    while (cur && cur.nodeType === 1) {{
      const bg = parseRgb(getComputedStyle(cur).backgroundColor);
      if (bg && bg.a > 0.25) return bg;
      cur = cur.parentElement;
    }}
    return {{ r: 255, g: 255, b: 255, a: 1 }};
  }}

  function rgbToHex(r, g, b) {{
    const h = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
    return "#" + h(r) + h(g) + h(b);
  }}

  function luminance(r, g, b) {{
    const f = (v) => {{
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    }};
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  }}

  function contrastRatio(c1, c2) {{
    const l1 = luminance(c1.r, c1.g, c1.b);
    const l2 = luminance(c2.r, c2.g, c2.b);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  }}

  function unionBox(els) {{
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity, found = 0;
    for (const el of els) {{
      if (!el) continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 && r.height <= 0) continue;
      x1 = Math.min(x1, r.left);
      y1 = Math.min(y1, r.top);
      x2 = Math.max(x2, r.right);
      y2 = Math.max(y2, r.bottom);
      found++;
    }}
    if (!found) return null;
    const pad = 4;
    const cx1 = Math.max(0, Math.min(VW, x1 - pad));
    const cy1 = Math.max(0, Math.min(VH, y1 - pad));
    const cx2 = Math.max(0, Math.min(VW, x2 + pad));
    const cy2 = Math.max(0, Math.min(VH, y2 + pad));
    if (cx2 - cx1 < 12 || cy2 - cy1 < 10) return null;
    return {{
      bbox_px: [Math.round(cx1), Math.round(cy1), Math.round(cx2), Math.round(cy2)],
      bbox_1000: [
        Math.round((cx1 / VW) * 1000),
        Math.round((cy1 / VH) * 1000),
        Math.round((cx2 / VW) * 1000),
        Math.round((cy2 / VH) * 1000),
      ],
    }};
  }}

  function boxesOverlap(b1, b2) {{
    return !(b1[2] < b2[0] || b2[2] < b1[0] || b1[3] < b2[1] || b2[3] < b1[1]);
  }}

  function shortText(el) {{
    return (el.innerText || el.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 24);
  }}

  function runInjection() {{
    sanitizeBrokenImages();

    const bugs = [];
    if (TARGET_BUGS <= 0) {{
      publishResult(bugs);
      return;
    }}

    const usedEls = new Set();
    const usedBoxes = [];

    function canUse(els) {{
      for (const el of els) {{
        if (!el || usedEls.has(el)) return false;
      }}
      const u = unionBox(els);
      if (!u) return false;
      for (const prev of usedBoxes) {{
        if (boxesOverlap(u.bbox_px, prev)) return false;
      }}
      return true;
    }}

    function markUsed(els) {{
      for (const el of els) usedEls.add(el);
      const u = unionBox(els);
      if (u) usedBoxes.push(u.bbox_px);
    }}

    // 1. Discover candidates dynamically from real DOM
    const allEls = Array.from(document.querySelectorAll("h1,h2,h3,h4,p,a,button,span,li,img,label,input[type=submit],input[type=button]"))
      .filter(isVisibleInViewport);

    const buttons = allEls.filter((el) => {{
      const tag = el.tagName.toLowerCase();
      const txt = shortText(el);
      if (txt.length < 4) return false;
      const r = el.getBoundingClientRect();
      if (r.width < 75 || r.width > 420 || r.height > 80) return false;
      if (tag === "button" || tag === "input") return true;
      if (tag === "a") {{
        const st = getComputedStyle(el);
        const bg = parseRgb(st.backgroundColor);
        return (bg && bg.a > 0.3) || parseFloat(st.borderWidth) >= 1;
      }}
      return false;
    }});

    const overlapPairs = [];
    document.querySelectorAll("h1,h2,h3,h4").forEach((h) => {{
      if (!isVisibleInViewport(h) || shortText(h).length < 2) return;
      const sib = h.nextElementSibling;
      if (!sib || !isVisibleInViewport(sib) || shortText(sib).length < 4) return;
      const hr = h.getBoundingClientRect();
      const sr = sib.getBoundingClientRect();
      const gap = sr.top - hr.bottom;
      if (gap >= -4 && gap <= 36 && Math.abs(sr.left - hr.left) < 120) {{
        overlapPairs.push([h, sib]);
      }}
    }});

    const contrastTargets = allEls.filter((el) => {{
      const tag = el.tagName.toLowerCase();
      if (tag === "img" || tag === "input") return false;
      const txt = shortText(el);
      if (txt.length < 3 || el.children.length > 2) return false;
      const r = el.getBoundingClientRect();
      return r.width >= 40 && r.width <= VW * 0.7 && r.height >= 14 && r.height <= 90;
    }});

    const overflowTargets = allEls.filter((el) => {{
      const tag = el.tagName.toLowerCase();
      if (!["p", "div", "span", "li"].includes(tag)) return false;
      const txt = (el.innerText || "").trim();
      if (txt.length < 18 || el.children.length > 1) return false;
      const r = el.getBoundingClientRect();
      return r.width >= 140 && r.width <= VW * 0.65 && r.height >= 24 && r.height <= 140;
    }});

    const imageTargets = allEls.filter((el) => {{
      if (el.tagName.toLowerCase() !== "img") return false;
      const r = el.getBoundingClientRect();
      return r.width >= 70 && r.height >= 55 && r.width <= VW * 0.85;
    }});

    const navTargets = allEls.filter((el) => {{
      const tag = el.tagName.toLowerCase();
      if (!["a", "li", "button", "span"].includes(tag)) return false;
      if (!el.closest("nav, header") && !(el.parentElement && getComputedStyle(el.parentElement).display.includes("flex"))) {{
        return false;
      }}
      const parent = el.parentElement;
      if (!parent || parent.children.length < 2) return false;
      const r = el.getBoundingClientRect();
      const txt = shortText(el);
      if (txt.length < 2 || r.width < 32 || r.width > 240 || r.height > 64) return false;
      // Confirm at least one sibling shares roughly the same horizontal baseline
      const sibs = Array.from(parent.children).filter((c) => c !== el && isVisibleInViewport(c));
      return sibs.some((s) => Math.abs(s.getBoundingClientRect().top - r.top) < 12);
    }});

    const bugOrder = shuffle([
      "text_overlap",
      "text_truncation",
      "low_contrast",
      "layout_overflow",
      "image_distortion",
      "misalignment",
    ]);

    const mutations = [];

    for (const btype of bugOrder) {{
      if (mutations.length >= TARGET_BUGS) break;

      if (btype === "text_overlap") {{
        const cands = shuffle(overlapPairs).filter((p) => canUse(p));
        if (!cands.length) continue;
        const [h, sib] = cands[0];
        const hr = h.getBoundingClientRect();
        const negMargin = -Math.round(Math.min(34, Math.max(18, hr.height * 0.82)));
        sib.style.setProperty("margin-top", `${{negMargin}}px`, "important");
        sib.style.setProperty("position", "relative", "important");
        sib.style.setProperty("z-index", "5", "important");
        const sel = cssSelectorFor(sib);
        markUsed([h, sib]);
        mutations.push({{
          els: [h, sib],
          bug_type: "text_overlap",
          severity: "high",
          element: `标题与相邻文本块 (${{sel}})`,
          reason: `元素 "${{shortText(sib)}}" 存在异常负 margin-top (${{negMargin}}px)，向上侵入上方标题 "${{shortText(h)}}" 导致文字重叠难以辨认。`,
          css_fix: `/* 修复文字重叠：移除负上外边距并恢复正常文档流 */\n${{sel}} {{\n  margin-top: 8px;\n  position: static;\n  line-height: 1.5;\n}}`,
        }});
      }} else if (btype === "text_truncation") {{
        const cands = shuffle(buttons).filter((b) => canUse([b]));
        if (!cands.length) continue;
        const btn = cands[0];
        const r = btn.getBoundingClientRect();
        const cutW = Math.max(46, Math.round(r.width * (0.45 + rand() * 0.14)));
        btn.style.setProperty("width", `${{cutW}}px`, "important");
        btn.style.setProperty("max-width", `${{cutW}}px`, "important");
        btn.style.setProperty("min-width", "0px", "important");
        btn.style.setProperty("flex", "none", "important");
        btn.style.setProperty("white-space", "nowrap", "important");
        btn.style.setProperty("overflow", "hidden", "important");
        btn.style.setProperty("text-overflow", "clip", "important");
        btn.style.setProperty("justify-content", "flex-start", "important");
        const sel = cssSelectorFor(btn);
        markUsed([btn]);
        mutations.push({{
          els: [btn],
          bug_type: "text_truncation",
          severity: "high",
          element: `操作按钮 "${{shortText(btn)}}" (${{sel}})`,
          reason: `按钮被固定为过窄宽度 (${{cutW}}px) 且启用了 overflow: hidden 与 white-space: nowrap，导致按钮文案被右侧生硬截断。`,
          css_fix: `/* 修复按钮文字截断：取消固定窄宽度并自适应文本内容 */\n${{sel}} {{\n  width: auto;\n  max-width: none;\n  min-width: fit-content;\n  overflow: visible;\n  white-space: nowrap;\n}}`,
        }});
      }} else if (btype === "low_contrast") {{
        const cands = shuffle(contrastTargets).filter((c) => canUse([c]));
        if (!cands.length) continue;
        const el = cands[0];
        const bg = effectiveBgRgb(el);
        const bgLum = luminance(bg.r, bg.g, bg.b);
        // Shift foreground slightly darker on light bg, slightly lighter on dark bg -> contrast ~1.3:1
        const delta = bgLum > 0.45 ? -28 : 28;
        const badFg = {{ r: bg.r + delta, g: bg.g + delta, b: bg.b + delta }};
        const badHex = rgbToHex(badFg.r, badFg.g, badFg.b);
        const bgHex = rgbToHex(bg.r, bg.g, bg.b);
        const ratio = contrastRatio(badFg, bg).toFixed(2);
        const fixHex = bgLum > 0.45 ? "#1e293b" : "#f8fafc";

        el.style.setProperty("color", badHex, "important");
        const sel = cssSelectorFor(el);
        markUsed([el]);
        mutations.push({{
          els: [el],
          bug_type: "low_contrast",
          severity: "medium",
          element: `文本/控件 "${{shortText(el)}}" (${{sel}})`,
          reason: `前景文字颜色 (${{badHex}}) 与背景色 (${{bgHex}}) 对比度仅约 ${{ratio}}:1，远低于 WCAG 2.1 AA 标准（4.5:1），存在严重无障碍可读性缺陷。`,
          css_fix: `/* 修复 WCAG 无障碍低对比度：提升文字与背景对比度至 >= 4.5:1 */\n${{sel}} {{\n  color: ${{fixHex}};\n}}`,
        }});
      }} else if (btype === "layout_overflow") {{
        const cands = shuffle(overflowTargets).filter((o) => canUse([o]));
        if (!cands.length) continue;
        const el = cands[0];
        if (el.parentElement) {{
          el.parentElement.style.setProperty("overflow", "visible", "important");
        }}
        el.style.setProperty("display", "inline-block", "important");
        el.style.setProperty("white-space", "nowrap", "important");
        el.style.setProperty("width", "155%", "important");
        el.style.setProperty("max-width", "none", "important");
        const sel = cssSelectorFor(el);
        markUsed([el]);
        mutations.push({{
          els: [el],
          bug_type: "layout_overflow",
          severity: "high",
          element: `容器文本块 (${{sel}})`,
          reason: `内部文本元素强制设置了 white-space: nowrap 与超出父容器的宽度 (155%)，导致文字横向冲出卡片/栏位边界破坏整体布局。`,
          css_fix: `/* 修复横向越界溢出：约束最大宽度并允许自动换行 */\n${{sel}} {{\n  display: block;\n  width: auto;\n  max-width: 100%;\n  white-space: normal;\n  overflow-wrap: anywhere;\n}}`,
        }});
      }} else if (btype === "image_distortion") {{
        const cands = shuffle(imageTargets).filter((im) => canUse([im]));
        if (!cands.length) continue;
        const img = cands[0];
        const r = img.getBoundingClientRect();
        const squishY = rand() > 0.45;
        if (squishY) {{
          const badH = Math.max(36, Math.round(r.height * 0.36));
          img.style.setProperty("height", `${{badH}}px`, "important");
          img.style.setProperty("width", `${{Math.round(r.width)}}px`, "important");
        }} else {{
          const badW = Math.max(48, Math.round(r.width * 0.38));
          img.style.setProperty("width", `${{badW}}px`, "important");
          img.style.setProperty("height", `${{Math.round(r.height)}}px`, "important");
        }}
        img.style.setProperty("object-fit", "fill", "important");
        const sel = cssSelectorFor(img);
        markUsed([img]);
        mutations.push({{
          els: [img],
          bug_type: "image_distortion",
          severity: "medium",
          element: `页面配图 (${{sel}})`,
          reason: squishY
            ? "图片被强制压缩高度且使用 object-fit: fill，导致画面在垂直方向明显压扁失真。"
            : "图片宽度被异常挤压且使用 object-fit: fill，导致画面在水平方向严重变形。",
          css_fix: `/* 修复图片拉伸变形：保持原始宽高比 */\n${{sel}} {{\n  width: 100%;\n  height: auto;\n  object-fit: cover;\n}}`,
        }});
      }} else if (btype === "misalignment") {{
        const cands = shuffle(navTargets).filter((n) => canUse([n]));
        if (!cands.length) continue;
        const el = cands[0];
        const shiftY = pick([12, 15, -11, -14]);
        el.style.setProperty("display", "inline-block", "important");
        el.style.setProperty("transform", `translateY(${{shiftY}}px)`, "important");
        const sel = cssSelectorFor(el);
        markUsed([el]);
        mutations.push({{
          els: [el],
          bug_type: "misalignment",
          severity: "low",
          element: `同行导航/按钮项 "${{shortText(el)}}" (${{sel}})`,
          reason: `该元素存在异常垂直偏移 (translateY(${{shiftY}}px))，与同行其他元素不在同一水平基线上，布局对齐受损。`,
          css_fix: `/* 修复元素错位：清除异常位移并统一基线对齐 */\n${{sel}} {{\n  transform: none;\n  vertical-align: middle;\n}}`,
        }});
      }}
    }}

    // Force synchronous reflow so post-mutation bounding boxes are immediately accurate
    void document.body.offsetHeight;
    const finalBugs = [];
    for (const m of mutations) {{
      const box = unionBox(m.els);
      if (!box) continue;
      finalBugs.push({{
        bug_type: m.bug_type,
        severity: m.severity,
        bbox_1000: box.bbox_1000,
        bbox_px: box.bbox_px,
        element: m.element,
        reason: m.reason,
        css_fix: m.css_fix,
      }});
    }}
    publishResult(finalBugs);
  }}

  function publishResult(finalBugs) {{
    let m = document.getElementById("__ui_audit_generic_result__");
    if (!m) {{
      m = document.createElement("meta");
      m.id = "__ui_audit_generic_result__";
      (document.head || document.documentElement).appendChild(m);
    }}
    m.setAttribute("content", JSON.stringify(finalBugs));
  }}

  if (document.readyState === "complete" || document.readyState === "interactive") {{
    runInjection();
  }} else {{
    window.addEventListener("DOMContentLoaded", runInjection);
  }}
}})();
</script>
"""


def _inject_script_into_html(raw_html: str, script_tag: str) -> str:
    # Disable external font/analytics requests that could slow down offline rendering
    cleaned = re.sub(
        r'<script[^>]+src=["\']https?://[^"\']+["\'][^>]*>\s*</script>',
        "",
        raw_html,
        flags=re.IGNORECASE,
    )
    if re.search(r"</body>", cleaned, flags=re.IGNORECASE):
        return re.sub(r"</body>", lambda _: script_tag + "\n</body>", cleaned, count=1, flags=re.IGNORECASE)
    if re.search(r"</html>", cleaned, flags=re.IGNORECASE):
        return re.sub(r"</html>", lambda _: script_tag + "\n</html>", cleaned, count=1, flags=re.IGNORECASE)
    return cleaned + "\n" + script_tag


def _render_generic_jobs(
    jobs: List[Dict[str, Any]],
    output_dir: Path,
    max_workers: int = 4,
) -> List[Dict[str, Any]]:
    browser = _find_local_browser()
    tmp_parent = output_dir / "_tmp_generic"
    tmp_parent.mkdir(parents=True, exist_ok=True)

    def _run_one(job: Dict[str, Any], tmp_dir: Path) -> Dict[str, Any]:
        sid = job["id"]
        w, h = job["viewport"]
        shot_path = Path(job["screenshot_path"])
        shot_path.parent.mkdir(parents=True, exist_ok=True)

        script = _build_in_browser_mutator_js(
            seed=job["seed"],
            num_bugs=job["num_bugs"],
            vw=w,
            vh=h,
        )
        mutated_html = _inject_script_into_html(job["raw_html"], script)
        html_file = tmp_dir / f"{sid}.html"
        html_file.write_text(mutated_html, encoding="utf-8")
        file_url = html_file.resolve().as_uri()

        base_flags = [
            browser,
            "--headless=new",
            "--disable-gpu",
            "--no-sandbox",
            "--hide-scrollbars",
            "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost",
            f"--window-size={w},{h}",
            "--virtual-time-budget=800",
        ]

        try:
            subprocess.run(
                base_flags + [f"--screenshot={str(shot_path)}", file_url],
                capture_output=True,
                timeout=20,
                check=True,
            )
            dom_proc = subprocess.run(
                base_flags + ["--dump-dom", file_url],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=20,
                check=True,
            )
        except Exception as exc:
            print(f"[Warn] 跳过异常页面 {sid} ({job['source_file']}): {exc}")
            return None
        m = re.search(r'<meta[^>]*id="__ui_audit_generic_result__"[^>]*content="([^"]*)"', dom_proc.stdout)
        bugs = json.loads(html_lib.unescape(m.group(1))) if m else []
        return {
            "id": sid,
            "source_file": job["source_file"],
            "viewport": [w, h],
            "screenshot_path": str(shot_path),
            "bugs": bugs,
        }

    try:
        with tempfile.TemporaryDirectory(prefix="gen_", dir=str(tmp_parent)) as td:
            td_path = Path(td)
            with concurrent.futures.ThreadPoolExecutor(max_workers=max_workers) as pool:
                futures = [pool.submit(_run_one, j, td_path) for j in jobs]
                return [r for r in (f.result() for f in futures) if r is not None]
    finally:
        shutil.rmtree(tmp_parent, ignore_errors=True)


def build_dataset_from_html_dir(
    html_dir: Path,
    output_dir: Path,
    num_samples: int = 100,
    seed: int = 42,
    clean_ratio: float = 0.2,
    save_vis: bool = True,
    max_workers: int = 4,
) -> Dict[str, Any]:
    html_files = sorted(html_dir.rglob("*.html"))
    if not html_files:
        raise FileNotFoundError(
            f"在 {html_dir} 中未找到任何 .html 文件！请先运行 `python -m data_gen.fetch_html_corpus` 拉取开源网页。"
        )

    rng = random.Random(seed)
    images_dir = output_dir / "images"
    vis_dir = output_dir / "vis"
    images_dir.mkdir(parents=True, exist_ok=True)
    if save_vis:
        vis_dir.mkdir(parents=True, exist_ok=True)

    jobs: List[Dict[str, Any]] = []
    for i in range(num_samples):
        sid = f"real_{i:04d}"
        src_file = html_files[i % len(html_files)] if i < len(html_files) else rng.choice(html_files)
        raw_html = src_file.read_text(encoding="utf-8", errors="ignore")
        viewport = rng.choice(VIEWPORTS)
        is_clean = rng.random() < clean_ratio
        num_bugs = 0 if is_clean else rng.choices([1, 2, 3], weights=[0.35, 0.45, 0.20])[0]

        jobs.append(
            {
                "id": sid,
                "source_file": str(src_file.relative_to(html_dir)).replace("\\", "/"),
                "raw_html": raw_html,
                "viewport": viewport,
                "num_bugs": num_bugs,
                "seed": rng.randint(1, 10_000_000),
                "screenshot_path": str((images_dir / f"{sid}.png").resolve()),
            }
        )

    render_results = _render_generic_jobs(jobs, output_dir, max_workers=max_workers)

    metadata_records: List[Dict[str, Any]] = []
    sft_records: List[Dict[str, Any]] = []
    bug_type_counts: Dict[str, int] = {}

    for res in render_results:
        sid = res["id"]
        final_bugs = res["bugs"]
        for b in final_bugs:
            bug_type_counts[b["bug_type"]] = bug_type_counts.get(b["bug_type"], 0) + 1

        llm_bugs = [{k: v for k, v in b.items() if k != "bbox_px"} for b in final_bugs]
        target_json = _format_target_json(llm_bugs)

        img_path = Path(res["screenshot_path"])
        rel_img = (
            str(img_path.relative_to(output_dir.parent.parent))
            if output_dir.parent.parent in img_path.parents
            else str(img_path)
        )
        if save_vis:
            _draw_vis_overlay(img_path, vis_dir / f"{sid}_vis.png", final_bugs)

        metadata_records.append(
            {
                "id": sid,
                "template": res["source_file"],
                "theme": "real_html",
                "viewport": res["viewport"],
                "image": f"images/{sid}.png",
                "vis_image": f"vis/{sid}_vis.png" if save_vis else None,
                "ground_truth": target_json,
            }
        )
        sft_records.append(_to_qwen_vl_record(rel_img, target_json))

    (output_dir / "metadata.json").write_text(
        json.dumps(metadata_records, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )

    n = len(sft_records)
    n_train = max(1, int(n * 0.8))
    n_val = max(1, int(n * 0.1)) if n >= 3 else 0
    splits = {
        "train.jsonl": sft_records[:n_train],
        "val.jsonl": sft_records[n_train : n_train + n_val],
        "test.jsonl": sft_records[n_train + n_val :] if (n_train + n_val) < n else sft_records[-1:],
    }
    for fname, rows in splits.items():
        with (output_dir / fname).open("w", encoding="utf-8") as f:
            for row in rows:
                f.write(json.dumps(row, ensure_ascii=False) + "\n")

    return {
        "source_html_files": len(html_files),
        "total_samples": n,
        "clean_samples": sum(1 for r in metadata_records if not r["ground_truth"]["has_bugs"]),
        "bug_type_counts": bug_type_counts,
        "splits": {k: len(v) for k, v in splits.items()},
        "output_dir": str(output_dir),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Inject UI bugs into arbitrary real HTML pages.")
    parser.add_argument("--html-dir", type=str, default="data/raw_html", help="Directory containing real .html files.")
    parser.add_argument("--output-dir", type=str, default="data/real_generated", help="Output dataset directory.")
    parser.add_argument("--num-samples", type=int, default=100, help="Number of augmented screenshots to generate.")
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--clean-ratio", type=float, default=0.2)
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--no-vis", action="store_true")
    args = parser.parse_args()

    summary = build_dataset_from_html_dir(
        html_dir=Path(args.html_dir),
        output_dir=Path(args.output_dir),
        num_samples=args.num_samples,
        seed=args.seed,
        clean_ratio=args.clean_ratio,
        save_vis=not args.no_vis,
        max_workers=args.workers,
    )
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
