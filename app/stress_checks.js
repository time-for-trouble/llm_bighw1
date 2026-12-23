// Runs in the offline page. Return only geometry and diagnostics, never page text.
({scale, scenario, images: baselineImages}) => {
  const width = innerWidth, height = innerHeight;
  const nodes = document.body.getElementsByTagName("*");
  const elements = [document.body, ...Array.prototype.slice.call(nodes, 0, 2500)];
  const defects = [], lines = [], seen = new Set();
  const images = {}, indices = new Map(elements.map((el, i) => [el, i]));
  let changed = 0, failed = 0, nodeId = 0;
  let limited = nodes.length > 2500, blank = true;
  const freeze = document.createElement("style");
  freeze.textContent = "*, *::before, *::after {animation: none !important; transition: none !important}";
  document.head.appendChild(freeze);
  if (scenario === "spacing") {
    freeze.textContent += "body,body * {line-height:1.5!important;letter-spacing:.12em!important;word-spacing:.16em!important} p {margin-bottom:2em!important}";
  }
  if (scenario === "german") {
    // Common labels receive real German wording. For unknown short UI strings
    // use predictable pseudo-localization. No page text leaves the browser.
    const labels = new Map(Object.entries({
      overview: "Gesamtübersicht", home: "Startseite", news: "Nachrichtenübersicht",
      tickets: "Eintrittskartenreservierung", survey: "Besucherzufriedenheitsumfrage",
      template: "Gestaltungsvorlage", report: "Auswertungsbericht", "home page": "Startseite",
      "read more...": "Vollständigen Artikel weiterlesen", "show annotations": "Erläuterungen anzeigen",
      show: "Einblenden", annotations: "Erläuterungen", "click here": "Hier weiterlesen",
      "quickmenu ---->": "Schnellauswahl →", broadcasting: "Rundfunkdienstleistungen",
      education: "Bildungseinrichtungen", electricity: "Elektrizitätsversorgung",
      "fire service": "Feuerwehrdienst", "gas service": "Gasversorgung",
      "health care": "Gesundheitsversorgung", "police service": "Polizeidienst",
      "public libraries": "Öffentliche Bibliotheken", "social services": "Sozialdienstleistungen",
      "social housing": "Sozialwohnungsbau", telecommunications: "Telekommunikationsdienste",
      "town planning": "Stadtentwicklungsplanung", transportation: "Verkehrsverbindungen",
      "waste management": "Abfallentsorgung", "water services": "Wasserversorgung",
      "heat wave linked to temperatures": "Hitzewelle im Zusammenhang mit Temperaturveränderungen",
      "man gets nine months in violin case": "Neunmonatige Freiheitsstrafe im Geigenkastenfall",
      "lack of brains hinders research": "Gehirnmangel beeinträchtigt Forschungsarbeiten",
      "welcome to citylights": "Herzlich willkommen bei CityLights",
      "before and after demonstration": "Demonstration des Vorher-Nachher-Vergleichs",
      "inaccessible home page": "Nicht barrierefreie Startseite",
      "add to basket": "Zum Einkaufswagen hinzufügen", "add to cart": "Zum Einkaufswagen hinzufügen",
      "确认订单并立即支付": "Bestellung bestätigen und sofort bezahlen",
      "确认你的行程": "Reisebuchung bestätigen", "费用明细": "Kostenaufstellung",
      "提交": "Bestätigung absenden", "立即支付": "Zahlung jetzt abschließen",
      "登录": "Am Benutzerkonto anmelden", "搜索": "Suchanfrage starten",
      search: "Suchanfrage starten", login: "Am Benutzerkonto anmelden", submit: "Bestätigung absenden",
    }));
    const expand = (text) => {
      const word = text.trim();
      if (!word || word.length > 90 || !/\p{L}/u.test(word)) return text;
      const localized = labels.get(word.toLowerCase()) || word + " · Benutzerkontoeinstellungen";
      changed++;
      return text.replace(word, () => localized);
    };
    for (const el of elements) {
      if (el.closest("script, style, noscript, pre, code, textarea, [translate=no], [aria-hidden=true], [hidden], .hidden")) continue;
      if (el.matches('input[type="button"],input[type="submit"]')) el.value = expand(el.value);
      if (el.matches("input[placeholder]")) el.placeholder = expand(el.placeholder);
      for (const text of el.childNodes) {
        if (text.nodeType !== Node.TEXT_NODE || !text.data.trim()) continue;
        if (labels.has(text.data.trim().toLowerCase()) ||
            el.closest('button, a, label, nav, h1, h2, h3, h4, th, option, [role=button]')) {
          text.data = expand(text.data);
        }
      }
    }
    document.documentElement.lang = "de";
  }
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
  const add = (type, r, explanation, repair_advice, css_hint, id = nodeId) => {
    if (defects.length >= 30) { limited = true; return; }
    r = crop(screen, r);
    if (!visible(r)) return;
    const bbox = [Math.floor(r.left), Math.floor(r.top), Math.ceil(r.right), Math.ceil(r.bottom)];
    const key = type + bbox.join(",");
    if (seen.has(key)) return;
    seen.add(key);
    defects.push({type, bbox, explanation, repair_advice, css_hint, key: type + ":" + id});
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
  const pageOverflow = Math.max(0, document.documentElement.scrollWidth - width,
    document.scrollingElement?.scrollWidth - width || 0);
  const overflow = (box) => {
    overflowReported = true;
    add("horizontal_overflow", {left: width - 28, right: width, top: box.top, bottom: box.bottom},
      "页面横向超出视口 " + Math.round(pageOverflow) + " px，右侧内容需要横向滚动。",
      "检查固定宽度和最小宽度，确保容器能随视口收缩。", "max-width: 100%; min-width: 0;", "page");
  };
  for (const el of elements) {
    nodeId = indices.get(el);
    const rect = el.getBoundingClientRect();
    const before = baselineImages[nodeId];
    if (before && el instanceof HTMLImageElement && !el.naturalWidth) {
      failed++;
      const original = {left: before.x, top: before.y, right: before.x + before.w, bottom: before.y + before.h};
      const collapsed = rect.height < before.h / 2 || rect.width < before.w / 2;
      const bounds = collapsed || !visible(crop(rect, screen)) ? original : rect;
      if (collapsed) {
        add("image_collapse", bounds, "图片失效后占位从 " + before.w + " × " + before.h + " 缩为 " +
          Math.round(rect.width) + " × " + Math.round(rect.height) + " px。框标记原位置。",
          "为图片保留宽高比和占位空间，避免后续内容跳动。", null);
      }
      const link = el.closest("a,button,[role=button]");
      const named = el.alt.trim() || el.getAttribute("aria-label")?.trim() || el.hasAttribute("aria-labelledby") ||
        link?.innerText.trim() || link?.getAttribute("aria-label")?.trim() || link?.hasAttribute("aria-labelledby");
      if (!named && (link || !el.hasAttribute("alt"))) {
        add("image_missing_alt", bounds, link ? "图片加载失败，图片链接或按钮没有可识别的文字说明。" :
          "图片加载失败，未提供替代文字，原有信息可能丢失。",
          "为有意义的图片设置 alt，为纯图片控件提供可读名称并添加失败占位。", null);
      }
    }
    if (!visible(crop(rect, screen))) continue;
    const s = getComputedStyle(el);
    if (s.visibility !== "visible" || s.opacity === "0" || rect.width <= 1 || rect.height <= 1) continue;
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
      overflow(box);
    }

    if (el instanceof HTMLImageElement && el.naturalWidth && el.naturalHeight) {
      blank = false;
      if (rect.width >= 24 && rect.height >= 20) {
        images[nodeId] = {x: Math.floor(rect.left), y: Math.floor(rect.top),
          w: Math.round(rect.width), h: Math.round(rect.height)};
      }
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

    let container = el;
    while (container.parentElement && getComputedStyle(container).display === "inline") container = container.parentElement;
    const boundary = container.getBoundingClientRect();
    const containerStyle = getComputedStyle(container);
    for (const text of texts) {
      if (lines.length >= 350) { limited = true; break; }
      const range = document.createRange();
      range.selectNodeContents(text);
      for (const r of range.getClientRects()) {
        if (lines.length >= 350) { limited = true; break; }
        const line = crop(r, clips(s.overflowX) || clips(s.overflowY) ? box : mask);
        if (!visible(line)) continue;
        lines.push({el, line});
        const beyond = Math.round(Math.max(r.right - boundary.right, boundary.left - r.left));
        if (beyond > 2 && containerStyle.overflowX === "visible" && boundary.width > 4 &&
            containerStyle.textIndent === "0px" && containerStyle.transform === "none") {
          add("text_overflow", line, "文字越过容器边界约 " + beyond + " px，可能挤入相邻区域。",
            "允许长词换行，检查固定列宽和按钮最小宽度。", "overflow-wrap: anywhere; min-width: 0;");
        }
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
          "检查行高、负边距或绝对定位，为相邻文字留出间距。", null,
          [indices.get(a.el), indices.get(b.el)].sort().join("-"));
      }
    }
  }
  if (pageOverflow > 1 && !overflowReported) overflow(screen);
  return {defects, limited, blank, images, failed, changed, overflow: pageOverflow};
}
