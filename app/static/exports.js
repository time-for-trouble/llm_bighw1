import { $, click, icon, reviewLabels, effective } from "./ui.js";

function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  $("out").close();
}
function json(data, name) {
  download(
    new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }),
    "ui-audit-" + name + ".json",
  );
}
function record(p) {
  return {
    name: p.name,
    case_id: p.caseId,
    baseline: p.baselineName,
    warnings: p.warnings,
    error: p.error || (!p.result ? "未巡检" : undefined),
    original: p.result,
    model: p.model?.name,
    model_id: p.model?.id,
    revision: p.model?.revision,
    adapter_sha256: p.model?.adapter_sha256,
    adapter_epoch: p.model?.adapter_epoch,
    raw_text: p.rawText,
    rule: p.rule,
    reviews: p.defects.map((d, i) => ({
      index: i + 1,
      type: d.type,
      original_bbox: d.bbox,
      corrected_bbox: d.correction || null,
      decision: d.decision || "pending",
      label: reviewLabels(p)[d.decision] || "未复核",
    })),
  };
}
async function png(p) {
  const canvas = document.createElement("canvas");
  canvas.width = p.width;
  canvas.height = p.height;
  const ctx = canvas.getContext("2d");
  const img = new Image();
  img.src = p.url;
  await img.decode();
  ctx.drawImage(img, 0, 0);
  function badge(label, x, y, color) {
    ctx.font = "bold 14px sans-serif";
    const w = Math.min(p.width, Math.ceil(ctx.measureText(label).width) + 12);
    x = Math.min(x, p.width - w);
    y = Math.max(0, Math.min(y, p.height - 23));
    ctx.fillStyle = color;
    ctx.fillRect(x, y, w, 23);
    ctx.fillStyle = "white";
    ctx.fillText(label, x + 6, y + 16, Math.max(1, w - 12));
  }
  p.defects.forEach((d, i) => {
    const [x, y, r, b] = effective(d);
    const color = { reject: "#54576b", offset: "#9b4700", adjusted: "#00715b" }[d.decision] || "#3548cd";
    ctx.strokeStyle = "white";
    ctx.lineWidth = 5;
    ctx.strokeRect(x, y, r - x, b - y);
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.5;
    ctx.strokeRect(x, y, r - x, b - y);
    badge(i + 1 + " " + (reviewLabels(p)[d.decision] || ""), x, y >= 25 ? y - 25 : b + 2, color);
  });
  if (p.result.engine === "mock") badge("MOCK · 模拟数据", 0, p.height - 23, "#8c4300");
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("无法生成标注图。");
  download(blob, "ui-audit-" + p.result.engine + "-annotated.png");
}
export function setupExport(s, current) {
  click("outBtn", () => {
    const pages = s.pages;
    const all = pages.flatMap((p) => p.defects);
    const done = all.filter((d) => d.decision).length;
    $("totalLabel").textContent =
      "已返回 " +
      pages.filter((p) => p.result || p.rawText).length +
      " / " +
      pages.length +
      " 页，已复核 " +
      done +
      " / " +
      all.length +
      " 处。当前页为「" +
      current().name +
      "」。";
    $("counts").innerHTML =
      Object.entries(reviewLabels(current()))
        .map(
          ([k, v]) =>
            "<span>" +
            icon({ approve: "tick", reject: "x", offset: "offset", adjusted: "fit" }[k]) +
            v +
            " " +
            all.filter((d) => d.decision === k).length +
            "</span>",
        )
        .join("") +
      "<span>未复核 " +
      (all.length - done) +
      "</span>";
    $("exportJsonBtn").disabled = $("exportPngBtn").disabled = !current().result;
    $("out").showModal();
  });
  click("reviewJson", () =>
    json({ version: "review-v1", task: s.type, pages: s.pages.map(record) }, "reviews"),
  );
  click("exportJsonBtn", () => json(current().result, "result"));
  click("exportPngBtn", () =>
    png(current()).catch(() => ($("totalLabel").textContent = "导出失败，请重试或下载 JSON。")),
  );
}
