use serde::{Deserialize, Serialize};
use std::fs::File;
use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::{AppHandle, Manager};

pub static CONFIG_SAVE_GEN: AtomicU64 = AtomicU64::new(0);
pub static LAYOUT_SAVE_GEN: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct WindowBounds {
    pub x: Option<i32>,
    pub y: Option<i32>,
    pub width: Option<u32>,
    pub height: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ServerConfig {
    pub jellyfin_url: String,
    pub jellyfin_token: String,
    pub jellyfin_user_id: String,
    pub jellyfin_username: String,
    pub seerr_url: String,
    pub seerr_api_key: String,
    pub seerr_cookie: String,
    pub seerr_user: String,
    pub mpv_path: String,
    pub max_bitrate_mbps: u32,
}

impl Default for ServerConfig {
    fn default() -> Self {
        Self {
            jellyfin_url: String::new(),
            jellyfin_token: String::new(),
            jellyfin_user_id: String::new(),
            jellyfin_username: String::new(),
            seerr_url: String::new(),
            seerr_api_key: String::new(),
            seerr_cookie: String::new(),
            seerr_user: String::new(),
            mpv_path: "mpv".to_string(),
            max_bitrate_mbps: 20,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct WatchlistItem {
    pub key: String,
    pub tmdb_id: Option<u64>,
    pub jellyfin_media_id: Option<String>,
    pub media_type: String,
    pub title: String,
    pub year: Option<String>,
    pub rating: Option<f64>,
    pub overview: String,
    pub poster_url: Option<String>,
    pub media_status: u8,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct TicketStub {
    pub id: String,
    pub tmdb_id: Option<u64>,
    pub jellyfin_media_id: Option<String>,
    pub title: String,
    pub year: Option<String>,
    pub poster_url: Option<String>,
    pub accent_color: Option<String>,
    pub watched_date: String,
    pub start_time: String,
    pub end_time: String,
    pub runtime_minutes: Option<u32>,
    pub screen_number: u32,
    pub user_rating: u8,
    pub note: String,
}

fn default_audio_language() -> String {
    "eng".to_string()
}

fn default_subtitle_size() -> u32 {
    100
}

fn default_subtitle_color() -> String {
    "#ffffff".to_string()
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct UiPrefs {
    pub theme: String,
    pub always_on_top: bool,
    pub active_tab: String,
    #[serde(default = "default_audio_language")]
    pub default_audio_language: String,
    pub prefer_direct_play: bool,
    pub report_watch_progress: bool,
    pub watch_trailers: bool,
    /// 0 = Manual (play trailers until user presses Start Movie); 1..=10 = auto-start after N trailers
    pub trailer_auto_start_count: u32,
    pub feature_bumper: bool,
    #[serde(default = "default_true")]
    pub preshow_trivia_slides: bool,
    pub ice_cream_break: bool,
    pub ice_cream_break_percent: u32,
    #[serde(default = "default_true")]
    pub cinema_ambilight: bool,
    #[serde(default = "default_true")]
    pub skip_intro_and_up_next: bool,
    #[serde(default = "default_true")]
    pub collect_ticket_stubs: bool,
    #[serde(default = "default_true")]
    pub compact_lock_aspect: bool,
    #[serde(default = "default_true")]
    pub roulette_auto_trailers: bool,
    #[serde(default = "default_subtitle_size")]
    pub subtitle_size_pct: u32,
    #[serde(default)]
    pub subtitle_offset_ms: i32,
    #[serde(default = "default_subtitle_color")]
    pub subtitle_color: String,
    pub watchlist: Vec<WatchlistItem>,
    pub ticket_stubs: Vec<TicketStub>,
    pub full_bounds: WindowBounds,
    pub compact_bounds: WindowBounds,
}

impl Default for UiPrefs {
    fn default() -> Self {
        Self {
            theme: "obsidian".to_string(),
            always_on_top: false,
            active_tab: "home".to_string(),
            default_audio_language: "eng".to_string(),
            prefer_direct_play: true,
            report_watch_progress: true,
            watch_trailers: false,
            trailer_auto_start_count: 3,
            feature_bumper: true,
            preshow_trivia_slides: true,
            ice_cream_break: false,
            ice_cream_break_percent: 50,
            cinema_ambilight: true,
            skip_intro_and_up_next: true,
            collect_ticket_stubs: true,
            compact_lock_aspect: true,
            roulette_auto_trailers: true,
            subtitle_size_pct: 100,
            subtitle_offset_ms: 0,
            subtitle_color: "#ffffff".to_string(),
            watchlist: Vec::new(),
            ticket_stubs: Vec::new(),
            full_bounds: WindowBounds::default(),
            compact_bounds: WindowBounds::default(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct AppConfig {
    pub servers: ServerConfig,
    pub ui: UiPrefs,
}

pub fn config_path(app: &AppHandle) -> Option<PathBuf> {
    let dir = app.path().app_config_dir().ok()?;
    let _ = std::fs::create_dir_all(&dir);
    Some(dir.join("config.json"))
}

pub fn load_config(app: &AppHandle) -> AppConfig {
    let Some(path) = config_path(app) else {
        return AppConfig::default();
    };
    if let Ok(raw) = std::fs::read_to_string(&path) {
        if let Ok(cfg) = serde_json::from_str::<AppConfig>(&raw) {
            return cfg;
        }
    }
    let bak = path.with_extension("json.bak");
    if let Ok(raw) = std::fs::read_to_string(&bak) {
        if let Ok(cfg) = serde_json::from_str::<AppConfig>(&raw) {
            return cfg;
        }
    }
    AppConfig::default()
}

/// Crash-safe atomic save: write `.tmp` -> `sync_all()` -> backup `.bak` -> rename with retries.
pub fn save_config_atomic(app: &AppHandle, cfg: &AppConfig) -> Result<(), String> {
    CONFIG_SAVE_GEN.fetch_add(1, Ordering::SeqCst);
    let path = config_path(app).ok_or_else(|| "Unable to resolve app config directory".to_string())?;
    let tmp = path.with_extension("json.tmp");
    let bak = path.with_extension("json.bak");

    let json = serde_json::to_string_pretty(cfg).map_err(|e| format!("Serialize config failed: {e}"))?;
    {
        let mut f = File::create(&tmp).map_err(|e| format!("Create tmp config failed: {e}"))?;
        f.write_all(json.as_bytes())
            .map_err(|e| format!("Write tmp config failed: {e}"))?;
        f.sync_all()
            .map_err(|e| format!("Sync tmp config failed: {e}"))?;
    }

    if path.exists() {
        let _ = std::fs::copy(&path, &bak);
    }

    let mut last_err = None;
    for _ in 0..4 {
        match std::fs::rename(&tmp, &path) {
            Ok(()) => return Ok(()),
            Err(e) => {
                last_err = Some(e);
                std::thread::sleep(std::time::Duration::from_millis(25));
            }
        }
    }
    Err(format!(
        "Failed to finalize config.json: {}",
        last_err.map(|e| e.to_string()).unwrap_or_default()
    ))
}

pub fn normalize_base_url(raw: &str) -> String {
    raw.trim().trim_end_matches('/').to_string()
}
