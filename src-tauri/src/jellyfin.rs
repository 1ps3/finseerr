use crate::config::{normalize_base_url, parse_qualified_id, JellyfinServer, ServerConfig};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use tokio::sync::Mutex;

const DEVICE_ID: &str = "finseerr-desktop-v1";
const CLIENT_NAME: &str = "FinSeerr";
const CLIENT_VERSION: &str = "0.1.0";

type TmdbIndexCacheMap = HashMap<String, (Instant, Vec<(String, MediaServerSource)>)>;
type MultiLibCacheMap = HashMap<String, (Instant, Vec<MediaItem>, u32, bool, u32)>;

static TMDB_INDEX_CACHE: OnceLock<Mutex<TmdbIndexCacheMap>> = OnceLock::new();
static MULTI_LIB_CACHE: OnceLock<Mutex<MultiLibCacheMap>> = OnceLock::new();

fn tmdb_index_cache() -> &'static Mutex<TmdbIndexCacheMap> {
    TMDB_INDEX_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn multi_lib_cache() -> &'static Mutex<MultiLibCacheMap> {
    MULTI_LIB_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

pub async fn invalidate_caches() {
    tmdb_index_cache().lock().await.clear();
    multi_lib_cache().lock().await.clear();
}

fn first_non_empty_str<'a>(obj: &'a Value, keys: &[&str]) -> Option<&'a str> {
    for k in keys {
        if let Some(s) = obj.get(*k).and_then(|x| x.as_str()).filter(|s| !s.is_empty()) {
            return Some(s);
        }
    }
    None
}

fn build_url_with_segments(base: &str, segments: &[&str]) -> Result<reqwest::Url, String> {
    let mut url = reqwest::Url::parse(base).map_err(|e| format!("Invalid Jellyfin URL: {e}"))?;
    {
        let mut path = url
            .path_segments_mut()
            .map_err(|_| "Invalid Jellyfin base URL path".to_string())?;
        path.pop_if_empty();
        for seg in segments {
            path.push(seg);
        }
    }
    Ok(url)
}

fn auth_header(token: Option<&str>) -> String {
    match token {
        Some(t) if !t.trim().is_empty() => format!(
            "MediaBrowser Client=\"{CLIENT_NAME}\", Device=\"Desktop\", DeviceId=\"{DEVICE_ID}\", Version=\"{CLIENT_VERSION}\", Token=\"{}\"",
            t.trim()
        ),
        _ => format!(
            "MediaBrowser Client=\"{CLIENT_NAME}\", Device=\"Desktop\", DeviceId=\"{DEVICE_ID}\", Version=\"{CLIENT_VERSION}\""
        ),
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JellyfinAuthResult {
    pub access_token: String,
    pub user_id: String,
    pub username: String,
    pub server_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JellyfinStatus {
    pub connected: bool,
    pub server_name: String,
    pub version: String,
    pub username: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaServerSource {
    pub server_id: String,
    pub server_name: String,
    pub item_id: String,
    pub playback_position_ticks: u64,
    pub played_percentage: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerConnectionStatus {
    pub server_id: String,
    pub server_name: String,
    pub connected: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaItem {
    pub id: String,
    pub server_id: String,
    pub server_name: String,
    #[serde(default)]
    pub sources: Vec<MediaServerSource>,
    pub title: String,
    pub subtitle: String,
    pub media_type: String,
    pub year: Option<u32>,
    pub rating: Option<f64>,
    pub overview: String,
    pub poster_url: Option<String>,
    pub backdrop_url: Option<String>,
    pub tmdb_id: Option<u64>,
    pub runtime_ticks: Option<u64>,
    pub playback_position_ticks: u64,
    pub played_percentage: f64,
    pub series_id: Option<String>,
    pub series_name: Option<String>,
    pub season_number: Option<u32>,
    pub episode_number: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JellyfinHomePayload {
    pub continue_watching: Vec<MediaItem>,
    pub tmdb_map: HashMap<String, String>,
    pub tmdb_sources: HashMap<String, Vec<MediaServerSource>>,
    pub server_statuses: Vec<ServerConnectionStatus>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaginatedMedia {
    pub items: Vec<MediaItem>,
    pub total_count: u32,
    pub has_more: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CastMember {
    pub name: String,
    pub character: String,
    pub photo_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JellyfinItemDetail {
    pub item: MediaItem,
    pub tagline: Option<String>,
    pub genres: Vec<String>,
    pub official_rating: Option<String>,
    pub runtime_minutes: Option<u32>,
    pub directors: Vec<String>,
    pub studios: Vec<String>,
    pub trailer_url: Option<String>,
    pub cast: Vec<CastMember>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioTrack {
    pub index: u32,
    pub label: String,
    pub language: String,
    pub codec: String,
    pub channels: u32,
    pub is_default: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubtitleTrack {
    pub index: u32,
    pub label: String,
    pub language: String,
    pub codec: String,
    pub is_default: bool,
    pub is_forced: bool,
    /// True for text subtitles (srt, ass, ssa, vtt, subrip) that Jellyfin serves as WebVTT;
    /// false for bitmap subtitles (pgssub, dvdsub) that require server HLS burn-in.
    pub is_text: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChapterMarker {
    pub index: u32,
    pub name: String,
    pub start_seconds: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NextEpisodeInfo {
    pub id: String,
    pub server_id: String,
    pub title: String,
    pub season_number: Option<u32>,
    pub episode_number: Option<u32>,
    pub poster_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct ClientMediaCapabilities {
    pub hevc: bool,
    pub hevc_10bit: bool,
    pub av1: bool,
    pub vp9: bool,
    pub mkv: bool,
    pub ac3: bool,
    pub eac3: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerSpeedResult {
    pub server_id: String,
    pub server_name: String,
    pub mbps: f64,
    pub latency_ms: u64,
    pub bytes: usize,
    pub ok: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackInfo {
    pub item_id: String,
    pub server_id: String,
    pub server_name: String,
    pub title: String,
    pub subtitle: String,
    pub media_type: String,
    pub year: Option<u32>,
    pub tmdb_id: Option<u64>,
    pub stream_url: String,
    pub is_hls: bool,
    pub direct_url: String,
    pub hls_url: String,
    pub play_mode_label: String,
    pub play_method: String,
    pub transcode_reasons: Vec<String>,
    pub video_codec: Option<String>,
    pub source_bitrate_bps: Option<u64>,
    pub max_bitrate_bps: u64,
    pub play_session_id: String,
    pub poster_url: Option<String>,
    pub backdrop_url: Option<String>,
    pub runtime_seconds: f64,
    pub resume_seconds: f64,
    pub media_source_id: String,
    pub audio_tracks: Vec<AudioTrack>,
    pub subtitle_tracks: Vec<SubtitleTrack>,
    pub chapters: Vec<ChapterMarker>,
    pub selected_audio_index: Option<u32>,
    pub selected_subtitle_index: Option<i32>,
    pub intro_start_seconds: Option<f64>,
    pub intro_end_seconds: Option<f64>,
    pub credits_start_seconds: Option<f64>,
    pub next_episode: Option<NextEpisodeInfo>,
}

fn parse_item(
    base: &str,
    token: &str,
    server_id: &str,
    server_name: &str,
    v: &Value,
) -> Option<MediaItem> {
    let id = v.get("Id")?.as_str()?.to_string();
    let title = v
        .get("Name")
        .and_then(|x| x.as_str())
        .unwrap_or("Untitled")
        .to_string();
    let item_type = v
        .get("Type")
        .and_then(|x| x.as_str())
        .unwrap_or("Movie")
        .to_string();
    let media_type = match item_type.as_str() {
        "Series" => "tv".to_string(),
        "Episode" => "episode".to_string(),
        "BoxSet" => "collection".to_string(),
        _ => "movie".to_string(),
    };

    let series_id = v.get("SeriesId").and_then(|x| x.as_str()).map(|s| s.to_string());
    let series_name = v.get("SeriesName").and_then(|x| x.as_str()).map(|s| s.to_string());
    let season_number = v.get("ParentIndexNumber").and_then(|x| x.as_u64()).map(|n| n as u32);
    let episode_number = v.get("IndexNumber").and_then(|x| x.as_u64()).map(|n| n as u32);
    let child_count = v.get("ChildCount").and_then(|x| x.as_u64()).map(|n| n as u32);

    let subtitle = if media_type == "episode" {
        let sn = series_name.clone().unwrap_or_default();
        match (season_number, episode_number) {
            (Some(s), Some(e)) => format!("{sn} · S{s:02}E{e:02}"),
            _ => sn,
        }
    } else if media_type == "collection" {
        match child_count {
            Some(1) => "1 title".to_string(),
            Some(n) if n > 0 => format!("{n} titles"),
            _ => "Collection".to_string(),
        }
    } else {
        v.get("ProductionYear")
            .and_then(|x| x.as_u64())
            .map(|y| y.to_string())
            .unwrap_or_default()
    };

    let year = v.get("ProductionYear").and_then(|x| x.as_u64()).map(|y| y as u32);
    let rating = v.get("CommunityRating").and_then(|x| x.as_f64());
    let overview = v
        .get("Overview")
        .and_then(|x| x.as_str())
        .unwrap_or("")
        .to_string();

    let tmdb_id = v
        .get("ProviderIds")
        .and_then(|p| first_non_empty_str(p, &["Tmdb", "tmdb"]))
        .and_then(|s| s.parse::<u64>().ok());

    let runtime_ticks = v.get("RunTimeTicks").and_then(|x| x.as_u64());
    let playback_position_ticks = v
        .get("UserData")
        .and_then(|u| u.get("PlaybackPositionTicks"))
        .and_then(|x| x.as_u64())
        .unwrap_or(0);
    let played_percentage = v
        .get("UserData")
        .and_then(|u| u.get("PlayedPercentage"))
        .and_then(|x| x.as_f64())
        .unwrap_or_else(|| {
            if let Some(rt) = runtime_ticks {
                if rt > 0 && playback_position_ticks > 0 {
                    ((playback_position_ticks as f64) / (rt as f64) * 100.0).min(100.0)
                } else {
                    0.0
                }
            } else {
                0.0
            }
        });

    let has_primary = v
        .get("ImageTags")
        .and_then(|t| t.get("Primary"))
        .and_then(|x| x.as_str())
        .map(|s| !s.is_empty())
        .unwrap_or(false);
    let has_thumb = v
        .get("ImageTags")
        .and_then(|t| t.get("Thumb"))
        .and_then(|x| x.as_str())
        .map(|s| !s.is_empty())
        .unwrap_or(false);
    let has_series_primary = v
        .get("SeriesPrimaryImageTag")
        .and_then(|x| x.as_str())
        .map(|s| !s.is_empty())
        .unwrap_or(false);
    let has_backdrop = v
        .get("BackdropImageTags")
        .and_then(|a| a.as_array())
        .map(|a| !a.is_empty())
        .unwrap_or(false);
    let has_parent_backdrop = v
        .get("ParentBackdropImageTags")
        .and_then(|a| a.as_array())
        .map(|a| !a.is_empty())
        .unwrap_or(false);

    let parent_backdrop_id = v
        .get("ParentBackdropItemId")
        .and_then(|x| x.as_str())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .or_else(|| series_id.clone());

    let poster_url = if has_primary {
        Some(format!(
            "{base}/Items/{id}/Images/Primary?fillWidth=340&quality=90&api_key={token}"
        ))
    } else if let (true, Some(sid)) = (has_series_primary, series_id.as_ref()) {
        Some(format!(
            "{base}/Items/{sid}/Images/Primary?fillWidth=340&quality=90&api_key={token}"
        ))
    } else if has_thumb {
        Some(format!(
            "{base}/Items/{id}/Images/Thumb?fillWidth=340&quality=88&api_key={token}"
        ))
    } else if has_backdrop {
        Some(format!(
            "{base}/Items/{id}/Images/Backdrop/0?fillWidth=340&quality=85&api_key={token}"
        ))
    } else {
        None
    };

    let backdrop_url = if has_backdrop {
        Some(format!(
            "{base}/Items/{id}/Images/Backdrop/0?maxWidth=1280&quality=85&api_key={token}"
        ))
    } else if let (true, Some(pid)) = (has_parent_backdrop, parent_backdrop_id.as_ref()) {
        Some(format!(
            "{base}/Items/{pid}/Images/Backdrop/0?maxWidth=1280&quality=85&api_key={token}"
        ))
    } else {
        poster_url.clone()
    };

    let source = MediaServerSource {
        server_id: server_id.to_string(),
        server_name: server_name.to_string(),
        item_id: id.clone(),
        playback_position_ticks,
        played_percentage,
    };

    Some(MediaItem {
        id,
        server_id: server_id.to_string(),
        server_name: server_name.to_string(),
        sources: vec![source],
        title,
        subtitle,
        media_type,
        year,
        rating,
        overview,
        poster_url,
        backdrop_url,
        tmdb_id,
        runtime_ticks,
        playback_position_ticks,
        played_percentage,
        series_id,
        series_name,
        season_number,
        episode_number,
    })
}

fn dedup_key(item: &MediaItem) -> String {
    if let Some(tid) = item.tmdb_id {
        format!("{}:tmdb:{tid}", item.media_type)
    } else {
        format!(
            "{}:title:{}:{}",
            item.media_type,
            item.title.trim().to_ascii_lowercase(),
            item.year.unwrap_or(0)
        )
    }
}

fn merge_duplicate_item(existing: &mut MediaItem, incoming: MediaItem) {
    for src in incoming.sources {
        if !existing.sources.iter().any(|s| s.server_id == src.server_id) {
            existing.sources.push(src);
        }
    }
    if existing.poster_url.is_none() && incoming.poster_url.is_some() {
        existing.poster_url = incoming.poster_url;
    }
    if existing.backdrop_url.is_none() && incoming.backdrop_url.is_some() {
        existing.backdrop_url = incoming.backdrop_url;
    }
    if existing.overview.is_empty() && !incoming.overview.is_empty() {
        existing.overview = incoming.overview;
    }
    if existing.rating.is_none() && incoming.rating.is_some() {
        existing.rating = incoming.rating;
    }
    if existing.tmdb_id.is_none() && incoming.tmdb_id.is_some() {
        existing.tmdb_id = incoming.tmdb_id;
    }
}

pub async fn authenticate_by_name(
    client: &Client,
    raw_url: &str,
    username: &str,
    password: &str,
) -> Result<JellyfinAuthResult, String> {
    let base = normalize_base_url(raw_url);
    if base.is_empty() {
        return Err("Jellyfin server URL is required".to_string());
    }
    let url = format!("{base}/Users/AuthenticateByName");
    let body = serde_json::json!({
        "Username": username,
        "Pw": password,
    });
    let (auth_res, pub_res) = tokio::join!(
        client
            .post(&url)
            .header("Authorization", auth_header(None))
            .json(&body)
            .send(),
        client.get(format!("{base}/System/Info/Public")).send(),
    );

    let resp = auth_res.map_err(|e| format!("Failed to reach Jellyfin: {e}"))?;

    if !resp.status().is_success() {
        let code = resp.status();
        return Err(format!("Jellyfin sign-in failed ({code}) — check username/password"));
    }

    let data: Value = resp
        .json()
        .await
        .map_err(|e| format!("Invalid Jellyfin auth response: {e}"))?;
    let access_token = data
        .get("AccessToken")
        .and_then(|x| x.as_str())
        .ok_or_else(|| "Missing AccessToken in Jellyfin response".to_string())?
        .to_string();
    let user_id = data
        .get("User")
        .and_then(|u| u.get("Id"))
        .and_then(|x| x.as_str())
        .ok_or_else(|| "Missing User.Id in Jellyfin response".to_string())?
        .to_string();
    let uname = data
        .get("User")
        .and_then(|u| u.get("Name"))
        .and_then(|x| x.as_str())
        .unwrap_or(username)
        .to_string();

    let server_name = pub_res
        .ok()
        .and_then(|r| if r.status().is_success() { Some(r) } else { None });
    let sname = if let Some(r) = server_name {
        r.json::<Value>()
            .await
            .ok()
            .and_then(|v| v.get("ServerName").and_then(|s| s.as_str()).map(|s| s.to_string()))
            .unwrap_or_else(|| "Jellyfin".to_string())
    } else {
        "Jellyfin".to_string()
    };

    Ok(JellyfinAuthResult {
        access_token,
        user_id,
        username: uname,
        server_name: sname,
    })
}

pub async fn test_server_connection(
    client: &Client,
    url: &str,
    token: &str,
    username: &str,
) -> Result<JellyfinStatus, String> {
    let base = normalize_base_url(url);
    if base.is_empty() || token.trim().is_empty() {
        return Err("Configure Jellyfin URL and sign in (or provide an API key) first".to_string());
    }
    let auth = auth_header(Some(token));
    // Validate token via /Users/Me (works for non-admin users) alongside /System/Info/Public for server name/version.
    let (me_res, pub_res) = tokio::join!(
        client
            .get(format!("{base}/Users/Me"))
            .header("Authorization", &auth)
            .timeout(Duration::from_secs(10))
            .send(),
        client
            .get(format!("{base}/System/Info/Public"))
            .timeout(Duration::from_secs(10))
            .send(),
    );

    let me_resp = me_res.map_err(|e| format!("Cannot connect to Jellyfin: {e}"))?;
    let mut resolved_username = username.to_string();
    let mut fallback_info: Option<Value> = None;

    if me_resp.status().is_success() {
        if let Ok(me_val) = me_resp.json::<Value>().await {
            if let Some(name) = me_val
                .get("Name")
                .and_then(|x| x.as_str())
                .filter(|s| !s.is_empty())
            {
                resolved_username = name.to_string();
            }
        }
    } else if me_resp.status().as_u16() == 400 || me_resp.status().as_u16() == 404 {
        // Admin API keys without a user session may not support /Users/Me; verify via /System/Info.
        let sys_resp = client
            .get(format!("{base}/System/Info"))
            .header("Authorization", &auth)
            .timeout(Duration::from_secs(10))
            .send()
            .await
            .map_err(|e| format!("Cannot connect to Jellyfin: {e}"))?;
        if !sys_resp.status().is_success() {
            return Err(format!("Jellyfin returned HTTP {}", sys_resp.status()));
        }
        fallback_info = sys_resp.json::<Value>().await.ok();
    } else {
        return Err(format!("Jellyfin returned HTTP {}", me_resp.status()));
    }

    let pub_info = match pub_res {
        Ok(r) if r.status().is_success() => r.json::<Value>().await.ok(),
        _ => None,
    };
    let info = pub_info.or(fallback_info).unwrap_or(Value::Null);

    Ok(JellyfinStatus {
        connected: true,
        server_name: info
            .get("ServerName")
            .and_then(|x| x.as_str())
            .unwrap_or("Jellyfin")
            .to_string(),
        version: info
            .get("Version")
            .and_then(|x| x.as_str())
            .unwrap_or("")
            .to_string(),
        username: resolved_username,
    })
}

pub async fn test_connection(
    client: &Client,
    cfg: &ServerConfig,
    server_id: Option<&str>,
) -> Result<JellyfinStatus, String> {
    let srv = cfg
        .resolve_jellyfin_server(server_id)
        .ok_or_else(|| "Configure a Jellyfin server and sign in first".to_string())?;
    test_server_connection(client, &srv.url, &srv.token, &srv.username).await
}

async fn fetch_paginated_tmdb_index_for_server(
    client: &Client,
    base: &str,
    auth: &str,
    user_id: &str,
    sid: &str,
    sname: &str,
) -> Result<Vec<(String, MediaServerSource)>, String> {
    let cache_key = format!("{sid}|{base}|{user_id}");
    {
        let cache = tmdb_index_cache().lock().await;
        if let Some((ts, cached)) = cache.get(&cache_key) {
            if ts.elapsed() < Duration::from_secs(300) {
                return Ok(cached.clone());
            }
        }
    }

    const PAGE_SIZE: u32 = 2000;
    const MAX_PAGES: u32 = 25;
    let mut start_index: u32 = 0;
    let mut tmdb_entries: Vec<(String, MediaServerSource)> = Vec::new();

    for _ in 0..MAX_PAGES {
        let url = format!(
            "{base}/Users/{user_id}/Items?Recursive=true&IncludeItemTypes=Movie,Series&Fields=ProviderIds&EnableImages=false&EnableUserData=true&StartIndex={start_index}&Limit={PAGE_SIZE}"
        );
        let resp = client
            .get(&url)
            .header("Authorization", auth)
            .timeout(Duration::from_secs(15))
            .send()
            .await
            .map_err(|e| format!("{e}"))?;
        if !resp.status().is_success() {
            return Err(format!("HTTP {}", resp.status()));
        }
        let val = resp.json::<Value>().await.map_err(|e| format!("{e}"))?;
        let total = val
            .get("TotalRecordCount")
            .and_then(|x| x.as_u64())
            .unwrap_or(0) as u32;
        let items = val
            .get("Items")
            .and_then(|x| x.as_array())
            .map(|a| a.as_slice())
            .unwrap_or(&[]);

        for v in items {
            let Some(id) = v.get("Id").and_then(|x| x.as_str()) else {
                continue;
            };
            let mtype = match v.get("Type").and_then(|x| x.as_str()).unwrap_or("Movie") {
                "Series" => "tv",
                _ => "movie",
            };
            if let Some(tid) = v
                .get("ProviderIds")
                .and_then(|p| first_non_empty_str(p, &["Tmdb", "tmdb"]))
            {
                let runtime_ticks = v.get("RunTimeTicks").and_then(|x| x.as_u64());
                let pos_ticks = v
                    .get("UserData")
                    .and_then(|u| u.get("PlaybackPositionTicks"))
                    .and_then(|x| x.as_u64())
                    .unwrap_or(0);
                let pct = v
                    .get("UserData")
                    .and_then(|u| u.get("PlayedPercentage"))
                    .and_then(|x| x.as_f64())
                    .unwrap_or_else(|| {
                        if let Some(rt) = runtime_ticks {
                            if rt > 0 && pos_ticks > 0 {
                                ((pos_ticks as f64) / (rt as f64) * 100.0).min(100.0)
                            } else {
                                0.0
                            }
                        } else {
                            0.0
                        }
                    });
                tmdb_entries.push((
                    format!("{mtype}:{tid}"),
                    MediaServerSource {
                        server_id: sid.to_string(),
                        server_name: sname.to_string(),
                        item_id: id.to_string(),
                        playback_position_ticks: pos_ticks,
                        played_percentage: pct,
                    },
                ));
            }
        }

        let fetched = items.len() as u32;
        start_index = start_index.saturating_add(fetched);
        if fetched == 0 || fetched < PAGE_SIZE || (total > 0 && start_index >= total) {
            break;
        }
    }

    {
        let mut cache = tmdb_index_cache().lock().await;
        cache.retain(|_, (ts, _)| ts.elapsed() < Duration::from_secs(300));
        cache.insert(cache_key, (Instant::now(), tmdb_entries.clone()));
    }

    Ok(tmdb_entries)
}

pub async fn get_cached_tmdb_map(client: &Client, cfg: &ServerConfig) -> HashMap<String, String> {
    let active = cfg.active_jellyfin_servers();
    let mut map = HashMap::new();
    if active.is_empty() {
        return map;
    }
    let mut set = tokio::task::JoinSet::new();
    for srv in active {
        let c = client.clone();
        set.spawn(async move {
            let base = normalize_base_url(&srv.url);
            let token = srv.token.trim().to_string();
            let user_id = srv.user_id.trim().to_string();
            if base.is_empty() || token.is_empty() || user_id.is_empty() {
                return Vec::new();
            }
            let auth = auth_header(Some(&token));
            let sname = srv.display_name();
            fetch_paginated_tmdb_index_for_server(&c, &base, &auth, &user_id, &srv.id, &sname)
                .await
                .unwrap_or_default()
        });
    }
    while let Some(joined) = set.join_next().await {
        if let Ok(entries) = joined {
            for (key, src) in entries {
                let qid = format!("{}::{}", src.server_id, src.item_id);
                map.entry(key).or_insert(qid);
            }
        }
    }
    map
}

async fn fetch_home_for_server(
    client: Client,
    srv: JellyfinServer,
) -> Result<
    (
        String,
        String,
        Vec<MediaItem>,
        Vec<(String, MediaServerSource)>,
    ),
    (String, String, String),
> {
    let base = normalize_base_url(&srv.url);
    let token = srv.token.trim().to_string();
    let user_id = srv.user_id.trim().to_string();
    let sid = srv.id.clone();
    let sname = srv.display_name();

    if base.is_empty() || token.is_empty() || user_id.is_empty() {
        return Err((sid, sname, "Not signed in".to_string()));
    }
    let auth = auth_header(Some(&token));

    let resume_url = format!(
        "{base}/Users/{user_id}/Items/Resume?Limit=10&Recursive=true&Fields=ProviderIds&MediaTypes=Video"
    );

    let (r_res, idx_res) = tokio::join!(
        client
            .get(&resume_url)
            .header("Authorization", &auth)
            .timeout(Duration::from_secs(10))
            .send(),
        fetch_paginated_tmdb_index_for_server(&client, &base, &auth, &user_id, &sid, &sname),
    );

    let mut ok_any = false;
    let mut last_err = String::new();

    let mut continue_watching = Vec::new();
    match r_res {
        Ok(resp) if resp.status().is_success() => {
            ok_any = true;
            if let Ok(val) = resp.json::<Value>().await {
                if let Some(arr) = val.get("Items").and_then(|x| x.as_array()) {
                    for v in arr {
                        if let Some(item) = parse_item(&base, &token, &sid, &sname, v) {
                            continue_watching.push(item);
                        }
                    }
                }
            }
        }
        Ok(resp) => last_err = format!("HTTP {}", resp.status()),
        Err(e) => last_err = format!("{e}"),
    }

    let tmdb_entries = match idx_res {
        Ok(entries) => {
            ok_any = true;
            entries
        }
        Err(e) => {
            if last_err.is_empty() {
                last_err = e;
            }
            Vec::new()
        }
    };

    if !ok_any {
        return Err((sid, sname, last_err));
    }

    Ok((sid, sname, continue_watching, tmdb_entries))
}

pub async fn get_home(client: &Client, cfg: &ServerConfig) -> Result<JellyfinHomePayload, String> {
    let active = cfg.active_jellyfin_servers();
    if active.is_empty() {
        return Err("Jellyfin is not signed in yet".to_string());
    }

    let order: HashMap<String, usize> = active
        .iter()
        .enumerate()
        .map(|(i, s)| (s.id.clone(), i))
        .collect();

    let mut set = tokio::task::JoinSet::new();
    for srv in active {
        let c = client.clone();
        set.spawn(async move { fetch_home_for_server(c, srv).await });
    }

    let mut per_server_ok = Vec::new();
    let mut server_statuses = Vec::new();

    while let Some(joined) = set.join_next().await {
        if let Ok(res) = joined {
            match res {
                Ok((sid, sname, cw, entries)) => {
                    server_statuses.push(ServerConnectionStatus {
                        server_id: sid.clone(),
                        server_name: sname.clone(),
                        connected: true,
                        error: None,
                    });
                    per_server_ok.push((sid, cw, entries));
                }
                Err((sid, sname, err)) => {
                    server_statuses.push(ServerConnectionStatus {
                        server_id: sid,
                        server_name: sname,
                        connected: false,
                        error: Some(err),
                    });
                }
            }
        }
    }

    server_statuses.sort_by_key(|s| order.get(&s.server_id).copied().unwrap_or(usize::MAX));
    per_server_ok.sort_by_key(|(sid, _, _)| order.get(sid).copied().unwrap_or(usize::MAX));

    if per_server_ok.is_empty() {
        let msg = server_statuses
            .first()
            .and_then(|s| s.error.clone())
            .unwrap_or_else(|| "Unable to connect to any Jellyfin server".to_string());
        return Err(msg);
    }

    let mut continue_watching = Vec::new();
    let mut tmdb_map: HashMap<String, String> = HashMap::new();
    let mut tmdb_sources: HashMap<String, Vec<MediaServerSource>> = HashMap::new();

    for (_sid, cw, entries) in per_server_ok {
        continue_watching.extend(cw);
        for (key, src) in entries {
            let qualified = format!("{}::{}", src.server_id, src.item_id);
            tmdb_map.entry(key.clone()).or_insert(qualified);
            let list = tmdb_sources.entry(key).or_default();
            if !list.iter().any(|s| s.server_id == src.server_id) {
                list.push(src);
            }
        }
    }

    Ok(JellyfinHomePayload {
        continue_watching,
        tmdb_map,
        tmdb_sources,
        server_statuses,
    })
}

#[allow(clippy::too_many_arguments)]
async fn fetch_single_server_library_page(
    client: &Client,
    srv: &JellyfinServer,
    media_filter: &str,
    start_index: u32,
    limit: u32,
    genres: Option<&[String]>,
    sort_by: Option<&str>,
    unwatched_only: bool,
) -> Result<(Vec<(String, String, MediaItem)>, u32), String> {
    let base = normalize_base_url(&srv.url);
    let token = srv.token.trim();
    let user_id = srv.user_id.trim();
    if base.is_empty() || token.is_empty() || user_id.is_empty() {
        return Err("Jellyfin is not signed in yet".to_string());
    }
    let include_types = match media_filter {
        "movie" => "Movie",
        "tv" => "Series",
        "collection" => "BoxSet",
        _ => "Movie,Series",
    };
    let (jf_sort, jf_order) = match sort_by.unwrap_or("recent") {
        "title" => ("SortName", "Ascending"),
        "year" => ("ProductionYear,SortName", "Descending"),
        "rating" => ("CommunityRating,SortName", "Descending"),
        _ => ("DateCreated,SortName", "Descending"),
    };

    let start_str = start_index.to_string();
    let limit_str = limit.to_string();
    let mut params: Vec<(&str, String)> = vec![
        ("Recursive", "true".to_string()),
        ("IncludeItemTypes", include_types.to_string()),
        ("Fields", "Overview,ProviderIds,Genres,DateCreated,ChildCount,SortName".to_string()),
        ("SortBy", jf_sort.to_string()),
        ("SortOrder", jf_order.to_string()),
        ("StartIndex", start_str),
        ("Limit", limit_str),
    ];
    if unwatched_only {
        params.push(("Filters", "IsUnplayed".to_string()));
    }
    if let Some(glist) = genres {
        let mapped: Vec<String> = glist
            .iter()
            .filter_map(|g| {
                let s = g.trim();
                if s.is_empty() {
                    None
                } else if s.eq_ignore_ascii_case("Sci-Fi") {
                    Some("Science Fiction".to_string())
                } else {
                    Some(s.to_string())
                }
            })
            .collect();
        if !mapped.is_empty() {
            params.push(("Genres", mapped.join("|")));
        }
    }

    let resp = client
        .get(format!("{base}/Users/{user_id}/Items"))
        .header("Authorization", auth_header(Some(token)))
        .query(&params)
        .timeout(Duration::from_secs(12))
        .send()
        .await
        .map_err(|e| format!("Failed to fetch library page: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("Jellyfin library HTTP {}", resp.status()));
    }
    let val: Value = resp
        .json()
        .await
        .map_err(|e| format!("Parse Jellyfin library failed: {e}"))?;

    let total_count = val
        .get("TotalRecordCount")
        .and_then(|x| x.as_u64())
        .unwrap_or(0) as u32;

    let sname = srv.display_name();
    let mut items = Vec::new();
    if let Some(arr) = val.get("Items").and_then(|x| x.as_array()) {
        for v in arr {
            if let Some(item) = parse_item(&base, token, &srv.id, &sname, v) {
                let dc = v
                    .get("DateCreated")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_string();
                let sort_key = v
                    .get("SortName")
                    .and_then(|x| x.as_str())
                    .filter(|s| !s.is_empty())
                    .unwrap_or(&item.title)
                    .to_ascii_lowercase();
                items.push((dc, sort_key, item));
            }
        }
    }
    Ok((items, total_count))
}

#[allow(clippy::too_many_arguments)]
pub async fn get_library_page(
    client: &Client,
    cfg: &ServerConfig,
    media_filter: &str,
    start_index: u32,
    limit: u32,
    genres: Option<&[String]>,
    sort_by: Option<&str>,
    unwatched_only: bool,
    server_filter: Option<&str>,
) -> Result<PaginatedMedia, String> {
    let page_limit = limit.clamp(12, 60);
    let active = cfg.active_jellyfin_servers();
    if active.is_empty() {
        return Err("Jellyfin is not signed in yet".to_string());
    }

    let target_servers: Vec<JellyfinServer> = match server_filter.map(str::trim) {
        Some(sid) if !sid.is_empty() && sid != "all" => active
            .into_iter()
            .filter(|s| s.id == sid)
            .collect(),
        _ => active,
    };

    if target_servers.is_empty() {
        return Ok(PaginatedMedia {
            items: Vec::new(),
            total_count: 0,
            has_more: false,
        });
    }

    // Fast path: single server (either only 1 configured, or filtered to 1 server)
    if target_servers.len() == 1 {
        let srv = &target_servers[0];
        let (rows, total_count) = fetch_single_server_library_page(
            client,
            srv,
            media_filter,
            start_index,
            page_limit,
            genres,
            sort_by,
            unwatched_only,
        )
        .await?;
        let items: Vec<MediaItem> = rows.into_iter().map(|(_, _, item)| item).collect();
        let loaded = start_index.saturating_add(items.len() as u32);
        let has_more = !items.is_empty() && loaded < total_count;
        return Ok(PaginatedMedia {
            items,
            total_count,
            has_more,
        });
    }

    // Multi-server unified library: check short-lived query cache first to avoid O(N^2) re-fetches on scroll
    let srv_sig: String = target_servers
        .iter()
        .map(|s| s.id.as_str())
        .collect::<Vec<_>>()
        .join(",");
    let genres_sig = genres
        .map(|g| g.join("|"))
        .unwrap_or_default();
    let cache_key = format!(
        "{srv_sig}|{media_filter}|{}|{unwatched_only}|{genres_sig}",
        sort_by.unwrap_or("recent")
    );
    let needed_end = start_index.saturating_add(page_limit);
    const MULTI_FETCH_MAX: u32 = 2000;

    {
        let cache = multi_lib_cache().lock().await;
        if let Some((ts, cached_items, total_count, any_trunc, cached_limit)) = cache.get(&cache_key) {
            let covers_request = (needed_end as usize) <= cached_items.len()
                || !*any_trunc
                || *cached_limit >= MULTI_FETCH_MAX;
            if ts.elapsed() < Duration::from_secs(60) && covers_request {
                let start = (start_index as usize).min(cached_items.len());
                let end = (start + page_limit as usize).min(cached_items.len());
                let page_items = cached_items[start..end].to_vec();
                let has_more = !page_items.is_empty()
                    && (end < cached_items.len()
                        || (*any_trunc && *cached_limit < MULTI_FETCH_MAX));
                return Ok(PaginatedMedia {
                    items: page_items,
                    total_count: *total_count,
                    has_more,
                });
            }
        }
    }

    let order: HashMap<String, usize> = target_servers
        .iter()
        .enumerate()
        .map(|(i, s)| (s.id.clone(), i))
        .collect();
    let fetch_limit = needed_end
        .saturating_add(200)
        .max(240)
        .min(MULTI_FETCH_MAX);
    let genres_owned: Option<Vec<String>> = genres.map(|g| g.to_vec());
    let mf_owned = media_filter.to_string();
    let sb_owned = sort_by.map(|s| s.to_string());

    let mut set = tokio::task::JoinSet::new();
    for srv in target_servers {
        let c = client.clone();
        let mf = mf_owned.clone();
        let g = genres_owned.clone();
        let sb = sb_owned.clone();
        set.spawn(async move {
            let sid = srv.id.clone();
            let res = fetch_single_server_library_page(
                &c,
                &srv,
                &mf,
                0,
                fetch_limit,
                g.as_deref(),
                sb.as_deref(),
                unwatched_only,
            )
            .await;
            (sid, res)
        });
    }

    let mut per_server = Vec::new();
    let mut last_err = None;
    let mut any_server_truncated = false;
    let mut sum_total_records: u32 = 0;

    while let Some(joined) = set.join_next().await {
        if let Ok((sid, res)) = joined {
            match res {
                Ok((rows, total_rec)) => {
                    if total_rec as usize > rows.len() {
                        any_server_truncated = true;
                    }
                    sum_total_records = sum_total_records.saturating_add(total_rec);
                    per_server.push((sid, rows));
                }
                Err(e) => last_err = Some(e),
            }
        }
    }

    if per_server.is_empty() {
        return Err(last_err.unwrap_or_else(|| "Failed to load library from servers".to_string()));
    }

    per_server.sort_by_key(|(sid, _)| order.get(sid).copied().unwrap_or(usize::MAX));

    let mut dedup_idx: HashMap<String, usize> = HashMap::new();
    let mut merged: Vec<(String, String, MediaItem)> = Vec::new();
    let mut duplicate_count: u32 = 0;

    for (_sid, rows) in per_server {
        for (dc, sort_key, item) in rows {
            let key = dedup_key(&item);
            if let Some(&idx) = dedup_idx.get(&key) {
                duplicate_count += 1;
                if dc > merged[idx].0 {
                    merged[idx].0 = dc;
                }
                merge_duplicate_item(&mut merged[idx].2, item);
            } else {
                dedup_idx.insert(key, merged.len());
                merged.push((dc, sort_key, item));
            }
        }
    }

    match sort_by.unwrap_or("recent") {
        "title" => merged.sort_by(|a, b| a.1.cmp(&b.1)),
        "year" => merged.sort_by(|a, b| {
            b.2.year
                .unwrap_or(0)
                .cmp(&a.2.year.unwrap_or(0))
                .then_with(|| a.1.cmp(&b.1))
        }),
        "rating" => merged.sort_by(|a, b| {
            b.2.rating
                .unwrap_or(0.0)
                .partial_cmp(&a.2.rating.unwrap_or(0.0))
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| a.1.cmp(&b.1))
        }),
        _ => merged.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1))),
    }

    let merged_items: Vec<MediaItem> = merged.into_iter().map(|(_, _, it)| it).collect();
    let merged_len = merged_items.len() as u32;
    let total_count = if any_server_truncated {
        sum_total_records.saturating_sub(duplicate_count).max(merged_len)
    } else {
        merged_len
    };

    let start = (start_index as usize).min(merged_items.len());
    let end = (start + page_limit as usize).min(merged_items.len());
    let page_items: Vec<MediaItem> = merged_items[start..end].to_vec();
    let has_more = !page_items.is_empty()
        && (end < merged_items.len() || (any_server_truncated && fetch_limit < MULTI_FETCH_MAX));

    {
        let mut cache = multi_lib_cache().lock().await;
        cache.retain(|_, (ts, _, _, _, _)| ts.elapsed() < Duration::from_secs(60));
        if cache.len() >= 16 {
            if let Some(oldest) = cache
                .iter()
                .min_by_key(|(_, (ts, _, _, _, _))| *ts)
                .map(|(k, _)| k.clone())
            {
                cache.remove(&oldest);
            }
        }
        cache.insert(
            cache_key,
            (
                Instant::now(),
                merged_items,
                total_count,
                any_server_truncated,
                fetch_limit,
            ),
        );
    }

    Ok(PaginatedMedia {
        items: page_items,
        total_count,
        has_more,
    })
}

pub async fn get_item_detail(
    client: &Client,
    cfg: &ServerConfig,
    item_id: &str,
    server_id: Option<&str>,
) -> Result<JellyfinItemDetail, String> {
    let (sid, raw_id) = parse_qualified_id(item_id, server_id);
    let srv = cfg
        .resolve_jellyfin_server(sid)
        .ok_or_else(|| "Jellyfin is not signed in".to_string())?;
    let base = normalize_base_url(&srv.url);
    let token = srv.token.trim();
    let user_id = srv.user_id.trim();
    if base.is_empty() || token.is_empty() || user_id.is_empty() {
        return Err("Jellyfin is not signed in".to_string());
    }
    let resp = client
        .get(format!("{base}/Users/{user_id}/Items/{raw_id}"))
        .header("Authorization", auth_header(Some(token)))
        .send()
        .await
        .map_err(|e| format!("Failed to load Jellyfin item details: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Item details HTTP {}", resp.status()));
    }
    let v: Value = resp
        .json()
        .await
        .map_err(|e| format!("Invalid item details payload: {e}"))?;

    let sname = srv.display_name();
    let item = parse_item(&base, token, &srv.id, &sname, &v)
        .ok_or_else(|| "Failed to parse Jellyfin item".to_string())?;

    let tagline = v
        .get("Taglines")
        .and_then(|a| a.as_array())
        .and_then(|a| a.first())
        .and_then(|x| x.as_str())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());

    let genres = v
        .get("Genres")
        .and_then(|a| a.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|x| x.as_str().map(|s| s.to_string()))
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();

    let official_rating = v
        .get("OfficialRating")
        .and_then(|x| x.as_str())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());

    let runtime_minutes = item
        .runtime_ticks
        .map(|t| ((t as f64) / 600_000_000.0).round() as u32)
        .filter(|m| *m > 0);

    let studios = v
        .get("Studios")
        .and_then(|a| a.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|s| s.get("Name").and_then(|x| x.as_str()).map(|s| s.to_string()))
                .take(3)
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();

    let trailer_url = v
        .get("RemoteTrailers")
        .and_then(|a| a.as_array())
        .and_then(|arr| {
            let mut best: Option<(i32, String)> = None;
            for t in arr {
                let Some(u) = t.get("Url").and_then(|x| x.as_str()) else {
                    continue;
                };
                if !(u.contains("youtube.com") || u.contains("youtu.be")) {
                    continue;
                }
                let tname = t.get("Name").and_then(|x| x.as_str()).unwrap_or("Official Trailer");
                let Some(score) =
                    crate::trailers::score_metadata_trailer_entry(tname, "Trailer", None, None)
                else {
                    continue;
                };
                if best.as_ref().map(|b| score > b.0).unwrap_or(true) {
                    best = Some((score, u.to_string()));
                }
            }
            best.map(|(_, u)| u)
        });

    let mut directors = Vec::new();
    let mut cast = Vec::new();
    if let Some(people) = v.get("People").and_then(|a| a.as_array()) {
        for p in people {
            let ptype = p.get("Type").and_then(|x| x.as_str()).unwrap_or("");
            let name = p.get("Name").and_then(|x| x.as_str()).unwrap_or("").to_string();
            if name.is_empty() {
                continue;
            }
            if ptype == "Director" && directors.len() < 3 {
                directors.push(name);
            } else if ptype == "Actor" && cast.len() < 18 {
                let character = p
                    .get("Role")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_string();
                let has_img = p
                    .get("PrimaryImageTag")
                    .and_then(|x| x.as_str())
                    .map(|s| !s.is_empty())
                    .unwrap_or(false);
                let photo_url = if has_img {
                    p.get("Id").and_then(|x| x.as_str()).map(|pid| {
                        format!("{base}/Items/{pid}/Images/Primary?fillWidth=185&quality=85&api_key={token}")
                    })
                } else {
                    None
                };
                cast.push(CastMember {
                    name,
                    character,
                    photo_url,
                });
            }
        }
    }

    Ok(JellyfinItemDetail {
        item,
        tagline,
        genres,
        official_rating,
        runtime_minutes,
        directors,
        studios,
        trailer_url,
        cast,
    })
}

pub async fn search_items(
    client: &Client,
    cfg: &ServerConfig,
    query: &str,
    server_filter: Option<&str>,
) -> Result<Vec<MediaItem>, String> {
    let active = cfg.active_jellyfin_servers();
    if active.is_empty() {
        return Ok(Vec::new());
    }
    let target_servers: Vec<JellyfinServer> = match server_filter.map(str::trim) {
        Some(sid) if !sid.is_empty() && sid != "all" => {
            active.into_iter().filter(|s| s.id == sid).collect()
        }
        _ => active,
    };
    if target_servers.is_empty() {
        return Ok(Vec::new());
    }

    let order: HashMap<String, usize> = target_servers
        .iter()
        .enumerate()
        .map(|(i, s)| (s.id.clone(), i))
        .collect();
    let q_owned = query.to_string();
    let mut set = tokio::task::JoinSet::new();
    for srv in target_servers {
        let c = client.clone();
        let q = q_owned.clone();
        set.spawn(async move {
            let base = normalize_base_url(&srv.url);
            let token = srv.token.trim().to_string();
            let user_id = srv.user_id.trim().to_string();
            let sid = srv.id.clone();
            let sname = srv.display_name();
            let resp = c
                .get(format!("{base}/Users/{user_id}/Items"))
                .header("Authorization", auth_header(Some(&token)))
                .query(&[
                    ("searchTerm", q.as_str()),
                    ("Recursive", "true"),
                    ("IncludeItemTypes", "Movie,Series"),
                    ("Fields", "Overview,ProviderIds"),
                    ("Limit", "40"),
                ])
                .timeout(Duration::from_secs(10))
                .send()
                .await
                .map_err(|e| format!("Jellyfin search failed: {e}"))?;
            if !resp.status().is_success() {
                return Err(format!("Jellyfin search HTTP {}", resp.status()));
            }
            let val: Value = resp
                .json()
                .await
                .map_err(|e| format!("Parse Jellyfin search failed: {e}"))?;
            let mut out = Vec::new();
            if let Some(arr) = val.get("Items").and_then(|x| x.as_array()) {
                for v in arr {
                    if let Some(item) = parse_item(&base, &token, &sid, &sname, v) {
                        out.push(item);
                    }
                }
            }
            Ok::<(String, Vec<MediaItem>), String>((sid, out))
        });
    }

    let mut per_server = Vec::new();
    let mut last_err = None;
    while let Some(joined) = set.join_next().await {
        if let Ok(res) = joined {
            match res {
                Ok(pair) => per_server.push(pair),
                Err(e) => last_err = Some(e),
            }
        }
    }
    if per_server.is_empty() {
        if let Some(e) = last_err {
            return Err(e);
        }
        return Ok(Vec::new());
    }
    per_server.sort_by_key(|(sid, _)| order.get(sid).copied().unwrap_or(usize::MAX));

    let mut dedup_idx: HashMap<String, usize> = HashMap::new();
    let mut merged: Vec<MediaItem> = Vec::new();
    for (_sid, list) in per_server {
        for item in list {
            let key = dedup_key(&item);
            if let Some(&idx) = dedup_idx.get(&key) {
                merge_duplicate_item(&mut merged[idx], item);
            } else {
                dedup_idx.insert(key, merged.len());
                merged.push(item);
            }
        }
    }
    Ok(merged)
}

pub async fn get_series_episodes(
    client: &Client,
    cfg: &ServerConfig,
    series_id: &str,
    server_id: Option<&str>,
) -> Result<Vec<MediaItem>, String> {
    let (sid, raw_series_id) = parse_qualified_id(series_id, server_id);
    let srv = cfg
        .resolve_jellyfin_server(sid)
        .ok_or_else(|| "Jellyfin is not connected".to_string())?;
    let base = normalize_base_url(&srv.url);
    let token = srv.token.trim();
    let user_id = srv.user_id.trim();
    if base.is_empty() || token.is_empty() || user_id.is_empty() {
        return Err("Jellyfin is not connected".to_string());
    }
    let resp = client
        .get(format!("{base}/Shows/{raw_series_id}/Episodes"))
        .header("Authorization", auth_header(Some(token)))
        .query(&[("userId", user_id), ("Fields", "Overview")])
        .send()
        .await
        .map_err(|e| format!("Failed to fetch episodes: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("Episodes request HTTP {}", resp.status()));
    }
    let val: Value = resp
        .json()
        .await
        .map_err(|e| format!("Parse episodes failed: {e}"))?;
    let sname = srv.display_name();
    let mut out = Vec::new();
    if let Some(arr) = val.get("Items").and_then(|x| x.as_array()) {
        for v in arr {
            if let Some(item) = parse_item(&base, token, &srv.id, &sname, v) {
                out.push(item);
            }
        }
    }
    Ok(out)
}

fn stream_matches_pref_language(
    pref_code: &str,
    raw_lang_code: &str,
    display_lang_low: &str,
    label_low: &str,
) -> bool {
    let pref = pref_code.trim().to_ascii_lowercase();
    let code = raw_lang_code.trim();
    let (codes, names): (&[&str], &[&str]) = match pref.as_str() {
        "jpn" => (&["jpn", "ja", "ja-jp"], &["japanese", "日本語"]),
        "spa" => (
            &["spa", "es", "es-419", "es-es", "es-mx"],
            &["spanish", "español", "espanol", "castellano"],
        ),
        "fra" => (
            &["fra", "fre", "fr", "fr-fr", "fr-ca"],
            &["french", "français", "francais"],
        ),
        "deu" => (&["deu", "ger", "de", "de-de"], &["german", "deutsch"]),
        "ita" => (&["ita", "it", "it-it"], &["italian", "italiano"]),
        "por" => (
            &["por", "pt", "pt-br", "pt-pt"],
            &["portuguese", "português", "portugues"],
        ),
        "kor" => (&["kor", "ko", "ko-kr"], &["korean", "한국어"]),
        "zho" => (
            &["zho", "chi", "cmn", "yue", "zh", "zh-cn", "zh-tw", "zh-hk"],
            &["chinese", "mandarin", "cantonese"],
        ),
        "hin" => (&["hin", "hi", "hi-in"], &["hindi"]),
        "rus" => (&["rus", "ru", "ru-ru"], &["russian", "русский"]),
        "ara" => (&["ara", "ar"], &["arabic"]),
        "pol" => (&["pol", "pl", "pl-pl"], &["polish", "polski"]),
        "nld" => (&["nld", "dut", "nl", "nl-nl"], &["dutch", "nederlands"]),
        "swe" => (&["swe", "sv", "sv-se"], &["swedish", "svenska"]),
        "nor" => (
            &["nor", "nob", "nno", "no", "nb", "nn"],
            &["norwegian", "norsk"],
        ),
        "dan" => (&["dan", "da", "da-dk"], &["danish", "dansk"]),
        "fin" => (&["fin", "fi", "fi-fi"], &["finnish", "suomi"]),
        "tur" => (&["tur", "tr", "tr-tr"], &["turkish", "türkçe", "turkce"]),
        "tha" => (&["tha", "th", "th-th"], &["thai"]),
        "vie" => (&["vie", "vi", "vi-vn"], &["vietnamese"]),
        _ => (
            &["eng", "en", "en-us", "en-gb", "en-au", "en-ca"],
            &["english"],
        ),
    };

    if codes.iter().any(|c| *c == code) {
        return true;
    }
    names
        .iter()
        .any(|n| display_lang_low.contains(n) || label_low.starts_with(n))
}

#[allow(clippy::too_many_arguments)]
pub async fn get_playback_info(
    client: &Client,
    cfg: &ServerConfig,
    item_id: &str,
    server_id: Option<&str>,
    max_bitrate_bps: Option<u64>,
    audio_stream_index: Option<u32>,
    burn_subtitle_index: Option<u32>,
    force_transcode: bool,
    preferred_audio_lang: &str,
    client_caps: Option<&ClientMediaCapabilities>,
) -> Result<PlaybackInfo, String> {
    let (sid, raw_item_id) = parse_qualified_id(item_id, server_id);
    let srv = cfg
        .resolve_jellyfin_server(sid)
        .ok_or_else(|| "Jellyfin is not signed in".to_string())?;
    let base = normalize_base_url(&srv.url);
    let token = srv.token.trim();
    let user_id = srv.user_id.trim();
    let sname = srv.display_name();
    if base.is_empty() || token.is_empty() || user_id.is_empty() {
        return Err("Jellyfin is not signed in".to_string());
    }

    let resp = client
        .get(format!("{base}/Users/{user_id}/Items/{raw_item_id}"))
        .header("Authorization", auth_header(Some(token)))
        .send()
        .await
        .map_err(|e| format!("Failed to fetch item metadata: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Item lookup failed (HTTP {})", resp.status()));
    }
    let item_val: Value = resp
        .json()
        .await
        .map_err(|e| format!("Invalid item payload: {e}"))?;

    // If user clicked Play on a Series, auto-resolve the next-up or first episode
    if item_val.get("Type").and_then(|x| x.as_str()) == Some("Series") {
        let next_up = client
            .get(format!("{base}/Shows/NextUp"))
            .header("Authorization", auth_header(Some(token)))
            .query(&[("UserId", user_id), ("SeriesId", raw_item_id), ("Limit", "1")])
            .send()
            .await
            .ok();
        if let Some(r) = next_up {
            if let Ok(v) = r.json::<Value>().await {
                if let Some(ep_id) = v
                    .get("Items")
                    .and_then(|a| a.as_array())
                    .and_then(|a| a.first())
                    .and_then(|e| e.get("Id"))
                    .and_then(|x| x.as_str())
                {
                    return Box::pin(get_playback_info(
                        client,
                        cfg,
                        ep_id,
                        Some(&srv.id),
                        max_bitrate_bps,
                        audio_stream_index,
                        burn_subtitle_index,
                        force_transcode,
                        preferred_audio_lang,
                        client_caps,
                    ))
                    .await;
                }
            }
        }
        let eps = get_series_episodes(client, cfg, raw_item_id, Some(&srv.id)).await?;
        if let Some(first) = eps.first() {
            return Box::pin(get_playback_info(
                client,
                cfg,
                &first.id,
                Some(&srv.id),
                max_bitrate_bps,
                audio_stream_index,
                burn_subtitle_index,
                force_transcode,
                preferred_audio_lang,
                client_caps,
            ))
            .await;
        }
        return Err("No playable episodes found for this series".to_string());
    }

    let item_id = raw_item_id;
    let parsed = parse_item(&base, token, &srv.id, &sname, &item_val)
        .ok_or_else(|| "Unable to parse item metadata".to_string())?;

    // First inspect the item's raw MediaStreams so we know all Audio & Subtitle tracks
    // BEFORE calling PlaybackInfo (lets us auto-prefer English over foreign 'Default' tracks!)
    let raw_source = item_val
        .get("MediaSources")
        .and_then(|m| m.as_array())
        .and_then(|a| a.first());

    let norm_pref = {
        let trimmed = preferred_audio_lang.trim().to_ascii_lowercase();
        if trimmed.is_empty() {
            "eng".to_string()
        } else {
            trimmed
        }
    };

    let mut audio_tracks = Vec::new();
    let mut subtitle_tracks = Vec::new();
    let mut file_default_audio_idx: Option<u32> = None;
    let mut pref_audio_idx: Option<u32> = None;
    let mut pref_orig_audio_idx: Option<u32> = None;
    let mut pref_any_audio_idx: Option<u32> = None;
    let mut english_audio_idx: Option<u32> = None;
    let mut english_orig_audio_idx: Option<u32> = None;
    let mut pref_forced_sub_idx: Option<i32> = None;
    let mut default_sub_idx: Option<i32> = None;

    if let Some(streams) = raw_source
        .and_then(|s| s.get("MediaStreams"))
        .and_then(|x| x.as_array())
    {
        for st in streams {
            let stype = st.get("Type").and_then(|x| x.as_str()).unwrap_or("");
            let idx = st.get("Index").and_then(|x| x.as_u64()).unwrap_or(0) as u32;
            let codec = st
                .get("Codec")
                .and_then(|x| x.as_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            let raw_lang_code = st
                .get("Language")
                .and_then(|x| x.as_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            let lang = first_non_empty_str(st, &["DisplayLanguage", "Language"])
                .unwrap_or("Unknown")
                .to_string();
            let display_title = first_non_empty_str(st, &["DisplayTitle", "Title"])
                .unwrap_or("")
                .to_string();
            let is_default = st.get("IsDefault").and_then(|x| x.as_bool()).unwrap_or(false);
            let is_forced = st.get("IsForced").and_then(|x| x.as_bool()).unwrap_or(false);

            if stype == "Audio" {
                let channels = st.get("Channels").and_then(|x| x.as_u64()).unwrap_or(2) as u32;
                let label = if !display_title.is_empty() {
                    display_title.clone()
                } else {
                    format!("{lang} · {} ({}ch)", codec.to_uppercase(), channels)
                };
                if is_default && file_default_audio_idx.is_none() {
                    file_default_audio_idx = Some(idx);
                }
                let label_low = label.to_ascii_lowercase();
                let lang_low = lang.to_ascii_lowercase();
                let is_clean_main =
                    !label_low.contains("commentary") && !label_low.contains("descriptive");

                if norm_pref != "original"
                    && stream_matches_pref_language(&norm_pref, &raw_lang_code, &lang_low, &label_low)
                {
                    if pref_any_audio_idx.is_none() {
                        pref_any_audio_idx = Some(idx);
                    }
                    if is_clean_main {
                        if pref_audio_idx.is_none() {
                            pref_audio_idx = Some(idx);
                        }
                        if label_low.contains("original") && pref_orig_audio_idx.is_none() {
                            pref_orig_audio_idx = Some(idx);
                        }
                    }
                }

                if stream_matches_pref_language("eng", &raw_lang_code, &lang_low, &label_low)
                    && is_clean_main
                {
                    if english_audio_idx.is_none() {
                        english_audio_idx = Some(idx);
                    }
                    if label_low.contains("original") && english_orig_audio_idx.is_none() {
                        english_orig_audio_idx = Some(idx);
                    }
                }

                audio_tracks.push(AudioTrack {
                    index: idx,
                    label,
                    language: lang,
                    codec,
                    channels,
                    is_default,
                });
            } else if stype == "Subtitle" {
                let is_text = !matches!(
                    codec.as_str(),
                    "pgssub" | "pgs" | "dvdsub" | "vobsub" | "dvbsub" | "xsub"
                );
                let label = if !display_title.is_empty() {
                    display_title
                } else if is_forced {
                    format!("{lang} (Forced)")
                } else {
                    lang.clone()
                };
                let label_low = label.to_ascii_lowercase();
                let lang_low = lang.to_ascii_lowercase();
                if is_forced && is_text {
                    if default_sub_idx.is_none() {
                        default_sub_idx = Some(idx as i32);
                    }
                    if norm_pref != "original"
                        && pref_forced_sub_idx.is_none()
                        && stream_matches_pref_language(&norm_pref, &raw_lang_code, &lang_low, &label_low)
                    {
                        pref_forced_sub_idx = Some(idx as i32);
                    }
                }
                subtitle_tracks.push(SubtitleTrack {
                    index: idx,
                    label,
                    language: lang,
                    codec,
                    is_default,
                    is_forced,
                    is_text,
                });
            }
        }
    }

    // Resolve which audio stream to play:
    // 1. Explicit user track selection (`audio_stream_index`)
    // 2. User's configured Default Audio Language in Settings (defaults to English `"eng"`; `"original"` skips to file default)
    // 3. Fallback to English Original / English -> File Default -> First Audio Stream.
    let selected_audio_index = if norm_pref == "original" {
        audio_stream_index
            .or(file_default_audio_idx)
            .or_else(|| audio_tracks.first().map(|a| a.index))
    } else {
        audio_stream_index
            .or(pref_orig_audio_idx)
            .or(pref_audio_idx)
            .or(pref_any_audio_idx)
            .or(file_default_audio_idx)
            .or(english_orig_audio_idx)
            .or(english_audio_idx)
            .or_else(|| audio_tracks.first().map(|a| a.index))
    };
    let selected_subtitle_index = burn_subtitle_index
        .map(|i| i as i32)
        .or(pref_forced_sub_idx)
        .or(default_sub_idx);

    // If the file has multiple audio tracks and we picked a non-first/non-default track,
    // we MUST use HLS/remux so FFmpeg selects that exact AudioStreamIndex (HTML5 <video> static=true ignores track index!).
    let first_audio_idx = audio_tracks.first().map(|a| a.index);
    let matches_default = file_default_audio_idx.map_or(true, |d| selected_audio_index == Some(d));
    let requires_audio_remux = audio_tracks.len() > 1
        && selected_audio_index.is_some()
        && (!matches_default || selected_audio_index != first_audio_idx);

    let max_bitrate = max_bitrate_bps
        .unwrap_or_else(|| (cfg.max_bitrate_mbps.max(4) as u64) * 1_000_000)
        .max(500_000);

    // Call Jellyfin's official PlaybackInfo endpoint with query params + DeviceProfile.
    // Note: `requires_audio_remux` disables DirectPlay (static file) so FFmpeg can select the
    // requested audio track, but KEEPS DirectStream enabled so Jellyfin can copy/remux the video
    // stream without full video re-encoding whenever the video codec is compatible.
    let allow_direct_play = !(force_transcode || burn_subtitle_index.is_some() || requires_audio_remux);
    let allow_direct_stream = !(force_transcode || burn_subtitle_index.is_some());

    let default_caps = ClientMediaCapabilities {
        hevc: false,
        hevc_10bit: false,
        av1: true,
        vp9: true,
        mkv: true,
        ac3: false,
        eac3: false,
    };
    let caps = client_caps.unwrap_or(&default_caps);

    let mut dp_video_codecs = vec!["h264"];
    if caps.hevc {
        dp_video_codecs.push("hevc");
    }
    if caps.av1 {
        dp_video_codecs.push("av1");
    }
    if caps.vp9 {
        dp_video_codecs.push("vp9");
    }
    let dp_video_str = dp_video_codecs.join(",");

    let mut dp_audio_codecs = vec!["aac", "mp3", "opus", "flac"];
    if caps.ac3 {
        dp_audio_codecs.push("ac3");
    }
    if caps.eac3 {
        dp_audio_codecs.push("eac3");
    }
    let dp_audio_str = dp_audio_codecs.join(",");

    // For fMP4 HLS Direct Stream (video stream copy without re-encoding), allow HEVC/AV1/H264 when supported.
    let mut hls_mp4_video_codecs = Vec::new();
    if caps.hevc {
        hls_mp4_video_codecs.push("hevc");
    }
    if caps.av1 {
        hls_mp4_video_codecs.push("av1");
    }
    hls_mp4_video_codecs.push("h264");
    let hls_mp4_video_str = hls_mp4_video_codecs.join(",");

    let direct_play_profiles = if !allow_direct_play {
        serde_json::json!([])
    } else {
        let mut profiles = vec![serde_json::json!({
            "Container": "mp4,m4v",
            "Type": "Video",
            "VideoCodec": dp_video_str,
            "AudioCodec": dp_audio_str
        })];
        if caps.mkv {
            profiles.push(serde_json::json!({
                "Container": "mkv",
                "Type": "Video",
                "VideoCodec": dp_video_str,
                "AudioCodec": dp_audio_str
            }));
        }
        profiles.push(serde_json::json!({
            "Container": "webm",
            "Type": "Video",
            "VideoCodec": "vp8,vp9,av1",
            "AudioCodec": "opus,vorbis"
        }));
        serde_json::Value::Array(profiles)
    };

    let mut codec_profiles = vec![serde_json::json!({
        "Type": "Video",
        "Codec": "h264",
        "Conditions": [
            {
                "Condition": "NotEquals",
                "Property": "IsAnamorphic",
                "Value": "true",
                "IsRequired": false
            },
            {
                "Condition": "EqualsAny",
                "Property": "VideoProfile",
                "Value": "high|main|baseline|constrained baseline",
                "IsRequired": false
            },
            {
                "Condition": "LessThanEqual",
                "Property": "VideoLevel",
                "Value": "51",
                "IsRequired": false
            },
            {
                "Condition": "LessThanEqual",
                "Property": "VideoBitDepth",
                "Value": "8",
                "IsRequired": false
            }
        ]
    })];
    if caps.hevc {
        let hevc_profiles = if caps.hevc_10bit {
            "main|main 10"
        } else {
            "main"
        };
        let hevc_depth = if caps.hevc_10bit { "10" } else { "8" };
        codec_profiles.push(serde_json::json!({
            "Type": "Video",
            "Codec": "hevc",
            "Conditions": [
                {
                    "Condition": "NotEquals",
                    "Property": "IsAnamorphic",
                    "Value": "true",
                    "IsRequired": false
                },
                {
                    "Condition": "EqualsAny",
                    "Property": "VideoProfile",
                    "Value": hevc_profiles,
                    "IsRequired": false
                },
                {
                    "Condition": "LessThanEqual",
                    "Property": "VideoLevel",
                    "Value": "153",
                    "IsRequired": false
                },
                {
                    "Condition": "LessThanEqual",
                    "Property": "VideoBitDepth",
                    "Value": hevc_depth,
                    "IsRequired": false
                }
            ]
        }));
    }

    let profile_body = serde_json::json!({
        "UserId": user_id,
        "MaxStreamingBitrate": max_bitrate,
        "AutoOpenLiveStream": true,
        "AudioStreamIndex": selected_audio_index,
        "SubtitleStreamIndex": burn_subtitle_index,
        "EnableDirectPlay": allow_direct_play,
        "EnableDirectStream": allow_direct_stream,
        "DeviceProfile": {
            "Name": "FinSeerr Desktop WebView2",
            "MaxStreamingBitrate": max_bitrate,
            "MaxStaticBitrate": max_bitrate,
            "DirectPlayProfiles": direct_play_profiles,
            "TranscodingProfiles": [
                {
                    "Container": "mp4",
                    "Type": "Video",
                    "AudioCodec": "aac,mp3",
                    "VideoCodec": hls_mp4_video_str,
                    "Context": "Streaming",
                    "Protocol": "hls",
                    "MaxAudioChannels": "2",
                    "MinSegments": 2,
                    "BreakOnNonKeyFrames": true
                },
                {
                    "Container": "ts",
                    "Type": "Video",
                    "AudioCodec": "aac,mp3",
                    "VideoCodec": "h264",
                    "Context": "Streaming",
                    "Protocol": "hls",
                    "MaxAudioChannels": "2",
                    "MinSegments": 2,
                    "BreakOnNonKeyFrames": true
                }
            ],
            "CodecProfiles": codec_profiles,
            "SubtitleProfiles": [
                { "Format": "vtt", "Method": "External" },
                { "Format": "srt", "Method": "External" },
                { "Format": "subrip", "Method": "External" },
                { "Format": "ass", "Method": "External" },
                { "Format": "ssa", "Method": "External" },
                { "Format": "pgssub", "Method": "Encode" },
                { "Format": "pgs", "Method": "Encode" },
                { "Format": "dvdsub", "Method": "Encode" },
                { "Format": "vobsub", "Method": "Encode" },
                { "Format": "dvbsub", "Method": "Encode" },
                { "Format": "xsub", "Method": "Encode" }
            ]
        }
    });

    let mut pb_query: Vec<(&str, String)> = vec![
        ("UserId", user_id.to_string()),
        ("MaxStreamingBitrate", max_bitrate.to_string()),
        ("AutoOpenLiveStream", "true".to_string()),
    ];
    if let Some(aidx) = selected_audio_index {
        pb_query.push(("AudioStreamIndex", aidx.to_string()));
    }
    if let Some(sidx) = burn_subtitle_index {
        pb_query.push(("SubtitleStreamIndex", sidx.to_string()));
    }

    // Extract Jellyfin Chapters (scene change markers) BEFORE parallel fetches so we know whether MediaSegments is needed
    let raw_runtime_secs = raw_source
        .and_then(|s| s.get("RunTimeTicks"))
        .and_then(|x| x.as_u64())
        .or(parsed.runtime_ticks)
        .unwrap_or(0) as f64
        / 10_000_000.0;
    let mut chapters = Vec::new();
    if let Some(ch_arr) = item_val.get("Chapters").and_then(|a| a.as_array()) {
        for (idx, ch) in ch_arr.iter().enumerate() {
            let ticks = ch
                .get("StartPositionTicks")
                .and_then(|x| x.as_u64())
                .unwrap_or(0);
            let start_seconds = (ticks as f64) / 10_000_000.0;
            let name = ch
                .get("Name")
                .and_then(|x| x.as_str())
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string())
                .unwrap_or_else(|| format!("Scene {}", idx + 1));
            chapters.push(ChapterMarker {
                index: idx as u32,
                name,
                start_seconds,
            });
        }
    }
    chapters.sort_by(|a, b| {
        a.start_seconds
            .partial_cmp(&b.start_seconds)
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    let mut intro_start_seconds: Option<f64> = None;
    let mut intro_end_seconds: Option<f64> = None;
    let mut credits_start_seconds: Option<f64> = None;

    for (i, ch) in chapters.iter().enumerate() {
        let low = ch.name.trim().to_ascii_lowercase();
        let next_start = chapters
            .get(i + 1)
            .map(|c| c.start_seconds)
            .unwrap_or(raw_runtime_secs);
        let is_intro = low == "intro"
            || low == "opening"
            || low == "op"
            || low.contains("opening credits")
            || low.contains("opening theme")
            || low.contains("title sequence")
            || low.starts_with("intro ");
        if is_intro
            && intro_start_seconds.is_none()
            && next_start > ch.start_seconds + 8.0
            && (next_start - ch.start_seconds) <= 210.0
        {
            intro_start_seconds = Some(ch.start_seconds);
            intro_end_seconds = Some(next_start);
        }
        let is_credits = low == "credits"
            || low == "outro"
            || low == "ed"
            || low.contains("end credits")
            || low.contains("closing credits")
            || low.contains("ending theme");
        if is_credits && ch.start_seconds > raw_runtime_secs * 0.65 && credits_start_seconds.is_none()
        {
            credits_start_seconds = Some(ch.start_seconds);
        }
    }

    let need_segments = intro_start_seconds.is_none() || credits_start_seconds.is_none();
    let auth_tok = auth_header(Some(token));

    // Fire PlaybackInfo, optional MediaSegments (3s cap), and Adjacent Next Episode concurrently!
    let pb_fut = async {
        let resp = client
            .post(format!("{base}/Items/{item_id}/PlaybackInfo"))
            .header("Authorization", &auth_tok)
            .query(&pb_query)
            .json(&profile_body)
            .send()
            .await
            .ok();
        match resp {
            Some(r) if r.status().is_success() => r.json::<Value>().await.ok(),
            _ => None,
        }
    };

    let seg_fut = async {
        if !need_segments {
            return None;
        }
        let resp = client
            .get(format!("{base}/MediaSegments/{}", parsed.id))
            .header("Authorization", &auth_tok)
            .timeout(Duration::from_secs(3))
            .send()
            .await
            .ok()?;
        if !resp.status().is_success() {
            return None;
        }
        resp.json::<Value>().await.ok()
    };

    let next_ep_fut = async {
        if parsed.media_type != "episode" {
            return None;
        }
        let sid = parsed.series_id.as_deref()?;
        let resp = client
            .get(format!("{base}/Shows/{sid}/Episodes"))
            .header("Authorization", &auth_tok)
            .query(&[
                ("UserId", user_id),
                ("AdjacentTo", parsed.id.as_str()),
                ("Limit", "4"),
                ("EnableImages", "true"),
            ])
            .timeout(Duration::from_secs(5))
            .send()
            .await
            .ok()?;
        if !resp.status().is_success() {
            return None;
        }
        let val = resp.json::<Value>().await.ok()?;
        let arr = val.get("Items").and_then(|a| a.as_array())?;
        let eps: Vec<MediaItem> = arr
            .iter()
            .filter_map(|v| parse_item(&base, token, &srv.id, &sname, v))
            .collect();
        let pos = eps.iter().position(|e| e.id == parsed.id)?;
        let nxt = eps.get(pos + 1)?;
        Some(NextEpisodeInfo {
            id: nxt.id.clone(),
            server_id: srv.id.clone(),
            title: nxt.title.clone(),
            season_number: nxt.season_number,
            episode_number: nxt.episode_number,
            poster_url: nxt.poster_url.clone(),
        })
    };

    let (pb_val, seg_val, next_episode) = tokio::join!(pb_fut, seg_fut, next_ep_fut);

    if let Some(sv) = seg_val {
        if let Some(arr) = sv.get("Items").and_then(|a| a.as_array()) {
            for seg in arr {
                let stype = seg.get("Type").and_then(|x| x.as_str()).unwrap_or("");
                let st = seg.get("StartTicks").and_then(|x| x.as_u64()).unwrap_or(0) as f64
                    / 10_000_000.0;
                let en = seg.get("EndTicks").and_then(|x| x.as_u64()).unwrap_or(0) as f64
                    / 10_000_000.0;
                if stype.eq_ignore_ascii_case("Intro") && en > st + 5.0 {
                    intro_start_seconds = Some(st);
                    intro_end_seconds = Some(en);
                } else if stype.eq_ignore_ascii_case("Outro") && st > 30.0 {
                    credits_start_seconds = Some(st);
                }
            }
        }
    }

    let play_session_id = pb_val
        .as_ref()
        .and_then(|v| v.get("PlaySessionId"))
        .and_then(|x| x.as_str())
        .map(|s| s.to_string())
        .unwrap_or_else(|| {
            let ms = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(1);
            format!("fs{ms}")
        });

    let first_source = pb_val
        .as_ref()
        .and_then(|v| v.get("MediaSources"))
        .and_then(|m| m.as_array())
        .and_then(|a| a.first())
        .or(raw_source);

    let media_source_id = first_source
        .and_then(|s| s.get("Id"))
        .and_then(|x| x.as_str())
        .unwrap_or(item_id)
        .to_string();

    let supports_direct_play = !force_transcode
        && !requires_audio_remux
        && burn_subtitle_index.is_none()
        && first_source
            .and_then(|s| s.get("SupportsDirectPlay"))
            .and_then(|x| x.as_bool())
            .unwrap_or(false);

    let server_transcode_path = first_source
        .and_then(|s| s.get("TranscodingUrl"))
        .and_then(|x| x.as_str())
        .filter(|s| !s.is_empty());

    let direct_url: String = {
        let mut u = build_url_with_segments(&base, &["Videos", item_id, "stream"])?;
        u.query_pairs_mut()
            .append_pair("static", "true")
            .append_pair("MediaSourceId", &media_source_id)
            .append_pair("api_key", token);
        u.into()
    };

    let fallback_hls: String = {
        let mut u = build_url_with_segments(&base, &["Videos", item_id, "master.m3u8"])?;
        {
            let mut qp = u.query_pairs_mut();
            qp.append_pair("MediaSourceId", &media_source_id)
                .append_pair("DeviceId", DEVICE_ID)
                .append_pair("PlaySessionId", &play_session_id)
                .append_pair("api_key", token)
                .append_pair("VideoCodec", "h264")
                .append_pair("AudioCodec", "aac,mp3")
                .append_pair("MaxStreamingBitrate", &max_bitrate.to_string())
                .append_pair("TranscodingMaxAudioChannels", "2")
                .append_pair("SegmentContainer", "mp4")
                .append_pair("MinSegments", "2")
                .append_pair("BreakOnNonKeyFrames", "true");
            if let Some(aidx) = selected_audio_index {
                qp.append_pair("AudioStreamIndex", &aidx.to_string());
            }
            if let Some(sidx) = burn_subtitle_index {
                qp.append_pair("SubtitleStreamIndex", &sidx.to_string())
                    .append_pair("SubtitleMethod", "Encode");
            }
        }
        u.into()
    };

    let mut hls_url = if let Some(rel) = server_transcode_path {
        if rel.starts_with("http://") || rel.starts_with("https://") {
            rel.to_string()
        } else if rel.starts_with('/') {
            format!("{base}{rel}")
        } else {
            format!("{base}/{rel}")
        }
    } else {
        fallback_hls
    };

    // Guarantee that hls_url explicitly sets AudioStreamIndex and (when burning in) SubtitleStreamIndex + SubtitleMethod=Encode
    if selected_audio_index.is_some() || burn_subtitle_index.is_some() {
        if let Ok(mut parsed_url) = reqwest::Url::parse(&hls_url) {
            let pairs: Vec<(String, String)> = parsed_url
                .query_pairs()
                .filter(|(k, _)| {
                    if selected_audio_index.is_some() && k.eq_ignore_ascii_case("AudioStreamIndex") {
                        return false;
                    }
                    if burn_subtitle_index.is_some()
                        && (k.eq_ignore_ascii_case("SubtitleStreamIndex")
                            || k.eq_ignore_ascii_case("SubtitleMethod"))
                    {
                        return false;
                    }
                    true
                })
                .map(|(k, v)| (k.into_owned(), v.into_owned()))
                .collect();
            {
                let mut qp = parsed_url.query_pairs_mut();
                qp.clear();
                for (k, v) in pairs {
                    qp.append_pair(&k, &v);
                }
                if let Some(aidx) = selected_audio_index {
                    qp.append_pair("AudioStreamIndex", &aidx.to_string());
                }
                if let Some(sidx) = burn_subtitle_index {
                    qp.append_pair("SubtitleStreamIndex", &sidx.to_string());
                    qp.append_pair("SubtitleMethod", "Encode");
                }
            }
            hls_url = parsed_url.into();
        }
    }

    let source_bitrate_bps = first_source
        .and_then(|s| s.get("Bitrate"))
        .and_then(|x| x.as_u64());
    let video_codec = first_source
        .and_then(|s| s.get("MediaStreams"))
        .and_then(|a| a.as_array())
        .and_then(|arr| {
            arr.iter()
                .find(|st| st.get("Type").and_then(|x| x.as_str()) == Some("Video"))
                .and_then(|st| st.get("Codec").and_then(|x| x.as_str()))
                .map(|c| c.to_ascii_uppercase())
        });

    let mut transcode_reasons: Vec<String> = Vec::new();
    let mut is_video_copy = false;
    if let Ok(parsed_url) = reqwest::Url::parse(&hls_url) {
        for (k, v) in parsed_url.query_pairs() {
            if k.eq_ignore_ascii_case("TranscodeReasons") {
                for r in v.split(',') {
                    let rt = r.trim();
                    if !rt.is_empty() {
                        transcode_reasons.push(rt.to_string());
                    }
                }
            } else if k.eq_ignore_ascii_case("VideoCodec") && v.eq_ignore_ascii_case("copy") {
                is_video_copy = true;
            }
        }
    }
    let supports_direct_stream = first_source
        .and_then(|s| s.get("SupportsDirectStream"))
        .and_then(|x| x.as_bool())
        .unwrap_or(false);
    let video_reencode_reason = transcode_reasons.iter().any(|r| {
        let low = r.to_ascii_lowercase();
        low.contains("video")
            || low.contains("bitrate")
            || low.contains("subtitle")
            || low.contains("anamorphic")
            || low.contains("interlaced")
            || low.contains("range")
    });

    let (stream_url, is_hls, play_method, play_mode_label) = if supports_direct_play {
        (
            direct_url.clone(),
            false,
            "DirectPlay".to_string(),
            match &video_codec {
                Some(vc) => format!("Direct Play · {vc}"),
                None => "Direct Play".to_string(),
            },
        )
    } else if is_video_copy || (supports_direct_stream && !video_reencode_reason && !force_transcode && burn_subtitle_index.is_none()) {
        (
            hls_url.clone(),
            true,
            "DirectStream".to_string(),
            match &video_codec {
                Some(vc) => format!("Direct Stream · {vc} Remux"),
                None => "Direct Stream · Remux".to_string(),
            },
        )
    } else {
        let mbps = (max_bitrate as f64) / 1_000_000.0;
        let reason_short = transcode_reasons
            .first()
            .map(|r| r.replace("NotSupported", ""))
            .unwrap_or_default();
        let lbl = if reason_short.is_empty() {
            format!("Transcode · {mbps:.0} Mbps")
        } else {
            format!("Transcode · {mbps:.0} Mbps ({reason_short})")
        };
        (hls_url.clone(), true, "Transcode".to_string(), lbl)
    };

    let runtime_seconds = first_source
        .and_then(|s| s.get("RunTimeTicks"))
        .and_then(|x| x.as_u64())
        .or(parsed.runtime_ticks)
        .unwrap_or(0) as f64
        / 10_000_000.0;
    let resume_seconds = parsed.playback_position_ticks as f64 / 10_000_000.0;

    Ok(PlaybackInfo {
        item_id: parsed.id,
        server_id: srv.id.clone(),
        server_name: sname,
        title: parsed.title,
        subtitle: parsed.subtitle,
        media_type: parsed.media_type,
        year: parsed.year,
        tmdb_id: parsed.tmdb_id,
        stream_url,
        is_hls,
        direct_url,
        hls_url,
        play_mode_label,
        play_method,
        transcode_reasons,
        video_codec,
        source_bitrate_bps,
        max_bitrate_bps: max_bitrate,
        play_session_id,
        poster_url: parsed.poster_url,
        backdrop_url: parsed.backdrop_url,
        runtime_seconds,
        resume_seconds,
        media_source_id,
        audio_tracks,
        subtitle_tracks,
        chapters,
        selected_audio_index,
        selected_subtitle_index,
        intro_start_seconds,
        intro_end_seconds,
        credits_start_seconds,
        next_episode,
    })
}

pub async fn fetch_subtitle_vtt(
    client: &Client,
    cfg: &ServerConfig,
    item_id: &str,
    media_source_id: &str,
    subtitle_index: u32,
    server_id: Option<&str>,
) -> Result<String, String> {
    let (sid, raw_item_id) = parse_qualified_id(item_id, server_id);
    let srv = cfg
        .resolve_jellyfin_server(sid)
        .ok_or_else(|| "Jellyfin is not signed in".to_string())?;
    let base = normalize_base_url(&srv.url);
    let token = srv.token.trim();
    if base.is_empty() || token.is_empty() {
        return Err("Jellyfin is not signed in".to_string());
    }
    let sub_idx_str = subtitle_index.to_string();
    let mut url = build_url_with_segments(
        &base,
        &["Videos", raw_item_id, media_source_id, "Subtitles", &sub_idx_str, "0", "Stream.vtt"],
    )?;
    url.query_pairs_mut().append_pair("api_key", token);
    let resp = client
        .get(url)
        .header("Authorization", auth_header(Some(token)))
        .send()
        .await
        .map_err(|e| format!("Failed to fetch subtitles: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Subtitle stream HTTP {}", resp.status()));
    }
    resp.text()
        .await
        .map_err(|e| format!("Failed to read WebVTT text: {e}"))
}

pub async fn stop_active_encoding(
    client: &Client,
    cfg: &ServerConfig,
    play_session_id: &str,
    server_id: Option<&str>,
) -> Result<(), String> {
    let Some(srv) = cfg.resolve_jellyfin_server(server_id) else {
        return Ok(());
    };
    let base = normalize_base_url(&srv.url);
    let token = srv.token.trim();
    if base.is_empty() || token.is_empty() || play_session_id.trim().is_empty() {
        return Ok(());
    }
    let _ = client
        .delete(format!("{base}/Videos/ActiveEncodings"))
        .header("Authorization", auth_header(Some(token)))
        .query(&[
            ("DeviceId", DEVICE_ID),
            ("PlaySessionId", play_session_id.trim()),
        ])
        .send()
        .await;
    Ok(())
}

fn extract_youtube_id(url: &str) -> Option<String> {
    if let Some(pos) = url.find("v=") {
        let rest = &url[pos + 2..];
        let key: String = rest
            .chars()
            .take_while(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
            .collect();
        if key.len() == 11 {
            return Some(key);
        }
    }
    for prefix in ["youtu.be/", "embed/"] {
        if let Some(pos) = url.find(prefix) {
            let rest = &url[pos + prefix.len()..];
            let key: String = rest
                .chars()
                .take_while(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
                .collect();
            if key.len() == 11 {
                return Some(key);
            }
        }
    }
    None
}

pub async fn get_library_era_trailers(
    client: &Client,
    cfg: &ServerConfig,
    target_year: u32,
    exclude_item_id: Option<&str>,
) -> Result<Vec<crate::seerr::CinemaTrailerItem>, String> {
    let active = cfg.active_jellyfin_servers();
    if active.is_empty() {
        return Ok(Vec::new());
    }
    let years = format!(
        "{},{},{}",
        target_year.saturating_sub(1).max(1900),
        target_year,
        target_year.saturating_add(1)
    );
    let exclude_raw = exclude_item_id.map(|id| parse_qualified_id(id, None).1.to_string());

    let mut set = tokio::task::JoinSet::new();
    for srv in active {
        let c = client.clone();
        let yrs = years.clone();
        let excl = exclude_raw.clone();
        set.spawn(async move {
            let base = normalize_base_url(&srv.url);
            let token = srv.token.trim().to_string();
            let user_id = srv.user_id.trim().to_string();
            let sid = srv.id.clone();
            let sname = srv.display_name();
            let Ok(resp) = c
                .get(format!("{base}/Users/{user_id}/Items"))
                .header("Authorization", auth_header(Some(&token)))
                .query(&[
                    ("Recursive", "true"),
                    ("IncludeItemTypes", "Movie"),
                    ("Years", yrs.as_str()),
                    ("Fields", "RemoteTrailers,Overview,ProviderIds"),
                    ("Limit", "40"),
                ])
                .timeout(Duration::from_secs(10))
                .send()
                .await
            else {
                return Vec::new();
            };
            if !resp.status().is_success() {
                return Vec::new();
            }
            let val: Value = resp.json().await.unwrap_or(Value::Null);
            let mut out = Vec::new();
            if let Some(arr) = val.get("Items").and_then(|a| a.as_array()) {
                for v in arr {
                    let id = v.get("Id").and_then(|x| x.as_str()).unwrap_or("");
                    if id.is_empty() || excl.as_deref() == Some(id) {
                        continue;
                    }
                    let parsed = parse_item(&base, &token, &sid, &sname, v);
                    let title = parsed
                        .as_ref()
                        .map(|p| p.title.clone())
                        .unwrap_or_else(|| "Feature Preview".to_string());
                    let yr = parsed
                        .as_ref()
                        .and_then(|p| p.year.map(|y| y.to_string()))
                        .unwrap_or_else(|| target_year.to_string());
                    if let Some(rt_arr) = v.get("RemoteTrailers").and_then(|a| a.as_array()) {
                        let mut ranked: Vec<(i32, String, String)> = Vec::new();
                        for t in rt_arr {
                            if let Some(u) = t.get("Url").and_then(|x| x.as_str()) {
                                if let Some(key) = extract_youtube_id(u) {
                                    let tname = t
                                        .get("Name")
                                        .and_then(|x| x.as_str())
                                        .unwrap_or("Official Trailer")
                                        .to_string();
                                    let Some(score) = crate::trailers::score_metadata_trailer_entry(
                                        &tname,
                                        "Trailer",
                                        None,
                                        None,
                                    ) else {
                                        continue;
                                    };
                                    ranked.push((score, tname, key));
                                }
                            }
                        }
                        ranked.sort_by(|a, b| b.0.cmp(&a.0));
                        let mut iter = ranked.into_iter();
                        if let Some((_, tname, key)) = iter.next() {
                            let fallback_keys: Vec<String> =
                                iter.take(3).map(|(_, _, k)| k).collect();
                            out.push(crate::seerr::CinemaTrailerItem {
                                title: title.clone(),
                                year: yr.clone(),
                                trailer_name: tname,
                                youtube_key: key.clone(),
                                youtube_url: format!("https://www.youtube.com/watch?v={key}"),
                                fallback_keys,
                                tmdb_id: parsed.as_ref().and_then(|p| p.tmdb_id),
                                jellyfin_media_id: Some(format!("{sid}::{id}")),
                                media_status: 5,
                                rating: parsed.as_ref().and_then(|p| p.rating),
                                overview: parsed
                                    .as_ref()
                                    .map(|p| p.overview.clone())
                                    .unwrap_or_default(),
                                poster_url: parsed.as_ref().and_then(|p| p.poster_url.clone()),
                            });
                        }
                    }
                }
            }
            out
        });
    }

    let mut out = Vec::new();
    while let Some(joined) = set.join_next().await {
        if let Ok(list) = joined {
            out.extend(list);
        }
    }
    Ok(out)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryFinderCandidate {
    pub id: String,
    pub tmdb_id: Option<u64>,
    pub title: String,
    pub year: Option<u32>,
    pub rating: Option<f64>,
    pub overview: String,
    pub poster_url: Option<String>,
    pub backdrop_url: Option<String>,
    pub genres: Vec<String>,
}

pub async fn get_library_finder_candidates(
    client: &Client,
    cfg: &ServerConfig,
) -> (Vec<LibraryFinderCandidate>, HashMap<String, String>) {
    let active = cfg.active_jellyfin_servers();
    let mut out = Vec::new();
    let mut tmdb_map = HashMap::new();
    if active.is_empty() {
        return (out, tmdb_map);
    }

    let mut set = tokio::task::JoinSet::new();
    for srv in active {
        let c = client.clone();
        set.spawn(async move {
            let base = normalize_base_url(&srv.url);
            let token = srv.token.trim().to_string();
            let user_id = srv.user_id.trim().to_string();
            let sid = srv.id.clone();
            let sname = srv.display_name();
            let mut local_out = Vec::new();
            let mut local_map = HashMap::new();

            let resp = c
                .get(format!("{base}/Users/{user_id}/Items"))
                .header("Authorization", auth_header(Some(&token)))
                .query(&[
                    ("Recursive", "true"),
                    ("IncludeItemTypes", "Movie"),
                    ("Fields", "Genres,Overview,ProviderIds"),
                    ("SortBy", "Random"),
                    ("Limit", "500"),
                ])
                .timeout(Duration::from_secs(10))
                .send()
                .await;

            if let Ok(r) = resp {
                if r.status().is_success() {
                    if let Ok(val) = r.json::<Value>().await {
                        if let Some(arr) = val.get("Items").and_then(|a| a.as_array()) {
                            for v in arr {
                                if let Some(parsed) = parse_item(&base, &token, &sid, &sname, v) {
                                    let qid = format!("{sid}::{}", parsed.id);
                                    if let Some(tid) = parsed.tmdb_id {
                                        local_map.insert(format!("movie:{tid}"), qid.clone());
                                    }
                                    let genres = v
                                        .get("Genres")
                                        .and_then(|g| g.as_array())
                                        .map(|ga| {
                                            ga.iter()
                                                .filter_map(|x| x.as_str().map(|s| s.to_string()))
                                                .collect::<Vec<_>>()
                                        })
                                        .unwrap_or_default();
                                    local_out.push(LibraryFinderCandidate {
                                        id: qid,
                                        tmdb_id: parsed.tmdb_id,
                                        title: parsed.title,
                                        year: parsed.year,
                                        rating: parsed.rating,
                                        overview: parsed.overview,
                                        poster_url: parsed.poster_url,
                                        backdrop_url: parsed.backdrop_url,
                                        genres,
                                    });
                                }
                            }
                        }
                    }
                }
            }
            (local_out, local_map)
        });
    }

    let mut seen = std::collections::HashSet::new();
    while let Some(joined) = set.join_next().await {
        if let Ok((local_out, local_map)) = joined {
            for (k, v) in local_map {
                tmdb_map.entry(k).or_insert(v);
            }
            for cand in local_out {
                let sig = if let Some(tid) = cand.tmdb_id {
                    format!("tmdb:{tid}")
                } else {
                    format!(
                        "title:{}:{}",
                        cand.title.trim().to_ascii_lowercase(),
                        cand.year.unwrap_or(0)
                    )
                };
                if seen.insert(sig) {
                    out.push(cand);
                }
            }
        }
    }
    let full_tmdb_map = get_cached_tmdb_map(client, cfg).await;
    for (k, v) in full_tmdb_map {
        tmdb_map.entry(k).or_insert(v);
    }
    (out, tmdb_map)
}

#[allow(clippy::too_many_arguments)]
pub async fn report_progress(
    client: &Client,
    cfg: &ServerConfig,
    item_id: &str,
    media_source_id: &str,
    play_session_id: Option<&str>,
    is_hls: bool,
    position_seconds: f64,
    is_paused: bool,
    event: &str,
    server_id: Option<&str>,
) -> Result<(), String> {
    let (sid, raw_item_id) = parse_qualified_id(item_id, server_id);
    let Some(srv) = cfg.resolve_jellyfin_server(sid) else {
        return Ok(());
    };
    let base = normalize_base_url(&srv.url);
    let token = srv.token.trim();
    if base.is_empty() || token.is_empty() {
        return Ok(());
    }
    let endpoint = match event {
        "start" => format!("{base}/Sessions/Playing"),
        "stop" => format!("{base}/Sessions/Playing/Stopped"),
        _ => format!("{base}/Sessions/Playing/Progress"),
    };
    let ticks = (position_seconds.max(0.0) * 10_000_000.0) as u64;
    let play_method = if is_hls { "Transcode" } else { "DirectPlay" };
    let mut body = serde_json::json!({
        "ItemId": raw_item_id,
        "MediaSourceId": media_source_id,
        "PositionTicks": ticks,
        "IsPaused": is_paused,
        "PlayMethod": play_method,
    });
    if let Some(sid) = play_session_id.map(str::trim).filter(|s| !s.is_empty()) {
        body["PlaySessionId"] = serde_json::Value::String(sid.to_string());
    }

    let _ = client
        .post(&endpoint)
        .header("Authorization", auth_header(Some(token)))
        .json(&body)
        .send()
        .await;
    Ok(())
}

// ============================================================================
// Multi-Server Source Quality Specs, BoxSet Collections & Remote Subtitles
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceSpecQuery {
    pub server_id: String,
    pub item_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaSourceSpec {
    pub server_id: String,
    pub item_id: String,
    pub summary: String,
    pub resolution: String,
    pub hdr: String,
    pub bitrate_mbps: Option<f64>,
    pub audio: String,
}

pub async fn get_source_specs(
    client: &Client,
    cfg: &ServerConfig,
    queries: Vec<SourceSpecQuery>,
) -> Vec<MediaSourceSpec> {
    let mut set = tokio::task::JoinSet::new();
    for q in queries {
        let Some(srv) = cfg.resolve_jellyfin_server(Some(&q.server_id)) else {
            continue;
        };
        let c = client.clone();
        set.spawn(async move {
            let base = normalize_base_url(&srv.url);
            let token = srv.token.trim().to_string();
            let user_id = srv.user_id.trim().to_string();
            if base.is_empty() || token.is_empty() || user_id.is_empty() {
                return None;
            }
            let resp = c
                .get(format!("{base}/Users/{user_id}/Items/{}", q.item_id))
                .header("Authorization", auth_header(Some(&token)))
                .timeout(Duration::from_secs(6))
                .send()
                .await
                .ok()?;
            if !resp.status().is_success() {
                return None;
            }
            let val: Value = resp.json().await.ok()?;
            let ms = val
                .get("MediaSources")
                .and_then(|a| a.as_array())
                .and_then(|a| a.first());
            let streams = ms
                .and_then(|m| m.get("MediaStreams"))
                .and_then(|a| a.as_array())
                .or_else(|| val.get("MediaStreams").and_then(|a| a.as_array()));

            let mut resolution = String::new();
            let mut hdr = String::new();
            let mut vcodec = String::new();
            let mut audio = String::new();

            if let Some(arr) = streams {
                for s in arr {
                    let stype = s.get("Type").and_then(|x| x.as_str()).unwrap_or("");
                    if stype == "Video" && resolution.is_empty() {
                        let w = s.get("Width").and_then(|x| x.as_u64()).unwrap_or(0);
                        let h = s.get("Height").and_then(|x| x.as_u64()).unwrap_or(0);
                        resolution = if w >= 3500 || h >= 1900 {
                            "4K".to_string()
                        } else if w >= 1800 || h >= 1000 {
                            "1080p".to_string()
                        } else if w >= 1200 || h >= 680 {
                            "720p".to_string()
                        } else if w > 0 || h > 0 {
                            "SD".to_string()
                        } else {
                            String::new()
                        };
                        let vrange = s
                            .get("VideoRange")
                            .and_then(|x| x.as_str())
                            .unwrap_or("")
                            .to_ascii_uppercase();
                        let vtype = s
                            .get("VideoRangeType")
                            .and_then(|x| x.as_str())
                            .unwrap_or("")
                            .to_ascii_uppercase();
                        if vtype.contains("DOVI") || vtype.contains("DOLBY") {
                            hdr = "DV".to_string();
                        } else if vrange == "HDR" || vtype.contains("HDR") {
                            hdr = "HDR".to_string();
                        }
                        if let Some(vc) = s.get("Codec").and_then(|x| x.as_str()) {
                            vcodec = vc.to_ascii_uppercase();
                        }
                    } else if stype == "Audio" && audio.is_empty() {
                        let ch = s.get("Channels").and_then(|x| x.as_u64()).unwrap_or(0);
                        let title = s
                            .get("DisplayTitle")
                            .and_then(|x| x.as_str())
                            .unwrap_or("")
                            .to_ascii_uppercase();
                        let ac = s
                            .get("Codec")
                            .and_then(|x| x.as_str())
                            .unwrap_or("")
                            .to_ascii_uppercase();
                        let ch_str = if title.contains("ATMOS") {
                            "Atmos".to_string()
                        } else if ch >= 8 {
                            "7.1".to_string()
                        } else if ch >= 6 {
                            "5.1".to_string()
                        } else if ch == 2 {
                            "2.0".to_string()
                        } else {
                            String::new()
                        };
                        audio = match (ch_str.is_empty(), ac.is_empty()) {
                            (false, false) => format!("{ch_str} {ac}"),
                            (false, true) => ch_str,
                            (true, false) => ac,
                            (true, true) => String::new(),
                        };
                    }
                }
            }

            let bitrate_mbps = ms
                .and_then(|m| m.get("Bitrate"))
                .and_then(|x| x.as_u64())
                .filter(|&b| b > 0)
                .map(|b| ((b as f64) / 1_000_000.0 * 10.0).round() / 10.0);

            let mut parts: Vec<String> = Vec::new();
            if !resolution.is_empty() {
                if !hdr.is_empty() {
                    parts.push(format!("{resolution} {hdr}"));
                } else {
                    parts.push(resolution.clone());
                }
            }
            if let Some(mbps) = bitrate_mbps {
                parts.push(format!("{mbps:.1} Mbps"));
            }
            if !audio.is_empty() {
                parts.push(audio.clone());
            } else if !vcodec.is_empty() {
                parts.push(vcodec);
            }

            Some(MediaSourceSpec {
                server_id: q.server_id,
                item_id: q.item_id,
                summary: parts.join(" · "),
                resolution,
                hdr,
                bitrate_mbps,
                audio,
            })
        });
    }

    let mut out = Vec::new();
    while let Some(joined) = set.join_next().await {
        if let Ok(Some(spec)) = joined {
            out.push(spec);
        }
    }
    out
}

pub async fn get_collection_items(
    client: &Client,
    cfg: &ServerConfig,
    collection_id: &str,
    server_id: Option<&str>,
) -> Result<Vec<MediaItem>, String> {
    let (sid, raw_id) = parse_qualified_id(collection_id, server_id);
    let srv = cfg
        .resolve_jellyfin_server(sid)
        .ok_or_else(|| "Jellyfin is not signed in".to_string())?;
    let base = normalize_base_url(&srv.url);
    let token = srv.token.trim();
    let user_id = srv.user_id.trim();
    if base.is_empty() || token.is_empty() || user_id.is_empty() {
        return Err("Jellyfin is not signed in".to_string());
    }
    let resp = client
        .get(format!("{base}/Users/{user_id}/Items"))
        .header("Authorization", auth_header(Some(token)))
        .query(&[
            ("ParentId", raw_id),
            ("Fields", "Overview,ProviderIds,Genres"),
            ("SortBy", "PremiereDate,SortName"),
            ("SortOrder", "Ascending"),
        ])
        .timeout(Duration::from_secs(12))
        .send()
        .await
        .map_err(|e| format!("Failed to load collection items: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Collection items HTTP {}", resp.status()));
    }
    let val: Value = resp
        .json()
        .await
        .map_err(|e| format!("Parse collection items failed: {e}"))?;
    let sname = srv.display_name();
    let mut out = Vec::new();
    if let Some(arr) = val.get("Items").and_then(|a| a.as_array()) {
        for v in arr {
            if let Some(item) = parse_item(&base, token, &srv.id, &sname, v) {
                out.push(item);
            }
        }
    }
    Ok(out)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteSubtitleOption {
    pub id: String,
    pub name: String,
    pub language: String,
    pub format: String,
    pub downloads: u64,
    pub community_rating: Option<f64>,
    pub is_hash_match: bool,
}

pub async fn search_remote_subtitles(
    client: &Client,
    cfg: &ServerConfig,
    item_id: &str,
    language: &str,
    server_id: Option<&str>,
) -> Result<Vec<RemoteSubtitleOption>, String> {
    let (sid, raw_id) = parse_qualified_id(item_id, server_id);
    let srv = cfg
        .resolve_jellyfin_server(sid)
        .ok_or_else(|| "Jellyfin is not signed in".to_string())?;
    let base = normalize_base_url(&srv.url);
    let token = srv.token.trim();
    if base.is_empty() || token.is_empty() {
        return Err("Jellyfin is not signed in".to_string());
    }
    let lang = if language.trim().is_empty() {
        "eng"
    } else {
        language.trim()
    };
    let url = build_url_with_segments(&base, &["Items", raw_id, "RemoteSearch", "Subtitles", lang])?;
    let resp = client
        .get(url)
        .header("Authorization", auth_header(Some(token)))
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(|e| format!("Subtitle search failed: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Subtitle search HTTP {}", resp.status()));
    }
    let arr: Vec<Value> = resp
        .json()
        .await
        .map_err(|e| format!("Parse remote subtitles failed: {e}"))?;
    let mut out = Vec::new();
    for v in arr.into_iter().take(18) {
        let Some(id) = v.get("Id").and_then(|x| x.as_str()) else {
            continue;
        };
        out.push(RemoteSubtitleOption {
            id: id.to_string(),
            name: v
                .get("Name")
                .and_then(|x| x.as_str())
                .unwrap_or("Subtitle")
                .to_string(),
            language: v
                .get("ThreeLetterISOLanguageName")
                .and_then(|x| x.as_str())
                .unwrap_or(lang)
                .to_string(),
            format: v
                .get("Format")
                .and_then(|x| x.as_str())
                .unwrap_or("srt")
                .to_ascii_uppercase(),
            downloads: v
                .get("DownloadCount")
                .and_then(|x| x.as_u64())
                .unwrap_or(0),
            community_rating: v.get("CommunityRating").and_then(|x| x.as_f64()),
            is_hash_match: v
                .get("IsHashMatch")
                .and_then(|x| x.as_bool())
                .unwrap_or(false),
        });
    }
    Ok(out)
}

pub async fn download_remote_subtitle(
    client: &Client,
    cfg: &ServerConfig,
    item_id: &str,
    subtitle_id: &str,
    server_id: Option<&str>,
) -> Result<(), String> {
    let (sid, raw_id) = parse_qualified_id(item_id, server_id);
    let srv = cfg
        .resolve_jellyfin_server(sid)
        .ok_or_else(|| "Jellyfin is not signed in".to_string())?;
    let base = normalize_base_url(&srv.url);
    let token = srv.token.trim();
    if base.is_empty() || token.is_empty() {
        return Err("Jellyfin is not signed in".to_string());
    }
    let url = build_url_with_segments(
        &base,
        &["Items", raw_id, "RemoteSearch", "Subtitles", subtitle_id],
    )?;
    let resp = client
        .post(url)
        .header("Authorization", auth_header(Some(token)))
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(|e| format!("Download subtitle failed: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Download subtitle HTTP {}", resp.status()));
    }
    Ok(())
}

/// Measures actual server->client throughput (Mbps) and TTFB latency (ms) using Jellyfin's
/// official `/Playback/BitrateTest?Size=<bytes>` endpoint (zero FFmpeg/transcoder overhead).
pub async fn measure_server_speed(
    client: &Client,
    cfg: &ServerConfig,
    server_id: Option<&str>,
    size_bytes: Option<usize>,
) -> ServerSpeedResult {
    let Some(srv) = cfg.resolve_jellyfin_server(server_id) else {
        return ServerSpeedResult {
            server_id: server_id.unwrap_or_default().to_string(),
            server_name: String::new(),
            mbps: 0.0,
            latency_ms: 0,
            bytes: 0,
            ok: false,
            error: Some("Server not configured".to_string()),
        };
    };

    let base = normalize_base_url(&srv.url);
    let token = srv.token.trim().to_string();
    let sname = srv.display_name();
    let sid = srv.id.clone();
    if base.is_empty() || token.is_empty() {
        return ServerSpeedResult {
            server_id: sid,
            server_name: sname,
            mbps: 0.0,
            latency_ms: 0,
            bytes: 0,
            ok: false,
            error: Some("Missing server URL or token".to_string()),
        };
    }

    // 1.5 MB default chunk: completes in ~100ms on LAN and ~1.2s on a 10 Mbps remote link.
    let bytes_req = size_bytes.unwrap_or(1_500_000).clamp(250_000, 5_000_000);
    let url = format!("{base}/Playback/BitrateTest?Size={bytes_req}");
    let t_start = std::time::Instant::now();

    let resp = match client
        .get(&url)
        .header("Authorization", auth_header(Some(&token)))
        .timeout(Duration::from_secs(7))
        .send()
        .await
    {
        Ok(r) => r,
        Err(e) => {
            return ServerSpeedResult {
                server_id: sid,
                server_name: sname,
                mbps: 0.0,
                latency_ms: t_start.elapsed().as_millis() as u64,
                bytes: 0,
                ok: false,
                error: Some(format!("Connection failed: {e}")),
            };
        }
    };

    let t_headers = std::time::Instant::now();
    let latency_ms = (t_headers - t_start).as_millis() as u64;

    if !resp.status().is_success() {
        // Fallback ping to /System/Info/Public if BitrateTest is blocked by a reverse proxy
        let ping_start = std::time::Instant::now();
        let ping_ok = client
            .get(format!("{base}/System/Info/Public"))
            .timeout(Duration::from_secs(4))
            .send()
            .await
            .map(|r| r.status().is_success())
            .unwrap_or(false);
        return ServerSpeedResult {
            server_id: sid,
            server_name: sname,
            mbps: 0.0,
            latency_ms: if ping_ok {
                ping_start.elapsed().as_millis() as u64
            } else {
                latency_ms
            },
            bytes: 0,
            ok: ping_ok,
            error: Some(format!("BitrateTest HTTP {}", resp.status())),
        };
    }

    match resp.bytes().await {
        Ok(body) => {
            let n = body.len();
            let transfer_secs = t_headers.elapsed().as_secs_f64();
            let total_secs = t_start.elapsed().as_secs_f64();
            // On ultra-fast LAN where body arrives in the same packet burst as headers, guard against tiny denominator
            let eff_secs = if transfer_secs >= 0.015 {
                transfer_secs
            } else {
                total_secs.max(0.005)
            };
            let mbps = ((n as f64) * 8.0) / (eff_secs * 1_000_000.0);
            ServerSpeedResult {
                server_id: sid,
                server_name: sname,
                mbps: (mbps * 10.0).round() / 10.0,
                latency_ms,
                bytes: n,
                ok: n > 0,
                error: None,
            }
        }
        Err(e) => ServerSpeedResult {
            server_id: sid,
            server_name: sname,
            mbps: 0.0,
            latency_ms,
            bytes: 0,
            ok: false,
            error: Some(format!("Read failed: {e}")),
        },
    }
}

pub async fn measure_server_speeds(
    client: &Client,
    cfg: &ServerConfig,
    server_ids: Vec<String>,
) -> Vec<ServerSpeedResult> {
    let mut set = tokio::task::JoinSet::new();
    for sid in server_ids {
        let c = client.clone();
        let cfg_clone = cfg.clone();
        set.spawn(async move { measure_server_speed(&c, &cfg_clone, Some(&sid), None).await });
    }
    let mut out = Vec::new();
    while let Some(res) = set.join_next().await {
        if let Ok(item) = res {
            out.push(item);
        }
    }
    out
}
