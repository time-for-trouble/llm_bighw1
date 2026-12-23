"""CUDA Qwen2.5-VL runtime used for same-base evaluation and C's application."""

from __future__ import annotations

import hashlib
import importlib.metadata
import json
import os
import re
from pathlib import Path
from typing import Any

from PIL import Image

from contracts.validator import ContractValidationError
from model.data import sha256_file
from model.qwen_io import decode_result, encode_prompt, load_processor, prompt_hash
from model.runtime import InvalidOutputError, ModelUnavailableError
from model.settings import DEFAULT_CONFIG, ModelSettings, load_settings

QUANTIZATION = {"bits": 4, "type": "nf4", "double_quant": True, "skip_modules": ["model.visual", "lm_head"]}
PROJECTION_NAMES = ("q_proj", "k_proj", "v_proj", "o_proj")
LANGUAGE_ATTENTION = re.compile(r"(?:^|\.)language_model\.layers\.(\d+)\.self_attn\.(q_proj|k_proj|v_proj|o_proj)$")


def find_language_targets(module_names: list[str], num_layers: int) -> list[str]:
    """Select exact language self-attention paths and confirm all decoder layers are covered."""
    selected = {}
    for name in module_names:
        match = LANGUAGE_ATTENTION.search(name)
        if match:
            key = (int(match[1]), match[2])
            if key in selected:
                raise ValueError(f"duplicate language attention projection: {key}")
            selected[key] = name
    expected = {(layer, projection) for layer in range(num_layers) for projection in PROJECTION_NAMES}
    if set(selected) != expected:
        raise ValueError(f"language projection coverage differs from expected {num_layers} decoder layers")
    return [selected[(layer, projection)] for layer in range(num_layers) for projection in PROJECTION_NAMES]


def package_versions() -> dict[str, str]:
    packages = ("torch", "torchvision", "transformers", "peft", "accelerate", "bitsandbytes", "Pillow", "scipy")
    return {package: importlib.metadata.version(package) for package in packages}


def inference_signature(settings: ModelSettings, processor: Any) -> dict:
    template = json.dumps(processor.chat_template, ensure_ascii=False, sort_keys=True)
    return {
        "base_model": settings.name, "revision": settings.revision,
        "prompt_sha256": prompt_hash(),
        "chat_template_sha256": hashlib.sha256(template.encode("utf-8")).hexdigest(),
        "min_pixels": settings.min_pixels, "max_pixels": settings.max_pixels,
        "max_sequence_length": settings.max_sequence_length, "max_new_tokens": settings.max_new_tokens,
        "quantization": QUANTIZATION, "attention": "sdpa", "processor_use_fast": False,
        "decoding": "greedy",
    }


def load_backbone(settings: ModelSettings, *, training: bool):
    import torch
    from peft import prepare_model_for_kbit_training
    from transformers import BitsAndBytesConfig, Qwen2_5_VLForConditionalGeneration

    if not torch.cuda.is_available():
        raise ModelUnavailableError("本地 QLoRA 运行时需要可用的 NVIDIA CUDA 显卡。")
    torch.cuda.set_device(0)
    bf16_available = torch.cuda.is_bf16_supported(including_emulation=False)
    if settings.compute_dtype == "bf16" and not bf16_available:
        raise ModelUnavailableError("当前显卡不支持配置要求的原生 BF16。")
    use_bf16 = settings.compute_dtype == "bf16" or (settings.compute_dtype == "auto" and bf16_available)
    dtype = torch.bfloat16 if use_bf16 else torch.float16
    processor = load_processor(settings)
    quantization = BitsAndBytesConfig(
        load_in_4bit=True, bnb_4bit_quant_type="nf4", bnb_4bit_use_double_quant=True,
        bnb_4bit_compute_dtype=dtype, llm_int8_skip_modules=list(QUANTIZATION["skip_modules"]),
    )
    model = Qwen2_5_VLForConditionalGeneration.from_pretrained(
        settings.name, revision=settings.revision, dtype=dtype, device_map={"": 0},
        quantization_config=quantization, attn_implementation="sdpa",
    )
    modules = dict(model.named_modules())
    targets = find_language_targets(list(modules), model.config.text_config.num_hidden_layers)
    if not model.is_loaded_in_4bit or any(type(modules[name].weight).__name__ != "Params4bit" for name in targets):
        raise RuntimeError("expected all language attention targets to be 4-bit NF4 weights")
    if any(name.startswith("model.visual.") and type(module).__name__ == "Linear4bit"
           for name, module in modules.items()):
        raise RuntimeError("the frozen visual encoder must stay outside 4-bit linear replacement")
    # Keep non-quantized parameter preparation identical during training, validation and inference.
    model = prepare_model_for_kbit_training(
        model, use_gradient_checkpointing=training, gradient_checkpointing_kwargs={"use_reentrant": False},
    )
    metadata = {
        "inference_signature": inference_signature(settings, processor),
        "compute_dtype": str(dtype).split(".")[-1],
        "packages": package_versions(), "gpu": torch.cuda.get_device_name(0),
        "cuda_version": torch.version.cuda, "gpu_memory_bytes": torch.cuda.get_device_properties(0).total_memory,
    }
    return model, processor, dtype, targets, metadata


class LocalQwenEngine:
    def __init__(self, model: Any, processor: Any, settings: ModelSettings, dtype: Any, metadata: dict):
        self.model = model
        self.processor = processor
        self.settings = settings
        self.dtype = dtype
        self.metadata = metadata
        self.model_name = settings.name
        self.last_trace: dict[str, Any] = {}

    def predict_mode(self, image: Image.Image, *, rule: str, mode: str) -> dict:
        if mode not in {"base", "qlora"}:
            raise ModelUnavailableError("未知的模型版本。")
        if mode == "base" and self.metadata.get("adapter_sha256"):
            # PEFT restores the active adapter even if decoding or validation fails.
            with self.model.disable_adapter():
                return self.predict(image, rule)
        if mode == "qlora" and not self.metadata.get("adapter_sha256"):
            raise ModelUnavailableError("微调适配器未加载。")
        return self.predict(image, rule)

    def predict(self, image: Image.Image, rule: str = "none") -> dict:
        import torch

        self.last_trace = {"raw_text": None}
        try:
            inputs, size, _ = encode_prompt(self.processor, image, rule, self.settings)
            inputs = inputs.to(self.model.device)
            length = inputs["input_ids"].shape[1]
            self.last_trace.update({"processed_size": list(size), "prompt_tokens": length})
        except (ValueError, RuntimeError) as exc:
            self.last_trace["failure_reason"] = "input_processing"
            raise ModelUnavailableError("截图无法完成本地模型预处理。") from exc
        try:
            torch.cuda.synchronize()
            torch.cuda.reset_peak_memory_stats()
            self.model.eval()
            eos = self.processor.tokenizer.eos_token_id
            allowed_stop = self.model.generation_config.eos_token_id
            if isinstance(allowed_stop, int):
                allowed_stop = [allowed_stop]
            eos_ids = sorted(set(allowed_stop or []) | {eos})
            with torch.inference_mode(), torch.autocast("cuda", dtype=self.dtype):
                output = self.model.generate(
                    **inputs, do_sample=False, num_beams=1, max_new_tokens=self.settings.max_new_tokens,
                    use_cache=True, eos_token_id=eos_ids, pad_token_id=self.processor.tokenizer.pad_token_id,
                )
            torch.cuda.synchronize()
            self.last_trace["peak_gpu_memory_bytes"] = torch.cuda.max_memory_allocated()
            generated = output[0, length:].tolist()
            answer = generated[:-1] if generated and generated[-1] in eos_ids else generated
            raw = self.processor.tokenizer.decode(answer, skip_special_tokens=False,
                                                  clean_up_tokenization_spaces=False)
            self.last_trace.update({"raw_text": raw, "generated_tokens": len(generated)})
        except (ValueError, RuntimeError) as exc:
            self.last_trace["failure_reason"] = "generation_error"
            if isinstance(exc, torch.cuda.OutOfMemoryError):
                self.last_trace["failure_reason"] = "out_of_memory"
            raise ModelUnavailableError("本地模型生成失败。") from exc

        special_ids = set(self.processor.tokenizer.all_special_ids)
        if any(token in special_ids for token in answer):
            self.last_trace["has_special_tokens"] = True
        if len(generated) >= self.settings.max_new_tokens and generated[-1] not in eos_ids:
            self.last_trace.update({"finish_reason": "length", "failure_reason": "truncated"})
            raise InvalidOutputError("本地模型回答达到输出长度上限。")
        self.last_trace["finish_reason"] = "stop" if generated and generated[-1] in eos_ids else "other"
        if self.last_trace.get("has_special_tokens"):
            self.last_trace["failure_reason"] = "invalid_structure"
            raise InvalidOutputError("本地模型回答包含额外的特殊 token。")
        try:
            return decode_result(raw, size, image.size, rule)
        except ContractValidationError as exc:
            self.last_trace["failure_reason"] = (
                "invalid_bbox" if any(".bbox " in error for error in exc.errors) else "invalid_structure"
            )
            raise InvalidOutputError("本地模型输出未通过 Contract v1 校验。") from exc


def load_engine(mode: str, adapter_dir: str | None = None,
                *, config_path: Path | str | None = None) -> LocalQwenEngine:
    """Load a resident local base/adapter without falling back to an API or a mock."""
    if mode not in {"base", "qlora"}:
        raise ModelUnavailableError("本地模型模式只支持 base 或 qlora。")
    if mode == "qlora" and not adapter_dir:
        raise ModelUnavailableError("qlora 模式需要已训练适配器。")
    if mode == "base" and adapter_dir:
        raise ModelUnavailableError("base 模式必须清除适配器配置。")
    settings = load_settings(config_path or os.environ.get("UI_AUDIT_MODEL_CONFIG") or DEFAULT_CONFIG).model
    saved = None
    try:
        if adapter_dir:
            path = Path(adapter_dir)
            saved = json.loads((path / "training_metadata.json").read_text(encoding="utf-8"))
            weight_hash = sha256_file(path / "adapter_model.safetensors")
            if weight_hash != saved["adapter_sha256"]:
                raise ValueError("adapter checksum differs from training metadata")
            signature = saved["inference_signature"]
            if signature["base_model"] != settings.name or signature["revision"] != settings.revision:
                raise ValueError("adapter base model/revision differs from runtime")
        model, processor, dtype, _, metadata = load_backbone(settings, training=False)
        if saved:
            from peft import PeftModel

            if saved["inference_signature"] != metadata["inference_signature"]:
                raise ValueError("adapter inference settings differ from the training run")
            model = PeftModel.from_pretrained(model, adapter_dir, is_trainable=False)
            metadata["adapter_sha256"] = weight_hash
            metadata["adapter_training_kind"] = saved["run_kind"]
            metadata["adapter_epoch"] = saved.get("epoch")
        model.eval()
        return LocalQwenEngine(model, processor, settings, dtype, metadata)
    except ModelUnavailableError:
        raise
    except (ImportError, OSError, ValueError, KeyError, RuntimeError) as exc:
        raise ModelUnavailableError("本地模型或适配器加载失败，请检查 CUDA、依赖及训练配置。") from exc
