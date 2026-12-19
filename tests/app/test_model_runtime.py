"""Offline tests for Agent B's OpenRouter runtime."""

import json
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app.config import AppConfig
from app.main import create_app
from model.runtime import InvalidOutputError, OpenRouterAuditEngine
from scripts.release.package_release import collect_files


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
        "bbox": [25, 70, 750, 660],
        "explanation": "按钮文字被截断。",
        "repair_advice": "允许按钮按内容扩展。",
        "css_hint": "width: auto;",
    }]}
    with patch("model.runtime.requests.post", return_value=FakeResponse(json.dumps(result))) as post:
        output = engine.predict(Image.new("RGB", (40, 30), "white"))
    assert output["defects"][0]["bbox"] == [1, 2, 30, 20]
    payload = post.call_args.kwargs["json"]
    assert payload["response_format"]["type"] == "json_schema"
    assert payload["provider"]["require_parameters"] is True


def test_runtime_rejects_out_of_range_normalized_box(monkeypatch):
    monkeypatch.setenv("OPENROUTER_API_KEY", "test-key")
    engine = OpenRouterAuditEngine("base")
    payload = {"defects": [{"type": "text_clipping", "bbox": [25, 50, 1001, 1000],
                            "explanation": "文字内容被截断。", "repair_advice": "增加按钮宽度。", "css_hint": None}]}
    with patch("model.runtime.requests.post", return_value=FakeResponse(json.dumps(payload))):
        with pytest.raises(InvalidOutputError):
            engine.predict(Image.new("RGB", (390, 844), "white"))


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


def test_openrouter_target_ready_without_local_adapter(monkeypatch):
    monkeypatch.setenv("OPENROUTER_API_KEY", "test-key")
    config = AppConfig(engine_mode="qlora", model_provider="openrouter")
    with TestClient(create_app(config)) as client:
        health = client.get("/api/v1/health").json()
    assert health["ready"] is True
    assert health["engine"] == "qlora"


def test_release_excludes_environment_and_temporary_files(tmp_path):
    for name in (".env", ".env.local", ".env.example"):
        (tmp_path / name).write_text("OPENROUTER_API_KEY=", encoding="utf-8")
    temporary = tmp_path / ".tmp"
    temporary.mkdir()
    (temporary / "test-screenshot.png").write_bytes(b"temporary")
    assert [path.name for path in collect_files(tmp_path)] == [".env.example"]
