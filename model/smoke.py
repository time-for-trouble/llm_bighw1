"""Run a few real local inferences before starting a longer model experiment."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from eval.compare import predict_sample
from model.data import DEFAULT_DATA_ROOT, read_split, write_jsonl
from model.local_runtime import load_engine
from model.settings import DEFAULT_CONFIG


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, default=DEFAULT_DATA_ROOT / "pilot.jsonl")
    parser.add_argument("--mode", choices=("base", "qlora"), default="base")
    parser.add_argument("--adapter", type=Path)
    parser.add_argument("--config", type=Path, default=DEFAULT_CONFIG)
    parser.add_argument("--limit", type=int, default=1)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    if args.limit < 1:
        parser.error("--limit must be positive")
    if args.input.stem == "test":
        parser.error("use eval.compare --frozen for the formal test split")
    if (args.mode == "qlora") != (args.adapter is not None):
        parser.error("only qlora mode requires --adapter")
    samples = read_split(args.input.parent, args.input.stem)[:args.limit]
    engine = load_engine(args.mode, str(args.adapter) if args.adapter else None, config_path=args.config)
    records = [predict_sample(engine, sample) for sample in samples]
    if args.output:
        write_jsonl(args.output, records)
    for row in records:
        print(json.dumps(row, ensure_ascii=False))


if __name__ == "__main__":
    main()
