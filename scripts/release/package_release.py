"""Build clean UI-Audit submission archive (< 200,000,000 bytes) with path & extraction audit."""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
import tempfile
import zipfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
MAX_ARCHIVE_BYTES = 200_000_000

EXCLUDED_DIRS = {
    ".git",
    ".venv",
    "venv",
    "node_modules",
    "__pycache__",
    ".pytest_cache",
    ".mypy_cache",
    ".ruff_cache",
    ".tmp",
    "dist",
    "runs",
    "checkpoints",
}

EXCLUDED_SUFFIXES = {
    ".pyc",
    ".pyo",
    ".safetensors",
    ".bin",
    ".pt",
    ".pth",
    ".gguf",
    ".DS_Store",
}

TEXT_SUFFIXES = {
    ".py",
    ".js",
    ".cjs",
    ".mjs",
    ".html",
    ".css",
    ".json",
    ".jsonl",
    ".md",
    ".txt",
    ".yaml",
    ".yml",
    ".ini",
    ".toml",
}

_ABS_PATH_RE = re.compile(r"(?:/Users/|/home/|C:\\\\Users\\\\)[^\s\"'`>]+")


def _is_excluded(rel: Path) -> bool:
    parts = rel.parts
    if any(part in EXCLUDED_DIRS for part in parts):
        return True
    if rel.name == ".env" or (rel.name.startswith(".env.") and rel.name != ".env.example"):
        return True
    if rel.name == ".DS_Store" or rel.suffix in EXCLUDED_SUFFIXES:
        return True
    # Exclude bulk generated v1 dataset images/evidence (~480 MB) while keeping pilot p0001..p0012
    rel_posix = rel.as_posix()
    if rel_posix.startswith("agent-a/data/v1/images/d") and rel_posix.endswith(".png"):
        return True
    if rel_posix.startswith("agent-a/data/v1/evidence/d"):
        return True
    if rel_posix.startswith("agent-a/data/v1_run_"):
        return True
    return False


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def collect_files(repo_root: Path = REPO_ROOT) -> list[Path]:
    files: list[Path] = []
    for item in sorted(repo_root.rglob("*")):
        if not item.is_file():
            continue
        rel = item.relative_to(repo_root)
        if _is_excluded(rel):
            continue
        files.append(item)
    return files


def scan_for_absolute_paths(files: list[Path], repo_root: Path = REPO_ROOT) -> list[dict[str, str]]:
    """Audit Agent C authored files for leaked machine-specific absolute paths."""
    findings: list[dict[str, str]] = []
    for path in files:
        rel = path.relative_to(repo_root).as_posix()
        # Do not alter or fail on historical doc references inside agent-a/, audit C & root files
        if rel.startswith("agent-a/") or rel == "scripts/release/package_release.py":
            continue
        if path.suffix.lower() not in TEXT_SUFFIXES:
            continue
        text = path.read_text(encoding="utf-8", errors="ignore")
        for match in _ABS_PATH_RE.findall(text):
            findings.append({"file": rel, "match": match})
    return findings


def main() -> int:
    parser = argparse.ArgumentParser(description="Package UI-Audit submission zip safely")
    parser.add_argument("--dry-run", action="store_true", help="Audit files and size without writing zip")
    parser.add_argument("--output", default="dist/ui-audit-submission.zip")
    args = parser.parse_args()

    files = collect_files(REPO_ROOT)
    total_raw_bytes = sum(p.stat().st_size for p in files)
    path_leaks = scan_for_absolute_paths(files, REPO_ROOT)
    if path_leaks:
        print(f"ERROR: Found leaked machine-specific absolute paths: {path_leaks}", file=sys.stderr)
        return 1

    if args.dry_run:
        summary = {
            "mode": "dry-run",
            "file_count": len(files),
            "uncompressed_bytes": total_raw_bytes,
            "limit_bytes": MAX_ARCHIVE_BYTES,
            "within_limit": total_raw_bytes < MAX_ARCHIVE_BYTES,
            "absolute_path_leaks": len(path_leaks),
        }
        print(json.dumps(summary, ensure_ascii=False, indent=2))
        return 0 if total_raw_bytes < MAX_ARCHIVE_BYTES else 1

    out_zip = (REPO_ROOT / args.output).resolve()
    out_zip.parent.mkdir(parents=True, exist_ok=True)
    checksum_lines: list[str] = []

    with zipfile.ZipFile(out_zip, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
        for path in files:
            rel = path.relative_to(REPO_ROOT).as_posix()
            zf.write(path, arcname=rel)
            checksum_lines.append(f"{_sha256_file(path)}  {rel}")

    archive_bytes = out_zip.stat().st_size
    if archive_bytes >= MAX_ARCHIVE_BYTES:
        print(
            f"ERROR: Archive size {archive_bytes} bytes >= {MAX_ARCHIVE_BYTES} bytes",
            file=sys.stderr,
        )
        return 1

    # Clean extraction verification
    with tempfile.TemporaryDirectory() as tmpdir:
        with zipfile.ZipFile(out_zip, "r") as zf:
            zf.extractall(tmpdir)
        extracted_root = Path(tmpdir)
        for required in ("README.md", "contracts/validator.py", "app/main.py"):
            if not (extracted_root / required).is_file():
                print(f"ERROR: Extracted archive missing {required}", file=sys.stderr)
                return 1

    sums_path = out_zip.parent / "SHA256SUMS.txt"
    sums_path.write_text("\n".join(checksum_lines) + "\n", encoding="utf-8")

    manifest = {
        "archive": str(out_zip.relative_to(REPO_ROOT)),
        "archive_sha256": _sha256_file(out_zip),
        "archive_bytes": archive_bytes,
        "limit_bytes": MAX_ARCHIVE_BYTES,
        "file_count": len(files),
        "extraction_verified": True,
    }
    (out_zip.parent / "package_manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    print(json.dumps(manifest, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
