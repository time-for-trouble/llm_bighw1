'use strict';

const { PNG } = require('pngjs');

function decodePng(buf) {
  return PNG.sync.read(buf);
}

function encodePng(png) {
  return PNG.sync.write(png, { colorType: 6 });
}

/**
 * Count exact pixel differences between two PNG buffers.
 * Returns { sameDimensions, widthA, heightA, widthB, heightB, diffPixels, totalPixels }.
 */
function diffPngBuffers(bufA, bufB) {
  if (Buffer.isBuffer(bufA) && Buffer.isBuffer(bufB) && bufA.equals(bufB)) {
    const a = decodePng(bufA);
    return {
      sameDimensions: true,
      widthA: a.width,
      heightA: a.height,
      widthB: a.width,
      heightB: a.height,
      diffPixels: 0,
      totalPixels: a.width * a.height,
    };
  }
  const a = decodePng(bufA);
  const b = decodePng(bufB);
  if (a.width !== b.width || a.height !== b.height) {
    return {
      sameDimensions: false,
      widthA: a.width,
      heightA: a.height,
      widthB: b.width,
      heightB: b.height,
      diffPixels: Math.max(a.width * a.height, b.width * b.height),
      totalPixels: Math.max(a.width * a.height, b.width * b.height),
    };
  }
  const totalPixels = a.width * a.height;
  let diffPixels = 0;
  const da = a.data;
  const db = b.data;
  for (let i = 0; i < da.length; i += 4) {
    if (
      da[i] !== db[i] ||
      da[i + 1] !== db[i + 1] ||
      da[i + 2] !== db[i + 2] ||
      da[i + 3] !== db[i + 3]
    ) {
      diffPixels++;
    }
  }
  return {
    sameDimensions: true,
    widthA: a.width,
    heightA: a.height,
    widthB: b.width,
    heightB: b.height,
    diffPixels,
    totalPixels,
  };
}

/**
 * Count how many pixels inside bbox [x1, y1, x2, y2] differ between bufVisible and bufHidden.
 * Used for text_overlap ink verification: hiding layer A vs keeping layer A (and same for B)
 * proves both layers actually contribute non-background ink pixels inside the intersection box.
 */
function countChangedPixelsInBbox(bufA, bufB, bbox, channelThreshold = 8) {
  const a = typeof bufA.width === 'number' ? bufA : decodePng(bufA);
  const b = typeof bufB.width === 'number' ? bufB : decodePng(bufB);
  const [x1, y1, x2, y2] = bbox;
  const cx1 = Math.max(0, Math.min(a.width, x1));
  const cy1 = Math.max(0, Math.min(a.height, y1));
  const cx2 = Math.max(0, Math.min(a.width, x2));
  const cy2 = Math.max(0, Math.min(a.height, y2));

  let changed = 0;
  for (let y = cy1; y < cy2; y++) {
    for (let x = cx1; x < cx2; x++) {
      const idx = (y * a.width + x) * 4;
      const dr = Math.abs(a.data[idx] - b.data[idx]);
      const dg = Math.abs(a.data[idx + 1] - b.data[idx + 1]);
      const db = Math.abs(a.data[idx + 2] - b.data[idx + 2]);
      if (dr >= channelThreshold || dg >= channelThreshold || db >= channelThreshold) {
        changed++;
      }
    }
  }
  return changed;
}

// ---------------------------------------------------------------------------
// Annotation Visualization (ONLY for evidence/<id>/annotated.png, NEVER images/)
// ---------------------------------------------------------------------------

const DEFECT_COLORS = {
  text_overlap: [220, 38, 38],
  text_clipping: [234, 88, 12],
  low_contrast: [147, 51, 234],
  image_distortion: [37, 99, 235],
  element_misalignment: [219, 39, 119],
};

// Minimal 5x7 bitmap digits for box numbering (#1, #2, ...)
const DIGIT_GLYPHS = {
  '1': ['010', '110', '010', '010', '111'],
  '2': ['111', '001', '111', '100', '111'],
  '3': ['111', '001', '111', '001', '111'],
  '4': ['101', '101', '111', '001', '001'],
  '5': ['111', '100', '111', '001', '111'],
};

function setPixel(png, x, y, r, g, b, a = 255) {
  if (x < 0 || y < 0 || x >= png.width || y >= png.height) return;
  const idx = (y * png.width + x) * 4;
  png.data[idx] = r;
  png.data[idx + 1] = g;
  png.data[idx + 2] = b;
  png.data[idx + 3] = a;
}

function fillRect(png, x1, y1, x2, y2, r, g, b) {
  const cx1 = Math.max(0, x1);
  const cy1 = Math.max(0, y1);
  const cx2 = Math.min(png.width, x2);
  const cy2 = Math.min(png.height, y2);
  for (let y = cy1; y < cy2; y++) {
    for (let x = cx1; x < cx2; x++) {
      setPixel(png, x, y, r, g, b, 255);
    }
  }
}

function drawRectBorder(png, bbox, color, thickness = 2) {
  const [x1, y1, x2, y2] = bbox;
  const [r, g, b] = color;
  // White outer halo for high contrast on dark or light UIs
  for (let t = 0; t < thickness + 2; t++) {
    const ox1 = x1 - 1 + t;
    const oy1 = y1 - 1 + t;
    const ox2 = x2 + 1 - t;
    const oy2 = y2 + 1 - t;
    const isColor = t >= 1 && t <= thickness;
    const cr = isColor ? r : 255;
    const cg = isColor ? g : 255;
    const cb = isColor ? b : 255;
    for (let x = ox1; x < ox2; x++) {
      setPixel(png, x, oy1, cr, cg, cb);
      setPixel(png, x, oy2 - 1, cr, cg, cb);
    }
    for (let y = oy1; y < oy2; y++) {
      setPixel(png, ox1, y, cr, cg, cb);
      setPixel(png, ox2 - 1, y, cr, cg, cb);
    }
  }
}

function drawAnnotatedPng(rawPngBuf, defects) {
  const png = decodePng(rawPngBuf);
  defects.forEach((d, idx) => {
    const color = DEFECT_COLORS[d.type] || [220, 38, 38];
    drawRectBorder(png, d.bbox, color, 2);

    // Draw numbered badge
    const badgeW = 16;
    const badgeH = 16;
    let bx = d.bbox[0];
    let by = d.bbox[1] - badgeH - 2;
    if (by < 0) by = d.bbox[1] + 2;
    if (bx + badgeW > png.width) bx = png.width - badgeW;
    fillRect(png, bx, by, bx + badgeW, by + badgeH, color[0], color[1], color[2]);

    const glyph = DIGIT_GLYPHS[String(idx + 1)] || DIGIT_GLYPHS['1'];
    for (let gy = 0; gy < glyph.length; gy++) {
      for (let gx = 0; gx < glyph[gy].length; gx++) {
        if (glyph[gy][gx] === '1') {
          fillRect(png, bx + 5 + gx * 2, by + 3 + gy * 2, bx + 7 + gx * 2, by + 5 + gy * 2, 255, 255, 255);
        }
      }
    }
  });
  return encodePng(png);
}

// ---------------------------------------------------------------------------
// Deterministic Synthetic Local PNG Generator (for <img> elements)
// Generates crisp geometric/chart/photo-style PNGs with exact naturalWidth/Height
// and circular/square landmarks so aspect-ratio distortion is unmistakably visible.
// ---------------------------------------------------------------------------

function makeSyntheticPngDataUri({ width, height, palette, styleIndex = 0 }) {
  const png = new PNG({ width, height });
  const [bgHex, accHex, acc2Hex, inkHex] = palette;

  const parseHex = (h) => [
    parseInt(h.slice(1, 3), 16),
    parseInt(h.slice(3, 5), 16),
    parseInt(h.slice(5, 7), 16),
  ];

  const bg = parseHex(bgHex);
  const acc = parseHex(accHex);
  const acc2 = parseHex(acc2Hex);
  const ink = parseHex(inkHex);

  const cx = width * 0.5;
  const cy = height * 0.5;
  const radius = Math.min(width, height) * 0.28;
  const smallR = Math.min(width, height) * 0.12;
  const gridStep = Math.max(16, Math.round(Math.min(width, height) / 8));

  for (let y = 0; y < height; y++) {
    const ty = y / Math.max(1, height - 1);
    for (let x = 0; x < width; x++) {
      const tx = x / Math.max(1, width - 1);
      // Soft gradient backdrop
      let r = Math.round(bg[0] * (1 - 0.18 * ty) + acc2[0] * (0.18 * ty));
      let g = Math.round(bg[1] * (1 - 0.18 * ty) + acc2[1] * (0.18 * ty));
      let b = Math.round(bg[2] * (1 - 0.18 * ty) + acc2[2] * (0.18 * ty));

      // Subtle square grid (makes stretching immediately visible!)
      if (x % gridStep === 0 || y % gridStep === 0) {
        r = Math.round(r * 0.92 + ink[0] * 0.08);
        g = Math.round(g * 0.92 + ink[1] * 0.08);
        b = Math.round(b * 0.92 + ink[2] * 0.08);
      }

      const mode = styleIndex % 4;
      const dx = x - cx;
      const dy = y - cy;
      const dist = Math.hypot(dx, dy);

      if (mode === 0) {
        // Concentric circular emblem + horizontal bars
        if (dist <= radius && dist >= radius * 0.72) {
          [r, g, b] = acc;
        } else if (dist < radius * 0.42) {
          [r, g, b] = acc2;
        }
        // Corner badge circle
        const d2 = Math.hypot(x - width * 0.2, y - height * 0.26);
        if (d2 <= smallR * 0.7) [r, g, b] = ink;
      } else if (mode === 1) {
        // Landscape silhouette + circular sun
        const sunDist = Math.hypot(x - width * 0.72, y - height * 0.28);
        if (sunDist <= smallR) {
          [r, g, b] = acc;
        }
        const hillY = height * (0.68 - 0.16 * Math.sin(tx * Math.PI * 1.4));
        if (y >= hillY) {
          [r, g, b] = acc2;
        }
        const hill2Y = height * (0.78 - 0.12 * Math.cos(tx * Math.PI * 2.1));
        if (y >= hill2Y) {
          [r, g, b] = ink;
        }
      } else if (mode === 2) {
        // Product / device mockup: centered square frame + circular lens
        const half = Math.min(width, height) * 0.34;
        if (Math.abs(dx) <= half && Math.abs(dy) <= half) {
          [r, g, b] = [255, 255, 255];
          if (Math.abs(dx) >= half - 4 || Math.abs(dy) >= half - 4) {
            [r, g, b] = ink;
          }
          if (dist <= half * 0.55) {
            [r, g, b] = acc;
          }
          if (dist <= half * 0.28) {
            [r, g, b] = acc2;
          }
        }
      } else {
        // Analytics chart visual + circular donut on right
        const donutX = width * 0.7;
        const donutY = height * 0.5;
        const dDonut = Math.hypot(x - donutX, y - donutY);
        if (dDonut <= radius * 0.85 && dDonut >= radius * 0.45) {
          [r, g, b] = x > donutX ? acc : acc2;
        }
        // Bar chart on left
        for (let bi = 0; bi < 4; bi++) {
          const bx1 = width * (0.12 + bi * 0.09);
          const bx2 = bx1 + width * 0.055;
          const bh = height * (0.22 + ((bi * 37 + styleIndex * 13) % 5) * 0.11);
          if (x >= bx1 && x <= bx2 && y >= height * 0.82 - bh && y <= height * 0.82) {
            [r, g, b] = bi % 2 === 0 ? acc : ink;
          }
        }
      }

      // Crisp 2px inner frame border
      if (x < 2 || y < 2 || x >= width - 2 || y >= height - 2) {
        [r, g, b] = ink;
      }

      const idx = (y * width + x) * 4;
      png.data[idx] = r;
      png.data[idx + 1] = g;
      png.data[idx + 2] = b;
      png.data[idx + 3] = 255;
    }
  }

  const buf = PNG.sync.write(png);
  return {
    dataUri: 'data:image/png;base64,' + buf.toString('base64'),
    width,
    height,
    buffer: buf,
  };
}

module.exports = {
  decodePng,
  encodePng,
  diffPngBuffers,
  countChangedPixelsInBbox,
  drawAnnotatedPng,
  makeSyntheticPngDataUri,
};
