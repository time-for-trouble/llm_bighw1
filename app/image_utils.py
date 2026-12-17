"""Strict static PNG/JPEG decoding, EXIF orientation normalization, and alpha compositing."""

from __future__ import annotations

import struct
from io import BytesIO

from PIL import Image, ImageOps, UnidentifiedImageError

from app.errors import AppError

_PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
_JPEG_SIGNATURE = b"\xff\xd8\xff"


def _has_png_actl_chunk(raw_bytes: bytes) -> bool:
    """Scan PNG chunk headers without decompressing IDAT to detect APNG (acTL)."""
    pos = 8
    total = len(raw_bytes)
    while pos + 8 <= total:
        length = struct.unpack(">I", raw_bytes[pos : pos + 4])[0]
        chunk_type = raw_bytes[pos + 4 : pos + 8]
        if chunk_type == b"acTL":
            return True
        if chunk_type == b"IEND":
            return False
        next_pos = pos + 12 + length
        if length > total or next_pos > total:
            raise AppError(422, "INVALID_IMAGE", "PNG 文件结构损坏，无法解析。")
        pos = next_pos
    raise AppError(422, "INVALID_IMAGE", "PNG 文件不完整或已截断。")


def _composite_white_rgb(img: Image.Image) -> Image.Image:
    """Composite any alpha/transparency channel onto solid white and return clean RGB."""
    has_alpha = img.mode in ("RGBA", "LA", "PA") or (
        img.mode == "P" and "transparency" in img.info
    )
    if has_alpha:
        rgba = img.convert("RGBA")
        background = Image.new("RGBA", rgba.size, (255, 255, 255, 255))
        composited = Image.alpha_composite(background, rgba)
        rgb = composited.convert("RGB")
    elif img.mode == "RGB":
        rgb = img.copy()
    else:
        rgb = img.convert("RGB")
    rgb.info = {}
    return rgb


def load_and_normalize_image(
    raw_bytes: bytes,
    *,
    max_upload_bytes: int,
    max_pixels: int,
) -> Image.Image:
    """Validate bytes, check dimensions before decode, fix EXIF, and return clean RGB image."""
    if not raw_bytes:
        raise AppError(422, "INVALID_IMAGE", "上传图片为空文件。")
    if len(raw_bytes) > max_upload_bytes:
        raise AppError(
            413,
            "PAYLOAD_TOO_LARGE",
            f"图片文件体积超过上限（最大 {max_upload_bytes // (1024 * 1024)} MiB）。",
        )

    is_png = raw_bytes.startswith(_PNG_SIGNATURE)
    is_jpeg = raw_bytes.startswith(_JPEG_SIGNATURE)
    if not (is_png or is_jpeg):
        raise AppError(415, "UNSUPPORTED_MEDIA_TYPE", "仅支持静态 PNG 或 JPEG 图片。")

    if is_png and _has_png_actl_chunk(raw_bytes):
        raise AppError(415, "UNSUPPORTED_MEDIA_TYPE", "不支持动态 APNG 图片，请上传静态截图。")

    # Temporarily bypass Pillow's default decompression bomb limit so we enforce exact max_pixels
    prev_max = Image.MAX_IMAGE_PIXELS
    Image.MAX_IMAGE_PIXELS = None
    try:
        with Image.open(BytesIO(raw_bytes)) as img:
            if img.format not in ("PNG", "JPEG"):
                raise AppError(415, "UNSUPPORTED_MEDIA_TYPE", "仅支持静态 PNG 或 JPEG 图片。")
            if getattr(img, "is_animated", False) or getattr(img, "n_frames", 1) > 1:
                raise AppError(415, "UNSUPPORTED_MEDIA_TYPE", "不支持多帧或动态图片。")

            width, height = img.size
            if width <= 0 or height <= 0:
                raise AppError(422, "INVALID_IMAGE", "图片尺寸无效。")
            if width * height > max_pixels:
                raise AppError(
                    413,
                    "PAYLOAD_TOO_LARGE",
                    f"图片像素总量超过上限（最大 {max_pixels:,} 像素）。",
                )

            try:
                img.load()
            except (OSError, SyntaxError, ValueError, EOFError) as exc:
                raise AppError(422, "INVALID_IMAGE", "图片已损坏或解码失败。") from exc

            transposed = ImageOps.exif_transpose(img)
            t_width, t_height = transposed.size
            if t_width <= 0 or t_height <= 0:
                raise AppError(422, "INVALID_IMAGE", "图片尺寸无效。")
            if t_width * t_height > max_pixels:
                raise AppError(
                    413,
                    "PAYLOAD_TOO_LARGE",
                    f"图片像素总量超过上限（最大 {max_pixels:,} 像素）。",
                )

            return _composite_white_rgb(transposed)
    except AppError:
        raise
    except (UnidentifiedImageError, OSError, ValueError) as exc:
        raise AppError(422, "INVALID_IMAGE", "图片已损坏或无法识别。") from exc
    finally:
        Image.MAX_IMAGE_PIXELS = prev_max
