import json, re
from pathlib import Path
from model.data import read_split
from contracts.validator import sort_defects
from eval.metrics import evaluate

test_samples = {s.id: s for s in read_split(Path("agent-a/data/v1"), "test", check_images=False)}
base_recs = [
    json.loads(l)
    for l in Path("runs/compare-test/base/predictions.jsonl").read_text(encoding="utf-8").splitlines()
    if l.strip()
]

relaxed = []
json_ok = 0
relaxed_valid = 0
starts_with_fence = 0
for r in base_recs:
    s = test_samples[r["id"]]
    w, h = s.row["width"], s.row["height"]
    raw = (r.get("raw_text") or "").strip()
    if raw.startswith("```"):
        starts_with_fence += 1
    m = re.match(r"^```(?:json)?\s*(.*?)\s*```$", raw, re.S)
    body = m.group(1) if m else raw
    rec = dict(r)
    try:
        obj = json.loads(body)
        json_ok += 1
        items = []
        if isinstance(obj, dict) and isinstance(obj.get("defects"), list):
            items = obj["defects"]
        elif isinstance(obj, list):
            for el in obj:
                if isinstance(el, dict) and isinstance(el.get("defects"), list):
                    items.extend(el["defects"])
                elif isinstance(el, dict) and "type" in el:
                    items.append(el)
        pw, ph = r.get("processed_size") or [w, h]
        cleaned = []
        for d in items:
            if not isinstance(d, dict):
                continue
            b = d.get("bbox")
            if isinstance(b, list) and len(b) == 4 and all(isinstance(x, (int, float)) and not isinstance(x, bool) for x in b):
                b = [int(round(x)) for x in b]
                if 0 <= b[0] < b[2] <= pw and 0 <= b[1] < b[3] <= ph:
                    orig = [
                        int(round(b[0] * w / pw)),
                        int(round(b[1] * h / ph)),
                        int(round(b[2] * w / pw)),
                        int(round(b[3] * h / ph)),
                    ]
                    if 0 <= orig[0] < orig[2] <= w and 0 <= orig[1] < orig[3] <= h:
                        t = d.get("type")
                        if t in {"text_overlap", "text_clipping", "low_contrast", "image_distortion", "element_misalignment"}:
                            if t == "element_misalignment" and s.rule != "left_group":
                                continue
                            cleaned.append({
                                "type": t,
                                "bbox": orig,
                                "explanation": str(d.get("explanation") or "x"),
                                "repair_advice": str(d.get("repair_advice") or "x"),
                                "css_hint": None,
                            })
        res = {"defects": sort_defects(cleaned)}
        relaxed_valid += 1
        rec["status"] = "valid"
        rec["failure_reason"] = None
        rec["result"] = res
    except Exception:
        pass
    relaxed.append(rec)

samples = [test_samples[r["id"]] for r in base_recs]
metrics, _ = evaluate(samples, relaxed)
out = {
    "note": "Diagnostic only: strips markdown code fences, unwraps outer list wrappers, and relaxes css_hint while keeping strict bbox IoU>=0.5 and rule checks.",
    "total_images": len(base_recs),
    "starts_with_markdown_fence": starts_with_fence,
    "json_parse_ok": json_ok,
    "relaxed_valid": relaxed_valid,
    "metrics": metrics,
}
out_path = Path("runs/compare-test/base_relaxed_diagnosis.json")
out_path.write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
print("Saved relaxed diagnosis to", out_path)
