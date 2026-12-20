"""Version comparison must measure real image changes without contacting a model."""
from io import BytesIO

from fastapi.testclient import TestClient
from PIL import Image, ImageDraw

from app.main import create_app
from app.config import AppConfig


def png(image):
    stream = BytesIO()
    image.save(stream, "PNG")
    return stream.getvalue()


def compare(client, old, new, threshold=10):
    return client.post(
        "/api/v1/compare",
        data={"threshold": threshold},
        files={"baseline": ("before.png", png(old)), "current": ("after.png", new)},
    )


def test_real_pixel_differences_and_localization():
    old = Image.new("RGB", (640, 480), "white")
    new = old.copy()
    draw = ImageDraw.Draw(new)
    draw.rectangle((0, 0, 19, 15), fill="red")
    draw.rectangle((610, 450, 639, 479), fill="blue")
    new.putpixel((125, 205), (254, 250, 255))
    with TestClient(create_app(AppConfig(engine_mode="qlora"))) as client:
        data = compare(client, old, png(new)).json()
        assert data["engine"] == "pixel_diff"
        assert data["changed_pixels"] == 1220
        assert [d["bbox"] for d in data["result"]["defects"]] == [
            [0, 0, 20, 16], [610, 450, 640, 480]
        ]
        assert compare(client, old, png(new), 0).json()["changed_pixels"] == 1221
        assert compare(client, old, png(old)).json()["result"]["defects"] == []


def test_comparison_inputs():
    old = Image.new("RGB", (200, 80), "white")
    with TestClient(create_app()) as client:
        other = png(Image.new("RGB", (200, 90)))
        response = compare(client, old, other)
        assert response.status_code == 422
        assert response.json()["error"]["code"] == "SIZE_MISMATCH"
        assert compare(client, old, b"not an image").status_code == 415
        assert compare(client, old, png(old), -1).status_code == 422
