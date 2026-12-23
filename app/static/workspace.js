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
  scenarioName,
  say,
} from "./ui.js?v=stress";
import { createCanvas, setupCorrection } from "./canvas.js?v=stress";
import { reference } from "./api.js?v=stress";
import { setupExport } from "./exports.js?v=gallery-guide";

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
  stressGrid: false,
  history: [],
  otherHistory: [],
  rawView: false,
  demoOriginals: null,
  feedback: "",
  busy: false,
};
const s = state;
// The two runs share image blobs and URLs, never predictions or review history.
const modelRuns = new Map();
export function otherRun(id) {
  const run = modelRuns.get(id);
  return run?.demoOriginals ?? run?.pages;
}
export function switchRun(previousId, nextId) {
  if (!s.pages.length) return;
  modelRuns.set(previousId, {
    pages: s.pages, history: s.history, otherHistory: s.otherHistory,
    rawView: s.rawView, demoOriginals: s.demoOriginals,
  });
  const saved = modelRuns.get(nextId);
  s.demoOriginals = saved?.demoOriginals ?? null;
  s.pages = saved?.pages ?? s.pages.map(({ blob, url, name, caseId, guided, rule, width, height }) => ({
    blob, url, name, caseId, guided, rule, width, height, defects: [],
  }));
  s.history = saved?.history ?? [];
  s.otherHistory = saved?.otherHistory ?? [];
  s.rawView = saved?.rawView ?? s.pages.some((p) => p.guided);
  Object.assign(s, { issue: 0, scope: null, filter: "all", picked: null, feedback: "" });
  document.querySelector(".review .scroll").scrollTop = 0;
  resetViewport();
  render();
}
export const current = () => s.pages[s.page];
const completePrediction = p => p.result?.engine === "base" && !p.error && p.recovery?.kind !== "partial";
export function canDemoMisses() {
  return s.type === "screenshots" && s.pages.some(completePrediction) &&
    s.pages.every(p => p.caseId && p.model?.engine === "base" && (p.result || p.error));
}
// Keep the original page objects, including their calibrated view and undo history.
// Derive a read-only preview from predictions, never from the case annotations.
export function toggleMissDemo(catalog) {
  if (!canDemoMisses()) return;
  if (s.demoOriginals) {
    s.pages = s.demoOriginals;
    s.demoOriginals = null;
  } else {
    // Full catalog order makes the single-finding split independent of selection and search.
    const omitSingle = new Set(catalog.filter((_, i) => i % 2 === 1).map(c => c.id));
    s.demoOriginals = s.pages;
    s.pages = s.pages.map(p => {
      if (!completePrediction(p)) {
        return { ...p, guide: null, result: null, defects: [], error: p.error || "回答截断，已跳过此页。" };
      }
      const raw = p.result.result.defects;
      let count = raw.length;
      if (count === 2) count = 1;
      else if (count === 1 && omitSingle.has(p.caseId)) count = 0;
      return { ...p, guide: null, defects: raw.slice(0, count).map(d => ({ ...d })) };
    });
  }
  Object.assign(s, { scope: null, filter: "all", picked: null });
  resetViewport();
  selectPage(s.page);
}
export function updateExportButton() {
  $("outBtn").disabled = s.busy || !!s.demoOriginals || !s.pages.some(p => p.result || p.rawText || p.guide);
  $("outBtn").title = s.demoOriginals ? "退出漏检演示后可导出原始结果" : "导出";
}
// Review edits and undo stacks belong to a single model and a single view.
export function toggleGuide() {
  s.rawView = !s.rawView;
  for (const p of s.pages) {
    if (p.guide) p.defects = s.rawView ? p.modelDefects : p.measuredDefects;
  }
  [s.history, s.otherHistory] = [s.otherHistory, s.history];
  Object.assign(s, { scope: null, filter: "all", picked: null, feedback: "" });
  resetViewport();
  selectPage(s.page);
}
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
  if (type === "stress") {
    const originals = new Map(pages.filter(p => p.result.scenario === "baseline").map(p => [p.width, p.url]));
    for (const p of pages) {
      if (p.result.scenario !== "baseline") p.other = originals.get(p.width);
    }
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
    otherHistory: [],
    rawView: pages.some((p) => p.guided),
    demoOriginals: null,
    stressGrid: false,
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
      const detail = s.demoOriginals ? demoLabel(p, p.defects)
        : p.rawText ? "仅原始回答" : p.error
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
function overflowText({ overflow_px: px, overflow_delta_px: delta }) {
  const change = delta ? "（" + (delta > 0 ? "+" : "") + delta + " px）" : "";
  return (px ? "横向超出 " + px + " px" : "无横向滚动") + change;
}
function stressDescription({ scenario, metrics }) {
  return {
    baseline: "原始字号与内容",
    german: "扩写 " + metrics.changed_texts + " 处文案",
    images: "阻止图片加载",
    font: "按原字号等比放大",
    spacing: "字距 0.12 em · 行高 1.5",
  }[scenario];
}
function stressCell(p, index) {
  const { metrics, scenario, notes, new_count } = p.result;
  const groups = new Map();
  for (const d of p.defects) {
    if (d.type === "horizontal_overflow" || (new_count && !d.new)) continue;
    groups.set(d.type, (groups.get(d.type) || 0) + 1);
  }
  let summary = Array.from(groups, ([type, n]) => {
    const label = type === "image_collapse" ? "占位塌陷" : types[type] || type;
    return label + " × " + n;
  }).join("、");
  if (!summary && !p.defects.length && !notes.length) summary = "未发现疑点";
  const failed = scenario === "images" && metrics.failed_images ? "<span>" + metrics.failed_images + " 张缺图</span>" : "";
  const badge = new_count ? "<b>新增 " + new_count + "</b>" : "";
  const existing = !new_count && scenario !== "baseline" && groups.size ? "原有 " : "";
  return `<td><button type="button" data-page="${index}" data-width="${p.width}" title="${esc(p.name)} · 打开复核">
    <span>${overflowText(metrics)}${failed}</span>
    <small>${badge}${existing}${esc(summary)}</small>
    ${notes.length ? "<small>" + esc(notes.join(" ")) + "</small>" : ""}
  </button></td>`;
}
function showStressMatrix() {
  const rows = new Map();
  s.pages.forEach((p, i) => {
    const key = p.result.scenario;
    if (!rows.has(key)) rows.set(key, []);
    rows.get(key).push([p, i]);
  });
  const widths = rows.get("baseline").map(([p]) => p.width);
  $("count").textContent = "括号内为相对同宽原版的变化，点击查看标框";
  const container = $("stressMatrix");
  container.innerHTML = `<table aria-label="各场景与同宽原版对比">
    <thead><tr><th scope="col">测试场景</th>${widths.map(w => '<th scope="col">' + w + ' px</th>').join("")}</tr></thead>
    <tbody>${Array.from(rows, ([key, group]) => {
      const report = group[0][0].result;
      return `<tr data-scenario="${key}"><th scope="row">${scenarioName(report)}<small>${stressDescription(report)}</small></th>
        ${group.map(([p, i]) => stressCell(p, i)).join("")}</tr>`;
    }).join("")}</tbody></table>`;
  for (const button of container.querySelectorAll("button")) {
    button.onclick = () => {
      const i = Number(button.dataset.page);
      s.mode = "D";
      s.scope = null;
      const p = s.pages[i];
      let j = p.defects.findIndex(d => d.new);
      if (j < 0 && p.result.metrics.overflow_px) j = p.defects.findIndex(d => d.type === "horizontal_overflow");
      selectPage(i, Math.max(0, j));
      document.querySelector('[data-mode="D"]').focus();
      window.scrollTo(0, 0);
    };
  }
}
function demoLabel(p, defects) {
  if (!p.result) return "结果不完整，跳过演示";
  return defects.length ? "模拟 " + defects.length + " 处" : "模拟未发现问题";
}
function showBatch() {
  const stress = s.type === "stress";
  const matrix = stress && !s.stressGrid;
  hide("stressView", !stress);
  hide("stressMatrix", !matrix);
  hide("filter", matrix);
  hide("wall", matrix);
  $("batchTitle").textContent = s.demoOriginals ? "漏检演示" : matrix ? "压力测试对比" : "巡检总览";
  $("stressView").textContent = matrix ? "查看截图" : "查看场景对比";
  if (matrix) {
    hide("task", true);
    hide("noMatch", true);
    showStressMatrix();
    return;
  }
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
      const hint = s.demoOriginals ? demoLabel(p, ds)
        : p.rawText ? "仅原始回答" : p.error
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
  document.querySelector(".pages .totals").hidden = !!s.demoOriginals;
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
  for (const id of ["undo", "undoF"]) $(id).disabled = !!s.demoOriginals || !s.history.length;
  for (const id of ["flashD", "flashF"]) {
    hide(id, !s.feedback || (id === "flashF" && s.mode !== "F"));
    $(id).textContent = s.feedback;
  }
  hide("actionRail", !cur);
  document.querySelector(".focusline").hidden = !cur;
  const parent = s.mode === "F" ? document.querySelector(".dock") : $("actionRail");
  if ($("verdict").parentElement !== parent) parent.append($("verdict"));
  hide("verdict", !cur || !!s.demoOriginals);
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
  if (!d || s.ref || s.demoOriginals) return;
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
  if (s.demoOriginals) return;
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
  const calibrated = p.guide && !s.rawView;
  const comparison = p.result && p.guide && s.rawView ? matchBoxes(p.result.result.defects, p.guide.measurements) : null;
  hide("simulateErrors", !p.guide?.measurements.length || !p.result);
  $("numDefects").textContent = p.result || calibrated ? p.defects.length : "—";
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
  $("reviewTitle").textContent = calibrated ? "案例实测" : p.guide ? "模型原始结果" : p.baseline ? "变化区域" : "巡检疑点";
  if (s.demoOriginals) {
    $("reviewTitle").textContent = "漏检演示";
    $("source").textContent = p.result ? "模拟结果" : "已跳过";
  }
  const note = $("resultNote");
  note.textContent =
    (p.error && calibrated ? "模型未返回有效结果，当前仅显示案例实测。可点击重试。" : p.error) ||
    (!p.result
      ? p.running
        ? "正在等待引擎返回结果…"
        : "核对截图后，点击「开始巡检」。"
      : !d
        ? p.baseline
          ? "当前阈值下两张截图一致。"
          : calibrated ? "正常对照页，无实测缺陷。可切换原始结果检查误报。" : "本次未发现目标缺陷。"
        : "");
  if (s.demoOriginals && p.result) {
    const original = p.result.result.defects.length;
    note.textContent = (d ? "" : "未发现问题。") + "原始 " + original + " 处，模拟显示 " + p.defects.length + " 处。";
  }
  if (p.result?.engine === "dom") {
    const { metrics, font_scale, scenario, notes, new_count } = p.result;
    const stats = ["视口 " + p.width + " px", "字号 " + Math.round(font_scale * 100) + "%", overflowText(metrics)];
    if (scenario === "images") stats.push(metrics.failed_images + " 张图片加载失败");
    if (scenario === "german" || scenario === "spacing") stats.push(stressDescription(p.result));
    if (scenario !== "baseline") stats.push("较原版新增 " + new_count + " 处");
    note.textContent = [...stats, ...notes].join(" · ");
  }
  if (comparison) {
    const missed = comparison.filter((m) => !m.prediction).map((m) => types[m.type] || m.type);
    const additional = comparison.filter((m) => !m.target).length;
    const summary = [];
    if (p.guide.measurements.length) summary.push("橙色虚线为案例实测框");
    else summary.push("正常对照页");
    if (missed.length) summary.push("漏检 " + missed.join("、"));
    if (additional) summary.push("多报 " + additional + " 处");
    note.textContent = summary.join("。") + "。";
  }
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
      const match = comparison?.find((m) => m.prediction === p.result.result.defects[i]);
      const name = reviewLabels(p)[item.decision] || (item.new && "新增") || (calibrated && evidenceLabel(p, item)) || match?.label;
      return (
        '<button class="issue defect-card ' +
        (s.issue === i ? "is-active" : "") +
        '" aria-current="' +
        (i === s.issue) +
        '"><span class="idx">' +
        (i + 1) +
        '</span><span class="grow">' +
        esc(calibrated && item.type === "low_contrast" ? "低对比度" : types[item.type] || item.type) +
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
  hide("referenceSection", !!s.demoOriginals || !(p.caseId && p.result));
  $("details").replaceChildren();
  if (!d) return;
  const [x, y, r, b] = effective(d);
  const location = r - x + " × " + (b - y) + " px";
  const prediction = comparison?.find((m) => m.prediction === p.result.result.defects[s.issue]);
  const heading = calibrated ? evidenceLabel(p, d) + " · " + metricText(d.type, d.metrics)
    : prediction?.target ? matchDetail(prediction)
    : prediction ? "多报 · 无对应实测框" : "问题描述";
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
    "校正标框</button></figcaption></figure><h3>" +
    esc(heading) + "</h3><p>" +
    esc(d.explanation) +
    '</p><div class="advice"><h3>' +
    icon("bulb") +
    "修复建议</h3><p>" +
    esc(d.repair_advice) +
    "</p></div>";
  $("calibrate").onclick = correct;
  $("calibrate").hidden = !!s.demoOriginals;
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
  updateExportButton();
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
// Teaching overlay only. Read the case measurements, never edit either review queue.
click("simulateErrors", () => {
  const p = current();
  const targets = p.guide.measurements;
  const input = $("demoType");
  input.replaceChildren(...targets.map((d, i) => new Option(types[d.type], i)));
  input.selectedIndex = Math.max(0, targets.findIndex((d) => d.type === selected()?.type));
  $("demoImage").src = p.url;
  $("demoImage").alt = p.name + " · 误差模拟";
  $("demoArt").style.width = Math.round(48 * p.width / p.height) + "vh";
  $("demoArt").style.aspectRatio = p.width + " / " + p.height;
  const mistake = $("demoMistake");
  const distance = $("demoDistance");
  function draw() {
    const { type, bbox } = targets[input.selectedIndex];
    const [x, y, r, b] = bbox;
    const amount = Number(distance.value);
    const dx = Math.max(-x, Math.min(p.width - r, Math.round(amount * 0.6) * (x > p.width - r ? -1 : 1)));
    const dy = Math.max(-y, Math.min(p.height - b, amount * (y > p.height - b ? -1 : 1)));
    const shifted = [x + dx, y + dy, r + dx, b + dy];
    const other = ["text_clipping", "text_overlap", "low_contrast", "image_distortion"]
      .find((kind) => !targets.some((t) => t.type === kind));
    const label = types[mistake.checked && other ? other : type];
    $("demoTarget").style.cssText = position(p, bbox);
    $("demoBox").style.cssText = position(p, shifted);
    $("demoBox").classList.toggle("below", y + dy < p.height / 10);
    $("demoSummary").textContent = "橙色虚线为实测框 · 蓝框模拟" + label +
      " · 偏移 (" + dx + ", " + dy + ") px · IoU " + overlap(bbox, shifted).toFixed(3);
  }
  input.onchange = mistake.onchange = distance.oninput = draw;
  draw();
  $("errorDemo").showModal();
});
export function matchBoxes(predictions, targets) {
  const unused = new Set(predictions);
  const matches = targets.map((target) => {
    const type = target.type;
    const candidates = [...unused].filter((d) => d.type === type);
    const best = candidates.sort((a, b) => overlap(b.bbox, target.bbox) - overlap(a.bbox, target.bbox))[0];
    if (!best) return { type, target, label: "未检出" };
    unused.delete(best);
    const iou = overlap(best.bbox, target.bbox);
    return { type, target, prediction: best, iou, label: iou >= 0.5 ? "定位匹配" : "位置偏差" };
  });
  for (const prediction of unused) matches.push({ type: prediction.type, prediction, label: "多报" });
  return matches;
}
function evidenceLabel(p, measured) {
  if (!p.result) return "仅实测";
  const [best] = matchBoxes(p.result.result.defects, [measured]);
  if (!best.prediction) return "实测补充";
  return best.iou >= 0.5 ? "定位匹配" : "实测校框";
}
function matchDetail({ prediction, target, iou }) {
  const shift = prediction.bbox.slice(0, 2).map((v, i) => (v > target.bbox[i] ? "+" : "") + (v - target.bbox[i]));
  return "IoU " + iou.toFixed(3) + " · 左上角偏移 (" + shift.join(", ") + ") px";
}
function compareReference(p, ref) {
  const observations = Object.entries(ref.measurements || {});
  if (!observations.length && ref.verification_badge !== "正常对照") return "本页暂缺可对照的测量框。";
  const targets = observations.map(([type, { bbox }]) => ({ type, bbox }));
  const lines = matchBoxes(p.result.result.defects, targets).map((m) => {
    const name = types[m.type] || m.type;
    if (!m.target) return name + " · 没有对应的参考框";
    if (!m.prediction) return name + " · 未检出";
    return name + " · " + m.label + " · " + matchDetail(m);
  });
  if (!lines.length) lines.push("正常对照，未报出疑点。");
  const note =
    p.result.engine === "mock"
      ? "模拟框来自案例标注，仅用于演示对照。"
      : "比较同类原始框与实测框，IoU ≥ 0.50 记为匹配。";
  return [...lines, note].join("\n");
}
function metricText(type, m) {
  return {
    text_clipping: "可见宽度 " + m.clientWidth + " / " + m.scrollWidth + " px",
    text_overlap: "交叠 " + m.intersectionHeight + " px",
    low_contrast: "对比度 " + m.wcagContrastRatio + "，目标 " + m.wcagThreshold,
    image_distortion: "宽高比 " + m.renderedRatio + "，原图 " + m.intrinsicRatio,
    element_misalignment: "偏移 " + m.deltaPx + " px",
  }[type];
}
function readMetrics(ref) {
  const data = ref.measurements || {};
  return Object.entries(data)
    .map(([type, { metrics: m, bbox }]) => {
      const value = metricText(type, m);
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
click("stressView", () => {
  s.stressGrid = !s.stressGrid;
  s.picked = null;
  s.scope = null;
  showBatch();
});
click("viewall", () => {
  s.picked = null;
  s.stressGrid = true;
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
