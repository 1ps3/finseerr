// Cross-Platform Auto-Updater for FinSeerr (macOS .dmg, Windows Portable/NSIS, Linux)
// Based on Studio Hardware Design System v2 (`updater/updater.rs`).

use std::time::Duration;
use tauri::AppHandle;

const GITHUB_REPO: &str = "1ps3/finseerr";
const APP_SLUG: &str = "finseerr";

#[cfg(target_os = "macos")]
const MACOS_APP_NAME: &str = "FinSeerr.app";

fn is_allowed_download_url(url: &str) -> bool {
    let repo_prefix = format!("https://github.com/{GITHUB_REPO}/");
    url.starts_with(&repo_prefix) || url.starts_with("https://objects.githubusercontent.com/")
}

pub async fn install_app_update_inner<F>(
    portable_url: String,
    setup_url: String,
    fallback_url: String,
    app: AppHandle,
    before_exit: F,
) -> Result<&'static str, String>
where
    F: FnOnce(),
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
            let url_val = portable_url.clone();
            let out_val = new_exe.to_string_lossy().into_owned();
            let dl = tokio::task::spawn_blocking(move || {
                std::process::Command::new("powershell")
                    .env("UPD_URL", &url_val)
                    .env("UPD_OUT", &out_val)
                    .args([
                        "-NoProfile",
                        "-NonInteractive",
                        "-Command",
                        "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; Invoke-WebRequest -UseBasicParsing -Uri $env:UPD_URL -OutFile $env:UPD_OUT",
                    ])
                    .creation_flags(CREATE_NO_WINDOW)
                    .status()
            })
            .await
            .map_err(|e| format!("download join error: {e}"))?
            .map_err(|e| format!("download failed: {e}"))?;

            if !dl.success() {
                let _ = std::fs::remove_file(&new_exe);
                return Err("Failed to download update binary".into());
            }

            let meta = std::fs::metadata(&new_exe).map_err(|e| format!("stat failed: {e}"))?;
            let header = std::fs::read(&new_exe)
                .map(|b| b.len() >= 2 && b[0] == b'M' && b[1] == b'Z')
                .unwrap_or(false);
            if meta.len() < 500_000 || !header {
                let _ = std::fs::remove_file(&new_exe);
                return Err("Downloaded file is not a valid Windows executable".into());
            }

            before_exit();

            let cur_clean = cur_exe
                .to_string_lossy()
                .trim_start_matches(r"\\?\")
                .to_string();
            let new_clean = new_exe
                .to_string_lossy()
                .trim_start_matches(r"\\?\")
                .to_string();
            let ps_script = "for ($i=0; $i -lt 10; $i++) { Start-Sleep -Milliseconds 400; try { Move-Item -Force -LiteralPath $env:UPD_NEW -Destination $env:UPD_CUR -ErrorAction Stop; break } catch {} }; Start-Process -FilePath $env:UPD_CUR";
            std::process::Command::new("powershell")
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

        // Installed copy (Program Files): download & launch the NSIS installer directly
        if is_allowed_download_url(&setup_url) {
            let tmp_setup = std::env::temp_dir().join(format!("{APP_SLUG}-setup.exe"));
            let url_val = setup_url.clone();
            let out_val = tmp_setup.to_string_lossy().into_owned();
            let dl = tokio::task::spawn_blocking(move || {
                std::process::Command::new("powershell")
                    .env("UPD_URL", &url_val)
                    .env("UPD_OUT", &out_val)
                    .args([
                        "-NoProfile",
                        "-NonInteractive",
                        "-Command",
                        "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; Invoke-WebRequest -UseBasicParsing -Uri $env:UPD_URL -OutFile $env:UPD_OUT",
                    ])
                    .creation_flags(CREATE_NO_WINDOW)
                    .status()
            })
            .await
            .map_err(|e| format!("download join error: {e}"))?
            .map_err(|e| format!("download failed: {e}"))?;

            if dl.success() && tmp_setup.exists() {
                before_exit();
                let _ = std::process::Command::new(&tmp_setup).spawn();
                tokio::time::sleep(Duration::from_millis(80)).await;
                app.exit(0);
                return Ok("restarting");
            }
        }

        crate::open_external_url(fallback_url)?;
        Ok("browser")
    }

    #[cfg(target_os = "macos")]
    {
        let _ = (portable_url, setup_url);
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

        before_exit();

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
        let _ = (portable_url, setup_url, app, before_exit);
        crate::open_external_url(fallback_url)?;
        Ok("browser")
    }
}
