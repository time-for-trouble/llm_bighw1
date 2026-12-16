"""
Batch HTML & Real UI Benchmark Fetcher for UI-Audit.

Fetches diverse, real-world standalone HTML/CSS webpages for automatic UI bug injection:
  1. Design2Code (`SALT-NLP/Design2Code-hf`, 484 real-world standalone webpages)
  2. WebSight    (`HuggingFaceM4/WebSight`, streaming modern HTML/Tailwind pages)
  3. OwlEye      (`franklinbill/OwlEye`, real crowd-tested mobile App UI bug screenshots for OOD eval)

Transport strategy (works with or without `datasets` package, supports China HF mirror):
  - Method A: HuggingFace `datasets` streaming (fast, respects HF_ENDPOINT / --mirror)
  - Method B: Zero-dependency REST fallback via HuggingFace Datasets Server API (`/rows`)

Examples:
  # Fetch 200 real webpages from Design2Code (with China mirror)
  python -m data_gen.fetch_html_corpus --source design2code --limit 200 --mirror

  # Stream 500 modern HTML/Tailwind pages from WebSight
  python -m data_gen.fetch_html_corpus --source websight --limit 500 --mirror

  # Fetch combined diverse corpus (300 Design2Code + 500 WebSight)
  python -m data_gen.fetch_html_corpus --source all --limit 800 --mirror

  # Download OwlEye real-world App UI bug benchmark repository (for OOD evaluation)
  python -m data_gen.fetch_html_corpus --source owleye
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import subprocess
import time
from pathlib import Path
from typing import Dict, Iterator, List, Optional, Tuple

import requests


HF_DATASETS = {
    "design2code": {
        "repo_id": "SALT-NLP/Design2Code-hf",
        "config": "default",
        "split": "train",
        "html_col": "text",
    },
    "websight": {
        "repo_id": "HuggingFaceM4/WebSight",
        "config": "v0.2",
        "split": "train",
        "html_col": "text",
    },
}

OWLEYE_REPO_URL = "https://github.com/franklinbill/OwlEye.git"


_BLOCKED_KEYWORDS = (
    "incel", "porn", "xxx", "casino", "gambling", "adult video", "escort",
)


def _is_valid_html(html: str) -> bool:
    if not isinstance(html, str):
        return False
    s = html.strip()
    if len(s) < 250 or len(s) > 400_000:
        return False
    low = s.lower()
    if any(k in low for k in _BLOCKED_KEYWORDS):
        return False
    return ("<html" in low or "<body" in low or "<div" in low) and ("</" in low)


def _iter_via_hf_datasets(
    repo_id: str,
    config: str,
    split: str,
    html_col: str,
    limit: int,
    use_mirror: bool,
) -> Iterator[Tuple[str, str]]:
    if use_mirror and not os.getenv("HF_ENDPOINT"):
        os.environ["HF_ENDPOINT"] = "https://hf-mirror.com"

    from datasets import load_dataset  # type: ignore

    ds_kwargs = {"split": split, "streaming": True}
    if config and config != "default":
        ds = load_dataset(repo_id, config, **ds_kwargs)
    else:
        ds = load_dataset(repo_id, **ds_kwargs)

    yielded = 0
    for idx, row in enumerate(ds):
        html = row.get(html_col) or row.get("html") or row.get("code") or ""
        if _is_valid_html(html):
            yield f"{idx:06d}", html
            yielded += 1
            if yielded >= limit:
                break


def _iter_via_datasets_server_api(
    repo_id: str,
    config: str,
    split: str,
    html_col: str,
    limit: int,
    use_mirror: bool,
) -> Iterator[Tuple[str, str]]:
    """
    Zero-dependency fallback using HuggingFace Datasets Server HTTP API.
    Note: Datasets Server API serves paginated rows (max 100 per call).
    """
    endpoints = [
        "https://datasets-server.huggingface.co/rows",
    ]
    if use_mirror:
        endpoints = [
            "https://hf-mirror.com/api/datasets-server/rows",
            "https://datasets-server.huggingface.co/rows",
        ]

    # Auto-detect valid split if 'train' isn't the split name
    yielded = 0
    offset = 0
    batch_size = 50
    session = requests.Session()
    session.headers.update({"User-Agent": "UI-Audit-Dataset-Fetcher/1.0"})

    active_endpoint: Optional[str] = None
    active_split = split
    active_config = config

    while yielded < limit:
        params = {
            "dataset": repo_id,
            "config": active_config,
            "split": active_split,
            "offset": offset,
            "length": min(batch_size, max(20, (limit - yielded) * 2)),
        }
        resp = None
        last_err = None
        cand_endpoints = [active_endpoint] if active_endpoint else endpoints
        for ep in cand_endpoints:
            try:
                r = session.get(ep, params=params, timeout=30)
                if r.status_code == 404 or r.status_code == 422:
                    # Try querying /splits to auto-discover config/split name
                    splits_url = ep.rsplit("/rows", 1)[0] + "/splits"
                    sr = session.get(splits_url, params={"dataset": repo_id}, timeout=20)
                    if sr.status_code == 200:
                        splits_list = sr.json().get("splits", [])
                        if splits_list:
                            active_config = splits_list[0]["config"]
                            active_split = splits_list[0]["split"]
                            params["config"] = active_config
                            params["split"] = active_split
                            r = session.get(ep, params=params, timeout=30)
                if r.status_code == 200:
                    resp = r
                    active_endpoint = ep
                    break
                last_err = f"HTTP {r.status_code}: {r.text[:200]}"
            except Exception as exc:
                last_err = str(exc)

        if resp is None:
            raise RuntimeError(
                f"无法拉取 {repo_id} (最后错误: {last_err})。\n"
                "提示：如果当前网络访问 HuggingFace 受限，请安装 `pip install datasets` 并设置 "
                "`$env:HF_ENDPOINT='https://hf-mirror.com'` 后重试。"
            )

        data = resp.json()
        rows = data.get("rows", [])
        if not rows:
            break

        for item in rows:
            row_idx = item.get("row_idx", offset)
            row_data = item.get("row", {})
            html = row_data.get(html_col) or row_data.get("html") or row_data.get("code") or ""
            if _is_valid_html(html):
                yield f"{row_idx:06d}", html
                yielded += 1
                if yielded >= limit:
                    break

        offset += len(rows)
        if len(rows) < params["length"]:
            break
        time.sleep(0.25)


def fetch_source(
    source_key: str,
    out_dir: Path,
    limit: int,
    use_mirror: bool = False,
) -> List[Dict[str, str]]:
    cfg = HF_DATASETS[source_key]
    repo_id = cfg["repo_id"]
    sub_dir = out_dir / source_key
    sub_dir.mkdir(parents=True, exist_ok=True)

    print(f"[Fetch] 正在从 {repo_id} 拉取最多 {limit} 份 HTML 页面...")
    try:
        import datasets  # noqa: F401

        iterator = _iter_via_hf_datasets(
            repo_id=repo_id,
            config=cfg["config"],
            split=cfg["split"],
            html_col=cfg["html_col"],
            limit=limit,
            use_mirror=use_mirror,
        )
        print("[Fetch] 使用 HuggingFace `datasets` 流式拉取模式")
    except ImportError:
        iterator = _iter_via_datasets_server_api(
            repo_id=repo_id,
            config=cfg["config"],
            split=cfg["split"],
            html_col=cfg["html_col"],
            limit=limit,
            use_mirror=use_mirror,
        )
        print("[Fetch] 未安装 `datasets`，自动使用零依赖 Datasets Server HTTP API 拉取")

    seen_hashes = set()
    saved: List[Dict[str, str]] = []
    for row_id, html in iterator:
        digest = hashlib.md5(html.encode("utf-8", errors="ignore")).hexdigest()
        if digest in seen_hashes:
            continue
        seen_hashes.add(digest)
        fname = f"{source_key}_{row_id}.html"
        fpath = sub_dir / fname
        fpath.write_text(html, encoding="utf-8")
        saved.append(
            {
                "id": f"{source_key}_{row_id}",
                "source": source_key,
                "repo": repo_id,
                "path": str(fpath.relative_to(out_dir)).replace("\\", "/"),
                "chars": len(html),
            }
        )
        if len(saved) % 25 == 0:
            print(f"  -> 已保存 {len(saved)}/{limit} 份 {source_key} 页面")

    print(f"[Fetch] 完成 {source_key}: 共保存 {len(saved)} 份去重 HTML 至 {sub_dir}")
    return saved


def fetch_owleye(out_dir: Path) -> None:
    target = out_dir / "OwlEye"
    if target.exists():
        print(f"[OwlEye] 目录已存在: {target}")
        return
    out_dir.mkdir(parents=True, exist_ok=True)
    print(f"[OwlEye] 正在浅克隆真实 App UI 缺陷评测集 {OWLEYE_REPO_URL} ...")
    subprocess.run(
        ["git", "clone", "--depth", "1", OWLEYE_REPO_URL, str(target)],
        check=True,
    )
    print(f"[OwlEye] 克隆完成！请解压 {target / 'Dataset' / 'bug-crowd.rar'} 用于真实世界泛化测试。")


def main() -> None:
    parser = argparse.ArgumentParser(description="Fetch real-world HTML/CSS corpora for UI-Audit.")
    parser.add_argument(
        "--source",
        type=str,
        default="design2code",
        choices=["design2code", "websight", "all", "owleye"],
        help="Dataset source to fetch.",
    )
    parser.add_argument("--limit", type=int, default=200, help="Max HTML pages to fetch.")
    parser.add_argument("--output-dir", type=str, default="data/raw_html", help="Output directory for HTML corpus.")
    parser.add_argument("--mirror", action="store_true", help="Prefer China HF mirror (hf-mirror.com).")
    args = parser.parse_args()

    out_dir = Path(args.output_dir)
    if args.source == "owleye":
        fetch_owleye(Path("data/benchmarks"))
        return

    out_dir.mkdir(parents=True, exist_ok=True)
    manifest: List[Dict[str, str]] = []
    if args.source == "all":
        d2c_limit = min(400, max(50, args.limit // 2))
        ws_limit = max(50, args.limit - d2c_limit)
        manifest.extend(fetch_source("design2code", out_dir, d2c_limit, use_mirror=args.mirror))
        manifest.extend(fetch_source("websight", out_dir, ws_limit, use_mirror=args.mirror))
    else:
        manifest.extend(fetch_source(args.source, out_dir, args.limit, use_mirror=args.mirror))

    manifest_path = out_dir / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[Done] 语料清单已写入 {manifest_path} (总计 {len(manifest)} 份 HTML)")


if __name__ == "__main__":
    main()
