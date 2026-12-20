"""Local screenshot regression check. The mask measures change, not defect semantics."""
from __future__ import annotations

from time import perf_counter

from PIL import Image, ImageChops

from app.errors import AppError

MAX_REGIONS = 32


def _regions(mask: Image.Image) -> list[tuple[int, list[int]]]:
    """Join touching occupied tiles, retaining tight pixel bounds and exact counts."""
    width, height = mask.size
    tile = max(12, (max(width, height) + 239) // 240)
    cells = {}
    for y in range(0, height, tile):
        for x in range(0, width, tile):
            section = mask.crop((x, y, min(x + tile, width), min(y + tile, height)))
            bounds = section.getbbox()
            if bounds:
                l, t, r, b = bounds
                cells[x, y] = (section.histogram()[255], x + l, y + t, x + r, y + b)
    result = []
    while cells:
        seed, (n, left, top, right, bottom) = cells.popitem()
        stack = [seed]
        while stack:
            x, y = stack.pop()
            for nx in (x - tile, x, x + tile):
                for ny in (y - tile, y, y + tile):
                    cell = cells.pop((nx, ny), None)
                    if not cell:
                        continue
                    hits, l, t, r, b = cell
                    n += hits
                    left, top, right, bottom = min(left, l), min(top, t), max(right, r), max(bottom, b)
                    stack.append((nx, ny))
        result.append((n, [left, top, right, bottom]))
    return result


def compare_images(baseline: Image.Image, current: Image.Image, threshold: int) -> dict:
    started = perf_counter()
    if baseline.size != current.size:
        raise AppError(422, "SIZE_MISMATCH", "请上传相同像素尺寸的基准图和新版图。")
    red, green, blue = ImageChops.difference(baseline, current).split()
    mask = ImageChops.lighter(ImageChops.lighter(red, green), blue).point(
        lambda value: 255 if value > threshold else 0
    )
    changed = mask.histogram()[255]
    regions = _regions(mask) if changed else []
    biggest = sorted(regions, key=lambda entry: -entry[0])[:MAX_REGIONS]
    defects = [
        {
            "type": "visual_change",
            "bbox": box,
            "changed_pixels": count,
            "explanation": f"此区域有 {count:,} 个像素的颜色变化超过阈值 {threshold}。",
            "repair_advice": "对照基准图核对文字、间距和配色。若属于预期改动，请标为预期变化。",
            "css_hint": None,
        }
        for count, box in sorted(biggest, key=lambda entry: (entry[1][1], entry[1][0]))
    ]
    return {
        "width": current.width,
        "height": current.height,
        "engine": "pixel_diff",
        "threshold": threshold,
        "changed_pixels": changed,
        "region_count": len(regions),
        "elapsed_ms": round((perf_counter() - started) * 1000),
        "result": {"defects": defects},
    }
