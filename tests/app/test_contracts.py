"""Contract v1 schema, fixture, and Agent A compatibility tests."""

from __future__ import annotations

import json
from pathlib import Path

import jsonschema
import pytest

from contracts.validator import (
    ContractValidationError,
    load_schema,
    parse_strict_json,
    sort_defects,
    validate_demo_cases,
    validate_jsonl_row,
    validate_response,
    validate_result,
)

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
FIXTURES_DIR = REPO_ROOT / "contracts" / "fixtures"


def test_valid_response_fixture_matches_schema_and_validator() -> None:
    payload = json.loads((FIXTURES_DIR / "valid_single_response.json").read_text(encoding="utf-8"))
    jsonschema.validate(instance=payload, schema=load_schema("response"))
    validate_response(payload)


@pytest.mark.parametrize(
    ("filename", "width", "height", "rule"),
    [
        ("valid_empty_result.json", 800, 500, "none"),
        ("valid_dual_result.json", 1000, 600, "none"),
        ("valid_left_group_result.json", 900, 600, "left_group"),
        ("valid_edge_box_result.json", 640, 480, "none"),
    ],
)
def test_valid_result_fixtures(filename: str, width: int, height: int, rule: str) -> None:
    payload = json.loads((FIXTURES_DIR / filename).read_text(encoding="utf-8"))
    jsonschema.validate(instance=payload, schema=load_schema("result"))
    validate_result(payload, width=width, height=height, rule=rule, require_sorted=True)


def test_valid_jsonl_rows_fixture() -> None:
    schema = load_schema("row")
    lines = (FIXTURES_DIR / "valid_rows.jsonl").read_text(encoding="utf-8").splitlines()
    assert len(lines) == 4
    for line in lines:
        row = json.loads(line)
        jsonschema.validate(instance=row, schema=schema)
        validate_jsonl_row(row)


@pytest.mark.parametrize(
    ("filename", "rule"),
    [
        ("invalid_reversed_bbox.json", "none"),
        ("invalid_oob_bbox.json", "none"),
        ("invalid_type.json", "none"),
        ("invalid_missing_field.json", "none"),
        ("invalid_extra_field.json", "none"),
        ("invalid_misalignment_no_rule.json", "none"),
        ("invalid_bool_in_bbox.json", "none"),
        ("invalid_css_selector.json", "none"),
        ("invalid_fabricated_ratio.json", "none"),
    ],
)
def test_negative_result_fixtures_rejected(filename: str, rule: str) -> None:
    raw = (FIXTURES_DIR / filename).read_text(encoding="utf-8")
    parsed = parse_strict_json(raw)
    with pytest.raises(ContractValidationError):
        validate_result(parsed, width=1000, height=600, rule=rule, require_sorted=True)


def test_malformed_and_duplicate_key_rejected() -> None:
    malformed = (FIXTURES_DIR / "invalid_malformed.txt").read_text(encoding="utf-8")
    with pytest.raises(ContractValidationError):
        parse_strict_json(malformed)

    with pytest.raises(ContractValidationError):
        parse_strict_json('{"defects": [], "defects": []}')


def test_unsorted_defects_rejected_and_sort_defects_recovers() -> None:
    dual = json.loads((FIXTURES_DIR / "valid_dual_result.json").read_text(encoding="utf-8"))
    reversed_order = {"defects": list(reversed(dual["defects"]))}
    with pytest.raises(ContractValidationError):
        validate_result(reversed_order, width=1000, height=600, rule="none", require_sorted=True)

    sorted_back = {"defects": sort_defects(reversed_order["defects"])}
    validate_result(sorted_back, width=1000, height=600, rule="none", require_sorted=True)


def test_app_platform_requires_null_css_hint() -> None:
    payload = json.loads((FIXTURES_DIR / "valid_single_response.json").read_text(encoding="utf-8"))
    payload["platform"] = "app"
    with pytest.raises(ContractValidationError):
        validate_response(payload)


def test_agent_a_delivered_files_match_contract_v1() -> None:
    agent_a = REPO_ROOT / "agent-a"
    if not agent_a.is_dir():
        pytest.skip("agent-a directory not present")

    demo_index = json.loads((agent_a / "demo" / "cases" / "index.json").read_text(encoding="utf-8"))
    jsonschema.validate(instance=demo_index, schema=load_schema("demo_cases"))
    validate_demo_cases(demo_index)

    row_schema = load_schema("row")
    for rel_jsonl, limit in [
        ("data/v1/pilot.jsonl", None),
        ("data/v1/dev_extra.jsonl", None),
        ("data/v1/train.jsonl", 20),
        ("data/v1/val.jsonl", 20),
        ("data/v1/test.jsonl", 20),
    ]:
        path = agent_a / rel_jsonl
        lines = path.read_text(encoding="utf-8").splitlines()
        if limit is not None:
            lines = lines[:limit]
        assert len(lines) > 0
        for line in lines:
            row = json.loads(line)
            jsonschema.validate(instance=row, schema=row_schema)
            validate_jsonl_row(row)
