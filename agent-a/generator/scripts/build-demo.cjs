#!/usr/bin/env node
'use strict';

/**
 * Build verified replay cases and normal controls for Agent C.
 * Strictly conforms to Shared Contract v1:
 * Each index item contains exactly: id, title, image, rule, normal, fixed, reference_css
 */

const fs = require('node:fs');
const path = require('node:path');
const { createRng } = require('../src/rng.cjs');
const { DEFAULT_THRESHOLDS } = require('../src/quality.cjs');
const { validateDemoCase } = require('../src/schema.cjs');
const { buildSampleHtml } = require('../src/templates.cjs');
const { launchBrowser, renderAndVerifySample } = require('../src/injector.cjs');
const gallery = require('../src/demo-pages.cjs');
const { sha256Buffer } = require('../src/hash.cjs');

const GENERATOR_ROOT = path.resolve(__dirname, '..');
const STAGE1_ROOT = path.resolve(GENERATOR_ROOT, '..');
const DEMO_ROOT = path.join(STAGE1_ROOT, 'demo', 'cases');

const DEMO_SPECS = [
  {
    id: 'case-checkout-mobile',
    title: '窄屏电商结算页（文字截断 + 低对比度）',
    familyId: 'pf01',
    viewport: { name: 'mobile_390', width: 390, height: 844, device: 'mobile' },
    lang: 'zh',
    paletteIndex: 0,
    copyIndex: 0,
    fontSizePx: 15,
    layoutFlip: false,
    rule: 'none',
    defectTypes: ['text_clipping', 'low_contrast'],
    seed: 202601,
  },
  {
    id: 'case-notice-desktop-align',
    title: '桌面公告页左对齐规则（图片拉伸 + 元素错位）',
    familyId: 'pf02',
    viewport: { name: 'desktop_1280', width: 1280, height: 800, device: 'desktop' },
    lang: 'zh',
    paletteIndex: 5,
    copyIndex: 0,
    fontSizePx: 15,
    layoutFlip: true,
    rule: 'left_group',
    defectTypes: ['image_distortion', 'element_misalignment'],
    seed: 202602,
  },
  {
    id: 'case-membership-mobile-overlap',
    title: '窄屏会员确认页（文字重叠 + 按钮文字截断）',
    familyId: 'pf01',
    viewport: { name: 'mobile_390', width: 390, height: 844, device: 'mobile' },
    lang: 'zh',
    paletteIndex: 2,
    copyIndex: 1,
    fontSizePx: 15,
    layoutFlip: true,
    rule: 'none',
    defectTypes: ['text_overlap', 'text_clipping'],
    seed: 202603,
  },
];

async function main() {
  fs.mkdirSync(DEMO_ROOT, { recursive: true });
  const { browser, browserVersion } = await launchBrowser();
  // Preserve the two original mobile screenshots used in recorded demos when requested.
  const indexItems = [];
  const specs = [...DEMO_SPECS];
  gallery.forEach((s, i) => specs.push({ ...s, seed: 202604 + i }));

  try {
    for (const spec of specs) {
      if (process.argv.includes('--keep-recordings') && spec.familyId === 'pf01') {
        const saved = JSON.parse(fs.readFileSync(path.join(DEMO_ROOT, 'index.json'), 'utf8'));
        const item = saved.find(x => x.id === spec.id);
        if (!item) throw new Error(`Missing case ${spec.id}`);
        indexItems.push(item);
        continue;
      }
      const rng = createRng(spec.seed);
      const { html, meta } = spec.template || buildSampleHtml({
        familyId: spec.familyId,
        viewport: spec.viewport,
        lang: spec.lang,
        paletteIndex: spec.paletteIndex,
        copyIndex: spec.copyIndex,
        fontSizePx: spec.fontSizePx,
        layoutFlip: spec.layoutFlip,
        rule: spec.rule,
        hardNegMode: 'none',
      });

      const res = await renderAndVerifySample({
        browser,
        sampleId: spec.id,
        html,
        meta,
        defectTypes: spec.defectTypes,
        rule: spec.rule,
        thresholds: DEFAULT_THRESHOLDS,
        rng,
      });

      if (!res.accepted) {
        throw new Error(`Demo case ${spec.id} failed acceptance: ${res.reason}`);
      }

      const caseDir = path.join(DEMO_ROOT, spec.id);
      fs.mkdirSync(caseDir, { recursive: true });

      // Neutral input image filename (never reveals defect class)
      fs.writeFileSync(path.join(caseDir, 'input.png'), res.imageBuf);
      const normal = spec.defectTypes.length === 0;
      if (!normal) {
        fs.writeFileSync(path.join(caseDir, 'normal.png'), res.normalBuf);
        fs.writeFileSync(path.join(caseDir, 'fixed.png'), res.fixedBuf);
        fs.writeFileSync(path.join(caseDir, 'annotated.png'), res.annotatedBuf);
        fs.writeFileSync(path.join(caseDir, 'inject.css'), res.injectCss, 'utf8');
        fs.writeFileSync(path.join(caseDir, 'reference.css'), res.referenceCss, 'utf8');
      }
      fs.writeFileSync(
        path.join(caseDir, 'replay_verification.json'),
        JSON.stringify(
          {
            id: spec.id,
            note: normal ? 'Normal control without injected defects.' : 'Verified reference CSS replay on a faulted page, not a model prediction.',
            familyId: spec.familyId,
            inputSha256: sha256Buffer(res.imageBuf),
            browserVersion,
            rule: spec.rule,
            width: spec.viewport.width,
            height: spec.viewport.height,
            bugDiffPixels: res.evidence.bugDiffPixels,
            recoveryDiffPixels: res.evidence.recoveryDiffPixels,
            referenceTarget: res.target,
            measurements: normal ? {} : res.evidence.finalEval,
          },
          null,
          2
        ),
        'utf8'
      );

      const indexEntry = {
        id: spec.id,
        title: spec.title,
        image: `${spec.id}/input.png`,
        rule: spec.rule,
        normal: `${spec.id}/${normal ? 'input' : 'normal'}.png`,
        fixed: `${spec.id}/${normal ? 'input' : 'fixed'}.png`,
        reference_css: normal ? '/* 正常对照，无修复补丁 */' : res.referenceCss,
      };

      const errs = validateDemoCase(indexEntry);
      if (errs.length > 0) {
        throw new Error(`Demo case schema error for ${spec.id}: ${errs.join('; ')}`);
      }
      indexItems.push(indexEntry);
      console.log(`[demo] Verified ${spec.id}: ${res.target.defects.map((d) => d.type).join(' + ')} (recovery diffPixels=${res.evidence.recoveryDiffPixels})`);
    }
  } finally {
    await browser.close();
  }

  fs.writeFileSync(path.join(DEMO_ROOT, 'index.json'), JSON.stringify(indexItems, null, 2) + '\n', 'utf8');
  console.log(`[demo] Wrote ${path.join(DEMO_ROOT, 'index.json')} (${indexItems.length} cases).`);
}

main().catch((err) => {
  console.error('[FATAL]', err);
  process.exit(1);
});
