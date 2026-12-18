"""Offline tests for Agent B's OpenRouter runtime."""

import json
from unittest.mock import patch

from PIL import Image

from model.runtime import InvalidOutputError, OpenRouterAuditEngine


class FakeResponse:
    def __init__(self, content: str):
        self.content = content

    def raise_for_status(self):
        return None

    def json(self):
        return {"choices": [{"message": {"content": self.content}}]}


def test_runtime_maps_base_model_and_validates_result(monkeypatch):
    monkeypatch.setenv("OPENROUTER_API_KEY", "test-key")
    monkeypatch.setenv("OPENROUTER_BASE_MODEL", "test/base")
    engine = OpenRouterAuditEngine("base")
    assert engine.model_name == "test/base"

    result = {"defects": [{
        "type": "text_clipping",
        "bbox": [1, 2, 30, 20],
        "explanation": "按钮文字被截断。",
        "repair_advice": "允许按钮按内容扩展。",
        "css_hint": "width: auto;",
    }]}
    with patch("model.runtime.requests.post", return_value=FakeResponse(json.dumps(result))):
        output = engine.predict(Image.new("RGB", (40, 30), "white"))
    assert output == result


def test_runtime_rejects_fenced_json(monkeypatch):
    monkeypatch.setenv("OPENROUTER_API_KEY", "test-key")
    engine = OpenRouterAuditEngine("qlora")
    with patch(
        "model.runtime.requests.post",
        return_value=FakeResponse('```json {"defects": []} ```'),
    ):
        try:
            engine.predict(Image.new("RGB", (40, 30), "white"))
        except InvalidOutputError:
            pass
        else:
            raise AssertionError("fenced JSON must be rejected by the strict contract")
