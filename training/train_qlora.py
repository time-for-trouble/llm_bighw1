"""
QLoRA / LoRA Multimodal Fine-tuning Script for UI-Audit (Qwen2.5-VL-3B-Instruct).

Designed for low-VRAM GPUs:
  - Free Google Colab T4 (16GB) / AutoDL RTX 4090 (24GB): full training (~30-45 mins for 1500 samples)
  - Local RTX 4060 Laptop (8GB): supported for smoke testing with --use-4bit --max-pixels 262144

Example usage:
  python training/train_qlora.py \
      --model-name Qwen/Qwen2.5-VL-3B-Instruct \
      --train-file data/generated/train.jsonl \
      --val-file data/generated/val.jsonl \
      --output-dir outputs/qwen25vl-ui-audit-lora \
      --epochs 3 \
      --use-4bit \
      --freeze-vision
"""

from __future__ import annotations

import argparse
import json
import math
import os
from pathlib import Path
from typing import Any, Dict, List

import torch
from PIL import Image
from torch.utils.data import DataLoader, Dataset
from transformers import AutoProcessor, get_cosine_schedule_with_warmup

try:
    from transformers import Qwen2_5_VLForConditionalGeneration as VLMModelClass
except ImportError:
    from transformers import AutoModelForImageTextToText as VLMModelClass

from peft import LoraConfig, get_peft_model, prepare_model_for_kbit_training


class UIAuditMultimodalDataset(Dataset):
    def __init__(self, jsonl_path: str, project_root: Path):
        self.project_root = project_root
        self.samples: List[Dict[str, Any]] = []
        with open(jsonl_path, "r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if line:
                    self.samples.append(json.loads(line))

    def __len__(self) -> int:
        return len(self.samples)

    def __getitem__(self, idx: int) -> Dict[str, Any]:
        row = self.samples[idx]
        img_rel = row["images"][0]
        img_path = Path(img_rel)
        if not img_path.is_absolute():
            img_path = self.project_root / img_path
        image = Image.open(img_path).convert("RGB")
        return {
            "messages": row["messages"],
            "image": image,
        }


def make_collate_fn(processor: Any):
    """
    Build multimodal batch tensors with exact assistant-only label masking:
    prompt tokens and image tokens are masked with -100 so loss focuses purely on JSON output.
    """

    def collate_fn(batch: List[Dict[str, Any]]) -> Dict[str, torch.Tensor]:
        full_texts: List[str] = []
        prompt_texts: List[str] = []
        images: List[Image.Image] = []

        for item in batch:
            msgs = item["messages"]
            sys_msg = msgs[0]["content"]
            usr_msg = msgs[1]["content"].replace("<image>\n", "").replace("<image>", "")
            ast_msg = msgs[2]["content"]

            conv_full = [
                {"role": "system", "content": [{"type": "text", "text": sys_msg}]},
                {
                    "role": "user",
                    "content": [
                        {"type": "image"},
                        {"type": "text", "text": usr_msg},
                    ],
                },
                {"role": "assistant", "content": [{"type": "text", "text": ast_msg}]},
            ]
            conv_prompt = conv_full[:2]

            full_texts.append(
                processor.apply_chat_template(conv_full, tokenize=False, add_generation_prompt=False)
            )
            prompt_texts.append(
                processor.apply_chat_template(conv_prompt, tokenize=False, add_generation_prompt=True)
            )
            images.append(item["image"])

        model_inputs = processor(
            text=full_texts,
            images=images,
            padding=True,
            return_tensors="pt",
        )
        prompt_inputs = processor(
            text=prompt_texts,
            images=images,
            padding=True,
            return_tensors="pt",
        )

        labels = model_inputs["input_ids"].clone()
        pad_id = processor.tokenizer.pad_token_id
        if pad_id is not None:
            labels[labels == pad_id] = -100

        # Mask out prompt + image tokens per sample
        for i in range(len(batch)):
            prompt_len = int((prompt_inputs["attention_mask"][i] == 1).sum().item())
            labels[i, :prompt_len] = -100

        model_inputs["labels"] = labels
        return model_inputs

    return collate_fn


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="QLoRA fine-tuning for Qwen2.5-VL UI-Audit.")
    parser.add_argument("--model-name", type=str, default="Qwen/Qwen2.5-VL-3B-Instruct")
    parser.add_argument("--train-file", type=str, default="data/generated/train.jsonl")
    parser.add_argument("--val-file", type=str, default="data/generated/val.jsonl")
    parser.add_argument("--output-dir", type=str, default="outputs/qwen25vl-ui-audit-lora")
    parser.add_argument("--epochs", type=int, default=3)
    parser.add_argument("--batch-size", type=int, default=1)
    parser.add_argument("--grad-accum", type=int, default=8)
    parser.add_argument("--lr", type=float, default=2e-4)
    parser.add_argument("--lora-r", type=int, default=16)
    parser.add_argument("--lora-alpha", type=int, default=32)
    parser.add_argument("--lora-dropout", type=float, default=0.05)
    parser.add_argument("--min-pixels", type=int, default=256 * 28 * 28)
    parser.add_argument("--max-pixels", type=int, default=512 * 28 * 28)
    parser.add_argument("--use-4bit", action="store_true", help="Enable 4-bit NF4 QLoRA via bitsandbytes.")
    parser.add_argument("--freeze-vision", action="store_true", default=True, help="Freeze ViT visual encoder.")
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    project_root = Path(__file__).resolve().parent.parent
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")

    print(f"[UI-Audit Train] Loading processor & model: {args.model_name}")
    processor = AutoProcessor.from_pretrained(
        args.model_name,
        min_pixels=args.min_pixels,
        max_pixels=args.max_pixels,
    )

    quant_config = None
    if args.use_4bit:
        from transformers import BitsAndBytesConfig

        quant_config = BitsAndBytesConfig(
            load_in_4bit=True,
            bnb_4bit_quant_type="nf4",
            bnb_4bit_use_double_quant=True,
            bnb_4bit_compute_dtype=torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16,
        )

    dtype = torch.bfloat16 if (torch.cuda.is_available() and torch.cuda.is_bf16_supported()) else torch.float16
    model = VLMModelClass.from_pretrained(
        args.model_name,
        torch_dtype=dtype,
        quantization_config=quant_config,
        device_map="auto" if torch.cuda.is_available() else None,
    )

    if args.use_4bit:
        model = prepare_model_for_kbit_training(model, use_gradient_checkpointing=True)
    else:
        model.gradient_checkpointing_enable()

    if args.freeze_vision and hasattr(model, "visual"):
        for p in model.visual.parameters():
            p.requires_grad = False
        print("[UI-Audit Train] Vision encoder (ViT) frozen to save VRAM and preserve visual features.")

    lora_cfg = LoraConfig(
        r=args.lora_r,
        lora_alpha=args.lora_alpha,
        lora_dropout=args.lora_dropout,
        bias="none",
        task_type="CAUSAL_LM",
        target_modules=["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"],
    )
    model = get_peft_model(model, lora_cfg)
    model.print_trainable_parameters()

    train_ds = UIAuditMultimodalDataset(args.train_file, project_root)
    collate_fn = make_collate_fn(processor)
    train_loader = DataLoader(train_ds, batch_size=args.batch_size, shuffle=True, collate_fn=collate_fn)

    optimizer = torch.optim.AdamW(
        [p for p in model.parameters() if p.requires_grad],
        lr=args.lr,
        weight_decay=0.01,
    )
    total_steps = max(1, math.ceil(len(train_loader) / args.grad_accum) * args.epochs)
    scheduler = get_cosine_schedule_with_warmup(
        optimizer,
        num_warmup_steps=max(1, int(total_steps * 0.08)),
        num_training_steps=total_steps,
    )

    model.train()
    global_step = 0
    for epoch in range(args.epochs):
        running_loss = 0.0
        optimizer.zero_grad()
        for step, batch in enumerate(train_loader, start=1):
            batch = {k: v.to(device) if isinstance(v, torch.Tensor) else v for k, v in batch.items()}
            outputs = model(**batch)
            loss = outputs.loss / args.grad_accum
            loss.backward()
            running_loss += loss.item() * args.grad_accum

            if step % args.grad_accum == 0 or step == len(train_loader):
                torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
                optimizer.step()
                scheduler.step()
                optimizer.zero_grad()
                global_step += 1
                if global_step % 5 == 0 or step == len(train_loader):
                    avg_loss = running_loss / step
                    print(f"Epoch {epoch + 1}/{args.epochs} | Step {global_step}/{total_steps} | Loss: {avg_loss:.4f}")

    out_dir = Path(args.output_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    model.save_pretrained(out_dir)
    processor.save_pretrained(out_dir)
    print(f"[UI-Audit Train] Saved LoRA adapter & processor to: {out_dir}")


if __name__ == "__main__":
    main()
