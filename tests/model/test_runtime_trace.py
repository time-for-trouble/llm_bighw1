import json
from unittest.mock import patch

import pytest
import requests
from PIL import Image

from model.runtime import InvalidOutputError, ModelUnavailableError, OpenRouterAuditEngine


def response(status, body):
    result = requests.Response()
    result.status_code = status
    result.url = "https://openrouter.ai/api/v1/chat/completions"
    result._content = json.dumps(body).encode("utf-8")
    return result


def test_trace_preserves_first_text_and_resets_for_service_failure(monkeypatch):
    monkeypatch.setenv("OPENROUTER_API_KEY", "test-key")
    engine = OpenRouterAuditEngine("base")
    answer = '{"defects":[]}'
    valid = response(200, {"provider": "test", "choices": [{"finish_reason": "stop", "message": {"content": answer}}]})
    unavailable = response(429, {"error": {"message": "rate limit"}})
    truncated = response(200, {"choices": [{"finish_reason": "length", "message": {"content": answer}}]})
    with patch("model.runtime.requests.post", side_effect=[valid, unavailable, truncated]) as post:
        assert engine.predict(Image.new("RGB", (30, 40))) == {"defects": []}
        assert engine.last_trace["raw_text"] == answer
        assert engine.last_trace["http_status"] == 200
        with pytest.raises(ModelUnavailableError):
            engine.predict(Image.new("RGB", (30, 40)))
        assert engine.last_trace == {"raw_text": None, "http_status": 429}
        with pytest.raises(InvalidOutputError):
            engine.predict(Image.new("RGB", (30, 40)))
        assert engine.last_trace["raw_text"] == answer
        assert engine.last_trace["failure_reason"] == "truncated"
        assert post.call_count == 3


def test_timeout_is_recorded_without_retry(monkeypatch):
    monkeypatch.setenv("OPENROUTER_API_KEY", "test-key")
    engine = OpenRouterAuditEngine("qlora")
    with patch("model.runtime.requests.post", side_effect=requests.Timeout) as post:
        with pytest.raises(ModelUnavailableError):
            engine.predict(Image.new("RGB", (30, 40)))
    assert engine.last_trace == {"raw_text": None, "failure_reason": "timeout"}
    assert post.call_count == 1
