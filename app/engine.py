"""Single-slot engine lifecycle, dynamic B runtime loading, and Contract v1 enforcement."""

from __future__ import annotations

import importlib
import sys
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from PIL import Image

from app.config import AppConfig, REPO_ROOT
from app.errors import AppError
from app.mock_engine import MockAuditEngine
from contracts.validator import (
    ALLOWED_ENGINES,
    ALLOWED_PLATFORMS,
    ALLOWED_RULES,
    ContractValidationError,
    sort_defects,
    validate_response,
    validate_result,
)


def _sanitize_reason(text: str, default: str) -> str:
    """Ensure health/error reason never exposes local filesystem paths or tracebacks."""
    if not text or "/" in text or "\\" in text or "Traceback" in text:
        return default
    cleaned = " ".join(text.strip().split())
    return cleaned[:160] if cleaned else default


def _import_model_runtime(module_name: str) -> Any:
    """Import Agent B's runtime module from repo root or agent-b/ without touching agent-a."""
    try:
        return importlib.import_module(module_name)
    except ImportError as root_exc:
        agent_b_root = REPO_ROOT / "agent-b"
        if (agent_b_root / "model" / "runtime.py").is_file():
            agent_b_str = str(agent_b_root)
            if agent_b_str not in sys.path:
                sys.path.insert(0, agent_b_str)
            return importlib.import_module(module_name)
        raise root_exc


@dataclass(frozen=True)
class ModelChoice:
    id: str
    mode: str
    provider: str
    engine: Any

    def describe(self) -> dict[str, Any]:
        info = {"id": self.id, "engine": self.mode, "provider": self.provider,
                "name": getattr(self.engine, "model_name", self.mode)}
        if self.provider == "local":
            metadata = getattr(self.engine, "metadata", {})
            info["revision"] = metadata.get("inference_signature", {}).get("revision")
            if self.mode == "qlora":
                info["adapter_sha256"] = metadata.get("adapter_sha256")
                info["adapter_epoch"] = metadata.get("adapter_epoch")
        return info


class EngineManager:
    """Manages one resident inference engine and one exclusive GPU/inference slot."""

    def __init__(self, config: AppConfig, engine_override: Any = None) -> None:
        self._config = config
        self._engine_override = engine_override
        self._engine: Any = None
        self._ready: bool = False
        self._model_loaded: bool = False
        self._reason: str | None = None
        self._slot_lock = threading.Lock()
        self._models: dict[str, ModelChoice] = {}
        self._invalid_output_cls: type[BaseException] | None = None
        self._unavailable_cls: type[BaseException] | None = None

    def startup(self) -> None:
        self._load_default()
        cfg = self._config
        mode = cfg.engine_mode
        if not self._ready:
            return
        provider = {"model.runtime": "openrouter", "model.local_runtime": "local",
                    "model.mlx_runtime": "local"}.get(cfg.model_module, cfg.model_provider)
        if mode == "mock":
            provider = "mock"
        self.default_id = f"openrouter-{mode}" if provider == "openrouter" else mode
        self._models = {self.default_id: ModelChoice(self.default_id, mode, provider, self._engine)}
        if mode == "mock":
            return
        if (provider == "local" and mode == "qlora" and callable(getattr(self._engine, "predict_mode", None))
                and getattr(self._engine, "metadata", {}).get("adapter_sha256")):
            # Both routes share one backbone and one inference lock.
            self._models["base"] = ModelChoice("base", "base", "local", self._engine)
        if self._engine_override is None and (cfg.model_module == "model.runtime" or cfg.offer_openrouter):
            from model.runtime import ModelUnavailableError, load_engine

            for route in ("base", "qlora"):
                key = f"openrouter-{route}"
                if key not in self._models:
                    try:
                        remote = load_engine(route)
                    except (ModelUnavailableError, ValueError):
                        continue
                    self._models[key] = ModelChoice(key, route, "openrouter", remote)

    def _load_default(self) -> None:
        """Load the configured engine exactly once at service startup."""
        mode = self._config.engine_mode
        if mode not in ALLOWED_ENGINES:
            self._ready = False
            self._model_loaded = False
            self._reason = f"不支持的引擎模式：{mode}。"
            return

        if self._engine_override is not None:
            self._engine = self._engine_override
            self._ready = True
            self._model_loaded = True
            self._reason = None
            return

        if mode == "mock":
            self._engine = MockAuditEngine(
                delay_ms=self._config.mock_delay_ms,
                cases_dir=self._config.cases_dir,
            )
            self._ready = True
            self._model_loaded = False
            self._reason = "当前处于开发模拟模式，仅用于接口与界面联调。"
            return

        # Real engine modes ('base' or 'qlora') NEVER fall back to mock or base.
        if mode == "qlora":
            adapter = self._config.adapter_dir
            openrouter_target = self._config.model_provider == "openrouter"
            if not adapter and not openrouter_target:
                self._ready = False
                self._model_loaded = False
                self._reason = "未设置微调适配器参数（UI_AUDIT_ADAPTER），无法启动 qlora 模式。"
                return
            if adapter:
                adapter_path = Path(adapter)
                invalid_adapter = not adapter_path.exists() or (
                    adapter_path.is_dir() and not any(adapter_path.iterdir())
                )
            else:
                invalid_adapter = False
            if invalid_adapter:
                self._ready = False
                self._model_loaded = False
                self._reason = "未找到可用的微调适配器权重，无法启动 qlora 模式。"
                return

        try:
            runtime_mod = _import_model_runtime(self._config.model_module)
        except ImportError:
            self._ready = False
            self._model_loaded = False
            self._reason = "未检测到真实模型运行模块（model.runtime），请先完成模型依赖部署。"
            return
        except Exception as exc:
            self._ready = False
            self._model_loaded = False
            self._reason = _sanitize_reason(str(exc), "加载模型运行模块失败。")
            return

        self._invalid_output_cls = getattr(runtime_mod, "InvalidOutputError", None)
        self._unavailable_cls = getattr(runtime_mod, "ModelUnavailableError", None)
        load_fn = getattr(runtime_mod, "load_engine", None)
        if not callable(load_fn):
            self._ready = False
            self._model_loaded = False
            self._reason = "模型运行模块缺少 load_engine 入口。"
            return

        try:
            engine = load_fn(mode, adapter_dir=self._config.adapter_dir)
        except Exception as exc:
            self._ready = False
            self._model_loaded = False
            self._reason = _sanitize_reason(str(exc), "真实模型初始化失败，请检查模型配置与显存。")
            return

        if not hasattr(engine, "predict") or not callable(engine.predict):
            self._ready = False
            self._model_loaded = False
            self._reason = "已加载的模型对象缺少可调用的 predict 方法。"
            return

        self._engine = engine
        self._ready = True
        self._model_loaded = True
        self._reason = None

    def model_for_log(self, model_id: str | None) -> str:
        """Log only registered IDs, including when an explicit base request fails validation."""
        if not self._ready:
            return self._config.engine_mode
        if model_id is None:
            return self.default_id
        return model_id if model_id in self._models else "unknown"

    def health_snapshot(self) -> dict[str, Any]:
        """Return sanitized health status without local paths or stack traces."""
        return {
            "ready": self._ready,
            "busy": self._slot_lock.locked(),
            "engine": self._config.engine_mode,
            "version": self._config.version,
            "model_loaded": self._model_loaded,
            "reason": self._reason,
            "default_model": self.default_id if self._ready else None,
            "models": [option.describe() for option in self._models.values()],
        }

    def _is_invalid_output_exc(self, exc: BaseException) -> bool:
        if self._invalid_output_cls is not None and isinstance(exc, self._invalid_output_cls):
            return True
        return type(exc).__name__ == "InvalidOutputError"

    def _is_unavailable_exc(self, exc: BaseException) -> bool:
        if self._unavailable_cls is not None and isinstance(exc, self._unavailable_cls):
            return True
        return type(exc).__name__ == "ModelUnavailableError"

    def audit(self, rgb_image: Image.Image, *, platform: str, rule: str,
              workbench: bool = False,
              model_id: str | None = None, targets: tuple[str, ...] | None = None,
              regions: list[list[int]] | None = None) -> dict[str, Any]:
        """Run one exclusive inference call, validate Contract v1, and return full HTTP envelope."""
        if platform not in ALLOWED_PLATFORMS:
            raise AppError(422, "INVALID_PARAMETER", "platform 必须为 web 或 app。")
        if rule not in ALLOWED_RULES:
            raise AppError(422, "INVALID_PARAMETER", "rule 必须为 none 或 left_group。")

        if not self._ready or self._engine is None:
            raise AppError(
                503,
                "MODEL_UNAVAILABLE",
                self._reason or "模型服务当前不可用，请检查配置后重试。",
            )

        choice = self._models.get(self.default_id if model_id is None else model_id)
        if choice is None:
            raise AppError(422, "INVALID_PARAMETER", "所选模型不可用，请刷新页面后重新选择。")
        if targets is not None and choice.provider != "openrouter":
            raise AppError(422, "INVALID_PARAMETER", "案例目标引导仅适用于 OpenRouter。")
        engine = choice.engine
        if not self._slot_lock.acquire(blocking=False):
            raise AppError(429, "ENGINE_BUSY", "推理队列正忙，请等待当前截图处理完成后重试。")

        t0 = time.perf_counter()
        done_event = threading.Event()
        outcome: dict[str, Any] = {"result": None, "error": None}

        def _worker() -> None:
            try:
                if targets is not None:
                    outcome["result"] = engine.predict(rgb_image, rule=rule, targets=targets, regions=regions)
                elif hasattr(engine, "predict_mode"):
                    outcome["result"] = engine.predict_mode(rgb_image, rule=rule, mode=choice.mode)
                else:
                    outcome["result"] = engine.predict(rgb_image, rule=rule)
            except BaseException as exc:  # noqa: BLE001
                outcome["error"] = exc
                if model_id and choice.provider == "local" and self._is_invalid_output_exc(exc):
                    # Snapshot while holding the slot. The next request replaces last_trace.
                    outcome["trace"] = dict(getattr(engine, "last_trace", {}))
            finally:
                # Notify callers only after the adapter is restored and the slot is free.
                self._slot_lock.release()
                done_event.set()

        worker = threading.Thread(target=_worker, name="ui-audit-inference", daemon=True)
        worker.start()

        finished = done_event.wait(timeout=self._config.inference_timeout_s)
        if not finished:
            raise AppError(504, "INFERENCE_TIMEOUT", "模型推理超时，请稍后重试。")

        exc = outcome["error"]
        recovery = None
        trace = outcome.get("trace", {})
        if trace.get("raw_text"):
            from app.local_output import recover_local_output

            parsed = recover_local_output(trace, rgb_image.size, rule, allow_partial=workbench)
            truncated = trace.get("failure_reason") == "truncated"
            raw = trace["raw_text"][:4096]
            if parsed is None:
                why = "回答达到长度上限" if truncated else "回答未通过格式校验"
                raise AppError(502, "INVALID_OUTPUT", f"{why}，无法生成标框。\n{raw}")
            outcome["result"] = parsed
            recovery = {"kind": "partial" if truncated else "normalized", "raw_text": raw}
            exc = None
        if exc is not None:
            if self._is_invalid_output_exc(exc) or isinstance(exc, ContractValidationError):
                raise AppError(502, "INVALID_OUTPUT", "模型结果格式异常，请重试。")
            if self._is_unavailable_exc(exc):
                raise AppError(503, "MODEL_UNAVAILABLE", "模型服务暂不可用，请稍后重试。")
            raise AppError(503, "MODEL_UNAVAILABLE", "模型推理执行失败，请稍后重试。")

        width, height = rgb_image.size
        try:
            validated = validate_result(
                outcome["result"],
                width=width,
                height=height,
                rule=rule,
                require_sorted=False,
            )
        except ContractValidationError as exc:
            raise AppError(502, "INVALID_OUTPUT", "模型结果格式异常，请重试。") from exc

        sorted_defects = sort_defects(validated["defects"])
        if platform == "app":
            for item in sorted_defects:
                item["css_hint"] = None

        elapsed_ms = max(0, int(round((time.perf_counter() - t0) * 1000)))
        response = {
            "version": self._config.version,
            "width": width,
            "height": height,
            "platform": platform,
            "rule": rule,
            "engine": choice.mode,
            "elapsed_ms": elapsed_ms,
            "result": {"defects": sorted_defects},
        }
        try:
            validate_response(response)
        except ContractValidationError as exc:
            raise AppError(502, "INVALID_OUTPUT", "模型结果格式异常，请重试。") from exc
        if workbench and recovery:
            return {"prediction": response, "recovery": recovery}
        return response
