'use strict';

/**
 * Pure geometric, WCAG 2.2 SC 1.4.3 contrast, and defect acceptance rules.
 * All thresholds are documented and configurable (calibrated on pilot/dev set).
 */

const DEFAULT_THRESHOLDS = Object.freeze({
  overlapMinWidthPx: 12,
  overlapMinHeightPx: 3,
  overlapMinAreaPx2: 48,
  overlapMinInkPixelsPerLayer: 12,
  clipMinOverflowPx: 2,
  clipMinGlyphExcessPx: 1,
  contrastNormalThreshold: 4.5,
  contrastLargeThreshold: 3.0,
  contrastSafeNormalMin: 4.6,
  contrastTargetMax: 3.8,
  distortionMinRatio: 1.25,
  distortionNormalMaxRatio: 1.06,
  alignNormalMaxDeltaPx: 2,
  alignInjectedMinDeltaPx: 24,
  minBboxWidthPx: 6,
  minBboxHeightPx: 6,
});

// ---------------------------------------------------------------------------
// WCAG 2.2 SC 1.4.3 Relative Luminance & Contrast Ratio
// ---------------------------------------------------------------------------

function parseCssColor(colorStr) {
  if (typeof colorStr !== 'string') return null;
  const s = colorStr.trim().toLowerCase();

  // Hex #rgb or #rrggbb
  const hexMatch = s.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/);
  if (hexMatch) {
    let hex = hexMatch[1];
    if (hex.length === 3) {
      hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2];
    }
    return {
      r: parseInt(hex.slice(0, 2), 16),
      g: parseInt(hex.slice(2, 4), 16),
      b: parseInt(hex.slice(4, 6), 16),
      a: 1,
    };
  }

  // rgb(r, g, b) or rgba(r, g, b, a)
  const rgbMatch = s.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/);
  if (rgbMatch) {
    return {
      r: Number(rgbMatch[1]),
      g: Number(rgbMatch[2]),
      b: Number(rgbMatch[3]),
      a: rgbMatch[4] === undefined ? 1 : Number(rgbMatch[4]),
    };
  }

  return null;
}

function srgbChannelToLinear(channel255) {
  const c = channel255 / 255;
  if (c <= 0.04045) {
    return c / 12.92;
  }
  return Math.pow((c + 0.055) / 1.055, 2.4);
}

function relativeLuminance(rgb) {
  const R = srgbChannelToLinear(rgb.r);
  const G = srgbChannelToLinear(rgb.g);
  const B = srgbChannelToLinear(rgb.b);
  return 0.2126 * R + 0.7152 * G + 0.0722 * B;
}

function contrastRatio(fgColor, bgColor) {
  const fg = typeof fgColor === 'string' ? parseCssColor(fgColor) : fgColor;
  const bg = typeof bgColor === 'string' ? parseCssColor(bgColor) : bgColor;
  if (!fg || !bg) {
    throw new Error(`Invalid color input: fg=${JSON.stringify(fgColor)}, bg=${JSON.stringify(bgColor)}`);
  }
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * WCAG 2.2 large text definition:
 * >= 18pt (24 CSS px) regular, OR >= 14pt (18.66 CSS px) bold (fontWeight >= 700).
 */
function isLargeText(fontSizePx, fontWeight) {
  const size = Number(fontSizePx);
  const weight = Number(fontWeight);
  if (size >= 24) return true;
  if (size >= 18.66 && weight >= 700) return true;
  return false;
}

function contrastThresholdForText(fontSizePx, fontWeight, thresholds = DEFAULT_THRESHOLDS) {
  return isLargeText(fontSizePx, fontWeight)
    ? thresholds.contrastLargeThreshold
    : thresholds.contrastNormalThreshold;
}

// ---------------------------------------------------------------------------
// Rectangle & Bbox Operations (bottom-right exclusive)
// ---------------------------------------------------------------------------

function rectIntersection(a, b) {
  const x1 = Math.max(a.left, b.left);
  const y1 = Math.max(a.top, b.top);
  const x2 = Math.min(a.right, b.right);
  const y2 = Math.min(a.bottom, b.bottom);
  const width = Math.max(0, x2 - x1);
  const height = Math.max(0, y2 - y1);
  return { left: x1, top: y1, right: x2, bottom: y2, width, height, area: width * height };
}

function rectUnion(rects) {
  if (!rects || rects.length === 0) return null;
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const r of rects) {
    if (r.width <= 0 || r.height <= 0) continue;
    if (r.left < left) left = r.left;
    if (r.top < top) top = r.top;
    if (r.right > right) right = r.right;
    if (r.bottom > bottom) bottom = r.bottom;
  }
  if (!Number.isFinite(left)) return null;
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}

/**
 * Quantize floating DOM rect to integer [x1, y1, x2, y2] (left/top floor, right/bottom ceil),
 * intersected with viewport [0, 0, viewportW, viewportH].
 * Rejects invisible, zero-area, or substantially out-of-bounds rects (> 25% outside viewport).
 */
function normalizeAndClampBbox(rect, viewportW, viewportH, thresholds = DEFAULT_THRESHOLDS) {
  if (!rect) return { ok: false, reason: 'missing_rect' };
  const rawW = rect.right - rect.left;
  const rawH = rect.bottom - rect.top;
  if (rawW <= 0 || rawH <= 0) {
    return { ok: false, reason: 'zero_area_raw_rect' };
  }

  const x1Raw = Math.floor(rect.left);
  const y1Raw = Math.floor(rect.top);
  const x2Raw = Math.ceil(rect.right);
  const y2Raw = Math.ceil(rect.bottom);

  const x1 = Math.max(0, Math.min(viewportW, x1Raw));
  const y1 = Math.max(0, Math.min(viewportH, y1Raw));
  const x2 = Math.max(0, Math.min(viewportW, x2Raw));
  const y2 = Math.max(0, Math.min(viewportH, y2Raw));

  if (x2 <= x1 || y2 <= y1) {
    return { ok: false, reason: 'out_of_viewport' };
  }

  const rawArea = Math.max(1, (x2Raw - x1Raw) * (y2Raw - y1Raw));
  const clampedArea = (x2 - x1) * (y2 - y1);
  if (clampedArea / rawArea < 0.75) {
    return { ok: false, reason: 'substantially_out_of_viewport' };
  }

  if (x2 - x1 < thresholds.minBboxWidthPx || y2 - y1 < thresholds.minBboxHeightPx) {
    return { ok: false, reason: 'bbox_too_small' };
  }

  return { ok: true, bbox: [x1, y1, x2, y2] };
}

function bboxIoU(a, b) {
  const x1 = Math.max(a[0], b[0]);
  const y1 = Math.max(a[1], b[1]);
  const x2 = Math.min(a[2], b[2]);
  const y2 = Math.min(a[3], b[3]);
  const interW = Math.max(0, x2 - x1);
  const interH = Math.max(0, y2 - y1);
  const interArea = interW * interH;
  if (interArea <= 0) return 0;
  const areaA = (a[2] - a[0]) * (a[3] - a[1]);
  const areaB = (b[2] - b[0]) * (b[3] - b[1]);
  return interArea / (areaA + areaB - interArea);
}

// ---------------------------------------------------------------------------
// 5 Defect Evaluators (Pure Logic — testable directly in unit tests)
// ---------------------------------------------------------------------------

/**
 * 1. text_overlap
 * Checks two lists of line rects (headingLines, bodyLines) plus optional pixel ink evidence.
 * Returns the single strongest intersecting line pair (preferring a pair of lines).
 */
function evaluateTextOverlap(measurement, viewportW, viewportH, thresholds = DEFAULT_THRESHOLDS) {
  const { linesA = [], linesB = [], inkA = null, inkB = null } = measurement || {};
  let best = null;
  let pairCount = 0;

  for (const rA of linesA) {
    for (const rB of linesB) {
      const inter = rectIntersection(rA, rB);
      if (inter.area > 0) {
        pairCount++;
        if (!best || inter.area > best.area) {
          best = inter;
        }
      }
    }
  }

  if (!best || best.area <= 0) {
    return { detected: false, reason: 'no_line_intersection', area: 0, pairCount: 0 };
  }
  if (
    best.width < thresholds.overlapMinWidthPx ||
    best.height < thresholds.overlapMinHeightPx ||
    best.area < thresholds.overlapMinAreaPx2
  ) {
    return {
      detected: false,
      reason: 'intersection_below_threshold',
      area: best.area,
      width: best.width,
      height: best.height,
      pairCount,
    };
  }

  // Pixel ink check if provided (required during rendering acceptance)
  if (inkA !== null && inkB !== null) {
    if (inkA < thresholds.overlapMinInkPixelsPerLayer || inkB < thresholds.overlapMinInkPixelsPerLayer) {
      return {
        detected: false,
        reason: 'whitespace_only_intersection',
        area: best.area,
        inkA,
        inkB,
      };
    }
  }

  const norm = normalizeAndClampBbox(best, viewportW, viewportH, {
    ...thresholds,
    minBboxHeightPx: thresholds.overlapMinHeightPx,
    minBboxWidthPx: thresholds.overlapMinWidthPx,
  });
  if (!norm.ok) {
    return { detected: false, reason: norm.reason };
  }

  return {
    detected: true,
    bbox: norm.bbox,
    metrics: {
      intersectionWidth: Number(best.width.toFixed(2)),
      intersectionHeight: Number(best.height.toFixed(2)),
      intersectionArea: Number(best.area.toFixed(2)),
      intersectingLinePairs: pairCount,
      inkPixelsA: inkA,
      inkPixelsB: inkB,
    },
  };
}

/**
 * 2. text_clipping
 * Requires scrollWidth - clientWidth >= 2, Range text end exceeds inner clip boundary,
 * overflowX is hidden/clip, and NOT intentional text-overflow: ellipsis.
 */
function evaluateTextClipping(measurement, viewportW, viewportH, thresholds = DEFAULT_THRESHOLDS) {
  const {
    scrollWidth = 0,
    clientWidth = 0,
    overflowX = 'visible',
    textOverflow = 'clip',
    clipRight = 0,
    rangeEndRight = 0,
    hasTrailingNonWhitespaceClip = true,
    buttonRect = null,
  } = measurement || {};

  if (textOverflow === 'ellipsis') {
    return { detected: false, reason: 'intentional_ellipsis_excluded' };
  }
  if (overflowX !== 'hidden' && overflowX !== 'clip') {
    return { detected: false, reason: 'overflow_not_clipped' };
  }
  const scrollOverflow = scrollWidth - clientWidth;
  if (scrollOverflow < thresholds.clipMinOverflowPx) {
    return { detected: false, reason: 'scroll_overflow_below_threshold', scrollOverflow };
  }
  const glyphExcess = rangeEndRight - clipRight;
  if (glyphExcess < thresholds.clipMinGlyphExcessPx || !hasTrailingNonWhitespaceClip) {
    return { detected: false, reason: 'no_glyph_clipped_beyond_boundary', glyphExcess };
  }

  const norm = normalizeAndClampBbox(buttonRect, viewportW, viewportH, thresholds);
  if (!norm.ok) {
    return { detected: false, reason: norm.reason };
  }

  return {
    detected: true,
    bbox: norm.bbox,
    metrics: {
      scrollWidth,
      clientWidth,
      scrollOverflow: Number(scrollOverflow.toFixed(2)),
      glyphExcessPx: Number(glyphExcess.toFixed(2)),
      overflowX,
      textOverflow,
    },
  };
}

/**
 * 3. low_contrast
 * Pure solid opaque background, regular static non-disabled non-decorative text.
 * Exact unrounded WCAG 2.2 comparison.
 */
function evaluateLowContrast(measurement, viewportW, viewportH, thresholds = DEFAULT_THRESHOLDS) {
  const {
    fgColor,
    bgColor,
    fontSizePx,
    fontWeight = 400,
    hasGradientOrImageBg = false,
    hasTransparentOverlay = false,
    isDisabledOrDecorative = false,
    lineRects = [],
  } = measurement || {};

  if (hasGradientOrImageBg || hasTransparentOverlay || isDisabledOrDecorative) {
    return { detected: false, reason: 'excluded_background_or_role' };
  }
  const fg = parseCssColor(fgColor);
  const bg = parseCssColor(bgColor);
  if (!fg || !bg || bg.a < 0.999 || fg.a < 0.999) {
    return { detected: false, reason: 'non_opaque_or_unparseable_color' };
  }

  const ratio = contrastRatio(fg, bg);
  const threshold = contrastThresholdForText(fontSizePx, fontWeight, thresholds);

  if (ratio >= threshold) {
    return {
      detected: false,
      reason: 'contrast_meets_wcag',
      ratio,
      threshold,
    };
  }

  const union = rectUnion(lineRects);
  const norm = normalizeAndClampBbox(union, viewportW, viewportH, thresholds);
  if (!norm.ok) {
    return { detected: false, reason: norm.reason, ratio, threshold };
  }

  return {
    detected: true,
    bbox: norm.bbox,
    metrics: {
      wcagContrastRatio: Number(ratio.toFixed(4)),
      wcagThreshold: threshold,
      fontSizePx,
      fontWeight,
      fgColor,
      bgColor,
    },
  };
}

/**
 * 4. image_distortion
 * Exclude contain/cover (proportional cropping). Compare rendered content box ratio
 * (border & padding subtracted) vs intrinsic naturalWidth/naturalHeight.
 * Require max(r, 1/r) >= 1.25.
 */
function evaluateImageDistortion(measurement, viewportW, viewportH, thresholds = DEFAULT_THRESHOLDS) {
  const {
    naturalWidth = 0,
    naturalHeight = 0,
    contentRect = null,
    objectFit = 'fill',
  } = measurement || {};

  if (naturalWidth <= 0 || naturalHeight <= 0 || !contentRect) {
    return { detected: false, reason: 'missing_intrinsic_or_content_dimensions' };
  }
  if (objectFit === 'contain' || objectFit === 'cover' || objectFit === 'scale-down' || objectFit === 'none') {
    return { detected: false, reason: `object_fit_${objectFit}_excluded` };
  }

  const cw = contentRect.right - contentRect.left;
  const ch = contentRect.bottom - contentRect.top;
  if (cw <= 0 || ch <= 0) {
    return { detected: false, reason: 'zero_content_box' };
  }

  const intrinsicRatio = naturalWidth / naturalHeight;
  const renderedRatio = cw / ch;
  const r = renderedRatio / intrinsicRatio;
  const distortionFactor = Math.max(r, 1 / r);

  if (distortionFactor < thresholds.distortionMinRatio) {
    return {
      detected: false,
      reason: 'distortion_below_threshold',
      distortionFactor,
    };
  }

  const norm = normalizeAndClampBbox(contentRect, viewportW, viewportH, thresholds);
  if (!norm.ok) {
    return { detected: false, reason: norm.reason, distortionFactor };
  }

  return {
    detected: true,
    bbox: norm.bbox,
    metrics: {
      naturalWidth,
      naturalHeight,
      contentWidth: Number(cw.toFixed(2)),
      contentHeight: Number(ch.toFixed(2)),
      intrinsicRatio: Number(intrinsicRatio.toFixed(4)),
      renderedRatio: Number(renderedRatio.toFixed(4)),
      distortionFactor: Number(distortionFactor.toFixed(4)),
      objectFit,
    },
  };
}

/**
 * 5. element_misalignment
 * ONLY valid when rule === 'left_group'.
 * Normal state: title, body, button left edges within <= 2px.
 * Injected state: button left offset >= 24px, no sibling collision, within viewport.
 */
function evaluateElementMisalignment(measurement, viewportW, viewportH, rule, thresholds = DEFAULT_THRESHOLDS) {
  if (rule !== 'left_group') {
    return { detected: false, reason: 'rule_does_not_require_left_group' };
  }

  const {
    titleRect = null,
    bodyRect = null,
    buttonRect = null,
    siblingRects = [],
  } = measurement || {};

  if (!titleRect || !bodyRect || !buttonRect) {
    return { detected: false, reason: 'missing_group_rects' };
  }

  const refSpan = Math.abs(titleRect.left - bodyRect.left);
  if (refSpan > thresholds.alignNormalMaxDeltaPx) {
    return { detected: false, reason: 'reference_title_body_not_aligned', refSpan };
  }

  const refLeft = (titleRect.left + bodyRect.left) / 2;
  const deltaPx = Math.abs(buttonRect.left - refLeft);

  if (deltaPx < thresholds.alignInjectedMinDeltaPx) {
    return { detected: false, reason: 'offset_below_threshold', deltaPx };
  }

  // Ensure moved button does not collide with siblings (title, body, or other neighbors)
  for (const sib of [titleRect, bodyRect, ...siblingRects]) {
    const inter = rectIntersection(buttonRect, sib);
    if (inter.area > 0) {
      return { detected: false, reason: 'button_collides_with_sibling', collisionArea: inter.area };
    }
  }

  // Must remain fully inside viewport (not clipped by viewport edge)
  if (
    buttonRect.left < 0 ||
    buttonRect.top < 0 ||
    buttonRect.right > viewportW ||
    buttonRect.bottom > viewportH
  ) {
    return { detected: false, reason: 'moved_button_out_of_viewport' };
  }

  const norm = normalizeAndClampBbox(buttonRect, viewportW, viewportH, thresholds);
  if (!norm.ok) {
    return { detected: false, reason: norm.reason };
  }

  return {
    detected: true,
    bbox: norm.bbox,
    metrics: {
      referenceLeft: Number(refLeft.toFixed(2)),
      buttonLeft: Number(buttonRect.left.toFixed(2)),
      deltaPx: Number(deltaPx.toFixed(2)),
    },
  };
}

/**
 * Dual-defect interference checker:
 * Ensures 4-state verification passes (onlyA, onlyB, combinedAB, undoA, undoB),
 * distinct target nodes, no unintended third defect, and combined bboxes do not overlap/occlude.
 */
function checkDualDefectStates({ typeA, typeB, nodeA, nodeB, onlyA, onlyB, combinedAB, undoA, undoB }) {
  if (typeA === typeB) {
    return { ok: false, reason: 'dual_same_defect_type' };
  }
  if (!nodeA || !nodeB || nodeA === nodeB) {
    return { ok: false, reason: 'dual_must_use_distinct_nodes' };
  }
  if (!onlyA || !onlyA.detectedA || onlyA.detectedB || onlyA.unexpectedTypes.length > 0) {
    return { ok: false, reason: 'dual_onlyA_state_failed' };
  }
  if (!onlyB || !onlyB.detectedB || onlyB.detectedA || onlyB.unexpectedTypes.length > 0) {
    return { ok: false, reason: 'dual_onlyB_state_failed' };
  }
  if (!combinedAB || !combinedAB.detectedA || !combinedAB.detectedB || combinedAB.unexpectedTypes.length > 0) {
    return { ok: false, reason: 'dual_combined_state_failed' };
  }
  if (!undoA || undoA.detectedA || !undoA.detectedB || undoA.unexpectedTypes.length > 0) {
    return { ok: false, reason: 'dual_undoA_state_failed' };
  }
  if (!undoB || !undoB.detectedA || undoB.detectedB || undoB.unexpectedTypes.length > 0) {
    return { ok: false, reason: 'dual_undoB_state_failed' };
  }

  // Ensure combined bboxes do not intersect/occlude each other
  const bA = combinedAB.bboxA;
  const bB = combinedAB.bboxB;
  if (!bA || !bB) {
    return { ok: false, reason: 'dual_missing_combined_bbox' };
  }
  const interX = Math.max(0, Math.min(bA[2], bB[2]) - Math.max(bA[0], bB[0]));
  const interY = Math.max(0, Math.min(bA[3], bB[3]) - Math.max(bA[1], bB[1]));
  if (interX * interY > 0) {
    return { ok: false, reason: 'dual_bboxes_overlap_or_occlude' };
  }

  return { ok: true };
}

module.exports = {
  DEFAULT_THRESHOLDS,
  parseCssColor,
  srgbChannelToLinear,
  relativeLuminance,
  contrastRatio,
  isLargeText,
  contrastThresholdForText,
  rectIntersection,
  rectUnion,
  normalizeAndClampBbox,
  bboxIoU,
  evaluateTextOverlap,
  evaluateTextClipping,
  evaluateLowContrast,
  evaluateImageDistortion,
  evaluateElementMisalignment,
  checkDualDefectStates,
};
