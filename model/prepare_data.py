"""Validate v1 manifests, optionally verifying RGB processing and SFT token supervision."""

from __future__ import annotations

import argparse
import hashlib
import importlib.metadata
import json
from pathlib import Path

from model.data import (DEFAULT_DATA_ROOT, DEVELOPMENT_SPLITS, FORMAL_SPLITS, check_disjoint,
                        describe_splits, read_split, write_json)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-root", type=Path, default=DEFAULT_DATA_ROOT)
    parser.add_argument("--splits", nargs="+", choices=FORMAL_SPLITS + DEVELOPMENT_SPLITS,
                        default=list(DEVELOPMENT_SPLITS))
    parser.add_argument("--manifest-only", action="store_true", help="Verify rows and split separation without PNGs.")
    parser.add_argument("--processor", action="store_true", help="Run the real Qwen processor and label mask on CPU.")
    parser.add_argument("--config", type=Path)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    if len(set(args.splits)) != len(args.splits):
        parser.error("each split can be selected only once")
    if args.processor and args.manifest_only:
        parser.error("--processor requires the source images")
    if args.processor and "test" in args.splits:
        parser.error("processor preparation uses development, training or validation images")

    splits = {name: read_split(args.data_root, name, check_images=not args.manifest_only) for name in args.splits}
    check_disjoint(splits, formal=False)
    check_disjoint({name: rows for name, rows in splits.items() if name in FORMAL_SPLITS}, formal=True)
    report = {
        "manifest_only": args.manifest_only,
        "dataset": describe_splits(args.data_root, splits),
    }
    if args.processor:
        from model.qwen_io import encode_training, load_processor, prompt_hash
        from model.settings import DEFAULT_CONFIG, load_settings

        settings = load_settings(args.config or DEFAULT_CONFIG).model
        processor = load_processor(settings)
        report["prompt_sha256"] = prompt_hash()
        report["processor"] = {
            "model": settings.name, "revision": settings.revision, "use_fast": False,
            "min_pixels": settings.min_pixels, "max_pixels": settings.max_pixels,
            "patch_size": processor.image_processor.patch_size, "merge_size": processor.image_processor.merge_size,
            "packages": {name: importlib.metadata.version(name)
                         for name in ("transformers", "torch", "tokenizers", "Pillow")},
        }
        observations = []
        for rows in splits.values():
            for sample in rows:
                with sample.open_image() as image:
                    batch, info = encode_training(processor, image, sample.row["rule"], sample.row["target"], settings)
                info["pixel_values_sha256"] = hashlib.sha256(batch["pixel_values"].numpy().tobytes()).hexdigest()
                observations.append({"id": sample.id, "split": sample.split, **info})
                print(f"{sample.id}: {info['original_size']} -> {info['processed_size']}; "
                      f"{info['supervised_tokens']} supervised tokens", flush=True)
        report["processor_examples"] = observations
    if args.output:
        write_json(args.output, report)
    print(json.dumps(report["dataset"], ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
