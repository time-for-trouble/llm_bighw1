"""FastAPI HTTP API, image pipeline, error code, and concurrency slot tests."""

from __future__ import annotations

import struct
import sys
import threading
import time
import types
from io import BytesIO
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image, ImageDraw

from app.config import AppConfig
from app.main import create_app
from contracts.validator import validate_response

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
FIXTURES_DIR = REPO_ROOT / "contracts" / "fixtures"


def _make_config(**overrides) -> AppConfig:
    defaults = {
        "engine_mode": "mock",
        "adapter_dir": None,
        "max_upload_bytes": 10 * 1024 * 1024,
        "max_pixels": 12_000_000,
        "inference_timeout_s": 5.0,
        "cases_dir": REPO_ROOT / "agent-a" / "demo" / "cases",
        "replay_dir": None,
        "model_module": "model.runtime",
        "mock_delay_ms": 0,
    }
    defaults.update(overrides)
    return AppConfig(**defaults)


def _png_bytes(width: int = 320, height: int = 240, mode: str = "RGB") -> bytes:
    buf = BytesIO()
    if mode == "RGBA":
        img = Image.new("RGBA", (width, height), (0, 0, 0, 0))
        d = ImageDraw.Draw(img)
        d.rectangle([20, 20, 120, 80], fill=(37, 99, 235, 255))
    else:
        img = Image.new("RGB", (width, height), (245, 247, 250))
    img.save(buf, format="PNG")
    return buf.getvalue()


def _apng_bytes() -> bytes:
    base = _png_bytes(64, 64)
    # Inject a minimal acTL chunk right after IHDR (byte offset 33)
    actl_data = struct.pack(">II", 2, 0)
    actl_crc = struct.pack(">I", 0)
    actl_chunk = struct.pack(">I", len(actl_data)) + b"acTL" + actl_data + actl_crc
    return base[:33] + actl_chunk + base[33:]


def _exif_rotated_jpeg_bytes() -> bytes:
    # Create 400x200 landscape image tagged with EXIF Orientation=6 (90 deg CW -> becomes 200x400)
    img = Image.new("RGB", (400, 200), (255, 255, 255))
    exif = Image.Exif()
    exif[0x0112] = 6
    buf = BytesIO()
    img.save(buf, format="JPEG", exif=exif)
    return buf.getvalue()


def test_health_mock_and_real_unavailable_no_path_leak(tmp_path: Path) -> None:
    with TestClient(create_app(_make_config(engine_mode="mock"))) as client:
        r = client.get("/api/v1/health")
        assert r.status_code == 200
        body = r.json()
        assert body["ready"] is True
        assert body["engine"] == "mock"
        assert body["model_loaded"] is False

    # Base mode with missing model.runtime must NOT fall back to mock and must NOT leak paths
    with TestClient(
        create_app(_make_config(engine_mode="base", model_module="nonexistent.runtime_mod"))
    ) as client:
        r = client.get("/api/v1/health")
        assert r.status_code == 200
        body = r.json()
        assert body["ready"] is False
        assert body["engine"] == "base"
        assert "/" not in (body["reason"] or "")
        assert "Traceback" not in (body["reason"] or "")

        audit = client.post(
            "/api/v1/audit",
            files={"file": ("button.png", (FIXTURES_DIR / "button.png").read_bytes(), "image/png")},
        )
        assert audit.status_code == 503
        assert audit.json()["error"]["code"] == "MODEL_UNAVAILABLE"

    # QLoRA mode with missing or empty adapter_dir must fail cleanly with 503
    empty_adapter = tmp_path / "empty_adapter"
    empty_adapter.mkdir()
    with TestClient(
        create_app(_make_config(engine_mode="qlora", adapter_dir=str(empty_adapter)))
    ) as client:
        r = client.get("/api/v1/health")
        assert r.json()["ready"] is False
        audit = client.post(
            "/api/v1/audit",
            files={"file": ("button.png", (FIXTURES_DIR / "button.png").read_bytes(), "image/png")},
        )
        assert audit.status_code == 503
        assert audit.json()["error"]["code"] == "MODEL_UNAVAILABLE"


def test_dynamic_b_runtime_module_integration(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    adapter_dir = tmp_path / "best_adapter"
    adapter_dir.mkdir()
    (adapter_dir / "adapter_config.json").write_text("{}", encoding="utf-8")

    fake_mod = types.ModuleType("fake_b_runtime")
    load_calls: list[tuple[str, str | None]] = []

    class InvalidOutputError(Exception):
        pass

    class ModelUnavailableError(Exception):
        pass

    class FakeEngine:
        def predict(self, image: Image.Image, rule: str = "none") -> dict:
            # Verify strict input isolation: only clean RGB PIL image and rule
            assert isinstance(image, Image.Image)
            assert image.mode == "RGB"
            assert image.info == {}
            assert rule in ("none", "left_group")
            return {
                "defects": [
                    {
                        "type": "low_contrast",
                        "bbox": [100, 350, 490, 382],
                        "explanation": "优惠说明与背景接近，可能难以辨认。",
                        "repair_advice": "加深文字颜色后核对实际对比度。",
                        "css_hint": None,
                    },
                    {
                        "type": "text_clipping",
                        "bbox": [100, 240, 300, 292],
                        "explanation": "按钮右侧的文字被截断，可能是可用宽度不足。",
                        "repair_advice": "按内容扩展按钮，检查窄屏换行。",
                        "css_hint": "width: auto; white-space: normal;",
                    },
                ]
            }

    def load_engine(mode: str, adapter_dir: str | None = None):
        load_calls.append((mode, adapter_dir))
        return FakeEngine()

    fake_mod.InvalidOutputError = InvalidOutputError
    fake_mod.ModelUnavailableError = ModelUnavailableError
    fake_mod.load_engine = load_engine
    monkeypatch.setitem(sys.modules, "fake_b_runtime", fake_mod)

    cfg = _make_config(
        engine_mode="qlora",
        adapter_dir=str(adapter_dir),
        model_module="fake_b_runtime",
    )
    with TestClient(create_app(cfg)) as client:
        assert len(load_calls) == 1
        assert load_calls[0] == ("qlora", str(adapter_dir))
        health = client.get("/api/v1/health").json()
        assert health["ready"] is True
        assert health["engine"] == "qlora"
        assert health["model_loaded"] is True

        resp = client.post(
            "/api/v1/audit",
            files={"file": ("secret_defect_name.png", (FIXTURES_DIR / "button.png").read_bytes(), "image/png")},
            data={"platform": "web", "rule": "none"},
        )
        assert resp.status_code == 200
        body = resp.json()
        validate_response(body)
        assert body["engine"] == "qlora"
        # Verify server sorted defects by (y1, x1, type)
        assert body["result"]["defects"][0]["type"] == "text_clipping"
        assert body["result"]["defects"][1]["type"] == "low_contrast"


def test_audit_happy_paths_and_app_strips_css_hint() -> None:
    with TestClient(create_app(_make_config())) as client:
        # Single defect
        r1 = client.post(
            "/api/v1/audit",
            files={"file": ("button.png", (FIXTURES_DIR / "button.png").read_bytes(), "image/png")},
            data={"platform": "web", "rule": "none"},
        )
        assert r1.status_code == 200
        b1 = r1.json()
        validate_response(b1)
        assert len(b1["result"]["defects"]) == 1
        assert b1["result"]["defects"][0]["css_hint"] is not None

        # App platform strips css_hint
        r2 = client.post(
            "/api/v1/audit",
            files={"file": ("button.png", (FIXTURES_DIR / "button.png").read_bytes(), "image/png")},
            data={"platform": "app", "rule": "none"},
        )
        assert r2.status_code == 200
        b2 = r2.json()
        validate_response(b2)
        assert b2["result"]["defects"][0]["css_hint"] is None

        # Normal clean image -> empty defects
        r3 = client.post(
            "/api/v1/audit",
            files={"file": ("normal.png", (FIXTURES_DIR / "normal_clean.png").read_bytes(), "image/png")},
        )
        assert r3.status_code == 200
        assert r3.json()["result"] == {"defects": []}

        # Alignment rule toggles element_misalignment
        align_bytes = (FIXTURES_DIR / "align_left_group.png").read_bytes()
        r_no_rule = client.post(
            "/api/v1/audit",
            files={"file": ("a.png", align_bytes, "image/png")},
            data={"platform": "web", "rule": "none"},
        )
        assert all(d["type"] != "element_misalignment" for d in r_no_rule.json()["result"]["defects"])

        r_rule = client.post(
            "/api/v1/audit",
            files={"file": ("a.png", align_bytes, "image/png")},
            data={"platform": "web", "rule": "left_group"},
        )
        assert any(d["type"] == "element_misalignment" for d in r_rule.json()["result"]["defects"])


def test_exif_transpose_and_rgba_white_composite() -> None:
    seen: list[tuple[tuple[int, int], tuple[int, int, int]]] = []

    class InspectEngine:
        def predict(self, image: Image.Image, rule: str = "none") -> dict:
            seen.append((image.size, image.getpixel((0, 0))))
            return {"defects": []}

    with TestClient(create_app(_make_config(engine_mode="base"), engine_override=InspectEngine())) as client:
        r_exif = client.post(
            "/api/v1/audit",
            files={"file": ("photo.jpg", _exif_rotated_jpeg_bytes(), "image/jpeg")},
        )
        assert r_exif.status_code == 200
        assert r_exif.json()["width"] == 200
        assert r_exif.json()["height"] == 400
        assert seen[0][0] == (200, 400)

        r_rgba = client.post(
            "/api/v1/audit",
            files={"file": ("alpha.png", _png_bytes(120, 80, mode="RGBA"), "image/png")},
        )
        assert r_rgba.status_code == 200
        # Transparent pixel at (0,0) composited onto solid white
        assert seen[1] == ((120, 80), (255, 255, 255))


def test_audit_error_codes_413_415_422_502_503() -> None:
    # 413 bytes & pixels
    with TestClient(create_app(_make_config(max_upload_bytes=1024, max_pixels=1000))) as client:
        big_bytes = _png_bytes(100, 100) + b"0" * 1200
        r_bytes = client.post("/api/v1/audit", files={"file": ("big.png", big_bytes, "image/png")})
        assert r_bytes.status_code == 413
        assert r_bytes.json()["error"]["code"] == "PAYLOAD_TOO_LARGE"

        r_px = client.post("/api/v1/audit", files={"file": ("px.png", _png_bytes(50, 50), "image/png")})
        assert r_px.status_code == 413
        assert r_px.json()["error"]["code"] == "PAYLOAD_TOO_LARGE"

    # 415 unsupported media (GIF, text, APNG) & 422 invalid image / params
    with TestClient(create_app(_make_config())) as client:
        gif_buf = BytesIO()
        Image.new("RGB", (20, 20), (255, 0, 0)).save(gif_buf, format="GIF")
        assert client.post("/api/v1/audit", files={"file": ("a.gif", gif_buf.getvalue(), "image/gif")}).status_code == 415
        assert client.post("/api/v1/audit", files={"file": ("a.txt", b"hello", "text/plain")}).status_code == 415
        assert client.post("/api/v1/audit", files={"file": ("a.png", _apng_bytes(), "image/png")}).status_code == 415

        assert client.post("/api/v1/audit", files={"file": ("empty.png", b"", "image/png")}).status_code == 422
        assert client.post(
            "/api/v1/audit",
            files={"file": ("bad.png", b"\x89PNG\r\n\x1a\ncorrupted", "image/png")},
        ).status_code == 422
        assert client.post(
            "/api/v1/audit",
            files={"file": ("ok.png", _png_bytes(), "image/png")},
            data={"platform": "desktop"},
        ).status_code == 422
        assert client.post(
            "/api/v1/audit",
            files={"file": ("ok.png", _png_bytes(), "image/png")},
            data={"rule": "center_all"},
        ).status_code == 422

    # 502 INVALID_OUTPUT on bad engine return or InvalidOutputError
    class InvalidOutputError(Exception):
        pass

    class BadEngine:
        def __init__(self, mode: str) -> None:
            self.mode = mode

        def predict(self, _image: Image.Image, rule: str = "none") -> dict:
            if self.mode == "raise":
                raise InvalidOutputError("bad json")
            return {
                "defects": [
                    {
                        "type": "element_misalignment",
                        "bbox": [10, 10, 9999, 50],
                        "explanation": "越界且无规则错位。",
                        "repair_advice": "应被拦截。",
                        "css_hint": None,
                    }
                ]
            }

    for mode in ("raise", "bad_dict"):
        with TestClient(create_app(_make_config(engine_mode="base"), engine_override=BadEngine(mode))) as client:
            r = client.post("/api/v1/audit", files={"file": ("ok.png", _png_bytes(100, 100), "image/png")})
            assert r.status_code == 502
            assert r.json()["error"]["code"] == "INVALID_OUTPUT"


def test_single_slot_busy_429_and_timeout_504_holds_slot_until_worker_finishes() -> None:
    started = threading.Event()
    release = threading.Event()

    class SlowEngine:
        def predict(self, _image: Image.Image, rule: str = "none") -> dict:
            started.set()
            release.wait(timeout=5.0)
            return {"defects": []}

    with TestClient(
        create_app(_make_config(engine_mode="base", inference_timeout_s=0.15), engine_override=SlowEngine())
    ) as client:
        png = _png_bytes(100, 100)
        results: list[tuple[int, str]] = []

        def _req1() -> None:
            resp = client.post("/api/v1/audit", files={"file": ("1.png", png, "image/png")})
            results.append((resp.status_code, resp.json()["error"]["code"]))

        t1 = threading.Thread(target=_req1)
        t1.start()
        assert started.wait(timeout=2.0)

        assert client.get("/api/v1/health").json()["busy"] is True
        # While worker is in-flight, concurrent request MUST get 429 ENGINE_BUSY
        r_busy = client.post("/api/v1/audit", files={"file": ("2.png", png, "image/png")})
        assert r_busy.status_code == 429
        assert r_busy.json()["error"]["code"] == "ENGINE_BUSY"

        # Wait for req1 to time out with 504
        t1.join(timeout=2.0)
        assert results == [(504, "INFERENCE_TIMEOUT")]

        # Slot MUST STILL be held until worker finishes!
        r_still_busy = client.post("/api/v1/audit", files={"file": ("3.png", png, "image/png")})
        assert r_still_busy.status_code == 429
        assert client.get("/api/v1/health").json()["busy"] is True

        # Now let worker finish and verify slot recovers to 200
        release.set()
        deadline = time.monotonic() + 2.0
        while time.monotonic() < deadline:
            r_ok = client.post("/api/v1/audit", files={"file": ("4.png", png, "image/png")})
            if r_ok.status_code == 200:
                break
            time.sleep(0.03)
        assert r_ok.status_code == 200
        assert client.get("/api/v1/health").json()["busy"] is False


def test_cases_and_reference_replay_isolation() -> None:
    with TestClient(create_app(_make_config())) as client:
        r_list = client.get("/api/v1/cases")
        assert r_list.status_code == 200
        cases = r_list.json()["cases"]
        assert len(cases) >= 15
        for item in cases:
            assert set(item.keys()) == {"id", "title", "rule", "image_url"}
            assert "reference_css" not in item

        cid = cases[0]["id"]
        r_ref = client.get(f"/api/v1/cases/{cid}/reference?engine=mock&rule={cases[0]['rule']}")
        assert r_ref.status_code == 200
        ref = r_ref.json()
        assert ref["verification_badge"] == "由数据生成器应用已知补丁后复测"
        assert ref["model_replay"]["status"] == "unverified"
        assert ref["reference_css"]

        for asset_url in (ref["fault_url"], ref["normal_url"], ref["fixed_url"]):
            r_img = client.get(asset_url)
            assert r_img.status_code == 200
            assert r_img.headers["content-type"].startswith("image/png")

        assert client.get("/api/v1/cases/unknown-id/reference").status_code == 404
        assert client.get(f"/api/v1/cases/{cid}/assets/reference_css").status_code == 404
