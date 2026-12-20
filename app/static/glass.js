/* Local adaptations of archisvaze/liquid-glass and gentpan/liquidglass.
 * Sources and MIT notices: vendor/liquid-glass-NOTICES.txt.
 * This module never reads or transforms the screenshot or its annotations.
 */
const opaque = matchMedia('(prefers-reduced-transparency: reduce), (forced-colors: active), (prefers-contrast: more)');
const reduced = matchMedia('(prefers-reduced-motion: reduce)');

// Sample gentpan's createSpring once so the compositor can play a short
// transform transition without a permanent animation loop or layout reads.
function springEasing() {
  let value = 0;
  let velocity = 0;
  const samples = [0];
  for (let frame = 1; frame < 24; frame++) {
    for (let step = 0; step < 2; step++) {
      velocity += (520 * (1 - value) - 38 * velocity) / 120;
      value += velocity / 120;
    }
    samples.push(value.toFixed(4));
  }
  return 'linear(' + samples.join(',') + ',1)';
}

function followSelection(group) {
  const selected = () => group.querySelector('button[aria-pressed="true"]');
  let previous = selected();
  new MutationObserver(() => {
    const next = selected();
    if (next === previous) return;
    const last = previous;
    previous = next;
    if (!next || !last || reduced.matches || opaque.matches) return;
    const before = last.getBoundingClientRect();
    const after = next.getBoundingClientRect();
    if (!before.width || !after.width || Math.abs(before.y - after.y) > 3) return;
    const shift = before.x - after.x + (before.width - after.width) / 2;
    next.style.setProperty('--lens-offset', shift + 'px');
    next.style.setProperty('--lens-stretch', before.width / after.width);
    next.classList.add('glass-travel');
    last.classList.remove('glass-travel');
  }).observe(group, { attributes: true, subtree: true, attributeFilter: ['aria-pressed'] });
}

// Archis Vaze's refraction profile for a convex circular edge, IOR 1.5.
// Tabulate the edge once; the centre has no displacement.
function refractionProfile() {
  const height = t => Math.sqrt(1 - (1 - t) ** 2);
  const eta = 1 / 1.5;
  const samples = Array.from({length: 128}, (_, i) => {
    const t = i / 128;
    const slope = (height(t + 0.0001) - height(t)) / 0.0001;
    const ny = -1 / Math.hypot(slope, 1);
    const nx = slope * ny;
    const k = eta * ny + Math.sqrt(1 - eta * eta * (1 - ny * ny));
    return -k * nx * (height(t) + 0.85) / (eta - k * ny);
  });
  const peak = Math.max(...samples);
  return samples.map(s => 127 * s / peak);
}

function displacement(width, height, profile) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const map = ctx.createImageData(width, height);
  const radius = Math.min(width, height) / 2;
  const rim = Math.min(radius * 0.42, 10);
  for (let y = 0; y < height; y++) {
    const v = Math.min(0, y + 0.5 - radius) + Math.max(0, y + 0.5 - (height - radius));
    for (let x = 0; x < width; x++) {
      const u = Math.min(0, x + 0.5 - radius) + Math.max(0, x + 0.5 - (width - radius));
      const d = Math.hypot(u, v);
      const inset = radius - d;
      const amount = inset < rim && inset >= 0 ? profile[Math.floor(inset / rim * profile.length)] / d : 0;
      const index = (y * width + x) * 4;
      map.data[index] = 128 - u * amount;
      map.data[index + 1] = 128 - v * amount;
      map.data[index + 3] = 255;
    }
  }
  ctx.putImageData(map, 0, 0);
  return canvas.toDataURL();
}

function svg(name, attrs) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', name);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  return node;
}

function addRefraction() {
  const profile = refractionProfile();
  const defs = svg('svg', { 'aria-hidden': 'true', class: 'glass-defs' });
  document.body.append(defs);
  const filters = new Map();
  // Limit filters to persistent toolbar capsules. No per-card textures.
  const groups = document.querySelectorAll('.mode, .cluster, .verdict, .focusline, .tools .glassbtn');
  groups.forEach((host, i) => {
    const id = 'audit-lens-' + i;
    const filter = svg('filter', {
      id, x: '0%', y: '0%', width: '100%', height: '100%', 'color-interpolation-filters': 'sRGB',
    });
    const map = svg('feImage', { width: '100%', height: '100%', preserveAspectRatio: 'none', result: 'rim' });
    filter.append(map, svg('feDisplacementMap', {
      in: 'SourceGraphic', in2: 'rim', xChannelSelector: 'R', yChannelSelector: 'G', scale: 22,
    }));
    defs.append(filter);
    filters.set(host, { id, map });
  });

  const observer = new ResizeObserver(entries => {
    for (const { target } of entries) {
      const { id, map } = filters.get(target);
      const w = target.offsetWidth;
      const h = target.offsetHeight;
      if (w < 2 || h < 2 || w > 560 || h > 78 || opaque.matches) {
        target.style.removeProperty('--glass-filter');
        continue;
      }
      const field = displacement(w, h, profile);
      if (!field) continue;
      map.setAttribute('href', field);
      target.style.setProperty('--glass-filter', 'url("#' + id + '")');
    }
  });
  function sync() {
    observer.disconnect();
    for (const host of groups) {
      if (opaque.matches) host.style.removeProperty('--glass-filter');
      else observer.observe(host);
    }
  }
  opaque.addEventListener('change', sync);
  sync();
}

if (CSS.supports('animation-timing-function', 'linear(0,1)')) {
  document.documentElement.style.setProperty('--glass-spring', springEasing());
  document.querySelectorAll('.mode, .pill').forEach(followSelection);
}

// SVG backdrop filters render in Chromium. Other engines keep the CSS veil,
// rim and interactive lens without paying for displacement maps.
if (window.chrome && window.ResizeObserver && CSS.supports('backdrop-filter', 'url("#lens")')) {
  addRefraction();
}
