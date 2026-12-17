#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createRng } = require('../src/rng.cjs');
const { DEFECT_TYPES, validateJsonlRow } = require('../src/schema.cjs');
const { DEFAULT_THRESHOLDS } = require('../src/quality.cjs');
const { sha256Buffer, sha256String, computeDHashFromRgba, auditDuplicatesAndLeakage } = require('../src/hash.cjs');
const { decodePng } = require('../src/png-utils.cjs');
const { getAllFamilies, getFamily, buildSampleHtml } = require('../src/templates.cjs');
const { launchBrowser, renderAndVerifySample } = require('../src/injector.cjs');
const {
  computeDistribution,
  renderDistributionMarkdown,
  buildContactSheetHtml,
  buildSpotCheckArtifacts,
  writeReportFile,
} = require('../src/reports.cjs');

const GENERATOR_ROOT = path.resolve(__dirname, '..');
const STAGE1_ROOT = path.resolve(GENERATOR_ROOT, '..');

function parseArgs(argv) {
  const args = {
    mode: null,
    seed: null,
    config: null,
    out: null,
    force: false,
    concurrency: null,
  };
  for (let i = 2; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--mode') args.mode = argv[++i];
    else if (k === '--seed') args.seed = Number(argv[++i]);
    else if (k === '--config') args.config = argv[++i];
    else if (k === '--out') args.out = argv[++i];
    else if (k === '--force') args.force = true;
    else if (k === '--concurrency') args.concurrency = Number(argv[++i]);
  }
  return args;
}

function allUnorderedPairs(arr) {
  const pairs = [];
  for (let i = 0; i < arr.length; i++) {
    for (let j = i + 1; j < arr.length; j++) {
      pairs.push([arr[i], arr[j]]);
    }
  }
  return pairs;
}

function writeSampleEvidence(outRoot, sampleId, res) {
  const imgDir = path.join(outRoot, 'images');
  const evDir = path.join(outRoot, 'evidence', sampleId);
  fs.mkdirSync(imgDir, { recursive: true });
  fs.mkdirSync(evDir, { recursive: true });

  fs.writeFileSync(path.join(imgDir, `${sampleId}.png`), res.imageBuf);
  fs.writeFileSync(path.join(evDir, 'normal.png'), res.normalBuf);
  fs.writeFileSync(path.join(evDir, 'fixed.png'), res.fixedBuf);
  fs.writeFileSync(path.join(evDir, 'annotated.png'), res.annotatedBuf);
  fs.writeFileSync(path.join(evDir, 'inject.css'), res.injectCss || '/* normal sample: no injection */\n', 'utf8');
  fs.writeFileSync(path.join(evDir, 'reference.css'), res.referenceCss || '/* normal sample: no patch required */\n', 'utf8');
  fs.writeFileSync(path.join(evDir, 'measurements.json'), JSON.stringify(res.evidence, null, 2), 'utf8');
}

function updateSourcesManifest() {
  const templatesPath = path.join(GENERATOR_ROOT, 'src', 'templates.cjs');
  const templatesBuf = fs.readFileSync(templatesPath);
  const templatesSha = sha256Buffer(templatesBuf);
  const families = getAllFamilies();

  const manifest = {
    version: '1.0',
    generatedAt: new Date().toISOString(),
    license: 'MIT',
    author: 'UI-Audit Team (Agent A — Original Self-Contained Templates)',
    externalAssetsUsed: false,
    notes: 'All 23 template families (2 pilot + 21 formal) and raster PNG assets are deterministically synthesized locally with zero external network fetches, zero third-party copyrighted pages, and zero login/private captures.',
    templateSourceFile: 'src/templates.cjs',
    templateSourceSha256: templatesSha,
    families: families.map((f) => ({
      id: f.id,
      split: f.split,
      name: f.name,
      domain: f.domain,
      layoutShell: f.layoutShell,
      headerStyle: f.headerStyle,
      license: 'MIT',
      sourceUrl: 'local://original-synthetic-template',
      version: '1.0.0',
      modifications: 'Original template authored for UI-Audit v1',
      definitionSha256: sha256String(JSON.stringify(f)),
    })),
  };

  const manifestPath = path.join(GENERATOR_ROOT, 'sources', 'manifest.json');
  fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
  return manifest;
}

/**
 * Build ordered job queue for pilot mode:
 * - 10 pilot samples: 2 families (pf01, pf02) x 5 defect classes = 10 (p0001..p0010)
 * - 2 integration extra samples: 1 normal (p0011) + 1 dual defect (p0012) saved in dev_extra.jsonl
 */
function buildPilotJobs(config, rng) {
  const jobs = [];
  const viewports = config.viewports;
  const families = config.families;
  let idx = 1;

  for (let fi = 0; fi < families.length; fi++) {
    const familyId = families[fi];
    for (let ti = 0; ti < DEFECT_TYPES.length; ti++) {
      const defectType = DEFECT_TYPES[ti];
      const id = `p${String(idx++).padStart(4, '0')}`;
      const viewport = viewports[(fi + ti) % viewports.length];
      const rule = defectType === 'element_misalignment' || ti === 1 ? 'left_group' : 'none';
      jobs.push({
        id,
        split: 'pilot',
        familyId,
        defectTypes: [defectType],
        viewport,
        lang: (fi + ti) % 2 === 0 ? 'zh' : 'en',
        paletteIndex: ti,
        copyIndex: fi + ti,
        fontSizePx: 15,
        layoutFlip: fi % 2 === 1,
        rule,
        hardNegMode: 'none',
        rngSeed: rng.int(1, 1e9),
      });
    }
  }

  // Dev integration extras (1 normal + 1 dual-defect), stored separately in dev_extra.jsonl
  if (config.includeDevExtras) {
    jobs.push({
      id: 'p0011',
      split: 'dev_extra',
      familyId: families[0],
      defectTypes: [],
      viewport: viewports[0],
      lang: 'zh',
      paletteIndex: 1,
      copyIndex: 2,
      fontSizePx: 15,
      layoutFlip: false,
      rule: 'left_group',
      hardNegMode: 'light_compliant',
      rngSeed: rng.int(1, 1e9),
    });
    jobs.push({
      id: 'p0012',
      split: 'dev_extra',
      familyId: families[1],
      defectTypes: ['text_clipping', 'low_contrast'],
      viewport: viewports[1],
      lang: 'zh',
      paletteIndex: 0,
      copyIndex: 1,
      fontSizePx: 15,
      layoutFlip: false,
      rule: 'none',
      hardNegMode: 'none',
      rngSeed: rng.int(1, 1e9),
    });
  }

  return jobs;
}

/**
 * Build deterministic job schedule for v1 dataset:
 * 21 families (15 train, 3 val, 3 test) x 100 samples = 2,100 samples.
 * Per family:
 * - 30 normal (includes controlled hard negatives & mixed rule: none / left_group)
 * - 50 single (10 per each of 5 classes)
 * - 20 dual (2 per each of 10 unordered pairs)
 * Balanced 50% mobile / 50% desktop, bilingual zh/en, varied themes/copies/fontSize/flip.
 */
function buildV1Jobs(config, rng) {
  const jobs = [];
  const viewports = config.viewports;
  const mobileVps = viewports.filter((v) => v.device === 'mobile');
  const desktopVps = viewports.filter((v) => v.device === 'desktop');
  const pairs = allUnorderedPairs(DEFECT_TYPES); // 10 pairs
  const hardNegModes = ['ellipsis', 'light_compliant', 'cover_crop', 'centered_btn_no_rule'];

  let seq = 1;
  const splitOrder = ['train', 'val', 'test'];

  for (const split of splitOrder) {
    const familyIds = config.splits[split] || [];
    for (const familyId of familyIds) {
      const famRng = rng.fork(`family:${familyId}`);
      const specs = [];

      // 1. 30 normal samples
      for (let i = 0; i < config.perFamilyPlan.normal; i++) {
        let hardNegMode = 'none';
        let rule = i % 3 === 0 ? 'left_group' : 'none';
        if (i < 16) {
          hardNegMode = hardNegModes[i % hardNegModes.length];
          if (hardNegMode === 'centered_btn_no_rule') rule = 'none';
        }
        specs.push({ defectTypes: [], rule, hardNegMode });
      }

      // 2. 50 single-defect samples (10 per class)
      for (const t of DEFECT_TYPES) {
        for (let i = 0; i < config.perFamilyPlan.singlePerClass; i++) {
          const rule = t === 'element_misalignment' ? 'left_group' : (i % 3 === 0 ? 'left_group' : 'none');
          specs.push({ defectTypes: [t], rule, hardNegMode: 'none' });
        }
      }

      // 3. 20 dual-defect samples (2 per unordered pair)
      for (const pair of pairs) {
        for (let i = 0; i < config.perFamilyPlan.dualPerPair; i++) {
          const hasMisalign = pair.includes('element_misalignment');
          const rule = hasMisalign ? 'left_group' : (i % 2 === 0 ? 'left_group' : 'none');
          specs.push({ defectTypes: pair.slice(), rule, hardNegMode: 'none' });
        }
      }

      // Shuffle specs deterministically so sample IDs d0001..d2100 never correlate with defect class!
      const shuffledSpecs = famRng.shuffle(specs);

      for (let i = 0; i < shuffledSpecs.length; i++) {
        const spec = shuffledSpecs[i];
        const isMobile = i % 2 === 0;
        const vpPool = isMobile ? mobileVps : desktopVps;
        const viewport = vpPool[Math.floor(i / 2) % vpPool.length];
        const lang = i % 5 < 3 ? 'zh' : 'en'; // 60% zh, 40% en
        const paletteIndex = i % 4;
        const copyIndex = Math.floor(i / 4);
        const fontSizePx = 14 + (i % 4); // 14, 15, 16, 17 px
        const layoutFlip = (Math.floor(i / 2) % 2) === 1;

        jobs.push({
          id: `d${String(seq++).padStart(4, '0')}`,
          split,
          familyId,
          defectTypes: spec.defectTypes,
          viewport,
          lang,
          paletteIndex,
          copyIndex,
          fontSizePx,
          layoutFlip,
          rule: spec.rule,
          hardNegMode: spec.hardNegMode,
          rngSeed: famRng.int(1, 1e9),
        });
      }
    }
  }

  return jobs;
}

async function runPool(items, concurrency, workerFn) {
  const results = new Array(items.length);
  let cursor = 0;

  async function worker() {
    while (true) {
      const myIdx = cursor++;
      if (myIdx >= items.length) return;
      results[myIdx] = await workerFn(items[myIdx], myIdx);
    }
  }

  const workers = [];
  for (let w = 0; w < Math.max(1, concurrency); w++) {
    workers.push(worker());
  }
  await Promise.all(workers);
  return results;
}

async function main() {
  const args = parseArgs(process.argv);
  const configPath = path.resolve(GENERATOR_ROOT, args.config || 'config/v1.json');
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));

  const mode = args.mode || config.mode || 'v1';
  const seed = Number.isFinite(args.seed) && args.seed !== null ? args.seed : (config.seed || 42);
  const thresholds = { ...DEFAULT_THRESHOLDS, ...(config.thresholds || {}) };
  const concurrency = args.concurrency || config.concurrency || 6;

  // Determine output directory; protect existing frozen v1 dataset unless --force is explicit
  let outRoot = path.resolve(GENERATOR_ROOT, args.out || config.outputDir || '../data/v1');
  if (mode === 'v1' && fs.existsSync(path.join(outRoot, 'splits.json')) && !args.force) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    outRoot = path.resolve(GENERATOR_ROOT, `../data/v1_run_${stamp}`);
    console.log(`[guard] Frozen dataset detected at target path. Writing to new version dir: ${outRoot}`);
    console.log(`[guard] Pass --force to overwrite an existing directory explicitly.`);
  }
  fs.mkdirSync(outRoot, { recursive: true });

  const rng = createRng(seed);
  const jobs = mode === 'pilot' ? buildPilotJobs(config, rng) : buildV1Jobs(config, rng);
  console.log(`[generate] mode=${mode}, seed=${seed}, totalJobs=${jobs.length}, concurrency=${concurrency}, out=${outRoot}`);

  const manifest = updateSourcesManifest();
  const { browser, browserVersion, executableSource } = await launchBrowser();
  console.log(`[browser] Chromium ${browserVersion} (${executableSource})`);

  const rejections = [];
  const acceptedRecords = [];
  const seenSha256 = new Set();
  let completed = 0;
  const startMs = Date.now();

  try {
    const results = await runPool(jobs, concurrency, async (job) => {
      const maxAttempts = 4;
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const attemptRng = createRng(job.rngSeed + attempt * 7919);
        const { html, meta } = buildSampleHtml({
          familyId: job.familyId,
          viewport: job.viewport,
          lang: attempt === 0 ? job.lang : (job.lang === 'zh' ? 'en' : 'zh'),
          paletteIndex: job.paletteIndex + attempt,
          copyIndex: job.copyIndex + attempt,
          fontSizePx: job.fontSizePx,
          layoutFlip: attempt % 2 === 0 ? job.layoutFlip : !job.layoutFlip,
          rule: job.rule,
          hardNegMode: job.hardNegMode,
        });

        const res = await renderAndVerifySample({
          browser,
          sampleId: job.id,
          html,
          meta,
          defectTypes: job.defectTypes,
          rule: job.rule,
          thresholds,
          rng: attemptRng,
        });

        if (!res.accepted) {
          rejections.push({
            id: job.id,
            split: job.split,
            family: job.familyId,
            attempt,
            defectTypes: job.defectTypes,
            viewport: `${job.viewport.width}x${job.viewport.height}`,
            rule: job.rule,
            reason: res.reason,
          });
          continue;
        }

        const imgSha = sha256Buffer(res.imageBuf);
        if (seenSha256.has(imgSha)) {
          rejections.push({
            id: job.id,
            split: job.split,
            family: job.familyId,
            attempt,
            defectTypes: job.defectTypes,
            viewport: `${job.viewport.width}x${job.viewport.height}`,
            rule: job.rule,
            reason: 'exact_sha256_duplicate_retried',
          });
          continue;
        }
        seenSha256.add(imgSha);

        const decoded = decodePng(res.imageBuf);
        const dhash = computeDHashFromRgba(decoded.data, decoded.width, decoded.height);

        const row = {
          id: job.id,
          family: job.familyId,
          image: `images/${job.id}.png`,
          width: job.viewport.width,
          height: job.viewport.height,
          rule: job.rule,
          target: res.target,
        };

        const rowErrors = validateJsonlRow(row);
        if (rowErrors.length > 0) {
          rejections.push({
            id: job.id,
            split: job.split,
            family: job.familyId,
            attempt,
            defectTypes: job.defectTypes,
            reason: `row_validation_failed:${rowErrors.join('; ')}`,
          });
          continue;
        }

        writeSampleEvidence(outRoot, job.id, res);
        completed++;
        if (completed % 100 === 0 || completed === jobs.length) {
          const sec = ((Date.now() - startMs) / 1000).toFixed(1);
          console.log(`[progress] ${completed}/${jobs.length} accepted (${sec}s elapsed, ${rejections.length} rejections)`);
        }

        return {
          id: job.id,
          split: job.split,
          family: job.familyId,
          lang: meta.lang,
          sha256: imgSha,
          dhash,
          row,
        };
      }

      console.error(`[WARN] Sample ${job.id} (${job.familyId}, ${job.defectTypes.join('+')}) failed after ${maxAttempts} attempts`);
      return null;
    });

    for (const r of results) {
      if (r) acceptedRecords.push(r);
    }
  } finally {
    await browser.close();
  }

  // Sort deterministically by ID
  acceptedRecords.sort((a, b) => a.id.localeCompare(b.id));

  const reportsDir = path.join(STAGE1_ROOT, 'reports', 'data');
  fs.mkdirSync(reportsDir, { recursive: true });
  const dataRelFromReport = path.relative(reportsDir, outRoot).replace(/\\/g, '/');

  if (mode === 'pilot') {
    const pilotRows = acceptedRecords.filter((r) => r.split === 'pilot').map((r) => r.row);
    const devExtraRows = acceptedRecords.filter((r) => r.split === 'dev_extra').map((r) => r.row);

    fs.writeFileSync(
      path.join(outRoot, 'pilot.jsonl'),
      pilotRows.map((r) => JSON.stringify(r)).join('\n') + '\n',
      'utf8'
    );
    if (devExtraRows.length > 0) {
      fs.writeFileSync(
        path.join(outRoot, 'dev_extra.jsonl'),
        devExtraRows.map((r) => JSON.stringify(r)).join('\n') + '\n',
        'utf8'
      );
    }

    const contactHtml = buildContactSheetHtml({
      title: 'UI-Audit Pilot Contact Sheet（先导样例四列核对表）',
      subtitle: `共 ${pilotRows.length} 条标准先导样本（每类 2 张） + ${devExtraRows.length} 条联调加样（正常图 + 双缺陷图）。供 A/B/C 三方核对像素坐标与参考修复效果。`,
      items: [...pilotRows, ...devExtraRows],
      dataRootRelFromReport: dataRelFromReport,
    });
    writeReportFile(path.join(reportsDir, 'pilot_contact_sheet.html'), contactHtml);

    console.log(`[done] Pilot generated: ${pilotRows.length} pilot + ${devExtraRows.length} dev_extra, contact sheet saved.`);
    return;
  }

  // Formal v1 outputs: train.jsonl, val.jsonl, test.jsonl
  const splitFiles = {};
  for (const split of ['train', 'val', 'test']) {
    const rows = acceptedRecords.filter((r) => r.split === split).map((r) => r.row);
    const jsonlContent = rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
    const filePath = path.join(outRoot, `${split}.jsonl`);
    fs.writeFileSync(filePath, jsonlContent, 'utf8');
    splitFiles[`${split}.jsonl`] = {
      count: rows.length,
      sha256: sha256String(jsonlContent),
    };
  }

  // Deduplication & leakage audit
  const nearThreshold = config.nearDuplicateHammingThreshold ?? 4;
  const dedup = auditDuplicatesAndLeakage(
    acceptedRecords.map((r) => ({ id: r.id, split: r.split, family: r.family, sha256: r.sha256, dhash: r.dhash })),
    nearThreshold
  );

  // Build splits.json (frozen split record, version, seed, hashes)
  const familyToSplit = {};
  for (const [split, fams] of Object.entries(config.splits)) {
    for (const f of fams) familyToSplit[f] = split;
  }

  const splitsRecord = {
    version: config.version || '1.0',
    generatedAt: new Date().toISOString(),
    seed,
    browserVersion,
    executableSource,
    templateManifestSha256: manifest.templateSourceSha256,
    thresholds,
    splits: config.splits,
    familyToSplit,
    files: splitFiles,
    counts: {
      total: acceptedRecords.length,
      train: splitFiles['train.jsonl'].count,
      val: splitFiles['val.jsonl'].count,
      test: splitFiles['test.jsonl'].count,
      rejections: rejections.length,
    },
    dedupSummary: {
      exactDuplicates: dedup.exactDuplicates.length,
      familyLeakage: dedup.familyLeakage.length,
      crossSplitNearDuplicates: dedup.crossSplitNearDuplicates.length,
      nearDuplicateHammingThreshold: nearThreshold,
    },
    images: Object.fromEntries(
      acceptedRecords.map((r) => [
        r.id,
        { split: r.split, family: r.family, sha256: r.sha256, dhash: r.dhash },
      ])
    ),
  };

  fs.writeFileSync(path.join(outRoot, 'splits.json'), JSON.stringify(splitsRecord, null, 2), 'utf8');

  // Reports
  const dist = computeDistribution(acceptedRecords);
  const metaReport = {
    generatedAt: splitsRecord.generatedAt,
    seed,
    browserVersion,
    executableSource,
    nearDuplicateHammingThreshold: nearThreshold,
  };
  writeReportFile(path.join(reportsDir, 'summary.json'), JSON.stringify({ meta: metaReport, distribution: dist, dedupSummary: splitsRecord.dedupSummary, rejectionCount: rejections.length }, null, 2));
  writeReportFile(path.join(reportsDir, 'distribution.md'), renderDistributionMarkdown(dist, rejections, dedup, metaReport));
  writeReportFile(path.join(reportsDir, 'rejections.json'), JSON.stringify({ totalRejections: rejections.length, records: rejections }, null, 2));
  writeReportFile(path.join(reportsDir, 'dedup_report.json'), JSON.stringify(dedup, null, 2));

  const spot = buildSpotCheckArtifacts(acceptedRecords);
  writeReportFile(path.join(reportsDir, 'spot_check_manifest.json'), JSON.stringify(spot.manifest, null, 2));
  writeReportFile(path.join(reportsDir, 'spot_check_checklist.md'), spot.markdown);

  // Representative multi-family visual contact sheet (1 per family across all 21 families, covering all 5 classes + normal + dual)
  const sampleSheetItems = [];
  for (const famId of Object.keys(familyToSplit).sort()) {
    const famRecs = acceptedRecords.filter((r) => r.family === famId);
    const dual = famRecs.find((r) => r.row.target.defects.length === 2);
    const normal = famRecs.find((r) => r.row.target.defects.length === 0);
    if (dual) sampleSheetItems.push(dual.row);
    if (normal) sampleSheetItems.push(normal.row);
  }
  const sampleSheetHtml = buildContactSheetHtml({
    title: 'UI-Audit v1 Dataset Representative Contact Sheet（21 家族抽样四列核对表）',
    subtitle: `从全部 21 个独立模板家族（Train 15 / Val 3 / Test 3）各抽取 1 张双缺陷样本与 1 张正常样本（共 ${sampleSheetItems.length} 张），用于快速可视化检查。`,
    items: sampleSheetItems,
    dataRootRelFromReport: dataRelFromReport,
  });
  writeReportFile(path.join(reportsDir, 'sample_contact_sheet.html'), sampleSheetHtml);

  const elapsedSec = ((Date.now() - startMs) / 1000).toFixed(1);
  console.log(`[done] v1 dataset complete in ${elapsedSec}s: total=${acceptedRecords.length}, rejections=${rejections.length}, dedupOk=${dedup.ok}`);
  if (!dedup.ok) {
    console.warn(`[WARN] Dedup/leakage issues found! Check reports/data/dedup_report.json`);
  }
}

main().catch((err) => {
  console.error('[FATAL]', err);
  process.exit(1);
});
