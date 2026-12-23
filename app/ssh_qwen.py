"""Send only screenshot inference to the Qwen worker over SSH's private Unix socket."""

from __future__ import annotations

from typing import Any

import httpx

from app.config import AppConfig
from app.errors import AppError
from contracts.validator import ContractValidationError, validate_response


def _verified_pair(info: dict) -> bool:
    models = info.get("models")
    if not isinstance(models, list) or len(models) != 2 or not all(isinstance(m, dict) for m in models):
        return False
    if not all(isinstance(m.get("id"), str) for m in models):
        return False
    pair = {m["id"]: m for m in models}
    if set(pair) != {"base", "qlora"}:
        return False
    base, tuned = pair["base"], pair["qlora"]
    return (
        info.get("ready") is True and info.get("model_loaded") is True and info.get("provider") == "local"
        and info.get("default_model") == info.get("engine") == "qlora"
        and all(m.get("provider") == "local" and m.get("engine") == m["id"] for m in models)
        and base.get("name") == tuned.get("name") == "Qwen/Qwen2.5-VL-3B-Instruct"
        and bool(base.get("revision")) and base["revision"] == tuned.get("revision")
        and not base.get("adapter_sha256") and bool(tuned.get("adapter_sha256"))
    )


class ServerQwen:
    def __init__(self, config: AppConfig):
        self.config = config

    def _request(self, method: str, path: str, **kwargs) -> dict[str, Any]:
        if not self.config.qwen_socket:
            raise AppError(503, "MODEL_UNAVAILABLE", "请双击「启动微调对比.command」连接 Qwen 服务器。")
        timeout = 5 if method == "GET" else self.config.inference_timeout_s + 10
        try:
            with httpx.Client(transport=httpx.HTTPTransport(uds=self.config.qwen_socket),
                              trust_env=False, timeout=timeout) as client:
                response = client.request(method, "http://localhost/api/v1/" + path, **kwargs)
            data = response.json()
        except httpx.TimeoutException as exc:
            raise AppError(504, "INFERENCE_TIMEOUT", "Qwen 服务器响应超时。") from exc
        except (httpx.HTTPError, ValueError) as exc:
            raise AppError(503, "MODEL_UNAVAILABLE", "无法连接 Qwen，请重新启动 SSH 工作台。") from exc
        if isinstance(data, dict):
            if response.status_code == 200:
                return data
            error = data.get("error")
            if isinstance(error, dict) and error.get("code") and error.get("message"):
                raise AppError(response.status_code, error["code"], error["message"])
        raise AppError(502, "INVALID_OUTPUT", "Qwen 服务响应异常。")

    def health(self) -> dict[str, Any]:
        try:
            info = self._request("GET", "health")
            if _verified_pair(info):
                return {**info, "transport": "ssh"}
            reason = info.get("reason") or "服务器未加载匹配的 Qwen 底座和微调权重。"
        except AppError as exc:
            reason = exc.message
        return {"ready": False, "model_loaded": False, "busy": False, "engine": "qlora",
                "version": self.config.version, "provider": "local", "transport": "ssh",
                "default_model": None, "models": [], "reason": reason}

    @staticmethod
    def resolve_model(model_id: str | None) -> str:
        if model_id is None:
            return "qlora"
        return model_id if model_id in {"base", "qlora"} else "unknown"

    def audit(self, image: bytes, *, platform: str, rule: str, model_id: str | None, workbench: bool) -> dict:
        mode = self.resolve_model(model_id)
        if mode == "unknown":
            raise AppError(422, "INVALID_PARAMETER", "请选择 Qwen 微调前或微调后模型。")
        health = self.health()
        if not health["ready"]:
            raise AppError(503, "MODEL_UNAVAILABLE", health["reason"])
        response = self._request(
            "POST", "audit", files={"file": ("screenshot", image, "application/octet-stream")},
            data={"model_id": mode, "platform": platform, "rule": rule, "workbench": workbench},
        )
        prediction = response.get("prediction", response) if workbench else response
        try:
            validate_response(prediction)
        except ContractValidationError as exc:
            raise AppError(502, "INVALID_OUTPUT", "Qwen 返回格式异常。") from exc
        if (prediction["engine"], prediction["platform"], prediction["rule"]) != (mode, platform, rule):
            raise AppError(502, "INVALID_OUTPUT", "Qwen 返回的模型或巡检规则与请求不一致。")
        return response
