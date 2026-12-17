"""End-to-end latency benchmark harness (cold start + warm >= 30 images P50/P95).

Measures HTTP /api/v1/audit (and optional browser render-complete timing) against a
running server or a spawned local server. Explicitly labels mock vs base vs qlora.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import platform
import socket
import statistics
import subprocess
import sys
import time
import urllib.request
from pathlib import Path
from typing import Any

import httpx

REPO_ROOT = Path(__file__).resolve().parent.parent.parent


def _percentile(sorted_vals: list[float], pct: float) -> float:
    if not sorted_vals:
        return 0.0
    if len(sorted_vals) == 1:
        return sorted_vals[0]
    rank = (pct / 100.0) * (len(sorted_vals) - 1)
    lo = math.floor(rank)
    hi = math.ceil(rank)
    if lo == hi:
        return sorted_vals[lo]
    return sorted_vals[lo] + (sorted_vals[hi] - sorted_vals[lo]) * (rank - lo)


def _collect_images(input_dir: Path | None, target_count: int) -> list[tuple[Path, str]]:
    candidates: list[tuple[Path, str]] = []
    if input_dir and input_dir.is_file() and input_dir.suffix.lower() == ".jsonl":
        base_dir = input_dir.parent
        for line in input_dir.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            row = json.loads(line)
            img_path = base_dir / row["image"]
            if img_path.is_file():
                candidates.append((img_path, row.get("rule", "none")))
    else:
        search_dirs = [input_dir] if input_dir else [
            REPO_ROOT / "agent-a" / "data" / "v1" / "images",
            REPO_ROOT / "contracts" / "fixtures",
        ]
        for folder in search_dirs:
            if folder and folder.is_dir():
                for p in sorted(folder.glob("*.png")):
                    candidates.append((p, "none"))
            if candidates:
                break

    if not candidates:
        raise RuntimeError("No benchmark PNG images found.")

    selected: list[tuple[Path, str]] = []
    while len(selected) < target_count:
        selected.extend(candidates)
    return selected[:target_count]


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def main() -> int:
    parser = argparse.ArgumentParser(description="UI-Audit end-to-end latency benchmark")
    parser.add_argument("--engine", default="mock", choices=["mock", "base", "qlora"])
    parser.add_argument("--adapter", default=None)
    parser.add_argument("--input", default=None, help="JSONL manifest or PNG directory")
    parser.add_argument("--count", type=int, default=30, help="Warm sample count (default: 30)")
    parser.add_argument("--timeout", type=float, default=90.0)
    parser.add_argument("--output", default="dist/benchmark_e2e.json")
    args = parser.parse_args()

    port = _free_port()
    env = os.environ.copy()
    env["UI_AUDIT_ENGINE"] = args.engine
    env["UI_AUDIT_TIMEOUT_SECONDS"] = str(args.timeout)
    if args.adapter:
        env["UI_AUDIT_ADAPTER"] = args.adapter

    t_boot_start = time.perf_counter()
    proc = subprocess.Popen(
        [
            sys.executable,
            "-m",
            "uvicorn",
            "app.main:app",
            "--host",
            "127.0.0.1",
            "--port",
            str(port),
        ],
        cwd=str(REPO_ROOT),
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
    )
    base_url = f"http://127.0.0.1:{port}"
    try:
        health_data: dict[str, Any] = {}
        deadline = time.perf_counter() + 120.0
        while time.perf_counter() < deadline:
            if proc.poll() is not None:
                out = proc.stdout.read().decode("utf-8", errors="replace") if proc.stdout else ""
                raise RuntimeError(f"Server exited during startup: {out}")
            try:
                with urllib.request.urlopen(f"{base_url}/api/v1/health", timeout=1.0) as resp:
                    if resp.status == 200:
                        health_data = json.loads(resp.read().decode("utf-8"))
                        break
            except Exception:
                time.sleep(0.1)
        cold_startup_ms = round((time.perf_counter() - t_boot_start) * 1000, 2)
        if not health_data.get("ready"):
            raise RuntimeError(f"Engine not ready: {health_data}")

        input_path = Path(args.input) if args.input else None
        samples = _collect_images(input_path, max(1, args.count))

        # Cold first request
        first_img, first_rule = samples[0]
        with httpx.Client(timeout=args.timeout + 5.0, trust_env=False) as client:
            t0 = time.perf_counter()
            r0 = client.post(
                f"{base_url}/api/v1/audit",
                files={"file": (first_img.name, first_img.read_bytes(), "image/png")},
                data={"platform": "web", "rule": first_rule},
            )
            cold_first_request_ms = round((time.perf_counter() - t0) * 1000, 2)
            if r0.status_code != 200:
                raise RuntimeError(f"Cold request failed ({r0.status_code}): {r0.text}")

            warm_e2e_ms: list[float] = []
            warm_server_ms: list[int] = []
            failures = 0
            timeouts = 0
            for img_path, rule in samples:
                t1 = time.perf_counter()
                try:
                    resp = client.post(
                        f"{base_url}/api/v1/audit",
                        files={"file": (img_path.name, img_path.read_bytes(), "image/png")},
                        data={"platform": "web", "rule": rule},
                    )
                    dt = (time.perf_counter() - t1) * 1000
                    if resp.status_code == 200:
                        warm_e2e_ms.append(round(dt, 2))
                        warm_server_ms.append(int(resp.json()["elapsed_ms"]))
                    else:
                        failures += 1
                        if resp.status_code == 504:
                            timeouts += 1
                except httpx.TimeoutException:
                    failures += 1
                    timeouts += 1

        warm_sorted = sorted(warm_e2e_ms)
        report = {
            "engine": args.engine,
            "is_mock": args.engine == "mock",
            "adapter": args.adapter,
            "device": {
                "os": platform.platform(),
                "machine": platform.machine(),
                "python": platform.python_version(),
            },
            "sample_count": len(samples),
            "success_count": len(warm_e2e_ms),
            "failure_count": failures,
            "timeout_count": timeouts,
            "failure_rate": round(failures / len(samples), 4),
            "timeout_seconds": args.timeout,
            "cold_startup_ms": cold_startup_ms,
            "cold_first_request_ms": cold_first_request_ms,
            "warm_e2e_ms": {
                "mean": round(statistics.mean(warm_sorted), 2) if warm_sorted else None,
                "p50": round(_percentile(warm_sorted, 50), 2) if warm_sorted else None,
                "p95": round(_percentile(warm_sorted, 95), 2) if warm_sorted else None,
                "min": warm_sorted[0] if warm_sorted else None,
                "max": warm_sorted[-1] if warm_sorted else None,
            },
            "warm_server_ms_p50": round(_percentile(sorted(warm_server_ms), 50), 2) if warm_server_ms else None,
        }
        out_path = REPO_ROOT / args.output
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
        print(json.dumps(report, ensure_ascii=False, indent=2))
        return 0
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()


if __name__ == "__main__":
    raise SystemExit(main())
