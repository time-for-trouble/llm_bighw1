"""OpenRouter-backed Contract v1 runtime.

``base`` selects the small comparison model and ``qlora`` selects the
temporary DeepSeek V4 vision target. Replacing the model IDs in ``.env`` is
enough to move the demo to a trained endpoint later.
"""

from __future__ import annotations

import base64
import os
from io import BytesIO
from pathlib import Path
from typing import Any

import requests
from PIL import Image

from contracts.validator import ContractValidationError, parse_strict_json, validate_result

DEFAULT_BASE_MODEL = "google/gemma-3-4b-it"
DEFAULT_QLORA_MODEL = "deepseek/deepseek-v4-flash-vision-exp"


class InvalidOutputError(RuntimeError):
    """Raised when the model response cannot satisfy Contract v1."""


class ModelUnavailableError(RuntimeError):
    """Raised when the configured model service cannot be reached or loaded."""


def _load_env_file() -> None:
    env_path = Path(__file__).resolve().parent.parent / ".env"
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


def _get_model_name(mode: str) -> str:
    if mode == "base":
        return os.getenv("OPENROUTER_BASE_MODEL", DEFAULT_BASE_MODEL)
    if mode == "qlora":
        return os.getenv("OPENROUTER_QLORA_MODEL", DEFAULT_QLORA_MODEL)
    raise ModelUnavailableError(f"不支持的模型模式：{mode}。")


def _message_text(response_json: dict[str, Any]) -> str:
    try:
        content = response_json["choices"][0]["message"]["content"]
    except (KeyError, IndexError, TypeError) as exc:
        raise InvalidOutputError("OpenRouter 响应缺少 choices.message.content。") from exc
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "".join(part.get("text", "") for part in content if isinstance(part, dict))
    raise InvalidOutputError("模型返回的 content 不是文本。")


def _prompt(width: int, height: int, rule: str) -> str:
    rule_text = (
        "无设计约束，忽略元素错位。"
        if rule == "none"
        else "同组主按钮必须与标题和正文左对齐，同时检查 element_misalignment。"
    )
    return f"""你是 UI-Audit 截图检查员。请检查一张宽 {width}、高 {height} 像素的 RGB UI 截图。
检查 text_overlap、text_clipping、low_contrast、image_distortion。{rule_text}
只返回一个 JSON 对象，且唯一顶层字段是 defects。没有问题返回 {{"defects":[]}}。
每个 defect 必须且只能包含 type、bbox、explanation、repair_advice、css_hint 五个字段。
type 只能是 text_overlap、text_clipping、low_contrast、image_distortion、element_misalignment。
bbox 是原图像素坐标 [x1,y1,x2,y2]，左上角为原点，右下边界不包含，必须是整数且在图片范围内。
解释和建议使用简短中文句子。css_hint 只写不带选择器的 CSS 声明，无法判断时写 null。
不要输出 Markdown 代码围栏、额外说明、精确色比、真实选择器或“已验证修复”结论。"""


class OpenRouterAuditEngine:
    def __init__(self, mode: str) -> None:
        _load_env_file()
        self.mode = mode
        self.model_name = _get_model_name(mode)
        self.base_url = os.getenv("OPENROUTER_BASE_URL", "https://openrouter.ai/api/v1").rstrip("/")
        self.api_key = os.getenv("OPENROUTER_API_KEY", "")
        self.timeout_s = max(5.0, float(os.getenv("OPENROUTER_TIMEOUT_SECONDS", "90")))
        if not self.api_key:
            raise ModelUnavailableError("未设置 OPENROUTER_API_KEY。请在项目根目录 .env 中填写 key。")

    def predict(self, image: Image.Image, rule: str = "none") -> dict[str, Any]:
        rgb = image.convert("RGB")
        buffer = BytesIO()
        rgb.save(buffer, format="PNG", optimize=True)
        image_data = base64.b64encode(buffer.getvalue()).decode("ascii")
        payload = {
            "model": self.model_name,
            "temperature": 0,
            "max_tokens": 1200,
            "response_format": {"type": "json_object"},
            "messages": [
                {"role": "system", "content": _prompt(rgb.width, rgb.height, rule)},
                {
                    "role": "user",
                    "content": [
                        {"type": "text", "text": "请检查这张截图并返回 JSON。"},
                        {"type": "image_url", "image_url": {"url": f"data:image/png;base64,{image_data}"}},
                    ],
                },
            ],
        }
        headers = {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json",
            "HTTP-Referer": "http://localhost:8000",
            "X-Title": "UI-Audit",
        }
        try:
            response = requests.post(
                f"{self.base_url}/chat/completions",
                headers=headers,
                json=payload,
                timeout=self.timeout_s,
            )
            response.raise_for_status()
            raw_text = _message_text(response.json())
        except InvalidOutputError:
            raise
        except requests.RequestException as exc:
            raise ModelUnavailableError("OpenRouter 请求失败，请检查 key、网络和模型配置。") from exc
        except (ValueError, TypeError) as exc:
            raise InvalidOutputError("OpenRouter 返回了无法读取的响应。") from exc

        try:
            result = parse_strict_json(raw_text)
            return validate_result(result, width=rgb.width, height=rgb.height, rule=rule)
        except ContractValidationError as exc:
            raise InvalidOutputError("模型结果未通过 Contract v1 校验。") from exc


def load_engine(mode: str, adapter_dir: str | None = None) -> OpenRouterAuditEngine:
    """Load the configured OpenRouter engine for C's EngineManager."""
    del adapter_dir
    return OpenRouterAuditEngine(mode)
