/**
 * Main-window widget entry (Desktop + Web, Shadow DOM).
 * Read-only MVP: status pill + popover from shared/pill.mjs.
 */

import { createPill } from "../shared/pill.mjs";

export async function mount(root, api) {
  const pill = createPill(api, { pollMs: 15000 });
  const wrap = document.createElement("div");
  wrap.className = "mm-widget-root";
  wrap.appendChild(pill.el);
  root.appendChild(wrap);

  const onAbort = () => dispose();
  api.signal?.addEventListener("abort", onAbort);

  let disposed = false;
  function dispose() {
    if (disposed) return;
    disposed = true;
    api.signal?.removeEventListener?.("abort", onAbort);
    pill.dispose();
    wrap.replaceChildren();
    root.replaceChildren();
  }

  return dispose;
}
