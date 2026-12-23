import { $, all, click, hide, active, icon, escape, position, types, effective } from "./ui.js";

const wide = matchMedia("(min-width:850px)");
const v = $("stageViewport"),
  peer = $("secondView"),
  art = $("imageStage");

export function createCanvas(s, current, selected, choose) {
  function paired() {
    const p = current();
    return (
      p &&
      s.mode === "F" &&
      wide.matches &&
      p.other &&
      !s.ref &&
      (s.pair ?? (p.width < p.height || !!p.baseline))
    );
  }
  function resize() {
    const p = current(),
      d = selected();
    if (!p || s.mode === "G") return;
    const duo = !!paired();
    $("canvases").classList.toggle("duo", duo);
    $("canvases").classList.toggle("portrait", p.height > p.width);
    active($("original"), !s.ref && !duo);
    active($("fixed"), s.ref);
    active($("pair"), duo);
    const fit = Math.max(0.001, Math.min((v.clientWidth - 30) / p.width, (v.clientHeight - 14) / p.height));
    const k = s.zoom ?? fit;
    art.style.width = p.width * k + "px";
    art.style.height = p.height * k + "px";
    const [x, y, r, b] = d ? effective(d) : [0, 0, p.width, p.height];
    v.scrollLeft = ((x + r) * k) / 2 + 15 - v.clientWidth / 2;
    v.scrollTop = ((y + b) * k) / 2 + 7 - v.clientHeight / 2;
    if (duo) {
      $("second").style.width = art.style.width;
      $("second").style.height = art.style.height;
      peer.scrollLeft = v.scrollLeft;
      peer.scrollTop = v.scrollTop;
    }
    $("zoomReadout").textContent = Math.round(k * 100) + "%";
    $("zoomOutBtn").disabled = k <= 0.1;
    $("zoomInBtn").disabled = k >= 6;
    // Keep the number outside small targets, using the available canvas margin.
    const margin = Math.max(15, (v.clientWidth - p.width * k) / 2);
    all("#bboxOverlay .mark").forEach((e, i) => {
      const [x, y] = effective(p.defects[i]);
      e.classList.toggle("inside", x * k + margin < 32);
      e.classList.toggle("below", y * k < 32);
    });
    const crop = $("near");
    if (!crop || !crop.clientWidth || !d) return;
    // Crop the original in image coordinates. Never resample the preview DOM.
    const w = crop.clientWidth,
      h = crop.clientHeight;
    const scale = Math.max(w / p.width, h / p.height, Math.min((w - 32) / (r - x), (h - 28) / (b - y), 1.85));
    const dx = Math.max(w - p.width * scale, Math.min(0, (w - (x + r) * scale) / 2));
    const dy = Math.max(h - p.height * scale, Math.min(0, (h - (y + b) * scale) / 2));
    crop.querySelector("img").style.cssText =
      "width:" + p.width * scale + "px;left:" + dx + "px;top:" + dy + "px";
    crop.querySelector("i").style.cssText =
      "left:" +
      (dx + x * scale) +
      "px;top:" +
      (dy + y * scale) +
      "px;width:" +
      (r - x) * scale +
      "px;height:" +
      (b - y) * scale +
      "px";
  }
  function update() {
    const p = current();
    const stress = p.result?.engine === "dom" && p.other;
    const before = stress ? "同宽原版" : p.baseline ? "基准图" : "修复参考";
    $("captionMark").textContent = $("original").textContent = stress ? "测试版" : p.baseline ? "新版图" : "原图";
    $("counterTitle").textContent = $("fixed").textContent = before;
    hide("pair", !p.other);
    hide("fixed", !p.other);
    document.querySelector(".titlebar .pill").hidden = !p.other;
    const img = $("previewImg");
    const src = s.ref ? p.other : p.url;
    if (img.getAttribute("src") !== src) img.src = src;
    img.alt = p.name + " · " + (s.ref ? before : $("original").textContent);
    if (p.other && !s.ref && s.mode === "F") {
      if ($("second").firstChild?.getAttribute("src") !== p.other) {
        const copy = new Image();
        copy.alt = p.name + " · " + before;
        copy.src = p.other;
        $("second").replaceChildren(copy);
      }
    } else $("second").replaceChildren();
    $("bboxOverlay").innerHTML = p.defects
      .map(
        (d, i) =>
          '<button class="mark bbox-rect" data-state="' +
          (d.decision || "pending") +
          '" aria-label="第 ' +
          (i + 1) +
          " 处 " +
          escape(types[d.type] || d.type) +
          '" aria-pressed="' +
          (i === s.issue) +
          '" style="' +
          position(p, effective(d)) +
          '"><span>' +
          (i + 1) +
          "</span></button>",
      )
      .join("");
    all("#bboxOverlay .mark").forEach((e, i) => (e.onclick = () => choose(i)));
    if (s.rawView && p.guide && p.result) {
      for (const { bbox } of p.guide.measurements) {
        const target = document.createElement("i");
        target.className = "measured-outline";
        target.style.cssText = position(p, bbox);
        target.setAttribute("aria-hidden", "true");
        $("bboxOverlay").append(target);
      }
    }
    updateMarks();
    resize();
  }
  function updateMarks() {
    const shown = s.marked && !s.ref;
    hide("bboxOverlay", !shown);
    const btn = $("toggleOverlayBtn");
    btn.disabled = s.ref;
    active(btn, shown);
    btn.title = shown ? "隐藏标注" : "显示标注";
    btn.innerHTML = icon(shown ? "eye" : "hide");
  }
  for (const [a, b] of [
    [v, peer],
    [peer, v],
  ]) {
    a.addEventListener("scroll", () => {
      if (!paired()) return;
      if (a.scrollTop !== b.scrollTop) b.scrollTop = a.scrollTop;
      if (a.scrollLeft !== b.scrollLeft) b.scrollLeft = a.scrollLeft;
    });
  }
  click("toggleOverlayBtn", () => {
    s.marked = !s.marked;
    updateMarks();
  });
  click("resetViewBtn", () => {
    s.zoom = null;
    resize();
  });
  click("zoomReadout", () => {
    s.zoom = 1;
    resize();
  });
  for (const [id, k] of [
    ["zoomInBtn", 1.25],
    ["zoomOutBtn", 0.8],
  ])
    click(id, () => {
      s.zoom = Math.max(0.1, Math.min(6, (art.getBoundingClientRect().width / current().width) * k));
      resize();
    });
  new ResizeObserver(resize).observe(v);
  window.addEventListener("resize", resize);
  return { update, resize };
}

export function setupCorrection(current, selected, decide) {
  let start = null;
  const coords = ["x1", "y1", "x2", "y2"].map($);
  const area = $("drawArea");
  function show(box) {
    coords.forEach((el, i) => (el.value = box[i]));
    update();
  }
  function update() {
    const box = coords.map((el) => el.valueAsNumber);
    const valid = coords.every((e) => e.validity.valid) && box[0] < box[2] && box[1] < box[3];
    $("invalidBox").textContent = valid ? "" : "请检查坐标，右下角必须位于左上角的右下方。";
    hide("drawBox", !valid);
    if (valid) $("drawBox").style.cssText = position(current(), box);
    return valid ? box : null;
  }
  coords.forEach((e) => (e.oninput = update));
  click("resetBox", () => show(selected().bbox));
  function point(e) {
    const r = area.getBoundingClientRect(),
      p = current();
    const clamp = (v, limit) => Math.max(0, Math.min(limit, Math.round(v * limit)));
    return [clamp((e.clientX - r.left) / r.width, p.width), clamp((e.clientY - r.top) / r.height, p.height)];
  }
  area.onpointerdown = (e) => {
    if (e.button !== 0 || !e.isPrimary) return;
    area.setPointerCapture(e.pointerId);
    start = point(e);
  };
  area.onpointermove = (e) => {
    if (!start || !e.isPrimary) return;
    const [x, y] = point(e),
      [a, b] = start;
    show([Math.min(x, a), Math.min(y, b), Math.max(x, a), Math.max(y, b)]);
  };
  area.onlostpointercapture = () => (start = null);
  $("correct").onclose = () => {
    start = null;
  };
  $("correctForm").onsubmit = (e) => {
    e.preventDefault();
    const box = update();
    if (!box) return;
    $("correct").close();
    decide("adjusted", box);
  };
  return () => {
    const p = current();
    coords.forEach((el, i) => (el.max = i % 2 ? p.height : p.width));
    $("drawImg").src = p.url;
    show(effective(selected()));
    $("correct").showModal();
  };
}
