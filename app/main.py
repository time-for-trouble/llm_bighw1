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
    error_payload,
    http_exception_handler,
    unhandled_error_handler,
    validation_error_handler,
)
from app.image_utils import load_and_normalize_image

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
    server = None
    if cfg.model_provider == "ssh" and cfg.engine_mode != "mock":
        from app.ssh_qwen import ServerQwen

        server = ServerQwen(cfg)
    manager = EngineManager(cfg, engine_override=engine_override) if server is None else None
    cases = CaseRegistry(cfg.cases_dir, replay_dir=cfg.replay_dir)

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        if manager is not None:
            manager.startup()
        yield

    application = FastAPI(title="UI-Audit", version=cfg.version, lifespan=lifespan)
    if not cfg.inference_only:
        from app.stress import router as stress_router

        application.include_router(stress_router)
    application.state.config = cfg
    application.state.engine_manager = server if server is not None else manager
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
        if server is not None:
            return {**server.health(), "gallery_reference": bool(cases.list_cases())}
        provider = {"model.runtime": "openrouter", "model.local_runtime": "local", "model.mlx_runtime": "local"}.get(
            cfg.model_module, cfg.model_provider
        )
        health = {**manager.health_snapshot(), "provider": "mock" if cfg.engine_mode == "mock" else provider}
        if health["provider"] == "openrouter" and cfg.model_module == "model.runtime" and cases.list_cases():
            health["gallery_guidance"] = True
        return health

    def read_upload(file: UploadFile) -> bytes:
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

        return b"".join(chunks)

    def read_image(file: UploadFile) -> Image.Image:
        return load_and_normalize_image(
            read_upload(file),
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
        workbench: bool = Form(False),
    ) -> dict[str, Any]:
        if platform not in ("web", "app"):
            raise AppError(422, "INVALID_PARAMETER", "platform 必须为 web 或 app。")
        if rule not in ("none", "left_group"):
            raise AppError(422, "INVALID_PARAMETER", "rule 必须为 none 或 left_group。")

        if server is not None:
            request.state.model_id = server.resolve_model(model_id)
            return server.audit(read_upload(file), platform=platform, rule=rule, model_id=model_id, workbench=workbench)
        rgb = read_image(file)
        request.state.audit_image_size = f"{rgb.width}x{rgb.height}"
        request.state.model_id = manager.model_for_log(model_id)
        return manager.audit(rgb, platform=platform, rule=rule, model_id=model_id, workbench=workbench)

    @application.get("/api/v1/cases")
    def get_cases() -> JSONResponse:
        return JSONResponse(content={"cases": cases.list_cases()})

    @application.post("/api/v1/cases/{case_id}/audit")
    def guided_audit(request: Request, case_id: str, model_id: str = Form(...),
                     workbench: bool = Form(False)) -> JSONResponse:
        image, guide = cases.guided_case(case_id)
        if server is not None:
            # Keep reference measurements on the Mac. Both models see the same unlabelled input.
            request.state.model_id = server.resolve_model(model_id)
            result = server.audit(image, platform="web", rule=guide["rule"], model_id=model_id, workbench=workbench)
            envelope = result if "prediction" in result else {"prediction": result}
            prediction = envelope["prediction"]
            if (prediction["width"], prediction["height"]) != (guide["width"], guide["height"]):
                raise AppError(409, "INVALID_CASE_EVIDENCE", "案例实测尺寸与截图不符。")
            return JSONResponse({**envelope, "guide": {**guide, "reference_only": True}})
        rgb = load_and_normalize_image(image, max_upload_bytes=cfg.max_upload_bytes, max_pixels=cfg.max_pixels)
        if rgb.size != (guide["width"], guide["height"]):
            raise AppError(409, "INVALID_CASE_EVIDENCE", "案例实测尺寸与截图不符。")
        request.state.audit_image_size = f"{rgb.width}x{rgb.height}"
        request.state.model_id = manager.model_for_log(model_id)
        normal = cases.get_asset_path(case_id, "normal").read_bytes()
        with load_and_normalize_image(normal, max_upload_bytes=cfg.max_upload_bytes, max_pixels=cfg.max_pixels) as base:
            diff = compare_images(base, rgb, threshold=0)
        if diff["changed_pixels"] != guide["changed_pixels"]:
            raise AppError(409, "INVALID_CASE_EVIDENCE", "案例正常图与实测记录不符。")
        # Pixel differences locate search areas, not the target element boundaries.
        # Ignore small antialiasing artifacts. Never send the measured DOM boxes.
        regions = [d["bbox"] for d in diff["result"]["defects"] if d["changed_pixels"] >= 64]
        guide["search_regions"] = regions
        try:
            prediction = manager.audit(rgb, platform="web", rule=guide["rule"], model_id=model_id,
                                       targets=tuple(guide["targets"]), regions=regions)
        except AppError as exc:
            if exc.status_code not in (502, 503, 504):
                raise
            # Keep the failure and its HTTP status visible, with no synthetic prediction.
            return JSONResponse({**error_payload(exc.code, exc.message), "guide": guide}, status_code=exc.status_code)
        return JSONResponse({"prediction": prediction, "guide": guide})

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
