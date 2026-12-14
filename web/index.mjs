/**
 * Web host injection entry — mounts the Magpie status pill into the
 * `composer-dock` quick-action area of the Web home (same region and
 * remount semantics as the script-runner extension).
 *
 * Host API contract (verified against web-native-extensions types):
 * - `api.dom.mount()` returns `{ container: HTMLElement, dispose?: () => void }`
 *   or undefined / throws while the region is not in the DOM yet.
 * - The dock is re-created when the view switches, so the host element is
 *   re-checked (`document.contains`) and re-mounted into the live region.
 */

import { createPill } from "../shared/pill.mjs";

const MOUNT_REGION = "composer-dock";
const MOUNT_RETRIES = 20;
const MOUNT_RETRY_DELAY_MS = 300;

export async function activate(api) {
  let disposed = false;
  const disposers = [];
  let host = null;

  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const fn of disposers.splice(0)) {
      try {
        fn();
      } catch {
        /* ignore */
      }
    }
  }

  api.signal?.addEventListener("abort", () => dispose());

  function attachMount(mount) {
    host = mount.container;
    try {
      host.classList.add("mm-web-host");
    } catch {
      /* container without classList — ignore */
    }
    const pill = createPill(api, { pollMs: 15000 });
    const wrap = document.createElement("div");
    wrap.className = "mm-web-root";
    wrap.style.marginLeft = "auto";  // flex 布局中推到最右
    wrap.appendChild(pill.el);
    host.appendChild(wrap);
    if (typeof mount.dispose === "function") disposers.push(mount.dispose);
    disposers.push(() => pill.dispose());
  }

  /** Mount now, retrying briefly; keep dormant (no throw) if the region never appears. */
  async function mountWithRetry() {
    for (let attempt = 0; attempt <= MOUNT_RETRIES && !disposed; attempt += 1) {
      let mount;
      try {
        mount = api.dom.mount(MOUNT_REGION);
      } catch {
        mount = undefined;
      }
      if (mount && mount.container instanceof Element) {
        attachMount(mount);
        return true;
      }
      await new Promise((resolve) => setTimeout(resolve, MOUNT_RETRY_DELAY_MS));
    }
    return false;
  }

  // The composer dock is re-created on view switches; re-mount when detached.
  const keepAlive = async () => {
    while (!disposed) {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      if (disposed) return;
      if (host && document.contains(host)) continue;
      host = null;
      await mountWithRetry();
    }
  };

  mountWithRetry();
  keepAlive();

  return dispose;
}
