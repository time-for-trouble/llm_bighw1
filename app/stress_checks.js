// Runs in the offline page. Return only geometry and diagnostics, never page text.
(scale) => {
  const width = innerWidth, height = innerHeight;
  const nodes = document.body.getElementsByTagName("*");
  const elements = [document.body, ...Array.prototype.slice.call(nodes, 0, 2500)];
  const defects = [], lines = [], seen = new Set();
  let limited = nodes.length > 2500, blank = true;
  const freeze = document.createElement("style");
  freeze.textContent = "*, *::before, *::after {animation: none !important; transition: none !important}";
  document.head.appendChild(freeze);
  if (scale !== 1) {
    // Compute sizes before writing them, so em/rem inheritance is not scaled twice.
    const sizes = elements.map(el => parseFloat(getComputedStyle(el).fontSize));
    elements.forEach((el, i) => el.style.setProperty("font-size", sizes[i] * scale + "px", "important"));
  }
  const crop = (a, b) => ({
    left: Math.max(a.left, b.left), right: Math.min(a.right, b.right),
    top: Math.max(a.top, b.top), bottom: Math.min(a.bottom, b.bottom),
  });
  const visible = r => r.right > r.left && r.bottom > r.top;
  const screen = {left: 0, top: 0, right: width, bottom: height};
  const add = (type, r, explanation, repair_advice, css_hint) => {
    if (defects.length >= 30) { limited = true; return; }
    r = crop(screen, r);
    if (!visible(r)) return;
    const bbox = [Math.floor(r.left), Math.floor(r.top), Math.ceil(r.right), Math.ceil(r.bottom)];
    const key = type + bbox.join(",");
    if (seen.has(key)) return;
    seen.add(key);
    defects.push({type, bbox, explanation, repair_advice, css_hint});
  };

  function luminance(color) {
    const match = color.match(/^rgb\((\d+), (\d+), (\d+)\)$/);
    if (!match) return null;
    const [r, g, b] = match.slice(1).map(channel => {
      const v = Number(channel) / 255;
      return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
    });
    return .2126 * r + .7152 * g + .0722 * b;
  }

  let overflowReported = false;
  const pageOverflow = document.documentElement.scrollWidth - width;
  for (const el of elements) {
    const rect = el.getBoundingClientRect();
    if (!visible(crop(rect, screen))) continue;
    const s = getComputedStyle(el);
    if (s.visibility !== "visible" || s.opacity === "0") continue;
    let bg = null, simple = true, mask = screen, hidden = false;
    for (let p = el, depth = 0; p; p = p.parentElement) {
      if (++depth > 32) { limited = true; hidden = true; break; }
      const ps = getComputedStyle(p);
      if (ps.opacity === "0" || p.getAttribute("aria-hidden") === "true") { hidden = true; break; }
      if (ps.opacity !== "1" || ps.filter !== "none" || ps.mixBlendMode !== "normal") simple = false;
      if (bg === null) {
        if (ps.backgroundImage !== "none") simple = false;
        if (ps.backgroundColor !== "rgba(0, 0, 0, 0)") {
          bg = luminance(ps.backgroundColor);
          if (bg === null) simple = false;
        }
      }
      if (p !== el && (ps.overflowX !== "visible" || ps.overflowY !== "visible")) {
        mask = crop(mask, p.getBoundingClientRect());
      }
    }
    const box = crop(mask, rect);
    if (hidden || !visible(box)) continue;
    if (!overflowReported && pageOverflow > 1 && rect.right > width + 1) {
      overflowReported = true;
      add("horizontal_overflow", box, "页面横向超出视口 " + Math.round(pageOverflow) + " px，部分内容需要横向滚动。",
        "检查固定宽度和最小宽度，确保容器能随视口收缩。", "max-width: 100%; min-width: 0;");
    }

    if (el instanceof HTMLImageElement && el.naturalWidth && el.naturalHeight) {
      blank = false;
      const w = el.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight);
      const h = el.clientHeight - parseFloat(s.paddingTop) - parseFloat(s.paddingBottom);
      const factor = (w / h) / (el.naturalWidth / el.naturalHeight);
      if (w >= 24 && h >= 24 && s.objectFit === "fill" && Math.max(factor, 1 / factor) > 1.15) {
        add("image_distortion", box, "图片绘制区域与原图的宽高比偏差超过 15%，可能发生拉伸。",
          "保留原图比例并确认裁剪范围。", "object-fit: contain;");
      }
    }

    const texts = Array.from(el.childNodes).filter(n => n.nodeType === Node.TEXT_NODE && n.data.trim());
    if (!texts.length) continue;
    blank = false;
    const clips = axis => ["hidden", "clip"].includes(axis);
    const excessX = el.scrollWidth - el.clientWidth;
    const excessY = el.scrollHeight - el.clientHeight;
    const clippedX = clips(s.overflowX) && excessX > 1 && s.textOverflow !== "ellipsis";
    const clippedY = clips(s.overflowY) && excessY > 1 && s.webkitLineClamp === "none";
    if (clippedX || clippedY) {
      const direction = clippedX ? "水平方向 " + excessX : "垂直方向 " + excessY;
      add("text_clipping", box, "文字超出容器，" + direction + " px 的内容被裁切。",
        "允许文字换行，并根据内容调整容器尺寸。", "white-space: normal; height: auto; overflow-wrap: anywhere;");
    }

    const fg = luminance(s.color);
    const size = parseFloat(s.fontSize);
    if (simple && fg !== null && !el.matches(":disabled") && s.textShadow === "none") {
      const background = bg ?? 1;
      const contrast = (Math.max(fg, background) + .05) / (Math.min(fg, background) + .05);
      const target = size >= 24 || (size >= 14 * 4 / 3 && parseInt(s.fontWeight) >= 700) ? 3 : 4.5;
      if (contrast < target) {
        add("low_contrast", box, "纯色文字与背景的计算对比度约为 " + contrast.toFixed(2) +
          "∶1，低于当前字号的 " + target + "∶1 阈值。",
          "增加文字与底色的明暗差异，再检查实际可读性。", null);
      }
    }

    for (const text of texts) {
      if (lines.length >= 350) { limited = true; break; }
      const range = document.createRange();
      range.selectNodeContents(text);
      for (const r of range.getClientRects()) {
        if (lines.length >= 350) { limited = true; break; }
        const line = crop(r, clips(s.overflowX) || clips(s.overflowY) ? box : mask);
        if (visible(line)) lines.push({el, line});
      }
    }
  }
  lines.sort((a, b) => a.line.top - b.line.top);
  for (let i = 0; i < lines.length; i++) {
    const a = lines[i];
    for (let j = i + 1; j < lines.length && lines[j].line.top < a.line.bottom; j++) {
      const b = lines[j];
      if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
      const overlap = crop(a.line, b.line);
      const smaller = Math.min(a.line.bottom - a.line.top, b.line.bottom - b.line.top);
      if (overlap.right - overlap.left >= 8 && overlap.bottom - overlap.top >= Math.max(4, smaller * .35)) {
        add("text_overlap", overlap, "两处可见文字的行框交叠，可能影响阅读。",
          "检查行高、负边距或绝对定位，为相邻文字留出间距。", null);
      }
    }
  }
  return {defects, limited, blank};
}
