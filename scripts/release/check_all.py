"""One-click acceptance check for UI-Audit (Agent C deliverables + Contract v1)."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent.parent


def main() -> int:
    steps = [
        [
            sys.executable,
            "-m",
            "pytest",
            "tests/app",
            "-v",
        ],
        [
            sys.executable,
            "scripts/release/package_release.py",
            "--dry-run",
        ],
    ]

    for cmd in steps:
        print(f"==> Running: {' '.join(cmd)}")
        proc = subprocess.run(cmd, cwd=str(REPO_ROOT))
        if proc.returncode != 0:
            print(f"FAILED ({proc.returncode}): {' '.join(cmd)}", file=sys.stderr)
            return proc.returncode

    summary = {
        "status": "PASSED",
        "repo_root_checks": [
            "contracts_v1_and_agent_a_datasets",
            "fastapi_endpoints_and_error_codes",
            "playwright_browser_1px_coordinate_fidelity",
            "release_dry_run_audit",
        ],
    }
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
