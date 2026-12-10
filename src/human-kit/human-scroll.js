// ============================================================================
// HUMAN INTERFACE KIT v3 — Smart Scroll Fades & Auto-Hiding Scrollbars
// ============================================================================
// Automatically enhances any `.hi-canvas` or `.hi-scroll` container:
// 1. Dynamic top/bottom fade masks (data-fade-top / data-fade-bottom) that
//    only appear when content actually overflows in that direction.
// 2. Auto-hiding scrollbar wake-up (.is-scrolling class stays active for
//    900ms after scroll activity, then gently fades back out).
// ============================================================================

const fadeCache = new WeakMap();

export function updateScrollFades(el) {
  if (!el) return;
  const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
  let topStr = "0px";
  let botStr = "0px";
  let topOn = "false";
  let botOn = "false";

  if (maxScroll > 1) {
    const topDist = Math.max(0, el.scrollTop);
    const botDist = Math.max(0, maxScroll - el.scrollTop);
    // Smooth analog ramp: fades gradually melt out over the last ~60px instead of snapping!
    const topFade = Math.min(28, topDist * 0.55);
    const botFade = Math.min(40, botDist * 0.65);
    topStr = `${topFade.toFixed(1)}px`;
    botStr = `${botFade.toFixed(1)}px`;
    topOn = topFade > 0.5 ? "true" : "false";
    botOn = botFade > 0.5 ? "true" : "false";
  }

  const prev = fadeCache.get(el);
  if (prev && prev.topStr === topStr && prev.botStr === botStr) {
    return;
  }
  fadeCache.set(el, { topStr, botStr });

  el.style.setProperty("--hi-fade-top", topStr);
  el.style.setProperty("--hi-fade-bot", botStr);
  if (el.dataset.fadeTop !== topOn) el.dataset.fadeTop = topOn;
  if (el.dataset.fadeBottom !== botOn) el.dataset.fadeBottom = botOn;
}

export function attachHumanScroll(el) {
  if (!el || el.dataset.hiScrollBound === "true") return;
  el.dataset.hiScrollBound = "true";

  let hideTimer = null;
  let scrollRaf = 0;
  const onScroll = () => {
    if (!scrollRaf) {
      scrollRaf = requestAnimationFrame(() => {
        scrollRaf = 0;
        updateScrollFades(el);
      });
    }
    if (!el.classList.contains("is-scrolling")) {
      el.classList.add("is-scrolling");
    }
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      el.classList.remove("is-scrolling");
    }, 900);
  };

  el.addEventListener("scroll", onScroll, { passive: true });
  el.addEventListener("pointerenter", () => updateScrollFades(el), { passive: true });

  if (typeof ResizeObserver !== "undefined") {
    const ro = new ResizeObserver(() => {
      if (!scrollRaf) {
        scrollRaf = requestAnimationFrame(() => {
          scrollRaf = 0;
          updateScrollFades(el);
        });
      }
    });
    ro.observe(el);
  }
  requestAnimationFrame(() => updateScrollFades(el));
}

export function initHumanScroll(root = document) {
  const targets = root.querySelectorAll(".hi-canvas-scroll, .hi-scroll");
  targets.forEach(attachHumanScroll);

  let resizeRaf = 0;
  // Also refresh fades whenever window resizes or tabs become visible (batched in rAF)
  window.addEventListener("resize", () => {
    if (resizeRaf) return;
    resizeRaf = requestAnimationFrame(() => {
      resizeRaf = 0;
      const els = Array.from(document.querySelectorAll(".hi-canvas-scroll, .hi-scroll"));
      const metrics = els.map((el) => ({
        el,
        maxScroll: Math.max(0, el.scrollHeight - el.clientHeight),
        scrollTop: el.scrollTop,
      }));
      for (const { el, maxScroll, scrollTop } of metrics) {
        let topStr = "0px";
        let botStr = "0px";
        let topOn = "false";
        let botOn = "false";
        if (maxScroll > 1) {
          const topFade = Math.min(28, Math.max(0, scrollTop) * 0.55);
          const botFade = Math.min(40, Math.max(0, maxScroll - scrollTop) * 0.65);
          topStr = `${topFade.toFixed(1)}px`;
          botStr = `${botFade.toFixed(1)}px`;
          topOn = topFade > 0.5 ? "true" : "false";
          botOn = botFade > 0.5 ? "true" : "false";
        }
        const prev = fadeCache.get(el);
        if (prev && prev.topStr === topStr && prev.botStr === botStr) continue;
        fadeCache.set(el, { topStr, botStr });
        el.style.setProperty("--hi-fade-top", topStr);
        el.style.setProperty("--hi-fade-bot", botStr);
        if (el.dataset.fadeTop !== topOn) el.dataset.fadeTop = topOn;
        if (el.dataset.fadeBottom !== botOn) el.dataset.fadeBottom = botOn;
      }
    });
  });
}

export function refreshHumanScroll(root = document) {
  requestAnimationFrame(() => {
    root.querySelectorAll(".hi-canvas-scroll, .hi-scroll").forEach(updateScrollFades);
  });
}

// ============================================================================
// Subtle 3D Weighted Card Tilt (Apple TV / Seerr feel, capped at tasteful ±4.5°)
// rAF-throttled with cached pointerenter DOMRect (zero 1000Hz layout thrashing)
// ============================================================================
export function attachCardTilt(card, maxDeg = 4.5) {
  if (!card || card.dataset.hiTiltBound === "true") return;
  card.dataset.hiTiltBound = "true";

  let pressed = false;
  let rx = 0;
  let ry = 0;
  let cachedRect = null;
  let moveRaf = 0;
  let lastClientX = 0;
  let lastClientY = 0;

  const applyTransform = (instant = false) => {
    card.classList.toggle("is-tilting", instant);
    const scale = pressed ? 0.98 : 1.012;
    const ty = pressed ? 1 : -2;
    card.style.transform = `perspective(850px) translateY(${ty}px) rotateX(${rx.toFixed(2)}deg) rotateY(${ry.toFixed(2)}deg) scale(${scale})`;
  };

  card.addEventListener(
    "pointerenter",
    () => {
      if (document.documentElement.dataset.theme === "liquidglass") return;
      cachedRect = card.getBoundingClientRect();
    },
    { passive: true }
  );

  card.addEventListener(
    "pointermove",
    (e) => {
      if (document.documentElement.dataset.theme === "liquidglass") return;
      lastClientX = e.clientX;
      lastClientY = e.clientY;
      if (moveRaf) return;
      moveRaf = requestAnimationFrame(() => {
        moveRaf = 0;
        const r = cachedRect && cachedRect.width > 0 ? cachedRect : card.getBoundingClientRect();
        cachedRect = r;
        if (r.width <= 0 || r.height <= 0) return;
        const px = Math.max(0, Math.min(1, (lastClientX - r.left) / r.width));
        const py = Math.max(0, Math.min(1, (lastClientY - r.top) / r.height));
        rx = (0.5 - py) * 2 * maxDeg;
        ry = (px - 0.5) * 2 * maxDeg;
        card.style.setProperty("--mx", `${(px * 100).toFixed(1)}%`);
        card.style.setProperty("--my", `${(py * 100).toFixed(1)}%`);
        applyTransform(true);
      });
    },
    { passive: true }
  );

  card.addEventListener("pointerdown", () => {
    if (document.documentElement.dataset.theme === "liquidglass") return;
    pressed = true;
    applyTransform(true);
  });
  card.addEventListener("pointerup", () => {
    if (document.documentElement.dataset.theme === "liquidglass") return;
    pressed = false;
    applyTransform(true);
  });

  card.addEventListener("pointerleave", () => {
    if (moveRaf) {
      cancelAnimationFrame(moveRaf);
      moveRaf = 0;
    }
    cachedRect = null;
    pressed = false;
    rx = 0;
    ry = 0;
    card.classList.remove("is-tilting");
    card.style.transform = "";
  });
}

export function initCardTilt(root = document, selector = ".hi-card-interactive, .fk-poster", maxDeg = 4.5) {
  root.querySelectorAll(selector).forEach((el) => attachCardTilt(el, maxDeg));
}
