import { $, all, click, hide, active, icon, escape as esc, sourceName, populateIcons, size } from "./ui.js";
import { request, loadPage, audit, stress, compare } from "./api.js?v=model-switch";
import { state as s, current, replacePages, selectPage, render, switchRun, otherRun } from "./workspace.js?v=model-switch";

populateIcons();
let health = null,
  catalog = [],
  running = null,
  retry = null;
const MAX_PAGES = 24;
const modelButtons = all("#modelSwitch button");
let selectedModel = null;
let pair = null;

function setupModels(data) {
  if (!data.ready || !["local", "openrouter"].includes(data.provider)) return;
  const local = data.provider === "local";
  const models = modelButtons.map((button) =>
    data.models?.find((m) => m.provider === data.provider && m.engine === button.dataset.engine),
  );
  if (!models.every(Boolean) || !models.some((m) => m.id === data.default_model)) return;
  const [before, after] = models;
  if (local && (!after.adapter_sha256 || before.name !== after.name || before.revision !== after.revision)) return;

  const comparisonName = local ? "同一底座微调对比" : "OpenRouter 跨模型对比";
  document.title = "UI-Audit · " + comparisonName;
  $("modelSwitch").setAttribute("aria-label", comparisonName);
  modelButtons.forEach((button, i) => {
    const model = models[i];
    button.dataset.model = model.id;
    if (local) {
      model.label = i ? "微调后 · QLoRA" : "微调前 · Base";
      const epoch = model.adapter_epoch ? " · 第 " + model.adapter_epoch + " 轮" : "";
      button.title = model.name + (i ? " · QLoRA " + model.adapter_sha256.slice(0, 12) + epoch : " · 已禁用适配器");
    } else {
      const family = ["Gemma", "DeepSeek"].find((v) => model.name.toLowerCase().includes(v.toLowerCase()));
      model.label = family || model.name.split("/").pop();
      button.title = "OpenRouter · " + model.name + "（跨模型对比）";
    }
    button.onclick = () => {
      if (!running && s.type === "screenshots") selectModel(model);
    };
  });
  if (local) pair = models;
  selectedModel = models.find((m) => m.id === data.default_model);
}

function peerPages() {
  if (!pair || s.type !== "screenshots") return [];
  return otherRun(pair.find((m) => m !== selectedModel).id) || [];
}

function selectModel(next) {
  if (selectedModel === next) return;
  const previous = selectedModel;
  selectedModel = next;
  switchRun(previous.id, next.id);
  if (running || !current()) return engineLabel();
  const finished = s.pages.filter((p) => p.result || p.error).length;
  if (!finished) ready();
  else if (finished === s.pages.length) summarize();
  else status("idle", next.label + " · 尚有页面未巡检", "点击重试可继续巡检。", run);
}

function engineLabel() {
  const engine = s.type === "screenshots" ? (selectedModel?.engine ?? health?.engine) : current()?.result?.engine;
  const remote = health?.provider === "openrouter" && s.type === "screenshots";
  const switching = s.type === "screenshots" && !!selectedModel;
  hide("modelSwitch", !switching);
  hide("engineBadge", switching);
  for (const button of modelButtons) active(button, selectedModel?.id === button.dataset.model);
  $("engineBadge").dataset.engine = engine || "";
  $("engineBadge").textContent = !engine
    ? "服务未连接"
    : remote
      ? "OpenRouter · " + (selectedModel?.label || engine)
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
  const hasPeer = peerPages().some((p) => p.result || p.error);
  $("ruleLeftGroup").disabled = hasPeer;
  hide("runBothBtn", !ready || !pair || hasPeer);
  hide("runAuditBtn", !ready);
  $("runAuditBtn").disabled = !ready || !health?.ready;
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
  if (s.type === "screenshots" && selectedModel) detail += selectedModel.label + " · ";
  if (s.type === "stress") detail += "DOM 实测 · 仅检查首屏。" + s.pages[0].warnings.join(" ");
  else if (s.type === "compare") detail += "像素差异仅说明画面有变化，请按预期设计复核。";
  else
    detail +=
      sum +
      " ms" +
      (health?.engine === "mock" ? " · 模拟结果仅供演示" : "") +
      (n ? "" : "。截图无法测出键盘焦点、读屏语义或完整可访问性。");
  const peer = peerPages();
  const comparison = peer.length && peer.every((p) => p.result || p.error)
    ? (selectedModel.engine === "qlora" ? "微调前" : "微调后") + " · " + runSummary(peer)
    : "";
  if (comparison) detail += "　" + comparison;
  if (failures) {
    const rawCount = s.pages.filter((p) => p.rawText).length;
    if (rawCount === failures) {
      const title = count === 1 ? "仅返回原始回答" : rawCount + " 页仅返回原始回答";
      const reason = count === 1 ? s.pages[0].error : "部分回答未通过格式校验，请逐页查看。";
      status("raw", selectedModel.label + " · " + title, reason + "　" + comparison, run);
      return;
    }
    const title = failures < count ? failures + " 页失败，已保留成功结果" : "巡检失败";
    const prefix = selectedModel ? selectedModel.label + " · " : "";
    status("error", prefix + title, s.pages.find((p) => p.error).error, run);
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
function runSummary(pages) {
  const raw = pages.filter((p) => p.rawText).length;
  const failed = pages.filter((p) => p.error && !p.rawText).length;
  const summary = [];
  if (pages.some((p) => p.result)) summary.push(pages.reduce((n, p) => n + p.defects.length, 0) + " 处疑点");
  if (raw) summary.push(raw + " 页仅返回原始回答");
  if (failed) summary.push(failed + " 页失败");
  return summary.join("，");
}
function ready() {
  if (health && !health.ready)
    return status("error", "截图引擎未就绪", (health.reason || "") + "请检查配置后刷新页面。");
  if (pair) {
    const rule = peerPages().some((p) => p.result || p.error) ? "沿用另一版的巡检规则。" : "";
    return status("ready", "已载入 " + s.pages.length + " 页",
      selectedModel.name.split("/").pop() + " · " + selectedModel.label + "。截图将送至模型服务器。" + rule);
  }
  const remote =
    health?.provider === "openrouter"
      ? selectedModel
        ? "跨模型对比 · 截图将通过 OpenRouter 发送给 " + selectedModel.label + "。"
        : "将发送至 OpenRouter。"
      : health?.engine === "mock"
        ? "模拟结果仅供演示。"
        : "";
  status("ready", "已载入 " + s.pages.length + " 页", remote + "请核对原图，确认后开始巡检。");
}
function setBusy(v) {
  s.busy = v;
  for (const button of modelButtons) button.disabled = v;
  $("outBtn").disabled = v || !s.pages.some((p) => p.result || p.rawText);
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

async function runPages(signal, model) {
  // The server has one inference slot. Only retry pages without a valid result.
  for (const [i, p] of s.pages.entries()) {
    if (p.result) continue;
    signal.throwIfAborted();
    p.error = null;
    p.rawText = undefined;
    p.running = true;
    const progress = (waiting) => {
      const action = waiting ? "正在等待模型空闲，将自动继续" : "正在巡检";
      $("statusTitle").textContent =
        (model ? model.label + " · " : "") + action + " " + (i + 1) + " / " + s.pages.length;
    };
    progress(false);
    render();
    try {
      await audit(p, signal, model, progress);
    } catch (e) {
      signal.throwIfAborted();
      if (e.code === "ENGINE_BUSY") throw e;
      p.error = e.message || "当前页巡检失败，请重试。";
      // Explicit local-model requests can include the unparsed answer after the first line.
      if (model?.provider === "local" && e.code === "INVALID_OUTPUT" && p.error.includes("\n")) {
        const split = p.error.indexOf("\n");
        p.rawText = p.error.slice(split + 1);
        p.error = p.error.slice(0, split);
      }
    } finally {
      p.running = false;
    }
    if (p.caseId && p.result) p.other = "/api/v1/cases/" + encodeURIComponent(p.caseId) + "/assets/fixed";
  }
}
function run(both = false) {
  if (s.type !== "screenshots" || !s.pages.length || running || !health?.ready) return;
  return perform(
    "正在巡检",
    async (signal) => {
      for (const model of both ? pair : [selectedModel]) {
        signal.throwIfAborted();
        if (model) selectModel(model);
        await runPages(signal, model);
      }
      signal.throwIfAborted();
      summarize();
      render();
    },
    run,
  );
}
click("runAuditBtn", () => run());
click("runBothBtn", () => run(true));
$("ruleLeftGroup").onchange = (e) => {
  for (const p of [...s.pages, ...peerPages()])
    if (!p.caseId && !p.result) p.rule = e.target.checked ? "left_group" : "none";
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
request("health", { cache: "no-store" })
  .then((data) => {
    health = data;
    setupModels(data);
    engineLabel();
    if (!running && s.type === "screenshots" && $("statusCard").classList.contains("is-ready")) ready();
    if (!data.ready && !running && !current())
      status("error", "截图引擎未就绪", data.reason + " 仍可使用压力测试和版本对比。");
  })
  .catch(() => {
    health = { ready: false, reason: "无法连接截图服务。" };
    if (!running && s.type === "screenshots" && current()) ready();
    if (!running && !current()) status("error", "服务连接失败", "请确认服务已启动并刷新页面。");
  });
