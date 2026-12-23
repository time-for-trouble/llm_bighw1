"""Offline browser checks and public source boundaries. No Internet connection required."""

import asyncio
import base64
from io import BytesIO

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image

from app.errors import AppError, app_error_handler
from app.stress import StressRequest, capture, router
from app.stress_fetch import CITYLIGHTS, StaticSource, fetch, parse_url, public_address, resolve
from contracts.validator import validate_bbox

api = FastAPI()
api.add_exception_handler(AppError, app_error_handler)
api.include_router(router)
client = TestClient(api)
ENDPOINT = "/api/v1/stress"
DEMO = {"url": "demo:checkout", "widths": [320, 390, 1280]}


@pytest.mark.parametrize("bad", [
    {"url": "file:///etc/hosts"}, {"url": "ftp://example.org"}, {"url": "demo:unknown"},
    {"url": "https://example.org:8080/"}, {"url": "https://me:pass@example.org"},
    {"url": "http://localhost/"}, {"url": "http://127.0.0.1/"}, {"url": "http://127.1/"},
    {"url": "http://[::1]/"}, {"url": "http://[::ffff:127.0.0.1]/"},
    {"url": "http://[fe80::aa%25lo0]/"}, {"url": "http://169.254.169.254/"},
    {"url": "http://168.63.129.16/"}, {"url": "http://example.invalid%2f/path"},
    {"widths": []}, {"widths": [320, 320]}, {"widths": [319]}, {"widths": [1921]},
    {"widths": [320, 390, 512, 768, 1024]}, {"font_scale": 0.5}, {"font_scale": 2.1},
    {"script": "arbitrary"}, {"font_scale": True},
    {"scenarios": ["german", "german"]}, {"scenarios": ["script"]},
    {"scenarios": ["baseline"]}, {"scenarios": "font"},
])
def test_parameter_boundaries(bad):
    assert client.post(ENDPOINT, json={**DEMO, **bad}).status_code == 422


def test_ipv6_and_mixed_dns(monkeypatch):
    assert public_address("2606:4700:4700::1111")
    assert not public_address("2002:7f00:1::")
    assert not public_address("::ffff:8.8.8.8")
    assert not public_address("ff02::1")
    assert not public_address("100.64.0.1")

    async def run():
        async def mixed(*args, **kwargs):
            return [(None, None, None, None, (ip, 0)) for ip in ("93.184.216.34", "fc00::1")]
        monkeypatch.setattr(asyncio.get_running_loop(), "getaddrinfo", mixed)
        with pytest.raises(AppError):
            await resolve(parse_url("https://example.org/"))

    asyncio.run(run())


def test_request_pinning_and_limits():
    visited = []

    def handle(req):
        assert req.url.host == "93.184.216.34"
        assert req.headers["Host"] == req.extensions["sni_hostname"] == "example.org"
        assert not req.headers.get("Cookie") and "Authorization" not in req.headers
        visited.append(req.url.path)
        if req.url.path == "/redirect":
            return httpx.Response(302, headers={"Location": "http://localhost/"})
        return httpx.Response(200, stream=httpx.ByteStream(b" " * 1_000_001),
                              headers={"Content-Type": "text/html"})

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as transport:
            for route, code in (("/redirect", 422), ("/oversize", 413)):
                with pytest.raises(AppError) as exc:
                    await fetch(transport, parse_url("https://example.org" + route),
                                "93.184.216.34", "document")
                assert exc.value.status_code == code
        assert visited == ["/redirect", "/oversize"]

    asyncio.run(run())


def test_demo_responsive_and_font_stress():
    response = client.post(ENDPOINT, json=DEMO)
    assert response.status_code == 200, response.text[:240]
    payload = response.json()
    assert not payload["warnings"]
    assert [p["width"] for p in payload["pages"]] == DEMO["widths"]
    for page in payload["pages"]:
        prefix, data = page["image"].split(",", 1)
        assert prefix == "data:image/png;base64"
        with Image.open(BytesIO(base64.b64decode(data))) as screenshot:
            assert screenshot.size == (page["width"], page["height"])
        for defect in page["defects"]:
            assert not validate_bbox(defect["bbox"], page["width"], page["height"])
    smallest, mobile, desktop = payload["pages"]
    assert "horizontal_overflow" in {d["type"] for d in smallest["defects"]}
    assert {"text_clipping", "low_contrast"} <= {d["type"] for d in mobile["defects"]}
    assert desktop["defects"] == []
    scaled = client.post(ENDPOINT, json={**DEMO, "widths": [1280], "font_scale": 2})
    assert scaled.status_code == 200
    assert "text_clipping" in {d["type"] for d in scaled.json()["pages"][0]["defects"]}


def test_citylights_offline_scenarios_share_only_same_width_reference(monkeypatch):
    async def blocked(url):
        raise AppError(422, "INVALID_PARAMETER", "offline")

    monkeypatch.setattr("app.stress_fetch.resolve", blocked)
    scenarios = ["german", "images", "font", "spacing"]
    response = client.post(ENDPOINT, json={
        "url": CITYLIGHTS, "widths": [390, 1280], "font_scale": 1.5, "scenarios": scenarios,
    })
    assert response.status_code == 200, response.text[:240]
    data = response.json()
    assert data["source"] == "citylights_snapshot" and data["warnings"]
    pages = {(p["width"], p["scenario"]): p for p in data["pages"]}
    assert len(pages) == len(data["pages"]) == 10
    for (width, scenario), p in pages.items():
        base = pages[width, "baseline"]
        metrics = p["metrics"]
        assert p["font_scale"] == (1.5 if scenario == "font" else 1)
        assert metrics["overflow_delta_px"] == metrics["overflow_px"] - base["metrics"]["overflow_px"]
        assert (metrics["failed_images"] > 0) == (scenario == "images")
        assert (metrics["changed_texts"] > 0) == (scenario == "german")
        assert p["new_count"] == sum(d.get("new", False) for d in p["defects"])
        for d in p["defects"]:
            assert not validate_bbox(d["bbox"], width, p["height"])
            assert "key" not in d
            if scenario != "baseline" and d["type"] == "horizontal_overflow" and width == 390:
                assert not d["new"]
    assert pages[390, "baseline"]["metrics"]["overflow_px"] >= 410
    assert pages[1280, "baseline"]["metrics"]["overflow_px"] == 0
    assert pages[390, "font"]["metrics"]["overflow_delta_px"] > 0
    for scenario in ["german", "spacing"]:
        assert any(d["type"] == "text_overflow" and d["new"] for d in pages[1280, scenario]["defects"])
    assert {"image_missing_alt", "image_collapse"} <= {
        d["type"] for d in pages[390, "images"]["defects"] if d["new"]
    }
    # Fallback is strictly limited to the official demonstration URL.
    assert client.post(ENDPOINT, json={**DEMO, "url": CITYLIGHTS + "?other"}).status_code == 422


def test_browser_is_offline_and_ignores_page_scripts(monkeypatch):
    requests = []
    html = b"""<!doctype html><html><head>
      <link rel="stylesheet" href="/styles.css">
      <link rel="stylesheet" href="https://external.invalid/extra.css">
      <script src="/app.js"></script></head>
      <body><h1>Heading</h1><p>Overlapping text</p>
      <img src="http://127.0.0.1/no"><img src="/test.png">
      <img src="/test.png" alt="named">
      <script>document.body.remove()</script></body></html>"""
    css = b"""h1,p{position:absolute;top:50px;left:60px;margin:0;color:#aaa}
             img{width:40px;height:100px;}"""
    picture = BytesIO()
    Image.new("RGB", (120, 40)).save(picture, format="PNG")

    def handle(req):
        requests.append(str(req.url))
        media, content = {
            "/": ("text/html", html),
            "/styles.css": ("text/css", css),
            "/test.png": ("image/png", picture.getvalue()),
        }[req.url.path]
        return httpx.Response(200, stream=httpx.ByteStream(content), headers={"Content-Type": media})

    async def pinned(url):
        return "93.184.216.34"

    async def run():
        monkeypatch.setattr("app.stress_fetch.resolve", pinned)
        spec = StressRequest(url="https://example.org/", widths=[390, 1280], scenarios=["images", "spacing"])
        async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as transport:
            source = StaticSource(transport)
            await source.load(spec.url)
            return await capture(source, spec)

    payload = asyncio.run(run())
    assert sorted(requests) == ["https://93.184.216.34/", "https://93.184.216.34/styles.css",
                                "https://93.184.216.34/test.png"]
    for page in payload["pages"]:
        if page["scenario"] == "images":
            assert page["metrics"]["failed_images"] == 2
            assert [d["type"] for d in page["defects"] if d["new"]].count("image_missing_alt") == 1
            continue
        assert {"low_contrast", "text_overlap", "image_distortion"} <= {
            d["type"] for d in page["defects"]
        }
