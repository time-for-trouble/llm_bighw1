"""Original-pixel, same-type one-to-one localization metrics."""

from __future__ import annotations

from collections import Counter
from math import ceil
from statistics import mean
from typing import Any

from contracts.validator import DEFECT_TYPES, ContractValidationError, validate_result
from model.data import Sample

IOU_THRESHOLD = 0.5


def iou(first: list[int], second: list[int]) -> float:
    x1, y1, x2, y2 = first
    a1, b1, a2, b2 = second
    intersection = max(0, min(x2, a2) - max(x1, a1)) * max(0, min(y2, b2) - max(y1, b1))
    union = (x2 - x1) * (y2 - y1) + (a2 - a1) * (b2 - b1) - intersection
    return intersection / union if union else 0.0


def match_defects(truth: list[dict], predictions: list[dict], threshold: float = IOU_THRESHOLD) -> list[dict]:
    """Maximize qualifying match count, then total IoU, with each box used once."""
    from scipy.optimize import linear_sum_assignment

    matches = []
    for category in DEFECT_TYPES:
        true_indices = [i for i, item in enumerate(truth) if item["type"] == category]
        pred_indices = [i for i, item in enumerate(predictions) if item["type"] == category]
        if not true_indices or not pred_indices:
            continue
        bonus = min(len(true_indices), len(pred_indices)) + 1
        overlaps = [[iou(truth[i]["bbox"], predictions[j]["bbox"]) for j in pred_indices]
                    for i in true_indices]
        weights = [[bonus + value if value >= threshold else 0.0 for value in row] for row in overlaps]
        rows, cols = linear_sum_assignment(weights, maximize=True)
        for row, col in zip(rows, cols):
            value = overlaps[row][col]
            if value >= threshold:
                matches.append({"truth_index": true_indices[row], "prediction_index": pred_indices[col],
                                "type": category, "iou": value})
    return sorted(matches, key=lambda match: match["truth_index"])


def scores(tp: int, fp: int, fn: int) -> dict[str, Any]:
    return {
        "tp": tp, "fp": fp, "fn": fn,
        "precision": tp / (tp + fp) if tp + fp else None,
        "recall": tp / (tp + fn) if tp + fn else None,
        "f1": 2 * tp / (2 * tp + fp + fn) if 2 * tp + fp + fn else None,
    }


def _percentile(values: list[float], fraction: float) -> float | None:
    """Nearest-rank percentile over all completed first attempts, including failures."""
    return sorted(values)[max(0, ceil(len(values) * fraction) - 1)] if values else None


def _aggregate(details: list[dict]) -> dict:
    valid = sum(item["status"] == "valid" for item in details)
    normal = [item for item in details if item["truth_count"] == 0]
    normal_counts = Counter(
        "failure" if item["status"] != "valid" else
        "false_positive" if item["prediction_count"] else "correct_empty" for item in normal
    )
    dual = [item for item in details if item["truth_count"] >= 2]
    latency = [item["elapsed_ms"] for item in details if item["elapsed_ms"] is not None]
    match_ious = [pair["iou"] for item in details for pair in item["matches"]]
    peaks = [item["peak_gpu_memory_bytes"] for item in details if item["peak_gpu_memory_bytes"] is not None]
    output = scores(sum(item["tp"] for item in details), sum(item["fp"] for item in details),
                    sum(item["fn"] for item in details))
    output.update({
        "images": len(details),
        "valid": valid,
        "valid_rate": valid / len(details) if details else None,
        "failures": dict(Counter(item["failure_reason"] for item in details if item["status"] != "valid")),
        "normal": {
            "images": len(normal),
            **{key: normal_counts[key] for key in ("false_positive", "correct_empty", "failure")},
            "false_positive_rate": normal_counts["false_positive"] / len(normal) if normal else None,
        },
        "multi_defect": {
            "images": len(dual),
            "perfect": sum(item["fn"] == 0 and item["fp"] == 0 for item in dual),
        },
        "matched_mean_iou": mean(match_ious) if match_ious else None,
        "latency_ms": {"count": len(latency), "first": latency[0] if latency else None,
                       "p50": _percentile(latency, .5), "p95": _percentile(latency, .95)},
        "peak_gpu_memory_bytes": max(peaks) if peaks else None,
        "type_presence": scores(sum(item["type_tp"] for item in details),
                                sum(item["type_fp"] for item in details),
                                sum(item["type_fn"] for item in details)),
    })
    return output


def evaluate(samples: list[Sample], records: list[dict]) -> tuple[dict, list[dict]]:
    """Score all manifest rows. An invalid/missing prediction contributes no boxes and all GT FN."""
    by_id = {}
    for record in records:
        if record["id"] in by_id:
            raise ValueError(f"duplicate prediction id: {record['id']}")
        by_id[record["id"]] = record
    expected_ids = {sample.id for sample in samples}
    if len(expected_ids) != len(samples):
        raise ValueError("duplicate sample ids")
    if set(by_id) - expected_ids:
        raise ValueError("predictions contain IDs outside the evaluated dataset")

    details = []
    for sample in samples:
        row = sample.row
        truth = row["target"]["defects"]
        record = by_id.get(sample.id, {})
        status = record.get("status", "missing")
        failure = record.get("failure_reason") or status
        predicted = []
        if status == "valid":
            try:
                result = validate_result(record.get("result"), width=row["width"], height=row["height"],
                                         rule=row["rule"], require_sorted=True)
                predicted = result["defects"]
            except ContractValidationError:
                status, failure = "invalid_output", "invalid_structure"
        matches = match_defects(truth, predicted)
        truth_counts = Counter(item["type"] for item in truth)
        pred_counts = Counter(item["type"] for item in predicted)
        match_counts = Counter(pair["type"] for pair in matches)
        true_types, pred_types = set(truth_counts), set(pred_counts)
        details.append({
            "id": sample.id, "split": sample.split, "family": row["family"], "rule": row["rule"],
            "width": row["width"], "height": row["height"],
            "status": status, "failure_reason": None if status == "valid" else failure,
            "elapsed_ms": record.get("elapsed_ms"),
            "peak_gpu_memory_bytes": record.get("peak_gpu_memory_bytes"),
            "truth_count": len(truth), "prediction_count": len(predicted),
            "tp": len(matches), "fp": len(predicted) - len(matches), "fn": len(truth) - len(matches),
            "type_tp": len(true_types & pred_types), "type_fp": len(pred_types - true_types),
            "type_fn": len(true_types - pred_types),
            "matches": matches,
            "best_same_type_iou": [
                max((iou(target["bbox"], item["bbox"]) for item in predicted
                     if item["type"] == target["type"]), default=None) for target in truth
            ],
            "classes": {category: scores(match_counts[category],
                                         pred_counts[category] - match_counts[category],
                                         truth_counts[category] - match_counts[category])
                        for category in DEFECT_TYPES},
        })

    by_class = {category: scores(*(sum(item["classes"][category][key] for item in details)
                                   for key in ("tp", "fp", "fn"))) for category in DEFECT_TYPES}
    groups: dict[str, dict[str, list[dict]]] = {
        key: {} for key in ("family", "viewport", "cardinality", "rule")
    }
    for item in details:
        group_keys = {
            "family": item["family"], "rule": item["rule"],
            "viewport": "portrait" if item["height"] > item["width"] else "landscape",
            "cardinality": "normal" if item["truth_count"] == 0 else "single"
            if item["truth_count"] == 1 else "multi",
        }
        for name, key in group_keys.items():
            groups[name].setdefault(key, []).append(item)
    return {
        "iou_threshold": IOU_THRESHOLD,
        "overall": _aggregate(details),
        "by_class": by_class,
        "by_group": {name: {key: _aggregate(items) for key, items in values.items()}
                     for name, values in groups.items()},
    }, details
