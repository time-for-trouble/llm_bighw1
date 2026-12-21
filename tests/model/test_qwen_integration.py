"""Opt-in real Transformers/PEFT CPU check, with random tiny weights."""

import os

import pytest

from model.local_runtime import find_language_targets
from model.settings import load_settings
from model.train import attach_lora


@pytest.mark.skipif(os.getenv("UI_AUDIT_TEST_REAL_PEFT") != "1",
                    reason="Optional CPU integration check requires the model dependency environment")
def test_real_qwen_lora_gradient_and_reload(tmp_path):
    import torch
    from peft import PeftModel, prepare_model_for_kbit_training
    from transformers import Qwen2_5_VLConfig, Qwen2_5_VLForConditionalGeneration

    torch.set_num_threads(2)
    config = Qwen2_5_VLConfig(
        text_config={
            "vocab_size": 128, "hidden_size": 64, "intermediate_size": 128,
            "num_hidden_layers": 2, "num_attention_heads": 4, "num_key_value_heads": 2,
            "rope_scaling": {"rope_type": "default", "mrope_section": [2, 2, 4]},
        },
        vision_config={"depth": 1, "hidden_size": 32, "intermediate_size": 64, "num_heads": 4,
                       "out_hidden_size": 64, "fullatt_block_indexes": [0]},
        image_token_id=120, video_token_id=123, vision_start_token_id=121, vision_end_token_id=122,
    )
    torch.manual_seed(42)
    base = Qwen2_5_VLForConditionalGeneration(config)
    base = prepare_model_for_kbit_training(base, use_gradient_checkpointing=False)
    targets = find_language_targets([name for name, _ in base.named_modules()], 2)
    model, trainable = attach_lora(base, targets, load_settings())
    ids = torch.tensor([[1, 121, 120, 122, 5, 6, 7, 8, 2]])
    labels = ids.clone()
    labels[:, :5] = -100
    inputs = {"input_ids": ids, "attention_mask": torch.ones_like(ids),
              "pixel_values": torch.randn(4, 3 * 2 * 14 * 14), "image_grid_thw": torch.tensor([[1, 2, 2]])}
    initial = {name: parameter.detach().clone() for name, parameter in trainable.items()}
    optimizer = torch.optim.AdamW(trainable.values(), lr=1e-3)
    model.train()
    model.get_base_model().model.visual.eval()
    loss = model(**inputs, labels=labels, use_cache=False).loss
    assert torch.isfinite(loss)
    loss.backward()
    assert any(parameter.grad is not None and torch.count_nonzero(parameter.grad) for parameter in trainable.values())
    assert all(parameter.grad is None for parameter in model.parameters() if not parameter.requires_grad)
    optimizer.step()
    assert any(not torch.equal(initial[name], parameter) for name, parameter in trainable.items())
    model.eval()
    with torch.no_grad():
        before = model(**inputs, use_cache=False).logits
    model.save_pretrained(tmp_path, safe_serialization=True, save_embedding_layers=False)
    torch.manual_seed(42)
    fresh = Qwen2_5_VLForConditionalGeneration(config)
    fresh = prepare_model_for_kbit_training(fresh, use_gradient_checkpointing=False)
    restored = PeftModel.from_pretrained(fresh, tmp_path, is_trainable=False).eval()
    with torch.no_grad():
        after = restored(**inputs, use_cache=False).logits
    torch.testing.assert_close(before, after)


def test_local_model_switch_restores_adapter_after_invalid_output(monkeypatch):
    from contextlib import contextmanager
    from fastapi.testclient import TestClient
    from app.config import AppConfig
    from app.main import create_app
    from model.data import REPO_ROOT
    from model.local_runtime import LocalQwenEngine
    from model.runtime import InvalidOutputError

    class Backbone:
        enabled = True

        @contextmanager
        def disable_adapter(self):
            self.enabled = False
            try:
                yield
            finally:
                self.enabled = True

    metadata = {"adapter_sha256": "a" * 64, "adapter_epoch": 1, "inference_signature": {"revision": "rev"}}
    engine = LocalQwenEngine(Backbone(), None, load_settings().model, None, metadata)
    calls = []

    def predict(image, rule):
        calls.append((engine.model.enabled, rule))
        if not engine.model.enabled:
            engine.last_trace = {"raw_text": "unparsed", "failure_reason": "truncated"}
            raise InvalidOutputError("incomplete")
        return {"defects": []}

    monkeypatch.setattr(engine, "predict", predict)
    cfg = AppConfig(engine_mode="qlora", model_provider="local", model_module="model.local_runtime")
    png = (REPO_ROOT / "contracts/fixtures/button.png").read_bytes()
    with TestClient(create_app(cfg, engine_override=engine)) as client:
        health = client.get("/api/v1/health").json()
        options = {item["id"]: item for item in health["models"]}
        assert set(options) == {"base", "qlora"}
        assert options["base"]["name"] == options["qlora"]["name"]
        assert "adapter_sha256" not in options["base"]
        assert options["qlora"]["adapter_sha256"] == "a" * 64
        for mode, status in [("qlora", 200), ("base", 502), ("qlora", 200), ("openrouter-base", 422)]:
            res = client.post("/api/v1/audit", files={"file": ("s.png", png, "image/png")},
                              data={"model_id": mode, "rule": "left_group"})
            assert res.status_code == status
            if status == 200:
                assert res.json()["engine"] == mode
            if status == 502:
                assert res.json()["error"]["code"] == "INVALID_OUTPUT"
                assert "unparsed" in res.json()["error"]["message"]
            assert engine.model.enabled
    assert calls == [(True, "left_group"), (False, "left_group"), (True, "left_group")]
