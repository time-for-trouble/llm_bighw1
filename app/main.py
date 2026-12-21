"""FastAPI application entrypoint for UI-Audit."""

from __future__ import annotations

import logging
import time
import uuid
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import FastAPI, File, Form, Query, Request, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from PIL import Image
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.cases import CaseRegistry
from app.compare import compare_images
from app.config import AppConfig
from app.engine import EngineManager
from app.errors import (
    AppError,
    app_error_handler,
    http_exception_handler,
    unhandled_error_handler,
    validation_error_handler,
)
from app.image_utils import load_and_normalize_image
from app.stress import router as stress_router

STATIC_DIR = Path(__file__).resolve().parent / "static"
logger = logging.getLogger("ui_audit.api")
if not logger.handlers:
    handler = logging.StreamHandler()
    handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(message)s"))
    logger.addHandler(handler)
    logger.setLevel(logging.INFO)


def create_app(config: AppConfig | None = None, engine_override: Any = None) -> FastAPI:
    """Create and configure a FastAPI app instance with a single resident engine slot."""
    cfg = config or AppConfig.from_env()
    manager = EngineManager(cfg, engine_override=engine_override)
    cases = CaseRegistry(cfg.cases_dir, replay_dir=cfg.replay_dir)

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        manager.startup()
        yield

    application = FastAPI(title="UI-Audit", version=cfg.version, lifespan=lifespan)
    application.include_router(stress_router)
    application.state.config = cfg
    application.state.engine_manager = manager
    application.state.case_registry = cases

    application.add_exception_handler(AppError, app_error_handler)
    application.add_exception_handler(RequestValidationError, validation_error_handler)
    application.add_exception_handler(StarletteHTTPException, http_exception_handler)
    application.add_exception_handler(Exception, unhandled_error_handler)

    @application.middleware("http")
    async def privacy_audit_logger(request: Request, call_next):
        req_id = uuid.uuid4().hex[:12]
        t0 = time.perf_counter()
        request.state.audit_image_size = None
        response = await call_next(request)
        # Revalidate the workbench and its modules together after UI updates.
        if request.url.path == "/" or request.url.path.startswith("/static/"):
            response.headers["Cache-Control"] = "no-cache"
        elif request.url.path == "/api/v1/health":
            response.headers["Cache-Control"] = "no-store"
        elapsed_ms = max(0, int(round((time.perf_counter() - t0) * 1000)))
        logger.info(
            "req_id=%s method=%s path=%s status=%s elapsed_ms=%s engine=%s image_size=%s",
            req_id,
            request.method,
            request.url.path,
            response.status_code,
            elapsed_ms,
            getattr(request.state, "model_id", None) or cfg.engine_mode,
            request.state.audit_image_size or "-",
        )
        return response

    @application.get("/api/v1/health")
    def get_health() -> dict[str, Any]:
        provider = {"model.runtime": "openrouter", "model.local_runtime": "local", "model.mlx_runtime": "local"}.get(
            cfg.model_module, cfg.model_provider
        )
        return {**manager.health_snapshot(), "provider": "mock" if cfg.engine_mode == "mock" else provider}

    def read_image(file: UploadFile) -> Image.Image:
        chunks: list[bytes] = []
        total = 0
        limit = cfg.max_upload_bytes
        try:
            while True:
                chunk = file.file.read(65536)
                if not chunk:
                    break
                total += len(chunk)
                if total > limit:
                    raise AppError(
                        413,
                        "PAYLOAD_TOO_LARGE",
                        f"图片文件体积超过上限（最大 {limit // (1024 * 1024)} MiB）。",
                    )
                chunks.append(chunk)
        finally:
            file.file.close()

        raw_bytes = b"".join(chunks)
        return load_and_normalize_image(
            raw_bytes,
            max_upload_bytes=cfg.max_upload_bytes,
            max_pixels=cfg.max_pixels,
        )

    @application.post("/api/v1/compare")
    def compare(
        request: Request,
        baseline: UploadFile = File(...),
        current: UploadFile = File(...),
        threshold: int = Form(12, ge=0, le=254),
    ) -> dict[str, Any]:
        with read_image(baseline) as before, read_image(current) as after:
            request.state.audit_image_size = f"{after.width}x{after.height}"
            return compare_images(before, after, threshold)

    @application.post("/api/v1/audit")
    def post_audit(
        request: Request,
        file: UploadFile = File(...),
        platform: str = Form("web"),
        rule: str = Form("none"),
        model_id: str | None = Form(None),
    ) -> dict[str, Any]:
        if platform not in ("web", "app"):
            raise AppError(422, "INVALID_PARAMETER", "platform 必须为 web 或 app。")
        if rule not in ("none", "left_group"):
            raise AppError(422, "INVALID_PARAMETER", "rule 必须为 none 或 left_group。")

        rgb = read_image(file)
        request.state.audit_image_size = f"{rgb.width}x{rgb.height}"
        request.state.model_id = manager.model_for_log(model_id)
        return manager.audit(rgb, platform=platform, rule=rule, model_id=model_id)

    @application.get("/api/v1/cases")
    def get_cases() -> JSONResponse:
        return JSONResponse(content={"cases": cases.list_cases()})

    @application.get("/api/v1/cases/{case_id}/reference")
    def get_case_reference(
        case_id: str,
        engine: str | None = Query(default=None),
        rule: str | None = Query(default=None),
        image_sha256: str | None = Query(default=None),
    ) -> dict[str, Any]:
        return cases.get_reference(
            case_id,
            engine=engine,
            rule=rule,
            image_sha256=image_sha256,
        )

    @application.get("/api/v1/cases/{case_id}/assets/{asset}")
    def get_case_asset(case_id: str, asset: str) -> FileResponse:
        path = cases.get_asset_path(case_id, asset)
        return FileResponse(path, media_type="image/png")

    @application.get("/")
    def index() -> FileResponse:
        return FileResponse(STATIC_DIR / "index.html", media_type="text/html; charset=utf-8")

    if STATIC_DIR.is_dir():
        application.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")

    return application


app = create_app()
