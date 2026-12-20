"""Paired first-attempt evaluation for OpenRouter proxies or one local Qwen base."""

from __future__ import annotations

import argparse
import csv
import gc
import json
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from contracts.validator import ContractValidationError, sort_defects, validate_result
from eval.metrics import evaluate
from model.data import (DEFAULT_DATA_ROOT, DEVELOPMENT_SPLITS, FORMAL_SPLITS, Sample,
                        check_disjoint, dataset_matches, describe_splits, read_split, sha256_file, write_json, write_jsonl)
from model.runtime import InvalidOutputError, ModelUnavailableError

MODES = ("base", "qlora")


def predict_sample(engine: Any, sample: Sample) -> dict:
    """Every manifest row gets an auditable record; the engine receives only pixels and rule."""
    row = sample.row
    with sample.open_image() as image:
        start = time.perf_counter()
        result = None
        status, failure = "valid", None
        try:
            result = engine.predict(image, rule=row["rule"])
            validate_result(result, width=row["width"], height=row["height"], rule=row["rule"])
            result = {"defects": sort_defects(result["defects"])}
        except (InvalidOutputError, ContractValidationError):
            status, failure = "invalid_output", "invalid_structure"
        except ModelUnavailableError:
            status, failure = "unavailable", "service_or_inference"
        elapsed = round((time.perf_counter() - start) * 1000)

    trace = dict(getattr(engine, "last_trace", {}))
    trace.setdefault("raw_text", None)
    if status != "valid":
        result = None
        failure = trace.pop("failure_reason", None) or failure
        if status == "unavailable" and trace.get("http_status"):
            failure = f"http_{trace['http_status']}"
    else:
        trace.pop("failure_reason", None)
    return {
        "id": sample.id, "split": sample.split, "status": status, "failure_reason": failure,
        "result": result, "elapsed_ms": elapsed, **trace,
    }


def _run_mode(args: argparse.Namespace, mode: str, samples: list[Sample], output: Path) -> dict:
    if args.backend == "openrouter":
        from model.runtime import load_engine
        engine = load_engine(mode)
    else:
        from model.local_runtime import load_engine
        engine = load_engine(mode, adapter_dir=str(args.adapter) if mode == "qlora" else None,
                             config_path=args.config)

    model_meta = {"model": engine.model_name, **getattr(engine, "metadata", {})}
    directory = output / mode
    directory.mkdir()
    records = []
    with (directory / "predictions.jsonl").open("x", encoding="utf-8", newline="\n") as handle:
        for index, sample in enumerate(samples, 1):
            record = predict_sample(engine, sample)
            records.append(record)
            handle.write(json.dumps(record, ensure_ascii=False, separators=(",", ":")) + "\n")
            handle.flush()
            print(f"[{mode}] {index}/{len(samples)} {sample.id}: {record['status']} "
                  f"{record['elapsed_ms']} ms", flush=True)
    del engine
    if args.backend == "local":
        import torch
        gc.collect()
        torch.cuda.empty_cache()
    return model_meta


def score_run(samples: list[Sample], output: Path) -> dict:
    """Re-score stored first responses without querying any model."""
    combined = {}
    failure_lines = ["# First-attempt failure cases", ""]
    for mode in MODES:
        directory = output / mode
        records = [json.loads(line) for line in (directory / "predictions.jsonl").read_text(encoding="utf-8").splitlines()
                   if line.strip()]
        metrics, details = evaluate(samples, records)
        combined[mode] = metrics
        write_json(directory / "metrics.json", metrics)
        write_jsonl(directory / "matches.jsonl", details)
        failure_lines.extend([f"## {mode}", "", "| ID | Status | Reason | FP | FN |",
                              "|---|---|---|---:|---:|"])
        for item in details:
            if item["status"] != "valid" or item["fp"] or item["fn"]:
                failure_lines.append(f"| {item['id']} | {item['status']} | {item['failure_reason'] or 'localization'} "
                                     f"| {item['fp']} | {item['fn']} |")
        failure_lines.append("")
    write_json(output / "metrics.json", combined)
    (output / "failure_cases.md").write_text("\n".join(failure_lines), encoding="utf-8")
    with (output / "by_class.csv").open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=["mode", "type", "tp", "fp", "fn", "precision", "recall", "f1"])
        writer.writeheader()
        for mode, metrics in combined.items():
            for category, values in metrics["by_class"].items():
                writer.writerow({"mode": mode, "type": category, **values})
    return combined


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--backend", choices=("local", "openrouter"), default="local")
    parser.add_argument("--data-root", type=Path, default=DEFAULT_DATA_ROOT)
    parser.add_argument("--splits", nargs="+", choices=FORMAL_SPLITS + DEVELOPMENT_SPLITS)
    parser.add_argument("--split", type=Path, help="Alternative single manifest path, e.g. agent-a/data/v1/val.jsonl")
    parser.add_argument("--adapter", type=Path, default=Path("runs/best"))
    parser.add_argument("--config", type=Path, default=Path("configs/model/qlora.yaml"))
    parser.add_argument("--output", type=Path)
    parser.add_argument("--frozen", action="store_true", help="Confirm the formal test set is ready for the final run.")
    parser.add_argument("--rescore", action="store_true", help="Re-score existing --output without inference.")
    args = parser.parse_args()
    if args.split and args.splits:
        parser.error("--split and --splits are mutually exclusive")
    if args.split:
        args.data_root, args.splits = args.split.parent, [args.split.stem]
    if not args.splits:
        args.splits = ["pilot", "dev_extra"] if args.backend == "openrouter" else ["val"]
    if len(set(args.splits)) != len(args.splits):
        parser.error("each split can be selected only once")
    if "train" in args.splits:
        parser.error("comparison uses development, validation or held-out test images")
    if "test" in args.splits and (not args.frozen or args.backend != "local" or args.splits != ["test"]):
        parser.error("formal test requires --backend local --splits test --frozen")
    if args.backend == "local" and not args.rescore and not (args.adapter / "adapter_config.json").is_file():
        parser.error("local comparison requires a trained adapter directory")

    root = args.data_root.resolve()
    splits = {name: read_split(root, name) for name in args.splits}
    check_disjoint(splits, formal=all(name in FORMAL_SPLITS for name in splits))
    samples = [sample for items in splits.values() for sample in items]
    dataset = describe_splits(root, splits)
    if args.backend == "local" and not args.rescore and any(name in FORMAL_SPLITS for name in args.splits):
        adapter_meta = json.loads((args.adapter / "training_metadata.json").read_text(encoding="utf-8"))
        if adapter_meta["run_kind"] != "formal" or not dataset_matches(adapter_meta["dataset"], dataset):
            parser.error("formal comparison requires the trained formal adapter and the exact held-out dataset")
    if args.rescore:
        if not args.output:
            parser.error("--rescore requires --output")
        output = args.output
        metadata = json.loads((output / "run.json").read_text(encoding="utf-8"))
        if set(metadata["dataset"]) != set(dataset) or not dataset_matches(metadata["dataset"], dataset):
            parser.error("dataset content differs from the original evaluation")
    else:
        now = datetime.now(timezone.utc)
        output = args.output or Path("runs") / f"compare-{now.strftime('%Y%m%dT%H%M%S%fZ')}"
        output.mkdir(parents=True, exist_ok=False)
        metadata = {
            "started_utc": now.isoformat(), "backend": args.backend, "dataset": dataset,
            "first_attempt_only": True, "temperature": 0 if args.backend == "openrouter" else None,
            "output_limit": 1200 if args.backend == "openrouter" else "from model configuration",
            "run_kind": "temporary_api_model_comparison" if args.backend == "openrouter" else "same_base_adapter_comparison",
            "execution": "two_independent_mode_workers" if args.backend == "openrouter" else "sequential_modes",
            "models": {},
        }
        if args.backend == "local":
            metadata["config_sha256"] = sha256_file(args.config)
            metadata["frozen"] = args.frozen
        write_json(output / "run.json", metadata)
        write_jsonl(output / "truth.jsonl", [
            {**sample.row, "split": sample.split, "image_sha256": sample.image_sha256} for sample in samples
        ])
        if args.backend == "openrouter":
            with ThreadPoolExecutor(max_workers=2) as pool:
                tasks = {mode: pool.submit(_run_mode, args, mode, samples, output) for mode in MODES}
                metadata["models"] = {mode: task.result() for mode, task in tasks.items()}
        else:
            metadata["models"] = {mode: _run_mode(args, mode, samples, output) for mode in MODES}
        metadata["finished_utc"] = datetime.now(timezone.utc).isoformat()
        write_json(output / "run.json", metadata)

    metrics = score_run(samples, output)
    for mode, result in metrics.items():
        print(f"{mode}: {json.dumps(result['overall'], ensure_ascii=False)}")
    print(f"Saved to {output}")


if __name__ == "__main__":
    main()
