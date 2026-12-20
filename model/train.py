"""Single-device QLoRA training with assistant-only supervision and IoU validation."""

from __future__ import annotations

import argparse
import json
import math
import random
import shutil
import time
from dataclasses import asdict, replace
from datetime import datetime, timezone
from pathlib import Path

from PIL import Image

from eval.compare import predict_sample
from eval.metrics import evaluate
from model.data import (DEVELOPMENT_SPLITS, FORMAL_SPLITS, REPO_ROOT, Sample, check_disjoint,
                        describe_splits, read_split, sha256_file, write_json, write_jsonl)
from model.local_runtime import LocalQwenEngine, load_backbone, load_engine
from model.qwen_io import encode_training, processed_image_size, resize_result
from model.settings import DEFAULT_CONFIG, Settings, load_settings


def attach_lora(model, targets: list[str], config: Settings):
    from peft import LoraConfig, TaskType, get_peft_model

    modules = dict(model.named_modules())
    expected_parameters = sum(config.lora.rank * (modules[name].in_features + modules[name].out_features)
                              for name in targets)
    adapter = LoraConfig(
        task_type=TaskType.CAUSAL_LM, r=config.lora.rank, lora_alpha=config.lora.alpha,
        lora_dropout=config.lora.dropout, bias="none", target_modules=targets,
    )
    model = get_peft_model(model, adapter)
    trainable = {name: parameter for name, parameter in model.named_parameters() if parameter.requires_grad}
    expected_suffixes = {f"{target}.lora_{side}.default.weight" for target in targets for side in ("A", "B")}
    if len(trainable) != len(expected_suffixes) or any(
        sum(name.endswith(suffix) for name in trainable) != 1 for suffix in expected_suffixes
    ):
        raise RuntimeError("unexpected trainable parameters outside language attention LoRA")
    actual_parameters = sum(parameter.numel() for parameter in trainable.values())
    if actual_parameters != expected_parameters:
        raise RuntimeError("trainable LoRA parameter count differs from rank × projection dimensions")
    model.print_trainable_parameters()
    return model, trainable


def validation_key(metrics: dict) -> tuple[float, float, float]:
    overall = metrics["overall"]
    f1 = overall["f1"] if overall["f1"] is not None else -1.0
    normal_fpr = overall["normal"]["false_positive_rate"]
    return f1, -(normal_fpr if normal_fpr is not None else 1.0), overall["valid_rate"]


def check_training_geometry(processor, samples: list[Sample]) -> dict:
    """Reject any unrepresentable target before the first optimizer update."""
    sizes = {}
    for sample in samples:
        row = sample.row
        original = (row["width"], row["height"])
        if original not in sizes:
            sizes[original] = processed_image_size(processor, Image.new("RGB", original))
        try:
            resize_result(row["target"], original, sizes[original], row["rule"])
        except ValueError as exc:
            raise ValueError(f"target geometry failed before training for {sample.id}: {exc}") from exc
    return {f"{width}x{height}": list(size) for (width, height), size in sizes.items()}


def _save_epoch(model, processor, optimizer, scheduler, scaler, checkpoint: Path, metadata: dict,
                epoch: int, update: int, rng: random.Random) -> None:
    import torch

    checkpoint.mkdir()
    model.save_pretrained(checkpoint, safe_serialization=True, save_embedding_layers=False)
    processor.save_pretrained(checkpoint)
    adapter_sha = sha256_file(checkpoint / "adapter_model.safetensors")
    write_json(checkpoint / "training_metadata.json", {**metadata, "adapter_sha256": adapter_sha})
    torch.save({
        "epoch": epoch, "optimizer_updates": update, "optimizer": optimizer.state_dict(),
        "scheduler": scheduler.state_dict(), "scaler": scaler.state_dict(),
        "python_sampler_rng": rng.getstate(), "torch_rng": torch.get_rng_state(),
        "cuda_rng": torch.cuda.get_rng_state(0),
    }, checkpoint / "training_state.pt")


def train(config: Settings, train_samples: list[Sample], val_samples: list[Sample],
          dataset: dict, output: Path, *, smoke: bool, config_sha256: str) -> None:
    import torch
    from transformers import get_cosine_schedule_with_warmup, set_seed

    settings = config.training
    set_seed(settings.seed)
    rng = random.Random(settings.seed)
    backbone, processor, dtype, targets, runtime_meta = load_backbone(config.model, training=True)
    geometry = check_training_geometry(processor, train_samples + val_samples)
    model, trainable = attach_lora(backbone, targets, config)
    del backbone
    parameters = list(trainable.values())
    param_count, total_count = model.get_nb_trainable_parameters()
    initial_adapter = {name: parameter.detach().cpu().clone() for name, parameter in trainable.items()}
    optimizer = torch.optim.AdamW(parameters, lr=settings.learning_rate, weight_decay=settings.weight_decay)
    total_updates = math.ceil(len(train_samples) / settings.gradient_accumulation_steps) * settings.epochs
    warmup = int(total_updates * settings.warmup_ratio)
    scheduler = get_cosine_schedule_with_warmup(optimizer, num_warmup_steps=warmup,
                                                num_training_steps=total_updates)
    scaler = torch.amp.GradScaler("cuda", enabled=dtype == torch.float16)
    live = LocalQwenEngine(model, processor, config.model, dtype, runtime_meta)
    metadata = {
        **runtime_meta, "run_kind": "pilot_smoke" if smoke else "formal",
        "config_sha256": config_sha256, "settings": asdict(config), "dataset": dataset,
        "train_samples": len(train_samples), "validation_samples": len(val_samples),
        "validation_is_training_subset": smoke, "target_modules": targets, "trainable_parameters": param_count,
        "total_parameters": total_count, "planned_optimizer_updates": total_updates, "warmup_updates": warmup,
        "preflight_geometry": geometry,
    }
    write_json(output / "run.json", metadata)
    history = []
    best_key = None
    best_checkpoint = None
    successful_updates = 0
    with (output / "training_steps.jsonl").open("x", encoding="utf-8", newline="\n") as log:
        for epoch in range(1, settings.epochs + 1):
            epoch_start = time.perf_counter()
            order = list(range(len(train_samples)))
            rng.shuffle(order)
            model.train()
            model.get_base_model().model.visual.eval()
            losses = []
            skipped = 0
            start_update = successful_updates
            torch.cuda.reset_peak_memory_stats()
            for offset in range(0, len(order), settings.gradient_accumulation_steps):
                group = order[offset:offset + settings.gradient_accumulation_steps]
                step_start = time.perf_counter()
                optimizer.zero_grad(set_to_none=True)
                group_loss = 0.0
                for index in group:
                    sample = train_samples[index]
                    try:
                        with sample.open_image() as image:
                            batch, _ = encode_training(processor, image, sample.row["rule"], sample.row["target"],
                                                       config.model)
                    except (ValueError, OSError) as exc:
                        raise ValueError(f"training preprocessing failed for {sample.id}: {exc}") from exc
                    batch = batch.to(model.device)
                    with torch.autocast("cuda", dtype=dtype):
                        loss = model(**batch, use_cache=False).loss
                    value = loss.detach().item()
                    if not math.isfinite(value):
                        raise RuntimeError(f"non-finite SFT loss at {sample.id}")
                    scaler.scale(loss / len(group)).backward()
                    group_loss += value
                    losses.append(value)
                    del batch, loss

                scaler.unscale_(optimizer)
                norm = torch.nn.utils.clip_grad_norm_(parameters, settings.max_grad_norm).item()
                lr = optimizer.param_groups[0]["lr"]
                if not math.isfinite(norm):
                    if not scaler.is_enabled():
                        raise RuntimeError("non-finite gradient norm in BF16 training")
                    scaler.update(new_scale=scaler.get_scale() / 2)
                    skipped += 1
                    updated = False
                else:
                    scaler.step(optimizer)
                    scaler.update()
                    scheduler.step()
                    successful_updates += 1
                    updated = True
                    if initial_adapter is not None and lr > 0:
                        changed = any(not torch.equal(initial_adapter[name], parameter.detach().cpu())
                                      for name, parameter in trainable.items())
                        if not changed or norm == 0:
                            raise RuntimeError("first nonzero-LR LoRA update did not change adapter weights")
                        initial_adapter = None
                record = {
                    "epoch": epoch, "optimizer_updates": successful_updates, "batch_images": len(group),
                    "mean_loss": group_loss / len(group), "grad_norm_before_clipping": norm if math.isfinite(norm) else None,
                    "learning_rate": lr, "updated": updated,
                    "elapsed_ms": round((time.perf_counter() - step_start) * 1000),
                    "peak_gpu_memory_bytes": torch.cuda.max_memory_allocated(),
                }
                log.write(json.dumps(record) + "\n")
                log.flush()
                print(f"epoch {epoch} update {successful_updates}/{total_updates} "
                      f"loss={record['mean_loss']:.4f} grad={norm:.3f} updated={updated}", flush=True)

            optimizer.zero_grad(set_to_none=True)
            if successful_updates == start_update:
                raise RuntimeError("no optimizer steps completed during the epoch")
            train_peak = torch.cuda.max_memory_allocated()
            train_elapsed = round((time.perf_counter() - epoch_start) * 1000)
            model.eval()
            val_start = time.perf_counter()
            records = [predict_sample(live, sample) for sample in val_samples]
            metrics, details = evaluate(val_samples, records)
            val_elapsed = round((time.perf_counter() - val_start) * 1000)
            checkpoint = output / f"epoch-{epoch:02d}"
            epoch_summary = {
                "epoch": epoch, "mean_training_loss": sum(losses) / len(losses), "skipped_fp16_updates": skipped,
                "optimizer_updates": successful_updates, "training_ms": train_elapsed,
                "validation_ms": val_elapsed, "training_peak_gpu_memory_bytes": train_peak,
                "validation": metrics["overall"],
            }
            _save_epoch(model, processor, optimizer, scheduler, scaler, checkpoint,
                        {**metadata, **epoch_summary}, epoch, successful_updates, rng)
            write_jsonl(checkpoint / "validation_predictions.jsonl", records)
            write_jsonl(checkpoint / "validation_matches.jsonl", details)
            write_json(checkpoint / "validation_metrics.json", metrics)
            history.append(epoch_summary)
            key = validation_key(metrics)
            if best_key is None or key > best_key:
                best_key, best_checkpoint = key, checkpoint
            write_json(output / "history.json", {"epochs": history, "best_checkpoint": best_checkpoint.name})
            print(f"epoch {epoch}: validation F1@0.5 = {metrics['overall']['f1']}, "
                  f"valid = {metrics['overall']['valid_rate']}", flush=True)
    if initial_adapter is not None:
        raise RuntimeError("no successful nonzero-learning-rate adapter update")
    shutil.copytree(best_checkpoint, output / "best",
                    ignore=shutil.ignore_patterns("training_state.pt", "validation_*.json", "validation_*.jsonl"))
    write_json(output / "run.json", {
        **metadata, "best_checkpoint": best_checkpoint.name, "best_adapter": "best",
        "best_adapter_sha256": sha256_file(output / "best" / "adapter_model.safetensors"),
        "finished_utc": datetime.now(timezone.utc).isoformat(),
    })
    print(f"Best adapter: {output / 'best'}", flush=True)


def check_smoke_reload(config_path: Path, output: Path, samples: list[Sample]) -> None:
    import gc
    import torch

    gc.collect()
    torch.cuda.empty_cache()
    history = json.loads((output / "history.json").read_text(encoding="utf-8"))
    previous = {
        row["id"]: row for row in map(json.loads, (output / history["best_checkpoint"] /
                                                 "validation_predictions.jsonl").read_text(encoding="utf-8").splitlines())
    }
    engine = load_engine("qlora", str(output / "best"), config_path=config_path)
    checks = []
    for count in (0, 1, 2):
        sample = next(item for item in samples if len(item.row["target"]["defects"]) == count)
        current = predict_sample(engine, sample)
        checks.append({"id": sample.id, "before": previous[sample.id], "reloaded": current,
                       "same_status_and_result": (current["status"], current["result"])
                       == (previous[sample.id]["status"], previous[sample.id]["result"])})
    write_json(output / "reload_check.json", checks)
    if not all(check["same_status_and_result"] for check in checks):
        raise RuntimeError("adapter reload changed a smoke prediction; inspect reload_check.json")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, default=DEFAULT_CONFIG)
    parser.add_argument("--output", type=Path, help="New run directory; adapter is written to its best/ subdirectory.")
    parser.add_argument("--epochs", type=int)
    parser.add_argument("--gradient-accumulation-steps", type=int)
    parser.add_argument("--pilot-smoke", action="store_true", help="Small development overfit/reload diagnostic.")
    args = parser.parse_args()
    config = load_settings(args.config)
    overrides = {}
    if args.epochs is not None:
        if args.epochs < 1:
            parser.error("--epochs must be positive")
        overrides["epochs"] = args.epochs
    if args.gradient_accumulation_steps is not None:
        if args.gradient_accumulation_steps < 1:
            parser.error("--gradient-accumulation-steps must be positive")
        overrides["gradient_accumulation_steps"] = args.gradient_accumulation_steps
    config = replace(config, training=replace(config.training, **overrides))
    root = REPO_ROOT / config.data.root
    split_names = DEVELOPMENT_SPLITS if args.pilot_smoke else FORMAL_SPLITS
    splits = {name: read_split(root, name) for name in split_names}
    check_disjoint(splits, formal=not args.pilot_smoke)
    if args.pilot_smoke:
        train_samples = val_samples = [sample for items in splits.values() for sample in items]
    else:
        train_samples, val_samples = splits["train"], splits["val"]
    dataset = describe_splits(root, splits)
    import torch
    if not torch.cuda.is_available():
        parser.error("CUDA unavailable; use model.prepare_data for CPU checks and a CUDA GPU for QLoRA training")
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    prefix = "smoke" if args.pilot_smoke else "qlora"
    output = args.output or REPO_ROOT / config.training.output_dir / f"{prefix}-{stamp}"
    output.mkdir(parents=True, exist_ok=False)
    train(config, train_samples, val_samples, dataset, output, smoke=args.pilot_smoke,
          config_sha256=sha256_file(args.config))
    if args.pilot_smoke:
        check_smoke_reload(args.config, output, val_samples)


if __name__ == "__main__":
    main()
