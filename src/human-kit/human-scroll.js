// ============================================================================
// HUMAN INTERFACE KIT v3 — Smart Scroll Fades & Auto-Hiding Scrollbars
// ============================================================================
// Automatically enhances any `.hi-canvas` or `.hi-scroll` container:
// 1. Dynamic top/bottom fade masks (data-fade-top / data-fade-bottom) that
//    only appear when content actually overflows in that direction.
// 2. Auto-hiding scrollbar wake-up (.is-scrolling class stays active for
//    900ms after scroll activity, then gently fades back out).
// ============================================================================

export function updateScrollFades(el) {
  if (!el) return;
  const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
  if (maxScroll <= 1) {
    el.style.setProperty("--hi-fade-top", "0px");
    el.style.setProperty("--hi-fade-bot", "0px");
    el.dataset.fadeTop = "false";
    el.dataset.fadeBottom = "false";
    return;
  }
  const topDist = Math.max(0, el.scrollTop);
  const botDist = Math.max(0, maxScroll - el.scrollTop);

  // Smooth analog ramp: fades gradually melt out over the last ~60px instead of snapping!
  const topFade = Math.min(28, topDist * 0.55);
  const botFade = Math.min(40, botDist * 0.65);

  el.style.setProperty("--hi-fade-top", `${topFade.toFixed(1)}px`);
  el.style.setProperty("--hi-fade-bot", `${botFade.toFixed(1)}px`);
  el.dataset.fadeTop = topFade > 0.5 ? "true" : "false";
  el.dataset.fadeBottom = botFade > 0.5 ? "true" : "false";
}

export function attachHumanScroll(el) {
  if (!el || el.dataset.hiScrollBound === "true") return;
  el.dataset.hiScrollBound = "true";

  let hideTimer = null;
  const onScroll = () => {
    updateScrollFades(el);
    el.classList.add("is-scrolling");
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      el.classList.remove("is-scrolling");
    }, 900);
  };

  el.addEventListener("scroll", onScroll, { passive: true });
  el.addEventListener("pointerenter", () => updateScrollFades(el), { passive: true });

  if (typeof ResizeObserver !== "undefined") {
    const ro = new ResizeObserver(() => updateScrollFades(el));
    ro.observe(el);
  }
  requestAnimationFrame(() => updateScrollFades(el));
}

export function initHumanScroll(root = document) {
  const targets = root.querySelectorAll(".hi-canvas-scroll, .hi-scroll");
  targets.forEach(attachHumanScroll);

  // Also refresh fades whenever window resizes or tabs become visible
  window.addEventListener("resize", () => {
    document.querySelectorAll(".hi-canvas-scroll, .hi-scroll").forEach(updateScrollFades);
  });
}

export function refreshHumanScroll(root = document) {
  requestAnimationFrame(() => {
    root.querySelectorAll(".hi-canvas-scroll, .hi-scroll").forEach(updateScrollFades);
  });
}

// ============================================================================
// Subtle 3D Weighted Card Tilt (Apple TV / Seerr feel, capped at tasteful ±4.5°)
// ============================================================================
export function attachCardTilt(card, maxDeg = 4.5) {
  if (!card || card.dataset.hiTiltBound === "true") return;
  card.dataset.hiTiltBound = "true";

  let pressed = false;
  let rx = 0;
  let ry = 0;

  const applyTransform = (instant = false) => {
    card.style.transition = instant
      ? "transform 75ms ease-out, border-color 180ms ease, box-shadow 200ms ease"
      : "transform 300ms cubic-bezier(0.22, 1, 0.36, 1), border-color 180ms ease, box-shadow 200ms ease";
    const scale = pressed ? 0.98 : 1.012;
    const ty = pressed ? 1 : -2;
    card.style.transform = `perspective(850px) translateY(${ty}px) rotateX(${rx.toFixed(2)}deg) rotateY(${ry.toFixed(2)}deg) scale(${scale})`;
  };

  card.addEventListener("pointermove", (e) => {
    if (document.documentElement.dataset.theme === "liquidglass") return;
    const r = card.getBoundingClientRect();
    const px = (e.clientX - r.left) / r.width;   // 0..1
    const py = (e.clientY - r.top) / r.height;   // 0..1
    // Pushing down where the cursor presses: top pushes back (+rotateX), right pushes back (+rotateY)
    rx = (0.5 - py) * 2 * maxDeg;
    ry = (px - 0.5) * 2 * maxDeg;
    card.style.setProperty("--mx", `${(px * 100).toFixed(1)}%`);
    card.style.setProperty("--my", `${(py * 100).toFixed(1)}%`);
    applyTransform(true);
  });

  card.addEventListener("pointerdown", () => {
    if (document.documentElement.dataset.theme === "liquidglass") return;
    pressed = true;
    applyTransform(true);
  });
  card.addEventListener("pointerup", () => {
    pressed = false;
    applyTransform(true);
  });

  card.addEventListener("pointerleave", () => {
    pressed = false;
    rx = 0;
    ry = 0;
    card.style.transition = "transform 340ms cubic-bezier(0.22, 1, 0.36, 1), border-color 180ms ease, box-shadow 220ms ease";
    card.style.transform = "";
  });
}

export function initCardTilt(root = document, selector = ".hi-card-interactive, .fk-poster", maxDeg = 4.5) {
  root.querySelectorAll(selector).forEach((el) => attachCardTilt(el, maxDeg));
}
