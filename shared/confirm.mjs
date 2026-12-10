/**
 * Confirmation dialog for dangerous operations — self-contained, works in
 * the extension page, the widget popover and the Web injection (injects its
 * own styles into document.head once).
 *
 * askConfirm({ title, body, danger, requireText, okLabel, cancelLabel })
 *   → Promise<boolean>
 * requireText: user must type this word exactly to enable OK (uninstall).
 */

let styleInjected = false;

function injectStyles() {
  if (styleInjected || typeof document === "undefined") return;
  styleInjected = true;
  const css = `
.mm-dialog-overlay {
  position: fixed; inset: 0; z-index: 2147483600;
  background: rgba(0,0,0,0.45);
  display: flex; align-items: center; justify-content: center;
  padding: 16px;
}
.mm-dialog {
  width: 100%; max-width: 380px; box-sizing: border-box;
  background: #1e2128; color: #e8eaf0;
  border: 1px solid rgba(255,255,255,0.14);
  border-radius: 12px; box-shadow: 0 12px 40px rgba(0,0,0,0.5);
  padding: 14px 16px; font-size: 13px; line-height: 1.5;
}
.mm-dialog-title { font-weight: 650; font-size: 14px; margin-bottom: 8px; }
.mm-dialog-title.mm-danger { color: #ff7d80; }
.mm-dialog-body { white-space: pre-wrap; word-break: break-word; opacity: 0.9; max-height: 300px; overflow-y: auto; }
.mm-dialog-body code { font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 11px; background: rgba(255,255,255,0.1); border-radius: 4px; padding: 1px 5px; word-break: break-all; }
.mm-dialog-input {
  margin-top: 10px; width: 100%; box-sizing: border-box;
  background: rgba(255,255,255,0.06); color: inherit;
  border: 1px solid rgba(255,255,255,0.25); border-radius: 7px;
  padding: 7px 10px; font: inherit;
}
.mm-dialog-actions { display: flex; gap: 8px; justify-content: flex-end; margin-top: 14px; }
.mm-dialog-btn {
  appearance: none; font: inherit; font-size: 13px;
  padding: 6px 14px; border-radius: 8px; cursor: pointer;
  border: 1px solid rgba(255,255,255,0.25);
  background: transparent; color: inherit;
}
.mm-dialog-btn.mm-ok { background: #2563eb; border-color: #2563eb; color: #fff; }
.mm-dialog-btn.mm-ok.mm-danger { background: #e5484d; border-color: #e5484d; }
.mm-dialog-btn:disabled { opacity: 0.45; cursor: not-allowed; }
`;
  const style = document.createElement("style");
  style.id = "mm-dialog-styles";
  style.textContent = css;
  document.head.appendChild(style);
}

export function askConfirm({
  title,
  body,
  danger = false,
  requireText = null,
  okLabel = "OK",
  cancelLabel = "Cancel",
} = {}) {
  injectStyles();
  return new Promise((resolve) => {
    const overlay = document.createElement("div");
    overlay.className = "mm-dialog-overlay";
    overlay.innerHTML = `
      <div class="mm-dialog" role="dialog" aria-modal="true">
        <div class="mm-dialog-title${danger ? " mm-danger" : ""}"></div>
        <div class="mm-dialog-body"></div>
        ${requireText ? `<input class="mm-dialog-input" type="text" spellcheck="false" autocomplete="off"/>` : ""}
        <div class="mm-dialog-actions">
          <button type="button" class="mm-dialog-btn mm-cancel"></button>
          <button type="button" class="mm-dialog-btn mm-ok${danger ? " mm-danger" : ""}"></button>
        </div>
      </div>
    `;
    overlay.querySelector(".mm-dialog-title").textContent = title || "";
    const bodyEl = overlay.querySelector(".mm-dialog-body");
    // body may contain <code> fragments when given as array of parts
    if (Array.isArray(body)) {
      for (const part of body) {
        if (part && part.code) {
          const c = document.createElement("code");
          c.textContent = part.code;
          bodyEl.appendChild(c);
        } else {
          bodyEl.appendChild(document.createTextNode(String(part ?? "")));
        }
      }
    } else {
      bodyEl.textContent = String(body ?? "");
    }
    const okBtn = overlay.querySelector(".mm-ok");
    const cancelBtn = overlay.querySelector(".mm-cancel");
    okBtn.textContent = okLabel;
    if (cancelLabel) {
      cancelBtn.textContent = cancelLabel;
    } else {
      cancelBtn.style.display = "none";
    }

    let done = false;
    const finish = (result, why) => {
      if (done) return;
      done = true;
      overlay.remove();
      document.removeEventListener("keydown", onKey, true);
      resolve(result);
    };
    const onKey = (e) => {
      if (e.key === "Escape") finish(false, "esc");
      if (e.key === "Enter" && !okBtn.disabled) finish(true, "enter");
    };
    document.addEventListener("keydown", onKey, true);
    overlay.addEventListener("click", (e) => {
      if (e.target === overlay) finish(false, "overlay-click");
    });
    cancelBtn.addEventListener("click", () => finish(false, "cancel-btn"));
    okBtn.addEventListener("click", () => finish(true, "ok-btn"));

    document.body.appendChild(overlay);

    if (requireText) {
      const input = overlay.querySelector(".mm-dialog-input");
      okBtn.disabled = true;
      input.addEventListener("input", () => {
        okBtn.disabled = input.value.trim() !== requireText;
      });
      input.focus();
    } else {
      okBtn.focus();
    }
  });
}
