from pathlib import Path

from eval.metrics import evaluate, iou, match_defects, scores
from model.data import Sample


def defect(box, kind="text_clipping"):
    return {"type": kind, "bbox": box, "explanation": "按钮文字被截断。", "repair_advice": "增加按钮宽度。",
            "css_hint": None}


def test_iou_edges_exact_threshold_duplicates_and_wrong_category():
    exact = defect([0, 0, 10, 10])
    assert iou([0, 0, 10, 10], [10, 0, 20, 10]) == 0
    assert iou(exact["bbox"], [0, 0, 5, 10]) == 0.5
    assert len(match_defects([exact], [defect([0, 0, 5, 10])])) == 1
    assert len(match_defects([exact], [exact, exact])) == 1
    assert match_defects([exact], [defect(exact["bbox"], "text_overlap")]) == []
    assert scores(0, 0, 0)["f1"] is None


def test_assignment_maximizes_match_count_before_iou():
    truth = [defect([0, 0, 10, 10]), defect([4, 0, 14, 10])]
    predictions = [defect([1, 0, 11, 10]), defect([0, 0, 8, 10])]
    matches = match_defects(truth, predictions)
    assert [(pair["truth_index"], pair["prediction_index"]) for pair in matches] == [(0, 1), (1, 0)]


def sample(identifier, defects, rule="none"):
    row = {"id": identifier, "family": "pf01", "image": f"images/{identifier}.png",
           "width": 100, "height": 100, "rule": rule, "target": {"defects": defects}}
    return Sample("pilot", row, Path(row["image"]), None)


def test_missing_invalid_and_normal_attempts_stay_in_denominators():
    exact = defect([10, 10, 20, 20])
    samples = [sample("p1", [exact]), sample("p2", [exact]), sample("p3", []),
               sample("p4", []), sample("p5", []), sample("p6", [exact])]
    records = [
        {"id": "p1", "status": "valid", "result": {"defects": [exact, exact]}, "elapsed_ms": 100},
        {"id": "p2", "status": "unavailable", "failure_reason": "http_429", "elapsed_ms": 50},
        {"id": "p3", "status": "valid", "result": {"defects": []}, "elapsed_ms": 60},
        {"id": "p4", "status": "valid", "result": {"defects": [exact]}, "elapsed_ms": 80},
        {"id": "p6", "status": "valid", "result": {"defects": [defect([1, 1, 5, 5], "element_misalignment")]}},
    ]
    metrics, details = evaluate(samples, records)
    overall = metrics["overall"]
    assert (overall["tp"], overall["fp"], overall["fn"]) == (1, 2, 2)
    assert overall["valid"] == 3
    assert overall["normal"] == {
        "images": 3, "false_positive": 1, "correct_empty": 1, "failure": 1, "false_positive_rate": 1 / 3,
    }
    assert overall["failures"] == {"http_429": 1, "missing": 1, "invalid_structure": 1}
    assert details[4]["status"] == "missing"
    assert overall["type_presence"]["tp"] == 1
