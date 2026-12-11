// ============================================================================
// FinSeerr Stats for Nerds & Hitch Diagnostics (Disabled by Default)
// ============================================================================
// Zero-overhead when closed. Toggle anytime via:
//   - F9 or Ctrl+Shift+D
//   - Player Gear Menu -> "Stats for Nerds"
// Keeps only the most recent 10 log messages in memory (zero disk writes).
// ============================================================================

const MAX_LOG_MESSAGES = 10;
const GRAPH_SAMPLES = 60;
const HITCH_MILD_MS = 50;
const HITCH_MED_MS = 150;
const HITCH_SEVERE_MS = 400;
const HEARTBEAT_INTERVAL_MS = 250;
const HEARTBEAT_DRIFT_MS = 150;
const HUD_UPDATE_MS = 250;

function fmtTime(d = new Date()) {
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

function getHeapMb() {
  const m = performance.memory;
  if (!m || !Number.isFinite(m.usedJSHeapSize)) return null;
  return m.usedJSHeapSize / (1024 * 1024);
}

function getBufferAhead(videoEl) {
  if (!videoEl || !videoEl.buffered || videoEl.buffered.length === 0) return null;
  const cur = videoEl.currentTime || 0;
  for (let i = 0; i < videoEl.buffered.length; i++) {
    const start = videoEl.buffered.start(i);
    const end = videoEl.buffered.end(i);
    if (cur >= start - 0.5 && cur <= end + 0.5) {
      return Math.max(0, end - cur);
    }
  }
  return 0;
}

function getVideoQuality(videoEl) {
  if (!videoEl || typeof videoEl.getVideoPlaybackQuality !== "function") return null;
  const q = videoEl.getVideoPlaybackQuality();
  return {
    dropped: q.droppedVideoFrames || 0,
    total: q.totalVideoFrames || 0,
    corrupted: q.corruptedVideoFrames || 0,
  };
}

function escHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

class HitchDiagnostics {
  constructor() {
    this.initialized = false;
    this.enabled = false;
    this.contextProvider = null;
    this.toastFn = null;

    // In-memory ring buffer capped at 10 recent messages (no file writes)
    this.events = [];

    // Lightweight metadata retained even while disabled so opening HUD mid-movie is instant
    this.mediaCapsSummary = "Probing…";
    this.playbackMeta = null;
    this.serverSpeeds = new Map();
    this.lastFragStat = null;

    this.stats = {
      fps: 0,
      worstFrameMs: 0,
      hitches50: 0,
      hitches150: 0,
      hitches400: 0,
      longTasks: 0,
      loafs: 0,
      videoDropsTotal: 0,
      videoFramesTotal: 0,
      decodedFps: 0,
      lastHitchSummary: "None",
    };

    // Rolling sparkline series (60 samples @ 4Hz = 15 seconds)
    this.frameTimeSeries = new Array(GRAPH_SAMPLES).fill(16.7);
    this.bufferSeries = new Array(GRAPH_SAMPLES).fill(0);
    this.netSeries = new Array(GRAPH_SAMPLES).fill(0);
    this.pendingPeakFrameMs = 0;
    this.pendingNetMbps = 0;

    // Subsystem spans & IPC tracking (only active when enabled)
    this.spanStats = new Map();
    this.recentSpans = [];
    this.inflightIpc = new Map();
    this.ipcSeq = 0;

    // Active monitor handles (torn down cleanly when disabled)
    this.rafId = null;
    this.lastRafAt = 0;
    this.rafFrameCount = 0;
    this.rafFpsWindowStart = 0;
    this.skipNextRafGap = true;
    this.heartbeatTimer = null;
    this.lastHeartbeatAt = 0;
    this.hudTimer = null;
    this.perfObservers = [];
    this.visibilityHandler = null;

    // Video frame delta tracking for decoded FPS & drop spikes
    this.prevDroppedFrames = 0;
    this.prevTotalFrames = 0;
    this.prevVideoCheckAt = 0;
    this.prevHeapMb = getHeapMb();

    // HUD DOM
    this.hudEl = null;
    this.hudCollapsed = false;
    this.hudEls = {};
    this.canvases = {};
  }

  init({ getContext, showToast } = {}) {
    if (this.initialized) return;
    this.initialized = true;
    this.contextProvider = getContext || (() => ({}));
    this.toastFn = showToast || null;
    this.bindShortcuts();
  }

  isEnabled() {
    return this.enabled;
  }

  setEnabled(next) {
    const want = Boolean(next);
    if (want === this.enabled) return;
    this.enabled = want;
    if (want) {
      if (!this.hudEl) this.mountHud();
      this.hudEl.hidden = false;
      this.startMonitors();
      this.renderHud();
    } else {
      this.stopMonitors();
      if (this.hudEl) this.hudEl.hidden = true;
    }
  }

  toggleHud() {
    this.setEnabled(!this.enabled);
  }

  // Lightweight metadata setters (safe & cheap even when HUD is disabled)
  setMediaCaps(summary) {
    this.mediaCapsSummary = summary || "n/a";
  }

  setServerSpeed(serverId, speedObj) {
    if (serverId && speedObj) {
      this.serverSpeeds.set(serverId, speedObj);
    }
  }

  setPlaybackMeta(meta) {
    this.playbackMeta = meta || null;
    this.lastFragStat = null;
    this.prevDroppedFrames = 0;
    this.prevTotalFrames = 0;
    this.prevVideoCheckAt = 0;
    if (meta) {
      this.pushLog(
        "play",
        `${meta.playModeLabel || meta.playMethod || "Playback"} (${meta.videoCodec || "?"}${meta.srcMbps ? ` · ${meta.srcMbps} Mbps` : ""})`
      );
    }
  }

  recordHlsFragment({ sn, totalMs, ttfbMs, dlMs, dlMbps, kb, dur }) {
    this.lastFragStat = { sn, totalMs, ttfbMs, dlMs, dlMbps, kb, dur, at: performance.now() };
    if (this.enabled) {
      this.pendingNetMbps = Math.max(this.pendingNetMbps, dlMbps || 0);
      if (totalMs >= 1500) {
        this.pushLog(
          "frag",
          `Slow #${sn}: ${Math.round(totalMs)}ms (TTFB ${Math.round(ttfbMs)}ms · ${dlMbps.toFixed(1)} Mbps)`
        );
      }
    }
  }

  pushLog(cat, msg) {
    this.events.push({ ts: fmtTime(), cat, msg });
    if (this.events.length > MAX_LOG_MESSAGES) {
      this.events.splice(0, this.events.length - MAX_LOG_MESSAGES);
    }
  }

  logEvent(cat, msg) {
    // Only capture lightweight playback/error events when disabled; capture everything when enabled
    if (!this.enabled) {
      if (cat === "direct_play_fallback_hls" || cat === "hls_fatal" || cat === "video_error") {
        this.pushLog(cat, msg);
      }
      return;
    }
    this.pushLog(cat, msg);
  }

  snapshotContext() {
    if (!this.enabled) return null;
    let ctx = {};
    try {
      ctx = this.contextProvider ? this.contextProvider() || {} : {};
    } catch (_) {}
    return ctx;
  }

  recordSpan(name, durationMs) {
    if (!this.enabled) return;
    const now = performance.now();
    let s = this.spanStats.get(name);
    if (!s) {
      s = { count: 0, totalMs: 0, maxMs: 0, lastMs: 0, lastAt: 0 };
      this.spanStats.set(name, s);
    }
    s.count++;
    s.totalMs += durationMs;
    if (durationMs > s.maxMs) s.maxMs = durationMs;
    s.lastMs = durationMs;
    s.lastAt = now;

    this.recentSpans.push({ name, ms: durationMs, at: now });
    if (this.recentSpans.length > 50) {
      this.recentSpans.splice(0, this.recentSpans.length - 25);
    }
  }

  trackIpcStart(cmd) {
    if (!this.enabled) return null;
    const id = ++this.ipcSeq;
    this.inflightIpc.set(id, { cmd, startedAt: performance.now() });
    return id;
  }

  trackIpcEnd(id, cmd, ok, errMsg = "") {
    if (id === null) return;
    const entry = this.inflightIpc.get(id);
    this.inflightIpc.delete(id);
    if (!this.enabled) return;
    const ms = entry ? performance.now() - entry.startedAt : 0;
    this.recordSpan(`ipc:${cmd}`, ms);
    if (!ok) {
      this.pushLog("ipc_err", `${cmd} failed (${Math.round(ms)}ms): ${errMsg}`);
    } else if (ms >= 600) {
      this.pushLog("ipc_slow", `${cmd} took ${Math.round(ms)}ms`);
    }
  }

  getCorrelatedSpans(windowStart, windowEnd) {
    const hits = [];
    for (let i = this.recentSpans.length - 1; i >= 0; i--) {
      const sp = this.recentSpans[i];
      if (sp.at < windowStart - 40) break;
      if (sp.at <= windowEnd + 5) {
        hits.push(`${sp.name}:${sp.ms.toFixed(1)}ms`);
      }
    }
    return hits.slice(0, 4);
  }

  startMonitors() {
    this.stopMonitors();

    // 1. rAF Frame Time & Hitch Monitor
    this.lastRafAt = performance.now();
    this.rafFpsWindowStart = this.lastRafAt;
    this.rafFrameCount = 0;
    this.skipNextRafGap = true;

    this.visibilityHandler = () => {
      this.skipNextRafGap = true;
    };
    document.addEventListener("visibilitychange", this.visibilityHandler);

    const rafTick = (now) => {
      if (!this.enabled) return;
      this.rafFrameCount++;
      if (now - this.rafFpsWindowStart >= 1000) {
        const elapsed = (now - this.rafFpsWindowStart) / 1000;
        this.stats.fps = Math.round(this.rafFrameCount / elapsed);
        this.rafFrameCount = 0;
        this.rafFpsWindowStart = now;
      }

      if (!this.skipNextRafGap && !document.hidden) {
        const dt = now - this.lastRafAt;
        if (dt > this.pendingPeakFrameMs) this.pendingPeakFrameMs = dt;
        if (dt > this.stats.worstFrameMs) this.stats.worstFrameMs = dt;

        if (dt >= HITCH_MILD_MS) {
          this.stats.hitches50++;
          if (dt >= HITCH_MED_MS) this.stats.hitches150++;
          if (dt >= HITCH_SEVERE_MS) this.stats.hitches400++;

          const heapNow = getHeapMb();
          const heapDelta =
            heapNow !== null && this.prevHeapMb !== null ? heapNow - this.prevHeapMb : null;
          if (heapNow !== null) this.prevHeapMb = heapNow;

          const spans = this.getCorrelatedSpans(this.lastRafAt, now);
          const cause =
            spans.length > 0
              ? spans[0]
              : heapDelta !== null && heapDelta <= -8
                ? "likely GC"
                : "compositor/main";

          this.stats.lastHitchSummary = `${Math.round(dt)}ms (${cause})`;
          if (dt >= HITCH_MED_MS) {
            this.pushLog(dt >= HITCH_SEVERE_MS ? "hitch!" : "hitch", `rAF ${dt.toFixed(0)}ms [${cause}]`);
          }
        }
      }

      this.skipNextRafGap = false;
      this.lastRafAt = now;
      this.rafId = requestAnimationFrame(rafTick);
    };
    this.rafId = requestAnimationFrame(rafTick);

    // 2. Heartbeat Drift Monitor
    this.lastHeartbeatAt = performance.now();
    this.heartbeatTimer = setInterval(() => {
      const now = performance.now();
      const drift = now - this.lastHeartbeatAt - HEARTBEAT_INTERVAL_MS;
      this.lastHeartbeatAt = now;
      if (!document.hidden && drift >= HEARTBEAT_DRIFT_MS) {
        this.pushLog("stall", `Main-thread timer drift +${Math.round(drift)}ms`);
      }
    }, HEARTBEAT_INTERVAL_MS);

    // 3. PerformanceObservers (LoAF + LongTask)
    if (typeof PerformanceObserver !== "undefined") {
      const supported = PerformanceObserver.supportedEntryTypes || [];
      if (supported.includes("long-animation-frame")) {
        try {
          const obs = new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
              if (entry.duration < 80) continue;
              this.stats.loafs++;
              if (entry.duration >= 150) {
                const blk = Math.round(entry.blockingDuration || 0);
                this.pushLog("loaf", `LoAF ${Math.round(entry.duration)}ms (JS block ${blk}ms)`);
              }
            }
          });
          obs.observe({ type: "long-animation-frame", buffered: false });
          this.perfObservers.push(obs);
        } catch (_) {}
      }
      if (supported.includes("longtask")) {
        try {
          const obs = new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
              if (entry.duration < 80) continue;
              this.stats.longTasks++;
            }
          });
          obs.observe({ type: "longtask", buffered: false });
          this.perfObservers.push(obs);
        } catch (_) {}
      }
    }

    // 4. 4Hz Sampler + Graph & HUD Updater
    this.hudTimer = setInterval(() => {
      if (!this.enabled || document.hidden) return;
      this.sampleGraphsAndVideo();
      if (!this.hudCollapsed) {
        this.renderHud();
      }
    }, HUD_UPDATE_MS);
  }

  stopMonitors() {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.hudTimer !== null) {
      clearInterval(this.hudTimer);
      this.hudTimer = null;
    }
    if (this.visibilityHandler) {
      document.removeEventListener("visibilitychange", this.visibilityHandler);
      this.visibilityHandler = null;
    }
    for (const obs of this.perfObservers) {
      try {
        obs.disconnect();
      } catch (_) {}
    }
    this.perfObservers = [];
    this.inflightIpc.clear();
  }

  sampleGraphsAndVideo() {
    const ctx = this.contextProvider ? this.contextProvider() : {};
    const v = ctx.videoEl || document.getElementById("videoEl");

    // Frame time sample
    const peak = this.pendingPeakFrameMs > 0 ? this.pendingPeakFrameMs : 16.7;
    this.pendingPeakFrameMs = 0;
    this.frameTimeSeries.push(peak);
    if (this.frameTimeSeries.length > GRAPH_SAMPLES) this.frameTimeSeries.shift();

    // Buffer health sample
    const buf = v && v.currentSrc ? getBufferAhead(v) ?? 0 : 0;
    this.bufferSeries.push(buf);
    if (this.bufferSeries.length > GRAPH_SAMPLES) this.bufferSeries.shift();

    // Video quality & decoded FPS
    const now = performance.now();
    const vq = v && v.currentSrc ? getVideoQuality(v) : null;
    let decodedFps = 0;
    if (vq) {
      this.stats.videoDropsTotal = vq.dropped;
      this.stats.videoFramesTotal = vq.total;
      if (this.prevVideoCheckAt > 0 && now - this.prevVideoCheckAt >= 900) {
        const dtSec = (now - this.prevVideoCheckAt) / 1000;
        const dFrames = Math.max(0, vq.total - this.prevTotalFrames);
        const dDrops = Math.max(0, vq.dropped - this.prevDroppedFrames);
        decodedFps = dFrames / dtSec;
        this.stats.decodedFps = decodedFps;
        if (dDrops >= 3) {
          this.pushLog("v_drop", `Dropped +${dDrops} video frames (${vq.dropped}/${vq.total})`);
        }
        this.prevTotalFrames = vq.total;
        this.prevDroppedFrames = vq.dropped;
        this.prevVideoCheckAt = now;
      } else if (this.prevVideoCheckAt === 0) {
        this.prevTotalFrames = vq.total;
        this.prevDroppedFrames = vq.dropped;
        this.prevVideoCheckAt = now;
      }
    } else {
      this.stats.decodedFps = 0;
    }

    // Network / Activity sample (HLS burst Mbps if HLS, else source bitrate when playing)
    let netSample = this.pendingNetMbps;
    this.pendingNetMbps = 0;
    if (netSample === 0 && v && !v.paused && !v.ended && !ctx.isHls && this.playbackMeta?.srcMbps) {
      netSample = this.playbackMeta.srcMbps;
    }
    this.netSeries.push(netSample);
    if (this.netSeries.length > GRAPH_SAMPLES) this.netSeries.shift();

    const heapNow = getHeapMb();
    if (heapNow !== null) this.prevHeapMb = heapNow;
  }

  markUserHitch() {
    if (!this.enabled) this.setEnabled(true);
    const ctx = this.contextProvider ? this.contextProvider() : {};
    const v = ctx.videoEl || document.getElementById("videoEl");
    const buf = v && v.currentSrc ? getBufferAhead(v) : null;
    this.pushLog(
      "MARK",
      `User hitch mark (view=${ctx.activeView || "?"}, buf=${buf !== null ? buf.toFixed(1) + "s" : "-"}, drop=${this.stats.videoDropsTotal})`
    );
    if (this.toastFn) this.toastFn("Hitch marked in Stats for Nerds", "info");
    this.renderHud();
  }

  buildReport() {
    const ctx = this.contextProvider ? this.contextProvider() : {};
    const v = ctx.videoEl || document.getElementById("videoEl");
    const buf = v && v.currentSrc ? getBufferAhead(v) : null;
    const pm = this.playbackMeta;
    const lines = [
      `# FinSeerr Stats for Nerds Snapshot (${new Date().toISOString()})`,
      `GPU Decode Caps: ${this.mediaCapsSummary}`,
      pm
        ? `Playback: ${pm.playModeLabel || pm.playMethod} | Codec=${pm.videoCodec || "?"} | Src=${pm.srcMbps ?? "?"} Mbps | Server=${pm.server || "?"}`
        : `Playback: Idle`,
      `Video: ${v?.videoWidth || 0}x${v?.videoHeight || 0} @ ${this.stats.decodedFps.toFixed(1)}fps | Dropped=${this.stats.videoDropsTotal}/${this.stats.videoFramesTotal} | Buffer=${buf !== null ? buf.toFixed(1) + "s" : "n/a"}`,
      `UI: FPS=${this.stats.fps} | WorstFrame=${this.stats.worstFrameMs.toFixed(1)}ms | Hitches(50/150/400)=${this.stats.hitches50}/${this.stats.hitches150}/${this.stats.hitches400} | LoAF=${this.stats.loafs} | Ambilight=${ctx.ambilightMode || "?"}`,
      ``,
      `Recent Log (last ${this.events.length}):`,
      ...this.events.map((e) => `[${e.ts}][${e.cat}] ${e.msg}`),
    ];
    return lines.join("\n");
  }

  async copyReport() {
    const report = this.buildReport();
    try {
      await navigator.clipboard.writeText(report);
      if (this.toastFn) this.toastFn("Stats snapshot copied to clipboard", "ok");
    } catch (_) {
      console.log(report);
      if (this.toastFn) this.toastFn("Clipboard blocked — printed to console", "warn");
    }
  }

  clearStats() {
    this.events = [];
    this.spanStats.clear();
    this.recentSpans = [];
    this.stats.worstFrameMs = 0;
    this.stats.hitches50 = 0;
    this.stats.hitches150 = 0;
    this.stats.hitches400 = 0;
    this.stats.longTasks = 0;
    this.stats.loafs = 0;
    this.stats.lastHitchSummary = "Cleared";
    this.frameTimeSeries.fill(16.7);
    this.bufferSeries.fill(0);
    this.netSeries.fill(0);
    this.renderHud();
  }

  bindShortcuts() {
    window.addEventListener(
      "keydown",
      (e) => {
        if (e.key === "F9" || (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "d")) {
          e.preventDefault();
          this.toggleHud();
        } else if (this.enabled && e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "m") {
          e.preventDefault();
          this.markUserHitch();
        }
      },
      true
    );
  }

  drawSparkline(canvas, data, { maxHint, color, fill, mode = "area", warnAt = null, badAt = null }) {
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = canvas.clientWidth || 104;
    const h = canvas.clientHeight || 28;
    const pw = Math.round(w * dpr);
    const ph = Math.round(h * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // Subtle baseline grid
    ctx.strokeStyle = "rgba(255,255,255,0.06)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, h - 0.5);
    ctx.lineTo(w, h - 0.5);
    ctx.moveTo(0, Math.round(h * 0.5) + 0.5);
    ctx.lineTo(w, Math.round(h * 0.5) + 0.5);
    ctx.stroke();

    let maxVal = maxHint || 1;
    for (let i = 0; i < data.length; i++) {
      if (data[i] > maxVal) maxVal = data[i];
    }

    const n = data.length;
    if (mode === "bars") {
      const bw = Math.max(1.2, w / n - 0.5);
      for (let i = 0; i < n; i++) {
        const val = data[i];
        if (val <= 0) continue;
        const bh = Math.max(1.5, (val / maxVal) * (h - 2));
        const x = (i / n) * w;
        ctx.fillStyle =
          badAt && val >= badAt
            ? "#f87171"
            : warnAt && val >= warnAt
              ? "#fbbf24"
              : color;
        ctx.fillRect(x, h - bh, bw, bh);
      }
      return;
    }

    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const x = (i / Math.max(1, n - 1)) * w;
      const y = h - 1 - Math.min(1, data[i] / maxVal) * (h - 3);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.4;
    ctx.stroke();

    if (fill) {
      ctx.lineTo(w, h);
      ctx.lineTo(0, h);
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
    }

    // Highlight threshold spikes on top of area/line if configured
    if (warnAt) {
      for (let i = 0; i < n; i++) {
        const val = data[i];
        if (val < warnAt) continue;
        const x = (i / Math.max(1, n - 1)) * w;
        const y = h - 1 - Math.min(1, val / maxVal) * (h - 3);
        ctx.fillStyle = badAt && val >= badAt ? "#f87171" : "#fbbf24";
        ctx.fillRect(x - 1, y, 2, h - y);
      }
    }
  }

  mountHud() {
    const style = document.createElement("style");
    style.textContent = `
      #hitchDebugHud {
        position: fixed;
        right: 14px;
        bottom: 14px;
        z-index: 99999;
        width: 392px;
        background: rgba(11, 13, 17, 0.88);
        border: 1px solid rgba(255, 255, 255, 0.13);
        border-radius: 11px;
        color: #e6edf3;
        font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: 10.5px;
        line-height: 1.42;
        box-shadow: 0 14px 36px rgba(0, 0, 0, 0.62);
        backdrop-filter: blur(12px);
        -webkit-backdrop-filter: blur(12px);
        user-select: text;
      }
      #hitchDebugHud[hidden] { display: none !important; }
      #hitchDebugHud .hd-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 6px 10px;
        border-bottom: 1px solid rgba(255,255,255,0.08);
        background: rgba(255,255,255,0.03);
        border-radius: 11px 11px 0 0;
        cursor: grab;
        user-select: none;
      }
      #hitchDebugHud .hd-head:active { cursor: grabbing; }
      #hitchDebugHud .hd-title {
        font-weight: 700;
        font-size: 10.5px;
        letter-spacing: 0.04em;
        color: #7dd3fc;
      }
      #hitchDebugHud .hd-head-btns { display: flex; gap: 4px; }
      #hitchDebugHud .hd-btn {
        background: rgba(255,255,255,0.08);
        color: #e6edf3;
        border: 1px solid rgba(255,255,255,0.12);
        border-radius: 5px;
        padding: 1.5px 6px;
        font-size: 10px;
        font-family: inherit;
        cursor: pointer;
      }
      #hitchDebugHud .hd-btn:hover { background: rgba(255,255,255,0.16); }
      #hitchDebugHud .hd-btn--mark {
        background: rgba(245, 158, 11, 0.2);
        border-color: rgba(245, 158, 11, 0.5);
        color: #fde68a;
        font-weight: 700;
      }
      #hitchDebugHud .hd-body { padding: 8px 10px; display: flex; flex-direction: column; gap: 7px; }
      #hitchDebugHud.is-collapsed .hd-body { display: none; }
      #hitchDebugHud .hd-rows { display: flex; flex-direction: column; gap: 2.5px; }
      #hitchDebugHud .hd-row {
        display: grid;
        grid-template-columns: 102px 1fr;
        gap: 6px;
        align-items: baseline;
      }
      #hitchDebugHud .hd-k { color: #8b949e; white-space: nowrap; }
      #hitchDebugHud .hd-v {
        color: #f0f6fc;
        font-weight: 600;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      #hitchDebugHud .hd-v.is-good { color: #6ee7b7; }
      #hitchDebugHud .hd-v.is-warn { color: #fbbf24; }
      #hitchDebugHud .hd-v.is-bad { color: #f87171; }
      #hitchDebugHud .hd-graphs {
        display: grid;
        grid-template-columns: repeat(3, 1fr);
        gap: 6px;
        padding-top: 2px;
      }
      #hitchDebugHud .hd-gbox {
        background: rgba(255,255,255,0.03);
        border: 1px solid rgba(255,255,255,0.07);
        border-radius: 6px;
        padding: 4px 5px 3px;
        display: flex;
        flex-direction: column;
        gap: 2px;
      }
      #hitchDebugHud .hd-ghead {
        display: flex;
        justify-content: space-between;
        font-size: 9.5px;
        color: #94a3b8;
      }
      #hitchDebugHud .hd-gval { color: #e2e8f0; font-weight: 600; }
      #hitchDebugHud .hd-gcanvas { width: 100%; height: 28px; display: block; }
      #hitchDebugHud .hd-feed-wrap {
        border-top: 1px solid rgba(255,255,255,0.08);
        padding-top: 5px;
      }
      #hitchDebugHud .hd-feed-head {
        display: flex;
        justify-content: space-between;
        font-size: 9.5px;
        color: #64748b;
        margin-bottom: 3px;
      }
      #hitchDebugHud .hd-feed {
        max-height: 118px;
        overflow-y: auto;
        font-size: 9.8px;
        color: #94a3b8;
        display: flex;
        flex-direction: column;
        gap: 1.5px;
      }
      #hitchDebugHud .hd-feed-line {
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      #hitchDebugHud .hd-feed-line.is-severe { color: #fca5a5; }
      #hitchDebugHud .hd-feed-line.is-mark { color: #fde68a; font-weight: 700; }
    `;
    document.head.appendChild(style);

    const el = document.createElement("div");
    el.id = "hitchDebugHud";
    el.hidden = true;
    el.innerHTML = `
      <div class="hd-head" data-hd-drag>
        <span class="hd-title">STATS FOR NERDS · F9</span>
        <div class="hd-head-btns">
          <button type="button" class="hd-btn hd-btn--mark" data-hd="mark" title="Mark hitch (Ctrl+Shift+M)">Mark</button>
          <button type="button" class="hd-btn" data-hd="copy" title="Copy snapshot">Copy</button>
          <button type="button" class="hd-btn" data-hd="clear" title="Clear log & graphs">Clear</button>
          <button type="button" class="hd-btn" data-hd="collapse" title="Collapse/Expand">–</button>
          <button type="button" class="hd-btn" data-hd="hide" title="Disable & hide (F9)">×</button>
        </div>
      </div>
      <div class="hd-body">
        <div class="hd-rows">
          <div class="hd-row"><span class="hd-k">Play Mode</span><span class="hd-v" data-hd-v="mode">Idle</span></div>
          <div class="hd-row"><span class="hd-k">Video / Res</span><span class="hd-v" data-hd-v="res">--</span></div>
          <div class="hd-row"><span class="hd-k">Dropped Frames</span><span class="hd-v" data-hd-v="drops">0 / 0</span></div>
          <div class="hd-row"><span class="hd-k">GPU HW Decode</span><span class="hd-v" data-hd-v="caps">--</span></div>
          <div class="hd-row"><span class="hd-k">Server / Link</span><span class="hd-v" data-hd-v="server">--</span></div>
          <div class="hd-row"><span class="hd-k">UI / Hitches</span><span class="hd-v" data-hd-v="ui">--</span></div>
        </div>
        <div class="hd-graphs">
          <div class="hd-gbox">
            <div class="hd-ghead"><span>Frame</span><span class="hd-gval" data-hd-v="gFrame">16ms</span></div>
            <canvas class="hd-gcanvas" data-hd-c="frame"></canvas>
          </div>
          <div class="hd-gbox">
            <div class="hd-ghead"><span>Buffer</span><span class="hd-gval" data-hd-v="gBuf">0.0s</span></div>
            <canvas class="hd-gcanvas" data-hd-c="buffer"></canvas>
          </div>
          <div class="hd-gbox">
            <div class="hd-ghead"><span>Net</span><span class="hd-gval" data-hd-v="gNet">0 Mbps</span></div>
            <canvas class="hd-gcanvas" data-hd-c="net"></canvas>
          </div>
        </div>
        <div class="hd-feed-wrap">
          <div class="hd-feed-head">
            <span>Recent Log (last 10)</span>
            <span data-hd-v="mem">--</span>
          </div>
          <div class="hd-feed" data-hd-v="feed"></div>
        </div>
      </div>
    `;
    document.body.appendChild(el);
    this.hudEl = el;

    for (const node of el.querySelectorAll("[data-hd-v]")) {
      this.hudEls[node.dataset.hdV] = node;
    }
    for (const c of el.querySelectorAll("[data-hd-c]")) {
      this.canvases[c.dataset.hdC] = c;
    }

    // Draggable header so user can move the overlay away from subtitles/controls
    const head = el.querySelector("[data-hd-drag]");
    if (head) {
      let dragging = false;
      let ox = 0;
      let oy = 0;
      head.addEventListener("pointerdown", (e) => {
        if (e.target.closest("button")) return;
        dragging = true;
        const r = el.getBoundingClientRect();
        ox = e.clientX - r.left;
        oy = e.clientY - r.top;
        el.style.right = "auto";
        el.style.bottom = "auto";
        el.style.left = `${r.left}px`;
        el.style.top = `${r.top}px`;
        head.setPointerCapture(e.pointerId);
      });
      head.addEventListener("pointermove", (e) => {
        if (!dragging) return;
        const x = Math.max(6, Math.min(window.innerWidth - el.offsetWidth - 6, e.clientX - ox));
        const y = Math.max(6, Math.min(window.innerHeight - el.offsetHeight - 6, e.clientY - oy));
        el.style.left = `${x}px`;
        el.style.top = `${y}px`;
      });
      head.addEventListener("pointerup", () => {
        dragging = false;
      });
    }

    el.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-hd]");
      if (!btn) return;
      const act = btn.dataset.hd;
      if (act === "mark") this.markUserHitch();
      else if (act === "copy") this.copyReport();
      else if (act === "clear") this.clearStats();
      else if (act === "collapse") {
        this.hudCollapsed = !this.hudCollapsed;
        el.classList.toggle("is-collapsed", this.hudCollapsed);
        btn.textContent = this.hudCollapsed ? "+" : "–";
      } else if (act === "hide") {
        this.setEnabled(false);
      }
    });
  }

  renderHud() {
    if (!this.hudEl || !this.enabled) return;
    const e = this.hudEls;
    const s = this.stats;
    const ctx = this.contextProvider ? this.contextProvider() : {};
    const v = ctx.videoEl || document.getElementById("videoEl");
    const pm = this.playbackMeta;

    // 1. Play Mode
    if (pm && v && v.currentSrc) {
      e.mode.textContent = pm.playModeLabel || pm.playMethod || (ctx.isHls ? "HLS" : "Direct Play");
      e.mode.className =
        "hd-v " +
        (pm.playMethod === "DirectPlay"
          ? "is-good"
          : pm.playMethod === "DirectStream"
            ? ""
            : "is-warn");
    } else {
      e.mode.textContent = "Idle";
      e.mode.className = "hd-v";
    }

    // 2. Video Resolution / Viewport / Decoded FPS
    if (v && v.videoWidth > 0) {
      const vw = v.videoWidth;
      const vh = v.videoHeight;
      const cw = Math.round(v.clientWidth || 0);
      const ch = Math.round(v.clientHeight || 0);
      const fpsStr = s.decodedFps > 1 ? ` @ ${s.decodedFps.toFixed(1)}fps` : "";
      e.res.textContent = `${vw}×${vh}${fpsStr} (view ${cw}×${ch})`;
    } else {
      e.res.textContent = "--";
    }

    // 3. Dropped Frames
    const tot = s.videoFramesTotal;
    const drp = s.videoDropsTotal;
    const pct = tot > 0 ? (drp / tot) * 100 : 0;
    e.drops.textContent = tot > 0 ? `${drp} / ${tot} (${pct.toFixed(2)}%)` : "0 / 0";
    e.drops.className = "hd-v" + (pct >= 2 ? " is-bad" : drp > 0 ? " is-warn" : " is-good");

    // 4. GPU HW Decode Caps
    e.caps.textContent = this.mediaCapsSummary;

    // 5. Server / Link / Last Frag
    const sp = pm?.serverId ? this.serverSpeeds.get(pm.serverId) : null;
    if (pm && sp && sp.ok && sp.mbps > 0) {
      const fragPart =
        this.lastFragStat && ctx.isHls
          ? ` · seg ${this.lastFragStat.dlMbps.toFixed(0)} Mbps (${Math.round(this.lastFragStat.ttfbMs)}ms)`
          : pm.srcMbps
            ? ` · file ${pm.srcMbps} Mbps`
            : "";
      e.server.textContent = `${pm.server || "Server"} · ${sp.mbps.toFixed(0)} Mbps (${sp.latencyMs}ms)${fragPart}`;
    } else if (pm) {
      e.server.textContent = `${pm.server || "Server"}${pm.srcMbps ? ` · ${pm.srcMbps} Mbps` : ""}`;
    } else if (this.serverSpeeds.size > 0) {
      e.server.textContent = Array.from(this.serverSpeeds.values())
        .map((x) => `${x.serverName || x.serverId} ${x.mbps > 0 ? Math.round(x.mbps) + "M" : x.latencyMs + "ms"}`)
        .join(" · ");
    } else {
      e.server.textContent = "--";
    }

    // 6. UI FPS / Hitches / Ambilight
    const ambiSpan = this.spanStats.get("ambilight:sample");
    const ambiStr = ambiSpan ? ` · ambi ${(ambiSpan.totalMs / Math.max(1, ambiSpan.count)).toFixed(1)}ms` : "";
    e.ui.textContent = `${s.fps} fps · max ${Math.round(s.worstFrameMs)}ms · hitches ${s.hitches50}/${s.hitches150}/${s.hitches400}${ambiStr}`;
    e.ui.className = "hd-v" + (s.hitches400 > 0 ? " is-bad" : s.hitches150 > 0 ? " is-warn" : "");

    // Graphs + readouts
    const lastFrame = this.frameTimeSeries[this.frameTimeSeries.length - 1] || 16.7;
    const lastBuf = this.bufferSeries[this.bufferSeries.length - 1] || 0;
    const lastNet = this.netSeries[this.netSeries.length - 1] || 0;
    e.gFrame.textContent = `${Math.round(lastFrame)}ms`;
    e.gBuf.textContent = `${lastBuf.toFixed(1)}s`;
    e.gNet.textContent = `${lastNet >= 10 ? Math.round(lastNet) : lastNet.toFixed(1)}M`;

    this.drawSparkline(this.canvases.frame, this.frameTimeSeries, {
      maxHint: 60,
      color: "#34d399",
      fill: "rgba(52, 211, 153, 0.14)",
      mode: "area",
      warnAt: HITCH_MILD_MS,
      badAt: HITCH_MED_MS,
    });
    this.drawSparkline(this.canvases.buffer, this.bufferSeries, {
      maxHint: 20,
      color: "#38bdf8",
      fill: "rgba(56, 189, 248, 0.16)",
      mode: "area",
    });
    this.drawSparkline(this.canvases.net, this.netSeries, {
      maxHint: 25,
      color: "#a78bfa",
      mode: "bars",
    });

    // Memory / IPC footer
    const heap = getHeapMb();
    e.mem.textContent = `${heap !== null ? Math.round(heap) + " MB" : ""} · IPC ${this.inflightIpc.size}`;

    // Recent 10 messages
    if (this.events.length === 0) {
      e.feed.innerHTML = `<div class="hd-feed-line">No events yet — press Mark (Ctrl+Shift+M) anytime.</div>`;
    } else {
      e.feed.innerHTML = this.events
        .slice(-MAX_LOG_MESSAGES)
        .reverse()
        .map((ev) => {
          const cls =
            ev.cat === "MARK"
              ? " is-mark"
              : ev.cat.includes("!") || ev.cat.includes("err") || ev.cat.includes("fatal") || ev.cat === "stall"
                ? " is-severe"
                : "";
          return `<div class="hd-feed-line${cls}">${escHtml(`${ev.ts} [${ev.cat}] ${ev.msg}`)}</div>`;
        })
        .join("");
    }
  }
}

export const hitchDebug = new HitchDiagnostics();
window.__finseerrHitchDebug = hitchDebug;
