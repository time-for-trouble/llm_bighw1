/**
 * Zero-dependency Headless Chrome/Edge CDP batch renderer (Node.js 22+/24+ built-in WebSocket).
 * Launches ONE headless browser process, renders all HTML pages in the job manifest,
 * extracts exact post-layout DOM bounding boxes, and captures crisp PNG screenshots.
 *
 * Usage: node cdp_renderer.mjs <jobs.json> <results.json>
 */

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";

const [, , jobsPath, resultsPath] = process.argv;
if (!jobsPath || !resultsPath) {
  console.error("Usage: node cdp_renderer.mjs <jobs.json> <results.json>");
  process.exit(1);
}

function findBrowser() {
  const candidates = [
    process.env.UI_AUDIT_CHROME,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error("No local Chrome/Edge executable found. Set UI_AUDIT_CHROME env var or install Playwright.");
}

class CDPClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener("open", () => resolve());
      this.ws.addEventListener("error", (err) => reject(err));
    });
    this.ws.addEventListener("message", (evt) => {
      const msg = JSON.parse(evt.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      } else if (msg.method && this.listeners.has(msg.method)) {
        for (const fn of this.listeners.get(msg.method)) fn(msg.params);
      }
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  once(eventName) {
    return new Promise((resolve) => {
      const arr = this.listeners.get(eventName) || [];
      const wrapped = (params) => {
        const cur = this.listeners.get(eventName) || [];
        this.listeners.set(eventName, cur.filter((f) => f !== wrapped));
        resolve(params);
      };
      arr.push(wrapped);
      this.listeners.set(eventName, arr);
    });
  }

  close() {
    this.ws.close();
  }
}

async function waitForWsEndpoint(proc, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    let stderrBuf = "";
    const timer = setTimeout(() => reject(new Error(`Timeout waiting for Chrome DevTools WS. stderr:\n${stderrBuf}`)), timeoutMs);
    proc.stderr.on("data", (chunk) => {
      stderrBuf += chunk.toString();
      const match = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
    proc.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Browser exited early with code ${code}. stderr:\n${stderrBuf}`));
    });
  });
}

async function main() {
  const jobs = JSON.parse(fs.readFileSync(jobsPath, "utf-8"));
  const browserPath = findBrowser();
  const userDataDir = path.join(path.dirname(resultsPath), "chrome_profile");
  fs.mkdirSync(userDataDir, { recursive: true });

  const chrome = spawn(
    browserPath,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-sandbox",
      "--disable-dev-shm-usage",
      "--remote-debugging-port=0",
      `--user-data-dir=${userDataDir}`,
      "--hide-scrollbars",
      "about:blank",
    ],
    { stdio: ["ignore", "pipe", "pipe"] }
  );

  let results = [];
  try {
    const browserWsUrl = await waitForWsEndpoint(chrome);
    const portMatch = browserWsUrl.match(/:(\d+)\//);
    const port = portMatch[1];

    // Fetch first page target via HTTP endpoint
    const listResp = await fetch(`http://127.0.0.1:${port}/json/list`);
    const targets = await listResp.json();
    let pageTarget = targets.find((t) => t.type === "page");
    if (!pageTarget) {
      const newResp = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" });
      pageTarget = await newResp.json();
    }

    const cdp = new CDPClient(pageTarget.webSocketDebuggerUrl);
    await cdp.ready;
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");

    const frameTree = await cdp.send("Page.getFrameTree");
    const mainFrameId = frameTree.frameTree.frame.id;

    for (const job of jobs) {
      const { id, html, width, height, screenshot_path, target_groups } = job;
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width,
        height,
        deviceScaleFactor: 1,
        mobile: width < 600,
      });

      const loadPromise = cdp.once("Page.loadEventFired");
      await cdp.send("Page.setDocumentContent", { frameId: mainFrameId, html });
      await Promise.race([
        loadPromise,
        new Promise((r) => setTimeout(r, 800)),
      ]);
      // Wait two animation frames for layout & font metrics to settle
      await cdp.send("Runtime.evaluate", {
        expression: "new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))",
        awaitPromise: true,
      });

      // Extract exact post-layout union bounding boxes for each injected bug group
      const expr = `(() => {
        const groups = ${JSON.stringify(target_groups)};
        const vw = ${width};
        const vh = ${height};
        return groups.map(ids => {
          let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
          let found = 0;
          for (const aid of ids) {
            const el = document.querySelector('[data-audit-id="' + aid + '"]');
            if (!el) continue;
            const r = el.getBoundingClientRect();
            if (r.width <= 0 && r.height <= 0) continue;
            x1 = Math.min(x1, r.left);
            y1 = Math.min(y1, r.top);
            x2 = Math.max(x2, r.right);
            y2 = Math.max(y2, r.bottom);
            found++;
          }
          if (!found) return null;
          const pad = 4;
          const cx1 = Math.max(0, Math.min(vw, x1 - pad));
          const cy1 = Math.max(0, Math.min(vh, y1 - pad));
          const cx2 = Math.max(0, Math.min(vw, x2 + pad));
          const cy2 = Math.max(0, Math.min(vh, y2 + pad));
          return {
            bbox_px: [Math.round(cx1), Math.round(cy1), Math.round(cx2), Math.round(cy2)],
            bbox_1000: [
              Math.round((cx1 / vw) * 1000),
              Math.round((cy1 / vh) * 1000),
              Math.round((cx2 / vw) * 1000),
              Math.round((cy2 / vh) * 1000)
            ]
          };
        });
      })()`;

      const evalRes = await cdp.send("Runtime.evaluate", {
        expression: expr,
        returnByValue: true,
      });
      const boxes = evalRes.result?.value || [];

      const shot = await cdp.send("Page.captureScreenshot", { format: "png" });
      fs.mkdirSync(path.dirname(screenshot_path), { recursive: true });
      fs.writeFileSync(screenshot_path, Buffer.from(shot.data, "base64"));

      results.push({ id, width, height, screenshot_path, boxes });
    }

    cdp.close();
    fs.writeFileSync(resultsPath, JSON.stringify(results, null, 2), "utf-8");
  } finally {
    chrome.kill("SIGKILL");
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch (_) {}
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
