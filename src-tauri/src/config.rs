use serde::{Deserialize, Serialize};
use std::fs::File;
use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex as StdMutex, OnceLock};
use tauri::{AppHandle, Manager};

pub static CONFIG_SAVE_GEN: AtomicU64 = AtomicU64::new(0);
pub static LAYOUT_SAVE_GEN: AtomicU64 = AtomicU64::new(0);
static CONFIG_TMP_SEQ: AtomicU64 = AtomicU64::new(0);
static CONFIG_IO_LOCK: OnceLock<StdMutex<()>> = OnceLock::new();

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct WindowBounds {
    pub x: Option<i32>,
    pub y: Option<i32>,
    pub width: Option<u32>,
    pub height: Option<u32>,
}

fn default_server_enabled() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct JellyfinServer {
    pub id: String,
    pub name: String,
    pub url: String,
    pub token: String,
    pub user_id: String,
    pub username: String,
    #[serde(default = "default_server_enabled")]
    pub enabled: bool,
}

impl Default for JellyfinServer {
    fn default() -> Self {
        Self {
            id: String::new(),
            name: String::new(),
            url: String::new(),
            token: String::new(),
            user_id: String::new(),
            username: String::new(),
            enabled: true,
        }
    }
}

impl JellyfinServer {
    pub fn is_configured(&self) -> bool {
        !self.url.trim().is_empty()
            && !self.token.trim().is_empty()
            && !self.user_id.trim().is_empty()
    }

    pub fn display_name(&self) -> String {
        let n = self.name.trim();
        if !n.is_empty() {
            return n.to_string();
        }
        let u = self.url.trim();
        if !u.is_empty() {
            return u
                .trim_start_matches("https://")
                .trim_start_matches("http://")
                .trim_end_matches('/')
                .to_string();
        }
        "Jellyfin Server".to_string()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct SeerrServer {
    pub id: String,
    pub name: String,
    pub url: String,
    pub api_key: String,
    pub cookie: String,
    pub user: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ServerConfig {
    pub jellyfin_url: String,
    pub jellyfin_token: String,
    pub jellyfin_user_id: String,
    pub jellyfin_username: String,
    pub jellyfin_servers: Vec<JellyfinServer>,
    pub seerr_url: String,
    pub seerr_api_key: String,
    pub seerr_cookie: String,
    pub seerr_user: String,
    pub seerr_servers: Vec<SeerrServer>,
    pub active_seerr_server_id: String,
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
            jellyfin_servers: Vec::new(),
            seerr_url: String::new(),
            seerr_api_key: String::new(),
            seerr_cookie: String::new(),
            seerr_user: String::new(),
            seerr_servers: Vec::new(),
            active_seerr_server_id: String::new(),
            mpv_path: "mpv".to_string(),
            max_bitrate_mbps: 20,
        }
    }
}

impl ServerConfig {
    /// Migrate legacy single-server Jellyfin fields into `jellyfin_servers`, normalize all entries,
    /// and mirror the primary server back to the legacy fields for backward compatibility.
    pub fn normalize_jellyfin_servers(&mut self) {
        if self.jellyfin_servers.is_empty()
            && (!self.jellyfin_url.trim().is_empty()
                || !self.jellyfin_token.trim().is_empty()
                || !self.jellyfin_username.trim().is_empty())
        {
            self.jellyfin_servers.push(JellyfinServer {
                id: "primary".to_string(),
                name: String::new(),
                url: normalize_base_url(&self.jellyfin_url),
                token: self.jellyfin_token.trim().to_string(),
                user_id: self.jellyfin_user_id.trim().to_string(),
                username: self.jellyfin_username.trim().to_string(),
                enabled: true,
            });
        }

        let mut seen = std::collections::HashSet::new();
        for (idx, srv) in self.jellyfin_servers.iter_mut().enumerate() {
            srv.url = normalize_base_url(&srv.url);
            srv.token = srv.token.trim().to_string();
            srv.user_id = srv.user_id.trim().to_string();
            srv.username = srv.username.trim().to_string();
            srv.name = srv.name.trim().to_string();
            let mut id = srv.id.trim().to_string();
            if id.is_empty() || !seen.insert(id.clone()) {
                let mut n = idx + 1;
                loop {
                    let cand = format!("srv_{n}");
                    if seen.insert(cand.clone()) {
                        id = cand;
                        break;
                    }
                    n += 1;
                }
            }
            srv.id = id;
        }

        // Mirror first enabled configured server (or first server) to legacy fields
        let mirror = self
            .jellyfin_servers
            .iter()
            .find(|s| s.enabled && s.is_configured())
            .or_else(|| self.jellyfin_servers.first());
        if let Some(m) = mirror {
            self.jellyfin_url = m.url.clone();
            self.jellyfin_token = m.token.clone();
            self.jellyfin_user_id = m.user_id.clone();
            self.jellyfin_username = m.username.clone();
        } else {
            self.jellyfin_url.clear();
            self.jellyfin_token.clear();
            self.jellyfin_user_id.clear();
            self.jellyfin_username.clear();
        }
    }

    /// Migrate legacy single-server Seerr fields into `seerr_servers`, normalize all entries,
    /// and mirror the active Seerr server back to the legacy fields.
    pub fn normalize_seerr_servers(&mut self) {
        if self.seerr_servers.is_empty()
            && (!self.seerr_url.trim().is_empty()
                || !self.seerr_api_key.trim().is_empty()
                || !self.seerr_cookie.trim().is_empty()
                || !self.seerr_user.trim().is_empty())
        {
            self.seerr_servers.push(SeerrServer {
                id: "seerr_primary".to_string(),
                name: String::new(),
                url: normalize_base_url(&self.seerr_url),
                api_key: self.seerr_api_key.trim().to_string(),
                cookie: self.seerr_cookie.trim().to_string(),
                user: self.seerr_user.trim().to_string(),
            });
        }

        let mut seen = std::collections::HashSet::new();
        for (idx, srv) in self.seerr_servers.iter_mut().enumerate() {
            srv.url = normalize_base_url(&srv.url);
            srv.api_key = srv.api_key.trim().to_string();
            srv.cookie = srv.cookie.trim().to_string();
            srv.user = srv.user.trim().to_string();
            srv.name = srv.name.trim().to_string();
            let mut id = srv.id.trim().to_string();
            if id.is_empty() || !seen.insert(id.clone()) {
                let mut n = idx + 1;
                loop {
                    let cand = format!("seerr_{n}");
                    if seen.insert(cand.clone()) {
                        id = cand;
                        break;
                    }
                    n += 1;
                }
            }
            srv.id = id;
        }

        let active_idx = self
            .seerr_servers
            .iter()
            .position(|s| s.id == self.active_seerr_server_id)
            .or_else(|| if self.seerr_servers.is_empty() { None } else { Some(0) });

        if let Some(idx) = active_idx {
            let active = &self.seerr_servers[idx];
            self.active_seerr_server_id = active.id.clone();
            self.seerr_url = active.url.clone();
            self.seerr_api_key = active.api_key.clone();
            self.seerr_cookie = active.cookie.clone();
            self.seerr_user = active.user.clone();
        } else {
            self.active_seerr_server_id.clear();
            self.seerr_url.clear();
            self.seerr_api_key.clear();
            self.seerr_cookie.clear();
            self.seerr_user.clear();
        }
    }

    pub fn active_jellyfin_servers(&self) -> Vec<JellyfinServer> {
        self.jellyfin_servers
            .iter()
            .filter(|s| s.enabled && s.is_configured())
            .cloned()
            .collect()
    }

    pub fn resolve_jellyfin_server(&self, server_id: Option<&str>) -> Option<JellyfinServer> {
        if let Some(sid) = server_id.map(str::trim).filter(|s| !s.is_empty()) {
            if let Some(found) = self.jellyfin_servers.iter().find(|s| s.id == sid) {
                return Some(found.clone());
            }
        }
        self.jellyfin_servers
            .iter()
            .find(|s| s.enabled && s.is_configured())
            .or_else(|| self.jellyfin_servers.iter().find(|s| s.is_configured()))
            .or_else(|| self.jellyfin_servers.first())
            .cloned()
    }
}

/// Split an optionally qualified item ID (`"<server_id>::<item_id>"`) and combine with an explicit `server_id`.
pub fn parse_qualified_id<'a>(
    raw_id: &'a str,
    explicit_server_id: Option<&'a str>,
) -> (Option<&'a str>, &'a str) {
    let explicit = explicit_server_id.map(str::trim).filter(|s| !s.is_empty());
    if let Some((prefix, rest)) = raw_id.split_once("::") {
        let p = prefix.trim();
        let chosen = explicit.or_else(|| if p.is_empty() { None } else { Some(p) });
        (chosen, rest)
    } else {
        (explicit, raw_id)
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

fn default_ambilight_mode() -> String {
    "basic".to_string()
}

fn default_playback_transition_mode() -> String {
    "smart".to_string()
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
    #[serde(default = "default_ambilight_mode")]
    pub cinema_ambilight_mode: String,
    #[serde(default = "default_playback_transition_mode")]
    pub playback_transition_mode: String,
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
    #[serde(default = "default_true")]
    pub subtitle_background_box: bool,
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
            cinema_ambilight_mode: "basic".to_string(),
            playback_transition_mode: "smart".to_string(),
            skip_intro_and_up_next: true,
            collect_ticket_stubs: true,
            compact_lock_aspect: true,
            roulette_auto_trailers: true,
            subtitle_size_pct: 100,
            subtitle_offset_ms: 0,
            subtitle_color: "#ffffff".to_string(),
            subtitle_background_box: true,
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
        if let Ok(mut cfg) = serde_json::from_str::<AppConfig>(&raw) {
            cfg.servers.normalize_jellyfin_servers();
            cfg.servers.normalize_seerr_servers();
            return cfg;
        }
    }
    let bak = path.with_extension("json.bak");
    if let Ok(raw) = std::fs::read_to_string(&bak) {
        if let Ok(mut cfg) = serde_json::from_str::<AppConfig>(&raw) {
            cfg.servers.normalize_jellyfin_servers();
            cfg.servers.normalize_seerr_servers();
            return cfg;
        }
    }
    AppConfig::default()
}

#[cfg(unix)]
fn restrict_file_permissions(path: &std::path::Path) {
    use std::os::unix::fs::PermissionsExt;
    if let Ok(meta) = std::fs::metadata(path) {
        let mut perms = meta.permissions();
        perms.set_mode(0o600);
        let _ = std::fs::set_permissions(path, perms);
    }
}

/// Crash-safe atomic save: serialized across callers, unique `.tmp` -> `sync_all()` -> backup `.bak` -> rename with retries.
pub fn save_config_atomic(app: &AppHandle, cfg: &AppConfig) -> Result<(), String> {
    let io_lock = CONFIG_IO_LOCK.get_or_init(|| StdMutex::new(()));
    let _guard = io_lock.lock().unwrap_or_else(|e| e.into_inner());

    CONFIG_SAVE_GEN.fetch_add(1, Ordering::SeqCst);
    let seq = CONFIG_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let path = config_path(app).ok_or_else(|| "Unable to resolve app config directory".to_string())?;
    let tmp = path.with_extension(format!("json.{seq}.tmp"));
    let bak = path.with_extension("json.bak");

    let json = serde_json::to_string_pretty(cfg).map_err(|e| format!("Serialize config failed: {e}"))?;
    {
        let mut f = File::create(&tmp).map_err(|e| format!("Create tmp config failed: {e}"))?;
        #[cfg(unix)]
        restrict_file_permissions(&tmp);
        if let Err(e) = f.write_all(json.as_bytes()) {
            let _ = std::fs::remove_file(&tmp);
            return Err(format!("Write tmp config failed: {e}"));
        }
        if let Err(e) = f.sync_all() {
            let _ = std::fs::remove_file(&tmp);
            return Err(format!("Sync tmp config failed: {e}"));
        }
    }

    if path.exists() {
        let _ = std::fs::copy(&path, &bak);
        #[cfg(unix)]
        restrict_file_permissions(&bak);
    }

    let mut last_err = None;
    for _ in 0..4 {
        match std::fs::rename(&tmp, &path) {
            Ok(()) => {
                #[cfg(unix)]
                restrict_file_permissions(&path);
                return Ok(());
            }
            Err(e) => {
                last_err = Some(e);
                std::thread::sleep(std::time::Duration::from_millis(25));
            }
        }
    }
    let _ = std::fs::remove_file(&tmp);
    Err(format!(
        "Failed to finalize config.json: {}",
        last_err.map(|e| e.to_string()).unwrap_or_default()
    ))
}

/// Non-blocking async wrapper around `save_config_atomic` so Tokio worker threads never block on disk I/O.
pub async fn save_config_atomic_async(app: AppHandle, cfg: AppConfig) -> Result<(), String> {
    tokio::task::spawn_blocking(move || save_config_atomic(&app, &cfg))
        .await
        .map_err(|e| format!("Config save task failed: {e}"))?
}

pub fn normalize_base_url(raw: &str) -> String {
    raw.trim().trim_end_matches('/').to_string()
}
