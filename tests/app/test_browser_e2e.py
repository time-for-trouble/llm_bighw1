"""Real-browser Playwright E2E tests verifying <= 1 CSS px bbox fidelity and full UI flows."""

from __future__ import annotations

import json
import os
import socket
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

import pytest
from PIL import Image
from playwright.sync_api import Page, sync_playwright

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
FIXTURES_DIR = REPO_ROOT / "contracts" / "fixtures"


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def _launch_browser(pw):
    candidates = [
        os.environ.get("UI_AUDIT_CHROME_PATH", "").strip(),
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Chromium.app/Contents/MacOS/Chromium",
    ]
    for exe in candidates:
        if exe and Path(exe).exists():
            return pw.chromium.launch(executable_path=exe, headless=True)
    return pw.chromium.launch(headless=True)


@pytest.fixture(scope="module")
def live_server_url(tmp_path_factory: pytest.TempPathFactory):
    port = _free_port()
    env = os.environ.copy()
    env["UI_AUDIT_ENGINE"] = "mock"
    env["PYTHONUNBUFFERED"] = "1"
    log_path = tmp_path_factory.mktemp("ui-audit-e2e") / "server.log"
    with log_path.open("wb") as server_log:
        proc = subprocess.Popen(
            [
                sys.executable,
                "-m",
                "uvicorn",
                "app.main:app",
                "--host",
                "127.0.0.1",
                "--port",
                str(port),
            ],
            cwd=str(REPO_ROOT),
            env=env,
            stdout=server_log,
            stderr=subprocess.STDOUT,
        )
    base_url = f"http://127.0.0.1:{port}"
    try:
        deadline = time.monotonic() + 15.0
        ready = False
        while time.monotonic() < deadline:
            if proc.poll() is not None:
                out = log_path.read_text(encoding="utf-8", errors="replace")
                raise RuntimeError(f"uvicorn exited prematurely: {out}")
            try:
                with urllib.request.urlopen(f"{base_url}/api/v1/health", timeout=1.0) as resp:
                    if resp.status == 200:
                        ready = True
                        break
            except Exception:
                time.sleep(0.15)
        if not ready:
            raise RuntimeError("uvicorn did not become ready in time")
        yield base_url
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()


def _upload_and_audit(page: Page, image_path: Path) -> None:
    page.locator("#fileInput").set_input_files(str(image_path))
    page.wait_for_function(
        "(fname) => document.getElementById('imageMetaText').textContent.includes(fname) && !document.getElementById('runAuditBtn').disabled",
        arg=image_path.name,
    )
    assert page.locator("#emptyState").is_hidden()
    assert page.locator("#imageStage").is_visible()
    viewport = page.locator("#stageViewport").bounding_box()
    preview = page.locator("#previewImg").bounding_box()
    assert viewport is not None and preview is not None
    assert preview["x"] >= viewport["x"] - 1 and preview["y"] >= viewport["y"] - 1
    assert preview["x"] + preview["width"] <= viewport["x"] + viewport["width"] + 1
    assert preview["y"] + preview["height"] <= viewport["y"] + viewport["height"] + 1
    page.locator("#runAuditBtn").click()
    page.wait_for_function(
        "() => { const cls = document.getElementById('statusCard').className; return cls.includes('is-defects') || cls.includes('is-empty') || cls.includes('is-error'); }"
    )


def _assert_overlay_within_1px(page: Page, expected_boxes: list[list[int]], nat_w: int, nat_h: int) -> None:
    metrics = page.evaluate(
        """() => {
            const img = document.getElementById('previewImg');
            const imgRect = img.getBoundingClientRect();
            const rects = Array.from(document.querySelectorAll('#bboxOverlay .bbox-rect')).map((r) => {
                const b = r.getBoundingClientRect();
                return { left: b.left, top: b.top, right: b.right, bottom: b.bottom };
            });
            return {
                naturalWidth: img.naturalWidth,
                naturalHeight: img.naturalHeight,
                imgRect: {
                    left: imgRect.left,
                    top: imgRect.top,
                    right: imgRect.right,
                    bottom: imgRect.bottom,
                    width: imgRect.width,
                    height: imgRect.height,
                },
                rects,
            };
        }"""
    )
    assert metrics["naturalWidth"] == nat_w
    assert metrics["naturalHeight"] == nat_h
    assert len(metrics["rects"]) == len(expected_boxes)

    ir = metrics["imgRect"]
    assert ir["width"] > 10 and ir["height"] > 10

    for rect, (x1, y1, x2, y2) in zip(metrics["rects"], expected_boxes):
        exp_left = ir["left"] + (x1 / nat_w) * ir["width"]
        exp_top = ir["top"] + (y1 / nat_h) * ir["height"]
        exp_right = ir["left"] + (x2 / nat_w) * ir["width"]
        exp_bottom = ir["top"] + (y2 / nat_h) * ir["height"]

        assert abs(rect["left"] - exp_left) <= 1.0
        assert abs(rect["top"] - exp_top) <= 1.0
        assert abs(rect["right"] - exp_right) <= 1.0
        assert abs(rect["bottom"] - exp_bottom) <= 1.0


def test_coordinate_precision_across_aspect_ratios_zoom_resize_and_dpr2(live_server_url: str) -> None:
    with sync_playwright() as pw:
        browser = _launch_browser(pw)
        try:
            ctx = browser.new_context(viewport={"width": 1440, "height": 900}, device_scale_factor=1)
            page = ctx.new_page()
            page.goto(live_server_url, wait_until="networkidle")

            # 1. Landscape 1000x600
            _upload_and_audit(page, FIXTURES_DIR / "button.png")
            _assert_overlay_within_1px(page, [[100, 240, 300, 292]], 1000, 600)

            # 2. Zoomed view
            page.locator("#zoomInBtn").click()
            page.locator("#zoomInBtn").click()
            _assert_overlay_within_1px(page, [[100, 240, 300, 292]], 1000, 600)
            page.locator("#resetViewBtn").click()

            # 3. Mobile tall 390x844
            _upload_and_audit(page, FIXTURES_DIR / "mobile_tall.png")
            _assert_overlay_within_1px(page, [[32, 220, 164, 264], [32, 310, 340, 346]], 390, 844)

            # 4. Resize across 1280x720 and 390x844
            for w, h in [(1280, 720), (390, 844), (1440, 900)]:
                page.set_viewport_size({"width": w, "height": h})
                page.wait_for_timeout(120)
                _assert_overlay_within_1px(page, [[32, 220, 164, 264], [32, 310, 340, 346]], 390, 844)

            # 5. Edge-touching boxes 640x480
            _upload_and_audit(page, FIXTURES_DIR / "edge_box.png")
            _assert_overlay_within_1px(page, [[0, 0, 120, 48], [520, 432, 640, 480]], 640, 480)
            ctx.close()

            # 6. DPR = 2
            ctx_dpr2 = browser.new_context(viewport={"width": 1280, "height": 720}, device_scale_factor=2)
            page2 = ctx_dpr2.new_page()
            page2.goto(live_server_url, wait_until="networkidle")
            _upload_and_audit(page2, FIXTURES_DIR / "mobile_tall.png")
            _assert_overlay_within_1px(page2, [[32, 220, 164, 264], [32, 310, 340, 346]], 390, 844)
            ctx_dpr2.close()
        finally:
            browser.close()


def test_full_ui_workflows_exports_reference_replay_and_error_recovery(
    live_server_url: str, tmp_path: Path
) -> None:
    with sync_playwright() as pw:
        browser = _launch_browser(pw)
        try:
            ctx = browser.new_context(
                viewport={"width": 1280, "height": 720},
                accept_downloads=True,
            )
            page = ctx.new_page()
            page.goto(live_server_url, wait_until="networkidle")

            # Mock indicator always visible
            assert page.locator("#mockBanner").is_visible()
            assert "MOCK" in page.locator("#engineBadge").inner_text()

            # Upload Web screenshot -> verify card/box sync, keyboard activation, CSS hint, exports
            _upload_and_audit(page, FIXTURES_DIR / "button.png")
            assert "发现 1 处疑点" in page.locator("#statusTitle").inner_text()
            assert page.locator(".defect-card").count() == 1
            assert page.locator(".css-hint-box").count() == 1

            # Keyboard focus & Enter highlights & zooms
            card = page.locator(".defect-card").first
            card.focus()
            card.press("Enter")
            assert "is-active" in (card.get_attribute("class") or "")
            assert page.locator("#zoomReadout").inner_text() == "200%"

            # Copy CSS button provides feedback without crashing
            page.locator(".css-hint-box button").first.click()
            page.wait_for_function(
                "() => (document.querySelector('.copy-feedback')?.textContent || '').trim().length > 0"
            )
            assert page.locator(".copy-feedback").first.inner_text() != ""

            # Export JSON and full-resolution PNG
            page.locator("#outBtn").click()
            with page.expect_download() as dl_json:
                page.locator("#exportJsonBtn").click()
            json_path = tmp_path / "exported.json"
            dl_json.value.save_as(str(json_path))
            exported_data = json.loads(json_path.read_text(encoding="utf-8"))
            assert exported_data["engine"] == "mock"
            assert exported_data["width"] == 1000 and exported_data["height"] == 600

            page.locator("#outBtn").click()
            with page.expect_download() as dl_png:
                page.locator("#exportPngBtn").click()
            png_path = tmp_path / "exported.png"
            dl_png.value.save_as(str(png_path))
            with Image.open(png_path) as exported_img:
                assert exported_img.size == (1000, 600)

            # Unified screenshot workflow keeps API compatibility without platform tabs.
            assert page.locator("#platformAppBtn, #platformWebBtn").count() == 0
            page.locator("#offset").click()
            assert page.locator("#reviewed").inner_text() == "1 / 1"
            page.locator("#undo").click()
            assert page.locator("#reviewed").inner_text() == "0 / 1"
            _upload_and_audit(page, FIXTURES_DIR / "normal_clean.png")
            assert "本次未发现目标缺陷" in page.locator("#statusTitle").inner_text()
            assert "截图无法测出键盘焦点" in page.locator("#statusDetail").inner_text()

            # Error state & recovery: invalid image shows error, then valid upload recovers
            bad_png = tmp_path / "corrupt.png"
            bad_png.write_bytes(b"\x89PNG\r\n\x1a\nbad")
            page.locator("#fileInput").set_input_files(str(bad_png))
            page.wait_for_function("() => document.getElementById('statusCard').className.includes('is-error')")
            assert "is-error" in (page.locator("#statusCard").get_attribute("class") or "")

            requests = []
            page.on("request", lambda r: requests.append(r.url))
            page.locator("#gallery").click()
            page.locator(".case-chip").first.click()
            assert not any(url.endswith("/audit") for url in requests)
            page.locator("#openCase").click()
            assert page.locator("#previewImg").is_visible()
            assert not any(url.endswith("/audit") for url in requests)
            page.locator("#runAuditBtn").click()
            page.wait_for_function(
                "() => document.getElementById('statusCard').className.includes('is-defects') && !document.getElementById('referenceSection').hidden"
            )
            assert page.locator("#emptyState").is_hidden()
            assert page.locator("#imageStage").is_visible()
            assert page.locator("#referenceDrawer").is_hidden()

            assert not any("/reference?" in url for url in requests)
            page.locator("#toggleReferenceBtn").click()
            page.locator("#referenceDrawer").wait_for(state="visible")
            assert "由数据生成器应用已知补丁后复测" in page.locator("#referenceDrawer").inner_text()
            assert "模型候选离线回放：未验证" in page.locator("#modelReplayLabel").inner_text()
            ctx.close()
        finally:
            browser.close()
