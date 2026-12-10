use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;
use tauri::{AppHandle, Manager};
use tokio::process::Command as TokioCommand;
use tokio::sync::Mutex;
use tokio::task::JoinSet;

const YTDLP_WIN_URL: &str = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe";
const YTDLP_MAC_URL: &str = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_macos";
const YTDLP_UNIX_URL: &str = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp";
const FORMAT_SELECTOR: &str = "bestvideo[width<=1920][height>=720][vcodec^=avc1]+bestaudio[ext=m4a]/bestvideo[width<=1920][vcodec^=avc1]+bestaudio/bestvideo[width<=1920]+bestaudio/best[width<=1920]/best";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedTrailerStream {
    pub youtube_key: String,
    pub video_url: String,
    pub audio_url: Option<String>,
    pub quality_label: String,
    pub source_channel: Option<String>,
    pub source_tier: u8,
}

static STREAM_CACHE: OnceLock<Mutex<HashMap<String, (std::time::Instant, ResolvedTrailerStream)>>> =
    OnceLock::new();
static PROVISION_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn cache() -> &'static Mutex<HashMap<String, (std::time::Instant, ResolvedTrailerStream)>> {
    STREAM_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn validate_youtube_key(key: &str) -> Result<&str, String> {
    let trimmed = key.trim();
    if trimmed.is_empty() || trimmed.len() > 20 {
        return Err("Invalid trailer video key".to_string());
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err("Invalid characters in trailer video key".to_string());
    }
    Ok(trimmed)
}

fn has_word_token(low: &str, token: &str) -> bool {
    low.split(|c: char| !c.is_ascii_alphanumeric())
        .any(|w| w == token)
}

/// Detects Sign Language (ASL / BSL / Auslan), Audio Description (AD / DVS),
/// Vertical/Shorts, Fan-Made/Concept, Reaction/Breakdown, or Foreign-Dubbed trailer variants.
pub fn is_undesired_trailer_variant(title: &str, description_head: &str) -> bool {
    let t = title.to_ascii_lowercase();
    let d = description_head.to_ascii_lowercase();

    // 1. Sign Language variants (checked in both title and opening description lines!)
    const SIGN_PHRASES: &[&str] = &[
        "sign language",
        "american sign",
        "british sign",
        "australian sign",
        "auslan",
        "signed trailer",
        "signed version",
        "with asl",
        "asl version",
        "asl trailer",
        "(asl)",
        "[asl]",
        "- asl",
        "| asl",
    ];
    for p in SIGN_PHRASES {
        if t.contains(p) || d.contains(p) {
            return true;
        }
    }
    if has_word_token(&t, "asl") || has_word_token(&t, "bsl") || has_word_token(&d, "asl") {
        return true;
    }

    // 2. Audio Description / Descriptive Video / Open-Caption variants
    // (Never match bare word "ad" so titles like "Ad Astra" are completely safe!)
    const AD_PHRASES: &[&str] = &[
        "audio description",
        "descriptive audio",
        "described video",
        "audio-described",
        "audio described",
        "open caption",
        "open-caption",
        "(ad)",
        "[ad]",
        "with ad",
        "- ad version",
        "ad trailer",
    ];
    for p in AD_PHRASES {
        if t.contains(p) || d.contains(p) {
            return true;
        }
    }
    if has_word_token(&t, "dvs") {
        return true;
    }

    // 3. Vertical / Shorts / Fan-made / Parody / Reaction / Foreign Dubs (title check)
    const JUNK_TITLE_PHRASES: &[&str] = &[
        "#shorts",
        "vertical trailer",
        "vertical video",
        "fan made",
        "fan-made",
        "fan trailer",
        "concept trailer",
        "ai trailer",
        "parody",
        "honest trailer",
        "pitch meeting",
        "trailer reaction",
        "trailer breakdown",
        "ending explained",
        "hindi trailer",
        "tamil trailer",
        "telugu trailer",
        "hindi dubbed",
        "dublado",
        "legendado",
        "tráiler",
        "bande-annonce",
        "bande annonce",
    ];
    for p in JUNK_TITLE_PHRASES {
        if t.contains(p) {
            return true;
        }
    }
    if has_word_token(&t, "vertical") || has_word_token(&t, "reaction") || has_word_token(&t, "recap") {
        return true;
    }

    false
}

/// Scores a TMDB / Jellyfin `relatedVideos` entry so clean official theatrical trailers always beat
/// secondary promos, unlabeled uploads, and teasers — and rejects ASL / AD / gimmick variants (`None`).
pub fn score_metadata_trailer_entry(
    name: &str,
    video_type: &str,
    is_official_flag: Option<bool>,
    size_height: Option<u64>,
) -> Option<i32> {
    if !video_type.is_empty()
        && !video_type.eq_ignore_ascii_case("Trailer")
        && !video_type.eq_ignore_ascii_case("Teaser")
    {
        return None;
    }
    if is_undesired_trailer_variant(name, "") {
        return None;
    }

    let low = name.trim().to_ascii_lowercase();
    let is_trailer = video_type.is_empty() || video_type.eq_ignore_ascii_case("Trailer");
    let mut score: i32 = if is_trailer { 400 } else { 150 };

    match is_official_flag {
        Some(true) => score += 220,
        Some(false) => score -= 140,
        None => {}
    }

    if low.contains("official") {
        score += 180;
    }

    // Prefer main theatrical "Official Trailer" over late marketing cuts ("Final", "Tickets on Sale", "TV Spot")
    if low == "official trailer"
        || low == "official us trailer"
        || low == "official trailer 1"
        || low == "main trailer"
        || low == "theatrical trailer"
    {
        score += 140;
    } else if low.contains("official trailer") {
        score += 90;
    } else if low == "trailer" || low == "us trailer" {
        score += 45;
    }

    if low.contains("tv spot")
        || low.contains("big game")
        || low.contains("tickets")
        || low.contains("now playing")
        || low.contains("in theaters")
        || low.contains("featurette")
        || low.contains("clip")
        || low.contains("sneak peek")
        || low.contains("announce")
    {
        score -= 190;
    }

    if low.contains("teaser") {
        score -= 80;
    }
    if low.contains("international") || low.contains("uk trailer") {
        score -= 25;
    }

    if let Some(sz) = size_height {
        if sz >= 1080 {
            score += 40;
        } else if sz < 720 {
            score -= 60;
        }
    }

    Some(score)
}

/// Classifies a YouTube channel into:
/// - Tier 1: Official First-Party Film Studio / Distributor / Streamer
/// - Tier 2: Reputable Established Trailer Channel ("less official" trusted aggregators or verified film channels)
/// - Tier 3: Random / Unverified General YouTube Channel (last-resort fallback)
pub fn classify_youtube_channel_tier(channel: &str, uploader_id: &str, is_verified: bool) -> u8 {
    let ch = channel.trim().to_ascii_lowercase();
    let up = uploader_id.trim().trim_start_matches('@').to_ascii_lowercase();

    const OFFICIAL_STUDIOS: &[&str] = &[
        "warner bros",
        "warnerbros",
        "universal pictures",
        "universalpictures",
        "sony pictures",
        "sonypictures",
        "walt disney",
        "disney",
        "pixar",
        "marvel entertainment",
        "marvel",
        "20th century studios",
        "20thcenturystudios",
        "foxsearchlight",
        "searchlight pictures",
        "searchlightpictures",
        "paramount pictures",
        "paramountmovies",
        "paramount plus",
        "a24",
        "lionsgate",
        "neon",
        "focus features",
        "focusfeatures",
        "amazon mgm",
        "metro-goldwyn-mayer",
        "mgm",
        "netflix",
        "apple tv",
        "appletv",
        "prime video",
        "primevideo",
        "peacock",
        "hulu",
        "max",
        "hbo",
        "dreamworks",
        "illumination",
        "blumhouse",
        "lucasfilm",
        "star wars",
        "dc",
        "dcofficial",
        "studiocanal",
        "ifc films",
        "bleecker street",
        "mubi",
        "gkids",
        "toho",
        "crunchyroll",
        "miramax",
        "annapurna",
        "stxfilms",
        "legendary",
        "angel studios",
        "britannia",
        "pathé",
        "pathe",
        "eone",
        "elevation pictures",
        "madman",
        "roadshow",
        "transmission films",
    ];

    // Check Trusted Aggregators BEFORE Official Studios if channel name mixes words (e.g. "Rotten Tomatoes")
    const TRUSTED_AGGREGATORS: &[&str] = &[
        "rotten tomatoes",
        "rottentomatoes",
        "movieclips",
        "fandango",
        "kinocheck",
        "ign",
        "joblo",
        "filmselect",
        "one media",
        "onemedia",
        "imdb",
        "amc theatres",
        "regal",
        "odeon",
        "flicks and the city",
        "hdcliptrailers",
        "fresh movie trailers",
    ];

    for agg in TRUSTED_AGGREGATORS {
        if ch.contains(agg) || up.contains(&agg.replace(' ', "")) {
            return 2;
        }
    }

    for st in OFFICIAL_STUDIOS {
        let compact = st.replace(' ', "");
        if *st == "dc" || *st == "max" || *st == "mgm" || *st == "a24" || *st == "hbo" || *st == "neon" {
            if ch == *st || up == *st || has_word_token(&ch, st) {
                return 1;
            }
        } else if ch.contains(st) || (!compact.is_empty() && up.contains(&compact)) {
            return 1;
        }
    }

    if is_verified
        && (ch.contains("pictures")
            || ch.contains("studios")
            || ch.contains("films")
            || ch.contains("entertainment")
            || ch.contains("cinema"))
    {
        return 1;
    }

    if is_verified || ch.contains("trailers") {
        return 2;
    }

    3
}

async fn ensure_ytdlp_binary(app: &AppHandle, http: &Client) -> Result<PathBuf, String> {
    let _guard = PROVISION_LOCK.get_or_init(|| Mutex::new(())).lock().await;

    let bin_dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("Failed to resolve app data directory: {e}"))?
        .join("bin");
    let _ = std::fs::create_dir_all(&bin_dir);

    let bin_name = if cfg!(target_os = "windows") {
        "yt-dlp.exe"
    } else {
        "yt-dlp"
    };
    let bin_path = bin_dir.join(bin_name);
    if bin_path.exists() {
        if let Ok(meta) = std::fs::metadata(&bin_path) {
            if meta.len() > 1_000_000 {
                return Ok(bin_path);
            }
        }
    }

    let dl_url = if cfg!(target_os = "windows") {
        YTDLP_WIN_URL
    } else if cfg!(target_os = "macos") {
        YTDLP_MAC_URL
    } else {
        YTDLP_UNIX_URL
    };

    let resp = http
        .get(dl_url)
        .timeout(Duration::from_secs(90))
        .send()
        .await
        .map_err(|e| format!("Failed to download trailer helper: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Trailer helper download HTTP {}", resp.status()));
    }
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("Failed reading trailer helper bytes: {e}"))?;

    if bytes.len() <= 1_000_000 {
        return Err("Downloaded trailer helper binary is unexpectedly small".to_string());
    }
    #[cfg(target_os = "windows")]
    if !(bytes.len() >= 2 && bytes[0] == b'M' && bytes[1] == b'Z') {
        return Err("Downloaded trailer helper is not a valid Windows executable".to_string());
    }
    #[cfg(unix)]
    {
        let valid_magic = bytes.starts_with(b"\x7fELF")
            || bytes.starts_with(b"#!")
            || bytes.starts_with(&[0xCF, 0xFA, 0xED, 0xFE])
            || bytes.starts_with(&[0xCE, 0xFA, 0xED, 0xFE])
            || bytes.starts_with(&[0xCA, 0xFE, 0xBA, 0xBE]);
        if !valid_magic {
            return Err("Downloaded trailer helper has invalid binary header".to_string());
        }
    }

    let tmp_path = bin_dir.join(format!("{bin_name}.tmp"));
    let bin_path_clone = bin_path.clone();
    tokio::task::spawn_blocking(move || -> Result<(), String> {
        {
            let mut f = std::fs::File::create(&tmp_path)
                .map_err(|e| format!("Failed creating trailer helper file: {e}"))?;
            f.write_all(&bytes)
                .map_err(|e| format!("Failed writing trailer helper: {e}"))?;
            let _ = f.sync_all();
        }

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            if let Ok(meta) = std::fs::metadata(&tmp_path) {
                let mut perms = meta.permissions();
                perms.set_mode(0o755);
                let _ = std::fs::set_permissions(&tmp_path, perms);
            }
        }

        std::fs::rename(&tmp_path, &bin_path_clone)
            .map_err(|e| format!("Failed finalizing trailer helper binary: {e}"))?;
        Ok(())
    })
    .await
    .map_err(|e| format!("Trailer helper write join error: {e}"))??;

    Ok(bin_path)
}

#[derive(Debug, Clone)]
struct ProbedYoutubeStream {
    key: String,
    video_url: String,
    audio_url: Option<String>,
    channel: String,
    tier: u8,
    height: u64,
    is_undesired: bool,
    is_vertical: bool,
}

fn quality_label_for_height(height: u64) -> String {
    match height {
        2160.. => "2160p 4K".to_string(),
        1440..=2159 => "1440p QHD".to_string(),
        1080..=1439 => "1080p HD".to_string(),
        720..=1079 => "720p HD".to_string(),
        480..=719 => "480p SD".to_string(),
        1..=479 => format!("{height}p SD"),
        _ => "1080p HD".to_string(),
    }
}

async fn run_ytdlp_hidden(ytdlp_path: &Path, args: &[&str]) -> Result<String, String> {
    let mut cmd = TokioCommand::new(ytdlp_path);
    cmd.args(args).kill_on_drop(true);

    #[cfg(target_os = "windows")]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let out = tokio::time::timeout(Duration::from_secs(18), cmd.output())
        .await
        .map_err(|_| "Trailer stream extractor timed out".to_string())?
        .map_err(|e| format!("Failed to invoke trailer stream extractor: {e}"))?;

    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        return Err(format!("Trailer unavailable: {}", stderr.trim()));
    }

    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

async fn probe_single_youtube_key(
    ytdlp_path: &Path,
    key: &str,
) -> Result<ProbedYoutubeStream, String> {
    let watch_url = format!("https://www.youtube.com/watch?v={key}");
    let raw = run_ytdlp_hidden(
        ytdlp_path,
        &[
            "--no-playlist",
            "--no-warnings",
            "-f",
            FORMAT_SELECTOR,
            "-J",
            &watch_url,
        ],
    )
    .await?;

    let info: Value = serde_json::from_str(&raw)
        .map_err(|e| format!("Failed parsing trailer stream metadata: {e}"))?;

    let yt_title = info.get("title").and_then(|x| x.as_str()).unwrap_or("");
    let desc_full = info.get("description").and_then(|x| x.as_str()).unwrap_or("");
    let desc_head: String = desc_full.chars().take(260).collect();

    let channel = info
        .get("channel")
        .and_then(|x| x.as_str())
        .filter(|s| !s.is_empty())
        .or_else(|| info.get("uploader").and_then(|x| x.as_str()))
        .unwrap_or("")
        .to_string();
    let uploader_id = info
        .get("uploader_id")
        .and_then(|x| x.as_str())
        .unwrap_or("");
    let is_verified = info
        .get("channel_is_verified")
        .and_then(|x| x.as_bool())
        .unwrap_or(false);

    let mut video_url = String::new();
    let mut audio_url: Option<String> = None;
    let mut width = info.get("width").and_then(|x| x.as_u64()).unwrap_or(1920);
    let mut height = info.get("height").and_then(|x| x.as_u64()).unwrap_or(1080);

    if let Some(req_fmts) = info.get("requested_formats").and_then(|x| x.as_array()) {
        for f in req_fmts {
            let Some(u) = f.get("url").and_then(|x| x.as_str()) else {
                continue;
            };
            if !(u.starts_with("https://") || u.starts_with("http://")) {
                continue;
            }
            let vc = f.get("vcodec").and_then(|x| x.as_str()).unwrap_or("none");
            let ac = f.get("acodec").and_then(|x| x.as_str()).unwrap_or("none");
            if vc != "none" && video_url.is_empty() {
                video_url = u.to_string();
                if let Some(w) = f.get("width").and_then(|x| x.as_u64()) {
                    width = w;
                }
                if let Some(h) = f.get("height").and_then(|x| x.as_u64()) {
                    height = h;
                }
            } else if ac != "none" && audio_url.is_none() {
                audio_url = Some(u.to_string());
            }
        }
    }

    if video_url.is_empty() {
        if let Some(u) = info.get("url").and_then(|x| x.as_str()) {
            if u.starts_with("https://") || u.starts_with("http://") {
                video_url = u.to_string();
            }
        }
    }

    if video_url.is_empty() {
        return Err("No playable stream URLs returned for trailer".to_string());
    }

    let tier = classify_youtube_channel_tier(&channel, uploader_id, is_verified);
    let is_undesired = is_undesired_trailer_variant(yt_title, &desc_head);
    let is_vertical = height > width;

    Ok(ProbedYoutubeStream {
        key: key.to_string(),
        video_url,
        audio_url,
        channel,
        tier,
        height,
        is_undesired,
        is_vertical,
    })
}

/// Searches YouTube for `"{title} ({year}) Official Trailer"` and returns candidate video IDs
/// strictly ordered by:
///   Tier 1 (Official Studio Channel) -> Tier 2 (Reputable Trailer Channel) -> Tier 3 (General Fallback),
/// automatically excluding Sign Language / ASL / Audio Description / Shorts / Fan-made videos.
async fn search_ranked_youtube_trailer_keys(
    ytdlp_path: &Path,
    movie_title: &str,
    movie_year: Option<&str>,
    already_tried: &HashSet<String>,
) -> Vec<String> {
    let clean_title: String = movie_title
        .chars()
        .filter(|c| !c.is_control() && *c != '"')
        .take(90)
        .collect();
    if clean_title.trim().is_empty() {
        return Vec::new();
    }
    let yr_part = movie_year
        .map(|y| y.trim())
        .filter(|y| y.len() == 4 && y.chars().all(|c| c.is_ascii_digit()))
        .unwrap_or("");
    let search_arg = if yr_part.is_empty() {
        format!("ytsearch7:{} official trailer", clean_title.trim())
    } else {
        format!("ytsearch7:{} {} official trailer", clean_title.trim(), yr_part)
    };

    let Ok(raw) = run_ytdlp_hidden(
        ytdlp_path,
        &[
            "--flat-playlist",
            "--no-warnings",
            "-J",
            &search_arg,
        ],
    )
    .await
    else {
        return Vec::new();
    };

    let Ok(val) = serde_json::from_str::<Value>(&raw) else {
        return Vec::new();
    };
    let Some(entries) = val.get("entries").and_then(|x| x.as_array()) else {
        return Vec::new();
    };

    let title_low = clean_title.trim().to_ascii_lowercase();
    let mut scored: Vec<(u8, i32, String)> = Vec::new();

    for entry in entries {
        let Some(id) = entry.get("id").and_then(|x| x.as_str()) else {
            continue;
        };
        if validate_youtube_key(id).is_err() || already_tried.contains(id) {
            continue;
        }
        let etitle = entry.get("title").and_then(|x| x.as_str()).unwrap_or("");
        let edesc = entry.get("description").and_then(|x| x.as_str()).unwrap_or("");
        if is_undesired_trailer_variant(etitle, edesc) {
            continue;
        }

        // Ignore clips < 28s (bumpers/teasers) or > 330s (compilations/reviews)
        if let Some(dur) = entry.get("duration").and_then(|x| x.as_f64()) {
            if !(28.0..=330.0).contains(&dur) {
                continue;
            }
        }

        let channel = entry
            .get("channel")
            .and_then(|x| x.as_str())
            .filter(|s| !s.is_empty())
            .or_else(|| entry.get("uploader").and_then(|x| x.as_str()))
            .unwrap_or("");
        let uploader_id = entry
            .get("uploader_id")
            .and_then(|x| x.as_str())
            .unwrap_or("");
        let verified = entry
            .get("channel_is_verified")
            .and_then(|x| x.as_bool())
            .unwrap_or(false);

        let tier = classify_youtube_channel_tier(channel, uploader_id, verified);
        let et_low = etitle.to_ascii_lowercase();
        let mut relevance: i32 = 0;
        if et_low.contains(&title_low) {
            relevance += 100;
        }
        if et_low.contains("official trailer") {
            relevance += 80;
        } else if et_low.contains("trailer") {
            relevance += 40;
        }
        if !yr_part.is_empty() && et_low.contains(yr_part) {
            relevance += 25;
        }

        // Lower `tier` number (1 -> 2 -> 3) wins first; higher `relevance` breaks ties!
        scored.push((tier, -relevance, id.to_string()));
    }

    scored.sort();
    scored.into_iter().map(|(_, _, id)| id).take(3).collect()
}

/// Probes up to `keys` concurrently in batches of 3, preserving ranked order.
async fn probe_keys_ranked_parallel(
    ytdlp_path: &Path,
    keys: &[String],
    accept_tier_3_immediately: bool,
    best_clean: &mut Option<ProbedYoutubeStream>,
) -> Option<ProbedYoutubeStream> {
    for chunk in keys.chunks(3) {
        let mut set = JoinSet::new();
        for (idx, k) in chunk.iter().enumerate() {
            let p = ytdlp_path.to_path_buf();
            let key = k.clone();
            set.spawn(async move { (idx, probe_single_youtube_key(&p, &key).await) });
        }
        let mut results: Vec<(usize, Result<ProbedYoutubeStream, String>)> = Vec::with_capacity(chunk.len());
        while let Some(joined) = set.join_next().await {
            if let Ok(item) = joined {
                results.push(item);
            }
        }
        results.sort_by_key(|(idx, _)| *idx);
        for (_, res) in results {
            if let Ok(p) = res {
                if p.is_undesired || p.is_vertical {
                    continue;
                }
                if p.tier <= 2 || accept_tier_3_immediately {
                    return Some(p);
                }
                if best_clean.as_ref().map(|b| p.tier < b.tier).unwrap_or(true) {
                    *best_clean = Some(p);
                }
            }
        }
    }
    None
}

/// Resolves direct 1080p H.264 MP4 video + AAC M4A audio URLs without spawning any console window,
/// strictly rejecting Sign Language / Audio Description / Vertical variants and prioritizing:
///   Tier 1 (Official Studio Channel) -> Tier 2 (Trusted Trailer Channel) -> Tier 3 (Random Channel Fallback).
pub async fn resolve_trailer_stream(
    app: &AppHandle,
    http: &Client,
    youtube_key: &str,
    fallback_keys: Vec<String>,
    movie_title: Option<String>,
    movie_year: Option<String>,
) -> Result<ResolvedTrailerStream, String> {
    let clean_key = validate_youtube_key(youtube_key)?.to_string();

    {
        let map = cache().lock().await;
        if let Some((ts, cached)) = map.get(&clean_key) {
            if ts.elapsed() < Duration::from_secs(1800) {
                return Ok(cached.clone());
            }
        }
    }

    let ytdlp_path = ensure_ytdlp_binary(app, http).await?;

    let mut candidate_keys = Vec::new();
    let mut seen = HashSet::new();
    if seen.insert(clean_key.clone()) {
        candidate_keys.push(clean_key.clone());
    }
    for fk in fallback_keys {
        if let Ok(valid) = validate_youtube_key(&fk) {
            if seen.insert(valid.to_string()) {
                candidate_keys.push(valid.to_string());
            }
        }
    }

    let no_search_title = movie_title.as_deref().unwrap_or("").trim().is_empty();
    let mut best_clean: Option<ProbedYoutubeStream> = None;

    // Pass 1: Fast-path probe the primary key first (1 single yt-dlp spawn when clean Tier 1/2),
    // then probe remaining fallback keys concurrently in batches of 3 if needed.
    let mut chosen: Option<ProbedYoutubeStream> = None;
    if let Some(first_key) = candidate_keys.first() {
        if let Ok(p) = probe_single_youtube_key(&ytdlp_path, first_key).await {
            if !p.is_undesired && !p.is_vertical {
                if p.tier <= 2 || no_search_title {
                    chosen = Some(p);
                } else {
                    best_clean = Some(p);
                }
            }
        }
    }
    if chosen.is_none() && candidate_keys.len() > 1 {
        chosen = probe_keys_ranked_parallel(
            &ytdlp_path,
            &candidate_keys[1..],
            no_search_title,
            &mut best_clean,
        )
        .await;
    }

    // Pass 2: Search YouTube directly for Official Studio (Tier 1) or Trusted Aggregator (Tier 2) upload
    if chosen.is_none() {
        if let Some(ref title) = movie_title {
            let searched_keys = search_ranked_youtube_trailer_keys(
                &ytdlp_path,
                title,
                movie_year.as_deref(),
                &seen,
            )
            .await;
            if !searched_keys.is_empty() {
                chosen = probe_keys_ranked_parallel(
                    &ytdlp_path,
                    &searched_keys,
                    false,
                    &mut best_clean,
                )
                .await;
            }
        }
    }

    // Pass 3: Fall back to clean Tier 3 general channel only if no Tier 1 or Tier 2 source existed.
    let best_probe = chosen
        .or(best_clean)
        .ok_or_else(|| "No clean theatrical trailer found for this title".to_string())?;

    let quality_label = quality_label_for_height(best_probe.height);
    let result = ResolvedTrailerStream {
        youtube_key: best_probe.key.clone(),
        video_url: best_probe.video_url,
        audio_url: best_probe.audio_url,
        quality_label,
        source_channel: if best_probe.channel.is_empty() {
            None
        } else {
            Some(best_probe.channel)
        },
        source_tier: best_probe.tier,
    };

    {
        let mut map = cache().lock().await;
        map.retain(|_, (ts, _)| ts.elapsed() < Duration::from_secs(1800));
        if map.len() >= 128 {
            if let Some(oldest_key) = map
                .iter()
                .min_by_key(|(_, (ts, _))| *ts)
                .map(|(k, _)| k.clone())
            {
                map.remove(&oldest_key);
            }
        }
        let now = std::time::Instant::now();
        map.insert(clean_key, (now, result.clone()));
        map.insert(result.youtube_key.clone(), (now, result.clone()));
    }

    Ok(result)
}
