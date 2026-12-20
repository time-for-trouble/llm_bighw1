"""Measure the first viewport at several widths in an isolated Chromium session."""

from __future__ import annotations

import asyncio
import base64
import os
from pathlib import Path
from threading import BoundedSemaphore
from typing import Annotated

import httpx
from fastapi import APIRouter
from playwright.async_api import Error as BrowserError
from playwright.async_api import TimeoutError as BrowserTimeout
from playwright.async_api import async_playwright
from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.errors import AppError
from app.stress_fetch import StaticSource
from contracts.validator import sort_defects

router = APIRouter()
_slot = BoundedSemaphore(1)
_checks = Path(__file__).with_name("stress_checks.js").read_text(encoding="utf-8")


class StressRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    url: str = Field(min_length=1, max_length=2048)
    widths: list[Annotated[int, Field(ge=320, le=1920)]] = Field(min_length=1, max_length=4)
    font_scale: float = Field(default=1.0, ge=1, le=2)

    @field_validator("widths")
    @classmethod
    def distinct_widths(cls, widths: list[int]) -> list[int]:
        if len(set(widths)) != len(widths):
            raise ValueError("duplicate widths")
        return widths


def _browser_options() -> dict:
    override = os.environ.get("UI_AUDIT_CHROME_PATH")
    if override:
        return {"executable_path": override}
    return {"channel": "chrome"} if Path("/Applications/Google Chrome.app").exists() else {}


async def capture(source: StaticSource, spec: StressRequest) -> dict:
    pages = []
    warnings = []
    if source.ip:
        warnings.append("仅渲染静态 HTML 和部分同源样式、位图。脚本、跨站资源与外部字体已禁用，结果可能与在线页面不同。")
    async with async_playwright() as pw:
        try:
            browser = await pw.chromium.launch(
                headless=True, timeout=10000, chromium_sandbox=bool(source.ip),
                args=["--disable-background-networking", "--host-resolver-rules=MAP * ~NOTFOUND"],
                env={k: os.environ[k] for k in (
                    "HOME", "TMP", "TEMP", "TMPDIR", "PATH", "LANG", "SYSTEMROOT", "WINDIR",
                ) if k in os.environ},
                **_browser_options(),
            )
        except BrowserError as exc:
            raise AppError(503, "BROWSER_UNAVAILABLE",
                           "无法启动 Chromium，请安装 Playwright Chromium 并检查浏览器沙箱，或改用截图巡检。") from exc
        try:
            context = await browser.new_context(
                device_scale_factor=1, java_script_enabled=False, service_workers="block",
                accept_downloads=False, offline=True, reduced_motion="reduce", locale="zh-CN",
            )
            await context.route("**/*", source.intercept)
            for width in spec.widths:
                height = 844 if width < 768 else 800
                page = await context.new_page()
                page.set_default_timeout(8000)
                await page.set_viewport_size({"width": width, "height": height})
                source.sent = False
                await page.goto(str(source.url), wait_until="load")
                result = await page.evaluate(_checks, spec.font_scale)
                if result["limited"]:
                    warnings.append(f"{width} px 页面内容较多，已限制检查节点或疑点数量。")
                if result["blank"]:
                    warnings.append(f"{width} px 首屏未发现可检测的文字或图片，请确认页面能在禁用脚本时显示。")
                image = await page.screenshot(type="png", animations="disabled", timeout=5000)
                if len(image) > 4_000_000:
                    raise AppError(413, "PAYLOAD_TOO_LARGE", "网页截图体积过大，请减小宽度后重试。")
                pages.append({
                    "width": width, "height": height, "font_scale": spec.font_scale,
                    "image": "data:image/png;base64," + base64.b64encode(image).decode("ascii"),
                    "defects": sort_defects(result["defects"]),
                })
                await page.close()
        finally:
            await browser.close()
    if source.skipped:
        warnings.append("部分资源未加载，请先核对截图再采纳疑点。")
    return {"pages": pages, "warnings": warnings}


@router.post("/api/v1/stress")
async def stress(spec: StressRequest) -> dict:
    if not _slot.acquire(blocking=False):
        raise AppError(429, "BUSY", "网页压力测试正在运行，请稍后重试。")
    try:
        async with asyncio.timeout(35), httpx.AsyncClient(
            trust_env=False, timeout=5, limits=httpx.Limits(max_connections=4)
        ) as client:
            source = StaticSource(client)
            await source.load(spec.url)
            return await capture(source, spec)
    except (TimeoutError, BrowserTimeout, httpx.TimeoutException) as exc:
        raise AppError(504, "TIMEOUT", "网页加载超时，请减少测试宽度数量或改用截图巡检。") from exc
    except (BrowserError, httpx.HTTPError) as exc:
        raise AppError(502, "PAGE_UNAVAILABLE", "网页无法加载，请检查网址和网络，或改用截图巡检。") from exc
    finally:
        _slot.release()
