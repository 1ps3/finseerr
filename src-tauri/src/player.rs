use std::process::Command;

fn mpv_alang_for_pref(pref: &str) -> Option<&'static str> {
    match pref.trim().to_ascii_lowercase().as_str() {
        "original" => None,
        "jpn" => Some("jpn,ja,eng,en"),
        "spa" => Some("spa,es,eng,en"),
        "fra" => Some("fra,fre,fr,eng,en"),
        "deu" => Some("deu,ger,de,eng,en"),
        "ita" => Some("ita,it,eng,en"),
        "por" => Some("por,pt,eng,en"),
        "kor" => Some("kor,ko,eng,en"),
        "zho" => Some("zho,chi,cmn,yue,zh,eng,en"),
        "hin" => Some("hin,hi,eng,en"),
        "rus" => Some("rus,ru,eng,en"),
        "ara" => Some("ara,ar,eng,en"),
        "pol" => Some("pol,pl,eng,en"),
        "nld" => Some("nld,dut,nl,eng,en"),
        "swe" => Some("swe,sv,eng,en"),
        "nor" => Some("nor,nob,nno,no,nb,eng,en"),
        "dan" => Some("dan,da,eng,en"),
        "fin" => Some("fin,fi,eng,en"),
        "tur" => Some("tur,tr,eng,en"),
        "tha" => Some("tha,th,eng,en"),
        "vie" => Some("vie,vi,eng,en"),
        _ => Some("eng,en"),
    }
}

/// Launches MPV directly without shell interpolation for safe Direct Play.
pub fn launch_mpv(
    mpv_path: &str,
    stream_url: &str,
    title: &str,
    start_seconds: f64,
    preferred_audio_lang: &str,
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
    if let Some(alang) = mpv_alang_for_pref(preferred_audio_lang) {
        cmd.arg(format!("--alang={alang}"));
    }
    if start_seconds.is_finite() && start_seconds > 5.0 {
        cmd.arg(format!("--start={:.0}", start_seconds));
    }
    cmd.arg("--keep-open=yes");
    cmd.arg("--");
    cmd.arg(stream_url);

    let mut child = cmd.spawn().map_err(|e| {
        format!(
            "Could not launch '{bin}': {e}. Install mpv or set its full path in Settings → Playback."
        )
    })?;
    #[cfg(unix)]
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    #[cfg(not(unix))]
    let _ = &mut child;
    Ok(())
}
