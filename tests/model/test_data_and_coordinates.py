import json
from copy import deepcopy
from dataclasses import replace

import pytest

from contracts.validator import ContractValidationError
from model.data import (DEFAULT_DATA_ROOT, DEVELOPMENT_SPLITS, FORMAL_SPLITS, check_disjoint,
                        dataset_matches, describe_splits, read_split)
from model.local_runtime import PROJECTION_NAMES, find_language_targets
from model.qwen_io import assistant_labels, build_messages, decode_result, resize_result, serialize_target


def defect(box, kind="text_clipping"):
    return {
        "type": kind, "bbox": box, "explanation": "按钮文字被截断。", "repair_advice": "增加按钮宽度。",
        "css_hint": "width: auto;",
    }


def test_manifest_preflight_and_family_isolation():
    formal = {name: read_split(DEFAULT_DATA_ROOT, name, check_images=False) for name in FORMAL_SPLITS}
    check_disjoint(formal, formal=True)
    summaries = describe_splits(DEFAULT_DATA_ROOT, formal)
    assert [summaries[name]["count"] for name in FORMAL_SPLITS] == [1500, 300, 300]
    assert [len(summaries[name]["families"]) for name in FORMAL_SPLITS] == [15, 3, 3]
    a_manifest = json.loads((DEFAULT_DATA_ROOT / "splits.json").read_text(encoding="utf-8"))
    assert summaries["train"]["manifest_lf_sha256"] == a_manifest["files"]["train.jsonl"]["sha256"]
    linux_copy = deepcopy(summaries)
    linux_copy["train"]["manifest_sha256"] = linux_copy["train"]["manifest_lf_sha256"]
    assert dataset_matches(summaries, linux_copy)
    assert not dataset_matches(summaries, {"train": {**summaries["train"], "images_sha256": "different"}})


def test_development_images_and_cross_split_leaks():
    splits = {name: read_split(DEFAULT_DATA_ROOT, name) for name in DEVELOPMENT_SPLITS}
    check_disjoint(splits, formal=False)
    assert len({sample.image_sha256 for items in splits.values() for sample in items}) == 12
    repeated = replace(splits["pilot"][0], split="dev_extra")
    with pytest.raises(ValueError, match="appears in both"):
        check_disjoint({"pilot": splits["pilot"], "dev_extra": [repeated]}, formal=False)
    with pytest.raises(ValueError, match="family"):
        check_disjoint(splits, formal=True)


@pytest.mark.parametrize("original,processed,box,expected", [
    ((1000, 600), (840, 504), [100, 200, 300, 250], [84, 168, 252, 210]),
    ((390, 844), (392, 840), [0, 0, 390, 844], [0, 0, 392, 840]),
    ((1280, 800), (1260, 784), [95, 401, 255, 442], [94, 393, 251, 433]),
])
def test_coordinate_round_trip(original, processed, box, expected):
    source = {"defects": [defect(box)]}
    mapped = resize_result(source, original, processed, "none")
    assert mapped["defects"][0]["bbox"] == expected
    back = decode_result(serialize_target(mapped), processed, original, "none")
    assert all(abs(a - b) <= 1 for a, b in zip(back["defects"][0]["bbox"], box))
    assert source["defects"][0]["bbox"] == box


def test_invalid_coordinates_and_wrong_rule_are_rejected():
    with pytest.raises(ContractValidationError):
        resize_result({"defects": [defect([1, 1, 2, 2])]}, (100, 100), (10, 10), "none")
    with pytest.raises(ContractValidationError):
        decode_result(serialize_target({"defects": [defect([1, 1, 101, 50])]}), (100, 100), (200, 200), "none")
    with pytest.raises(ContractValidationError):
        resize_result({"defects": [defect([1, 1, 5, 5], "element_misalignment")]},
                      (10, 10), (20, 20), "none")


def test_generation_prefix_mask_keeps_response_eos_and_ignores_padding():
    assert assistant_labels([1, 9, 9, 2], [1, 9, 9, 2, 3, 4, 7, 5, 0], [1] * 8 + [0], 7) == [
        -100, -100, -100, -100, 3, 4, 7, -100, -100,
    ]
    with pytest.raises(ValueError, match="exact prefix"):
        assistant_labels([1, 8], [1, 9, 3, 7], [1] * 4, 7)
    with pytest.raises(ValueError, match="end token"):
        assistant_labels([1, 9], [1, 9, 3, 7], [1, 1, 1, 0], 7)
    with pytest.raises(ValueError, match="right padding"):
        assistant_labels([1, 9], [1, 9, 3, 7], [1, 1, 0, 1], 7)


def test_user_messages_only_contain_pixels_placeholder_and_rule_prompt():
    messages = build_messages((392, 840), "none")
    assert messages[1]["content"][0] == {"type": "image"}
    assert len(messages) == 2
    assert "element_misalignment" not in messages[1]["content"][1]["text"]
    assert "element_misalignment" in build_messages((392, 840), "left_group")[1]["content"][1]["text"]


def test_only_language_attention_targets_are_selected():
    names = [f"model.language_model.layers.{layer}.self_attn.{proj}"
             for layer in range(2) for proj in PROJECTION_NAMES]
    assert find_language_targets(names + ["model.visual.blocks.0.attn.q_proj", "model.language_model.layers.0.mlp.gate_proj"],
                                 2) == names
    with pytest.raises(ValueError, match="coverage"):
        find_language_targets(names[:-1], 2)
