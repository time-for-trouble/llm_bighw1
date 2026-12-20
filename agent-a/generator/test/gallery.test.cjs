'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { computeDHashFromRgba, hammingDistanceHex64, sha256Buffer } = require('../src/hash.cjs');
const { decodePng } = require('../src/png-utils.cjs');

const root = path.resolve(__dirname, '../..');
const formal = path.join(root, 'data/v1');
const cases = path.join(root, 'demo/cases');

test('gallery inputs and controls are separate from the v1 train/val/test manifests', (t) => {
  const manifest = require(path.join(formal, 'splits.json'));
  const fingerprints = Object.values(manifest.images);
  const threshold = manifest.dedupSummary.nearDuplicateHammingThreshold;
  const ids = new Set();
  for (const split of ['train', 'val', 'test']) {
    const file = split + '.jsonl';
    const content = fs.readFileSync(path.join(formal, file), 'utf8').replace(/\r\n/g, '\n');
    assert.equal(sha256Buffer(content), manifest.files[file].sha256, file);
    const lines = content.trimEnd().split('\n');
    assert.equal(lines.length, manifest.files[file].count);
    for (const line of lines) {
      const { id, family } = JSON.parse(line);
      const record = manifest.images[id];
      assert.equal(record.family, family, id);
      assert.equal(record.split, split, id);
      assert.match(record.sha256, /^[a-f0-9]{64}$/);
      assert.match(record.dhash, /^[a-f0-9]{16}$/);
      ids.add(id);
    }
  }
  assert.equal(ids.size, fingerprints.length);
  const gallery = require(path.join(cases, 'index.json'));
  const inputs = [];
  let nearestInput = Infinity;
  let nearestControl = Infinity;
  for (const entry of gallery) {
    const metadata = require(path.join(cases, entry.id, 'replay_verification.json'));
    assert.ok(metadata.familyId && !manifest.familyToSplit[metadata.familyId], entry.id);
    for (const file of new Set([entry.image, entry.normal, entry.fixed])) {
      const buf = fs.readFileSync(path.join(cases, file));
      const hash = sha256Buffer(buf);
      const { data, width, height } = decodePng(buf);
      const dhash = computeDHashFromRgba(data, width, height);
      const distances = fingerprints.map(row => hammingDistanceHex64(dhash, row.dhash));
      const distance = Math.min(...distances);
      assert.ok(!fingerprints.some(row => row.sha256 === hash), file + ' matches a v1 image');
      assert.ok(distance > threshold, file + ' near a v1 image, distance ' + distance);
      if (file === entry.image) {
        assert.equal(hash, metadata.inputSha256, file);
        assert.ok(inputs.every(h => hammingDistanceHex64(dhash, h) > threshold), file + ' duplicated in gallery');
        inputs.push(dhash);
        nearestInput = Math.min(nearestInput, distance);
      } else {
        nearestControl = Math.min(nearestControl, distance);
      }
    }
  }
  t.diagnostic(`${inputs.length} gallery inputs vs ${ids.size} records. Minimum dHash distances: inputs ${nearestInput}, references ${nearestControl} (threshold ${threshold}).`);
});
