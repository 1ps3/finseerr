import { STUDIO_THEMES, initStudioThemes, applyStudioTheme, getVisibleThemes } from "./studio-theme.js";
import { initCustomSelects } from "./desktop-kit/select.js";
import { initCustomColorPickers } from "./desktop-kit/color-picker.js";
import { initHumanScroll, refreshHumanScroll, attachHumanScroll, attachCardTilt } from "./human-kit/human-scroll.js";
import {
  initRangeScrollWheel,
  initStudioMicroInteractions,
  syncSliderFill,
  syncAllSlidingPills,
  runButtonAction,
  wireUpdateCheckButton,
  showToast,
} from "./desktop-kit/app-helpers.js";
import { checkForGithubUpdate, triggerAppUpdate } from "./desktop-kit/updater.js";
import { hitchDebug } from "./hitch-debug.js";

const APP_VERSION = "0.5.0";

function getHumanThemes() {
  const visible = getVisibleThemes();
  const alabaster = { id: "alabaster", name: "Alabaster Craft", tag: "CREAM" };
  const idx = visible.findIndex((t) => t.id === "daylight");
  if (idx >= 0) {
    return [...visible.slice(0, idx + 1), alabaster, ...visible.slice(idx + 1)];
  }
  return [visible[0] || STUDIO_THEMES[0], alabaster, ...visible.slice(1)];
}

function applyAppTheme(themeId) {
  const normalized = !themeId || themeId === "stealth" ? "obsidian" : themeId;
  if (normalized === "alabaster") {
    document.documentElement.dataset.theme = "alabaster";
    document.documentElement.dataset.lightUi = "true";
    return "alabaster";
  }
  return applyStudioTheme(normalized);
}

// ============================================================================
// Tauri IPC Bridge
// ============================================================================
const tauriCore = window.__TAURI__?.core;
const tauriEvent = window.__TAURI__?.event;

async function invoke(cmd, args = {}) {
  if (!tauriCore?.invoke) {
    throw new Error("Tauri runtime not available");
  }
  const ipcId = hitchDebug.trackIpcStart(cmd);
  try {
    const res = await tauriCore.invoke(cmd, args);
    hitchDebug.trackIpcEnd(ipcId, cmd, true);
    return res;
  } catch (err) {
    hitchDebug.trackIpcEnd(ipcId, cmd, false, String(err));
    throw err;
  }
}

// ============================================================================
// Constants & App State
// ============================================================================
const LIB_PAGE_SIZE = 24;
const REQ_PAGE_SIZE = 15;

const QUALITY_TIERS = [
  { id: "auto", label: "Auto (Direct / Max Bitrate)", badge: "Auto", bps: null, forceTranscode: false },
  { id: "20m", label: "1080p High (20 Mbps)", badge: "1080p", bps: 20_000_000, forceTranscode: true },
  { id: "10m", label: "1080p (10 Mbps)", badge: "1080p", bps: 10_000_000, forceTranscode: true },
  { id: "4m", label: "720p (4 Mbps)", badge: "720p", bps: 4_000_000, forceTranscode: true },
  { id: "1.5m", label: "480p (1.5 Mbps)", badge: "480p", bps: 1_500_000, forceTranscode: true },
];

const PLAYBACK_SPEEDS = [0.75, 1, 1.25, 1.5, 2];

const FINDER_GENRE_TAGS = [
  "Action",
  "Adventure",
  "Animation",
  "Anime",
  "Biopic",
  "Comedy",
  "Crime",
  "Cult Classic",
  "Cyberpunk",
  "Dark Comedy",
  "Documentary",
  "Drama",
  "Dystopian",
  "Family",
  "Fantasy",
  "Feel-Good",
  "Heist",
  "History",
  "Horror",
  "Martial Arts",
  "Mind-Bending",
  "Music",
  "Mystery",
  "Neo-Noir",
  "Psychological",
  "Romance",
  "Sci-Fi",
  "Space Opera",
  "Sports",
  "Superhero",
  "Supernatural",
  "Survival",
  "Thriller",
  "War",
  "Western",
];

const LIBRARY_GENRE_TAGS = [
  "Action",
  "Adventure",
  "Animation",
  "Comedy",
  "Crime",
  "Documentary",
  "Drama",
  "Family",
  "Fantasy",
  "History",
  "Horror",
  "Music",
  "Mystery",
  "Romance",
  "Sci-Fi",
  "Thriller",
  "War",
  "Western",
];

const DEFAULT_MOOD_PRESETS = [
  { id: "surprise", label: "Surprise Me", icon: "sparkle", match: [], must: [], exclude: [], eras: [], acclaimed: false, scope: "all" },
  { id: "scifi", label: "Late Night Sci-Fi", icon: "planet", match: ["Sci-Fi", "Cyberpunk", "Space Opera"], must: [], exclude: [], eras: [], acclaimed: false, scope: "all" },
  { id: "cozy", label: "Cozy Rainy Day", icon: "coffee", match: ["Feel-Good", "Comedy", "Animation", "Family"], must: [], exclude: ["Horror"], eras: [], acclaimed: false, scope: "all" },
  { id: "thrill", label: "Edge of Your Seat", icon: "fire", match: ["Thriller", "Heist", "Neo-Noir", "Crime"], must: [], exclude: [], eras: [], acclaimed: false, scope: "all" },
  { id: "mind", label: "Mind-Benders", icon: "brain", match: ["Mind-Bending", "Psychological", "Mystery"], must: [], exclude: [], eras: [], acclaimed: true, scope: "all" },
  { id: "spooky", label: "After Midnight", icon: "ghost", match: ["Horror", "Supernatural", "Survival"], must: [], exclude: [], eras: [], acclaimed: false, scope: "all" },
  { id: "custom", label: "Custom", icon: "sliders", isCustom: true, match: [], must: [], exclude: [], eras: [], acclaimed: false, scope: "all" },
];

const MOOD_STORAGE_KEY = "finseerr_mood_presets_v1";

function loadMoodPresets() {
  try {
    const raw = localStorage.getItem(MOOD_STORAGE_KEY);
    if (!raw) return DEFAULT_MOOD_PRESETS.map((p) => ({ ...p, match: [...p.match], must: [...p.must], exclude: [...p.exclude], eras: [...p.eras] }));
    const saved = JSON.parse(raw);
    return DEFAULT_MOOD_PRESETS.map((def) => {
      const ov = saved?.[def.id];
      if (!ov) return { ...def, match: [...def.match], must: [...def.must], exclude: [...def.exclude], eras: [...def.eras] };
      return {
        ...def,
        match: Array.isArray(ov.match) ? ov.match : [...def.match],
        must: Array.isArray(ov.must) ? ov.must : [...def.must],
        exclude: Array.isArray(ov.exclude) ? ov.exclude : [...def.exclude],
        eras: Array.isArray(ov.eras) ? ov.eras : [...def.eras],
        acclaimed: typeof ov.acclaimed === "boolean" ? ov.acclaimed : def.acclaimed,
        scope: ov.scope || def.scope,
      };
    });
  } catch (_) {
    return DEFAULT_MOOD_PRESETS.map((p) => ({ ...p, match: [...p.match], must: [...p.must], exclude: [...p.exclude], eras: [...p.eras] }));
  }
}

function saveMoodPresets() {
  try {
    const map = {};
    for (const p of state.finder.moodPresets) {
      map[p.id] = {
        match: p.match,
        must: p.must,
        exclude: p.exclude,
        eras: p.eras,
        acclaimed: p.acclaimed,
        scope: p.scope,
      };
    }
    localStorage.setItem(MOOD_STORAGE_KEY, JSON.stringify(map));
  } catch (_) {}
}

const FINDER_VIBE_TAGS = [
  "80s Retro",
  "90s Classic",
  "2000s",
  "2010s",
  "Modern (2020+)",
  "Acclaimed (7.5+)",
];

const state = {
  config: null,
  activeView: "home",
  lastListView: "home",
  detailHistory: [],
  windowMode: "full",
  alwaysOnTop: false,
  compactLockAspect: true,
  jellyfinConnected: false,
  seerrConnected: false,

  // Paginated Library state
  libraryFilter: "all",
  libraryGenres: [],
  librarySort: "recent",
  libraryUnwatched: false,
  libraryQuery: "",
  library: [],
  libraryTotal: 0,
  libraryHasMore: false,
  libraryLoadingMore: false,
  libraryGen: 0,
  librarySearchResults: null,

  // Paginated Discover state
  discoverCategory: "trending",
  discoverGenres: [],
  discoverEras: [],
  discoverMinRating: 0,
  discoverItems: [],
  discoverPage: 1,
  discoverHasMore: false,
  discoverLoadingMore: false,
  discoverGen: 0,
  discoverLoadedOnce: false,
  isDiscoverSearch: false,

  // Paginated Requests state
  requestsFilter: "all",
  requestItems: [],
  requestsTotal: 0,
  requestsHasMore: false,
  requestsLoadingMore: false,
  requestsGen: 0,
  requestsLoadedOnce: false,

  continueWatching: [],
  tmdbMap: {},
  tmdbSources: {},
  serverStatuses: [],
  libraryServerFilter: "all",
  settingsServers: [],
  selectedSettingsServerId: null,
  settingsSeerrServers: [],
  selectedSettingsSeerrId: null,
  selectedItem: null,
  detailToken: 0,

  // Player state
  nowPlaying: null,
  hls: null,
  qualityId: "auto",
  playbackSpeed: 1,
  selectedAudioIndex: null,
  selectedSubtitleIndex: -1,
  burnedSubtitleIndex: null,
  vttCues: [],
  subtitleFetchGen: 0,
  streamReloadGen: 0,
  lastRememberedSubtitleIndex: null,
  lastProgressSentAt: 0,
  isScrubbing: false,
  isPipActive: false,
  controlsHideTimer: null,
  lastVolumeBeforeMute: 1,

  // Cinema Pre-Show, Time Machine & Native 1080p Trailer state
  companionAudioActive: false,
  singleTrailerActive: false,
  timeMachineActive: false,
  bumperActive: false,
  currentTriviaFacts: [],
  sessionStartedAt: null,
  stubMintedForItemId: null,
  preshow: {
    active: false,
    token: 0,
    playGen: 0,
    featureItemId: null,
    featureServerId: null,
    featureTitle: "",
    featureMeta: null,
    forceFromStart: false,
    savedFeatureItem: null,
    queue: [],
    index: 0,
    playedCount: 0,
    failedKeys: new Set(),
  },

  // Double Feature Late Show queue state
  doubleFeature: {
    queued: null,
    active: false,
    triggeredForItemId: null,
    countdownSec: 300,
    timerId: null,
  },

  // TV Skip Intro & Next Episode Up Next state
  upNext: {
    active: false,
    dismissedForItemId: null,
    countdownSec: 10,
    timerId: null,
  },

  // Ice Cream Break intermission state
  iceCream: {
    armed: false,
    triggered: false,
    active: false,
    startedBeforeTarget: false,
    targetSeconds: 0,
    sceneLabel: "",
    breakStartedAt: 0,
    timerId: null,
    savedVolume: 1,
  },

  // Steam-style "Find a Movie" Cinema Roulette, Showdown Bracket, Time Machine & Stubs state
  finder: {
    mode: "matcher", // "matcher" | "bracket" | "timemachine" | "stubs"
    tmYear: 1999,
    moodPresets: loadMoodPresets(),
    activeMood: "surprise",
    // Map<genreName, "match" | "must" | "exclude">
    genreStates: new Map(),
    // Strict always-enforced Era & Rating rules
    mustEras: new Set(),
    mustAcclaimed: false,
    scope: "all",
    seenKeys: [],
    deck: [],
    deckIndex: -1,
    rolling: false,
    rollGen: 0,
    trailerMuted: true,
    trailerPaused: false,
    trailerDwellTimer: null,
    trailerGen: 0,
    trailerCache: new Map(),
    currentMatch: null,
    bracket: null,
  },
};

// ============================================================================
// Utility Helpers
// ============================================================================
function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function fmtTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const total = Math.floor(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function fmtEndsAt(remainingSeconds) {
  if (!Number.isFinite(remainingSeconds) || remainingSeconds <= 5) return "";
  const end = new Date(Date.now() + remainingSeconds * 1000);
  return end.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

function extractYouTubeKey(url) {
  if (!url) return null;
  const m =
    url.match(/[?&]v=([a-zA-Z0-9_-]{11})/) ||
    url.match(/youtu\.be\/([a-zA-Z0-9_-]{11})/) ||
    url.match(/embed\/([a-zA-Z0-9_-]{11})/);
  return m ? m[1] : null;
}

function parseVttTimestamp(raw) {
  const parts = raw.trim().split(":");
  if (parts.length === 3) {
    return Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number(parts[2].replace(",", "."));
  }
  if (parts.length === 2) {
    return Number(parts[0]) * 60 + Number(parts[1].replace(",", "."));
  }
  return 0;
}

function parseWebVtt(vttText) {
  const cues = [];
  if (!vttText) return cues;
  const blocks = vttText.replace(/\r\n/g, "\n").split(/\n\n+/);
  for (const block of blocks) {
    const lines = block.trim().split("\n");
    const arrowIdx = lines.findIndex((l) => l.includes("-->"));
    if (arrowIdx === -1) continue;
    const [startRaw, endPart] = lines[arrowIdx].split("-->");
    const endRaw = (endPart || "").trim().split(/\s+/)[0];
    const start = parseVttTimestamp(startRaw);
    const end = parseVttTimestamp(endRaw);
    const text = lines
      .slice(arrowIdx + 1)
      .join("\n")
      .replace(/<[^>]+>/g, "")
      .trim();
    if (text && end > start) {
      cues.push({ start, end, text });
    }
  }
  cues.sort((a, b) => a.start - b.start);
  return cues;
}

function splitQualifiedId(rawId, explicitServerId = null) {
  const exp = explicitServerId && String(explicitServerId).trim() ? String(explicitServerId).trim() : null;
  if (!rawId || typeof rawId !== "string") return { serverId: exp, rawItemId: rawId || "" };
  const idx = rawId.indexOf("::");
  if (idx !== -1) {
    const prefix = rawId.slice(0, idx).trim();
    const rest = rawId.slice(idx + 2);
    return { serverId: exp || prefix || null, rawItemId: rest };
  }
  return { serverId: exp, rawItemId: rawId };
}

function getEnabledJellyfinServers(cfg = state.config) {
  const list = cfg?.servers?.jellyfinServers || [];
  return list.filter((s) => s && s.enabled !== false && s.url && s.token && s.userId);
}

function getServerDisplayName(srv) {
  if (!srv) return "Jellyfin Server";
  if (srv.name && srv.name.trim()) return srv.name.trim();
  if (srv.url && srv.url.trim()) {
    return srv.url.trim().replace(/^https?:\/\//i, "").replace(/\/+$/, "");
  }
  return "New Server";
}

function resolveJellyfinId(item) {
  if (!item) return null;
  if (item.source === "jellyfin" && item.id) {
    return item.serverId && !String(item.id).includes("::")
      ? `${item.serverId}::${item.id}`
      : item.id;
  }
  if (item.jellyfinMediaId) return item.jellyfinMediaId;
  if (item.tmdbId) {
    const key = `${item.mediaType || "movie"}:${item.tmdbId}`;
    if (state.tmdbMap[key]) return state.tmdbMap[key];
  }
  return null;
}

function resolveJellyfinSources(item) {
  if (!item) return [];
  const byServer = new Map();
  const addSrc = (src) => {
    if (!src || !src.serverId || !src.itemId) return;
    const prev = byServer.get(src.serverId);
    if (!prev || (src.playbackPositionTicks || 0) > (prev.playbackPositionTicks || 0)) {
      byServer.set(src.serverId, {
        serverId: src.serverId,
        serverName: src.serverName || src.serverId,
        itemId: src.itemId,
        playbackPositionTicks: src.playbackPositionTicks || 0,
        playedPercentage: src.playedPercentage || 0,
      });
    }
  };

  if (Array.isArray(item.sources)) {
    for (const s of item.sources) addSrc(s);
  }

  const mtype = item.mediaType === "tv" ? "tv" : "movie";
  if (item.tmdbId) {
    const tmdbList = state.tmdbSources?.[`${mtype}:${item.tmdbId}`];
    if (Array.isArray(tmdbList)) {
      for (const s of tmdbList) addSrc(s);
    }
  }

  const rawId = item.id || item.jellyfinMediaId;
  if (rawId) {
    const { serverId, rawItemId } = splitQualifiedId(rawId, item.serverId);
    const known = state.library.find(
      (x) => x.id === rawItemId || (item.tmdbId && x.tmdbId === item.tmdbId && x.mediaType === mtype)
    );
    if (known && Array.isArray(known.sources)) {
      for (const s of known.sources) addSrc(s);
    }
    if (byServer.size === 0 && serverId && rawItemId) {
      const srv = (state.config?.servers?.jellyfinServers || []).find((s) => s.id === serverId);
      addSrc({
        serverId,
        serverName: item.serverName || getServerDisplayName(srv),
        itemId: rawItemId,
        playbackPositionTicks: item.playbackPositionTicks || 0,
        playedPercentage: item.playedPercentage || 0,
      });
    }
  }

  return Array.from(byServer.values());
}

let activeServerPickerClose = null;

// ============================================================================
// GPU Hardware Decode Capability Prober & Server Speed Cache
// ============================================================================
let clientMediaCapsPromise = null;
let clientMediaCaps = {
  hevc: false,
  hevc10bit: false,
  av1: true,
  vp9: true,
  mkv: true,
  ac3: false,
  eac3: false,
};

async function probeCodecDecode(contentType, width = 1920, height = 1080, bitrate = 12_000_000) {
  const probeVideo = document.createElement("video");
  const canPlay = Boolean(probeVideo.canPlayType && probeVideo.canPlayType(contentType) !== "");
  const mseOk =
    typeof MediaSource !== "undefined" &&
    typeof MediaSource.isTypeSupported === "function" &&
    MediaSource.isTypeSupported(contentType);
  let mcSupported = false;
  let powerEfficient = false;
  let smooth = false;
  if (navigator.mediaCapabilities && typeof navigator.mediaCapabilities.decodingInfo === "function") {
    try {
      const res = await navigator.mediaCapabilities.decodingInfo({
        type: "file",
        video: {
          contentType,
          width,
          height,
          bitrate,
          framerate: 30,
        },
      });
      mcSupported = Boolean(res.supported);
      powerEfficient = Boolean(res.powerEfficient);
      smooth = Boolean(res.smooth);
    } catch (_) {}
  }
  return {
    supported: mcSupported || canPlay || mseOk,
    canPlay,
    mseOk,
    powerEfficient,
    smooth,
  };
}

function probeClientMediaCapabilities() {
  if (clientMediaCapsPromise) return clientMediaCapsPromise;
  clientMediaCapsPromise = (async () => {
    const v = document.createElement("video");
    const [h264, hevcMain, hevcAlt, hevc10, av1, vp9] = await Promise.all([
      probeCodecDecode('video/mp4; codecs="avc1.640028"'),
      probeCodecDecode('video/mp4; codecs="hvc1.1.6.L120.90"'),
      probeCodecDecode('video/mp4; codecs="hev1.1.6.L120.90"'),
      probeCodecDecode('video/mp4; codecs="hvc1.2.4.L150.B0"', 3840, 2160, 25_000_000),
      probeCodecDecode('video/mp4; codecs="av01.0.08M.08"'),
      probeCodecDecode('video/webm; codecs="vp09.00.41.08"'),
    ]);
    const mkvDirect =
      v.canPlayType('video/x-matroska; codecs="avc1.640028"') !== "" ||
      v.canPlayType('video/webm; codecs="vp9"') !== "";
    const ac3 = v.canPlayType('audio/mp4; codecs="ac-3"') !== "";
    const eac3 = v.canPlayType('audio/mp4; codecs="ec-3"') !== "";

    const hevcSupported = hevcMain.supported || hevcAlt.supported;
    const hevcHw = hevcMain.powerEfficient || hevcAlt.powerEfficient;
    clientMediaCaps = {
      hevc: hevcSupported,
      hevc10bit: hevc10.supported,
      av1: av1.supported,
      vp9: vp9.supported,
      mkv: mkvDirect,
      ac3,
      eac3,
    };
    const capsStr = [
      `H264${h264.powerEfficient ? "✓" : ""}`,
      hevcSupported ? `HEVC${hevc10.supported ? "10" : ""}${hevcHw ? "✓" : ""}` : "HEVC✗",
      av1.supported ? `AV1${av1.powerEfficient ? "✓" : ""}` : "AV1✗",
      vp9.supported ? `VP9${vp9.powerEfficient ? "✓" : ""}` : "VP9✗",
    ].join(" ");
    hitchDebug.setMediaCaps(capsStr);
    hitchDebug.logEvent(
      "media_caps",
      `GPU/WebView2: ${capsStr}`
    );
    return clientMediaCaps;
  })();
  return clientMediaCapsPromise;
}

const SERVER_SPEED_TTL_MS = 5 * 60 * 1000;
const serverSpeedCache = new Map();
const serverSpeedInflight = new Map();

function getCachedServerSpeed(serverId) {
  if (!serverId) return null;
  const entry = serverSpeedCache.get(serverId);
  if (!entry) return null;
  if (Date.now() - entry.testedAt > SERVER_SPEED_TTL_MS) return null;
  return entry;
}

async function measureServerSpeeds(serverIds, force = false) {
  const uniq = Array.from(new Set((serverIds || []).filter(Boolean)));
  if (uniq.length === 0) return new Map();

  const toFetch = [];
  const waitPromises = [];
  for (const sid of uniq) {
    if (!force && getCachedServerSpeed(sid)) continue;
    if (serverSpeedInflight.has(sid)) {
      waitPromises.push(serverSpeedInflight.get(sid));
    } else {
      toFetch.push(sid);
    }
  }

  if (toFetch.length > 0) {
    const p = invoke("jellyfin_speed_test_batch", { serverIds: toFetch })
      .then((results) => {
        const now = Date.now();
        if (Array.isArray(results)) {
          for (const r of results) {
            const entry = { ...r, testedAt: now };
            serverSpeedCache.set(r.serverId, entry);
            hitchDebug.setServerSpeed(r.serverId, entry);
          }
        }
      })
      .catch(() => {})
      .finally(() => {
        for (const sid of toFetch) serverSpeedInflight.delete(sid);
      });
    for (const sid of toFetch) serverSpeedInflight.set(sid, p);
    waitPromises.push(p);
  }

  if (waitPromises.length > 0) {
    await Promise.allSettled(waitPromises);
  }

  const out = new Map();
  for (const sid of uniq) {
    const entry = serverSpeedCache.get(sid);
    if (entry) out.set(sid, entry);
  }
  return out;
}

function getEffectiveMaxBitrateBps(serverId, tier) {
  if (tier && tier.bps) return tier.bps;
  const sp = getCachedServerSpeed(serverId);
  if (sp && sp.ok && sp.mbps > 0) {
    // LAN / fast fiber (>= 45 Mbps): allow unrestricted Direct Play up to 120 Mbps
    if (sp.mbps >= 45) return 120_000_000;
    // Constrained / remote link: apply 75% headroom rule so HLS never starves
    return Math.max(2_000_000, Math.min(40_000_000, Math.round(sp.mbps * 0.75 * 1_000_000)));
  }
  return null;
}

function formatSpeedPillText(sp, fileBitrateMbps = null) {
  if (!sp || !sp.ok) return { text: "Unreachable", cls: "is-slow" };
  if (sp.mbps <= 0) return { text: `${sp.latencyMs}ms`, cls: "" };
  const mbpsLabel = sp.mbps >= 100 ? `${Math.round(sp.mbps)} Mbps` : `${sp.mbps.toFixed(1)} Mbps`;
  if (fileBitrateMbps && fileBitrateMbps > 0) {
    if (sp.mbps >= fileBitrateMbps * 1.35) {
      return { text: `⚡ ${mbpsLabel} · ${sp.latencyMs}ms`, cls: "is-fast" };
    }
    if (sp.mbps >= fileBitrateMbps * 0.6) {
      return { text: `⚡ ${mbpsLabel} · ${sp.latencyMs}ms · Auto-cap`, cls: "is-tight" };
    }
    return { text: `⚡ ${mbpsLabel} · ${sp.latencyMs}ms · Tight`, cls: "is-slow" };
  }
  if (sp.mbps >= 25) return { text: `⚡ ${mbpsLabel} · ${sp.latencyMs}ms`, cls: "is-fast" };
  if (sp.mbps >= 8) return { text: `⚡ ${mbpsLabel} · ${sp.latencyMs}ms`, cls: "is-tight" };
  return { text: `⚡ ${mbpsLabel} · ${sp.latencyMs}ms`, cls: "is-slow" };
}

function promptChooseServer(title, sources) {
  return new Promise((resolve) => {
    const modal = document.getElementById("serverPickerModal");
    const titleEl = document.getElementById("serverPickerTitle");
    const subEl = document.getElementById("serverPickerSub");
    const listEl = document.getElementById("serverPickerList");
    const closeBtn = document.getElementById("btnCloseServerPicker");
    if (!modal || !listEl || !Array.isArray(sources) || sources.length === 0) {
      resolve(sources?.[0] || null);
      return;
    }

    // Cancel any existing open picker session cleanly so listeners/promises never leak
    if (activeServerPickerClose) {
      activeServerPickerClose();
    }

    titleEl.textContent = title ? `Play "${title}"` : "Choose Server";
    subEl.textContent = `Available on ${sources.length} Jellyfin servers — pick where to stream from`;
    listEl.innerHTML = "";

    let done = false;
    const finish = (choice) => {
      if (done) return;
      done = true;
      if (activeServerPickerClose === onCancel) {
        activeServerPickerClose = null;
      }
      modal.hidden = true;
      document.removeEventListener("keydown", onKey);
      modal.removeEventListener("click", onBackdrop);
      closeBtn?.removeEventListener("click", onCancel);
      resolve(choice);
    };
    const onCancel = () => finish(null);
    activeServerPickerClose = onCancel;
    const onBackdrop = (e) => {
      if (e.target === modal) finish(null);
    };
    const onKey = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        finish(null);
      }
    };

    for (const src of sources) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "fs-server-picker-option";
      const resumeSec = (src.playbackPositionTicks || 0) / 10_000_000;
      const pct = Math.round(src.playedPercentage || 0);
      const meta =
        resumeSec > 15
          ? `Resume at ${fmtTime(resumeSec)}${pct > 0 ? ` (${pct}%)` : ""}`
          : "Start from beginning";
      btn.innerHTML = `
        <div class="fs-server-picker-opt-main">
          <div class="fs-server-picker-opt-name">${esc(src.serverName || src.serverId)}</div>
          <div class="fs-server-picker-opt-meta">${esc(meta)}</div>
          <div class="fs-server-picker-meta-row">
            <div class="fs-server-picker-spec is-loading" data-spec-server="${esc(src.serverId)}">Checking stream quality…</div>
            <span class="fs-server-picker-speed" data-speed-server="${esc(src.serverId)}">Testing speed…</span>
          </div>
        </div>
        <span class="fs-server-picker-opt-action">Play ▶</span>
      `;
      btn.addEventListener("click", () => finish(src));
      listEl.appendChild(btn);
    }

    const specsBySrv = new Map();
    const refreshSpeedBadges = () => {
      if (done) return;
      listEl.querySelectorAll("[data-speed-server]").forEach((el) => {
        const sid = el.dataset.speedServer;
        const sp = serverSpeedCache.get(sid);
        if (!sp) return;
        const spec = specsBySrv.get(sid);
        const { text, cls } = formatSpeedPillText(sp, spec?.bitrateMbps ?? null);
        el.textContent = text;
        el.className = `fs-server-picker-speed${cls ? ` ${cls}` : ""}`;
      });
    };

    // Fetch resolution, HDR, bitrate & audio specs AND measure server throughput in parallel
    invoke("jellyfin_source_specs", {
      sources: sources.map((s) => ({ serverId: s.serverId, itemId: s.itemId })),
    })
      .then((specs) => {
        if (done || !Array.isArray(specs)) return;
        for (const sp of specs) specsBySrv.set(sp.serverId, sp);
        listEl.querySelectorAll("[data-spec-server]").forEach((el) => {
          const sp = specsBySrv.get(el.dataset.specServer);
          el.classList.remove("is-loading");
          if (sp && sp.summary) {
            el.textContent = sp.summary;
          } else {
            el.hidden = true;
          }
        });
        refreshSpeedBadges();
      })
      .catch(() => {
        if (done) return;
        listEl.querySelectorAll("[data-spec-server]").forEach((el) => {
          el.hidden = true;
        });
      });

    measureServerSpeeds(sources.map((s) => s.serverId)).then(() => {
      refreshSpeedBadges();
    });

    closeBtn?.addEventListener("click", onCancel);
    modal.addEventListener("click", onBackdrop);
    document.addEventListener("keydown", onKey);
    modal.hidden = false;
  });
}

function getConfiguredSeerrServers(cfg = state.config) {
  const list = cfg?.servers?.seerrServers || [];
  return list.filter((s) => s && s.url && (s.cookie || s.apiKey));
}

function promptChooseSeerrServer(title, is4k, servers) {
  return new Promise((resolve) => {
    const modal = document.getElementById("serverPickerModal");
    const titleEl = document.getElementById("serverPickerTitle");
    const subEl = document.getElementById("serverPickerSub");
    const listEl = document.getElementById("serverPickerList");
    const closeBtn = document.getElementById("btnCloseServerPicker");
    if (!modal || !listEl || !Array.isArray(servers) || servers.length === 0) {
      resolve(servers?.[0] || null);
      return;
    }

    if (activeServerPickerClose) {
      activeServerPickerClose();
    }

    const qLabel = is4k ? "4K" : "HD";
    titleEl.textContent = title ? `Request ${qLabel}: "${title}"` : `Request ${qLabel}`;
    subEl.textContent = `Choose which Seerr server to send this request to`;
    listEl.innerHTML = "";

    let done = false;
    const finish = (choice) => {
      if (done) return;
      done = true;
      if (activeServerPickerClose === onCancel) {
        activeServerPickerClose = null;
      }
      modal.hidden = true;
      document.removeEventListener("keydown", onKey);
      modal.removeEventListener("click", onBackdrop);
      closeBtn?.removeEventListener("click", onCancel);
      resolve(choice);
    };
    const onCancel = () => finish(null);
    activeServerPickerClose = onCancel;
    const onBackdrop = (e) => {
      if (e.target === modal) finish(null);
    };
    const onKey = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        finish(null);
      }
    };

    for (const srv of servers) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "fs-server-picker-option";
      const meta = srv.user
        ? `Signed in as ${srv.user} · ${srv.url.replace(/^https?:\/\//i, "")}`
        : srv.url.replace(/^https?:\/\//i, "");
      btn.innerHTML = `
        <div class="fs-server-picker-opt-main">
          <div class="fs-server-picker-opt-name">${esc(getServerDisplayName(srv))}</div>
          <div class="fs-server-picker-opt-meta">${esc(meta)}</div>
        </div>
        <span class="fs-server-picker-opt-action">Request ${qLabel}</span>
      `;
      btn.addEventListener("click", () => finish(srv));
      listEl.appendChild(btn);
    }

    closeBtn?.addEventListener("click", onCancel);
    modal.addEventListener("click", onBackdrop);
    document.addEventListener("keydown", onKey);
    modal.hidden = false;
  });
}

async function pickSeerrServerForRequest(title, is4k) {
  const configured = getConfiguredSeerrServers();
  if (configured.length >= 2) {
    const picked = await promptChooseSeerrServer(title, is4k, configured);
    if (!picked) return { cancelled: true };
    return { cancelled: false, serverId: picked.id, serverName: getServerDisplayName(picked) };
  }
  const single = configured[0] || null;
  return {
    cancelled: false,
    serverId: single?.id || null,
    serverName: single ? getServerDisplayName(single) : "Seerr",
  };
}

function statusLabel(mediaStatus, jfId) {
  if (jfId || mediaStatus === 5) return { text: "Available", cls: "ok", statusKey: "available", icon: "check", weight: "fill" };
  if (mediaStatus === 4) return { text: "Partial", cls: "warn", statusKey: "partial", icon: "circle-half", weight: "fill" };
  if (mediaStatus === 3) return { text: "Processing", cls: "purple", statusKey: "processing", icon: "arrow-down", weight: "fill" };
  if (mediaStatus === 2) return { text: "Pending", cls: "warn", statusKey: "processing", icon: "hourglass", weight: "fill" };
  return null;
}

function updateTopbarTelemetry() {
  const pill = document.getElementById("telemetryPill");
  const textEl = document.getElementById("telemetryText");
  const totalEnabled = state.serverStatuses.length;
  const onlineCount = state.serverStatuses.filter((s) => s.connected).length;
  const jfLabel =
    totalEnabled >= 2 ? `Jellyfin (${onlineCount}/${totalEnabled})` : "Jellyfin";

  let label = "Setup required";
  if (state.jellyfinConnected && state.seerrConnected) {
    label = `${jfLabel} + Seerr online`;
  } else if (state.jellyfinConnected) {
    label = `${jfLabel} online`;
  } else if (state.seerrConnected) {
    label = "Seerr online";
  }
  if (textEl) {
    textEl.textContent = label;
  } else if (pill) {
    pill.textContent = label;
  }
  if (pill) {
    const allJfOk = totalEnabled < 2 || onlineCount === totalEnabled;
    pill.classList.toggle("is-online", state.jellyfinConnected && state.seerrConnected && allJfOk);
    pill.classList.toggle(
      "is-partial",
      (state.jellyfinConnected || state.seerrConnected) &&
        !(state.jellyfinConnected && state.seerrConnected && allJfOk)
    );
  }
}

function syncPinButtons() {
  const btns = [document.getElementById("btnPin"), document.getElementById("btnCompactPin")];
  for (const b of btns) {
    if (!b) continue;
    b.classList.toggle("active", state.alwaysOnTop);
    b.setAttribute("aria-pressed", String(state.alwaysOnTop));
  }
}

// Resilient image attachment: retries once on transient proxy/network glitch before showing fallback
function attachResilientImage(imgEl, fallbackTitle, onLoadedCb) {
  if (!imgEl) return;
  let retried = false;
  imgEl.addEventListener("load", () => {
    if (onLoadedCb) onLoadedCb();
  });
  imgEl.addEventListener("error", () => {
    if (!retried && imgEl.src) {
      retried = true;
      const orig = imgEl.src;
      setTimeout(() => {
        if (!imgEl.isConnected) return;
        const sep = orig.includes("?") ? "&" : "?";
        imgEl.src = `${orig}${sep}_retry=1`;
      }, 550);
      return;
    }
    const fb = document.createElement("div");
    fb.className = "fs-poster-fallback";
    fb.textContent = fallbackTitle || "No Preview";
    imgEl.replaceWith(fb);
  });
  if (imgEl.complete && imgEl.naturalWidth > 0 && onLoadedCb) {
    onLoadedCb();
  }
}

// ============================================================================
// Reactive Poster Color Extraction, Card Radial Glow & 3D Mouse Tilt
// ============================================================================
const posterColorCache = new Map();
const posterColorInFlight = new Map();
const tmdbBackfillCache = new Map();
const tmdbBackfillInFlight = new Map();
const seerrDetailCache = new Map();

function setBoundedMap(map, key, value, maxSize) {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  if (map.size > maxSize) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
}

async function fetchSeerrMediaDetailCached(mediaType, tmdbId) {
  const key = `${mediaType}:${tmdbId}`;
  const hit = seerrDetailCache.get(key);
  if (hit && Date.now() - hit.ts < 300_000) {
    return hit.val;
  }
  const val = await invoke("seerr_media_detail", { mediaType, tmdbId });
  if (val) {
    setBoundedMap(seerrDetailCache, key, { ts: Date.now(), val }, 80);
  }
  return val;
}
const sampleCanvas = document.createElement("canvas");
sampleCanvas.width = 24;
sampleCanvas.height = 36;
const sampleCtx = sampleCanvas.getContext("2d", { willReadFrequently: true });

let sampleActiveCount = 0;
const sampleQueue = [];

function runNextPosterSample() {
  // Keep concurrency gentle (3) so color sampling never competes with visible poster downloads
  while (sampleActiveCount < 3 && sampleQueue.length > 0) {
    const job = sampleQueue.shift();
    sampleActiveCount++;
    job().finally(() => {
      sampleActiveCount--;
      runNextPosterSample();
    });
  }
}

function enqueuePosterSample(fn) {
  return new Promise((resolve) => {
    sampleQueue.push(async () => {
      try {
        resolve(await fn());
      } catch (_) {
        resolve(null);
      }
    });
    runNextPosterSample();
  });
}

function rgbToVibrantHex(r, g, b) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;

  let h = 0;
  if (d > 0.0001) {
    if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6;
    else if (max === gn) h = ((bn - rn) / d + 2) / 6;
    else h = ((rn - gn) / d + 4) / 6;
  }
  const lRaw = (max + min) / 2;
  const sRaw = d === 0 ? 0 : d / (1 - Math.abs(2 * lRaw - 1));

  const s = sRaw < 0.08 ? 0.16 : Math.min(0.92, Math.max(0.64, sRaw * 1.35));
  const l = Math.min(0.66, Math.max(0.56, lRaw));

  const hue2rgb = (p, q, t) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };

  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const ro = Math.round(hue2rgb(p, q, h + 1 / 3) * 255);
  const go = Math.round(hue2rgb(p, q, h) * 255);
  const bo = Math.round(hue2rgb(p, q, h - 1 / 3) * 255);
  return `#${[ro, go, bo].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

function computeVibrantColorFromImage(img) {
  if (!sampleCtx) return null;
  const t0 = performance.now();
  sampleCtx.clearRect(0, 0, 24, 36);
  sampleCtx.drawImage(img, 0, 0, 24, 36);
  const { data } = sampleCtx.getImageData(0, 0, 24, 36);
  hitchDebug.recordSpan("poster:sample", performance.now() - t0);

  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  let wSum = 0;
  let rFallback = 0;
  let gFallback = 0;
  let bFallback = 0;
  let countFallback = 0;

  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) continue;
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);

    rFallback += r;
    gFallback += g;
    bFallback += b;
    countFallback++;

    if (max < 36 || min > 228) continue;
    const sat = max === 0 ? 0 : (max - min) / max;
    const lum = (max + min) / 510;
    const lumWeight = 1 - Math.abs(lum - 0.52) * 1.15;
    const weight = Math.max(0.08, (0.2 + sat * 2.2) * Math.max(0.2, lumWeight));

    rSum += r * weight;
    gSum += g * weight;
    bSum += b * weight;
    wSum += weight;
  }

  if (wSum > 0.1) {
    return rgbToVibrantHex(rSum / wSum, gSum / wSum, bSum / wSum);
  }
  if (countFallback > 0) {
    return rgbToVibrantHex(
      rFallback / countFallback,
      gFallback / countFallback,
      bFallback / countFallback
    );
  }
  return null;
}

function loadImageElement(src, useCors) {
  return new Promise((resolve, reject) => {
    const im = new Image();
    if (useCors) im.crossOrigin = "anonymous";
    im.onload = () => resolve(im);
    im.onerror = () => reject(new Error("img load error"));
    im.src = src;
  });
}

function getPosterColor(posterUrl) {
  if (!posterUrl) return Promise.resolve(null);
  if (posterColorCache.has(posterUrl)) {
    return Promise.resolve(posterColorCache.get(posterUrl));
  }
  if (posterColorInFlight.has(posterUrl)) {
    return posterColorInFlight.get(posterUrl);
  }

  const p = enqueuePosterSample(async () => {
    const thumbUrl = posterUrl.includes("fillWidth=340")
      ? posterUrl.replace("fillWidth=340", "fillWidth=64")
      : posterUrl.includes("/t/p/w342/")
      ? posterUrl.replace("/t/p/w342/", "/t/p/w92/")
      : posterUrl;

    let color = null;
    try {
      const corsImg = await loadImageElement(thumbUrl, true);
      color = computeVibrantColorFromImage(corsImg);
    } catch (_) {
      try {
        const dataUrl = await invoke("fetch_poster_sample", { url: thumbUrl });
        const dataImg = await loadImageElement(dataUrl, false);
        color = computeVibrantColorFromImage(dataImg);
      } catch (_) {}
    }

    if (color) setBoundedMap(posterColorCache, posterUrl, color, 500);
    posterColorInFlight.delete(posterUrl);
    return color;
  });

  posterColorInFlight.set(posterUrl, p);
  return p;
}

function applyReactiveCardGlow(cardSection, color) {
  if (!cardSection || !color) return;
  cardSection.style.setProperty("--card-glow", color);
  cardSection.style.setProperty("--card-accent", color);
}

const posterGlowEntries = new WeakMap();
const cardGlowQueue = [];
let cardGlowActive = 0;

function drainCardGlowQueue() {
  while (cardGlowActive < 3 && cardGlowQueue.length > 0) {
    const { card, rec } = cardGlowQueue.shift();
    if (rec.done || !card.isConnected) {
      rec.inQueue = false;
      posterGlowObserver?.unobserve(card);
      continue;
    }
    if (!rec.visible && !rec.forced) {
      rec.inQueue = false;
      continue;
    }
    cardGlowActive++;
    getPosterColor(rec.url)
      .then((color) => {
        rec.done = true;
        rec.inQueue = false;
        posterGlowObserver?.unobserve(card);
        if (color && card.isConnected) {
          rec.apply(color);
        }
      })
      .finally(() => {
        cardGlowActive--;
        drainCardGlowQueue();
      });
  }
}

function enqueueCardPosterGlow(card, rec, forced = false) {
  if (!rec || rec.done || !rec.url) return;
  if (forced) rec.forced = true;
  if (posterColorCache.has(rec.url)) {
    rec.done = true;
    rec.inQueue = false;
    posterGlowObserver?.unobserve(card);
    rec.apply(posterColorCache.get(rec.url));
    return;
  }
  if (rec.inQueue) return;
  rec.inQueue = true;
  if (forced) {
    cardGlowQueue.unshift({ card, rec });
  } else {
    cardGlowQueue.push({ card, rec });
  }
  drainCardGlowQueue();
}

const posterGlowObserver =
  typeof IntersectionObserver !== "undefined"
    ? new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            const card = entry.target;
            const rec = posterGlowEntries.get(card);
            if (!rec || rec.done) {
              posterGlowObserver.unobserve(card);
              continue;
            }
            rec.visible = entry.isIntersecting;
            if (entry.isIntersecting) {
              enqueueCardPosterGlow(card, rec, false);
            }
          }
        },
        { root: null, rootMargin: "120px 0px", threshold: 0.01 }
      )
    : null;

function wireMovieCardInteractions(card, item, parentReactiveCard) {
  const applyPosterGlowColor = (color) => {
    if (!color) return;
    card.style.setProperty("--poster-glow", color);
    if (parentReactiveCard && !parentReactiveCard.dataset.restingGlow) {
      parentReactiveCard.dataset.restingGlow = color;
      applyReactiveCardGlow(parentReactiveCard, color);
    }
    if (card.matches(":hover") && parentReactiveCard) {
      applyReactiveCardGlow(parentReactiveCard, color);
    }
  };

  let glowRec = null;
  const observePosterGlow = (url) => {
    if (!url || glowRec) return;
    card.dataset.posterUrl = url;
    if (posterColorCache.has(url)) {
      glowRec = { url, visible: true, inQueue: false, done: true, forced: false, apply: applyPosterGlowColor };
      applyPosterGlowColor(posterColorCache.get(url));
      return;
    }
    glowRec = { url, visible: false, inQueue: false, done: false, forced: false, apply: applyPosterGlowColor };
    posterGlowEntries.set(card, glowRec);
    if (posterGlowObserver) {
      posterGlowObserver.observe(card);
    } else {
      enqueueCardPosterGlow(card, glowRec, true);
    }
    card.addEventListener("pointerenter", () => enqueueCardPosterGlow(card, glowRec, true), { passive: true });
  };

  const imgEl = card.querySelector("img");
  if (imgEl && item.posterUrl) {
    attachResilientImage(imgEl, item.title);
    observePosterGlow(item.posterUrl);
  } else if (!item.posterUrl && item.tmdbId && state.seerrConnected) {
    // Backfill missing Jellyfin poster (e.g. upcoming/placeholder series) from Seerr TMDB metadata!
    const cacheKey = `${item.mediaType || "movie"}:${item.tmdbId}`;
    const populateBackfill = (url) => {
      if (!url || !card.isConnected) return;
      item.posterUrl = url;
      const art = card.querySelector(".fs-poster-art") || card.querySelector(".fs-poster-box");
      const fb = art?.querySelector(".fs-poster-fallback");
      if (art && fb) {
        const newImg = document.createElement("img");
        newImg.src = url;
        newImg.alt = item.title || "";
        newImg.loading = "lazy";
        newImg.decoding = "async";
        fb.replaceWith(newImg);
        attachResilientImage(newImg, item.title);
        observePosterGlow(url);
      }
    };
    if (tmdbBackfillCache.has(cacheKey)) {
      populateBackfill(tmdbBackfillCache.get(cacheKey));
    } else {
      let pending = tmdbBackfillInFlight.get(cacheKey);
      if (!pending) {
        pending = fetchSeerrMediaDetailCached(item.mediaType || "movie", item.tmdbId)
          .then((d) => {
            const u = d?.posterUrl || "";
            setBoundedMap(tmdbBackfillCache, cacheKey, u, 300);
            return u;
          })
          .catch(() => "")
          .finally(() => tmdbBackfillInFlight.delete(cacheKey));
        tmdbBackfillInFlight.set(cacheKey, pending);
      }
      pending.then((u) => {
        if (u) populateBackfill(u);
      });
    }
  }

  // Human Interface Kit v3 weighted ±4.5° 3D card tilt + cursor-tracking specular glare
  attachCardTilt(card, 4.5);
}

// ============================================================================
// Navigation, Sidebar Sync, Detail History & Window Mode
// ============================================================================
function getScrollElForView(_view) {
  return document.getElementById("mainWorkspace");
}

function syncSidebarNavState() {
  // Contextual Settings sidebar highlight is managed by Settings category clicks
}

function selectView(view, { preserveHistory = false } = {}) {
  if (!view) return;
  if (state.activeView === view) return;

  if (!preserveHistory && view !== "detail") {
    state.detailHistory = [];
    if (view === "home" || view === "discover" || view === "finder" || view === "requests") {
      state.lastListView = view;
    }
  }

  if (state.activeView === "finder" && view !== "finder") {
    stopRouletteTrailer();
  }
  state.activeView = view;
  const shell = document.getElementById("appShell");
  if (shell) shell.dataset.activeView = view;

  const navHighlight = view === "detail" ? state.lastListView : view;
  document.querySelectorAll("#mainNav .ui-seg-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.view === navHighlight);
  });
  syncSidebarNavState();

  const workspace = document.getElementById("mainWorkspace");
  if (workspace && !preserveHistory && view !== "player") {
    workspace.scrollTop = 0;
  }

  let activePane = null;
  document.querySelectorAll("[data-pane]").forEach((pane) => {
    const show = pane.dataset.pane === view;
    pane.hidden = !show;
    if (show) activePane = pane;
  });

  requestAnimationFrame(() => {
    const topNav = document.getElementById("mainNav");
    if (topNav) syncAllSlidingPills(false, topNav);
    if (activePane) syncAllSlidingPills(true, activePane);
    refreshHumanScroll();
    if (view === "player") sampleAmbilightFrame(true);
  });

  const hasSeerrCfg = Boolean(
    state.config?.servers?.seerrUrl &&
      (state.config.servers.seerrApiKey || state.config.servers.seerrCookie)
  );
  if (view === "discover" && (state.seerrConnected || hasSeerrCfg) && !state.discoverLoadedOnce && state.discoverItems.length === 0) {
    loadDiscover(true);
  }
  if (view === "finder" && state.finder.mode === "matcher" && state.finder.deck.length === 0 && (state.seerrConnected || state.jellyfinConnected)) {
    spinRouletteDeck(true);
  }
  if (view === "requests" && (state.seerrConnected || hasSeerrCfg) && !state.requestsLoadedOnce && state.requestItems.length === 0) {
    loadRequests(true);
  }
}

function goBackFromDetail() {
  const prev = state.detailHistory.pop();
  if (!prev) {
    selectView(state.lastListView || "home");
    return;
  }
  if (prev.type === "item") {
    openMediaDetail(prev.item, { pushHistory: false });
  } else {
    selectView(prev.view, { preserveHistory: true });
    requestAnimationFrame(() => {
      const sc = getScrollElForView(prev.view);
      if (sc && typeof prev.scrollTop === "number") {
        sc.scrollTop = prev.scrollTop;
      }
    });
  }
}

function getActiveVideoAspectRatio() {
  const hasMedia = Boolean(state.nowPlaying || state.preshow.active || state.singleTrailerActive);
  if (!hasMedia) return null;
  const vw = videoEl.videoWidth;
  const vh = videoEl.videoHeight;
  if (vw > 0 && vh > 0) {
    const ratio = vw / vh;
    if (Number.isFinite(ratio) && ratio > 0.3 && ratio < 4.5) {
      return ratio;
    }
  }
  return null;
}

function syncCompactAspectLockUI() {
  const locked = Boolean(state.compactLockAspect);
  const btn = document.getElementById("btnCompactAspectLock");
  if (btn) {
    btn.classList.toggle("active", locked);
    btn.setAttribute("aria-pressed", String(locked));
    btn.title = locked
      ? "Aspect Ratio Locked to Video (Click to Unlock)"
      : "Lock Compact Window to Video Aspect Ratio";
  }
  const shell = document.getElementById("appShell");
  const activeRatio = getActiveVideoAspectRatio();
  shell?.classList.toggle(
    "is-aspect-locked",
    state.windowMode === "compact" && locked && activeRatio !== null
  );
}

async function syncCompactAspectLock({ snapNow = false } = {}) {
  syncCompactAspectLockUI();
  if (state.windowMode !== "compact") return;
  const ratio = state.compactLockAspect ? getActiveVideoAspectRatio() : null;
  try {
    await invoke("set_compact_aspect_lock", {
      aspect: ratio,
      snapNow: Boolean(snapNow && ratio !== null),
    });
  } catch (_) {}
}

async function toggleCompactAspectLock() {
  state.compactLockAspect = !state.compactLockAspect;
  if (state.config) {
    state.config.ui.compactLockAspect = state.compactLockAspect;
    invoke("update_ui_prefs", { prefs: state.config.ui }).catch(() => {});
  }
  await syncCompactAspectLock({ snapNow: state.compactLockAspect });
  if (state.compactLockAspect) {
    const r = getActiveVideoAspectRatio();
    showToast(
      r ? `Locked to video aspect ratio (${r.toFixed(2)}:1)` : "Aspect ratio lock armed",
      "ok"
    );
  } else {
    showToast("Unlocked freeform Compact resize", "ok");
  }
}

async function setWindowMode(nextMode) {
  const shell = document.getElementById("appShell");
  try {
    closePlayerPopovers();
    if (nextMode === "compact" && state.isPipActive) {
      await exitNativePip();
    }
    const applied = await invoke("set_window_mode", { mode: nextMode });
    state.windowMode = applied;
    document.documentElement.classList.toggle("is-compact-mode", applied === "compact");
    shell.classList.toggle("mode-full", applied === "full");
    shell.classList.toggle("mode-compact", applied === "compact");
    if (applied === "compact") {
      await syncCompactAspectLock({ snapNow: true });
      revealPlayerControls();
    } else if (applied === "full") {
      syncCompactAspectLockUI();
      const activePane = document.querySelector(`[data-pane="${state.activeView}"]`);
      if (activePane) requestAnimationFrame(() => syncAllSlidingPills(true, activePane));
    }
    ambilightLayoutKey = "";
    ambilightMaskKey = "";
    requestAnimationFrame(() => sampleAmbilightFrame(true));
  } catch (err) {
    showToast(`Mode switch failed: ${err}`, "danger");
  }
}

async function togglePin() {
  try {
    const next = !state.alwaysOnTop;
    const applied = await invoke("set_always_on_top", { pinned: next });
    state.alwaysOnTop = applied;
    syncPinButtons();
    showToast(applied ? "Pinned Always on Top" : "Unpinned Window", "ok");
  } catch (err) {
    showToast(`Pin failed: ${err}`, "danger");
  }
}

// ============================================================================
// Native 1080p Detail Trailer Playback (Zero YouTube IFrame!)
// ============================================================================
const trailerStreamCache = new Map();

function resolveTrailerStreamCached(youtubeKey, meta = {}) {
  if (!youtubeKey) return Promise.reject(new Error("Missing trailer key"));
  if (trailerStreamCache.has(youtubeKey)) {
    return trailerStreamCache.get(youtubeKey);
  }
  const p = invoke("resolve_cinema_trailer", {
    youtubeKey,
    fallbackKeys: Array.isArray(meta.fallbackKeys) ? meta.fallbackKeys : [],
    movieTitle: meta.movieTitle || null,
    movieYear: meta.movieYear ? String(meta.movieYear) : null,
  }).catch((err) => {
    trailerStreamCache.delete(youtubeKey);
    throw err;
  });
  setBoundedMap(trailerStreamCache, youtubeKey, p, 50);
  return p;
}

async function openTrailerModal(trailer, title, extra = {}) {
  const ytKey = trailer.key || extractYouTubeKey(trailer.url);
  const watchUrl = trailer.url || (ytKey ? `https://www.youtube.com/watch?v=${ytKey}` : "");
  if (!ytKey && !watchUrl) return;
  if (!ytKey) {
    invoke("open_external_url", { url: watchUrl }).catch((e) => showToast(String(e), "danger"));
    return;
  }

  stopCinemaPreShow();
  if (state.nowPlaying && !state.singleTrailerActive) {
    reportProgress("stop");
    await destroyHlsAndSession();
  }

  const gen = ++state.preshow.playGen;
  state.singleTrailerActive = true;
  playerStage.classList.add("is-single-trailer-mode");
  playerStage.classList.remove("is-preshow-mode");
  playerEmpty.hidden = true;

  const loadingEl = document.getElementById("preshowLoading");
  document.getElementById("preshowKicker").textContent = "OFFICIAL TRAILER · 1080P HD";
  document.getElementById("preshowLoadingTitle").textContent = title;
  document.getElementById("preshowLoadingDesc").textContent = "Loading 1080p HD trailer stream…";
  loadingEl.hidden = false;

  if (state.windowMode === "full") {
    selectView("player", { preserveHistory: true });
  }

  try {
    const stream = await resolveTrailerStreamCached(ytKey, {
      fallbackKeys: extra.fallbackKeys || [],
      movieTitle: title,
      movieYear: extra.year || null,
    });
    if (!state.singleTrailerActive || gen !== state.preshow.playGen) return;
    loadingEl.hidden = true;
    await mountNative1080pTrailerStream(stream, {
      title: trailer.name || `${title} — Trailer`,
      subtitle: `${title} · ${stream.qualityLabel || "1080p HD"}`,
      gen,
    });
  } catch (err) {
    if (gen !== state.preshow.playGen) return;
    loadingEl.hidden = true;
    state.singleTrailerActive = false;
    playerStage.classList.remove("is-single-trailer-mode");
    if (!state.nowPlaying) playerEmpty.hidden = false;
    showToast("Opening trailer in browser…", "warn");
    invoke("open_external_url", { url: watchUrl }).catch(() => {});
  }
}

// ============================================================================
// Seerr + Jellyfin Unified Media Detail View
// ============================================================================
async function openMediaDetail(rawItem, { pushHistory = true } = {}) {
  const key =
    rawItem.key ||
    (rawItem.source === "jellyfin"
      ? `jf:${rawItem.id}`
      : `tmdb:${rawItem.mediaType || "movie"}:${rawItem.tmdbId}`);
  const item = { ...rawItem, key };

  // Save current view & scroll position before navigating
  if (pushHistory) {
    if (state.activeView === "detail" && state.detailCurrentItem) {
      state.detailHistory.push({ type: "item", item: state.detailCurrentItem });
    } else {
      const sc = getScrollElForView(state.activeView);
      state.detailHistory.push({
        type: "view",
        view: state.activeView,
        scrollTop: sc ? sc.scrollTop : 0,
      });
    }
  }
  state.detailCurrentItem = item;

  // Keep right-hand Inspector dock synced simultaneously
  selectInspectorItem(item);
  selectView("detail", { preserveHistory: true });

  const workspace = document.getElementById("mainWorkspace");
  if (workspace) workspace.scrollTop = 0;

  const detailCard = document.getElementById("detailCard");
  const headerTitle = document.getElementById("detailHeaderTitle");
  const headerSubtag = document.getElementById("detailHeaderSubtag");
  const headerActions = document.getElementById("detailHeaderActions");
  const body = document.getElementById("detailBody");

  headerTitle.textContent = item.title || "Media Details";
  const initialJfId = resolveJellyfinId(item);
  const { serverId: initialServerId } = splitQualifiedId(initialJfId, item.serverId);
  headerSubtag.textContent = initialJfId ? "Available in library · Loading details…" : "Loading details…";
  headerActions.innerHTML = "";

  if (item.posterUrl) {
    getPosterColor(item.posterUrl).then((color) => {
      if (color && state.detailCurrentItem?.key === item.key) {
        applyReactiveCardGlow(detailCard, color);
      }
    });
  }

  // Render immediate skeleton with what we already have while full cast/trailers load
  body.innerHTML = `<div class="fs-empty-hint">Loading cast, trailers, and full synopsis…</div>`;

  const token = ++state.detailToken;
  const mediaType = item.mediaType === "tv" ? "tv" : "movie";

  const [jfRes, seerrRes, epsRes] = await Promise.allSettled([
    initialJfId
      ? invoke("jellyfin_item_detail", { itemId: initialJfId, serverId: initialServerId })
      : Promise.resolve(null),
    item.tmdbId && state.seerrConnected
      ? fetchSeerrMediaDetailCached(mediaType, item.tmdbId)
      : Promise.resolve(null),
    initialJfId && mediaType === "tv"
      ? invoke("jellyfin_episodes", { seriesId: initialJfId, serverId: initialServerId })
      : Promise.resolve(null),
  ]);

  if (token !== state.detailToken) return;

  let jfDetail = jfRes.status === "fulfilled" ? jfRes.value : null;
  let seerrDetail = seerrRes.status === "fulfilled" ? seerrRes.value : null;

  // If clicked from Jellyfin and item had tmdb_id inside jfDetail that wasn't on rawItem, fetch Seerr too
  const discoveredTmdb = item.tmdbId || jfDetail?.item?.tmdbId;
  if (!seerrDetail && discoveredTmdb && state.seerrConnected) {
    try {
      seerrDetail = await fetchSeerrMediaDetailCached(mediaType, discoveredTmdb);
    } catch (_) {}
  }
  if (token !== state.detailToken) return;

  let episodes = epsRes.status === "fulfilled" && Array.isArray(epsRes.value) ? epsRes.value : [];

  const finalJfId =
    initialJfId ||
    seerrDetail?.jellyfinMediaId ||
    (discoveredTmdb ? state.tmdbMap[`${mediaType}:${discoveredTmdb}`] : null);

  // If Jellyfin ID was discovered via Seerr (not initially known), fetch Jellyfin item detail + TV episodes now!
  if (!initialJfId && finalJfId) {
    const [extraJf, extraEps] = await Promise.allSettled([
      !jfDetail
        ? invoke("jellyfin_item_detail", { itemId: finalJfId, serverId: initialServerId })
        : Promise.resolve(jfDetail),
      mediaType === "tv" && episodes.length === 0
        ? invoke("jellyfin_episodes", { seriesId: finalJfId, serverId: initialServerId })
        : Promise.resolve(episodes),
    ]);
    if (token !== state.detailToken) return;
    if (extraJf.status === "fulfilled" && extraJf.value) jfDetail = extraJf.value;
    if (extraEps.status === "fulfilled" && Array.isArray(extraEps.value)) episodes = extraEps.value;
  }

  const detailSources = resolveJellyfinSources({
    id: finalJfId || item.id,
    serverId: jfDetail?.item?.serverId || item.serverId || initialServerId,
    serverName: jfDetail?.item?.serverName || item.serverName,
    sources: [
      ...(Array.isArray(item.sources) ? item.sources : []),
      ...(Array.isArray(jfDetail?.item?.sources) ? jfDetail.item.sources : []),
    ],
    mediaType,
    tmdbId: discoveredTmdb,
    playbackPositionTicks: jfDetail?.item?.playbackPositionTicks || item.playbackPositionTicks || 0,
    playedPercentage: jfDetail?.item?.playedPercentage || item.playedPercentage || 0,
  });
  let activeDetailSource =
    detailSources.find((s) => s.serverId === (jfDetail?.item?.serverId || initialServerId)) ||
    detailSources[0] ||
    null;

  const title = seerrDetail?.title || jfDetail?.item?.title || item.title || "Untitled";
  const year =
    seerrDetail?.year ||
    (jfDetail?.item?.year ? String(jfDetail.item.year) : item.year ? String(item.year) : "");
  const tagline = seerrDetail?.tagline || jfDetail?.tagline || "";
  const overview =
    seerrDetail?.overview || jfDetail?.item?.overview || item.overview || "No synopsis available.";
  const rating = seerrDetail?.rating ?? jfDetail?.item?.rating ?? item.rating;
  const runtimeMin = seerrDetail?.runtimeMinutes || jfDetail?.runtimeMinutes || null;
  const releaseStatus = seerrDetail?.releaseStatus || "";
  const officialRating = jfDetail?.officialRating || "";
  const posterUrl = item.posterUrl || jfDetail?.item?.posterUrl || seerrDetail?.posterUrl || null;
  const backdropUrl =
    seerrDetail?.backdropUrl || jfDetail?.item?.backdropUrl || item.backdropUrl || posterUrl;
  const genres =
    seerrDetail?.genres?.length > 0 ? seerrDetail.genres : jfDetail?.genres || [];
  const directors =
    seerrDetail?.directors?.length > 0 ? seerrDetail.directors : jfDetail?.directors || [];
  const studios =
    seerrDetail?.studios?.length > 0 ? seerrDetail.studios : jfDetail?.studios || [];
  const cast = seerrDetail?.cast?.length > 0 ? seerrDetail.cast : jfDetail?.cast || [];
  const recommendations = seerrDetail?.recommendations || [];
  const mediaStatus = seerrDetail?.mediaStatus || item.mediaStatus || (finalJfId ? 5 : 1);

  let trailers = seerrDetail?.trailers || [];
  if (trailers.length === 0 && jfDetail?.trailerUrl) {
    const yk = extractYouTubeKey(jfDetail.trailerUrl) || "";
    trailers = [{ name: `${title} — Trailer`, key: yk, url: jfDetail.trailerUrl, videoType: "Trailer" }];
  }

  const badge = statusLabel(mediaStatus, finalJfId);
  headerTitle.textContent = title;
  headerSubtag.textContent = finalJfId
    ? detailSources.length >= 2
      ? `Available on ${detailSources.length} Jellyfin servers`
      : detailSources[0]?.serverName
      ? `Available on ${detailSources[0].serverName}`
      : "Available in Jellyfin"
    : badge
    ? `Seerr · ${badge.text}`
    : "Not requested";

  if (posterUrl) {
    getPosterColor(posterUrl).then((color) => {
      if (color && state.detailCurrentItem?.key === item.key) {
        applyReactiveCardGlow(detailCard, color);
      }
    });
  }

  // Fact badges
  const facts = [];
  if (badge) facts.push(`<span class="fs-badge ${badge.cls}">${esc(badge.text)}</span>`);
  facts.push(`<span class="ui-pill">${mediaType === "tv" ? "Series" : "Movie"}</span>`);
  if (year) facts.push(`<span class="ui-pill">${esc(year)}</span>`);
  if (officialRating) facts.push(`<span class="ui-pill">${esc(officialRating)}</span>`);
  if (runtimeMin) {
    facts.push(`<span class="ui-pill">${runtimeMin} min</span>`);
    const resumeSec = (jfDetail?.item?.playbackPositionTicks || 0) / 10_000_000;
    const remSec = Math.max(0, runtimeMin * 60 - resumeSec);
    const endsStr = fmtEndsAt(remSec);
    if (endsStr) {
      facts.push(`<span class="ui-pill" data-role="detail-ends-pill" data-rem-sec="${Math.round(remSec)}">Ends at ${esc(endsStr)}</span>`);
    }
  }
  if (seerrDetail?.seasonCount) {
    facts.push(`<span class="ui-pill">${seerrDetail.seasonCount} Season${seerrDetail.seasonCount === 1 ? "" : "s"}</span>`);
  }
  if (typeof rating === "number" && rating > 0) {
    facts.push(`<span class="ui-pill">★ ${rating.toFixed(1)}</span>`);
  }
  if (releaseStatus) facts.push(`<span class="ui-pill">${esc(releaseStatus)}</span>`);

  const genresHtml =
    genres.length > 0
      ? `<div class="fs-detail-genres">${genres
          .map((g) => `<span class="fs-genre-chip">${esc(g)}</span>`)
          .join("")}</div>`
      : "";

  const creditsParts = [];
  if (directors.length > 0) {
    creditsParts.push(
      `<span>${mediaType === "tv" ? "Created by" : "Directed by"}: <strong>${esc(
        directors.join(", ")
      )}</strong></span>`
    );
  }
  if (studios.length > 0) {
    creditsParts.push(`<span>Studio: <strong>${esc(studios.join(", "))}</strong></span>`);
  }

  const posterHtml = posterUrl
    ? `<img src="${esc(posterUrl)}" alt="${esc(title)}" />`
    : `<div class="fs-poster-fallback">${esc(title)}</div>`;

  const canvasBackdrop = document.getElementById("detailCanvasBackdrop");
  if (canvasBackdrop) {
    if (backdropUrl) {
      canvasBackdrop.style.backgroundImage = `url("${backdropUrl.replace(/"/g, '\\"')}")`;
      canvasBackdrop.style.transform = "translate3d(0, 0, 0)";
      canvasBackdrop.hidden = false;
    } else {
      canvasBackdrop.style.backgroundImage = "";
      canvasBackdrop.hidden = true;
    }
  }

  body.innerHTML = `
    <div class="fs-detail-wrap">
      <div class="fs-detail-hero">
        <div class="fs-detail-hero-inner">
          <div class="fs-detail-poster">${posterHtml}</div>
          <div class="fs-detail-main">
            <h1 class="fs-detail-title">${esc(title)}</h1>
            ${tagline ? `<div class="fs-detail-tagline">“${esc(tagline)}”</div>` : ""}
            <div class="fs-detail-facts">${facts.join("")}</div>
            ${genresHtml}
            <div class="fs-detail-overview">${esc(overview)}</div>
            ${creditsParts.length > 0 ? `<div class="fs-detail-credits-line">${creditsParts.join("")}</div>` : ""}
            <div class="fs-detail-cta-row" data-role="detail-ctas"></div>
          </div>
        </div>
      </div>

      <div class="fs-detail-section" data-role="episodes-section" hidden>
        <div class="fs-detail-sec-head">
          <span class="fs-detail-sec-title">Episodes in Jellyfin</span>
          <div class="fs-season-tabs" data-role="season-tabs"></div>
        </div>
        <div class="fs-ep-list" data-role="episodes-list"></div>
      </div>

      <div class="fs-detail-section" data-role="cast-section" ${cast.length === 0 ? "hidden" : ""}>
        <div class="fs-detail-sec-head">
          <span class="fs-detail-sec-title">Cast</span>
          <span class="ui-subtag">${cast.length} ACTORS</span>
        </div>
        <div class="fs-cast-rail" data-role="cast-rail"></div>
      </div>

      <div class="fs-detail-section" data-role="recs-section" ${recommendations.length === 0 ? "hidden" : ""}>
        <div class="fs-detail-sec-head">
          <span class="fs-detail-sec-title">Recommended &amp; Similar</span>
          <span class="ui-subtag">SEERR DISCOVER</span>
        </div>
        <div class="fs-poster-grid" data-role="recs-grid"></div>
      </div>
    </div>
  `;

  attachResilientImage(body.querySelector(".fs-detail-poster img"), title);

  // Wire Action Buttons (Resume / Start from Beginning / Play Now / MPV / Request / Watch Trailer)
  const ctaContainer = body.querySelector('[data-role="detail-ctas"]');
  if (finalJfId) {
    const resumeSec = (jfDetail?.item?.playbackPositionTicks || item.playbackPositionTicks || 0) / 10_000_000;
    const totalSec = (runtimeMin || 0) * 60;
    const hasResume = resumeSec > 15 && (totalSec === 0 || resumeSec < totalSec - 30);

    const buildPlayHint = (extra = {}) => ({
      mediaType,
      title,
      year: year ? Number(year) : undefined,
      tmdbId: discoveredTmdb,
      posterUrl,
      rating,
      overview,
      runtimeMinutes: runtimeMin,
      resumeSeconds:
        activeDetailSource && activeDetailSource.playbackPositionTicks != null
          ? activeDetailSource.playbackPositionTicks / 10_000_000
          : resumeSec,
      sources: detailSources,
      serverId: activeDetailSource?.serverId || initialServerId || undefined,
      explicitServerId: Boolean(activeDetailSource && detailSources.length >= 2),
      ...extra,
    });

    const btnPlay = document.createElement("button");
    btnPlay.type = "button";
    btnPlay.className = "ui-btn is-accent";
    const syncDetailPlayButton = () => {
      const srcSec =
        activeDetailSource && activeDetailSource.playbackPositionTicks != null
          ? activeDetailSource.playbackPositionTicks / 10_000_000
          : resumeSec;
      const srcPct =
        activeDetailSource && activeDetailSource.playedPercentage != null
          ? activeDetailSource.playedPercentage
          : item.playedPercentage || 0;
      const srcHasResume = srcSec > 15 || (srcPct > 1 && srcPct < 96);
      btnPlay.textContent = srcHasResume && srcSec > 15 ? `▶ Resume (${fmtTime(srcSec)})` : "▶ Play Now";
      btnPlay.dataset.hasResume = srcHasResume ? "1" : "0";
    };
    syncDetailPlayButton();
    btnPlay.addEventListener("click", () =>
      playJellyfinItem(activeDetailSource?.itemId || finalJfId, buildPlayHint({
        forceFromStart: btnPlay.dataset.hasResume !== "1",
      }))
    );
    ctaContainer.appendChild(btnPlay);

    if (hasResume) {
      const btnFromStart = document.createElement("button");
      btnFromStart.type = "button";
      btnFromStart.className = "ui-btn";
      btnFromStart.textContent = "↺ Start from Beginning";
      btnFromStart.addEventListener("click", () =>
        playJellyfinItem(activeDetailSource?.itemId || finalJfId, buildPlayHint({
          forceFromStart: true,
        }))
      );
      ctaContainer.appendChild(btnFromStart);
    }

    const btnMpv = document.createElement("button");
    btnMpv.type = "button";
    btnMpv.className = "ui-btn";
    btnMpv.textContent = "Open in MPV";
    btnMpv.addEventListener("click", async () => {
      try {
        const targetId = activeDetailSource?.itemId || finalJfId;
        const targetServerId = activeDetailSource?.serverId || initialServerId || null;
        const info = await invoke("jellyfin_playback_info", {
          itemId: targetId,
          serverId: targetServerId,
        });
        await invoke("open_in_mpv", {
          streamUrl: info.directUrl,
          title: info.title,
          startSeconds: info.resumeSeconds || 0,
        });
        showToast(`Launched MPV: ${info.title}`, "ok");
      } catch (err) {
        showToast(String(err), "danger");
      }
    });
    ctaContainer.appendChild(btnMpv);

    // Rich Server Source Selector Dropdown (shows resolution, HDR, codec, bitrate & live server speed)
    // Works cleanly for 1 server (info bar) or 2–20+ servers (scrollable portaled dropdown).
    if (detailSources.length >= 1 && ctaContainer.parentElement) {
      const multi = detailSources.length >= 2;
      const wrap = document.createElement("div");
      wrap.className = "fs-detail-source-wrap";

      const trigger = document.createElement("button");
      trigger.type = "button";
      trigger.className = `fs-detail-source-trigger${multi ? " is-selectable" : " is-single"}`;
      if (multi) {
        trigger.setAttribute("aria-haspopup", "listbox");
        trigger.setAttribute("aria-expanded", "false");
      } else {
        trigger.title = "Active Jellyfin source & server speed";
      }

      const specsBySrv = new Map();
      let menuEl = null;
      let cleanupMenu = null;

      const renderTrigger = () => {
        const cur = activeDetailSource || detailSources[0];
        const sp = cur ? specsBySrv.get(cur.serverId) : null;
        const spd = cur ? serverSpeedCache.get(cur.serverId) : null;
        const specHtml = sp?.summary
          ? `<span class="fs-server-picker-spec">${esc(sp.summary)}</span>`
          : specsBySrv.size === 0
            ? `<span class="fs-server-picker-spec is-loading">Checking quality…</span>`
            : "";
        let speedHtml = `<span class="fs-server-picker-speed">Testing speed…</span>`;
        if (spd) {
          const { text, cls } = formatSpeedPillText(spd, sp?.bitrateMbps ?? null);
          speedHtml = `<span class="fs-server-picker-speed${cls ? ` ${cls}` : ""}">${esc(text)}</span>`;
        }
        const countHtml = multi
          ? `<span class="fs-detail-source-count">${detailSources.length} servers</span><svg class="fs-detail-source-chev" width="12" height="12" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true"><path d="M213.66,101.66l-80,80a8,8,0,0,1-11.32,0l-80-80A8,8,0,0,1,53.66,90.34L128,164.69l74.34-74.35a8,8,0,0,1,11.32,11.32Z"/></svg>`
          : "";
        trigger.innerHTML = `
          <span class="fs-detail-source-main">
            <span class="fs-detail-source-top">
              <span class="fs-detail-source-kicker">Server</span>
              <span class="fs-detail-source-name">${esc(cur?.serverName || cur?.serverId || "Jellyfin")}</span>
              ${speedHtml}
            </span>
            ${specHtml}
          </span>
          ${countHtml ? `<span class="fs-detail-source-right">${countHtml}</span>` : ""}
        `;
      };

      const renderMenuOptions = () => {
        if (!menuEl) return;
        const list = menuEl.querySelector(".fs-detail-source-list");
        if (!list) return;
        list.innerHTML = "";
        for (const src of detailSources) {
          const isSelected = activeDetailSource?.serverId === src.serverId;
          const sp = specsBySrv.get(src.serverId);
          const spd = serverSpeedCache.get(src.serverId);
          const sec = (src.playbackPositionTicks || 0) / 10_000_000;
          const resumeTag = sec > 15 ? `<span class="fs-detail-source-resume">Resume ${fmtTime(sec)}</span>` : "";
          const specText = sp?.summary
            ? `<span class="fs-server-picker-spec">${esc(sp.summary)}</span>`
            : specsBySrv.size === 0
              ? `<span class="fs-server-picker-spec is-loading">Checking stream quality…</span>`
              : `<span class="fs-server-picker-spec is-loading">Stream info unavailable</span>`;
          let speedPill = `<span class="fs-server-picker-speed">Testing speed…</span>`;
          if (spd) {
            const { text, cls } = formatSpeedPillText(spd, sp?.bitrateMbps ?? null);
            speedPill = `<span class="fs-server-picker-speed${cls ? ` ${cls}` : ""}">${esc(text)}</span>`;
          }
          const opt = document.createElement("button");
          opt.type = "button";
          opt.role = "option";
          opt.setAttribute("aria-selected", isSelected ? "true" : "false");
          opt.className = `fs-detail-source-opt${isSelected ? " is-selected" : ""}`;
          opt.innerHTML = `
            <div class="fs-detail-source-opt-body">
              <div class="fs-detail-source-opt-top">
                <span class="fs-detail-source-opt-name">${esc(src.serverName || src.serverId)}</span>
                ${resumeTag}
                ${speedPill}
              </div>
              <div class="fs-detail-source-opt-sub">${specText}</div>
            </div>
            <span class="fs-detail-source-opt-check">${isSelected ? "✓" : ""}</span>
          `;
          opt.addEventListener("click", async () => {
            const changed = activeDetailSource?.serverId !== src.serverId;
            activeDetailSource = src;
            closeMenu();
            renderTrigger();
            syncDetailPlayButton();
            if (changed && mediaType === "tv") {
              try {
                const newEps = await invoke("jellyfin_episodes", {
                  seriesId: src.itemId,
                  serverId: src.serverId,
                });
                if (token !== state.detailToken || activeDetailSource !== src) return;
                renderDetailEpisodes(newEps || []);
                showToast(`Switched episodes to ${src.serverName}`, "ok");
              } catch (err) {
                if (token !== state.detailToken || activeDetailSource !== src) return;
                showToast(String(err), "danger");
              }
            }
          });
          list.appendChild(opt);
        }
      };

      const closeMenu = () => {
        if (cleanupMenu) {
          cleanupMenu();
          cleanupMenu = null;
        }
        if (menuEl) {
          menuEl.remove();
          menuEl = null;
        }
        trigger.classList.remove("is-open");
        if (multi) trigger.setAttribute("aria-expanded", "false");
      };

      const openMenu = () => {
        if (!multi) return;
        if (menuEl) {
          closeMenu();
          return;
        }
        const rect = trigger.getBoundingClientRect();
        menuEl = document.createElement("div");
        menuEl.className = "fs-detail-source-menu";
        menuEl.setAttribute("role", "listbox");
        menuEl.innerHTML = `<div class="fs-detail-source-list hi-scroll"></div>`;
        document.body.appendChild(menuEl);
        renderMenuOptions();
        attachHumanScroll(menuEl.querySelector(".fs-detail-source-list"));

        const desiredW = Math.max(rect.width, 360);
        const maxW = Math.min(desiredW, window.innerWidth - 24);
        const left = Math.max(12, Math.min(rect.left, window.innerWidth - maxW - 12));
        menuEl.style.width = `${maxW}px`;
        menuEl.style.left = `${left}px`;

        const spaceBelow = window.innerHeight - rect.bottom - 12;
        const spaceAbove = rect.top - 12;
        const menuH = Math.min(menuEl.offsetHeight || 240, 290);
        if (spaceBelow >= Math.min(menuH, 180) || spaceBelow >= spaceAbove) {
          menuEl.style.top = `${rect.bottom + 6}px`;
          menuEl.style.bottom = "auto";
        } else {
          menuEl.style.top = "auto";
          menuEl.style.bottom = `${window.innerHeight - rect.top + 6}px`;
        }

        trigger.classList.add("is-open");
        trigger.setAttribute("aria-expanded", "true");

        const onOutside = (e) => {
          if (!menuEl || menuEl.contains(e.target) || trigger.contains(e.target)) return;
          closeMenu();
        };
        const onKey = (e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            closeMenu();
          }
        };
        const onScrollOrResize = (e) => {
          if (menuEl && e.target && menuEl.contains(e.target)) return;
          closeMenu();
        };
        document.addEventListener("pointerdown", onOutside, true);
        document.addEventListener("keydown", onKey, true);
        window.addEventListener("resize", onScrollOrResize);
        document.getElementById("mainWorkspace")?.addEventListener("scroll", onScrollOrResize, { passive: true });
        cleanupMenu = () => {
          document.removeEventListener("pointerdown", onOutside, true);
          document.removeEventListener("keydown", onKey, true);
          window.removeEventListener("resize", onScrollOrResize);
          document.getElementById("mainWorkspace")?.removeEventListener("scroll", onScrollOrResize);
        };
      };

      if (multi) {
        trigger.addEventListener("click", (e) => {
          e.stopPropagation();
          openMenu();
        });
      }

      renderTrigger();
      wrap.appendChild(trigger);
      ctaContainer.insertAdjacentElement("afterend", wrap);

      // Fetch stream specs (resolution, HDR, codec, bitrate, audio) + server speeds in parallel
      invoke("jellyfin_source_specs", {
        sources: detailSources.map((s) => ({ serverId: s.serverId, itemId: s.itemId })),
      })
        .then((specs) => {
          if (token !== state.detailToken || !Array.isArray(specs)) return;
          for (const sp of specs) specsBySrv.set(sp.serverId, sp);
          renderTrigger();
          renderMenuOptions();
        })
        .catch(() => {
          if (token !== state.detailToken) return;
          specsBySrv.set("__done__", {});
          renderTrigger();
          renderMenuOptions();
        });

      measureServerSpeeds(detailSources.map((s) => s.serverId)).then(() => {
        if (token !== state.detailToken) return;
        renderTrigger();
        renderMenuOptions();
      });
    }
  } else if (discoveredTmdb && state.seerrConnected) {
    const canRequest = !mediaStatus || mediaStatus === 1;
    const btnReq = document.createElement("button");
    btnReq.type = "button";
    btnReq.className = `ui-btn ${canRequest ? "is-accent" : ""}`;
    btnReq.textContent = canRequest ? "Request HD" : badge?.text || "Requested";
    btnReq.disabled = !canRequest;
    if (canRequest) {
      let reqBusy = false;
      btnReq.addEventListener("click", async () => {
        if (reqBusy) return;
        reqBusy = true;
        try {
          const target = await pickSeerrServerForRequest(title, false);
          if (target.cancelled) return;
          await runButtonAction(
            btnReq,
            async () => {
              await invoke("seerr_request_media", {
                mediaType,
                tmdbId: discoveredTmdb,
                is4k: false,
                serverId: target.serverId,
              });
              seerrDetailCache.delete(`${mediaType}:${discoveredTmdb}`);
              showToast(`Requested "${title}" on ${target.serverName}`, "ok");
              loadRequests(true);
            },
            { pendingLabel: "REQUESTING…", okLabel: "REQUESTED ✓" }
          );
        } finally {
          reqBusy = false;
        }
      });
    }
    ctaContainer.appendChild(btnReq);

    if (canRequest) {
      const btn4k = document.createElement("button");
      btn4k.type = "button";
      btn4k.className = "ui-btn";
      btn4k.textContent = "Request 4K";
      let req4kBusy = false;
      btn4k.addEventListener("click", async () => {
        if (req4kBusy) return;
        req4kBusy = true;
        try {
          const target = await pickSeerrServerForRequest(title, true);
          if (target.cancelled) return;
          await runButtonAction(
            btn4k,
            async () => {
              await invoke("seerr_request_media", {
                mediaType,
                tmdbId: discoveredTmdb,
                is4k: true,
                serverId: target.serverId,
              });
              seerrDetailCache.delete(`${mediaType}:${discoveredTmdb}`);
              showToast(`Requested 4K "${title}" on ${target.serverName}`, "ok");
              loadRequests(true);
            },
            { pendingLabel: "REQUESTING…", okLabel: "REQUESTED ✓" }
          );
        } finally {
          req4kBusy = false;
        }
      });
      ctaContainer.appendChild(btn4k);
    }
  }

  if (trailers.length > 0) {
    const primaryTrailer = trailers[0];
    const fallbackKeys = trailers
      .slice(1, 4)
      .map((t) => t.key || extractYouTubeKey(t.url))
      .filter(Boolean);
    const btnTrailer = document.createElement("button");
    btnTrailer.type = "button";
    btnTrailer.className = "ui-btn";
    btnTrailer.textContent = "Watch Trailer";
    btnTrailer.addEventListener("click", () =>
      openTrailerModal(primaryTrailer, title, { fallbackKeys, year })
    );
    ctaContainer.appendChild(btnTrailer);
  }

  // Watchlist toggle button on Detail page too!
  const wlKey = discoveredTmdb ? `tmdb:${mediaType}:${discoveredTmdb}` : `jf:${finalJfId || item.id}`;
  const btnWl = document.createElement("button");
  btnWl.type = "button";
  const syncWlBtn = () => {
    const saved = isInWatchlist(wlKey);
    btnWl.className = `ui-btn${saved ? " active" : ""}`;
    btnWl.textContent = saved ? "✓ In Watchlist" : "+ Watchlist";
  };
  syncWlBtn();
  btnWl.addEventListener("click", () => {
    toggleWatchlistEntry({
      key: wlKey,
      tmdbId: discoveredTmdb || null,
      jellyfinMediaId: finalJfId || null,
      mediaType,
      title,
      year: year || null,
      rating: rating ?? null,
      overview,
      posterUrl,
      mediaStatus,
    });
    syncWlBtn();
  });
  ctaContainer.appendChild(btnWl);

  // Queue Double Feature & Mint Ticket Stub buttons for Movies in Jellyfin!
  if (finalJfId && mediaType === "movie") {
    const btnDf = document.createElement("button");
    btnDf.type = "button";
    const syncDfBtn = () => {
      const queued = state.doubleFeature.queued?.itemId === finalJfId;
      btnDf.className = `ui-btn${queued ? " active" : ""}`;
      btnDf.textContent = queued ? "✓ Queued Late Show" : "+ Double Feature";
    };
    syncDfBtn();
    btnDf.addEventListener("click", () => {
      if (state.doubleFeature.queued?.itemId === finalJfId) {
        clearDoubleFeatureQueue();
      } else {
        queueDoubleFeatureMovie({
          itemId: finalJfId,
          tmdbId: discoveredTmdb || null,
          title,
          year,
          rating,
          overview,
          posterUrl,
          runtimeMinutes: runtimeMin,
        });
      }
      syncDfBtn();
    });
    ctaContainer.appendChild(btnDf);

    const btnStub = document.createElement("button");
    btnStub.type = "button";
    btnStub.className = "ui-btn";
    btnStub.textContent = "🎟 Save Stub";
    btnStub.addEventListener("click", () => {
      mintTicketStub({
        jellyfinMediaId: finalJfId,
        tmdbId: discoveredTmdb || null,
        title,
        year,
        posterUrl,
        runtimeMinutes: runtimeMin,
        forceManual: true,
      });
    });
    ctaContainer.appendChild(btnStub);
  }

  // Render TV Seasons & Episodes picker if available in Jellyfin
  const renderDetailEpisodes = (epsArr) => {
    const epSec = body.querySelector('[data-role="episodes-section"]');
    const seasonTabs = body.querySelector('[data-role="season-tabs"]');
    const epList = body.querySelector('[data-role="episodes-list"]');
    if (!epSec || !seasonTabs || !epList) return;
    seasonTabs.innerHTML = "";
    epList.innerHTML = "";
    if (!epsArr || epsArr.length === 0) {
      epSec.hidden = true;
      return;
    }
    epSec.hidden = false;

    const seasonsMap = new Map();
    for (const ep of epsArr) {
      const sNum = ep.seasonNumber ?? 1;
      if (!seasonsMap.has(sNum)) seasonsMap.set(sNum, []);
      seasonsMap.get(sNum).push(ep);
    }
    const seasonNums = Array.from(seasonsMap.keys()).sort((a, b) => a - b);
    let activeSeason = seasonNums[0];

    const renderSeasonEpisodes = (sNum) => {
      activeSeason = sNum;
      seasonTabs.querySelectorAll("button").forEach((b) => {
        b.classList.toggle("is-accent", Number(b.dataset.season) === sNum);
      });
      epList.innerHTML = "";
      for (const ep of seasonsMap.get(sNum) || []) {
        const row = document.createElement("button");
        row.type = "button";
        row.className = "fs-ep-row";
        const code = `S${String(sNum).padStart(2, "0")}E${String(ep.episodeNumber || 1).padStart(2, "0")}`;
        const mins = ep.runtimeTicks ? `${Math.round(ep.runtimeTicks / 600_000_000)}m` : "";
        row.innerHTML = `
          <div class="fs-ep-info">
            <div class="fs-ep-title">${esc(code)} · ${esc(ep.title)}</div>
            <div class="fs-ep-desc">${esc(ep.overview || "")}</div>
          </div>
          <span class="ui-pill">${esc(mins ? `${mins} · Play` : "Play")}</span>
        `;
        row.addEventListener("click", () =>
          playJellyfinItem(ep.id, {
            mediaType: "episode",
            serverId: ep.serverId || activeDetailSource?.serverId,
            explicitServerId: true,
          })
        );
        epList.appendChild(row);
      }
    };

    for (const sNum of seasonNums) {
      const sb = document.createElement("button");
      sb.type = "button";
      sb.className = `ui-btn ui-btn--sm${sNum === activeSeason ? " is-accent" : ""}`;
      sb.dataset.season = String(sNum);
      sb.textContent = sNum === 0 ? "Specials" : `Season ${sNum}`;
      sb.addEventListener("click", () => renderSeasonEpisodes(sNum));
      seasonTabs.appendChild(sb);
    }
    renderSeasonEpisodes(activeSeason);
  };
  if (episodes.length > 0) {
    renderDetailEpisodes(episodes);
  }

  // Render Cast Cards
  if (cast.length > 0) {
    const castRail = body.querySelector('[data-role="cast-rail"]');
    const frag = document.createDocumentFragment();
    for (const actor of cast) {
      const c = document.createElement("div");
      c.className = "fs-cast-card";
      const initials = actor.name
        .split(/\s+/)
        .map((w) => w[0] || "")
        .join("")
        .slice(0, 2)
        .toUpperCase();
      c.innerHTML = `
        <div class="fs-cast-photo">
          ${actor.photoUrl ? `<img src="${esc(actor.photoUrl)}" alt="${esc(actor.name)}" loading="lazy" decoding="async" />` : esc(initials)}
        </div>
        <div class="fs-cast-name" title="${esc(actor.name)}">${esc(actor.name)}</div>
        <div class="fs-cast-role" title="${esc(actor.character)}">${esc(actor.character || "Cast")}</div>
      `;
      const img = c.querySelector("img");
      if (img) {
        img.addEventListener("error", () => {
          img.replaceWith(document.createTextNode(initials));
        });
      }
      frag.appendChild(c);
    }
    castRail.appendChild(frag);
  }

  // Render Recommended / Similar Titles
  if (recommendations.length > 0) {
    const recsGrid = body.querySelector('[data-role="recs-grid"]');
    appendPosterCards(recsGrid, recommendations, "seerr", detailCard);
  }
  refreshHumanScroll();
}

// ============================================================================
// Steam-Style "Find a Movie" Tag Matcher (>=50% Rule) & Saved Watchlist
// ============================================================================
function getWatchlist() {
  if (!state.config) return [];
  if (!Array.isArray(state.config.ui.watchlist)) {
    state.config.ui.watchlist = [];
  }
  return state.config.ui.watchlist;
}

function isInWatchlist(key) {
  return getWatchlist().some((x) => x.key === key);
}

function toggleWatchlistEntry(entry) {
  if (!state.config) return false;
  const list = getWatchlist();
  const idx = list.findIndex((x) => x.key === entry.key);
  let added = false;
  if (idx >= 0) {
    list.splice(idx, 1);
    showToast(`Removed "${entry.title}" from Watchlist`, "ok");
  } else {
    list.unshift({
      key: entry.key,
      tmdbId: entry.tmdbId || null,
      jellyfinMediaId: entry.jellyfinMediaId || null,
      mediaType: entry.mediaType || "movie",
      title: entry.title || "Untitled",
      year: entry.year ? String(entry.year) : null,
      rating: typeof entry.rating === "number" ? entry.rating : null,
      overview: entry.overview || "",
      posterUrl: entry.posterUrl || null,
      mediaStatus: entry.mediaStatus || 1,
    });
    added = true;
    showToast(`Added "${entry.title}" to Watchlist`, "ok");
  }
  invoke("update_ui_prefs", { prefs: state.config.ui }).catch(() => {});
  renderFinderWatchlist();
  return added;
}

function renderFinderWatchlist() {
  const sec = document.getElementById("finderWatchlistSection");
  const grid = document.getElementById("finderWatchlistGrid");
  const countEl = document.getElementById("finderWatchlistCount");
  const badgeEl = document.getElementById("finderWatchlistBadge");
  const list = getWatchlist();
  if (badgeEl) {
    badgeEl.textContent = String(list.length);
    badgeEl.hidden = list.length === 0;
  }
  if (!sec || !grid || !countEl) return;

  countEl.textContent = `${list.length} saved`;
  if (list.length === 0) {
    grid.innerHTML = `<div class="fs-empty-hint" style="grid-column: 1 / -1;">Your Watchlist is empty. Click <strong>+ Watchlist</strong> on any movie or series to save it here.</div>`;
    return;
  }

  grid.innerHTML = "";
  const finderCard = document.getElementById("finderCard");
  const frag = document.createDocumentFragment();

  for (const entry of list) {
    const source = entry.tmdbId ? "seerr" : "jellyfin";
    const card = createPosterCardElement(
      {
        ...entry,
        id: entry.jellyfinMediaId || undefined,
      },
      source,
      finderCard
    );

    const rmBtn = document.createElement("button");
    rmBtn.type = "button";
    rmBtn.className = "fs-watchlist-remove";
    rmBtn.title = "Remove from Watchlist";
    rmBtn.setAttribute("aria-label", "Remove from Watchlist");
    rmBtn.innerHTML = `
      <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
        <path d="M4 4l8 8M12 4l-8 8" />
      </svg>
    `;
    rmBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      toggleWatchlistEntry(entry);
    });
    card.querySelector(".fs-poster-box")?.appendChild(rmBtn);
    frag.appendChild(card);
  }
  grid.appendChild(frag);
}

function getFinderGenreBuckets() {
  const matchGenres = [];
  const mustGenres = [];
  const excludeGenres = [];
  for (const [g, mode] of state.finder.genreStates.entries()) {
    if (mode === "match") matchGenres.push(g);
    else if (mode === "must") mustGenres.push(g);
    else if (mode === "exclude") excludeGenres.push(g);
  }
  return { matchGenres, mustGenres, excludeGenres };
}

function getActiveMoodPreset() {
  return state.finder.moodPresets.find((p) => p.id === state.finder.activeMood) || state.finder.moodPresets[0];
}

function syncActivePresetFromState() {
  const preset = getActiveMoodPreset();
  if (!preset) return;
  const { matchGenres, mustGenres, excludeGenres } = getFinderGenreBuckets();
  preset.match = matchGenres;
  preset.must = mustGenres;
  preset.exclude = excludeGenres;
  preset.eras = [...state.finder.mustEras];
  preset.acclaimed = Boolean(state.finder.mustAcclaimed);
  preset.scope = state.finder.scope;
  saveMoodPresets();
}

function applyMoodPreset(moodId, { autoSpin = true } = {}) {
  const preset = state.finder.moodPresets.find((p) => p.id === moodId) || state.finder.moodPresets[0];
  if (!preset) return;
  state.finder.activeMood = preset.id;
  state.finder.genreStates.clear();
  for (const g of preset.match || []) state.finder.genreStates.set(g, "match");
  for (const g of preset.must || []) state.finder.genreStates.set(g, "must");
  for (const g of preset.exclude || []) state.finder.genreStates.set(g, "exclude");
  state.finder.mustEras = new Set(preset.eras || []);
  state.finder.mustAcclaimed = Boolean(preset.acclaimed);
  state.finder.scope = preset.scope || "all";
  state.finder.seenKeys = [];
  state.finder.deck = [];
  state.finder.deckIndex = -1;
  renderFinderMoodRail();
  renderFinderActiveChips();
  renderFinderFilterPopover();
  updateFinderHeaderTelemetry();
  if (autoSpin && state.finder.mode === "matcher" && (state.seerrConnected || state.jellyfinConnected)) {
    spinRouletteDeck(true);
  }
}

function resetActiveMoodPreset() {
  const def = DEFAULT_MOOD_PRESETS.find((p) => p.id === state.finder.activeMood);
  const preset = getActiveMoodPreset();
  if (!def || !preset) return;
  preset.match = [...def.match];
  preset.must = [...def.must];
  preset.exclude = [...def.exclude];
  preset.eras = [...def.eras];
  preset.acclaimed = def.acclaimed;
  preset.scope = def.scope;
  saveMoodPresets();
  applyMoodPreset(preset.id, { autoSpin: true });
}

function renderFinderMoodRail() {
  const rail = document.getElementById("finderMoodRail");
  if (!rail) return;
  const ph = window.phIcon || (() => "");
  rail.innerHTML = "";
  for (const p of state.finder.moodPresets) {
    const active = state.finder.activeMood === p.id;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `fs-mood-pill${active ? " active" : ""}${p.isCustom ? " is-custom" : ""}`;
    btn.innerHTML = `${ph(p.icon, active ? "fill" : "regular", 14)}<span>${esc(p.label)}</span>`;
    btn.addEventListener("click", () => applyMoodPreset(p.id, { autoSpin: true }));
    rail.appendChild(btn);
  }
}

function renderFinderActiveChips() {
  const badge = document.getElementById("finderFilterBadge");
  const { matchGenres, mustGenres, excludeGenres } = getFinderGenreBuckets();
  let count = matchGenres.length + mustGenres.length + excludeGenres.length + state.finder.mustEras.size;
  if (state.finder.mustAcclaimed) count += 1;
  if (state.finder.scope !== "all") count += 1;
  if (badge) {
    badge.hidden = count === 0;
    badge.textContent = String(count);
  }
}

function renderFinderFilterPopover() {
  const pop = document.getElementById("finderFilterPopover");
  if (!pop) return;
  const phG = window.phGenreIcon || (() => "");
  const preset = getActiveMoodPreset();
  const eraVal = [...state.finder.mustEras][0] || "";

  const prevScroll = pop.querySelector('[data-role="finder-pop-genres"]')?.scrollTop || 0;
  pop.innerHTML = `
    <div class="fs-popover-head">
      <span class="fs-popover-title">Editing Preset: ${esc(preset?.label || "Custom")}</span>
      <span class="fs-popover-hint">Click: Match · 2×: ★ Must · Right-click: ✕ Exclude</span>
    </div>
    <div class="fs-popover-genre-grid hi-scroll" data-role="finder-pop-genres"></div>
    <div class="fs-popover-row">
      <div class="fs-popover-field">
        <label>Source</label>
        <select class="ui-select" data-role="finder-pop-scope">
          <option value="all"${state.finder.scope === "all" ? " selected" : ""}>All Sources</option>
          <option value="library"${state.finder.scope === "library" ? " selected" : ""}>In Library</option>
          <option value="download"${state.finder.scope === "download" ? " selected" : ""}>To Download</option>
        </select>
      </div>
      <div class="fs-popover-field">
        <label>Era / Decade</label>
        <select class="ui-select" data-role="finder-pop-era">
          <option value="">Any Era</option>
          ${FINDER_VIBE_TAGS.filter((t) => t !== "Acclaimed (7.5+)").map((e) => `<option value="${esc(e)}"${eraVal === e ? " selected" : ""}>${esc(e)}</option>`).join("")}
        </select>
      </div>
      <div class="fs-popover-field">
        <label>Rating</label>
        <select class="ui-select" data-role="finder-pop-acclaimed">
          <option value="0"${!state.finder.mustAcclaimed ? " selected" : ""}>Any Rating</option>
          <option value="1"${state.finder.mustAcclaimed ? " selected" : ""}>★ 7.5+ Acclaimed</option>
        </select>
      </div>
    </div>
    <div class="fs-popover-footer">
      <button type="button" class="ui-btn ui-btn--sm" data-role="finder-pop-reset">Reset Preset</button>
      <button type="button" class="ui-btn ui-btn--sm is-accent" data-role="finder-pop-apply">Apply &amp; Spin</button>
    </div>
  `;

  const grid = pop.querySelector('[data-role="finder-pop-genres"]');
  for (const tag of FINDER_GENRE_TAGS) {
    const mode = state.finder.genreStates.get(tag) || null;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `fs-popover-genre-btn${mode === "match" ? " is-active" : mode === "must" ? " is-must" : mode === "exclude" ? " is-exclude" : ""}`;
    const prefix = mode === "must" ? "★ " : mode === "exclude" ? "✕ " : "";
    btn.innerHTML = `${phG(tag, mode === "match" || mode === "must", 13)}<span>${prefix}${esc(tag)}</span>`;
    btn.addEventListener("click", () => {
      const cur = state.finder.genreStates.get(tag) || null;
      const next = cur === null ? "match" : cur === "match" ? "must" : null;
      if (next) state.finder.genreStates.set(tag, next);
      else state.finder.genreStates.delete(tag);
      syncActivePresetFromState();
      renderFinderActiveChips();
      renderFinderFilterPopover();
    });
    btn.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      const cur = state.finder.genreStates.get(tag) || null;
      const next = cur === "exclude" ? null : "exclude";
      if (next) state.finder.genreStates.set(tag, next);
      else state.finder.genreStates.delete(tag);
      syncActivePresetFromState();
      renderFinderActiveChips();
      renderFinderFilterPopover();
    });
    grid.appendChild(btn);
  }
  grid.scrollTop = prevScroll;
  attachHumanScroll(grid);
  refreshHumanScroll(pop);

  pop.querySelector('[data-role="finder-pop-scope"]').addEventListener("change", (e) => {
    state.finder.scope = e.target.value;
    syncActivePresetFromState();
    renderFinderActiveChips();
  });
  pop.querySelector('[data-role="finder-pop-era"]').addEventListener("change", (e) => {
    state.finder.mustEras.clear();
    if (e.target.value) state.finder.mustEras.add(e.target.value);
    syncActivePresetFromState();
    renderFinderActiveChips();
  });
  pop.querySelector('[data-role="finder-pop-acclaimed"]').addEventListener("change", (e) => {
    state.finder.mustAcclaimed = e.target.value === "1";
    syncActivePresetFromState();
    renderFinderActiveChips();
  });
  pop.querySelector('[data-role="finder-pop-reset"]').addEventListener("click", () => {
    resetActiveMoodPreset();
  });
  pop.querySelector('[data-role="finder-pop-apply"]').addEventListener("click", () => {
    pop.hidden = true;
    document.getElementById("btnFinderFilters")?.setAttribute("aria-expanded", "false");
    state.finder.seenKeys = [];
    state.finder.deck = [];
    state.finder.deckIndex = -1;
    if (state.finder.mode === "bracket") startMovieBracket().catch((err) => showToast(String(err), "warn"));
    else spinRouletteDeck(true);
  });
}

function updateFinderHeaderTelemetry() {
  renderFinderActiveChips();
}

function initFinderTagsUI() {
  applyMoodPreset(state.finder.activeMood || "surprise", { autoSpin: false });
}

function stopRouletteTrailer() {
  if (state.finder.trailerDwellTimer) {
    clearTimeout(state.finder.trailerDwellTimer);
    state.finder.trailerDwellTimer = null;
  }
  state.finder.trailerGen++;
  const vid = document.getElementById("rouletteTrailerVideo");
  const aud = document.getElementById("rouletteTrailerAudio");
  const fill = document.getElementById("rouletteProgressFill");
  if (vid) {
    vid.pause();
    vid.classList.remove("is-playing");
    vid.hidden = true;
    vid.removeAttribute("src");
    vid.load();
  }
  if (aud) {
    aud.pause();
    aud.removeAttribute("src");
    aud.load();
  }
  if (fill) fill.style.width = "0%";
}

function syncRouletteMediaControlsUI() {
  const ph = window.phIcon || (() => "");
  const btnMute = document.getElementById("btnRouletteMute");
  const btnPause = document.getElementById("btnRoulettePause");
  const bgImg = document.getElementById("rouletteBackdropImg");
  if (btnMute) {
    btnMute.innerHTML = ph(state.finder.trailerMuted ? "speaker-slash" : "speaker-high", "fill", 16);
  }
  if (btnPause) {
    btnPause.innerHTML = ph(state.finder.trailerPaused ? "play" : "pause", "fill", 15);
  }
  if (bgImg) {
    bgImg.classList.toggle("is-paused", state.finder.trailerPaused);
  }
}

function toggleRouletteMute() {
  state.finder.trailerMuted = !state.finder.trailerMuted;
  const vid = document.getElementById("rouletteTrailerVideo");
  const aud = document.getElementById("rouletteTrailerAudio");
  if (vid) {
    if (aud && aud.src) {
      vid.muted = true;
      aud.muted = state.finder.trailerMuted;
      if (!state.finder.trailerMuted && !vid.paused) {
        aud.currentTime = vid.currentTime || 0;
        aud.play().catch(() => {});
      }
    } else {
      vid.muted = state.finder.trailerMuted;
    }
  }
  syncRouletteMediaControlsUI();
}

function toggleRoulettePause() {
  state.finder.trailerPaused = !state.finder.trailerPaused;
  const vid = document.getElementById("rouletteTrailerVideo");
  const aud = document.getElementById("rouletteTrailerAudio");
  if (vid && !vid.hidden && vid.src) {
    if (state.finder.trailerPaused) {
      vid.pause();
      if (aud) aud.pause();
    } else {
      vid.play().then(() => {
        if (!state.finder.trailerPaused && !vid.hidden) {
          vid.classList.add("is-playing");
        }
      }).catch(() => {});
      if (aud && aud.src && !state.finder.trailerMuted) {
        aud.currentTime = vid.currentTime || 0;
        aud.play().catch(() => {});
      }
    }
  }
  syncRouletteMediaControlsUI();
}

async function resolveRouletteTrailerCached(match) {
  if (!match?.trailerKey) return null;
  if (state.finder.trailerCache.has(match.trailerKey)) {
    return state.finder.trailerCache.get(match.trailerKey);
  }
  try {
    const resolved = await invoke("resolve_cinema_trailer", {
      youtubeKey: match.trailerKey,
      fallbackKeys: match.trailerFallbackKeys || [],
      movieTitle: match.title || null,
      movieYear: match.year || null,
    });
    if (resolved?.videoUrl) {
      state.finder.trailerCache.set(match.trailerKey, resolved);
      return resolved;
    }
  } catch (_) {}
  return null;
}

function scheduleRouletteTrailerDwell(match) {
  stopRouletteTrailer();
  if (state.config?.ui?.rouletteAutoTrailers === false) return;
  if (!match?.trailerKey || state.activeView !== "finder" || state.finder.mode !== "matcher") return;
  const gen = state.finder.trailerGen;

  state.finder.trailerDwellTimer = setTimeout(async () => {
    if (gen !== state.finder.trailerGen || state.activeView !== "finder" || state.finder.mode !== "matcher") return;
    const resolved = await resolveRouletteTrailerCached(match);
    if (!resolved?.videoUrl || gen !== state.finder.trailerGen || state.activeView !== "finder") return;

    const vid = document.getElementById("rouletteTrailerVideo");
    const aud = document.getElementById("rouletteTrailerAudio");
    const pill = document.getElementById("rouletteProgressPill");
    const fill = document.getElementById("rouletteProgressFill");
    if (!vid) return;

    vid.hidden = false;
    vid.src = resolved.videoUrl;
    vid.loop = true;
    const hasSeparateAudio = Boolean(resolved.audioUrl);
    if (hasSeparateAudio && aud) {
      vid.muted = true;
      aud.src = resolved.audioUrl;
      aud.muted = state.finder.trailerMuted;
      aud.loop = true;
    } else {
      vid.muted = state.finder.trailerMuted;
      if (aud) { aud.removeAttribute("src"); aud.load(); }
    }

    vid.ontimeupdate = () => {
      if (!fill || !vid.duration || !Number.isFinite(vid.duration)) return;
      const pct = Math.min(100, Math.max(0, (vid.currentTime / vid.duration) * 100));
      fill.style.width = `${pct.toFixed(1)}%`;
    };

    if (!state.finder.trailerPaused) {
      vid.play().then(() => {
        if (gen !== state.finder.trailerGen) { vid.pause(); return; }
        vid.classList.add("is-playing");
        if (hasSeparateAudio && aud && !state.finder.trailerMuted) {
          aud.currentTime = vid.currentTime || 0;
          aud.play().catch(() => {});
        }
      }).catch(() => {});
    }

    // Pre-fetch next movie's trailer if already in deck
    const nextMatch = state.finder.deck[state.finder.deckIndex + 1];
    if (nextMatch?.trailerKey && !state.finder.trailerCache.has(nextMatch.trailerKey)) {
      resolveRouletteTrailerCached(nextMatch).catch(() => {});
    }
  }, 1350);
}

function renderFinderResultCard(match) {
  const stage = document.getElementById("finderResultHost");
  const bgImg = document.getElementById("rouletteBackdropImg");
  const hero = document.getElementById("rouletteHeroInfo");
  const rightStack = document.getElementById("rouletteRightStack");
  const queueLabel = document.getElementById("rouletteQueueLabel");
  const queueStrip = document.getElementById("rouletteQueueStrip");
  if (!stage || !hero) return;

  const ph = window.phIcon || (() => "");
  const phG = window.phGenreIcon || (() => "");
  const jfId =
    match.jellyfinMediaId ||
    (match.tmdbId ? state.tmdbMap[`movie:${match.tmdbId}`] : null);
  const badge = statusLabel(match.mediaStatus, jfId);
  const entryKey = match.tmdbId ? `tmdb:movie:${match.tmdbId}` : `jf:${jfId || match.title}`;

  const artUrl = match.backdropUrl || match.posterUrl || "";
  if (bgImg) {
    bgImg.style.backgroundImage = artUrl ? `url('${artUrl.replace(/'/g, "\\'")}')` : "none";
  }

  if (match.posterUrl || match.backdropUrl) {
    getPosterColor(match.posterUrl || match.backdropUrl).then((color) => {
      if (color) {
        stage.style.setProperty("--cinema-glow", color);
      }
    });
  }

  selectInspectorItem({
    key: entryKey,
    source: match.tmdbId ? "seerr" : "jellyfin",
    id: jfId || undefined,
    jellyfinMediaId: jfId || null,
    tmdbId: match.tmdbId || null,
    mediaType: "movie",
    mediaStatus: match.mediaStatus || (jfId ? 5 : 1),
    title: match.title,
    year: match.year,
    rating: match.rating,
    overview: match.overview,
    posterUrl: match.posterUrl,
  });

  const eyebrows = [];
  if (match.totalSelectedTags > 0) {
    const pct = Math.round((match.matchedTags.length / match.totalSelectedTags) * 100);
    eyebrows.push(`<span class="fs-badge is-available">${ph("sparkle", "fill", 12)} ${pct}% Match</span>`);
  } else {
    const preset = getActiveMoodPreset();
    eyebrows.push(`<span class="fs-badge is-processing">${ph(preset?.icon || "sparkle", "fill", 12)} ${esc(preset?.label || "Surprise Pick")}</span>`);
  }
  if (badge) eyebrows.push(`<span class="fs-badge ${badge.cls}">${esc(badge.text)}</span>`);

  const metaParts = [];
  if (match.year) metaParts.push(`<span>${esc(match.year)}</span>`);
  if (match.runtimeMinutes) metaParts.push(`<span>${match.runtimeMinutes} min</span>`);
  if (typeof match.rating === "number" && match.rating > 0) {
    metaParts.push(`<span style="color:#fbbf24;display:inline-flex;align-items:center;gap:4px;">${ph("star", "fill", 13)} ${match.rating.toFixed(1)}</span>`);
  }
  const genrePills = (match.genres || []).slice(0, 3).map((g) => `<span class="ui-pill" style="display:inline-flex;align-items:center;gap:4px;">${phG(g, false, 12)} ${esc(g)}</span>`).join("");

  hero.innerHTML = `
    <div class="fs-cinema-eyebrow-row">${eyebrows.join("")}</div>
    <h2 class="fs-cinema-title">${esc(match.title)}</h2>
    <div class="fs-cinema-meta">${metaParts.join('<span style="opacity:0.4;">•</span>')} ${genrePills}</div>
    <p class="fs-cinema-synopsis">${esc(match.overview || "No synopsis available.")}</p>
    <div class="fs-cinema-actions" data-role="finder-ctas"></div>
  `;

  const ctas = hero.querySelector('[data-role="finder-ctas"]');

  if (jfId) {
    const btnWatch = document.createElement("button");
    btnWatch.type = "button";
    btnWatch.className = "ui-btn is-accent fs-icon-label-btn";
    btnWatch.innerHTML = `${ph("play", "fill", 14)}<span>Watch Now</span>`;
    btnWatch.addEventListener("click", () => {
      stopRouletteTrailer();
      playJellyfinItem(jfId, {
        mediaType: "movie",
        title: match.title,
        year: match.year ? Number(match.year) : undefined,
        tmdbId: match.tmdbId,
        posterUrl: match.posterUrl,
        rating: match.rating,
        overview: match.overview,
        runtimeMinutes: match.runtimeMinutes,
      });
    });
    ctas.appendChild(btnWatch);
  } else if (match.tmdbId && state.seerrConnected) {
    const canRequest = !match.mediaStatus || match.mediaStatus === 1;
    const btnDl = document.createElement("button");
    btnDl.type = "button";
    btnDl.className = `ui-btn${canRequest ? " is-accent" : ""} fs-icon-label-btn`;
    btnDl.innerHTML = `${ph("plus", "regular", 14)}<span>${canRequest ? "Request HD" : (badge?.text || "Requested")}</span>`;
    btnDl.disabled = !canRequest;
    if (canRequest) {
      btnDl.addEventListener("click", async () => {
        const target = await pickSeerrServerForRequest(match.title, false);
        if (target.cancelled) return;
        runButtonAction(
          btnDl,
          async () => {
            await invoke("seerr_request_media", {
              mediaType: "movie",
              tmdbId: match.tmdbId,
              is4k: false,
              serverId: target.serverId,
            });
            match.mediaStatus = 2;
            seerrDetailCache.delete(`movie:${match.tmdbId}`);
            showToast(`Queued "${match.title}" on ${target.serverName}!`, "ok");
            loadRequests(true);
          },
          { pendingLabel: "Requesting…", okLabel: "Queued ✓" }
        );
      });
    }
    ctas.appendChild(btnDl);
  }

  const btnAdd = document.createElement("button");
  btnAdd.type = "button";
  const syncAddLabel = () => {
    const saved = isInWatchlist(entryKey);
    btnAdd.className = `ui-btn fs-icon-label-btn${saved ? " active" : ""}`;
    btnAdd.innerHTML = `${ph("bookmark", saved ? "fill" : "regular", 14)}<span>${saved ? "Saved" : "Watchlist"}</span>`;
  };
  syncAddLabel();
  btnAdd.addEventListener("click", () => {
    toggleWatchlistEntry({
      key: entryKey,
      tmdbId: match.tmdbId || null,
      jellyfinMediaId: jfId || null,
      mediaType: "movie",
      title: match.title,
      year: match.year,
      rating: match.rating,
      overview: match.overview,
      posterUrl: match.posterUrl,
      mediaStatus: match.mediaStatus || (jfId ? 5 : 1),
    });
    syncAddLabel();
  });
  ctas.appendChild(btnAdd);

  const btnDet = document.createElement("button");
  btnDet.type = "button";
  btnDet.className = "ui-btn fs-icon-label-btn";
  btnDet.innerHTML = `${ph("info", "regular", 14)}<span>More Info</span>`;
  btnDet.addEventListener("click", () => {
    stopRouletteTrailer();
    openMediaDetail({
      key: entryKey,
      source: match.tmdbId ? "seerr" : "jellyfin",
      id: jfId || undefined,
      jellyfinMediaId: jfId || null,
      tmdbId: match.tmdbId || null,
      mediaType: "movie",
      mediaStatus: match.mediaStatus || (jfId ? 5 : 1),
      title: match.title,
      year: match.year,
      rating: match.rating,
      overview: match.overview,
      posterUrl: match.posterUrl,
      backdropUrl: match.backdropUrl,
    });
  });
  ctas.appendChild(btnDet);

  const btnShowdown = document.createElement("button");
  btnShowdown.type = "button";
  btnShowdown.className = "ui-btn fs-icon-label-btn";
  btnShowdown.innerHTML = `${ph("trophy", "regular", 14)}<span>Showdown</span>`;
  btnShowdown.addEventListener("click", () => {
    selectFinderMode("bracket");
    startMovieBracket().catch((err) => showToast(String(err), "warn"));
  });
  ctas.appendChild(btnShowdown);

  // Right stack: trailer controls + recent/upcoming deck strip
  if (rightStack) rightStack.hidden = false;
  syncRouletteMediaControlsUI();

  if (queueLabel) {
    queueLabel.textContent = `Pick ${state.finder.deckIndex + 1} of ${state.finder.deck.length}`;
  }
  if (queueStrip) {
    queueStrip.innerHTML = "";
    const startIdx = Math.max(0, state.finder.deck.length - 3);
    for (let i = startIdx; i < state.finder.deck.length; i++) {
      const item = state.finder.deck[i];
      const thumb = document.createElement("button");
      thumb.type = "button";
      thumb.className = `fs-cinema-queue-thumb${i === state.finder.deckIndex ? " is-current" : ""}`;
      const tUrl = item.backdropUrl || item.posterUrl || "";
      if (tUrl) thumb.style.backgroundImage = `url('${tUrl.replace(/'/g, "\\'")}')`;
      thumb.innerHTML = `<span class="fs-cinema-queue-thumb-title">${esc(item.title)}</span>`;
      thumb.addEventListener("click", () => jumpToRouletteIndex(i));
      queueStrip.appendChild(thumb);
    }
  }

  const prevBtn = document.getElementById("btnRoulettePrev");
  if (prevBtn) prevBtn.disabled = state.finder.deckIndex <= 0;

  scheduleRouletteTrailerDwell(match);
}

function jumpToRouletteIndex(idx) {
  if (idx < 0 || idx >= state.finder.deck.length) return;
  state.finder.deckIndex = idx;
  state.finder.currentMatch = state.finder.deck[idx];
  renderFinderResultCard(state.finder.currentMatch);
}

async function stepRoulette(dir) {
  if (dir < 0) {
    if (state.finder.deckIndex > 0) {
      jumpToRouletteIndex(state.finder.deckIndex - 1);
    }
    return;
  }
  if (state.finder.deckIndex + 1 < state.finder.deck.length) {
    jumpToRouletteIndex(state.finder.deckIndex + 1);
    return;
  }
  await spinRouletteDeck(false);
}

async function spinRouletteDeck(resetDeck = false) {
  if (state.finder.rolling && !resetDeck) return;
  if (!state.seerrConnected && !state.jellyfinConnected) {
    showToast("Connect Seerr or Jellyfin in Settings first", "warn");
    return;
  }
  const gen = ++state.finder.rollGen;
  state.finder.rolling = true;
  if (resetDeck) {
    state.finder.deck = [];
    state.finder.deckIndex = -1;
    state.finder.seenKeys = [];
  }
  const hero = document.getElementById("rouletteHeroInfo");
  if (resetDeck && hero) {
    hero.innerHTML = `<div class="fs-finder-empty"><div class="ui-card-title">Finding your next movie…</div><div class="ui-row-desc">Matching your active mood &amp; filters across Seerr and Jellyfin.</div></div>`;
  }
  try {
    await rollFinderMovie(gen);
  } catch (err) {
    if (gen !== state.finder.rollGen) return;
    if (hero) {
      hero.innerHTML = `<div class="fs-finder-empty"><div class="ui-card-title">No Match Found</div><div class="ui-row-desc">${esc(String(err))}</div></div>`;
    }
  } finally {
    if (gen === state.finder.rollGen) {
      state.finder.rolling = false;
    }
  }
}

async function rollFinderMovie(gen = state.finder.rollGen) {
  if (!state.seerrConnected && !state.jellyfinConnected) {
    throw new Error("Connect Seerr or Jellyfin in Settings first");
  }
  const { matchGenres, mustGenres, excludeGenres } = getFinderGenreBuckets();
  const res = await invoke("find_random_movie", {
    matchGenres,
    mustGenres,
    excludeGenres,
    mustEras: [...state.finder.mustEras],
    mustAcclaimed: Boolean(state.finder.mustAcclaimed),
    scope: state.finder.scope,
    excludeKeys: state.finder.seenKeys,
  });
  if (gen !== state.finder.rollGen) return;
  const seenKey = res.tmdbId ? `tmdb:${res.tmdbId}` : `jf:${res.jellyfinMediaId || res.title}`;
  if (!state.finder.seenKeys.includes(seenKey)) {
    state.finder.seenKeys.push(seenKey);
  }
  state.finder.deck.push(res);
  state.finder.deckIndex = state.finder.deck.length - 1;
  state.finder.currentMatch = res;
  updateFinderHeaderTelemetry();
  renderFinderResultCard(res);
}

// ============================================================================
// 8-Movie Showdown Bracket & Time Machine Trailer Reel
// ============================================================================
function selectFinderMode(mode, { skipAutoSpin = false } = {}) {
  if (mode === "stubs") {
    selectView("stubs");
    renderTicketStubs();
    return;
  }
  if (mode !== "matcher") stopRouletteTrailer();
  state.finder.mode = mode;

  const btnShowdown = document.getElementById("btnFinderShowdown");
  const btnTm = document.getElementById("btnFinderTimeMachine");
  const btnWl = document.getElementById("btnFinderWatchlist");
  if (btnShowdown) btnShowdown.classList.toggle("active", mode === "bracket");
  if (btnTm) btnTm.classList.toggle("active", mode === "timemachine");
  if (btnWl) btnWl.classList.toggle("active", mode === "watchlist");

  const showMoodBar = mode === "matcher" || mode === "bracket";
  const moodRail = document.getElementById("finderMoodRail");
  const filterBtn = document.getElementById("btnFinderFilters");
  if (moodRail) moodRail.hidden = !showMoodBar;
  if (filterBtn) filterBtn.hidden = !showMoodBar;

  document.getElementById("finderResultHost").hidden = mode !== "matcher";
  document.getElementById("finderBracketHost").hidden = mode !== "bracket";
  document.getElementById("finderTimeMachineHost").hidden = mode !== "timemachine";
  const wlHost = document.getElementById("finderWatchlistHost");
  if (wlHost) wlHost.hidden = mode !== "watchlist";

  if (mode === "watchlist") {
    renderFinderWatchlist();
  }
  if (!skipAutoSpin && mode === "matcher" && state.finder.deck.length === 0 && (state.seerrConnected || state.jellyfinConnected)) {
    spinRouletteDeck(true);
  }
  syncSidebarNavState();
  refreshHumanScroll();
}

async function startMovieBracket() {
  if (!state.seerrConnected && !state.jellyfinConnected) {
    throw new Error("Connect Seerr or Jellyfin in Settings first");
  }
  const { matchGenres, mustGenres, excludeGenres } = getFinderGenreBuckets();
  const contenders = await invoke("find_movie_bracket", {
    matchGenres,
    mustGenres,
    excludeGenres,
    mustEras: [...state.finder.mustEras],
    mustAcclaimed: Boolean(state.finder.mustAcclaimed),
    scope: state.finder.scope,
    count: 8,
  });

  if (!Array.isArray(contenders) || contenders.length < 2) {
    throw new Error("Need at least 2 matching movies to start a Showdown Bracket.");
  }

  // Pad to nearest power of 2 (2, 4, or 8) and distribute byes across pairs so no pair is [null, null]
  const size = contenders.length <= 2 ? 2 : contenders.length <= 4 ? 4 : 8;
  const pairCount = size / 2;
  const r0 = Array(size).fill(null);
  // First seed slot A of every pair, then fill slot B for remaining contenders
  for (let i = 0; i < pairCount && i < contenders.length; i++) {
    r0[i * 2] = contenders[i];
  }
  for (let i = pairCount; i < contenders.length && i < size; i++) {
    r0[(i - pairCount) * 2 + 1] = contenders[i];
  }
  const rounds = [r0];
  let n = size;
  while (n > 1) {
    n = Math.ceil(n / 2);
    rounds.push(Array(n).fill(null));
  }

  state.finder.bracket = {
    rounds,
    currentRound: 0,
    pairIndex: 0,
    champion: null,
  };
  renderBracketStage();
}

function bracketItemKey(m) {
  if (!m) return "";
  return `${m.jellyfinMediaId || ""}:${m.tmdbId || ""}:${m.title || ""}`;
}

function renderBracketTreeHtml(br) {
  if (!br || !Array.isArray(br.rounds) || br.rounds.length === 0) return "";
  const totalRounds = br.rounds.length;
  const roundName = (rIdx) => {
    const slots = br.rounds[rIdx].length;
    if (slots === 1) return "CHAMPION";
    if (slots === 2) return "FINALS";
    if (slots === 4) return "SEMIFINALS";
    return "QUARTERFINALS";
  };

  const renderSlot = (movie, rIdx, sIdx) => {
    const isChampRound = rIdx === totalRounds - 1;
    const matchIdx = Math.floor(sIdx / 2);
    const isActive = !br.champion && rIdx === br.currentRound && matchIdx === br.pairIndex;
    const nextWinner = !isChampRound ? br.rounds[rIdx + 1]?.[matchIdx] : null;
    const isWinner = Boolean(movie && nextWinner && bracketItemKey(movie) === bracketItemKey(nextWinner));
    const isEliminated = Boolean(movie && nextWinner && !isWinner);

    const cls = [
      "fs-btree-slot",
      isChampRound ? "is-champ-slot" : "",
      !movie ? "is-tbd" : "",
      isActive ? "is-active" : "",
      isWinner ? "is-winner" : "",
      isEliminated ? "is-eliminated" : "",
      isChampRound && movie ? "is-crowned" : "",
    ]
      .filter(Boolean)
      .join(" ");

    if (!movie) {
      return `
        <div class="${cls}">
          <span class="fs-btree-seed">${isChampRound ? "🏆" : sIdx + 1}</span>
          <span class="fs-btree-name">${isChampRound ? "Champion TBD" : "TBD"}</span>
        </div>
      `;
    }

    return `
      <div class="${cls}" title="${esc(movie.title)}${movie.year ? ` (${esc(movie.year)})` : ""}">
        <div class="fs-btree-thumb">
          ${movie.posterUrl ? `<img src="${esc(movie.posterUrl)}" alt="" loading="lazy" decoding="async" />` : `<span>${esc((movie.title || "?").slice(0, 1))}</span>`}
        </div>
        <div class="fs-btree-text">
          <span class="fs-btree-name">${esc(movie.title)}</span>
          ${movie.year ? `<span class="fs-btree-year">${esc(movie.year)}</span>` : ""}
        </div>
        ${isChampRound ? `<span class="fs-btree-crown">🏆</span>` : isWinner ? `<span class="fs-btree-check">✓</span>` : ""}
      </div>
    `;
  };

  const colsHtml = br.rounds
    .map((slots, rIdx) => {
      const isChampRound = rIdx === totalRounds - 1;
      let bodyHtml = "";
      if (isChampRound) {
        bodyHtml = `<div class="fs-btree-match is-champ-match">${renderSlot(slots[0], rIdx, 0)}</div>`;
      } else {
        const pairCount = Math.ceil(slots.length / 2);
        const matches = [];
        for (let m = 0; m < pairCount; m++) {
          const isMatchActive = !br.champion && rIdx === br.currentRound && m === br.pairIndex;
          const isMatchDone = Boolean(br.rounds[rIdx + 1]?.[m]);
          matches.push(`
            <div class="fs-btree-match${isMatchActive ? " is-active-match" : ""}${isMatchDone ? " is-done-match" : ""}">
              ${renderSlot(slots[m * 2], rIdx, m * 2)}
              ${renderSlot(slots[m * 2 + 1], rIdx, m * 2 + 1)}
            </div>
          `);
        }
        bodyHtml = matches.join("");
      }
      return `
        <div class="fs-btree-col${isChampRound ? " is-champ-col" : ""}" data-round="${rIdx}">
          <div class="fs-btree-col-head">${roundName(rIdx)}</div>
          <div class="fs-btree-col-body">${bodyHtml}</div>
        </div>
      `;
    })
    .join("");

  return `
    <div class="fs-btree-wrap">
      <div class="fs-btree-header">
        <span class="ui-field-label">Tournament Bracket</span>
        <span class="ui-subtag">${br.champion ? "COMPLETE" : `${roundName(br.currentRound)} IN PROGRESS`}</span>
      </div>
      <div class="fs-btree-grid" style="--btree-cols: ${totalRounds};">
        ${colsHtml}
      </div>
    </div>
  `;
}

function renderBracketStage() {
  const host = document.getElementById("finderBracketHost");
  if (!host) return;
  const br = state.finder.bracket;
  if (!br) return;

  if (br.champion) {
    const champ = br.champion;
    host.innerHTML = `
      <div class="fs-bracket-stage">
        <div class="fs-bracket-head">
          <span class="fs-preshow-kicker">🏆 SHOWDOWN CHAMPION</span>
          <button type="button" class="ui-btn" id="btnBracketRematch">New 8-Movie Bracket</button>
        </div>
        <div id="bracketChampionCard"></div>
        ${renderBracketTreeHtml(br)}
      </div>
    `;
    host.querySelector("#btnBracketRematch")?.addEventListener("click", (e) =>
      runButtonAction(e.currentTarget, startMovieBracket, { pendingLabel: "DEALING…", okLabel: "READY ✓" })
    );
    // Render a dedicated Showdown Champion card directly into #bracketChampionCard
    // (never touches #finderResultHost, preserving all Cinema Roulette event listeners and unique IDs!)
    const champBox = host.querySelector("#bracketChampionCard");
    if (champBox) {
      const jfId =
        champ.jellyfinMediaId ||
        (champ.tmdbId ? state.tmdbMap[`movie:${champ.tmdbId}`] : null);
      const badge = statusLabel(champ.mediaStatus, jfId);
      const wlKey = champ.tmdbId ? `tmdb:movie:${champ.tmdbId}` : `jf:${jfId || champ.title}`;
      const posterHtml = champ.posterUrl
        ? `<img src="${esc(champ.posterUrl)}" alt="${esc(champ.title)}" loading="lazy" decoding="async" />`
        : `<div class="fs-poster-fallback">${esc(champ.title)}</div>`;
      champBox.innerHTML = `
        <div class="fs-bracket-contender" style="cursor:default;pointer-events:auto;max-width:720px;margin:0 auto;">
          <div class="fs-bracket-poster">${posterHtml}</div>
          <div class="fs-bracket-info" style="gap:8px;">
            <div class="ui-card-title" style="font-size:18px;">${esc(champ.title)}</div>
            ${champ.tagline ? `<div class="ui-subtag" style="font-style:italic;">“${esc(champ.tagline)}”</div>` : ""}
            <div class="fs-detail-facts">
              ${badge ? `<span class="fs-badge ${badge.cls}">${esc(badge.text)}</span>` : ""}
              ${champ.year ? `<span class="ui-pill">${esc(champ.year)}</span>` : ""}
              ${typeof champ.rating === "number" && champ.rating > 0 ? `<span class="ui-pill">★ ${champ.rating.toFixed(1)}</span>` : ""}
              ${champ.runtimeMinutes ? `<span class="ui-pill">${champ.runtimeMinutes}m</span>` : ""}
            </div>
            <div class="fs-bracket-overview">${esc(champ.overview || "No synopsis available.")}</div>
            <div class="fs-toolbar" style="margin-top:6px;flex-wrap:wrap;" data-role="champ-ctas"></div>
          </div>
        </div>
      `;
      attachResilientImage(champBox.querySelector("img"), champ.title);
      const ctas = champBox.querySelector('[data-role="champ-ctas"]');
      if (ctas) {
        if (jfId) {
          const btnPlay = document.createElement("button");
          btnPlay.type = "button";
          btnPlay.className = "ui-btn is-accent";
          btnPlay.textContent = "▶ Play Now";
          btnPlay.addEventListener("click", () =>
            playJellyfinItem(jfId, {
              mediaType: "movie",
              title: champ.title,
              year: champ.year ? Number(champ.year) : undefined,
              tmdbId: champ.tmdbId,
              posterUrl: champ.posterUrl,
              rating: champ.rating,
              overview: champ.overview,
              runtimeMinutes: champ.runtimeMinutes,
            })
          );
          ctas.appendChild(btnPlay);
        } else if (champ.tmdbId && state.seerrConnected) {
          const btnReq = document.createElement("button");
          btnReq.type = "button";
          btnReq.className = "ui-btn is-accent";
          btnReq.textContent = "Request HD";
          let busy = false;
          btnReq.addEventListener("click", async () => {
            if (busy) return;
            busy = true;
            try {
              const target = await pickSeerrServerForRequest(champ.title, false);
              if (target.cancelled) return;
              await runButtonAction(
                btnReq,
                async () => {
                  await invoke("seerr_request_media", {
                    mediaType: "movie",
                    tmdbId: champ.tmdbId,
                    is4k: false,
                    serverId: target.serverId,
                  });
                  seerrDetailCache.delete(`movie:${champ.tmdbId}`);
                  showToast(`Requested "${champ.title}" on ${target.serverName}`, "ok");
                  loadRequests(true);
                },
                { pendingLabel: "REQUESTING…", okLabel: "REQUESTED ✓" }
              );
            } finally {
              busy = false;
            }
          });
          ctas.appendChild(btnReq);
        }
        if (champ.trailerKey || champ.trailerUrl) {
          const btnTr = document.createElement("button");
          btnTr.type = "button";
          btnTr.className = "ui-btn";
          btnTr.textContent = "Watch Trailer";
          btnTr.addEventListener("click", () =>
            openTrailerModal(
              { key: champ.trailerKey, url: champ.trailerUrl, name: `${champ.title} — Trailer` },
              champ.title,
              { fallbackKeys: champ.trailerFallbackKeys || [], year: champ.year }
            )
          );
          ctas.appendChild(btnTr);
        }
        const btnWl = document.createElement("button");
        btnWl.type = "button";
        const syncWl = () => {
          const saved = isInWatchlist(wlKey);
          btnWl.className = `ui-btn${saved ? " active" : ""}`;
          btnWl.textContent = saved ? "✓ In Watchlist" : "+ Watchlist";
        };
        syncWl();
        btnWl.addEventListener("click", () => {
          toggleWatchlistEntry({
            key: wlKey,
            tmdbId: champ.tmdbId || null,
            jellyfinMediaId: jfId || null,
            mediaType: "movie",
            title: champ.title,
            year: champ.year || null,
            rating: champ.rating ?? null,
            overview: champ.overview || "",
            posterUrl: champ.posterUrl || null,
            mediaStatus: champ.mediaStatus || (jfId ? 5 : 1),
          });
          syncWl();
        });
        ctas.appendChild(btnWl);

        const btnDet = document.createElement("button");
        btnDet.type = "button";
        btnDet.className = "ui-btn";
        btnDet.textContent = "Details";
        btnDet.addEventListener("click", () =>
          openMediaDetail({
            id: jfId || undefined,
            jellyfinMediaId: jfId || undefined,
            tmdbId: champ.tmdbId || undefined,
            mediaType: "movie",
            title: champ.title,
            year: champ.year || undefined,
            rating: champ.rating,
            overview: champ.overview,
            posterUrl: champ.posterUrl,
            backdropUrl: champ.backdropUrl,
            mediaStatus: champ.mediaStatus,
            source: jfId ? "jellyfin" : "seerr",
            key: wlKey,
          })
        );
        ctas.appendChild(btnDet);
      }
    }
    return;
  }

  const curRoundSlots = br.rounds[br.currentRound];
  const totalPairs = Math.ceil(curRoundSlots.length / 2);
  const roundLabel =
    curRoundSlots.length > 4
      ? "QUARTERFINALS"
      : curRoundSlots.length > 2
      ? "SEMIFINALS"
      : "CHAMPIONSHIP FINAL";
  const a = curRoundSlots[br.pairIndex * 2];
  const b = curRoundSlots[br.pairIndex * 2 + 1];

  // Auto-advance empty or bye pairings safely
  if (!a && !b) {
    br.rounds[br.currentRound + 1][br.pairIndex] = null;
    advanceBracketPointer();
    return;
  }
  if (a && !b) {
    br.rounds[br.currentRound + 1][br.pairIndex] = a;
    advanceBracketPointer();
    return;
  }
  if (!a && b) {
    br.rounds[br.currentRound + 1][br.pairIndex] = b;
    advanceBracketPointer();
    return;
  }

  const makeCardHtml = (m, idx) => `
    <button type="button" class="fs-bracket-contender" data-pick="${idx}">
      <div class="fs-bracket-poster">
        ${m.posterUrl ? `<img src="${esc(m.posterUrl)}" alt="${esc(m.title)}" loading="lazy" decoding="async" />` : `<div class="fs-poster-fallback">${esc(m.title)}</div>`}
      </div>
      <div class="fs-bracket-info">
        <div class="ui-card-title" style="font-size: 15px;">${esc(m.title)}</div>
        <div class="fs-detail-facts">
          ${m.year ? `<span class="ui-pill">${esc(m.year)}</span>` : ""}
          ${typeof m.rating === "number" && m.rating > 0 ? `<span class="ui-pill">★ ${m.rating.toFixed(1)}</span>` : ""}
          ${m.runtimeMinutes ? `<span class="ui-pill">${m.runtimeMinutes}m</span>` : ""}
        </div>
        <div class="fs-bracket-overview">${esc(m.overview || "No synopsis available.")}</div>
      </div>
    </button>
  `;

  host.innerHTML = `
    <div class="fs-bracket-stage">
      <div class="fs-bracket-head">
        <span class="fs-preshow-kicker">${roundLabel} · MATCH ${br.pairIndex + 1} OF ${totalPairs}</span>
        <span class="ui-subtag">CLICK YOUR PICK TO ADVANCE</span>
      </div>
      <div class="fs-bracket-versus">
        ${makeCardHtml(a, 0)}
        <div class="fs-bracket-vs-badge">VS</div>
        ${makeCardHtml(b, 1)}
      </div>
      ${renderBracketTreeHtml(br)}
    </div>
  `;

  host.querySelectorAll(".fs-bracket-contender").forEach((btn) => {
    const pick = Number(btn.dataset.pick) === 0 ? a : b;
    attachResilientImage(btn.querySelector("img"), pick.title);
    btn.addEventListener("click", () => {
      br.rounds[br.currentRound + 1][br.pairIndex] = pick;
      advanceBracketPointer();
    });
  });
}

function advanceBracketPointer() {
  const br = state.finder.bracket;
  if (!br) return;
  const curRoundSlots = br.rounds[br.currentRound];
  br.pairIndex++;
  if (br.pairIndex * 2 >= curRoundSlots.length) {
    br.currentRound++;
    br.pairIndex = 0;
    if (br.currentRound >= br.rounds.length - 1) {
      br.champion = br.rounds[br.rounds.length - 1][0] || null;
    }
  }
  renderBracketStage();
}

async function launchTimeMachineReel(year) {
  if (!state.seerrConnected && !state.jellyfinConnected) {
    showToast("Connect Seerr or Jellyfin in Settings first", "warn");
    return;
  }
  const targetYear = Math.min(2026, Math.max(1950, Number(year) || 1999));
  if (state.nowPlaying && !state.nowPlaying.isTrailer) {
    reportProgress("stop");
    await destroyHlsAndSession();
  }
  stopCompanionAndPreloadMedia();
  videoEl.pause();
  videoEl.removeAttribute("src");
  videoEl.load();
  closePlayerPopovers();

  const token = ++state.preshow.token;
  state.preshow.active = true;
  state.timeMachineActive = true;
  state.singleTrailerActive = false;
  state.preshow.featureItemId = null;
  state.preshow.featureTitle = `${targetYear} Time Machine Reel`;
  state.preshow.featureMeta = null;
  state.preshow.savedFeatureItem = state.selectedItem ? { ...state.selectedItem } : null;
  state.currentTriviaFacts = [];

  state.preshow.queue = [];
  state.preshow.index = 0;
  state.preshow.playedCount = 0;
  state.preshow.failedKeys = new Set();

  playerEmpty.hidden = true;
  playerStage.classList.add("is-timemachine-mode");
  playerStage.classList.remove("is-preshow-mode", "is-single-trailer-mode", "has-media");

  const loadingEl = document.getElementById("preshowLoading");
  document.getElementById("preshowKicker").textContent = `TIME MACHINE · ${targetYear}`;
  document.getElementById("preshowLoadingTitle").textContent = `Tuning into ${targetYear}…`;
  document.getElementById("preshowLoadingDesc").textContent = "Loading endless 1080p theatrical trailer reel";
  loadingEl.hidden = false;

  if (state.windowMode === "full") {
    selectView("player", { preserveHistory: true });
  }

  try {
    const trailers = await invoke("get_cinema_trailers", {
      itemId: null,
      tmdbId: null,
      year: targetYear,
    });
    if (!state.preshow.active || token !== state.preshow.token) return;
    if (!trailers || trailers.length === 0) {
      exitTimeMachineReel();
      showToast(`No trailers found for ${targetYear} — try another year`, "warn");
      return;
    }
    state.preshow.queue = trailers;
    state.preshow.index = 0;
    await loadCurrentPreshowTrailer();
  } catch (err) {
    if (!state.preshow.active || token !== state.preshow.token) return;
    exitTimeMachineReel();
    showToast(`Time Machine failed: ${err}`, "danger");
  }
}

function exitTimeMachineReel() {
  stopCinemaPreShow(true);
  videoEl.pause();
  videoEl.removeAttribute("src");
  videoEl.load();
  state.nowPlaying = null;
  clearAmbilightCanvases();
  playerStage.classList.remove("has-media", "is-timemachine-mode");
  playerEmpty.hidden = false;
  syncCompactAspectLock({ snapNow: false });
  if (state.windowMode === "full") {
    selectView("finder", { preserveHistory: true });
  }
}

function getTicketStubs() {
  if (!state.config) return [];
  if (!Array.isArray(state.config.ui.ticketStubs)) {
    state.config.ui.ticketStubs = [];
  }
  return state.config.ui.ticketStubs;
}

function fmtClockShort(dateObj) {
  const d = dateObj || new Date();
  let h = d.getHours();
  const m = String(d.getMinutes()).padStart(2, "0");
  const ampm = h >= 12 ? "PM" : "AM";
  h = h % 12 || 12;
  return `${h}:${m} ${ampm}`;
}

function mintTicketStub({
  jellyfinMediaId = null,
  tmdbId = null,
  title,
  year = null,
  posterUrl = null,
  runtimeMinutes = null,
  forceManual = false,
}) {
  if (!state.config || !title) return;
  if (!forceManual && state.config.ui.collectTicketStubs === false) return;
  const list = getTicketStubs();
  const now = new Date();
  const dateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const dupKey = `${title.toLowerCase()}::${dateStr}`;
  if (!forceManual && list.some((s) => `${(s.title || "").toLowerCase()}::${s.watchedDate}` === dupKey)) {
    return;
  }

  const accent = (posterUrl && posterColorCache.get(posterUrl)) || "#c084fc";
  const startDt = state.sessionStartedAt ? new Date(state.sessionStartedAt) : now;
  const stub = {
    id: `stub-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    tmdbId: tmdbId || null,
    jellyfinMediaId: jellyfinMediaId || null,
    title,
    year: year ? String(year) : null,
    posterUrl: posterUrl || null,
    accentColor: accent,
    watchedDate: dateStr,
    startTime: fmtClockShort(startDt),
    endTime: fmtClockShort(now),
    runtimeMinutes: runtimeMinutes || null,
    screenNumber: (list.length % 12) + 1,
    userRating: 0,
    note: "",
  };
  list.unshift(stub);
  if (list.length > 200) list.length = 200;
  invoke("update_ui_prefs", { prefs: state.config.ui }).catch(() => {});
  renderTicketStubs();
  showToast(`🎟 Ticket Stub saved for "${title}"`, "ok");
}

function hashStubSeed(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function formatTicketDate(isoDate) {
  if (!isoDate) return "TONIGHT";
  const parts = String(isoDate).split("-");
  if (parts.length !== 3) return String(isoDate).toUpperCase();
  const months = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
  const mIdx = Math.max(0, Math.min(11, Number(parts[1]) - 1));
  return `${months[mIdx]} ${parts[2]}, ${parts[0]}`;
}

function buildStubBarcodeSvg(seed) {
  // Deterministic crisp 1D cinema ticket barcode SVG
  let x = 0;
  const rects = [];
  let s = seed || 1337;
  while (x < 68) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    const barW = (s % 3) + 1;
    const gapW = ((s >>> 4) % 2) + 1;
    if (x + barW <= 68) {
      rects.push(`<rect x="${x}" y="0" width="${barW}" height="18" rx="0.3" />`);
    }
    x += barW + gapW;
  }
  return `<svg class="fs-stub-barcode-svg" viewBox="0 0 68 18" preserveAspectRatio="none" aria-hidden="true">${rects.join("")}</svg>`;
}

function renderDockRecentStub() {
  const host = document.getElementById("dockRecentStubHost");
  const allBtn = document.getElementById("btnDockAllStubs");
  if (!host) return;
  const list = getTicketStubs();
  if (allBtn) allBtn.textContent = `All (${list.length})`;
  if (list.length === 0) {
    host.innerHTML = `<div class="fs-empty-hint" style="padding: 6px 0;">Finish a movie to mint your first stub.</div>`;
    return;
  }
  const latest = list[0];
  const accent = latest.accentColor || "#a855f7";
  const rows = "ABCDEFGHJKLM";
  const seed = hashStubSeed(latest.id || latest.title || "finseerr");
  const rowLetter = rows[seed % rows.length];
  const seatNum = String((seed % 18) + 1).padStart(2, "0");
  const screenNum = String(latest.screenNumber || ((seed % 12) + 1)).padStart(2, "0");
  const dateLabel = formatTicketDate(latest.watchedDate);
  const meta = [dateLabel, latest.userRating ? `★ ${latest.userRating}/5` : ""]
    .filter(Boolean)
    .join(" · ");
  host.innerHTML = "";
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "fs-dock-stub-mini";
  btn.style.setProperty("--stub-accent", accent);
  btn.innerHTML = `
    <div class="fs-dock-stub-poster-bleed">
      ${latest.posterUrl ? `<img src="${esc(latest.posterUrl)}" alt="${esc(latest.title)}" loading="lazy" decoding="async" />` : ""}
      <div class="fs-dock-stub-poster-fade" aria-hidden="true"></div>
    </div>
    <div class="fs-dock-stub-info">
      <div class="fs-dock-stub-eyebrow">FINSEERR CINEMA</div>
      <div class="fs-dock-stub-title">${esc(latest.title)}</div>
      <div class="fs-dock-stub-meta">${esc(meta)}</div>
    </div>
    <div class="fs-dock-stub-tear">
      <span class="fs-dock-stub-seat">${rowLetter}${seatNum}</span>
      <span class="fs-dock-stub-scr">SCR ${screenNum}</span>
    </div>
  `;
  attachResilientImage(btn.querySelector("img"), latest.title);
  btn.addEventListener("click", () => {
    selectView("stubs");
    renderTicketStubs();
  });
  host.appendChild(btn);
}

function renderTicketStubs() {
  renderDockRecentStub();
  const grid = document.getElementById("finderStubsGrid");
  const countEl = document.getElementById("finderStubsCount");
  if (!grid || !countEl) return;

  const list = getTicketStubs();
  countEl.textContent = `${list.length} stub${list.length === 1 ? "" : "s"}`;
  updateTopbarTelemetry();
  if (list.length === 0) {
    grid.innerHTML = `<div class="fs-finder-empty" style="grid-column: 1 / -1;"><div class="ui-card-title">No Ticket Stubs Yet</div><div class="ui-row-desc">Finish a movie (or click <strong>🎟 Save Stub</strong> on any movie's detail page) to start your movie-night scrapbook.</div></div>`;
    return;
  }

  grid.innerHTML = "";
  const frag = document.createDocumentFragment();
  const rows = "ABCDEFGHJKLM";
  for (const stub of list) {
    const seed = hashStubSeed(stub.id || stub.title || "finseerr");
    const rowLetter = rows[seed % rows.length];
    const seatNum = String((seed % 18) + 1).padStart(2, "0");
    const screenNum = String(stub.screenNumber || ((seed % 12) + 1)).padStart(2, "0");
    const serial = String(100000 + (seed % 899999));

    const card = document.createElement("div");
    card.className = "fs-stub-card";
    if (stub.accentColor) card.style.setProperty("--stub-accent", stub.accentColor);
    const starsHtml = [1, 2, 3, 4, 5]
      .map(
        (n) =>
          `<button type="button" class="fs-stub-star${(stub.userRating || 0) >= n ? " is-lit" : ""}" data-star="${n}" aria-label="Rate ${n} stars">★</button>`
      )
      .join("");

    const compactTime = (stub.startTime || "")
      .replace(/\s*PM$/i, "p")
      .replace(/\s*AM$/i, "a");
    const subParts = [
      stub.runtimeMinutes ? `${stub.runtimeMinutes} MIN` : "",
      formatTicketDate(stub.watchedDate),
    ].filter(Boolean);

    card.innerHTML = `
      <div class="fs-stub-poster-bleed">
        ${stub.posterUrl ? `<img src="${esc(stub.posterUrl)}" alt="${esc(stub.title)}" loading="lazy" decoding="async" />` : `<div class="fs-poster-fallback">${esc(stub.title)}</div>`}
        <div class="fs-stub-poster-fade" aria-hidden="true"></div>
        ${stub.year ? `<span class="fs-stub-poster-year">${esc(stub.year)}</span>` : ""}
      </div>
      <div class="fs-stub-body">
        <div class="fs-stub-top">
          <div class="fs-stub-eyebrow-row">
            <span class="fs-stub-cinema">FINSEERR CINEMA</span>
            <div class="fs-stub-stars">${starsHtml}</div>
          </div>
          <div class="fs-stub-title" title="${esc(stub.title)}">${esc(stub.title)}</div>
          <div class="fs-stub-subline">${subParts.map((p) => `<span>${esc(p)}</span>`).join("")}</div>
        </div>
        <div class="fs-stub-seat-strip">
          <div class="fs-stub-seat-cell"><span>SCR</span><strong>${screenNum}</strong></div>
          <div class="fs-stub-seat-cell"><span>ROW</span><strong>${rowLetter}</strong></div>
          <div class="fs-stub-seat-cell"><span>SEAT</span><strong>${seatNum}</strong></div>
          <div class="fs-stub-seat-cell"><span>TIME</span><strong>${esc(compactTime || "--")}</strong></div>
        </div>
      </div>
      <div class="fs-stub-tear">
        <button type="button" class="fs-stub-del" data-role="del-stub" title="Remove ticket stub" aria-label="Remove ticket stub">✕</button>
        <div class="fs-stub-admit">ADMIT ONE</div>
        <div class="fs-stub-tear-seat">${screenNum} · ${rowLetter}${seatNum}</div>
        <div class="fs-stub-barcode-wrap">
          ${buildStubBarcodeSvg(seed)}
          <span class="fs-stub-serial">№ ${serial}</span>
        </div>
      </div>
    `;
    attachResilientImage(card.querySelector("img"), stub.title);
    card.querySelectorAll(".fs-stub-star").forEach((sBtn) => {
      sBtn.addEventListener("click", () => {
        const val = Number(sBtn.dataset.star);
        stub.userRating = stub.userRating === val ? 0 : val;
        invoke("update_ui_prefs", { prefs: state.config.ui }).catch(() => {});
        renderTicketStubs();
      });
    });
    card.querySelector('[data-role="del-stub"]')?.addEventListener("click", () => {
      const idx = list.findIndex((x) => x.id === stub.id);
      if (idx >= 0) {
        list.splice(idx, 1);
        invoke("update_ui_prefs", { prefs: state.config.ui }).catch(() => {});
        renderTicketStubs();
      }
    });
    frag.appendChild(card);
  }
  grid.appendChild(frag);
}

// ============================================================================
// Incremental Card Appending & Rendering (Library, Discover, Requests, Dock)
// ============================================================================
let hoverFocusTimer = null;
function scheduleHoverFocus(item) {
  if (!item || state.selectedItem?.key === item.key) return;
  if (hoverFocusTimer) clearTimeout(hoverFocusTimer);
  hoverFocusTimer = setTimeout(() => {
    hoverFocusTimer = null;
    selectInspectorItem(item);
  }, 75);
}
function cancelHoverFocus() {
  if (hoverFocusTimer) {
    clearTimeout(hoverFocusTimer);
    hoverFocusTimer = null;
  }
}

function createPosterCardElement(raw, source, parentReactiveCard) {
  const item = { ...raw, source };
  const jfId = resolveJellyfinId(item);
  const badge = statusLabel(item.mediaStatus, jfId);
  const key = source === "jellyfin" ? `jf:${item.id}` : `tmdb:${item.mediaType}:${item.tmdbId}`;
  const isSelected = state.selectedItem?.key === key;
  const hasProgress = item.playedPercentage > 1 && item.playedPercentage < 96;

  const isCollection = item.mediaType === "collection";
  const card = document.createElement("button");
  card.type = "button";
  card.className = `fs-media-card hi-card-interactive${isSelected ? " is-selected" : ""}${isCollection ? " is-collection" : ""}`;
  card.dataset.role = "media-card";
  card.dataset.itemKey = key;
  card.dataset.status = hasProgress ? "progress" : badge?.statusKey || "neutral";

  const progressHtml = hasProgress
    ? `<div class="fs-progress-track"><div class="fs-progress-fill" style="width:${item.playedPercentage.toFixed(1)}%"></div></div>`
    : "";

  const phStatus = window.phIcon || (() => "");
  const badgeHtml = isCollection
    ? `<span class="fs-badge purple is-icon-only" title="${esc(item.subtitle || "Box Set")}" aria-label="${esc(item.subtitle || "Box Set")}">${phStatus("folders", "fill", 14)}</span>`
    : badge
    ? `<span class="fs-badge ${badge.cls} is-icon-only" title="${esc(badge.text === "Partial" ? "Partially Available" : badge.text)}" aria-label="${esc(badge.text)}">${phStatus(badge.icon, badge.weight, 14)}</span>`
    : "<span></span>";
  const typeTag = `<span class="fs-badge is-poster-type">${
    isCollection ? "Collection" : item.mediaType === "tv" ? "Series" : "Movie"
  }</span>`;

  const posterHtml = item.posterUrl
    ? `<img src="${esc(item.posterUrl)}" alt="${esc(item.title)}" loading="lazy" decoding="async" />`
    : `<div class="fs-poster-fallback">${esc(item.title)}</div>`;

  const leftMeta = item.year ? String(item.year) : item.subtitle || "";
  const rightMeta =
    typeof item.rating === "number" && item.rating > 0 ? `★ ${item.rating.toFixed(1)}` : "";

  card.innerHTML = `
    <div class="fs-poster-box">
      <div class="fs-poster-art">${posterHtml}</div>
      <div class="fs-badge-row">${badgeHtml}${typeTag}</div>
    </div>
    <div class="fs-poster-foot">
      <div class="fs-media-title">${esc(item.title)}</div>
      <div class="fs-media-meta"><span>${esc(leftMeta)}</span><span>${esc(rightMeta)}</span></div>
      ${progressHtml}
    </div>
  `;

  wireMovieCardInteractions(card, item, parentReactiveCard);

  card.addEventListener("pointerenter", () => scheduleHoverFocus({ ...item, key }));
  card.addEventListener("pointerleave", cancelHoverFocus);
  card.addEventListener("click", () => {
    cancelHoverFocus();
    if (isCollection) {
      openCollectionView(item);
    } else {
      openMediaDetail({ ...item, key });
    }
  });
  return card;
}

function appendPosterCards(container, items, source, parentReactiveCard) {
  const frag = document.createDocumentFragment();
  for (const raw of items) {
    frag.appendChild(createPosterCardElement(raw, source, parentReactiveCard));
  }
  container.appendChild(frag);
}

function renderFullPosterGrid(container, items, source) {
  container.innerHTML = "";
  const parentReactiveCard = container.closest(".fs-reactive-card");
  if (parentReactiveCard) {
    delete parentReactiveCard.dataset.restingGlow;
  }
  if (!items || items.length === 0) {
    container.innerHTML = `<div class="fs-empty-hint">No matching titles found.</div>`;
    return;
  }
  appendPosterCards(container, items, source, parentReactiveCard);
}

function createRequestRowElement(req) {
  const item = { ...req, source: "seerr", key: `req:${req.requestId}` };
  const jfId = resolveJellyfinId(item);
  const badge = statusLabel(req.mediaStatus, jfId) || { text: "Requested", cls: "is-pending" };

  const row = document.createElement("div");
  row.className = "fs-req-row";
  row.dataset.role = "request-row";

  const posterHtml = req.posterUrl
    ? `<img src="${esc(req.posterUrl)}" alt="${esc(req.title)}" loading="lazy" decoding="async" />`
    : `<div class="fs-poster-fallback">${esc(req.mediaType.toUpperCase())}</div>`;

  row.innerHTML = `
    <div class="fs-req-thumb">${posterHtml}</div>
    <div class="fs-req-info">
      <div class="fs-media-title">${esc(req.title)}${req.year ? ` (${esc(req.year)})` : ""}</div>
      <div class="fs-media-meta">Requested by ${esc(req.requestedBy)} · ${req.mediaType === "tv" ? "Series" : "Movie"}${req.is4k ? " · 4K" : ""}</div>
    </div>
    <div class="fs-req-actions">
      <span class="fs-badge ${badge.cls}">${esc(badge.text)}</span>
      ${jfId ? `<button type="button" class="ui-btn ui-btn--sm is-accent" data-role="play-req">Play</button>` : ""}
    </div>
  `;

  attachResilientImage(row.querySelector("img"), req.mediaType.toUpperCase());

  row.addEventListener("pointerenter", () => {
    scheduleHoverFocus(item);
    if (req.posterUrl) {
      getPosterColor(req.posterUrl).then((color) => {
        const reqCard = document.getElementById("requestsCard");
        if (color && row.matches(":hover") && reqCard) {
          applyReactiveCardGlow(reqCard, color);
        }
      });
    }
  });
  row.addEventListener("pointerleave", cancelHoverFocus);

  row.addEventListener("click", (e) => {
    if (e.target.closest('[data-role="play-req"]')) {
      e.stopPropagation();
      playJellyfinItem(jfId, {
        mediaType: req.mediaType,
        title: req.title,
        year: req.year ? Number(req.year) : undefined,
        tmdbId: req.tmdbId,
      });
      return;
    }
    openMediaDetail(item);
  });
  return row;
}

function renderContinueHero() {
  const sec = document.getElementById("continueHeroSection");
  const rail = document.getElementById("continueHeroRail");
  const countBadge = document.getElementById("continueHeroCount");
  if (!sec || !rail || !countBadge) return;

  const items = state.continueWatching.slice(0, 6);
  if (items.length === 0) {
    sec.hidden = true;
    rail.innerHTML = "";
    return;
  }

  sec.hidden = false;
  countBadge.textContent = `${state.continueWatching.length} active`;
  rail.innerHTML = "";
  const frag = document.createDocumentFragment();
  for (const item of items) {
    const pct = Math.min(100, Math.max(2, Math.round(item.playedPercentage || 0)));
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "fs-continue-chip";
    chip.innerHTML = `
      <div class="fs-continue-thumb">
        ${item.posterUrl ? `<img src="${esc(item.posterUrl)}" alt="${esc(item.title)}" loading="lazy" decoding="async" />` : `<div class="fs-poster-fallback">${esc((item.title || "?").slice(0, 1))}</div>`}
      </div>
      <div class="fs-continue-info">
        <div class="fs-continue-title">${esc(item.title)}</div>
        <div class="fs-continue-sub">${esc(item.subtitle || "Resume")} · ${pct}%</div>
        <div class="fs-continue-bar"><div class="fs-continue-bar-fill" style="width:${pct}%"></div></div>
      </div>
    `;
    attachResilientImage(chip.querySelector("img"), item.title);
    chip.addEventListener("click", () =>
      playJellyfinItem(item.id, {
        mediaType: item.mediaType,
        title: item.title,
        year: item.year,
        tmdbId: item.tmdbId,
        serverId: item.serverId,
        explicitServerId: true,
        resumeSeconds: (item.playbackPositionTicks || 0) / 10_000_000,
      })
    );
    frag.appendChild(chip);
  }
  rail.appendChild(frag);
}

function renderDockQueues() {
  renderContinueHero();
  const cwList = document.getElementById("dockContinueList");
  const cwCount = document.getElementById("dockContinueCount");
  const cwSlice = state.continueWatching.slice(0, 5);
  cwCount.textContent = String(state.continueWatching.length);

  if (cwSlice.length === 0) {
    cwList.innerHTML = `<div class="fs-empty-hint" style="padding: 6px 0;">Nothing in progress yet.</div>`;
  } else {
    cwList.innerHTML = "";
    const frag = document.createDocumentFragment();
    for (const item of cwSlice) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "fs-dock-item";
      btn.dataset.role = "dock-cw-item";
      const pct = Math.round(item.playedPercentage || 0);
      btn.innerHTML = `
        <div class="fs-dock-item-text">
          <div class="fs-dock-item-title">${esc(item.title)}</div>
          <div class="fs-dock-item-sub">${esc(item.subtitle || "Resume")} · ${pct}%</div>
        </div>
        <span class="fs-badge cyan">Play</span>
      `;
      btn.addEventListener("click", () =>
        playJellyfinItem(item.id, {
          mediaType: item.mediaType,
          title: item.title,
          year: item.year,
          tmdbId: item.tmdbId,
          serverId: item.serverId,
          explicitServerId: true,
          resumeSeconds: (item.playbackPositionTicks || 0) / 10_000_000,
        })
      );
      frag.appendChild(btn);
    }
    cwList.appendChild(frag);
  }

  const reqList = document.getElementById("dockRequestsList");
  const reqCount = document.getElementById("dockRequestsCount");
  const reqSlice = state.requestItems.slice(0, 5);
  reqCount.textContent = String(state.requestsTotal || state.requestItems.length);

  if (reqSlice.length === 0) {
    reqList.innerHTML = `<div class="fs-empty-hint" style="padding: 6px 0;">No Seerr requests loaded.</div>`;
  } else {
    reqList.innerHTML = "";
    const frag = document.createDocumentFragment();
    for (const req of reqSlice) {
      const item = { ...req, source: "seerr", key: `req:${req.requestId}` };
      const jfId = resolveJellyfinId(item);
      const badge = statusLabel(req.mediaStatus, jfId) || { text: "Pending", cls: "is-pending" };

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "fs-dock-item";
      btn.dataset.role = "dock-req-item";
      btn.innerHTML = `
        <div class="fs-dock-item-text">
          <div class="fs-dock-item-title">${esc(req.title)}</div>
          <div class="fs-dock-item-sub">${esc(req.requestedBy)}</div>
        </div>
        <span class="fs-badge ${badge.cls}">${jfId ? "Play" : esc(badge.text)}</span>
      `;
      btn.addEventListener("click", () => openMediaDetail(item));
      frag.appendChild(btn);
    }
    reqList.appendChild(frag);
  }
}

let lastSelectedCardEls = [];

function selectInspectorItem(item) {
  if (item && state.selectedItem?.key === item.key && document.getElementById("inspectorBody")?.children.length > 0) {
    return;
  }
  state.selectedItem = item;
  for (const prev of lastSelectedCardEls) {
    if (prev && prev.isConnected) prev.classList.remove("is-selected");
  }
  const safeKey = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(String(item.key || "")) : String(item.key || "").replace(/["\\]/g, "\\$&");
  lastSelectedCardEls = Array.from(document.querySelectorAll(`.fs-media-card[data-item-key="${safeKey}"]`));
  for (const el of lastSelectedCardEls) {
    el.classList.add("is-selected");
  }

  const body = document.getElementById("inspectorBody");
  const statusTag = document.getElementById("inspectorStatusTag");
  const inspectorCard = document.getElementById("dockInspectorSection");
  const jfId = resolveJellyfinId(item);
  const badge = statusLabel(item.mediaStatus, jfId);
  const hasProgress = item.playedPercentage > 1 && item.playedPercentage < 96;

  if (inspectorCard) {
    inspectorCard.classList.remove("glow-cyan", "glow-green", "glow-purple", "glow-amber");
    if (hasProgress || item.isPreshowPreview) inspectorCard.classList.add("glow-cyan");
    else if (jfId || item.mediaStatus === 5) inspectorCard.classList.add("glow-green");
    else if (item.mediaStatus === 4) inspectorCard.classList.add("glow-amber");
    else if (item.mediaStatus === 3 || item.mediaStatus === 2) inspectorCard.classList.add("glow-purple");
    else inspectorCard.classList.add("glow-cyan");
  }

  statusTag.className = `fs-badge ${
    hasProgress || item.isPreshowPreview ? "cyan" : badge?.cls || ""
  }`.trim();
  statusTag.textContent = item.isPreshowPreview
    ? jfId
      ? "Trailer · In library"
      : "Now previewing"
    : jfId
    ? "Available"
    : badge
    ? badge.text
    : "Not requested";

  const posterHtml = item.posterUrl
    ? `<img src="${esc(item.posterUrl)}" alt="${esc(item.title)}" loading="lazy" decoding="async" />`
    : `<div class="fs-poster-fallback">${esc(item.title)}</div>`;

  const metaParts = [];
  if (item.year) metaParts.push(item.year);
  if (item.mediaType) metaParts.push(item.mediaType === "tv" ? "Series" : "Movie");
  if (typeof item.rating === "number" && item.rating > 0) metaParts.push(`★ ${item.rating.toFixed(1)}`);

  body.innerHTML = `
    <div class="fs-inspector-hero">
      <div class="fs-inspector-poster">${posterHtml}</div>
      <div class="fs-inspector-meta">
        <div class="fs-inspector-title">${esc(item.title)}</div>
        <div class="fs-media-meta">${esc(metaParts.join(" · "))}</div>
        <div class="fs-inspector-overview">${esc(item.overview || "No synopsis available.")}</div>
      </div>
    </div>
    <div class="fs-inspector-actions" data-role="inspector-actions"></div>
  `;

  attachResilientImage(body.querySelector("img"), item.title);

  if (item.posterUrl) {
    const posterBox = body.querySelector(".fs-inspector-poster");
    const applyInspectorColor = (color) => {
      if (!color || state.selectedItem?.key !== item.key) return;
      if (posterBox) {
        posterBox.style.boxShadow = `0 0 16px -2px color-mix(in srgb, ${color} 52%, transparent), 0 5px 16px -3px color-mix(in srgb, ${color} 45%, transparent)`;
      }
    };
    if (posterColorCache.has(item.posterUrl)) {
      applyInspectorColor(posterColorCache.get(item.posterUrl));
    }
    getPosterColor(item.posterUrl).then(applyInspectorColor);
  }

  const actions = body.querySelector('[data-role="inspector-actions"]');

  if (jfId) {
    const resumeSec = (item.playbackPositionTicks || 0) / 10_000_000;
    const itemSources = resolveJellyfinSources(item);
    const hasResume = resumeSec > 15 || (item.playedPercentage > 1 && item.playedPercentage < 96);
    const baseHint = {
      mediaType: item.mediaType,
      title: item.title,
      year: item.year ? Number(item.year) : undefined,
      tmdbId: item.tmdbId,
      posterUrl: item.posterUrl,
      rating: item.rating,
      overview: item.overview,
      resumeSeconds: resumeSec,
      sources: itemSources,
      serverId: item.serverId,
    };

    const btnPlay = document.createElement("button");
    btnPlay.type = "button";
    btnPlay.className = "ui-btn is-accent";
    btnPlay.textContent = hasResume ? "▶ Resume" : "Play Now";
    btnPlay.addEventListener("click", () =>
      playJellyfinItem(jfId, {
        ...baseHint,
        forceFromStart: !hasResume ? true : false,
      })
    );
    actions.appendChild(btnPlay);

    if (hasResume) {
      const btnRestart = document.createElement("button");
      btnRestart.type = "button";
      btnRestart.className = "ui-btn";
      btnRestart.textContent = "From Start";
      btnRestart.addEventListener("click", () =>
        playJellyfinItem(jfId, {
          ...baseHint,
          forceFromStart: true,
        })
      );
      actions.appendChild(btnRestart);
    }

    const btnMpv = document.createElement("button");
    btnMpv.type = "button";
    btnMpv.className = "ui-btn";
    btnMpv.textContent = "Open in MPV";
    btnMpv.addEventListener("click", async () => {
      try {
        let targetId = jfId;
        let targetServerId = item.serverId || null;
        if (itemSources.length >= 2) {
          const picked = await promptChooseServer(item.title, itemSources);
          if (!picked) return;
          targetId = picked.itemId;
          targetServerId = picked.serverId;
        }
        const info = await invoke("jellyfin_playback_info", {
          itemId: targetId,
          serverId: targetServerId,
        });
        await invoke("open_in_mpv", {
          streamUrl: info.directUrl,
          title: info.title,
          startSeconds: info.resumeSeconds || 0,
        });
        showToast(`Launched MPV: ${info.title}`, "ok");
      } catch (err) {
        showToast(String(err), "danger");
      }
    });
    actions.appendChild(btnMpv);
  } else if (item.tmdbId && state.seerrConnected) {
    const canRequest = !item.mediaStatus || item.mediaStatus === 1;
    const btnReq = document.createElement("button");
    btnReq.type = "button";
    btnReq.className = `ui-btn ${canRequest ? "is-accent" : ""}`;
    btnReq.textContent = canRequest ? "Request HD" : badge?.text || "Requested";
    btnReq.disabled = !canRequest;
    if (canRequest) {
      btnReq.addEventListener("click", async () => {
        const target = await pickSeerrServerForRequest(item.title, false);
        if (target.cancelled) return;
        runButtonAction(
          btnReq,
          async () => {
            await invoke("seerr_request_media", {
              mediaType: item.mediaType || "movie",
              tmdbId: item.tmdbId,
              is4k: false,
              serverId: target.serverId,
            });
            seerrDetailCache.delete(`${item.mediaType || "movie"}:${item.tmdbId}`);
            showToast(`Requested "${item.title}" on ${target.serverName}`, "ok");
            await loadRequests(true);
          },
          { pendingLabel: "REQUESTING…", okLabel: "REQUESTED ✓" }
        );
      });
    }
    actions.appendChild(btnReq);

    if (canRequest) {
      const btn4k = document.createElement("button");
      btn4k.type = "button";
      btn4k.className = "ui-btn";
      btn4k.textContent = "Request 4K";
      btn4k.addEventListener("click", async () => {
        const target = await pickSeerrServerForRequest(item.title, true);
        if (target.cancelled) return;
        runButtonAction(
          btn4k,
          async () => {
            await invoke("seerr_request_media", {
              mediaType: item.mediaType || "movie",
              tmdbId: item.tmdbId,
              is4k: true,
              serverId: target.serverId,
            });
            seerrDetailCache.delete(`${item.mediaType || "movie"}:${item.tmdbId}`);
            showToast(`Requested 4K "${item.title}" on ${target.serverName}`, "ok");
            await loadRequests(true);
          },
          { pendingLabel: "REQUESTING…", okLabel: "REQUESTED ✓" }
        );
      });
      actions.appendChild(btn4k);
    }
  }
}

// ============================================================================
// Paginated Data Loading + Infinite Scroll Sentinels
// ============================================================================
function syncLibraryServerFilterDropdown() {
  const sel = document.getElementById("selLibraryServer");
  if (!sel) return;
  const enabled = getEnabledJellyfinServers();
  if (enabled.length < 2) {
    state.libraryServerFilter = "all";
    sel.hidden = true;
    sel.innerHTML = `<option value="all">All Servers</option>`;
    sel.value = "all";
    return;
  }
  const prev = state.libraryServerFilter || "all";
  sel.innerHTML = `<option value="all">All Servers (${enabled.length})</option>`;
  for (const srv of enabled) {
    const opt = document.createElement("option");
    opt.value = srv.id;
    opt.textContent = getServerDisplayName(srv);
    sel.appendChild(opt);
  }
  const valid = prev === "all" || enabled.some((s) => s.id === prev);
  state.libraryServerFilter = valid ? prev : "all";
  sel.value = state.libraryServerFilter;
  sel.hidden = false;
}

async function loadJellyfinHome() {
  syncLibraryServerFilterDropdown();
  try {
    const payload = await invoke("jellyfin_home");
    state.jellyfinConnected = true;
    state.continueWatching = payload.continueWatching || [];
    state.tmdbMap = payload.tmdbMap || {};
    state.tmdbSources = payload.tmdbSources || {};
    state.serverStatuses = payload.serverStatuses || [];
    updateTopbarTelemetry();
    renderDockQueues();
    await loadLibraryPage(true);
    // Warm server throughput cache silently in background so Auto quality & server picker are instant
    const enabledIds = getEnabledJellyfinServers().map((s) => s.id);
    if (enabledIds.length > 0) {
      measureServerSpeeds(enabledIds).catch(() => {});
    }
  } catch (_) {
    state.jellyfinConnected = false;
    state.serverStatuses = [];
    updateTopbarTelemetry();
    document.getElementById("libraryCountTag").textContent = "Not connected";
    document.getElementById("libraryGrid").innerHTML =
      `<div class="fs-empty-hint">Connect your Jellyfin server in Settings to browse and watch your library.</div>`;
  }
}

function renderLibraryActiveChips() {
  const badge = document.getElementById("libraryFilterBadge");
  let count = state.libraryGenres.length;
  if (state.librarySort !== "recent") count += 1;
  if (state.libraryUnwatched) count += 1;
  if (badge) {
    badge.hidden = count === 0;
    badge.textContent = String(count);
  }
}

function renderLibraryFilterPopover() {
  const pop = document.getElementById("libraryFilterPopover");
  if (!pop) return;
  const phG = window.phGenreIcon || (() => "");
  const prevScroll = pop.querySelector('[data-role="lib-pop-genres"]')?.scrollTop || 0;
  pop.innerHTML = `
    <div class="fs-popover-head">
      <span class="fs-popover-title">Library Genres</span>
      <span class="fs-popover-hint">Filter your Jellyfin catalog</span>
    </div>
    <div class="fs-popover-genre-grid hi-scroll" data-role="lib-pop-genres"></div>
    <div class="fs-popover-row fs-popover-row--two">
      <div class="fs-popover-field">
        <label>Sort By</label>
        <select class="ui-select" data-role="lib-pop-sort">
          <option value="recent"${state.librarySort === "recent" ? " selected" : ""}>Recently Added</option>
          <option value="title"${state.librarySort === "title" ? " selected" : ""}>Title (A–Z)</option>
          <option value="year"${state.librarySort === "year" ? " selected" : ""}>Release Year</option>
          <option value="rating"${state.librarySort === "rating" ? " selected" : ""}>Community Rating</option>
        </select>
      </div>
      <div class="fs-popover-field" style="justify-content:flex-end;">
        <label class="fs-popover-check" style="margin-bottom:5px;">
          <input type="checkbox" data-role="lib-pop-unwatched"${state.libraryUnwatched ? " checked" : ""} />
          <span>Unwatched only</span>
        </label>
      </div>
    </div>
    <div class="fs-popover-footer">
      <button type="button" class="ui-btn ui-btn--sm" data-role="lib-pop-clear">Reset</button>
      <button type="button" class="ui-btn ui-btn--sm is-accent" data-role="lib-pop-done">Done</button>
    </div>
  `;
  const clearActiveCollectionOrSearch = () => {
    if (state.activeCollection) closeCollectionView();
    if (state.librarySearchResults !== null) {
      state.librarySearchResults = null;
      state.libraryQuery = "";
      const inp = document.getElementById("librarySearchInput");
      if (inp) inp.value = "";
      const clr = document.getElementById("btnLibrarySearchClear");
      if (clr) clr.hidden = true;
    }
  };
  const grid = pop.querySelector('[data-role="lib-pop-genres"]');
  for (const g of LIBRARY_GENRE_TAGS) {
    const sel = state.libraryGenres.includes(g);
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `fs-popover-genre-btn${sel ? " is-active" : ""}`;
    btn.innerHTML = `${phG(g, sel, 13)}<span>${esc(g)}</span>`;
    btn.addEventListener("click", () => {
      if (state.libraryGenres.includes(g)) state.libraryGenres = state.libraryGenres.filter((x) => x !== g);
      else state.libraryGenres.push(g);
      clearActiveCollectionOrSearch();
      renderLibraryActiveChips();
      renderLibraryFilterPopover();
      loadLibraryPage(true);
    });
    grid.appendChild(btn);
  }
  grid.scrollTop = prevScroll;
  attachHumanScroll(grid);
  refreshHumanScroll(pop);
  pop.querySelector('[data-role="lib-pop-sort"]').addEventListener("change", (e) => {
    state.librarySort = e.target.value;
    clearActiveCollectionOrSearch();
    renderLibraryActiveChips();
    loadLibraryPage(true);
  });
  pop.querySelector('[data-role="lib-pop-unwatched"]').addEventListener("change", (e) => {
    state.libraryUnwatched = e.target.checked;
    clearActiveCollectionOrSearch();
    renderLibraryActiveChips();
    loadLibraryPage(true);
  });
  pop.querySelector('[data-role="lib-pop-clear"]').addEventListener("click", () => {
    state.libraryGenres = [];
    state.librarySort = "recent";
    state.libraryUnwatched = false;
    clearActiveCollectionOrSearch();
    renderLibraryActiveChips();
    renderLibraryFilterPopover();
    loadLibraryPage(true);
  });
  pop.querySelector('[data-role="lib-pop-done"]').addEventListener("click", () => {
    pop.hidden = true;
    document.getElementById("btnLibraryFilters")?.setAttribute("aria-expanded", "false");
  });
}

function renderDiscoverActiveChips() {
  const badge = document.getElementById("discoverFilterBadge");
  let count = state.discoverGenres.length + state.discoverEras.length;
  if (state.discoverMinRating > 0) count += 1;
  if (badge) {
    badge.hidden = count === 0;
    badge.textContent = String(count);
  }
}

function renderDiscoverFilterPopover() {
  const pop = document.getElementById("discoverFilterPopover");
  if (!pop) return;
  const phG = window.phGenreIcon || (() => "");
  const eraVal = state.discoverEras[0] || "";
  const prevScroll = pop.querySelector('[data-role="disc-pop-genres"]')?.scrollTop || 0;
  pop.innerHTML = `
    <div class="fs-popover-head">
      <span class="fs-popover-title">Discover Genres &amp; Sub-Genres</span>
      <span class="fs-popover-hint">Browse cards by genre, era &amp; rating</span>
    </div>
    <div class="fs-popover-genre-grid hi-scroll" data-role="disc-pop-genres"></div>
    <div class="fs-popover-row fs-popover-row--two">
      <div class="fs-popover-field">
        <label>Era / Decade</label>
        <select class="ui-select" data-role="disc-pop-era">
          <option value="">Any Era</option>
          ${FINDER_VIBE_TAGS.filter((t) => t !== "Acclaimed (7.5+)").map((e) => `<option value="${esc(e)}"${eraVal === e ? " selected" : ""}>${esc(e)}</option>`).join("")}
        </select>
      </div>
      <div class="fs-popover-field">
        <label>Min Rating</label>
        <select class="ui-select" data-role="disc-pop-rating">
          <option value="0"${state.discoverMinRating === 0 ? " selected" : ""}>Any Rating</option>
          <option value="7"${state.discoverMinRating === 7 ? " selected" : ""}>★ 7.0+</option>
          <option value="7.5"${state.discoverMinRating === 7.5 ? " selected" : ""}>★ 7.5+</option>
          <option value="8"${state.discoverMinRating === 8 ? " selected" : ""}>★ 8.0+</option>
        </select>
      </div>
    </div>
    <div class="fs-popover-footer">
      <button type="button" class="ui-btn ui-btn--sm" data-role="disc-pop-clear">Reset</button>
      <button type="button" class="ui-btn ui-btn--sm is-accent" data-role="disc-pop-done">Done</button>
    </div>
  `;
  const grid = pop.querySelector('[data-role="disc-pop-genres"]');
  for (const g of FINDER_GENRE_TAGS) {
    const sel = state.discoverGenres.includes(g);
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `fs-popover-genre-btn${sel ? " is-active" : ""}`;
    btn.innerHTML = `${phG(g, sel, 13)}<span>${esc(g)}</span>`;
    btn.addEventListener("click", () => {
      if (state.discoverGenres.includes(g)) state.discoverGenres = state.discoverGenres.filter((x) => x !== g);
      else state.discoverGenres.push(g);
      renderDiscoverActiveChips();
      renderDiscoverFilterPopover();
      loadDiscover(true);
    });
    grid.appendChild(btn);
  }
  grid.scrollTop = prevScroll;
  attachHumanScroll(grid);
  refreshHumanScroll(pop);
  pop.querySelector('[data-role="disc-pop-era"]').addEventListener("change", (e) => {
    state.discoverEras = e.target.value ? [e.target.value] : [];
    renderDiscoverActiveChips();
    loadDiscover(true);
  });
  pop.querySelector('[data-role="disc-pop-rating"]').addEventListener("change", (e) => {
    state.discoverMinRating = Number(e.target.value) || 0;
    renderDiscoverActiveChips();
    loadDiscover(true);
  });
  pop.querySelector('[data-role="disc-pop-clear"]').addEventListener("click", () => {
    state.discoverGenres = [];
    state.discoverEras = [];
    state.discoverMinRating = 0;
    renderDiscoverActiveChips();
    renderDiscoverFilterPopover();
    loadDiscover(true);
  });
  pop.querySelector('[data-role="disc-pop-done"]').addEventListener("click", () => {
    pop.hidden = true;
    document.getElementById("btnDiscoverFilters")?.setAttribute("aria-expanded", "false");
  });
}

async function openCollectionView(collectionItem) {
  const banner = document.getElementById("collectionBanner");
  const titleEl = document.getElementById("collectionBannerTitle");
  const countEl = document.getElementById("collectionBannerCount");
  const grid = document.getElementById("libraryGrid");
  if (!banner || !grid) return;

  state.activeCollection = collectionItem;
  state.librarySearchResults = [];
  if (titleEl) titleEl.textContent = collectionItem.title || "Collection";
  if (countEl) countEl.textContent = "Loading…";
  banner.hidden = false;
  grid.innerHTML = `<div class="fs-empty-hint">Loading collection titles…</div>`;

  try {
    const items = await invoke("jellyfin_collection_items", {
      collectionId: collectionItem.id,
      serverId: collectionItem.serverId || null,
    });
    if (state.activeCollection?.id !== collectionItem.id) return;
    const list = items || [];
    state.librarySearchResults = list;
    if (countEl) countEl.textContent = `${list.length} title${list.length === 1 ? "" : "s"}`;
    document.getElementById("libraryCountTag").textContent = `${collectionItem.title} · ${list.length} titles`;
    renderFullPosterGrid(grid, list, "jellyfin");
    const sc = document.getElementById("mainWorkspace");
    if (sc && state.activeView === "home") sc.scrollTop = 0;
    refreshHumanScroll();
  } catch (err) {
    if (state.activeCollection?.id !== collectionItem.id) return;
    showToast(`Failed to open collection: ${err}`, "danger");
    closeCollectionView();
  }
}

function closeCollectionView() {
  state.activeCollection = null;
  state.librarySearchResults = null;
  const banner = document.getElementById("collectionBanner");
  if (banner) banner.hidden = true;
}

async function loadLibraryPage(reset = false) {
  if (state.librarySearchResults !== null) return;
  if (!reset && (state.libraryLoadingMore || !state.libraryHasMore)) return;

  const gen = reset ? ++state.libraryGen : state.libraryGen;
  const startIndex = reset ? 0 : state.library.length;
  state.libraryLoadingMore = true;
  const sentinel = document.getElementById("librarySentinel");
  if (sentinel) sentinel.textContent = "Loading…";

  try {
    const page = await invoke("jellyfin_library_page", {
      mediaFilter: state.libraryFilter,
      startIndex,
      limit: LIB_PAGE_SIZE,
      genres: state.libraryGenres.length ? state.libraryGenres : null,
      sortBy: state.librarySort,
      unwatchedOnly: state.libraryUnwatched,
      serverFilter: state.libraryServerFilter !== "all" ? state.libraryServerFilter : null,
    });
    if (gen !== state.libraryGen) return;

    state.jellyfinConnected = true;
    state.libraryTotal = page.totalCount;
    state.libraryHasMore = page.hasMore;
    updateTopbarTelemetry();

    const grid = document.getElementById("libraryGrid");
    const cardSection = document.getElementById("libraryCard");
    if (reset) {
      state.library = page.items || [];
      renderFullPosterGrid(grid, state.library, "jellyfin");
      const sc = document.getElementById("mainWorkspace");
      if (sc && state.activeView === "home") sc.scrollTop = 0;
    } else {
      const added = page.items || [];
      state.library.push(...added);
      appendPosterCards(grid, added, "jellyfin", cardSection);
    }

    document.getElementById("libraryCountTag").textContent =
      `${state.library.length} of ${state.libraryTotal} titles`;
    refreshHumanScroll();
  } catch (_) {
    if (gen !== state.libraryGen) return;
    if (reset) {
      state.libraryHasMore = false;
    }
  } finally {
    if (gen === state.libraryGen) {
      state.libraryLoadingMore = false;
      if (sentinel) sentinel.textContent = "";
    }
  }
}

async function loadDiscover(reset = false) {
  if (state.isDiscoverSearch) return;
  if (!reset && (state.discoverLoadingMore || !state.discoverHasMore)) return;

  const gen = reset ? ++state.discoverGen : state.discoverGen;
  const nextPage = reset ? 1 : state.discoverPage + 1;
  state.discoverLoadingMore = true;
  const sentinel = document.getElementById("discoverSentinel");
  if (sentinel) sentinel.textContent = "Loading…";

  try {
    const res = await invoke("seerr_discover", {
      category: state.discoverCategory,
      page: nextPage,
      genres: state.discoverGenres.length ? state.discoverGenres : null,
      eras: state.discoverEras.length ? state.discoverEras : null,
      minRating: state.discoverMinRating > 0 ? state.discoverMinRating : null,
    });
    if (gen !== state.discoverGen) return;

    state.seerrConnected = true;
    state.discoverLoadedOnce = true;
    state.discoverPage = res.page;
    state.discoverHasMore = res.hasMore;
    updateTopbarTelemetry();

    const grid = document.getElementById("discoverGrid");
    const cardSection = document.getElementById("discoverCard");
    if (reset) {
      state.discoverItems = res.items || [];
      renderFullPosterGrid(grid, state.discoverItems, "seerr");
      const sc = document.getElementById("mainWorkspace");
      if (sc && state.activeView === "discover") sc.scrollTop = 0;
    } else {
      const added = res.items || [];
      state.discoverItems.push(...added);
      appendPosterCards(grid, added, "seerr", cardSection);
    }
    const catName =
      state.discoverCategory === "tv"
        ? "Series"
        : state.discoverCategory.charAt(0).toUpperCase() + state.discoverCategory.slice(1);
    document.getElementById("discoverTag").textContent =
      `${catName} · ${state.discoverItems.length} loaded`;
    refreshHumanScroll();
  } catch (_) {
    if (gen !== state.discoverGen) return;
    if (reset) {
      state.seerrConnected = false;
      updateTopbarTelemetry();
      document.getElementById("discoverGrid").innerHTML =
        `<div class="fs-empty-hint">Connect Seerr (Jellyseerr / Overseerr) in Settings to browse &amp; request titles.</div>`;
    }
  } finally {
    if (gen === state.discoverGen) {
      state.discoverLoadingMore = false;
      if (sentinel) sentinel.textContent = "";
    }
  }
}

async function loadRequests(reset = false) {
  if (!reset && (state.requestsLoadingMore || !state.requestsHasMore)) return;

  const gen = reset ? ++state.requestsGen : state.requestsGen;
  const skip = reset ? 0 : state.requestItems.length;
  state.requestsLoadingMore = true;
  const sentinel = document.getElementById("requestsSentinel");
  if (sentinel) sentinel.textContent = "Loading…";

  try {
    const res = await invoke("seerr_requests", {
      filter: state.requestsFilter,
      skip,
      take: REQ_PAGE_SIZE,
    });
    if (gen !== state.requestsGen) return;

    state.seerrConnected = true;
    state.requestsLoadedOnce = true;
    state.requestsTotal = res.totalResults;
    state.requestsHasMore = res.hasMore;
    updateTopbarTelemetry();

    const list = document.getElementById("requestsList");
    if (reset) {
      state.requestItems = res.items || [];
      list.innerHTML = "";
      if (state.requestItems.length === 0) {
        list.innerHTML = `<div class="fs-empty-hint">No requests match this filter.</div>`;
      } else {
        const frag = document.createDocumentFragment();
        for (const r of state.requestItems) frag.appendChild(createRequestRowElement(r));
        list.appendChild(frag);
      }
      const sc = document.getElementById("mainWorkspace");
      if (sc && state.activeView === "requests") sc.scrollTop = 0;
      renderDockQueues();
    } else {
      const added = res.items || [];
      state.requestItems.push(...added);
      const frag = document.createDocumentFragment();
      for (const r of added) frag.appendChild(createRequestRowElement(r));
      list.appendChild(frag);
    }

    document.getElementById("requestsTag").textContent =
      `${state.requestItems.length} of ${state.requestsTotal} requests`;
    refreshHumanScroll();
  } catch (_) {
    if (gen !== state.requestsGen) return;
    if (reset) {
      state.seerrConnected = false;
      updateTopbarTelemetry();
      document.getElementById("requestsList").innerHTML =
        `<div class="fs-empty-hint">Connect Seerr in Settings to view your requested movies and shows.</div>`;
    }
  } finally {
    if (gen === state.requestsGen) {
      state.requestsLoadingMore = false;
      if (sentinel) sentinel.textContent = "";
    }
  }
}

function setupInfiniteScrollSentinels() {
  if (typeof IntersectionObserver === "undefined") return;
  const root = document.getElementById("mainWorkspace");
  if (!root) return;

  const bindSentinel = (sentinelId, expectedView, onMore) => {
    const sentinel = document.getElementById(sentinelId);
    if (!sentinel) return;
    const obs = new IntersectionObserver(
      (entries) => {
        if (state.activeView === expectedView && entries.some((e) => e.isIntersecting)) {
          onMore();
        }
      },
      { root, rootMargin: "340px" }
    );
    obs.observe(sentinel);
  };

  bindSentinel("librarySentinel", "home", () => loadLibraryPage(false));
  bindSentinel("discoverSentinel", "discover", () => loadDiscover(false));
  bindSentinel("requestsSentinel", "requests", () => loadRequests(false));
}

// ============================================================================
// Cinema HLS + Direct Video Player Engine (Quality, Audio, CC, Scrubber)
// ============================================================================
const videoEl = document.getElementById("videoEl");
const trailerAudioEl = document.getElementById("trailerAudioEl");
const preloadVideoEl = document.getElementById("preloadVideoEl");
const preloadAudioEl = document.getElementById("preloadAudioEl");
const playerStage = document.getElementById("playerStage");
const playerEmpty = document.getElementById("playerEmpty");
const timelineBar = document.getElementById("timelineBar");
const timelineBuffer = document.getElementById("timelineBuffer");
const timelineFill = document.getElementById("timelineFill");
const timelineThumb = document.getElementById("timelineThumb");
const timelineTooltip = document.getElementById("timelineTooltip");
const timeReadout = document.getElementById("timeReadout");
const ccPopover = document.getElementById("ccPopover");
const gearPopover = document.getElementById("gearPopover");
const captionLayer = document.getElementById("captionLayer");
const captionText = document.getElementById("captionText");

// Dedicated native TextTrack used ONLY while in OS Picture-in-Picture so subtitles render inside floating PiP windows!
let nativePipTrack = null;

function ensureNativePipSubtitleTrack() {
  if (nativePipTrack) return nativePipTrack;
  try {
    nativePipTrack = videoEl.addTextTrack("subtitles", "FinSeerr Subtitles", "en");
    nativePipTrack.mode = "hidden";
  } catch (_) {
    nativePipTrack = null;
  }
  return nativePipTrack;
}

function syncNativePipSubtitles() {
  const tr = ensureNativePipSubtitleTrack();
  if (!tr) return;
  while (tr.cues && tr.cues.length > 0) {
    try {
      tr.removeCue(tr.cues[0]);
    } catch (_) {
      break;
    }
  }
  if (state.selectedSubtitleIndex >= 0 && state.vttCues.length > 0) {
    const CueCtor = window.VTTCue || window.TextTrackCue;
    const offsetSec = Number(state.config?.ui?.subtitleOffsetMs ?? 0) / 1000;
    if (CueCtor) {
      for (const c of state.vttCues) {
        try {
          if (c.end + offsetSec <= 0) continue;
          const start = Math.max(0, c.start + offsetSec);
          const end = Math.max(start + 0.05, c.end + offsetSec);
          tr.addCue(new CueCtor(start, end, c.text));
        } catch (_) {}
      }
    }
    tr.mode = state.isPipActive ? "showing" : "hidden";
  } else {
    tr.mode = "disabled";
  }
}

function syncPipUI(active) {
  state.isPipActive = Boolean(active);
  document.getElementById("btnPlayerPip")?.classList.toggle("is-active", state.isPipActive);
  const curtain = document.getElementById("pipCurtain");
  if (curtain) {
    curtain.hidden = !state.isPipActive;
  }
  const tr = nativePipTrack;
  if (tr) {
    tr.mode = state.isPipActive && state.selectedSubtitleIndex >= 0 && state.vttCues.length > 0 ? "showing" : "hidden";
  }
  if (state.isPipActive) {
    captionLayer.hidden = true;
  } else {
    updateCaptionsAtTime(videoEl.currentTime || 0);
  }
}

async function exitNativePip() {
  try {
    if (document.pictureInPictureElement) {
      await document.exitPictureInPicture();
    } else if (
      typeof videoEl.webkitSetPresentationMode === "function" &&
      videoEl.webkitPresentationMode === "picture-in-picture"
    ) {
      videoEl.webkitSetPresentationMode("inline");
    }
  } catch (_) {}
  syncPipUI(false);
}

async function toggleNativePip() {
  if (!state.nowPlaying || videoEl.readyState < 1) {
    showToast("Start a movie or episode first to pop out Picture-in-Picture", "warn");
    return;
  }
  try {
    // If currently in Compact Window Mode, expand back to Full Window so user can browse while PiP floats!
    if (state.windowMode === "compact" && !state.isPipActive) {
      await setWindowMode("full");
    }
    if (document.pictureInPictureElement) {
      await document.exitPictureInPicture();
      return;
    }
    if (
      typeof videoEl.webkitSupportsPresentationMode === "function" &&
      videoEl.webkitSupportsPresentationMode("picture-in-picture")
    ) {
      syncNativePipSubtitles();
      const next =
        videoEl.webkitPresentationMode === "picture-in-picture" ? "inline" : "picture-in-picture";
      videoEl.webkitSetPresentationMode(next);
      return;
    }
    if (document.pictureInPictureEnabled && typeof videoEl.requestPictureInPicture === "function") {
      syncNativePipSubtitles();
      await videoEl.requestPictureInPicture();
      return;
    }
    showToast("Picture-in-Picture is not supported by this system WebView", "warn");
  } catch (err) {
    showToast(`Picture-in-Picture unavailable: ${err?.message || err}`, "warn");
  }
}

function getEffectiveDuration() {
  const vd = videoEl.duration;
  const metaDur = state.nowPlaying?.runtimeSeconds || 0;
  if (Number.isFinite(vd) && vd > 1) {
    if (metaDur > 60 && vd < metaDur * 0.5) return metaDur;
    return vd;
  }
  return metaDur;
}

function hidePlayerControlsImmediate() {
  clearTimeout(state.controlsHideTimer);
  playerStage.classList.remove("is-controls-visible");
}

function revealPlayerControls() {
  if (cinemaCurtainActive) return;
  playerStage.classList.add("is-controls-visible");
  playerStage.classList.remove("is-idle-cursor");
  clearTimeout(state.controlsHideTimer);
  if (!videoEl.paused && ccPopover.hidden && gearPopover.hidden) {
    state.controlsHideTimer = setTimeout(() => {
      if (!videoEl.paused && ccPopover.hidden && gearPopover.hidden && !state.isScrubbing) {
        playerStage.classList.remove("is-controls-visible");
        playerStage.classList.add("is-idle-cursor");
      }
    }, 2400);
  }
}

function closePlayerPopovers() {
  ccPopover.hidden = true;
  gearPopover.hidden = true;
  document.getElementById("btnCcMenu").classList.remove("is-active");
  document.getElementById("btnGearMenu").classList.remove("is-active");
}

function updatePlayPauseUI() {
  const isPlaying = !videoEl.paused && !videoEl.ended;
  playerStage.classList.toggle("is-playing", isPlaying);
  playerStage.classList.toggle("is-paused", !isPlaying);
  if (!isPlaying) {
    revealPlayerControls();
  }
}

function updateVolumeUI() {
  const muted = videoEl.muted || videoEl.volume === 0;
  if (trailerAudioEl) {
    trailerAudioEl.muted = videoEl.muted;
    trailerAudioEl.volume = videoEl.volume;
  }
  document.getElementById("volIconOn").hidden = muted;
  document.getElementById("volIconMute").hidden = !muted;
  const slider = document.getElementById("volumeSlider");
  const pct = muted ? 0 : Math.round(videoEl.volume * 100);
  slider.value = String(pct);
  syncSliderFill(slider);
}

function applySubtitleAppearancePrefs() {
  if (!captionLayer) return;
  const pct = Math.min(180, Math.max(60, Number(state.config?.ui?.subtitleSizePct ?? 100)));
  const col = state.config?.ui?.subtitleColor || "#ffffff";
  const showBox = state.config?.ui?.subtitleBackgroundBox !== false;
  captionLayer.style.setProperty("--sub-scale", (pct / 100).toFixed(2));
  captionLayer.style.setProperty("--sub-color", col);
  captionLayer.classList.toggle("no-bg-box", !showBox);
}

let lastRenderedCaption = null;

function updateCaptionsAtTime(curSec) {
  if (state.isPipActive || state.selectedSubtitleIndex < 0 || state.vttCues.length === 0) {
    if (lastRenderedCaption !== "") {
      lastRenderedCaption = "";
      captionLayer.hidden = true;
    }
    return;
  }
  const offsetSec = Number(state.config?.ui?.subtitleOffsetMs ?? 0) / 1000;
  const lookupSec = curSec - offsetSec;
  const cues = state.vttCues;
  // Binary search for first cue with start > lookupSec, then scan backwards over overlapping cues
  let lo = 0;
  let hi = cues.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (cues[mid].start <= lookupSec) lo = mid + 1;
    else hi = mid;
  }
  const active = [];
  for (let i = Math.max(0, lo - 12); i < lo; i++) {
    const c = cues[i];
    if (lookupSec >= c.start && lookupSec <= c.end) {
      active.push(c.text);
    }
  }
  const nextText = active.join("\n");
  if (nextText === lastRenderedCaption) return;
  lastRenderedCaption = nextText;
  if (!nextText) {
    captionLayer.hidden = true;
  } else {
    captionText.textContent = nextText;
    captionLayer.hidden = false;
  }
}

function updateFinishTimeUI() {
  const endsPill = document.getElementById("endsAtReadout");
  if (!endsPill) return;
  if (
    !state.nowPlaying ||
    state.nowPlaying.isTrailer ||
    state.preshow.active ||
    state.singleTrailerActive
  ) {
    endsPill.hidden = true;
    return;
  }
  const dur = getEffectiveDuration();
  const cur = videoEl.currentTime || 0;
  const rate = videoEl.playbackRate || 1;
  const rem = Math.max(0, (dur - cur) / rate);
  const endsStr = fmtEndsAt(rem);
  if (endsStr && dur > 60) {
    endsPill.textContent = `Ends at ${endsStr}`;
    endsPill.hidden = false;
  } else {
    endsPill.hidden = true;
  }

  const detailEnds = document.querySelector('[data-role="detail-ends-pill"]');
  if (detailEnds && state.activeView === "detail") {
    const remDetail = Number(detailEnds.dataset.remSec || 0);
    const dStr = fmtEndsAt(remDetail);
    if (dStr) detailEnds.textContent = `Ends at ${dStr}`;
  }
}

function computeAndRenderTimelineNotches() {
  const notchesEl = document.getElementById("timelineNotches");
  if (!notchesEl) return;
  notchesEl.innerHTML = "";

  const np = state.nowPlaying;
  const dur = getEffectiveDuration();
  if (!np || np.isTrailer || dur <= 30) {
    state.iceCream.armed = false;
    return;
  }

  const chapters = Array.isArray(np.chapters) ? np.chapters : [];

  const wantIceCream =
    Boolean(state.config?.ui?.iceCreamBreak) && (np.mediaType === "movie" || !np.mediaType);
  let breakSec = null;
  let breakLabel = "";
  let breakChapterIdx = -1;

  if (wantIceCream && dur > 120) {
    const pct = Math.min(100, Math.max(0, Number(state.config?.ui?.iceCreamBreakPercent ?? 50)));
    const thresholdSec = (pct / 100) * dur;

    // Pick the first Jellyfin chapter/scene notch whose start >= thresholdSec
    const maxAllowed = pct >= 96 ? dur - 3 : dur - 45;
    const matched = chapters.find(
      (ch) => ch.startSeconds >= thresholdSec && ch.startSeconds > 5 && ch.startSeconds <= maxAllowed
    );

    if (matched) {
      breakSec = matched.startSeconds;
      breakLabel = matched.name;
      breakChapterIdx = matched.index;
    } else if (thresholdSec > 5 && thresholdSec < dur - 10) {
      breakSec = thresholdSec;
      breakLabel = `${pct}% Scene Target`;
    }
  }

  if (breakSec !== null) {
    state.iceCream.armed = true;
    state.iceCream.targetSeconds = breakSec;
    state.iceCream.sceneLabel = breakLabel;
  } else {
    state.iceCream.armed = false;
    state.iceCream.targetSeconds = 0;
    state.iceCream.sceneLabel = "";
  }

  const frag = document.createDocumentFragment();
  for (const ch of chapters) {
    if (ch.startSeconds <= 3 || ch.startSeconds >= dur - 3) continue;
    const pctPos = (ch.startSeconds / dur) * 100;
    const notch = document.createElement("div");
    const isIce =
      state.iceCream.armed && !state.iceCream.triggered && ch.index === breakChapterIdx;
    notch.className = `fs-timeline-notch${isIce ? " is-ice-cream" : ""}`;
    notch.style.left = `${pctPos.toFixed(3)}%`;
    frag.appendChild(notch);
  }

  if (
    state.iceCream.armed &&
    !state.iceCream.triggered &&
    breakChapterIdx === -1 &&
    breakSec !== null
  ) {
    const pctPos = (breakSec / dur) * 100;
    const notch = document.createElement("div");
    notch.className = "fs-timeline-notch is-ice-cream";
    notch.style.left = `${pctPos.toFixed(3)}%`;
    frag.appendChild(notch);
  }

  notchesEl.appendChild(frag);
}

function formatTimelineTooltipAt(sec, dur) {
  const timeStr = fmtTime(sec);
  const np = state.nowPlaying;
  if (!np || np.isTrailer) return timeStr;

  if (
    state.iceCream.armed &&
    !state.iceCream.triggered &&
    dur > 0 &&
    Math.abs(sec - state.iceCream.targetSeconds) <= Math.max(12, dur * 0.014)
  ) {
    return `${timeStr} · Ice Cream Break (${state.iceCream.sceneLabel})`;
  }

  const chapters = np.chapters || [];
  let activeChap = null;
  for (const ch of chapters) {
    if (ch.startSeconds <= sec + 0.5) activeChap = ch;
    else break;
  }
  if (activeChap && activeChap.name) {
    return `${timeStr} · ${activeChap.name}`;
  }
  return timeStr;
}

function closeIceCreamOverlay(immediate = true) {
  clearInterval(state.iceCream.timerId);
  state.iceCream.timerId = null;
  state.iceCream.active = false;
  const ov = document.getElementById("iceCreamOverlay");
  if (!ov) return Promise.resolve();
  ov.classList.remove("is-visible");
  if (immediate) {
    ov.hidden = true;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    setTimeout(() => {
      if (!state.iceCream.active) ov.hidden = true;
      resolve();
    }, 210);
  });
}

function triggerIceCreamBreak() {
  if (state.iceCream.active || state.iceCream.triggered) return;
  // 1. Pause IMMEDIATELY so zero frames of the movie are skipped!
  videoEl.pause();
  updatePlayPauseUI();
  if (state.isPipActive) {
    exitNativePip();
    if (state.windowMode === "full") {
      selectView("player", { preserveHistory: true });
    }
  }

  state.iceCream.triggered = true;
  state.iceCream.active = true;
  state.iceCream.savedVolume = videoEl.volume > 0.05 ? videoEl.volume : 1;
  computeAndRenderTimelineNotches();

  state.iceCream.breakStartedAt = Date.now();
  const sceneEl = document.getElementById("iceCreamSceneLabel");
  const timerEl = document.getElementById("iceCreamTimerPill");
  const endsEl = document.getElementById("iceCreamEndsPill");
  if (sceneEl) {
    sceneEl.textContent = `Paused right on scene cut · ${state.iceCream.sceneLabel} (${fmtTime(
      videoEl.currentTime || state.iceCream.targetSeconds
    )})`;
  }

  const updateBreakClock = () => {
    const elapsedSec = Math.floor((Date.now() - state.iceCream.breakStartedAt) / 1000);
    if (timerEl) timerEl.textContent = `Break: ${fmtTime(elapsedSec)}`;
    const dur = getEffectiveDuration();
    const rem = Math.max(0, (dur - (videoEl.currentTime || 0)) / (videoEl.playbackRate || 1));
    const endsStr = fmtEndsAt(rem);
    if (endsEl) endsEl.textContent = endsStr ? `Ends at ${endsStr}` : "Paused";
    updateFinishTimeUI();
  };
  updateBreakClock();
  clearInterval(state.iceCream.timerId);
  state.iceCream.timerId = setInterval(updateBreakClock, 1000);

  // 2. Quick, smooth 240ms visual fade-in (+ optional Trivia Fact line when enabled!)
  const triviaLine = document.getElementById("iceCreamTriviaLine");
  if (triviaLine) {
    const facts = state.currentTriviaFacts || [];
    if (state.config?.ui?.preshowTriviaSlides !== false && facts.length > 0) {
      triviaLine.textContent = facts[Math.floor(Math.random() * facts.length)];
      triviaLine.hidden = false;
    } else {
      triviaLine.hidden = true;
    }
  }
  const ov = document.getElementById("iceCreamOverlay");
  if (ov) {
    ov.classList.remove("is-visible");
    ov.hidden = false;
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (state.iceCream.active) ov.classList.add("is-visible");
        document.getElementById("btnResumeIceCream")?.focus();
      });
    });
  }
}

async function resumeFromIceCreamBreak() {
  const targetVol = state.iceCream.savedVolume || 1;
  // Quick 210ms fade-out BEFORE unpausing so no frames are missed on resume either!
  await closeIceCreamOverlay(false);
  if (!videoEl.muted) {
    videoEl.volume = Math.min(targetVol, targetVol * 0.35);
  }
  await videoEl.play().catch(() => {});
  updatePlayPauseUI();
  if (!videoEl.muted) {
    for (let step = 3; step <= 6; step++) {
      videoEl.volume = Math.min(1, (targetVol * step) / 6);
      await new Promise((r) => setTimeout(r, 70));
    }
    updateVolumeUI();
  }
}

function updateTimelineUI() {
  const cur = videoEl.currentTime || 0;
  const dur = getEffectiveDuration();
  timeReadout.textContent = `${fmtTime(cur)} / ${fmtTime(dur)}`;

  if (dur > 0 && !state.isScrubbing) {
    const pct = Math.min(100, Math.max(0, (cur / dur) * 100));
    timelineFill.style.width = `${pct}%`;
    timelineThumb.style.left = `${pct}%`;
    timelineBar.setAttribute("aria-valuenow", String(Math.round(pct * 10)));
  }

  if (dur > 0 && videoEl.buffered && videoEl.buffered.length > 0) {
    const bufEnd = videoEl.buffered.end(videoEl.buffered.length - 1);
    const bufPct = Math.min(100, Math.max(0, (bufEnd / dur) * 100));
    timelineBuffer.style.width = `${bufPct}%`;
  }

  if (
    state.iceCream.armed &&
    !state.iceCream.triggered &&
    !state.iceCream.active &&
    state.iceCream.startedBeforeTarget &&
    !state.isScrubbing &&
    !videoEl.paused &&
    !state.preshow.active &&
    !state.singleTrailerActive &&
    cur >= state.iceCream.targetSeconds
  ) {
    triggerIceCreamBreak();
  }

  updateCaptionsAtTime(cur);
  updateSkipIntroAndUpNext(cur, dur);
  checkFeatureCompletionHooks(cur, dur);
}

// ============================================================================
// Theater Ambilight, Double Feature, Skip Intro/Up Next & Pre-Show Trivia
// ============================================================================
const AMBI_W = 96;
const AMBI_H = 54;
const AMBI_DETECT_W = 64;
const AMBI_DETECT_H = 256;

let ambilightRafId = null;
let ambilightPrimed = false;
let ambilightLastSampleAt = 0;
let ambilightLastCropDetectAt = 0;
let ambilightCrop = { top: 0, bottom: 0, left: 0, right: 0 };
let ambilightPendingCrop = { top: 0, bottom: 0, left: 0, right: 0 };
let ambilightPendingCount = 0;
let ambilightAppliedClip = "";
let ambilightMaskKey = "";
let ambilightLayoutKey = "";
let ambilightBuffers = null;
let ambilightDomCache = null;
let ambilightRectsDirty = true;
let ambilightCachedStageRect = null;
let ambilightCachedPaneRect = null;

function getAmbilightDom() {
  if (ambilightDomCache && ambilightDomCache.pane?.isConnected && ambilightDomCache.stageCanvas?.isConnected) {
    return ambilightDomCache;
  }
  const pane = document.querySelector(".fs-player-pane");
  const stageCanvas = document.getElementById("ambilightStageCanvas");
  const outerCanvas = document.getElementById("ambilightOuterCanvas");
  if (!pane || !stageCanvas) return null;
  ambilightDomCache = {
    pane,
    stageCanvas,
    stageCtx: stageCanvas.getContext("2d"),
    outerCanvas,
    outerCtx: outerCanvas ? outerCanvas.getContext("2d") : null,
  };
  ambilightRectsDirty = true;
  return ambilightDomCache;
}

function invalidateAmbilightRects() {
  ambilightRectsDirty = true;
  ambilightLayoutKey = "";
}

function setVideoAmbilightClip(clipCss) {
  if (clipCss === ambilightAppliedClip) return;
  ambilightAppliedClip = clipCss;
  if (videoEl) {
    videoEl.style.clipPath = clipCss;
  }
}

function getAmbilightBuffers() {
  if (ambilightBuffers) return ambilightBuffers;
  const make = (w, h, opts) => {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    return { canvas: c, ctx: c.getContext("2d", opts) };
  };
  ambilightBuffers = {
    sample: make(AMBI_W, AMBI_H),
    raw: make(AMBI_W, AMBI_H),
    smooth: make(AMBI_W, AMBI_H),
    blur: make(AMBI_W, AMBI_H),
    mask: make(AMBI_W, AMBI_H),
    detect: make(AMBI_DETECT_W, AMBI_DETECT_H, { willReadFrequently: true }),
  };
  return ambilightBuffers;
}

function stopAmbilightLoop() {
  if (ambilightRafId !== null) {
    cancelAnimationFrame(ambilightRafId);
    ambilightRafId = null;
  }
}

function resetAmbilightState() {
  ambilightPrimed = false;
  ambilightLastSampleAt = 0;
  ambilightLastCropDetectAt = 0;
  ambilightCrop = { top: 0, bottom: 0, left: 0, right: 0 };
  ambilightPendingCrop = { top: 0, bottom: 0, left: 0, right: 0 };
  ambilightPendingCount = 0;
  setVideoAmbilightClip("");
  ambilightMaskKey = "";
  ambilightLayoutKey = "";
}

function clearAmbilightCanvases() {
  stopAmbilightLoop();
  resetAmbilightState();
  const dom = getAmbilightDom();
  dom?.pane?.classList.remove("has-ambilight");
  if (dom?.stageCtx && dom.stageCanvas) {
    dom.stageCtx.clearRect(0, 0, dom.stageCanvas.width, dom.stageCanvas.height);
  }
  if (dom?.outerCtx && dom.outerCanvas) {
    dom.outerCtx.clearRect(0, 0, dom.outerCanvas.width, dom.outerCanvas.height);
  }
  if (ambilightBuffers) {
    ambilightBuffers.smooth.ctx?.clearRect(0, 0, AMBI_W, AMBI_H);
    ambilightBuffers.blur.ctx?.clearRect(0, 0, AMBI_W, AMBI_H);
  }
}

function detectBakedLetterbox(vw, vh, now) {
  const currentlyClipped =
    ambilightCrop.top > 0 || ambilightCrop.bottom > 0 || ambilightCrop.left > 0 || ambilightCrop.right > 0;
  const intervalMs = currentlyClipped ? 600 : 1000;
  if (ambilightLastCropDetectAt > 0 && now - ambilightLastCropDetectAt < intervalMs) {
    return;
  }
  ambilightLastCropDetectAt = now;
  const { detect } = getAmbilightBuffers();
  if (!detect.ctx) return;

  try {
    const tDetect0 = performance.now();
    detect.ctx.drawImage(videoEl, 0, 0, vw, vh, 0, 0, AMBI_DETECT_W, AMBI_DETECT_H);
    const data = detect.ctx.getImageData(0, 0, AMBI_DETECT_W, AMBI_DETECT_H).data;
    hitchDebug.recordSpan("ambilight:detect", performance.now() - tDetect0);

    let maxFrameLuma = 0;
    for (let i = 0; i < data.length; i += 4) {
      const luma = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8;
      if (luma > maxFrameLuma) maxFrameLuma = luma;
    }
    // Ignore fade-to-black / very dark frames so crop neither clips nor un-clips falsely
    if (maxFrameLuma < 36) return;

    const DARK = 18;
    const maxV = Math.floor(AMBI_DETECT_H * 0.28);
    const maxH = Math.floor(AMBI_DETECT_W * 0.25);

    const isRowDark = (y) => {
      for (let x = 4; x < AMBI_DETECT_W - 4; x++) {
        const idx = (y * AMBI_DETECT_W + x) * 4;
        const luma = (data[idx] * 77 + data[idx + 1] * 150 + data[idx + 2] * 29) >> 8;
        if (luma >= DARK) return false;
      }
      return true;
    };

    const isColDark = (x) => {
      for (let y = 12; y < AMBI_DETECT_H - 12; y += 2) {
        const idx = (y * AMBI_DETECT_W + x) * 4;
        const luma = (data[idx] * 77 + data[idx + 1] * 150 + data[idx + 2] * 29) >> 8;
        if (luma >= DARK) return false;
      }
      return true;
    };

    let topBars = 0;
    while (topBars < maxV && isRowDark(topBars)) topBars++;
    let botBars = 0;
    while (botBars < maxV && isRowDark(AMBI_DETECT_H - 1 - botBars)) botBars++;

    let leftBars = 0;
    while (leftBars < maxH && isColDark(leftBars)) leftBars++;
    let rightBars = 0;
    while (rightBars < maxH && isColDark(AMBI_DETECT_W - 1 - rightBars)) rightBars++;

    const symTolV = Math.max(2, Math.round(AMBI_DETECT_H * 0.03));
    const symTolH = Math.max(2, Math.round(AMBI_DETECT_W * 0.04));
    const rawTb = Math.abs(topBars - botBars) <= symTolV ? Math.min(topBars, botBars) : 0;
    const rawLr = Math.abs(leftBars - rightBars) <= symTolH ? Math.min(leftBars, rightBars) : 0;

    // Require at least ~4% bar depth; include +0.35 row to absorb sub-row downscale blending so no black seam remains
    const minV = Math.max(3, Math.round(AMBI_DETECT_H * 0.04));
    const minH = Math.max(2, Math.round(AMBI_DETECT_W * 0.04));
    const measV = rawTb >= minV ? Math.min(0.25, (rawTb + 0.35) / AMBI_DETECT_H) : 0;
    const measH = rawLr >= minH ? Math.min(0.25, (rawLr + 0.25) / AMBI_DETECT_W) : 0;

    // Asymmetric hysteresis:
    // - Shrink / un-clip IMMEDIATELY when content expands (e.g. IMAX aspect-ratio switch)
    // - Grow / clip CONSERVATIVELY (require 2 consecutive detections)
    const shrunkV = measV < ambilightCrop.top - 0.004;
    const shrunkH = measH < ambilightCrop.left - 0.004;
    if (shrunkV || shrunkH) {
      ambilightCrop = {
        top: shrunkV ? measV : ambilightCrop.top,
        bottom: shrunkV ? measV : ambilightCrop.bottom,
        left: shrunkH ? measH : ambilightCrop.left,
        right: shrunkH ? measH : ambilightCrop.right,
      };
      ambilightPendingCount = 0;
      return;
    }

    const grewV = measV > ambilightCrop.top + 0.004;
    const grewH = measH > ambilightCrop.left + 0.004;
    if (grewV || grewH) {
      const samePending =
        Math.abs(measV - ambilightPendingCrop.top) < 0.015 &&
        Math.abs(measH - ambilightPendingCrop.left) < 0.015;
      if (samePending) {
        ambilightPendingCount++;
      } else {
        ambilightPendingCrop = { top: measV, bottom: measV, left: measH, right: measH };
        ambilightPendingCount = 1;
      }
      if (ambilightPendingCount >= 2) {
        ambilightCrop = { ...ambilightPendingCrop };
        ambilightPendingCount = 0;
      }
    } else {
      ambilightPendingCount = 0;
    }
  } catch (_) {}
}

function ensureAmbilightFalloffMask(picX, picY, picW, picH, bleedLeft, bleedTop, fieldW, fieldH, stageH) {
  const key = [
    Math.round(picX),
    Math.round(picY),
    Math.round(picW),
    Math.round(picH),
    Math.round(bleedLeft),
    Math.round(bleedTop),
    Math.round(fieldW),
    Math.round(fieldH),
    Math.round(stageH),
  ].join("|");
  if (key === ambilightMaskKey) return;
  ambilightMaskKey = key;

  const { mask } = getAmbilightBuffers();
  if (!mask.ctx) return;
  const img = mask.ctx.createImageData(AMBI_W, AMBI_H);
  const d = img.data;
  const picRight = picX + picW;
  const picBottom = picY + picH;
  const falloffScale = Math.max(135, Math.min(220, stageH * 0.22));

  for (let y = 0; y < AMBI_H; y++) {
    const syPx = ((y + 0.5) / AMBI_H) * fieldH - bleedTop;
    const dyPx = syPx < picY ? picY - syPx : syPx > picBottom ? syPx - picBottom : 0;
    for (let x = 0; x < AMBI_W; x++) {
      const sxPx = ((x + 0.5) / AMBI_W) * fieldW - bleedLeft;
      const dxPx = sxPx < picX ? picX - sxPx : sxPx > picRight ? sxPx - picRight : 0;
      const distPx = Math.hypot(dxPx, dyPx);
      const a = distPx <= 0 ? 255 : Math.round(Math.exp(-distPx / falloffScale) * 255);
      const idx = (y * AMBI_W + x) * 4;
      d[idx] = 255;
      d[idx + 1] = 255;
      d[idx + 2] = 255;
      d[idx + 3] = a;
    }
  }
  mask.ctx.putImageData(img, 0, 0);
}

function paintAmbilightPipeline(vw, vh, crop, picX, picY, picW, picH, bleedLeft, bleedTop, fieldW, fieldH, stageH, alpha, forceImmediate) {
  const { sample, raw, smooth, blur, mask } = getAmbilightBuffers();
  const fctx = sample.ctx;
  const rctx = raw.ctx;
  const sctx = smooth.ctx;
  const bctx = blur.ctx;
  if (!fctx || !rctx || !sctx || !bctx) return null;

  const sx = vw * crop.left;
  const sy = vh * crop.top;
  const sw = Math.max(1, vw * (1 - crop.left - crop.right));
  const sh = Math.max(1, vh * (1 - crop.top - crop.bottom));

  // Sample the active video frame ONCE per tick into a tiny 96x54 offscreen buffer (9x fewer GPU video texture reads)
  fctx.globalAlpha = 1;
  fctx.drawImage(videoEl, sx, sy, sw, sh, 0, 0, AMBI_W, AMBI_H);

  const cx0 = ((picX + bleedLeft) / fieldW) * AMBI_W;
  const cy0 = ((picY + bleedTop) / fieldH) * AMBI_H;
  const cw = (picW / fieldW) * AMBI_W;
  const ch = (picH / fieldH) * AMBI_H;
  const cx1 = cx0 + cw;
  const cy1 = cy0 + ch;

  const stripH = Math.max(1, AMBI_H * 0.14);
  const stripW = Math.max(1, AMBI_W * 0.12);
  const insetX = AMBI_W * 0.02;
  const insetY = AMBI_H * 0.02;

  // 1. Project active video & mirrored edge strips 1:1 aligned to the movie's true edges
  rctx.globalAlpha = 1;
  rctx.drawImage(sample.canvas, 0, 0, AMBI_W, AMBI_H, cx0, cy0, cw, ch);

  if (cy0 > 0.05) {
    rctx.save();
    rctx.translate(0, cy0);
    rctx.scale(1, -1);
    rctx.drawImage(sample.canvas, 0, insetY, AMBI_W, stripH, cx0, 0, cw, cy0);
    rctx.restore();
  }
  if (cy1 < AMBI_H - 0.05) {
    const botH = AMBI_H - cy1;
    rctx.save();
    rctx.translate(0, cy1);
    rctx.scale(1, -1);
    rctx.drawImage(sample.canvas, 0, AMBI_H - insetY - stripH, AMBI_W, stripH, cx0, -botH, cw, botH);
    rctx.restore();
  }
  if (cx0 > 0.05) {
    rctx.save();
    rctx.translate(cx0, 0);
    rctx.scale(-1, 1);
    rctx.drawImage(sample.canvas, insetX, 0, stripW, AMBI_H, 0, cy0, cx0, ch);
    rctx.restore();
  }
  if (cx1 < AMBI_W - 0.05) {
    const rightW = AMBI_W - cx1;
    rctx.save();
    rctx.translate(cx1, 0);
    rctx.scale(-1, 1);
    rctx.drawImage(sample.canvas, AMBI_W - insetX - stripW, 0, stripW, AMBI_H, -rightW, cy0, rightW, ch);
    rctx.restore();
  }

  // 4 corners
  if (cx0 > 0.05 && cy0 > 0.05) {
    rctx.drawImage(sample.canvas, insetX, insetY, stripW, stripH, 0, 0, cx0, cy0);
  }
  if (cx1 < AMBI_W - 0.05 && cy0 > 0.05) {
    rctx.drawImage(sample.canvas, AMBI_W - insetX - stripW, insetY, stripW, stripH, cx1, 0, AMBI_W - cx1, cy0);
  }
  if (cx0 > 0.05 && cy1 < AMBI_H - 0.05) {
    rctx.drawImage(sample.canvas, insetX, AMBI_H - insetY - stripH, stripW, stripH, 0, cy1, cx0, AMBI_H - cy1);
  }
  if (cx1 < AMBI_W - 0.05 && cy1 < AMBI_H - 0.05) {
    rctx.drawImage(sample.canvas, AMBI_W - insetX - stripW, AMBI_H - insetY - stripH, stripW, stripH, cx1, cy1, AMBI_W - cx1, AMBI_H - cy1);
  }

  // 2. Smooth temporal interpolation (delta-time damped)
  if (forceImmediate || !ambilightPrimed || alpha >= 0.99) {
    sctx.globalAlpha = 1;
    sctx.clearRect(0, 0, AMBI_W, AMBI_H);
    sctx.drawImage(raw.canvas, 0, 0);
  } else {
    sctx.globalAlpha = alpha;
    sctx.drawImage(raw.canvas, 0, 0);
    sctx.globalAlpha = 1;
  }

  // 3. Soft GPU-lightweight blur on tiny 96x54 canvas + monotonic radial distance falloff
  ensureAmbilightFalloffMask(picX, picY, picW, picH, bleedLeft, bleedTop, fieldW, fieldH, stageH);

  bctx.globalCompositeOperation = "source-over";
  bctx.clearRect(0, 0, AMBI_W, AMBI_H);
  bctx.filter = "blur(5.5px) saturate(1.55) brightness(0.96)";
  bctx.drawImage(smooth.canvas, 0, 0);
  bctx.filter = "none";
  bctx.globalCompositeOperation = "destination-in";
  bctx.drawImage(mask.canvas, 0, 0);
  bctx.globalCompositeOperation = "source-over";

  return blur.canvas;
}

function getAmbilightMode(uiPrefs = state.config?.ui) {
  const raw = uiPrefs?.cinemaAmbilightMode;
  if (raw === "off" || raw === "basic" || raw === "heavy") return raw;
  return uiPrefs?.cinemaAmbilight === false ? "off" : "basic";
}

function canRunAmbilight() {
  const hasActiveMedia = Boolean(state.nowPlaying || state.preshow.active || state.singleTrailerActive);
  const mode = getAmbilightMode();
  const settingOn =
    mode !== "off" &&
    document.documentElement.dataset.theme !== "liquidglass";
  if (!settingOn || !hasActiveMedia) return { enabled: false, visible: false, mode: "off" };

  const visible =
    state.activeView === "player" ||
    state.windowMode === "compact" ||
    Boolean(document.fullscreenElement);
  return { enabled: true, visible, mode };
}

function sampleAmbilightFrame(forceImmediate = false) {
  const dom = getAmbilightDom();
  if (!dom) return;
  const { pane, stageCanvas, stageCtx, outerCanvas, outerCtx } = dom;

  const { enabled, visible, mode } = canRunAmbilight();
  if (!enabled) {
    if (pane.classList.contains("has-ambilight") || ambilightRafId !== null) {
      clearAmbilightCanvases();
    }
    return;
  }

  if (!visible || videoEl.readyState < 2 || !videoEl.videoWidth || !videoEl.videoHeight) {
    return;
  }

  if (!forceImmediate && (document.hidden || videoEl.paused || videoEl.ended)) {
    return;
  }

  const now = performance.now();
  const dt = ambilightLastSampleAt > 0 ? Math.min(250, now - ambilightLastSampleAt) : 100;
  ambilightLastSampleAt = now;

  const vw = videoEl.videoWidth;
  const vh = videoEl.videoHeight;
  if (
    forceImmediate ||
    ambilightRectsDirty ||
    !ambilightCachedStageRect ||
    ambilightCachedStageRect.width <= 0 ||
    !ambilightCachedPaneRect
  ) {
    ambilightCachedStageRect = playerStage.getBoundingClientRect();
    ambilightCachedPaneRect = pane.getBoundingClientRect();
    ambilightRectsDirty = false;
  }
  const stageRect = ambilightCachedStageRect;
  const stageW = stageRect.width;
  const stageH = stageRect.height;
  if (stageW <= 0 || stageH <= 0) return;

  const paneRect = ambilightCachedPaneRect;
  const useOuter = Boolean(outerCanvas && state.windowMode === "full" && !document.fullscreenElement);

  const bleedTop = useOuter ? Math.max(0, Math.ceil(stageRect.top)) + 4 : 0;
  const bleedLeft = useOuter ? Math.max(0, Math.ceil(stageRect.left)) + 4 : 0;
  const bleedRight = useOuter ? Math.max(0, Math.ceil(window.innerWidth - stageRect.right)) + 4 : 0;
  const bleedBottom = useOuter ? Math.max(0, Math.ceil(window.innerHeight - stageRect.bottom)) + 4 : 0;
  const fieldW = stageW + bleedLeft + bleedRight;
  const fieldH = stageH + bleedTop + bleedBottom;
  const outerOffsetX = stageRect.left - paneRect.left - bleedLeft;
  const outerOffsetY = stageRect.top - paneRect.top - bleedTop;

  // Sync both canvases to the exact same screen coordinates so app chrome is a seamless extension of the player
  const layoutKey = `${Math.round(bleedLeft)}|${Math.round(bleedTop)}|${Math.round(fieldW)}|${Math.round(fieldH)}|${Math.round(outerOffsetX)}|${Math.round(outerOffsetY)}|${useOuter ? 1 : 0}`;
  if (layoutKey !== ambilightLayoutKey) {
    ambilightLayoutKey = layoutKey;
    if (stageCanvas.width !== AMBI_W || stageCanvas.height !== AMBI_H) {
      stageCanvas.width = AMBI_W;
      stageCanvas.height = AMBI_H;
    }
    stageCanvas.style.left = `${-bleedLeft}px`;
    stageCanvas.style.top = `${-bleedTop}px`;
    stageCanvas.style.width = `${fieldW}px`;
    stageCanvas.style.height = `${fieldH}px`;

    if (outerCanvas) {
      if (outerCanvas.width !== AMBI_W || outerCanvas.height !== AMBI_H) {
        outerCanvas.width = AMBI_W;
        outerCanvas.height = AMBI_H;
      }
      outerCanvas.style.left = `${outerOffsetX}px`;
      outerCanvas.style.top = `${outerOffsetY}px`;
      outerCanvas.style.width = `${fieldW}px`;
      outerCanvas.style.height = `${fieldH}px`;
    }
  }

  // Only run CPU/GPU black-bar detection & <video> clipping in Heavy mode
  if (mode === "heavy") {
    if (forceImmediate) ambilightLastCropDetectAt = 0;
    detectBakedLetterbox(vw, vh, now);
  } else if (
    ambilightCrop.top > 0 ||
    ambilightCrop.bottom > 0 ||
    ambilightCrop.left > 0 ||
    ambilightCrop.right > 0
  ) {
    ambilightCrop = { top: 0, bottom: 0, left: 0, right: 0 };
    ambilightPendingCrop = { top: 0, bottom: 0, left: 0, right: 0 };
    ambilightPendingCount = 0;
  }

  const fitScale = Math.min(stageW / vw, stageH / vh);
  const fitW = vw * fitScale;
  const fitH = vh * fitScale;
  const fitX = (stageW - fitW) / 2;
  const fitY = (stageH - fitH) / 2;

  const hasBakedBar =
    ambilightCrop.top > 0 || ambilightCrop.bottom > 0 || ambilightCrop.left > 0 || ambilightCrop.right > 0;
  // Never clip <video> when a burned-in bitmap subtitle track (PGS/VOBSUB) is active, as text may sit in the black bar
  const allowClip = mode === "heavy" && hasBakedBar && state.burnedSubtitleIndex === null;
  const activeCrop = allowClip ? ambilightCrop : { top: 0, bottom: 0, left: 0, right: 0 };

  if (allowClip) {
    const clipTopPx = Math.max(0, Math.ceil(fitY + activeCrop.top * fitH));
    const clipBotPx = Math.max(0, Math.ceil(stageH - (fitY + fitH - activeCrop.bottom * fitH)));
    const clipLeftPx = Math.max(0, Math.ceil(fitX + activeCrop.left * fitW));
    const clipRightPx = Math.max(0, Math.ceil(stageW - (fitX + fitW - activeCrop.right * fitW)));
    setVideoAmbilightClip(`inset(${clipTopPx}px ${clipRightPx}px ${clipBotPx}px ${clipLeftPx}px)`);
  } else {
    setVideoAmbilightClip("");
  }

  const picX = fitX + activeCrop.left * fitW;
  const picY = fitY + activeCrop.top * fitH;
  const picW = Math.max(1, fitW * (1 - activeCrop.left - activeCrop.right));
  const picH = Math.max(1, fitH * (1 - activeCrop.top - activeCrop.bottom));

  const alpha = forceImmediate || !ambilightPrimed
    ? 1.0
    : Math.min(1.0, Math.max(0.18, 1 - Math.exp(-dt / 95)));

  try {
    const tPaint0 = performance.now();
    const output = paintAmbilightPipeline(
      vw, vh, activeCrop,
      picX, picY, picW, picH,
      bleedLeft, bleedTop, fieldW, fieldH, stageH,
      alpha,
      forceImmediate
    );
    if (!output) return;

    if (stageCtx) {
      stageCtx.clearRect(0, 0, AMBI_W, AMBI_H);
      stageCtx.drawImage(output, 0, 0);
    }
    if (useOuter && outerCtx) {
      outerCtx.clearRect(0, 0, AMBI_W, AMBI_H);
      outerCtx.drawImage(output, 0, 0);
    }
    hitchDebug.recordSpan("ambilight:sample", performance.now() - tPaint0, mode);

    ambilightPrimed = true;
    if (!pane.classList.contains("has-ambilight")) {
      pane.classList.add("has-ambilight");
    }
    // Only kick off the rAF loop from immediate/external triggers (never inside ambilightLoopTick!)
    if (forceImmediate && !videoEl.paused && !videoEl.ended && !document.hidden) {
      ensureAmbilightLoop();
    }
  } catch (_) {}
}

function ambilightLoopTick(now) {
  ambilightRafId = null;
  const { enabled, visible } = canRunAmbilight();
  if (!enabled || !visible || document.hidden || videoEl.paused || videoEl.ended) {
    return;
  }
  if (now - ambilightLastSampleAt >= 32) {
    sampleAmbilightFrame(false);
  }
  if (ambilightRafId === null) {
    ambilightRafId = requestAnimationFrame(ambilightLoopTick);
  }
}

function ensureAmbilightLoop() {
  if (ambilightRafId !== null) return;
  const { enabled, visible } = canRunAmbilight();
  if (!enabled || !visible || document.hidden || videoEl.paused || videoEl.ended) return;
  ambilightRafId = requestAnimationFrame(ambilightLoopTick);
}

function startAmbilightPoller() {
  if (typeof ResizeObserver !== "undefined" && playerStage) {
    const ro = new ResizeObserver(() => invalidateAmbilightRects());
    ro.observe(playerStage);
    const pane = document.querySelector(".fs-player-pane");
    if (pane) ro.observe(pane);
  }
  window.addEventListener("resize", () => {
    invalidateAmbilightRects();
    if (!document.hidden) sampleAmbilightFrame(true);
  });
  document.addEventListener("fullscreenchange", () => {
    invalidateAmbilightRects();
    ambilightMaskKey = "";
    requestAnimationFrame(() => sampleAmbilightFrame(true));
    setTimeout(() => {
      invalidateAmbilightRects();
      ambilightMaskKey = "";
      sampleAmbilightFrame(true);
    }, 180);
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      stopAmbilightLoop();
    } else {
      invalidateAmbilightRects();
      sampleAmbilightFrame(true);
      ensureAmbilightLoop();
    }
  });
}

function syncDoubleFeatureBadge() {
  const btn = document.getElementById("btnDoubleQueuedPill");
  if (!btn) return;
  const q = state.doubleFeature.queued;
  if (q && q.title) {
    btn.textContent = `Late Show: ${q.title} ✕`;
    btn.hidden = false;
  } else {
    btn.hidden = true;
  }
}

function queueDoubleFeatureMovie(movie) {
  state.doubleFeature.queued = movie;
  state.doubleFeature.triggeredForItemId = null;
  syncDoubleFeatureBadge();
  showToast(`Queued Double Feature: "${movie.title}"`, "ok");
}

function clearDoubleFeatureQueue() {
  state.doubleFeature.queued = null;
  state.doubleFeature.triggeredForItemId = null;
  closeDoubleFeatureIntermission();
  syncDoubleFeatureBadge();
}

function closeDoubleFeatureIntermission() {
  clearInterval(state.doubleFeature.timerId);
  state.doubleFeature.timerId = null;
  state.doubleFeature.active = false;
  const ov = document.getElementById("doubleFeatureOverlay");
  if (ov) ov.hidden = true;
}

function triggerDoubleFeatureIntermission() {
  const q = state.doubleFeature.queued;
  if (!q || state.doubleFeature.active) return;
  state.doubleFeature.active = true;
  state.doubleFeature.countdownSec = 300;
  videoEl.pause();
  updatePlayPauseUI();

  const posterBox = document.getElementById("doubleNextPoster");
  const titleEl = document.getElementById("doubleNextTitle");
  const metaEl = document.getElementById("doubleNextMeta");
  if (posterBox) {
    posterBox.innerHTML = q.posterUrl
      ? `<img src="${esc(q.posterUrl)}" alt="${esc(q.title)}" />`
      : `<div class="fs-poster-fallback">${esc(q.title)}</div>`;
  }
  if (titleEl) titleEl.textContent = q.year ? `${q.title} (${q.year})` : q.title;

  const tick = () => {
    if (metaEl) metaEl.textContent = `Late Show starts in ${fmtTime(state.doubleFeature.countdownSec)}`;
    if (state.doubleFeature.countdownSec <= 0) {
      startQueuedDoubleFeature(false);
      return;
    }
    state.doubleFeature.countdownSec--;
  };
  tick();
  clearInterval(state.doubleFeature.timerId);
  state.doubleFeature.timerId = setInterval(tick, 1000);

  const ov = document.getElementById("doubleFeatureOverlay");
  if (ov) ov.hidden = false;
}

async function startQueuedDoubleFeature(withTrailers = false) {
  const q = state.doubleFeature.queued;
  if (!q) return;
  clearDoubleFeatureQueue();
  if (withTrailers) {
    await startCinemaPreShow({
      itemId: q.itemId,
      serverId: q.serverId || null,
      title: q.title,
      year: q.year ? Number(q.year) : undefined,
      tmdbId: q.tmdbId,
      posterUrl: q.posterUrl,
      rating: q.rating,
      overview: q.overview,
      runtimeMinutes: q.runtimeMinutes,
      forceFromStart: true,
    });
  } else {
    await playJellyfinItem(q.itemId, {
      mediaType: "movie",
      serverId: q.serverId || undefined,
      explicitServerId: Boolean(q.serverId),
      title: q.title,
      year: q.year ? Number(q.year) : undefined,
      tmdbId: q.tmdbId,
      posterUrl: q.posterUrl,
      rating: q.rating,
      overview: q.overview,
      runtimeMinutes: q.runtimeMinutes,
      skipPreShow: true,
      forceFromStart: true,
    });
  }
}

function cancelUpNextCountdown(markDismissed = false) {
  clearInterval(state.upNext.timerId);
  state.upNext.timerId = null;
  state.upNext.active = false;
  if (markDismissed && state.nowPlaying?.itemId) {
    state.upNext.dismissedForItemId = state.nowPlaying.itemId;
  }
  const card = document.getElementById("upNextCard");
  if (card) card.hidden = true;
}

function playQueuedNextEpisode() {
  const nxt = state.nowPlaying?.nextEpisode;
  cancelUpNextCountdown(false);
  if (!nxt?.id) return;
  playJellyfinItem(nxt.id, {
    mediaType: "episode",
    title: nxt.title,
    posterUrl: nxt.posterUrl,
    serverId: nxt.serverId || state.nowPlaying?.serverId,
    explicitServerId: true,
    skipPreShow: true,
    forceFromStart: true,
  });
}

function updateSkipIntroAndUpNext(cur, dur) {
  const skipBtn = document.getElementById("btnSkipIntro");
  const np = state.nowPlaying;
  const enabled = state.config?.ui?.skipIntroAndUpNext !== false;

  if (!enabled || !np || np.isTrailer || state.preshow.active || state.singleTrailerActive) {
    if (skipBtn) skipBtn.hidden = true;
    if (state.upNext.active) cancelUpNextCountdown(false);
    return;
  }

  // 1. Floating Skip Intro Pill
  if (skipBtn) {
    const hasIntro =
      typeof np.introStartSeconds === "number" &&
      typeof np.introEndSeconds === "number" &&
      np.introEndSeconds > np.introStartSeconds + 4;
    const inIntro = hasIntro && cur >= np.introStartSeconds && cur < np.introEndSeconds - 1.5;
    skipBtn.hidden = !inIntro;
  }

  // 2. Next Episode Countdown Card (TV Episodes near end credits or final 35s)
  if (np.mediaType === "episode" && np.nextEpisode && dur > 60) {
    const triggerSec =
      typeof np.creditsStartSeconds === "number" && np.creditsStartSeconds > dur * 0.65
        ? np.creditsStartSeconds
        : Math.max(dur - 35, dur * 0.94);

    if (cur >= triggerSec && !state.upNext.active && state.upNext.dismissedForItemId !== np.itemId) {
      state.upNext.active = true;
      state.upNext.countdownSec = 10;
      const card = document.getElementById("upNextCard");
      const titleEl = document.getElementById("upNextTitle");
      const tagEl = document.getElementById("upNextCountdownTag");
      const code =
        np.nextEpisode.seasonNumber && np.nextEpisode.episodeNumber
          ? `S${String(np.nextEpisode.seasonNumber).padStart(2, "0")}E${String(np.nextEpisode.episodeNumber).padStart(2, "0")} · `
          : "";
      if (titleEl) titleEl.textContent = `${code}${np.nextEpisode.title}`;
      const tick = () => {
        if (tagEl) tagEl.textContent = `NEXT EPISODE IN ${state.upNext.countdownSec}S`;
        if (state.upNext.countdownSec <= 0) {
          playQueuedNextEpisode();
          return;
        }
        state.upNext.countdownSec--;
      };
      tick();
      clearInterval(state.upNext.timerId);
      state.upNext.timerId = setInterval(tick, 1000);
      if (card) card.hidden = false;
    } else if (cur < triggerSec - 5 && state.upNext.active) {
      cancelUpNextCountdown(false);
    }
  }
}

function checkFeatureCompletionHooks(cur, dur) {
  const np = state.nowPlaying;
  if (!np || np.isTrailer || state.preshow.active || state.singleTrailerActive || dur <= 120) return;

  // 1. Auto-mint Cinema Ticket Stub once movie reaches >= 90% watched
  if (
    (np.mediaType === "movie" || !np.mediaType) &&
    cur >= dur * 0.9 &&
    state.stubMintedForItemId !== np.itemId
  ) {
    state.stubMintedForItemId = np.itemId;
    mintTicketStub({
      jellyfinMediaId: np.itemId,
      tmdbId: np.tmdbId || null,
      title: np.title,
      year: np.year || null,
      posterUrl: np.posterUrl || null,
      runtimeMinutes: Math.round(dur / 60),
    });
  }

  // 2. Trigger Double Feature Intermission at credits or >= 95% if a Late Show is queued
  if (
    state.doubleFeature.queued &&
    !state.doubleFeature.active &&
    state.doubleFeature.triggeredForItemId !== np.itemId
  ) {
    const dfTrigger =
      typeof np.creditsStartSeconds === "number" && np.creditsStartSeconds > dur * 0.75
        ? np.creditsStartSeconds
        : dur * 0.955;
    if (cur >= dfTrigger) {
      state.doubleFeature.triggeredForItemId = np.itemId;
      triggerDoubleFeatureIntermission();
    }
  }
}

function showPreshowTriviaSlide(factText, kicker = "DID YOU KNOW?") {
  const ov = document.getElementById("preshowTriviaOverlay");
  if (!ov || !factText || state.config?.ui?.preshowTriviaSlides === false) {
    return Promise.resolve();
  }
  document.getElementById("triviaKicker").textContent = kicker;
  document.getElementById("triviaFactText").textContent = factText;
  ov.hidden = false;
  return new Promise((resolve) => {
    let done = false;
    let timer = null;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      ov.removeEventListener("click", finish);
      ov.hidden = true;
      resolve();
    };
    ov.addEventListener("click", finish);
    timer = setTimeout(finish, 3600);
  });
}

let mediaSourceAbort = null;

async function destroyHlsAndSession() {
  clearPlaybackStallWatchdog();
  clearHlsRebufferCushion();
  hlsFragLoadingStartedAt = 0;
  if (mediaSourceAbort) {
    mediaSourceAbort.abort();
    mediaSourceAbort = null;
  }
  if (state.hls) {
    try {
      state.hls.destroy();
    } catch (_) {}
    state.hls = null;
  }
  if (state.nowPlaying?.playSessionId) {
    const sid = state.nowPlaying.playSessionId;
    const srvId = state.nowPlaying.serverId || null;
    state.nowPlaying.playSessionId = "";
    try {
      await invoke("jellyfin_stop_encoding", { playSessionId: sid, serverId: srvId });
    } catch (_) {}
  }
}

function reportProgress(eventType, force = false) {
  if (state.preshow.active || state.singleTrailerActive) return Promise.resolve();
  const np = state.nowPlaying;
  if (!np || !np.itemId) return Promise.resolve();
  const now = Date.now();
  if (!force && eventType === "progress" && now - state.lastProgressSentAt < 15000) {
    return Promise.resolve();
  }
  state.lastProgressSentAt = now;
  return invoke("jellyfin_report_progress", {
    itemId: np.itemId,
    mediaSourceId: np.mediaSourceId,
    playSessionId: np.playSessionId || null,
    isHls: Boolean(np.isHls),
    positionSeconds: videoEl.currentTime || 0,
    isPaused: videoEl.paused,
    event: eventType,
    serverId: np.serverId || null,
  }).catch(() => {});
}

async function applySubtitleTrack(subIdx, opts = {}) {
  const np = state.nowPlaying;
  if (!np) return;
  const gen = ++state.subtitleFetchGen;
  const targetSeek = typeof opts.seekSeconds === "number" ? opts.seekSeconds : videoEl.currentTime || 0;
  const targetPlay = typeof opts.shouldPlay === "boolean" ? opts.shouldPlay : !videoEl.paused;

  if (subIdx < 0) {
    state.selectedSubtitleIndex = -1;
    document.getElementById("btnCcMenu").classList.remove("has-cc-on");
    state.vttCues = [];
    lastRenderedCaption = "";
    syncNativePipSubtitles();
    captionLayer.hidden = true;
    if (state.burnedSubtitleIndex !== null) {
      state.burnedSubtitleIndex = null;
      await reloadCurrentStream(targetSeek, targetPlay);
    }
    return;
  }

  const track = (np.subtitleTracks || []).find((t) => t.index === subIdx);
  if (!track) return;

  state.selectedSubtitleIndex = subIdx;
  state.lastRememberedSubtitleIndex = subIdx;
  document.getElementById("btnCcMenu").classList.add("has-cc-on");

  if (track.isText) {
    if (state.burnedSubtitleIndex !== null) {
      state.burnedSubtitleIndex = null;
      await reloadCurrentStream(targetSeek, targetPlay);
      if (gen !== state.subtitleFetchGen || state.nowPlaying?.itemId !== np.itemId) return;
    }
    try {
      const vtt = await invoke("jellyfin_fetch_subtitle_vtt", {
        itemId: np.itemId,
        mediaSourceId: np.mediaSourceId,
        subtitleIndex: subIdx,
        serverId: np.serverId || null,
      });
      if (gen !== state.subtitleFetchGen || state.nowPlaying?.itemId !== np.itemId) return;
      state.vttCues = parseWebVtt(vtt);
      lastRenderedCaption = null;
      syncNativePipSubtitles();
      updateCaptionsAtTime(videoEl.currentTime || 0);
      showToast(`Subtitles: ${track.label}`, "ok");
    } catch (err) {
      if (gen !== state.subtitleFetchGen) return;
      showToast(`Failed to load subtitles: ${err}`, "danger");
    }
  } else {
    state.vttCues = [];
    lastRenderedCaption = "";
    syncNativePipSubtitles();
    captionLayer.hidden = true;
    state.burnedSubtitleIndex = subIdx;
    showToast(`Burning in ${track.label} subtitles…`, "ok");
    await reloadCurrentStream(targetSeek, targetPlay);
  }
}

function isEnglishSubtitleTrack(t) {
  const lang = (t.language || "").trim().toLowerCase();
  const label = (t.label || "").trim().toLowerCase();
  return (
    lang === "eng" ||
    lang === "en" ||
    lang === "english" ||
    /\benglish\b/.test(label) ||
    /\beng\b/.test(label)
  );
}

function isPreferredSubtitleTrack(t) {
  const pref = (state.config?.ui?.defaultAudioLanguage || "eng").trim().toLowerCase();
  if (!pref || pref === "eng" || pref === "en" || pref === "original") {
    return isEnglishSubtitleTrack(t);
  }
  const lang = (t.language || "").trim().toLowerCase();
  const label = (t.label || "").trim().toLowerCase();
  return lang === pref || lang.startsWith(pref) || label.includes(pref);
}

function subtitleKindRank(t) {
  const label = (t.label || "").toLowerCase();
  const forced = Boolean(t.isForced) || /\bforced\b/.test(label);
  if (forced) return 2;
  const sdh = /\bsdh\b|\bcc\b|hearing\s*impaired/.test(label);
  if (sdh) return 1;
  return 0; // Full / standard track first
}

function sortSubtitleTracksForMenu(tracks) {
  return [...tracks].sort((a, b) => {
    // 1. Preferred language (English by default) always first
    const prefDiff = Number(isPreferredSubtitleTrack(b)) - Number(isPreferredSubtitleTrack(a));
    if (prefDiff !== 0) return prefDiff;

    // 2. For non-preferred languages, group alphabetically by language
    if (!isPreferredSubtitleTrack(a)) {
      const langA = (a.language || a.label || "").toLowerCase();
      const langB = (b.language || b.label || "").toLowerCase();
      if (langA !== langB) return langA.localeCompare(langB);
    }

    // 3. Instant text tracks (SRT/VTT/ASS) before server Burn-in tracks (PGS/VOBSUB)
    const textDiff = Number(Boolean(b.isText)) - Number(Boolean(a.isText));
    if (textDiff !== 0) return textDiff;

    // 4. Full tracks before SDH/CC before Forced
    const kindDiff = subtitleKindRank(a) - subtitleKindRank(b);
    if (kindDiff !== 0) return kindDiff;

    // 5. Preserve original Jellyfin stream order as tie-breaker
    return (a.index ?? 0) - (b.index ?? 0);
  });
}

function renderCcPopover() {
  const np = state.nowPlaying;
  const tracks = sortSubtitleTracksForMenu(np?.subtitleTracks || []);
  ccPopover.innerHTML = `<div class="fs-pop-heading">Closed Captions</div>`;

  const addOpt = (label, idx) => {
    const btn = document.createElement("button");
    btn.type = "button";
    const selected = state.selectedSubtitleIndex === idx;
    btn.className = `fs-pop-opt${selected ? " is-selected" : ""}`;
    btn.innerHTML = `<span>${esc(label)}</span><span class="fs-pop-check">${selected ? "✓" : ""}</span>`;
    btn.addEventListener("click", async () => {
      closePlayerPopovers();
      await applySubtitleTrack(idx);
    });
    ccPopover.appendChild(btn);
  };

  addOpt("Off", -1);
  if (tracks.length === 0) {
    const empty = document.createElement("div");
    empty.className = "fs-empty-hint";
    empty.style.padding = "8px";
    empty.textContent = "No subtitle tracks on this media.";
    ccPopover.appendChild(empty);
  } else {
    let sawPreferred = false;
    let addedDivider = false;
    for (const t of tracks) {
      const isPref = isPreferredSubtitleTrack(t);
      if (isPref) {
        sawPreferred = true;
      } else if (sawPreferred && !addedDivider) {
        const sep = document.createElement("hr");
        sep.className = "fs-pop-sep";
        ccPopover.appendChild(sep);
        addedDivider = true;
      }
      const tag = t.isText ? "" : " · Burn-in";
      addOpt(`${t.label}${tag}`, t.index);
    }
  }

  // One-click Jellyfin remote subtitle search (OpenSubtitles / configured providers)
  if (np?.itemId) {
    const sep = document.createElement("hr");
    sep.className = "fs-pop-sep";
    ccPopover.appendChild(sep);

    const searchBtn = document.createElement("button");
    searchBtn.type = "button";
    searchBtn.className = "ui-btn ui-btn--sm fs-cc-remote-btn";
    searchBtn.textContent = "Search Online Subtitles…";
    const remoteHost = document.createElement("div");
    remoteHost.className = "fs-cc-remote-list hi-scroll";
    remoteHost.hidden = true;

    searchBtn.addEventListener("click", async (e) => {
      e.stopPropagation();
      searchBtn.disabled = true;
      searchBtn.textContent = "Searching providers…";
      remoteHost.hidden = false;
      remoteHost.innerHTML = `<div class="fs-empty-hint" style="padding:6px;">Searching Jellyfin subtitle providers…</div>`;
      try {
        const lang = state.config?.ui?.defaultAudioLanguage || "eng";
        const results = await invoke("jellyfin_search_remote_subtitles", {
          itemId: np.itemId,
          language: lang,
          serverId: np.serverId || null,
        });
        searchBtn.textContent = "Search Online Subtitles…";
        searchBtn.disabled = false;
        if (!results || results.length === 0) {
          remoteHost.innerHTML = `<div class="fs-empty-hint" style="padding:6px;">No remote subtitles found (${esc(lang)}).</div>`;
          return;
        }
        remoteHost.innerHTML = "";
        for (const opt of results) {
          const row = document.createElement("button");
          row.type = "button";
          row.className = "fs-cc-remote-item";
          const metaParts = [opt.format];
          if (opt.isHashMatch) metaParts.push("★ Exact");
          else if (opt.downloads > 0) metaParts.push(`${opt.downloads}↓`);
          row.innerHTML = `
            <span class="fs-cc-remote-name" title="${esc(opt.name)}">${esc(opt.name)}</span>
            <span class="fs-cc-remote-meta">${esc(metaParts.join(" · "))}</span>
          `;
          row.addEventListener("click", async (ev) => {
            ev.stopPropagation();
            row.disabled = true;
            row.querySelector(".fs-cc-remote-meta").textContent = "Downloading…";
            try {
              await invoke("jellyfin_download_remote_subtitle", {
                itemId: np.itemId,
                subtitleId: opt.id,
                serverId: np.serverId || null,
              });
              showToast("Subtitle downloaded — reloading tracks…", "ok");
              closePlayerPopovers();
              await reloadCurrentStream(videoEl.currentTime || 0, !videoEl.paused);
            } catch (err) {
              row.disabled = false;
              row.querySelector(".fs-cc-remote-meta").textContent = "Failed";
              showToast(`Subtitle download failed: ${err}`, "danger");
            }
          });
          remoteHost.appendChild(row);
        }
      } catch (err) {
        searchBtn.textContent = "Search Online Subtitles…";
        searchBtn.disabled = false;
        remoteHost.innerHTML = `<div class="fs-empty-hint" style="padding:6px;">${esc(String(err))}</div>`;
      }
    });

    ccPopover.appendChild(searchBtn);
    ccPopover.appendChild(remoteHost);
  }
}

function renderGearPopover() {
  const np = state.nowPlaying;
  gearPopover.innerHTML = "";

  const qHead = document.createElement("div");
  qHead.className = "fs-pop-heading";
  qHead.textContent = "Video Quality";
  gearPopover.appendChild(qHead);

  for (const tier of QUALITY_TIERS) {
    const btn = document.createElement("button");
    btn.type = "button";
    const selected = state.qualityId === tier.id;
    btn.className = `fs-pop-opt${selected ? " is-selected" : ""}`;
    btn.innerHTML = `<span>${esc(tier.label)}</span><span class="fs-pop-check">${selected ? "✓" : ""}</span>`;
    btn.addEventListener("click", async () => {
      if (state.qualityId === tier.id) {
        closePlayerPopovers();
        return;
      }
      state.qualityId = tier.id;
      document.getElementById("qualityBadgeText").textContent = tier.badge;
      closePlayerPopovers();
      await reloadCurrentStream(videoEl.currentTime || 0, !videoEl.paused);
    });
    gearPopover.appendChild(btn);
  }

  const audioTracks = np?.audioTracks || [];
  if (audioTracks.length > 0) {
    const sep = document.createElement("hr");
    sep.className = "fs-pop-sep";
    gearPopover.appendChild(sep);

    const aHead = document.createElement("div");
    aHead.className = "fs-pop-heading";
    aHead.textContent = "Audio Track";
    gearPopover.appendChild(aHead);

    for (const a of audioTracks) {
      const btn = document.createElement("button");
      btn.type = "button";
      const selected = state.selectedAudioIndex === a.index;
      btn.className = `fs-pop-opt${selected ? " is-selected" : ""}`;
      btn.innerHTML = `<span>${esc(a.label)}</span><span class="fs-pop-check">${selected ? "✓" : ""}</span>`;
      btn.addEventListener("click", async () => {
        if (state.selectedAudioIndex === a.index) {
          closePlayerPopovers();
          return;
        }
        state.selectedAudioIndex = a.index;
        closePlayerPopovers();
        showToast(`Audio: ${a.label}`, "ok");
        await reloadCurrentStream(videoEl.currentTime || 0, !videoEl.paused);
      });
      gearPopover.appendChild(btn);
    }
  }

  const sep2 = document.createElement("hr");
  sep2.className = "fs-pop-sep";
  gearPopover.appendChild(sep2);

  const sHead = document.createElement("div");
  sHead.className = "fs-pop-heading";
  sHead.textContent = "Playback Speed";
  gearPopover.appendChild(sHead);

  for (const spd of PLAYBACK_SPEEDS) {
    const btn = document.createElement("button");
    btn.type = "button";
    const selected = state.playbackSpeed === spd;
    btn.className = `fs-pop-opt${selected ? " is-selected" : ""}`;
    btn.innerHTML = `<span>${spd === 1 ? "1× (Normal)" : `${spd}×`}</span><span class="fs-pop-check">${selected ? "✓" : ""}</span>`;
    btn.addEventListener("click", () => {
      state.playbackSpeed = spd;
      videoEl.playbackRate = spd;
      closePlayerPopovers();
    });
    gearPopover.appendChild(btn);
  }

  const sep3 = document.createElement("hr");
  sep3.className = "fs-pop-sep";
  gearPopover.appendChild(sep3);

  const statsBtn = document.createElement("button");
  statsBtn.type = "button";
  const statsOn = hitchDebug.isEnabled();
  statsBtn.className = `fs-pop-opt${statsOn ? " is-selected" : ""}`;
  statsBtn.innerHTML = `<span>Stats for Nerds (F9)</span><span class="fs-pop-check">${statsOn ? "✓" : ""}</span>`;
  statsBtn.addEventListener("click", () => {
    hitchDebug.toggleHud();
    closePlayerPopovers();
  });
  gearPopover.appendChild(statsBtn);
}

let playbackStallTimer = null;
let playbackStallTime = -1;
let playbackStallAttempts = 0;
let playbackLastAdvancingTime = -1;
let hlsFragLoadingStartedAt = 0;
let hlsRebuffering = false;
let hlsRebufferTimer = null;

function clearHlsRebufferCushion() {
  hlsRebuffering = false;
  if (hlsRebufferTimer !== null) {
    clearTimeout(hlsRebufferTimer);
    hlsRebufferTimer = null;
  }
}

function getVideoBufferAheadSec() {
  if (!videoEl || !videoEl.buffered || videoEl.buffered.length === 0) return 0;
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

function clearPlaybackStallWatchdog() {
  if (playbackStallTimer !== null) {
    clearTimeout(playbackStallTimer);
    playbackStallTimer = null;
  }
  playbackStallTime = -1;
  playbackStallAttempts = 0;
}

function tryNudgeOverBufferHole(maxHoleSec = 3.0) {
  if (!videoEl || videoEl.paused || videoEl.ended || !videoEl.buffered) return false;
  const cur = videoEl.currentTime || 0;
  for (let i = 0; i < videoEl.buffered.length; i++) {
    const start = videoEl.buffered.start(i);
    const end = videoEl.buffered.end(i);
    if (start > cur + 0.02 && start - cur <= maxHoleSec && end > start + 0.1) {
      try {
        hitchDebug.logEvent(
          "stall_nudge",
          `Nudged over buffer hole ${(start - cur).toFixed(2)}s -> ${(start + 0.05).toFixed(2)}s`,
          hitchDebug.snapshotContext(),
          true
        );
        videoEl.currentTime = start + 0.05;
        videoEl.play().catch(() => {});
        return true;
      } catch (_) {}
    }
  }
  return false;
}

function armPlaybackStallWatchdog() {
  if (
    !videoEl ||
    videoEl.paused ||
    videoEl.ended ||
    hlsRebuffering ||
    state.isScrubbing ||
    state.preshow.active ||
    state.singleTrailerActive ||
    !state.nowPlaying
  ) {
    clearPlaybackStallWatchdog();
    return;
  }
  if (playbackStallTimer !== null) return;
  playbackStallTime = videoEl.currentTime || 0;
  const armedAt = performance.now();
  // During initial startup (readyState < 2), give Jellyfin/FFmpeg generous time (16s) before intervening
  const initialDelayMs = videoEl.readyState < 2 ? 16000 : 5000;

  const tick = () => {
    playbackStallTimer = null;
    if (
      !videoEl ||
      videoEl.paused ||
      videoEl.ended ||
      hlsRebuffering ||
      state.isScrubbing ||
      state.preshow.active ||
      state.singleTrailerActive ||
      !state.nowPlaying
    ) {
      clearPlaybackStallWatchdog();
      return;
    }
    const cur = videoEl.currentTime || 0;
    if (Math.abs(cur - playbackStallTime) > 0.15) {
      clearPlaybackStallWatchdog();
      return;
    }
    // Never abort an actively downloading HLS segment unless it's been stuck for > 12s
    if (state.hls && hlsFragLoadingStartedAt > 0) {
      const loadAge = performance.now() - hlsFragLoadingStartedAt;
      if (loadAge < 12000 && performance.now() - armedAt < 20000) {
        playbackStallTimer = setTimeout(tick, 3000);
        return;
      }
    }
    playbackStallAttempts++;
    hitchDebug.logEvent(
      "stall_watchdog",
      `Stall recovery attempt #${playbackStallAttempts} at ${cur.toFixed(2)}s (rs=${videoEl.readyState})`,
      hitchDebug.snapshotContext(),
      true
    );
    if (tryNudgeOverBufferHole(3.0)) {
      playbackStallTime = videoEl.currentTime || cur;
      if (playbackStallAttempts < 4) {
        playbackStallTimer = setTimeout(tick, 4500);
      }
      return;
    }
    if (state.hls) {
      if (playbackStallAttempts === 1) {
        state.hls.startLoad(cur);
      } else if (playbackStallAttempts === 2) {
        state.hls.recoverMediaError();
      } else if (playbackStallAttempts === 3) {
        try {
          state.hls.swapAudioCodec();
        } catch (_) {}
        state.hls.recoverMediaError();
      }
    } else if (playbackStallAttempts === 1) {
      try {
        videoEl.currentTime = cur + 0.1;
        videoEl.play().catch(() => {});
      } catch (_) {}
    }
    if (playbackStallAttempts < 4) {
      playbackStallTimer = setTimeout(tick, 5500);
    }
  };
  playbackStallTimer = setTimeout(tick, initialDelayMs);
}

function getPlaybackTransitionMode(uiPrefs = state.config?.ui) {
  const raw = uiPrefs?.playbackTransitionMode;
  if (raw === "smart" || raw === "fade" || raw === "artwork") return raw;
  return "smart";
}

function shouldUseCinemaFade(fromPreshow = false) {
  const mode = getPlaybackTransitionMode();
  if (mode === "fade") return true;
  if (mode === "artwork") return false;
  return Boolean(fromPreshow);
}

let cinemaCurtainGen = 0;
let cinemaCurtainActive = false;

function clearCinemaCurtain() {
  cinemaCurtainGen++;
  cinemaCurtainActive = false;
  const el = document.getElementById("cinemaTransitionCurtain");
  if (!el) return;
  el.classList.add("is-instant");
  el.classList.remove("is-black");
  void el.offsetWidth;
  el.classList.remove("is-instant");
}

function fadeCinemaCurtainToBlack(instant = false) {
  const gen = ++cinemaCurtainGen;
  cinemaCurtainActive = true;
  hidePlayerControlsImmediate();
  const el = document.getElementById("cinemaTransitionCurtain");
  if (!el) return Promise.resolve(gen);
  if (instant) {
    el.classList.add("is-instant", "is-black");
    void el.offsetWidth;
    el.classList.remove("is-instant");
    return Promise.resolve(gen);
  }
  el.classList.remove("is-instant");
  if (el.classList.contains("is-black")) return Promise.resolve(gen);
  el.classList.add("is-black");
  return new Promise((res) => setTimeout(() => res(gen), 360));
}

function revealCinemaCurtainWhenReady(gen, timeoutMs = 4500) {
  const el = document.getElementById("cinemaTransitionCurtain");
  if (!el) {
    cinemaCurtainActive = false;
    return;
  }
  let done = false;
  const reveal = () => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    videoEl.removeEventListener("playing", onFrameReady);
    videoEl.removeEventListener("canplay", onFrameReady);
    videoEl.removeEventListener("loadeddata", onFrameReady);
    videoEl.removeEventListener("error", reveal);
    if (gen !== cinemaCurtainGen) return;
    hidePlayerControlsImmediate();
    requestAnimationFrame(() => {
      if (gen !== cinemaCurtainGen) return;
      el.classList.remove("is-instant", "is-black");
      setTimeout(() => {
        if (gen === cinemaCurtainGen) cinemaCurtainActive = false;
      }, 420);
    });
  };
  const onFrameReady = () => {
    if (videoEl.readyState >= 2) reveal();
  };
  const timer = setTimeout(reveal, timeoutMs);
  if (videoEl.readyState >= 2 && !videoEl.paused) {
    reveal();
    return;
  }
  videoEl.addEventListener("playing", onFrameReady, { once: true });
  videoEl.addEventListener("canplay", onFrameReady, { once: true });
  videoEl.addEventListener("loadeddata", onFrameReady, { once: true });
  videoEl.addEventListener("error", reveal, { once: true });
}

function attachMediaSource(info, startAtSeconds, autoPlay, opts = {}) {
  clearPlaybackStallWatchdog();
  clearHlsRebufferCushion();
  hlsFragLoadingStartedAt = 0;
  if (mediaSourceAbort) {
    mediaSourceAbort.abort();
  }
  const ac = new AbortController();
  mediaSourceAbort = ac;

  const cachedSp = getCachedServerSpeed(info.serverId);
  hitchDebug.setPlaybackMeta({
    serverId: info.serverId,
    server: info.serverName || info.serverId,
    playMethod: info.playMethod || (info.isHls ? "HLS" : "DirectPlay"),
    playModeLabel: info.playModeLabel || "",
    videoCodec: info.videoCodec || "?",
    isHls: Boolean(info.isHls),
    srcMbps: info.sourceBitrateBps ? Number((info.sourceBitrateBps / 1_000_000).toFixed(1)) : null,
    capMbps: info.maxBitrateBps ? Number((info.maxBitrateBps / 1_000_000).toFixed(1)) : null,
    srvSpeedMbps: cachedSp?.mbps ?? null,
    reasons: info.transcodeReasons?.length ? info.transcodeReasons : undefined,
  });

  videoEl.poster = opts.suppressPoster ? "" : info.backdropUrl || info.posterUrl || "";

  const onReady = () => {
    if (ac.signal.aborted) return;
    videoEl.playbackRate = state.playbackSpeed;
    const dur = getEffectiveDuration();
    if (startAtSeconds > 2 && (dur === 0 || startAtSeconds < dur - 10)) {
      try {
        videoEl.currentTime = startAtSeconds;
      } catch (_) {}
    }
    updateTimelineUI();
    updateFinishTimeUI();
    if (autoPlay) {
      videoEl
        .play()
        .then(() => updatePlayPauseUI())
        .catch(() => updatePlayPauseUI());
    }
    reportProgress("start");
  };

  if (info.isHls && window.Hls?.isSupported()) {
    videoEl.removeAttribute("crossorigin");
    const hls = new window.Hls({
      enableWorker: true,
      lowLatencyMode: false,
      startFragPrefetch: true,
      backBufferLength: 30,
      maxBufferLength: 45,
      maxMaxBufferLength: 90,
      maxBufferSize: 120 * 1000 * 1000,
      maxBufferHole: 1.0,
      nudgeOffset: 0.2,
      nudgeMaxRetry: 12,
      highBufferWatchdogPeriod: 2,
      fragLoadingTimeOut: 30000,
      fragLoadingMaxRetry: 6,
      fragLoadingRetryDelay: 1000,
      manifestLoadingTimeOut: 20000,
      levelLoadingTimeOut: 20000,
      startPosition: startAtSeconds > 2 ? startAtSeconds : -1,
    });
    let lastMediaRecoverAt = 0;
    let mediaRecoverCount = 0;
    let lastNetworkRecoverAt = 0;
    let fragCount = 0;
    state.hls = hls;
    hls.loadSource(info.streamUrl);
    hls.attachMedia(videoEl);
    hls.on(window.Hls.Events.MANIFEST_PARSED, () => {
      if (ac.signal.aborted) return;
      videoEl.playbackRate = state.playbackSpeed;
      updateTimelineUI();
      updateFinishTimeUI();
      if (autoPlay) {
        videoEl
          .play()
          .then(() => updatePlayPauseUI())
          .catch(() => updatePlayPauseUI());
      }
      reportProgress("start");
    });
    hls.on(window.Hls.Events.FRAG_LOADING, () => {
      if (ac.signal.aborted) return;
      hlsFragLoadingStartedAt = performance.now();
    });
    hls.on(window.Hls.Events.FRAG_LOADED, (_ev, data) => {
      if (ac.signal.aborted) return;
      hlsFragLoadingStartedAt = 0;
      fragCount++;
      const st = data?.frag?.stats;
      if (!st || !st.loading) return;
      const totalMs = Math.max(0, (st.loading.end || 0) - (st.loading.start || 0));
      const ttfbMs = st.loading.first ? Math.max(0, st.loading.first - st.loading.start) : 0;
      const dlMs = st.loading.first ? Math.max(1, st.loading.end - st.loading.first) : Math.max(1, totalMs);
      const bytes = st.loaded || st.total || 0;
      const dlMbps = bytes > 0 ? (bytes * 8) / (dlMs * 1000) : 0;
      hitchDebug.recordHlsFragment({
        sn: data.frag.sn,
        totalMs,
        ttfbMs,
        dlMs,
        dlMbps,
        kb: Math.round(bytes / 1024),
        dur: data.frag.duration || 0,
      });
    });
    hls.on(window.Hls.Events.FRAG_BUFFERED, () => {
      if (ac.signal.aborted || !hlsRebuffering) return;
      const buf = getVideoBufferAheadSec();
      if (buf >= 4.5) {
        clearHlsRebufferCushion();
        hitchDebug.logEvent("hls_rebuffer_done", `Resuming playback with ${buf.toFixed(1)}s buffered`, hitchDebug.snapshotContext());
        videoEl.play().catch(() => {});
      }
    });
    hls.on(window.Hls.Events.ERROR, (_ev, data) => {
      if (!data || ac.signal.aborted) return;
      hlsFragLoadingStartedAt = 0;
      hitchDebug.logEvent(
        data.fatal ? "hls_fatal" : "hls_warn",
        `${data.type}/${data.details}${data.reason ? `: ${data.reason}` : ""}`,
        hitchDebug.snapshotContext(),
        Boolean(data.fatal || data.details === window.Hls.ErrorDetails.BUFFER_STALLED_ERROR)
      );
      if (!data.fatal) {
        if (data.details === window.Hls.ErrorDetails.BUFFER_STALLED_ERROR) {
          if (!tryNudgeOverBufferHole(2.5)) {
            const buf = getVideoBufferAheadSec();
            if (!videoEl.paused && !videoEl.ended && buf < 0.3 && !hlsRebuffering) {
              // Brief rebuffer cushion: pause up to 6s until ~4.5s accumulates so it doesn't stutter every 3s
              hlsRebuffering = true;
              videoEl.pause();
              hitchDebug.logEvent("hls_rebuffer_start", `Pausing to rebuild buffer cushion (buf=${buf.toFixed(2)}s)`, hitchDebug.snapshotContext(), true);
              hlsRebufferTimer = setTimeout(() => {
                if (!hlsRebuffering || ac.signal.aborted) return;
                clearHlsRebufferCushion();
                videoEl.play().catch(() => {});
              }, 6000);
            } else {
              armPlaybackStallWatchdog();
            }
          }
        }
        return;
      }
      const now = Date.now();
      if (data.type === window.Hls.ErrorTypes.NETWORK_ERROR) {
        if (now - lastNetworkRecoverAt > 2000) {
          lastNetworkRecoverAt = now;
          hls.startLoad();
        }
      } else if (data.type === window.Hls.ErrorTypes.MEDIA_ERROR) {
        if (now - lastMediaRecoverAt > 3000) {
          lastMediaRecoverAt = now;
          mediaRecoverCount++;
          if (mediaRecoverCount === 2) {
            try {
              hls.swapAudioCodec();
            } catch (_) {}
          }
          if (mediaRecoverCount <= 4) {
            hls.recoverMediaError();
          } else {
            showToast("Stream error — try switching Quality or Open in MPV", "warn");
          }
        }
      } else {
        showToast("Stream error — try switching Quality or Open in MPV", "warn");
      }
    });
  } else {
    // Enable CORS on Jellyfin Direct Play so Ambilight can inspect baked-in letterbox bars;
    // if a reverse proxy strips ACAO headers, retry without CORS; if Direct Play still cannot
    // decode (e.g. exotic MKV/codec edge case), seamlessly fall back to HLS Direct Stream.
    let retriedWithoutCors = false;
    let fellBackToHls = false;
    const onDirectError = () => {
      if (ac.signal.aborted) return;
      if (!retriedWithoutCors && videoEl.crossOrigin && videoEl.readyState === 0) {
        retriedWithoutCors = true;
        videoEl.removeAttribute("crossorigin");
        videoEl.src = info.streamUrl;
        videoEl.load();
        return;
      }
      if (!fellBackToHls && info.hlsUrl && window.Hls?.isSupported() && videoEl.readyState < 2) {
        fellBackToHls = true;
        hitchDebug.logEvent(
          "direct_play_fallback_hls",
          `Direct Play failed (err=${videoEl.error?.code ?? "?"}), switching seamlessly to HLS`,
          hitchDebug.snapshotContext(),
          true
        );
        const fallbackInfo = {
          ...info,
          streamUrl: info.hlsUrl,
          isHls: true,
          playMethod: "DirectStream",
          playModeLabel: "Direct Stream · HLS Fallback",
        };
        state.nowPlaying = fallbackInfo;
        const multiSrv = getEnabledJellyfinServers().length >= 2;
        document.getElementById("playerSubtitle").textContent = [
          fallbackInfo.subtitle,
          fallbackInfo.playModeLabel,
          multiSrv ? fallbackInfo.serverName : "",
        ]
          .filter(Boolean)
          .join(" · ");
        attachMediaSource(fallbackInfo, startAtSeconds, autoPlay);
      }
    };
    videoEl.crossOrigin = "anonymous";
    videoEl.addEventListener("error", onDirectError, { signal: ac.signal });
    videoEl.src = info.streamUrl;
    videoEl.addEventListener("loadedmetadata", onReady, { once: true, signal: ac.signal });
  }
}

async function reloadCurrentStream(seekSeconds, shouldPlay) {
  const np = state.nowPlaying;
  if (!np) return;
  const gen = ++state.streamReloadGen;
  const itemId = np.itemId;
  const tier = QUALITY_TIERS.find((t) => t.id === state.qualityId) || QUALITY_TIERS[0];

  videoEl.pause();
  await destroyHlsAndSession();
  if (gen !== state.streamReloadGen) return;
  videoEl.removeAttribute("src");
  videoEl.load();
  updatePlayPauseUI();

  try {
    const caps = await probeClientMediaCapabilities();
    const info = await invoke("jellyfin_playback_info", {
      itemId,
      serverId: np.serverId || null,
      maxBitrateBps: getEffectiveMaxBitrateBps(np.serverId, tier),
      audioStreamIndex: state.selectedAudioIndex,
      burnSubtitleIndex: state.burnedSubtitleIndex,
      forceTranscode: tier.forceTranscode,
      clientCaps: caps,
    });
    if (gen !== state.streamReloadGen) {
      if (info?.playSessionId) {
        invoke("jellyfin_stop_encoding", { playSessionId: info.playSessionId, serverId: info.serverId || null }).catch(() => {});
      }
      return;
    }
    state.nowPlaying = info;
    const multiSrv = getEnabledJellyfinServers().length >= 2;
    document.getElementById("playerSubtitle").textContent = [
      info.subtitle,
      info.playModeLabel,
      multiSrv ? info.serverName : "",
    ]
      .filter(Boolean)
      .join(" · ");
    attachMediaSource(info, seekSeconds, shouldPlay);
  } catch (err) {
    if (gen !== state.streamReloadGen) return;
    showToast(`Stream switch failed: ${err}`, "danger");
  }
}

// ============================================================================
// Cinema Pre-Show Prompt & Continuous Era-Matched Trailer Engine
// ============================================================================
function promptCinemaPreShow(movieTitle, movieYear, resumeSeconds = 0, defaultFromStart = false) {
  return new Promise((resolve) => {
    const backdrop = document.createElement("div");
    backdrop.className = "ui-modal-backdrop";
    const eraLabel = movieYear ? `${movieYear}` : "Era";
    const hasResume = resumeSeconds > 15;
    let startFromZero = Boolean(defaultFromStart);

    const resumeChoiceHtml = hasResume
      ? `
        <div class="ui-seg-group" data-role="start-pos-seg" style="align-self: flex-start; margin-top: 2px;">
          <button type="button" class="ui-seg-btn${!startFromZero ? " active" : ""}" data-pos="resume">Resume (${esc(fmtTime(resumeSeconds))})</button>
          <button type="button" class="ui-seg-btn${startFromZero ? " active" : ""}" data-pos="start">Start from Beginning</button>
        </div>
      `
      : "";

    backdrop.innerHTML = `
      <div class="fs-preshow-modal-card" role="dialog" aria-modal="true" aria-label="Cinema Pre-Show">
        <span class="fs-preshow-kicker">CINEMA PRE-SHOW${movieYear ? ` · ${esc(movieYear)}` : ""}</span>
        <h3 class="ui-card-title" style="font-size: 15px;">Watch Trailers Before ${esc(movieTitle)}?</h3>
        <div class="ui-row-desc" style="line-height: 1.5;">
          Play random theatrical movie trailers from ${esc(eraLabel)} back-to-back before the feature presentation.
        </div>
        ${resumeChoiceHtml}
        <div class="fs-preshow-modal-actions">
          <button type="button" class="ui-btn" data-role="skip-movie">Start Movie</button>
          <button type="button" class="ui-btn is-accent" data-role="play-trailers">Watch Trailers</button>
        </div>
      </div>
    `;

    backdrop.querySelectorAll('[data-role="start-pos-seg"] .ui-seg-btn').forEach((btn) => {
      btn.addEventListener("click", () => {
        backdrop
          .querySelectorAll('[data-role="start-pos-seg"] .ui-seg-btn')
          .forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        startFromZero = btn.dataset.pos === "start";
      });
    });

    let settled = false;
    const finish = (choice) => {
      if (settled) return;
      settled = true;
      document.removeEventListener("keydown", onKey);
      backdrop.remove();
      resolve({ choice, forceFromStart: startFromZero });
    };
    const onKey = (e) => {
      if (e.key === "Escape") finish("cancel");
    };

    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) finish("cancel");
    });
    backdrop.querySelector('[data-role="skip-movie"]').addEventListener("click", () => finish("movie"));
    backdrop.querySelector('[data-role="play-trailers"]').addEventListener("click", () => finish("trailers"));

    document.addEventListener("keydown", onKey);
    document.body.appendChild(backdrop);
    backdrop.querySelector('[data-role="play-trailers"]').focus();
  });
}

function promptResumeOrStartFromBeginning(movieTitle, resumeSeconds) {
  return new Promise((resolve) => {
    const backdrop = document.createElement("div");
    backdrop.className = "ui-modal-backdrop";
    backdrop.innerHTML = `
      <div class="fs-preshow-modal-card" role="dialog" aria-modal="true" aria-label="Resume Playback">
        <span class="fs-preshow-kicker">CONTINUE WATCHING</span>
        <h3 class="ui-card-title" style="font-size: 15px;">${esc(movieTitle)}</h3>
        <div class="ui-row-desc" style="line-height: 1.5;">
          Would you like to pick up where you left off at <strong>${esc(fmtTime(resumeSeconds))}</strong> or start over from the beginning?
        </div>
        <div class="fs-preshow-modal-actions">
          <button type="button" class="ui-btn" data-role="from-start">Start from Beginning</button>
          <button type="button" class="ui-btn is-accent" data-role="resume-now">Resume (${esc(fmtTime(resumeSeconds))})</button>
        </div>
      </div>
    `;

    let settled = false;
    const finish = (mode) => {
      if (settled) return;
      settled = true;
      document.removeEventListener("keydown", onKey);
      backdrop.remove();
      resolve(mode);
    };
    const onKey = (e) => {
      if (e.key === "Escape") finish("cancel");
    };

    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) finish("cancel");
    });
    backdrop.querySelector('[data-role="from-start"]').addEventListener("click", () => finish("start"));
    backdrop.querySelector('[data-role="resume-now"]').addEventListener("click", () => finish("resume"));

    document.addEventListener("keydown", onKey);
    document.body.appendChild(backdrop);
    backdrop.querySelector('[data-role="resume-now"]').focus();
  });
}

function shuffleArrayInPlace(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function stopCompanionAndPreloadMedia() {
  state.companionAudioActive = false;
  if (trailerAudioEl) {
    trailerAudioEl.pause();
    trailerAudioEl.removeAttribute("src");
    trailerAudioEl.load();
  }
  if (preloadVideoEl) {
    preloadVideoEl.pause();
    preloadVideoEl.removeAttribute("src");
    preloadVideoEl.load();
  }
  if (preloadAudioEl) {
    preloadAudioEl.pause();
    preloadAudioEl.removeAttribute("src");
    preloadAudioEl.load();
  }
}

function stopCinemaPreShow(restoreFeatureInspector = false) {
  const saved = state.preshow.savedFeatureItem;
  state.preshow.active = false;
  state.singleTrailerActive = false;
  state.timeMachineActive = false;
  state.preshow.token++;
  state.preshow.playGen++;
  state.preshow.savedFeatureItem = null;
  stopCompanionAndPreloadMedia();
  playerStage.classList.remove("is-preshow-mode", "is-single-trailer-mode", "is-timemachine-mode");
  const loadingEl = document.getElementById("preshowLoading");
  if (loadingEl) loadingEl.hidden = true;
  const triviaOv = document.getElementById("preshowTriviaOverlay");
  if (triviaOv) triviaOv.hidden = true;
  if (restoreFeatureInspector && saved) {
    selectInspectorItem(saved);
  }
}

async function mountNative1080pTrailerStream(stream, { title, subtitle, gen }) {
  await destroyHlsAndSession();
  videoEl.pause();
  if (trailerAudioEl) {
    trailerAudioEl.pause();
    trailerAudioEl.removeAttribute("src");
    trailerAudioEl.load();
  }

  state.nowPlaying = {
    itemId: "",
    mediaSourceId: "",
    playSessionId: "",
    title,
    subtitle,
    runtimeSeconds: 0,
    isTrailer: true,
  };

  document.getElementById("playerTitle").textContent = title;
  document.getElementById("playerSubtitle").textContent = subtitle;
  computeAndRenderTimelineNotches();
  updateFinishTimeUI();
  playerEmpty.hidden = true;
  playerStage.classList.add("has-media");
  if (!cinemaCurtainActive && !state.preshow.active) {
    revealPlayerControls();
  }

  state.companionAudioActive = Boolean(stream.audioUrl);
  videoEl.removeAttribute("crossorigin");
  videoEl.poster = "";
  videoEl.playbackRate = 1;
  videoEl.src = stream.videoUrl;

  if (state.companionAudioActive && trailerAudioEl) {
    trailerAudioEl.src = stream.audioUrl;
    trailerAudioEl.volume = videoEl.volume;
    trailerAudioEl.muted = videoEl.muted;
    trailerAudioEl.playbackRate = 1;

    // Wait for both 1080p video and AAC audio streams to buffer initial frames so they start in lockstep
    await Promise.all([
      new Promise((res) => {
        if (videoEl.readyState >= 3) return res();
        const done = () => res();
        videoEl.addEventListener("canplay", done, { once: true });
        videoEl.addEventListener("error", done, { once: true });
        setTimeout(done, 3500);
      }),
      new Promise((res) => {
        if (trailerAudioEl.readyState >= 3) return res();
        const done = () => res();
        trailerAudioEl.addEventListener("canplay", done, { once: true });
        trailerAudioEl.addEventListener("error", done, { once: true });
        setTimeout(done, 3500);
      }),
    ]);

    if (gen !== state.preshow.playGen) return;
    trailerAudioEl.currentTime = videoEl.currentTime || 0;
    await Promise.allSettled([videoEl.play(), trailerAudioEl.play()]);
    updatePlayPauseUI();
  } else {
    videoEl.addEventListener(
      "loadedmetadata",
      () => {
        if (gen !== state.preshow.playGen) return;
        videoEl.play().then(updatePlayPauseUI).catch(updatePlayPauseUI);
      },
      { once: true }
    );
  }
}

function preloadUpcomingPreshowTrailers() {
  const ps = state.preshow;
  if (!ps.active || ps.queue.length <= 1) return;

  // Find next valid trailer in queue and pre-resolve + pre-buffer its 1080p bytes in hidden <video>/<audio>
  let nextIdx = (ps.index + 1) % ps.queue.length;
  let checked = 0;
  while (ps.failedKeys.has(ps.queue[nextIdx]?.youtubeKey) && checked < ps.queue.length) {
    nextIdx = (nextIdx + 1) % ps.queue.length;
    checked++;
  }
  const nextItem = ps.queue[nextIdx];
  if (!nextItem || ps.failedKeys.has(nextItem.youtubeKey)) return;

  resolveTrailerStreamCached(nextItem.youtubeKey, {
    fallbackKeys: nextItem.fallbackKeys || [],
    movieTitle: nextItem.title,
    movieYear: nextItem.year,
  })
    .then((stream) => {
      if (!ps.active) return;
      if (preloadVideoEl && preloadVideoEl.src !== stream.videoUrl) {
        preloadVideoEl.src = stream.videoUrl;
        preloadVideoEl.load();
      }
      if (stream.audioUrl && preloadAudioEl && preloadAudioEl.src !== stream.audioUrl) {
        preloadAudioEl.src = stream.audioUrl;
        preloadAudioEl.load();
      }
    })
    .catch(() => {});

  // Also pre-warm the URL resolver cache for index + 2 so rapid Next clicks never wait
  const afterIdx = (nextIdx + 1) % ps.queue.length;
  const afterItem = ps.queue[afterIdx];
  if (afterItem && !ps.failedKeys.has(afterItem.youtubeKey)) {
    resolveTrailerStreamCached(afterItem.youtubeKey, {
      fallbackKeys: afterItem.fallbackKeys || [],
      movieTitle: afterItem.title,
      movieYear: afterItem.year,
    }).catch(() => {});
  }
}

function playCinemaBumperChord() {
  if (videoEl.muted || videoEl.volume <= 0.02) return;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const master = ctx.createGain();
    const vol = Math.min(0.18, videoEl.volume * 0.18);
    master.gain.setValueAtTime(0.0001, now);
    master.gain.exponentialRampToValueAtTime(vol, now + 1.0);
    master.gain.setValueAtTime(vol, now + 2.3);
    master.gain.exponentialRampToValueAtTime(0.0001, now + 3.6);
    master.connect(ctx.destination);

    for (const freq of [73.42, 146.83, 220.0, 293.66, 329.63, 440.0]) {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = freq < 160 ? "triangle" : "sine";
      osc.frequency.setValueAtTime(freq, now);
      g.gain.setValueAtTime(freq < 160 ? 0.32 : 0.14, now);
      osc.connect(g);
      g.connect(master);
      osc.start(now);
      osc.stop(now + 3.7);
    }
    setTimeout(() => ctx.close().catch(() => {}), 4000);
  } catch (_) {}
}

function runFeaturePresentationBumper(featureMeta) {
  const overlay = document.getElementById("featureBumperOverlay");
  if (!overlay || state.config?.ui?.featureBumper === false) {
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    state.bumperActive = true;
    const movieTitle = featureMeta?.title || "Feature Presentation";
    const metaParts = [];
    if (featureMeta?.year) metaParts.push(String(featureMeta.year));
    if (featureMeta?.runtimeMinutes) metaParts.push(`${featureMeta.runtimeMinutes} MIN`);
    if (typeof featureMeta?.rating === "number" && featureMeta.rating > 0) {
      metaParts.push(`★ ${featureMeta.rating.toFixed(1)}`);
    }
    if (metaParts.length === 0) metaParts.push("FEATURE FILM");

    overlay.classList.remove("is-fading-out");

    // Re-trigger CSS keyframe animation cleanly while populating the Movie Poster Card!
    const oldInner = overlay.querySelector(".fs-bumper-inner");
    const inner = oldInner ? oldInner.cloneNode(true) : null;
    if (inner && oldInner) {
      oldInner.replaceWith(inner);
    }

    const titleEl = document.getElementById("bumperMovieTitle");
    const metaEl = document.getElementById("bumperMovieMeta");
    const posterBox = document.getElementById("bumperPosterBox");
    const cardEl = document.getElementById("bumperFeatureCard");

    if (titleEl) titleEl.textContent = movieTitle;
    if (metaEl) metaEl.textContent = metaParts.join(" · ");
    if (posterBox) {
      if (featureMeta?.posterUrl) {
        posterBox.innerHTML = `<img src="${esc(featureMeta.posterUrl)}" alt="${esc(movieTitle)}" />`;
        posterBox.hidden = false;
      } else {
        posterBox.innerHTML = `<div class="fs-poster-fallback">${esc(movieTitle)}</div>`;
        posterBox.hidden = false;
      }
    }
    if (cardEl) {
      cardEl.style.setProperty("--bumper-glow", "#f5c156");
      if (featureMeta?.posterUrl) {
        getPosterColor(featureMeta.posterUrl).then((color) => {
          if (color && state.bumperActive) {
            cardEl.style.setProperty("--bumper-glow", color);
          }
        });
      }
    }

    overlay.hidden = false;
    playCinemaBumperChord();

    let finished = false;
    let fadeTimer = null;
    let doneTimer = null;

    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(fadeTimer);
      clearTimeout(doneTimer);
      overlay.removeEventListener("click", finish);
      overlay.classList.add("is-fading-out");
      setTimeout(() => {
        overlay.hidden = true;
        overlay.classList.remove("is-fading-out");
        state.bumperActive = false;
      }, 480);
      resolve();
    };

    overlay.addEventListener("click", finish);
    fadeTimer = setTimeout(() => {
      overlay.classList.add("is-fading-out");
    }, 3350);
    doneTimer = setTimeout(finish, 3800);
  });
}

async function transitionFromPreshowToFeature() {
  const targetId = state.preshow.featureItemId;
  const serverId = state.preshow.featureServerId || null;
  const forceFromStart = Boolean(state.preshow.forceFromStart);
  const featureMeta = state.preshow.featureMeta || {
    title: state.preshow.featureTitle,
  };
  const useFade = shouldUseCinemaFade(true);
  let curtainGen = cinemaCurtainGen;
  if (useFade) {
    // Smoothly fade the last trailer to black before cutting or showing the bumper
    curtainGen = await fadeCinemaCurtainToBlack(false);
  }
  stopCinemaPreShow(true);
  videoEl.pause();
  videoEl.removeAttribute("src");
  videoEl.load();
  if (!targetId) {
    clearCinemaCurtain();
    return;
  }

  // Ensure the right-hand Inspector card immediately displays the feature movie card too!
  if (!state.selectedItem || state.selectedItem.isPreshowPreview) {
    selectInspectorItem({
      key: `jf:${targetId}`,
      source: "jellyfin",
      id: targetId,
      jellyfinMediaId: targetId,
      mediaType: "movie",
      mediaStatus: 5,
      title: featureMeta.title || "Feature Movie",
      year: featureMeta.year,
      rating: featureMeta.rating,
      overview: featureMeta.overview || "",
      posterUrl: featureMeta.posterUrl || null,
    });
  }

  const runBumper = state.config?.ui?.featureBumper !== false;
  if (runBumper && useFade) {
    // Overlap loading & buffering the feature movie IN PARALLEL behind the Feature Presentation bumper,
    // holding the black curtain so zero movie artwork flashes before frame 1 fades in!
    const bumperDone = runFeaturePresentationBumper(featureMeta);
    const loadDone = playJellyfinItem(targetId, {
      skipPreShow: true,
      forceFromStart,
      serverId: serverId || undefined,
      explicitServerId: Boolean(serverId),
      cinemaFadeFromBlack: true,
      deferPlayUntilBumper: true,
      curtainGen,
    });
    await Promise.allSettled([bumperDone, loadDone]);
    if (state.nowPlaying && !state.nowPlaying.isTrailer) {
      videoEl
        .play()
        .then(() => updatePlayPauseUI())
        .catch(() => updatePlayPauseUI());
      revealCinemaCurtainWhenReady(curtainGen, 5000);
    } else {
      clearCinemaCurtain();
    }
    return;
  }

  if (runBumper) {
    await runFeaturePresentationBumper(featureMeta);
  }
  await playJellyfinItem(targetId, {
    skipPreShow: true,
    forceFromStart,
    serverId: serverId || undefined,
    explicitServerId: Boolean(serverId),
    cinemaFadeFromBlack: useFade,
    curtainGen,
  });
}

async function loadCurrentPreshowTrailer() {
  const ps = state.preshow;
  if (!ps.active || ps.queue.length === 0) return;

  const playable = ps.queue.filter((t) => !ps.failedKeys.has(t.youtubeKey));
  if (playable.length === 0) {
    const targetId = ps.featureItemId;
    const serverId = ps.featureServerId || null;
    const forceFromStart = Boolean(ps.forceFromStart);
    stopCinemaPreShow(true);
    showToast("Starting feature presentation…", "ok");
    if (targetId) {
      playJellyfinItem(targetId, {
        skipPreShow: true,
        forceFromStart,
        serverId: serverId || undefined,
        explicitServerId: Boolean(serverId),
      });
    }
    return;
  }

  if (ps.index >= ps.queue.length) {
    shuffleArrayInPlace(ps.queue);
    ps.index = 0;
  }
  while (ps.failedKeys.has(ps.queue[ps.index]?.youtubeKey)) {
    ps.index = (ps.index + 1) % ps.queue.length;
  }

  const current = ps.queue[ps.index];
  const gen = ++ps.playGen;
  const loadingEl = document.getElementById("preshowLoading");

  // Update the right-hand Inspector card to preview the CURRENT movie trailer playing!
  selectInspectorItem({
    key: current.tmdbId ? `tmdb:movie:${current.tmdbId}` : `trailer:${current.youtubeKey}`,
    source: current.tmdbId ? "seerr" : "jellyfin",
    id: current.jellyfinMediaId || undefined,
    jellyfinMediaId: current.jellyfinMediaId || null,
    tmdbId: current.tmdbId || null,
    mediaType: "movie",
    mediaStatus: current.mediaStatus || (current.jellyfinMediaId ? 5 : 1),
    title: current.title,
    year: current.year,
    rating: current.rating,
    overview: current.overview || current.trailerName || "",
    posterUrl: current.posterUrl || null,
    isPreshowPreview: true,
  });

  // Keep the stage black while swapping trailers when cinema fades are active
  const useFade = shouldUseCinemaFade(true);
  const curtainGen = useFade ? await fadeCinemaCurtainToBlack(true) : cinemaCurtainGen;

  // Only show loading curtain if this trailer wasn't pre-resolved yet
  const alreadyCached = trailerStreamCache.has(current.youtubeKey);
  if (!alreadyCached) {
    document.getElementById("preshowKicker").textContent = "CINEMA PRE-SHOW · 1080P HD";
    document.getElementById("preshowLoadingTitle").textContent = `${current.title} (${current.year})`;
    document.getElementById("preshowLoadingDesc").textContent = `Up Next: ${ps.featureTitle}`;
    loadingEl.hidden = false;
  }

  try {
    const stream = await resolveTrailerStreamCached(current.youtubeKey, {
      fallbackKeys: current.fallbackKeys || [],
      movieTitle: current.title,
      movieYear: current.year,
    });
    if (!ps.active || gen !== ps.playGen) return;
    loadingEl.hidden = true;

    const autoLimit = Number(state.config?.ui?.trailerAutoStartCount ?? 0);
    const countTag =
      !state.timeMachineActive && autoLimit > 0 ? ` (${ps.playedCount + 1} OF ${autoLimit})` : "";
    const subPrefix = state.timeMachineActive
      ? `${ps.featureTitle.toUpperCase()} · 1080P HD`
      : `CINEMA PRE-SHOW${countTag} · 1080P HD · UP NEXT: ${ps.featureTitle.toUpperCase()}`;

    await mountNative1080pTrailerStream(stream, {
      title: `${current.title} (${current.year})`,
      subtitle: subPrefix,
      gen,
    });
    if (useFade) {
      revealCinemaCurtainWhenReady(curtainGen, 3500);
    }

    // Immediately kick off background 1080p preloading of the NEXT trailer!
    preloadUpcomingPreshowTrailers();
  } catch (_) {
    if (!ps.active || gen !== ps.playGen) return;
    ps.failedKeys.add(current.youtubeKey);
    ps.index++;
    loadCurrentPreshowTrailer();
  }
}

async function advancePreshowTrailer(markCurrentFailed = false) {
  const ps = state.preshow;
  if (!ps.active || ps.queue.length === 0) return;
  if (markCurrentFailed && ps.queue[ps.index]) {
    ps.failedKeys.add(ps.queue[ps.index].youtubeKey);
  } else {
    ps.playedCount++;
    const autoLimit = Number(state.config?.ui?.trailerAutoStartCount ?? 0);
    if (!state.timeMachineActive && autoLimit > 0 && ps.playedCount >= autoLimit) {
      transitionFromPreshowToFeature();
      return;
    }
    // Optional Retro Cinema Trivia Slide between trailers when enabled in Settings!
    if (
      !state.timeMachineActive &&
      state.config?.ui?.preshowTriviaSlides !== false &&
      state.currentTriviaFacts.length > 0 &&
      ps.playedCount % 2 === 1
    ) {
      const fact =
        state.currentTriviaFacts[Math.floor((ps.playedCount - 1) / 2) % state.currentTriviaFacts.length];
      videoEl.pause();
      if (trailerAudioEl) trailerAudioEl.pause();
      await showPreshowTriviaSlide(fact, `FEATURE TRIVIA · ${ps.featureTitle.toUpperCase()}`);
      if (!ps.active) return;
    }
  }
  if (shouldUseCinemaFade(true) && !markCurrentFailed) {
    await fadeCinemaCurtainToBlack(false);
    if (!ps.active) return;
  }
  ps.index++;
  loadCurrentPreshowTrailer();
}

async function startCinemaPreShow({
  itemId,
  serverId = null,
  title,
  year,
  tmdbId,
  posterUrl,
  rating,
  overview,
  runtimeMinutes,
  forceFromStart = false,
}) {
  if (state.nowPlaying && !state.nowPlaying.isTrailer) {
    reportProgress("stop");
    await destroyHlsAndSession();
  }
  stopCompanionAndPreloadMedia();
  videoEl.pause();
  videoEl.removeAttribute("src");
  videoEl.load();
  closePlayerPopovers();

  const token = ++state.preshow.token;
  state.preshow.active = true;
  state.singleTrailerActive = false;
  state.preshow.featureItemId = itemId;
  state.preshow.featureServerId = serverId || splitQualifiedId(itemId).serverId || null;
  state.preshow.featureTitle = title || "Feature Movie";
  state.preshow.forceFromStart = Boolean(forceFromStart);
  state.preshow.featureMeta = {
    title: title || "Feature Movie",
    year: year || "",
    posterUrl: posterUrl || state.selectedItem?.posterUrl || null,
    rating: rating ?? state.selectedItem?.rating ?? null,
    overview: overview || state.selectedItem?.overview || "",
    runtimeMinutes: runtimeMinutes || null,
  };
  state.preshow.savedFeatureItem = state.selectedItem ? { ...state.selectedItem } : null;

  // Backfill feature movie poster/runtime in background if not yet present so the bumper card has full artwork
  if (!state.preshow.featureMeta.posterUrl || !state.preshow.featureMeta.runtimeMinutes) {
    invoke("jellyfin_item_detail", { itemId })
      .then((det) => {
        if (!state.preshow.active || state.preshow.token !== token) return;
        state.preshow.featureMeta = {
          title: det.item.title || title,
          year: det.item.year || year || "",
          posterUrl: det.item.posterUrl || state.preshow.featureMeta.posterUrl,
          rating: det.item.rating ?? state.preshow.featureMeta.rating,
          overview: det.item.overview || state.preshow.featureMeta.overview,
          runtimeMinutes: det.runtimeMinutes || null,
        };
      })
      .catch(() => {});
  }
  // Fetch movie trivia facts in background for Pre-Show Trivia Slides & Ice Cream Break!
  state.currentTriviaFacts = [];
  if (tmdbId && state.seerrConnected) {
    invoke("seerr_media_detail", { mediaType: "movie", tmdbId })
      .then((sd) => {
        if (Array.isArray(sd?.triviaFacts) && sd.triviaFacts.length > 0) {
          state.currentTriviaFacts = sd.triviaFacts;
        }
      })
      .catch(() => {});
  }

  state.preshow.queue = [];
  state.preshow.index = 0;
  state.preshow.playedCount = 0;
  state.preshow.failedKeys = new Set();

  playerEmpty.hidden = true;
  playerStage.classList.add("is-preshow-mode");
  playerStage.classList.remove("is-single-trailer-mode", "has-media");

  const preshowLoading = document.getElementById("preshowLoading");
  document.getElementById("preshowKicker").textContent = "CINEMA PRE-SHOW · 1080P HD";
  document.getElementById("preshowLoadingTitle").textContent = "Dimming the lights…";
  document.getElementById("preshowLoadingDesc").textContent = year
    ? `Curating ${year} 1080p theatrical previews before ${title}`
    : `Curating 1080p theatrical previews before ${title}`;
  preshowLoading.hidden = false;

  if (state.windowMode === "full") {
    selectView("player", { preserveHistory: true });
  }

  try {
    const trailers = await invoke("get_cinema_trailers", {
      itemId,
      serverId: state.preshow.featureServerId || null,
      tmdbId: tmdbId || null,
      year: year || null,
    });
    if (!state.preshow.active || token !== state.preshow.token) return;

    if (!trailers || trailers.length === 0) {
      const fs = Boolean(state.preshow.forceFromStart);
      const srvId = state.preshow.featureServerId || null;
      stopCinemaPreShow(true);
      showToast("No era-matched trailers found — starting movie", "warn");
      await playJellyfinItem(itemId, {
        skipPreShow: true,
        forceFromStart: fs,
        serverId: srvId || undefined,
        explicitServerId: Boolean(srvId),
      });
      return;
    }

    state.preshow.queue = trailers;
    state.preshow.index = 0;
    await loadCurrentPreshowTrailer();
  } catch (err) {
    if (!state.preshow.active || token !== state.preshow.token) return;
    const fs = Boolean(state.preshow.forceFromStart);
    const srvId = state.preshow.featureServerId || null;
    stopCinemaPreShow(true);
    showToast(`Skipping trailers (${err})`, "warn");
    await playJellyfinItem(itemId, {
      skipPreShow: true,
      forceFromStart: fs,
      serverId: srvId || undefined,
      explicitServerId: Boolean(srvId),
    });
  }
}

async function playJellyfinItem(itemId, metaHint = null) {
  try {
    let forceFromStart = metaHint?.forceFromStart;
    let { serverId: resolvedServerId, rawItemId } = splitQualifiedId(itemId, metaHint?.serverId);
    let activeItemId = rawItemId || itemId;
    let resumeOverride = metaHint?.resumeSeconds;

    // If this title exists on 2+ servers and the user hasn't already picked a specific server, ask which one!
    if (!metaHint?.explicitServerId && metaHint?.mediaType !== "episode") {
      const candidateSources = resolveJellyfinSources({
        id: itemId,
        serverId: resolvedServerId,
        mediaType: metaHint?.mediaType,
        tmdbId: metaHint?.tmdbId,
        sources: metaHint?.sources,
      });
      if (candidateSources.length >= 2) {
        const picked = await promptChooseServer(metaHint?.title || "Media", candidateSources);
        if (!picked) return;
        activeItemId = picked.itemId;
        resolvedServerId = picked.serverId;
        resumeOverride = (picked.playbackPositionTicks || 0) / 10_000_000;
      } else if (candidateSources.length === 1) {
        activeItemId = candidateSources[0].itemId;
        resolvedServerId = candidateSources[0].serverId;
      }
    }

    // Resolve item metadata when Watch Trailers is enabled OR when user hasn't explicitly chosen Resume vs Start
    if ((state.config?.ui?.watchTrailers && !metaHint?.skipPreShow) || forceFromStart === undefined) {
      let mediaType = metaHint?.mediaType;
      let title = metaHint?.title;
      let year = metaHint?.year;
      let tmdbId = metaHint?.tmdbId;
      let posterUrl = metaHint?.posterUrl;
      let rating = metaHint?.rating;
      let overview = metaHint?.overview;
      let runtimeMinutes = metaHint?.runtimeMinutes;
      let resumeSeconds = resumeOverride;

      const known =
        state.library.find((x) => x.id === activeItemId && (!resolvedServerId || x.serverId === resolvedServerId)) ||
        state.continueWatching.find((x) => x.id === activeItemId && (!resolvedServerId || x.serverId === resolvedServerId));
      if (known) {
        mediaType = mediaType || known.mediaType;
        title = title || known.title;
        year = year || known.year;
        tmdbId = tmdbId || known.tmdbId;
        posterUrl = posterUrl || known.posterUrl;
        rating = rating ?? known.rating;
        overview = overview || known.overview;
        if (resumeSeconds === undefined) {
          resumeSeconds = (known.playbackPositionTicks || 0) / 10_000_000;
        }
      }
      if (!mediaType || !title || resumeSeconds === undefined) {
        try {
          const det = await invoke("jellyfin_item_detail", {
            itemId: activeItemId,
            serverId: resolvedServerId,
          });
          mediaType = mediaType || det.item.mediaType;
          title = title || det.item.title;
          year = year || det.item.year;
          tmdbId = tmdbId || det.item.tmdbId;
          posterUrl = posterUrl || det.item.posterUrl;
          rating = rating ?? det.item.rating;
          overview = overview || det.item.overview;
          runtimeMinutes = runtimeMinutes || det.runtimeMinutes;
          if (resumeSeconds === undefined) {
            resumeSeconds = (det.item.playbackPositionTicks || 0) / 10_000_000;
          }
        } catch (_) {}
      }

      if (state.config?.ui?.watchTrailers && !metaHint?.skipPreShow && mediaType === "movie") {
        const res = await promptCinemaPreShow(
          title || "Movie",
          year,
          resumeSeconds || 0,
          Boolean(forceFromStart)
        );
        if (res.choice === "cancel") return;
        forceFromStart = res.forceFromStart;
        if (res.choice === "trailers") {
          state.preshow.featureServerId = resolvedServerId || null;
          await startCinemaPreShow({
            itemId: resolvedServerId ? `${resolvedServerId}::${activeItemId}` : activeItemId,
            serverId: resolvedServerId || null,
            title: title || "Movie",
            year,
            tmdbId,
            posterUrl,
            rating,
            overview,
            runtimeMinutes,
            forceFromStart,
          });
          return;
        }
      } else if (forceFromStart === undefined && (resumeSeconds || 0) > 15) {
        const pick = await promptResumeOrStartFromBeginning(title || "Media", resumeSeconds);
        if (pick === "cancel") return;
        forceFromStart = pick === "start";
      }
    }

    stopCinemaPreShow(true);
    closeIceCreamOverlay();

    if (state.nowPlaying) {
      reportProgress("stop");
      await destroyHlsAndSession();
    }
    closePlayerPopovers();
    state.subtitleFetchGen++;
    state.streamReloadGen++;
    state.vttCues = [];
    lastRenderedCaption = "";
    state.selectedSubtitleIndex = -1;
    state.lastRememberedSubtitleIndex = null;
    state.burnedSubtitleIndex = null;
    state.selectedAudioIndex = null;
    captionLayer.hidden = true;
    document.getElementById("btnCcMenu").classList.remove("has-cc-on");

    const tier = QUALITY_TIERS.find((t) => t.id === state.qualityId) || QUALITY_TIERS[0];
    const caps = await probeClientMediaCapabilities();
    const info = await invoke("jellyfin_playback_info", {
      itemId: activeItemId,
      serverId: resolvedServerId,
      maxBitrateBps: getEffectiveMaxBitrateBps(resolvedServerId, tier),
      audioStreamIndex: null,
      burnSubtitleIndex: null,
      forceTranscode: tier.forceTranscode,
      clientCaps: caps,
    });

    state.nowPlaying = info;
    state.selectedAudioIndex = info.selectedAudioIndex ?? null;

    if (!state.selectedItem || state.selectedItem.isPreshowPreview) {
      selectInspectorItem({
        key: `jf:${info.serverId || "default"}:${info.itemId}`,
        source: "jellyfin",
        id: info.itemId,
        serverId: info.serverId,
        serverName: info.serverName,
        jellyfinMediaId: info.serverId ? `${info.serverId}::${info.itemId}` : info.itemId,
        mediaType: "movie",
        mediaStatus: 5,
        title: info.title,
        year: info.subtitle,
        overview: "",
        posterUrl: info.posterUrl,
      });
    }

    document.getElementById("playerTitle").textContent = info.title;
    const multiSrv = getEnabledJellyfinServers().length >= 2;
    document.getElementById("playerSubtitle").textContent = [
      info.subtitle,
      info.playModeLabel,
      multiSrv ? info.serverName : "",
    ]
      .filter(Boolean)
      .join(" · ");
    document.getElementById("qualityBadgeText").textContent = tier.badge;

    playerEmpty.hidden = true;
    playerStage.classList.add("has-media");
    revealPlayerControls();

    const startAt =
      !forceFromStart &&
      info.resumeSeconds > 10 &&
      info.resumeSeconds < (info.runtimeSeconds || Infinity) - 30
        ? info.resumeSeconds
        : 0;

    state.iceCream.triggered = false;
    state.iceCream.active = false;
    state.sessionStartedAt = Date.now();
    state.stubMintedForItemId = null;
    resetAmbilightState();
    cancelUpNextCountdown(false);
    closeDoubleFeatureIntermission();
    syncDoubleFeatureBadge();

    // Fetch trivia facts in background for Ice Cream Break if not already populated by Pre-Show
    if (state.currentTriviaFacts.length === 0 && info.tmdbId && state.seerrConnected) {
      invoke("seerr_media_detail", {
        mediaType: info.mediaType === "episode" ? "tv" : "movie",
        tmdbId: info.tmdbId,
      })
        .then((sd) => {
          if (Array.isArray(sd?.triviaFacts) && sd.triviaFacts.length > 0) {
            state.currentTriviaFacts = sd.triviaFacts;
          }
        })
        .catch(() => {});
    }

    computeAndRenderTimelineNotches();
    if (state.iceCream.armed) {
      if (startAt > state.iceCream.targetSeconds + 3) {
        state.iceCream.triggered = true;
        state.iceCream.startedBeforeTarget = false;
        computeAndRenderTimelineNotches();
      } else {
        state.iceCream.startedBeforeTarget = true;
      }
    }

    const autoSubTrack =
      typeof info.selectedSubtitleIndex === "number" && info.selectedSubtitleIndex >= 0
        ? (info.subtitleTracks || []).find((t) => t.index === info.selectedSubtitleIndex)
        : null;

    const useFade = shouldUseCinemaFade(Boolean(metaHint?.cinemaFadeFromBlack));
    const deferPlay = Boolean(metaHint?.deferPlayUntilBumper);
    let curtainGen = metaHint?.curtainGen;
    if (useFade) {
      if (curtainGen === undefined) {
        curtainGen = await fadeCinemaCurtainToBlack(true);
      }
    } else {
      clearCinemaCurtain();
    }

    if (autoSubTrack && !autoSubTrack.isText) {
      // Auto-selected bitmap/burn-in subtitle: preserve startAt & autoPlay directly without spinning up a wasted first stream
      applySubtitleTrack(info.selectedSubtitleIndex, { seekSeconds: startAt, shouldPlay: !deferPlay }).catch(() => {});
    } else {
      attachMediaSource(info, startAt, !deferPlay, { suppressPoster: useFade });
      if (autoSubTrack) {
        applySubtitleTrack(info.selectedSubtitleIndex, { seekSeconds: startAt, shouldPlay: !deferPlay }).catch(() => {});
      }
    }

    if (useFade && !deferPlay) {
      revealCinemaCurtainWhenReady(curtainGen, 4500);
    }

    if (state.windowMode === "full") {
      selectView("player", { preserveHistory: true });
    }
  } catch (err) {
    showToast(`Playback error: ${err}`, "danger");
  }
}

async function openCurrentInMpv() {
  const np = state.nowPlaying;
  if (!np) return;
  try {
    const pos = videoEl.currentTime || np.resumeSeconds || 0;
    videoEl.pause();
    updatePlayPauseUI();
    await invoke("open_in_mpv", {
      streamUrl: np.directUrl,
      title: np.title,
      startSeconds: pos,
    });
    showToast(`Opened "${np.title}" in MPV`, "ok");
  } catch (err) {
    showToast(String(err), "danger");
  }
}

// ============================================================================
// Settings Form Hydration
// ============================================================================
function setJellyfinFormExpanded(open) {
  const body = document.getElementById("jellyfinFormBody");
  const btn = document.getElementById("btnToggleJellyfinForm");
  const bar = document.getElementById("jellyfinPickerBar");
  if (body) body.hidden = !open;
  if (bar) bar.classList.toggle("is-collapsed", !open);
  if (btn) {
    btn.setAttribute("aria-expanded", String(Boolean(open)));
    btn.textContent = open ? "Hide Form ▴" : "Sign-In Details ▾";
  }
}

function renderSettingsServerDropdown() {
  const sel = document.getElementById("selJellyfinServer");
  if (!sel) return;
  if (!Array.isArray(state.settingsServers) || state.settingsServers.length === 0) {
    state.settingsServers = [
      {
        id: `srv_${Date.now()}`,
        name: "",
        url: "",
        token: "",
        userId: "",
        username: "",
        enabled: true,
      },
    ];
  }
  if (!state.settingsServers.some((s) => s.id === state.selectedSettingsServerId)) {
    state.selectedSettingsServerId = state.settingsServers[0].id;
  }

  sel.innerHTML = "";
  for (let i = 0; i < state.settingsServers.length; i++) {
    const srv = state.settingsServers[i];
    const opt = document.createElement("option");
    opt.value = srv.id;
    const baseName = getServerDisplayName(srv) || `Server ${i + 1}`;
    const userPart = srv.username ? ` (${srv.username})` : "";
    const statusTag =
      srv.enabled === false
        ? " · Disabled"
        : srv.token && srv.url
        ? " · Connected"
        : " · New Sign-In";
    opt.textContent = `${baseName}${userPart}${statusTag}`;
    sel.appendChild(opt);
  }
  const addOpt = document.createElement("option");
  addOpt.value = "__add_new__";
  addOpt.textContent = "+ Add New Sign-In…";
  sel.appendChild(addOpt);

  sel.value = state.selectedSettingsServerId;
}

function loadSelectedServerIntoForm() {
  const srv =
    state.settingsServers.find((s) => s.id === state.selectedSettingsServerId) ||
    state.settingsServers[0];
  if (!srv) return;
  state.selectedSettingsServerId = srv.id;

  const sel = document.getElementById("selJellyfinServer");
  if (sel) sel.value = srv.id;

  document.getElementById("inpJellyfinName").value = srv.name || "";
  document.getElementById("inpJellyfinUrl").value = srv.url || "";
  document.getElementById("inpJellyfinUser").value = srv.username || "";
  document.getElementById("inpJellyfinPass").value = "";
  document.getElementById("inpJellyfinToken").value = srv.token || "";
  const chkEn = document.getElementById("chkJellyfinEnabled");
  if (chkEn) chkEn.checked = srv.enabled !== false;

  const statusEl = document.getElementById("jellyfinStatusDesc");
  if (statusEl) {
    if (srv.token && srv.url) {
      statusEl.textContent =
        srv.enabled === false
          ? `Disabled · Signed in as ${srv.username || "User"}`
          : `Signed in as ${srv.username || "User"}`;
    } else {
      statusEl.textContent = "Not signed in";
    }
  }
}

function syncCurrentFormIntoSettingsServer() {
  const srv = state.settingsServers.find((s) => s.id === state.selectedSettingsServerId);
  if (!srv) return;
  srv.name = document.getElementById("inpJellyfinName")?.value.trim() || "";
  srv.url = document.getElementById("inpJellyfinUrl")?.value.trim() || "";
  srv.username = document.getElementById("inpJellyfinUser")?.value.trim() || "";
  srv.token = document.getElementById("inpJellyfinToken")?.value.trim() || "";
  const chkEn = document.getElementById("chkJellyfinEnabled");
  srv.enabled = chkEn ? chkEn.checked : true;
}

function setSeerrFormExpanded(open) {
  const body = document.getElementById("seerrFormBody");
  const btn = document.getElementById("btnToggleSeerrForm");
  const bar = document.getElementById("seerrPickerBar");
  if (body) body.hidden = !open;
  if (bar) bar.classList.toggle("is-collapsed", !open);
  if (btn) {
    btn.setAttribute("aria-expanded", String(Boolean(open)));
    btn.textContent = open ? "Hide Form ▴" : "Sign-In Details ▾";
  }
}

function renderSettingsSeerrDropdown() {
  const sel = document.getElementById("selSeerrServer");
  if (!sel) return;
  if (!Array.isArray(state.settingsSeerrServers) || state.settingsSeerrServers.length === 0) {
    state.settingsSeerrServers = [
      {
        id: `seerr_${Date.now()}`,
        name: "",
        url: "",
        apiKey: "",
        cookie: "",
        user: "",
      },
    ];
  }
  if (!state.settingsSeerrServers.some((s) => s.id === state.selectedSettingsSeerrId)) {
    state.selectedSettingsSeerrId = state.settingsSeerrServers[0].id;
  }

  sel.innerHTML = "";
  for (let i = 0; i < state.settingsSeerrServers.length; i++) {
    const srv = state.settingsSeerrServers[i];
    const opt = document.createElement("option");
    opt.value = srv.id;
    const baseName = getServerDisplayName(srv) || `Seerr ${i + 1}`;
    const userPart = srv.user ? ` (${srv.user})` : "";
    const statusTag =
      srv.cookie && srv.url
        ? " · Connected"
        : srv.apiKey && srv.url
        ? " · API Key"
        : " · New Sign-In";
    opt.textContent = `${baseName}${userPart}${statusTag}`;
    sel.appendChild(opt);
  }
  const addOpt = document.createElement("option");
  addOpt.value = "__add_new__";
  addOpt.textContent = "+ Add New Sign-In…";
  sel.appendChild(addOpt);

  sel.value = state.selectedSettingsSeerrId;
}

function loadSelectedSeerrIntoForm() {
  const srv =
    state.settingsSeerrServers.find((s) => s.id === state.selectedSettingsSeerrId) ||
    state.settingsSeerrServers[0];
  if (!srv) return;
  state.selectedSettingsSeerrId = srv.id;

  const sel = document.getElementById("selSeerrServer");
  if (sel) sel.value = srv.id;

  const inpName = document.getElementById("inpSeerrName");
  if (inpName) inpName.value = srv.name || "";
  document.getElementById("inpSeerrUrl").value = srv.url || "";
  document.getElementById("inpSeerrUser").value = srv.user || "";
  document.getElementById("inpSeerrPass").value = "";
  document.getElementById("inpSeerrKey").value = srv.apiKey || "";

  const statusEl = document.getElementById("seerrStatusDesc");
  if (statusEl) {
    statusEl.textContent = srv.cookie
      ? `Signed in as ${srv.user || "User"}`
      : srv.apiKey && srv.url
      ? `API Key configured (${srv.url})`
      : "Not signed in";
  }
}

function syncCurrentFormIntoSettingsSeerr() {
  const srv = state.settingsSeerrServers.find((s) => s.id === state.selectedSettingsSeerrId);
  if (!srv) return;
  srv.name = document.getElementById("inpSeerrName")?.value.trim() || "";
  srv.url = document.getElementById("inpSeerrUrl")?.value.trim() || "";
  srv.user = document.getElementById("inpSeerrUser")?.value.trim() || "";
  srv.apiKey = document.getElementById("inpSeerrKey")?.value.trim() || "";
}

function hydrateSettingsForm(cfg) {
  const rawList = Array.isArray(cfg.servers.jellyfinServers) ? cfg.servers.jellyfinServers : [];
  state.settingsServers = rawList.map((s) => ({
    id: s.id || `srv_${Date.now()}`,
    name: s.name || "",
    url: s.url || "",
    token: s.token || "",
    userId: s.userId || "",
    username: s.username || "",
    enabled: s.enabled !== false,
  }));
  if (
    state.settingsServers.length === 0 &&
    (cfg.servers.jellyfinUrl || cfg.servers.jellyfinToken || cfg.servers.jellyfinUsername)
  ) {
    state.settingsServers.push({
      id: "primary",
      name: "",
      url: cfg.servers.jellyfinUrl || "",
      token: cfg.servers.jellyfinToken || "",
      userId: cfg.servers.jellyfinUserId || "",
      username: cfg.servers.jellyfinUsername || "",
      enabled: true,
    });
  }
  renderSettingsServerDropdown();
  loadSelectedServerIntoForm();
  const hasConnectedServer = state.settingsServers.some((s) => s.url && s.token);
  if (state.jellyfinFormInitialized === undefined) {
    state.jellyfinFormInitialized = true;
    setJellyfinFormExpanded(!hasConnectedServer);
  }
  syncLibraryServerFilterDropdown();

  const rawSeerr = Array.isArray(cfg.servers.seerrServers) ? cfg.servers.seerrServers : [];
  state.settingsSeerrServers = rawSeerr.map((s) => ({
    id: s.id || `seerr_${Date.now()}`,
    name: s.name || "",
    url: s.url || "",
    apiKey: s.apiKey || "",
    cookie: s.cookie || "",
    user: s.user || "",
  }));
  if (
    state.settingsSeerrServers.length === 0 &&
    (cfg.servers.seerrUrl || cfg.servers.seerrApiKey || cfg.servers.seerrCookie || cfg.servers.seerrUser)
  ) {
    state.settingsSeerrServers.push({
      id: "seerr_primary",
      name: "",
      url: cfg.servers.seerrUrl || "",
      apiKey: cfg.servers.seerrApiKey || "",
      cookie: cfg.servers.seerrCookie || "",
      user: cfg.servers.seerrUser || "",
    });
  }
  if (
    cfg.servers.activeSeerrServerId &&
    state.settingsSeerrServers.some((s) => s.id === cfg.servers.activeSeerrServerId)
  ) {
    state.selectedSettingsSeerrId = cfg.servers.activeSeerrServerId;
  }
  renderSettingsSeerrDropdown();
  loadSelectedSeerrIntoForm();
  const hasConnectedSeerr = state.settingsSeerrServers.some((s) => s.url && (s.cookie || s.apiKey));
  if (state.seerrFormInitialized === undefined) {
    state.seerrFormInitialized = true;
    setSeerrFormExpanded(!hasConnectedSeerr);
  }

  document.getElementById("inpMpvPath").value = cfg.servers.mpvPath || "mpv";

  const selLang = document.getElementById("selDefaultAudioLang");
  if (selLang) {
    selLang.value = cfg.ui.defaultAudioLanguage || "eng";
    if (!selLang.value) selLang.value = "eng";
  }

  const swTrailers = document.getElementById("swWatchTrailers");
  const trailersOn = !!cfg.ui.watchTrailers;
  swTrailers.classList.toggle("on", trailersOn);
  swTrailers.setAttribute("aria-checked", String(trailersOn));
  document.getElementById("watchTrailersSubGroup").hidden = !trailersOn;

  const selAutoCount = document.getElementById("selTrailerAutoCount");
  selAutoCount.value = String(cfg.ui.trailerAutoStartCount ?? 3);

  const swBumper = document.getElementById("swFeatureBumper");
  const bumperOn = cfg.ui.featureBumper !== false;
  swBumper.classList.toggle("on", bumperOn);
  swBumper.setAttribute("aria-checked", String(bumperOn));

  const swTrivia = document.getElementById("swPreshowTrivia");
  const triviaOn = cfg.ui.preshowTriviaSlides !== false;
  swTrivia.classList.toggle("on", triviaOn);
  swTrivia.setAttribute("aria-checked", String(triviaOn));

  const swIce = document.getElementById("swIceCreamBreak");
  const iceOn = !!cfg.ui.iceCreamBreak;
  swIce.classList.toggle("on", iceOn);
  swIce.setAttribute("aria-checked", String(iceOn));
  document.getElementById("iceCreamSubRow").hidden = !iceOn;

  const iceSlider = document.getElementById("iceCreamPctSlider");
  const icePct = Math.min(100, Math.max(0, Number(cfg.ui.iceCreamBreakPercent ?? 50)));
  iceSlider.value = String(icePct);
  syncSliderFill(iceSlider);
  document.getElementById("iceCreamPctReadout").innerHTML = `${icePct}<span class="ui-unit">%</span>`;

  const segAmbi = document.getElementById("segCinemaAmbilight");
  const ambiMode = getAmbilightMode(cfg.ui);
  if (segAmbi) {
    for (const btn of segAmbi.querySelectorAll("[data-ambi-mode]")) {
      const active = btn.dataset.ambiMode === ambiMode;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-checked", String(active));
    }
  }
  if (ambiMode === "off") {
    clearAmbilightCanvases();
  } else if (ambiMode === "basic") {
    setVideoAmbilightClip("");
  }

  const segTrans = document.getElementById("segPlaybackTransitions");
  const transMode = getPlaybackTransitionMode(cfg.ui);
  if (segTrans) {
    for (const btn of segTrans.querySelectorAll("[data-trans-mode]")) {
      const active = btn.dataset.transMode === transMode;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-checked", String(active));
    }
  }

  const swSkip = document.getElementById("swSkipIntroUpNext");
  const skipOn = cfg.ui.skipIntroAndUpNext !== false;
  swSkip.classList.toggle("on", skipOn);
  swSkip.setAttribute("aria-checked", String(skipOn));

  const swRoulette = document.getElementById("swRouletteAutoTrailers");
  if (swRoulette) {
    const rOn = cfg.ui.rouletteAutoTrailers !== false;
    swRoulette.classList.toggle("on", rOn);
    swRoulette.setAttribute("aria-checked", String(rOn));
  }

  const swStubs = document.getElementById("swCollectStubs");
  const stubsOn = cfg.ui.collectTicketStubs !== false;
  swStubs.classList.toggle("on", stubsOn);
  swStubs.setAttribute("aria-checked", String(stubsOn));

  const inpSubSize = document.getElementById("inpSubSize");
  if (inpSubSize) {
    inpSubSize.value = String(Math.min(180, Math.max(60, Number(cfg.ui.subtitleSizePct ?? 100))));
  }
  const inpSubOffset = document.getElementById("inpSubOffset");
  if (inpSubOffset) {
    const offSec = Number(cfg.ui.subtitleOffsetMs ?? 0) / 1000;
    inpSubOffset.value = String(Math.abs(offSec) < 0.01 ? 0 : Number(offSec.toFixed(2)));
  }
  const subCol = (cfg.ui.subtitleColor || "#ffffff").toLowerCase();
  const inpSubCol = document.getElementById("inpSubtitleColor");
  if (inpSubCol) inpSubCol.value = subCol;
  const subSwatch = document.getElementById("subColorMainSwatch");
  if (subSwatch) subSwatch.style.setProperty("--swatch", subCol);
  const subHex = document.getElementById("subColorMainHex");
  if (subHex) subHex.textContent = subCol.toUpperCase();
  const swSubBg = document.getElementById("swSubtitleBgBox");
  const showSubBg = cfg.ui.subtitleBackgroundBox !== false;
  if (swSubBg) {
    swSubBg.classList.toggle("on", showSubBg);
    swSubBg.setAttribute("aria-checked", String(showSubBg));
  }
  applySubtitleAppearancePrefs();

  const swSync = document.getElementById("swSyncProgress");
  swSync.classList.toggle("on", !!cfg.ui.reportWatchProgress);
  swSync.setAttribute("aria-checked", String(!!cfg.ui.reportWatchProgress));
}

function collectServerForm() {
  syncCurrentFormIntoSettingsServer();
  syncCurrentFormIntoSettingsSeerr();
  const cleanedServers = state.settingsServers
    .filter((s) => s.url || s.token || s.username || s.name)
    .map((s) => ({
      id: s.id,
      name: s.name || "",
      url: s.url || "",
      token: s.token || "",
      userId: s.userId || "",
      username: s.username || "",
      enabled: s.enabled !== false,
    }));
  const primary =
    cleanedServers.find((s) => s.enabled && s.url && s.token) || cleanedServers[0] || {};

  const cleanedSeerr = state.settingsSeerrServers
    .filter((s) => s.url || s.apiKey || s.cookie || s.user || s.name)
    .map((s) => ({
      id: s.id,
      name: s.name || "",
      url: s.url || "",
      apiKey: s.apiKey || "",
      cookie: s.cookie || "",
      user: s.user || "",
    }));
  const activeSeerr =
    cleanedSeerr.find((s) => s.id === state.selectedSettingsSeerrId) || cleanedSeerr[0] || {};

  return {
    jellyfinUrl: primary.url || "",
    jellyfinToken: primary.token || "",
    jellyfinUserId: primary.userId || "",
    jellyfinUsername: primary.username || "",
    jellyfinServers: cleanedServers,
    seerrUrl: activeSeerr.url || "",
    seerrApiKey: activeSeerr.apiKey || "",
    seerrCookie: activeSeerr.cookie || "",
    seerrUser: activeSeerr.user || "",
    seerrServers: cleanedSeerr,
    activeSeerrServerId: activeSeerr.id || "",
    mpvPath: document.getElementById("inpMpvPath").value.trim() || "mpv",
    maxBitrateMbps: state.config?.servers?.maxBitrateMbps || 20,
  };
}

// ============================================================================
// Boot Sequence (Mandatory Design-System + Human Kit v3 Initializers)
// ============================================================================
async function boot() {
  const initialTheme = initStudioThemes("obsidian");
  const themeSelect = document.getElementById("themeSelect");
  for (const t of getHumanThemes()) {
    const opt = document.createElement("option");
    opt.value = t.id;
    opt.textContent = t.name;
    themeSelect.appendChild(opt);
  }
  themeSelect.value = initialTheme;

  const shellEl = document.getElementById("appShell");
  if (shellEl) shellEl.dataset.activeView = state.activeView;

  initCustomSelects();
  initCustomColorPickers();
  initRangeScrollWheel();
  initStudioMicroInteractions();
  initHumanScroll();
  setupInfiniteScrollSentinels();
  initFinderTagsUI();

  themeSelect.addEventListener("change", () => {
    applyAppTheme(themeSelect.value);
    requestAnimationFrame(() => syncAllSlidingPills(true));
    sampleAmbilightFrame(true);
    if (state.config) {
      state.config.ui.theme = themeSelect.value;
      invoke("update_ui_prefs", { prefs: state.config.ui }).catch(() => {});
    }
  });

  // Topbar .ui-seg-group navigation, Settings-only Category Sidebar & Detail Back button
  document.querySelectorAll("#mainNav .ui-seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => selectView(btn.dataset.view));
  });

  const settingsNavBtns = Array.from(
    document.querySelectorAll("#settingsSidebar [data-settings-sec]")
  );
  let settingsSpyLockUntil = 0;
  let settingsSpyRaf = null;

  const setActiveSettingsBtn = (activeSecId) => {
    for (const b of settingsNavBtns) {
      b.classList.toggle("active", b.dataset.settingsSec === activeSecId);
    }
  };

  const updateSettingsScrollSpy = () => {
    settingsSpyRaf = null;
    if (state.activeView !== "settings") return;
    if (Date.now() < settingsSpyLockUntil) return;
    const sc = document.getElementById("mainWorkspace");
    if (!sc || settingsNavBtns.length === 0) return;

    const pairs = settingsNavBtns
      .map((btn) => ({ btn, id: btn.dataset.settingsSec, el: document.getElementById(btn.dataset.settingsSec) }))
      .filter((p) => p.el);
    if (pairs.length === 0) return;

    // If scrolled to the very bottom, activate the last section
    if (sc.scrollHeight > sc.clientHeight + 4 && sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 10) {
      setActiveSettingsBtn(pairs[pairs.length - 1].id);
      return;
    }

    const scTop = sc.getBoundingClientRect().top;
    const threshold = scTop + 110;
    let activeId = pairs[0].id;
    for (const p of pairs) {
      const rect = p.el.getBoundingClientRect();
      if (rect.top <= threshold) {
        activeId = p.id;
      } else {
        break;
      }
    }
    setActiveSettingsBtn(activeId);
  };

  document.getElementById("mainWorkspace")?.addEventListener(
    "scroll",
    () => {
      if (state.activeView !== "settings") return;
      if (settingsSpyRaf === null) {
        settingsSpyRaf = requestAnimationFrame(updateSettingsScrollSpy);
      }
    },
    { passive: true }
  );

  settingsNavBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      settingsSpyLockUntil = Date.now() + 500;
      setActiveSettingsBtn(btn.dataset.settingsSec);
      const target = document.getElementById(btn.dataset.settingsSec);
      const sc = document.getElementById("mainWorkspace");
      if (target && sc) {
        const top = Math.max(0, target.offsetTop - 20);
        sc.scrollTo({ top, behavior: "smooth" });
      }
    });
  });

  document.getElementById("btnDetailBack").addEventListener("click", goBackFromDetail);

  document.getElementById("btnPin").addEventListener("click", togglePin);
  document.getElementById("btnCompactPin").addEventListener("click", togglePin);
  document.getElementById("btnCompactAspectLock")?.addEventListener("click", toggleCompactAspectLock);
  document.getElementById("btnCompact").addEventListener("click", () => setWindowMode("compact"));
  document.getElementById("btnPlayerMini").addEventListener("click", () => setWindowMode("compact"));
  document.getElementById("btnExpandFull").addEventListener("click", () => setWindowMode("full"));
  document.getElementById("btnEmptyExpandFull")?.addEventListener("click", () => setWindowMode("full"));
  document.getElementById("btnPlayerPip")?.addEventListener("click", toggleNativePip);
  document.getElementById("btnExitPipHere")?.addEventListener("click", exitNativePip);

  videoEl.addEventListener("enterpictureinpicture", () => syncPipUI(true));
  videoEl.addEventListener("leavepictureinpicture", () => syncPipUI(false));
  videoEl.addEventListener("webkitpresentationmodechanged", () => {
    syncPipUI(videoEl.webkitPresentationMode === "picture-in-picture");
  });

  document.getElementById("btnMin").addEventListener("click", () => invoke("minimize_window").catch(() => {}));
  document.getElementById("btnMax").addEventListener("click", () => invoke("toggle_maximize_window").catch(() => {}));
  const handleGracefulClose = async () => {
    stopCinemaPreShow();
    try {
      await Promise.race([
        Promise.allSettled([reportProgress("stop", true), destroyHlsAndSession()]),
        new Promise((r) => setTimeout(r, 900)),
      ]);
    } catch (_) {}
    invoke("close_window").catch(() => {});
  };
  document.getElementById("btnClose").addEventListener("click", handleGracefulClose);
  document.getElementById("btnCompactClose").addEventListener("click", handleGracefulClose);

  // Prevent native form submission on settings forms (CSP-safe replacement for inline onsubmit)
  document.getElementById("formJellyfinServer")?.addEventListener("submit", (e) => e.preventDefault());
  document.getElementById("formSeerrServer")?.addEventListener("submit", (e) => e.preventDefault());

  // Segmented filters (server-paginated!)
  document.querySelectorAll("#libraryFilterSeg .ui-seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#libraryFilterSeg .ui-seg-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      closeCollectionView();
      state.libraryFilter = btn.dataset.filter;
      state.librarySearchResults = null;
      document.getElementById("librarySearchInput").value = "";
      document.getElementById("btnLibrarySearchClear").hidden = true;
      syncSidebarNavState();
      loadLibraryPage(true);
    });
  });

  document.getElementById("btnBackToCollections")?.addEventListener("click", () => {
    closeCollectionView();
    loadLibraryPage(true);
  });

  // Global Command Palette (Ctrl+K / Cmd+K)
  (() => {
    const modal = document.getElementById("cmdPaletteModal");
    const input = document.getElementById("cmdPaletteInput");
    const listEl = document.getElementById("cmdPaletteList");
    if (!modal || !input || !listEl) return;

    let cmdItems = [];
    let activeIdx = 0;
    let searchTimer = null;
    let searchGen = 0;

    const QUICK_ACTIONS = [
      {
        id: "act:library",
        icon: "🎬",
        title: "Go to Library",
        sub: "Browse all Jellyfin movies & series",
        keywords: "library home movies series jellyfin",
        run: () => {
          closeCollectionView();
          selectView("home");
        },
      },
      {
        id: "act:collections",
        icon: "📚",
        title: "Browse Collections (Box Sets)",
        sub: "View Jellyfin franchises & box sets",
        keywords: "collections box sets franchises trilogy",
        run: () => {
          selectView("home");
          document.querySelector('#libraryFilterSeg .ui-seg-btn[data-filter="collection"]')?.click();
        },
      },
      {
        id: "act:discover",
        icon: "✨",
        title: "Go to Discover",
        sub: "Trending, popular & upcoming on Seerr",
        keywords: "discover trending upcoming seerr",
        run: () => selectView("discover"),
      },
      {
        id: "act:roulette",
        icon: "🎲",
        title: "Spin Movie Roulette",
        sub: "Pick a random movie in Find a Movie",
        keywords: "find a movie roulette random spin surprise",
        run: () => {
          selectFinderMode("matcher", { skipAutoSpin: true });
          const willAutoSpin =
            state.activeView !== "finder" &&
            state.finder.deck.length === 0 &&
            (state.seerrConnected || state.jellyfinConnected);
          selectView("finder");
          if (!willAutoSpin) spinRouletteDeck(true);
        },
      },
      {
        id: "act:stubs",
        icon: "🎟",
        title: "Open Ticket Stubs",
        sub: "View your Velvet Premiere movie scrapbook",
        keywords: "ticket stubs scrapbook history watched",
        run: () => {
          selectView("stubs");
          renderTicketStubs();
        },
      },
      {
        id: "act:requests",
        icon: "📥",
        title: "Go to Requests",
        sub: "Check Seerr request status",
        keywords: "requests pending approved seerr",
        run: () => selectView("requests"),
      },
      {
        id: "act:player",
        icon: "▶",
        title: "Go to Player",
        sub: "Return to active video playback",
        keywords: "player video watch cinema",
        run: () => selectView("player"),
      },
      {
        id: "act:settings",
        icon: "⚙",
        title: "Open Settings",
        sub: "Manage Jellyfin & Seerr servers, cinema & shortcuts",
        keywords: "settings servers jellyfin seerr shortcuts",
        run: () => selectView("settings"),
      },
      {
        id: "act:compact",
        icon: "🗗",
        title: "Toggle Compact Mini Player",
        sub: "Switch between full window and compact mini player",
        keywords: "compact mini player pip window",
        run: () => setWindowMode(state.windowMode === "compact" ? "full" : "compact"),
      },
      {
        id: "act:pin",
        icon: "📌",
        title: "Toggle Always on Top",
        sub: "Pin or unpin FinSeerr above other windows",
        keywords: "pin always on top float",
        run: () => togglePin(),
      },
    ];

    const closePalette = () => {
      modal.hidden = true;
      clearTimeout(searchTimer);
    };

    const highlightActive = () => {
      const rows = listEl.querySelectorAll(".fs-cmdk-row");
      rows.forEach((r, idx) => {
        const on = idx === activeIdx;
        r.classList.toggle("is-active", on);
        if (on) r.scrollIntoView({ block: "nearest" });
      });
    };

    const runItem = (entry, directPlay = false) => {
      if (!entry) return;
      closePalette();
      if (directPlay && entry.play) {
        entry.play();
      } else if (entry.run) {
        entry.run();
      }
    };

    const renderList = (groups) => {
      listEl.innerHTML = "";
      cmdItems = [];
      for (const grp of groups) {
        if (!grp.items || grp.items.length === 0) continue;
        const lbl = document.createElement("div");
        lbl.className = "fs-cmdk-group-label";
        lbl.textContent = grp.label;
        listEl.appendChild(lbl);

        for (const it of grp.items) {
          const idx = cmdItems.length;
          cmdItems.push(it);
          const row = document.createElement("button");
          row.type = "button";
          row.className = `fs-cmdk-row${idx === activeIdx ? " is-active" : ""}`;
          row.setAttribute("role", "option");

          const mediaVisual = it.posterUrl
            ? `<img class="fs-cmdk-thumb" src="${esc(it.posterUrl)}" alt="" />`
            : `<span class="fs-cmdk-icon-badge">${esc(it.icon || "🎬")}</span>`;

          const badgeHtml = it.badge
            ? `<span class="fs-badge ${it.badgeCls || ""}">${esc(it.badge)}</span>`
            : "";

          row.innerHTML = `
            ${mediaVisual}
            <div class="fs-cmdk-text">
              <div class="fs-cmdk-title">${esc(it.title)}</div>
              <div class="fs-cmdk-sub">${esc(it.sub || "")}</div>
            </div>
            <div class="fs-cmdk-actions">${badgeHtml}</div>
          `;
          row.addEventListener("pointerenter", () => {
            activeIdx = idx;
            highlightActive();
          });
          row.addEventListener("click", (ev) => runItem(it, ev.ctrlKey || ev.metaKey));
          listEl.appendChild(row);
        }
      }
      if (cmdItems.length === 0) {
        listEl.innerHTML = `<div class="fs-empty-hint" style="padding:20px;">No matching commands or titles.</div>`;
      } else {
        activeIdx = Math.min(activeIdx, cmdItems.length - 1);
        highlightActive();
      }
    };

    const updatePalette = () => {
      const q = input.value.trim();
      const ql = q.toLowerCase();
      activeIdx = 0;

      const matchedActions = QUICK_ACTIONS.filter(
        (a) =>
          !ql ||
          a.title.toLowerCase().includes(ql) ||
          a.sub.toLowerCase().includes(ql) ||
          a.keywords.includes(ql)
      );

      if (q.length < 2) {
        renderList([{ label: "Quick Actions", items: matchedActions }]);
        return;
      }

      renderList([
        { label: "Searching all servers…", items: [] },
        { label: "Quick Actions", items: matchedActions.slice(0, 4) },
      ]);

      clearTimeout(searchTimer);
      const gen = ++searchGen;
      searchTimer = setTimeout(async () => {
        const [jfRes, seerrRes] = await Promise.allSettled([
          state.jellyfinConnected
            ? invoke("jellyfin_search", { query: q, serverFilter: null })
            : Promise.resolve([]),
          state.seerrConnected ? invoke("seerr_search", { query: q }) : Promise.resolve([]),
        ]);
        if (gen !== searchGen || modal.hidden) return;

        const jfItems = jfRes.status === "fulfilled" && Array.isArray(jfRes.value) ? jfRes.value : [];
        const seerrItems =
          seerrRes.status === "fulfilled" && Array.isArray(seerrRes.value) ? seerrRes.value : [];

        const seenTmdb = new Set();
        const jfEntries = jfItems.slice(0, 8).map((m) => {
          if (m.tmdbId) seenTmdb.add(`${m.mediaType}:${m.tmdbId}`);
          const multiCount = Array.isArray(m.sources) ? m.sources.length : 1;
          const sub = [
            m.year || m.subtitle,
            m.mediaType === "tv" ? "Series" : "Movie",
            multiCount >= 2 ? `${multiCount} servers` : m.serverName || "Jellyfin",
          ]
            .filter(Boolean)
            .join(" · ");
          const fullItem = { ...m, source: "jellyfin", key: `jf:${m.id}` };
          return {
            title: m.title,
            sub,
            posterUrl: m.posterUrl,
            badge: "In Library",
            badgeCls: "ok",
            run: () => openMediaDetail(fullItem),
            play: () =>
              playJellyfinItem(resolveJellyfinId(fullItem) || m.id, {
                mediaType: m.mediaType,
                title: m.title,
                year: m.year,
                tmdbId: m.tmdbId,
                posterUrl: m.posterUrl,
                sources: resolveJellyfinSources(fullItem),
                serverId: m.serverId,
              }),
          };
        });

        const seerrEntries = seerrItems
          .filter((s) => !s.tmdbId || !seenTmdb.has(`${s.mediaType}:${s.tmdbId}`))
          .slice(0, 6)
          .map((s) => {
            const fullItem = { ...s, source: "seerr", key: `tmdb:${s.mediaType}:${s.tmdbId}` };
            const jfId = resolveJellyfinId(fullItem);
            return {
              title: s.title,
              sub: [s.year, s.mediaType === "tv" ? "Series" : "Movie", "Seerr Discover"]
                .filter(Boolean)
                .join(" · "),
              posterUrl: s.posterUrl,
              badge: jfId ? "In Library" : "Request",
              badgeCls: jfId ? "ok" : "purple",
              run: () => openMediaDetail(fullItem),
              play: jfId
                ? () =>
                    playJellyfinItem(jfId, {
                      mediaType: s.mediaType,
                      title: s.title,
                      year: s.year ? Number(s.year) : undefined,
                      tmdbId: s.tmdbId,
                      posterUrl: s.posterUrl,
                    })
                : null,
            };
          });

        activeIdx = 0;
        renderList([
          { label: "Jellyfin Library", items: jfEntries },
          { label: "Seerr Discover", items: seerrEntries },
          { label: "Quick Actions", items: matchedActions.slice(0, 4) },
        ]);
      }, 210);
    };

    const openPalette = () => {
      modal.hidden = false;
      input.value = "";
      updatePalette();
      requestAnimationFrame(() => input.focus());
    };

    input.addEventListener("input", updatePalette);
    input.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        if (cmdItems.length > 0) {
          activeIdx = (activeIdx + 1) % cmdItems.length;
          highlightActive();
        }
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        if (cmdItems.length > 0) {
          activeIdx = (activeIdx - 1 + cmdItems.length) % cmdItems.length;
          highlightActive();
        }
      } else if (e.key === "Enter") {
        e.preventDefault();
        runItem(cmdItems[activeIdx], e.ctrlKey || e.metaKey);
      } else if (e.key === "Escape") {
        e.preventDefault();
        closePalette();
      }
    });

    modal.addEventListener("click", (e) => {
      if (e.target === modal) closePalette();
    });

    document.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (modal.hidden) openPalette();
        else closePalette();
      }
    });
  })();

  document.querySelectorAll("#discoverCatSeg .ui-seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#discoverCatSeg .ui-seg-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.discoverCategory = btn.dataset.cat;
      state.isDiscoverSearch = false;
      document.getElementById("seerrSearchInput").value = "";
      document.getElementById("btnSeerrSearchClear").hidden = true;
      loadDiscover(true);
    });
  });

  document.querySelectorAll("#requestsFilterSeg .ui-seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#requestsFilterSeg .ui-seg-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.requestsFilter = btn.dataset.filter;
      loadRequests(true);
    });
  });

  // Cinema Roulette, Showdown/Time Machine pills, Inspector Stubs & Filter Popovers
  document.getElementById("btnFinderShowdown")?.addEventListener("click", () => {
    selectFinderMode(state.finder.mode === "bracket" ? "matcher" : "bracket");
  });
  document.getElementById("btnFinderTimeMachine")?.addEventListener("click", () => {
    selectFinderMode(state.finder.mode === "timemachine" ? "matcher" : "timemachine");
  });
  document.getElementById("btnFinderWatchlist")?.addEventListener("click", () => {
    selectFinderMode(state.finder.mode === "watchlist" ? "matcher" : "watchlist");
  });
  document.getElementById("btnDockAllStubs")?.addEventListener("click", () => {
    selectView("stubs");
    renderTicketStubs();
  });
  document.getElementById("btnStubsBack")?.addEventListener("click", () => {
    selectView(state.lastListView || "home");
  });

  const clampFilterPopover = (pop) => {
    if (!pop || pop.hidden) return;
    pop.style.left = "";
    pop.style.right = "0px";
    pop.style.maxWidth = "";
    const canvas = document.getElementById("mainCanvasFrame");
    if (!canvas) return;
    const cRect = canvas.getBoundingClientRect();
    const pad = 14;
    const maxW = Math.max(260, Math.floor(cRect.width - pad * 2));
    pop.style.maxWidth = `${maxW}px`;
    const pRect = pop.getBoundingClientRect();
    if (pRect.left < cRect.left + pad) {
      // Shift right just enough so the popover sits cleanly inside the left edge of the canvas
      const shift = Math.ceil(cRect.left + pad - pRect.left);
      pop.style.right = `${-shift}px`;
      // Re-check right edge so we never clip on the right either
      const pRect2 = pop.getBoundingClientRect();
      if (pRect2.right > cRect.right - pad) {
        const overflowR = Math.ceil(pRect2.right - (cRect.right - pad));
        pop.style.right = `${-shift + overflowR}px`;
      }
    }
  };

  const bindFilterPopoverToggle = (btnId, popId, renderFn) => {
    const btn = document.getElementById(btnId);
    const pop = document.getElementById(popId);
    if (!btn || !pop) return;
    const anchor = btn.closest(".fs-popover-anchor");
    let leaveTimer = null;

    // Never let clicks inside the popover bubble to document (even if innerHTML re-renders!)
    pop.addEventListener("click", (e) => e.stopPropagation());

    if (anchor) {
      anchor.addEventListener("mouseenter", () => {
        if (leaveTimer) {
          clearTimeout(leaveTimer);
          leaveTimer = null;
        }
      });
      const hasOpenSelectInPop = () =>
        Boolean(
          pop.querySelector("select.select-open") ||
            (document.activeElement &&
              pop.contains(document.activeElement) &&
              document.activeElement.tagName === "SELECT")
        );
      anchor.addEventListener("mouseleave", () => {
        if (pop.hidden) return;
        // Don't close while user is interacting with a <select> dropdown (custom or native) inside the popover
        if (hasOpenSelectInPop()) {
          return;
        }
        clearTimeout(leaveTimer);
        leaveTimer = setTimeout(() => {
          if (hasOpenSelectInPop()) {
            return;
          }
          pop.hidden = true;
          btn.setAttribute("aria-expanded", "false");
        }, 380);
      });
    }

    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (leaveTimer) {
        clearTimeout(leaveTimer);
        leaveTimer = null;
      }
      const willOpen = pop.hidden;
      document.querySelectorAll(".fs-filter-popover").forEach((p) => { p.hidden = true; });
      document.querySelectorAll(".fs-filter-btn").forEach((b) => b.setAttribute("aria-expanded", "false"));
      if (willOpen) {
        renderFn();
        pop.hidden = false;
        btn.setAttribute("aria-expanded", "true");
        clampFilterPopover(pop);
      }
    });
  };
  bindFilterPopoverToggle("btnLibraryFilters", "libraryFilterPopover", renderLibraryFilterPopover);
  bindFilterPopoverToggle("btnDiscoverFilters", "discoverFilterPopover", renderDiscoverFilterPopover);
  bindFilterPopoverToggle("btnFinderFilters", "finderFilterPopover", renderFinderFilterPopover);

  window.addEventListener("resize", () => {
    const openPop = document.querySelector(".fs-filter-popover:not([hidden])");
    if (openPop) clampFilterPopover(openPop);
  });

  document.addEventListener("click", (e) => {
    if (!e.target.closest(".fs-popover-anchor")) {
      document.querySelectorAll(".fs-filter-popover").forEach((p) => { p.hidden = true; });
      document.querySelectorAll(".fs-filter-btn").forEach((b) => b.setAttribute("aria-expanded", "false"));
    }
  });

  document.getElementById("btnRoulettePrev")?.addEventListener("click", () => stepRoulette(-1));
  document.getElementById("btnRouletteNext")?.addEventListener("click", () => stepRoulette(1));
  document.getElementById("btnRouletteMute")?.addEventListener("click", toggleRouletteMute);
  document.getElementById("btnRoulettePause")?.addEventListener("click", toggleRoulettePause);

  document.getElementById("btnStartBracketInline")?.addEventListener("click", (e) =>
    runButtonAction(
      e.currentTarget,
      async () => {
        try {
          await startMovieBracket();
        } catch (err) {
          showToast(String(err), "warn");
          throw err;
        }
      },
      { pendingLabel: "Dealing…", okLabel: "Ready ✓" }
    )
  );

  // Time Machine Era & Year Controls
  const tmYearSlider = document.getElementById("tmYearSlider");
  const syncTimeMachineYearUI = (year) => {
    const y = Math.min(2026, Math.max(1975, Number(year) || 1999));
    state.finder.tmYear = y;
    if (tmYearSlider) {
      tmYearSlider.value = String(y);
      syncSliderFill(tmYearSlider);
    }
    const badge = document.getElementById("tmYearBadge");
    if (badge) badge.textContent = `Year ${y}`;
    const readout = document.getElementById("tmYearReadout");
    if (readout) readout.textContent = String(y);
    document.querySelectorAll("#tmDecadePresets .fs-tag-chip").forEach((c) => {
      c.classList.toggle("is-match", Number(c.dataset.tmYear) === y);
    });
  };
  document.querySelectorAll("#tmDecadePresets .fs-tag-chip").forEach((chip) => {
    chip.addEventListener("click", () => syncTimeMachineYearUI(chip.dataset.tmYear));
  });
  tmYearSlider?.addEventListener("input", () => syncTimeMachineYearUI(tmYearSlider.value));
  syncTimeMachineYearUI(state.finder.tmYear);

  document.getElementById("btnLaunchTimeMachine")?.addEventListener("click", (e) =>
    runButtonAction(
      e.currentTarget,
      () => launchTimeMachineReel(state.finder.tmYear),
      { pendingLabel: "Tuning…", okLabel: "Rolling ✓" }
    )
  );

  // Refresh & Search capsules
  document.getElementById("btnRefreshLibrary").addEventListener("click", (e) =>
    runButtonAction(e.currentTarget, loadJellyfinHome, { pendingLabel: "Syncing…", okLabel: "Synced ✓" })
  );
  document.getElementById("btnRefreshDiscover").addEventListener("click", (e) =>
    runButtonAction(e.currentTarget, () => {
      state.isDiscoverSearch = false;
      return loadDiscover(true);
    }, { pendingLabel: "Loading…", okLabel: "Updated ✓" })
  );
  document.getElementById("btnRefreshRequests").addEventListener("click", (e) =>
    runButtonAction(e.currentTarget, () => loadRequests(true), { pendingLabel: "Loading…", okLabel: "Updated ✓" })
  );

  const libInput = document.getElementById("librarySearchInput");
  const libClear = document.getElementById("btnLibrarySearchClear");
  let libDebounce = null;
  libInput.addEventListener("input", () => {
    const q = libInput.value.trim();
    state.libraryQuery = q;
    libClear.hidden = q.length === 0;
    clearTimeout(libDebounce);

    if (!q) {
      state.librarySearchResults = null;
      renderFullPosterGrid(document.getElementById("libraryGrid"), state.library, "jellyfin");
      document.getElementById("libraryCountTag").textContent =
        `${state.library.length} of ${state.libraryTotal} titles`;
      refreshHumanScroll();
      return;
    }

    // Instant local filter across loaded cards first
    const localFiltered = state.library.filter((it) => it.title.toLowerCase().includes(q.toLowerCase()));
    renderFullPosterGrid(document.getElementById("libraryGrid"), localFiltered, "jellyfin");

    if (q.length >= 2 && state.jellyfinConnected) {
      libDebounce = setTimeout(async () => {
        try {
          const items = await invoke("jellyfin_search", {
            query: q,
            serverFilter: state.libraryServerFilter !== "all" ? state.libraryServerFilter : null,
          });
          if (libInput.value.trim() === q) {
            state.librarySearchResults = items;
            renderFullPosterGrid(document.getElementById("libraryGrid"), items, "jellyfin");
            document.getElementById("libraryCountTag").textContent = `${items.length} matches`;
            refreshHumanScroll();
          }
        } catch (_) {}
      }, 280);
    }
  });
  libClear.addEventListener("click", () => {
    libInput.value = "";
    state.libraryQuery = "";
    state.librarySearchResults = null;
    libClear.hidden = true;
    renderFullPosterGrid(document.getElementById("libraryGrid"), state.library, "jellyfin");
    document.getElementById("libraryCountTag").textContent =
      `${state.library.length} of ${state.libraryTotal} titles`;
    refreshHumanScroll();
    libInput.focus();
  });

  const seerrInput = document.getElementById("seerrSearchInput");
  const seerrClear = document.getElementById("btnSeerrSearchClear");
  let seerrDebounce = null;
  seerrInput.addEventListener("input", () => {
    const q = seerrInput.value.trim();
    seerrClear.hidden = q.length === 0;
    clearTimeout(seerrDebounce);
    if (!q) {
      state.isDiscoverSearch = false;
      loadDiscover(true);
      return;
    }
    if (q.length >= 2 && state.seerrConnected) {
      state.isDiscoverSearch = true;
      seerrDebounce = setTimeout(async () => {
        try {
          const items = await invoke("seerr_search", { query: q });
          if (seerrInput.value.trim() === q) {
            state.discoverItems = items;
            state.discoverHasMore = false;
            renderFullPosterGrid(document.getElementById("discoverGrid"), items, "seerr");
            document.getElementById("discoverTag").textContent = `${items.length} results`;
            refreshHumanScroll();
          }
        } catch (_) {}
      }, 300);
    }
  });
  seerrClear.addEventListener("click", () => {
    seerrInput.value = "";
    seerrClear.hidden = true;
    state.isDiscoverSearch = false;
    loadDiscover(true);
    seerrInput.focus();
  });

  // Cinema Player Controls
  const togglePlay = () => {
    if (!state.nowPlaying) return;
    clearHlsRebufferCushion();
    if (videoEl.paused || videoEl.ended) {
      videoEl
        .play()
        .then(() => updatePlayPauseUI())
        .catch(() => updatePlayPauseUI());
    } else {
      videoEl.pause();
      updatePlayPauseUI();
    }
  };

  const toggleFullscreen = () => {
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    } else {
      playerStage.requestFullscreen?.().catch(() => {});
    }
  };

  const toggleMute = () => {
    if (videoEl.muted || videoEl.volume === 0) {
      videoEl.muted = false;
      videoEl.volume = state.lastVolumeBeforeMute > 0.05 ? state.lastVolumeBeforeMute : 1;
    } else {
      state.lastVolumeBeforeMute = videoEl.volume;
      videoEl.muted = true;
    }
    updateVolumeUI();
  };

  const skipBy = (deltaSec) => {
    if (!state.nowPlaying) return;
    const dur = getEffectiveDuration();
    const target = Math.max(0, Math.min(dur || Infinity, (videoEl.currentTime || 0) + deltaSec));
    videoEl.currentTime = target;
    updateTimelineUI();
    revealPlayerControls();
  };

  document.getElementById("btnBarPlayPause").addEventListener("click", togglePlay);
  document.getElementById("btnCenterPlayPause").addEventListener("click", (e) => {
    e.stopPropagation();
    togglePlay();
  });
  document.getElementById("btnCenterBack").addEventListener("click", (e) => {
    e.stopPropagation();
    skipBy(-10);
  });
  document.getElementById("btnCenterFwd").addEventListener("click", (e) => {
    e.stopPropagation();
    skipBy(30);
  });
  document.getElementById("btnRestartBeginning").addEventListener("click", () => {
    if (!state.nowPlaying || state.nowPlaying.isTrailer) return;
    videoEl.currentTime = 0;
    if (state.iceCream.armed) {
      state.iceCream.triggered = false;
      state.iceCream.startedBeforeTarget = true;
      computeAndRenderTimelineNotches();
    }
    updateTimelineUI();
    updateFinishTimeUI();
    videoEl.play().catch(() => {});
    reportProgress("progress", true);
    showToast("Restarted from beginning", "ok");
  });
  document.getElementById("btnSkipBack").addEventListener("click", () => skipBy(-10));
  document.getElementById("btnSkipFwd").addEventListener("click", () => skipBy(30));
  document.getElementById("btnMute").addEventListener("click", toggleMute);
  document.getElementById("btnPlayerMpv").addEventListener("click", openCurrentInMpv);
  document.getElementById("btnCompactMpv").addEventListener("click", openCurrentInMpv);
  document.getElementById("btnPlayerFullscreen").addEventListener("click", toggleFullscreen);

  // Native Cinema Pre-Show, Time Machine, Skip Intro, Up Next & Double Feature controls
  document.getElementById("btnPreshowNext").addEventListener("click", (e) => {
    e.stopPropagation();
    advancePreshowTrailer(false);
  });
  document.getElementById("btnPreshowStartMovie").addEventListener("click", (e) => {
    e.stopPropagation();
    transitionFromPreshowToFeature();
  });
  document.getElementById("btnTmNext")?.addEventListener("click", (e) => {
    e.stopPropagation();
    advancePreshowTrailer(false);
  });
  document.getElementById("btnTmExit")?.addEventListener("click", (e) => {
    e.stopPropagation();
    exitTimeMachineReel();
  });
  document.getElementById("btnSkipIntro")?.addEventListener("click", (e) => {
    e.stopPropagation();
    const endSec = state.nowPlaying?.introEndSeconds;
    if (typeof endSec === "number" && Number.isFinite(endSec)) {
      videoEl.currentTime = endSec + 0.25;
      e.currentTarget.hidden = true;
      updateTimelineUI();
      updateFinishTimeUI();
      reportProgress("progress", true);
    }
  });
  document.getElementById("btnUpNextPlayNow")?.addEventListener("click", (e) => {
    e.stopPropagation();
    playQueuedNextEpisode();
  });
  document.getElementById("btnUpNextCancel")?.addEventListener("click", (e) => {
    e.stopPropagation();
    cancelUpNextCountdown(true);
  });
  document.getElementById("btnDoubleQueuedPill")?.addEventListener("click", (e) => {
    e.stopPropagation();
    clearDoubleFeatureQueue();
    showToast("Cleared queued Double Feature", "ok");
  });
  document.getElementById("btnDoubleStartNow")?.addEventListener("click", (e) => {
    e.stopPropagation();
    startQueuedDoubleFeature(false);
  });
  document.getElementById("btnDoubleTrailers")?.addEventListener("click", (e) => {
    e.stopPropagation();
    startQueuedDoubleFeature(true);
  });
  document.getElementById("btnDoubleCancel")?.addEventListener("click", (e) => {
    e.stopPropagation();
    clearDoubleFeatureQueue();
  });
  document.getElementById("btnResumeIceCream").addEventListener("click", (e) => {
    e.stopPropagation();
    resumeFromIceCreamBreak();
  });
  document.getElementById("btnTrailerBackToDetail").addEventListener("click", (e) => {
    e.stopPropagation();
    stopCinemaPreShow();
    videoEl.pause();
    videoEl.removeAttribute("src");
    videoEl.load();
    state.nowPlaying = null;
    clearAmbilightCanvases();
    playerStage.classList.remove("has-media");
    playerEmpty.hidden = false;
    syncCompactAspectLock({ snapNow: false });
    selectView("detail", { preserveHistory: true });
  });

  let clickTimer = null;
  videoEl.addEventListener("click", () => {
    if (!ccPopover.hidden || !gearPopover.hidden) {
      closePlayerPopovers();
      return;
    }
    clearTimeout(clickTimer);
    clickTimer = setTimeout(() => {
      togglePlay();
    }, 190);
  });
  videoEl.addEventListener("dblclick", () => {
    clearTimeout(clickTimer);
    toggleFullscreen();
  });

  playerStage.addEventListener("mousemove", revealPlayerControls);
  playerStage.addEventListener("mouseleave", () => {
    if (!videoEl.paused && ccPopover.hidden && gearPopover.hidden && !state.isScrubbing) {
      playerStage.classList.remove("is-controls-visible");
    }
  });

  document.getElementById("btnCcMenu").addEventListener("click", (e) => {
    e.stopPropagation();
    const willOpen = ccPopover.hidden;
    closePlayerPopovers();
    if (willOpen) {
      renderCcPopover();
      ccPopover.hidden = false;
      e.currentTarget.classList.add("is-active");
      clearTimeout(state.controlsHideTimer);
    }
  });

  document.getElementById("btnGearMenu").addEventListener("click", (e) => {
    e.stopPropagation();
    const willOpen = gearPopover.hidden;
    closePlayerPopovers();
    if (willOpen) {
      renderGearPopover();
      gearPopover.hidden = false;
      e.currentTarget.classList.add("is-active");
      clearTimeout(state.controlsHideTimer);
    }
  });

  // Scrubber timeline (rAF-throttled with cached rects so hover/scrubbing never triggers per-pixel layout thrash)
  let cachedBarRect = null;
  let cachedStageRect = null;
  let cachedTipW = 0;
  let scrubRaf = 0;
  let pendingScrubX = 0;
  let pendingIsDrag = false;

  const refreshScrubRects = () => {
    cachedBarRect = timelineBar.getBoundingClientRect();
    cachedStageRect = playerStage.getBoundingClientRect();
  };

  const ratioFromPointer = (clientX) => {
    const rect = cachedBarRect && cachedBarRect.width > 0 ? cachedBarRect : timelineBar.getBoundingClientRect();
    cachedBarRect = rect;
    if (rect.width <= 0) return 0;
    return Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
  };

  const positionTimelineTooltip = (ratio, dur) => {
    const nextText = formatTimelineTooltipAt(ratio * dur, dur);
    const textChanged = timelineTooltip.textContent !== nextText;
    if (textChanged) timelineTooltip.textContent = nextText;
    const wasHidden = timelineTooltip.hidden;
    if (wasHidden) timelineTooltip.hidden = false;

    const barRect = cachedBarRect && cachedBarRect.width > 0 ? cachedBarRect : timelineBar.getBoundingClientRect();
    const stageRect = cachedStageRect && cachedStageRect.width > 0 ? cachedStageRect : playerStage.getBoundingClientRect();
    if (barRect.width <= 0 || stageRect.width <= 0) {
      timelineTooltip.style.left = `${ratio * 100}%`;
      return;
    }
    if (wasHidden || textChanged || cachedTipW <= 0) {
      cachedTipW = timelineTooltip.offsetWidth;
    }
    const margin = 8;
    const desiredX = barRect.left + ratio * barRect.width;
    const minX = stageRect.left + margin + cachedTipW / 2;
    const maxX = Math.max(minX, stageRect.right - margin - cachedTipW / 2);
    const clampedLocalX = Math.min(maxX, Math.max(minX, desiredX)) - barRect.left;
    timelineTooltip.style.left = `${clampedLocalX}px`;
  };

  const scheduleScrubVisual = (clientX, isDrag) => {
    pendingScrubX = clientX;
    pendingIsDrag = isDrag;
    if (scrubRaf) return;
    scrubRaf = requestAnimationFrame(() => {
      scrubRaf = 0;
      const dur = getEffectiveDuration();
      if (dur <= 0) return;
      const ratio = ratioFromPointer(pendingScrubX);
      if (pendingIsDrag && state.isScrubbing) {
        timelineFill.style.width = `${ratio * 100}%`;
        timelineThumb.style.left = `${ratio * 100}%`;
        timeReadout.textContent = `${fmtTime(ratio * dur)} / ${fmtTime(dur)}`;
      }
      positionTimelineTooltip(ratio, dur);
    });
  };

  timelineBar.addEventListener("pointerenter", refreshScrubRects, { passive: true });
  timelineBar.addEventListener("pointerleave", () => {
    if (!state.isScrubbing) {
      timelineTooltip.hidden = true;
      cachedBarRect = null;
      cachedStageRect = null;
    }
  });

  timelineBar.addEventListener("pointerdown", (e) => {
    const dur = getEffectiveDuration();
    if (dur <= 0) return;
    refreshScrubRects();
    state.isScrubbing = true;
    timelineBar.classList.add("is-dragging");
    timelineBar.setPointerCapture(e.pointerId);
    const ratio = ratioFromPointer(e.clientX);
    timelineFill.style.width = `${ratio * 100}%`;
    timelineThumb.style.left = `${ratio * 100}%`;
    positionTimelineTooltip(ratio, dur);
  });

  timelineBar.addEventListener("pointermove", (e) => {
    scheduleScrubVisual(e.clientX, state.isScrubbing);
  });

  const cancelScrub = () => {
    if (!state.isScrubbing) return;
    if (scrubRaf) {
      cancelAnimationFrame(scrubRaf);
      scrubRaf = 0;
    }
    state.isScrubbing = false;
    timelineBar.classList.remove("is-dragging");
    timelineTooltip.hidden = true;
    cachedBarRect = null;
    cachedStageRect = null;
    updateTimelineUI();
  };

  const finishScrub = (e) => {
    if (!state.isScrubbing) return;
    if (scrubRaf) {
      cancelAnimationFrame(scrubRaf);
      scrubRaf = 0;
    }
    state.isScrubbing = false;
    timelineBar.classList.remove("is-dragging");
    timelineTooltip.hidden = true;
    const dur = getEffectiveDuration();
    if (dur > 0) {
      const ratio = ratioFromPointer(e.clientX);
      const targetSec = ratio * dur;
      if (state.iceCream.armed && !state.iceCream.triggered) {
        state.iceCream.startedBeforeTarget = targetSec < state.iceCream.targetSeconds - 1;
      }
      videoEl.currentTime = targetSec;
      updateTimelineUI();
      updateFinishTimeUI();
      reportProgress("progress", true);
    }
    cachedBarRect = null;
    cachedStageRect = null;
  };
  timelineBar.addEventListener("pointerup", finishScrub);
  timelineBar.addEventListener("pointercancel", cancelScrub);

  const volumeSlider = document.getElementById("volumeSlider");
  volumeSlider.addEventListener("input", () => {
    const v = Number(volumeSlider.value) / 100;
    videoEl.muted = v === 0;
    videoEl.volume = v;
    if (v > 0) state.lastVolumeBeforeMute = v;
    updateVolumeUI();
  });
  updateVolumeUI();

  // Keyboard shortcuts
  document.addEventListener("keydown", (e) => {
    const tag = document.activeElement?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

    if (state.activeView === "detail" && state.windowMode === "full" && (e.key === "Backspace" || (e.altKey && e.key === "ArrowLeft"))) {
      e.preventDefault();
      goBackFromDetail();
      return;
    }

    // Never hijack OS/browser modifier chords (Ctrl+K, Ctrl+C, Ctrl+F, Ctrl+P, Ctrl+M, Ctrl+L, etc.)
    if (e.ctrlKey || e.metaKey || e.altKey) return;

    // Ignore page/player shortcuts when Command Palette, Server Picker, or any modal dialog is open
    const cmdModal = document.getElementById("cmdPaletteModal");
    const srvModal = document.getElementById("serverPickerModal");
    if (
      (cmdModal && !cmdModal.hidden) ||
      (srvModal && !srvModal.hidden) ||
      document.querySelector(".ui-modal-backdrop")
    ) {
      return;
    }

    if (e.key === "Escape") {
      const openPop = document.querySelector(".fs-filter-popover:not([hidden])");
      if (openPop) {
        openPop.hidden = true;
        document.querySelectorAll(".fs-filter-btn").forEach((b) => b.setAttribute("aria-expanded", "false"));
        return;
      }
    }

    // Keyboard-first Cinema Roulette navigation
    if (state.activeView === "finder" && state.finder.mode === "matcher" && state.windowMode === "full") {
      if (e.key === "ArrowRight") {
        e.preventDefault();
        stepRoulette(1);
        return;
      }
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        stepRoulette(-1);
        return;
      }
      if (e.code === "Space") {
        e.preventDefault();
        toggleRoulettePause();
        return;
      }
      if (e.key === "m" || e.key === "M") {
        e.preventDefault();
        toggleRouletteMute();
        return;
      }
      if (e.key === "w" || e.key === "W") {
        const cur = state.finder.currentMatch;
        if (cur) {
          e.preventDefault();
          const jfId = cur.jellyfinMediaId || (cur.tmdbId ? state.tmdbMap[`movie:${cur.tmdbId}`] : null);
          const entryKey = cur.tmdbId ? `tmdb:movie:${cur.tmdbId}` : `jf:${jfId || cur.title}`;
          toggleWatchlistEntry({
            key: entryKey,
            tmdbId: cur.tmdbId || null,
            jellyfinMediaId: jfId || null,
            mediaType: "movie",
            title: cur.title,
            year: cur.year,
            rating: cur.rating,
            overview: cur.overview,
            posterUrl: cur.posterUrl,
            mediaStatus: cur.mediaStatus || (jfId ? 5 : 1),
          });
          renderFinderResultCard(cur);
        }
        return;
      }
    }

    if (state.windowMode === "compact" && e.key === "Escape" && ccPopover.hidden && gearPopover.hidden) {
      e.preventDefault();
      setWindowMode("full");
      return;
    }

    const playerVisible = state.windowMode === "compact" || state.activeView === "player";
    if ((!playerVisible && !state.isPipActive) || !state.nowPlaying) return;

    if (e.key === "p" || e.key === "P") {
      e.preventDefault();
      toggleNativePip();
      return;
    }

    if (e.code === "Space" || e.key === "k" || e.key === "K") {
      e.preventDefault();
      togglePlay();
    } else if (e.key === "ArrowLeft" || e.key === "j" || e.key === "J") {
      e.preventDefault();
      skipBy(-10);
    } else if (e.key === "ArrowRight" || e.key === "l" || e.key === "L") {
      e.preventDefault();
      skipBy(10);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      videoEl.muted = false;
      videoEl.volume = Math.min(1, videoEl.volume + 0.05);
      updateVolumeUI();
      revealPlayerControls();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      videoEl.volume = Math.max(0, videoEl.volume - 0.05);
      updateVolumeUI();
      revealPlayerControls();
    } else if (e.key === "f" || e.key === "F") {
      e.preventDefault();
      toggleFullscreen();
    } else if (e.key === "m" || e.key === "M") {
      e.preventDefault();
      toggleMute();
      revealPlayerControls();
    } else if (e.key === "c" || e.key === "C") {
      e.preventDefault();
      const tracks = state.nowPlaying?.subtitleTracks || [];
      if (state.selectedSubtitleIndex >= 0) {
        applySubtitleTrack(-1);
      } else if (tracks.length > 0) {
        const hasRemembered =
          state.lastRememberedSubtitleIndex !== null &&
          tracks.some((t) => t.index === state.lastRememberedSubtitleIndex);
        const pick = hasRemembered ? state.lastRememberedSubtitleIndex : tracks[0].index;
        applySubtitleTrack(pick);
      }
    } else if (e.key === "Escape") {
      closePlayerPopovers();
    }
  });

  // Comprehensive video playback + companion 1080p trailer audio sync listeners
  for (const evName of ["play", "playing", "pause", "waiting", "stalled", "seeking", "seeked", "ended", "error", "loadeddata"]) {
    videoEl.addEventListener(evName, () => {
      if (evName === "waiting" || evName === "stalled" || evName === "error" || evName === "seeking") {
        hitchDebug.logEvent(
          `video_${evName}`,
          `videoEl ${evName}${evName === "error" && videoEl.error ? ` (code ${videoEl.error.code})` : ""}`,
          hitchDebug.snapshotContext(),
          evName === "waiting" || evName === "stalled" || evName === "error"
        );
      }
      updatePlayPauseUI();

      if (evName === "waiting" || evName === "stalled") {
        armPlaybackStallWatchdog();
      } else if (evName === "playing" || evName === "pause" || evName === "ended" || evName === "seeking" || evName === "error") {
        clearPlaybackStallWatchdog();
      }

      // Keep companion M4A audio in frame-accurate lockstep during 1080p trailer streams
      if (state.companionAudioActive && trailerAudioEl) {
        if (evName === "play" || evName === "playing") {
          if (Math.abs((trailerAudioEl.currentTime || 0) - (videoEl.currentTime || 0)) > 0.14) {
            trailerAudioEl.currentTime = videoEl.currentTime || 0;
          }
          if (!videoEl.paused) trailerAudioEl.play().catch(() => {});
        } else if (evName === "pause" || evName === "waiting" || evName === "ended") {
          trailerAudioEl.pause();
        } else if (evName === "seeking" || evName === "seeked") {
          trailerAudioEl.currentTime = videoEl.currentTime || 0;
        }
      }

      if (evName === "loadeddata" || evName === "seeked" || evName === "playing" || evName === "pause") {
        sampleAmbilightFrame(true);
      }
      if (evName === "play" || evName === "playing") {
        ensureAmbilightLoop();
      } else if (evName === "pause" || evName === "ended") {
        stopAmbilightLoop();
      }

      if (evName === "play" || evName === "playing") {
        if (!cinemaCurtainActive && !state.preshow.active) {
          revealPlayerControls();
        }
        reportProgress("progress", evName === "play");
      } else if (evName === "pause") {
        reportProgress("progress", true);
      } else if (evName === "seeked") {
        updateFinishTimeUI();
      } else if (evName === "ended") {
        if (state.preshow.active) {
          // Automatically roll the preloaded next 1080p trailer!
          advancePreshowTrailer(false);
        } else {
          reportProgress("stop", true);
          const np = state.nowPlaying;
          if (np && !np.isTrailer) {
            if (np.mediaType === "movie" && state.stubMintedForItemId !== np.itemId) {
              state.stubMintedForItemId = np.itemId;
              mintTicketStub({
                jellyfinMediaId: np.itemId,
                tmdbId: np.tmdbId,
                title: np.title,
                year: np.year,
                posterUrl: np.posterUrl,
                runtimeMinutes: Math.round(getEffectiveDuration() / 60) || null,
              });
            }
            if (state.doubleFeature.queued && state.doubleFeature.triggeredForItemId !== np.itemId) {
              state.doubleFeature.triggeredForItemId = np.itemId;
              triggerDoubleFeatureIntermission();
            } else if (
              np.mediaType === "episode" &&
              np.nextEpisode &&
              state.config?.ui?.skipIntroAndUpNext !== false &&
              state.upNext.dismissedForItemId !== np.itemId
            ) {
              playQueuedNextEpisode();
            }
          }
        }
      } else if (evName === "error" && state.preshow.active) {
        advancePreshowTrailer(true);
      }
    });
  }
  videoEl.addEventListener("timeupdate", () => {
    const curNow = videoEl.currentTime || 0;
    if (Math.abs(curNow - playbackLastAdvancingTime) > 0.15) {
      playbackLastAdvancingTime = curNow;
      clearPlaybackStallWatchdog();
    }
    if (state.companionAudioActive && trailerAudioEl && !videoEl.paused && !trailerAudioEl.paused) {
      if (Math.abs((videoEl.currentTime || 0) - (trailerAudioEl.currentTime || 0)) > 0.18) {
        trailerAudioEl.currentTime = videoEl.currentTime || 0;
      }
    }
    updateTimelineUI();
    reportProgress("progress");
  });
  videoEl.addEventListener("progress", updateTimelineUI);
  videoEl.addEventListener("loadedmetadata", () => {
    syncCompactAspectLock({ snapNow: true });
  });
  videoEl.addEventListener("resize", () => {
    syncCompactAspectLock({ snapNow: true });
  });
  videoEl.addEventListener("durationchange", () => {
    computeAndRenderTimelineNotches();
    updateTimelineUI();
    updateFinishTimeUI();
  });
  videoEl.addEventListener("ratechange", updateFinishTimeUI);

  setInterval(() => {
    if (!document.hidden) {
      updateFinishTimeUI();
    }
  }, 10000);

  // Library Server Filter Dropdown
  const selLibSrv = document.getElementById("selLibraryServer");
  if (selLibSrv) {
    selLibSrv.addEventListener("change", async (e) => {
      state.libraryServerFilter = e.currentTarget.value || "all";
      const q = (state.libraryQuery || "").trim();
      if (q.length >= 2 && state.jellyfinConnected) {
        try {
          const items = await invoke("jellyfin_search", {
            query: q,
            serverFilter: state.libraryServerFilter !== "all" ? state.libraryServerFilter : null,
          });
          state.librarySearchResults = items;
          renderFullPosterGrid(document.getElementById("libraryGrid"), items, "jellyfin");
          document.getElementById("libraryCountTag").textContent = `${items.length} matches`;
          refreshHumanScroll();
        } catch (_) {}
      } else {
        await loadLibraryPage(true);
      }
    });
  }

  // Settings Multi-Server Dropdown & Actions
  document.getElementById("selJellyfinServer")?.addEventListener("change", (e) => {
    const val = e.currentTarget.value;
    syncCurrentFormIntoSettingsServer();
    if (val === "__add_new__") {
      const newId = `srv_${Date.now()}`;
      state.settingsServers.push({
        id: newId,
        name: "",
        url: "",
        token: "",
        userId: "",
        username: "",
        enabled: true,
      });
      state.selectedSettingsServerId = newId;
      renderSettingsServerDropdown();
      loadSelectedServerIntoForm();
      setJellyfinFormExpanded(true);
      document.getElementById("inpJellyfinName")?.focus();
      return;
    }
    state.selectedSettingsServerId = val;
    renderSettingsServerDropdown();
    loadSelectedServerIntoForm();
  });

  document.getElementById("btnToggleJellyfinForm")?.addEventListener("click", () => {
    const body = document.getElementById("jellyfinFormBody");
    setJellyfinFormExpanded(Boolean(body?.hidden));
  });

  document.getElementById("btnRemoveJellyfinServer")?.addEventListener("click", (e) => {
    const btn = e.currentTarget;
    runButtonAction(
      btn,
      async () => {
        const curId = state.selectedSettingsServerId;
        const removed = state.settingsServers.find((s) => s.id === curId);
        state.settingsServers = state.settingsServers.filter((s) => s.id !== curId);
        state.selectedSettingsServerId = state.settingsServers[0]?.id || null;
        renderSettingsServerDropdown();
        loadSelectedServerIntoForm();
        state.config = await invoke("save_server_config", { servers: collectServerForm() });
        hydrateSettingsForm(state.config);
        showToast(
          removed?.name || removed?.url
            ? `Removed ${getServerDisplayName(removed)}`
            : "Cleared server entry",
          "ok"
        );
        await loadJellyfinHome();
      },
      { pendingLabel: "Removing…", okLabel: "Removed ✓" }
    );
  });

  document.getElementById("btnSignInJellyfin").addEventListener("click", (e) => {
    const btn = e.currentTarget;
    runButtonAction(
      btn,
      async () => {
        syncCurrentFormIntoSettingsServer();
        const name = document.getElementById("inpJellyfinName").value.trim();
        const url = document.getElementById("inpJellyfinUrl").value.trim();
        const username = document.getElementById("inpJellyfinUser").value.trim();
        const password = document.getElementById("inpJellyfinPass").value;
        const serverId = state.selectedSettingsServerId;
        const res = await invoke("jellyfin_sign_in", {
          url,
          username,
          password,
          serverId,
          name: name || null,
        });
        document.getElementById("inpJellyfinToken").value = res.accessToken;
        document.getElementById("inpJellyfinPass").value = "";
        state.config = await invoke("get_app_config");
        const matched = (state.config.servers.jellyfinServers || []).find(
          (s) => s.id === serverId || (s.url && s.url === url.replace(/\/+$/, "") && s.username === res.username)
        );
        if (matched) state.selectedSettingsServerId = matched.id;
        hydrateSettingsForm(state.config);
        document.getElementById("jellyfinStatusDesc").textContent = `Connected to ${res.serverName} as ${res.username}`;
        showToast(`Signed in to ${res.serverName}`, "ok");
        await loadJellyfinHome();
      },
      { pendingLabel: "Signing in…", okLabel: "Signed in ✓" }
    );
  });

  document.getElementById("btnTestJellyfin").addEventListener("click", (e) => {
    const btn = e.currentTarget;
    runButtonAction(
      btn,
      async () => {
        syncCurrentFormIntoSettingsServer();
        const url = document.getElementById("inpJellyfinUrl").value.trim();
        const token = document.getElementById("inpJellyfinToken").value.trim();
        const username = document.getElementById("inpJellyfinUser").value.trim();
        const st = await invoke("jellyfin_test", {
          serverId: state.selectedSettingsServerId,
          url: url || null,
          token: token || null,
          username: username || null,
        });
        const nameInp = document.getElementById("inpJellyfinName");
        if (nameInp && !nameInp.value.trim() && st.serverName) {
          nameInp.value = st.serverName;
          syncCurrentFormIntoSettingsServer();
          renderSettingsServerDropdown();
        }
        document.getElementById("jellyfinStatusDesc").textContent = `${st.serverName} v${st.version} · testing speed…`;
        showToast(`Jellyfin OK: ${st.serverName}`, "ok");
        if (state.selectedSettingsServerId) {
          invoke("jellyfin_speed_test", { serverId: state.selectedSettingsServerId })
            .then((sp) => {
              if (sp && sp.ok && sp.mbps > 0) {
                const entry = { ...sp, testedAt: Date.now() };
                serverSpeedCache.set(sp.serverId, entry);
                hitchDebug.setServerSpeed(sp.serverId, entry);
                document.getElementById("jellyfinStatusDesc").textContent =
                  `${st.serverName} v${st.version} · ⚡ ${sp.mbps >= 100 ? Math.round(sp.mbps) : sp.mbps.toFixed(1)} Mbps (${sp.latencyMs}ms)`;
              } else {
                document.getElementById("jellyfinStatusDesc").textContent = `${st.serverName} v${st.version}`;
              }
            })
            .catch(() => {
              document.getElementById("jellyfinStatusDesc").textContent = `${st.serverName} v${st.version}`;
            });
        }
      },
      { pendingLabel: "Testing…", okLabel: "Online ✓" }
    );
  });

  document.getElementById("btnSaveJellyfinServer")?.addEventListener("click", (e) => {
    const btn = e.currentTarget;
    runButtonAction(
      btn,
      async () => {
        state.config = await invoke("save_server_config", { servers: collectServerForm() });
        hydrateSettingsForm(state.config);
        showToast("Jellyfin servers saved", "ok");
        await loadJellyfinHome();
      },
      { pendingLabel: "Saving…", okLabel: "Saved ✓" }
    );
  });

  // Seerr Multi-Server Dropdown & Actions
  document.getElementById("selSeerrServer")?.addEventListener("change", async (e) => {
    const val = e.currentTarget.value;
    syncCurrentFormIntoSettingsSeerr();
    if (val === "__add_new__") {
      const newId = `seerr_${Date.now()}`;
      state.settingsSeerrServers.push({
        id: newId,
        name: "",
        url: "",
        apiKey: "",
        cookie: "",
        user: "",
      });
      state.selectedSettingsSeerrId = newId;
      renderSettingsSeerrDropdown();
      loadSelectedSeerrIntoForm();
      setSeerrFormExpanded(true);
      document.getElementById("inpSeerrName")?.focus();
      return;
    }
    state.selectedSettingsSeerrId = val;
    renderSettingsSeerrDropdown();
    loadSelectedSeerrIntoForm();
    // Persist the switched active Seerr server and refresh Discover/Requests if configured
    const chosen = state.settingsSeerrServers.find((s) => s.id === val);
    if (chosen && chosen.url && (chosen.cookie || chosen.apiKey)) {
      try {
        state.config = await invoke("save_server_config", { servers: collectServerForm() });
        seerrDetailCache.clear();
        hydrateSettingsForm(state.config);
        showToast(`Switched Seerr to ${getServerDisplayName(chosen)}`, "ok");
        await Promise.allSettled([loadDiscover(true), loadRequests(true)]);
      } catch (_) {}
    }
  });

  document.getElementById("btnToggleSeerrForm")?.addEventListener("click", () => {
    const body = document.getElementById("seerrFormBody");
    setSeerrFormExpanded(Boolean(body?.hidden));
  });

  document.getElementById("btnRemoveSeerrServer")?.addEventListener("click", (e) => {
    const btn = e.currentTarget;
    runButtonAction(
      btn,
      async () => {
        const curId = state.selectedSettingsSeerrId;
        const removed = state.settingsSeerrServers.find((s) => s.id === curId);
        state.settingsSeerrServers = state.settingsSeerrServers.filter((s) => s.id !== curId);
        state.selectedSettingsSeerrId = state.settingsSeerrServers[0]?.id || null;
        renderSettingsSeerrDropdown();
        loadSelectedSeerrIntoForm();
        state.config = await invoke("save_server_config", { servers: collectServerForm() });
        hydrateSettingsForm(state.config);
        showToast(
          removed?.name || removed?.url
            ? `Removed ${getServerDisplayName(removed)}`
            : "Cleared Seerr entry",
          "ok"
        );
        await Promise.allSettled([loadDiscover(true), loadRequests(true)]);
      },
      { pendingLabel: "Removing…", okLabel: "Removed ✓" }
    );
  });

  document.getElementById("btnSignInSeerr").addEventListener("click", (e) => {
    const btn = e.currentTarget;
    runButtonAction(
      btn,
      async () => {
        syncCurrentFormIntoSettingsSeerr();
        const name = document.getElementById("inpSeerrName")?.value.trim() || "";
        const url = document.getElementById("inpSeerrUrl").value.trim();
        const username =
          document.getElementById("inpSeerrUser").value.trim() ||
          document.getElementById("inpJellyfinUser").value.trim();
        const password = document.getElementById("inpSeerrPass").value;
        const serverId = state.selectedSettingsSeerrId;
        const res = await invoke("seerr_sign_in", {
          url,
          username,
          password,
          serverId,
          name: name || null,
        });
        document.getElementById("inpSeerrPass").value = "";
        state.config = await invoke("get_app_config");
        if (state.config.servers.activeSeerrServerId) {
          state.selectedSettingsSeerrId = state.config.servers.activeSeerrServerId;
        }
        hydrateSettingsForm(state.config);
        document.getElementById("seerrStatusDesc").textContent = `Signed in as ${res.displayName}`;
        state.seerrConnected = true;
        updateTopbarTelemetry();
        showToast(`Signed in to Seerr as ${res.displayName}`, "ok");
        await Promise.all([loadDiscover(true), loadRequests(true)]);
      },
      { pendingLabel: "Signing in…", okLabel: "Signed in ✓" }
    );
  });

  document.getElementById("btnTestSeerr").addEventListener("click", (e) => {
    const btn = e.currentTarget;
    runButtonAction(
      btn,
      async () => {
        await invoke("save_server_config", { servers: collectServerForm() });
        const st = await invoke("seerr_test");
        const ver = st.version ? ` v${st.version}` : "";
        document.getElementById("seerrStatusDesc").textContent = `Connected${ver}${st.user ? ` · ${st.user}` : ""}`;
        state.seerrConnected = true;
        updateTopbarTelemetry();
        showToast(`Seerr OK${ver}`, "ok");
        await Promise.all([loadDiscover(true), loadRequests(true)]);
      },
      { pendingLabel: "Testing…", okLabel: "Online ✓" }
    );
  });

  document.getElementById("btnSaveServers").addEventListener("click", (e) => {
    const btn = e.currentTarget;
    runButtonAction(
      btn,
      async () => {
        state.config = await invoke("save_server_config", { servers: collectServerForm() });
        seerrDetailCache.clear();
        hydrateSettingsForm(state.config);
        showToast("Server settings saved", "ok");
        await Promise.allSettled([loadJellyfinHome(), loadDiscover(true), loadRequests(true)]);
      },
      { pendingLabel: "Saving…", okLabel: "Saved ✓" }
    );
  });

  document.getElementById("selDefaultAudioLang").addEventListener("change", (e) => {
    const val = e.currentTarget.value || "eng";
    if (state.config) {
      state.config.ui.defaultAudioLanguage = val;
      invoke("update_ui_prefs", { prefs: state.config.ui }).catch(() => {});
    }
  });

  document.getElementById("swWatchTrailers").addEventListener("click", (e) => {
    const sw = e.currentTarget;
    const on = sw.classList.toggle("on");
    sw.setAttribute("aria-checked", String(on));
    document.getElementById("watchTrailersSubGroup").hidden = !on;
    if (state.config) {
      state.config.ui.watchTrailers = on;
      invoke("update_ui_prefs", { prefs: state.config.ui }).catch(() => {});
    }
  });

  document.getElementById("selTrailerAutoCount").addEventListener("change", (e) => {
    const val = Number(e.currentTarget.value || 0);
    if (state.config) {
      state.config.ui.trailerAutoStartCount = val;
      invoke("update_ui_prefs", { prefs: state.config.ui }).catch(() => {});
    }
  });

  document.getElementById("swFeatureBumper").addEventListener("click", (e) => {
    const sw = e.currentTarget;
    const on = sw.classList.toggle("on");
    sw.setAttribute("aria-checked", String(on));
    if (state.config) {
      state.config.ui.featureBumper = on;
      invoke("update_ui_prefs", { prefs: state.config.ui }).catch(() => {});
    }
  });

  document.getElementById("swPreshowTrivia").addEventListener("click", (e) => {
    const sw = e.currentTarget;
    const on = sw.classList.toggle("on");
    sw.setAttribute("aria-checked", String(on));
    if (state.config) {
      state.config.ui.preshowTriviaSlides = on;
      invoke("update_ui_prefs", { prefs: state.config.ui }).catch(() => {});
    }
  });

  document.getElementById("swIceCreamBreak").addEventListener("click", (e) => {
    const sw = e.currentTarget;
    const on = sw.classList.toggle("on");
    sw.setAttribute("aria-checked", String(on));
    document.getElementById("iceCreamSubRow").hidden = !on;
    if (state.config) {
      state.config.ui.iceCreamBreak = on;
      invoke("update_ui_prefs", { prefs: state.config.ui }).catch(() => {});
      computeAndRenderTimelineNotches();
    }
  });

  const icePctSlider = document.getElementById("iceCreamPctSlider");
  const icePctReadout = document.getElementById("iceCreamPctReadout");
  icePctSlider.addEventListener("input", () => {
    const pct = Number(icePctSlider.value);
    icePctReadout.innerHTML = `${pct}<span class="ui-unit">%</span>`;
    if (state.config) {
      state.config.ui.iceCreamBreakPercent = pct;
      computeAndRenderTimelineNotches();
    }
  });
  icePctSlider.addEventListener("change", () => {
    if (state.config) {
      state.config.ui.iceCreamBreakPercent = Number(icePctSlider.value);
      invoke("update_ui_prefs", { prefs: state.config.ui }).catch(() => {});
    }
  });

  const segAmbi = document.getElementById("segCinemaAmbilight");
  if (segAmbi) {
    segAmbi.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-ambi-mode]");
      if (!btn) return;
      const mode = btn.dataset.ambiMode;
      if (mode !== "off" && mode !== "basic" && mode !== "heavy") return;
      for (const b of segAmbi.querySelectorAll("[data-ambi-mode]")) {
        const active = b.dataset.ambiMode === mode;
        b.classList.toggle("active", active);
        b.setAttribute("aria-checked", String(active));
      }
      if (state.config) {
        state.config.ui.cinemaAmbilightMode = mode;
        state.config.ui.cinemaAmbilight = mode !== "off";
        invoke("update_ui_prefs", { prefs: state.config.ui }).catch(() => {});
      }
      if (mode === "off") {
        clearAmbilightCanvases();
      } else {
        if (mode === "basic") {
          ambilightCrop = { top: 0, bottom: 0, left: 0, right: 0 };
          ambilightPendingCrop = { top: 0, bottom: 0, left: 0, right: 0 };
          ambilightPendingCount = 0;
          setVideoAmbilightClip("");
        }
        ambilightMaskKey = "";
        sampleAmbilightFrame(true);
      }
    });
  }

  const segTrans = document.getElementById("segPlaybackTransitions");
  if (segTrans) {
    segTrans.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-trans-mode]");
      if (!btn) return;
      const mode = btn.dataset.transMode;
      if (mode !== "smart" && mode !== "fade" && mode !== "artwork") return;
      for (const b of segTrans.querySelectorAll("[data-trans-mode]")) {
        const active = b.dataset.transMode === mode;
        b.classList.toggle("active", active);
        b.setAttribute("aria-checked", String(active));
      }
      if (state.config) {
        state.config.ui.playbackTransitionMode = mode;
        invoke("update_ui_prefs", { prefs: state.config.ui }).catch(() => {});
      }
    });
  }

  document.getElementById("swSkipIntroUpNext").addEventListener("click", (e) => {
    const sw = e.currentTarget;
    const on = sw.classList.toggle("on");
    sw.setAttribute("aria-checked", String(on));
    if (!on) {
      const skipBtn = document.getElementById("btnSkipIntro");
      if (skipBtn) skipBtn.hidden = true;
      cancelUpNextCountdown(false);
    }
    if (state.config) {
      state.config.ui.skipIntroAndUpNext = on;
      invoke("update_ui_prefs", { prefs: state.config.ui }).catch(() => {});
    }
  });

  document.getElementById("swRouletteAutoTrailers")?.addEventListener("click", (e) => {
    const sw = e.currentTarget;
    const on = sw.classList.toggle("on");
    sw.setAttribute("aria-checked", String(on));
    if (!on) stopRouletteTrailer();
    if (state.config) {
      state.config.ui.rouletteAutoTrailers = on;
      invoke("update_ui_prefs", { prefs: state.config.ui }).catch(() => {});
    }
  });

  document.getElementById("swCollectStubs").addEventListener("click", (e) => {
    const sw = e.currentTarget;
    const on = sw.classList.toggle("on");
    sw.setAttribute("aria-checked", String(on));
    if (state.config) {
      state.config.ui.collectTicketStubs = on;
      invoke("update_ui_prefs", { prefs: state.config.ui }).catch(() => {});
    }
  });

  document.getElementById("swSyncProgress").addEventListener("click", (e) => {
    const sw = e.currentTarget;
    const on = sw.classList.toggle("on");
    sw.setAttribute("aria-checked", String(on));
    if (state.config) {
      state.config.ui.reportWatchProgress = on;
      invoke("update_ui_prefs", { prefs: state.config.ui }).catch(() => {});
    }
  });

  // Separated .ui-stepper controls for Subtitle Scale (%) and Subtitle Timing Offset (s)
  const inpSubSize = document.getElementById("inpSubSize");
  const commitSubSize = (rawVal) => {
    const next = Math.min(180, Math.max(60, Math.round(Number(rawVal) || 100)));
    if (inpSubSize) inpSubSize.value = String(next);
    if (state.config) {
      state.config.ui.subtitleSizePct = next;
      applySubtitleAppearancePrefs();
      invoke("update_ui_prefs", { prefs: state.config.ui }).catch(() => {});
    }
  };
  document.querySelectorAll("#stepperSubSize .ui-stepper-btn").forEach((b) => {
    b.addEventListener("click", () => commitSubSize(Number(inpSubSize?.value || 100) + Number(b.dataset.step)));
  });
  inpSubSize?.addEventListener("change", () => commitSubSize(inpSubSize.value));

  const inpSubOffset = document.getElementById("inpSubOffset");
  const commitSubOffset = (rawSec) => {
    const clampedSec = Math.min(15, Math.max(-15, Math.round((Number(rawSec) || 0) * 4) / 4));
    const normSec = Math.abs(clampedSec) < 0.01 ? 0 : clampedSec;
    if (inpSubOffset) inpSubOffset.value = String(normSec);
    if (state.config) {
      state.config.ui.subtitleOffsetMs = Math.round(normSec * 1000);
      lastRenderedCaption = null;
      syncNativePipSubtitles();
      if (videoEl) updateCaptionsAtTime(videoEl.currentTime || 0);
      invoke("update_ui_prefs", { prefs: state.config.ui }).catch(() => {});
    }
  };
  document.querySelectorAll("#stepperSubOffset .ui-stepper-btn").forEach((b) => {
    b.addEventListener("click", () =>
      commitSubOffset(Number(inpSubOffset?.value || 0) + Number(b.dataset.step))
    );
  });
  inpSubOffset?.addEventListener("change", () => commitSubOffset(inpSubOffset.value));

  // Subtitle Color Picker & 28x28 Centered Swatch Presets (live preview on input, persist on change/preset)
  const inpSubColor = document.getElementById("inpSubtitleColor");
  const applySubColorPreview = (hex) => {
    const clean = (hex || "#ffffff").trim().toLowerCase();
    if (inpSubColor) inpSubColor.value = clean;
    const sw = document.getElementById("subColorMainSwatch");
    if (sw) sw.style.setProperty("--swatch", clean);
    const hx = document.getElementById("subColorMainHex");
    if (hx) hx.textContent = clean.toUpperCase();
    if (state.config) {
      state.config.ui.subtitleColor = clean;
      applySubtitleAppearancePrefs();
    }
    return clean;
  };
  const commitSubColor = (hex) => {
    applySubColorPreview(hex);
    if (state.config) {
      invoke("update_ui_prefs", { prefs: state.config.ui }).catch(() => {});
    }
  };
  inpSubColor?.addEventListener("input", () => applySubColorPreview(inpSubColor.value));
  inpSubColor?.addEventListener("change", () => commitSubColor(inpSubColor.value));
  document.querySelectorAll("[data-sub-preset]").forEach((btn) => {
    btn.addEventListener("click", () => commitSubColor(btn.dataset.subPreset));
  });

  document.getElementById("swSubtitleBgBox")?.addEventListener("click", (e) => {
    const sw = e.currentTarget;
    const on = sw.classList.toggle("on");
    sw.setAttribute("aria-checked", String(on));
    if (state.config) {
      state.config.ui.subtitleBackgroundBox = on;
      applySubtitleAppearancePrefs();
      invoke("update_ui_prefs", { prefs: state.config.ui }).catch(() => {});
    }
  });

  // Persist MPV executable path edits directly from Settings too
  document.getElementById("inpMpvPath")?.addEventListener("change", () => {
    invoke("save_server_config", { servers: collectServerForm() }).catch(() => {});
  });

  wireUpdateCheckButton(document.getElementById("btnCheckUpdate"), {
    currentVersion: APP_VERSION,
    statusEl: document.getElementById("updateStatusDesc"),
    checkFn: () => checkForGithubUpdate(APP_VERSION),
    onUpdateFn: (res) => triggerAppUpdate(res, invoke),
  });

  document.addEventListener("visibilitychange", () => {
    invoke("set_ui_surface_active", { active: !document.hidden }).catch(() => {});
  });

  if (tauriEvent?.listen) {
    tauriEvent.listen("window-state-changed", (ev) => {
      const p = ev.payload;
      if (!p) return;
      const shell = document.getElementById("appShell");
      shell.classList.toggle("is-maximized", !!p.maximized);
      shell.classList.toggle("is-fullscreen", !!p.fullscreen);
      shell.classList.toggle("is-snapped", !!p.snapped);
    });
  }

  // Initialize Stats for Nerds & Hitch Diagnostics (disabled by default; F9 / Ctrl+Shift+D or Player Gear Menu)
  hitchDebug.init({
    getContext: () => ({
      activeView: state.activeView,
      windowMode: state.windowMode,
      ambilightMode: getAmbilightMode(),
      hasMedia: Boolean(state.nowPlaying || state.preshow.active || state.singleTrailerActive),
      isHls: Boolean(state.hls),
      isScrubbing: state.isScrubbing,
      videoEl,
    }),
    showToast,
  });

  // Keep full-bleed Detail canvas backdrop scrolling smoothly with #mainWorkspace
  const mainWs = document.getElementById("mainWorkspace");
  const detailBg = document.getElementById("detailCanvasBackdrop");
  if (mainWs && detailBg) {
    let bgScrollRaf = 0;
    mainWs.addEventListener(
      "scroll",
      () => {
        if (state.activeView !== "detail" || detailBg.hidden || bgScrollRaf) return;
        bgScrollRaf = requestAnimationFrame(() => {
          bgScrollRaf = 0;
          detailBg.style.transform = `translate3d(0, ${-mainWs.scrollTop}px, 0)`;
        });
      },
      { passive: true }
    );
  }

  // Probe GPU/WebView2 hardware decode capabilities immediately on startup
  probeClientMediaCapabilities().catch(() => {});

  // Hydrate persisted config & auto-connect servers
  try {
    const cfg = await invoke("get_app_config");
    state.config = cfg;
    state.alwaysOnTop = !!cfg.ui.alwaysOnTop;
    state.compactLockAspect = cfg.ui.compactLockAspect !== false;
    syncPinButtons();
    syncCompactAspectLockUI();
    if (cfg.ui.theme) {
      const appliedTheme = applyAppTheme(cfg.ui.theme);
      themeSelect.value = appliedTheme;
    }
    hydrateSettingsForm(cfg);
    renderFinderWatchlist();
    renderTicketStubs();
    startAmbilightPoller();
    requestAnimationFrame(() => {
      syncAllSlidingPills(true);
      refreshHumanScroll();
    });

    const tasks = [];
    if (cfg.servers.jellyfinUrl && cfg.servers.jellyfinToken && cfg.servers.jellyfinUserId) {
      tasks.push(loadJellyfinHome());
    }
    // Load lightweight Requests on boot (populates dock widget & Seerr online status),
    // and lazy-load Discover on first visit to the Discover tab for faster cold start.
    if (cfg.servers.seerrUrl && (cfg.servers.seerrApiKey || cfg.servers.seerrCookie)) {
      tasks.push(loadRequests(true));
    }
    if (tasks.length > 0) {
      await Promise.allSettled(tasks);
    }
  } catch (err) {
    console.warn("FinSeerr config load skipped:", err);
  }
}

boot();
