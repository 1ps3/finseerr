// Reusable Desktop UX Helpers (extracted from iD Interface)
// - initRangeScrollWheel(): Hover scroll-wheel + auto --slider-pct progress fill for all <input type="range">
// - syncSliderFill() / syncAllSliderFills(): Update active track fill after programmatic slider.value changes
// - initStudioMicroInteractions(): rAF-throttled hover spotlight, click flash, slider/readout live highlight & sliding pills (macOS Liquid Glass kept pure Apple HIG)
// - initSlidingPills(): GPU-composited sliding pill indicator with FLIP re-render memory & ARIA support for .ui-seg-group and .ui-nav-tabs
// - flashButton() / runButtonAction() / wireUpdateCheckButton() / flashSliderReset(): Width-locked confirmation & update-check lifecycle helpers
// - showToast(): Lightweight stacked notifications mounted on document.body
// - showNamePromptModal(): Themed modal for naming custom presets/profiles
// - showCloseActionModal(): First-close "Minimize to Tray / Menu Bar vs. Quit" modal

/**
 * Sync the filled left-side progress bar (`--slider-pct`) on a range input so
 * `.ui-slider` tracks stay unmistakably readable across all 10 Studio & Liquid Glass themes.
 */
export function syncSliderFill(el) {
  if (!el || el.type !== "range") return;
  const min = el.min !== "" ? Number(el.min) : 0;
  const max = el.max !== "" ? Number(el.max) : 100;
  const val = Number(el.value);
  const span = max - min;
  const frac = span > 0 ? Math.max(0, Math.min(1, (val - min) / span)) : 0;
  el.style.setProperty("--slider-frac", frac.toFixed(5));
  el.style.setProperty("--slider-has-fill", frac > 0 ? "1" : "0");
  el.style.setProperty("--slider-pct", `${(frac * 100).toFixed(2)}%`);
}

export function syncAllSliderFills(root = document) {
  root?.querySelectorAll?.('input[type="range"]').forEach(syncSliderFill);
}

/**
 * Enable scroll-wheel adjustment + automatic active-track fill on every <input type="range">.
 * Steps by whole numbers by default; hold Shift for the slider's native fine step.
 */
export function initRangeScrollWheel() {
  syncAllSliderFills(document);

  document.addEventListener("input", (e) => syncSliderFill(e.target), true);
  document.addEventListener("change", (e) => syncSliderFill(e.target), true);

  if (typeof MutationObserver !== "undefined" && document.body) {
    const obs = new MutationObserver((muts) => {
      for (const m of muts) {
        for (const node of m.addedNodes) {
          if (node.nodeType !== 1) continue;
          if (node.classList?.contains("fs-media-card") || node.classList?.contains("fs-req-row")) {
            continue;
          }
          if (node.matches?.('input[type="range"]')) syncSliderFill(node);
          else if (node.childElementCount > 0) syncAllSliderFills(node);
        }
      }
    });
    obs.observe(document.body, { childList: true, subtree: true });
  }

  document.addEventListener(
    "wheel",
    (e) => {
      const el = e.target?.closest?.('input[type="range"]');
      if (!el || el.disabled) return;
      // Shift+wheel arrives as horizontal scroll (deltaY === 0) in Chromium/WebKit
      const delta = e.deltaY || e.deltaX;
      if (!delta) return;
      e.preventDefault();
      e.stopPropagation();
      const min = el.min !== "" ? Number(el.min) : 0;
      const max = el.max !== "" ? Number(el.max) : 100;
      const nativeStep = el.step && el.step !== "any" ? Number(el.step) : 1;
      const deltaStep = e.shiftKey ? nativeStep : Math.max(1, nativeStep);
      const dir = delta < 0 ? 1 : -1;
      const cur = Number(el.value);
      let next = Math.max(min, Math.min(max, cur + dir * deltaStep));
      next = !e.shiftKey && deltaStep === 1 ? Math.round(next) : Math.round(next * 100) / 100;
      if (next !== cur) {
        el.value = String(next);
        syncSliderFill(el);
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
      }
    },
    { passive: false }
  );
}

/**
 * Themed naming dialog (works across all 10 Studio themes + macOS Liquid Glass).
 */
export function showNamePromptModal({
  title = "Save Custom Preset",
  defaultName = "Custom 1",
  placeholder = "Preset name…",
  maxLength = 32,
  onSave,
}) {
  const backdrop = document.createElement("div");
  backdrop.className = "ui-modal-backdrop";
  backdrop.innerHTML = `
    <div class="ui-modal-card" role="dialog" aria-modal="true" style="width:310px;display:flex;flex-direction:column;gap:10px;">
      <h3 class="ui-section-title" id="uiPromptTitle" style="margin:0;font-size:12px;color:var(--text-primary);"></h3>
      <input type="text" class="ui-input" id="uiPromptInput" />
      <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:2px;">
        <button type="button" class="ui-btn" id="uiPromptCancel">Cancel</button>
        <button type="button" class="ui-btn is-accent" id="uiPromptConfirm">Save</button>
      </div>
    </div>
  `;
  backdrop.querySelector("#uiPromptTitle").textContent = String(title ?? "");
  const input = backdrop.querySelector("#uiPromptInput");
  input.maxLength = Number.isFinite(Number(maxLength)) ? Math.max(1, Number(maxLength)) : 32;
  input.placeholder = String(placeholder ?? "");
  input.value = String(defaultName ?? "");

  const dismiss = () => {
    window.removeEventListener("keydown", onKey);
    backdrop.remove();
  };
  const commit = () => {
    const clean = input.value.trim();
    if (!clean) {
      input.focus();
      return;
    }
    dismiss();
    onSave?.(clean);
  };
  const onKey = (ev) => {
    if (ev.key === "Escape") {
      ev.preventDefault();
      dismiss();
    } else if (ev.key === "Enter" && ev.target === input) {
      ev.preventDefault();
      commit();
    }
  };
  window.addEventListener("keydown", onKey);
  backdrop.addEventListener("click", (ev) => {
    if (ev.target === backdrop) dismiss();
  });
  backdrop.querySelector("#uiPromptCancel").addEventListener("click", dismiss);
  backdrop.querySelector("#uiPromptConfirm").addEventListener("click", commit);

  document.body.appendChild(backdrop);
  requestAnimationFrame(() => {
    input.focus();
    input.select();
  });
}

/**
 * First-close behavior prompt: asks whether closing minimizes to Tray / Menu Bar or quits.
 * Store the chosen action separately per OS (`closeActionMac` vs `closeActionWin`).
 */
export function showCloseActionModal({ appName = "App", isMacOS = false, onChoose }) {
  const backdrop = document.createElement("div");
  backdrop.className = "ui-modal-backdrop";
  const targetSurface = isMacOS ? "top menu bar" : "system tray";
  const hideLabel = isMacOS ? "Minimize to Menu Bar" : "Minimize to Tray";
  backdrop.innerHTML = `
    <div class="ui-modal-card" role="dialog" aria-modal="true" style="width:340px;text-align:center;display:flex;flex-direction:column;gap:10px;">
      <h3 class="ui-section-title" id="uiCloseTitle" style="margin:0;font-size:13px;color:var(--text-primary);"></h3>
      <p id="uiCloseDesc" style="margin:0;font-size:12px;color:var(--text-secondary);line-height:1.45;"></p>
      <div style="font-size:10.5px;color:var(--text-muted);">You can change this anytime in Settings.</div>
      <div style="display:flex;gap:8px;justify-content:center;margin-top:4px;">
        <button type="button" class="ui-btn is-accent" id="uiCloseTray"></button>
        <button type="button" class="ui-btn is-danger-solid" id="uiCloseQuit">Quit App</button>
      </div>
      <button type="button" class="ui-btn" id="uiCloseCancel" style="align-self:center;margin-top:2px;">Cancel</button>
    </div>
  `;
  backdrop.querySelector("#uiCloseTitle").textContent = `Close ${String(appName ?? "App")}`;
  backdrop.querySelector("#uiCloseDesc").textContent = `Would you like to minimize to the ${targetSurface} or quit the app?`;
  backdrop.querySelector("#uiCloseTray").textContent = hideLabel;

  const dismiss = () => {
    window.removeEventListener("keydown", onKey);
    backdrop.remove();
  };
  const onKey = (ev) => {
    if (ev.key === "Escape") {
      ev.preventDefault();
      dismiss();
    }
  };
  window.addEventListener("keydown", onKey);
  backdrop.addEventListener("click", (ev) => {
    if (ev.target === backdrop) dismiss();
  });
  backdrop.querySelector("#uiCloseCancel").addEventListener("click", dismiss);
  backdrop.querySelector("#uiCloseTray").addEventListener("click", () => {
    dismiss();
    onChoose?.("tray");
  });
  backdrop.querySelector("#uiCloseQuit").addEventListener("click", () => {
    dismiss();
    onChoose?.("quit");
  });
  document.body.appendChild(backdrop);
}

const activeToasts = new Map(); // id -> { el, timer, dismiss }

function getToastStack() {
  let stack = document.getElementById("uiToastStack");
  if (!stack) {
    stack = document.createElement("div");
    stack.id = "uiToastStack";
    stack.className = "ui-toast-stack";
    stack.setAttribute("role", "status");
    stack.setAttribute("aria-live", "polite");
    document.body.appendChild(stack);
  }
  return stack;
}

/**
 * Show a lightweight themed toast notification mounted on document.body.
 * @param {string} message - Plain text message (rendered safely via textContent).
 * @param {{ tone?: "neutral"|"ok"|"warn"|"danger", duration?: number, id?: string|null }} [opts]
 * @returns {() => void} Dismiss callback.
 */
export function showToast(message, { tone = "neutral", duration = 2600, id = null } = {}) {
  const stack = getToastStack();
  const toneClass =
    tone === "ok" || tone === "warn" || tone === "danger" ? `is-${tone}` : "";

  if (id && activeToasts.has(id)) {
    const existing = activeToasts.get(id);
    clearTimeout(existing.timer);
    existing.el.className = `ui-toast ${toneClass} is-visible`.trim();
    existing.el.querySelector(".ui-toast-msg").textContent = String(message ?? "");
    if (duration > 0) {
      existing.timer = setTimeout(existing.dismiss, duration);
    }
    return existing.dismiss;
  }

  // Cap stack to 4 visible toasts so rapid actions never flood the viewport
  while (stack.children.length >= 4) {
    const oldest = stack.firstElementChild;
    if (!oldest) break;
    oldest._uiDismiss?.(true);
    if (oldest.isConnected) oldest.remove();
  }

  const el = document.createElement("div");
  el.className = `ui-toast ${toneClass}`.trim();

  const dot = document.createElement("span");
  dot.className = "ui-toast-dot";
  const msg = document.createElement("span");
  msg.className = "ui-toast-msg";
  msg.textContent = String(message ?? "");
  el.append(dot, msg);
  stack.appendChild(el);

  let dismissed = false;
  let timer = null;
  const dismiss = (immediate = false) => {
    if (dismissed) return;
    dismissed = true;
    clearTimeout(timer);
    if (id && activeToasts.get(id)?.el === el) {
      activeToasts.delete(id);
    }
    if (immediate) {
      el.remove();
      return;
    }
    el.classList.remove("is-visible");
    setTimeout(() => el.remove(), 190);
  };
  el._uiDismiss = dismiss;

  el.addEventListener("click", () => dismiss(false));
  requestAnimationFrame(() => el.classList.add("is-visible"));

  if (duration > 0) {
    timer = setTimeout(() => dismiss(false), duration);
  }
  if (id) {
    activeToasts.set(id, { el, timer, dismiss });
  }
  return dismiss;
}

const SPOTLIGHT_SEL =
  ".ui-btn, button.ui-pill, .ui-tile, .ui-seg-btn, .ui-nav-item, .ui-win-btn, .ui-stepper-btn, .ui-color-btn, .ui-menu-opt, .ui-tray-item, .tray-menu-item";
// Note: .ui-switch intentionally excluded — spring pill stretch + smooth color glide + hover halo
// already provide crisp tactile feedback without a capture-phase pre-toggle pulse ring mismatch.
const CLICK_FLASH_SEL =
  ".ui-btn, button.ui-pill, .ui-tile, .ui-seg-btn, .ui-nav-item, .ui-win-btn, .ui-stepper-btn, .ui-color-btn, .ui-menu-opt, .ui-tray-item, .tray-menu-item, .ui-select, .ui-checkbox, .ui-radio-dot";

let microInteractionsReady = false;
let slidingPillsReady = false;
let lastPointerX = null;
let lastPointerY = null;

function isLiquidGlassActive() {
  return document.documentElement.dataset.theme === "liquidglass";
}

function triggerClickPulse(el, clientX, clientY) {
  if (!el || el.disabled || el.classList.contains("no-flash")) return;
  if (clientX || clientY) {
    const rect = el.getBoundingClientRect();
    el.style.setProperty("--mx", `${(clientX - rect.left).toFixed(1)}px`);
    el.style.setProperty("--my", `${(clientY - rect.top).toFixed(1)}px`);
  } else {
    el.style.setProperty("--mx", "50%");
    el.style.setProperty("--my", "50%");
  }
  clearTimeout(el._uiClickFlashTimer);
  el.classList.remove("is-clicked");
  void el.offsetWidth;
  el.classList.add("is-clicked");
  el._uiClickFlashTimer = setTimeout(() => {
    el.classList.remove("is-clicked");
  }, 360);
}

function findPairedReadout(slider) {
  if (!slider) return null;
  if (slider.dataset.readout) {
    return document.querySelector(slider.dataset.readout);
  }
  const prev = slider.previousElementSibling;
  if (prev) {
    if (prev.classList?.contains("ui-readout")) return prev;
    const inPrev = prev.querySelector?.(".ui-readout");
    if (inPrev) return inPrev;
  }
  const parent = slider.parentElement;
  if (parent) {
    const readouts = parent.querySelectorAll?.(":scope > .ui-readout, :scope > .ui-field-row .ui-readout");
    if (readouts?.length === 1) return readouts[0];
  }
  return null;
}

function pulseReadoutLive(slider, holdMs = 260) {
  if (isLiquidGlassActive()) return;
  const readout = findPairedReadout(slider);
  if (!readout) return;
  clearTimeout(readout._uiLiveTimer);
  readout.classList.add("is-live");
  if (holdMs > 0) {
    readout._uiLiveTimer = setTimeout(() => {
      if (!slider.classList.contains("is-dragging")) {
        readout.classList.remove("is-live");
      }
    }, holdMs);
  }
}

/**
 * Flash a slider + its paired `.ui-readout` when snapping back to default (e.g. on double-click).
 */
export function flashSliderReset(slider) {
  if (!slider || isLiquidGlassActive()) return;
  clearTimeout(slider._uiResetTimer);
  slider.classList.remove("is-reset");
  void slider.offsetWidth;
  slider.classList.add("is-reset");
  slider._uiResetTimer = setTimeout(() => slider.classList.remove("is-reset"), 360);
  pulseReadoutLive(slider, 420);
}

const ACTIVE_PILL_ITEM_SEL = [
  ":scope > .ui-seg-btn.active",
  ':scope > .ui-seg-btn[aria-pressed="true"]',
  ':scope > .ui-seg-btn[aria-selected="true"]',
  ":scope > .ui-nav-item.active",
  ':scope > .ui-nav-item[aria-pressed="true"]',
  ':scope > .ui-nav-item[aria-selected="true"]',
].join(", ");

const PILL_GROUP_SEL = ".ui-seg-group, .ui-nav-tabs";
const PILL_FLIP_WINDOW_MS = 450;
const lastPillRects = new Map(); // key -> { left, top, width, height, ts }
const groupSizeCache = new WeakMap(); // group -> { w, h }

function getPillGroupKey(group) {
  if (!group) return null;
  if (group.id) return `id:${group.id}`;
  if (group.dataset?.pillKey) return `key:${group.dataset.pillKey}`;
  const items = Array.from(group.querySelectorAll(":scope > .ui-seg-btn, :scope > .ui-nav-item"));
  if (!items.length) return null;
  const labels = items.map((el) => (el.textContent || "").trim()).join("|");
  const owner = group.closest("[id]")?.id || group.closest(".ui-card, .ui-topbar, .ui-dock")?.className || "root";
  return `auto:${owner}::${labels}`;
}

function measurePillItem(group, active) {
  const gRect = group.getBoundingClientRect();
  const aRect = active.getBoundingClientRect();
  if (aRect.width <= 0 || gRect.width <= 0) return null;
  return {
    left: Number((aRect.left - gRect.left - (group.clientLeft || 0)).toFixed(2)),
    top: Number((aRect.top - gRect.top - (group.clientTop || 0)).toFixed(2)),
    width: Number(aRect.width.toFixed(2)),
    height: Number(aRect.height.toFixed(2)),
  };
}

function recordPillRect(group) {
  if (!group || !group.isConnected) return null;
  const active = group.querySelector(ACTIVE_PILL_ITEM_SEL);
  if (!active) return null;
  const geom = measurePillItem(group, active);
  if (!geom) return null;
  const key = getPillGroupKey(group);
  const rect = {
    ...geom,
    ts: performance.now(),
  };
  if (key) {
    lastPillRects.set(key, rect);
    if (lastPillRects.size > 64) {
      const oldestKey = lastPillRects.keys().next().value;
      if (oldestKey !== undefined) lastPillRects.delete(oldestKey);
    }
  }
  return rect;
}

export function syncSlidingPill(group, instant = false) {
  if (!group || !group.isConnected) return;
  let pill = group.querySelector(":scope > .ui-seg-pill");
  let newlyCreated = false;
  if (!pill) {
    pill = document.createElement("span");
    pill.className = "ui-seg-pill";
    pill.setAttribute("aria-hidden", "true");
    group.insertBefore(pill, group.firstChild);
    group.dataset.hasPill = "true";
    newlyCreated = true;
  }

  const active = group.querySelector(ACTIVE_PILL_ITEM_SEL);
  const geom = active ? measurePillItem(group, active) : null;
  if (!geom) {
    pill.style.opacity = "0";
    return;
  }

  const { left: nextLeft, top: nextTop, width: nextWidth, height: nextHeight } = geom;
  const key = getPillGroupKey(group);

  // FLIP recovery: when a card/group was re-rendered via innerHTML right after click,
  // start the new pill at the remembered rect and glide fluidly to the newly active item.
  const prev = newlyCreated && key ? lastPillRects.get(key) : null;
  const canFlip =
    Boolean(prev) &&
    performance.now() - prev.ts <= PILL_FLIP_WINDOW_MS &&
    (Math.abs(prev.left - nextLeft) > 0.75 ||
      Math.abs(prev.top - nextTop) > 0.75 ||
      Math.abs(prev.width - nextWidth) > 0.75);

  if (canFlip) {
    pill.style.transition = "none";
    pill.style.width = `${prev.width}px`;
    pill.style.height = `${prev.height}px`;
    pill.style.transform = `translate3d(${prev.left}px, ${prev.top}px, 0)`;
    pill.style.opacity = "1";
    void pill.offsetWidth;
    pill.style.transition = "";
    pill.style.width = `${nextWidth}px`;
    pill.style.height = `${nextHeight}px`;
    pill.style.transform = `translate3d(${nextLeft}px, ${nextTop}px, 0)`;
    group._uiFlipUntil = performance.now() + 260;
  } else {
    const snap = instant || newlyCreated || pill.style.opacity === "0";
    if (snap) {
      pill.style.transition = "none";
    }
    pill.style.width = `${nextWidth}px`;
    pill.style.height = `${nextHeight}px`;
    pill.style.transform = `translate3d(${nextLeft}px, ${nextTop}px, 0)`;
    pill.style.opacity = "1";
    if (snap) {
      void pill.offsetWidth;
      pill.style.transition = "";
    }
  }

  if (key) {
    lastPillRects.set(key, {
      left: nextLeft,
      top: nextTop,
      width: nextWidth,
      height: nextHeight,
      ts: performance.now(),
    });
  }
}

export function syncAllSlidingPills(instant = true, root = document) {
  root?.querySelectorAll?.(PILL_GROUP_SEL).forEach((g) => syncSlidingPill(g, instant));
}

/**
 * Attach GPU-composited sliding active pills to every `.ui-seg-group` and `.ui-nav-tabs`.
 * Automatically tracks `.active` / `aria-pressed` / `aria-selected` changes, preserves fluid
 * FLIP glide across `innerHTML` re-renders via `id` or `data-pill-key`, and tracks resizes.
 */
export function initSlidingPills() {
  if (slidingPillsReady) return;
  slidingPillsReady = true;

  const observed = new WeakSet();
  const resizeObs =
    typeof ResizeObserver !== "undefined"
      ? new ResizeObserver((entries) => {
          for (const entry of entries) {
            const g = entry.target;
            const prevSize = groupSizeCache.get(g);
            const w = Math.round(entry.contentRect.width);
            const h = Math.round(entry.contentRect.height);
            groupSizeCache.set(g, { w, h });
            if (w <= 0 || h <= 0) continue;
            // Sync immediately when revealed from display:none (prevSize missing or 0) or resized
            const wasHidden = !prevSize || prevSize.w <= 0 || prevSize.h <= 0;
            if (!wasHidden && prevSize.w === w && prevSize.h === h) continue;
            if (!wasHidden && g._uiFlipUntil && performance.now() < g._uiFlipUntil) continue;
            syncSlidingPill(g, true);
          }
        })
      : null;

  const groupMutObs =
    typeof MutationObserver !== "undefined"
      ? new MutationObserver((muts) => {
          const dirty = new Set();
          for (const m of muts) {
            const g = m.target?.matches?.(PILL_GROUP_SEL)
              ? m.target
              : m.target?.parentElement?.matches?.(PILL_GROUP_SEL)
              ? m.target.parentElement
              : null;
            if (g) dirty.add(g);
          }
          dirty.forEach((g) => syncSlidingPill(g, false));
        })
      : null;

  const observeGroup = (group) => {
    groupMutObs?.observe(group, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "aria-pressed", "aria-selected"],
    });
    resizeObs?.observe(group);
  };

  const wireGroup = (group) => {
    if (!group || observed.has(group)) return;
    observed.add(group);
    syncSlidingPill(group, false);
    observeGroup(group);
  };

  document.querySelectorAll(PILL_GROUP_SEL).forEach((g) => {
    observed.add(g);
    syncSlidingPill(g, true);
    observeGroup(g);
  });

  // Snapshot the interacted pill group right before click handlers potentially re-render via innerHTML
  const snapshotBeforeInteract = (e) => {
    const grp = e.target?.closest?.(PILL_GROUP_SEL);
    if (grp) recordPillRect(grp);
  };
  document.addEventListener("pointerdown", snapshotBeforeInteract, true);

  if (typeof MutationObserver !== "undefined" && document.body) {
    const bodyChildObs = new MutationObserver((muts) => {
      for (const m of muts) {
        for (const node of m.addedNodes) {
          if (node.nodeType !== 1) continue;
          if (node.classList?.contains("fs-media-card") || node.classList?.contains("fs-req-row")) {
            continue;
          }
          if (node.matches?.(PILL_GROUP_SEL)) wireGroup(node);
          else if (node.childElementCount > 0) {
            node.querySelectorAll?.(PILL_GROUP_SEL).forEach(wireGroup);
          }
        }
      }
    });
    bodyChildObs.observe(document.body, { childList: true, subtree: true });
  }

  window.addEventListener("resize", () => {
    document.querySelectorAll(PILL_GROUP_SEL).forEach((g) => syncSlidingPill(g, true));
  });
}

/**
 * Enable Studio / Windows micro-interactions globally with zero per-button boilerplate:
 * - rAF-throttled radial hover spotlight tracking the mouse cursor (--mx / --my)
 * - Universal theme-aware click confirmation flash on every button, tile, switch, checkbox & control
 * - Live slider drag/wheel + paired `.ui-readout` highlight & optional `data-reset-value` double-click reset
 * - GPU-composited sliding active pill on `.ui-seg-group` and `.ui-nav-tabs`
 * Automatically keeps macOS Liquid Glass (`data-theme="liquidglass"`) 100% pure Apple HIG.
 */
export function initStudioMicroInteractions() {
  initSlidingPills();
  if (microInteractionsReady) return;
  microInteractionsReady = true;

  // Coalesce pointermove to 1 update per display frame (prevents wasted work on 1kHz-8kHz mice)
  let pendingTarget = null;
  let pendingX = 0;
  let pendingY = 0;
  let moveRaf = 0;

  document.addEventListener(
    "pointermove",
    (e) => {
      lastPointerX = e.clientX;
      lastPointerY = e.clientY;
      if (isLiquidGlassActive()) return;
      const el = e.target?.closest?.(SPOTLIGHT_SEL);
      if (!el || el.disabled) return;
      pendingTarget = el;
      pendingX = e.clientX;
      pendingY = e.clientY;
      if (!moveRaf) {
        moveRaf = requestAnimationFrame(() => {
          moveRaf = 0;
          const target = pendingTarget;
          pendingTarget = null;
          if (!target || !target.isConnected || target.disabled) return;
          const rect = target.getBoundingClientRect();
          target.style.setProperty("--mx", `${(pendingX - rect.left).toFixed(1)}px`);
          target.style.setProperty("--my", `${(pendingY - rect.top).toFixed(1)}px`);
        });
      }
    },
    { passive: true }
  );

  document.addEventListener(
    "click",
    (e) => {
      if (e.clientX || e.clientY) {
        lastPointerX = e.clientX;
        lastPointerY = e.clientY;
      }
      if (isLiquidGlassActive()) return;
      let el = e.target?.closest?.(CLICK_FLASH_SEL);
      if (!el) {
        const lbl = e.target?.closest?.(".ui-check-label");
        if (lbl) el = lbl.querySelector(".ui-radio-dot");
      }
      if (!el || el.disabled || el.classList.contains("no-flash")) return;
      triggerClickPulse(el, e.clientX, e.clientY);
      if (el.classList.contains("ui-stepper-btn")) {
        const stepper = el.closest(".ui-stepper");
        if (stepper) triggerClickPulse(stepper, e.clientX, e.clientY);
      }
      // If a view re-rendered DOM under the stationary cursor on click, re-seed spotlight coordinates
      requestAnimationFrame(() => {
        if (lastPointerX == null || lastPointerY == null || isLiquidGlassActive()) return;
        const under = document.elementFromPoint(lastPointerX, lastPointerY)?.closest?.(SPOTLIGHT_SEL);
        if (under && !under.disabled) {
          const rect = under.getBoundingClientRect();
          under.style.setProperty("--mx", `${(lastPointerX - rect.left).toFixed(1)}px`);
          under.style.setProperty("--my", `${(lastPointerY - rect.top).toFixed(1)}px`);
        }
      });
    },
    true
  );

  // Live slider drag + paired .ui-readout highlight
  let activeSlider = null;
  const endSliderDrag = () => {
    if (!activeSlider) return;
    const s = activeSlider;
    activeSlider = null;
    s.classList.remove("is-dragging");
    const r = findPairedReadout(s);
    if (r) r.classList.remove("is-live");
  };

  document.addEventListener(
    "pointerdown",
    (e) => {
      if (isLiquidGlassActive()) return;
      const slider = e.target?.closest?.("input.ui-slider");
      if (!slider || slider.disabled) return;
      activeSlider = slider;
      slider.classList.add("is-dragging");
      pulseReadoutLive(slider, 0);
    },
    true
  );
  window.addEventListener("pointerup", endSliderDrag, true);
  window.addEventListener("pointercancel", endSliderDrag, true);

  document.addEventListener(
    "input",
    (e) => {
      if (isLiquidGlassActive()) return;
      const slider = e.target?.matches?.("input.ui-slider") ? e.target : null;
      if (!slider) return;
      pulseReadoutLive(slider, slider.classList.contains("is-dragging") ? 0 : 280);
    },
    true
  );

  // Optional built-in double-click reset with tactile flash (when data-reset-value is set)
  document.addEventListener(
    "dblclick",
    (e) => {
      const slider = e.target?.closest?.("input.ui-slider");
      if (!slider || slider.disabled || slider.dataset.resetValue == null) return;
      const targetVal = slider.dataset.resetValue;
      if (slider.value !== targetVal) {
        slider.value = targetVal;
        syncSliderFill(slider);
        slider.dispatchEvent(new Event("input", { bubbles: true }));
        slider.dispatchEvent(new Event("change", { bubbles: true }));
      }
      flashSliderReset(slider);
    },
    true
  );
}

/**
 * Sustained confirmation flash for primary actions (Save, Apply, Copy, Reset).
 * Locks button min-width while swapping temporary text so toolbars never jitter.
 * @param {HTMLElement} el
 * @param {{ tone?: "ok"|"warn"|"danger", label?: string|null, duration?: number }} [opts]
 */
export function flashButton(el, { tone = "ok", label = null, duration = 1100 } = {}) {
  if (!el) return;
  clearTimeout(el._uiSustainedFlashTimer);

  const toneClass =
    tone === "warn" ? "is-flash-warn" : tone === "danger" ? "is-flash-danger" : "is-flash-ok";

  el.classList.remove("is-flash-ok", "is-flash-warn", "is-flash-danger");
  el.classList.add(toneClass);
  if (!isLiquidGlassActive()) {
    triggerClickPulse(el, 0, 0);
  }

  if (label != null) {
    if (!el._uiFlashOrig) {
      el._uiFlashOrig = {
        text: el.textContent,
        minWidth: el.style.minWidth,
      };
      const w = Math.ceil(el.getBoundingClientRect().width);
      if (w > 0) el.style.minWidth = `${w}px`;
    }
    el.textContent = String(label);
  }

  if (duration > 0) {
    el._uiSustainedFlashTimer = setTimeout(() => {
      el.classList.remove("is-flash-ok", "is-flash-warn", "is-flash-danger");
      if (el._uiFlashOrig) {
        el.textContent = el._uiFlashOrig.text;
        el.style.minWidth = el._uiFlashOrig.minWidth;
        el._uiFlashOrig = null;
      }
    }, duration);
  }
}

/**
 * Run an async button action with width-locked pending → confirmed/error feedback.
 * Ideal for SAVE, RELOAD, RESET, EXPORT, and BROWSE settings row actions.
 * @param {HTMLButtonElement} btn
 * @param {() => Promise<any>|any} actionFn
 * @param {{
 *   pendingLabel?: string,
 *   okLabel?: string,
 *   errLabel?: string,
 *   okTone?: "ok"|"warn",
 *   errTone?: "warn"|"danger",
 *   duration?: number,
 *   statusEl?: HTMLElement|null,
 *   statusPending?: string|null,
 *   statusOk?: string|null,
 *   statusErr?: string|null,
 * }} [opts]
 */
export async function runButtonAction(
  btn,
  actionFn,
  {
    pendingLabel = "SAVING…",
    okLabel = "SAVED ✓",
    errLabel = "FAILED",
    okTone = "ok",
    errTone = "danger",
    duration = 1400,
    statusEl = null,
    statusPending = null,
    statusOk = null,
    statusErr = null,
  } = {}
) {
  if (!btn || btn.disabled) return { ok: false, skipped: true };
  clearTimeout(btn._uiSustainedFlashTimer);

  if (!btn._uiFlashOrig) {
    btn._uiFlashOrig = {
      text: btn.textContent,
      minWidth: btn.style.minWidth,
    };
    const w = Math.ceil(btn.getBoundingClientRect().width);
    if (w > 0) btn.style.minWidth = `${w}px`;
  }

  btn.disabled = true;
  btn.classList.remove("is-flash-ok", "is-flash-warn", "is-flash-danger");
  btn.textContent = pendingLabel;
  if (statusEl && statusPending != null) statusEl.textContent = statusPending;

  try {
    const value = await actionFn?.();
    btn.disabled = false;
    if (statusEl && statusOk != null) statusEl.textContent = statusOk;
    flashButton(btn, { tone: okTone, label: okLabel, duration });
    return { ok: true, value };
  } catch (error) {
    btn.disabled = false;
    if (statusEl && statusErr != null) {
      statusEl.textContent = typeof statusErr === "function" ? statusErr(error) : statusErr;
    }
    flashButton(btn, { tone: errTone, label: errLabel, duration });
    return { ok: false, error };
  }
}

/**
 * Wire a Settings "Software Updates" button with iD Interface's exact lifecycle:
 *   CHECK → CHECKING… → emerald green LATEST ✓ (auto-restores to CHECK)
 *                     → or UPDATE vX.Y.Z → UPDATING… (safe browser-fallback recovery)
 * Locks button min-width during transitions so settings rows never jitter.
 * @param {HTMLButtonElement} btn
 * @param {{
 *   checkFn: () => Promise<{ status: "up_to_date"|"available"|"unconfigured"|"error", latestVersion?: string, message?: string }>,
 *   onUpdateFn?: (res: any) => Promise<"restarting"|"browser"|void>|void,
 *   statusEl?: HTMLElement|null,
 *   currentVersion?: string,
 *   idleLabel?: string,
 *   checkingLabel?: string,
 *   latestLabel?: string,
 *   updatingLabel?: string,
 *   confirmDuration?: number,
 * }} opts
 */
export function wireUpdateCheckButton(
  btn,
  {
    checkFn,
    onUpdateFn = null,
    statusEl = null,
    currentVersion = "",
    idleLabel = "CHECK",
    checkingLabel = "CHECKING…",
    latestLabel = "LATEST ✓",
    updatingLabel = "UPDATING…",
    confirmDuration = 2200,
  } = {}
) {
  if (!btn) return { reset() {}, getLastResult: () => null };

  let lastResult = null;
  let restoreTimer = null;
  const origMinWidth = btn.style.minWidth;

  const lockWidth = () => {
    const w = Math.ceil(btn.getBoundingClientRect().width);
    if (w > 0) btn.style.minWidth = `${Math.max(w, 74)}px`;
  };

  const reset = () => {
    clearTimeout(restoreTimer);
    clearTimeout(btn._uiSustainedFlashTimer);
    btn.disabled = false;
    btn.classList.remove("is-flash-ok", "is-flash-warn", "is-flash-danger");
    btn.textContent = idleLabel;
    btn.style.minWidth = origMinWidth;
    btn._uiFlashOrig = null;
    lastResult = null;
  };

  btn.addEventListener("click", async () => {
    if (btn.disabled) return;
    clearTimeout(restoreTimer);
    clearTimeout(btn._uiSustainedFlashTimer);

    // Phase 2: An update was already found — clicking installs or opens release page
    if (lastResult?.status === "available" && onUpdateFn) {
      const updateBtnLabel = lastResult.latestVersion ? `UPDATE v${lastResult.latestVersion}` : "UPDATE";
      lockWidth();
      btn.disabled = true;
      btn.textContent = updatingLabel;
      if (statusEl && lastResult.latestVersion) {
        statusEl.textContent = `Downloading v${lastResult.latestVersion} & restarting…`;
      }
      const restoreUpdateReady = (openedBrowser = false) => {
        clearTimeout(restoreTimer);
        btn.disabled = false;
        btn.textContent = updateBtnLabel;
        btn.classList.add("is-flash-ok");
        if (openedBrowser && statusEl && lastResult.latestVersion) {
          statusEl.textContent = `Opened v${lastResult.latestVersion} download page in browser`;
        }
      };
      try {
        const outcome = await onUpdateFn(lastResult);
        if (outcome === "browser") {
          restoreUpdateReady(true);
        } else {
          // Safety fallback so button is NEVER stuck disabled on "UPDATING…"
          restoreTimer = setTimeout(() => restoreUpdateReady(false), 3500);
        }
      } catch {
        restoreUpdateReady(true);
      }
      return;
    }

    // Phase 1: Check for updates
    lockWidth();
    btn.disabled = true;
    btn.classList.remove("is-flash-ok", "is-flash-warn", "is-flash-danger");
    btn.textContent = checkingLabel;
    if (statusEl) {
      statusEl.textContent = currentVersion
        ? `Checking releases (current v${currentVersion})…`
        : "Checking for updates…";
    }

    let res;
    try {
      res = (await checkFn?.()) || { status: "error", message: "Update check failed" };
    } catch {
      res = { status: "error", message: "Offline or unable to reach update server" };
    }

    lastResult = res;
    btn.disabled = false;
    if (statusEl && res.message) statusEl.textContent = res.message;

    if (res.status === "available") {
      btn.textContent = res.latestVersion ? `UPDATE v${res.latestVersion}` : "UPDATE";
      btn.classList.add("is-flash-ok");
      if (!isLiquidGlassActive()) triggerClickPulse(btn, 0, 0);
    } else if (res.status === "up_to_date") {
      btn.textContent = latestLabel;
      btn.classList.add("is-flash-ok");
      if (!isLiquidGlassActive()) triggerClickPulse(btn, 0, 0);
      restoreTimer = setTimeout(() => {
        btn.classList.remove("is-flash-ok");
        btn.textContent = idleLabel;
        btn.style.minWidth = origMinWidth;
      }, confirmDuration);
    } else {
      const isUnconf = res.status === "unconfigured";
      btn.textContent = isUnconf ? "NO REPO" : "OFFLINE";
      btn.classList.add(isUnconf ? "is-flash-warn" : "is-flash-danger");
      if (!isLiquidGlassActive()) triggerClickPulse(btn, 0, 0);
      restoreTimer = setTimeout(() => {
        btn.classList.remove("is-flash-warn", "is-flash-danger");
        btn.textContent = idleLabel;
        btn.style.minWidth = origMinWidth;
      }, confirmDuration);
    }
  });

  return {
    reset,
    getLastResult: () => lastResult,
  };
}
