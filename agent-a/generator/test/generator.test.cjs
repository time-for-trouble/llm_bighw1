'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  contrastRatio,
  isLargeText,
  normalizeAndClampBbox,
  evaluateTextOverlap,
  evaluateTextClipping,
  evaluateLowContrast,
  evaluateImageDistortion,
  evaluateElementMisalignment,
  checkDualDefectStates,
} = require('../src/quality.cjs');
const {
  sortDefects,
  validateBbox,
  validateJsonlRow,
  validateResult,
  validateDemoCase,
  filenameLeaksDefectType,
} = require('../src/schema.cjs');
const {
  computeDHashFromRgba,
  hammingDistanceHex64,
  auditDuplicatesAndLeakage,
} = require('../src/hash.cjs');
const {
  makeSyntheticPngDataUri,
  decodePng,
  diffPngBuffers,
  drawAnnotatedPng,
} = require('../src/png-utils.cjs');

describe('WCAG 2.2 SC 1.4.3 Contrast Calculations', () => {
  it('computes black vs white contrast as exactly 21:1', () => {
    const r1 = contrastRatio('#000000', '#ffffff');
    const r2 = contrastRatio('rgb(255, 255, 255)', 'rgb(0, 0, 0)');
    assert.ok(Math.abs(r1 - 21) < 1e-6, `Expected 21, got ${r1}`);
    assert.ok(Math.abs(r2 - 21) < 1e-6, `Expected 21, got ${r2}`);
  });

  it('computes identical color contrast as exactly 1:1', () => {
    const r = contrastRatio('#3b82f6', '#3b82f6');
    assert.ok(Math.abs(r - 1) < 1e-9, `Expected 1, got ${r}`);
  });

  it('distinguishes both sides of 4.5:1 normal threshold and 3.0:1 large threshold without rounding', () => {
    // On #ffffff: #767676 is ~4.54:1 (PASS), #777777 is ~4.48:1 (FAIL)
    const passNormal = contrastRatio('#767676', '#ffffff');
    const failNormal = contrastRatio('#777777', '#ffffff');
    assert.ok(passNormal >= 4.5, `Expected #767676 >= 4.5, got ${passNormal}`);
    assert.ok(failNormal < 4.5, `Expected #777777 < 4.5, got ${failNormal}`);

    const lineRects = [{ left: 20, top: 20, right: 200, bottom: 42, width: 180, height: 22 }];
    const evPass = evaluateLowContrast(
      { fgColor: '#767676', bgColor: '#ffffff', fontSizePx: 15, fontWeight: 400, lineRects },
      1000,
      600
    );
    const evFail = evaluateLowContrast(
      { fgColor: '#777777', bgColor: '#ffffff', fontSizePx: 15, fontWeight: 400, lineRects },
      1000,
      600
    );
    assert.equal(evPass.detected, false);
    assert.equal(evFail.detected, true);

    // Large text: #949494 on #ffffff is ~3.03:1 (PASS for >=24px), #959595 is ~2.99:1 (FAIL)
    assert.equal(isLargeText(24, 400), true);
    assert.equal(isLargeText(19, 700), true);
    assert.equal(isLargeText(16, 400), false);

    const evLargePass = evaluateLowContrast(
      { fgColor: '#949494', bgColor: '#ffffff', fontSizePx: 24, fontWeight: 400, lineRects },
      1000,
      600
    );
    const evLargeFail = evaluateLowContrast(
      { fgColor: '#959595', bgColor: '#ffffff', fontSizePx: 24, fontWeight: 400, lineRects },
      1000,
      600
    );
    assert.equal(evLargePass.detected, false);
    assert.equal(evLargeFail.detected, true);
  });

  it('excludes gradient/image/transparent/disabled text from low_contrast', () => {
    const lineRects = [{ left: 20, top: 20, right: 200, bottom: 42, width: 180, height: 22 }];
    const evGrad = evaluateLowContrast(
      { fgColor: '#cccccc', bgColor: '#ffffff', fontSizePx: 15, fontWeight: 400, hasGradientOrImageBg: true, lineRects },
      1000,
      600
    );
    assert.equal(evGrad.detected, false);
    assert.equal(evGrad.reason, 'excluded_background_or_role');
  });
});

describe('Text Overlap Evaluator', () => {
  it('rejects just-touching text lines (zero intersection area)', () => {
    const res = evaluateTextOverlap(
      {
        linesA: [{ left: 40, top: 100, right: 300, bottom: 124, width: 260, height: 24 }],
        linesB: [{ left: 40, top: 124, right: 300, bottom: 148, width: 260, height: 24 }],
        inkA: 50,
        inkB: 50,
      },
      1000,
      600
    );
    assert.equal(res.detected, false);
    assert.equal(res.reason, 'no_line_intersection');
  });

  it('rejects whitespace-only intersection when one layer has insufficient ink pixels', () => {
    const res = evaluateTextOverlap(
      {
        linesA: [{ left: 40, top: 100, right: 300, bottom: 124, width: 260, height: 24 }],
        linesB: [{ left: 40, top: 112, right: 300, bottom: 136, width: 260, height: 24 }],
        inkA: 120,
        inkB: 3, // whitespace only on layer B
      },
      1000,
      600
    );
    assert.equal(res.detected, false);
    assert.equal(res.reason, 'whitespace_only_intersection');
  });

  it('accepts substantial intersecting text lines with verified ink in both layers', () => {
    const res = evaluateTextOverlap(
      {
        linesA: [{ left: 40.3, top: 100.2, right: 300.7, bottom: 124.8, width: 260.4, height: 24.6 }],
        linesB: [{ left: 40.3, top: 112.1, right: 280.4, bottom: 136.2, width: 240.1, height: 24.1 }],
        inkA: 95,
        inkB: 88,
      },
      1000,
      600
    );
    assert.equal(res.detected, true);
    assert.deepEqual(res.bbox, [40, 112, 281, 125]);
  });
});

describe('Text Clipping Evaluator', () => {
  it('excludes intentional text-overflow: ellipsis and visible non-clipped overflow', () => {
    const btnRect = { left: 100, top: 200, right: 220, bottom: 240, width: 120, height: 40 };

    const ellipsisRes = evaluateTextClipping(
      {
        scrollWidth: 180,
        clientWidth: 120,
        overflowX: 'hidden',
        textOverflow: 'ellipsis',
        clipRight: 208,
        rangeEndRight: 265,
        hasTrailingNonWhitespaceClip: true,
        buttonRect: btnRect,
      },
      1000,
      600
    );
    assert.equal(ellipsisRes.detected, false);
    assert.equal(ellipsisRes.reason, 'intentional_ellipsis_excluded');

    const visibleRes = evaluateTextClipping(
      {
        scrollWidth: 180,
        clientWidth: 120,
        overflowX: 'visible',
        textOverflow: 'clip',
        clipRight: 208,
        rangeEndRight: 265,
        hasTrailingNonWhitespaceClip: true,
        buttonRect: btnRect,
      },
      1000,
      600
    );
    assert.equal(visibleRes.detected, false);
    assert.equal(visibleRes.reason, 'overflow_not_clipped');
  });

  it('rejects hidden overflow without actual glyph clipping (whitespace-only overflow)', () => {
    const btnRect = { left: 100, top: 200, right: 220, bottom: 240, width: 120, height: 40 };
    const wsRes = evaluateTextClipping(
      {
        scrollWidth: 125,
        clientWidth: 120,
        overflowX: 'hidden',
        textOverflow: 'clip',
        clipRight: 208,
        rangeEndRight: 204,
        hasTrailingNonWhitespaceClip: false,
        buttonRect: btnRect,
      },
      1000,
      600
    );
    assert.equal(wsRes.detected, false);
  });

  it('detects genuine hidden overflow clipping button glyphs', () => {
    const btnRect = { left: 100, top: 200, right: 220, bottom: 240, width: 120, height: 40 };
    const res = evaluateTextClipping(
      {
        scrollWidth: 184,
        clientWidth: 120,
        overflowX: 'hidden',
        textOverflow: 'clip',
        clipRight: 208,
        rangeEndRight: 268,
        hasTrailingNonWhitespaceClip: true,
        buttonRect: btnRect,
      },
      1000,
      600
    );
    assert.equal(res.detected, true);
    assert.deepEqual(res.bbox, [100, 200, 220, 240]);
  });
});

describe('Image Distortion Evaluator', () => {
  it('excludes normal object-fit: cover proportional cropping', () => {
    const res = evaluateImageDistortion(
      {
        naturalWidth: 400,
        naturalHeight: 200,
        objectFit: 'cover',
        contentRect: { left: 50, top: 50, right: 250, bottom: 250, width: 200, height: 200 },
      },
      1000,
      600
    );
    assert.equal(res.detected, false);
    assert.equal(res.reason, 'object_fit_cover_excluded');
  });

  it('detects non-proportional fill stretching with distortion factor >= 1.25', () => {
    const res = evaluateImageDistortion(
      {
        naturalWidth: 400,
        naturalHeight: 200, // intrinsic 2.0
        objectFit: 'fill',
        contentRect: { left: 50, top: 50, right: 250, bottom: 200, width: 200, height: 150 }, // 1.333 => 2.0/1.333 = 1.5
      },
      1000,
      600
    );
    assert.equal(res.detected, true);
    assert.ok(res.metrics.distortionFactor >= 1.25);
    assert.deepEqual(res.bbox, [50, 50, 250, 200]);
  });
});

describe('Element Misalignment Evaluator', () => {
  const baseMeasurement = {
    titleRect: { left: 40, top: 100, right: 340, bottom: 126, width: 300, height: 26 },
    bodyRect: { left: 40, top: 132, right: 340, bottom: 164, width: 300, height: 32 },
    buttonRect: { left: 92, top: 180, right: 212, bottom: 220, width: 120, height: 40 },
    siblingRects: [],
  };

  it('rejects misalignment when rule is "none"', () => {
    const res = evaluateElementMisalignment(baseMeasurement, 1000, 600, 'none');
    assert.equal(res.detected, false);
    assert.equal(res.reason, 'rule_does_not_require_left_group');
  });

  it('accepts misalignment >= 24px under rule "left_group" with no sibling collision', () => {
    const res = evaluateElementMisalignment(baseMeasurement, 1000, 600, 'left_group');
    assert.equal(res.detected, true);
    assert.deepEqual(res.bbox, [92, 180, 212, 220]);
    assert.equal(res.metrics.deltaPx, 52);
  });

  it('rejects misalignment if moved button collides with a sibling element', () => {
    const res = evaluateElementMisalignment(
      {
        ...baseMeasurement,
        siblingRects: [{ left: 190, top: 175, right: 300, bottom: 230, width: 110, height: 55 }],
      },
      1000,
      600,
      'left_group'
    );
    assert.equal(res.detected, false);
    assert.equal(res.reason, 'button_collides_with_sibling');
  });
});

describe('Bbox Bounds & Dual-Injection Interference', () => {
  it('rejects out-of-bounds, inverted, and zero-area bboxes', () => {
    const outRes = normalizeAndClampBbox({ left: 950, top: 100, right: 1200, bottom: 140 }, 1000, 600);
    assert.equal(outRes.ok, false);
    assert.equal(outRes.reason, 'substantially_out_of_viewport');

    assert.ok(validateBbox([100, 200, 100, 240], 1000, 600).length > 0);
    assert.ok(validateBbox([-1, 10, 50, 50], 1000, 600).length > 0);
    assert.ok(validateBbox([10, 10, 1001, 50], 1000, 600).length > 0);
    assert.ok(validateBbox([10, 10, 100, true], 1000, 600).length > 0);
  });

  it('rejects dual-defect interference when bboxes overlap or second defect vanishes', () => {
    const overlapFail = checkDualDefectStates({
      typeA: 'text_clipping',
      typeB: 'low_contrast',
      nodeA: 'clip-btn',
      nodeB: 'contrast-text',
      onlyA: { detectedA: true, detectedB: false, unexpectedTypes: [] },
      onlyB: { detectedA: false, detectedB: true, unexpectedTypes: [] },
      combinedAB: {
        detectedA: true,
        detectedB: true,
        bboxA: [100, 200, 240, 240],
        bboxB: [200, 220, 360, 260], // overlaps bboxA!
        unexpectedTypes: [],
      },
      undoA: { detectedA: false, detectedB: true, unexpectedTypes: [] },
      undoB: { detectedA: true, detectedB: false, unexpectedTypes: [] },
    });
    assert.equal(overlapFail.ok, false);
    assert.equal(overlapFail.reason, 'dual_bboxes_overlap_or_occlude');

    const vanishFail = checkDualDefectStates({
      typeA: 'text_clipping',
      typeB: 'low_contrast',
      nodeA: 'clip-btn',
      nodeB: 'contrast-text',
      onlyA: { detectedA: true, detectedB: false, unexpectedTypes: [] },
      onlyB: { detectedA: false, detectedB: true, unexpectedTypes: [] },
      combinedAB: {
        detectedA: true,
        detectedB: false, // B disappeared under combined injection!
        bboxA: [100, 200, 240, 240],
        bboxB: null,
        unexpectedTypes: [],
      },
      undoA: { detectedA: false, detectedB: true, unexpectedTypes: [] },
      undoB: { detectedA: true, detectedB: false, unexpectedTypes: [] },
    });
    assert.equal(vanishFail.ok, false);
    assert.equal(vanishFail.reason, 'dual_combined_state_failed');
  });
});

describe('Duplicate & Cross-Split Leakage Audit', () => {
  it('flags exact SHA-256 duplicates, family leakage, and cross-split near-duplicates', () => {
    const audit = auditDuplicatesAndLeakage(
      [
        { id: 'd0001', split: 'train', family: 'f01', sha256: 'aaa', dhash: '0000000000000000' },
        { id: 'd0002', split: 'train', family: 'f01', sha256: 'aaa', dhash: 'ffffffffffffffff' }, // exact dup
        { id: 'd0003', split: 'test', family: 'f01', sha256: 'bbb', dhash: '0000000000000003' },  // family leak + near dup (dist=2)
      ],
      4
    );
    assert.equal(audit.ok, false);
    assert.equal(audit.exactDuplicates.length, 1);
    assert.equal(audit.familyLeakage.length, 1);
    assert.equal(audit.crossSplitNearDuplicates.length, 1);
    assert.equal(hammingDistanceHex64('0000000000000000', '0000000000000003'), 2);
  });

  it('computes identical dHash for identical PNGs and distinct pixels when annotated', () => {
    const asset = makeSyntheticPngDataUri({
      width: 120,
      height: 80,
      palette: ['#eef2f6', '#2563eb', '#0ea5e9', '#111827'],
      styleIndex: 0,
    });
    const decoded = decodePng(asset.buffer);
    const h1 = computeDHashFromRgba(decoded.data, decoded.width, decoded.height);
    const h2 = computeDHashFromRgba(decoded.data, decoded.width, decoded.height);
    assert.equal(h1, h2);

    const annBuf = drawAnnotatedPng(asset.buffer, [
      { type: 'image_distortion', bbox: [10, 10, 90, 60] },
    ]);
    const diff = diffPngBuffers(asset.buffer, annBuf);
    assert.ok(diff.diffPixels > 0, 'Annotated image must differ from raw unannotated image');
  });
});

describe('Contract v1 Schema Validation', () => {
  it('enforces sorting, neutral filenames, rule consistency, and forbids fabricated contrast ratios or selectors', () => {
    const validRow = {
      id: 'p0001',
      family: 'pf01',
      image: 'images/p0001.png',
      width: 1000,
      height: 600,
      rule: 'none',
      target: {
        defects: sortDefects([
          {
            type: 'text_clipping',
            bbox: [100, 240, 300, 292],
            explanation: '按钮右侧的文字被截断，可能是可用宽度不足。',
            repair_advice: '按内容扩展按钮，检查窄屏换行。',
            css_hint: 'width: auto; white-space: normal;',
          },
        ]),
      },
    };
    assert.deepEqual(validateJsonlRow(validRow), []);

    // Filename leaking defect class
    assert.equal(filenameLeaksDefectType('images/f01_text_clipping_01.png'), true);
    assert.equal(filenameLeaksDefectType('images/d0042.png'), false);

    // Forbidden exact contrast ratio in explanation
    const badContrastText = validateResult(
      {
        defects: [
          {
            type: 'low_contrast',
            bbox: [10, 10, 200, 40],
            explanation: '文字对比度仅为 2.1:1，低于标准。',
            repair_advice: '加深文字颜色。',
            css_hint: null,
          },
        ],
      },
      { width: 1000, height: 600, rule: 'none' }
    );
    assert.ok(badContrastText.length > 0);

    // Forbidden selector in css_hint
    const badSelectorHint = validateResult(
      {
        defects: [
          {
            type: 'text_clipping',
            bbox: [10, 10, 200, 40],
            explanation: '按钮文字被截断。',
            repair_advice: '放宽宽度。',
            css_hint: '.btn-primary { width: auto; }',
          },
        ],
      },
      { width: 1000, height: 600, rule: 'none' }
    );
    assert.ok(badSelectorHint.length > 0);

    // Misalignment without left_group rule
    const badRuleMisalign = validateResult(
      {
        defects: [
          {
            type: 'element_misalignment',
            bbox: [100, 200, 240, 240],
            explanation: '主按钮偏离左边缘。',
            repair_advice: '取消水平偏移。',
            css_hint: 'margin-left: 0;',
          },
        ],
      },
      { width: 1000, height: 600, rule: 'none' }
    );
    assert.ok(badRuleMisalign.length > 0);

    // Demo case schema
    assert.deepEqual(
      validateDemoCase({
        id: 'case-1',
        title: 'Demo',
        image: 'case-1/input.png',
        rule: 'none',
        normal: 'case-1/normal.png',
        fixed: 'case-1/fixed.png',
        reference_css: 'body [data-slot="clip-btn"] { width: auto; }',
      }),
      []
    );
  });
});
