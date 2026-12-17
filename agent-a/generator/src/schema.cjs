'use strict';

/**
 * Shared Contract v1 validation for UI-Audit (A / B / C).
 */

const DEFECT_TYPES = Object.freeze([
  'text_overlap',
  'text_clipping',
  'low_contrast',
  'image_distortion',
  'element_misalignment',
]);

const DEFECT_TYPE_SET = new Set(DEFECT_TYPES);
const ALLOWED_RULES = new Set(['none', 'left_group']);
const REQUIRED_DEFECT_KEYS = ['type', 'bbox', 'explanation', 'repair_advice', 'css_hint'];
const REQUIRED_ROW_KEYS = ['id', 'family', 'image', 'width', 'height', 'rule', 'target'];
const REQUIRED_DEMO_KEYS = ['id', 'title', 'image', 'rule', 'normal', 'fixed', 'reference_css'];

// Patterns forbidden in explanation / repair_advice / css_hint per contract
const FORBIDDEN_CONTRAST_RATIO_RE = /\b\d+(?:\.\d+)?\s*[:∶]\s*1\b/;
const FORBIDDEN_VERIFIED_RE = /已验证修复|已修复验证|修复成功/;
const FORBIDDEN_SELECTOR_IN_HINT_RE = /(?:^|\s)[.#][a-zA-Z_-]|[{}\n\r]/;

function isStrictInt(v) {
  return typeof v === 'number' && Number.isInteger(v) && !Number.isNaN(v);
}

function compareDefects(a, b) {
  if (a.bbox[1] !== b.bbox[1]) return a.bbox[1] - b.bbox[1];
  if (a.bbox[0] !== b.bbox[0]) return a.bbox[0] - b.bbox[0];
  if (a.type < b.type) return -1;
  if (a.type > b.type) return 1;
  if (a.bbox[3] !== b.bbox[3]) return a.bbox[3] - b.bbox[3];
  return a.bbox[2] - b.bbox[2];
}

function sortDefects(defects) {
  return defects.slice().sort(compareDefects);
}

function validateBbox(bbox, width, height) {
  const errors = [];
  if (!Array.isArray(bbox) || bbox.length !== 4) {
    return ['bbox must be an array of 4 integers'];
  }
  const [x1, y1, x2, y2] = bbox;
  if (![x1, y1, x2, y2].every(isStrictInt)) {
    return ['bbox elements must be strict integers (no floats or booleans)'];
  }
  if (x1 < 0 || y1 < 0) {
    errors.push(`bbox has negative coordinate: [${bbox.join(',')}]`);
  }
  if (x1 >= x2 || y1 >= y2) {
    errors.push(`bbox has non-positive width/height: [${bbox.join(',')}]`);
  }
  if (x2 > width || y2 > height) {
    errors.push(`bbox [${bbox.join(',')}] exceeds image dimensions ${width}x${height}`);
  }
  return errors;
}

function validateCssHint(cssHint) {
  if (cssHint === null) return [];
  if (typeof cssHint !== 'string') {
    return ['css_hint must be a string or null'];
  }
  const trimmed = cssHint.trim();
  if (trimmed.length === 0) {
    return ['css_hint must be non-empty string or null'];
  }
  if (FORBIDDEN_SELECTOR_IN_HINT_RE.test(trimmed)) {
    return [`css_hint must be selector-less single-line declarations, got: ${trimmed}`];
  }
  const decls = trimmed.split(';').map((s) => s.trim()).filter(Boolean);
  if (decls.length === 0) {
    return ['css_hint contains no valid CSS declarations'];
  }
  for (const d of decls) {
    if (!/^[a-z-]+\s*:\s*[^:;{}]+$/i.test(d)) {
      return [`Invalid CSS declaration in css_hint: "${d}"`];
    }
  }
  return [];
}

function validateResult(result, { width, height, rule }) {
  const errors = [];
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    return ['result/target must be a JSON object'];
  }
  const topKeys = Object.keys(result);
  if (topKeys.length !== 1 || topKeys[0] !== 'defects') {
    errors.push(`target must have only top-level key "defects", got [${topKeys.join(', ')}]`);
  }
  if (!Array.isArray(result.defects)) {
    errors.push('defects must be an array');
    return errors;
  }

  for (let i = 0; i < result.defects.length; i++) {
    const d = result.defects[i];
    const prefix = `defects[${i}]`;
    if (!d || typeof d !== 'object' || Array.isArray(d)) {
      errors.push(`${prefix} must be an object`);
      continue;
    }
    const keys = Object.keys(d);
    if (keys.length !== REQUIRED_DEFECT_KEYS.length || !REQUIRED_DEFECT_KEYS.every((k) => keys.includes(k))) {
      errors.push(`${prefix} keys must be exactly [${REQUIRED_DEFECT_KEYS.join(', ')}], got [${keys.join(', ')}]`);
    }
    if (!DEFECT_TYPE_SET.has(d.type)) {
      errors.push(`${prefix}.type invalid: ${d.type}`);
    }
    if (d.type === 'element_misalignment' && rule !== 'left_group') {
      errors.push(`${prefix}.type is element_misalignment but rule is "${rule}" (requires "left_group")`);
    }
    for (const err of validateBbox(d.bbox, width, height)) {
      errors.push(`${prefix}.${err}`);
    }
    if (typeof d.explanation !== 'string' || d.explanation.trim().length < 4) {
      errors.push(`${prefix}.explanation must be a non-empty Chinese sentence`);
    } else {
      if (FORBIDDEN_CONTRAST_RATIO_RE.test(d.explanation)) {
        errors.push(`${prefix}.explanation must not fabricate or cite exact contrast ratios: "${d.explanation}"`);
      }
      if (FORBIDDEN_VERIFIED_RE.test(d.explanation)) {
        errors.push(`${prefix}.explanation must not claim verified fix`);
      }
    }
    if (typeof d.repair_advice !== 'string' || d.repair_advice.trim().length < 4) {
      errors.push(`${prefix}.repair_advice must be a non-empty Chinese sentence`);
    } else if (FORBIDDEN_CONTRAST_RATIO_RE.test(d.repair_advice)) {
      errors.push(`${prefix}.repair_advice must not cite exact measured contrast ratios`);
    }
    for (const err of validateCssHint(d.css_hint)) {
      errors.push(`${prefix}.${err}`);
    }
  }

  // Verify sorting order (y1, x1, type)
  for (let i = 1; i < result.defects.length; i++) {
    const prev = result.defects[i - 1];
    const cur = result.defects[i];
    if (prev && cur && Array.isArray(prev.bbox) && Array.isArray(cur.bbox)) {
      if (compareDefects(prev, cur) > 0) {
        errors.push(`defects not sorted by (y1, x1, type) at index ${i}`);
      }
    }
  }

  return errors;
}

function filenameLeaksDefectType(imageRelPath) {
  const lower = String(imageRelPath || '').toLowerCase();
  const forbiddenTokens = [
    'overlap', 'clip', 'contrast', 'distort', 'misalign', 'align',
    'defect', 'bug', 'normal', 'clean', 'dual', 'single',
  ];
  return forbiddenTokens.some((tok) => lower.includes(tok));
}

function validateJsonlRow(row) {
  const errors = [];
  if (!row || typeof row !== 'object' || Array.isArray(row)) {
    return ['row must be a JSON object'];
  }
  const keys = Object.keys(row);
  if (keys.length !== REQUIRED_ROW_KEYS.length || !REQUIRED_ROW_KEYS.every((k) => keys.includes(k))) {
    errors.push(`row keys must be exactly [${REQUIRED_ROW_KEYS.join(', ')}], got [${keys.join(', ')}]`);
  }
  if (typeof row.id !== 'string' || !/^[a-z0-9_-]+$/i.test(row.id)) {
    errors.push(`invalid id: ${row.id}`);
  }
  if (typeof row.family !== 'string' || !/^[a-z0-9_-]+$/i.test(row.family)) {
    errors.push(`invalid family: ${row.family}`);
  }
  if (typeof row.image !== 'string' || !row.image.startsWith('images/') || !row.image.endsWith('.png')) {
    errors.push(`image path must be relative "images/<name>.png", got: ${row.image}`);
  } else if (filenameLeaksDefectType(row.image)) {
    errors.push(`image filename must not expose defect category: ${row.image}`);
  }
  if (!isStrictInt(row.width) || row.width <= 0) {
    errors.push(`invalid width: ${row.width}`);
  }
  if (!isStrictInt(row.height) || row.height <= 0) {
    errors.push(`invalid height: ${row.height}`);
  }
  if (!ALLOWED_RULES.has(row.rule)) {
    errors.push(`invalid rule: ${row.rule}`);
  }
  if (isStrictInt(row.width) && isStrictInt(row.height) && ALLOWED_RULES.has(row.rule)) {
    errors.push(...validateResult(row.target, { width: row.width, height: row.height, rule: row.rule }));
  }
  return errors;
}

function validateDemoCase(item) {
  const errors = [];
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    return ['demo case must be an object'];
  }
  const keys = Object.keys(item);
  if (keys.length !== REQUIRED_DEMO_KEYS.length || !REQUIRED_DEMO_KEYS.every((k) => keys.includes(k))) {
    errors.push(`demo case keys must be [${REQUIRED_DEMO_KEYS.join(', ')}], got [${keys.join(', ')}]`);
  }
  if (!ALLOWED_RULES.has(item.rule)) {
    errors.push(`demo case invalid rule: ${item.rule}`);
  }
  for (const field of ['id', 'title', 'image', 'normal', 'fixed', 'reference_css']) {
    if (typeof item[field] !== 'string' || item[field].trim().length === 0) {
      errors.push(`demo case.${field} must be a non-empty string`);
    }
  }
  return errors;
}

module.exports = {
  DEFECT_TYPES,
  DEFECT_TYPE_SET,
  ALLOWED_RULES,
  REQUIRED_DEFECT_KEYS,
  REQUIRED_ROW_KEYS,
  REQUIRED_DEMO_KEYS,
  isStrictInt,
  compareDefects,
  sortDefects,
  validateBbox,
  validateCssHint,
  validateResult,
  validateJsonlRow,
  validateDemoCase,
  filenameLeaksDefectType,
};
