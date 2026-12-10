/**
 * Node backend for the Magpie Manager extension (read-only MVP).
 *
 * Data sources, in order of preference:
 * 1. Magpie's local gateway HTTP API (JSON, fast) — usage / quotas / statusline.
 * 2. The `magpie` CLI (text, tolerant parsing) — agent list, models, profiles.
 * 3. systemctl --user / journalctl --user — service state and logs.
 *
 * The backend NEVER writes ~/.config/magpie/* directly, never spawns a shell,
 * and masks secrets before anything reaches a UI.
 */

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { parseLs, parseModels, parseProfiles, parseProviders, parsePresets, parseAgentIds, collectProvidersFromConfig, suggestPreset, parseJsonc, maskSecrets } from "./parse.mjs";

const HTTP_TIMEOUT_MS = 8000;
const CLI_TIMEOUT_MS = 15000;
const CACHE_TTL_MS = 5000;
const LOG_DEFAULT_LINES = 150;
const LOG_MAX_LINES = 500;
const LOG_LINE_CAP = 4096;
const GATEWAY_URL_RE = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]|[\w.-]+)(?::\d{1,5})?\/?$/i;
const PERIODS = new Set(["today", "7d", "30d"]);
const AGENT_ID_RE = /^[a-z][a-z0-9-]{0,40}$/;
const MODEL_ID_RE = /^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._/-]{0,127}$/i;
const PROFILE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,63}$/;
const PROVIDER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SERVICE_ACTIONS = new Set(["start", "stop", "restart"]);
const INSTALL_MODES = new Set(["default", "gui", "tui"]);
const INSTALL_SCRIPT_URL = "https://usemagpie.ai/install.sh";
const CONFIRM_WORD = "uninstall";
const TASK_TIMEOUT_MS = 15 * 60 * 1000;
const TASK_MAX_LINES = 500;
const TASK_LINE_CAP = 4096;
const LAST_KNOWN_FILE = "last-known.json";

export async function activate(ctx) {
  // 防止未捕获的异常/拒绝杀掉后端进程（官方 host 不会自动重启已崩溃的后端）
  process.on("uncaughtException", (err) => {
    console.error("[magpie-manager] uncaughtException:", err?.stack || err);
  });
  process.on("unhandledRejection", (reason) => {
    console.error("[magpie-manager] unhandledRejection:", String(reason?.stack || reason).slice(0, 500));
  });

  try {
    mkdirSync(ctx.dataDir, { recursive: true });
  } catch {
    /* already exists */
  }

  /* ------------------------------------------------------------ settings */

  function config() {
    let raw = {};
    try {
      raw = ctx.readSettings() || {};
    } catch {
      /* defaults */
    }
    let gatewayUrl = typeof raw.gatewayUrl === "string" ? raw.gatewayUrl.trim() : "";
    if (!GATEWAY_URL_RE.test(gatewayUrl)) gatewayUrl = "http://127.0.0.1:3425";
    gatewayUrl = gatewayUrl.replace(/\/+$/, "");

    let magpieBin =
      typeof raw.magpieBin === "string" && raw.magpieBin.trim()
        ? expandHome(raw.magpieBin.trim())
        : join(homedir(), ".local", "bin", "magpie");
    if (!magpieBin.startsWith("/") || magpieBin.includes("\0")) magpieBin = join(homedir(), ".local", "bin", "magpie");

    return { gatewayUrl, magpieBin };
  }

  function expandHome(p) {
    if (p === "~") return homedir();
    if (p.startsWith("~/")) return join(homedir(), p.slice(2));
    return p;
  }

  /* ------------------------------------------------------- process utils */

  function run(cmd, args, { timeoutMs = CLI_TIMEOUT_MS, maxBytes = 262144 } = {}) {
    return new Promise((resolve) => {
      let stdout = "";
      let stderr = "";
      let done = false;
      let child;
      try {
        child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
      } catch (err) {
        resolve({ code: -1, stdout: "", stderr: String(err?.message || err) });
        return;
      }
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        try {
          child.kill("SIGKILL");
        } catch {
          /* gone */
        }
        resolve({ code: -2, stdout, stderr: `${stderr}\n[timeout after ${timeoutMs}ms]` });
      }, timeoutMs);

      child.stdout?.setEncoding("utf8");
      child.stderr?.setEncoding("utf8");
      child.stdout?.on("data", (c) => {
        if (stdout.length < maxBytes) stdout += String(c);
      });
      child.stderr?.on("data", (c) => {
        if (stderr.length < maxBytes) stderr += String(c);
      });
      child.on("error", (err) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve({ code: -1, stdout, stderr: String(err?.message || err) });
      });
      child.on("close", (code) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve({ code: code ?? -1, stdout, stderr });
      });
    });
  }

  async function httpJson(url, timeoutMs = HTTP_TIMEOUT_MS) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const res = await fetch(url, { signal: ac.signal, headers: { accept: "application/json" } });
      const text = await res.text();
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return JSON.parse(text);
    } finally {
      clearTimeout(timer);
    }
  }

  async function httpText(url, timeoutMs = HTTP_TIMEOUT_MS) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const res = await fetch(url, { signal: ac.signal, headers: { accept: "text/plain" } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.text();
    } finally {
      clearTimeout(timer);
    }
  }

  /* -------------------------------------------- cache + last-known state */

  const cache = new Map(); // key -> { at, value }

  function cached(key, fn) {
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value;
    return fn();
  }

  function readLastKnown() {
    try {
      return JSON.parse(readFileSync(join(ctx.dataDir, LAST_KNOWN_FILE), "utf8"));
    } catch {
      return {};
    }
  }

  function saveLastKnown(patch) {
    const lk = readLastKnown();
    Object.assign(lk, patch, { savedAt: new Date().toISOString() });
    try {
      writeFileSync(join(ctx.dataDir, LAST_KNOWN_FILE), JSON.stringify(lk), "utf8");
    } catch {
      /* best-effort */
    }
  }

  /* ------------------------------------------------------------ systemd */

  async function serviceState() {
    // Parse Key=Value lines (not --value) — output order is not guaranteed.
    const res = await run(
      "systemctl",
      [
        "--user",
        "show",
        "magpie.service",
        "--property",
        "ActiveState,SubState,MainPID,ActiveEnterTimestampMonotonic,UnitFileState,LoadState",
      ],
      { timeoutMs: 8000 },
    );
    if (res.code !== 0 || /could not be found|not loaded/i.test(res.stderr)) {
      return { unitFound: false, active: null };
    }
    const props = {};
    for (const line of res.stdout.split("\n")) {
      const i = line.indexOf("=");
      if (i > 0) props[line.slice(0, i)] = line.slice(i + 1).trim();
    }
    const active = props.ActiveState || "";
    const loadState = props.LoadState || "";
    if (!active || /not-found/.test(loadState)) {
      return { unitFound: false, active: null };
    }
    let uptimeMs = null;
    const bootUptimeSec = readBootUptimeSec();
    const enterSec = Number(props.ActiveEnterTimestampMonotonic) / 1e6;
    if (Number.isFinite(bootUptimeSec) && Number.isFinite(enterSec) && enterSec > 0) {
      uptimeMs = Math.max(0, Math.round((bootUptimeSec - enterSec) * 1000));
    }
    return {
      unitFound: true,
      active,
      sub: props.SubState || null,
      mainPid: Number(props.MainPID) || null,
      unitFileState: props.UnitFileState || null,
      uptimeMs,
    };
  }

  function readBootUptimeSec() {
    try {
      const first = readFileSync("/proc/uptime", "utf8").split(" ")[0];
      return Number(first);
    } catch {
      return NaN;
    }
  }

  /* -------------------------------------------------------------- status */

  async function fetchGatewayRoot(gatewayUrl) {
    const root = await httpJson(gatewayUrl + "/");
    return {
      reachable: true,
      name: root.name || "magpie",
      version: root.version || null,
      pid: root.pid || null,
      serves: root.serves || null,
      apiCount: Array.isArray(root.apis) ? root.apis.length : null,
      window: Boolean(root.window),
    };
  }

  /* ------------------------------------------------------ known agent ids */

  let knownIdsCache = null; // { at, ids }

  async function knownAgentIds() {
    if (knownIdsCache && Date.now() - knownIdsCache.at < 3600_000) return knownIdsCache.ids;
    const { magpieBin } = config();
    if (!existsSync(magpieBin)) return [];
    const res = await run(magpieBin, ["__mm_probe_nonexistent__"], { timeoutMs: 10000 });
    const ids = parseAgentIds(`${res.stdout}\n${res.stderr}`);
    if (ids.length) knownIdsCache = { at: Date.now(), ids };
    return ids;
  }

  /* ------------------------------------------------------------ long tasks */

  const tasks = new Map(); // taskId -> task

  function trimTasks() {
    while (tasks.size > 16) {
      const oldest = tasks.keys().next().value;
      const t = tasks.get(oldest);
      if (t?.status === "running") break;
      tasks.delete(oldest);
    }
  }

  function killTree(proc) {
    try {
      if (process.platform !== "win32") {
        try {
          process.kill(-proc.pid, "SIGKILL");
        } catch {
          proc.kill("SIGKILL");
        }
      } else proc.kill("SIGKILL");
    } catch {
      /* already gone */
    }
  }

  function startTask(kind, cmd, args, { timeoutMs = TASK_TIMEOUT_MS, interactive = false, autoAnswers = [] } = {}) {
    const taskId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const task = {
      taskId,
      kind,
      cmd: [cmd, ...args].join(" "),
      status: "running",
      code: null,
      startedAt: Date.now(),
      endedAt: 0,
      lines: [],
      nextSeq: 0,
      proc: null,
      interactive,
      answered: [],
    };
    tasks.set(taskId, task);
    trimTasks();

    const appendTask = (text) => {
      for (const line of String(text).split("\n")) {
        if (!line.trim()) continue;
        if (task.lines.length >= TASK_MAX_LINES) task.lines.shift();
        task.lines.push({
          seq: task.nextSeq++,
          ts: Date.now(),
          text: line.length > TASK_LINE_CAP ? line.slice(0, TASK_LINE_CAP) + "…" : line,
        });
      }
    };

    let child;
    try {
      child = spawn(cmd, args, {
        detached: process.platform !== "win32",
        stdio: interactive ? ["pipe", "pipe", "pipe"] : ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      task.status = "failed";
      task.endedAt = Date.now();
      appendTask(`[spawn error] ${String(err?.message || err)}`);
      return task;
    }
    task.proc = child;

    // auto-answer yes/no prompts the CLI raises (its risk was already
    // confirmed in the UI before the task started)
    if (interactive && autoAnswers.length) {
      const tryAnswer = (chunk) => {
        for (const { pattern, response } of autoAnswers) {
          if (task.answered.includes(pattern)) continue;
          if (new RegExp(pattern).test(String(chunk))) {
            task.answered.push(pattern);
            appendTask(`[auto-answer] ${pattern} → ${JSON.stringify(response)}`);
            try {
              child.stdin?.write(response);
            } catch {
              /* stdin gone */
            }
          }
        }
      };
      child.stdout?.on("data", tryAnswer);
      child.stderr?.on("data", tryAnswer);
    }
    const timer = setTimeout(() => {
      if (task.status === "running") {
        appendTask(`[timeout after ${timeoutMs}ms — killing process tree]`);
        killTree(child);
      }
    }, timeoutMs);

    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (c) => appendTask(maskSecrets(String(c))));
    child.stderr?.on("data", (c) => appendTask(maskSecrets(String(c))));
    child.on("error", (err) => appendTask(`[spawn error] ${String(err?.message || err)}`));
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      task.status = task.status === "stopped" ? "stopped" : code === 0 ? "exited" : "failed";
      task.code = code;
      task.endedAt = Date.now();
      task.proc = null;
      appendTask(`[exited code=${code ?? "null"} signal=${signal ?? "null"}]`);
    });
    return task;
  }

  handle("writeTaskStdin", async ({ taskId, text } = {}) => {
    if (typeof taskId !== "string" || typeof text !== "string" || text.length > 4096) {
      return { ok: false, error: "invalid taskId or text" };
    }
    const task = tasks.get(taskId);
    if (!task?.proc || task.status !== "running") return { ok: false, error: "task not running" };
    try {
      task.proc.stdin?.write(text.endsWith("\n") ? text : text + "\n");
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String(err?.message || err) };
    }
  });

  function handle(name, fn) {
    ctx.handle(name, fn);
  }

  function gateConfirm(params, needText) {
    if (needText) return params?.confirmText === needText;
    return params?.confirm === true;
  }

  handle("getStatus", async () => {
    return cached("status", async () => {
      const { gatewayUrl, magpieBin } = config();
      const [gwR, svcR] = await Promise.allSettled([fetchGatewayRoot(gatewayUrl), serviceState()]);
      const gw = gwR.status === "fulfilled" ? gwR.value : { reachable: false, error: String(gwR.reason?.message || gwR.reason) };
      const svc = svcR.status === "fulfilled" ? svcR.value : { unitFound: false, active: null, error: true };
      const installed = existsSync(magpieBin);
      const degraded = [];
      if (gwR.status === "rejected") degraded.push("gateway");
      if (svcR.status === "rejected") degraded.push("service");

      if (gw.reachable) saveLastKnown({ status: { version: gw.version, savedAt: new Date().toISOString() } });

      let lastKnown = null;
      if (!gw.reachable) {
        const lk = readLastKnown();
        lastKnown = lk.status
          ? { version: lk.status.version, savedAt: lk.status.savedAt, ageMs: Date.now() - Date.parse(lk.savedAt || 0) }
          : null;
      }
      return { ok: true, installed, bin: magpieBin, gatewayUrl, service: svc, gateway: gw, degraded, lastKnown };
    });
  });

  /* ------------------------------------------------------------- agents */

  handle("getAgents", async () => {
    return cached("agents", async () => {
      const { magpieBin } = config();
      if (!existsSync(magpieBin)) return { ok: false, notInstalled: true, agents: [] };
      const res = await run(magpieBin, ["ls"]);
      if (res.code !== 0 && !res.stdout.trim()) {
        return { ok: false, error: maskSecrets(res.stderr || `exit ${res.code}`), agents: [] };
      }
      const parsed = parseLs(res.stdout);
      let knownIds = [];
      try {
        knownIds = await knownAgentIds();
      } catch {
        /* switching degrades but list still works */
      }
      const known = new Set(knownIds);
      for (const a of parsed.agents) a.idKnown = known.size === 0 ? true : known.has(a.id);
      return { ok: true, ...parsed, knownIds };
    });
  });

  handle("getModels", async ({ agent } = {}) => {
    if (typeof agent !== "string" || !AGENT_ID_RE.test(agent)) {
      return { ok: false, error: "invalid agent id" };
    }
    const { magpieBin } = config();
    if (!existsSync(magpieBin)) return { ok: false, notInstalled: true, models: [] };
    const res = await run(magpieBin, ["models", agent]);
    if (res.code !== 0 && !res.stdout.trim()) {
      return { ok: false, error: maskSecrets(res.stderr || `exit ${res.code}`), models: [] };
    }
    const parsed = parseModels(res.stdout);
    return { ok: true, agent, ...parsed };
  });

  /* -------------------------------------------- quotas / usage / statusline */

  handle("getQuotas", async () => {
    return cached("quotas", async () => {
      const { gatewayUrl } = config();
      try {
        const data = await httpJson(`${gatewayUrl}/v1/magpie/quotas`);
        saveLastKnown({ quotas: data });
        return { ok: true, data, stale: false };
      } catch (err) {
        const lk = readLastKnown();
        if (lk.quotas) {
          return { ok: true, data: lk.quotas, stale: true, staleAgeMs: Date.now() - Date.parse(lk.savedAt || 0), error: String(err?.message || err) };
        }
        return { ok: false, error: String(err?.message || err), data: null };
      }
    });
  });

  handle("getUsage", async ({ period } = {}) => {
    const p = PERIODS.has(period) ? period : "today";
    return cached(`usage:${p}`, async () => {
      const { gatewayUrl } = config();
      try {
        const data = await httpJson(`${gatewayUrl}/v1/magpie/usage?period=${p}`);
        saveLastKnown({ [`usage:${p}`]: data });
        return { ok: true, period: p, data, stale: false };
      } catch (err) {
        const lk = readLastKnown();
        const snap = lk[`usage:${p}`];
        if (snap) {
          return { ok: true, period: p, data: snap, stale: true, staleAgeMs: Date.now() - Date.parse(lk.savedAt || 0), error: String(err?.message || err) };
        }
        return { ok: false, period: p, error: String(err?.message || err), data: null };
      }
    });
  });

  handle("getUsageRequests", async ({ period } = {}) => {
    const p = PERIODS.has(period) ? period : "today";
    return cached(`usageReq:${p}`, async () => {
      const { gatewayUrl } = config();
      try {
        const data = await httpJson(`${gatewayUrl}/v1/magpie/usage/requests?period=${p}`);
        const rows = Array.isArray(data.rows) ? data.rows : [];
        return { ok: true, period: p, rows, stale: false };
      } catch (err) {
        return { ok: false, period: p, rows: [], error: String(err?.message || err) };
      }
    });
  });

  handle("getStatusline", async () => {
    return cached("statusline", async () => {
      const { gatewayUrl } = config();
      try {
        const line = (await httpText(`${gatewayUrl}/v1/magpie/statusline`)).trim();
        return { ok: true, line };
      } catch (err) {
        return { ok: false, line: null, error: String(err?.message || err) };
      }
    });
  });

  /* -------------------------------------------------- providers */

  handle("getProviders", async () => {
    return cached("providers", async () => {
      const { magpieBin } = config();
      if (!existsSync(magpieBin)) return { ok: false, notInstalled: true, providers: [] };
      const res = await run(magpieBin, ["providers"]);
      if (res.code !== 0 && !res.stdout.trim()) {
        return { ok: false, error: maskSecrets(res.stderr || `exit ${res.code}`), providers: [] };
      }
      const parsed = parseProviders(res.stdout);
      return { ok: true, ...parsed };
    });
  });

  /* ------------------------------------------------- provider management */

  // findings from the local-config scan: full keys live ONLY in this in-memory
  // map; the UI receives masked values and references findings by id.
  const findings = new Map(); // findingId -> { name, url, key, models, source }
  let findingSeq = 0;

  const SCAN_SOURCES = (home) => {
    const j = join;
    return [
      j(home, ".pi", "agent", "models.json"),
      j(home, ".pi", "agent", "models.json.before-magpie"),
      j(home, ".pi", "agent", "models.json.bak-20261208-slim"),
      j(home, ".codebuddy", "models.json"),
      j(home, ".config", "opencode", "opencode.json"),
      j(home, ".config", "opencode", "opencode.jsonc"),
      j(home, ".openclaw", "openclaw.json"),
    ];
  };

  function readConfigFile(path) {
    try {
      const st = statSync(path);
      if (st.size > 2 * 1024 * 1024) return null;
      const text = readFileSync(path, "utf8");
      try {
        return JSON.parse(text);
      } catch {
        return parseJsonc(text);
      }
    } catch {
      return null;
    }
  }

  function maskKey(key) {
    if (typeof key !== "string" || key.length < 10) return "***";
    return `${key.slice(0, 6)}***${key.slice(-4)}`;
  }

  handle("getPresets", async () => {
    return cached("presets", async () => {
      const { magpieBin } = config();
      if (!existsSync(magpieBin)) return { ok: false, notInstalled: true, presets: [] };
      const res = await run(magpieBin, ["presets"]);
      const parsed = parsePresets(res.stdout);
      return { ok: true, ...parsed };
    });
  });

  handle("scanLocalConfigs", async () => {
    const { magpieBin } = config();
    if (!existsSync(magpieBin)) return { ok: false, notInstalled: true, findings: [] };
    findings.clear();
    const out = [];
    const seenGlobal = new Set();
    for (const path of SCAN_SOURCES(homedir())) {
      const json = readConfigFile(path);
      if (!json) continue;
      const short = path.replace(homedir(), "~");
      for (const f of collectProvidersFromConfig(json, short)) {
        const dedupe = `${f.url}|${f.key.slice(-8)}`;
        if (seenGlobal.has(dedupe)) continue;
        seenGlobal.add(dedupe);
        const id = `f${++findingSeq}`;
        const suggested = suggestPreset(f.url);
        findings.set(id, f);
        out.push({
          id,
          source: short,
          name: f.name,
          url: f.url,
          keyMasked: maskKey(f.key),
          models: f.models,
          suggestedPreset: suggested,
        });
      }
    }
    return { ok: true, findings: out };
  });

  function providerAdd(args, key) {
    return new Promise((resolve) => {
      const { magpieBin } = config();
      if (!existsSync(magpieBin)) {
        resolve({ ok: false, notInstalled: true, output: [] });
        return;
      }
      let child;
      try {
        child = spawn(magpieBin, args, { stdio: ["pipe", "pipe", "pipe"] });
      } catch (err) {
        resolve({ ok: false, output: [String(err?.message || err)] });
        return;
      }
      const timer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          /* gone */
        }
      }, CLI_TIMEOUT_MS);
      let out = "";
      child.stdout?.setEncoding("utf8");
      child.stderr?.setEncoding("utf8");
      child.stdout?.on("data", (c) => (out += c));
      child.stderr?.on("data", (c) => (out += c));
      if (key !== undefined) child.stdin?.write(key);
      child.stdin?.end();
      child.on("error", (err) => {
        clearTimeout(timer);
        resolve({ ok: false, output: [String(err?.message || err)] });
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        const lines = maskSecrets(out.trim()).split("\n").filter((l) => l.trim());
        resolve({ ok: code === 0, code, output: lines });
      });
    });
  }

  const PROVIDER_KV_RE = /^(url|anthropic|responses|gemini|decide|key|models|catalog|icon|user-agent|balance|balance\.path|balance\.method|balance\.token|models\.url|media\.url|media\.api|header\.[A-Za-z0-9-]+|access\.(key|secret|token))=[\s\S]{1,2048}$/;

  function buildCustomArgs(name, fields) {
    const args = ["provider", "add", name];
    for (const kv of fields) {
      if (!PROVIDER_KV_RE.test(kv)) return { error: `invalid provider field: ${String(kv).slice(0, 60)}` };
      args.push(kv);
    }
    return { args };
  }

  handle("addProvider", async (params = {}) => {
    if (!gateConfirm(params)) return { ok: false, needConfirm: true };
    const as = params.as === "preset" ? "preset" : "custom";
    if (as === "preset") {
      const preset = params.preset;
      const key = params.key;
      if (typeof preset !== "string" || !PROVIDER_ID_RE.test(preset)) return { ok: false, error: "invalid preset id" };
      if (typeof key !== "string" || key.length < 8 || key.length > 4096) return { ok: false, error: "invalid key" };
      const r = await providerAdd(["provider", "add", preset, "-"], key);
      cache.delete("providers");
      return { ...r, added: preset };
    }
    const name = params.name;
    if (typeof name !== "string" || !PROVIDER_ID_RE.test(name)) return { ok: false, error: "invalid provider name" };
    const fields = [];
    if (typeof params.url === "string" && params.url) {
      if (!/^https?:\/\//i.test(params.url) || params.url.length > 512) return { ok: false, error: "invalid url" };
      fields.push(`url=${params.url}`);
    }
    if (typeof params.key === "string" && params.key) {
      if (params.key.length < 8 || params.key.length > 4096) return { ok: false, error: "invalid key" };
      fields.push(`key=${params.key}`);
    }
    if (typeof params.models === "string" && params.models.trim()) {
      const list = params.models.split(",").map((s) => s.trim()).filter((s) => /^[-a-zA-Z0-9._/:+]{1,128}$/.test(s));
      if (list.length) fields.push(`models=${list.join(",")}`);
    }
    if (params.apiType === "anthropic" || params.apiType === "responses" || params.apiType === "gemini") {
      fields.push(`${params.apiType}=true`);
    }
    if (!fields.some((f) => f.startsWith("url=")) && !as) return { ok: false, error: "url required" };
    const built = buildCustomArgs(name, fields);
    if (built.error) return { ok: false, error: built.error };
    const r = await providerAdd(built.args);
    cache.delete("providers");
    return { ...r, added: name };
  });

  handle("importFinding", async (params = {}) => {
    if (!gateConfirm(params)) return { ok: false, needConfirm: true };
    const f = findings.get(params.findingId);
    if (!f) return { ok: false, error: "finding not found (scan again)" };
    const as = params.as === "preset" ? "preset" : "custom";
    if (as === "preset") {
      const preset = params.preset || suggestPreset(f.url);
      if (!preset || !PROVIDER_ID_RE.test(preset)) return { ok: false, error: "no preset suggestion for this URL" };
      const r = await providerAdd(["provider", "add", preset, "-"], f.key);
      cache.delete("providers");
      findings.delete(params.findingId);
      return { ...r, added: preset };
    }
    const name = typeof params.name === "string" && params.name ? params.name : (f.name || "imported").replace(/[^a-zA-Z0-9._-]/g, "-").slice(0, 63) || "imported";
    const fields = [`url=${f.url}`, `key=${f.key}`];
    if (f.models.length) fields.push(`models=${f.models.slice(0, 64).join(",")}`);
    const built = buildCustomArgs(name, fields);
    if (built.error) return { ok: false, error: built.error };
    const r = await providerAdd(built.args);
    cache.delete("providers");
    findings.delete(params.findingId);
    return { ...r, added: name };
  });

  handle("importLink", async (params = {}) => {
    if (!gateConfirm(params)) return { ok: false, needConfirm: true };
    const link = params.link;
    if (typeof link !== "string" || !/^magpie:\/\/import\?[\w=&%+./:-]{1,2048}$/.test(link)) {
      return { ok: false, error: "expected a magpie://import?… link" };
    }
    const r = await runMagpie(["import", "-y", link], { timeoutMs: 30000 });
    cache.delete("providers");
    return { ...r, kind: "importLink" };
  });

  handle("removeProvider", async (params = {}) => {
    if (!gateConfirm(params)) return { ok: false, needConfirm: true };
    const id = params.id;
    if (typeof id !== "string" || !PROVIDER_ID_RE.test(id)) return { ok: false, error: "invalid provider id" };
    const r = await runMagpie(["provider", "rm", id]);
    cache.delete("providers");
    return { ...r, removed: id };
  });

  /* ------------------------------------------------------------ accounts */

  const ACCOUNT_ADD_AGENTS = new Set(["claude", "chatgpt", "google", "gemini", "antigravity", "copilot"]);

  handle("getAccounts", async () => {
    return cached("accounts", async () => {
      const { magpieBin } = config();
      if (!existsSync(magpieBin)) return { ok: false, notInstalled: true, accounts: [] };
      const res = await run(magpieBin, ["accounts", "--json"]);
      if (res.code !== 0 && !res.stdout.trim()) {
        return { ok: false, error: maskSecrets(res.stderr || `exit ${res.code}`), accounts: [] };
      }
      try {
        const parsed = JSON.parse(res.stdout);
        const accounts = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.data) ? parsed.data : [];
        return { ok: true, accounts };
      } catch {
        return { ok: false, accounts: [], raw: maskSecrets(res.stdout) };
      }
    });
  });

  handle("pluginLogin", async (params = {}) => {
    if (!gateConfirm(params)) return { ok: false, needConfirm: true };
    const provider = params.provider;
    if (typeof provider !== "string" || !PROVIDER_ID_RE.test(provider)) return { ok: false, error: "invalid provider id" };
    const { magpieBin } = config();
    if (!existsSync(magpieBin)) return { ok: false, notInstalled: true };
    const task = startTask("plugin-login", magpieBin, ["plugin", "login", provider, "--no-open"], {
      interactive: true,
      autoAnswers: [{ pattern: "Sign in anyway\\? \\[y/N\\]", response: "y\n" }],
    });
    return { ok: true, taskId: task.taskId, kind: "plugin-login", provider };
  });

  handle("accountsAdd", async (params = {}) => {
    if (!gateConfirm(params)) return { ok: false, needConfirm: true };
    const agent = params.agent;
    if (typeof agent !== "string" || !ACCOUNT_ADD_AGENTS.has(agent)) {
      return { ok: false, error: `agent must be one of ${[...ACCOUNT_ADD_AGENTS].join(", ")}` };
    }
    const { magpieBin } = config();
    if (!existsSync(magpieBin)) return { ok: false, notInstalled: true };
    const args = ["accounts", "add", agent];
    if (agent === "copilot" && typeof params.host === "string" && /^\.[a-z0-9.-]+\.ghe\.com$/i.test(params.host)) {
      args.push("--host", params.host);
    }
    const task = startTask("accounts-add", magpieBin, args, { interactive: true });
    return { ok: true, taskId: task.taskId, kind: "accounts-add", agent };
  });

  handle("accountImport", async (params = {}) => {
    if (!gateConfirm(params)) return { ok: false, needConfirm: true };
    const source = params.source;
    if (typeof source !== "string" || !/^[a-z][a-z0-9._-]{0,40}$/i.test(source)) return { ok: false, error: "invalid source" };
    const files = Array.isArray(params.files) ? params.files : [];
    if (!files.length || files.length > 8) return { ok: false, error: "provide 1-8 file paths" };
    for (const f of files) {
      const path = typeof f === "string" && f.startsWith("~/") ? join(homedir(), f.slice(2)) : f;
      if (typeof path !== "string" || !path.startsWith("/") || path.includes("\0") || !existsSync(path)) {
        return { ok: false, error: `file not found: ${String(f).slice(0, 120)}` };
      }
    }
    const { magpieBin } = config();
    if (!existsSync(magpieBin)) return { ok: false, notInstalled: true };
    const args = ["accounts", "import", source, ...files.map((f) => (f.startsWith("~/") ? join(homedir(), f.slice(2)) : f))];
    if (params.accessOnly === true) args.push("--access-only");
    args.push("--yes");
    const task = startTask("accounts-import", magpieBin, args);
    return { ok: true, taskId: task.taskId, kind: "accounts-import", source };
  });

  handle("accountOp", async (params = {}) => {
    if (!gateConfirm(params)) return { ok: false, needConfirm: true };
    const op = params.op;
    if (op !== "refresh" && op !== "checkin") return { ok: false, error: "op must be refresh or checkin" };
    const r = await runMagpie(["accounts", op], { timeoutMs: 60000 });
    return { ...r, op };
  });

  handle("accountForget", async (params = {}) => {
    if (!gateConfirm(params)) return { ok: false, needConfirm: true };
    const { agent } = params;
    if (typeof agent !== "string" || !AGENT_ID_RE.test(agent)) return { ok: false, error: "invalid agent" };
    const r = await runMagpie(["accounts", "signin", agent, "forget", params.label || agent]);
    cache.delete("accounts");
    return { ...r, agent };
  });

  handle("accountSwitch", async (params = {}) => {
    if (!gateConfirm(params)) return { ok: false, needConfirm: true };
    const { agent, who } = params;
    if (typeof agent !== "string" || !AGENT_ID_RE.test(agent)) return { ok: false, error: "invalid agent" };
    if (typeof who !== "string" || !/^\S{1,128}$/.test(who)) return { ok: false, error: "invalid email/name" };
    const r = await runMagpie(["accounts", "switch", agent, who]);
    return { ...r, agent, who };
  });

  handle("backup", async (params = {}) => {
    if (!gateConfirm(params)) return { ok: false, needConfirm: true };
    const passphrase = params.passphrase;
    if (typeof passphrase !== "string" || passphrase.length < 8 || passphrase.length > 256) {
      return { ok: false, error: "passphrase must be 8-256 chars" };
    }
    const { magpieBin } = config();
    if (!existsSync(magpieBin)) return { ok: false, notInstalled: true };
    const dir = join(ctx.dataDir, "backups");
    try {
      mkdirSync(dir, { recursive: true });
    } catch {
      /* exists */
    }
    const file = join(dir, `magpie-backup-${new Date().toISOString().replace(/[:.]/g, "-")}.bin`);
    const args = ["backup", file];
    if (params.signIns === true) args.push("--sign-ins");
    if (params.noKeys === true) args.push("--no-keys");
    const task = startTask("backup", magpieBin, args, { interactive: true });
    try {
      task.proc?.stdin?.write(passphrase + "\n");
    } catch {
      /* closed */
    }
    return { ok: true, taskId: task.taskId, kind: "backup", file };
  });

  handle("restore", async (params = {}) => {
    if (!gateConfirm(params)) return { ok: false, needConfirm: true };
    const { file, passphrase } = params;
    if (typeof passphrase !== "string" || passphrase.length < 8 || passphrase.length > 256) {
      return { ok: false, error: "passphrase must be 8-256 chars" };
    }
    if (typeof file !== "string" || !file.startsWith("/") || !existsSync(file)) {
      return { ok: false, error: `file not found: ${String(file).slice(0, 160)}` };
    }
    const { magpieBin } = config();
    if (!existsSync(magpieBin)) return { ok: false, notInstalled: true };
    const args = ["restore", file];
    if (params.signIns === true) args.push("--sign-ins");
    if (params.noAgents === true) args.push("--no-agents");
    const task = startTask("restore", magpieBin, args, { interactive: true });
    try {
      task.proc?.stdin?.write(passphrase + "\n");
    } catch {
      /* closed */
    }
    return { ok: true, taskId: task.taskId, kind: "restore", file };
  });

  /* -------------------------------------- magpie web console (A 方案桥接) */

  let webProc = null; // magpie web viewer process（常驻，不随 dispose 关闭）
  let consoleKey = null;

  function consoleKeyRead() {
    if (consoleKey) return consoleKey;
    try {
      consoleKey = readFileSync(join(ctx.dataDir, "console-key.txt"), "utf8").trim();
      if (consoleKey.length >= 12) return consoleKey;
    } catch {
      /* create below */
    }
    consoleKey = "mm" + Math.random().toString(36).slice(2, 12) + Date.now().toString(36);
    try {
      writeFileSync(join(ctx.dataDir, "console-key.txt"), consoleKey, "utf8");
    } catch {
      /* best-effort */
    }
    return consoleKey;
  }

  function consolePort() {
    return 3431; // 固定端口，避开用户可能自建的 3430
  }

  // 宿主资产路由基路径（同源、带会话鉴权）：
  // /api/extensions/assets/<id>/<activationId>/<digest>/assets/console/
  function consoleAssetInfo() {
    try {
      // ctx.dataDir = ~/.codexhost/host-extension-data/<id> → 宿主扩展目录在同级的 host-extensions/<id>
      const dotRoot = dirname(dirname(ctx.dataDir || ""));
      const activePath = join(dotRoot, "host-extensions", ctx.extensionId || "magpie-manager", "active.json");
      const active = JSON.parse(readFileSync(activePath, "utf8"));
      const id = ctx.extensionId || "magpie-manager";
      return `/api/extensions/assets/${id}/${active.activationId}/${active.digest}/assets/console/`;
    } catch (err) {
      return null;
    }
  }

  async function consoleHealthy() {
    try {
      const key = consoleKeyRead();
      const ac = new AbortController();
      const t = setTimeout(() => ac.abort(), 3000);
      const res = await fetch(`http://127.0.0.1:${consolePort()}/?k=${key}`, { signal: ac.signal, redirect: "manual" });
      clearTimeout(t);
      return res.status === 303 || res.status === 200;
    } catch {
      return false;
    }
  }

  handle("consoleStart", async () => {
    const key = consoleKeyRead();
    const port = consolePort();
    const info = consoleAssetInfo();
    if (await consoleHealthy()) {
      return { ok: true, base: `http://127.0.0.1:${port}`, key, assetBase: info, running: true };
    }
    const { magpieBin, gatewayUrl } = config();
    if (!existsSync(magpieBin)) return { ok: false, notInstalled: true };
    const addr = gatewayUrl.replace(/^https?:\/\//, "").replace(/\/+$/, "");
    if (webProc) {
      try {
        webProc.kill();
      } catch {
        /* gone */
      }
      webProc = null;
    }
    try {
      webProc = spawn(magpieBin, ["web", "--addr", `127.0.0.1:${port}`, "--no-open"], {
        detached: process.platform !== "win32",
        stdio: "ignore",
        env: { ...process.env, MAGPIE_ADDR: addr, MAGPIE_WEB_KEY: key },
      });
      webProc.unref?.();
    } catch (err) {
      return { ok: false, error: String(err?.message || err) };
    }
    const info2 = consoleAssetInfo();
    for (let i = 0; i < 15; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      if (await consoleHealthy()) {
        return { ok: true, base: `http://127.0.0.1:${port}`, key, assetBase: info2, running: true };
      }
    }
    return { ok: false, error: `magpie web did not become healthy on 127.0.0.1:${port}` };
  });

  handle("consoleProxy", async (params = {}) => {
    const { method = "GET", path } = params;
    if (typeof path !== "string" || !/^api\//.test(path)) return { ok: false, status: 400, body: "invalid path" };
    if (typeof params.body === "string" && params.body.length > 1024 * 1024) {
      return { ok: false, status: 413, body: "body too large" };
    }
    const key = consoleKeyRead();
    const headers = { Cookie: `magpie_web_${consolePort()}=${key}` };
    const hs = params.headers && typeof params.headers === "object" ? params.headers : {};
    for (const [k, v] of Object.entries(hs)) {
      if (/^content-(type|length)$/i.test(k) && typeof v === "string") headers[k.toLowerCase()] = v;
    }
    try {
      const ac = new AbortController();
      const t = setTimeout(() => ac.abort(), 30000);
      const res = await fetch(`http://127.0.0.1:${consolePort()}/${path}`, {
        method,
        headers,
        body: method !== "GET" && method !== "HEAD" ? params.body ?? undefined : undefined,
        signal: ac.signal,
      });
      clearTimeout(t);
      const text = await res.text();
      if (text.length > 1.8 * 1024 * 1024) {
        return { ok: false, status: 500, body: "response too large for the extension channel" };
      }
      const rh = {};
      res.headers.forEach((v, k) => {
        if (/^content-type$/i.test(k)) rh[k] = v;
      });
      return { ok: true, status: res.status, headers: rh, body: text };
    } catch (err) {
      return { ok: false, status: 502, body: String(err?.message || err) };
    }
  });

  /* ------------------------------------------------------- mutations (V1/V2) */

  async function runMagpie(args, { timeoutMs = CLI_TIMEOUT_MS } = {}) {
    const { magpieBin } = config();
    if (!existsSync(magpieBin)) return { ok: false, notInstalled: true, output: [] };
    const res = await run(magpieBin, args, { timeoutMs });
    const text = maskSecrets(`${res.stdout}\n${res.stderr}`.trim());
    const lines = text.split("\n").filter((l) => l.trim());
    return { ok: res.code === 0, code: res.code, output: lines };
  }

  handle("setAgentModel", async (params = {}) => {
    const { agent, model } = params;
    if (!gateConfirm(params)) return { ok: false, needConfirm: true };
    if (typeof agent !== "string" || !AGENT_ID_RE.test(agent)) return { ok: false, error: "invalid agent id" };
    if (typeof model !== "string" || !MODEL_ID_RE.test(model)) return { ok: false, error: "invalid model id (expected provider/model)" };
    const ids = await knownAgentIds();
    if (ids.length && !ids.includes(agent)) return { ok: false, error: `unknown agent "${agent}"` };
    const r = await runMagpie([agent, model]);
    return { ...r, agent, model };
  });

  handle("disconnectAgent", async (params = {}) => {
    const { agent } = params;
    if (!gateConfirm(params)) return { ok: false, needConfirm: true };
    if (typeof agent !== "string" || !AGENT_ID_RE.test(agent)) return { ok: false, error: "invalid agent id" };
    const ids = await knownAgentIds();
    if (ids.length && !ids.includes(agent)) return { ok: false, error: `unknown agent "${agent}"` };
    const r = await runMagpie([agent, "disconnect"]);
    cache.delete("agents"); // model column changed
    return { ...r, agent };
  });

  handle("saveProfile", async (params = {}) => {
    const { name } = params;
    if (!gateConfirm(params)) return { ok: false, needConfirm: true };
    if (typeof name !== "string" || !PROFILE_NAME_RE.test(name)) return { ok: false, error: "invalid profile name" };
    const r = await runMagpie(["save", name]);
    cache.delete("profiles");
    return { ...r, name };
  });

  handle("applyProfile", async (params = {}) => {
    const { name } = params;
    if (!gateConfirm(params)) return { ok: false, needConfirm: true };
    if (typeof name !== "string" || !PROFILE_NAME_RE.test(name)) return { ok: false, error: "invalid profile name" };
    const r = await runMagpie(["use", name]);
    cache.delete("agents");
    cache.delete("profiles");
    return { ...r, name };
  });

  handle("renameProfile", async (params = {}) => {
    const { oldName, newName } = params;
    if (!gateConfirm(params)) return { ok: false, needConfirm: true };
    if (typeof oldName !== "string" || !PROFILE_NAME_RE.test(oldName)) return { ok: false, error: "invalid profile name" };
    if (typeof newName !== "string" || !PROFILE_NAME_RE.test(newName)) return { ok: false, error: "invalid profile name" };
    const r = await runMagpie(["rename", oldName, newName]);
    cache.delete("profiles");
    return { ...r, oldName, newName };
  });

  handle("deleteProfile", async (params = {}) => {
    const { name } = params;
    if (!gateConfirm(params)) return { ok: false, needConfirm: true };
    if (typeof name !== "string" || !PROFILE_NAME_RE.test(name)) return { ok: false, error: "invalid profile name" };
    const r = await runMagpie(["rm", name]);
    cache.delete("profiles");
    return { ...r, name };
  });

  handle("testProvider", async (params = {}) => {
    const { id } = params;
    if (!gateConfirm(params)) return { ok: false, needConfirm: true };
    if (typeof id !== "string" || !PROVIDER_ID_RE.test(id)) return { ok: false, error: "invalid provider id" };
    const r = await runMagpie(["provider", "test", id], { timeoutMs: 30000 });
    return { ...r, id };
  });

  handle("serviceAction", async (params = {}) => {
    const { action } = params;
    if (!gateConfirm(params)) return { ok: false, needConfirm: true };
    if (!SERVICE_ACTIONS.has(action)) return { ok: false, error: "invalid action" };
    const res = await run("systemctl", ["--user", action, "magpie.service"], { timeoutMs: 20000 });
    if (res.code !== 0) {
      return { ok: false, action, error: maskSecrets(res.stderr || `exit ${res.code}`) };
    }
    let state = null;
    if (action === "restart" || action === "start") {
      for (let i = 0; i < 20; i++) {
        await new Promise((r) => setTimeout(r, 1000));
        const s = await serviceState();
        state = s.active;
        if (s.active === "active" || s.active === "failed") break;
      }
    } else {
      const s = await serviceState();
      state = s.active;
    }
    cache.clear(); // status/quotas/usage all changed underneath
    return { ok: true, action, state };
  });

  handle("updateCheck", async () => {
    const r = await runMagpie(["update", "check"], { timeoutMs: 60000 });
    return { ...r, kind: "updateCheck" };
  });

  handle("updateRun", async (params = {}) => {
    if (!gateConfirm(params)) return { ok: false, needConfirm: true };
    const { magpieBin } = config();
    if (!existsSync(magpieBin)) return { ok: false, notInstalled: true };
    const task = startTask("update", magpieBin, ["update"]);
    return { ok: true, taskId: task.taskId, kind: "update" };
  });

  handle("install", async (params = {}) => {
    if (!gateConfirm(params)) return { ok: false, needConfirm: true };
    const mode = INSTALL_MODES.has(params.mode) ? params.mode : "default";
    let script = "";
    try {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 30000);
      const res = await fetch(INSTALL_SCRIPT_URL, { signal: ac.signal });
      clearTimeout(timer);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      script = await res.text();
    } catch (err) {
      return { ok: false, error: `install script download failed: ${String(err?.message || err)}` };
    }
    if (!/magpie/i.test(script) || script.length < 500) {
      return { ok: false, error: "downloaded file does not look like the magpie installer" };
    }
    const scriptPath = join(ctx.dataDir, "install.sh");
    try {
      writeFileSync(scriptPath, script, { mode: 0o755 });
    } catch (err) {
      return { ok: false, error: `cannot write installer: ${String(err?.message || err)}` };
    }
    const args = ["sh", scriptPath];
    if (mode === "gui") args.push("--gui");
    if (mode === "tui") args.push("--tui");
    const cmd = args.shift();
    const task = startTask("install", cmd, args);
    return { ok: true, taskId: task.taskId, kind: "install", mode, scriptBytes: script.length };
  });

  handle("uninstall", async (params = {}) => {
    if (!gateConfirm(params, CONFIRM_WORD)) {
      return { ok: false, needConfirm: true, confirmWord: CONFIRM_WORD };
    }
    const { magpieBin } = config();
    if (!existsSync(magpieBin)) return { ok: false, notInstalled: true };
    const args = ["uninstall", "--yes"];
    if (params.keepData === true) args.push("--keep-data");
    const task = startTask("uninstall", magpieBin, args);
    return { ok: true, taskId: task.taskId, kind: "uninstall" };
  });

  handle("getTaskOutput", async ({ taskId, fromSeq } = {}) => {
    if (typeof taskId !== "string") return { ok: false, error: "invalid taskId" };
    const task = tasks.get(taskId);
    if (!task) return { ok: false, error: "task not found" };
    const from = Number.isFinite(Number(fromSeq)) ? Number(fromSeq) : 0;
    const lines = task.lines.filter((l) => l.seq >= from);
    return {
      ok: true,
      taskId,
      kind: task.kind,
      status: task.status,
      code: task.code,
      interactive: task.interactive === true,
      lines,
      nextSeq: task.nextSeq,
    };
  });

  handle("listTasks", async () => ({
    ok: true,
    tasks: [...tasks.values()].map((t) => ({
      taskId: t.taskId,
      kind: t.kind,
      status: t.status,
      code: t.code,
      cmd: t.cmd,
      startedAt: t.startedAt,
      endedAt: t.endedAt,
    })),
  }));

  handle("stopTask", async ({ taskId } = {}) => {
    if (typeof taskId !== "string") return { ok: false, error: "invalid taskId" };
    const task = tasks.get(taskId);
    if (!task) return { ok: false, error: "task not found" };
    if (task.status === "running" && task.proc) {
      task.status = "stopped";
      killTree(task.proc);
    }
    return { ok: true, taskId, status: task.status };
  });

  /* ------------------------------------------------------------ profiles */

  handle("getProfiles", async () => {
    return cached("profiles", async () => {
      const { magpieBin } = config();
      if (!existsSync(magpieBin)) return { ok: false, notInstalled: true, profiles: [] };
      const res = await run(magpieBin, ["profiles"]);
      const parsed = parseProfiles(res.stdout);
      return { ok: true, ...parsed };
    });
  });

  /* ---------------------------------------------------------------- logs */

  handle("getLogs", async ({ limit } = {}) => {
    const n = Number.isFinite(Number(limit))
      ? Math.min(LOG_MAX_LINES, Math.max(10, Math.floor(Number(limit))))
      : LOG_DEFAULT_LINES;
    const res = await run(
      "journalctl",
      ["--user", "-u", "magpie.service", "-o", "short-iso", "-n", String(n), "--no-pager"],
      { timeoutMs: 10000 },
    );
    if (res.code !== 0 && !res.stdout.trim()) {
      return { ok: false, error: maskSecrets(res.stderr || `exit ${res.code}`), lines: [] };
    }
    const lines = res.stdout
      .split("\n")
      .filter((l) => l.trim())
      .map((l) => (l.length > LOG_LINE_CAP ? l.slice(0, LOG_LINE_CAP) + "…" : l));
    return { ok: true, lines: maskSecrets(lines.join("\n")).split("\n"), truncated: lines.length >= n, unit: "magpie.service" };
  });

  return () => {
    findings.clear();
    for (const task of tasks.values()) {
      if (task.status === "running" && task.proc) killTree(task.proc);
    }
  };
}
