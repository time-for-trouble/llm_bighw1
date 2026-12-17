(() => {
  "use strict";

  const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
  const MAX_PIXELS = 12_000_000;
  const ALLOWED_MIME = new Set(["image/png", "image/jpeg"]);

  const DEFECT_META = {
    text_overlap: { label: "文字重叠", color: "#dc2626", dash: "" },
    text_clipping: { label: "文字截断", color: "#d97706", dash: "8 4" },
    low_contrast: { label: "疑似低对比度", color: "#7c3aed", dash: "4 3" },
    image_distortion: { label: "图片拉伸", color: "#0284c7", dash: "10 3 2 3" },
    element_misalignment: { label: "元素错位", color: "#059669", dash: "2 3" },
  };

  const state = {
    health: { ready: false, engine: "mock", version: "1.0", model_loaded: false, reason: null },
    platform: "web",
    rule: "none",
    cases: [],
    activeCaseId: null,
    imageName: "",
    normalizedBlob: null,
    objectUrl: null,
    naturalWidth: 0,
    naturalHeight: 0,
    zoom: 1,
    panX: 0,
    panY: 0,
    showOverlay: true,
    requestSeq: 0,
    abortController: null,
    timerHandle: null,
    startedAtMs: 0,
    currentResponse: null,
    activeDefectIdx: -1,
    referenceExpanded: false,
  };

  const el = {
    engineBadge: document.getElementById("engineBadge"),
    mockBanner: document.getElementById("mockBanner"),
    platformWebBtn: document.getElementById("platformWebBtn"),
    platformAppBtn: document.getElementById("platformAppBtn"),
    ruleLeftGroup: document.getElementById("ruleLeftGroup"),
    fileInput: document.getElementById("fileInput"),
    chooseFileBtn: document.getElementById("chooseFileBtn"),
    emptyUploadBtn: document.getElementById("emptyUploadBtn"),
    imageMetaText: document.getElementById("imageMetaText"),
    zoomOutBtn: document.getElementById("zoomOutBtn"),
    zoomReadout: document.getElementById("zoomReadout"),
    zoomInBtn: document.getElementById("zoomInBtn"),
    resetViewBtn: document.getElementById("resetViewBtn"),
    toggleOverlayBtn: document.getElementById("toggleOverlayBtn"),
    exportJsonBtn: document.getElementById("exportJsonBtn"),
    exportPngBtn: document.getElementById("exportPngBtn"),
    stageViewport: document.getElementById("stageViewport"),
    emptyState: document.getElementById("emptyState"),
    emptyCasesList: document.getElementById("emptyCasesList"),
    imageStage: document.getElementById("imageStage"),
    stageTransform: document.getElementById("stageTransform"),
    overlayFrame: document.getElementById("overlayFrame"),
    previewImg: document.getElementById("previewImg"),
    bboxOverlay: document.getElementById("bboxOverlay"),
    caseStripList: document.getElementById("caseStripList"),
    statusCard: document.getElementById("statusCard"),
    statusTitle: document.getElementById("statusTitle"),
    statusDetail: document.getElementById("statusDetail"),
    runAuditBtn: document.getElementById("runAuditBtn"),
    cancelAuditBtn: document.getElementById("cancelAuditBtn"),
    retryAuditBtn: document.getElementById("retryAuditBtn"),
    appBoundaryNote: document.getElementById("appBoundaryNote"),
    defectList: document.getElementById("defectList"),
    referenceSection: document.getElementById("referenceSection"),
    toggleReferenceBtn: document.getElementById("toggleReferenceBtn"),
    referenceDrawer: document.getElementById("referenceDrawer"),
    referenceMissedWarn: document.getElementById("referenceMissedWarn"),
    referenceNote: document.getElementById("referenceNote"),
    refFaultImg: document.getElementById("refFaultImg"),
    refNormalImg: document.getElementById("refNormalImg"),
    refFixedImg: document.getElementById("refFixedImg"),
    referenceCssCode: document.getElementById("referenceCssCode"),
    modelReplayLabel: document.getElementById("modelReplayLabel"),
    modelReplayDetail: document.getElementById("modelReplayDetail"),
  };

  function setStatus(kind, title, detail) {
    el.statusCard.className = `status-card is-${kind}`;
    el.statusTitle.textContent = title;
    el.statusDetail.textContent = detail;

    const hasImage = Boolean(state.normalizedBlob);
    el.runAuditBtn.hidden = kind === "loading";
    el.runAuditBtn.disabled = !hasImage || kind === "loading";
    el.cancelAuditBtn.hidden = kind !== "loading";
    el.retryAuditBtn.hidden = kind !== "error" || !hasImage;
  }

  function updateExportButtons() {
    const ready = Boolean(state.currentResponse && state.normalizedBlob);
    el.exportJsonBtn.disabled = !ready;
    el.exportPngBtn.disabled = !ready;
  }

  function updateTransform() {
    el.stageTransform.style.transform = `translate(${state.panX}px, ${state.panY}px) scale(${state.zoom})`;
    el.zoomReadout.textContent = `${Math.round(state.zoom * 100)}%`;
  }

  function fitOverlayFrame() {
    if (!state.naturalWidth || !state.naturalHeight) return;
    const vw = Math.max(120, el.stageViewport.clientWidth - 24);
    const vh = Math.max(120, el.stageViewport.clientHeight - 24);
    const scale = Math.min(vw / state.naturalWidth, vh / state.naturalHeight, 1);
    const dispW = Math.max(1, Math.round(state.naturalWidth * scale));
    const dispH = Math.max(1, Math.round(state.naturalHeight * scale));
    el.overlayFrame.style.width = `${dispW}px`;
    el.overlayFrame.style.height = `${dispH}px`;
  }

  function resetView() {
    state.zoom = 1;
    state.panX = 0;
    state.panY = 0;
    fitOverlayFrame();
    updateTransform();
  }

  function clearOverlayAndResults() {
    state.currentResponse = null;
    state.activeDefectIdx = -1;
    el.bboxOverlay.innerHTML = "";
    el.defectList.innerHTML = "";
    el.referenceDrawer.hidden = true;
    el.toggleReferenceBtn.setAttribute("aria-expanded", "false");
    state.referenceExpanded = false;
    updateExportButtons();
  }

  function abortInFlightAudit() {
    state.requestSeq += 1;
    if (state.abortController) {
      state.abortController.abort();
      state.abortController = null;
    }
    if (state.timerHandle) {
      clearInterval(state.timerHandle);
      state.timerHandle = null;
    }
  }

  function cancelCurrentAudit() {
    abortInFlightAudit();
    setStatus("idle", "已取消巡检", "你可以重新点击「开始巡检」或更换截图。");
    updateExportButtons();
  }

  function updateReferenceVisibility() {
    const showRef = Boolean(state.activeCaseId && state.platform === "web");
    el.referenceSection.hidden = !showRef;
    if (!showRef) {
      el.referenceDrawer.hidden = true;
      el.toggleReferenceBtn.setAttribute("aria-expanded", "false");
      state.referenceExpanded = false;
    }
  }

  function syncPlatformUi() {
    const isApp = state.platform === "app";
    el.platformWebBtn.classList.toggle("is-active", !isApp);
    el.platformWebBtn.setAttribute("aria-pressed", String(!isApp));
    el.platformAppBtn.classList.toggle("is-active", isApp);
    el.platformAppBtn.setAttribute("aria-pressed", String(isApp));
    el.appBoundaryNote.hidden = !isApp;
    updateReferenceVisibility();
  }

  function syncCasesSelection() {
    for (const btn of el.caseStripList.querySelectorAll(".case-chip")) {
      btn.classList.toggle("is-selected", btn.dataset.caseId === state.activeCaseId);
    }
  }

  async function normalizeImageBlob(rawBlob) {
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

  async function setActiveImage(rawBlob, { name, caseId = null, ruleOverride = null, autoRun = false }) {
    abortInFlightAudit();
    clearOverlayAndResults();
    state.normalizedBlob = null;
    setStatus("idle", "正在处理截图…", "正在校验并统一图像方向与色彩格式。");

    state.activeCaseId = caseId;
    if (ruleOverride === "none" || ruleOverride === "left_group") {
      state.rule = ruleOverride;
      el.ruleLeftGroup.checked = ruleOverride === "left_group";
    }
    syncCasesSelection();
    updateReferenceVisibility();

    let normalized;
    try {
      normalized = await normalizeImageBlob(rawBlob);
    } catch (err) {
      setStatus("error", "图片校验失败", err.message || "无法读取所选截图。");
      return;
    }

    if (state.objectUrl) {
      URL.revokeObjectURL(state.objectUrl);
      state.objectUrl = null;
    }

    const url = URL.createObjectURL(normalized.blob);
    state.objectUrl = url;
    state.normalizedBlob = normalized.blob;
    state.naturalWidth = normalized.width;
    state.naturalHeight = normalized.height;
    state.imageName = name || "screenshot.png";

    el.emptyState.hidden = true;
    el.imageStage.hidden = false;

    await new Promise((resolve, reject) => {
      el.previewImg.onload = () => resolve();
      el.previewImg.onerror = () => reject(new Error("预览图片加载失败。"));
      el.previewImg.src = url;
    });

    el.imageMetaText.textContent = `${state.imageName} · ${normalized.width} × ${normalized.height} px`;
    el.zoomOutBtn.disabled = false;
    el.zoomInBtn.disabled = false;
    el.resetViewBtn.disabled = false;
    el.toggleOverlayBtn.disabled = false;

    resetView();
    setStatus("idle", "未开始", "图片已就绪，点击「开始巡检」发起分析。");
    updateExportButtons();

    if (autoRun) {
      await runAudit();
    }
  }

  function highlightDefect(index, shouldZoom = false) {
    state.activeDefectIdx = index;
    const cards = el.defectList.querySelectorAll(".defect-card");
    cards.forEach((card, i) => card.classList.toggle("is-active", i === index));
    const groups = el.bboxOverlay.querySelectorAll(".bbox-group");
    groups.forEach((g, i) => g.classList.toggle("is-active", i === index));

    if (shouldZoom && index >= 0 && state.currentResponse) {
      const defect = state.currentResponse.result.defects[index];
      if (defect) {
        const [x1, y1, x2, y2] = defect.bbox;
        const cx = (x1 + x2) / 2;
        const cy = (y1 + y2) / 2;
        const dispW = el.overlayFrame.clientWidth || 1;
        const dispH = el.overlayFrame.clientHeight || 1;
        const targetZoom = 2.0;
        const dx = ((state.naturalWidth / 2 - cx) / state.naturalWidth) * dispW * targetZoom;
        const dy = ((state.naturalHeight / 2 - cy) / state.naturalHeight) * dispH * targetZoom;
        state.zoom = targetZoom;
        state.panX = dx;
        state.panY = dy;
        updateTransform();
      }
    }
  }

  function renderSvgOverlay(data) {
    const svg = el.bboxOverlay;
    svg.innerHTML = "";

    const w = data.width;
    const h = data.height;
    svg.setAttribute("viewBox", `0 0 ${w} ${h}`);

    const dispW = el.overlayFrame.clientWidth || w;
    const invScale = w / dispW;
    const badgeW = Math.max(18, Math.round(22 * invScale));
    const badgeH = Math.max(16, Math.round(18 * invScale));
    const fontSize = Math.max(11, Math.round(12 * invScale));

    data.result.defects.forEach((defect, idx) => {
      const [x1, y1, x2, y2] = defect.bbox;
      const bw = x2 - x1;
      const bh = y2 - y1;
      const meta = DEFECT_META[defect.type] || { label: defect.type, color: "#1d4ed8", dash: "" };

      const ns = "http://www.w3.org/2000/svg";
      const g = document.createElementNS(ns, "g");
      g.setAttribute("class", "bbox-group");
      g.dataset.index = String(idx);

      const halo = document.createElementNS(ns, "rect");
      halo.setAttribute("class", "bbox-halo");
      halo.setAttribute("x", String(x1));
      halo.setAttribute("y", String(y1));
      halo.setAttribute("width", String(bw));
      halo.setAttribute("height", String(bh));
      g.appendChild(halo);

      const rect = document.createElementNS(ns, "rect");
      rect.setAttribute("class", "bbox-rect");
      rect.setAttribute("x", String(x1));
      rect.setAttribute("y", String(y1));
      rect.setAttribute("width", String(bw));
      rect.setAttribute("height", String(bh));
      rect.setAttribute("stroke", meta.color);
      if (meta.dash) {
        rect.setAttribute("stroke-dasharray", meta.dash);
      }
      g.appendChild(rect);

      // Position numbered badge outside above narrow boxes, tucked inside near top/right edges
      let bx = x1;
      let by = y1 - badgeH - 2 * invScale;
      if (by < 0) {
        by = y1 + 2 * invScale;
      }
      if (bx + badgeW > w) {
        bx = Math.max(0, w - badgeW);
      }
      if (by + badgeH > h) {
        by = Math.max(0, h - badgeH);
      }

      const bg = document.createElementNS(ns, "rect");
      bg.setAttribute("class", "bbox-badge-bg");
      bg.setAttribute("x", String(bx));
      bg.setAttribute("y", String(by));
      bg.setAttribute("width", String(badgeW));
      bg.setAttribute("height", String(badgeH));
      bg.setAttribute("rx", String(Math.max(2, Math.round(3 * invScale))));
      bg.setAttribute("fill", meta.color);
      g.appendChild(bg);

      const text = document.createElementNS(ns, "text");
      text.setAttribute("class", "bbox-badge-text");
      text.setAttribute("x", String(bx + badgeW / 2));
      text.setAttribute("y", String(by + badgeH / 2));
      text.setAttribute("font-size", String(fontSize));
      text.textContent = String(idx + 1);
      g.appendChild(text);

      g.addEventListener("mouseenter", () => highlightDefect(idx, false));
      g.addEventListener("click", (ev) => {
        ev.stopPropagation();
        highlightDefect(idx, true);
        const card = el.defectList.children[idx];
        if (card) card.scrollIntoView({ block: "nearest", behavior: "smooth" });
      });

      svg.appendChild(g);
    });

    svg.style.display = state.showOverlay ? "block" : "none";
  }

  function renderDefectCards(data) {
    el.defectList.innerHTML = "";
    const isWeb = data.platform === "web";

    data.result.defects.forEach((defect, idx) => {
      const meta = DEFECT_META[defect.type] || { label: defect.type, color: "#1d4ed8" };
      const card = document.createElement("article");
      card.className = "defect-card";
      card.tabIndex = 0;
      card.dataset.index = String(idx);

      const header = document.createElement("div");
      header.className = "defect-card-header";

      const titleRow = document.createElement("div");
      titleRow.className = "defect-title-row";

      const badge = document.createElement("span");
      badge.className = "defect-index";
      badge.style.backgroundColor = meta.color;
      badge.textContent = String(idx + 1);

      const label = document.createElement("span");
      label.className = "defect-label";
      label.textContent = meta.label;

      const code = document.createElement("span");
      code.className = "defect-code";
      code.textContent = defect.type;

      titleRow.append(badge, label, code);

      const bboxText = document.createElement("span");
      bboxText.className = "defect-bbox";
      bboxText.textContent = `[${defect.bbox.join(", ")}]`;

      header.append(titleRow, bboxText);

      const explanation = document.createElement("p");
      explanation.className = "defect-text";
      explanation.textContent = defect.explanation;

      const advice = document.createElement("p");
      advice.className = "defect-advice";
      advice.textContent = `建议：${defect.repair_advice}`;

      card.append(header, explanation, advice);

      if (isWeb && defect.css_hint) {
        const cssBox = document.createElement("div");
        cssBox.className = "css-hint-box";

        const cssTop = document.createElement("div");
        cssTop.className = "css-hint-top";

        const cssLabel = document.createElement("span");
        cssLabel.className = "css-hint-label";
        cssLabel.textContent = "候选 CSS 声明（需选中真实元素后复测）";

        const copyWrap = document.createElement("span");
        const copyBtn = document.createElement("button");
        copyBtn.type = "button";
        copyBtn.className = "btn btn-ghost";
        copyBtn.textContent = "复制 CSS";

        const feedback = document.createElement("span");
        feedback.className = "copy-feedback";
        feedback.setAttribute("aria-live", "polite");

        copyBtn.addEventListener("click", async (ev) => {
          ev.stopPropagation();
          try {
            if (!navigator.clipboard || typeof navigator.clipboard.writeText !== "function") {
              throw new Error("no clipboard");
            }
            await navigator.clipboard.writeText(defect.css_hint);
            feedback.textContent = "已复制";
          } catch (_) {
            feedback.textContent = "复制失败，请手动选中复制";
          }
        });

        copyWrap.append(copyBtn, feedback);
        cssTop.append(cssLabel, copyWrap);

        const cssCode = document.createElement("code");
        cssCode.className = "css-hint-code";
        cssCode.textContent = defect.css_hint;

        cssBox.append(cssTop, cssCode);
        card.appendChild(cssBox);
      }

      card.addEventListener("mouseenter", () => highlightDefect(idx, false));
      card.addEventListener("focus", () => highlightDefect(idx, false));
      card.addEventListener("click", () => highlightDefect(idx, true));
      card.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          highlightDefect(idx, true);
        }
      });

      el.defectList.appendChild(card);
    });
  }

  async function runAudit() {
    if (!state.normalizedBlob) return;
    abortInFlightAudit();
    clearOverlayAndResults();

    const seq = state.requestSeq;
    const controller = new AbortController();
    state.abortController = controller;
    state.startedAtMs = performance.now();

    setStatus("loading", "推理中", "已发送截图至巡检引擎（0.0 s）…");
    state.timerHandle = setInterval(() => {
      if (state.requestSeq !== seq) return;
      const elapsed = ((performance.now() - state.startedAtMs) / 1000).toFixed(1);
      el.statusDetail.textContent = `已发送截图至巡检引擎（${elapsed} s）…`;
    }, 100);

    const formData = new FormData();
    formData.append("file", state.normalizedBlob, "screenshot.png");
    formData.append("platform", state.platform);
    formData.append("rule", state.rule);

    try {
      const resp = await fetch("/api/v1/audit", {
        method: "POST",
        body: formData,
        signal: controller.signal,
      });
      const payload = await resp.json().catch(() => null);
      if (state.requestSeq !== seq) return;

      if (state.timerHandle) {
        clearInterval(state.timerHandle);
        state.timerHandle = null;
      }

      if (!resp.ok) {
        const errObj = payload && payload.error ? payload.error : { code: `HTTP_${resp.status}`, message: "巡检请求失败，请稍后重试。" };
        setStatus("error", "结果无效或服务失败", `[${errObj.code}] ${errObj.message}`);
        updateExportButtons();
        return;
      }

      if (!payload || !payload.result || !Array.isArray(payload.result.defects)) {
        setStatus("error", "结果无效或服务失败", "服务端返回数据结构异常，已停止标框。");
        return;
      }

      // Dimension safety gate before drawing SVG overlay
      if (payload.width !== el.previewImg.naturalWidth || payload.height !== el.previewImg.naturalHeight) {
        setStatus(
          "error",
          "结果无效或服务失败",
          `返回尺寸 (${payload.width}×${payload.height}) 与预览原图 (${el.previewImg.naturalWidth}×${el.previewImg.naturalHeight}) 不一致，已停止叠框。`,
        );
        return;
      }

      state.currentResponse = payload;
      renderSvgOverlay(payload);
      renderDefectCards(payload);
      updateExportButtons();

      const count = payload.result.defects.length;
      const engineTag = payload.engine === "mock" ? "mock（模拟数据）" : payload.engine;
      if (count === 0) {
        setStatus(
          "empty",
          "本次未发现目标缺陷",
          `耗时 ${payload.elapsed_ms} ms · 引擎 ${engineTag}。注意：仅覆盖文字重叠、截断、疑似低对比度、图片拉伸及已勾选对齐规则；截图无法测出键盘焦点、读屏语义或完整可访问性。`,
        );
      } else {
        setStatus(
          "defects",
          `发现 ${count} 处疑点`,
          `耗时 ${payload.elapsed_ms} ms · 引擎 ${engineTag} · 规则 ${payload.rule}。点击卡片可缩放定位。`,
        );
      }
    } catch (err) {
      if (state.requestSeq !== seq) return;
      if (state.timerHandle) {
        clearInterval(state.timerHandle);
        state.timerHandle = null;
      }
      if (err && err.name === "AbortError") {
        setStatus("idle", "已取消巡检", "你可以重新点击「开始巡检」或更换截图。");
      } else {
        setStatus("error", "结果无效或服务失败", "网络请求中断或服务不可达，请检查后端状态。");
      }
      updateExportButtons();
    }
  }

  async function loadReferenceDrawer() {
    if (!state.activeCaseId) return;
    if (state.referenceExpanded) {
      el.referenceDrawer.hidden = true;
      el.toggleReferenceBtn.setAttribute("aria-expanded", "false");
      state.referenceExpanded = false;
      return;
    }

    const params = new URLSearchParams();
    params.set("engine", state.currentResponse ? state.currentResponse.engine : state.health.engine);
    params.set("rule", state.rule);
    const resp = await fetch(`/api/v1/cases/${encodeURIComponent(state.activeCaseId)}/reference?${params.toString()}`);
    if (!resp.ok) {
      setStatus("error", "加载参考修复失败", "未能读取该内置样例的参考修复数据。");
      return;
    }
    const ref = await resp.json();
    el.refFaultImg.src = ref.fault_url;
    el.refNormalImg.src = ref.normal_url;
    el.refFixedImg.src = ref.fixed_url;
    el.referenceNote.textContent = ref.verification_note || "";
    el.referenceCssCode.textContent = ref.reference_css || "";

    const isMissed = Boolean(state.currentResponse && state.currentResponse.result.defects.length === 0);
    el.referenceMissedWarn.hidden = !isMissed;

    if (ref.model_replay) {
      el.modelReplayLabel.textContent = ref.model_replay.label || "模型候选离线回放：未验证";
      el.modelReplayDetail.textContent = ref.model_replay.detail || "";
    }

    el.referenceDrawer.hidden = false;
    el.toggleReferenceBtn.setAttribute("aria-expanded", "true");
    state.referenceExpanded = true;
  }

  function exportJson() {
    if (!state.currentResponse) return;
    const blob = new Blob([JSON.stringify(state.currentResponse, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `ui-audit-${state.activeCaseId || "result"}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function exportAnnotatedPng() {
    if (!state.currentResponse || !el.previewImg.naturalWidth) return;
    const data = state.currentResponse;
    const w = data.width;
    const h = data.height;
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");

    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(el.previewImg, 0, 0, w, h);

    data.result.defects.forEach((defect, idx) => {
      const [x1, y1, x2, y2] = defect.bbox;
      const meta = DEFECT_META[defect.type] || { color: "#1d4ed8" };

      ctx.save();
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 5;
      ctx.strokeRect(x1, y1, x2 - x1, y2 - y1);

      ctx.strokeStyle = meta.color;
      ctx.lineWidth = 2.5;
      ctx.strokeRect(x1, y1, x2 - x1, y2 - y1);

      const bw = 24;
      const bh = 20;
      let bx = x1;
      let by = y1 - bh - 2;
      if (by < 0) by = y1 + 2;
      if (bx + bw > w) bx = Math.max(0, w - bw);

      ctx.fillStyle = meta.color;
      ctx.fillRect(bx, by, bw, bh);
      ctx.fillStyle = "#ffffff";
      ctx.font = "bold 13px sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(String(idx + 1), bx + bw / 2, by + bh / 2);
      ctx.restore();
    });

    if (data.engine === "mock") {
      ctx.save();
      ctx.fillStyle = "rgba(245, 158, 11, 0.92)";
      const label = "MOCK · 模拟数据（非真实模型输出）";
      ctx.font = "bold 14px sans-serif";
      const tw = ctx.measureText(label).width + 18;
      ctx.fillRect(10, 10, tw, 28);
      ctx.fillStyle = "#1e1b18";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(label, 19, 24);
      ctx.restore();
    }

    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `ui-audit-${state.activeCaseId || "annotated"}.png`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function selectBuiltInCase(item) {
    try {
      const resp = await fetch(item.image_url);
      if (!resp.ok) throw new Error("样例图片获取失败");
      const blob = await resp.blob();
      await setActiveImage(blob, {
        name: `${item.id}.png`,
        caseId: item.id,
        ruleOverride: item.rule,
        autoRun: true,
      });
    } catch (err) {
      setStatus("error", "加载样例失败", err.message || "无法读取内置样例图片。");
    }
  }

  function renderCases() {
    el.emptyCasesList.innerHTML = "";
    el.caseStripList.innerHTML = "";
    if (!state.cases.length) {
      const span = document.createElement("span");
      span.className = "meta-text";
      span.textContent = "暂无已登记内置样例";
      el.caseStripList.appendChild(span);
      return;
    }

    state.cases.forEach((item) => {
      const emptyBtn = document.createElement("button");
      emptyBtn.type = "button";
      emptyBtn.className = "case-pill-btn";
      emptyBtn.textContent = `${item.title}（规则：${item.rule}）`;
      emptyBtn.addEventListener("click", () => selectBuiltInCase(item));
      el.emptyCasesList.appendChild(emptyBtn);

      const stripBtn = document.createElement("button");
      stripBtn.type = "button";
      stripBtn.className = "case-chip";
      stripBtn.dataset.caseId = item.id;
      stripBtn.textContent = item.title;
      stripBtn.addEventListener("click", () => selectBuiltInCase(item));
      el.caseStripList.appendChild(stripBtn);
    });
  }

  async function loadInitialState() {
    try {
      const [healthResp, casesResp] = await Promise.all([
        fetch("/api/v1/health"),
        fetch("/api/v1/cases"),
      ]);
      if (healthResp.ok) {
        state.health = await healthResp.json();
      }
      if (casesResp.ok) {
        const casesData = await casesResp.json();
        state.cases = Array.isArray(casesData.cases) ? casesData.cases : [];
      }
    } catch (_) {
      state.health = { ready: false, engine: "unknown", reason: "无法连接巡检后端" };
    }

    const h = state.health;
    const isMock = h.engine === "mock";
    el.mockBanner.hidden = !isMock;

    if (!h.ready) {
      el.engineBadge.className = "badge badge-error";
      el.engineBadge.textContent = `引擎不可用 (${h.engine})`;
      setStatus("error", "引擎未就绪", h.reason || "模型服务不可用，请检查服务启动配置。");
    } else if (isMock) {
      el.engineBadge.className = "badge badge-mock";
      el.engineBadge.textContent = "模拟数据 (MOCK)";
    } else {
      el.engineBadge.className = "badge badge-real";
      el.engineBadge.textContent = `已就绪 (${h.engine})`;
    }

    renderCases();
  }

  // Event bindings
  el.chooseFileBtn.addEventListener("click", () => el.fileInput.click());
  el.emptyUploadBtn.addEventListener("click", () => el.fileInput.click());
  el.fileInput.addEventListener("change", async () => {
    const file = el.fileInput.files && el.fileInput.files[0];
    el.fileInput.value = "";
    if (!file) return;
    await setActiveImage(file, { name: file.name, caseId: null, autoRun: false });
  });

  el.stageViewport.addEventListener("dragover", (ev) => {
    ev.preventDefault();
    el.stageViewport.classList.add("is-dragover");
  });
  el.stageViewport.addEventListener("dragleave", () => {
    el.stageViewport.classList.remove("is-dragover");
  });
  el.stageViewport.addEventListener("drop", async (ev) => {
    ev.preventDefault();
    el.stageViewport.classList.remove("is-dragover");
    const file = ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files[0];
    if (!file) return;
    await setActiveImage(file, { name: file.name, caseId: null, autoRun: false });
  });

  el.platformWebBtn.addEventListener("click", () => {
    if (state.platform === "web") return;
    state.platform = "web";
    abortInFlightAudit();
    clearOverlayAndResults();
    syncPlatformUi();
    if (state.normalizedBlob) setStatus("idle", "平台已切换为 Web", "已清空旧结果，请重新点击「开始巡检」。");
  });

  el.platformAppBtn.addEventListener("click", () => {
    if (state.platform === "app") return;
    state.platform = "app";
    abortInFlightAudit();
    clearOverlayAndResults();
    syncPlatformUi();
    if (state.normalizedBlob) setStatus("idle", "平台已切换为原生 App", "已清空旧结果，请重新点击「开始巡检」。");
  });

  el.ruleLeftGroup.addEventListener("change", () => {
    state.rule = el.ruleLeftGroup.checked ? "left_group" : "none";
    abortInFlightAudit();
    clearOverlayAndResults();
    if (state.normalizedBlob) {
      setStatus("idle", "对齐规则已更新", "已清空旧结果，请重新点击「开始巡检」。");
    }
  });

  el.runAuditBtn.addEventListener("click", () => runAudit());
  el.retryAuditBtn.addEventListener("click", () => runAudit());
  el.cancelAuditBtn.addEventListener("click", () => cancelCurrentAudit());

  el.zoomInBtn.addEventListener("click", () => {
    state.zoom = Math.min(4, Number((state.zoom + 0.25).toFixed(2)));
    updateTransform();
  });
  el.zoomOutBtn.addEventListener("click", () => {
    state.zoom = Math.max(0.5, Number((state.zoom - 0.25).toFixed(2)));
    updateTransform();
  });
  el.resetViewBtn.addEventListener("click", () => resetView());
  el.toggleOverlayBtn.addEventListener("click", () => {
    state.showOverlay = !state.showOverlay;
    el.bboxOverlay.style.display = state.showOverlay ? "block" : "none";
    el.toggleOverlayBtn.textContent = state.showOverlay ? "隐藏标注" : "显示标注";
    el.toggleOverlayBtn.setAttribute("aria-pressed", String(state.showOverlay));
  });

  el.exportJsonBtn.addEventListener("click", () => exportJson());
  el.exportPngBtn.addEventListener("click", () => exportAnnotatedPng());
  el.toggleReferenceBtn.addEventListener("click", () => loadReferenceDrawer());

  // Pointer drag pan inside image stage
  let dragStart = null;
  el.imageStage.addEventListener("pointerdown", (ev) => {
    if (ev.target.closest(".bbox-group")) return;
    dragStart = { x: ev.clientX - state.panX, y: ev.clientY - state.panY };
  });
  window.addEventListener("pointermove", (ev) => {
    if (!dragStart) return;
    state.panX = ev.clientX - dragStart.x;
    state.panY = ev.clientY - dragStart.y;
    updateTransform();
  });
  window.addEventListener("pointerup", () => {
    dragStart = null;
  });

  if (typeof ResizeObserver === "function") {
    const ro = new ResizeObserver(() => {
      fitOverlayFrame();
      if (state.currentResponse) renderSvgOverlay(state.currentResponse);
    });
    ro.observe(el.stageViewport);
  } else {
    window.addEventListener("resize", () => {
      fitOverlayFrame();
      if (state.currentResponse) renderSvgOverlay(state.currentResponse);
    });
  }

  syncPlatformUi();
  loadInitialState();
})();
