"""Check the Mac workbench and the GPU worker boundary without CUDA or credentials."""
from __future__ import annotations

import hashlib
import os
import tempfile
import threading
import time
from pathlib import Path
from unittest.mock import patch

import pytest
import uvicorn
from fastapi.testclient import TestClient

from app.config import AppConfig, REPO_ROOT
from app.main import create_app
from app.ssh_qwen import ServerQwen
from model.runtime import InvalidOutputError

CASES = REPO_ROOT / "agent-a/demo/cases"
SCREEN = (CASES / "case-notice-desktop-align/input.png").read_bytes()


class StubEngine:
    model_name = "Qwen/Qwen2.5-VL-3B-Instruct"
    metadata = {"adapter_sha256": "a" * 64, "adapter_epoch": 1, "inference_signature": {"revision": "rev"}}

    def __init__(self):
        self.calls = []

    def predict_mode(self, image, *, mode, rule):
        self.calls.append((mode, rule, hashlib.sha256(image.tobytes()).digest()))
        if mode == "base":
            self.last_trace = {"processed_size": list(image.size), "failure_reason": "invalid_structure",
                               "raw_text": '```json\n[{"defects":[]}]\n```'}
            raise InvalidOutputError("wrapped")
        return {"defects": []}

    predict = predict_mode


@pytest.fixture
def worker():
    engine = StubEngine()
    cfg = AppConfig(engine_mode="qlora", model_module="model.local_runtime", inference_only=True)
    # Unix socket paths on macOS can be shorter than pytest's full temporary path.
    if os.name != "posix":
        pytest.skip("The SSH launcher uses Unix sockets on macOS.")
    with tempfile.TemporaryDirectory(dir="/tmp") as tmp:
        sock = str(Path(tmp) / "worker.sock")
        server = uvicorn.Server(uvicorn.Config(create_app(cfg, engine_override=engine), uds=sock,
                                               log_level="error", log_config=None))
        thread = threading.Thread(target=server.run, daemon=True)
        thread.start()
        try:
            deadline = time.monotonic() + 5
            while not server.started and thread.is_alive() and time.monotonic() < deadline:
                time.sleep(0.01)
            assert server.started
            yield sock, engine
        finally:
            server.should_exit = True
            thread.join(5)


def test_qwen_ssh_upload_and_reference_use_identical_pixels_and_separate_model_ids(worker):
    sock, engine = worker
    cfg = AppConfig(engine_mode="qlora", model_provider="ssh", qwen_socket=sock, cases_dir=CASES)
    with patch("model.runtime.requests.post", side_effect=AssertionError("no external API")), \
            TestClient(create_app(cfg)) as client:
        health = client.get("/api/v1/health").json()
        assert health["ready"] and health["transport"] == "ssh" and health["default_model"] == "qlora"
        assert health["gallery_reference"] and not health.get("gallery_guidance")
        assert {m["id"] for m in health["models"]} == {"base", "qlora"}
        for mode in ("base", "qlora"):
            res = client.post("/api/v1/cases/case-notice-desktop-align/audit",
                              data={"model_id": mode, "workbench": True})
            assert res.status_code == 200
            payload = res.json()
            assert payload["prediction"]["engine"] == mode and not payload["prediction"]["result"]["defects"]
            assert payload["guide"]["reference_only"] and payload["guide"]["measurements"]
            if mode == "base":
                assert payload["recovery"]["kind"] == "normalized"
            else:
                assert "recovery" not in payload
        files = {"file": ("input.png", SCREEN, "image/png")}
        assert client.post("/api/v1/audit", files=files, data={"rule": "left_group"}).json()["engine"] == "qlora"
        assert client.post("/api/v1/audit", files=files, data={"model_id": "openrouter-base"}).status_code == 422
        assert [mode for mode, _, _ in engine.calls] == ["base", "qlora", "qlora"]
        assert len({(rule, digest) for _, rule, digest in engine.calls}) == 1
        assert engine.calls[0][1] == "left_group"


@pytest.mark.parametrize("socket", [None, "/tmp/ui-audit-no-such-worker/qwen.sock"])
def test_offline_never_calls_external_api(socket):
    cfg = AppConfig(engine_mode="qlora", model_provider="ssh", qwen_socket=socket)
    with patch("model.runtime.load_engine") as remote, TestClient(create_app(cfg)) as client:
        health = client.get("/api/v1/health").json()
        assert not health["ready"] and health["models"] == []
        assert client.post("/api/v1/audit", files={"file": SCREEN}).status_code == 503
        remote.assert_not_called()


def test_unverified_pair_cannot_receive_screenshot():
    cfg = AppConfig(engine_mode="qlora", model_provider="ssh")
    mismatch = {"ready": True, "model_loaded": True, "provider": "local", "default_model": "qlora", "engine": "qlora",
                "models": [{"id": name, "engine": name, "provider": "local", "name": StubEngine.model_name,
                            "revision": name, "adapter_sha256": "a" * 64 if name == "qlora" else None}
                           for name in ("base", "qlora")]}
    with patch.object(ServerQwen, "_request", return_value=mismatch) as request, TestClient(create_app(cfg)) as client:
        assert client.post("/api/v1/audit", files={"file": SCREEN}).status_code == 503
        request.assert_called_once_with("GET", "health")


def test_worker_error_is_preserved_without_using_reference_as_prediction(worker):
    sock, engine = worker
    cfg = AppConfig(engine_mode="qlora", model_provider="ssh", qwen_socket=sock, cases_dir=CASES)

    def invalid(image, **kwargs):
        engine.last_trace = {"processed_size": list(image.size), "failure_reason": "invalid_structure",
                             "raw_text": "unparsed Qwen output"}
        raise InvalidOutputError("invalid")

    engine.predict_mode = invalid
    with TestClient(create_app(cfg)) as client:
        result = client.post("/api/v1/cases/case-notice-desktop-align/audit",
                             data={"model_id": "base", "workbench": True})
        assert result.status_code == 502
        assert result.json()["error"]["code"] == "INVALID_OUTPUT"
        assert "unparsed Qwen output" in result.json()["error"]["message"]
        assert "prediction" not in result.json() and "guide" not in result.json()
