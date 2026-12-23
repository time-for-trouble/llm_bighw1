"""Restricted, request-local static input for the offline page renderer."""

from __future__ import annotations

import asyncio
import ipaddress
import re
import socket
import zipfile
from io import BytesIO
from pathlib import Path

import httpx
from PIL import Image
from playwright.async_api import Route

from app.errors import AppError

_DEMO = Path(__file__).with_name("stress_checkout.html")
CITYLIGHTS = "https://www.w3.org/WAI/demos/bad/before/home.html"
_CITY_ARCHIVE = Path(__file__).with_name("fixtures") / "citylights.zip"
_NON_PUBLIC_V4 = (
    ipaddress.ip_network("192.0.0.0/24"),
    ipaddress.ip_network("192.88.99.0/24"),  # 6to4 relay
    ipaddress.ip_network("168.63.129.16/32"),  # Azure platform virtual IP
)
_TYPES = {
    "document": {"text/html"},
    "stylesheet": {"text/css"},
    "image": {"image/png", "image/jpeg", "image/webp"},
}
_CSP = (
    "sandbox allow-same-origin; default-src 'none'; style-src 'self' 'unsafe-inline'; "
    "img-src 'self'; base-uri 'none'; form-action 'none'; frame-src 'none'"
)


def invalid_url() -> AppError:
    return AppError(422, "INVALID_PARAMETER", "请输入使用默认端口的公开 HTTP(S) 网址，或使用内置示例。")


def public_address(address: str) -> bool:
    ip = ipaddress.ip_address(address)
    # Exclude multicast and transition/special IPv6 ranges, including mapped IPv4.
    if not ip.is_global or ip.is_multicast or ip.is_reserved:
        return False
    if isinstance(ip, ipaddress.IPv6Address):
        return (ip in ipaddress.ip_network("2000::/3")
                and ip not in ipaddress.ip_network("2001::/23")
                and ip not in ipaddress.ip_network("2002::/16")
                and ip not in ipaddress.ip_network("3fff::/20"))
    return not any(ip in network for network in _NON_PUBLIC_V4)


def parse_url(raw: str) -> httpx.URL:
    if len(raw) > 2048 or re.search(r"[\s\\\x00-\x1f\x7f]", raw):
        raise invalid_url()
    try:
        url = httpx.URL(raw)
    except (httpx.InvalidURL, ValueError) as exc:
        raise invalid_url() from exc
    host = url.raw_host.decode("ascii").lower()
    if (not url.is_absolute_url or url.scheme not in ("https", "http")
            or url.userinfo or url.port is not None or not host or "%" in host
            or host.rstrip(".").endswith((".localhost", ".local", ".internal", ".home.arpa"))):
        raise invalid_url()
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        labels = host.rstrip(".").split(".")
        if (len(labels) < 2 or len(host) > 253 or labels[-1].isnumeric()
                or any(not re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", label)
                       for label in labels)):
            raise invalid_url()
    else:
        if not public_address(str(address)):
            raise invalid_url()
    return url.copy_with(fragment=None)


async def resolve(url: httpx.URL) -> str:
    try:
        rows = await asyncio.get_running_loop().getaddrinfo(
            url.raw_host.decode("ascii"), None, type=socket.SOCK_STREAM
        )
    except OSError as exc:
        raise AppError(422, "INVALID_PARAMETER", "无法解析网页地址，请检查网址或使用内置示例。") from exc
    addresses = [row[4][0] for row in rows]
    if not addresses or not all(public_address(ip) for ip in addresses):
        raise invalid_url()
    return next((ip for ip in addresses if ":" not in ip), addresses[0])


async def fetch(client: httpx.AsyncClient, url: httpx.URL, ip: str, kind: str) -> tuple[str, bytes]:
    # Only connect to a validated numeric address. Preserve Host and TLS hostname.
    host = url.raw_host.decode("ascii")
    headers = {"Host": f"[{host}]" if ":" in host else host,
               "Accept-Encoding": "identity", "Cookie": ""}
    async with client.stream(
        "GET", url.copy_with(host=ip), headers=headers,
        extensions={"sni_hostname": host}, follow_redirects=False
    ) as response:
        if response.is_redirect:
            raise AppError(422, "INVALID_PARAMETER", "网页发生跳转，请填写跳转后的最终网址。")
        content_type = response.headers.get("content-type", "").split(";")[0].strip().lower()
        if (response.status_code != 200 or content_type not in _TYPES[kind]
                or response.headers.get("content-encoding", "identity").lower() != "identity"):
            raise AppError(422, "INVALID_PARAMETER", "页面无法作为静态 HTML 加载，请改用截图巡检。")
        limit = 2_000_000 if kind == "image" else 1_000_000
        data = bytearray()
        async for chunk in response.aiter_raw():
            if len(data) + len(chunk) > limit:
                raise AppError(413, "PAYLOAD_TOO_LARGE", "网页资源过大，请改用截图巡检。")
            data.extend(chunk)
        if kind == "image":
            try:
                with Image.open(BytesIO(data), formats=["PNG", "JPEG", "WEBP"]) as image:
                    if image.width * image.height > 8_000_000 or getattr(image, "is_animated", False):
                        raise ValueError("unsupported image")
            except (OSError, ValueError, Image.DecompressionBombError) as exc:
                raise AppError(422, "INVALID_PARAMETER", "网页图片不受支持。") from exc
        return content_type, bytes(data)


class StaticSource:
    """Serve the document once and cache only same-origin CSS and raster images."""

    def __init__(self, client: httpx.AsyncClient) -> None:
        self.client = client
        self.sent = False
        self.ip: str | None = None
        self.cache: dict[str, tuple[str, bytes]] = {}
        self.remaining = 16
        self.byte_budget = 8_000_000
        self.skipped = False
        self.fail_images = False
        self.origin = "live"

    def _city_assets(self) -> bytes:
        """Load the bundled WAI example. No URL-derived filesystem paths."""
        media = {".css": "text/css", ".png": "image/png", ".gif": "image/gif", ".jpg": "image/jpeg"}
        with zipfile.ZipFile(_CITY_ARCHIVE) as archive:
            for name in archive.namelist():
                mime = media.get(Path(name).suffix)
                if mime:
                    self.cache[str(self.url.join("../" + name))] = mime, archive.read(name)
            return archive.read("before/home.html")

    async def load(self, target: str) -> None:
        if target == "demo:checkout":
            self.origin = "demo"
            self.url = httpx.URL("https://ui-audit.invalid/")
            self.document = _DEMO.read_bytes()
        else:
            self.url = parse_url(target)
            if str(self.url) == CITYLIGHTS:
                # Do not relax the public-address policy for this example.
                snapshot = self._city_assets()
                try:
                    async with asyncio.timeout(5):
                        ip = await resolve(self.url)
                        _, self.document = await fetch(self.client, self.url, ip, "document")
                    self.origin = "citylights_live"
                except (AppError, httpx.HTTPError, TimeoutError):
                    self.document = snapshot
                    self.origin = "citylights_snapshot"
                return
            self.ip = await resolve(self.url)
            _, self.document = await fetch(self.client, self.url, self.ip, "document")

    async def intercept(self, route: Route) -> None:
        request = route.request
        kind = request.resource_type
        if kind == "image" and self.fail_images:
            await route.abort()
            return
        if not self.sent and kind == "document":
            self.sent = True
            await route.fulfill(body=self.document, headers={
                "Content-Type": "text/html; charset=utf-8",
                "Content-Security-Policy": _CSP,
                "X-DNS-Prefetch-Control": "off",
            })
            return
        if self.origin.startswith("citylights_") and kind in ("stylesheet", "image"):
            asset = self.cache.get(request.url)
            if asset and ((kind == "image" and asset[0].startswith("image/")) or
                          (kind == "stylesheet" and asset[0] == "text/css")):
                await route.fulfill(body=asset[1], content_type=asset[0])
                return
        if self.ip and kind in ("stylesheet", "image") and request.method == "GET":
            try:
                url = parse_url(request.url)
                if url.scheme == self.url.scheme and url.raw_host == self.url.raw_host:
                    key = str(url)
                    if key not in self.cache and self.remaining > 0 and self.byte_budget > 0:
                        self.remaining -= 1
                        mime, data = await fetch(self.client, url, self.ip, kind)
                        if len(data) <= self.byte_budget:
                            self.byte_budget -= len(data)
                            self.cache[key] = mime, data
                    if key in self.cache and self.cache[key][0] in _TYPES[kind]:
                        mime, data = self.cache[key]
                        await route.fulfill(body=data, content_type=mime)
                        return
            except (AppError, httpx.HTTPError, ValueError):
                pass
        if kind in ("stylesheet", "image") and not self.origin.startswith("citylights_"):
            self.skipped = True
        await route.abort()
