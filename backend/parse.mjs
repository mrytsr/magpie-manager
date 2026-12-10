/**
 * Parsers for magpie CLI text output + secret masking.
 *
 * magpie's CLI is human-oriented (no --json for `ls`/`models`/`profiles` as of
 * v0.1.5807), so these parsers are deliberately tolerant: anything that does
 * not fit the expected shape is returned as "raw" lines instead of throwing.
 * They are unit-tested in test/parse.test.mjs against real captured output.
 */

/**
 * Parse the authoritative agent-id list from magpie's "unknown agent" error:
 *   magpie: unknown agent "x" (try: agy, aionui, air, …)
 */
export function parseAgentIds(text) {
  const m = /try:\s*([a-z0-9][a-z0-9-]*(?:,\s*[a-z0-9][a-z0-9-]*)*)/.exec(String(text ?? ""));
  if (!m) return [];
  return m[1].split(/,\s*/).map((s) => s.trim()).filter(Boolean);
}

/** Best-effort display-name → CLI agent-id map (verified against magpie's own agent list). */
export const AGENT_ID_HINTS = {
  "claude code": "claude",
  codex: "codex",
  "gemini cli": "gemini",
  "antigravity cli": "antigravity",
  opencode: "opencode",
  pi: "pi",
  "cursor cli": "cursor",
  zed: "zed",
  "deepseek harness": "dsh",
  "command code": "commandcode",
  omp: "omp",
  "hermes agent": "hermes",
  "kimi code": "kimi",
  "qwen code": "qwen",
  openclaw: "openclaw",
  "minimax code": "minimax-code",
  cline: "cline",
  qoder: "qoder",
  "qoder cn": "qoder-cn",
  "grok build": "grok",
  zcode: "zcode",
  workbuddy: "workbuddy",
  codebuddy: "codebuddy",
  paseo: "paseo",
  "t3 code": "t3code",
};

const NULL_MODEL = /^(—+|-|auth\s*—|provider\s*—|cli not found|not installed)$/i;
const PATH_TAIL = /\s((?:~|\.{1,2}|\/)\/?\S+)$/;

/**
 * Parse `magpie ls` output.
 * Returns { agents: [{name, id, model, effort, thinking, configPath, connected}], ok, raw? }.
 * `raw` is set (and ok=false) when no line could be parsed at all.
 */
export function parseLs(text) {
  const agents = [];
  const raw = [];
  for (const line of String(text ?? "").split("\n")) {
    const m = /^ {2}(\S.*?)\s{2,}(\S.*?)\s*$/.exec(line);
    if (!m) continue;
    raw.push(line);
    const name = m[1].trim();
    let rest = m[2];
    const pm = PATH_TAIL.exec(rest);
    const configPath = pm ? pm[1] : null;
    const status = pm ? rest.slice(0, pm.index).trim() : rest.trim();

    const segs = status
      .split(/\s+·\s+/)
      .map((s) => s.trim())
      .filter(Boolean);

    let model = null;
    let effort = null;
    let thinking = null;
    for (const seg of segs) {
      const em = /^effort\s+(\S+)$/.exec(seg);
      if (em) {
        effort = em[1] === "—" ? null : em[1];
        continue;
      }
      const tm = /^thinking\s+(\S+)$/.exec(seg);
      if (tm) {
        thinking = tm[1] === "—" ? null : tm[1];
        continue;
      }
      const sm = /^small\s+(\S+)$/.exec(seg);
      if (sm) continue; // small-model segment, not the primary model
      if (!model && !NULL_MODEL.test(seg)) model = seg;
    }

    const notFound = /CLI not found/i.test(status);
    agents.push({
      name,
      id: AGENT_ID_HINTS[name.toLowerCase()] || guessId(name),
      model,
      effort,
      thinking,
      configPath,
      connected: Boolean(configPath) && !notFound && model !== null && model.includes("magpie/"),
      statusText: status || null,
    });
  }
  return agents.length
    ? { ok: true, agents }
    : { ok: false, agents: [], raw: String(text ?? "").split("\n") };
}

function guessId(name) {
  return String(name).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || null;
}

/**
 * Parse `magpie models <agent>` output.
 * Shape (v0.1.5807): provider header lines ("  WorkBuddy"), model lines
 * ("  workbuddy/glm-5.3-flash  GLM-5.3-Flash  low/high/max"), commentary lines.
 */
export function parseModels(text) {
  const models = [];
  const notes = [];
  let provider = null;
  for (const line of String(text ?? "").split("\n")) {
    if (!line.trim()) continue;
    const mm = /^ {2,}([a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._/-]*)\s{2,}(\S.*?)\s*$/.exec(line);
    if (mm) {
      const rest = mm[2].trim();
      const effortM = /(^|\s{2,})([a-z]+(?:\/[a-z]+)+)\s*$/.exec(rest);
      const efforts = effortM && /^[a-z]+(\/[a-z]+)+$/.test(effortM[2]) ? effortM[2].split("/") : null;
      const name = efforts ? rest.slice(0, effortM.index).trim() : rest;
      models.push({ id: mm[1], name: name || null, provider, efforts });
      continue;
    }
    const hm = /^ {2}([A-Z][\w .&'()-]{1,40})\s*$/.exec(line);
    if (hm && !line.includes("·")) {
      provider = hm[1].trim();
      continue;
    }
    notes.push(line.trim());
  }
  return models.length
    ? { ok: true, models }
    : { ok: false, models: [], notes: notes.length ? notes : String(text ?? "").split("\n") };
}

/**
 * Parse `magpie profiles` output. Two known shapes:
 *   empty:  "no profiles yet · magpie save <name>"
 *   listed: "✓ <name>  <agent> <model> · <agent> <model> · …"  (one line per profile)
 */
export function parseProfiles(text) {
  const s = String(text ?? "");
  if (/no profiles yet/i.test(s)) return { ok: true, profiles: [], raw: s };
  const profiles = [];
  for (const line of s.split("\n")) {
    if (/magpie save|magpie use|magpie profiles/i.test(line)) continue;
    let t = line.trim();
    if (!t) continue;
    t = t.replace(/^[✓✔●○•]\s*/, "");
    if (!t) continue;
    let name = t;
    let detail = null;
    const gap = /\s{2,}/.exec(t);
    if (gap && gap.index > 0) {
      name = t.slice(0, gap.index).trim();
      detail = t.slice(gap.index).trim();
    } else {
      const dot = /\s+·\s+/.exec(t);
      if (dot && dot.index > 0) {
        name = t.slice(0, dot.index).trim();
        detail = t.slice(dot.index).trim();
      }
    }
    if (name) profiles.push({ name, detail });
  }
  return profiles.length
    ? { ok: true, profiles }
    : { ok: false, profiles: [], raw: s };
}

/**
 * Parse `magpie providers` output. One line per provider, fields separated by
 * 2+ spaces:
 *   WorkBuddy  workbuddy  copilot.tencent.com  ● signed in as 唐小J  1 of 18 models · fetched 20m ago  ← Pi
 */
export function parseProviders(text) {
  const providers = [];
  const raw = [];
  for (const line of String(text ?? "").split("\n")) {
    if (!line.trim()) continue;
    const segs = line.trim().split(/\s{2,}/);
    if (segs.length < 3 || !/^[A-Za-z]/.test(segs[0])) continue;
    raw.push(line);
    const [name, id, host, ...rest] = segs;
    let signedIn = null;
    let user = null;
    let modelsTotal = null;
    let modelsExposed = null;
    let fetchedAgo = null;
    let agents = [];
    for (const seg of rest) {
      const bm = /^([●○•°])\s*$/.exec(seg);
      if (bm) {
        signedIn = bm[1] === "●" || bm[1] === "•";
        continue;
      }
      const sm = /^([●○•°])\s*signed in as (.+)$/.exec(seg);
      if (sm) {
        signedIn = sm[1] === "●" || sm[1] === "•";
        user = sm[2].trim();
        continue;
      }
      const mm = /(\d+) of (\d+) models/.exec(seg);
      if (mm) {
        modelsExposed = Number(mm[1]);
        modelsTotal = Number(mm[2]);
        const fm = /fetched (.+)$/.exec(seg);
        if (fm) fetchedAgo = fm[1].trim();
        continue;
      }
      const am = /^←\s*(.+)$/.exec(seg);
      if (am) agents = am[1].split(/,\s*/).map((s) => s.trim()).filter(Boolean);
    }
    providers.push({
      name,
      id,
      host: host || null,
      signedIn,
      user,
      modelsExposed,
      modelsTotal,
      fetchedAgo,
      agents,
    });
  }
  return providers.length
    ? { ok: true, providers }
    : { ok: false, providers: [], raw: String(text ?? "").split("\n") };
}

/**
 * Parse `magpie presets` output:
 *   section headers: "partners (sponsors)" / "vendors"
 *   rows: "  Kimi Code  kimi  magpie provider add kimi <key>"
 */
export function parsePresets(text) {
  const presets = [];
  let section = null;
  for (const line of String(text ?? "").split("\n")) {
    const t = line.trim();
    if (!t) continue;
    if (/^partners/i.test(t)) {
      section = "partners";
      continue;
    }
    if (/^vendors/i.test(t)) {
      section = "vendors";
      continue;
    }
    const segs = t.split(/\s{2,}/);
    if (segs.length >= 3 && /^[a-z0-9][a-z0-9._-]*$/i.test(segs[1]) && /magpie provider add/i.test(segs[2])) {
      presets.push({ name: segs[0], id: segs[1], section: section || "vendors" });
    }
  }
  return presets.length ? { ok: true, presets } : { ok: false, presets: [], raw: String(text ?? "") };
}

/** Suggest a magpie preset id for a base URL (best-effort, UI hint only). */
export function suggestPreset(url) {
  const u = String(url || "").toLowerCase();
  const table = [
    ["ark.cn-beijing.volces.com", "volcengine"],
    ["volces.com", "volcengine"],
    ["api.deepseek.com", "deepseek"],
    ["api.moonshot.cn", "moonshot-cn"],
    ["api.moonshot.ai", "moonshot"],
    ["open.bigmodel.cn", "zhipu"],
    ["api.z.ai", "zai"],
    ["api.minimax.cn", "minimax-cn"],
    ["api.minimax.io", "minimax"],
    ["api.anthropic.com", "anthropic"],
    ["api.openai.com", "openai"],
    ["dashscope.aliyuncs.com", "qwen-cn"],
    ["api.x.ai", "xai"],
    ["generativelanguage.googleapis.com", "google"],
    ["api.stepfun.com", "stepfun"],
    ["open.longcat.chat", "longcat"],
    ["lkeap.cloud.tencent.com", "tencent-cloud"],
    ["huaweicloud.com", "huaweicloud"],
    ["qianfan.baidubce.com", "baidu-qianfan"],
    ["api.tokenfactory.nebius.com", "nebius"],
    ["aihubmix.com", "aihubmix"],
  ];
  for (const [host, id] of table) if (u.includes(host)) return id;
  return null;
}

const SECRET_FIELD_RE = /^(apiKey|api_key|key|token|secret)$/i;
const URL_FIELD_RE = /^(baseUrl|base_url|url|endpoint)$/i;
const MAGPIE_HOST_RE = /(127\.0\.0\.1|localhost|\[::1\])(:\d+)?\/|^\.?\/magpie\//i;

function isSecretFieldName(k) {
  return SECRET_FIELD_RE.test(k) || /[_-]key$|[_-]token$|[_-]secret$/i.test(k);
}

/**
 * Deep-walk a parsed JSON config and collect provider-ish nodes:
 * any object carrying a URL field and a secret field, with a non-magpie URL.
 * Returns [{ name, url, key, models, source }].
 */
export function collectProvidersFromConfig(json, source) {
  const found = [];
  const seen = new Set();
  const GENERIC_KEYS = new Set(["providers", "provider", "vendors", "vendor", "configs", "config", "env", "settings", "models"]);
  const visit = (node, hint) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item, hint);
      return;
    }
    let url = null;
    let key = null;
    for (const [k, v] of Object.entries(node)) {
      if (typeof v !== "string" || !v) continue;
      if (URL_FIELD_RE.test(k) && /^https?:\/\//i.test(v)) url = v;
      if (isSecretFieldName(k) && v.length >= 8) key = v;
    }
    if (url && key && !MAGPIE_HOST_RE.test(url)) {
      const models = [];
      const mraw = node.models;
      if (Array.isArray(mraw)) {
        for (const m of mraw) {
          const id = typeof m === "string" ? m : m && typeof m === "object" && (m.id || m.model);
          if (id) models.push(String(id));
        }
      }
      const dedupe = `${url}|${key.slice(-8)}`;
      if (!seen.has(dedupe)) {
        seen.add(dedupe);
        found.push({
          name: hint || (typeof node.id === "string" ? node.id : null) || (typeof node.name === "string" ? node.name : null) || null,
          url,
          key,
          models,
          source,
        });
      }
    }
    for (const [k, v] of Object.entries(node)) {
      if (v && typeof v === "object" && k !== "models") {
        const idLike = typeof k === "string" && /^[a-z][a-z0-9._-]{1,40}$/i.test(k) && !GENERIC_KEYS.has(k.toLowerCase());
        visit(v, idLike ? k : hint);
      }
    }
  };
  visit(json, undefined);
  return found;
}

/** Strip JSONC comments so JSON.parse can run on opencode-style configs. */
export function parseJsonc(text) {
  return JSON.parse(
    String(text)
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|\s)\/\/[^\n]*/g, "$1"),
  );
}

const SECRET_LINE = /(key|token|secret|password|passwd|cookie|authorization|credential)/i;

/**
 * Mask obvious secrets in CLI/log text before it reaches the UI.
 * - `Bearer …` tokens
 * - `key=value` / `key: value` lines whose key looks sensitive
 *   (any *key / *token word, including gateway_key, caller_keys…)
 * - `sk-…`-style API keys anywhere
 */
export function maskSecrets(text) {
  return String(text ?? "")
    .split("\n")
    .map((line) => {
      let out = line;
      out = out.replace(/(Bearer\s+)\S+/gi, "$1***");
      if (SECRET_LINE.test(out)) {
        out = out.replace(
          /((?:[\w-]*key|[\w-]*token|secret[\w-]*|password|passwd|cookie|authorization|credential[\w-]*)\s*[=:]\s*"?)(?!Bearer\b)[^\s"]+/gi,
          "$1***",
        );
      }
      out = out.replace(/sk-[A-Za-z0-9_-]{8,}/g, "sk-***");
      return out;
    })
    .join("\n");
}
