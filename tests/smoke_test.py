"""Quick end-to-end smoke test for UI-Audit backend & generated dataset."""

import base64
from pathlib import Path

from backend.app import AuditRequest, audit_screenshot, health, list_samples, serve_frontend


def main() -> None:
    r0 = serve_frontend()
    assert r0.status_code == 200 and len(r0.body) > 1000, "Frontend HTML load failed"
    print(f"[PASS] Frontend HTML: status={r0.status_code}, bytes={len(r0.body)}")

    h = health()
    assert h["status"] == "ok" and h["sample_count"] > 0, f"Unexpected health: {h}"
    print(f"[PASS] /api/health: samples={h['sample_count']}, gpu={h['gpu']}")

    s = list_samples()
    assert len(s["samples"]) > 0, "No samples listed"
    first_id = s["samples"][0]["id"]
    print(f"[PASS] /api/samples: count={len(s['samples'])}, first={first_id}")

    r1 = audit_screenshot(AuditRequest(sample_id=first_id, mode="heuristic"))
    assert r1["json_valid"] is True and isinstance(r1["bugs"], list)
    print(
        f"[PASS] /api/audit (sample): has_bugs={r1['has_bugs']}, "
        f"bugs={len(r1['bugs'])}, latency={r1['latency_ms']}ms, engine={r1['engine_label']}"
    )

    sample_img = Path("data/generated/images") / f"{first_id}.png"
    b64 = base64.b64encode(sample_img.read_bytes()).decode("ascii")
    r2 = audit_screenshot(
        AuditRequest(image_b64="data:image/png;base64," + b64, mode="heuristic")
    )
    assert r2["json_valid"] is True and isinstance(r2["bugs"], list)
    print(
        f"[PASS] /api/audit (upload): has_bugs={r2['has_bugs']}, "
        f"bugs={len(r2['bugs'])}, latency={r2['latency_ms']}ms, engine={r2['engine_label']}"
    )


if __name__ == "__main__":
    main()
