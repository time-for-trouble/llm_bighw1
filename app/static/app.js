import { $, all, click, hide, active, icon, escape as esc, sourceName, populateIcons, size } from "./ui.js";
import { request, loadPage, audit, stress, compare } from "./api.js";
import { state as s, current, replacePages, selectPage, render } from "./workspace.js";

populateIcons();
let health = null,
  catalog = [],
  running = null,
  retry = null;
const MAX_PAGES = 24;

function engineLabel() {
  const engine = s.type === "screenshots" ? health?.engine : current()?.result?.engine;
  const remote = health?.provider === "openrouter" && s.type === "screenshots";
  $("engineBadge").dataset.engine = engine || "";
  $("engineBadge").textContent = !engine
    ? "服务未连接"
    : remote
      ? "OpenRouter · " + engine
      : sourceName(engine);
  $("engineBadge").title = remote ? "截图将发送至 OpenRouter 进行推理" : health?.reason || "";
  hide("mockBanner", s.type !== "screenshots" || engine !== "mock" || !!current());
}
function status(kind, title, detail = "", action = null) {
  const card = $("statusCard");
  card.hidden = !kind;
  card.className = "notice is-" + kind;
  $("statusTitle").textContent = title;
  $("statusDetail").textContent = detail;
  const ready = kind === "ready";
  hide("ruleLabel", !ready || s.pages.some((p) => p.caseId));
  hide("runAuditBtn", !ready);
  $("runAuditBtn").disabled = !ready;
  hide("cancelAuditBtn", kind !== "loading");
  hide("retryAuditBtn", !action);
  hide("dismissError", !current() || (kind !== "error" && kind !== "idle") || action === run);
  retry = action;
  engineLabel();
}
function summarize() {
  const n = s.pages.reduce((v, p) => v + p.defects.length, 0);
  const failures = s.pages.filter((p) => p.error).length;
  const count = s.pages.length;
  const sum = s.pages.reduce((v, p) => v + (p.result?.elapsed_ms || 0), 0);
  let detail = count > 1 ? count + " 页 · " : "";
  if (s.type === "stress") detail += "DOM 实测 · 仅检查首屏。" + s.pages[0].warnings.join(" ");
  else if (s.type === "compare") detail += "像素差异仅说明画面有变化，请按预期设计复核。";
  else
    detail +=
      sum +
      " ms" +
      (health?.engine === "mock" ? " · 模拟结果仅供演示" : "") +
      (n ? "" : "。截图无法测出键盘焦点、读屏语义或完整可访问性。");
  if (failures) {
    status("error", failures + " 页失败，已保留成功结果", s.pages.find((p) => p.error).error, run);
    return;
  }
  status(
    n ? "defects" : "empty",
    s.type === "compare"
      ? n
        ? "发现 " + n + " 处变化"
        : "未检测到变化"
      : n
        ? "发现 " + n + " 处疑点"
        : "本次未发现目标缺陷",
    detail,
  );
}
function ready() {
  const remote =
    health?.provider === "openrouter"
      ? "将发送至 OpenRouter。"
      : health?.engine === "mock"
        ? "模拟结果仅供演示。"
        : "";
  status("ready", "已载入 " + s.pages.length + " 页", remote + "请核对原图，确认后开始巡检。");
}
function setBusy(v) {
  s.busy = v;
  $("outBtn").disabled = v || !s.pages.some((p) => p.result);
  for (const id of ["new", "gallery", "chooseFileBtn", "browse", "quickStress", "quickDiff"])
    $(id).disabled = v;
}
async function perform(title, fn, again) {
  if (running) return;
  const controller = new AbortController();
  running = controller;
  setBusy(true);
  $("main").inert = again !== run;
  status("loading", title);
  const start = performance.now();
  const clock = setInterval(
    () => ($("statusDetail").textContent = ((performance.now() - start) / 1000).toFixed(1) + " 秒"),
    200,
  );
  try {
    await fn(controller.signal);
  } catch (e) {
    if (!controller.signal.aborted)
      status("error", "操作未完成", e.message || "请检查文件或服务后重试。", again);
  } finally {
    clearInterval(clock);
    if (running === controller) {
      running = null;
      $("main").inert = false;
      setBusy(false);
    }
  }
}
click("cancelAuditBtn", () => {
  if (!running) return;
  running.abort();
  for (const p of s.pages) p.running = false;
  status(
    "idle",
    "已取消",
    "已保留完成的结果。正在运行的后端任务可能仍需短暂收尾。",
    s.type === "screenshots" && s.pages.some((p) => !p.result) ? run : null,
  );
  render();
});
click("retryAuditBtn", () => retry?.());
click("dismissError", () => {
  if (s.pages.some((p) => p.result || p.error)) summarize();
  else ready();
});

async function loadSources(sources) {
  if (!sources.length || running) return;
  if (sources.length > MAX_PAGES) {
    status("error", "文件过多", "每次最多载入 " + MAX_PAGES + " 页。");
    return;
  }
  await perform(
    "正在载入截图",
    async (signal) => {
      const pages = [];
      let pixels = 0;
      for (const source of sources) {
        const p = await loadPage(source, signal);
        signal.throwIfAborted();
        pixels += p.width * p.height;
        if (pixels > 60000000) throw new Error("总像素超过 6,000 万，请分批载入。");
        pages.push(p);
      }
      replacePages(pages, "screenshots");
      ready();
    },
    () => loadSources(sources),
  );
}

function run() {
  if (s.type !== "screenshots" || !s.pages.length || running) return;
  return perform(
    "正在巡检",
    async (signal) => {
      // The inference service has one resident slot. Keep successful pages on retry.
      for (const [i, p] of s.pages.entries()) {
        if (p.result) continue;
        signal.throwIfAborted();
        p.error = null;
        p.running = true;
        $("statusTitle").textContent = "正在巡检 " + (i + 1) + " / " + s.pages.length;
        render();
        try {
          await audit(p, signal);
        } catch (e) {
          signal.throwIfAborted();
          p.error = e.message || "当前页巡检失败，请重试。";
        } finally {
          p.running = false;
        }
        if (p.caseId && p.result) p.other = "/api/v1/cases/" + encodeURIComponent(p.caseId) + "/assets/fixed";
      }
      signal.throwIfAborted();
      summarize();
      render();
    },
    run,
  );
}
click("runAuditBtn", run);
$("ruleLeftGroup").onchange = (e) => {
  for (const p of s.pages) if (!p.caseId && !p.result) p.rule = e.target.checked ? "left_group" : "none";
};
click("chooseFileBtn", () => $("fileInput").click());
click("fromFile", () => {
  $("creation").close();
  $("fileInput").click();
});
$("fileInput").onchange = (e) => {
  const files = Array.from(e.target.files);
  e.target.value = "";
  loadSources(files);
};
window.addEventListener("dragover", (e) => {
  if (!e.dataTransfer.types.includes("Files")) return;
  e.preventDefault();
  if (!running && !document.querySelector("dialog[open]")) hide("dropTarget", false);
});
window.addEventListener("dragleave", (e) => {
  if (!e.relatedTarget) hide("dropTarget", true);
});
window.addEventListener("drop", (e) => {
  e.preventDefault();
  hide("dropTarget", true);
  if (!document.querySelector("dialog[open]")) loadSources(Array.from(e.dataTransfer.files));
});
window.addEventListener("paste", (e) => {
  if (!document.querySelector("dialog[open]") && e.clipboardData.files.length)
    loadSources(Array.from(e.clipboardData.files));
});

let choosingPages = false;
const selection = new Set();
const matches = () =>
  catalog.filter((c) => c.title.toLowerCase().includes($("search").value.trim().toLowerCase()));
function libraryButtons() {
  $("openCase").disabled = !selection.size;
  $("libdesc").textContent = choosingPages
    ? "当前任务 · " + s.pages.length + " 页"
    : "已选 " + selection.size + " / " + catalog.length + " 页";
  $("selectAll").textContent = matches().every((c) => selection.has(c.id)) ? "取消全选" : "全选";
  $("selectAll").disabled = !matches().length;
  all("#choices .choice").forEach((e) =>
    active(e, selection.has(choosingPages ? Number(e.dataset.key) : e.dataset.key)),
  );
}
function renderLibrary() {
  const list = choosingPages
    ? s.pages.map((p, i) => ({ id: i, title: p.name + "（" + size(p) + "）", image_url: p.url }))
    : matches();
  $("choices").innerHTML =
    list
      .map((item) => {
        const [title, ...tags] = item.title.split("（");
        const desc = tags.join("（").replace(/）$/, "");
        return (
          '<button class="choice case-chip" data-key="' +
          esc(item.id) +
          '" aria-pressed="false"><img loading="lazy" alt="" src="' +
          esc(item.image_url) +
          '"><span><span class="tick">' +
          icon("tick") +
          "</span><strong>" +
          esc(title) +
          "</strong><small>" +
          esc(desc) +
          "</small></span></button>"
        );
      })
      .join("") || "<p>没有可显示的案例，请清空搜索或检查案例目录。</p>";
  all("#choices .choice").forEach(
    (e, i) =>
      (e.onclick = () => {
        if (choosingPages) selection.clear();
        const key = list[i].id;
        if (selection.has(key)) selection.delete(key);
        else selection.add(key);
        libraryButtons();
      }),
  );
  libraryButtons();
}
async function gallery(pages = false) {
  choosingPages = pages;
  selection.clear();
  if (pages) selection.add(s.page);
  $("search").value = "";
  $("libname").textContent = pages ? "切换巡检页面" : "案例库";
  $("openCase").textContent = pages ? "切换页面" : "载入工作台";
  hide("libnote", pages);
  document.querySelector(".libtools").hidden = pages;
  $("library").showModal();
  if (!pages && !catalog.length) {
    $("choices").textContent = "正在获取案例…";
    $("openCase").disabled = true;
    try {
      catalog = (await request("cases")).cases;
    } catch {
      $("choices").textContent = "暂时无法获取案例，请关闭后重新打开。";
      return;
    }
  }
  renderLibrary();
}
click("gallery", () => gallery());
click("browse", () => gallery());
click("switchpage", () => gallery(true));
click("fromLib", () => {
  $("creation").close();
  gallery();
});
$("search").oninput = renderLibrary;
click("selectAll", () => {
  const list = matches(),
    remove = list.every((c) => selection.has(c.id));
  for (const c of list)
    if (remove) selection.delete(c.id);
    else selection.add(c.id);
  libraryButtons();
});
click("openCase", () => {
  $("library").close();
  if (choosingPages) selectPage([...selection][0]);
  else loadSources(catalog.filter((c) => selection.has(c.id)));
});

function type(index) {
  all("#taskTypes button").forEach((e, i) => active(e, i === index));
  ["imageOptions", "stressForm", "compareForm"].forEach((id, i) => hide(id, index !== i));
  $("createError").textContent = "";
}
function create(index) {
  type(index);
  $("creation").showModal();
}
all("#taskTypes button").forEach((e, i) => (e.onclick = () => type(i)));
click("new", () => create(0));
click("quickStress", () => create(1));
click("quickDiff", () => create(2));

function otherTask(kind, title, fn) {
  $("creation").close();
  const submit = () =>
    perform(
      title,
      async (signal) => {
        const pages = await fn(signal);
        signal.throwIfAborted();
        replacePages(pages, kind);
        if (kind === "stress" && pages.length > 1) s.mode = "G";
        summarize();
        render();
      },
      submit,
    );
  submit();
}
$("stressForm").onsubmit = (e) => {
  e.preventDefault();
  const url = $("address").value.trim(),
    widths = all("#stressForm input:checked").map((e) => Number(e.value));
  if (!url || !widths.length) {
    $("createError").textContent = "请填入网址并选择至少一种宽度。";
    return;
  }
  const options = { url, widths, font_scale: Number($("fontScale").value) };
  otherTask("stress", "正在渲染网页", (signal) => stress(options, signal));
};
$("compareForm").onsubmit = (e) => {
  e.preventDefault();
  const baseline = $("baseline").files[0],
    updated = $("currentFile").files[0],
    threshold = $("threshold").value;
  otherTask("compare", "正在计算变化区域", async (signal) => [
    await compare(baseline, updated, threshold, signal),
  ]);
};

render();
status("", "");
request("health")
  .then((data) => {
    health = data;
    engineLabel();
    if (!running && s.type === "screenshots" && $("statusCard").classList.contains("is-ready")) ready();
    if (!data.ready && !running && !current())
      status("error", "截图引擎未就绪", data.reason + " 仍可使用压力测试和版本对比。");
  })
  .catch(() => {
    if (!running && !current()) status("error", "服务连接失败", "请确认服务已启动并刷新页面。");
  });
