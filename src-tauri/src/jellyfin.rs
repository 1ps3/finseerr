use crate::config::{normalize_base_url, ServerConfig};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;

const DEVICE_ID: &str = "finseerr-desktop-v1";
const CLIENT_NAME: &str = "FinSeerr";
const CLIENT_VERSION: &str = "0.1.0";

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
pub struct MediaItem {
    pub id: String,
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
    pub tmdb_map: std::collections::HashMap<String, String>,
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
    pub title: String,
    pub season_number: Option<u32>,
    pub episode_number: Option<u32>,
    pub poster_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackInfo {
    pub item_id: String,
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

fn parse_item(base: &str, token: &str, v: &Value) -> Option<MediaItem> {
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
        _ => "movie".to_string(),
    };

    let series_id = v.get("SeriesId").and_then(|x| x.as_str()).map(|s| s.to_string());
    let series_name = v.get("SeriesName").and_then(|x| x.as_str()).map(|s| s.to_string());
    let season_number = v.get("ParentIndexNumber").and_then(|x| x.as_u64()).map(|n| n as u32);
    let episode_number = v.get("IndexNumber").and_then(|x| x.as_u64()).map(|n| n as u32);

    let subtitle = if media_type == "episode" {
        let sn = series_name.clone().unwrap_or_default();
        match (season_number, episode_number) {
            (Some(s), Some(e)) => format!("{sn} · S{s:02}E{e:02}"),
            _ => sn,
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
        .and_then(|p| p.get("Tmdb").or_else(|| p.get("tmdb")))
        .and_then(|x| x.as_str())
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

    let poster_url = if has_primary {
        Some(format!(
            "{base}/Items/{id}/Images/Primary?fillWidth=340&quality=90&api_key={token}"
        ))
    } else if has_series_primary {
        series_id.as_ref().map(|sid| {
            format!("{base}/Items/{sid}/Images/Primary?fillWidth=340&quality=90&api_key={token}")
        })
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
    } else if has_parent_backdrop {
        series_id.as_ref().map(|sid| {
            format!("{base}/Items/{sid}/Images/Backdrop/0?maxWidth=1280&quality=85&api_key={token}")
        })
    } else {
        poster_url.clone()
    };

    Some(MediaItem {
        id,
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
    let resp = client
        .post(&url)
        .header("Authorization", auth_header(None))
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Failed to reach Jellyfin: {e}"))?;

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

    let server_name = client
        .get(format!("{base}/System/Info/Public"))
        .send()
        .await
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

pub async fn test_connection(client: &Client, cfg: &ServerConfig) -> Result<JellyfinStatus, String> {
    let base = normalize_base_url(&cfg.jellyfin_url);
    if base.is_empty() || cfg.jellyfin_token.trim().is_empty() {
        return Err("Configure Jellyfin URL and sign in (or provide an API key) first".to_string());
    }
    let resp = client
        .get(format!("{base}/System/Info"))
        .header("Authorization", auth_header(Some(&cfg.jellyfin_token)))
        .send()
        .await
        .map_err(|e| format!("Cannot connect to Jellyfin: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("Jellyfin returned HTTP {}", resp.status()));
    }
    let info: Value = resp
        .json()
        .await
        .map_err(|e| format!("Invalid Jellyfin system info: {e}"))?;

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
        username: cfg.jellyfin_username.clone(),
    })
}

pub async fn get_home(client: &Client, cfg: &ServerConfig) -> Result<JellyfinHomePayload, String> {
    let base = normalize_base_url(&cfg.jellyfin_url);
    let token = cfg.jellyfin_token.trim();
    let user_id = cfg.jellyfin_user_id.trim();
    if base.is_empty() || token.is_empty() || user_id.is_empty() {
        return Err("Jellyfin is not signed in yet".to_string());
    }
    let auth = auth_header(Some(token));

    // Fetch Continue Watching + a lightweight metadata-only TMDB ID index (no images/overviews)
    let resume_url = format!(
        "{base}/Users/{user_id}/Items/Resume?Limit=10&Recursive=true&Fields=ProviderIds&MediaTypes=Video"
    );
    let tmdb_index_url = format!(
        "{base}/Users/{user_id}/Items?Recursive=true&IncludeItemTypes=Movie,Series&Fields=ProviderIds&EnableImages=false&EnableUserData=false&Limit=2000"
    );

    let (r_res, idx_res) = tokio::join!(
        client.get(&resume_url).header("Authorization", &auth).send(),
        client.get(&tmdb_index_url).header("Authorization", &auth).send(),
    );

    let mut continue_watching = Vec::new();
    if let Ok(resp) = r_res {
        if resp.status().is_success() {
            if let Ok(val) = resp.json::<Value>().await {
                if let Some(arr) = val.get("Items").and_then(|x| x.as_array()) {
                    for v in arr {
                        if let Some(item) = parse_item(&base, token, v) {
                            continue_watching.push(item);
                        }
                    }
                }
            }
        }
    }

    let mut tmdb_map = std::collections::HashMap::new();
    if let Ok(resp) = idx_res {
        if resp.status().is_success() {
            if let Ok(val) = resp.json::<Value>().await {
                if let Some(arr) = val.get("Items").and_then(|x| x.as_array()) {
                    for v in arr {
                        let Some(id) = v.get("Id").and_then(|x| x.as_str()) else {
                            continue;
                        };
                        let mtype = match v.get("Type").and_then(|x| x.as_str()).unwrap_or("Movie") {
                            "Series" => "tv",
                            _ => "movie",
                        };
                        if let Some(tid) = v
                            .get("ProviderIds")
                            .and_then(|p| p.get("Tmdb").or_else(|| p.get("tmdb")))
                            .and_then(|x| x.as_str())
                        {
                            if !tid.is_empty() {
                                tmdb_map.insert(format!("{mtype}:{tid}"), id.to_string());
                            }
                        }
                    }
                }
            }
        }
    }

    Ok(JellyfinHomePayload {
        continue_watching,
        tmdb_map,
    })
}

pub async fn get_library_page(
    client: &Client,
    cfg: &ServerConfig,
    media_filter: &str,
    start_index: u32,
    limit: u32,
    genres: Option<&[String]>,
    sort_by: Option<&str>,
    unwatched_only: bool,
) -> Result<PaginatedMedia, String> {
    let base = normalize_base_url(&cfg.jellyfin_url);
    let token = cfg.jellyfin_token.trim();
    let user_id = cfg.jellyfin_user_id.trim();
    if base.is_empty() || token.is_empty() || user_id.is_empty() {
        return Err("Jellyfin is not signed in yet".to_string());
    }
    let include_types = match media_filter {
        "movie" => "Movie",
        "tv" => "Series",
        _ => "Movie,Series",
    };
    let page_limit = limit.clamp(12, 60);
    let (jf_sort, jf_order) = match sort_by.unwrap_or("recent") {
        "title" => ("SortName", "Ascending"),
        "year" => ("ProductionYear,SortName", "Descending"),
        "rating" => ("CommunityRating,SortName", "Descending"),
        _ => ("DateCreated,SortName", "Descending"),
    };

    let start_str = start_index.to_string();
    let limit_str = page_limit.to_string();
    let mut params: Vec<(&str, String)> = vec![
        ("Recursive", "true".to_string()),
        ("IncludeItemTypes", include_types.to_string()),
        ("Fields", "Overview,ProviderIds,Genres".to_string()),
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

    let mut items = Vec::new();
    if let Some(arr) = val.get("Items").and_then(|x| x.as_array()) {
        for v in arr {
            if let Some(item) = parse_item(&base, token, v) {
                items.push(item);
            }
        }
    }
    let loaded = start_index + (items.len() as u32);
    let has_more = !items.is_empty() && loaded < total_count;

    Ok(PaginatedMedia {
        items,
        total_count,
        has_more,
    })
}

pub async fn get_item_detail(
    client: &Client,
    cfg: &ServerConfig,
    item_id: &str,
) -> Result<JellyfinItemDetail, String> {
    let base = normalize_base_url(&cfg.jellyfin_url);
    let token = cfg.jellyfin_token.trim();
    let user_id = cfg.jellyfin_user_id.trim();
    if base.is_empty() || token.is_empty() || user_id.is_empty() {
        return Err("Jellyfin is not signed in".to_string());
    }
    let resp = client
        .get(format!("{base}/Users/{user_id}/Items/{item_id}"))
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

    let item = parse_item(&base, token, &v)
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
) -> Result<Vec<MediaItem>, String> {
    let base = normalize_base_url(&cfg.jellyfin_url);
    let token = cfg.jellyfin_token.trim();
    let user_id = cfg.jellyfin_user_id.trim();
    if base.is_empty() || token.is_empty() || user_id.is_empty() {
        return Ok(Vec::new());
    }
    let resp = client
        .get(format!("{base}/Users/{user_id}/Items"))
        .header("Authorization", auth_header(Some(token)))
        .query(&[
            ("searchTerm", query),
            ("Recursive", "true"),
            ("IncludeItemTypes", "Movie,Series"),
            ("Fields", "Overview,ProviderIds"),
            ("Limit", "40"),
        ])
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
            if let Some(item) = parse_item(&base, token, v) {
                out.push(item);
            }
        }
    }
    Ok(out)
}

pub async fn get_series_episodes(
    client: &Client,
    cfg: &ServerConfig,
    series_id: &str,
) -> Result<Vec<MediaItem>, String> {
    let base = normalize_base_url(&cfg.jellyfin_url);
    let token = cfg.jellyfin_token.trim();
    let user_id = cfg.jellyfin_user_id.trim();
    if base.is_empty() || token.is_empty() || user_id.is_empty() {
        return Err("Jellyfin is not connected".to_string());
    }
    let resp = client
        .get(format!("{base}/Shows/{series_id}/Episodes"))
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
    let mut out = Vec::new();
    if let Some(arr) = val.get("Items").and_then(|x| x.as_array()) {
        for v in arr {
            if let Some(item) = parse_item(&base, token, v) {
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
    max_bitrate_bps: Option<u64>,
    audio_stream_index: Option<u32>,
    burn_subtitle_index: Option<u32>,
    force_transcode: bool,
    preferred_audio_lang: &str,
) -> Result<PlaybackInfo, String> {
    let base = normalize_base_url(&cfg.jellyfin_url);
    let token = cfg.jellyfin_token.trim();
    let user_id = cfg.jellyfin_user_id.trim();
    if base.is_empty() || token.is_empty() || user_id.is_empty() {
        return Err("Jellyfin is not signed in".to_string());
    }

    let resp = client
        .get(format!("{base}/Users/{user_id}/Items/{item_id}"))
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
            .query(&[("UserId", user_id), ("SeriesId", item_id), ("Limit", "1")])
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
                        max_bitrate_bps,
                        audio_stream_index,
                        burn_subtitle_index,
                        force_transcode,
                        preferred_audio_lang,
                    ))
                    .await;
                }
            }
        }
        let eps = get_series_episodes(client, cfg, item_id).await?;
        if let Some(first) = eps.first() {
            return Box::pin(get_playback_info(
                client,
                cfg,
                &first.id,
                max_bitrate_bps,
                audio_stream_index,
                burn_subtitle_index,
                force_transcode,
                preferred_audio_lang,
            ))
            .await;
        }
        return Err("No playable episodes found for this series".to_string());
    }

    let parsed = parse_item(&base, token, &item_val)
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
            let lang = st
                .get("DisplayLanguage")
                .or_else(|| st.get("Language"))
                .and_then(|x| x.as_str())
                .unwrap_or("Unknown")
                .to_string();
            let display_title = st
                .get("DisplayTitle")
                .or_else(|| st.get("Title"))
                .and_then(|x| x.as_str())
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
    let requires_audio_remux = audio_tracks.len() > 1
        && selected_audio_index.is_some()
        && (selected_audio_index != file_default_audio_idx || selected_audio_index != first_audio_idx);

    let max_bitrate = max_bitrate_bps
        .unwrap_or_else(|| (cfg.max_bitrate_mbps.max(4) as u64) * 1_000_000)
        .max(500_000);

    // Call Jellyfin's official PlaybackInfo endpoint with query params + DeviceProfile
    let direct_play_profiles = if force_transcode || burn_subtitle_index.is_some() || requires_audio_remux {
        serde_json::json!([])
    } else {
        serde_json::json!([
            {
                "Container": "mp4,m4v",
                "Type": "Video",
                "VideoCodec": "h264,av1,vp9",
                "AudioCodec": "aac,mp3,opus,flac"
            },
            {
                "Container": "webm",
                "Type": "Video",
                "VideoCodec": "vp8,vp9,av1",
                "AudioCodec": "opus,vorbis"
            }
        ])
    };

    let profile_body = serde_json::json!({
        "UserId": user_id,
        "MaxStreamingBitrate": max_bitrate,
        "AutoOpenLiveStream": true,
        "AudioStreamIndex": selected_audio_index,
        "SubtitleStreamIndex": burn_subtitle_index,
        "EnableDirectPlay": !(force_transcode || burn_subtitle_index.is_some() || requires_audio_remux),
        "EnableDirectStream": !(force_transcode || burn_subtitle_index.is_some() || requires_audio_remux),
        "DeviceProfile": {
            "Name": "FinSeerr Desktop WebView2",
            "MaxStreamingBitrate": max_bitrate,
            "MaxStaticBitrate": max_bitrate,
            "DirectPlayProfiles": direct_play_profiles,
            "TranscodingProfiles": [
                {
                    "Container": "ts",
                    "Type": "Video",
                    "AudioCodec": "aac,mp3",
                    "VideoCodec": "h264",
                    "Context": "Streaming",
                    "Protocol": "hls",
                    "MaxAudioChannels": "2",
                    "MinSegments": 1,
                    "BreakOnNonKeyFrames": true
                }
            ],
            "SubtitleProfiles": [
                { "Format": "vtt", "Method": "External" },
                { "Format": "srt", "Method": "External" },
                { "Format": "subrip", "Method": "External" },
                { "Format": "ass", "Method": "External" },
                { "Format": "ssa", "Method": "External" },
                { "Format": "pgssub", "Method": "Encode" },
                { "Format": "dvdsub", "Method": "Encode" },
                { "Format": "dvbsub", "Method": "Encode" }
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

    let pb_resp = client
        .post(format!("{base}/Items/{item_id}/PlaybackInfo"))
        .header("Authorization", auth_header(Some(token)))
        .query(&pb_query)
        .json(&profile_body)
        .send()
        .await
        .ok();

    let pb_val: Option<Value> = match pb_resp {
        Some(r) if r.status().is_success() => r.json::<Value>().await.ok(),
        _ => None,
    };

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

    let direct_url = format!(
        "{base}/Videos/{item_id}/stream?static=true&MediaSourceId={media_source_id}&api_key={token}"
    );

    let mut fallback_hls = format!(
        "{base}/Videos/{item_id}/master.m3u8?MediaSourceId={media_source_id}&DeviceId={DEVICE_ID}&PlaySessionId={play_session_id}&api_key={token}&VideoCodec=h264&AudioCodec=aac,mp3&MaxStreamingBitrate={max_bitrate}&TranscodingMaxAudioChannels=2&SegmentContainer=ts&MinSegments=1&BreakOnNonKeyFrames=true"
    );
    if let Some(aidx) = selected_audio_index {
        fallback_hls.push_str(&format!("&AudioStreamIndex={aidx}"));
    }
    if let Some(sidx) = burn_subtitle_index {
        fallback_hls.push_str(&format!("&SubtitleStreamIndex={sidx}&SubtitleMethod=Encode"));
    }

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

    // Guarantee that hls_url explicitly sets AudioStreamIndex={selected_audio_index}
    if let Some(aidx) = selected_audio_index {
        if let Ok(mut parsed_url) = reqwest::Url::parse(&hls_url) {
            let pairs: Vec<(String, String)> = parsed_url
                .query_pairs()
                .filter(|(k, _)| !k.eq_ignore_ascii_case("AudioStreamIndex"))
                .map(|(k, v)| (k.into_owned(), v.into_owned()))
                .collect();
            {
                let mut qp = parsed_url.query_pairs_mut();
                qp.clear();
                for (k, v) in pairs {
                    qp.append_pair(&k, &v);
                }
                qp.append_pair("AudioStreamIndex", &aidx.to_string());
            }
            hls_url = parsed_url.into();
        }
    }

    let (stream_url, is_hls, play_mode_label) = if supports_direct_play {
        (direct_url.clone(), false, "Direct Play".to_string())
    } else {
        let mbps = (max_bitrate as f64) / 1_000_000.0;
        (hls_url.clone(), true, format!("HLS · {mbps:.0} Mbps"))
    };

    let runtime_seconds = first_source
        .and_then(|s| s.get("RunTimeTicks"))
        .and_then(|x| x.as_u64())
        .or(parsed.runtime_ticks)
        .unwrap_or(0) as f64
        / 10_000_000.0;
    let resume_seconds = parsed.playback_position_ticks as f64 / 10_000_000.0;

    // Extract Jellyfin Chapters (scene change markers) for scrubber notches & Ice Cream Break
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

    // Detect Intro / Credits windows from Jellyfin Chapters AND optional Jellyfin 10.10+ MediaSegments
    let mut intro_start_seconds: Option<f64> = None;
    let mut intro_end_seconds: Option<f64> = None;
    let mut credits_start_seconds: Option<f64> = None;

    for (i, ch) in chapters.iter().enumerate() {
        let low = ch.name.trim().to_ascii_lowercase();
        let next_start = chapters
            .get(i + 1)
            .map(|c| c.start_seconds)
            .unwrap_or(runtime_seconds);
        let is_intro = low == "intro"
            || low == "opening"
            || low == "op"
            || low.contains("opening credits")
            || low.contains("opening theme")
            || low.contains("title sequence")
            || low.starts_with("intro ");
        if is_intro && intro_start_seconds.is_none() && next_start > ch.start_seconds + 8.0 && (next_start - ch.start_seconds) <= 210.0 {
            intro_start_seconds = Some(ch.start_seconds);
            intro_end_seconds = Some(next_start);
        }
        let is_credits = low == "credits"
            || low == "outro"
            || low == "ed"
            || low.contains("end credits")
            || low.contains("closing credits")
            || low.contains("ending theme");
        if is_credits && ch.start_seconds > runtime_seconds * 0.65 && credits_start_seconds.is_none() {
            credits_start_seconds = Some(ch.start_seconds);
        }
    }

    // Optional Jellyfin 10.10+ MediaSegments lookup (silently ignored on older servers)
    if intro_start_seconds.is_none() || credits_start_seconds.is_none() {
        if let Ok(seg_resp) = client
            .get(format!("{base}/MediaSegments/{}", parsed.id))
            .header("Authorization", auth_header(Some(token)))
            .send()
            .await
        {
            if seg_resp.status().is_success() {
                if let Ok(seg_val) = seg_resp.json::<Value>().await {
                    if let Some(arr) = seg_val.get("Items").and_then(|a| a.as_array()) {
                        for seg in arr {
                            let stype = seg.get("Type").and_then(|x| x.as_str()).unwrap_or("");
                            let st = seg.get("StartTicks").and_then(|x| x.as_u64()).unwrap_or(0) as f64 / 10_000_000.0;
                            let en = seg.get("EndTicks").and_then(|x| x.as_u64()).unwrap_or(0) as f64 / 10_000_000.0;
                            if stype.eq_ignore_ascii_case("Intro") && en > st + 5.0 {
                                intro_start_seconds = Some(st);
                                intro_end_seconds = Some(en);
                            } else if stype.eq_ignore_ascii_case("Outro") && st > 30.0 {
                                credits_start_seconds = Some(st);
                            }
                        }
                    }
                }
            }
        }
    }

    // If playing an Episode, resolve the immediate Next Episode in the same series for Up Next countdown
    let mut next_episode: Option<NextEpisodeInfo> = None;
    if parsed.media_type == "episode" {
        if let Some(ref sid) = parsed.series_id {
            if let Ok(eps) = get_series_episodes(client, cfg, sid).await {
                if let Some(pos) = eps.iter().position(|e| e.id == parsed.id) {
                    if let Some(nxt) = eps.get(pos + 1) {
                        next_episode = Some(NextEpisodeInfo {
                            id: nxt.id.clone(),
                            title: nxt.title.clone(),
                            season_number: nxt.season_number,
                            episode_number: nxt.episode_number,
                            poster_url: nxt.poster_url.clone(),
                        });
                    }
                }
            }
        }
    }

    Ok(PlaybackInfo {
        item_id: parsed.id,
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
) -> Result<String, String> {
    let base = normalize_base_url(&cfg.jellyfin_url);
    let token = cfg.jellyfin_token.trim();
    if base.is_empty() || token.is_empty() {
        return Err("Jellyfin is not signed in".to_string());
    }
    let url = format!(
        "{base}/Videos/{item_id}/{media_source_id}/Subtitles/{subtitle_index}/0/Stream.vtt?api_key={token}"
    );
    let resp = client
        .get(&url)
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
) -> Result<(), String> {
    let base = normalize_base_url(&cfg.jellyfin_url);
    let token = cfg.jellyfin_token.trim();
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
    let base = normalize_base_url(&cfg.jellyfin_url);
    let token = cfg.jellyfin_token.trim();
    let user_id = cfg.jellyfin_user_id.trim();
    if base.is_empty() || token.is_empty() || user_id.is_empty() {
        return Ok(Vec::new());
    }
    let years = format!(
        "{},{},{}",
        target_year.saturating_sub(1).max(1950),
        target_year,
        target_year + 1
    );
    let resp = client
        .get(format!("{base}/Users/{user_id}/Items"))
        .header("Authorization", auth_header(Some(token)))
        .query(&[
            ("Recursive", "true"),
            ("IncludeItemTypes", "Movie"),
            ("Years", years.as_str()),
            ("Fields", "RemoteTrailers,Overview,ProviderIds"),
            ("Limit", "40"),
        ])
        .send()
        .await
        .map_err(|e| format!("Jellyfin era trailers failed: {e}"))?;
    if !resp.status().is_success() {
        return Ok(Vec::new());
    }
    let val: Value = resp.json().await.unwrap_or(Value::Null);
    let mut out = Vec::new();
    if let Some(arr) = val.get("Items").and_then(|a| a.as_array()) {
        for v in arr {
            let id = v.get("Id").and_then(|x| x.as_str()).unwrap_or("");
            if id.is_empty() || Some(id) == exclude_item_id {
                continue;
            }
            let parsed = parse_item(&base, token, v);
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
                    let fallback_keys: Vec<String> = iter.take(3).map(|(_, _, k)| k).collect();
                    out.push(crate::seerr::CinemaTrailerItem {
                        title: title.clone(),
                        year: yr.clone(),
                        trailer_name: tname,
                        youtube_key: key.clone(),
                        youtube_url: format!("https://www.youtube.com/watch?v={key}"),
                        fallback_keys,
                        tmdb_id: parsed.as_ref().and_then(|p| p.tmdb_id),
                        jellyfin_media_id: Some(id.to_string()),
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
) -> (Vec<LibraryFinderCandidate>, std::collections::HashMap<String, String>) {
    let base = normalize_base_url(&cfg.jellyfin_url);
    let token = cfg.jellyfin_token.trim();
    let user_id = cfg.jellyfin_user_id.trim();
    let mut out = Vec::new();
    let mut tmdb_map = std::collections::HashMap::new();
    if base.is_empty() || token.is_empty() || user_id.is_empty() {
        return (out, tmdb_map);
    }

    let resp = client
        .get(format!("{base}/Users/{user_id}/Items"))
        .header("Authorization", auth_header(Some(token)))
        .query(&[
            ("Recursive", "true"),
            ("IncludeItemTypes", "Movie"),
            ("Fields", "Genres,Overview,ProviderIds"),
            ("SortBy", "Random"),
            ("Limit", "160"),
        ])
        .send()
        .await;

    if let Ok(r) = resp {
        if r.status().is_success() {
            if let Ok(val) = r.json::<Value>().await {
                if let Some(arr) = val.get("Items").and_then(|a| a.as_array()) {
                    for v in arr {
                        if let Some(parsed) = parse_item(&base, token, v) {
                            if let Some(tid) = parsed.tmdb_id {
                                tmdb_map.insert(format!("movie:{tid}"), parsed.id.clone());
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
                            out.push(LibraryFinderCandidate {
                                id: parsed.id,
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
    (out, tmdb_map)
}

pub async fn report_progress(
    client: &Client,
    cfg: &ServerConfig,
    item_id: &str,
    media_source_id: &str,
    position_seconds: f64,
    is_paused: bool,
    event: &str,
) -> Result<(), String> {
    let base = normalize_base_url(&cfg.jellyfin_url);
    let token = cfg.jellyfin_token.trim();
    if base.is_empty() || token.is_empty() {
        return Ok(());
    }
    let endpoint = match event {
        "start" => format!("{base}/Sessions/Playing"),
        "stop" => format!("{base}/Sessions/Playing/Stopped"),
        _ => format!("{base}/Sessions/Playing/Progress"),
    };
    let ticks = (position_seconds.max(0.0) * 10_000_000.0) as u64;
    let body = serde_json::json!({
        "ItemId": item_id,
        "MediaSourceId": media_source_id,
        "PositionTicks": ticks,
        "IsPaused": is_paused,
        "PlayMethod": "DirectStream",
    });

    let _ = client
        .post(&endpoint)
        .header("Authorization", auth_header(Some(token)))
        .json(&body)
        .send()
        .await;
    Ok(())
}
