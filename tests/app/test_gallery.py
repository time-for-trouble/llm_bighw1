"""Regression checks for the bundled, independent gallery and its reference evidence."""

from pathlib import Path
from unittest.mock import patch

import pytest

from PIL import Image, ImageChops

from app.cases import CaseRegistry, read_evidence
from app.errors import AppError
from app.mock_engine import MockAuditEngine

CASES = Path(__file__).resolve().parents[2] / "agent-a" / "demo" / "cases"


def test_gallery_replays_and_mock_predictions() -> None:
    registry = CaseRegistry(CASES)
    mock = MockAuditEngine(cases_dir=CASES)
    cases = registry.list_cases()
    assert len({case["id"] for case in cases}) == len(cases) >= 15
    clean = 0
    for case in cases:
        assert set(case) == {"id", "title", "rule", "image_url"}
        cid = case["id"]
        path = registry.get_asset_path(cid, "image")
        data = read_evidence(path, cid)
        assert data["rule"] == case["rule"]
        assert data["recoveryDiffPixels"] == 0
        expected = {d["type"]: d["bbox"] for d in data["referenceTarget"]["defects"]}
        reference = registry.get_reference(cid)
        assert {kind: row["bbox"] for kind, row in reference["measurements"].items()} == expected
        assert bool(reference["reference_css"]) == bool(expected)
        assert reference["model_replay"]["status"] == "unverified"
        with (
            Image.open(path) as image,
            Image.open(registry.get_asset_path(cid, "normal")) as normal,
            Image.open(registry.get_asset_path(cid, "fixed")) as fixed,
        ):
            assert image.size == normal.size == fixed.size == (data["width"], data["height"])
            assert ImageChops.difference(normal.convert("RGB"), fixed.convert("RGB")).getbbox() is None
            changed = ImageChops.difference(image.convert("RGB"), normal.convert("RGB")).getbbox()
            assert bool(changed) == bool(expected)
            result = mock.predict(image, case["rule"])["defects"]
            assert {d["type"]: d["bbox"] for d in result} == expected
            assert all(d["explanation"].startswith("【模拟结果】") for d in result)
            assert all(d["type"] != "element_misalignment" for d in mock.predict(image)["defects"])
            clean += not expected
    assert 2 <= clean <= len(cases) - 13


def test_reject_replay_for_modified_input(tmp_path: Path) -> None:
    original = CASES / "case-checkout-mobile" / "replay_verification.json"
    (tmp_path / original.name).write_bytes(original.read_bytes())
    path = tmp_path / "input.png"
    path.write_bytes(b"replaced image")
    assert read_evidence(path, "case-checkout-mobile") == {}


def test_guide_rejects_invalid_measurement_or_unbound_screenshot():
    registry = CaseRegistry(CASES)
    cid = "case-checkout-mobile"
    data = read_evidence(registry.get_asset_path(cid, "image"), cid)
    with patch("app.cases.read_evidence", return_value=data):
        data["measurements"]["low_contrast"]["metrics"]["wcagContrastRatio"] = 7
        with pytest.raises(AppError, match="实测数据"):
            registry.guided_case(cid)
        data["measurements"]["low_contrast"]["metrics"]["wcagContrastRatio"] = 2
        del data["inputSha256"]
        with pytest.raises(AppError, match="实测数据"):
            registry.guided_case(cid)
