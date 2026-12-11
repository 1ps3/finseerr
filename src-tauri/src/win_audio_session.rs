#[cfg(target_os = "windows")]
mod imp {
    use crate::{APP_EXITING, UI_SURFACE_ACTIVE};
    use std::collections::{HashMap, HashSet};
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::sync::atomic::Ordering;
    use std::time::Duration;
    use windows::core::{w, Interface, GUID, PCWSTR, PWSTR};
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::Media::Audio::{
        eRender, IAudioSessionControl, IAudioSessionControl2, IAudioSessionManager2,
        IMMDeviceEnumerator, MMDeviceEnumerator, DEVICE_STATE_ACTIVE,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_ALL,
        COINIT_MULTITHREADED,
    };
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };

    const DISPLAY_NAME: &str = "FinSeerr";

    fn to_wide_null(s: &str) -> Vec<u16> {
        OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
    }

    unsafe fn pwstr_to_string_and_free(ptr: PWSTR) -> String {
        if ptr.is_null() {
            return String::new();
        }
        let s = ptr.to_string().unwrap_or_default();
        CoTaskMemFree(Some(ptr.0 as *const _));
        s
    }

    fn collect_descendant_pids(root_pid: u32) -> HashSet<u32> {
        let mut owned = HashSet::new();
        owned.insert(root_pid);

        let mut parent_of: HashMap<u32, u32> = HashMap::new();
        unsafe {
            let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else {
                return owned;
            };
            let mut entry = PROCESSENTRY32W {
                dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
                ..Default::default()
            };
            if Process32FirstW(snap, &mut entry).is_ok() {
                loop {
                    parent_of.insert(entry.th32ProcessID, entry.th32ParentProcessID);
                    if Process32NextW(snap, &mut entry).is_err() {
                        break;
                    }
                }
            }
            let _ = CloseHandle(snap);
        }

        for &pid in parent_of.keys() {
            let mut cur = pid;
            for _ in 0..8 {
                if cur == root_pid {
                    owned.insert(pid);
                    break;
                }
                match parent_of.get(&cur) {
                    Some(&parent) if parent != 0 && parent != cur => cur = parent,
                    _ => break,
                }
            }
        }

        owned
    }

    unsafe fn brand_sessions_once(
        enumerator: &IMMDeviceEnumerator,
        root_pid: u32,
        icon_path_str: &str,
        icon_path_wide: &[u16],
    ) {
        let Ok(devices) = enumerator.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE) else {
            return;
        };
        let Ok(dev_count) = devices.GetCount() else {
            return;
        };
        if dev_count == 0 {
            return;
        }

        let owned_pids = collect_descendant_pids(root_pid);
        let ctx = GUID::zeroed();

        for d in 0..dev_count {
            let Ok(device) = devices.Item(d) else {
                continue;
            };
            let Ok(mgr) = device.Activate::<IAudioSessionManager2>(CLSCTX_ALL, None) else {
                continue;
            };
            let Ok(session_enum) = mgr.GetSessionEnumerator() else {
                continue;
            };
            let Ok(sess_count) = session_enum.GetCount() else {
                continue;
            };

            for s in 0..sess_count {
                let Ok(ctrl): Result<IAudioSessionControl, _> = session_enum.GetSession(s) else {
                    continue;
                };
                let Ok(ctrl2): Result<IAudioSessionControl2, _> = ctrl.cast() else {
                    continue;
                };
                let Ok(pid) = ctrl2.GetProcessId() else {
                    continue;
                };
                if !owned_pids.contains(&pid) {
                    continue;
                }

                let cur_name = ctrl
                    .GetDisplayName()
                    .map(|p| pwstr_to_string_and_free(p))
                    .unwrap_or_default();
                if cur_name != DISPLAY_NAME {
                    let _ = ctrl.SetDisplayName(w!("FinSeerr"), &ctx);
                }

                if !icon_path_str.is_empty() {
                    let cur_icon = ctrl
                        .GetIconPath()
                        .map(|p| pwstr_to_string_and_free(p))
                        .unwrap_or_default();
                    if !cur_icon.eq_ignore_ascii_case(icon_path_str) {
                        let _ = ctrl.SetIconPath(PCWSTR(icon_path_wide.as_ptr()), &ctx);
                    }
                }
            }
        }
    }

    pub fn start_volume_mixer_branding() {
        let root_pid = std::process::id();
        let icon_path_str = std::env::current_exe()
            .ok()
            .map(|p| format!("{},0", p.display()))
            .unwrap_or_default();
        let icon_path_wide = to_wide_null(&icon_path_str);

        let _ = std::thread::Builder::new()
            .name("finseerr-audio-brand".to_string())
            .spawn(move || unsafe {
                let com_ok = CoInitializeEx(None, COINIT_MULTITHREADED).is_ok();
                let enumerator: Result<IMMDeviceEnumerator, _> =
                    CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL);

                if let Ok(enumerator) = enumerator {
                    while !APP_EXITING.load(Ordering::Relaxed) {
                        brand_sessions_once(&enumerator, root_pid, &icon_path_str, &icon_path_wide);

                        let wait_ms = if UI_SURFACE_ACTIVE.load(Ordering::Relaxed) {
                            1500
                        } else {
                            4000
                        };
                        let steps = wait_ms / 250;
                        for _ in 0..steps {
                            if APP_EXITING.load(Ordering::Relaxed) {
                                break;
                            }
                            std::thread::sleep(Duration::from_millis(250));
                        }
                    }
                }

                if com_ok {
                    CoUninitialize();
                }
            });
    }
}

#[cfg(target_os = "windows")]
pub use imp::start_volume_mixer_branding;

#[cfg(not(target_os = "windows"))]
pub fn start_volume_mixer_branding() {}
