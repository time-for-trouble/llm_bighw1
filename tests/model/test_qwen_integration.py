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
