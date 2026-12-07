// Drop-in Theme & macOS Liquid Glass Controller (extracted from iD Interface)
// Automatically handles:
// - 10 studio themes (obsidian, daylight, mono, prism, audient, vintage, brushed, carbon, powdercoat, liquidglass)
// - Auto platform detection (data-platform="macos|windows|linux")
// - Auto macOS Light/Dark Liquid Glass switching (data-glass-scheme="light|dark")
// - Auto macOS Reduce Transparency Clear/Tinted switching (data-glass-tint="clear|tinted")
// - Live macOS System Accent Color sync (--mac-accent / --mac-accent-fg) when paired with Tauri

export const STUDIO_THEMES = [
  { id: "obsidian",    name: "Stealth Obsidian",  tag: "DEFAULT",    swatches: ["#0c0c0e", "#161618", "#ec2f8c", "#2dd4bf"] },
  { id: "daylight",    name: "Studio Daylight",   tag: "WHITE",      swatches: ["#e7e9ee", "#ffffff", "#181a20", "#0d9488"] },
  { id: "mono",        name: "Pure Monochrome",   tag: "NO COLOR",   swatches: ["#080809", "#17171a", "#9898a0", "#ffffff"] },
  { id: "prism",       name: "Prism Studio",      tag: "HIGH COLOR", swatches: ["#0a0b14", "#f43f8e", "#a855f7", "#06b6d4"] },
  { id: "audient",     name: "Official Graphite", tag: "GRAPHITE",   swatches: ["#23252b", "#a381f5", "#e0348c", "#4fd8be"] },
  { id: "vintage",     name: "Warm Vintage",      tag: "ANALOGUE",   swatches: ["#110f0d", "#1c1916", "#e5a04b", "#7ab592"] },
  { id: "brushed",     name: "Brushed Gunmetal",  tag: "TEXTURED",   swatches: ["#252830", "#494e5a", "#38bdf8", "#a78bfa"] },
  { id: "carbon",      name: "Tactile Carbon",    tag: "TEXTURED",   swatches: ["#0c0d10", "#1d1f26", "#ef4444", "#e2e8f0"] },
  { id: "powdercoat",  name: "Powdercoat Slate",  tag: "TEXTURED",   swatches: ["#272a30", "#3a3e46", "#2dd4bf", "#ec4899"] },
  { id: "liquidglass", name: "Liquid Glass",      tag: "MACOS AUTO", macosOnly: true, swatches: ["#f5f5f7", "#262628", "#0a84ff", "#30d158"] },
];

const MAC_ACCENT_PALETTE = {
  [-1]: { light: "#8e8e93", dark: "#98989d", fg: "#ffffff" }, // Graphite
  0:    { light: "#ff3b30", dark: "#ff453a", fg: "#ffffff" }, // Red
  1:    { light: "#ff9500", dark: "#ff9f0a", fg: "#ffffff" }, // Orange
  2:    { light: "#ffcc00", dark: "#ffd60a", fg: "#141821" }, // Yellow
  3:    { light: "#28cd41", dark: "#30d158", fg: "#ffffff" }, // Green
  4:    { light: "#007aff", dark: "#0a84ff", fg: "#ffffff" }, // Blue
  5:    { light: "#af52de", dark: "#bf5af2", fg: "#ffffff" }, // Purple
  6:    { light: "#ff2d55", dark: "#ff375f", fg: "#ffffff" }, // Pink
};

const colorSchemeQuery =
  typeof window !== "undefined" && window.matchMedia
    ? window.matchMedia("(prefers-color-scheme: light)")
    : null;

const reduceTransQuery =
  typeof window !== "undefined" && window.matchMedia
    ? window.matchMedia("(prefers-reduced-transparency: reduce)")
    : null;

let currentMacAccentCode = null;
let systemReduceTransparency = Boolean(reduceTransQuery?.matches);
let glassSchemeOverride = "auto"; // "auto" | "dark" | "light"

export function detectPlatform() {
  const ua = (navigator.platform || navigator.userAgent || "").toLowerCase();
  if (ua.includes("mac")) return "macos";
  if (ua.includes("win")) return "windows";
  return "linux";
}

function applyMacAccentVars() {
  const isLight = document.documentElement.dataset.glassScheme === "light";
  const entry = MAC_ACCENT_PALETTE[currentMacAccentCode] || MAC_ACCENT_PALETTE[4];
  document.documentElement.style.setProperty("--mac-accent", isLight ? entry.light : entry.dark);
  document.documentElement.style.setProperty("--mac-accent-fg", entry.fg);
}

function syncGlassState() {
  const isLight =
    glassSchemeOverride === "light"
      ? true
      : glassSchemeOverride === "dark"
        ? false
        : Boolean(colorSchemeQuery?.matches);
  const theme = document.documentElement.dataset.theme || "obsidian";
  document.documentElement.dataset.glassScheme = isLight ? "light" : "dark";
  document.documentElement.dataset.lightUi =
    theme === "daylight" || (theme === "liquidglass" && isLight) ? "true" : "false";
  document.documentElement.dataset.glassTint =
    systemReduceTransparency || Boolean(reduceTransQuery?.matches) ? "tinted" : "clear";
  applyMacAccentVars();
}

export function setLiquidGlassScheme(scheme = "auto") {
  glassSchemeOverride = scheme === "light" || scheme === "dark" ? scheme : "auto";
  syncGlassState();
}

export async function refreshMacSystemAppearance() {
  const invoke = window.__TAURI__?.core?.invoke;
  if (!invoke) return;
  try {
    const app = await invoke("get_system_appearance");
    if (app && typeof app === "object") {
      currentMacAccentCode = typeof app.accent === "number" ? app.accent : null;
      systemReduceTransparency = Boolean(app.reduceTransparency);
    }
    syncGlassState();
  } catch {
    // App doesn't expose get_system_appearance; falls back cleanly to Apple Blue (#0a84ff / #007aff)
  }
}

export function getVisibleThemes(isMacOS = detectPlatform() === "macos") {
  return STUDIO_THEMES.filter((t) => !t.macosOnly || isMacOS);
}

export function applyStudioTheme(themeId) {
  const valid = STUDIO_THEMES.some((t) => t.id === themeId) ? themeId : "obsidian";
  document.documentElement.dataset.theme = valid;
  syncGlassState();
  if (valid === "liquidglass") {
    refreshMacSystemAppearance();
  }
  return valid;
}

export function initStudioThemes(defaultTheme) {
  const platform = detectPlatform();
  document.documentElement.dataset.platform = platform;

  colorSchemeQuery?.addEventListener?.("change", () => {
    syncGlassState();
    if (document.documentElement.dataset.theme === "liquidglass") {
      window.dispatchEvent(new CustomEvent("system-color-scheme-changed"));
    }
  });
  reduceTransQuery?.addEventListener?.("change", syncGlassState);
  window.addEventListener("focus", () => {
    if (platform === "macos" && document.documentElement.dataset.theme === "liquidglass") {
      refreshMacSystemAppearance();
    }
  });

  const initial = defaultTheme || (platform === "macos" ? "liquidglass" : "obsidian");
  return applyStudioTheme(initial);
}
