"""OpenRouter-backed Contract v1 runtime.

``base`` selects the small comparison model and ``qlora`` selects the
temporary DeepSeek V4 vision target. Replacing the model IDs in ``.env`` is
enough to move the demo to a trained endpoint later.
"""

from __future__ import annotations

import base64
import json
import os
from io import BytesIO
from pathlib import Path
from typing import Any

import requests
from PIL import Image

from contracts.validator import (
    CONTRACTS_DIR,
    ContractValidationError,
    parse_strict_json,
    sort_defects,
    validate_result,
)

DEFAULT_BASE_MODEL = "google/gemma-3-4b-it"
DEFAULT_QLORA_MODEL = "deepseek/deepseek-v4-flash-vision-exp"
COORDINATE_SCALE = 1000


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
检查文字互相遮挡（text_overlap）、文字边缘被截掉（text_clipping）、文字与背景接近难以辨认（low_contrast）、图片比例明显失真（image_distortion）。{rule_text}
只返回一个 JSON 对象，且唯一顶层字段是 defects。没有问题返回 {{"defects":[]}}。
每个 defect 必须且只能包含 type、bbox、explanation、repair_advice、css_hint 五个字段。
type 只能是 text_overlap、text_clipping、low_contrast、image_distortion、element_misalignment。
bbox 使用归一化的 [x1,y1,x2,y2]，所有数为 0 到 1000 的整数。左上角为 [0,0]，右下角为 [1000,1000]。
x 是横向位置占整图宽度的千分比，y 是纵向位置占整图高度的千分比；x1<x2 且 y1<y2。
解释和建议使用简短中文句子。css_hint 只能写完整且不带选择器的单行 CSS 声明（例如 width: auto;），无法判断时必须写 null，不能只写属性名。
不要输出 Markdown 代码围栏、额外说明、精确色比、真实选择器或“已验证修复”结论。"""


_GUIDED_CHECKS = {
    "text_clipping": "文字截断。逐个检查按钮右端是否切掉字形、文案是否突然中断。框住该按钮可见边界。",
    "text_overlap": "文字重叠。看标题和正文的字形是否压在一起。只框两行相交的部分。",
    "low_contrast": "低对比度。寻找几乎融入浅色背景的浅灰提示、小字、说明或脚注。排除禁用控件。紧框整段淡色文字。",
    "image_distortion": "图片拉伸。检查图表、插图、封面中的圆是否变椭圆，比例是否异常。框住图片内容区。",
    "element_misalignment": "元素错位。逐卡比较同组标题、正文、主按钮的左边缘。主按钮明显缩进时，只框该按钮。",
}


def _guided_prompt(width: int, height: int, targets: tuple[str, ...], regions: list[list[int]]) -> str:
    checks = "\n".join(f"- {kind}：{_GUIDED_CHECKS[kind]}" for kind in targets)
    areas = [[round(v * COORDINATE_SCALE / (height if i % 2 else width)) for i, v in enumerate(box)]
             for box in regions]
    return f"""你是 UI 截图检查员。图片原尺寸 {width} × {height}。按以下候选类型逐项从上到下检查。
{checks}
与正常版本逐像素比较，变化集中在以下区域（千分坐标）：{areas}。
逐区检查并匹配上面的类型。差异包含原位置、消失的内容或留白，需根据截图重新框住当前可见的元素。
这些是检查方向。只报告有可见证据的问题，每类选证据最明确的一处。无证据时返回 {{"defects":[]}}。
以完整截图为坐标系，框紧贴问题区域，勿框整页或整张卡片。
bbox 是 [x1,y1,x2,y2]，均为 0 到 1000 的整数。横坐标为距左边距离除以图宽乘以 1000，
纵坐标为距顶部距离除以图高乘以 1000。左上角 [0,0]，右下角 [1000,1000]。x1<x2，y1<y2。
仅返回 JSON 对象，唯一顶层字段是 defects 数组。每项包含 type、bbox、explanation、repair_advice、css_hint。
用简短中文说明具体位置、现象和修复方法，不编造精确数值。css_hint 一律填 JSON 空值 null，不要引号。"""


def _response_schema(rule: str, targets: tuple[str, ...] | None = None) -> dict[str, Any]:
    schema = json.loads((CONTRACTS_DIR / "result.schema.json").read_text(encoding="utf-8"))
    for key in ("$schema", "$id", "title"):
        schema.pop(key, None)
    properties = schema["properties"]["defects"]["items"]["properties"]
    if rule == "none":
        properties["type"]["enum"].remove("element_misalignment")
    properties["bbox"]["items"]["maximum"] = COORDINATE_SCALE
    properties["bbox"]["description"] = "Four integers in order x1,y1,x2,y2, normalized to 0..1000, not pixel coordinates."
    properties["css_hint"]["description"] = "Complete selector-free CSS declarations or null. A bare property name is invalid."
    if targets:
        properties["type"]["enum"] = list(targets)
    if targets is not None:
        properties["css_hint"] = {"type": "null"}
    return schema


def _to_original_result(raw_text: str, width: int, height: int, rule: str) -> dict[str, Any]:
    normalized = validate_result(
        parse_strict_json(raw_text), width=COORDINATE_SCALE, height=COORDINATE_SCALE, rule=rule
    )
    for defect in normalized["defects"]:
        x1, y1, x2, y2 = defect["bbox"]
        defect["bbox"] = [
            x1 * width // COORDINATE_SCALE,
            y1 * height // COORDINATE_SCALE,
            (x2 * width + COORDINATE_SCALE - 1) // COORDINATE_SCALE,
            (y2 * height + COORDINATE_SCALE - 1) // COORDINATE_SCALE,
        ]
    normalized["defects"] = sort_defects(normalized["defects"])
    return validate_result(normalized, width=width, height=height, rule=rule, require_sorted=True)


class OpenRouterAuditEngine:
    def __init__(self, mode: str) -> None:
        _load_env_file()
        self.mode = mode
        self.model_name = _get_model_name(mode)
        self.base_url = os.getenv("OPENROUTER_BASE_URL", "https://openrouter.ai/api/v1").rstrip("/")
        self.api_key = os.getenv("OPENROUTER_API_KEY", "")
        self.timeout_s = max(5.0, float(os.getenv("OPENROUTER_TIMEOUT_SECONDS", "90")))
        self.last_trace: dict[str, Any] = {}
        if not self.api_key:
            raise ModelUnavailableError("未设置 OPENROUTER_API_KEY。请在项目根目录 .env 中填写 key。")

    def predict(self, image: Image.Image, rule: str = "none", *,
                targets: tuple[str, ...] | None = None, regions: list[list[int]] | None = None) -> dict[str, Any]:
        self.last_trace = {"raw_text": None}
        rgb = image.convert("RGB")
        buffer = BytesIO()
        rgb.save(buffer, format="PNG", optimize=True)
        image_data = base64.b64encode(buffer.getvalue()).decode("ascii")
        # Screen controls without disclosing a clean label.
        prompt = (_guided_prompt(rgb.width, rgb.height, targets, regions or []) if targets
                  else _prompt(rgb.width, rgb.height, rule))
        if targets == ():
            prompt += "\n本次仅检查视觉问题，css_hint 一律填 JSON 空值 null。"
        instruction = ("重点依据像素差异和给定规则复核各处可见异常。结合每处差异的上下文，检查文字、图形比例和位置，返回 JSON。"
                       if targets else "请检查这张截图并返回 JSON。")
        payload = {
            "model": self.model_name,
            "temperature": 0,
            "max_tokens": 4096 if targets is not None else 1200,
            "response_format": {
                "type": "json_schema",
                "json_schema": {"name": "ui_audit", "strict": True, "schema": _response_schema(rule, targets)},
            },
            "provider": {"require_parameters": True},
            "messages": [
                {"role": "system", "content": prompt},
                {
                    "role": "user",
                    "content": [
                        {"type": "text", "text": instruction},
                        {"type": "image_url", "image_url": {"url": f"data:image/png;base64,{image_data}"}},
                    ],
                },
            ],
        }
        if targets is not None and self.model_name.startswith("deepseek/deepseek-v4-flash-vision"):
            # Reserve the response budget for the structured answer in interactive demos.
            payload["reasoning"] = {"enabled": False}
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
            self.last_trace["http_status"] = getattr(response, "status_code", None)
            response.raise_for_status()
            body = response.json()
            if not isinstance(body, dict):
                raise InvalidOutputError("OpenRouter 返回的响应不是 JSON 对象。")
            self.last_trace["provider"] = body.get("provider")
            self.last_trace["served_model"] = body.get("model")
            raw_text = _message_text(body)
            self.last_trace["raw_text"] = raw_text
            finish_reason = body["choices"][0].get("finish_reason")
            self.last_trace["finish_reason"] = finish_reason
            usage = body.get("usage")
            if isinstance(usage, dict):
                self.last_trace["usage"] = {
                    key: usage[key]
                    for key in ("prompt_tokens", "completion_tokens", "total_tokens", "cost")
                    if isinstance(usage.get(key), (int, float))
                }
            if finish_reason == "length":
                self.last_trace["failure_reason"] = "truncated"
                raise InvalidOutputError("模型回答达到输出长度上限。")
        except InvalidOutputError:
            raise
        except requests.Timeout as exc:
            self.last_trace["failure_reason"] = "timeout"
            raise ModelUnavailableError("OpenRouter 请求超时。") from exc
        except requests.RequestException as exc:
            raise ModelUnavailableError("OpenRouter 请求失败，请检查 key、网络和模型配置。") from exc
        except (ValueError, TypeError) as exc:
            raise InvalidOutputError("OpenRouter 返回了无法读取的响应。") from exc

        try:
            return _to_original_result(raw_text, rgb.width, rgb.height, rule)
        except ContractValidationError as exc:
            self.last_trace["failure_reason"] = (
                "invalid_bbox" if any(".bbox " in error for error in exc.errors) else "invalid_structure"
            )
            raise InvalidOutputError("模型结果未通过 Contract v1 校验。") from exc


def load_engine(mode: str, adapter_dir: str | None = None) -> OpenRouterAuditEngine:
    """Load the configured OpenRouter engine for C's EngineManager."""
    if adapter_dir:
        raise ModelUnavailableError("当前运行时仅支持 OpenRouter。使用本地适配器需要部署本地模型运行时。")
    return OpenRouterAuditEngine(mode)
