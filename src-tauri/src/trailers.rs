use reqwest::Client;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::Write;
use std::path::PathBuf;
use std::process::Command;
use std::sync::OnceLock;
use tauri::{AppHandle, Manager};
use tokio::sync::Mutex;

const YTDLP_WIN_URL: &str = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe";
const YTDLP_UNIX_URL: &str = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedTrailerStream {
    pub youtube_key: String,
    pub video_url: String,
    pub audio_url: Option<String>,
    pub quality_label: String,
}

static STREAM_CACHE: OnceLock<Mutex<HashMap<String, (std::time::Instant, ResolvedTrailerStream)>>> =
    OnceLock::new();
static PROVISION_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn cache() -> &'static Mutex<HashMap<String, (std::time::Instant, ResolvedTrailerStream)>> {
    STREAM_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn validate_youtube_key(key: &str) -> Result<&str, String> {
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

    // Download official standalone yt-dlp binary once into app_config_dir()/bin/
    let dl_url = if cfg!(target_os = "windows") {
        YTDLP_WIN_URL
    } else {
        YTDLP_UNIX_URL
    };

    let dl_client = Client::builder()
        .timeout(std::time::Duration::from_secs(90))
        .build()
        .unwrap_or_else(|_| http.clone());

    let resp = dl_client
        .get(dl_url)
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

    let tmp_path = bin_dir.join(format!("{bin_name}.tmp"));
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

    std::fs::rename(&tmp_path, &bin_path)
        .map_err(|e| format!("Failed finalizing trailer helper binary: {e}"))?;

    Ok(bin_path)
}

/// Resolves direct 1080p H.264 MP4 video + AAC M4A audio URLs without spawning any console window.
pub async fn resolve_trailer_stream(
    app: &AppHandle,
    http: &Client,
    youtube_key: &str,
) -> Result<ResolvedTrailerStream, String> {
    let clean_key = validate_youtube_key(youtube_key)?.to_string();

    // Return cached URL if resolved within the last 30 minutes (googlevideo URLs last ~6 hours)
    {
        let map = cache().lock().await;
        if let Some((ts, cached)) = map.get(&clean_key) {
            if ts.elapsed() < std::time::Duration::from_secs(1800) {
                return Ok(cached.clone());
            }
        }
    }

    let ytdlp_path = ensure_ytdlp_binary(app, http).await?;
    let watch_url = format!("https://www.youtube.com/watch?v={clean_key}");

    let resolved = tokio::task::spawn_blocking(move || -> Result<(String, Option<String>), String> {
        let mut cmd = Command::new(&ytdlp_path);
        cmd.args([
            "--no-playlist",
            "--no-warnings",
            "--no-check-certificates",
            // Prefer 1080p H.264 (avc1) MP4 + M4A audio for instant hardware-decoded playback in WebView2
            "-f",
            "bestvideo[width<=1920][height>=720][vcodec^=avc1]+bestaudio[ext=m4a]/bestvideo[width<=1920][vcodec^=avc1]+bestaudio/bestvideo[width<=1920]+bestaudio/best[width<=1920]/best",
            "-g",
            &watch_url,
        ]);

        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let out = cmd
            .output()
            .map_err(|e| format!("Failed to invoke trailer stream extractor: {e}"))?;

        if !out.status.success() {
            let stderr = String::from_utf8_lossy(&out.stderr);
            return Err(format!("Trailer unavailable: {}", stderr.trim()));
        }

        let stdout = String::from_utf8_lossy(&out.stdout);
        let lines: Vec<String> = stdout
            .lines()
            .map(|l| l.trim().to_string())
            .filter(|l| l.starts_with("http://") || l.starts_with("https://"))
            .collect();

        if lines.is_empty() {
            return Err("No playable stream URLs returned for trailer".to_string());
        }

        let video_url = lines[0].clone();
        let audio_url = lines.get(1).cloned();
        Ok((video_url, audio_url))
    })
    .await
    .map_err(|e| format!("Trailer task join error: {e}"))??;

    let result = ResolvedTrailerStream {
        youtube_key: clean_key.clone(),
        video_url: resolved.0,
        audio_url: resolved.1,
        quality_label: "1080p HD".to_string(),
    };

    cache()
        .lock()
        .await
        .insert(clean_key, (std::time::Instant::now(), result.clone()));

    Ok(result)
}
