"""
FastAPI Backend Server for UI-Audit Interactive Workbench.

Run locally:
  python -m uvicorn backend.app:app --host 127.0.0.1 --port 8000 --reload
"""

from __future__ import annotations

import base64
import json
import os
import subprocess
from functools import lru_cache
from io import BytesIO
from pathlib import Path
from typing import Optional

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse
from PIL import Image
from pydantic import BaseModel

from backend.inference import UIAuditEngine

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = Path(os.getenv("UI_AUDIT_DATA_DIR", str(PROJECT_ROOT / "data" / "generated")))
METADATA_FILE = DATA_DIR / "metadata.json"
FRONTEND_INDEX = PROJECT_ROOT / "frontend" / "index.html"

app = FastAPI(title="UI-Audit Multimodal Visual Bug & Accessibility Inspector", version="0.1.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

engine = UIAuditEngine(
    mode=os.getenv("UI_AUDIT_MODE", "heuristic"),
    model_name=os.getenv("UI_AUDIT_MODEL", "Qwen/Qwen2.5-VL-3B-Instruct"),
    lora_path=os.getenv("UI_AUDIT_LORA_PATH") or None,
    metadata_path=METADATA_FILE,
)


@lru_cache(maxsize=1)
def _gpu_info() -> dict:
    """Fast GPU detection via nvidia-smi without importing torch on startup."""
    try:
        proc = subprocess.run(
            ["nvidia-smi", "--query-gpu=name,memory.total", "--format=csv,noheader,nounits"],
            capture_output=True,
            text=True,
            timeout=3,
            check=False,
        )
        if proc.returncode == 0 and proc.stdout.strip():
            first_line = proc.stdout.strip().splitlines()[0]
            name, mem_mb = [x.strip() for x in first_line.split(",", 1)]
            return {
                "cuda_available": True,
                "gpu_name": name,
                "vram_total_gb": round(float(mem_mb) / 1024.0, 1),
            }
    except Exception:
        pass
    return {"cuda_available": False, "gpu_name": "CPU", "vram_total_gb": 0.0}


@app.get("/", response_class=HTMLResponse)
def serve_frontend() -> HTMLResponse:
    if not FRONTEND_INDEX.exists():
        return HTMLResponse("<h1>UI-Audit frontend not found</h1>", status_code=404)
    return HTMLResponse(FRONTEND_INDEX.read_text(encoding="utf-8"))


@app.get("/api/health")
def health() -> dict:
    sample_count = 0
    if METADATA_FILE.exists():
        engine._load_metadata_index(METADATA_FILE)
        sample_count = len(engine._metadata_index)
    return {
        "status": "ok",
        "default_mode": engine.mode,
        "sample_count": sample_count,
        "gpu": _gpu_info(),
    }


@app.get("/api/samples")
def list_samples() -> dict:
    if not METADATA_FILE.exists():
        return {"samples": []}
    rows = json.loads(METADATA_FILE.read_text(encoding="utf-8"))
    engine._load_metadata_index(METADATA_FILE)
    items = []
    for r in rows[:24]:
        items.append(
            {
                "id": r["id"],
                "template": r["template"],
                "theme": r["theme"],
                "viewport": r["viewport"],
                "bug_count": len(r["ground_truth"]["bugs"]),
                "bug_types": [b["bug_type"] for b in r["ground_truth"]["bugs"]],
                "image_url": f"/api/samples/{r['id']}/image",
            }
        )
    return {"samples": items}


@app.get("/api/samples/{sample_id}/image")
def get_sample_image(sample_id: str) -> FileResponse:
    img_path = DATA_DIR / "images" / f"{sample_id}.png"
    if not img_path.exists():
        raise HTTPException(status_code=404, detail="Sample image not found")
    return FileResponse(img_path, media_type="image/png")


class AuditRequest(BaseModel):
    image_b64: Optional[str] = None
    sample_id: Optional[str] = None
    mode: str = "heuristic"
    model_name: Optional[str] = None
    lora_path: Optional[str] = None
    api_base: Optional[str] = None
    api_key: Optional[str] = None


@app.post("/api/audit")
def audit_screenshot(req: AuditRequest) -> dict:
    if req.image_b64:
        b64_data = req.image_b64.split(",", 1)[-1]
        try:
            raw = base64.b64decode(b64_data)
            image = Image.open(BytesIO(raw)).convert("RGB")
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"无效图片数据: {exc}") from exc
    elif req.sample_id:
        img_path = DATA_DIR / "images" / f"{req.sample_id}.png"
        if not img_path.exists():
            raise HTTPException(status_code=404, detail=f"样本 {req.sample_id} 不存在")
        image = Image.open(img_path).convert("RGB")
    else:
        raise HTTPException(status_code=400, detail="请上传截图文件或选择一个示例样本。")

    try:
        result = engine.audit_image(
            image_input=image,
            sample_id=req.sample_id if not req.image_b64 else None,
            override_mode=req.mode,
            override_model_name=req.model_name or None,
            override_lora_path=req.lora_path if req.lora_path is not None else None,
            override_api_base=req.api_base or None,
            override_api_key=req.api_key or None,
        )
        result["image_width"], result["image_height"] = image.size
        return result
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
