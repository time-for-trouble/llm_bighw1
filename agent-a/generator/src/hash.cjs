'use strict';

const crypto = require('node:crypto');

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function sha256String(str) {
  return crypto.createHash('sha256').update(String(str), 'utf8').digest('hex');
}

/**
 * Compute 64-bit dHash (difference hash) on an RGBA pixel buffer (PNGJS format).
 * Downsamples to 9x8 grayscale via area averaging, compares adjacent horizontal pixels.
 * Returns 16-char lowercase hex string.
 */
function computeDHashFromRgba(data, width, height) {
  const gw = 9;
  const gh = 8;
  const gray = new Float64Array(gw * gh);

  for (let gy = 0; gy < gh; gy++) {
    const y0 = Math.floor((gy * height) / gh);
    const y1 = Math.max(y0 + 1, Math.floor(((gy + 1) * height) / gh));
    for (let gx = 0; gx < gw; gx++) {
      const x0 = Math.floor((gx * width) / gw);
      const x1 = Math.max(x0 + 1, Math.floor(((gx + 1) * width) / gw));
      let sum = 0;
      let count = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const idx = (y * width + x) * 4;
          const lum = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
          sum += lum;
          count++;
        }
      }
      gray[gy * gw + gx] = count > 0 ? sum / count : 0;
    }
  }

  let bits = 0n;
  for (let gy = 0; gy < gh; gy++) {
    for (let gx = 0; gx < 8; gx++) {
      const left = gray[gy * gw + gx];
      const right = gray[gy * gw + gx + 1];
      bits = (bits << 1n) | (left > right ? 1n : 0n);
    }
  }
  return bits.toString(16).padStart(16, '0');
}

function hammingDistanceHex64(h1, h2) {
  let x = BigInt('0x' + h1) ^ BigInt('0x' + h2);
  let dist = 0;
  while (x > 0n) {
    dist += Number(x & 1n);
    x >>= 1n;
  }
  return dist;
}

/**
 * Audit a list of sample records ({ id, split, family, sha256, dhash }) for:
 * 1. Exact SHA-256 duplicates (within or across splits)
 * 2. Cross-split family leakage
 * 3. Cross-split perceptual near-duplicates (Hamming distance <= nearThreshold)
 */
function auditDuplicatesAndLeakage(records, nearThreshold = 5) {
  const bySha = new Map();
  const exactDuplicates = [];
  const familySplits = new Map();

  for (const r of records) {
    if (bySha.has(r.sha256)) {
      exactDuplicates.push({
        sha256: r.sha256,
        first: bySha.get(r.sha256),
        duplicate: { id: r.id, split: r.split, family: r.family },
      });
    } else {
      bySha.set(r.sha256, { id: r.id, split: r.split, family: r.family });
    }
    if (!familySplits.has(r.family)) {
      familySplits.set(r.family, new Set());
    }
    familySplits.get(r.family).add(r.split);
  }

  const familyLeakage = [];
  for (const [family, splits] of familySplits.entries()) {
    if (splits.size > 1) {
      familyLeakage.push({ family, splits: Array.from(splits).sort() });
    }
  }

  // Compare cross-split dHashes
  const crossSplitNearDuplicates = [];
  for (let i = 0; i < records.length; i++) {
    const a = records[i];
    if (!a.dhash) continue;
    for (let j = i + 1; j < records.length; j++) {
      const b = records[j];
      if (!b.dhash || a.split === b.split) continue;
      const dist = hammingDistanceHex64(a.dhash, b.dhash);
      if (dist <= nearThreshold) {
        crossSplitNearDuplicates.push({
          a: { id: a.id, split: a.split, family: a.family },
          b: { id: b.id, split: b.split, family: b.family },
          hammingDistance: dist,
        });
      }
    }
  }

  return {
    exactDuplicates,
    familyLeakage,
    crossSplitNearDuplicates,
    ok: exactDuplicates.length === 0 && familyLeakage.length === 0 && crossSplitNearDuplicates.length === 0,
  };
}

module.exports = {
  sha256Buffer,
  sha256String,
  computeDHashFromRgba,
  hammingDistanceHex64,
  auditDuplicatesAndLeakage,
};
