/**
 * Shared status pill + popover for the Magpie Manager extension.
 * Used by both the main-window widget and the Web home injection.
 *
 * Read-only info: status, statusline, today's usage, quota windows.
 * V1: model switcher — any agent → any of its models (two selects + custom
 * input), gated by a confirm dialog and the backend's own confirm gate.
 *
 * The popover is appended to document.body (escapes clipping), so this module
 * injects its own styles into document.head once — it renders correctly both
 * inside Shadow-DOM widgets and the Web page.
 */

import { esc, fmtInt, fmtTokens, fmtCost, fmtDuration, quotaUsedPct } from "./format.mjs";
import { askConfirm } from "./confirm.mjs";


const POLL_MS = 15000;

let stylesInjected = false;

function injectStyles() {
  if (stylesInjected || typeof document === "undefined") return;
  stylesInjected = true;

const css = `
.mm-pill {
  appearance: none; display: inline-flex; align-items: center; gap: 6px;
  font: inherit; font-size: 12px; padding: 3px 10px; border-radius: 999px;
  border: 1px solid rgba(128,128,128,0.35); background: rgba(128,128,128,0.08);
  color: inherit; cursor: pointer; max-width: 260px;
}
.mm-pill-logo { display: inline-flex; align-items: center; height: 16px; }
.mm-pill-logo img { height: 16px; width: 16px; display: block; }
.mm-pill-extra { opacity: 0.8; font-variant-numeric: tabular-nums; }
.mm-dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; flex: none; }
.mm-dot--ok { background: #30a46c; } .mm-dot--warn { background: #f5a524; }
.mm-dot--down { background: #e5484d; } .mm-dot--none { background: rgba(128,128,128,0.5); }
.mm-popover {
  position: fixed; z-index: 2147483000; width: 300px;
  visibility: hidden; box-sizing: border-box;
  background: #1e2128; color: #e8eaf0;
  border: 1px solid rgba(255,255,255,0.12); border-radius: 10px;
  box-shadow: 0 8px 28px rgba(0,0,0,0.4); padding: 10px 12px;
  font-size: 12px; line-height: 1.45;
}
.mm-popover .mm-row { display: flex; align-items: baseline; gap: 8px; padding: 3px 0; flex-wrap: wrap; }
.mm-popover .mm-row-head { border-bottom: 1px solid rgba(255,255,255,0.1); padding-bottom: 5px; margin-bottom: 3px; }
.mm-popover .mm-foot { opacity: 0.55; font-size: 11px; border-top: 1px solid rgba(255,255,255,0.1); padding-top: 6px; margin-top: 5px; }
.mm-popover .mm-statusline { font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 11px; }
.mm-popover .mm-dim { opacity: 0.6; font-weight: 400; }
.mm-popover .mm-err { color: #ff7d80; }
.mm-popover .mm-ok-text { color: #4cd97b; }
.mm-popover .mm-q { display: flex; align-items: center; gap: 8px; padding: 2px 0; font-size: 11px; min-width: 0; }
.mm-popover .mm-q-name { width: 96px; min-width: 0; flex: 1 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mm-popover .mm-bar { flex: 1; height: 6px; border-radius: 999px; background: rgba(255,255,255,0.16); overflow: hidden; }
.mm-popover .mm-bar-fill { display: block; height: 100%; border-radius: 999px; }
.mm-popover .mm-bar--ok { background: #30a46c; } .mm-popover .mm-bar--warn { background: #f5a524; }
.mm-popover .mm-bar--down { background: #e5484d; }
.mm-popover .mm-q-val { min-width: 64px; text-align: right; flex: none; font-variant-numeric: tabular-nums; }
.mm-popover select, .mm-popover input {
  font: inherit; font-size: 12px; padding: 4px 6px; border-radius: 6px;
  border: 1px solid rgba(255,255,255,0.25); background: rgba(255,255,255,0.06);
  color: inherit; min-width: 0; max-width: 100%;
}
.mm-popover .mm-switch-btn {
  appearance: none; font: inherit; font-size: 12px; padding: 4px 12px;
  border-radius: 7px; cursor: pointer;
  border: 1px solid rgba(255,255,255,0.25); background: transparent; color: inherit;
}
.mm-popover .mm-switch-btn.mm-primary { background: #2563eb; border-color: #2563eb; color: #fff; }
.mm-popover .mm-switch-btn:disabled { opacity: 0.45; cursor: not-allowed; }
.mm-popover .mm-switch { margin-top: 8px; border-top: 1px solid rgba(255,255,255,0.1); padding-top: 8px; display: flex; flex-direction: column; gap: 6px; }
.mm-popover .mm-switch .mm-row { padding: 0; flex-wrap: nowrap; }
.mm-popover .mm-switch select { flex: 1; }
.mm-popover .mm-switch input { flex: 1; }
`;
  const style = document.createElement("style");
  style.id = "mm-pill-styles";
  style.textContent = css;
  document.head.appendChild(style);
}

function isZh(locale) {
  return String(locale || "").startsWith("zh");
}

function dotClass(status) {
  const s = status || {};
  if (s.installed === false || s.service?.unitFound === false) return "none";
  const active = s.service?.active === "active";
  const gw = s.gateway?.reachable === true;
  if (active && gw) return "ok";
  if (active) return "warn";
  return "down";
}

function dotTitle(status, zh) {
  const c = dotClass(status);
  if (c === "none") return zh ? "未安装 magpie" : "magpie not installed";
  if (c === "ok") return zh ? "服务运行中 · 网关可达" : "service active · gateway reachable";
  if (c === "warn") return zh ? "服务运行中 · 网关不可达" : "service active · gateway unreachable";
  return zh ? `服务状态：${status?.service?.active || "unknown"}` : `service: ${status?.service?.active || "unknown"}`;
}

function renderInfo(el, zh, data, selectedAgentId) {
  const { status, usage, quotas } = data;
  const L = {
    service: zh ? "服务" : "Service",
    uptime: zh ? "运行" : "Uptime",
    usage: zh ? "今日用量" : "Usage today",
    calls: zh ? "调用" : "calls",
    errors: zh ? "错误" : "errors",
    quotas: zh ? "额度" : "Quotas",
    stale: zh ? "（缓存）" : "(cached)",
    unavailable: zh ? "不可用" : "unavailable",
  };
  const dot = dotClass(status);
  const svc = status?.service || {};
  const gw = status?.gateway || {};
  const u = usage?.data || {};
  const rows = [];

  rows.push(
    `<div class="mm-row mm-row-head"><span class="mm-dot mm-dot--${dot}"></span>` +
      `<b>Magpie</b>${gw.version ? `<span class="mm-dim">v${esc(gw.version)}</span>` : ""}` +
      `${svc.unitFound === false || status?.installed === false ? `<span class="mm-dim">${esc(L.unavailable)}</span>` : ""}</div>`,
  );
  if (svc.unitFound) {
    rows.push(
      `<div class="mm-row">${esc(L.service)} <b>${esc(svc.active || "—")}</b>` +
        (svc.uptimeMs ? `<span class="mm-dim">${esc(L.uptime)} ${esc(fmtDuration(svc.uptimeMs))}</span>` : "") +
        `</div>`,
    );
  }
  if (usage?.ok && u.calls !== undefined) {
    rows.push(
      `<div class="mm-row">${esc(L.usage)} <b>${esc(fmtInt(u.calls))}</b> ${esc(L.calls)}` +
        ` · ${esc(fmtCost(u.cost))}${Number(u.errors) ? ` · <span class="mm-err">${esc(u.errors)} ${esc(L.errors)}</span>` : ""}` +
        ` · ${esc(fmtTokens(Number(u.input || 0) + Number(u.output || 0)))} tok` +
        `${usage.stale ? ` <span class="mm-dim">${esc(L.stale)}</span>` : ""}</div>`,
    );
  }
  if (quotas?.ok && Array.isArray(quotas.data?.data)) {
    // 只显示当前选中 agent 的 provider 的额度
    // agent.model = "magpie/<provider>/<model>" → provider 是第二段
    const agentModel = selectedAgentId && (data.agentsCache?.ok ? (data.agentsCache.agents || []) : []).find(a => a.id === selectedAgentId)?.model || null;
    const providerId = agentModel ? agentModel.split("/")[1] || null : null;
    const wins = [];
    for (const p of quotas.data.data) {
      // provider 过滤：p.id 或 p.provider 等于 providerId 时才显示；无 providerId 时全部显示
      if (providerId && p.id !== providerId && p.provider !== providerId && p.name !== providerId) continue;
      for (const w of Array.isArray(p.windows) ? p.windows : []) {
        const pct = quotaUsedPct(w);
        if (pct === null) continue;
        wins.push({ name: w.name || p.name, pct, display: w.display || null });
      }
    }
    if (wins.length) {
      rows.push(`<div class="mm-row mm-row-head">${esc(L.quotas)}</div>`);
      for (const w of wins.slice(0, 4)) {
        const pct = Math.max(0, Math.min(1, w.pct));
        const cls = pct > 0.3 ? "ok" : pct > 0.1 ? "warn" : "down";
        rows.push(
          `<div class="mm-q"><span class="mm-q-name">${esc(w.name)}</span>` +
            `<span class="mm-bar"><span class="mm-bar-fill mm-bar--${cls}" style="width:${(pct * 100).toFixed(1)}%"></span></span>` +
            `<span class="mm-q-val">${esc(w.display || `${Math.round(pct * 100)}%`)}</span></div>`,
        );
      }
    }
  }
  el.innerHTML = rows.join("");
}

export function createPill(api, { pollMs = POLL_MS } = {}) {
  injectStyles();
  const zh = isZh(api.locale);
  const invoke = async (m, p) => api.backend.invoke(m, p);
  const L = {
    switchTitle: zh ? "切换模型" : "Switch model",
    agent: zh ? "Agent" : "Agent",
    model: zh ? "模型" : "Model",
    custom: zh ? "自定义 provider/model" : "custom provider/model",
    apply: zh ? "应用" : "Apply",
    loading: zh ? "加载中…" : "Loading…",
    none: zh ? "（无）" : "(none)",
    confirmTitle: zh ? "切换模型" : "Switch model",
    ok: zh ? "切换" : "Switch",
    cancel: zh ? "取消" : "Cancel",
    failed: zh ? "失败" : "failed",
    done: zh ? "已切换" : "switched",
  };
  let disposed = false;
  let popover = null;
  let timer = null;
  let agentsCache = null;
  // 照官方 keepPick 模式：跨刷新记住上次的 agent 列表，首次打开立即有数据（不再闪 loading→纠正）
  try { agentsCache = JSON.parse(localStorage.getItem("magpie.mm.agentsCache") || "null"); } catch {}
  const saveAgentsCache = (v) => {
    agentsCache = v;
    try { localStorage.setItem("magpie.mm.agentsCache", JSON.stringify(v)); } catch {}
  };
  let quotasCache = null;
  let statusSnap = null;
  let usageSnap = null;
  let lastSnapshot = null;
  // 每 agent 的模型列表缓存（弹窗打开立即渲染，后台更新）
  let modelsCache = {};
  try { modelsCache = JSON.parse(localStorage.getItem("magpie.mm.modelsCache") || "{}"); } catch {}
  const saveModelsCache = (agentId, models) => {
    modelsCache[agentId] = { ok: true, models, at: Date.now() };
    try { localStorage.setItem("magpie.mm.modelsCache", JSON.stringify(modelsCache)); } catch {}
  };
  try { quotasCache = JSON.parse(localStorage.getItem("magpie.mm.quotasCache") || "null"); } catch {}
  const saveQuotasCache = (v) => {
    quotasCache = v;
    try { localStorage.setItem("magpie.mm.quotasCache", JSON.stringify(v)); } catch {}
  };
  // 用户手动选定的 agent（弹窗下拉），跨刷新记住；兜底：connected 的 agent
  const SEL_KEY = "magpie.mm.selectedAgent";
  const readSelectedAgent = () => {
    try { return localStorage.getItem(SEL_KEY) || null; } catch { return null; }
  };
  const saveSelectedAgent = (id) => {
    try { id ? localStorage.setItem(SEL_KEY, id) : localStorage.removeItem(SEL_KEY); } catch {}
  };
  const inferConnectedAgent = () => {
    const list = agentsCache?.ok ? (agentsCache.agents || []) : [];
    return list.find(a => a.connected) || null;
  };

  const el = document.createElement("button");
  el.type = "button";
  el.className = "mm-pill";
  el.innerHTML =
    `<span class="mm-dot mm-dot--none"></span>` +
    `<span class="mm-pill-logo"><img class="mm-logo-img" src="${new URL("../assets/magpie-logo.png", import.meta.url).href}" alt=""/></span>` +
    `<span class="mm-pill-extra"></span>`;
  const dotEl = el.querySelector(".mm-dot");
  const extraEl = el.querySelector(".mm-pill-extra");

  function closePopover() {
    if (popover) {
      popover.remove();
      popover = null;
    }
  }

  function positionPopover() {
    if (!popover) return;
    const rect = el.getBoundingClientRect();
    const pw = 300;
    const ph = popover.offsetHeight || 200;
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - pw - 12));
    let top = rect.bottom + 8;
    if (top + ph > window.innerHeight - 8) top = Math.max(8, rect.top - ph - 8);
    popover.style.left = `${left}px`;
    popover.style.top = `${top}px`;
    popover.style.visibility = "visible";
  }

  /* --------------------------------------------------- model switcher */

  function buildSwitcher(container) {
    container.innerHTML = `
      <div class="mm-row mm-row-head">${esc(L.switchTitle)}</div>
      <div class="mm-row"><select class="mm-sw-agent" aria-label="${esc(L.agent)}"></select></div>
      <div class="mm-row"><select class="mm-sw-model" aria-label="${esc(L.model)}"></select></div>
      <div class="mm-row"><span class="mm-sw-status mm-dim"></span><button type="button" class="mm-switch-btn mm-primary mm-sw-apply">${esc(L.apply)}</button></div>
    `;
    const agentSel = container.querySelector(".mm-sw-agent");
    window.__mmAgentSel = agentSel;  // 供 renderInfo 读取当前选中
    const modelSel = container.querySelector(".mm-sw-model");
    const applyBtn = container.querySelector(".mm-sw-apply");
    const statusEl = container.querySelector(".mm-sw-status");

    const fillAgents = (agents) => {
      const list = (agents || []).filter((a) => a.connected && a.id && a.idKnown !== false);
      agentSel.innerHTML = list.length
        ? list
            .map(
              (a) =>
                `<option value="${esc(a.id)}">${esc(a.name)}${a.model ? ` · ${esc(a.model)}` : ""}</option>`,
            )
            .join("")
        : `<option value="">${esc(L.none)}</option>`;
    };

    async function loadModels(agentId) {
      modelSel.innerHTML = `<option value="">${esc(L.loading)}</option>`;
      if (!agentId) {
        modelSel.innerHTML = `<option value="">${esc(L.none)}</option>`;
        return;
      }
      try {
        const res = await invoke("getModels", { agent: agentId });
        const models = res?.ok && Array.isArray(res.models) ? res.models : [];
        if (models.length) saveModelsCache(agentId, models);
        modelSel.innerHTML = models.length
          ? models
              .map(
                (m) =>
                  `<option value="${esc(m.id)}">${esc(m.id)}${m.name && m.name !== m.id ? ` · ${esc(m.name)}` : ""}</option>`,
              )
              .join("")
          : `<option value="">${esc(L.none)}</option>`;
        // 自动选中 agent 当前正在用的模型
        const agent = (agentsCache?.ok ? agentsCache.agents : []).find((a) => a.id === agentId);
        if (agent?.model) {
          const modelToFind = agent.model.replace(/^magpie\//, "");
          const match = modelSel.querySelector(`option[value="${CSS.escape(modelToFind)}"]`)
            || [...modelSel.options].find(o => o.value.endsWith("/" + modelToFind.split("/").pop()));
          if (match) modelSel.value = match.value;
        }
      } catch {
        modelSel.innerHTML = `<option value="">${esc(L.none)}</option>`;
      }
    }

    agentSel.addEventListener("change", () => { saveSelectedAgent(agentSel.value); loadModels(agentSel.value); });
    applyBtn.addEventListener("click", async () => {
      const agentId = agentSel.value;
      const model = modelSel.value;
      statusEl.className = "mm-sw-status mm-dim";
      if (!agentId || !model) return;
      const ok = await askConfirm({
        title: L.confirmTitle,
        body: [`${agentId} → `, { code: model }],
        okLabel: L.ok,
        cancelLabel: L.cancel,
      });
      if (!ok) return;
      applyBtn.disabled = true;
      statusEl.textContent = L.loading;
      try {
        const res = await invoke("setAgentModel", { agent: agentId, model, confirm: true });
        if (res?.ok) {
          statusEl.className = "mm-sw-status mm-ok-text";
          statusEl.textContent = L.done;
          refresh(true);
        } else {
          statusEl.className = "mm-sw-status mm-err";
          statusEl.textContent = res?.needConfirm
            ? L.failed
            : `${L.failed}: ${String(res?.error || res?.output?.slice(-1)?.[0] || "").slice(0, 120)}`;
        }
      } catch (err) {
        statusEl.className = "mm-sw-status mm-err";
        statusEl.textContent = `${L.failed}: ${String(err?.message || err).slice(0, 120)}`;
      } finally {
        applyBtn.disabled = false;
      }
    });

    return {
      async reload() {
        statusEl.textContent = "";
        // 先用缓存渲染（agentsCache 已是 localStorage 持久化的）
        fillAgents(agentsCache?.ok ? agentsCache.agents : []);
        const remembered = readSelectedAgent();
        if (remembered && agentSel.querySelector(`option[value="${CSS.escape(remembered)}"]`)) {
          agentSel.value = remembered;
        }
        // 模型下拉：有缓存立即渲染
        const cachedModels = modelsCache[agentSel.value];
        if (cachedModels?.ok && Array.isArray(cachedModels.models) && cachedModels.models.length) {
          modelSel.innerHTML = cachedModels.models
            .map((m) => `<option value="${esc(m.id)}">${esc(m.id)}${m.name && m.name !== m.id ? ` · ${esc(m.name)}` : ""}</option>`)
            .join("");
          const agent = (agentsCache?.ok ? agentsCache.agents : []).find((a) => a.id === agentSel.value);
          if (agent?.model) {
            const modelToFind = agent.model.replace(/^magpie\//, "");
            const match = modelSel.querySelector(`option[value="${CSS.escape(modelToFind)}"]`)
              || [...modelSel.options].find(o => o.value.endsWith("/" + modelToFind.split("/").pop()));
            if (match) modelSel.value = match.value;
          }
        } else {
          modelSel.innerHTML = `<option value="">${esc(L.loading)}</option>`;
        }
        // 后台更新 agents + models
        try {
          saveAgentsCache(await invoke("getAgents").catch(() => null));
          fillAgents(agentsCache?.ok ? agentsCache.agents : []);
          const remembered = readSelectedAgent();
          if (remembered && agentSel.querySelector(`option[value="${CSS.escape(remembered)}"]`)) {
            agentSel.value = remembered;
          }
          const res = await invoke("getModels", { agent: agentSel.value }).catch(() => null);
          if (res?.ok && Array.isArray(res.models)) saveModelsCache(agentSel.value, res.models);
          await loadModels(agentSel.value);
        } catch {
          fillAgents([]);
        }
      },
    };
  }

  async function togglePopover() {
    if (popover) {
      closePopover();
      return;
    }
    popover = document.createElement("div");
    popover.className = "mm-popover";
    popover.innerHTML = `<div class="mm-pop-info"></div><div class="mm-switch"></div>`;
    document.body.appendChild(popover);
    requestAnimationFrame(() => positionPopover());
    // 有缓存 → 立即渲染上次数据（不闪 loading）
    const hasCache = agentsCache?.ok && (quotasCache?.ok || quotasCache?.data);
    if (hasCache) {
      try {
        renderInfo(popover.querySelector(".mm-pop-info"), zh, { status: statusSnap, usage: usageSnap, quotas: quotasCache, agentsCache }, window.__mmAgentSel?.value || readSelectedAgent() || inferConnectedAgent()?.id || null);
      } catch { /* refresh 会重渲染 */ }
    } else {
      popover.querySelector(".mm-pop-info").innerHTML = `<div class="mm-row mm-dim">${esc(zh ? "加载中…" : "Loading…")}</div>`;
    }
    positionPopover();
    const switcher = buildSwitcher(popover.querySelector(".mm-switch"));
    switcher.reload().then(() => { if (!disposed) positionPopover(); });
    refresh(true);
  }

  async function refresh(force = false) {
    if (disposed) return;
    try {
      const [status, statusline, usage, quotas, agentsFresh] = await Promise.all([
        invoke("getStatus").catch(() => null),
        invoke("getStatusline").catch(() => null),
        invoke("getUsage", { period: "today" }).catch(() => null),
        invoke("getQuotas").catch(() => null),
        invoke("getAgents").catch(() => null),
      ]);
      if (quotas?.ok) saveQuotasCache(quotas);
      statusSnap = status;
      usageSnap = usage;
      lastSnapshot = { data: { status, usage, quotas: quotas?.ok ? quotas : quotasCache, agentsCache }, selectedId: window.__mmAgentSel?.value || readSelectedAgent() || inferConnectedAgent()?.id || null };
      if (agentsFresh?.ok) saveAgentsCache(agentsFresh);
      if (disposed) return;
      dotEl.className = `mm-dot mm-dot--${dotClass(status)}`;
      el.title = dotTitle(status, zh);
      const u = usage?.data || {};
      // 优先显示当前选中 agent 的 provider 的月限用量%
      let pillPct = null;
      try {
        const selectedId = window.__mmAgentSel?.value || readSelectedAgent() || inferConnectedAgent()?.id || null;
        const agent = selectedId && agentsCache?.ok ? (agentsCache.agents || []).find(a => a.id === selectedId) : null;
        const agentModel = agent?.model || "";
        const providerId = agentModel.includes("magpie/") ? agentModel.split("/")[1] : null;
        const qdata = quotasCache?.data?.data || quotas?.data?.data || [];
        const prov = providerId ? qdata.find(p => p.id === providerId || p.provider === providerId) : qdata[0];
        if (prov && Array.isArray(prov.windows)) {
          // 找月限窗口（name 含 Month/month/月），否则取最后一个窗口
          const month = prov.windows.find(w => /month|月/i.test(w.name || "")) || prov.windows[prov.windows.length - 1];
          const pct = month ? quotaUsedPct(month) : null;
          if (pct !== null) pillPct = Math.round(pct * 100); // 已用百分比
        }
      } catch { /* fallback below */ }
      if (pillPct !== null) {
        extraEl.textContent = `${pillPct}%`;
      } else {
        const credits = statusline?.line?.match(/Total credits\s+(\d+)%/);
        extraEl.textContent = credits ? `${credits[1]}%` : fmtTokens(Number(u.input || 0) + Number(u.output || 0));
      }
      if (popover) {
        try {
          renderInfo(popover.querySelector(".mm-pop-info"), zh, { status, usage, quotas: quotas?.ok ? quotas : quotasCache, agentsCache }, window.__mmAgentSel?.value || readSelectedAgent() || inferConnectedAgent()?.id || null);
        } catch (e) {
          console.warn("[mm] renderInfo fail:", e?.message || e);
          const info = popover.querySelector(".mm-pop-info");
          if (info) info.innerHTML = `<div class="mm-row mm-dim">…</div>`;
        }
        positionPopover();
      }
    } catch {
      if (disposed) return;
      dotEl.className = "mm-dot mm-dot--down";
    }
  }

  function onDocClick(e) {
    if (popover && !popover.contains(e.target) && e.target !== el && !el.contains(e.target)) closePopover();
  }
  el.addEventListener("click", togglePopover);
  document.addEventListener("click", onDocClick, true);

  refresh(true);
  timer = setInterval(() => refresh(false), pollMs);

  function dispose() {
    if (disposed) return;
    disposed = true;
    clearInterval(timer);
    document.removeEventListener("click", onDocClick, true);
    closePopover();
    el.remove();
  }

  return { el, dispose };
}
