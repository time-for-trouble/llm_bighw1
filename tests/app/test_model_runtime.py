"""Offline tests for Agent B's OpenRouter runtime."""

import json
from pathlib import Path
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


def test_openrouter_switch_routes_only_configured_models(monkeypatch):
    monkeypatch.setenv("OPENROUTER_API_KEY", "offline-test-key")
    monkeypatch.setenv("OPENROUTER_BASE_MODEL", "google/gemma-3-4b-it")
    monkeypatch.setenv("OPENROUTER_QLORA_MODEL", "deepseek/deepseek-v4-flash-vision-exp")
    config = AppConfig(engine_mode="qlora", model_provider="openrouter")
    png = (Path(__file__).resolve().parents[2] / "contracts/fixtures/button.png").read_bytes()
    files = {"file": ("screen.png", png, "image/png")}
    with TestClient(create_app(config)) as client, patch(
        "model.runtime.requests.post", return_value=FakeResponse('{"defects":[]}')
    ) as post:
        health = client.get("/api/v1/health").json()
        assert health["default_model"] == "openrouter-qlora"
        assert "offline-test-key" not in json.dumps(health)
        assert {m["id"]: m["name"] for m in health["models"]} == {
            "openrouter-base": "google/gemma-3-4b-it",
            "openrouter-qlora": "deepseek/deepseek-v4-flash-vision-exp",
        }
        for route, engine, model in [
            ("openrouter-base", "base", "google/gemma-3-4b-it"),
            ("openrouter-qlora", "qlora", "deepseek/deepseek-v4-flash-vision-exp"),
            ("openrouter-base", "base", "google/gemma-3-4b-it"),
            (None, "qlora", "deepseek/deepseek-v4-flash-vision-exp"),
        ]:
            data = {"model_id": route} if route else {}
            response = client.post("/api/v1/audit", data=data, files=files)
            assert response.status_code == 200
            assert response.json()["engine"] == engine
            assert post.call_args.kwargs["json"]["model"] == model
        bad = client.post("/api/v1/audit", data={"model_id": "other/model"}, files=files)
        assert bad.status_code == 422
        assert post.call_count == 4


def test_guided_gallery_keeps_model_results_and_measurements_separate(monkeypatch):
    monkeypatch.setenv("OPENROUTER_API_KEY", "offline-test-key")
    monkeypatch.setenv("OPENROUTER_QLORA_MODEL", "deepseek/deepseek-v4-flash-vision-exp")
    cases = Path(__file__).resolve().parents[2] / "agent-a/demo/cases"
    config = AppConfig(engine_mode="qlora", model_provider="openrouter", cases_dir=cases)
    with TestClient(create_app(config)) as client, patch(
        "model.runtime.requests.post", return_value=FakeResponse('{"defects":[]}')
    ) as post:
        assert client.get("/api/v1/health").json()["gallery_guidance"] is True
        total = 0
        controls = 0
        for case in client.get("/api/v1/cases").json()["cases"]:
            path = "/api/v1/cases/" + case["id"]
            reference = client.get(path + "/reference").json()["measurements"]
            total += len(reference)
            controls += not reference
            for mode in ("base", "qlora"):
                response = client.post(path + "/audit", data={"model_id": "openrouter-" + mode})
                assert response.status_code == 200
                data = response.json()
                assert data["prediction"]["engine"] == mode
                assert data["prediction"]["result"]["defects"] == []
                guide = data["guide"]
                assert guide["targets"] == list(reference)
                assert {d["type"]: d["bbox"] for d in guide["measurements"]} == {
                    key: row["bbox"] for key, row in reference.items()
                }
                payload = post.call_args.kwargs["json"]
                prompt = payload["messages"][0]["content"]
                schema = payload["response_format"]["json_schema"]["schema"]
                types = schema["properties"]["defects"]["items"]["properties"]["type"]["enum"]
                assert "正常对照" not in prompt and "referenceTarget" not in prompt
                assert all(d["explanation"] not in prompt for d in guide["measurements"])
                if reference:
                    assert types == list(reference)
                    assert all(kind in prompt for kind in types)
                    assert guide["search_regions"] and "逐像素" in prompt
                else:
                    assert len(types) == 4 and not guide["search_regions"] and "逐像素" not in prompt
        assert (total, controls, post.call_count) == (21, 2, 30)
        unknown = client.post("/api/v1/cases/not-registered/audit", data={"model_id": "openrouter-qlora"})
        assert unknown.status_code == 404 and post.call_count == 30
        post.return_value = FakeResponse("invalid")
        failure = client.post("/api/v1/cases/case-checkout-mobile/audit", data={"model_id": "openrouter-base"})
        assert failure.status_code == 502 and "prediction" not in failure.json()
        assert len(failure.json()["guide"]["measurements"]) == 2


def test_release_excludes_environment_and_temporary_files(tmp_path):
    for name in (".env", ".env.local", ".env.example"):
        (tmp_path / name).write_text("OPENROUTER_API_KEY=", encoding="utf-8")
    temporary = tmp_path / ".tmp"
    temporary.mkdir()
    (temporary / "test-screenshot.png").write_bytes(b"temporary")
    assert [path.name for path in collect_files(tmp_path)] == [".env.example"]
