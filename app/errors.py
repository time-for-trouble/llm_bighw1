"""Structured HTTP error definitions matching Contract v1 error schema."""

from __future__ import annotations

from fastapi import Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException


class AppError(Exception):
    """Domain error mapped deterministically to a Contract v1 JSON error response."""

    def __init__(self, status_code: int, code: str, message: str) -> None:
        self.status_code = status_code
        self.code = code
        self.message = message
        super().__init__(message)


def error_payload(code: str, message: str) -> dict[str, dict[str, str]]:
    """Build Contract v1 error envelope."""
    return {"error": {"code": code, "message": message}}


async def app_error_handler(_request: Request, exc: AppError) -> JSONResponse:
    """Serialize AppError cleanly without paths or stack traces."""
    return JSONResponse(
        status_code=exc.status_code,
        content=error_payload(exc.code, exc.message),
    )


async def validation_error_handler(_request: Request, _exc: RequestValidationError) -> JSONResponse:
    """Map FastAPI request/form validation errors to 422 INVALID_PARAMETER."""
    return JSONResponse(
        status_code=422,
        content=error_payload("INVALID_PARAMETER", "请求参数或上传文件无效，请检查后重试。"),
    )


async def http_exception_handler(_request: Request, exc: StarletteHTTPException) -> JSONResponse:
    """Map generic HTTP exceptions cleanly without leaking internal paths."""
    code = "NOT_FOUND" if exc.status_code == 404 else "HTTP_ERROR"
    message = "请求的资源不存在。" if exc.status_code == 404 else "请求处理失败。"
    return JSONResponse(
        status_code=exc.status_code,
        content=error_payload(code, message),
    )


async def unhandled_error_handler(_request: Request, _exc: Exception) -> JSONResponse:
    """Catch-all handler ensuring tracebacks and filesystem paths are never exposed."""
    return JSONResponse(
        status_code=500,
        content=error_payload("INTERNAL_ERROR", "服务处理请求时发生内部异常。"),
    )
