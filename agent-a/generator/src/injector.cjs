'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
const {
  DEFAULT_THRESHOLDS,
  evaluateTextOverlap,
  evaluateTextClipping,
  evaluateLowContrast,
  evaluateImageDistortion,
  evaluateElementMisalignment,
  checkDualDefectStates,
} = require('./quality.cjs');
const {
  diffPngBuffers,
  countChangedPixelsInBbox,
  drawAnnotatedPng,
} = require('./png-utils.cjs');
const {
  DEFECT_TYPES,
  sortDefects,
  validateResult,
} = require('./schema.cjs');
const { buildTargetText } = require('./templates.cjs');

/**
 * Ensure temp directory is writable (helpful in restricted Windows sandboxes).
 */
function ensureWritableTmpDir() {
  const localTmp = path.resolve(__dirname, '..', '.tmp');
  try {
    fs.mkdirSync(localTmp, { recursive: true });
    process.env.TEMP = localTmp;
    process.env.TMP = localTmp;
  } catch (_) {
    // Fallback to OS tmpdir
  }
  return localTmp;
}

/**
 * Locate Chromium executable:
 * 1. Explicit PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH / UI_AUDIT_CHROME env var
 * 2. Playwright's bundled Chromium (if installed via `npx playwright install chromium`)
 * 3. Local Chrome / Edge installation fallback
 */
function resolveChromiumExecutable() {
  const explicit = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || process.env.UI_AUDIT_CHROME;
  if (explicit && fs.existsSync(explicit)) {
    return { executablePath: explicit, source: 'env' };
  }

  try {
    const pwPath = chromium.executablePath();
    if (pwPath && fs.existsSync(pwPath)) {
      return { executablePath: pwPath, source: 'playwright_bundled' };
    }
  } catch (_) {
    // Playwright chromium not downloaded yet
  }

  const candidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      return { executablePath: p, source: 'system_chromium' };
    }
  }
  throw new Error('No Chromium/Chrome executable found. Run `npx playwright install chromium` or set PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH.');
}

async function launchBrowser() {
  ensureWritableTmpDir();
  const resolved = resolveChromiumExecutable();
  const browser = await chromium.launch({
    executablePath: resolved.executablePath,
    headless: true,
    args: [
      '--disable-gpu',
      '--font-render-hinting=none',
      '--disable-lcd-text',
      '--force-color-profile=srgb',
    ],
  });
  return {
    browser,
    browserVersion: browser.version(),
    executableSource: resolved.source,
    executablePath: resolved.executablePath,
  };
}

/**
 * Wait for fonts, images, scroll reset, and 2 animation frames for layout stability.
 */
async function waitLayoutStable(page) {
  await page.evaluate(async () => {
    window.scrollTo(0, 0);
    if (document.fonts && document.fonts.ready) {
      await document.fonts.ready;
    }
    const imgs = Array.from(document.querySelectorAll('img'));
    await Promise.all(
      imgs.map((img) => {
        if (img.complete && img.naturalWidth > 0) {
          return img.decode ? img.decode().catch(() => {}) : Promise.resolve();
        }
        return new Promise((res) => {
          img.addEventListener('load', () => res(), { once: true });
          img.addEventListener('error', () => res(), { once: true });
        });
      })
    );
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
}

/**
 * Collect raw viewport-relative DOM geometry & computed style measurements for all 5 slots.
 */
async function measureAllSlots(page) {
  return page.evaluate(() => {
    function rectObj(r) {
      return {
        left: r.left,
        top: r.top,
        right: r.right,
        bottom: r.bottom,
        width: r.width,
        height: r.height,
      };
    }

    function getTextLineRects(el) {
      if (!el) return [];
      const rects = [];
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        if (!node.nodeValue || !node.nodeValue.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        const list = Array.from(range.getClientRects());
        for (const r of list) {
          if (r.width > 0 && r.height > 0) {
            rects.push(rectObj(r));
          }
        }
      }
      return rects;
    }

    function parseRgba(str) {
      const m = String(str || '').match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/);
      if (!m) return null;
      return {
        r: Number(m[1]),
        g: Number(m[2]),
        b: Number(m[3]),
        a: m[4] === undefined ? 1 : Number(m[4]),
      };
    }

    function resolveOpaqueBg(el) {
      let cur = el;
      let hasGradientOrImageBg = false;
      let hasTransparentOverlay = false;
      while (cur && cur.nodeType === 1) {
        const cs = getComputedStyle(cur);
        if (cs.backgroundImage && cs.backgroundImage !== 'none') {
          hasGradientOrImageBg = true;
        }
        if (Number(cs.opacity) < 0.999) {
          hasTransparentOverlay = true;
        }
        const rgba = parseRgba(cs.backgroundColor);
        if (rgba && rgba.a > 0) {
          if (rgba.a < 0.999) {
            hasTransparentOverlay = true;
          }
          return {
            bgColor: cs.backgroundColor,
            hasGradientOrImageBg,
            hasTransparentOverlay,
          };
        }
        cur = cur.parentElement;
      }
      return {
        bgColor: 'rgb(255, 255, 255)',
        hasGradientOrImageBg,
        hasTransparentOverlay,
      };
    }

    // 1. Overlap slot
    const headEl = document.querySelector('[data-slot="overlap-head"]');
    const bodyEl = document.querySelector('[data-slot="overlap-body"]');
    const overlap = {
      linesA: getTextLineRects(headEl),
      linesB: getTextLineRects(bodyEl),
      headRect: headEl ? rectObj(headEl.getBoundingClientRect()) : null,
      bodyRect: bodyEl ? rectObj(bodyEl.getBoundingClientRect()) : null,
    };

    // 2. Clipping slot
    const clipBtn = document.querySelector('[data-slot="clip-btn"]');
    let clip = null;
    if (clipBtn) {
      const cs = getComputedStyle(clipBtn);
      const bRect = clipBtn.getBoundingClientRect();
      const borderRight = parseFloat(cs.borderRightWidth) || 0;
      const paddingRight = parseFloat(cs.paddingRight) || 0;
      const clipRight = bRect.right - borderRight - paddingRight;
      const lineRects = getTextLineRects(clipBtn);
      let rangeEndRight = bRect.left;
      for (const lr of lineRects) {
        if (lr.right > rangeEndRight) rangeEndRight = lr.right;
      }
      const trimmedText = (clipBtn.textContent || '').trim();
      clip = {
        scrollWidth: clipBtn.scrollWidth,
        clientWidth: clipBtn.clientWidth,
        overflowX: cs.overflowX,
        textOverflow: cs.textOverflow,
        clipRight,
        rangeEndRight,
        hasTrailingNonWhitespaceClip: trimmedText.length > 0 && rangeEndRight > clipRight + 0.5,
        buttonRect: rectObj(bRect),
      };
    }

    // 3. Contrast slot
    const contrastEl = document.querySelector('[data-slot="contrast-text"]');
    let contrast = null;
    if (contrastEl) {
      const cs = getComputedStyle(contrastEl);
      const bgInfo = resolveOpaqueBg(contrastEl);
      contrast = {
        fgColor: cs.color,
        bgColor: bgInfo.bgColor,
        fontSizePx: parseFloat(cs.fontSize) || 14,
        fontWeight: parseInt(cs.fontWeight, 10) || 400,
        hasGradientOrImageBg: bgInfo.hasGradientOrImageBg,
        hasTransparentOverlay: bgInfo.hasTransparentOverlay,
        isDisabledOrDecorative: Boolean(contrastEl.disabled || contrastEl.getAttribute('aria-hidden') === 'true'),
        lineRects: getTextLineRects(contrastEl),
      };
    }

    // 4. Distortion slot
    const imgEl = document.querySelector('[data-slot="distort-img"]');
    let distortion = null;
    if (imgEl) {
      const cs = getComputedStyle(imgEl);
      const r = imgEl.getBoundingClientRect();
      const bL = (parseFloat(cs.borderLeftWidth) || 0) + (parseFloat(cs.paddingLeft) || 0);
      const bR = (parseFloat(cs.borderRightWidth) || 0) + (parseFloat(cs.paddingRight) || 0);
      const bT = (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.paddingTop) || 0);
      const bB = (parseFloat(cs.borderBottomWidth) || 0) + (parseFloat(cs.paddingBottom) || 0);
      distortion = {
        naturalWidth: imgEl.naturalWidth,
        naturalHeight: imgEl.naturalHeight,
        objectFit: cs.objectFit,
        contentRect: {
          left: r.left + bL,
          top: r.top + bT,
          right: r.right - bR,
          bottom: r.bottom - bB,
          width: r.width - bL - bR,
          height: r.height - bT - bB,
        },
      };
    }

    // 5. Misalignment slot
    const alignGroup = document.querySelector('[data-slot="align-group"]');
    const alignTitle = document.querySelector('[data-slot="align-title"]');
    const alignBody = document.querySelector('[data-slot="align-body"]');
    const alignBtn = document.querySelector('[data-slot="align-btn"]');
    let misalignment = null;
    if (alignGroup && alignTitle && alignBody && alignBtn) {
      const otherPanels = Array.from(document.querySelectorAll('.panel'))
        .filter((p) => p !== alignGroup)
        .map((p) => rectObj(p.getBoundingClientRect()));
      misalignment = {
        groupRect: rectObj(alignGroup.getBoundingClientRect()),
        titleRect: rectObj(alignTitle.getBoundingClientRect()),
        bodyRect: rectObj(alignBody.getBoundingClientRect()),
        buttonRect: rectObj(alignBtn.getBoundingClientRect()),
        siblingRects: otherPanels,
      };
    }

    return {
      overlap,
      clip,
      contrast,
      distortion,
      misalignment,
    };
  });
}

function evaluateAllSlots(raw, viewport, rule, thresholds = DEFAULT_THRESHOLDS, overlapInk = null) {
  const overlapInput = overlapInk
    ? { ...raw.overlap, inkA: overlapInk.inkA, inkB: overlapInk.inkB }
    : raw.overlap;

  return {
    text_overlap: evaluateTextOverlap(overlapInput, viewport.width, viewport.height, thresholds),
    text_clipping: evaluateTextClipping(raw.clip, viewport.width, viewport.height, thresholds),
    low_contrast: evaluateLowContrast(raw.contrast, viewport.width, viewport.height, thresholds),
    image_distortion: evaluateImageDistortion(raw.distortion, viewport.width, viewport.height, thresholds),
    element_misalignment: evaluateElementMisalignment(raw.misalignment, viewport.width, viewport.height, rule, thresholds),
  };
}

function detectedTypesFromEval(evalMap) {
  return DEFECT_TYPES.filter((t) => evalMap[t] && evalMap[t].detected);
}

/**
 * Compute dynamic injection CSS & independent reference recovery CSS for a single defect type,
 * based on measured normal baseline geometry so injections stay realistic and in-bounds.
 */
function buildPatchForDefect(type, normalRaw, meta, rng) {
  if (type === 'text_overlap') {
    // Pull body upward into heading's last line so text glyphs genuinely collide
    const linesA = normalRaw.overlap.linesA;
    const linesB = normalRaw.overlap.linesB;
    const lastA = linesA[linesA.length - 1];
    const firstB = linesB[0];
    const gap = firstB.top - lastA.bottom;
    const lineH = Math.min(lastA.height, firstB.height);
    // Overlap between 48% and 78% of line height
    const overlapDepth = Math.round(lineH * (0.48 + rng.next() * 0.3));
    const shiftPx = Math.max(10, Math.round(gap + overlapDepth));
    return {
      nodeSlot: 'overlap-body',
      injectCss: `[data-slot="overlap-body"] { position: relative; top: -${shiftPx}px; }`,
      fixCss: `body [data-slot="overlap-body"] { position: static; top: auto; }`,
      params: { shiftPx, overlapDepth },
    };
  }

  if (type === 'text_clipping') {
    const natBtnW = normalRaw.clip.buttonRect.width;
    const factor = 0.50 + rng.next() * 0.22; // 50%..72% of natural width
    const clippedW = Math.max(76, Math.min(Math.floor(natBtnW - 24), Math.round(natBtnW * factor)));
    return {
      nodeSlot: 'clip-btn',
      injectCss: `[data-slot="clip-btn"] { width: ${clippedW}px; overflow: hidden; white-space: nowrap; text-overflow: clip; }`,
      fixCss: `body [data-slot="clip-btn"] { width: auto; overflow: visible; white-space: nowrap; text-overflow: clip; }`,
      params: { naturalWidth: Math.round(natBtnW), clippedWidth: clippedW },
    };
  }

  if (type === 'low_contrast') {
    return {
      nodeSlot: 'contrast-text',
      injectCss: `[data-slot="contrast-text"] { color: ${meta.lowContrastFg}; }`,
      fixCss: `body [data-slot="contrast-text"] { color: ${meta.normalFg}; }`,
      params: { normalFg: meta.normalFg, lowContrastFg: meta.lowContrastFg },
    };
  }

  if (type === 'image_distortion') {
    // Either squash vertically or squeeze horizontally with factor 1.38..1.68 (clearly >= 1.25)
    const squashVertical = rng.next() < 0.55;
    const factor = 1.38 + rng.next() * 0.30;
    let distW = meta.normalImgBoxW;
    let distH = meta.normalImgBoxH;
    if (squashVertical) {
      distH = Math.max(64, Math.round(meta.normalImgBoxH / factor));
    } else {
      distW = Math.max(96, Math.round(meta.normalImgBoxW / factor));
    }
    return {
      nodeSlot: 'distort-img',
      injectCss: `[data-slot="distort-img"] { width: ${distW}px; height: ${distH}px; object-fit: fill; }`,
      fixCss: `body [data-slot="distort-img"] { width: ${meta.normalImgBoxW}px; height: ${meta.normalImgBoxH}px; object-fit: ${meta.normalImgFit}; }`,
      params: {
        mode: squashVertical ? 'vertical_squash' : 'horizontal_squeeze',
        distortedW: distW,
        distortedH: distH,
      },
    };
  }

  if (type === 'element_misalignment') {
    const groupRight = normalRaw.misalignment.groupRect.right;
    const btnRight = normalRaw.misalignment.buttonRect.right;
    const maxSafeShift = Math.floor(Math.min(groupRight - btnRight - 10, meta.viewport.width - btnRight - 12));
    const minShift = 28;
    const capShift = Math.min(72, maxSafeShift);
    const shiftPx = capShift >= minShift ? rng.int(minShift, capShift) : maxSafeShift;
    return {
      nodeSlot: 'align-btn',
      injectCss: `[data-slot="align-btn"] { margin-left: ${shiftPx}px; }`,
      fixCss: `body [data-slot="align-btn"] { margin-left: ${meta.alignBtnNormalMarginLeft}; }`,
      params: { shiftPx, maxSafeShift },
    };
  }

  throw new Error(`Unsupported defect type: ${type}`);
}

async function setStyleTag(page, id, cssText, forceCleanRepaint = false) {
  await page.evaluate(
    ({ styleId, css, repaint }) => {
      let el = document.getElementById(styleId);
      if (!css) {
        if (el) el.remove();
      } else {
        if (!el) {
          el = document.createElement('style');
          el.id = styleId;
          document.head.appendChild(el);
        }
        el.textContent = css;
      }
      if (repaint) {
        // Force a clean full-frame rasterization to avoid Blink partial-tile 1-LSB AA cache jitter
        document.body.style.display = 'none';
        void document.body.offsetHeight;
        document.body.style.display = '';
      }
    },
    { styleId: id, css: cssText, repaint: forceCleanRepaint }
  );
  await waitLayoutStable(page);
}

/**
 * Perform the two-layer pixel ink check inside the candidate overlap intersection bbox.
 */
async function measureOverlapInkPixels(page, bugBuf, candidateBbox) {
  await setStyleTag(page, 'ink-probe-css', '[data-slot="overlap-head"] { visibility: hidden !important; }');
  const hideABuf = await page.screenshot({ fullPage: false, scale: 'css', type: 'png' });

  await setStyleTag(page, 'ink-probe-css', '[data-slot="overlap-body"] { visibility: hidden !important; }');
  const hideBBuf = await page.screenshot({ fullPage: false, scale: 'css', type: 'png' });

  await setStyleTag(page, 'ink-probe-css', '');

  const inkA = countChangedPixelsInBbox(bugBuf, hideABuf, candidateBbox);
  const inkB = countChangedPixelsInBbox(bugBuf, hideBBuf, candidateBbox);
  return { inkA, inkB };
}

/**
 * Execute full end-to-end sample acceptance pipeline on a fresh isolated Playwright page:
 * 1. Normal baseline check (must have 0 defects) + normal screenshot
 * 2. Single or Dual (4-state: onlyA, onlyB, A+B, undoA, undoB) injection & verification
 * 3. Overlap ink verification (if text_overlap involved)
 * 4. Independent reference CSS replay on the STILL-FAULTED page + pixel-exact diff === 0 check
 * 5. Build Contract v1 target object & annotated visualization PNG
 */
async function renderAndVerifySample({
  browser,
  sampleId,
  html,
  meta,
  defectTypes, // [] | [tA] | [tA, tB]
  rule,
  thresholds = DEFAULT_THRESHOLDS,
  rng,
}) {
  const { viewport } = meta;
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: 1,
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();

  // Block all external network requests strictly
  await page.route('**/*', (route) => {
    const url = route.request().url();
    if (url.startsWith('data:') || url.startsWith('about:')) {
      return route.continue();
    }
    return route.abort('blockedbyclient');
  });

  try {
    await page.setContent(html, { waitUntil: 'load' });
    await waitLayoutStable(page);

    // ---------------------------------------------------------
    // Step 1: Normal baseline verification
    // ---------------------------------------------------------
    const normalRaw = await measureAllSlots(page);
    const normalEval = evaluateAllSlots(normalRaw, viewport, rule, thresholds, null);
    const normalDetected = detectedTypesFromEval(normalEval);

    if (normalDetected.length > 0) {
      return {
        accepted: false,
        reason: `normal_baseline_has_defect:${normalDetected.join(',')}`,
        details: { normalEval },
      };
    }

    // Also verify all 5 slots are visibly within viewport in normal state
    const normalBuf = await page.screenshot({ fullPage: false, scale: 'css', type: 'png' });

    // ---------------------------------------------------------
    // Case A: Normal (0-defect) sample
    // ---------------------------------------------------------
    if (defectTypes.length === 0) {
      const target = { defects: [] };
      const errs = validateResult(target, { width: viewport.width, height: viewport.height, rule });
      if (errs.length > 0) {
        return { accepted: false, reason: 'schema_validation_failed', details: { errs } };
      }
      return {
        accepted: true,
        imageBuf: normalBuf,
        normalBuf,
        fixedBuf: normalBuf,
        annotatedBuf: drawAnnotatedPng(normalBuf, []),
        injectCss: '',
        referenceCss: '',
        target,
        evidence: {
          id: sampleId,
          kind: 'normal',
          rule,
          viewport,
          meta,
          normalEval,
          finalEval: normalEval,
          bugDiffPixels: 0,
          recoveryDiffPixels: 0,
        },
      };
    }

    // ---------------------------------------------------------
    // Case B: Single-defect sample
    // ---------------------------------------------------------
    if (defectTypes.length === 1) {
      const tA = defectTypes[0];
      if (tA === 'element_misalignment' && rule !== 'left_group') {
        return { accepted: false, reason: 'misalignment_requires_left_group' };
      }

      const patchA = buildPatchForDefect(tA, normalRaw, meta, rng);
      await setStyleTag(page, 'inject-css-a', patchA.injectCss);

      const bugRaw = await measureAllSlots(page);
      let bugEval = evaluateAllSlots(bugRaw, viewport, rule, thresholds, null);
      const bugBuf = await page.screenshot({ fullPage: false, scale: 'css', type: 'png' });

      // Two-layer pixel ink check if text_overlap
      if (tA === 'text_overlap' && bugEval.text_overlap.detected) {
        const ink = await measureOverlapInkPixels(page, bugBuf, bugEval.text_overlap.bbox);
        bugEval = evaluateAllSlots(bugRaw, viewport, rule, thresholds, ink);
      }

      const detected = detectedTypesFromEval(bugEval);
      if (detected.length !== 1 || detected[0] !== tA) {
        return {
          accepted: false,
          reason: `single_injection_mismatch:expected=${tA},got=${detected.join(',') || 'none'}`,
          details: { slotResult: bugEval[tA], detected },
        };
      }

      const bugDiff = diffPngBuffers(normalBuf, bugBuf);
      if (bugDiff.diffPixels <= 0) {
        return { accepted: false, reason: 'no_visible_pixel_change' };
      }

      // Independent reference CSS replay on the STILL-FAULTED page (inject-css-a stays mounted!)
      await setStyleTag(page, 'reference-fix-css', patchA.fixCss, true);
      const fixedRaw = await measureAllSlots(page);
      const fixedEval = evaluateAllSlots(fixedRaw, viewport, rule, thresholds, null);
      const fixedDetected = detectedTypesFromEval(fixedEval);
      const fixedBuf = await page.screenshot({ fullPage: false, scale: 'css', type: 'png' });
      const recDiff = diffPngBuffers(normalBuf, fixedBuf);

      if (fixedDetected.length > 0) {
        return {
          accepted: false,
          reason: `recovery_failed_residual_defect:${fixedDetected.join(',')}`,
          details: { fixedEval },
        };
      }
      if (!recDiff.sameDimensions || recDiff.diffPixels !== 0) {
        return {
          accepted: false,
          reason: `recovery_pixel_mismatch:${recDiff.diffPixels}`,
          details: { recDiff },
        };
      }

      const textInfo = buildTargetText(tA, rng.int(0, 99));
      const target = {
        defects: sortDefects([
          {
            type: tA,
            bbox: bugEval[tA].bbox,
            explanation: textInfo.explanation,
            repair_advice: textInfo.repair_advice,
            css_hint: textInfo.css_hint,
          },
        ]),
      };
      const errs = validateResult(target, { width: viewport.width, height: viewport.height, rule });
      if (errs.length > 0) {
        return { accepted: false, reason: 'schema_validation_failed', details: { errs } };
      }

      return {
        accepted: true,
        imageBuf: bugBuf,
        normalBuf,
        fixedBuf,
        annotatedBuf: drawAnnotatedPng(bugBuf, target.defects),
        injectCss: patchA.injectCss,
        referenceCss: patchA.fixCss,
        target,
        evidence: {
          id: sampleId,
          kind: 'single',
          defectTypes: [tA],
          rule,
          viewport,
          meta,
          patchParams: { [tA]: patchA.params },
          finalEval: { [tA]: bugEval[tA] },
          bugDiffPixels: bugDiff.diffPixels,
          recoveryDiffPixels: recDiff.diffPixels,
        },
      };
    }

    // ---------------------------------------------------------
    // Case C: Dual-defect sample (4-state verification: onlyA, onlyB, A+B, undoA, undoB)
    // ---------------------------------------------------------
    if (defectTypes.length === 2) {
      const [tA, tB] = defectTypes;
      if ((tA === 'element_misalignment' || tB === 'element_misalignment') && rule !== 'left_group') {
        return { accepted: false, reason: 'misalignment_requires_left_group' };
      }

      const patchA = buildPatchForDefect(tA, normalRaw, meta, rng);
      const patchB = buildPatchForDefect(tB, normalRaw, meta, rng);

      // State 1: only A
      await setStyleTag(page, 'inject-css-a', patchA.injectCss);
      await setStyleTag(page, 'inject-css-b', '');
      const rawOnlyA = await measureAllSlots(page);
      const evalOnlyA = evaluateAllSlots(rawOnlyA, viewport, rule, thresholds, null);
      const detOnlyA = detectedTypesFromEval(evalOnlyA);
      const stateOnlyA = {
        detectedA: evalOnlyA[tA].detected,
        detectedB: evalOnlyA[tB].detected,
        unexpectedTypes: detOnlyA.filter((t) => t !== tA && t !== tB),
      };

      // State 2: only B
      await setStyleTag(page, 'inject-css-a', '');
      await setStyleTag(page, 'inject-css-b', patchB.injectCss);
      const rawOnlyB = await measureAllSlots(page);
      const evalOnlyB = evaluateAllSlots(rawOnlyB, viewport, rule, thresholds, null);
      const detOnlyB = detectedTypesFromEval(evalOnlyB);
      const stateOnlyB = {
        detectedA: evalOnlyB[tA].detected,
        detectedB: evalOnlyB[tB].detected,
        unexpectedTypes: detOnlyB.filter((t) => t !== tA && t !== tB),
      };

      // State 3: A + B combined (re-measure bboxes in combined state!)
      await setStyleTag(page, 'inject-css-a', patchA.injectCss);
      await setStyleTag(page, 'inject-css-b', patchB.injectCss);
      const rawAB = await measureAllSlots(page);
      let evalAB = evaluateAllSlots(rawAB, viewport, rule, thresholds, null);
      const bugBuf = await page.screenshot({ fullPage: false, scale: 'css', type: 'png' });

      if ((tA === 'text_overlap' || tB === 'text_overlap') && evalAB.text_overlap.detected) {
        const ink = await measureOverlapInkPixels(page, bugBuf, evalAB.text_overlap.bbox);
        evalAB = evaluateAllSlots(rawAB, viewport, rule, thresholds, ink);
      }

      const detAB = detectedTypesFromEval(evalAB);
      const stateAB = {
        detectedA: evalAB[tA].detected,
        detectedB: evalAB[tB].detected,
        bboxA: evalAB[tA].bbox || null,
        bboxB: evalAB[tB].bbox || null,
        unexpectedTypes: detAB.filter((t) => t !== tA && t !== tB),
      };

      // State 4a: Undo A (keep both injections mounted, apply fixA)
      await setStyleTag(page, 'reference-fix-css', patchA.fixCss);
      const rawUndoA = await measureAllSlots(page);
      const evalUndoA = evaluateAllSlots(rawUndoA, viewport, rule, thresholds, null);
      const detUndoA = detectedTypesFromEval(evalUndoA);
      const stateUndoA = {
        detectedA: evalUndoA[tA].detected,
        detectedB: evalUndoA[tB].detected,
        unexpectedTypes: detUndoA.filter((t) => t !== tA && t !== tB),
      };

      // State 4b: Undo B (keep both injections mounted, apply fixB)
      await setStyleTag(page, 'reference-fix-css', patchB.fixCss);
      const rawUndoB = await measureAllSlots(page);
      const evalUndoB = evaluateAllSlots(rawUndoB, viewport, rule, thresholds, null);
      const detUndoB = detectedTypesFromEval(evalUndoB);
      const stateUndoB = {
        detectedA: evalUndoB[tA].detected,
        detectedB: evalUndoB[tB].detected,
        unexpectedTypes: detUndoB.filter((t) => t !== tA && t !== tB),
      };

      const dualCheck = checkDualDefectStates({
        typeA: tA,
        typeB: tB,
        nodeA: patchA.nodeSlot,
        nodeB: patchB.nodeSlot,
        onlyA: stateOnlyA,
        onlyB: stateOnlyB,
        combinedAB: stateAB,
        undoA: stateUndoA,
        undoB: stateUndoB,
      });

      if (!dualCheck.ok) {
        return {
          accepted: false,
          reason: dualCheck.reason,
          details: { stateOnlyA, stateOnlyB, stateAB, stateUndoA, stateUndoB },
        };
      }

      const bugDiff = diffPngBuffers(normalBuf, bugBuf);
      if (bugDiff.diffPixels <= 0) {
        return { accepted: false, reason: 'no_visible_pixel_change' };
      }

      // Full independent reference CSS replay (both inject-css-a and inject-css-b remain mounted!)
      const combinedInjectCss = `${patchA.injectCss}\n${patchB.injectCss}`;
      const combinedFixCss = `${patchA.fixCss}\n${patchB.fixCss}`;
      await setStyleTag(page, 'reference-fix-css', combinedFixCss, true);

      const fixedRaw = await measureAllSlots(page);
      const fixedEval = evaluateAllSlots(fixedRaw, viewport, rule, thresholds, null);
      const fixedDetected = detectedTypesFromEval(fixedEval);
      const fixedBuf = await page.screenshot({ fullPage: false, scale: 'css', type: 'png' });
      const recDiff = diffPngBuffers(normalBuf, fixedBuf);

      if (fixedDetected.length > 0) {
        return {
          accepted: false,
          reason: `dual_recovery_residual_defect:${fixedDetected.join(',')}`,
          details: { fixedEval },
        };
      }
      if (!recDiff.sameDimensions || recDiff.diffPixels !== 0) {
        return {
          accepted: false,
          reason: `dual_recovery_pixel_mismatch:${recDiff.diffPixels}`,
          details: { recDiff },
        };
      }

      const textA = buildTargetText(tA, rng.int(0, 99));
      const textB = buildTargetText(tB, rng.int(0, 99));
      const target = {
        defects: sortDefects([
          {
            type: tA,
            bbox: evalAB[tA].bbox,
            explanation: textA.explanation,
            repair_advice: textA.repair_advice,
            css_hint: textA.css_hint,
          },
          {
            type: tB,
            bbox: evalAB[tB].bbox,
            explanation: textB.explanation,
            repair_advice: textB.repair_advice,
            css_hint: textB.css_hint,
          },
        ]),
      };
      const errs = validateResult(target, { width: viewport.width, height: viewport.height, rule });
      if (errs.length > 0) {
        return { accepted: false, reason: 'schema_validation_failed', details: { errs } };
      }

      return {
        accepted: true,
        imageBuf: bugBuf,
        normalBuf,
        fixedBuf,
        annotatedBuf: drawAnnotatedPng(bugBuf, target.defects),
        injectCss: combinedInjectCss,
        referenceCss: combinedFixCss,
        target,
        evidence: {
          id: sampleId,
          kind: 'dual',
          defectTypes: [tA, tB],
          nodes: { [tA]: patchA.nodeSlot, [tB]: patchB.nodeSlot },
          rule,
          viewport,
          meta,
          patchParams: { [tA]: patchA.params, [tB]: patchB.params },
          dualVerification: {
            onlyA: stateOnlyA,
            onlyB: stateOnlyB,
            combinedAB: stateAB,
            undoA: stateUndoA,
            undoB: stateUndoB,
          },
          finalEval: { [tA]: evalAB[tA], [tB]: evalAB[tB] },
          bugDiffPixels: bugDiff.diffPixels,
          recoveryDiffPixels: recDiff.diffPixels,
        },
      };
    }

    return { accepted: false, reason: `unsupported_defect_count:${defectTypes.length}` };
  } finally {
    await context.close();
  }
}

module.exports = {
  ensureWritableTmpDir,
  resolveChromiumExecutable,
  launchBrowser,
  renderAndVerifySample,
};
