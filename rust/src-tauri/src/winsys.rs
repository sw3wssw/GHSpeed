//! 系统层：刷 DNS、管理员检测、系统代理检测、浏览器检测/启动、WebView2 运行时检测。

use serde::Serialize;
use std::path::PathBuf;

#[derive(Debug, Clone, Serialize)]
pub struct BrowserInfo {
    pub id: String,
    pub name: String,
    pub path: String,
}

#[cfg(windows)]
mod imp {
    use super::BrowserInfo;
    use std::os::windows::process::CommandExt;
    use std::path::{Path, PathBuf};
    use std::process::{Command, Stdio};
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{OpenProcess, WaitForSingleObject};
    use windows_sys::Win32::UI::Shell::{IsUserAnAdmin, ShellExecuteW};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        MessageBoxW, IDYES, MB_ICONWARNING, MB_SETFOREGROUND, MB_YESNO,
    };

    const CREATE_NO_WINDOW: u32 = 0x08000000;
    const SW_SHOWNORMAL: i32 = 1;
    const SYNCHRONIZE: u32 = 0x0010_0000;
    const INFINITE: u32 = 0xFFFF_FFFF;

    fn to_wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    pub fn flush_dns() {
        let _ = Command::new("ipconfig")
            .arg("/flushdns")
            .creation_flags(CREATE_NO_WINDOW)
            .output();
    }

    #[allow(dead_code)]
    pub fn is_admin() -> bool {
        unsafe { IsUserAnAdmin() != 0 }
    }

    pub fn detect_system_proxy() -> Option<String> {
        use winreg::enums::HKEY_CURRENT_USER;
        use winreg::RegKey;
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let key = hkcu
            .open_subkey("Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings")
            .ok()?;
        let val: u32 = key.get_value("ProxyEnable").ok()?;
        if val != 0 {
            Some("系统代理开着，先关掉更稳".into())
        } else {
            None
        }
    }

    fn read_app_path(exe: &str) -> Option<PathBuf> {
        use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
        use winreg::RegKey;
        let sub = format!("SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\{exe}");
        let wow = format!("SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\App Paths\\{exe}");
        let roots = [
            (RegKey::predef(HKEY_CURRENT_USER), sub.clone()),
            (RegKey::predef(HKEY_LOCAL_MACHINE), sub),
            (RegKey::predef(HKEY_LOCAL_MACHINE), wow),
        ];
        for (root, path) in roots {
            if let Ok(k) = root.open_subkey(&path) {
                if let Ok(v) = k.get_value::<String, _>("") {
                    let p = PathBuf::from(v.trim().trim_matches('"'));
                    if p.is_file() {
                        return Some(p);
                    }
                }
            }
        }
        None
    }

    pub fn detect_browsers() -> Vec<BrowserInfo> {
        let mut out: Vec<BrowserInfo> = Vec::new();
        let pf86 = std::env::var("ProgramFiles(x86)").unwrap_or_else(|_| "C:\\Program Files (x86)".into());
        let pf = std::env::var("ProgramFiles").unwrap_or_else(|_| "C:\\Program Files".into());
        let local = std::env::var("LOCALAPPDATA").unwrap_or_default();

        let mut add = |id: &str, name: &str, exe: &str, extra: Vec<PathBuf>| {
            if out.iter().any(|b| b.id == id) {
                return;
            }
            let mut cands: Vec<PathBuf> = Vec::new();
            if let Some(p) = read_app_path(exe) {
                cands.push(p);
            }
            cands.extend(extra);
            for p in cands {
                if p.is_file() {
                    out.push(BrowserInfo {
                        id: id.to_string(),
                        name: name.to_string(),
                        path: p.to_string_lossy().to_string(),
                    });
                    break;
                }
            }
        };

        add(
            "msedge",
            "Microsoft Edge",
            "msedge.exe",
            vec![PathBuf::from(&pf86).join("Microsoft\\Edge\\Application\\msedge.exe")],
        );
        add(
            "chrome",
            "Google Chrome",
            "chrome.exe",
            vec![
                PathBuf::from(&pf).join("Google\\Chrome\\Application\\chrome.exe"),
                PathBuf::from(&pf86).join("Google\\Chrome\\Application\\chrome.exe"),
                PathBuf::from(&local).join("Google\\Chrome\\Application\\chrome.exe"),
            ],
        );
        add(
            "firefox",
            "Mozilla Firefox",
            "firefox.exe",
            vec![
                PathBuf::from(&pf).join("Mozilla Firefox\\firefox.exe"),
                PathBuf::from(&pf86).join("Mozilla Firefox\\firefox.exe"),
            ],
        );
        add(
            "brave",
            "Brave",
            "brave.exe",
            vec![PathBuf::from(&pf86).join("BraveSoftware\\Brave-Browser\\Application\\brave.exe")],
        );
        add(
            "opera",
            "Opera",
            "opera.exe",
            vec![PathBuf::from(&local).join("Programs\\Opera\\opera.exe")],
        );
        out
    }

    pub fn open_url(url: &str, browser: Option<&str>) -> Result<(), String> {
        if let Some(b) = browser {
            if !b.is_empty() && Path::new(b).is_file() {
                Command::new(b)
                    .arg(url)
                    .spawn()
                    .map_err(|e| format!("打开浏览器失败：{e}"))?;
                return Ok(());
            }
        }
        let verb = to_wide("open");
        let file = to_wide(url);
        let r = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                verb.as_ptr(),
                file.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                SW_SHOWNORMAL,
            )
        };
        if r as isize <= 32 {
            Err("打开浏览器失败".into())
        } else {
            Ok(())
        }
    }

    pub fn open_folder(dir: &std::path::Path) -> Result<(), String> {
        let verb = to_wide("open");
        let file = to_wide(&dir.to_string_lossy());
        let r = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                verb.as_ptr(),
                file.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                SW_SHOWNORMAL,
            )
        };
        if r as isize <= 32 {
            Err("打开文件夹失败".into())
        } else {
            Ok(())
        }
    }

    /// 等另一个进程彻底退出（最多 timeout_ms 毫秒），用于退出后的 WebView2 缓存清理助手。
    pub fn wait_pid_exit(pid: u32, timeout_ms: u32) {
        if pid == 0 {
            return;
        }
        unsafe {
            let h = OpenProcess(SYNCHRONIZE, 0, pid);
            if !h.is_null() {
                let wait = if timeout_ms == 0 { INFINITE } else { timeout_ms };
                WaitForSingleObject(h, wait);
                CloseHandle(h);
            }
        }
    }

    /// 拉起一个同 exe 的隐藏清理助手：主进程退出、WebView2 子进程释放文件后，把缓存目录整个删掉。
    pub fn spawn_webview_cleanup() -> bool {
        let dir = super::webview_data_dir();
        if !dir.exists() {
            return true;
        }
        let Ok(exe) = std::env::current_exe() else {
            return false;
        };
        Command::new(exe)
            .arg("--cleanup-webview")
            .arg(std::process::id().to_string())
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .is_ok()
    }

    pub fn webview2_installed() -> bool {
        use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
        use winreg::RegKey;
        const GUID: &str = "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";
        let keys = [
            (
                RegKey::predef(HKEY_LOCAL_MACHINE),
                format!("SOFTWARE\\WOW6432Node\\Microsoft\\EdgeUpdate\\Clients\\{GUID}"),
            ),
            (
                RegKey::predef(HKEY_LOCAL_MACHINE),
                format!("SOFTWARE\\Microsoft\\EdgeUpdate\\Clients\\{GUID}"),
            ),
            (
                RegKey::predef(HKEY_CURRENT_USER),
                format!("Software\\Microsoft\\EdgeUpdate\\Clients\\{GUID}"),
            ),
        ];
        for (root, sub) in keys {
            if let Ok(k) = root.open_subkey(&sub) {
                if let Ok(pv) = k.get_value::<String, _>("pv") {
                    let pv = pv.trim();
                    if !pv.is_empty() && pv != "0.0.0.0" {
                        return true;
                    }
                }
            }
        }
        let pf86 = std::env::var("ProgramFiles(x86)").unwrap_or_else(|_| "C:\\Program Files (x86)".into());
        let pf = std::env::var("ProgramFiles").unwrap_or_else(|_| "C:\\Program Files".into());
        for base in [
            format!("{pf86}\\Microsoft\\EdgeWebView\\Application"),
            format!("{pf}\\Microsoft\\EdgeWebView\\Application"),
        ] {
            if let Ok(rd) = std::fs::read_dir(&base) {
                for e in rd.flatten() {
                    if e.file_type().map(|t| t.is_dir()).unwrap_or(false) {
                        let name = e.file_name().to_string_lossy().to_string();
                        if name.chars().next().map(|c| c.is_ascii_digit()).unwrap_or(false) {
                            return true;
                        }
                    }
                }
            }
        }
        false
    }

    pub fn show_webview2_missing_dialog() {
        let text = "这台电脑缺少显示界面所需的系统组件（WebView2 运行时）。\n\n点「是」打开微软官方下载页，装好后再打开 GHSpeed；\n点「否」先退出。\n\n（Windows 11 一般自带，Windows 10 多数也有，这台电脑上没检测到。）";
        let title = "GHSpeed · 缺少 WebView2";
        let t = to_wide(text);
        let c = to_wide(title);
        let r = unsafe {
            MessageBoxW(
                std::ptr::null_mut(),
                t.as_ptr(),
                c.as_ptr(),
                MB_YESNO | MB_ICONWARNING | MB_SETFOREGROUND,
            )
        };
        if r == IDYES {
            let verb = to_wide("open");
            let url = to_wide("https://developer.microsoft.com/microsoft-edge/webview2/");
            unsafe {
                ShellExecuteW(
                    std::ptr::null_mut(),
                    verb.as_ptr(),
                    url.as_ptr(),
                    std::ptr::null(),
                    std::ptr::null(),
                    SW_SHOWNORMAL,
                );
            }
        }
    }
}

#[cfg(not(windows))]
mod imp {
    use super::BrowserInfo;

    pub fn flush_dns() {}
    #[allow(dead_code)]
    pub fn is_admin() -> bool {
        false
    }
    pub fn detect_system_proxy() -> Option<String> {
        None
    }
    pub fn detect_browsers() -> Vec<BrowserInfo> {
        Vec::new()
    }
    pub fn open_url(_url: &str, _browser: Option<&str>) -> Result<(), String> {
        Err("非 Windows 环境不支持打开浏览器".into())
    }
    pub fn open_folder(_dir: &std::path::Path) -> Result<(), String> {
        Err("非 Windows 环境不支持打开文件夹".into())
    }
    pub fn wait_pid_exit(_pid: u32, _timeout_ms: u32) {}
    pub fn spawn_webview_cleanup() -> bool {
        true
    }
    pub fn webview2_installed() -> bool {
        false
    }
    pub fn show_webview2_missing_dialog() {}
}

pub use imp::*;

/// 应用自己的 WebView2 数据目录：%LOCALAPPDATA%\GHSpeed\WebView2（退出时删除）
pub fn webview_data_dir() -> PathBuf {
    crate::hosts::data_dir().join("WebView2")
}