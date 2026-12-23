const paths = {
  tick: "M4 12l5.5 5.5L20 6.8",
  undo: "M9 5 3 11l6 6M3 11h11q7 0 7 7v1",
  offset: "M3 9V4h5m8 0h4v4M3 15v4h5M12 8h9v12h-9z",
  exportFile: "M12 15V3m-5 5 5-5 5 5M4 13v6q0 2 2 2h12q2 0 2-2v-6",
  switches: "M3 7h4m4 0h10M3 17h10m4 0h4M7 7a2 2 0 1 0 4 0 2 2 0 1 0-4 0M13 17a2 2 0 1 0 4 0 2 2 0 1 0-4 0",
  doc: "M5 3h10l4 4v14H5ZM14 3V9h5M9 13h6M9 17h4",
  filter: "M3 5h18l-7 8v5l-4 2v-7L3 5Z",
  logo: "M9 3H6Q3 3 3 6V9M15 3H18Q21 3 21 6V9M3 15V18Q3 21 6 21H9M21 15V18Q21 21 18 21H15M7 12l3.5 3.5L17 9",
  grid: "M4 3.5h5a1 1 0 0 1 1 1V9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1ZM15 3.5h5a1 1 0 0 1 1 1V9a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1ZM4 14h5a1 1 0 0 1 1 1v4.5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V15a1 1 0 0 1 1-1Zm11 0h5a1 1 0 0 1 1 1v4.5a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1V15a1 1 0 0 1 1-1Z",
  columns: "M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2ZM8 4v16M16 4v16",
  panel: "M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2ZM10 4v16M6 8h1m-1 4h1",
  expand: "M9 4H4v5M15 4h5v5M4 15v5h5M20 15v5h-5",
  fit: "M9 3H4Q3 3 3 4V9M15 3H20Q21 3 21 4V9M3 15V20Q3 21 4 21H9M21 15V20Q21 21 20 21H15M8 8h8v8H8z",
  plus: "M5 12h14M12 5v14",
  minus: "M5 12h14",
  next: "m9 6 6 6-6 6",
  prev: "m15 6-6 6 6 6",
  x: "m6 6 12 12M18 6 6 18",
  down: "m6 9 6 6 6-6",
  help: "M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 1 1 19 0M12 11v5M12 7.5V8",
  library: "M3 7h18v13H3zM6 4h12M3 17l5-5 5 5 3-3 5 5M15 11h.1",
  phone: "M7.5 2.5h9Q18 2.5 18 4v16q0 1.5-1.5 1.5h-9Q6 21.5 6 20V4Q6 2.5 7.5 2.5ZM11 18.5h2",
  pc: "M4 4h16q1 0 1 1v11q0 1-1 1H4q-1 0-1-1V5q0-1 1-1Zm8 13v3m-4 0h8",
  pin: "M4 12V5q0-1 1-1h7l9 9-8 8-9-9ZM8 8l.5.5",
  eye: "M2 12q10-16 20 0-10 16-20 0ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
  hide: "M3 3l18 18M9 5q7-2 13 7l-3 4M5 8l-3 4q5 8 13 7M10 10a3 3 0 0 0 4 4",
  bulb: "M9 18h6M10 21h4M9 15C9 13 6 12 6 8a6 6 0 0 1 12 0c0 4-3 5-3 7",
};
export const icon = (n) =>
  '<svg aria-hidden="true" viewBox="0 0 24 24" class="' +
  (["prev", "next"].includes(n) ? "arrow" : "") +
  '"><path d="' +
  paths[n] +
  '"/></svg>';

export const $ = (id) => document.getElementById(id);
export const all = (s) => Array.from(document.querySelectorAll(s));
export const click = (id, fn) => $(id).addEventListener("click", fn);
export const hide = (id, hidden) => ($(id).hidden = hidden);
export const active = (el, yes) => el.setAttribute("aria-pressed", String(yes));
export const say = (message) => ($("status").textContent = message);
export function escape(value) {
  const span = document.createElement("span");
  span.textContent = value ?? "";
  return span.innerHTML.replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}
export const types = {
  text_overlap: "文字重叠",
  text_clipping: "文字截断",
  low_contrast: "疑似低对比度",
  image_distortion: "图片拉伸",
  element_misalignment: "元素错位",
  horizontal_overflow: "横向越界",
  text_overflow: "文字越界",
  image_collapse: "图片占位塌陷",
  image_missing_alt: "缺少替代文字",
  visual_change: "画面变化",
};
export function scenarioName({ scenario, font_scale }) {
  return {
    baseline: "原版", german: "德文长文本", images: "图片加载失败",
    font: "字号放大 " + Math.round(font_scale * 100) + "%", spacing: "文字间距",
  }[scenario] || "原版";
}
export const sourceName = (engine) =>
  ({ mock: "MOCK · 模拟", qlora: "QLoRA", base: "基础模型", pixel_diff: "像素对比", dom: "DOM 实测" })[
    engine
  ] || "截图巡检";
export const size = (p) => p.width + " × " + p.height;
export const device = (p) => icon(p.width < p.height ? "phone" : "pc");
export const statusLabels = { approve: "已确认", reject: "误报", offset: "待校框", adjusted: "已校正" };
export const reviewLabels = (p) =>
  p.baseline ? { ...statusLabels, approve: "确认异常", reject: "预期变化" } : statusLabels;
export const effective = (d) => d.correction || d.bbox;
export function position(p, box) {
  const [x, y, r, b] = box;
  return (
    "left:" +
    (x * 100) / p.width +
    "%;top:" +
    (y * 100) / p.height +
    "%;width:" +
    ((r - x) * 100) / p.width +
    "%;height:" +
    ((b - y) * 100) / p.height +
    "%"
  );
}
export function populateIcons() {
  all("[data-icon]").forEach((e) => e.insertAdjacentHTML("afterbegin", icon(e.dataset.icon)));
  all("[data-close]").forEach((e) => (e.onclick = () => e.closest("dialog").close()));
}
