// Model, DOM and screenshot-diff evidence stay separate.
import { scenarioName } from "./ui.js?v=stress";

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const MAX_PIXELS = 12_000_000;
const ALLOWED_MIME = new Set(["image/png", "image/jpeg"]);

export async function normalizeImageBlob(rawBlob) {
  if (!rawBlob || rawBlob.size === 0) {
    throw new Error("图片文件为空。");
  }
  if (rawBlob.size > MAX_UPLOAD_BYTES) {
    throw new Error("图片体积超过 10 MiB 上限。");
  }
  if (rawBlob.type && !ALLOWED_MIME.has(rawBlob.type) && rawBlob.type !== "application/octet-stream") {
    throw new Error("仅支持静态 PNG 或 JPEG 截图。");
  }

  let bitmap = null;
  let width = 0;
  let height = 0;

  if (typeof createImageBitmap === "function") {
    try {
      bitmap = await createImageBitmap(rawBlob, { imageOrientation: "from-image" });
      width = bitmap.width;
      height = bitmap.height;
    } catch (_) {
      bitmap = null;
    }
  }

  let fallbackImg = null;
  if (!bitmap) {
    const tempUrl = URL.createObjectURL(rawBlob);
    try {
      fallbackImg = await new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error("无法解码图片，请确认是有效的静态 PNG 或 JPEG。"));
        img.src = tempUrl;
      });
      width = fallbackImg.naturalWidth;
      height = fallbackImg.naturalHeight;
    } finally {
      URL.revokeObjectURL(tempUrl);
    }
  }

  try {
    if (width <= 0 || height <= 0) {
      throw new Error("图片尺寸无效。");
    }
    if (width * height > MAX_PIXELS) {
      throw new Error("图片像素总量超过 1,200 万像素上限。");
    }

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(bitmap || fallbackImg, 0, 0, width, height);

    const pngBlob = await new Promise((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error("无法生成标准 PNG 图像。"));
      }, "image/png");
    });

    if (pngBlob.size > MAX_UPLOAD_BYTES) {
      throw new Error("规范化后的 PNG 超过 10 MiB 上限。");
    }

    return { blob: pngBlob, width, height };
  } finally {
    if (bitmap && typeof bitmap.close === "function") {
      bitmap.close();
    }
  }
}

export async function request(path, options = {}) {
  const response = await fetch("/api/v1/" + path, options);
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    const error = new Error(data?.error?.message || "服务暂时不可用，请稍后重试。");
    error.code = data?.error?.code;
    error.status = response.status;
    error.guide = data?.guide;
    throw error;
  }
  return data;
}
export async function loadPage(source, signal) {
  const isFile = source instanceof File;
  let input = source;
  if (!isFile) {
    const response = await fetch(source.image_url, { signal });
    if (!response.ok) throw new Error("案例截图无法加载，请重新选择。");
    input = await response.blob();
  }
  signal.throwIfAborted();
  const normalized = await normalizeImageBlob(input);
  signal.throwIfAborted();
  const name = isFile ? input.name : source.title.split("（")[0];
  return { ...normalized, name, caseId: source.id, rule: source.rule || "none", defects: [] };
}
function attach(p, result, guide = null) {
  if ([result, guide].some((v) => v && (v.width !== p.width || v.height !== p.height)))
    throw new Error("返回尺寸与原图不符，已停止标框。");
  if (result && !Array.isArray(result.result?.defects)) throw new Error("结果格式异常，请重试。");
  if (guide && (guide.id !== p.caseId || guide.rule !== p.rule || !Array.isArray(guide.measurements)))
    throw new Error("案例实测信息与当前页面不符。");
  const predictions = result?.result.defects || [];
  for (const { bbox } of [...predictions, ...(guide?.measurements || [])]) {
    if (
      !Array.isArray(bbox) ||
      bbox.length !== 4 ||
      !bbox.every(Number.isFinite) ||
      bbox[0] < 0 ||
      bbox[1] < 0 ||
      bbox[2] > p.width ||
      bbox[3] > p.height ||
      bbox[0] >= bbox[2] ||
      bbox[1] >= bbox[3]
    )
      throw new Error("标框坐标超出原图范围。");
  }
  p.result = result;
  // Editable review state never mutates the engine response.
  p.defects = predictions.map((d) => ({ ...d }));
  if (guide) {
    p.guide = guide;
    p.modelDefects = p.defects;
    // A retry must not discard reviews made while the model was unavailable.
    p.measuredDefects ??= guide.measurements.map((d) => ({ ...d }));
    p.defects = p.measuredDefects;
  }
  p.error = null;
}
function pauseForSlot(signal) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", cancel);
      resolve();
    }, 1000);
    function cancel() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener("abort", cancel, { once: true });
  });
}

async function submitAudit(path, data, signal, onWaiting) {
  // Only ENGINE_BUSY guarantees that this image never entered inference.
  const deadline = performance.now() + 120_000;
  while (true) {
    signal.throwIfAborted();
    try {
      return await request(path, { method: "POST", body: data, signal });
    } catch (error) {
      if (error.status !== 429 || error.code !== "ENGINE_BUSY") throw error;
      onWaiting(true);
      do {
        await pauseForSlot(signal);
        if (performance.now() >= deadline) throw error;
      } while ((await request("health", { signal, cache: "no-store" })).busy);
      signal.throwIfAborted();
      onWaiting(false);
    }
  }
}

export async function audit(p, signal, model, onWaiting) {
  p.model = model;
  const data = new FormData();
  const guided = p.guided && p.caseId && model?.provider === "openrouter";
  const path = guided ? "cases/" + encodeURIComponent(p.caseId) + "/audit" : "audit";
  if (!guided) {
    data.set("file", p.blob, "screenshot.png");
    data.set("platform", "web");
    data.set("rule", p.rule);
  }
  if (model) data.set("model_id", model.id);
  if (model?.provider === "local") data.set("workbench", "true");
  let response;
  try {
    response = await submitAudit(path, data, signal, onWaiting);
  } catch (error) {
    signal.throwIfAborted();
    if (guided && error.guide) attach(p, null, error.guide);
    throw error;
  }
  signal.throwIfAborted();
  if (guided && !response.guide) throw new Error("案例实测信息缺失。");
  const recovery = model?.provider === "local" ? response.recovery : undefined;
  const result = guided || recovery ? response.prediction : response;
  if (model && result.engine !== model.engine)
    throw new Error("返回的引擎与所选模型不符，请刷新工作台后重试。");
  attach(p, result, guided ? response.guide : null);
  p.recovery = recovery;
}
export async function compare(baseline, current, threshold, signal) {
  const old = await normalizeImageBlob(baseline);
  const p = await loadPage(current, signal);
  if (old.width !== p.width || old.height !== p.height)
    throw new Error("基准图与新版图的尺寸不同，请重新选择。");
  const data = new FormData();
  data.set("baseline", old.blob, "before.png");
  data.set("current", p.blob, "after.png");
  data.set("threshold", threshold);
  const result = await request("compare", { method: "POST", body: data, signal });
  attach(p, result);
  p.baseline = old.blob;
  p.baselineName = baseline.name;
  return p;
}
export async function stress(settings, signal) {
  const data = await request("stress", {
    method: "POST",
    body: JSON.stringify(settings),
    headers: { "Content-Type": "application/json" },
    signal,
  });
  if (!data.pages?.length) throw new Error("未获取网页截图，请检查页面地址。");
  return Promise.all(
    data.pages.map(async ({ image, defects, ...report }) => {
      const { width, height } = report;
      if (!image.startsWith("data:image/png;base64,")) throw new Error("网页截图格式错误。");
      const blob = await (await fetch(image, { signal })).blob();
      const p = {
        name: width + " px · " + scenarioName(report),
        width,
        height,
        blob,
        warnings: data.warnings || [],
      };
      attach(p, { ...report, engine: "dom", source: data.source, result: { defects } });
      return p;
    }),
  );
}
export async function reference(p) {
  if (!p.reference) {
    const args = new URLSearchParams({ engine: p.result.engine, rule: p.rule });
    p.reference = await request("cases/" + encodeURIComponent(p.caseId) + "/reference?" + args);
  }
  return p.reference;
}
