"""Explicit configuration shared by training and the local application runtime."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import yaml

from model.data import REPO_ROOT

DEFAULT_CONFIG = REPO_ROOT / "configs" / "model" / "qlora.yaml"


@dataclass(frozen=True)
class ModelSettings:
    name: str
    revision: str
    compute_dtype: str
    min_pixels: int
    max_pixels: int
    max_sequence_length: int
    max_new_tokens: int


@dataclass(frozen=True)
class DataSettings:
    root: str


@dataclass(frozen=True)
class LoRASettings:
    rank: int
    alpha: int
    dropout: float


@dataclass(frozen=True)
class TrainingSettings:
    seed: int
    epochs: int
    micro_batch_size: int
    gradient_accumulation_steps: int
    learning_rate: float
    warmup_ratio: float
    weight_decay: float
    max_grad_norm: float
    output_dir: str


@dataclass(frozen=True)
class Settings:
    model: ModelSettings
    data: DataSettings
    lora: LoRASettings
    training: TrainingSettings


def load_settings(path: Path | str = DEFAULT_CONFIG) -> Settings:
    raw = yaml.safe_load(Path(path).read_text(encoding="utf-8"))
    config = Settings(ModelSettings(**raw["model"]), DataSettings(**raw["data"]),
                      LoRASettings(**raw["lora"]), TrainingSettings(**raw["training"]))
    model, lora, training = config.model, config.lora, config.training
    if model.compute_dtype not in {"auto", "bf16", "fp16"}:
        raise ValueError("model.compute_dtype must be auto, bf16 or fp16")
    if not 0 < model.min_pixels <= model.max_pixels:
        raise ValueError("invalid model pixel budget")
    if not 0 < model.max_new_tokens < model.max_sequence_length:
        raise ValueError("invalid token limits")
    if training.micro_batch_size != 1:
        raise ValueError("this single-image training loop requires micro_batch_size=1; use gradient accumulation")
    if min(training.epochs, training.gradient_accumulation_steps, lora.rank, lora.alpha) < 1:
        raise ValueError("epochs, accumulation steps, rank and alpha must be positive")
    if (training.learning_rate <= 0 or training.max_grad_norm <= 0 or training.weight_decay < 0
            or not 0 <= training.warmup_ratio < 1 or not 0 <= lora.dropout < 1):
        raise ValueError("invalid optimization or LoRA settings")
    return config
