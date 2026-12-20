"""Load and audit Agent A's Contract v1 dataset without GPU dependencies."""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from PIL import Image

from contracts.validator import parse_strict_json, validate_jsonl_row

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_DATA_ROOT = REPO_ROOT / "agent-a" / "data" / "v1"
FORMAL_SPLITS = ("train", "val", "test")
DEVELOPMENT_SPLITS = ("pilot", "dev_extra")


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


@dataclass(frozen=True)
class Sample:
    split: str
    row: dict[str, Any]
    path: Path
    image_sha256: str | None

    @property
    def id(self) -> str:
        return self.row["id"]

    def open_image(self) -> Image.Image:
        with Image.open(self.path) as source:
            return source.convert("RGB")


def read_split(root: Path, split: str, *, check_images: bool = True) -> list[Sample]:
    """Verify the v1 rows and optionally every PNG's content, dimensions and hash."""
    if split not in FORMAL_SPLITS + DEVELOPMENT_SPLITS:
        raise ValueError(f"Unknown split: {split}")
    manifest = root / f"{split}.jsonl"
    samples: list[Sample] = []
    seen_ids: set[str] = set()
    for line_number, line in enumerate(manifest.read_text(encoding="utf-8").splitlines(), 1):
        if not line.strip():
            continue
        try:
            row = validate_jsonl_row(parse_strict_json(line))
            if row["id"] in seen_ids:
                raise ValueError(f"duplicate id {row['id']}")
            path = root / row["image"]
            image_hash = None
            if check_images:
                if not path.is_file():
                    raise ValueError(f"image missing: {row['image']}; regenerate v1 images as documented by A")
                with Image.open(path) as image:
                    if image.format != "PNG" or image.size != (row["width"], row["height"]):
                        raise ValueError(f"wrong PNG format or dimensions: {row['image']}")
                    image.verify()
                image_hash = sha256_file(path)
        except (ValueError, OSError) as exc:
            raise ValueError(f"{manifest.name}:{line_number}: {exc}") from exc
        seen_ids.add(row["id"])
        samples.append(Sample(split, row, path, image_hash))
    if not samples:
        raise ValueError(f"empty split: {manifest.name}")
    return samples


def check_disjoint(splits: dict[str, list[Sample]], *, formal: bool) -> None:
    """Reject cross-split ID/image leaks. Formal splits must also have unique families."""
    owners: dict[tuple[str, str], str] = {}
    for split, samples in splits.items():
        for sample in samples:
            fields = [("id", sample.id), ("path", sample.row["image"])]
            if sample.image_sha256:
                fields.append(("image hash", sample.image_sha256))
            if formal:
                fields.append(("family", sample.row["family"]))
            for kind, value in fields:
                owner = owners.setdefault((kind, value), split)
                if owner != split:
                    raise ValueError(f"{kind} {value} appears in both {owner} and {split}")


def describe_splits(root: Path, splits: dict[str, list[Sample]]) -> dict[str, Any]:
    generator_manifest = root / "splits.json"
    generated_files = {}
    if generator_manifest.is_file():
        generated_files = json.loads(generator_manifest.read_text(encoding="utf-8")).get("files", {})
    result = {}
    for split, samples in splits.items():
        image_digest = None
        if all(sample.image_sha256 for sample in samples):
            digest = hashlib.sha256()
            for sample in sorted(samples, key=lambda sample: sample.id):
                digest.update(f"{sample.id}:{sample.image_sha256}\n".encode("utf-8"))
            image_digest = digest.hexdigest()
        manifest = root / f"{split}.jsonl"
        lf_hash = hashlib.sha256(manifest.read_bytes().replace(b"\r\n", b"\n")).hexdigest()
        expected = generated_files.get(manifest.name)
        if expected and (expected["sha256"] != lf_hash or expected["count"] != len(samples)):
            raise ValueError(f"{manifest.name} does not match Agent A's recorded split manifest")
        result[split] = {
            "count": len(samples),
            "families": sorted({sample.row["family"] for sample in samples}),
            "normal": sum(not sample.row["target"]["defects"] for sample in samples),
            "defects": sum(len(sample.row["target"]["defects"]) for sample in samples),
            "manifest_sha256": sha256_file(manifest),
            "manifest_lf_sha256": lf_hash,
            "images_sha256": image_digest,
        }
    return result


def dataset_matches(recorded: dict, current: dict) -> bool:
    """Compare split contents across LF/CRLF checkouts, accepting older byte-hash-only reports."""
    for split, summary in current.items():
        previous = recorded.get(split)
        if not previous:
            return False
        fields = ("count", "families", "normal", "defects", "images_sha256")
        manifest_key = "manifest_lf_sha256" if "manifest_lf_sha256" in previous else "manifest_sha256"
        if any(previous.get(key) != summary.get(key) for key in (*fields, manifest_key)):
            return False
    return True


def write_json(path: Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def write_jsonl(path: Path, rows: list[dict[str, Any]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8", newline="\n") as handle:
        for row in rows:
            handle.write(json.dumps(row, ensure_ascii=False, separators=(",", ":")) + "\n")
