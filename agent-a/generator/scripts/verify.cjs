#!/usr/bin/env node
'use strict';

/**
 * Independent Read-Only Disk Verifier for UI-Audit Agent A.
 * Usage: node scripts/verify.cjs --root ../data/v1 [--demo ../../demo/cases] [--skip-pixel-diff]
 *
 * Re-reads JSONL manifests, PNG images, evidence bundles, splits.json,
 * sources/manifest.json, and demo/cases/index.json directly from disk.
 * Exits non-zero on ANY schema, dimension, hash, leakage, duplicate, or recovery violation.
 */

const fs = require('node:fs');
const path = require('node:path');
const { validateJsonlRow, validateDemoCase } = require('../src/schema.cjs');
const { sha256Buffer, sha256String, computeDHashFromRgba, auditDuplicatesAndLeakage } = require('../src/hash.cjs');
const { decodePng, diffPngBuffers } = require('../src/png-utils.cjs');

const GENERATOR_ROOT = path.resolve(__dirname, '..');
const STAGE1_ROOT = path.resolve(GENERATOR_ROOT, '..');

function parseArgs(argv) {
  const args = {
    root: path.resolve(GENERATOR_ROOT, '../data/v1'),
    demoDir: path.resolve(STAGE1_ROOT, 'demo', 'cases'),
    manifest: path.resolve(GENERATOR_ROOT, 'sources', 'manifest.json'),
    nearThreshold: 4,
  };
  for (let i = 2; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--root') args.root = path.resolve(process.cwd(), argv[++i]);
    else if (k === '--demo') args.demoDir = path.resolve(process.cwd(), argv[++i]);
    else if (k === '--manifest') args.manifest = path.resolve(process.cwd(), argv[++i]);
    else if (k === '--near-threshold') args.nearThreshold = Number(argv[++i]);
  }
  return args;
}

function readJsonl(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const rows = [];
  const parseErrors = [];
  lines.forEach((line, idx) => {
    try {
      rows.push(JSON.parse(line));
    } catch (e) {
      parseErrors.push(`${path.basename(filePath)}:${idx + 1} invalid JSON: ${e.message}`);
    }
  });
  return { raw, rows, parseErrors };
}

function main() {
  const args = parseArgs(process.argv);
  const errors = [];
  const stats = {
    root: args.root,
    checkedSplits: {},
    checkedImages: 0,
    checkedRecoveryExactZero: 0,
    checkedAnnotatedSeparation: 0,
    checkedDemoCases: 0,
  };

  console.log(`[verify] Reading dataset root: ${args.root}`);

  if (!fs.existsSync(args.root)) {
    console.error(`[FAIL] Root directory not found: ${args.root}`);
    process.exit(1);
  }

  // 1. Check sources/manifest.json
  if (!fs.existsSync(args.manifest)) {
    errors.push(`Missing sources manifest: ${args.manifest}`);
  } else {
    const manifest = JSON.parse(fs.readFileSync(args.manifest, 'utf8'));
    if (!Array.isArray(manifest.families) || manifest.families.length < 2) {
      errors.push('sources/manifest.json has fewer than 2 families');
    }
    const tplPath = path.join(GENERATOR_ROOT, manifest.templateSourceFile || 'src/templates.cjs');
    if (!fs.existsSync(tplPath)) {
      errors.push(`Template source file missing: ${tplPath}`);
    } else {
      const actualSha = sha256Buffer(fs.readFileSync(tplPath));
      if (manifest.templateSourceSha256 && actualSha !== manifest.templateSourceSha256) {
        errors.push(`Template source SHA-256 mismatch: manifest=${manifest.templateSourceSha256}, actual=${actualSha}`);
      }
    }
  }

  // 2. Load splits.json if present
  const splitsPath = path.join(args.root, 'splits.json');
  let splitsMeta = null;
  if (fs.existsSync(splitsPath)) {
    splitsMeta = JSON.parse(fs.readFileSync(splitsPath, 'utf8'));
  }

  // 3. Verify every present JSONL file
  const jsonlSpecs = [
    { name: 'pilot.jsonl', split: 'pilot', formal: false },
    { name: 'dev_extra.jsonl', split: 'dev_extra', formal: false },
    { name: 'train.jsonl', split: 'train', formal: true },
    { name: 'val.jsonl', split: 'val', formal: true },
    { name: 'test.jsonl', split: 'test', formal: true },
  ];

  const formalAuditRecords = [];
  const allSeenIds = new Set();

  for (const spec of jsonlSpecs) {
    const fpath = path.join(args.root, spec.name);
    if (!fs.existsSync(fpath)) continue;

    const { raw, rows, parseErrors } = readJsonl(fpath);
    errors.push(...parseErrors);
    stats.checkedSplits[spec.split] = rows.length;

    // Verify JSONL file SHA-256 against splits.json
    if (spec.formal && splitsMeta && splitsMeta.files && splitsMeta.files[spec.name]) {
      const actualSha = sha256String(raw);
      if (actualSha !== splitsMeta.files[spec.name].sha256) {
        errors.push(`${spec.name} SHA-256 mismatch vs splits.json`);
      }
      if (rows.length !== splitsMeta.files[spec.name].count) {
        errors.push(`${spec.name} row count ${rows.length} != splits.json ${splitsMeta.files[spec.name].count}`);
      }
    }

    for (const row of rows) {
      if (allSeenIds.has(row.id)) {
        errors.push(`Duplicate sample ID across files: ${row.id}`);
      }
      allSeenIds.add(row.id);

      const rowErrs = validateJsonlRow(row);
      for (const e of rowErrs) {
        errors.push(`[${spec.name}:${row.id}] ${e}`);
      }

      // Check family split assignment in splits.json
      if (spec.formal && splitsMeta && splitsMeta.familyToSplit) {
        const expectedSplit = splitsMeta.familyToSplit[row.family];
        if (expectedSplit !== spec.split) {
          errors.push(`[${spec.name}:${row.id}] family ${row.family} belongs to split "${expectedSplit}", not "${spec.split}"`);
        }
      }

      // Verify image exists and dimensions match
      const imgPath = path.join(args.root, row.image);
      if (!fs.existsSync(imgPath)) {
        errors.push(`[${row.id}] Missing image file: ${imgPath}`);
        continue;
      }
      const imgBuf = fs.readFileSync(imgPath);
      const imgPng = decodePng(imgBuf);
      stats.checkedImages++;

      if (imgPng.width !== row.width || imgPng.height !== row.height) {
        errors.push(`[${row.id}] PNG dimensions ${imgPng.width}x${imgPng.height} != row ${row.width}x${row.height}`);
      }

      const imgSha = sha256Buffer(imgBuf);
      if (spec.formal && splitsMeta && splitsMeta.images && splitsMeta.images[row.id]) {
        if (splitsMeta.images[row.id].sha256 !== imgSha) {
          errors.push(`[${row.id}] Image SHA-256 mismatch vs splits.json`);
        }
      }

      if (spec.formal) {
        const dhash = computeDHashFromRgba(imgPng.data, imgPng.width, imgPng.height);
        formalAuditRecords.push({
          id: row.id,
          split: spec.split,
          family: row.family,
          sha256: imgSha,
          dhash,
        });
      }

      // Verify evidence folder & pixel-level restoration invariants
      const evDir = path.join(args.root, 'evidence', row.id);
      const reqFiles = ['normal.png', 'fixed.png', 'annotated.png', 'inject.css', 'reference.css', 'measurements.json'];
      let evComplete = true;
      for (const rf of reqFiles) {
        if (!fs.existsSync(path.join(evDir, rf))) {
          errors.push(`[${row.id}] Missing evidence file: evidence/${row.id}/${rf}`);
          evComplete = false;
        }
      }
      if (!evComplete) continue;

      const normalBuf = fs.readFileSync(path.join(evDir, 'normal.png'));
      const fixedBuf = fs.readFileSync(path.join(evDir, 'fixed.png'));
      const annotatedBuf = fs.readFileSync(path.join(evDir, 'annotated.png'));

      // Check normal.png vs fixed.png === 0 diff pixels
      const recDiff = diffPngBuffers(normalBuf, fixedBuf);
      if (!recDiff.sameDimensions || recDiff.diffPixels !== 0) {
        errors.push(`[${row.id}] Recovery pixel mismatch between normal.png and fixed.png: diffPixels=${recDiff.diffPixels}`);
      } else {
        stats.checkedRecoveryExactZero++;
      }

      const hasDefects = row.target.defects.length > 0;
      const bugDiff = diffPngBuffers(normalBuf, imgBuf);
      if (hasDefects && bugDiff.diffPixels === 0) {
        errors.push(`[${row.id}] Defect sample image is pixel-identical to normal.png!`);
      }
      if (!hasDefects && bugDiff.diffPixels !== 0) {
        errors.push(`[${row.id}] Normal sample image differs from normal.png by ${bugDiff.diffPixels} pixels!`);
      }

      // Verify raw image has NO bounding box overlay while annotated.png DOES for defect samples
      const annDiff = diffPngBuffers(imgBuf, annotatedBuf);
      if (hasDefects && annDiff.diffPixels === 0) {
        errors.push(`[${row.id}] annotated.png is identical to raw input image (missing annotation boxes)`);
      } else if (hasDefects) {
        stats.checkedAnnotatedSeparation++;
      }
    }
  }

  // 4. Formal dataset cross-split leakage, exact duplicate, and near-duplicate audit
  if (formalAuditRecords.length > 0) {
    const audit = auditDuplicatesAndLeakage(formalAuditRecords, args.nearThreshold);
    if (audit.familyLeakage.length > 0) {
      errors.push(`Cross-split family leakage detected: ${JSON.stringify(audit.familyLeakage)}`);
    }
    if (audit.exactDuplicates.length > 0) {
      errors.push(`Exact SHA-256 duplicates detected: ${audit.exactDuplicates.length}`);
    }
    if (audit.crossSplitNearDuplicates.length > 0) {
      errors.push(`Cross-split near-duplicates (Hamming <= ${args.nearThreshold}) detected: ${audit.crossSplitNearDuplicates.length}`);
    }
    stats.formalCount = formalAuditRecords.length;
    stats.familyLeakageCount = audit.familyLeakage.length;
    stats.exactDuplicateCount = audit.exactDuplicates.length;
    stats.crossSplitNearDuplicateCount = audit.crossSplitNearDuplicates.length;
  }

  // 5. Verify demo/cases/index.json if present
  const demoIndexPath = path.join(args.demoDir, 'index.json');
  if (fs.existsSync(demoIndexPath)) {
    const demoCases = JSON.parse(fs.readFileSync(demoIndexPath, 'utf8'));
    if (!Array.isArray(demoCases) || demoCases.length === 0) {
      errors.push('demo/cases/index.json must be a non-empty array');
    } else {
      for (const item of demoCases) {
        const derrs = validateDemoCase(item);
        for (const e of derrs) errors.push(`[demo:${item.id}] ${e}`);

        const imgP = path.join(args.demoDir, item.image);
        const normP = path.join(args.demoDir, item.normal);
        const fixP = path.join(args.demoDir, item.fixed);
        for (const [label, fp] of [['image', imgP], ['normal', normP], ['fixed', fixP]]) {
          if (!fs.existsSync(fp)) {
            errors.push(`[demo:${item.id}] Missing ${label} file: ${fp}`);
          }
        }
        if (fs.existsSync(normP) && fs.existsSync(fixP) && fs.existsSync(imgP)) {
          const dRec = diffPngBuffers(fs.readFileSync(normP), fs.readFileSync(fixP));
          const dBug = diffPngBuffers(fs.readFileSync(normP), fs.readFileSync(imgP));
          if (!dRec.sameDimensions || dRec.diffPixels !== 0) {
            errors.push(`[demo:${item.id}] fixed.png does not match normal.png pixel-for-pixel (diff=${dRec.diffPixels})`);
          }
          if (dBug.diffPixels === 0 && !(item.image === item.normal && item.image === item.fixed)) {
            errors.push(`[demo:${item.id}] bug image is identical to normal.png`);
          }
        }
        stats.checkedDemoCases++;
      }
    }
  }

  // Summary output
  console.log('[verify] Summary:', JSON.stringify(stats, null, 2));

  if (errors.length > 0) {
    console.error(`[FAIL] Independent verification FAILED with ${errors.length} error(s):`);
    for (const e of errors.slice(0, 50)) {
      console.error('  -', e);
    }
    if (errors.length > 50) {
      console.error(`  ... and ${errors.length - 50} more errors.`);
    }
    process.exit(1);
  }

  console.log('[PASS] Independent read-only verification PASSED with 0 errors.');
  process.exit(0);
}

main();
