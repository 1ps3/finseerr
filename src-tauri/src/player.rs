use std::process::Command;

/// Launches MPV directly without shell interpolation for safe Direct Play.
pub fn launch_mpv(
    mpv_path: &str,
    stream_url: &str,
    title: &str,
    start_seconds: f64,
) -> Result<(), String> {
    if !(stream_url.starts_with("http://") || stream_url.starts_with("https://")) {
        return Err("Refused to launch MPV with non-HTTP(S) stream URL".to_string());
    }
    if stream_url.chars().any(|c| c.is_control()) {
        return Err("Invalid control characters in stream URL".to_string());
    }

    let bin = if mpv_path.trim().is_empty() {
        "mpv"
    } else {
        mpv_path.trim()
    };

    let mut cmd = Command::new(bin);
    cmd.arg(format!("--force-media-title={}", title.replace(['\r', '\n'], " ")));
    cmd.arg("--alang=eng,en");
    if start_seconds > 5.0 {
        cmd.arg(format!("--start={:.0}", start_seconds));
    }
    cmd.arg("--keep-open=yes");
    cmd.arg("--");
    cmd.arg(stream_url);

    cmd.spawn().map_err(|e| {
        format!(
            "Could not launch '{bin}': {e}. Install mpv or set its full path in Settings → Playback."
        )
    })?;
    Ok(())
}
