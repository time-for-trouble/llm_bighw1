"""Workstation presentation recovery must not change strict first-pass evaluation."""

import json

import pytest
from fastapi.testclient import TestClient

from app.config import AppConfig
from app.main import create_app
from contracts.validator import ContractValidationError, validate_response
from model.qwen_io import decode_result
from model.runtime import InvalidOutputError
from tests.app.test_api import _png_bytes

ITEM = {
    "type": "low_contrast", "bbox": [95, 83, 172, 98],
    "explanation": "左侧文字与背景对比度较低。", "repair_advice": "提高文字与背景的对比度。",
    "css_hint": "color: #fff; background-color: #000;",
}


def as_json(value):
    return json.dumps(value, ensure_ascii=False)


@pytest.fixture
def submit():
    class Local:
        metadata = {"adapter_sha256": "a" * 64}

        def predict_mode(self, image, *, rule, mode):
            if mode == "qlora":
                return {"defects": []}
            raise InvalidOutputError("invalid")

        predict = predict_mode

    engine = Local()
    config = AppConfig(engine_mode="qlora", model_provider="local", model_module="model.local_runtime")
    with TestClient(create_app(config, engine_override=engine)) as client:
        def call(raw, *, reason="invalid_structure", workbench=True, model="base", platform="web"):
            engine.last_trace = {"processed_size": [200, 100], "failure_reason": reason, "raw_text": raw}
            return client.post("/api/v1/audit", files={"file": ("s.png", _png_bytes(400, 300), "image/png")},
                               data={"model_id": model, "platform": platform, "workbench": workbench})
        yield call


@pytest.mark.parametrize("value", [[{"defects": [ITEM]}], [ITEM], {"defects": [ITEM]}])
def test_complete_local_answer_is_mapped_once_without_altering_strict_decoder(submit, value):
    raw = "```json\n" + as_json(value) + "\n```"
    with pytest.raises(ContractValidationError):
        decode_result(raw, (200, 100), (400, 300), "none")
    res = submit(raw)
    assert res.status_code == 200
    assert res.json()["recovery"] == {"kind": "normalized", "raw_text": raw}
    response = validate_response(res.json()["prediction"])
    assert response["engine"] == "base"
    assert response["result"]["defects"] == [
        dict(ITEM, bbox=[190, 249, 344, 294], css_hint="color:#fff; background-color:#000;")
    ]
    # The unextended API still speaks Contract v1 and respects platform CSS policy.
    plain = validate_response(submit(raw, workbench=False, platform="app").json())
    assert plain["result"]["defects"][0]["css_hint"] is None
    assert submit(raw, model="qlora").json()["result"] == {"defects": []}


def test_non_declaration_hint_is_not_returned_as_css(submit):
    res = submit(as_json([dict(ITEM, css_hint=".label { color: red; }")]))
    assert res.status_code == 200
    assert res.json()["prediction"]["result"]["defects"][0]["css_hint"] is None


@pytest.mark.parametrize("start", ['[{"defects":[', '{"defects":[', '['])
def test_partial_is_opt_in_and_contains_only_fully_decoded_items(submit, start):
    raw = "```json\n" + start + as_json(ITEM) + ', {"type": "text_clipping", "bbox": ['
    assert submit(raw, reason="truncated", workbench=False).status_code == 502
    assert submit(raw).status_code == 502
    res = submit(raw, reason="truncated")
    assert res.status_code == 200
    assert res.json()["recovery"] == {"kind": "partial", "raw_text": raw}
    assert len(validate_response(res.json()["prediction"])["result"]["defects"]) == 1


@pytest.mark.parametrize("raw,reason", [
    ('```json\n[{"defects":[{"type":', "truncated"),
    ('[{"defects": [],"defects":[]}]', "invalid_structure"),
    ('[{"defects":[]},{"defects":[]}]', "invalid_structure"),
    ('```json\n{"defects":[]}\n``` trailing', "invalid_structure"),
    ('[{}]', "invalid_structure"),
    ('```json\n[{"type":"text_clip"}, {', "truncated"),
    (as_json([ITEM, dict(ITEM, bbox=[1, 1, 201, 2])]), "invalid_structure"),
    (as_json([dict(ITEM, type="element_misalignment")]), "invalid_structure"),
    (as_json([dict(ITEM, bbox=[1, 1, True, 2])]), "invalid_structure"),
])
def test_unusable_answer_stays_raw_instead_of_false_success(submit, raw, reason):
    res = submit(raw, reason=reason)
    assert res.status_code == 502
    assert res.json()["error"]["message"].endswith(raw)


def test_partial_skips_bad_items_but_never_shows_empty_success(submit):
    prefix = as_json([ITEM, dict(ITEM, type="text_clip")])[:-1]
    res = submit(prefix + ', {"type": ', reason="truncated")
    assert res.status_code == 200
    assert len(res.json()["prediction"]["result"]["defects"]) == 1
