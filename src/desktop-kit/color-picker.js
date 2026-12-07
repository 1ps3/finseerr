// Drop-in Themed Custom Color Picker Popover (zero white native OS popup!)
// Intercepts clicks on <input type="color"> (or any custom trigger via openColorPicker)
// and displays a smooth, theme-aware HSV + Hue + Hex/RGB + Swatches popover on document.body.
// Automatically syncs sibling .ui-color-swatch (--swatch) and .ui-color-hex inside .ui-color-btn.

const DEFAULT_SWATCHES = [
  "#ffffff",
  "#ff5a52",
  "#f5b83d",
  "#3ee07f",
  "#2dd4bf",
  "#22c7f0",
  "#3898ff",
  "#a855f7",
  "#ec2f8c",
];

let activePopover = null;
let activeAnchor = null;
let activeCleanup = null;

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function normalizeHex(raw) {
  let s = String(raw || "").trim().replace(/^#/, "");
  if (/^[0-9a-f]{3}$/i.test(s)) {
    s = s
      .split("")
      .map((c) => c + c)
      .join("");
  }
  if (!/^[0-9a-f]{6}$/i.test(s)) return null;
  return `#${s.toLowerCase()}`;
}

function hexToRgb(hex) {
  const n = normalizeHex(hex) || "#3898ff";
  return {
    r: parseInt(n.slice(1, 3), 16),
    g: parseInt(n.slice(3, 5), 16),
    b: parseInt(n.slice(5, 7), 16),
  };
}

function rgbToHex(r, g, b) {
  const toHex = (n) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, "0");
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

function rgbToHsv(r, g, b) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  let h = 0;
  if (d > 0) {
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  const s = max === 0 ? 0 : d / max;
  return { h, s, v: max };
}

function hsvToRgb(h, s, v) {
  const c = v * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = v - c;
  let rn = 0;
  let gn = 0;
  let bn = 0;
  if (h < 60) [rn, gn, bn] = [c, x, 0];
  else if (h < 120) [rn, gn, bn] = [x, c, 0];
  else if (h < 180) [rn, gn, bn] = [0, c, x];
  else if (h < 240) [rn, gn, bn] = [0, x, c];
  else if (h < 300) [rn, gn, bn] = [x, 0, c];
  else [rn, gn, bn] = [c, 0, x];
  return {
    r: Math.round((rn + m) * 255),
    g: Math.round((gn + m) * 255),
    b: Math.round((bn + m) * 255),
  };
}

function syncTriggerVisuals(anchorEl, hex) {
  const btn = anchorEl?.closest?.(".ui-color-btn") || anchorEl;
  if (!btn) return;
  const sw = btn.querySelector?.(".ui-color-swatch");
  if (sw) sw.style.setProperty("--swatch", hex);
  const hexEl = btn.querySelector?.(".ui-color-hex");
  if (hexEl) hexEl.textContent = hex.toUpperCase();
}

export function closeColorPicker() {
  if (activeCleanup) {
    activeCleanup();
    activeCleanup = null;
  }
  if (activePopover) {
    activePopover.remove();
    activePopover = null;
  }
  if (activeAnchor) {
    activeAnchor.classList.remove("picker-open");
    activeAnchor = null;
  }
}

function positionPopover(pop, anchorEl) {
  document.body.appendChild(pop);
  const rect = anchorEl.getBoundingClientRect();
  const popRect = pop.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const gap = 6;

  let top = rect.bottom + gap;
  if (top + popRect.height > vh - 10 && rect.top - gap - popRect.height >= 10) {
    top = rect.top - gap - popRect.height;
    pop.classList.add("open-up");
  } else {
    top = clamp(top, 10, Math.max(10, vh - popRect.height - 10));
  }

  let left = rect.left;
  if (left + popRect.width > vw - 10) {
    left = Math.max(10, rect.right - popRect.width);
  }
  pop.style.left = `${Math.round(left)}px`;
  pop.style.top = `${Math.round(top)}px`;
  requestAnimationFrame(() => pop.classList.add("visible"));
}

/**
 * Open the themed color picker anchored to any element.
 * @param {HTMLElement} anchorEl
 * @param {{ value?: string, swatches?: string[], onInput?: (hex: string) => void, onChange?: (hex: string) => void }} [opts]
 */
export function openColorPicker(anchorEl, opts = {}) {
  const triggerEl = anchorEl?.closest?.(".ui-color-btn") || anchorEl;
  if (!triggerEl) return;

  if (activeAnchor === triggerEl && activePopover) {
    closeColorPicker();
    return;
  }
  closeColorPicker();

  const initialHex = normalizeHex(opts.value) || "#3898ff";
  const initRgb = hexToRgb(initialHex);
  const state = rgbToHsv(initRgb.r, initRgb.g, initRgb.b);
  let lastCommitted = initialHex;
  const swatches = Array.isArray(opts.swatches) && opts.swatches.length ? opts.swatches : DEFAULT_SWATCHES;

  const pop = document.createElement("div");
  pop.className = "ui-color-popover";
  pop.setAttribute("role", "dialog");
  pop.setAttribute("aria-label", "Color picker");
  pop.innerHTML = `
    <div class="ui-cp-sv" id="cpSv">
      <div class="ui-cp-sv-white"></div>
      <div class="ui-cp-sv-black"></div>
      <div class="ui-cp-sv-thumb" id="cpSvThumb"></div>
    </div>
    <div class="ui-cp-hue-row">
      <span class="ui-cp-preview" id="cpPreview"></span>
      <div class="ui-cp-hue" id="cpHue">
        <div class="ui-cp-hue-thumb" id="cpHueThumb"></div>
      </div>
    </div>
    <div class="ui-cp-fields">
      <label class="ui-cp-field ui-cp-field--hex">
        <span class="ui-micro-label">HEX</span>
        <input type="text" class="ui-input ui-cp-hex" id="cpHex" maxlength="7" spellcheck="false" />
      </label>
      <label class="ui-cp-field">
        <span class="ui-micro-label">R</span>
        <input type="number" class="ui-input ui-cp-rgb" id="cpR" min="0" max="255" />
      </label>
      <label class="ui-cp-field">
        <span class="ui-micro-label">G</span>
        <input type="number" class="ui-input ui-cp-rgb" id="cpG" min="0" max="255" />
      </label>
      <label class="ui-cp-field">
        <span class="ui-micro-label">B</span>
        <input type="number" class="ui-input ui-cp-rgb" id="cpB" min="0" max="255" />
      </label>
    </div>
    <div class="ui-cp-swatches" id="cpSwatches"></div>
  `;

  const svEl = pop.querySelector("#cpSv");
  const svThumb = pop.querySelector("#cpSvThumb");
  const hueEl = pop.querySelector("#cpHue");
  const hueThumb = pop.querySelector("#cpHueThumb");
  const previewEl = pop.querySelector("#cpPreview");
  const hexInput = pop.querySelector("#cpHex");
  const rInput = pop.querySelector("#cpR");
  const gInput = pop.querySelector("#cpG");
  const bInput = pop.querySelector("#cpB");
  const swatchRow = pop.querySelector("#cpSwatches");

  const currentHex = () => {
    const { r, g, b } = hsvToRgb(state.h, state.s, state.v);
    return rgbToHex(r, g, b);
  };

  const render = (skipTextFocus = false) => {
    const rgb = hsvToRgb(state.h, state.s, state.v);
    const hex = rgbToHex(rgb.r, rgb.g, rgb.b);
    const pureHue = hsvToRgb(state.h, 1, 1);
    svEl.style.backgroundColor = rgbToHex(pureHue.r, pureHue.g, pureHue.b);
    svThumb.style.left = `${(state.s * 100).toFixed(2)}%`;
    svThumb.style.top = `${((1 - state.v) * 100).toFixed(2)}%`;
    svThumb.style.backgroundColor = hex;
    hueThumb.style.left = `${((state.h / 360) * 100).toFixed(2)}%`;
    previewEl.style.setProperty("--swatch", hex);
    if (!skipTextFocus || document.activeElement !== hexInput) {
      hexInput.value = hex.toUpperCase();
    }
    if (!skipTextFocus || document.activeElement !== rInput) rInput.value = String(rgb.r);
    if (!skipTextFocus || document.activeElement !== gInput) gInput.value = String(rgb.g);
    if (!skipTextFocus || document.activeElement !== bInput) bInput.value = String(rgb.b);
    syncTriggerVisuals(triggerEl, hex);
    return hex;
  };

  const emitInput = () => {
    const hex = render(true);
    opts.onInput?.(hex);
  };

  const emitChange = () => {
    const hex = currentHex();
    if (hex !== lastCommitted) {
      lastCommitted = hex;
      if (document.documentElement.dataset.theme !== "liquidglass") {
        // Blend 75% picked color with theme flash fallback so even #000000 or #ffffff stays visible
        triggerEl.style.setProperty(
          "--flash-tone",
          `color-mix(in srgb, ${hex} 75%, var(--btn-flash-color))`
        );
        clearTimeout(triggerEl._uiColorFlashTimer);
        triggerEl.classList.remove("is-clicked");
        void triggerEl.offsetWidth;
        triggerEl.classList.add("is-clicked");
        triggerEl._uiColorFlashTimer = setTimeout(() => {
          triggerEl.classList.remove("is-clicked");
          triggerEl.style.removeProperty("--flash-tone");
        }, 360);
      }
      opts.onChange?.(hex);
    }
  };

  const wireDrag = (el, onMove) => {
    let dragging = false;
    const update = (e) => {
      const rect = el.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const x = clamp((e.clientX - rect.left) / rect.width, 0, 1);
      const y = clamp((e.clientY - rect.top) / rect.height, 0, 1);
      onMove(x, y);
      emitInput();
    };
    el.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      dragging = true;
      el.setPointerCapture(e.pointerId);
      update(e);
    });
    el.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      update(e);
    });
    const end = (e) => {
      if (!dragging) return;
      dragging = false;
      if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
      emitChange();
    };
    el.addEventListener("pointerup", end);
    el.addEventListener("pointercancel", end);
  };

  wireDrag(svEl, (x, y) => {
    state.s = x;
    state.v = 1 - y;
  });

  wireDrag(hueEl, (x) => {
    state.h = x * 359.99;
  });

  hexInput.addEventListener("input", () => {
    const parsed = normalizeHex(hexInput.value);
    if (!parsed) return;
    const rgb = hexToRgb(parsed);
    const hsv = rgbToHsv(rgb.r, rgb.g, rgb.b);
    state.h = hsv.h;
    state.s = hsv.s;
    state.v = hsv.v;
    emitInput();
  });

  hexInput.addEventListener("change", () => {
    render(false);
    emitChange();
  });

  const onRgbEdit = () => {
    const r = clamp(Number(rInput.value) || 0, 0, 255);
    const g = clamp(Number(gInput.value) || 0, 0, 255);
    const b = clamp(Number(bInput.value) || 0, 0, 255);
    const hsv = rgbToHsv(r, g, b);
    state.h = hsv.h;
    state.s = hsv.s;
    state.v = hsv.v;
    emitInput();
  };

  [rInput, gInput, bInput].forEach((inp) => {
    inp.addEventListener("input", onRgbEdit);
    inp.addEventListener("change", () => {
      render(false);
      emitChange();
    });
  });

  swatches.forEach((raw) => {
    const hex = normalizeHex(raw);
    if (!hex) return;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "ui-cp-swatch";
    btn.style.setProperty("--swatch", hex);
    btn.title = hex.toUpperCase();
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const rgb = hexToRgb(hex);
      const hsv = rgbToHsv(rgb.r, rgb.g, rgb.b);
      state.h = hsv.h;
      state.s = hsv.s;
      state.v = hsv.v;
      emitInput();
      emitChange();
    });
    swatchRow.appendChild(btn);
  });

  render(false);
  positionPopover(pop, triggerEl);
  activePopover = pop;
  activeAnchor = triggerEl;
  triggerEl.classList.add("picker-open");

  const onKey = (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      closeColorPicker();
    }
  };
  const onDocDown = (e) => {
    if (pop.contains(e.target) || triggerEl.contains(e.target)) return;
    closeColorPicker();
  };
  window.addEventListener("keydown", onKey);
  document.addEventListener("mousedown", onDocDown, true);
  activeCleanup = () => {
    window.removeEventListener("keydown", onKey);
    document.removeEventListener("mousedown", onDocDown, true);
  };
}

/**
 * Globally replace native OS <input type="color"> popups with the themed popover.
 * Call once at startup alongside initCustomSelects().
 */
export function initCustomColorPickers() {
  document.documentElement.dataset.customColorPickers = "true";

  const openForInput = (inputEl) => {
    if (!inputEl || inputEl.disabled) return;
    const anchor = inputEl.closest(".ui-color-btn") || inputEl;
    openColorPicker(anchor, {
      value: inputEl.value,
      onInput: (hex) => {
        if (inputEl.value.toLowerCase() !== hex) {
          inputEl.value = hex;
          inputEl.dispatchEvent(new Event("input", { bubbles: true }));
        }
      },
      onChange: (hex) => {
        inputEl.value = hex;
        inputEl.dispatchEvent(new Event("change", { bubbles: true }));
      },
    });
  };

  const findColorInput = (target) => {
    const btn = target?.closest?.(".ui-color-btn");
    return btn?.querySelector?.('input[type="color"]') || target?.closest?.('input[type="color"]');
  };

  // Open on mousedown (identical to select.js) so native OS color pickers & <label>
  // synthetic double-clicks can never race or immediately toggle the popover closed.
  document.addEventListener(
    "mousedown",
    (e) => {
      if (e.button !== 0) return;
      const inp = findColorInput(e.target);
      if (!inp) return;
      e.preventDefault();
      e.stopPropagation();
      openForInput(inp);
    },
    true
  );

  document.addEventListener(
    "click",
    (e) => {
      const inp = findColorInput(e.target);
      if (!inp) return;
      e.preventDefault();
      e.stopPropagation();
    },
    true
  );

  document.addEventListener(
    "keydown",
    (e) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      const inp =
        document.activeElement?.matches?.('input[type="color"]') ? document.activeElement : null;
      if (!inp) return;
      e.preventDefault();
      openForInput(inp);
    },
    true
  );

  window.addEventListener("resize", closeColorPicker);
  window.addEventListener("blur", closeColorPicker);
}
