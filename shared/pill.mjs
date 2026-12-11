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

import { esc, fmtInt, fmtTokens, fmtCost, fmtDuration, quotaLeftPct } from "./format.mjs";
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
const MM_LOGO_DATA_URI = "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA0NCA0NCI+PHBhdGggZmlsbC1ydWxlPSJldmVub2RkIiBkPSJNMS41IDUuNUMxLjMgNS43IDEuMiA2LjUgMS4yIDYuOUMxLjIgNi45IDEuMiA3IDEuMiA3LjFDMS4xIDcuNCAxLjMgOCAxLjQgOC4zQzEuNCA4LjQgMS41IDguNSAxLjUgOC43QzEuNSA4LjkgMS43IDkgMS44IDkuM0MyLjIgOS45IDIuMiAxMCAyLjMgMTAuMUMyLjQgMTAuMiAyLjUgMTAuMyAyLjYgMTAuNUMyLjggMTAuOCAzIDExLjEgMy4yIDExLjNDMy4zIDExLjMgMy40IDExLjYgMy42IDExLjhDMy44IDEyIDQuMSAxMi40IDQuMiAxMi41QzQuNyAxMyA1LjIgMTMuNyA1LjQgMTMuOUM2IDE0LjUgNi41IDE1LjEgNi43IDE1LjNDNi43IDE1LjQgNi45IDE1LjUgNi45IDE1LjdDNy4zIDE1LjkgNy43IDE2LjUgNy45IDE2LjhDNy45IDE2LjggOCAxNi45IDggMTYuOUM4LjEgMTYuOSA4LjIgMTcuMiA4LjIgMTcuM0M4LjIgMTcuMyA4LjEgMTcuMiA4LjEgMTcuMUM3LjkgMTYuOSA3LjkgMTYuOSA3LjYgMTYuNkM3LjUgMTYuNSA3LjQgMTYuNSA3LjQgMTYuM0M3LjIgMTYuMiA2LjcgMTUuNyA2LjMgMTUuMkM2LjEgMTUuMSA2IDE0LjkgNiAxNC45QzUuOSAxNC44IDUuNyAxNC43IDUuNyAxNC42QzUuNiAxNC41IDUuNCAxNC4zIDUuMyAxNC4yQzUuMSAxNC4xIDQuOSAxMy44IDQuNyAxMy41QzQuNSAxMy4zIDQuMiAxMy4xIDQuMSAxMi45QzQuMSAxMi45IDMuOCAxMi43IDMuOCAxMi41QzMuNSAxMi4zIDMgMTEuOCAyLjggMTEuNEMxLjggMTAuNSAwLjkgOS42IDAuNyA5LjZDMC42IDkuNyAwLjYgOS44IDAuNSAxMEMwLjUgMTAuMSAwLjYgMTAuMiAwLjUgMTAuM0MwLjUgMTAuNCAwLjYgMTAuNSAwLjYgMTAuNkMwLjUgMTAuNyAwLjUgMTAuOSAwLjYgMTFDMC41IDExLjEgMC42IDExLjQgMC42IDExLjVDMC45IDEyLjkgMS4zIDEzLjggMi44IDE0LjlDMi45IDE1LjEgMy4zIDE1LjMgMy40IDE1LjRDMy40IDE1LjUgMy42IDE1LjYgMy43IDE1LjdDNC4yIDE2IDYuNCAxNy44IDcgMTguNEM3LjQgMTguOCA3LjQgMTguOCA3LjUgMTguOUM3LjYgMTkgNy43IDE5IDcuNyAxOS4xQzcuNyAxOS4yIDcuOCAxOS4yIDcuOSAxOS4yQzcuOSAxOS4zIDguMSAxOS40IDguMSAxOS41QzguMiAxOS42IDguMiAxOS43IDguMyAxOS43QzguMyAxOS43IDguMyAxOS43IDguMiAxOS43QzguMiAxOS42IDguMSAxOS42IDggMTkuNkM3LjkgMTkuNSA3LjkgMTkuNCA3LjggMTkuNEM3LjcgMTkuMyA3LjYgMTkuMiA3LjYgMTkuMkM3LjYgMTkuMSA3LjUgMTkgNy4zIDE4LjlDNy4yIDE4LjkgNi45IDE4LjYgNi43IDE4LjRDNi4xIDE3LjggNC41IDE2LjYgMy41IDE2QzMuNCAxNS44IDMgMTUuNiAyLjkgMTUuNUMyLjYgMTUuMyAxLjUgMTQuNiAwLjkgMTQuM0MwLjcgMTQuMSAwLjYgMTQuMSAwLjYgMTQuMkMwLjUgMTQuNSAwLjggMTUuOSAwLjkgMTYuMUMwLjkgMTYuMiAxIDE2LjIgMC45IDE2LjNDMS4yIDE2LjggMS45IDE3LjYgMi43IDE4LjNDMi44IDE4LjUgNCAxOS4yIDQuNyAxOS41QzYuMiAyMC41IDYuNiAyMC43IDcuNCAyMS41QzguMiAyMi4yIDguNyAyMi43IDkuMyAyMy42QzkuNSAyNC4xIDkuOSAyNC40IDEwLjMgMjUuM0MxMC40IDI1LjUgMTAuNSAyNS44IDEwLjUgMjUuOEMxMC43IDI1LjggMTAuOCAyNS43IDExIDI1LjRDMTEuNiAyNSAxMS45IDI0LjYgMTIuMyAyNC4zQzEyLjggMjQgMTMgMjMuOCAxMyAyMy43QzEzLjEgMjMuNyAxMy4xIDIzLjggMTMgMjRDMTIgMjQuOCAxMSAyNiAxMC4yIDI2LjlDMTAuMSAyNy4xIDkuOSAyNy41IDkuNyAyNy43QzkuNSAyNy44IDkuNCAyOCA5LjQgMjhDOS40IDI4IDkuMyAyOC4zIDkuMSAyOC41QzguNiAyOS4yIDcuNyAzMC44IDcuNyAzMC45QzcuNyAzMSA3LjggMzEgOC4zIDMwLjhDOSAzMC40IDkuNSAzMC4yIDEwLjQgMzBDMTEuNyAyOS42IDEyLjUgMjkuNiAxMS42IDMwQzEwLjUgMzAuMiA5LjcgMzAuNiA5LjIgMzEuMkM4LjggMzEuNyA4LjggMzEuNyA5LjMgMzEuN0MxMC4xIDMxLjggMTAuOSAzMS45IDExLjYgMzIuMkMxMi44IDMyLjcgMTMuNSAzMy4xIDE1LjUgMzQuOEMxNi40IDM1LjUgMTcuMyAzNi4yIDE3LjggMzYuNEMxNy45IDM2LjUgMTguMSAzNi43IDE4LjIgMzYuOEMxOS4xIDM3LjMgMjEuMiAzOC4xIDIyLjMgMzguM0MyMi40IDM4LjMgMjIuNyAzOC4zIDIyLjggMzguM0MyMi44IDM4LjUgMjMgMzguNSAyMyAzOC41QzIzLjEgMzguNSAyMy4yIDM4LjUgMjMuMyAzOC41QzIzLjYgMzguNiAyNS45IDM4LjYgMjYuMSAzOC41QzI2LjIgMzguNSAyNi4zIDM4LjUgMjYuNCAzOC41QzI2LjUgMzguNSAyNi42IDM4LjUgMjYuNyAzOC4zQzI2LjcgMzguMyAyNyAzOC4zIDI3LjEgMzguM0MyOC4zIDM4LjEgMzAuMiAzNy4zIDMxLjQgMzYuN0MzMS41IDM2LjcgMzEuNyAzNi40IDMxLjggMzYuNEMzMi4yIDM2LjIgMzMuMiAzNS40IDMzLjQgMzUuMkMzNC4yIDM0LjUgMzUuNSAzMyAzNS44IDMyLjZDMzUuOCAzMi41IDM2IDMyLjIgMzYuMSAzMkMzNi40IDMxLjggMzYuNiAzMS40IDM2LjYgMzEuMkMzNi43IDMxLjEgMzYuOCAzMC45IDM2LjkgMzAuOEMzNy4yIDMwLjQgMzcuNSAyOS42IDM3LjcgMjkuMkMzNy43IDI5LjEgMzcuOCAyOC43IDM3LjkgMjguN0MzOC4xIDI4LjUgMzguNCAyNy4xIDM4LjUgMjYuOEMzOSAyNS4yIDM5LjEgMjMuNyAzOSAyMi40QzM5IDIyLjIgMzguOSAyMS45IDM4LjkgMjEuOEMzOC45IDIxLjcgMzguOSAyMS42IDM4LjkgMjEuNEMzOC42IDIwLjUgMzguNSAxOS45IDM4LjIgMTlDMzcuOSAxOC41IDM3LjUgMTcuNSAzNy4zIDE3LjJDMzcgMTYuOCAzNi44IDE1LjggMzYuOCAxNS4yQzM2LjggMTMuOCAzNy43IDEyLjcgMzkuNiAxMi4yQzQwLjEgMTIuMSA0MS4zIDExLjggNDIuMSAxMS43QzQzLjUgMTEuNSA0My41IDExLjUgNDMuNCAxMS4zQzQyLjkgMTAuNyA0MC45IDkuOSAzOS4yIDkuN0MzNy45IDkuNSAzOC4xIDkuNSAzNy42IDlDMzcgOC42IDM2LjQgOCAzNiA3LjlDMzYgNy44IDM1LjggNy44IDM1LjcgNy43QzM1LjEgNy4zIDM0LjIgNyAzMy4xIDYuOUMzMi42IDYuNyAzMS42IDYuOSAzMSA3QzI5LjYgNy4zIDI4LjMgOCAyNy4zIDkuMkMyNi43IDkuOCAyNi4yIDEwLjggMjUuNyAxMS43QzI1LjUgMTIuMSAyNC44IDEzLjQgMjQuNyAxMy43QzI0LjYgMTMuOSAyNC41IDE0LjEgMjQuMSAxNC43QzIzLjUgMTUuNyAyMi4xIDE2LjkgMjAuNiAxNy44QzIwLjUgMTggMjAuMyAxOC4yIDIwLjEgMTguM0MxOS43IDE4LjUgMTkuNCAxOC44IDE5LjEgMTlDMTguOSAxOS4xIDE4LjcgMTkuMyAxOC41IDE5LjRDMTggMTkuOCAxNy4yIDIwLjMgMTcgMjAuNUMxNi45IDIwLjUgMTYuOCAyMC42IDE2LjcgMjAuN0MxNi4zIDIwLjggMTYuMSAyMC45IDE2IDIwLjlDMTUuNSAyMC44IDE0LjkgMjAuNSAxNC4yIDIwLjJDMTMuNyAxOS44IDEyLjcgMTguOSAxMi40IDE4LjZDMTIuMyAxOC41IDEyLjIgMTguNCAxMi4xIDE4LjJDMTEuOSAxOCAxMS4yIDE3LjEgMTEgMTYuNkMxMC45IDE2LjUgMTAuOCAxNi40IDEwLjcgMTYuM0MxMC43IDE2LjIgMTAuNiAxNi4xIDEwLjYgMTUuOUMxMC41IDE1LjkgMTAuNCAxNS43IDEwLjQgMTUuNkMxMC4zIDE1LjUgMTAuMiAxNS4yIDEwLjEgMTVDMTAgMTQuOCA5LjggMTQuNCA5LjcgMTQuMkM5LjYgMTQgOS41IDEzLjcgOS40IDEzLjZDOS40IDEzLjQgOS4zIDEzLjIgOS4yIDEzQzkuMiAxMi44IDkgMTIuNiA5IDEyLjVDOC45IDEyLjMgOC43IDEyLjEgOC43IDEyQzguNyAxMiA4LjUgMTEuNyA4LjUgMTEuN0M4LjMgMTEuMiA4LjIgMTAuOSA3LjUgMTBDNi40IDguMyA0LjIgNi40IDIuNyA1LjhDMiA1LjUgMS42IDUuNCAxLjUgNS41Wk0yOC40IDE2LjdDMjkuMiAxNi45IDI5LjcgMTcuMiAyOS45IDE3LjdDMzAuMSAxOC4yIDMwIDE4LjkgMjkuNiAxOS40QzI5LjIgMTkuOSAyOC4yIDIwLjkgMjcuNiAyMS4yQzI2LjggMjEuNyAyNS4zIDIyLjQgMjQuMiAyMi43QzIzLjkgMjIuOCAyMy42IDIyLjkgMjMuNSAyMi45QzIyLjggMjMuMiAyMC43IDIzLjcgMTkuNiAyNEMxOSAyNC4yIDE4LjQgMjQuMyAxOC4xIDI0LjRDMTcuOSAyNC40IDE2LjEgMjQuOSAxNS4zIDI1LjFDMTQuNiAyNS4yIDE0LjcgMjUuMSAxNS43IDIzLjZDMTYuNCAyMi43IDE4LjUgMjAuNiAxOS40IDE5LjlDMjAuOCAxOC44IDIxLjQgMTguNCAyMy4yIDE3LjZDMjMuOCAxNy40IDI1LjYgMTYuOCAyNS45IDE2LjhDMjUuOSAxNi44IDI2LjMgMTYuOCAyNi42IDE2LjdDMjYuOCAxNi43IDI4LjIgMTYuNyAyOC40IDE2LjdaTTMwLjQgMjAuMkMzMC41IDIwLjMgMzAuNiAyMC42IDMwLjYgMjAuN0MzMS43IDIzLjEgMzMuNCAyNC42IDM1LjYgMjUuM0MzNi4xIDI1LjUgMzYuNyAyNS43IDM3LjIgMjUuOEMzNy43IDI1LjggMzcuOCAyNS45IDM3LjggMjYuMUMzNy43IDI2LjIgMzcuNyAyNi4zIDM3LjcgMjYuNUMzNy43IDI2LjYgMzcuNyAyNi44IDM3LjYgMjdDMzcuNCAyOC41IDM2LjggMjkuOSAzNi4xIDMxQzM2LjEgMzEuMiAzNS45IDMxLjQgMzUuOSAzMS42QzM1LjcgMzEuOSAzNS4yIDMyLjYgMzQuNyAzMy4zQzMyLjYgMzUuNiAyOS43IDM3LjMgMjYuNiAzNy44QzI2LjUgMzcuOCAyNi4zIDM3LjkgMjYuMiAzNy45QzI1LjggMzcuOSAyMy43IDM3LjkgMjMuMyAzNy45QzIzLjIgMzcuOSAyMyAzNy44IDIyLjkgMzcuOEMyMS4xIDM3LjYgMTkuMyAzNi44IDE4IDM1LjdDMTcuNyAzNS40IDE3IDM0LjcgMTYuOCAzNC41QzE2LjMgMzMuOCAxNi4xIDMzIDE2LjMgMzIuNUMxNi41IDMxLjggMTYuOCAzMS42IDE3LjkgMzEuMUMxOS4xIDMwLjUgMTkuNCAzMC40IDIwLjIgMzBDMjEuNCAyOS40IDIzLjIgMjguNCAyMy45IDI3LjlDMjMuOSAyNy44IDI0LjIgMjcuNyAyNC41IDI3LjZDMjYuMyAyNi4zIDI4IDI0LjYgMjguOSAyMi45QzI5LjUgMjIuMiAyOS43IDIxLjYgMjkuOSAyMC43QzMwLjEgMjAgMzAuMiAxOS45IDMwLjQgMjAuMloiLz48L3N2Zz4K";
.mm-pill-logo { display: inline-flex; align-items: center; height: 16px; }
.mm-pill-logo img { height: 16px; width: 16px; display: block; }
.mm-pill-extra { opacity: 0.8; font-variant-numeric: tabular-nums; }
.mm-dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; flex: none; }
.mm-dot--ok { background: #30a46c; } .mm-dot--warn { background: #f5a524; }
.mm-dot--down { background: #e5484d; } .mm-dot--none { background: rgba(128,128,128,0.5); }
.mm-popover {
  position: fixed; z-index: 2147483000; width: 300px; box-sizing: border-box;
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
        const pct = quotaLeftPct(w);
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

  const el = document.createElement("button");
  el.type = "button";
  el.className = "mm-pill";
  el.innerHTML =
    `<span class="mm-dot mm-dot--none"></span>` +
    `<span class="mm-pill-logo"><img class="mm-logo-img" src="${MM_LOGO_DATA_URI}" alt=""/></span>` +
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

    agentSel.addEventListener("change", () => loadModels(agentSel.value));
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
        try {
          saveAgentsCache(await invoke("getAgents").catch(() => null));
          fillAgents(agentsCache?.ok ? agentsCache.agents : []);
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
    popover.innerHTML = `<div class="mm-pop-info"><div class="mm-row mm-dim">${esc(zh ? "加载中…" : "Loading…")}</div></div><div class="mm-switch"></div>`;
    document.body.appendChild(popover);
    positionPopover();
    const switcher = buildSwitcher(popover.querySelector(".mm-switch"));
    switcher.reload();
    refresh(true);
  }

  async function refresh(force = false) {
    if (disposed) return;
    try {
      const [status, statusline, usage, quotas] = await Promise.all([
        invoke("getStatus").catch(() => null),
        invoke("getStatusline").catch(() => null),
        invoke("getUsage", { period: "today" }).catch(() => null),
        invoke("getQuotas").catch(() => null),
      ]);
      if (disposed) return;
      dotEl.className = `mm-dot mm-dot--${dotClass(status)}`;
      el.title = dotTitle(status, zh);
      const u = usage?.data || {};
      // 优先显示当前选中 agent 的 provider 的月限用量%
      let pillPct = null;
      try {
        const selectedId = window.__mmAgentSel ? window.__mmAgentSel.value : null;
        const agent = agentsCache?.ok ? (agentsCache.agents || []).find(a => a.id === selectedId) : null;
        const agentModel = agent?.model || "";
        const providerId = agentModel.includes("magpie/") ? agentModel.split("/")[1] : null;
        const qdata = quotas?.data?.data || [];
        const prov = providerId ? qdata.find(p => p.id === providerId || p.provider === providerId) : qdata[0];
        if (prov && Array.isArray(prov.windows)) {
          // 找月限窗口（name 含 Month/month/月），否则取最后一个窗口
          const month = prov.windows.find(w => /month|月/i.test(w.name || "")) || prov.windows[prov.windows.length - 1];
          const pct = month ? quotaLeftPct(month) : null;
          if (pct !== null) pillPct = Math.round((1 - pct) * 100); // 显示已用百分比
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
          renderInfo(popover.querySelector(".mm-pop-info"), zh, { status, usage, quotas, agentsCache }, window.__mmAgentSel ? window.__mmAgentSel.value : null);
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
