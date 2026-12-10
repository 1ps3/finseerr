// Cross-Platform Auto-Updater for FinSeerr (macOS .dmg, Windows Portable/NSIS, Linux)
// Based on Studio Hardware Design System v2 (`updater/updater.rs`).

use reqwest::Client;
use std::future::Future;
#[cfg(target_os = "windows")]
use std::path::Path;
#[cfg(any(target_os = "windows", target_os = "macos"))]
use std::time::Duration;
use tauri::AppHandle;

#[cfg(any(target_os = "windows", target_os = "macos"))]
const GITHUB_REPO: &str = "1ps3/finseerr";
#[cfg(any(target_os = "windows", target_os = "macos"))]
const APP_SLUG: &str = "finseerr";

#[cfg(target_os = "macos")]
const MACOS_APP_NAME: &str = "FinSeerr.app";

#[cfg(any(target_os = "windows", target_os = "macos"))]
fn is_allowed_download_url(url: &str) -> bool {
    let trimmed = url.trim();
    if trimmed.is_empty()
        || trimmed.contains("..")
        || trimmed.to_ascii_lowercase().contains("%2e")
        || trimmed.chars().any(|c| c.is_control())
    {
        return false;
    }
    let Ok(parsed) = reqwest::Url::parse(trimmed) else {
        return false;
    };
    if parsed.scheme() != "https" || parsed.host_str() != Some("github.com") {
        return false;
    }
    let required_prefix = format!("/{GITHUB_REPO}/releases/download/").to_ascii_lowercase();
    parsed.path().to_ascii_lowercase().starts_with(&required_prefix)
}

#[cfg(target_os = "windows")]
fn is_valid_pe_executable(path: &Path) -> bool {
    use std::io::Read;
    let Ok(meta) = std::fs::metadata(path) else {
        return false;
    };
    if meta.len() < 500_000 {
        return false;
    }
    let Ok(mut f) = std::fs::File::open(path) else {
        return false;
    };
    let mut magic = [0u8; 2];
    f.read_exact(&mut magic).is_ok() && magic == *b"MZ"
}

#[cfg(target_os = "windows")]
async fn download_update_file(http: &Client, url: &str, dest: &Path) -> Result<(), String> {
    use tokio::io::AsyncWriteExt;
    let mut resp = http
        .get(url)
        .timeout(Duration::from_secs(180))
        .send()
        .await
        .map_err(|e| format!("Download request failed: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Update download HTTP {}", resp.status()));
    }
    let mut file = tokio::fs::File::create(dest)
        .await
        .map_err(|e| format!("Create update file failed: {e}"))?;

    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| format!("Download stream failed: {e}"))?
    {
        file.write_all(&chunk)
            .await
            .map_err(|e| format!("Write update file failed: {e}"))?;
    }
    file.flush()
        .await
        .map_err(|e| format!("Flush update file failed: {e}"))?;
    Ok(())
}

#[cfg(target_os = "windows")]
fn shell_execute_open(path: &Path) -> Result<(), String> {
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
    let target: Vec<u16> = path
        .as_os_str()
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
        return Err(format!("Failed to launch installer (ShellExecuteW code {rc})"));
    }
    Ok(())
}

pub async fn install_app_update_inner<F, Fut>(
    http: &Client,
    portable_url: String,
    setup_url: String,
    fallback_url: String,
    app: AppHandle,
    before_exit: F,
) -> Result<&'static str, String>
where
    F: FnOnce() -> Fut,
    Fut: Future<Output = ()>,
{
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;

        let cur_exe = std::env::current_exe().map_err(|e| format!("current_exe failed: {e}"))?;
        let cur_dir = cur_exe.parent().ok_or("missing exe dir")?;
        let in_prog_files = cur_exe
            .to_string_lossy()
            .to_ascii_lowercase()
            .contains("\\program files");

        // Portable mode: download new exe next to current exe, swap & relaunch automatically
        if !in_prog_files && is_allowed_download_url(&portable_url) {
            let new_exe = cur_dir.join(format!("{APP_SLUG}.exe.update"));
            if let Err(e) = download_update_file(http, &portable_url, &new_exe).await {
                let _ = std::fs::remove_file(&new_exe);
                return Err(e);
            }

            let check_path = new_exe.clone();
            let valid = tokio::task::spawn_blocking(move || is_valid_pe_executable(&check_path))
                .await
                .unwrap_or(false);
            if !valid {
                let _ = std::fs::remove_file(&new_exe);
                return Err("Downloaded file is not a valid Windows executable".into());
            }

            before_exit().await;

            let cur_clean = cur_exe
                .to_string_lossy()
                .trim_start_matches(r"\\?\")
                .to_string();
            let new_clean = new_exe
                .to_string_lossy()
                .trim_start_matches(r"\\?\")
                .to_string();
            let pid_str = std::process::id().to_string();
            let ps_script = "Wait-Process -Id $env:UPD_PID -Timeout 15 -ErrorAction SilentlyContinue; for ($i=0; $i -lt 45; $i++) { try { Move-Item -Force -LiteralPath $env:UPD_NEW -Destination $env:UPD_CUR -ErrorAction Stop; break } catch { Start-Sleep -Milliseconds 300 } }; Start-Process -FilePath $env:UPD_CUR";
            std::process::Command::new("powershell")
                .env("UPD_PID", &pid_str)
                .env("UPD_NEW", &new_clean)
                .env("UPD_CUR", &cur_clean)
                .args([
                    "-NoProfile",
                    "-NonInteractive",
                    "-WindowStyle",
                    "Hidden",
                    "-Command",
                    ps_script,
                ])
                .creation_flags(CREATE_NO_WINDOW)
                .spawn()
                .map_err(|e| format!("Failed to spawn updater: {e}"))?;

            tokio::time::sleep(Duration::from_millis(80)).await;
            app.exit(0);
            return Ok("restarting");
        }

        // Installed copy (Program Files): download & launch the NSIS installer with UAC support
        if is_allowed_download_url(&setup_url) {
            let tmp_setup = std::env::temp_dir().join(format!("{APP_SLUG}-setup.exe"));
            if let Err(e) = download_update_file(http, &setup_url, &tmp_setup).await {
                let _ = std::fs::remove_file(&tmp_setup);
                return Err(e);
            }

            let check_path = tmp_setup.clone();
            let valid = tokio::task::spawn_blocking(move || is_valid_pe_executable(&check_path))
                .await
                .unwrap_or(false);
            if !valid {
                let _ = std::fs::remove_file(&tmp_setup);
                return Err("Downloaded setup installer is not a valid Windows executable".into());
            }

            before_exit().await;
            shell_execute_open(&tmp_setup)?;
            tokio::time::sleep(Duration::from_millis(80)).await;
            app.exit(0);
            return Ok("restarting");
        }

        crate::open_external_url(fallback_url)?;
        Ok("browser")
    }

    #[cfg(target_os = "macos")]
    {
        let _ = (http, portable_url, setup_url);
        if !is_allowed_download_url(&fallback_url)
            || !fallback_url.to_ascii_lowercase().ends_with(".dmg")
        {
            crate::open_external_url(fallback_url)?;
            return Ok("browser");
        }

        let cur_exe = std::env::current_exe().map_err(|e| format!("current_exe failed: {e}"))?;
        let app_bundle = cur_exe
            .ancestors()
            .find(|p| p.extension().and_then(|e| e.to_str()) == Some("app"))
            .map(|p| p.to_path_buf());
        let Some(app_bundle) = app_bundle else {
            crate::open_external_url(fallback_url)?;
            return Ok("browser");
        };

        let tmp_dmg = std::env::temp_dir().join(format!("{APP_SLUG}-update.dmg"));
        let dmg_str = tmp_dmg.to_string_lossy().to_string();
        let url_clone = fallback_url.clone();
        let dl = tokio::task::spawn_blocking(move || {
            std::process::Command::new("curl")
                .args(["-fSL", "-o", &dmg_str, &url_clone])
                .status()
        })
        .await
        .map_err(|e| format!("download join error: {e}"))?
        .map_err(|e| format!("download failed: {e}"))?;

        if !dl.success() || std::fs::metadata(&tmp_dmg).map(|m| m.len()).unwrap_or(0) < 500_000 {
            let _ = std::fs::remove_file(&tmp_dmg);
            crate::open_external_url(fallback_url)?;
            return Ok("browser");
        }

        before_exit().await;

        let mnt_dir = std::env::temp_dir().join(format!("{APP_SLUG}-update-mnt"));
        let script_path = std::env::temp_dir().join(format!("{APP_SLUG}-updater.sh"));
        let log_path = std::env::temp_dir().join(format!("{APP_SLUG}-updater.log"));
        let app_esc = app_bundle.to_string_lossy().replace('\'', "'\\''");
        let dmg_esc = tmp_dmg.to_string_lossy().replace('\'', "'\\''");
        let mnt_esc = mnt_dir.to_string_lossy().replace('\'', "'\\''");
        let script_esc = script_path.to_string_lossy().replace('\'', "'\\''");
        let log_esc = log_path.to_string_lossy().replace('\'', "'\\''");
        let stage_name = MACOS_APP_NAME.replace('\'', "'\\''");
        let pid = std::process::id();

        let script = format!(
            "#!/bin/sh\n\
             for i in $(seq 1 60); do kill -0 {pid} 2>/dev/null || break; sleep 0.1; done\n\
             rm -rf '{mnt}' '{mnt}-stage'\n\
             mkdir -p '{mnt}' '{mnt}-stage'\n\
             hdiutil attach '{dmg}' -nobrowse -quiet -mountpoint '{mnt}' || exit 1\n\
             NEW_APP=$(find '{mnt}' -maxdepth 2 -name '*.app' | head -n 1)\n\
             if [ -n \"$NEW_APP\" ]; then\n\
               STAGE_APP='{mnt}-stage/{stage_name}'\n\
               rm -rf '{app}.old'\n\
               if ditto \"$NEW_APP\" \"$STAGE_APP\" && [ -f \"$STAGE_APP/Contents/Info.plist\" ]; then\n\
                 if mv '{app}' '{app}.old'; then\n\
                   if mv \"$STAGE_APP\" '{app}'; then\n\
                     rm -rf '{app}.old'\n\
                     xattr -dr com.apple.quarantine '{app}' 2>/dev/null || true\n\
                     touch '{app}'\n\
                     /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f '{app}' 2>/dev/null || true\n\
                   else\n\
                     mv '{app}.old' '{app}' 2>/dev/null || true\n\
                   fi\n\
                 fi\n\
               fi\n\
             fi\n\
             hdiutil detach '{mnt}' -quiet 2>/dev/null || true\n\
             rm -rf '{mnt}' '{mnt}-stage' '{dmg}'\n\
             sleep 0.4\n\
             open '{app}' || open -n '{app}'\n\
             rm -f '{script}'\n",
            pid = pid,
            mnt = mnt_esc,
            dmg = dmg_esc,
            app = app_esc,
            stage_name = stage_name,
            script = script_esc,
        );

        std::fs::write(&script_path, &script)
            .map_err(|e| format!("Failed to write macOS updater script: {e}"))?;

        let launch_cmd = format!("nohup /bin/sh '{}' >'{}' 2>&1 &", script_esc, log_esc);
        std::process::Command::new("/bin/sh")
            .args(["-c", &launch_cmd])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .map_err(|e| format!("Failed to spawn macOS updater: {e}"))?;

        tokio::time::sleep(Duration::from_millis(120)).await;
        app.exit(0);
        Ok("restarting")
    }

    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        let _ = (http, portable_url, setup_url, app, before_exit);
        crate::open_external_url(fallback_url)?;
        Ok("browser")
    }
}
