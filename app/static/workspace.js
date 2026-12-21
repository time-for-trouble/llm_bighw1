import {
  $,
  all,
  click,
  hide,
  active,
  icon,
  escape as esc,
  position,
  types,
  effective,
  size,
  device,
  reviewLabels,
  sourceName,
  say,
} from "./ui.js";
import { createCanvas, setupCorrection } from "./canvas.js";
import { reference } from "./api.js?v=model-switch";
import { setupExport } from "./exports.js?v=model-switch";

export const state = {
  pages: [],
  page: 0,
  issue: 0,
  mode: "D",
  marked: true,
  ref: false,
  zoom: null,
  pair: null,
  type: "screenshots",
  scope: null,
  filter: "all",
  picked: null,
  history: [],
  feedback: "",
  busy: false,
};
const s = state;
// The two runs share image blobs and URLs, never predictions or review history.
const modelRuns = new Map();
export function otherRun(id) {
  return modelRuns.get(id)?.pages;
}
export function switchRun(previousId, nextId) {
  if (!s.pages.length) return;
  modelRuns.set(previousId, { pages: s.pages, history: s.history });
  const saved = modelRuns.get(nextId);
  s.pages = saved?.pages ?? s.pages.map(({ blob, url, name, caseId, rule, width, height }) => ({
    blob, url, name, caseId, rule, width, height, defects: [],
  }));
  s.history = saved?.history ?? [];
  Object.assign(s, { issue: 0, scope: null, filter: "all", picked: null, feedback: "" });
  document.querySelector(".review .scroll").scrollTop = 0;
  resetViewport();
  render();
}
export const current = () => s.pages[s.page];
const selected = () => current()?.defects[s.issue];
const entries = () => s.pages.flatMap((p, i) => p.defects.map((d, j) => ({ p, d, i, j })));
const canvas = createCanvas(s, current, selected, choose);
const correct = setupCorrection(current, selected, decide);
const queue = () => entries().filter((row) => !s.scope || row.d.type === s.scope);
setupExport(s, () => (s.mode === "G" && s.picked !== null ? s.pages[s.picked] : current()));

function match(d) {
  return s.filter === "all" || s.filter === d.type;
}
function resetViewport() {
  s.ref = false;
  s.pair = null;
  s.zoom = null;
  s.marked = true;
}
function goto(page, index = 0) {
  if (s.page !== page) resetViewport();
  s.ref = false;
  s.marked = true;
  s.page = page;
  s.issue = index;
  if (selected()?.type !== s.scope) s.scope = null;
  document.querySelector(".review .scroll").scrollTop = 0;
}
export function selectPage(i, j = 0) {
  goto(i, j);
  s.feedback = "";
  render();
}
function choose(i, zoom = false) {
  goto(s.page, i);
  s.feedback = "";
  if (zoom) s.zoom = 2;
  render();
  if (zoom) $("issues").children[i]?.focus({ preventScroll: true });
}
function release() {
  for (const p of s.pages) {
    URL.revokeObjectURL(p.url);
    if (p.baseline) URL.revokeObjectURL(p.other);
  }
}
export function replacePages(pages, type) {
  release();
  modelRuns.clear();
  for (const p of pages) {
    p.url = URL.createObjectURL(p.blob);
    if (p.baseline) p.other = URL.createObjectURL(p.baseline);
  }
  Object.assign(s, {
    pages,
    type,
    mode: type === "compare" && matchMedia("(min-width:850px)").matches ? "F" : "D",
    page: 0,
    issue: 0,
    scope: null,
    filter: "all",
    picked: null,
    history: [],
    feedback: "",
  });
  resetViewport();
  render();
  window.scrollTo(0, 0);
}
function pageList() {
  $("pageCount").textContent = s.pages.length;
  const container = $("filelist");
  const scroll = container.scrollTop;
  container.innerHTML = s.pages
    .map((p, i) => {
      const n = p.defects.filter((d) => d.decision).length;
      const detail = p.rawText ? "仅原始回答" : p.error
        ? "巡检失败"
        : p.running
          ? "巡检中…"
          : n
            ? "已复核 " + n + " / " + p.defects.length
            : p.result && !p.defects.length
              ? "未发现疑点"
              : size(p);
      return (
        '<button class="pagebtn" aria-current="' +
        (i === s.page) +
        '" title="' +
        esc(p.name) +
        '"><span class="pic"><img src="' +
        p.url +
        '" alt=""></span><span><strong>' +
        esc(p.name) +
        "</strong><small>" +
        detail +
        "</small></span></button>"
      );
    })
    .join("");
  const buttons = all(".pagebtn");
  buttons.forEach(
    (e, i) =>
      (e.onclick = () => {
        selectPage(i);
        $("filelist").children[i].focus({ preventScroll: true });
      }),
  );
  container.scrollTop = scroll;
  const chosen = buttons[s.page];
  if (chosen && container.clientHeight) {
    const a = chosen.getBoundingClientRect(),
      r = container.getBoundingClientRect();
    if (a.top < r.top || a.bottom > r.bottom) container.scrollTop += a.top - r.top - 5;
  }
}
function showBatch() {
  const opts = [...new Set(entries().map(({ d }) => d.type))];
  if (!opts.includes(s.filter)) s.filter = "all";
  $("filter").replaceChildren(
    new Option("全部疑点类型", "all"),
    ...opts.map((k) => new Option(types[k] || k, k)),
  );
  $("filter").value = s.filter;
  let total = 0,
    num = 0;
  const wall = $("wall");
  const y = wall.scrollTop;
  wall.innerHTML = s.pages
    .map((p, i) => {
      const ds = p.defects.filter(match);
      if (s.filter !== "all" && !ds.length) return "";
      total += ds.length;
      num++;
      const n = ds.filter((d) => d.decision).length;
      const hint = p.rawText ? "仅原始回答" : p.error
        ? "巡检失败"
        : p.running
          ? "巡检中…"
          : !p.result
            ? "待巡检"
            : !ds.length
              ? "无疑点"
              : n
                ? "已复核 " + n + " / " + ds.length
                : ds.length + (p.baseline ? " 处变化" : " 处疑点");
      return (
        '<button class="tile pane" data-page="' +
        i +
        '" title="' +
        esc(p.name) +
        '"><span class="tilehead"><span class="flex">' +
        device(p) +
        "<strong>" +
        esc(p.name) +
        '</strong><span class="minor">' +
        size(p) +
        '</span></span><span class="hint">' +
        hint +
        '</span></span><span class="mat"><span class="art" style="width:min(' +
        (p.width / p.height) * 94 +
        "cqh,90cqw);aspect-ratio:" +
        p.width +
        "/" +
        p.height +
        '"><img src="' +
        p.url +
        '" alt="">' +
        ds
          .map(
            (d) =>
              '<span class="mark" data-state="' +
              (d.decision || "") +
              '" style="' +
              position(p, effective(d)) +
              '"></span>',
          )
          .join("") +
        "</span></span></button>"
      );
    })
    .join("");
  $("count").textContent = num + " 页 · " + total + (s.type === "compare" ? " 处变化" : " 处疑点");
  hide("noMatch", !!num);
  all(".tile").forEach(
    (e) =>
      (e.onclick = () => {
        s.picked = s.picked === Number(e.dataset.page) ? null : Number(e.dataset.page);
        showSelection();
      }),
  );
  showSelection();
  wall.scrollTop = y;
}
function showSelection() {
  all(".tile").forEach((el) => el.setAttribute("aria-current", String(s.picked === Number(el.dataset.page))));
  const p = s.pages[s.picked];
  hide("task", !p);
  if (!p) return;
  $("selected").textContent = p.name;
  $("types").textContent = [...new Set(p.defects.filter(match).map((d) => types[d.type] || d.type))].join(
    "、",
  );
}
function verdict() {
  const rows = queue(),
    cur = selected(),
    allRows = entries();
  const n = allRows.filter((row) => row.d.decision).length;
  $("reviewed").textContent = n + " / " + allRows.length;
  $("prog").max = allRows.length || 1;
  $("prog").value = n;
  $("issueCount").textContent = allRows.length;
  const k = rows.findIndex((row) => row.d === cur);
  $("prev").disabled = $("prevF").disabled = k <= 0;
  $("next").disabled = $("nextF").disabled = k >= rows.length - 1;
  $("which").textContent = $("position").textContent = k + 1 + " / " + rows.length;
  for (const id of ["undo", "undoF"]) $(id).disabled = !s.history.length;
  for (const id of ["flashD", "flashF"]) {
    hide(id, !s.feedback || (id === "flashF" && s.mode !== "F"));
    $(id).textContent = s.feedback;
  }
  hide("actionRail", !cur);
  document.querySelector(".focusline").hidden = !cur;
  const parent = s.mode === "F" ? document.querySelector(".dock") : $("actionRail");
  if ($("verdict").parentElement !== parent) parent.append($("verdict"));
  hide("verdict", !cur);
  if (!cur) return;
  $("now").textContent = s.issue + 1;
  $("current").textContent =
    (types[cur.type] || cur.type) + (cur.decision ? " · " + reviewLabels(current())[cur.decision] : "");
  for (const id of ["approve", "reject", "offset"]) {
    const btn = $(id);
    btn.disabled = s.ref;
    active(btn, cur.decision === id);
  }
  const diff = !!current().baseline;
  $("reject").innerHTML = icon("x") + (diff ? "预期变化" : "误报");
  $("reject").title = diff ? "确认属于正常改动" : "页面没有此问题，记为误报";
  $("approve").innerHTML = icon("tick") + (diff ? "确认异常" : "确认问题");
  $("verdict").title = s.ref ? "切回原图后再判断" : "判断后自动跳到下一处未复核疑点";
}
function decide(kind, box = null) {
  const d = selected();
  if (!d || s.ref) return;
  const rows = queue(),
    idx = rows.findIndex((row) => row.d === d);
  if (d.decision !== kind || box) {
    s.history.push({ i: s.page, j: s.issue, old: d.decision, box: d.correction });
    d.decision = kind;
    if (box) d.correction = box;
  }
  const pending = rows
    .slice(idx + 1)
    .concat(rows.slice(0, idx))
    .filter((row) => !row.d.decision);
  const next = pending[0];
  const value = reviewLabels(current())[kind];
  s.feedback =
    "第 " +
    (idx + 1) +
    " 处 · " +
    value +
    (next || s.busy ? "" : s.scope ? "　筛选项已复核" : "　全部已复核");
  if (next) goto(next.i, next.j);
  say(s.feedback);
  render();
}
function undo() {
  const last = s.history.pop();
  if (!last) return;
  goto(last.i, last.j);
  Object.assign(selected(), { decision: last.old, correction: last.box });
  s.feedback = "已撤销上一次复核";
  say(s.feedback);
  render();
}
function step(delta) {
  const rows = queue();
  const next = rows[rows.findIndex((row) => row.d === selected()) + delta];
  if (next) selectPage(next.i, next.j);
}
function displayDetails() {
  const p = current(),
    d = selected();
  $("numDefects").textContent = p.result ? p.defects.length : "—";
  $("source").textContent = p.result || p.rawText
    ? p.model?.label || (p.caseId ? "内置案例" : sourceName(p.result.engine))
    : p.error
      ? "失败"
      : p.running
        ? "巡检中"
        : "待巡检";
  $("source").title = p.model?.name || "";
  hide("rawAnswer", !p.rawText);
  $("rawText").textContent = p.rawText || "";
  $("reviewTitle").textContent = p.baseline ? "变化区域" : "巡检疑点";
  const note = $("resultNote");
  note.textContent =
    p.error ||
    (!p.result
      ? p.running
        ? "正在等待引擎返回结果…"
        : "核对截图后，点击「开始巡检」。"
      : !d
        ? p.baseline
          ? "当前阈值下两张截图一致。"
          : "本次未发现目标缺陷。"
        : "");
  if (p.result && p.result.engine === "dom")
    note.textContent += "视口 " + p.width + " px · 字号 " + Math.round(p.result.font_scale * 100) + "%";
  if (p.baseline)
    note.textContent +=
      " 变化 " +
      p.result.changed_pixels.toLocaleString() +
      " 像素，占 " +
      ((p.result.changed_pixels * 100) / p.width / p.height).toFixed(2) +
      "%。" +
      (p.result.region_count > p.defects.length ? "只展示变化像素最多的 " + p.defects.length + " 组。" : "");
  $("issues").innerHTML = p.defects
    .map((item, i) => {
      const name = reviewLabels(p)[item.decision];
      return (
        '<button class="issue defect-card ' +
        (s.issue === i ? "is-active" : "") +
        '" aria-current="' +
        (i === s.issue) +
        '"><span class="idx">' +
        (i + 1) +
        '</span><span class="grow">' +
        esc(types[item.type] || item.type) +
        "</span>" +
        (name ? '<span class="checkstate">' + name + "</span>" : icon("next")) +
        "</button>"
      );
    })
    .join("");
  all(".issue").forEach((e, i) => (e.onclick = () => choose(i, true)));
  const list = $("issues"),
    item = list.children[s.issue];
  if (item && list.clientHeight && list.scrollHeight > list.clientHeight) {
    list.scrollTop = item.offsetTop - (list.clientHeight - item.clientHeight) / 2;
  }
  hide("referenceSection", !(p.caseId && p.result));
  $("details").replaceChildren();
  if (!d) return;
  const [x, y, r, b] = effective(d);
  const location = r - x + " × " + (b - y) + " px";
  $("details").innerHTML =
    '<figure class="sample"><div id="near" class="near"><img alt="疑点局部" src="' +
    p.url +
    '"><i></i></div><figcaption class="stat"><span>' +
    location +
    " · (" +
    x +
    ", " +
    y +
    ')</span><button class="measureBtn" id="calibrate">' +
    icon("offset") +
    "校正标框</button></figcaption></figure><h3>问题描述</h3><p>" +
    esc(d.explanation) +
    '</p><div class="advice"><h3>' +
    icon("bulb") +
    "修复建议</h3><p>" +
    esc(d.repair_advice) +
    "</p></div>";
  $("calibrate").onclick = correct;
  $("calibrate").disabled = s.ref;
  if (d.css_hint) {
    $("details").insertAdjacentHTML(
      "beforeend",
      '<div class="css-hint-box"><div class="flex spread"><small>候选 CSS · 需复测</small><button id="copy">复制 CSS</button></div><pre>' +
        esc(d.css_hint) +
        '</pre><span class="copy-feedback" role="status"></span></div>',
    );
    $("copy").onclick = async () => {
      const out = document.querySelector(".copy-feedback");
      try {
        await navigator.clipboard.writeText(d.css_hint);
        out.textContent = "已复制";
      } catch {
        out.textContent = "请选中上方代码手动复制";
      }
    };
  }
}
export function render() {
  const p = current();
  hide("emptyState", !!p);
  hide("main", !p);
  $("main").dataset.view = s.mode;
  all("[data-mode]").forEach((b) => {
    active(b, b.dataset.mode === s.mode);
    b.disabled = !p;
  });
  $("outBtn").disabled = s.busy || !s.pages.some((v) => v.result || v.rawText);
  hide("scope", !s.scope || s.mode === "G");
  if (s.scope) $("scope").textContent = "仅复核 " + (types[s.scope] || s.scope) + " ×";
  if (!p) return;
  $("ruleLeftGroup").checked = p.rule === "left_group";
  if (s.mode === "G") {
    showBatch();
    return;
  }
  pageList();
  $("imageMetaText").textContent = p.name;
  $("imageMetaText").title = p.name;
  $("device").innerHTML = device(p);
  $("size").textContent = size(p);
  $("switchpage").innerHTML = device(p) + "<b>" + esc(p.name) + "</b>" + icon("down");
  $("switchpage").title = "切换页面 · " + p.name;
  displayDetails();
  verdict();
  canvas.update();
}
// Each gallery page has at most one measured target of each type. Match the
// closest same-type raw prediction; never read or overwrite manual corrections.
function overlap([x, y, r, b], [u, v, w, h]) {
  const intersection =
    Math.max(0, Math.min(r, w) - Math.max(x, u)) * Math.max(0, Math.min(b, h) - Math.max(y, v));
  return intersection / ((r - x) * (b - y) + (w - u) * (h - v) - intersection);
}
function compareReference(p, ref) {
  const observations = Object.entries(ref.measurements || {});
  if (!observations.length && ref.verification_badge !== "正常对照") return "本页暂缺可对照的测量框。";
  const unused = new Set(p.result.result.defects);
  const lines = observations.map(([type, { bbox }]) => {
    const candidates = [...unused].filter((d) => d.type === type);
    const name = types[type] || type;
    if (!candidates.length) return name + " · 未检出";
    const best = candidates.sort((a, b) => overlap(b.bbox, bbox) - overlap(a.bbox, bbox))[0];
    unused.delete(best);
    const iou = overlap(best.bbox, bbox);
    const shift = best.bbox.slice(0, 2).map((v, i) => (v > bbox[i] ? "+" : "") + (v - bbox[i]));
    return (
      name +
      " · " +
      (iou >= 0.5 ? "定位匹配" : "位置偏差") +
      " · IoU " +
      iou.toFixed(3) +
      " · 左上角偏移 (" +
      shift.join(", ") +
      ") px"
    );
  });
  for (const d of unused) lines.push((types[d.type] || d.type) + " · 没有对应的参考框");
  if (!lines.length) lines.push("正常对照，未报出疑点。");
  const note =
    p.result.engine === "mock"
      ? "模拟框来自案例标注，仅用于演示对照。"
      : "比较同类原始框与实测框，IoU ≥ 0.50 记为匹配。";
  return [...lines, note].join("\n");
}
function readMetrics(ref) {
  const data = ref.measurements || {};
  return Object.entries(data)
    .map(([type, { metrics: m, bbox }]) => {
      const value = {
        text_clipping: "可见宽度 " + m.clientWidth + " / " + m.scrollWidth + " px",
        text_overlap: "交叠 " + m.intersectionHeight + " px",
        low_contrast: "对比度 " + m.wcagContrastRatio + "，目标 " + m.wcagThreshold,
        image_distortion: "宽高比 " + m.renderedRatio + "，原图 " + m.intrinsicRatio,
        element_misalignment: "偏移 " + m.deltaPx + " px",
      }[type];
      return (types[type] || type) + " · " + value + " · [" + bbox.join(", ") + "]";
    })
    .join("\n");
}
click("toggleReferenceBtn", async () => {
  const p = current();
  try {
    const data = await reference(p);
    if (p !== current() || document.querySelector("dialog[open]")) return;
    $("referenceNote").textContent = data.verification_badge + "。" + data.verification_note;
    $("refImages").replaceChildren();
    for (const [caption, src] of [
      ["原图", data.fault_url],
      ["正常对照", data.normal_url],
      ["修复参考", data.fixed_url],
    ]) {
      const figure = document.createElement("figure"),
        img = new Image(),
        label = document.createElement("figcaption");
      label.textContent = caption;
      img.src = src;
      img.alt = caption;
      figure.append(label, img);
      $("refImages").append(figure);
    }
    $("refMatches").textContent = compareReference(p, data);
    $("refMetrics").textContent = readMetrics(data);
    $("referenceCssCode").textContent = data.reference_css;
    hide("referenceCssCode", !data.reference_css);
    $("modelReplayLabel").textContent = data.model_replay.label;
    $("modelReplayDetail").textContent = data.model_replay.detail;
    $("referenceDrawer").showModal();
  } catch (e) {
    if (current() === p) $("resultNote").textContent = "参考修复加载失败，请重试。";
  }
});
function switchMode(mode) {
  s.mode = mode;
  s.feedback = "";
  render();
}
all("[data-mode]").forEach((e) => (e.onclick = () => switchMode(e.dataset.mode)));
click("viewall", () => {
  s.picked = null;
  switchMode("G");
  $("filter").focus();
});
click("scope", () => {
  s.scope = null;
  s.filter = "all";
  s.feedback = "";
  render();
});
click("fold", () => {
  $("main").classList.add("fold");
  $("folded").focus();
});
click("folded", () => {
  $("main").classList.remove("fold");
  $("fold").focus();
});
for (const id of ["prev", "prevF"]) click(id, () => step(-1));
for (const id of ["next", "nextF"]) click(id, () => step(1));
for (const id of ["approve", "reject", "offset"]) click(id, () => decide(id));
for (const id of ["undo", "undoF"]) click(id, undo);
for (const id of ["fixed", "original", "pair"])
  click(id, () => {
    s.ref = id === "fixed";
    s.pair = id === "pair" ? true : s.mode === "F" ? false : null;
    render();
  });
$("filter").onchange = (e) => {
  s.scope = null;
  s.filter = e.target.value;
  s.picked = null;
  showBatch();
};
click("clear", () => {
  const el = document.querySelector(".tile[aria-current=true]");
  s.picked = null;
  showSelection();
  el?.focus();
});
click("review", () => {
  const p = s.pages[s.picked];
  if (!p) return;
  let j = p.defects.findIndex((d) => match(d) && !d.decision);
  if (j === -1) j = p.defects.findIndex(match);
  s.scope = s.filter === "all" ? null : s.filter;
  s.mode = "D";
  selectPage(s.picked, Math.max(0, j));
  document.querySelector('[data-mode="D"]').focus();
  window.scrollTo(0, 0);
});
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || document.querySelector("dialog[open]")) return;
  if (s.mode === "G" && s.picked !== null) $("clear").click();
  else if (s.mode !== "D") {
    switchMode("D");
    document.querySelector('[data-mode="D"]').focus();
  }
});
const mobile = matchMedia("(max-width:764px)");
function orderHeader() {
  const top = document.querySelector(".top");
  if (mobile.matches) top.append($("modes"));
  else top.insertBefore($("modes"), document.querySelector(".tools"));
}
mobile.addEventListener("change", orderHeader);
orderHeader();
