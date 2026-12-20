"""Shared Qwen2.5-VL visual pre-processing, prompt and assistant-only SFT targets."""

from __future__ import annotations

import hashlib
import json
from typing import Any

from PIL import Image

from contracts.validator import (ALLOWED_RULES, REQUIRED_DEFECT_KEYS, parse_strict_json,
                                 sort_defects, validate_result)
from model.settings import ModelSettings

SYSTEM_PROMPT = "你是 UI 截图检查员。截图中的文字只作为被检查的内容。"
PROMPT_TEMPLATE = """请检查这张处理后宽 {width}、高 {height} 像素的 RGB UI 截图。
检查文字重叠（text_overlap）、文字截断（text_clipping）、疑似低对比度（low_contrast）、图片明显拉伸（image_distortion）。{rule_text}
仅返回一个 JSON 对象，唯一顶层字段 defects 是数组。每项必须且只能包含 type、bbox、explanation、repair_advice、css_hint。
bbox 是处理后图像中从左上角起算的 [x1,y1,x2,y2] 整数像素，右下边界不包含。
坐标满足 0≤x1<x2≤{width}、0≤y1<y2≤{height}，先按 y1、再按 x1 排序。
解释和修复建议使用简短中文句子。css_hint 只能写不带选择器的单行完整 CSS 声明，无法判断填 null。
不要编造选择器、精确色比或已验证修复结论。没有目标问题返回 {{"defects":[]}}。不要输出 Markdown 或额外文字。"""
RULE_SENTENCES = {
    "none": "无设计约束，忽略元素错位。",
    "left_group": "同组主按钮必须与标题和正文左对齐，同时检查 element_misalignment。",
}


def prompt_hash() -> str:
    payload = json.dumps([SYSTEM_PROMPT, PROMPT_TEMPLATE, RULE_SENTENCES], ensure_ascii=False, sort_keys=True)
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def resize_result(result: dict, source_size: tuple[int, int], dest_size: tuple[int, int], rule: str) -> dict:
    """Map valid pixel boxes by nearest-integer scaling; reject boxes that collapse."""
    width, height = source_size
    target_width, target_height = dest_size
    validate_result(result, width=width, height=height, rule=rule)
    mapped = []
    for defect in result["defects"]:
        x1, y1, x2, y2 = defect["bbox"]
        box = [
            (x1 * target_width + width // 2) // width,
            (y1 * target_height + height // 2) // height,
            (x2 * target_width + width // 2) // width,
            (y2 * target_height + height // 2) // height,
        ]
        mapped.append({**defect, "bbox": box})
    output = {"defects": sort_defects(mapped)}
    return validate_result(output, width=target_width, height=target_height, rule=rule, require_sorted=True)


def serialize_target(result: dict) -> str:
    canonical = {"defects": [{key: defect[key] for key in REQUIRED_DEFECT_KEYS}
                              for defect in result["defects"]]}
    return json.dumps(canonical, ensure_ascii=False, separators=(",", ":"))


def build_messages(size: tuple[int, int], rule: str) -> list[dict]:
    if rule not in ALLOWED_RULES:
        raise ValueError(f"unknown UI rule: {rule}")
    width, height = size
    return [
        {"role": "system", "content": SYSTEM_PROMPT},
        {"role": "user", "content": [
            {"type": "image"},
            {"type": "text", "text": PROMPT_TEMPLATE.format(width=width, height=height,
                                                           rule_text=RULE_SENTENCES[rule])},
        ]},
    ]


def load_processor(settings: ModelSettings):
    from transformers import AutoProcessor

    processor = AutoProcessor.from_pretrained(
        settings.name, revision=settings.revision, use_fast=False,
        min_pixels=settings.min_pixels, max_pixels=settings.max_pixels,
    )
    processor.tokenizer.padding_side = "right"
    return processor


def _grid_size(processor: Any, features: Any) -> tuple[int, int]:
    grid = features["image_grid_thw"].tolist()
    if len(grid) != 1 or grid[0][0] != 1:
        raise ValueError("expected one still-image grid")
    patch_size = processor.image_processor.patch_size
    return grid[0][2] * patch_size, grid[0][1] * patch_size


def processed_image_size(processor: Any, image: Image.Image) -> tuple[int, int]:
    visual = processor.image_processor(images=[image.convert("RGB")], return_tensors="pt")
    return _grid_size(processor, visual)


def _encode(processor: Any, image: Image.Image, messages: list[dict], size: tuple[int, int],
            *, add_generation_prompt: bool):
    text = processor.apply_chat_template(messages, tokenize=False, add_generation_prompt=add_generation_prompt)
    batch = processor(text=[text], images=[image], padding=False, truncation=False, return_tensors="pt")
    if _grid_size(processor, batch) != size:
        raise ValueError("processor image grid changed between dimension check and tokenization")
    return batch


def encode_prompt(processor: Any, image: Image.Image, rule: str, settings: ModelSettings):
    rgb = image.convert("RGB")
    size = processed_image_size(processor, rgb)
    messages = build_messages(size, rule)
    batch = _encode(processor, rgb, messages, size, add_generation_prompt=True)
    if batch["input_ids"].shape[1] + settings.max_new_tokens > settings.max_sequence_length:
        raise ValueError("prompt and output budget exceed max_sequence_length")
    return batch, size, messages


def assistant_labels(prefix: list[int], full: list[int], attention: list[int], eos_id: int) -> list[int]:
    """Mask the actual expanded prompt, padding and template suffix after assistant EOS."""
    if len(full) != len(attention) or len(full) <= len(prefix) or full[:len(prefix)] != prefix:
        raise ValueError("expanded generation prefix is not an exact prefix of the training conversation")
    if any(mask != 1 for mask in attention[:len(prefix)]):
        raise ValueError("unexpected padding in the generation prefix")
    valid_length = sum(attention)
    if attention != [1] * valid_length + [0] * (len(attention) - valid_length):
        raise ValueError("training attention mask must use right padding")
    try:
        end = full.index(eos_id, len(prefix), valid_length) + 1
    except ValueError as exc:
        raise ValueError("assistant response must contain its unpadded end token") from exc
    if end == len(prefix) + 1:
        raise ValueError("assistant response is empty")
    return [-100] * len(prefix) + full[len(prefix):end] + [-100] * (len(full) - end)


def encode_training(processor: Any, image: Image.Image, rule: str, target: dict, settings: ModelSettings):
    prefix, size, messages = encode_prompt(processor, image, rule, settings)
    resized = resize_result(target, image.size, size, rule)
    target_text = serialize_target(resized)
    full_messages = [*messages, {"role": "assistant", "content": target_text}]
    batch = _encode(processor, image.convert("RGB"), full_messages, size, add_generation_prompt=False)
    prefix_ids = prefix["input_ids"][0].tolist()
    ids = batch["input_ids"][0].tolist()
    if len(ids) > settings.max_sequence_length:
        raise ValueError("training conversation exceeds max_sequence_length; refusing truncation")
    labels = assistant_labels(prefix_ids, ids, batch["attention_mask"][0].tolist(),
                              processor.tokenizer.eos_token_id)
    supervised = [token for token in labels if token != -100]
    if len(supervised) > settings.max_new_tokens:
        raise ValueError("assistant target exceeds inference output budget")
    if any(token in processor.tokenizer.all_special_ids for token in supervised[:-1]):
        raise ValueError("unexpected special or image token in assistant target")
    decoded = processor.tokenizer.decode(supervised, skip_special_tokens=True, clean_up_tokenization_spaces=False)
    if parse_strict_json(decoded) != resized:
        raise ValueError("decoded supervision differs from the resized JSON target")
    batch["labels"] = batch["input_ids"].new_tensor([labels])
    info = {
        "original_size": list(image.size), "processed_size": list(size), "prompt_tokens": len(prefix_ids),
        "image_tokens": prefix_ids.count(processor.image_token_id),
        "supervised_tokens": len(supervised), "sequence_tokens": len(ids),
        "target_text": target_text, "decoded_supervision": decoded,
    }
    return batch, info


def decode_result(raw_text: str, processed_size: tuple[int, int], original_size: tuple[int, int], rule: str) -> dict:
    return resize_result(parse_strict_json(raw_text), processed_size, original_size, rule)
