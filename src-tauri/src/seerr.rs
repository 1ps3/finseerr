use crate::config::{normalize_base_url, ServerConfig};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::sync::{Mutex, Semaphore};
use tokio::task::JoinSet;

const TMDB_POSTER: &str = "https://image.tmdb.org/t/p/w342";
const TMDB_BACKDROP: &str = "https://image.tmdb.org/t/p/w1280";
const TMDB_PROFILE: &str = "https://image.tmdb.org/t/p/w185";

static TMDB_RAW_CACHE: OnceLock<Mutex<HashMap<String, (Instant, Value)>>> = OnceLock::new();

fn tmdb_raw_cache() -> &'static Mutex<HashMap<String, (Instant, Value)>> {
    TMDB_RAW_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

pub async fn invalidate_caches() {
    tmdb_raw_cache().lock().await.clear();
}

fn first_non_empty_str<'a>(obj: &'a Value, keys: &[&str]) -> Option<&'a str> {
    for k in keys {
        if let Some(s) = obj.get(*k).and_then(|x| x.as_str()).filter(|s| !s.is_empty()) {
            return Some(s);
        }
    }
    None
}

fn extract_year_from_str(s: &str) -> Option<String> {
    let yr: String = s.chars().take(4).collect();
    if yr.len() == 4 && yr.chars().all(|c| c.is_ascii_digit()) {
        Some(yr)
    } else {
        None
    }
}

fn extract_media_status(media_info: Option<&Value>, is_4k: bool, default_status: u8) -> u8 {
    let Some(m) = media_info else {
        return default_status;
    };
    let s_hd = m.get("status").and_then(|x| x.as_u64()).unwrap_or(0) as u8;
    let s_4k = m.get("status4k").and_then(|x| x.as_u64()).unwrap_or(0) as u8;
    if is_4k && s_4k > 0 {
        s_4k
    } else {
        let best = s_hd.max(s_4k);
        if best > 0 { best } else { default_status }
    }
}

fn extract_jellyfin_media_id(media_info: Option<&Value>) -> Option<String> {
    media_info
        .and_then(|m| first_non_empty_str(m, &["jellyfinMediaId", "jellyfinMediaId4k"]))
        .map(|s| s.to_string())
}

fn utc_today_ymd() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let days = (secs / 86_400) as i64;
    // Howard Hinnant civil_from_days algorithm (days since 1970-01-01)
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let yr = if m <= 2 { y + 1 } else { y };
    format!("{yr:04}-{m:02}-{d:02}")
}

async fn fetch_seerr_tmdb_detail_cached(
    client: &Client,
    base: &str,
    cfg: &ServerConfig,
    kind: &str,
    tmdb_id: u64,
) -> Option<Value> {
    let cache_key = format!("{base}|{kind}|{tmdb_id}");
    {
        let cache = tmdb_raw_cache().lock().await;
        if let Some((ts, val)) = cache.get(&cache_key) {
            if ts.elapsed() < Duration::from_secs(1800) {
                return Some(val.clone());
            }
        }
    }

    let r = apply_auth(client.get(format!("{base}/api/v1/{kind}/{tmdb_id}")), cfg)
        .send()
        .await
        .ok()?;
    if !r.status().is_success() {
        return None;
    }
    let val: Value = r.json().await.ok()?;
    {
        let mut cache = tmdb_raw_cache().lock().await;
        if cache.len() >= 512 {
            cache.retain(|_, (ts, _)| ts.elapsed() < Duration::from_secs(1800));
            if cache.len() >= 512 {
                if let Some(oldest) = cache
                    .iter()
                    .min_by_key(|(_, (ts, _))| *ts)
                    .map(|(k, _)| k.clone())
                {
                    cache.remove(&oldest);
                }
            }
        }
        cache.insert(cache_key, (Instant::now(), val.clone()));
    }
    Some(val)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeerrDiscoverPage {
    pub items: Vec<SeerrMediaItem>,
    pub page: u32,
    pub total_pages: u32,
    pub has_more: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeerrRequestsPage {
    pub items: Vec<SeerrRequestItem>,
    pub total_results: u32,
    pub has_more: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeerrVideo {
    pub name: String,
    pub key: String,
    pub url: String,
    pub video_type: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeerrCastMember {
    pub name: String,
    pub character: String,
    pub photo_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeerrMediaDetail {
    pub tmdb_id: u64,
    pub media_type: String,
    pub title: String,
    pub year: Option<String>,
    pub release_status: Option<String>,
    pub tagline: Option<String>,
    pub overview: String,
    pub rating: Option<f64>,
    pub runtime_minutes: Option<u32>,
    pub poster_url: Option<String>,
    pub backdrop_url: Option<String>,
    pub media_status: u8,
    pub jellyfin_media_id: Option<String>,
    pub season_count: Option<u32>,
    pub genres: Vec<String>,
    pub directors: Vec<String>,
    pub studios: Vec<String>,
    pub trailers: Vec<SeerrVideo>,
    pub cast: Vec<SeerrCastMember>,
    pub recommendations: Vec<SeerrMediaItem>,
    pub trivia_facts: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeerrStatus {
    pub connected: bool,
    pub version: String,
    pub update_available: bool,
    pub user: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeerrAuthResult {
    pub cookie: String,
    pub display_name: String,
}

fn has_seerr_auth(cfg: &ServerConfig) -> bool {
    !cfg.seerr_api_key.trim().is_empty() || !cfg.seerr_cookie.trim().is_empty()
}

fn apply_auth(req: reqwest::RequestBuilder, cfg: &ServerConfig) -> reqwest::RequestBuilder {
    if !cfg.seerr_api_key.trim().is_empty() {
        req.header("X-Api-Key", cfg.seerr_api_key.trim())
    } else if !cfg.seerr_cookie.trim().is_empty() {
        req.header("Cookie", cfg.seerr_cookie.trim())
    } else {
        req
    }
}

pub async fn sign_in(
    client: &Client,
    raw_url: &str,
    username: &str,
    password: &str,
) -> Result<SeerrAuthResult, String> {
    let base = normalize_base_url(raw_url);
    if base.is_empty() {
        return Err("Seerr URL is required".to_string());
    }
    let uname = username.trim();
    if uname.is_empty() || password.is_empty() {
        return Err("Username and password are required to sign in to Seerr".to_string());
    }

    // Use /auth/local if an email is entered, otherwise /auth/jellyfin
    let (endpoint, body) = if uname.contains('@') {
        (
            format!("{base}/api/v1/auth/local"),
            serde_json::json!({ "email": uname, "password": password }),
        )
    } else {
        (
            format!("{base}/api/v1/auth/jellyfin"),
            serde_json::json!({ "username": uname, "password": password }),
        )
    };

    let resp = client
        .post(&endpoint)
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Failed to reach Seerr: {e}"))?;

    if !resp.status().is_success() {
        let code = resp.status();
        return Err(format!(
            "Seerr sign-in failed ({code}) — check your Jellyfin/Seerr username & password"
        ));
    }

    let mut cookies = Vec::new();
    for val in resp.headers().get_all(reqwest::header::SET_COOKIE) {
        if let Ok(s) = val.to_str() {
            if let Some(pair) = s.split(';').next() {
                let trimmed = pair.trim();
                if !trimmed.is_empty() {
                    cookies.push(trimmed.to_string());
                }
            }
        }
    }
    if cookies.is_empty() {
        return Err("Seerr did not return a session cookie".to_string());
    }
    let cookie = cookies.join("; ");

    let data: Value = resp.json().await.unwrap_or(Value::Null);
    let display_name = first_non_empty_str(
        &data,
        &["displayName", "jellyfinUsername", "username", "email"],
    )
    .unwrap_or(uname)
    .to_string();

    Ok(SeerrAuthResult {
        cookie,
        display_name,
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeerrMediaItem {
    pub tmdb_id: u64,
    pub media_type: String,
    pub title: String,
    pub year: Option<String>,
    pub rating: Option<f64>,
    pub overview: String,
    pub poster_url: Option<String>,
    pub backdrop_url: Option<String>,
    /// 1 = Unknown, 2 = Pending, 3 = Processing, 4 = Partially Available, 5 = Available
    pub media_status: u8,
    pub jellyfin_media_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeerrRequestItem {
    pub request_id: u64,
    pub tmdb_id: u64,
    pub media_type: String,
    pub title: String,
    pub year: Option<String>,
    pub overview: String,
    pub poster_url: Option<String>,
    pub backdrop_url: Option<String>,
    /// Request status: 1 = Pending Approval, 2 = Approved, 3 = Declined
    pub request_status: u8,
    /// Media status: 1 = Unknown, 2 = Pending, 3 = Processing, 4 = Partial, 5 = Available
    pub media_status: u8,
    pub requested_by: String,
    pub created_at: String,
    pub is_4k: bool,
    pub jellyfin_media_id: Option<String>,
}

fn parse_discover_item(v: &Value) -> Option<SeerrMediaItem> {
    let tmdb_id = v.get("id").and_then(|x| x.as_u64())?;
    let media_type = v
        .get("mediaType")
        .and_then(|x| x.as_str())
        .unwrap_or_else(|| {
            if v.get("firstAirDate").is_some() {
                "tv"
            } else {
                "movie"
            }
        })
        .to_string();

    if media_type != "movie" && media_type != "tv" {
        return None;
    }

    let title = first_non_empty_str(v, &["title", "name"])
        .unwrap_or("Untitled")
        .to_string();

    let date_str = first_non_empty_str(v, &["releaseDate", "firstAirDate"]).unwrap_or("");
    let year = extract_year_from_str(date_str);

    let rating = v.get("voteAverage").and_then(|x| x.as_f64());
    let overview = v
        .get("overview")
        .and_then(|x| x.as_str())
        .unwrap_or("")
        .to_string();

    let poster_url = v
        .get("posterPath")
        .and_then(|x| x.as_str())
        .filter(|s| !s.is_empty())
        .map(|p| format!("{TMDB_POSTER}{p}"));
    let backdrop_url = v
        .get("backdropPath")
        .and_then(|x| x.as_str())
        .filter(|s| !s.is_empty())
        .map(|p| format!("{TMDB_BACKDROP}{p}"));

    let media_info = v.get("mediaInfo");
    let media_status = extract_media_status(media_info, false, 1);
    let jellyfin_media_id = extract_jellyfin_media_id(media_info);

    Some(SeerrMediaItem {
        tmdb_id,
        media_type,
        title,
        year,
        rating,
        overview,
        poster_url,
        backdrop_url,
        media_status,
        jellyfin_media_id,
    })
}

pub async fn test_connection(client: &Client, cfg: &ServerConfig) -> Result<SeerrStatus, String> {
    let base = normalize_base_url(&cfg.seerr_url);
    if base.is_empty() || !has_seerr_auth(cfg) {
        return Err("Configure Seerr URL and sign in (or enter an API Key) first".to_string());
    }

    // Verify credentials against /auth/me and fetch /status concurrently
    let (me_res, status_res) = tokio::join!(
        apply_auth(client.get(format!("{base}/api/v1/auth/me")), cfg).send(),
        apply_auth(client.get(format!("{base}/api/v1/status")), cfg).send(),
    );
    let me_resp = me_res.map_err(|e| format!("Cannot reach Seerr: {e}"))?;
    if !me_resp.status().is_success() {
        return Err(format!(
            "Seerr authentication failed (HTTP {}) — sign in again or check API key",
            me_resp.status()
        ));
    }
    let me_val: Value = me_resp.json().await.unwrap_or(Value::Null);
    let user = first_non_empty_str(
        &me_val,
        &["displayName", "jellyfinUsername", "username", "email"],
    )
    .unwrap_or(&cfg.seerr_user)
    .to_string();

    let status_val: Value = match status_res {
        Ok(r) if r.status().is_success() => r.json().await.unwrap_or(Value::Null),
        _ => Value::Null,
    };

    Ok(SeerrStatus {
        connected: true,
        version: status_val
            .get("version")
            .and_then(|x| x.as_str())
            .unwrap_or("")
            .to_string(),
        update_available: status_val
            .get("updateAvailable")
            .and_then(|x| x.as_bool())
            .unwrap_or(false),
        user,
    })
}

pub async fn get_discover(
    client: &Client,
    cfg: &ServerConfig,
    category: &str,
    page: u32,
    genres: Option<&[String]>,
    eras: Option<&[String]>,
    min_rating: Option<f64>,
) -> Result<SeerrDiscoverPage, String> {
    let base = normalize_base_url(&cfg.seerr_url);
    if base.is_empty() || !has_seerr_auth(cfg) {
        return Err("Seerr is not configured".to_string());
    }
    let genre_list = genres.unwrap_or(&[]);
    let era_list = eras.unwrap_or(&[]);
    let has_filters = !genre_list.is_empty() || !era_list.is_empty() || min_rating.unwrap_or(0.0) > 0.0;

    let is_tv = category == "tv";
    let path = if has_filters {
        if is_tv {
            "discover/tv"
        } else {
            "discover/movies"
        }
    } else {
        match category {
            "movies" => "discover/movies",
            "tv" => "discover/tv",
            "upcoming" => "discover/movies/upcoming",
            _ => "discover/trending",
        }
    };
    let p = page.max(1);
    let mut params: Vec<(&str, String)> = vec![("page", p.to_string())];

    if has_filters {
        let mut gids: Vec<u64> = Vec::new();
        for g in genre_list {
            let id_opt = if is_tv {
                tmdb_tv_genre_id_for_tag(g)
            } else {
                tmdb_genre_id_for_tag(g)
            };
            if let Some(id) = id_opt {
                if !gids.contains(&id) {
                    gids.push(id);
                }
            }
        }
        if !gids.is_empty() {
            let joined = gids.iter().map(|id| id.to_string()).collect::<Vec<_>>().join(",");
            params.push(("genre", joined));
        }
        let mut min_gte: Option<&str> = None;
        let mut max_lte: Option<&str> = None;
        for era in era_list {
            if let Some((gte, lte, _, _)) = era_date_bounds(era) {
                if min_gte.map_or(true, |cur| gte < cur) {
                    min_gte = Some(gte);
                }
                if max_lte.map_or(true, |cur| lte > cur) {
                    max_lte = Some(lte);
                }
            }
        }
        if let (Some(gte), Some(lte)) = (min_gte, max_lte) {
            if is_tv {
                params.push(("firstAirDateGte", gte.to_string()));
                params.push(("firstAirDateLte", lte.to_string()));
            } else {
                params.push(("primaryReleaseDateGte", gte.to_string()));
                params.push(("primaryReleaseDateLte", lte.to_string()));
            }
        } else if category == "upcoming" && !is_tv {
            params.push(("primaryReleaseDateGte", utc_today_ymd()));
        }
        if let Some(r) = min_rating {
            if r > 0.0 {
                params.push(("voteAverageGte", format!("{r:.1}")));
                params.push(("voteCountGte", "25".to_string()));
            }
        }
    }

    let resp = apply_auth(client.get(format!("{base}/api/v1/{path}")), cfg)
        .query(&params)
        .send()
        .await
        .map_err(|e| format!("Seerr discover failed: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Seerr discover HTTP {}", resp.status()));
    }
    let val: Value = resp
        .json()
        .await
        .map_err(|e| format!("Parse Seerr discover failed: {e}"))?;
    let total_pages = val
        .get("totalPages")
        .and_then(|x| x.as_u64())
        .unwrap_or(1) as u32;
    let mut items = Vec::new();
    if let Some(arr) = val.get("results").and_then(|x| x.as_array()) {
        for v in arr {
            if let Some(item) = parse_discover_item(v) {
                items.push(item);
            }
        }
    }
    // Filter by exact selected eras when multiple disjoint eras were chosen
    if era_list.len() > 1 {
        let era_bounds: Vec<(u32, u32)> = era_list
            .iter()
            .filter_map(|e| era_date_bounds(e).map(|(_, _, y0, y1)| (y0, y1)))
            .collect();
        if !era_bounds.is_empty() {
            items.retain(|it| {
                let yr = it
                    .year
                    .as_deref()
                    .and_then(|s| s.parse::<u32>().ok())
                    .unwrap_or(0);
                yr == 0 || era_bounds.iter().any(|(y0, y1)| yr >= *y0 && yr <= *y1)
            });
        }
    }
    // Soft keyword boost/filter when sub-genres are selected (only check actual sub-genres so regular genres don't short-circuit)
    let sub_kw_groups: Vec<&[&str]> = genre_list
        .iter()
        .filter_map(|g| subgenre_keywords(g))
        .collect();
    if has_filters && !sub_kw_groups.is_empty() {
        let sub_filtered: Vec<SeerrMediaItem> = items
            .iter()
            .filter(|it| {
                let hay = format!("{} {}", it.title, it.overview).to_lowercase();
                sub_kw_groups
                    .iter()
                    .any(|kws| kws.iter().any(|kw| hay.contains(kw)))
            })
            .cloned()
            .collect();
        if sub_filtered.len() >= 4 {
            items = sub_filtered;
        }
    }
    let has_more = !items.is_empty() && p < total_pages;
    Ok(SeerrDiscoverPage {
        items,
        page: p,
        total_pages,
        has_more,
    })
}

pub async fn search_media(
    client: &Client,
    cfg: &ServerConfig,
    query: &str,
) -> Result<Vec<SeerrMediaItem>, String> {
    let base = normalize_base_url(&cfg.seerr_url);
    if base.is_empty() || !has_seerr_auth(cfg) {
        return Err("Seerr is not configured".to_string());
    }
    let resp = apply_auth(client.get(format!("{base}/api/v1/search")), cfg)
        .query(&[("query", query), ("page", "1")])
        .send()
        .await
        .map_err(|e| format!("Seerr search failed: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Seerr search HTTP {}", resp.status()));
    }
    let val: Value = resp
        .json()
        .await
        .map_err(|e| format!("Parse Seerr search failed: {e}"))?;
    let mut out = Vec::new();
    if let Some(arr) = val.get("results").and_then(|x| x.as_array()) {
        for v in arr {
            if let Some(item) = parse_discover_item(v) {
                out.push(item);
            }
        }
    }
    Ok(out)
}

pub async fn get_requests(
    client: &Client,
    cfg: &ServerConfig,
    filter: &str,
    skip: u32,
    take: u32,
) -> Result<SeerrRequestsPage, String> {
    let base = normalize_base_url(&cfg.seerr_url);
    if base.is_empty() || !has_seerr_auth(cfg) {
        return Err("Seerr is not configured".to_string());
    }
    let f = match filter {
        "pending" | "approved" | "processing" | "available" | "unavailable" => filter,
        _ => "all",
    };
    let page_take = take.clamp(8, 36);
    let skip_str = skip.to_string();
    let take_str = page_take.to_string();
    let resp = apply_auth(client.get(format!("{base}/api/v1/request")), cfg)
        .query(&[
            ("take", take_str.as_str()),
            ("skip", skip_str.as_str()),
            ("sort", "added"),
            ("filter", f),
        ])
        .send()
        .await
        .map_err(|e| format!("Seerr requests failed: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Seerr requests HTTP {}", resp.status()));
    }
    let val: Value = resp
        .json()
        .await
        .map_err(|e| format!("Parse Seerr requests failed: {e}"))?;

    let total_results = val
        .get("pageInfo")
        .and_then(|p| p.get("results"))
        .and_then(|x| x.as_u64())
        .unwrap_or(0) as u32;

    let results = val
        .get("results")
        .and_then(|x| x.as_array())
        .cloned()
        .unwrap_or_default();

    let cfg_arc = Arc::new(cfg.clone());
    let sem = Arc::new(Semaphore::new(8));
    let mut handles = Vec::with_capacity(results.len());
    for req in results {
        let c = client.clone();
        let b = base.clone();
        let cfg_ref = Arc::clone(&cfg_arc);
        let sem_ref = Arc::clone(&sem);
        handles.push(tokio::spawn(async move {
            let request_id = req.get("id").and_then(|x| x.as_u64()).unwrap_or(0);
            let request_status = req.get("status").and_then(|x| x.as_u64()).unwrap_or(1) as u8;
            let is_4k = req.get("is4k").and_then(|x| x.as_bool()).unwrap_or(false);
            let created_at = req
                .get("createdAt")
                .and_then(|x| x.as_str())
                .unwrap_or("")
                .to_string();
            let requested_by = req
                .get("requestedBy")
                .and_then(|u| {
                    first_non_empty_str(u, &["displayName", "jellyfinUsername", "username", "email"])
                })
                .unwrap_or("User")
                .to_string();

            let media = req.get("media");
            let tmdb_id = media
                .and_then(|m| m.get("tmdbId"))
                .and_then(|x| x.as_u64())
                .unwrap_or(0);
            let media_type = media
                .and_then(|m| m.get("mediaType"))
                .and_then(|x| x.as_str())
                .unwrap_or("movie")
                .to_string();
            let media_status = extract_media_status(media, is_4k, 2);
            let jellyfin_media_id = extract_jellyfin_media_id(media);

            let mut title = format!("TMDB #{tmdb_id}");
            let mut year = None;
            let mut overview = String::new();
            let mut poster_url = None;
            let mut backdrop_url = None;

            if tmdb_id > 0 {
                let kind = if media_type == "tv" { "tv" } else { "movie" };
                let _permit = sem_ref.acquire().await.ok();
                if let Some(d) = fetch_seerr_tmdb_detail_cached(&c, &b, &cfg_ref, kind, tmdb_id).await {
                    if let Some(t) = first_non_empty_str(&d, &["title", "name"]) {
                        title = t.to_string();
                    }
                    let ds = first_non_empty_str(&d, &["releaseDate", "firstAirDate"]).unwrap_or("");
                    year = extract_year_from_str(ds);
                    overview = d
                        .get("overview")
                        .and_then(|x| x.as_str())
                        .unwrap_or("")
                        .to_string();
                    poster_url = d
                        .get("posterPath")
                        .and_then(|x| x.as_str())
                        .filter(|s| !s.is_empty())
                        .map(|p| format!("{TMDB_POSTER}{p}"));
                    backdrop_url = d
                        .get("backdropPath")
                        .and_then(|x| x.as_str())
                        .filter(|s| !s.is_empty())
                        .map(|p| format!("{TMDB_BACKDROP}{p}"));
                }
            }

            SeerrRequestItem {
                request_id,
                tmdb_id,
                media_type,
                title,
                year,
                overview,
                poster_url,
                backdrop_url,
                request_status,
                media_status,
                requested_by,
                created_at,
                is_4k,
                jellyfin_media_id,
            }
        }));
    }

    let mut items = Vec::new();
    for h in handles {
        if let Ok(item) = h.await {
            items.push(item);
        }
    }
    let loaded = skip + (items.len() as u32);
    let has_more = !items.is_empty() && loaded < total_results;

    Ok(SeerrRequestsPage {
        items,
        total_results,
        has_more,
    })
}

pub async fn get_media_detail(
    client: &Client,
    cfg: &ServerConfig,
    media_type: &str,
    tmdb_id: u64,
) -> Result<SeerrMediaDetail, String> {
    let base = normalize_base_url(&cfg.seerr_url);
    if base.is_empty() || !has_seerr_auth(cfg) {
        return Err("Seerr is not configured".to_string());
    }
    let kind = if media_type == "tv" { "tv" } else { "movie" };
    let detail_url = format!("{base}/api/v1/{kind}/{tmdb_id}");
    let rec_url = format!("{base}/api/v1/{kind}/{tmdb_id}/recommendations");

    let (d_res, r_res) = tokio::join!(
        apply_auth(client.get(&detail_url), cfg).send(),
        apply_auth(client.get(&rec_url), cfg).query(&[("page", "1")]).send(),
    );

    let d_resp = d_res.map_err(|e| format!("Failed to reach Seerr details: {e}"))?;
    if !d_resp.status().is_success() {
        return Err(format!("Seerr details HTTP {}", d_resp.status()));
    }
    let d: Value = d_resp
        .json()
        .await
        .map_err(|e| format!("Invalid Seerr details payload: {e}"))?;

    let title = first_non_empty_str(&d, &["title", "name"])
        .unwrap_or("Untitled")
        .to_string();

    let ds = first_non_empty_str(&d, &["releaseDate", "firstAirDate"]).unwrap_or("");
    let year = extract_year_from_str(ds);

    let release_status = d
        .get("status")
        .and_then(|x| x.as_str())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());

    let tagline = d
        .get("tagline")
        .and_then(|x| x.as_str())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());

    let overview = d
        .get("overview")
        .and_then(|x| x.as_str())
        .unwrap_or("")
        .to_string();

    let rating = d.get("voteAverage").and_then(|x| x.as_f64());

    let runtime_minutes = d
        .get("runtime")
        .and_then(|x| x.as_u64())
        .or_else(|| {
            d.get("episodeRunTime")
                .and_then(|a| a.as_array())
                .and_then(|a| a.first())
                .and_then(|x| x.as_u64())
        })
        .map(|m| m as u32)
        .filter(|m| *m > 0);

    let poster_url = d
        .get("posterPath")
        .and_then(|x| x.as_str())
        .filter(|s| !s.is_empty())
        .map(|p| format!("{TMDB_POSTER}{p}"));
    let backdrop_url = d
        .get("backdropPath")
        .and_then(|x| x.as_str())
        .filter(|s| !s.is_empty())
        .map(|p| format!("{TMDB_BACKDROP}{p}"));

    let media_info = d.get("mediaInfo");
    let media_status = extract_media_status(media_info, false, 1);
    let jellyfin_media_id = extract_jellyfin_media_id(media_info);

    let season_count = d
        .get("numberOfSeasons")
        .and_then(|x| x.as_u64())
        .map(|n| n as u32);

    let genres = d
        .get("genres")
        .and_then(|a| a.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|g| g.get("name").and_then(|x| x.as_str()).map(|s| s.to_string()))
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();

    let mut directors = Vec::new();
    if kind == "tv" {
        if let Some(creators) = d.get("createdBy").and_then(|a| a.as_array()) {
            for c in creators.iter().take(3) {
                if let Some(n) = c.get("name").and_then(|x| x.as_str()) {
                    directors.push(n.to_string());
                }
            }
        }
    }
    if directors.is_empty() {
        if let Some(crew) = d
            .get("credits")
            .and_then(|c| c.get("crew"))
            .and_then(|a| a.as_array())
        {
            for c in crew {
                if c.get("job").and_then(|x| x.as_str()) == Some("Director") {
                    if let Some(n) = c.get("name").and_then(|x| x.as_str()) {
                        if !directors.contains(&n.to_string()) && directors.len() < 3 {
                            directors.push(n.to_string());
                        }
                    }
                }
            }
        }
    }

    let studios = d
        .get(if kind == "tv" { "networks" } else { "productionCompanies" })
        .and_then(|a| a.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|s| s.get("name").and_then(|x| x.as_str()).map(|n| n.to_string()))
                .take(3)
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();

    let mut scored_trailers: Vec<(i32, SeerrVideo)> = Vec::new();
    if let Some(vids) = d.get("relatedVideos").and_then(|a| a.as_array()) {
        for v in vids {
            let site = v.get("site").and_then(|x| x.as_str()).unwrap_or("");
            if !site.eq_ignore_ascii_case("YouTube") {
                continue;
            }
            let key = v.get("key").and_then(|x| x.as_str()).unwrap_or("").trim().to_string();
            if key.is_empty() {
                continue;
            }
            let vtype = v.get("type").and_then(|x| x.as_str()).unwrap_or("Video").to_string();
            let name = v
                .get("name")
                .and_then(|x| x.as_str())
                .unwrap_or(&vtype)
                .to_string();
            let is_official = v.get("official").and_then(|x| x.as_bool());
            let size_h = v.get("size").and_then(|x| x.as_u64());
            let Some(score) = crate::trailers::score_metadata_trailer_entry(
                &name,
                &vtype,
                is_official,
                size_h,
            ) else {
                continue;
            };
            let url = v
                .get("url")
                .and_then(|x| x.as_str())
                .map(|s| s.to_string())
                .unwrap_or_else(|| format!("https://www.youtube.com/watch?v={key}"));
            scored_trailers.push((
                score,
                SeerrVideo {
                    name,
                    key,
                    url,
                    video_type: vtype,
                },
            ));
        }
    }
    scored_trailers.sort_by(|a, b| b.0.cmp(&a.0));
    let trailers: Vec<SeerrVideo> = scored_trailers.into_iter().map(|(_, v)| v).collect();

    let mut cast = Vec::new();
    if let Some(cast_arr) = d
        .get("credits")
        .and_then(|c| c.get("cast"))
        .and_then(|a| a.as_array())
    {
        for c in cast_arr.iter().take(20) {
            let Some(name) = c.get("name").and_then(|x| x.as_str()) else {
                continue;
            };
            let character = c
                .get("character")
                .and_then(|x| x.as_str())
                .unwrap_or("")
                .to_string();
            let photo_url = c
                .get("profilePath")
                .and_then(|x| x.as_str())
                .filter(|s| !s.is_empty())
                .map(|p| format!("{TMDB_PROFILE}{p}"));
            cast.push(SeerrCastMember {
                name: name.to_string(),
                character,
                photo_url,
            });
        }
    }

    let mut recommendations = Vec::new();
    if let Ok(rr) = r_res {
        if rr.status().is_success() {
            if let Ok(rv) = rr.json::<Value>().await {
                if let Some(arr) = rv.get("results").and_then(|a| a.as_array()) {
                    for item_v in arr.iter().take(12) {
                        if let Some(parsed) = parse_discover_item(item_v) {
                            recommendations.push(parsed);
                        }
                    }
                }
            }
        }
    }

    // Synthesize authentic cinema trivia / production facts from TMDB metadata
    let mut trivia_facts = Vec::new();
    if let Some(ref tl) = tagline {
        trivia_facts.push(format!("“{tl}”"));
    }
    if !directors.is_empty() {
        let role = if kind == "tv" { "Created by" } else { "Directed by" };
        trivia_facts.push(format!("{role} {}", directors.join(" & ")));
    }
    if let Some(rev) = d.get("revenue").and_then(|x| x.as_u64()).filter(|r| *r >= 1_000_000) {
        let bud = d.get("budget").and_then(|x| x.as_u64()).filter(|b| *b >= 500_000);
        let fmt_m = |n: u64| -> String {
            if n >= 1_000_000_000 {
                format!("${:.2}B", (n as f64) / 1_000_000_000.0)
            } else {
                format!("${:.0}M", (n as f64) / 1_000_000.0)
            }
        };
        if let Some(b) = bud {
            trivia_facts.push(format!(
                "Worldwide Box Office: {} (on a {} production budget)",
                fmt_m(rev),
                fmt_m(b)
            ));
        } else {
            trivia_facts.push(format!("Worldwide Box Office: {}", fmt_m(rev)));
        }
    } else if let Some(b) = d.get("budget").and_then(|x| x.as_u64()).filter(|b| *b >= 1_000_000) {
        trivia_facts.push(format!("Production Budget: ${:.0}M", (b as f64) / 1_000_000.0));
    }
    if !studios.is_empty() {
        trivia_facts.push(format!("Produced by {}", studios.join(" · ")));
    }
    if cast.len() >= 2 {
        let stars: Vec<&str> = cast.iter().take(3).map(|c| c.name.as_str()).collect();
        trivia_facts.push(format!("Starring {}", stars.join(", ")));
    }
    if let Some(r) = rating.filter(|v| *v > 0.0) {
        if let Some(ref y) = year {
            if !y.is_empty() {
                trivia_facts.push(format!("Released in {y} · Audience Score ★ {r:.1} / 10"));
            }
        }
    }

    Ok(SeerrMediaDetail {
        tmdb_id,
        media_type: kind.to_string(),
        title,
        year,
        release_status,
        tagline,
        overview,
        rating,
        runtime_minutes,
        poster_url,
        backdrop_url,
        media_status,
        jellyfin_media_id,
        season_count,
        genres,
        directors,
        studios,
        trailers,
        cast,
        recommendations,
        trivia_facts,
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CinemaTrailerItem {
    pub title: String,
    pub year: String,
    pub trailer_name: String,
    pub youtube_key: String,
    pub youtube_url: String,
    pub fallback_keys: Vec<String>,
    pub tmdb_id: Option<u64>,
    pub jellyfin_media_id: Option<String>,
    pub media_status: u8,
    pub rating: Option<f64>,
    pub overview: String,
    pub poster_url: Option<String>,
}

/// Fetches a pool of era-matched movie trailers that would have played in theaters
/// right before a movie from `target_year` (focusing on `target_year` and `target_year + 1`,
/// plus `target_year - 1` if needed for brand-new current-year releases).
pub async fn get_era_trailers(
    client: &Client,
    cfg: &ServerConfig,
    target_year: u32,
    exclude_tmdb_id: Option<u64>,
) -> Result<Vec<CinemaTrailerItem>, String> {
    let base = normalize_base_url(&cfg.seerr_url);
    if base.is_empty() || !has_seerr_auth(cfg) {
        return Err("Seerr is not configured".to_string());
    }

    let start_year = target_year.saturating_sub(1).max(1900).min(target_year);
    let end_year = target_year.saturating_add(1);
    let gte = format!("{target_year}-01-01");
    let lte = format!("{end_year}-12-31");
    let fallback_gte = format!("{start_year}-01-01");
    let fallback_lte = format!("{target_year}-12-31");

    // Fetch 2 pages of movies in [target_year .. target_year+1], plus 1 page in [target_year-1 .. target_year]
    let url = format!("{base}/api/v1/discover/movies");
    let (p1, p2, p3) = tokio::join!(
        apply_auth(client.get(&url), cfg)
            .query(&[
                ("page", "1"),
                ("primaryReleaseDateGte", gte.as_str()),
                ("primaryReleaseDateLte", lte.as_str()),
            ])
            .send(),
        apply_auth(client.get(&url), cfg)
            .query(&[
                ("page", "2"),
                ("primaryReleaseDateGte", gte.as_str()),
                ("primaryReleaseDateLte", lte.as_str()),
            ])
            .send(),
        apply_auth(client.get(&url), cfg)
            .query(&[
                ("page", "1"),
                ("primaryReleaseDateGte", fallback_gte.as_str()),
                ("primaryReleaseDateLte", fallback_lte.as_str()),
            ])
            .send(),
    );

    let mut candidate_ids: Vec<(u64, String, String)> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    if let Some(ex) = exclude_tmdb_id {
        seen.insert(ex);
    }

    for resp_res in [p1, p2, p3] {
        if let Ok(resp) = resp_res {
            if resp.status().is_success() {
                if let Ok(val) = resp.json::<Value>().await {
                    if let Some(arr) = val.get("results").and_then(|a| a.as_array()) {
                        for v in arr {
                            let Some(id) = v.get("id").and_then(|x| x.as_u64()) else {
                                continue;
                            };
                            if !seen.insert(id) {
                                continue;
                            }
                            let ds = v
                                .get("releaseDate")
                                .and_then(|x| x.as_str())
                                .unwrap_or("");
                            let yr_num = ds
                                .get(..4)
                                .and_then(|y| y.parse::<u32>().ok())
                                .unwrap_or(0);
                            // Keep only movies within [target_year - 1 ..= target_year + 1] if dates returned
                            if yr_num > 0 && (yr_num < start_year || yr_num > end_year) {
                                continue;
                            }
                            let title = first_non_empty_str(v, &["title", "name"])
                                .unwrap_or("Feature Preview")
                                .to_string();
                            let yr_str = if yr_num > 0 {
                                yr_num.to_string()
                            } else {
                                target_year.to_string()
                            };
                            candidate_ids.push((id, title, yr_str));
                            if candidate_ids.len() >= 22 {
                                break;
                            }
                        }
                    }
                }
            }
        }
        if candidate_ids.len() >= 22 {
            break;
        }
    }

    // Fetch YouTube trailer keys for candidates in parallel (bounded concurrency + cached TMDB details)
    let cfg_arc = Arc::new(cfg.clone());
    let sem = Arc::new(Semaphore::new(8));
    let mut handles = Vec::with_capacity(candidate_ids.len());
    for (tmdb_id, fallback_title, fallback_year) in candidate_ids {
        let c = client.clone();
        let b = base.clone();
        let cfg_ref = Arc::clone(&cfg_arc);
        let sem_ref = Arc::clone(&sem);
        handles.push(tokio::spawn(async move {
            let _permit = sem_ref.acquire().await.ok();
            let d = fetch_seerr_tmdb_detail_cached(&c, &b, &cfg_ref, "movie", tmdb_id).await?;
            let vids = d.get("relatedVideos")?.as_array()?;

            // Score all clean non-ASL / non-AD / non-gimmick trailers, Official Theatrical first
            let mut ranked: Vec<(i32, String, String, String)> = Vec::new();
            for v in vids {
                let site = v.get("site").and_then(|x| x.as_str()).unwrap_or("");
                if !site.eq_ignore_ascii_case("YouTube") {
                    continue;
                }
                let key = v.get("key").and_then(|x| x.as_str()).unwrap_or("").trim();
                if key.is_empty() {
                    continue;
                }
                let vtype = v.get("type").and_then(|x| x.as_str()).unwrap_or("");
                let name = v
                    .get("name")
                    .and_then(|x| x.as_str())
                    .unwrap_or("Trailer")
                    .to_string();
                let is_official = v.get("official").and_then(|x| x.as_bool());
                let size_h = v.get("size").and_then(|x| x.as_u64());
                let Some(score) = crate::trailers::score_metadata_trailer_entry(
                    &name,
                    vtype,
                    is_official,
                    size_h,
                ) else {
                    continue;
                };
                let url = v
                    .get("url")
                    .and_then(|x| x.as_str())
                    .map(|s| s.to_string())
                    .unwrap_or_else(|| format!("https://www.youtube.com/watch?v={key}"));
                ranked.push((score, name, key.to_string(), url));
            }

            ranked.sort_by(|a, b| b.0.cmp(&a.0));
            let mut iter = ranked.into_iter();
            let (_, trailer_name, youtube_key, youtube_url) = iter.next()?;
            let fallback_keys: Vec<String> = iter.take(3).map(|(_, _, k, _)| k).collect();
            let title = d
                .get("title")
                .and_then(|x| x.as_str())
                .unwrap_or(&fallback_title)
                .to_string();
            let rating = d.get("voteAverage").and_then(|x| x.as_f64());
            let overview = d
                .get("overview")
                .and_then(|x| x.as_str())
                .unwrap_or("")
                .to_string();
            let poster_url = d
                .get("posterPath")
                .and_then(|x| x.as_str())
                .filter(|s| !s.is_empty())
                .map(|p| format!("{TMDB_POSTER}{p}"));
            let media_info = d.get("mediaInfo");
            let media_status = extract_media_status(media_info, false, 1);
            let jellyfin_media_id = extract_jellyfin_media_id(media_info);

            Some(CinemaTrailerItem {
                title,
                year: fallback_year,
                trailer_name,
                youtube_key,
                youtube_url,
                fallback_keys,
                tmdb_id: Some(tmdb_id),
                jellyfin_media_id,
                media_status,
                rating,
                overview,
                poster_url,
            })
        }));
    }

    let mut trailers = Vec::new();
    for h in handles {
        if let Ok(Some(item)) = h.await {
            trailers.push(item);
        }
    }
    Ok(trailers)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RandomMovieMatch {
    pub tmdb_id: Option<u64>,
    pub jellyfin_media_id: Option<String>,
    pub title: String,
    pub year: Option<String>,
    pub tagline: Option<String>,
    pub overview: String,
    pub rating: Option<f64>,
    pub runtime_minutes: Option<u32>,
    pub poster_url: Option<String>,
    pub backdrop_url: Option<String>,
    pub media_status: u8,
    pub genres: Vec<String>,
    pub matched_tags: Vec<String>,
    pub matched_must_genres: Vec<String>,
    pub matched_rules: Vec<String>,
    pub total_selected_tags: usize,
    pub required_matches: usize,
    pub candidate_pool_count: usize,
    pub trailer_key: Option<String>,
    pub trailer_url: Option<String>,
    pub trailer_fallback_keys: Vec<String>,
}

fn tmdb_genre_id_for_tag(tag: &str) -> Option<u64> {
    match tag {
        "Action" | "Martial Arts" | "Superhero" => Some(28),
        "Adventure" => Some(12),
        "Animation" | "Anime" => Some(16),
        "Comedy" | "Dark Comedy" | "Feel-Good" => Some(35),
        "Crime" | "Heist" | "Neo-Noir" => Some(80),
        "Documentary" => Some(99),
        "Drama" | "Biopic" | "Sports" => Some(18),
        "Family" => Some(10751),
        "Fantasy" => Some(14),
        "History" => Some(36),
        "Horror" | "Slasher" | "Supernatural" => Some(27),
        "Music" | "Musical" => Some(10402),
        "Mystery" | "Mind-Bending" => Some(9648),
        "Romance" => Some(10749),
        "Sci-Fi" | "Cyberpunk" | "Space Opera" | "Dystopian" => Some(878),
        "Thriller" | "Psychological" | "Survival" => Some(53),
        "War" => Some(10752),
        "Western" => Some(37),
        "Cult Classic" => Some(18),
        _ => None,
    }
}

fn tmdb_tv_genre_id_for_tag(tag: &str) -> Option<u64> {
    match tag {
        "Action" | "Adventure" | "Martial Arts" | "Superhero" => Some(10759),
        "Animation" | "Anime" => Some(16),
        "Comedy" | "Dark Comedy" | "Feel-Good" => Some(35),
        "Crime" | "Heist" | "Neo-Noir" => Some(80),
        "Documentary" => Some(99),
        "Drama" | "Biopic" | "Sports" | "Cult Classic" => Some(18),
        "Family" => Some(10751),
        "Mystery" | "Mind-Bending" | "Thriller" | "Psychological" | "Survival" => Some(9648),
        "Sci-Fi" | "Fantasy" | "Cyberpunk" | "Space Opera" | "Dystopian" | "Horror" | "Supernatural" => Some(10765),
        "War" | "History" => Some(10768),
        "Western" => Some(37),
        "Romance" => Some(18),
        "Music" | "Musical" => Some(10751),
        _ => None,
    }
}

fn subgenre_keywords(tag: &str) -> Option<&'static [&'static str]> {
    match tag {
        "Cyberpunk" => Some(&["cyberpunk", "dystopia", "android", "replicant", "neon", "virtual", "hacker", "cyborg", "a.i.", "matrix", "future", "corporation"]),
        "Space Opera" => Some(&["space", "galaxy", "planet", "starship", "alien", "empire", "orbit", "interstellar", "cosmos", "universe", "mars", "moon"]),
        "Dystopian" => Some(&["dystop", "post-apocalyp", "apocalyp", "regime", "wasteland", "totalitarian", "collapse", "survivor", "rebellion"]),
        "Heist" => Some(&["heist", "robbery", "vault", "thief", "steal", "crew", "bank", "casino", "con artist", "caper", "score"]),
        "Neo-Noir" => Some(&["noir", "detective", "corrupt", "underworld", "neon", "hitman", "private eye", "shadow", "sinister", "brooding"]),
        "Mind-Bending" => Some(&["mind", "dream", "time", "reality", "memory", "parallel", "simulation", "loop", "twist", "illusion", "dimension", "consciousness"]),
        "Psychological" => Some(&["psycholog", "obsession", "paranoia", "sanity", "trauma", "manipulat", "mind", "guilt", "descent", "unravel"]),
        "Survival" => Some(&["surviv", "stranded", "wilderness", "trapped", "isolated", "escape", "rescue", "shipwreck", "island", "mountain"]),
        "Dark Comedy" => Some(&["dark", "murder", "satire", "absurd", "bleak", "criminal", "funeral", "twisted", "cynical", "chaos"]),
        "Feel-Good" => Some(&["heartwarming", "friendship", "dream", "inspire", "joy", "hope", "love", "uplifting", "journey", "kindness", "warm"]),
        "Anime" => Some(&["anime", "tokyo", "japan", "samurai", "shogun", "mecha", "spirit", "ghibli", "shonen"]),
        "Martial Arts" => Some(&["martial", "kung fu", "karate", "samurai", "assassin", "fighter", "tournament", "dojo", "sword", "combat"]),
        "Superhero" => Some(&["superhero", "superpower", "vigilante", "avenger", "mutant", "hero", "villain", "masked", "cape", "powers"]),
        "Biopic" => Some(&["true story", "biography", "real-life", "legendary", "rise to fame", "life of", "portrait of", "memoir"]),
        "Sports" => Some(&["championship", "coach", "team", "boxer", "athlete", "olympic", "racing", "football", "basketball", "baseball", "match"]),
        "Supernatural" => Some(&["ghost", "demon", "haunt", "curse", "spirit", "paranormal", "occult", "possess", "vampire", "witch"]),
        "Slasher" => Some(&["killer", "masked", "slasher", "stalk", "camp", "bloody", "massacre", "maniac"]),
        _ => None,
    }
}

fn tmdb_genre_name_from_id(id: u64) -> Option<&'static str> {
    match id {
        28 => Some("Action"),
        12 => Some("Adventure"),
        16 => Some("Animation"),
        35 => Some("Comedy"),
        80 => Some("Crime"),
        99 => Some("Documentary"),
        18 => Some("Drama"),
        10751 => Some("Family"),
        14 => Some("Fantasy"),
        36 => Some("History"),
        27 => Some("Horror"),
        10402 => Some("Music"),
        9648 => Some("Mystery"),
        10749 => Some("Romance"),
        878 => Some("Sci-Fi"),
        53 => Some("Thriller"),
        10752 => Some("War"),
        37 => Some("Western"),
        _ => None,
    }
}

fn movie_has_genre(genre_names: &[String], target: &str, title: &str, overview: &str) -> bool {
    if genre_names.iter().any(|g| {
        g.eq_ignore_ascii_case(target)
            || (target == "Sci-Fi" && g.eq_ignore_ascii_case("Science Fiction"))
            || (target == "Musical" && g.eq_ignore_ascii_case("Music"))
    }) {
        return true;
    }
    // Check mapped base genre + optional sub-genre keywords
    if let Some(base_id) = tmdb_genre_id_for_tag(target) {
        if let Some(base_name) = tmdb_genre_name_from_id(base_id) {
            let has_base = genre_names.iter().any(|g| {
                g.eq_ignore_ascii_case(base_name)
                    || (base_name == "Sci-Fi" && g.eq_ignore_ascii_case("Science Fiction"))
            });
            if has_base {
                if let Some(kws) = subgenre_keywords(target) {
                    let hay = format!("{title} {overview}").to_lowercase();
                    return kws.iter().any(|kw| hay.contains(kw));
                }
                return true;
            }
        }
    }
    false
}

fn era_date_bounds(era: &str) -> Option<(&'static str, &'static str, u32, u32)> {
    match era {
        "80s Retro" => Some(("1980-01-01", "1989-12-31", 1980, 1989)),
        "90s Classic" => Some(("1990-01-01", "1999-12-31", 1990, 1999)),
        "2000s" => Some(("2000-01-01", "2009-12-31", 2000, 2009)),
        "2010s" => Some(("2010-01-01", "2019-12-31", 2010, 2019)),
        "Modern (2020+)" => Some(("2020-01-01", "2035-12-31", 2020, 2099)),
        _ => None,
    }
}

/// Evaluates strict constraints (`must_genres`, `exclude_genres`, `must_eras`, `must_acclaimed`)
/// plus soft `match_genres` (`>= ceil(M / 2)`). Returns `Some((soft_hits, rule_hits))` if eligible.
fn evaluate_finder_candidate(
    match_genres: &[String],
    must_genres: &[String],
    exclude_genres: &[String],
    must_eras: &[String],
    must_acclaimed: bool,
    required_soft_matches: usize,
    genre_names: &[String],
    title: &str,
    overview: &str,
    year_num: Option<u32>,
    rating: Option<f64>,
    vote_count: Option<u64>,
) -> Option<(Vec<String>, Vec<String>)> {
    // 1. Excluded genres: 0% allowed
    for ex in exclude_genres {
        if movie_has_genre(genre_names, ex, title, overview) {
            return None;
        }
    }

    // 2. Must genres: 100% required
    for mg in must_genres {
        if !movie_has_genre(genre_names, mg, title, overview) {
            return None;
        }
    }

    let mut rule_hits = Vec::new();

    // 3. Strict Acclaimed (7.5+) rule (requires genuine 7.5+ score, rejecting 1-vote TMDB flukes)
    if must_acclaimed {
        let r = rating.unwrap_or(0.0);
        if r < 7.45 {
            return None;
        }
        if let Some(vc) = vote_count {
            if vc < 15 {
                return None;
            }
        }
        rule_hits.push("Acclaimed (7.5+)".to_string());
    }

    // 4. Strict Era rule (if one or more decades selected, year MUST fall into at least one selected decade!)
    if !must_eras.is_empty() {
        let Some(yr) = year_num else {
            return None;
        };
        let mut matched_era: Option<String> = None;
        for era in must_eras {
            if let Some((_, _, lo, hi)) = era_date_bounds(era) {
                if (lo..=hi).contains(&yr) {
                    matched_era = Some(era.clone());
                    break;
                }
            }
        }
        let Some(era_hit) = matched_era else {
            return None;
        };
        rule_hits.push(era_hit);
    }

    // 5. Soft Match Genres: must match at least half (`ceil(M / 2)`)
    let mut soft_hits = Vec::new();
    for g in match_genres {
        if movie_has_genre(genre_names, g, title, overview) {
            soft_hits.push(g.clone());
        }
    }
    if soft_hits.len() < required_soft_matches {
        return None;
    }

    Some((soft_hits, rule_hits))
}

struct ScoredFinderCandidate {
    tmdb_id: Option<u64>,
    jf_id: Option<String>,
    title: String,
    year: Option<String>,
    overview: String,
    rating: Option<f64>,
    poster_url: Option<String>,
    backdrop_url: Option<String>,
    media_status: u8,
    genres: Vec<String>,
    soft_hits: Vec<String>,
    rule_hits: Vec<String>,
}

fn pick_weighted_index(candidates: &[ScoredFinderCandidate], required_matches: usize, rng_val: u64) -> usize {
    let weights: Vec<u64> = candidates
        .iter()
        .map(|c| {
            let bonus = (c.soft_hits.len().saturating_sub(required_matches) as u64) + 1;
            bonus * bonus
        })
        .collect();
    let total_weight: u64 = weights.iter().sum::<u64>().max(1);
    let mut ticket = rng_val % total_weight;
    for (i, w) in weights.iter().enumerate() {
        if ticket < *w {
            return i;
        }
        ticket -= *w;
    }
    0
}

#[allow(clippy::too_many_arguments)]
async fn collect_finder_candidates(
    client: &Client,
    cfg: &ServerConfig,
    match_genres: &[String],
    must_genres: &[String],
    exclude_genres: &[String],
    must_eras: &[String],
    must_acclaimed: bool,
    scope: &str,
    exclude_keys: &[String],
    library_candidates: Vec<crate::jellyfin::LibraryFinderCandidate>,
    tmdb_map: &HashMap<String, String>,
    seed: &mut u64,
) -> (Vec<ScoredFinderCandidate>, usize) {
    let soft_total = match_genres.len();
    let required_matches = if soft_total == 0 { 0 } else { (soft_total + 1) / 2 };
    let excluded: HashSet<&str> = exclude_keys.iter().map(|s| s.as_str()).collect();

    let mut next_rand = || -> u64 {
        *seed ^= *seed << 13;
        *seed ^= *seed >> 7;
        *seed ^= *seed << 17;
        *seed
    };

    let mut candidates: Vec<ScoredFinderCandidate> = Vec::new();
    let mut seen_keys = HashSet::new();

    // 1. Score Jellyfin Library movies first (always available for "library" & "all" scopes!)
    if scope != "download" {
        for lc in library_candidates {
            let key = if let Some(tid) = lc.tmdb_id {
                format!("tmdb:{tid}")
            } else {
                format!("jf:{}", lc.id)
            };
            if excluded.contains(key.as_str()) || !seen_keys.insert(key) {
                continue;
            }
            if let Some((soft_hits, rule_hits)) = evaluate_finder_candidate(
                match_genres,
                must_genres,
                exclude_genres,
                must_eras,
                must_acclaimed,
                required_matches,
                &lc.genres,
                &lc.title,
                &lc.overview,
                lc.year,
                lc.rating,
                None,
            ) {
                candidates.push(ScoredFinderCandidate {
                    tmdb_id: lc.tmdb_id,
                    jf_id: Some(lc.id),
                    title: lc.title,
                    year: lc.year.map(|y| y.to_string()),
                    overview: lc.overview,
                    rating: lc.rating,
                    poster_url: lc.poster_url,
                    backdrop_url: lc.backdrop_url,
                    media_status: 5,
                    genres: lc.genres,
                    soft_hits,
                    rule_hits,
                });
            }
        }
    }

    // 2. Query Seerr / TMDB discover CONCURRENTLY via JoinSet (deduplicating identical query params)
    let base = normalize_base_url(&cfg.seerr_url);
    if scope != "library" && !base.is_empty() && has_seerr_auth(cfg) {
        let must_gids: Vec<u64> = must_genres
            .iter()
            .filter_map(|t| tmdb_genre_id_for_tag(t))
            .collect();
        let soft_gids: Vec<u64> = match_genres
            .iter()
            .filter_map(|t| tmdb_genre_id_for_tag(t))
            .collect();

        let discover_url = format!("{base}/api/v1/discover/movies");
        let has_tight_constraints =
            !must_gids.is_empty() || !must_eras.is_empty() || must_acclaimed;
        let max_rand_page: u64 = if must_gids.len() >= 2 || (has_tight_constraints && !soft_gids.is_empty()) {
            5
        } else if has_tight_constraints {
            7
        } else {
            10
        };

        let mut seen_queries: HashSet<String> = HashSet::new();
        let mut set = JoinSet::new();
        let cfg_arc = Arc::new(cfg.clone());

        for slot in 0..8usize {
            let page_num = match slot {
                0 => 1,
                1 => 2,
                _ => (next_rand() % max_rand_page) + 1,
            };
            let page_str = page_num.to_string();

            let mut query_gids = must_gids.clone();
            if !soft_gids.is_empty() && (slot < 6 || must_gids.is_empty()) {
                let sg = soft_gids[slot % soft_gids.len()];
                if !query_gids.contains(&sg) && (slot != 0 || must_gids.is_empty()) {
                    query_gids.push(sg);
                }
            }

            let mut params: Vec<(&'static str, String)> = vec![("page", page_str)];
            if !query_gids.is_empty() {
                let joined = query_gids
                    .iter()
                    .map(|g| g.to_string())
                    .collect::<Vec<_>>()
                    .join(",");
                params.push(("genre", joined));
            }
            if !must_eras.is_empty() {
                let era = &must_eras[slot % must_eras.len()];
                if let Some((gte, lte, _, _)) = era_date_bounds(era) {
                    params.push(("primaryReleaseDateGte", gte.to_string()));
                    params.push(("primaryReleaseDateLte", lte.to_string()));
                }
            }
            if must_acclaimed {
                params.push(("voteAverageGte", "7.5".to_string()));
                params.push(("voteCountGte", "40".to_string()));
            }

            let sig = params
                .iter()
                .map(|(k, v)| format!("{k}={v}"))
                .collect::<Vec<_>>()
                .join("&");
            if !seen_queries.insert(sig) {
                continue;
            }

            let c = client.clone();
            let u = discover_url.clone();
            let cfg_ref = Arc::clone(&cfg_arc);
            set.spawn(async move {
                let resp = apply_auth(c.get(&u), &cfg_ref).query(&params).send().await.ok()?;
                if !resp.status().is_success() {
                    return None;
                }
                resp.json::<Value>().await.ok()
            });
        }

        while let Some(joined) = set.join_next().await {
            let Ok(Some(val)) = joined else {
                continue;
            };
            if let Some(arr) = val.get("results").and_then(|a| a.as_array()) {
                for v in arr {
                    let Some(tmdb_id) = v.get("id").and_then(|x| x.as_u64()) else {
                        continue;
                    };
                    let key = format!("tmdb:{tmdb_id}");
                    if excluded.contains(key.as_str()) || !seen_keys.insert(key) {
                        continue;
                    }

                    let media_info = v.get("mediaInfo");
                    let media_status = extract_media_status(media_info, false, 1);
                    let jf_id = extract_jellyfin_media_id(media_info)
                        .or_else(|| tmdb_map.get(&format!("movie:{tmdb_id}")).cloned());

                    let is_in_library = jf_id.is_some() || media_status == 5;
                    if scope == "download" && is_in_library {
                        continue;
                    }

                    let mut genres = Vec::new();
                    if let Some(gids) = v.get("genreIds").and_then(|a| a.as_array()) {
                        for gid_v in gids {
                            if let Some(gid) = gid_v.as_u64() {
                                if let Some(gname) = tmdb_genre_name_from_id(gid) {
                                    genres.push(gname.to_string());
                                }
                            }
                        }
                    }

                    let ds = v.get("releaseDate").and_then(|x| x.as_str()).unwrap_or("");
                    let year_num = extract_year_from_str(ds).and_then(|y| y.parse::<u32>().ok());
                    let year_str = year_num.map(|y| y.to_string());
                    let rating = v.get("voteAverage").and_then(|x| x.as_f64());
                    let vote_count = v.get("voteCount").and_then(|x| x.as_u64());

                    let title = first_non_empty_str(v, &["title", "name"])
                        .unwrap_or("Untitled")
                        .to_string();
                    let overview = v
                        .get("overview")
                        .and_then(|x| x.as_str())
                        .unwrap_or("")
                        .to_string();

                    let Some((soft_hits, rule_hits)) = evaluate_finder_candidate(
                        match_genres,
                        must_genres,
                        exclude_genres,
                        must_eras,
                        must_acclaimed,
                        required_matches,
                        &genres,
                        &title,
                        &overview,
                        year_num,
                        rating,
                        vote_count,
                    ) else {
                        continue;
                    };

                    let poster_url = v
                        .get("posterPath")
                        .and_then(|x| x.as_str())
                        .filter(|s| !s.is_empty())
                        .map(|p| format!("{TMDB_POSTER}{p}"));
                    let backdrop_url = v
                        .get("backdropPath")
                        .and_then(|x| x.as_str())
                        .filter(|s| !s.is_empty())
                        .map(|p| format!("{TMDB_BACKDROP}{p}"));

                    candidates.push(ScoredFinderCandidate {
                        tmdb_id: Some(tmdb_id),
                        jf_id,
                        title,
                        year: year_str,
                        overview,
                        rating,
                        poster_url,
                        backdrop_url,
                        media_status: if is_in_library { 5 } else { media_status },
                        genres,
                        soft_hits,
                        rule_hits,
                    });
                }
            }
        }
    }

    (candidates, required_matches)
}

async fn enrich_finder_candidate(
    client: &Client,
    cfg: &ServerConfig,
    chosen: ScoredFinderCandidate,
    must_genres: Vec<String>,
    soft_total: usize,
    required_matches: usize,
    pool_count: usize,
) -> RandomMovieMatch {
    let base = normalize_base_url(&cfg.seerr_url);
    let mut tagline = None;
    let mut runtime_minutes = None;
    let mut trailer_key = None;
    let mut trailer_url = None;
    let mut trailer_fallback_keys = Vec::new();
    let mut genres = chosen.genres;
    let mut media_status = chosen.media_status;
    let mut jf_id = chosen.jf_id;

    if let Some(tid) = chosen.tmdb_id {
        if !base.is_empty() && has_seerr_auth(cfg) {
            // Single cached /api/v1/movie/{id} call (skips the unused /recommendations call)
            if let Some(d) = fetch_seerr_tmdb_detail_cached(client, &base, cfg, "movie", tid).await {
                tagline = d
                    .get("tagline")
                    .and_then(|x| x.as_str())
                    .filter(|s| !s.is_empty())
                    .map(|s| s.to_string());
                runtime_minutes = d
                    .get("runtime")
                    .and_then(|x| x.as_u64())
                    .map(|m| m as u32)
                    .filter(|m| *m > 0);
                if let Some(arr) = d.get("genres").and_then(|a| a.as_array()) {
                    let parsed_genres: Vec<String> = arr
                        .iter()
                        .filter_map(|g| g.get("name").and_then(|x| x.as_str()).map(|s| s.to_string()))
                        .collect();
                    if !parsed_genres.is_empty() {
                        genres = parsed_genres;
                    }
                }
                let det_status = extract_media_status(d.get("mediaInfo"), false, 1);
                if det_status > media_status {
                    media_status = det_status;
                }
                if jf_id.is_none() {
                    jf_id = extract_jellyfin_media_id(d.get("mediaInfo"));
                }
                if let Some(vids) = d.get("relatedVideos").and_then(|a| a.as_array()) {
                    let mut ranked: Vec<(i32, String, String)> = Vec::new();
                    for v in vids {
                        let site = v.get("site").and_then(|x| x.as_str()).unwrap_or("");
                        if !site.eq_ignore_ascii_case("YouTube") {
                            continue;
                        }
                        let key = v.get("key").and_then(|x| x.as_str()).unwrap_or("").trim();
                        if key.is_empty() {
                            continue;
                        }
                        let vtype = v.get("type").and_then(|x| x.as_str()).unwrap_or("");
                        let name = v.get("name").and_then(|x| x.as_str()).unwrap_or("Trailer");
                        let is_official = v.get("official").and_then(|x| x.as_bool());
                        let size_h = v.get("size").and_then(|x| x.as_u64());
                        let Some(score) = crate::trailers::score_metadata_trailer_entry(
                            name,
                            vtype,
                            is_official,
                            size_h,
                        ) else {
                            continue;
                        };
                        let url = v
                            .get("url")
                            .and_then(|x| x.as_str())
                            .map(|s| s.to_string())
                            .unwrap_or_else(|| format!("https://www.youtube.com/watch?v={key}"));
                        ranked.push((score, key.to_string(), url));
                    }
                    ranked.sort_by(|a, b| b.0.cmp(&a.0));
                    if let Some((_, first_key, first_url)) = ranked.first() {
                        trailer_key = Some(first_key.clone());
                        trailer_url = Some(first_url.clone());
                        trailer_fallback_keys = ranked
                            .iter()
                            .skip(1)
                            .take(3)
                            .map(|(_, k, _)| k.clone())
                            .collect();
                    }
                }
            }
        }
    }

    RandomMovieMatch {
        tmdb_id: chosen.tmdb_id,
        jellyfin_media_id: jf_id,
        title: chosen.title,
        year: chosen.year,
        tagline,
        overview: chosen.overview,
        rating: chosen.rating,
        runtime_minutes,
        poster_url: chosen.poster_url,
        backdrop_url: chosen.backdrop_url,
        media_status,
        genres,
        matched_tags: chosen.soft_hits,
        matched_must_genres: must_genres,
        matched_rules: chosen.rule_hits,
        total_selected_tags: soft_total,
        required_matches,
        candidate_pool_count: pool_count,
        trailer_key,
        trailer_url,
        trailer_fallback_keys,
    }
}

/// Steam-style Tag & Rule Matcher:
/// - `must_genres`: 100% required (double-clicked genres)
/// - `match_genres`: at least half (`ceil(M / 2)`) required (single-clicked genres)
/// - `exclude_genres`: strictly excluded (right-clicked genres)
/// - `must_eras` & `must_acclaimed`: always strictly enforced AND pre-filtered on Seerr/TMDB!
#[allow(clippy::too_many_arguments)]
pub async fn find_random_movie_by_tags(
    client: &Client,
    cfg: &ServerConfig,
    match_genres: &[String],
    must_genres: &[String],
    exclude_genres: &[String],
    must_eras: &[String],
    must_acclaimed: bool,
    scope: &str, // "all" | "download" | "library"
    exclude_keys: &[String],
    library_candidates: Vec<crate::jellyfin::LibraryFinderCandidate>,
    tmdb_map: &HashMap<String, String>,
) -> Result<RandomMovieMatch, String> {
    let mut seed = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0x517C_C1B7_2722_0A95);

    let (mut candidates, required_matches) = collect_finder_candidates(
        client,
        cfg,
        match_genres,
        must_genres,
        exclude_genres,
        must_eras,
        must_acclaimed,
        scope,
        exclude_keys,
        library_candidates,
        tmdb_map,
        &mut seed,
    )
    .await;

    if candidates.is_empty() {
        return Err(if !exclude_keys.is_empty() {
            "No more unseen movies matched your strict rules — click Clear or loosen a ★ Must tag!".to_string()
        } else {
            "No movies matched all of your ★ Must / Era / 7.5+ rules — try loosening a ★ Must genre to Match.".to_string()
        });
    }

    let pool_count = candidates.len();
    seed ^= seed << 13;
    seed ^= seed >> 7;
    seed ^= seed << 17;
    let chosen_idx = pick_weighted_index(&candidates, required_matches, seed);
    let chosen = candidates.swap_remove(chosen_idx);

    Ok(enrich_finder_candidate(
        client,
        cfg,
        chosen,
        must_genres.to_vec(),
        match_genres.len(),
        required_matches,
        pool_count,
    )
    .await)
}

/// Deals up to `count` (default 8) unique movies matching the user's exact Match/Must/Exclude/Era/7.5+
/// rules for the head-to-head Showdown Bracket mini-game — builds the candidate pool ONCE and enriches
/// all contenders concurrently.
#[allow(clippy::too_many_arguments)]
pub async fn find_movie_bracket_by_tags(
    client: &Client,
    cfg: &ServerConfig,
    match_genres: &[String],
    must_genres: &[String],
    exclude_genres: &[String],
    must_eras: &[String],
    must_acclaimed: bool,
    scope: &str,
    count: usize,
    library_candidates: Vec<crate::jellyfin::LibraryFinderCandidate>,
    tmdb_map: &HashMap<String, String>,
) -> Result<Vec<RandomMovieMatch>, String> {
    let target = count.clamp(2, 8);
    let mut seed = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0x517C_C1B7_2722_0A95);

    let (mut candidates, required_matches) = collect_finder_candidates(
        client,
        cfg,
        match_genres,
        must_genres,
        exclude_genres,
        must_eras,
        must_acclaimed,
        scope,
        &[],
        library_candidates,
        tmdb_map,
        &mut seed,
    )
    .await;

    if candidates.len() < 2 {
        return Err("Not enough movies matched those strict rules to build a Showdown Bracket — try loosening a ★ Must filter!".to_string());
    }

    let pool_count = candidates.len();
    let pick_count = target.min(candidates.len());
    let mut selected = Vec::with_capacity(pick_count);
    for _ in 0..pick_count {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        let idx = pick_weighted_index(&candidates, required_matches, seed);
        selected.push(candidates.swap_remove(idx));
    }

    let cfg_arc = Arc::new(cfg.clone());
    let must_owned = must_genres.to_vec();
    let soft_total = match_genres.len();
    let mut set = JoinSet::new();
    for (order_idx, cand) in selected.into_iter().enumerate() {
        let c = client.clone();
        let cfg_ref = Arc::clone(&cfg_arc);
        let mg = must_owned.clone();
        set.spawn(async move {
            let enriched = enrich_finder_candidate(
                &c,
                &cfg_ref,
                cand,
                mg,
                soft_total,
                required_matches,
                pool_count,
            )
            .await;
            (order_idx, enriched)
        });
    }

    let mut ordered: Vec<(usize, RandomMovieMatch)> = Vec::with_capacity(pick_count);
    while let Some(joined) = set.join_next().await {
        if let Ok(item) = joined {
            ordered.push(item);
        }
    }
    ordered.sort_by_key(|(idx, _)| *idx);
    let picked: Vec<RandomMovieMatch> = ordered.into_iter().map(|(_, m)| m).collect();

    if picked.len() < 2 {
        return Err("Not enough movies matched those strict rules to build a Showdown Bracket — try loosening a ★ Must filter!".to_string());
    }
    Ok(picked)
}

pub async fn create_request(
    client: &Client,
    cfg: &ServerConfig,
    media_type: &str,
    tmdb_id: u64,
    is_4k: bool,
) -> Result<Value, String> {
    let base = normalize_base_url(&cfg.seerr_url);
    if base.is_empty() || !has_seerr_auth(cfg) {
        return Err("Seerr is not configured".to_string());
    }
    let body = if media_type == "tv" {
        serde_json::json!({
            "mediaType": "tv",
            "mediaId": tmdb_id,
            "seasons": "all",
            "is4k": is_4k,
        })
    } else {
        serde_json::json!({
            "mediaType": "movie",
            "mediaId": tmdb_id,
            "is4k": is_4k,
        })
    };

    let resp = apply_auth(client.post(format!("{base}/api/v1/request")), cfg)
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Failed to submit Seerr request: {e}"))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        return Err(format!("Seerr request rejected ({status}): {text}"));
    }

    let val = resp
        .json::<Value>()
        .await
        .map_err(|e| format!("Invalid Seerr request response: {e}"))?;
    let kind = if media_type == "tv" { "tv" } else { "movie" };
    tmdb_raw_cache()
        .lock()
        .await
        .remove(&format!("{base}|{kind}|{tmdb_id}"));
    Ok(val)
}
