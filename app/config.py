"""Configuration management for UI-Audit HTTP service."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

from contracts.validator import CONTRACT_VERSION

REPO_ROOT = Path(__file__).resolve().parent.parent


def _load_local_env(repo_root: Path = REPO_ROOT) -> None:
    """Load simple KEY=VALUE entries from the project .env before reading config."""
    env_path = repo_root / ".env"
    if not env_path.is_file():
        return
    for line in env_path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key, value = key.strip(), value.strip().strip("\"'")
        if key and key not in os.environ:
            os.environ[key] = value


def resolve_default_cases_dir(repo_root: Path = REPO_ROOT) -> Path | None:
    """Locate demo/cases/index.json at repo root or under agent-a/."""
    candidates = [
        repo_root / "demo" / "cases",
        repo_root / "agent-a" / "demo" / "cases",
    ]
    for candidate in candidates:
        if (candidate / "index.json").is_file():
            return candidate
    return None


def resolve_default_replay_dir(repo_root: Path = REPO_ROOT) -> Path | None:
    """Locate optional offline candidate replay directory from Agent A."""
    candidates = [
        repo_root / "demo" / "replays",
        repo_root / "agent-a" / "demo" / "replays",
    ]
    for candidate in candidates:
        if candidate.is_dir():
            return candidate
    return None


def _parse_int_env(name: str, default: int, minimum: int = 0) -> int:
    raw = os.environ.get(name)
    if raw is None or not raw.strip():
        return default
    try:
        value = int(raw.strip())
    except ValueError:
        return default
    return max(minimum, value)


def _parse_float_env(name: str, default: float, minimum: float = 0.1) -> float:
    raw = os.environ.get(name)
    if raw is None or not raw.strip():
        return default
    try:
        value = float(raw.strip())
    except ValueError:
        return default
    return max(minimum, value)


@dataclass(frozen=True)
class AppConfig:
    """Runtime configuration for the UI-Audit application."""

    engine_mode: str = "mock"
    adapter_dir: str | None = None
    max_upload_bytes: int = 10 * 1024 * 1024
    max_pixels: int = 12_000_000
    inference_timeout_s: float = 90.0
    cases_dir: Path | None = None
    replay_dir: Path | None = None
    model_module: str = "model.runtime"
    mock_delay_ms: int = 0
    version: str = CONTRACT_VERSION
    model_provider: str = "local"
    offer_openrouter: bool = False
    qwen_socket: str | None = None
    inference_only: bool = False

    @classmethod
    def from_env(cls) -> AppConfig:
        """Load configuration from environment variables with safe defaults."""
        _load_local_env()
        engine_mode = os.environ.get("UI_AUDIT_ENGINE", "mock").strip().lower()
        adapter_raw = os.environ.get("UI_AUDIT_ADAPTER", "").strip()
        adapter_dir = adapter_raw if adapter_raw else None

        cases_raw = os.environ.get("UI_AUDIT_CASES_DIR", "").strip()
        cases_dir = Path(cases_raw) if cases_raw else resolve_default_cases_dir()

        replay_raw = os.environ.get("UI_AUDIT_REPLAY_DIR", "").strip()
        replay_dir = Path(replay_raw) if replay_raw else resolve_default_replay_dir()

        provider = os.environ.get("UI_AUDIT_PROVIDER", "local").strip().lower()
        default_module = "model.runtime" if provider == "openrouter" else "model.local_runtime"
        model_module = os.environ.get("UI_AUDIT_MODEL_MODULE", "").strip() or default_module

        return cls(
            engine_mode=engine_mode,
            adapter_dir=adapter_dir,
            max_upload_bytes=_parse_int_env("UI_AUDIT_MAX_UPLOAD_BYTES", 10 * 1024 * 1024, minimum=1024),
            max_pixels=_parse_int_env("UI_AUDIT_MAX_PIXELS", 12_000_000, minimum=1000),
            inference_timeout_s=_parse_float_env("UI_AUDIT_TIMEOUT_SECONDS", 90.0, minimum=0.05),
            cases_dir=cases_dir,
            replay_dir=replay_dir,
            model_module=model_module,
            mock_delay_ms=_parse_int_env("UI_AUDIT_MOCK_DELAY_MS", 0, minimum=0),
            model_provider=provider,
            offer_openrouter=os.environ.get("UI_AUDIT_OFFER_OPENROUTER") == "1",
            qwen_socket=os.environ.get("UI_AUDIT_QWEN_SOCKET") or None,
            inference_only=os.environ.get("UI_AUDIT_INFERENCE_ONLY") == "1",
        )
