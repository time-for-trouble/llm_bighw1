"""
CLI dataset generator for UI-Audit.
Synthesizes HTML/CSS pages with controlled visual & accessibility bugs,
renders them via Headless Chrome CDP (zero extra install) or Playwright,
extracts pixel-accurate DOM bounding boxes, and writes:
  - data/generated/images/*.png         (clean screenshots for training/testing)
  - data/generated/vis/*.png            (ground-truth visual verification overlays)
  - data/generated/metadata.json        (full structured records for Demo & Eval)
  - data/generated/train.jsonl          (Qwen2.5-VL / ShareGPT multimodal training format)
  - data/generated/val.jsonl
  - data/generated/test.jsonl
"""

from __future__ import annotations

import argparse
import concurrent.futures
import html as html_lib
import json
import os
import random
import re
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Any, Dict, List

from PIL import Image, ImageDraw

from data_gen.bug_injector import InjectedBugSpec, inject_bugs
from data_gen.templates import sample_random_page

SYSTEM_PROMPT = (
    "你是 UI-Audit，一名专业的网页与 App 视觉质量巡检及无障碍审计专家。"
    "请仔细检查输入的界面截图，识别所有明显的视觉排版 Bug 与无障碍缺陷"
    "（类别限定为：text_overlap, text_truncation, low_contrast, layout_overflow, "
    "image_distortion, misalignment）。"
    "严格按照 JSON 格式返回结果，坐标 bbox_1000 使用 [x1, y1, x2, y2] 的 0-1000 归一化坐标。"
    "如果页面布局正常无明显缺陷，返回 has_bugs=false 且 bugs 为空数组。"
)

USER_PROMPT = "请对这张界面截图进行全面 UI 视觉 Bug 与无障碍合规巡检，输出结构化 JSON 报告及 CSS 修复补丁。"


def _draw_vis_overlay(img_path: Path, vis_path: Path, bugs: List[Dict[str, Any]]) -> None:
    img = Image.open(img_path).convert("RGB")
    draw = ImageDraw.Draw(img)
    w, h = img.size
    color_map = {
        "high": (239, 68, 68),
        "medium": (245, 158, 11),
        "low": (59, 130, 246),
    }
    for idx, b in enumerate(bugs):
        x1, y1, x2, y2 = b["bbox_1000"]
        px1, py1, px2, py2 = int(x1 * w / 1000), int(y1 * h / 1000), int(x2 * w / 1000), int(y2 * h / 1000)
        color = color_map.get(b["severity"], (239, 68, 68))
        for offset in range(3):
            draw.rectangle([px1 - offset, py1 - offset, px2 + offset, py2 + offset], outline=color)
        tag = f"#{idx + 1} {b['bug_type']}"
        tag_y = max(0, py1 - 20)
        draw.rectangle([px1, tag_y, px1 + len(tag) * 7 + 10, tag_y + 18], fill=color)
        draw.text((px1 + 5, tag_y + 3), tag, fill=(255, 255, 255))
    vis_path.parent.mkdir(parents=True, exist_ok=True)
    img.save(vis_path)


def _format_target_json(bugs: List[Dict[str, Any]]) -> Dict[str, Any]:
    if not bugs:
        return {
            "has_bugs": False,
            "summary": "页面排版对齐规范、文字可读性与图片比例正常，未检测到明显 UI 视觉或无障碍缺陷。",
            "bugs": [],
        }
    high_cnt = sum(1 for b in bugs if b["severity"] == "high")
    return {
        "has_bugs": True,
        "summary": f"共检测到 {len(bugs)} 处 UI 视觉/无障碍缺陷（其中高危 {high_cnt} 处），请按以下定位与 CSS 补丁逐项修复。",
        "bugs": bugs,
    }


def _to_qwen_vl_record(rel_image_path: str, target_json: Dict[str, Any]) -> Dict[str, Any]:
    """ShareGPT / Qwen2.5-VL standard multimodal SFT format (compatible with LLaMA-Factory & train_qlora.py)."""
    return {
        "messages": [
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": f"<image>\n{USER_PROMPT}"},
            {"role": "assistant", "content": json.dumps(target_json, ensure_ascii=False)},
        ],
        "images": [rel_image_path.replace("\\", "/")],
    }


def _find_local_browser() -> str:
    candidates = [
        os.getenv("UI_AUDIT_CHROME", ""),
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        "/usr/bin/google-chrome",
        "/usr/bin/chromium",
        "/usr/bin/chromium-browser",
    ]
    for p in candidates:
        if p and Path(p).exists():
            return p
    raise RuntimeError("未找到本地 Chrome 或 Edge 浏览器，请安装 Chrome/Edge 或设置 UI_AUDIT_CHROME 环境变量。")


def _render_via_chrome_cli(jobs: List[Dict[str, Any]], tmp_dir: Path, max_workers: int = 4) -> List[Dict[str, Any]]:
    """Parallel headless Chrome CLI fallback (zero sockets, works in any sandbox)."""
    browser = _find_local_browser()

    def _run_one(job: Dict[str, Any]) -> Dict[str, Any]:
        sid = job["id"]
        w, h = int(job["width"]), int(job["height"])
        shot_path = Path(job["screenshot_path"])
        shot_path.parent.mkdir(parents=True, exist_ok=True)
        groups_json = json.dumps(job["target_groups"])

        measure_script = f"""
        <script>
        (function() {{
          const groups = {groups_json};
          const vw = {w}, vh = {h};
          const res = groups.map(ids => {{
            let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity, found = 0;
            for (const aid of ids) {{
              const el = document.querySelector('[data-audit-id="' + aid + '"]');
              if (!el) continue;
              const r = el.getBoundingClientRect();
              if (r.width <= 0 && r.height <= 0) continue;
              x1 = Math.min(x1, r.left); y1 = Math.min(y1, r.top);
              x2 = Math.max(x2, r.right); y2 = Math.max(y2, r.bottom);
              found++;
            }}
            if (!found) return null;
            const pad = 4;
            const cx1 = Math.max(0, Math.min(vw, x1 - pad));
            const cy1 = Math.max(0, Math.min(vh, y1 - pad));
            const cx2 = Math.max(0, Math.min(vw, x2 + pad));
            const cy2 = Math.max(0, Math.min(vh, y2 + pad));
            return {{
              bbox_px: [Math.round(cx1), Math.round(cy1), Math.round(cx2), Math.round(cy2)],
              bbox_1000: [
                Math.round((cx1 / vw) * 1000),
                Math.round((cy1 / vh) * 1000),
                Math.round((cx2 / vw) * 1000),
                Math.round((cy2 / vh) * 1000)
              ]
            }};
          }});
          const m = document.createElement('meta');
          m.id = '__ui_audit_boxes__';
          m.setAttribute('content', JSON.stringify(res));
          document.head.appendChild(m);
        }})();
        </script>
        """
        html_with_probe = job["html"].replace("</body>", measure_script + "\n</body>")
        html_file = tmp_dir / f"{sid}.html"
        html_file.write_text(html_with_probe, encoding="utf-8")
        file_url = html_file.resolve().as_uri()

        base_flags = [
            browser,
            "--headless=new",
            "--disable-gpu",
            "--no-sandbox",
            "--hide-scrollbars",
            f"--window-size={w},{h}",
            "--virtual-time-budget=1200",
        ]

        # 1) Capture exact PNG screenshot
        subprocess.run(
            base_flags + [f"--screenshot={str(shot_path)}", file_url],
            capture_output=True,
            check=True,
        )

        # 2) Extract exact DOM bounding boxes via --dump-dom
        dom_proc = subprocess.run(
            base_flags + ["--dump-dom", file_url],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            check=True,
        )
        m = re.search(r'<meta[^>]*id="__ui_audit_boxes__"[^>]*content="([^"]*)"', dom_proc.stdout)
        boxes = json.loads(html_lib.unescape(m.group(1))) if m else []
        return {
            "id": sid,
            "width": w,
            "height": h,
            "screenshot_path": str(shot_path),
            "boxes": boxes,
        }

    with concurrent.futures.ThreadPoolExecutor(max_workers=max_workers) as pool:
        results = list(pool.map(_run_one, jobs))
    return results


def _render_batch(jobs: List[Dict[str, Any]], output_dir: Path) -> List[Dict[str, Any]]:
    renderer_script = Path(__file__).resolve().parent / "cdp_renderer.mjs"
    tmp_parent = output_dir / "_tmp_cdp"
    tmp_parent.mkdir(parents=True, exist_ok=True)
    try:
        with tempfile.TemporaryDirectory(prefix="batch_", dir=str(tmp_parent)) as tmp_dir_str:
            tmp_dir = Path(tmp_dir_str)
            jobs_file = tmp_dir / "jobs.json"
            results_file = tmp_dir / "results.json"
            jobs_file.write_text(json.dumps(jobs, ensure_ascii=False), encoding="utf-8")

            # Try fast single-session CDP first; automatically fall back to parallel Chrome CLI if blocked
            proc = subprocess.run(
                ["node", str(renderer_script), str(jobs_file), str(results_file)],
                capture_output=True,
                text=True,
                check=False,
            )
            if proc.returncode == 0 and results_file.exists():
                return json.loads(results_file.read_text(encoding="utf-8"))
            return _render_via_chrome_cli(jobs, tmp_dir)
    finally:
        shutil.rmtree(tmp_parent, ignore_errors=True)


def generate_dataset(
    output_dir: Path,
    num_samples: int = 20,
    seed: int = 42,
    clean_ratio: float = 0.2,
    save_vis: bool = True,
) -> Dict[str, Any]:
    rng = random.Random(seed)
    images_dir = output_dir / "images"
    vis_dir = output_dir / "vis"
    images_dir.mkdir(parents=True, exist_ok=True)
    if save_vis:
        vis_dir.mkdir(parents=True, exist_ok=True)

    jobs: List[Dict[str, Any]] = []
    specs_by_id: Dict[str, Dict[str, Any]] = {}

    for i in range(num_samples):
        sample_id = f"ui_{i:04d}"
        page = sample_random_page(rng)
        is_clean = (rng.random() < clean_ratio) if i >= 4 else (i == 3)
        if is_clean:
            num_bugs = 0
        else:
            num_bugs = rng.choices([1, 2, 3], weights=[0.35, 0.45, 0.20])[0]

        mutated_html, bug_specs = inject_bugs(page.html, rng, num_bugs=num_bugs)
        screenshot_path = images_dir / f"{sample_id}.png"

        jobs.append(
            {
                "id": sample_id,
                "html": mutated_html,
                "width": page.viewport[0],
                "height": page.viewport[1],
                "screenshot_path": str(screenshot_path.resolve()),
                "target_groups": [b.target_ids for b in bug_specs],
            }
        )
        specs_by_id[sample_id] = {
            "sample_id": sample_id,
            "template": page.template_name,
            "theme": page.theme_name,
            "viewport": list(page.viewport),
            "bug_specs": bug_specs,
        }

    # Render all samples via CDP (fast batch) or automatic Chrome CLI fallback
    render_results = _render_batch(jobs, output_dir)

    metadata_records: List[Dict[str, Any]] = []
    sft_records: List[Dict[str, Any]] = []
    bug_type_counts: Dict[str, int] = {}

    for res in render_results:
        sid = res["id"]
        meta = specs_by_id[sid]
        bug_specs: List[InjectedBugSpec] = meta["bug_specs"]
        boxes = res["boxes"]

        final_bugs: List[Dict[str, Any]] = []
        for spec, box_info in zip(bug_specs, boxes):
            if box_info is None:
                continue
            final_bugs.append(
                {
                    "bug_type": spec.bug_type,
                    "severity": spec.severity,
                    "bbox_1000": box_info["bbox_1000"],
                    "bbox_px": box_info["bbox_px"],
                    "element": spec.element_desc,
                    "reason": spec.reason,
                    "css_fix": spec.css_fix,
                }
            )
            bug_type_counts[spec.bug_type] = bug_type_counts.get(spec.bug_type, 0) + 1

        # Clean bbox_px out of the LLM target output (keep only normalized bbox_1000)
        llm_bugs = [
            {k: v for k, v in b.items() if k != "bbox_px"}
            for b in final_bugs
        ]
        target_json = _format_target_json(llm_bugs)

        img_path = Path(res["screenshot_path"])
        rel_img = str(img_path.relative_to(output_dir.parent.parent)) if output_dir.parent.parent in img_path.parents else str(img_path)

        if save_vis:
            _draw_vis_overlay(img_path, vis_dir / f"{sid}_vis.png", final_bugs)

        metadata_records.append(
            {
                "id": sid,
                "template": meta["template"],
                "theme": meta["theme"],
                "viewport": meta["viewport"],
                "image": f"images/{sid}.png",
                "vis_image": f"vis/{sid}_vis.png" if save_vis else None,
                "ground_truth": target_json,
            }
        )
        sft_records.append(_to_qwen_vl_record(rel_img, target_json))

    # Write metadata & 80/10/10 train/val/test JSONL splits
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

    summary = {
        "total_samples": n,
        "clean_samples": sum(1 for r in metadata_records if not r["ground_truth"]["has_bugs"]),
        "bug_type_counts": bug_type_counts,
        "splits": {k: len(v) for k, v in splits.items()},
        "output_dir": str(output_dir),
    }
    return summary


def main() -> None:
    parser = argparse.ArgumentParser(description="Generate synthetic UI-Audit multimodal dataset.")
    parser.add_argument("--num-samples", type=int, default=20, help="Total screenshots to generate (default: 20 for quick MVP).")
    parser.add_argument("--output-dir", type=str, default="data/generated", help="Output directory.")
    parser.add_argument("--seed", type=int, default=42, help="Random seed.")
    parser.add_argument("--clean-ratio", type=float, default=0.2, help="Fraction of bug-free negative samples.")
    parser.add_argument("--no-vis", action="store_true", help="Disable ground-truth overlay image saving.")
    args = parser.parse_args()

    summary = generate_dataset(
        output_dir=Path(args.output_dir),
        num_samples=args.num_samples,
        seed=args.seed,
        clean_ratio=args.clean_ratio,
        save_vis=not args.no_vis,
    )
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
