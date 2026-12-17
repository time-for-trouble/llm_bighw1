'use strict';

/**
 * Deterministic seeded PRNG (Mulberry32) + helper utilities.
 * Ensures 100% reproducible generation for a given seed (e.g. seed = 42).
 */
function createRng(seed) {
  let state = (Number(seed) >>> 0) || 1;

  function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  function int(min, maxInclusive) {
    return Math.floor(next() * (maxInclusive - min + 1)) + min;
  }

  function pick(arr) {
    if (!arr || arr.length === 0) {
      throw new Error('Cannot pick from empty array');
    }
    return arr[Math.floor(next() * arr.length)];
  }

  function shuffle(arr) {
    const out = arr.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(next() * (i + 1));
      const tmp = out[i];
      out[i] = out[j];
      out[j] = tmp;
    }
    return out;
  }

  function fork(saltStr) {
    let h = state ^ 0x811c9dc5;
    const s = String(saltStr);
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return createRng(h || 1);
  }

  return { next, int, pick, shuffle, fork };
}

module.exports = { createRng };
