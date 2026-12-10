/**
 * Formatting helpers shared by the page / web / widget UIs (pure functions).
 */

export function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function fmtInt(n) {
  if (!Number.isFinite(Number(n))) return "—";
  return Number(n).toLocaleString("en-US");
}

/** 1234 → "1.2k", 53696000 → "53.7M" */
export function fmtTokens(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return "—";
  const abs = Math.abs(v);
  if (abs >= 1e12) return `${(v / 1e12).toFixed(2)}T`;
  if (abs >= 1e9) return `${(v / 1e9).toFixed(2)}G`;
  if (abs >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${(v / 1e3).toFixed(1)}k`;
  return String(v);
}

export function fmtCost(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return "—";
  if (Math.abs(v) >= 100) return `$${v.toFixed(0)}`;
  if (Math.abs(v) >= 1) return `$${v.toFixed(2)}`;
  if (Math.abs(v) >= 0.01) return `$${v.toFixed(3)}`;
  return v === 0 ? "$0" : `$${v.toFixed(4)}`;
}

export function fmtPct(x) {
  const v = Number(x);
  if (!Number.isFinite(v)) return "—";
  return `${(v * 100).toFixed(v < 0.1 && v > 0 ? 1 : 0)}%`;
}

/** 987654321 ms → "11d 10h 20m" */
export function fmtDuration(ms) {
  const v = Number(ms);
  if (!Number.isFinite(v) || v < 0) return "—";
  const m = Math.floor(v / 60000);
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  const mm = m % 60;
  if (d > 0) return `${d}d ${h}h ${mm}m`;
  if (h > 0) return `${h}h ${mm}m`;
  return `${mm}m`;
}

/** ISO date or "—" */
export function fmtDate(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const p = (x) => String(x).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/**
 * Fraction (0..1) of a quota window that is still LEFT.
 * Magpie windows carry `amount` (absolute remaining) + `limit`, while
 * `remaining`/`used` are percentages — prefer amount, fall back to percent.
 * Returns null when the window has no usable numbers.
 */
export function quotaLeftPct(w) {
  const limit = Number(w?.limit);
  if (!Number.isFinite(limit) || limit <= 0) return null;
  const amount = Number(w?.amount);
  if (Number.isFinite(amount)) return Math.max(0, Math.min(1, amount / limit));
  const remaining = Number(w?.remaining);
  const used = Number(w?.used);
  if (Number.isFinite(remaining) && Number.isFinite(used) && Math.abs(remaining + used - 100) < 1e-6) {
    return Math.max(0, Math.min(1, remaining / 100));
  }
  if (Number.isFinite(remaining) && remaining <= limit) return Math.max(0, Math.min(1, remaining / limit));
  return null;
}
