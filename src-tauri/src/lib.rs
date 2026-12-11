mod config;
mod desktop_window;
mod jellyfin;
mod player;
mod seerr;
mod trailers;
mod updater;
mod win_audio_session;

use config::{
    load_config, normalize_base_url, save_config_atomic_async, AppConfig, JellyfinServer,
    SeerrServer, ServerConfig, UiPrefs, WindowBounds, CONFIG_SAVE_GEN, LAYOUT_SAVE_GEN,
};
use desktop_window::{
    current_window_mode_str, emit_window_state_if_changed, get_system_accent,
    get_system_appearance, get_window_state, set_compact_aspect_lock, set_window_rect_atomic,
    sync_native_window_mode, toggle_fullscreen_window, toggle_maximize_window,
    validate_window_position, CURRENT_WINDOW_IS_FULL,
};
use reqwest::Client;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::{AppHandle, LogicalSize, Manager, PhysicalPosition, Size, State, WebviewWindow, WindowEvent};
use tokio::sync::{Mutex, RwLock};

pub static UI_SURFACE_ACTIVE: AtomicBool = AtomicBool::new(true);
pub static APP_EXITING: AtomicBool = AtomicBool::new(false);

pub struct AppState {
    pub config: Arc<RwLock<AppConfig>>,
    pub http: Client,
    pub poster_sample_cache: Arc<Mutex<HashMap<String, (Instant, String)>>>,
}

#[derive(Clone, Copy, Debug)]
struct WindowBoundsSnapshot {
    is_full: bool,
    minimized: bool,
    maximized: bool,
    fullscreen: bool,
    snapped: bool,
    x: i32,
    y: i32,
    width: u32,
    height: u32,
}

fn snapshot_window_bounds(window: &WebviewWindow) -> Option<WindowBoundsSnapshot> {
    let minimized = window.is_minimized().unwrap_or(false);
    let frame = desktop_window::query_window_state(window);
    let pos = window.outer_position().ok()?;
    let size = window.inner_size().ok()?;
    let scale = window.scale_factor().unwrap_or(1.0).max(0.5);
    Some(WindowBoundsSnapshot {
        is_full: CURRENT_WINDOW_IS_FULL.load(Ordering::Relaxed),
        minimized,
        maximized: frame.maximized,
        fullscreen: frame.fullscreen,
        snapped: frame.snapped,
        x: pos.x,
        y: pos.y,
        width: ((size.width as f64) / scale).round() as u32,
        height: ((size.height as f64) / scale).round() as u32,
    })
}

fn schedule_debounced_config_save(app: AppHandle, cfg_arc: Arc<RwLock<AppConfig>>) {
    let gen = CONFIG_SAVE_GEN.fetch_add(1, Ordering::SeqCst) + 1;
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(350)).await;
        if CONFIG_SAVE_GEN.load(Ordering::SeqCst) != gen {
            return;
        }
        let snapshot = cfg_arc.read().await.clone();
        let _ = save_config_atomic_async(app, snapshot).await;
    });
}

#[tauri::command]
async fn get_app_config(state: State<'_, AppState>) -> Result<AppConfig, String> {
    Ok(state.config.read().await.clone())
}

#[tauri::command]
async fn save_server_config(
    app: AppHandle,
    state: State<'_, AppState>,
    servers: ServerConfig,
) -> Result<AppConfig, String> {
    let mut cfg = state.config.write().await;
    cfg.servers.jellyfin_servers = servers.jellyfin_servers;
    cfg.servers.jellyfin_url = normalize_base_url(&servers.jellyfin_url);
    cfg.servers.jellyfin_token = servers.jellyfin_token.trim().to_string();
    cfg.servers.jellyfin_user_id = servers.jellyfin_user_id.trim().to_string();
    cfg.servers.jellyfin_username = servers.jellyfin_username.trim().to_string();
    cfg.servers.normalize_jellyfin_servers();
    let deleting_all_seerr =
        servers.seerr_servers.is_empty() && servers.seerr_url.trim().is_empty();
    cfg.servers.seerr_servers = servers.seerr_servers;
    cfg.servers.active_seerr_server_id = servers.active_seerr_server_id.trim().to_string();
    cfg.servers.seerr_url = normalize_base_url(&servers.seerr_url);
    cfg.servers.seerr_api_key = servers.seerr_api_key.trim().to_string();
    if deleting_all_seerr {
        cfg.servers.seerr_cookie.clear();
        cfg.servers.seerr_user.clear();
    } else {
        if !servers.seerr_cookie.trim().is_empty() {
            cfg.servers.seerr_cookie = servers.seerr_cookie.trim().to_string();
        }
        if !servers.seerr_user.trim().is_empty() {
            cfg.servers.seerr_user = servers.seerr_user.trim().to_string();
        }
    }
    cfg.servers.normalize_seerr_servers();
    cfg.servers.mpv_path = if servers.mpv_path.trim().is_empty() {
        "mpv".to_string()
    } else {
        servers.mpv_path.trim().to_string()
    };
    cfg.servers.max_bitrate_mbps = servers.max_bitrate_mbps.clamp(2, 120);
    let snap = cfg.clone();
    drop(cfg);
    jellyfin::invalidate_caches().await;
    seerr::invalidate_caches().await;
    save_config_atomic_async(app, snap.clone()).await?;
    Ok(snap)
}

#[tauri::command]
async fn update_ui_prefs(
    app: AppHandle,
    state: State<'_, AppState>,
    prefs: UiPrefs,
) -> Result<UiPrefs, String> {
    let mut cfg = state.config.write().await;
    cfg.ui.theme = prefs.theme;
    cfg.ui.active_tab = prefs.active_tab;
    cfg.ui.default_audio_language = if prefs.default_audio_language.trim().is_empty() {
        "eng".to_string()
    } else {
        prefs.default_audio_language.trim().to_string()
    };
    cfg.ui.prefer_direct_play = prefs.prefer_direct_play;
    cfg.ui.report_watch_progress = prefs.report_watch_progress;
    cfg.ui.watch_trailers = prefs.watch_trailers;
    cfg.ui.trailer_auto_start_count = prefs.trailer_auto_start_count.min(10);
    cfg.ui.feature_bumper = prefs.feature_bumper;
    cfg.ui.preshow_trivia_slides = prefs.preshow_trivia_slides;
    cfg.ui.ice_cream_break = prefs.ice_cream_break;
    cfg.ui.ice_cream_break_percent = prefs.ice_cream_break_percent.min(100);
    cfg.ui.cinema_ambilight = prefs.cinema_ambilight;
    cfg.ui.cinema_ambilight_mode = if prefs.cinema_ambilight_mode.trim().is_empty() {
        "basic".to_string()
    } else {
        prefs.cinema_ambilight_mode.trim().to_string()
    };
    cfg.ui.skip_intro_and_up_next = prefs.skip_intro_and_up_next;
    cfg.ui.collect_ticket_stubs = prefs.collect_ticket_stubs;
    cfg.ui.compact_lock_aspect = prefs.compact_lock_aspect;
    cfg.ui.roulette_auto_trailers = prefs.roulette_auto_trailers;
    cfg.ui.subtitle_size_pct = prefs.subtitle_size_pct.clamp(60, 180);
    cfg.ui.subtitle_offset_ms = prefs.subtitle_offset_ms.clamp(-15_000, 15_000);
    cfg.ui.subtitle_color = if prefs.subtitle_color.trim().is_empty() {
        "#ffffff".to_string()
    } else {
        prefs.subtitle_color.trim().to_string()
    };
    cfg.ui.subtitle_background_box = prefs.subtitle_background_box;
    cfg.ui.watchlist = prefs.watchlist;
    cfg.ui.ticket_stubs = prefs.ticket_stubs;
    let out = cfg.ui.clone();
    drop(cfg);
    schedule_debounced_config_save(app, Arc::clone(&state.config));
    Ok(out)
}

#[tauri::command]
async fn set_always_on_top(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, AppState>,
    pinned: bool,
) -> Result<bool, String> {
    window
        .set_always_on_top(pinned)
        .map_err(|e| format!("Failed to toggle always-on-top: {e}"))?;
    let mut cfg = state.config.write().await;
    cfg.ui.always_on_top = pinned;
    drop(cfg);
    schedule_debounced_config_save(app, Arc::clone(&state.config));
    Ok(pinned)
}

#[tauri::command]
async fn set_window_mode(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, AppState>,
    mode: String,
) -> Result<String, String> {
    let target_full = mode != "compact";
    let was_full = CURRENT_WINDOW_IS_FULL.load(Ordering::Relaxed);
    if target_full == was_full {
        return Ok(current_window_mode_str().to_string());
    }

    // Cancel any in-flight debounced layout save before resizing
    LAYOUT_SAVE_GEN.fetch_add(1, Ordering::SeqCst);

    // Snapshot current normal bounds lock-free before mutating state
    let snap = snapshot_window_bounds(&window);
    if let Some(s) = snap {
        if !s.minimized && !s.maximized && !s.fullscreen && !s.snapped {
            let mut cfg = state.config.write().await;
            let b = WindowBounds {
                x: Some(s.x),
                y: Some(s.y),
                width: Some(s.width),
                height: Some(s.height),
            };
            if was_full {
                cfg.ui.full_bounds = b;
            } else {
                cfg.ui.compact_bounds = b;
            }
        }
    }

    if window.is_fullscreen().unwrap_or(false) {
        let _ = window.set_fullscreen(false);
    }
    if window.is_maximized().unwrap_or(false) {
        let _ = window.unmaximize();
    }

    let (target_bounds, min_w, min_h, def_w, def_h) = {
        let cfg = state.config.read().await;
        if target_full {
            (cfg.ui.full_bounds.clone(), 1024.0, 640.0, 1320u32, 820u32)
        } else {
            (cfg.ui.compact_bounds.clone(), 340.0, 136.0, 480u32, 270u32)
        }
    };

    sync_native_window_mode(&window, target_full);
    let _ = window.set_min_size(Some(Size::Logical(LogicalSize::new(min_w, min_h))));

    let scale = window.scale_factor().unwrap_or(1.0).max(0.5);
    let log_w = target_bounds.width.unwrap_or(def_w).max(min_w as u32);
    let log_h = target_bounds.height.unwrap_or(def_h).max(min_h as u32);
    let phys_w = ((log_w as f64) * scale).round() as i32;
    let phys_h = ((log_h as f64) * scale).round() as i32;

    let target_pos = match (target_bounds.x, target_bounds.y) {
        (Some(x), Some(y)) => validate_window_position(&window, x, y, phys_w, phys_h),
        _ => {
            if let Ok(cur) = window.outer_position() {
                validate_window_position(&window, cur.x, cur.y, phys_w, phys_h)
            } else {
                PhysicalPosition::new(120, 90)
            }
        }
    };

    set_window_rect_atomic(&window, target_pos, phys_w, phys_h);

    // Strictly preserve explicit Pin state — NEVER auto-enable alwaysOnTop on Compact switch
    let explicit_pin = state.config.read().await.ui.always_on_top;
    let _ = window.set_always_on_top(explicit_pin);

    emit_window_state_if_changed(&window, true);
    schedule_debounced_config_save(app, Arc::clone(&state.config));

    Ok(current_window_mode_str().to_string())
}

#[tauri::command]
async fn minimize_window(window: WebviewWindow) -> Result<(), String> {
    window.minimize().map_err(|e| format!("Minimize failed: {e}"))
}

#[tauri::command]
async fn close_window(app: AppHandle, window: WebviewWindow, state: State<'_, AppState>) -> Result<(), String> {
    let snap = {
        let mut cfg = state.config.write().await;
        if let Some(s) = snapshot_window_bounds(&window) {
            if !s.minimized && !s.maximized && !s.fullscreen && !s.snapped {
                let b = WindowBounds {
                    x: Some(s.x),
                    y: Some(s.y),
                    width: Some(s.width),
                    height: Some(s.height),
                };
                if s.is_full {
                    cfg.ui.full_bounds = b;
                } else {
                    cfg.ui.compact_bounds = b;
                }
            }
        }
        cfg.clone()
    };
    let _ = save_config_atomic_async(app.clone(), snap).await;
    app.exit(0);
    Ok(())
}

#[tauri::command]
fn set_ui_surface_active(active: bool) {
    UI_SURFACE_ACTIVE.store(active, Ordering::Relaxed);
}

// ============================================================================
// Jellyfin Commands
// ============================================================================

#[tauri::command]
async fn jellyfin_sign_in(
    app: AppHandle,
    state: State<'_, AppState>,
    url: String,
    username: String,
    password: String,
    server_id: Option<String>,
    name: Option<String>,
) -> Result<jellyfin::JellyfinAuthResult, String> {
    let res = jellyfin::authenticate_by_name(&state.http, &url, &username, &password).await?;
    let norm_url = normalize_base_url(&url);
    let chosen_name = name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&res.server_name)
        .to_string();

    let mut cfg = state.config.write().await;
    cfg.servers.normalize_jellyfin_servers();

    let target_idx = server_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .and_then(|sid| cfg.servers.jellyfin_servers.iter().position(|s| s.id == sid))
        .or_else(|| {
            cfg.servers
                .jellyfin_servers
                .iter()
                .position(|s| normalize_base_url(&s.url) == norm_url && s.username.eq_ignore_ascii_case(&res.username))
        });

    if let Some(idx) = target_idx {
        let srv = &mut cfg.servers.jellyfin_servers[idx];
        srv.url = norm_url;
        srv.token = res.access_token.clone();
        srv.user_id = res.user_id.clone();
        srv.username = res.username.clone();
        if srv.name.trim().is_empty() || name.is_some() {
            srv.name = chosen_name;
        }
        srv.enabled = true;
    } else {
        let sid = server_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string())
            .unwrap_or_else(|| {
                let ts = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_millis())
                    .unwrap_or(1);
                format!("srv_{ts}")
            });
        cfg.servers.jellyfin_servers.push(JellyfinServer {
            id: sid,
            name: chosen_name,
            url: norm_url,
            token: res.access_token.clone(),
            user_id: res.user_id.clone(),
            username: res.username.clone(),
            enabled: true,
        });
    }
    cfg.servers.normalize_jellyfin_servers();

    let snap = cfg.clone();
    drop(cfg);
    jellyfin::invalidate_caches().await;
    save_config_atomic_async(app, snap).await?;
    Ok(res)
}

#[tauri::command]
async fn jellyfin_test(
    state: State<'_, AppState>,
    server_id: Option<String>,
    url: Option<String>,
    token: Option<String>,
    username: Option<String>,
) -> Result<jellyfin::JellyfinStatus, String> {
    if let (Some(u), Some(t)) = (
        url.as_deref().map(str::trim).filter(|s| !s.is_empty()),
        token.as_deref().map(str::trim).filter(|s| !s.is_empty()),
    ) {
        return jellyfin::test_server_connection(
            &state.http,
            u,
            t,
            username.as_deref().unwrap_or(""),
        )
        .await;
    }
    let servers = state.config.read().await.servers.clone();
    jellyfin::test_connection(&state.http, &servers, server_id.as_deref()).await
}

#[tauri::command]
async fn jellyfin_home(state: State<'_, AppState>) -> Result<jellyfin::JellyfinHomePayload, String> {
    let servers = state.config.read().await.servers.clone();
    jellyfin::get_home(&state.http, &servers).await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn jellyfin_library_page(
    state: State<'_, AppState>,
    media_filter: String,
    start_index: u32,
    limit: u32,
    genres: Option<Vec<String>>,
    sort_by: Option<String>,
    unwatched_only: Option<bool>,
    server_filter: Option<String>,
) -> Result<jellyfin::PaginatedMedia, String> {
    let servers = state.config.read().await.servers.clone();
    jellyfin::get_library_page(
        &state.http,
        &servers,
        &media_filter,
        start_index,
        limit,
        genres.as_deref(),
        sort_by.as_deref(),
        unwatched_only.unwrap_or(false),
        server_filter.as_deref(),
    )
    .await
}

#[tauri::command]
async fn jellyfin_item_detail(
    state: State<'_, AppState>,
    item_id: String,
    server_id: Option<String>,
) -> Result<jellyfin::JellyfinItemDetail, String> {
    let servers = state.config.read().await.servers.clone();
    jellyfin::get_item_detail(&state.http, &servers, &item_id, server_id.as_deref()).await
}

#[tauri::command]
async fn jellyfin_search(
    state: State<'_, AppState>,
    query: String,
    server_filter: Option<String>,
) -> Result<Vec<jellyfin::MediaItem>, String> {
    let servers = state.config.read().await.servers.clone();
    jellyfin::search_items(&state.http, &servers, &query, server_filter.as_deref()).await
}

#[tauri::command]
async fn jellyfin_episodes(
    state: State<'_, AppState>,
    series_id: String,
    server_id: Option<String>,
) -> Result<Vec<jellyfin::MediaItem>, String> {
    let servers = state.config.read().await.servers.clone();
    jellyfin::get_series_episodes(&state.http, &servers, &series_id, server_id.as_deref()).await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn jellyfin_playback_info(
    state: State<'_, AppState>,
    item_id: String,
    server_id: Option<String>,
    max_bitrate_bps: Option<u64>,
    audio_stream_index: Option<u32>,
    burn_subtitle_index: Option<u32>,
    force_transcode: Option<bool>,
    client_caps: Option<jellyfin::ClientMediaCapabilities>,
) -> Result<jellyfin::PlaybackInfo, String> {
    let (servers, pref_lang) = {
        let cfg = state.config.read().await;
        (cfg.servers.clone(), cfg.ui.default_audio_language.clone())
    };
    jellyfin::get_playback_info(
        &state.http,
        &servers,
        &item_id,
        server_id.as_deref(),
        max_bitrate_bps,
        audio_stream_index,
        burn_subtitle_index,
        force_transcode.unwrap_or(false),
        &pref_lang,
        client_caps.as_ref(),
    )
    .await
}

#[tauri::command]
async fn jellyfin_speed_test(
    state: State<'_, AppState>,
    server_id: Option<String>,
    size_bytes: Option<usize>,
) -> Result<jellyfin::ServerSpeedResult, String> {
    let servers = state.config.read().await.servers.clone();
    Ok(jellyfin::measure_server_speed(&state.http, &servers, server_id.as_deref(), size_bytes).await)
}

#[tauri::command]
async fn jellyfin_speed_test_batch(
    state: State<'_, AppState>,
    server_ids: Vec<String>,
) -> Result<Vec<jellyfin::ServerSpeedResult>, String> {
    let servers = state.config.read().await.servers.clone();
    Ok(jellyfin::measure_server_speeds(&state.http, &servers, server_ids).await)
}

#[tauri::command]
async fn jellyfin_fetch_subtitle_vtt(
    state: State<'_, AppState>,
    item_id: String,
    media_source_id: String,
    subtitle_index: u32,
    server_id: Option<String>,
) -> Result<String, String> {
    let servers = state.config.read().await.servers.clone();
    jellyfin::fetch_subtitle_vtt(
        &state.http,
        &servers,
        &item_id,
        &media_source_id,
        subtitle_index,
        server_id.as_deref(),
    )
    .await
}

#[tauri::command]
async fn jellyfin_stop_encoding(
    state: State<'_, AppState>,
    play_session_id: String,
    server_id: Option<String>,
) -> Result<(), String> {
    let servers = state.config.read().await.servers.clone();
    jellyfin::stop_active_encoding(&state.http, &servers, &play_session_id, server_id.as_deref())
        .await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn jellyfin_report_progress(
    state: State<'_, AppState>,
    item_id: String,
    media_source_id: String,
    play_session_id: Option<String>,
    is_hls: Option<bool>,
    position_seconds: f64,
    is_paused: bool,
    event: String,
    server_id: Option<String>,
) -> Result<(), String> {
    let (servers, report) = {
        let cfg = state.config.read().await;
        (cfg.servers.clone(), cfg.ui.report_watch_progress)
    };
    if !report {
        return Ok(());
    }
    jellyfin::report_progress(
        &state.http,
        &servers,
        &item_id,
        &media_source_id,
        play_session_id.as_deref(),
        is_hls.unwrap_or(false),
        position_seconds,
        is_paused,
        &event,
        server_id.as_deref(),
    )
    .await
}

#[tauri::command]
async fn jellyfin_source_specs(
    state: State<'_, AppState>,
    sources: Vec<jellyfin::SourceSpecQuery>,
) -> Result<Vec<jellyfin::MediaSourceSpec>, String> {
    let servers = state.config.read().await.servers.clone();
    Ok(jellyfin::get_source_specs(&state.http, &servers, sources).await)
}

#[tauri::command]
async fn jellyfin_collection_items(
    state: State<'_, AppState>,
    collection_id: String,
    server_id: Option<String>,
) -> Result<Vec<jellyfin::MediaItem>, String> {
    let servers = state.config.read().await.servers.clone();
    jellyfin::get_collection_items(&state.http, &servers, &collection_id, server_id.as_deref())
        .await
}

#[tauri::command]
async fn jellyfin_search_remote_subtitles(
    state: State<'_, AppState>,
    item_id: String,
    language: String,
    server_id: Option<String>,
) -> Result<Vec<jellyfin::RemoteSubtitleOption>, String> {
    let servers = state.config.read().await.servers.clone();
    jellyfin::search_remote_subtitles(
        &state.http,
        &servers,
        &item_id,
        &language,
        server_id.as_deref(),
    )
    .await
}

#[tauri::command]
async fn jellyfin_download_remote_subtitle(
    state: State<'_, AppState>,
    item_id: String,
    subtitle_id: String,
    server_id: Option<String>,
) -> Result<(), String> {
    let servers = state.config.read().await.servers.clone();
    jellyfin::download_remote_subtitle(
        &state.http,
        &servers,
        &item_id,
        &subtitle_id,
        server_id.as_deref(),
    )
    .await
}

fn is_allowed_poster_host(parsed: &reqwest::Url, servers: &ServerConfig) -> bool {
    let Some(host) = parsed.host_str().map(|h| h.to_ascii_lowercase()) else {
        return false;
    };
    if matches!(
        host.as_str(),
        "image.tmdb.org" | "img.youtube.com" | "i.ytimg.com"
    ) || host.ends_with(".tmdb.org")
    {
        return true;
    }
    let matches_base = |raw: &str| {
        reqwest::Url::parse(raw.trim())
            .ok()
            .and_then(|u| u.host_str().map(|h| h.eq_ignore_ascii_case(&host)))
            .unwrap_or(false)
    };
    if matches_base(&servers.jellyfin_url) || matches_base(&servers.seerr_url) {
        return true;
    }
    servers.jellyfin_servers.iter().any(|s| matches_base(&s.url))
        || servers.seerr_servers.iter().any(|s| matches_base(&s.url))
}

#[tauri::command]
async fn fetch_poster_sample(state: State<'_, AppState>, url: String) -> Result<String, String> {
    use base64::Engine;
    let trimmed = url.trim();
    let parsed = reqwest::Url::parse(trimmed).map_err(|_| "Invalid image URL".to_string())?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err("Invalid image URL".to_string());
    }
    {
        let cfg = state.config.read().await;
        if !is_allowed_poster_host(&parsed, &cfg.servers) {
            return Err("Poster sample host is not in allowed origins".to_string());
        }
    }

    // Downsize Jellyfin / TMDB image requests to tiny thumbnails for fast ~2KB color sampling
    let sample_url = if trimmed.contains("fillWidth=340") {
        trimmed.replace("fillWidth=340", "fillWidth=64")
    } else if trimmed.contains("maxWidth=1280") {
        trimmed.replace("maxWidth=1280", "maxWidth=96")
    } else if trimmed.contains("/t/p/w342/") {
        trimmed.replace("/t/p/w342/", "/t/p/w92/")
    } else if trimmed.contains("/t/p/w1280/") {
        trimmed.replace("/t/p/w1280/", "/t/p/w92/")
    } else if trimmed.contains("/t/p/w780/") {
        trimmed.replace("/t/p/w780/", "/t/p/w92/")
    } else if trimmed.contains("/t/p/w500/") {
        trimmed.replace("/t/p/w500/", "/t/p/w92/")
    } else if trimmed.contains("/t/p/original/") {
        trimmed.replace("/t/p/original/", "/t/p/w92/")
    } else {
        trimmed.to_string()
    };

    {
        let cache = state.poster_sample_cache.lock().await;
        if let Some((ts, cached)) = cache.get(&sample_url) {
            if ts.elapsed() < Duration::from_secs(1800) {
                return Ok(cached.clone());
            }
        }
    }

    let mut resp = state
        .http
        .get(&sample_url)
        .send()
        .await
        .map_err(|e| format!("Poster fetch failed: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Poster HTTP {}", resp.status()));
    }
    if resp.content_length().is_some_and(|len| len > 2_000_000) {
        return Err("Poster sample too large".to_string());
    }
    let raw_mime = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("image/jpeg")
        .split(';')
        .next()
        .unwrap_or("image/jpeg")
        .trim()
        .to_ascii_lowercase();
    let mime = match raw_mime.as_str() {
        "image/jpeg" | "image/jpg" => "image/jpeg",
        "image/png" => "image/png",
        "image/webp" => "image/webp",
        "image/gif" => "image/gif",
        "image/avif" => "image/avif",
        _ => return Err("Poster response is not an allowed image type".to_string()),
    };

    const MAX_SAMPLE_BYTES: usize = 2_000_000;
    let mut bytes = Vec::with_capacity(
        resp.content_length()
            .map(|n| (n as usize).min(MAX_SAMPLE_BYTES))
            .unwrap_or(8192),
    );
    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| format!("Poster bytes failed: {e}"))?
    {
        if bytes.len().saturating_add(chunk.len()) > MAX_SAMPLE_BYTES {
            return Err("Poster sample too large".to_string());
        }
        bytes.extend_from_slice(&chunk);
    }

    let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
    let data_uri = format!("data:{mime};base64,{b64}");

    {
        let mut cache = state.poster_sample_cache.lock().await;
        if cache.len() >= 256 {
            cache.retain(|_, (ts, _)| ts.elapsed() < Duration::from_secs(1800));
            if cache.len() >= 256 {
                if let Some(oldest) = cache
                    .iter()
                    .min_by_key(|(_, (ts, _))| *ts)
                    .map(|(k, _)| k.clone())
                {
                    cache.remove(&oldest);
                }
            }
        }
        cache.insert(sample_url, (Instant::now(), data_uri.clone()));
    }

    Ok(data_uri)
}

#[tauri::command]
async fn open_in_mpv(
    state: State<'_, AppState>,
    stream_url: String,
    title: String,
    start_seconds: f64,
) -> Result<(), String> {
    let (mpv_path, pref_lang) = {
        let cfg = state.config.read().await;
        (cfg.servers.mpv_path.clone(), cfg.ui.default_audio_language.clone())
    };
    player::launch_mpv(&mpv_path, &stream_url, &title, start_seconds, &pref_lang)
}

// ============================================================================
// Seerr / Jellyseerr Commands
// ============================================================================

#[tauri::command]
async fn seerr_sign_in(
    app: AppHandle,
    state: State<'_, AppState>,
    url: String,
    username: String,
    password: String,
    server_id: Option<String>,
    name: Option<String>,
) -> Result<seerr::SeerrAuthResult, String> {
    let res = seerr::sign_in(&state.http, &url, &username, &password).await?;
    let norm_url = normalize_base_url(&url);
    let chosen_name = name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .unwrap_or_default();

    let mut cfg = state.config.write().await;
    cfg.servers.normalize_seerr_servers();

    let target_idx = server_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .and_then(|sid| cfg.servers.seerr_servers.iter().position(|s| s.id == sid))
        .or_else(|| {
            cfg.servers
                .seerr_servers
                .iter()
                .position(|s| normalize_base_url(&s.url) == norm_url && s.user.eq_ignore_ascii_case(&res.display_name))
        });

    let active_id = if let Some(idx) = target_idx {
        let srv = &mut cfg.servers.seerr_servers[idx];
        srv.url = norm_url;
        srv.cookie = res.cookie.clone();
        srv.user = res.display_name.clone();
        if !chosen_name.is_empty() {
            srv.name = chosen_name;
        }
        srv.id.clone()
    } else {
        let sid = server_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string())
            .unwrap_or_else(|| {
                let ts = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_millis())
                    .unwrap_or(1);
                format!("seerr_{ts}")
            });
        cfg.servers.seerr_servers.push(SeerrServer {
            id: sid.clone(),
            name: chosen_name,
            url: norm_url,
            api_key: String::new(),
            cookie: res.cookie.clone(),
            user: res.display_name.clone(),
        });
        sid
    };

    cfg.servers.active_seerr_server_id = active_id;
    cfg.servers.normalize_seerr_servers();
    let snap = cfg.clone();
    drop(cfg);
    seerr::invalidate_caches().await;
    save_config_atomic_async(app, snap).await?;
    Ok(res)
}

#[tauri::command]
async fn seerr_test(state: State<'_, AppState>) -> Result<seerr::SeerrStatus, String> {
    let servers = state.config.read().await.servers.clone();
    seerr::test_connection(&state.http, &servers).await
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if !(trimmed.starts_with("https://") || trimmed.starts_with("http://")) {
        return Err("Only http/https URLs are permitted".to_string());
    }
    if trimmed.chars().any(|c| c.is_control()) {
        return Err("Invalid control characters in URL".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::ffi::OsStrExt;
        #[link(name = "shell32")]
        extern "system" {
            fn ShellExecuteW(
                hwnd: *mut std::ffi::c_void,
                lp_operation: *const u16,
                lp_file: *const u16,
                lp_parameters: *const u16,
                lp_directory: *const u16,
                n_show_cmd: i32,
            ) -> isize;
        }
        let op: Vec<u16> = std::ffi::OsStr::new("open")
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let target: Vec<u16> = std::ffi::OsStr::new(trimmed)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let rc = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                op.as_ptr(),
                target.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                1,
            )
        };
        if rc <= 32 {
            return Err(format!("Failed to open browser URL (code {rc})"));
        }
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        let mut child = std::process::Command::new("open")
            .arg(trimmed)
            .spawn()
            .map_err(|e| format!("Failed to open URL: {e}"))?;
        std::thread::spawn(move || {
            let _ = child.wait();
        });
        return Ok(());
    }
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        let mut child = std::process::Command::new("xdg-open")
            .arg(trimmed)
            .spawn()
            .map_err(|e| format!("Failed to open URL: {e}"))?;
        std::thread::spawn(move || {
            let _ = child.wait();
        });
        return Ok(());
    }
}

#[tauri::command]
async fn seerr_discover(
    state: State<'_, AppState>,
    category: String,
    page: u32,
    genres: Option<Vec<String>>,
    eras: Option<Vec<String>>,
    min_rating: Option<f64>,
) -> Result<seerr::SeerrDiscoverPage, String> {
    let servers = state.config.read().await.servers.clone();
    seerr::get_discover(
        &state.http,
        &servers,
        &category,
        page,
        genres.as_deref(),
        eras.as_deref(),
        min_rating,
    )
    .await
}

#[tauri::command]
async fn seerr_media_detail(
    state: State<'_, AppState>,
    media_type: String,
    tmdb_id: u64,
) -> Result<seerr::SeerrMediaDetail, String> {
    let servers = state.config.read().await.servers.clone();
    seerr::get_media_detail(&state.http, &servers, &media_type, tmdb_id).await
}

#[tauri::command]
async fn seerr_search(
    state: State<'_, AppState>,
    query: String,
) -> Result<Vec<seerr::SeerrMediaItem>, String> {
    let servers = state.config.read().await.servers.clone();
    seerr::search_media(&state.http, &servers, &query).await
}

#[tauri::command]
async fn seerr_requests(
    state: State<'_, AppState>,
    filter: String,
    skip: Option<u32>,
    take: Option<u32>,
) -> Result<seerr::SeerrRequestsPage, String> {
    let servers = state.config.read().await.servers.clone();
    seerr::get_requests(
        &state.http,
        &servers,
        &filter,
        skip.unwrap_or(0),
        take.unwrap_or(15),
    )
    .await
}

#[tauri::command]
async fn get_cinema_trailers(
    state: State<'_, AppState>,
    item_id: Option<String>,
    server_id: Option<String>,
    tmdb_id: Option<u64>,
    year: Option<u32>,
) -> Result<Vec<seerr::CinemaTrailerItem>, String> {
    let servers = state.config.read().await.servers.clone();

    // Resolve year & tmdb_id from Jellyfin item if not already known on the caller side
    let mut resolved_year = year.unwrap_or(0);
    let mut resolved_tmdb = tmdb_id;
    if (resolved_year == 0 || resolved_tmdb.is_none()) && item_id.is_some() {
        if let Ok(detail) = jellyfin::get_item_detail(
            &state.http,
            &servers,
            item_id.as_deref().unwrap_or(""),
            server_id.as_deref(),
        )
        .await
        {
            if resolved_year == 0 {
                resolved_year = detail.item.year.unwrap_or(0);
            }
            if resolved_tmdb.is_none() {
                resolved_tmdb = detail.item.tmdb_id;
            }
        }
    }
    if resolved_year < 1920 {
        resolved_year = 2024;
    }

    let (seerr_res, jf_res) = tokio::join!(
        seerr::get_era_trailers(&state.http, &servers, resolved_year, resolved_tmdb),
        jellyfin::get_library_era_trailers(
            &state.http,
            &servers,
            resolved_year,
            item_id.as_deref(),
        ),
    );

    let mut seen_keys = std::collections::HashSet::new();
    let mut seen_movies = std::collections::HashSet::new();
    let mut pool: Vec<seerr::CinemaTrailerItem> = Vec::new();

    let mut push_unique_movie = |t: seerr::CinemaTrailerItem| {
        let movie_sig = if let Some(tid) = t.tmdb_id {
            format!("tmdb:{tid}")
        } else {
            format!("title:{}:{}", t.title.trim().to_ascii_lowercase(), t.year.trim())
        };
        if !seen_movies.insert(movie_sig) {
            return;
        }
        if seen_keys.insert(t.youtube_key.clone()) {
            pool.push(t);
        }
    };

    if let Ok(list) = seerr_res {
        for t in list {
            push_unique_movie(t);
        }
    }
    if let Ok(list) = jf_res {
        for t in list {
            push_unique_movie(t);
        }
    }

    // Fisher-Yates random shuffle using high-entropy system timestamp seed
    let mut seed = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0x9E37_79B9_7F4A_7C15);
    for i in (1..pool.len()).rev() {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        let j = (seed as usize) % (i + 1);
        pool.swap(i, j);
    }

    Ok(pool)
}

#[tauri::command]
async fn resolve_cinema_trailer(
    app: AppHandle,
    state: State<'_, AppState>,
    youtube_key: String,
    fallback_keys: Option<Vec<String>>,
    movie_title: Option<String>,
    movie_year: Option<String>,
) -> Result<trailers::ResolvedTrailerStream, String> {
    trailers::resolve_trailer_stream(
        &app,
        &state.http,
        &youtube_key,
        fallback_keys.unwrap_or_default(),
        movie_title,
        movie_year,
    )
    .await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn find_random_movie(
    state: State<'_, AppState>,
    match_genres: Vec<String>,
    must_genres: Vec<String>,
    exclude_genres: Vec<String>,
    must_eras: Vec<String>,
    must_acclaimed: bool,
    scope: String,
    exclude_keys: Vec<String>,
) -> Result<seerr::RandomMovieMatch, String> {
    let servers = state.config.read().await.servers.clone();
    let (lib_candidates, tmdb_map) = if scope.eq_ignore_ascii_case("download") {
        (Vec::new(), jellyfin::get_cached_tmdb_map(&state.http, &servers).await)
    } else {
        jellyfin::get_library_finder_candidates(&state.http, &servers).await
    };
    seerr::find_random_movie_by_tags(
        &state.http,
        &servers,
        &match_genres,
        &must_genres,
        &exclude_genres,
        &must_eras,
        must_acclaimed,
        &scope,
        &exclude_keys,
        lib_candidates,
        &tmdb_map,
    )
    .await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn find_movie_bracket(
    state: State<'_, AppState>,
    match_genres: Vec<String>,
    must_genres: Vec<String>,
    exclude_genres: Vec<String>,
    must_eras: Vec<String>,
    must_acclaimed: bool,
    scope: String,
    count: Option<usize>,
) -> Result<Vec<seerr::RandomMovieMatch>, String> {
    let servers = state.config.read().await.servers.clone();
    let (lib_candidates, tmdb_map) = if scope.eq_ignore_ascii_case("download") {
        (Vec::new(), jellyfin::get_cached_tmdb_map(&state.http, &servers).await)
    } else {
        jellyfin::get_library_finder_candidates(&state.http, &servers).await
    };
    seerr::find_movie_bracket_by_tags(
        &state.http,
        &servers,
        &match_genres,
        &must_genres,
        &exclude_genres,
        &must_eras,
        must_acclaimed,
        &scope,
        count.unwrap_or(8).clamp(2, 8),
        lib_candidates,
        &tmdb_map,
    )
    .await
}

#[tauri::command]
async fn install_app_update(
    app: AppHandle,
    state: State<'_, AppState>,
    portable_url: String,
    setup_url: String,
    fallback_url: String,
) -> Result<&'static str, String> {
    let cfg_arc = Arc::clone(&state.config);
    let app_for_save = app.clone();
    updater::install_app_update_inner(
        &state.http,
        portable_url,
        setup_url,
        fallback_url,
        app,
        move || async move {
            let snap = cfg_arc.read().await.clone();
            let _ = save_config_atomic_async(app_for_save, snap).await;
        },
    )
    .await
}

#[tauri::command]
async fn seerr_request_media(
    state: State<'_, AppState>,
    media_type: String,
    tmdb_id: u64,
    is_4k: bool,
    server_id: Option<String>,
) -> Result<serde_json::Value, String> {
    let mut servers = state.config.read().await.servers.clone();
    if let Some(sid) = server_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if let Some(target) = servers.seerr_servers.iter().find(|s| s.id == sid).cloned() {
            servers.seerr_url = target.url;
            servers.seerr_api_key = target.api_key;
            servers.seerr_cookie = target.cookie;
            servers.seerr_user = target.user;
        }
    }
    seerr::create_request(&state.http, &servers, &media_type, tmdb_id, is_4k).await
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let http = Client::builder()
        .timeout(Duration::from_secs(15))
        .build()
        .expect("Failed to create HTTP client");

    let mut builder = tauri::Builder::default();

    #[cfg(not(target_os = "macos"))]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            desktop_window::show_main_window(app);
        }));
    }

    builder
        .setup(move |app| {
            let initial_cfg = load_config(app.handle());
            let initial_pin = initial_cfg.ui.always_on_top;
            let initial_full = initial_cfg.ui.full_bounds.clone();
            let cfg_arc = Arc::new(RwLock::new(initial_cfg));

            app.manage(AppState {
                config: Arc::clone(&cfg_arc),
                http,
                poster_sample_cache: Arc::new(Mutex::new(HashMap::new())),
            });

            win_audio_session::start_volume_mixer_branding();

            let main_win_opt = if let Some(existing) = app.get_webview_window("main") {
                Some(existing)
            } else if let Some(win_cfg) = app.config().app.windows.first().cloned() {
                #[allow(unused_mut)]
                let mut win_cfg = win_cfg;
                #[cfg(target_os = "macos")]
                {
                    win_cfg.decorations = true;
                    win_cfg.title_bar_style = tauri::TitleBarStyle::Overlay;
                    win_cfg.hidden_title = true;
                }
                #[allow(unused_mut)]
                let mut win_builder =
                    tauri::WebviewWindowBuilder::from_config(app.handle(), &win_cfg)?;
                #[cfg(target_os = "macos")]
                {
                    win_builder =
                        win_builder.traffic_light_position(tauri::LogicalPosition::new(16.0, 23.0));
                }
                Some(win_builder.build()?)
            } else {
                None
            };

            if let Some(main_win) = main_win_opt {
                sync_native_window_mode(&main_win, true);
                let _ = main_win.set_always_on_top(initial_pin);

                if let (Some(x), Some(y), Some(w), Some(h)) = (
                    initial_full.x,
                    initial_full.y,
                    initial_full.width,
                    initial_full.height,
                ) {
                    let scale = main_win.scale_factor().unwrap_or(1.0).max(0.5);
                    let pw = ((w.max(1024) as f64) * scale).round() as i32;
                    let ph = ((h.max(640) as f64) * scale).round() as i32;
                    let valid = validate_window_position(&main_win, x, y, pw, ph);
                    set_window_rect_atomic(&main_win, valid, pw, ph);
                }

                let app_handle = app.handle().clone();
                let cfg_for_events = Arc::clone(&cfg_arc);
                let win_for_events = main_win.clone();
                main_win.on_window_event(move |event| match event {
                    WindowEvent::Resized(_) | WindowEvent::Moved(_) => {
                        emit_window_state_if_changed(&win_for_events, false);
                        let gen = LAYOUT_SAVE_GEN.fetch_add(1, Ordering::SeqCst) + 1;
                        let snap = snapshot_window_bounds(&win_for_events);
                        let ah = app_handle.clone();
                        let ca = Arc::clone(&cfg_for_events);
                        tauri::async_runtime::spawn(async move {
                            tokio::time::sleep(Duration::from_millis(350)).await;
                            if LAYOUT_SAVE_GEN.load(Ordering::SeqCst) != gen {
                                return;
                            }
                            if let Some(s) = snap {
                                if !s.minimized && !s.maximized && !s.fullscreen && !s.snapped {
                                    let mut cfg = ca.write().await;
                                    let b = WindowBounds {
                                        x: Some(s.x),
                                        y: Some(s.y),
                                        width: Some(s.width),
                                        height: Some(s.height),
                                    };
                                    if s.is_full {
                                        cfg.ui.full_bounds = b;
                                    } else {
                                        cfg.ui.compact_bounds = b;
                                    }
                                    drop(cfg);
                                    schedule_debounced_config_save(ah, ca);
                                }
                            }
                        });
                    }
                    WindowEvent::CloseRequested { api, .. } => {
                        api.prevent_close();
                        let snap = snapshot_window_bounds(&win_for_events);
                        let ah = app_handle.clone();
                        let ca = Arc::clone(&cfg_for_events);
                        tauri::async_runtime::spawn(async move {
                            let mut cfg = ca.write().await;
                            if let Some(s) = snap {
                                if !s.minimized && !s.maximized && !s.fullscreen && !s.snapped {
                                    let b = WindowBounds {
                                        x: Some(s.x),
                                        y: Some(s.y),
                                        width: Some(s.width),
                                        height: Some(s.height),
                                    };
                                    if s.is_full {
                                        cfg.ui.full_bounds = b;
                                    } else {
                                        cfg.ui.compact_bounds = b;
                                    }
                                }
                            }
                            let snapshot = cfg.clone();
                            drop(cfg);
                            let _ = save_config_atomic_async(ah.clone(), snapshot).await;
                            APP_EXITING.store(true, Ordering::SeqCst);
                            ah.exit(0);
                        });
                    }
                    _ => {}
                });
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_window_state,
            toggle_maximize_window,
            toggle_fullscreen_window,
            get_system_appearance,
            get_system_accent,
            get_app_config,
            save_server_config,
            update_ui_prefs,
            set_always_on_top,
            set_window_mode,
            set_compact_aspect_lock,
            minimize_window,
            close_window,
            set_ui_surface_active,
            jellyfin_sign_in,
            jellyfin_test,
            jellyfin_home,
            jellyfin_library_page,
            jellyfin_item_detail,
            jellyfin_search,
            jellyfin_episodes,
            jellyfin_playback_info,
            jellyfin_speed_test,
            jellyfin_speed_test_batch,
            jellyfin_fetch_subtitle_vtt,
            jellyfin_stop_encoding,
            jellyfin_report_progress,
            jellyfin_source_specs,
            jellyfin_collection_items,
            jellyfin_search_remote_subtitles,
            jellyfin_download_remote_subtitle,
            fetch_poster_sample,
            open_in_mpv,
            open_external_url,
            seerr_sign_in,
            seerr_test,
            seerr_discover,
            seerr_media_detail,
            seerr_search,
            seerr_requests,
            seerr_request_media,
            get_cinema_trailers,
            resolve_cinema_trailer,
            find_random_movie,
            find_movie_bracket,
            install_app_update,
        ])
        .run(tauri::generate_context!())
        .expect("error while running FinSeerr");
}
