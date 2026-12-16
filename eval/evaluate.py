"""
Quantitative Evaluation & Ablation Benchmark for UI-Audit.

Computes metrics required for the final project report:
  1. JSON Schema Validity Rate (%)
  2. Clean-Page False Positive Rate (FPR %)
  3. Bug Detection Precision, Recall, Micro-F1 & Macro-F1 (matched by class + IoU threshold)
  4. Localization Mean IoU (mIoU) on matched bugs
  5. Inference Latency (avg ms / p95 ms)

Usage:
  # Run built-in smoke benchmark against generated metadata:
  python eval/evaluate.py --metadata data/generated/metadata.json --mode heuristic

  # Evaluate real local Qwen2.5-VL-3B (Zero-shot vs. LoRA):
  python eval/evaluate.py --metadata data/generated/metadata.json --mode qwen_vl --model-name Qwen/Qwen2.5-VL-3B-Instruct
  python eval/evaluate.py --metadata data/generated/metadata.json --mode qwen_vl --model-name Qwen/Qwen2.5-VL-3B-Instruct --lora-path outputs/qwen25vl-ui-audit-lora
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any, Dict, List, Tuple

PROJECT_ROOT = Path(__file__).resolve().parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from data_gen.bug_injector import BUG_TYPES


def compute_iou(box_a: List[float], box_b: List[float]) -> float:
    ax1, ay1, ax2, ay2 = box_a
    bx1, by1, bx2, by2 = box_b
    ix1, iy1 = max(ax1, bx1), max(ay1, by1)
    ix2, iy2 = min(ax2, bx2), min(ay2, by2)
    inter = max(0.0, ix2 - ix1) * max(0.0, iy2 - iy1)
    area_a = max(0.0, ax2 - ax1) * max(0.0, ay2 - ay1)
    area_b = max(0.0, bx2 - bx1) * max(0.0, by2 - by1)
    union = area_a + area_b - inter
    return (inter / union) if union > 0 else 0.0


def match_predictions(
    gt_bugs: List[Dict[str, Any]],
    pred_bugs: List[Dict[str, Any]],
    iou_threshold: float = 0.3,
) -> Tuple[int, int, int, List[float], Dict[str, Dict[str, int]]]:
    """Greedy class-aware IoU matching between ground-truth and predicted bugs."""
    used_gt = set()
    tp = 0
    matched_ious: List[float] = []
    per_class: Dict[str, Dict[str, int]] = {c: {"tp": 0, "fp": 0, "fn": 0} for c in BUG_TYPES}

    for pred in pred_bugs:
        ptype = pred.get("bug_type", "")
        pbbox = pred.get("bbox_1000")
        if not isinstance(pbbox, list) or len(pbbox) != 4:
            if ptype in per_class:
                per_class[ptype]["fp"] += 1
            continue

        best_idx = -1
        best_iou = 0.0
        for idx, gt in enumerate(gt_bugs):
            if idx in used_gt:
                continue
            if gt["bug_type"] != ptype:
                continue
            iou = compute_iou(pbbox, gt["bbox_1000"])
            if iou >= iou_threshold and iou > best_iou:
                best_iou = iou
                best_idx = idx

        if best_idx >= 0:
            used_gt.add(best_idx)
            tp += 1
            matched_ious.append(best_iou)
            if ptype in per_class:
                per_class[ptype]["tp"] += 1
        else:
            if ptype in per_class:
                per_class[ptype]["fp"] += 1

    for idx, gt in enumerate(gt_bugs):
        if idx not in used_gt and gt["bug_type"] in per_class:
            per_class[gt["bug_type"]]["fn"] += 1

    fp = len(pred_bugs) - tp
    fn = len(gt_bugs) - tp
    return tp, fp, fn, matched_ious, per_class


def evaluate_records(
    records: List[Dict[str, Any]],
    predictions: List[Dict[str, Any]],
    iou_threshold: float = 0.3,
) -> Dict[str, Any]:
    total = len(records)
    json_valid = 0
    clean_total = 0
    clean_fp = 0
    total_tp = total_fp = total_fn = 0
    all_ious: List[float] = []
    latencies: List[float] = []
    agg_class: Dict[str, Dict[str, int]] = {c: {"tp": 0, "fp": 0, "fn": 0} for c in BUG_TYPES}

    for rec, pred in zip(records, predictions):
        gt_bugs = rec["ground_truth"]["bugs"]
        if pred.get("json_valid", True):
            json_valid += 1
        if "latency_ms" in pred:
            latencies.append(float(pred["latency_ms"]))

        pred_bugs = pred.get("bugs", [])
        if len(gt_bugs) == 0:
            clean_total += 1
            if len(pred_bugs) > 0:
                clean_fp += 1

        tp, fp, fn, ious, cls_counts = match_predictions(gt_bugs, pred_bugs, iou_threshold=iou_threshold)
        total_tp += tp
        total_fp += fp
        total_fn += fn
        all_ious.extend(ious)
        for c in BUG_TYPES:
            for k in ("tp", "fp", "fn"):
                agg_class[c][k] += cls_counts[c][k]

    precision = total_tp / (total_tp + total_fp) if (total_tp + total_fp) else 0.0
    recall = total_tp / (total_tp + total_fn) if (total_tp + total_fn) else 0.0
    micro_f1 = (2 * precision * recall / (precision + recall)) if (precision + recall) else 0.0

    per_class_f1: Dict[str, float] = {}
    active_f1s: List[float] = []
    for c, stats in agg_class.items():
        p = stats["tp"] / (stats["tp"] + stats["fp"]) if (stats["tp"] + stats["fp"]) else 0.0
        r = stats["tp"] / (stats["tp"] + stats["fn"]) if (stats["tp"] + stats["fn"]) else 0.0
        f1 = (2 * p * r / (p + r)) if (p + r) else 0.0
        per_class_f1[c] = round(f1, 4)
        if (stats["tp"] + stats["fn"]) > 0:
            active_f1s.append(f1)

    macro_f1 = sum(active_f1s) / len(active_f1s) if active_f1s else 0.0
    miou = sum(all_ious) / len(all_ious) if all_ious else 0.0
    avg_lat = sum(latencies) / len(latencies) if latencies else 0.0

    return {
        "samples_evaluated": total,
        "iou_threshold": iou_threshold,
        "json_validity_rate": round(json_valid / total, 4) if total else 0.0,
        "clean_page_fpr": round(clean_fp / clean_total, 4) if clean_total else 0.0,
        "precision": round(precision, 4),
        "recall": round(recall, 4),
        "micro_f1": round(micro_f1, 4),
        "macro_f1": round(macro_f1, 4),
        "mean_iou": round(miou, 4),
        "avg_latency_ms": round(avg_lat, 1),
        "per_class_f1": per_class_f1,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Evaluate UI-Audit model predictions.")
    parser.add_argument("--metadata", type=str, default="data/generated/metadata.json")
    parser.add_argument("--mode", type=str, default="heuristic", choices=["heuristic", "qwen_vl", "openai_api"])
    parser.add_argument("--model-name", type=str, default="Qwen/Qwen2.5-VL-3B-Instruct")
    parser.add_argument("--lora-path", type=str, default=None)
    parser.add_argument("--iou-threshold", type=float, default=0.3)
    parser.add_argument("--limit", type=int, default=0, help="Evaluate first N samples (0 = all).")
    args = parser.parse_args()

    from backend.inference import UIAuditEngine

    meta_path = Path(args.metadata)
    base_dir = meta_path.parent
    records = json.loads(meta_path.read_text(encoding="utf-8"))
    if args.limit > 0:
        records = records[: args.limit]

    engine = UIAuditEngine(mode=args.mode, model_name=args.model_name, lora_path=args.lora_path)
    preds = []
    for rec in records:
        img_path = base_dir / rec["image"]
        res = engine.audit_image(img_path, sample_id=rec["id"])
        preds.append(res)

    metrics = evaluate_records(records, preds, iou_threshold=args.iou_threshold)
    print(json.dumps(metrics, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
