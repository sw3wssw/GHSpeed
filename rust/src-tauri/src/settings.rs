//! 应用设置：%LOCALAPPDATA%\GHSpeed\settings.json

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;

pub fn settings_path() -> PathBuf {
    crate::hosts::data_dir().join("settings.json")
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    /// "dark" | "light" | "system"
    pub theme: String,
    /// 浏览器 id（空 = 系统默认浏览器）
    pub browser_id: String,
    pub browser_name: String,
    pub browser_path: String,
    /// 新手引导是否已看过（3.1 起全新安装默认弹一次引导）
    pub onboarding_seen: bool,
    /// 提示音（默认开）
    pub sound: bool,
    /// 加速成功后自动打开 GitHub（默认关）
    pub auto_open: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            theme: "system".into(),
            browser_id: String::new(),
            browser_name: String::new(),
            browser_path: String::new(),
            onboarding_seen: false,
            sound: true,
            auto_open: false,
        }
    }
}

impl Settings {
    pub fn sanitize(&mut self) {
        if !matches!(self.theme.as_str(), "dark" | "light" | "system") {
            self.theme = "system".into();
        }
        if self.browser_path.is_empty() {
            self.browser_id.clear();
            self.browser_name.clear();
        }
    }
}

pub fn load() -> Settings {
    match fs::read(settings_path()) {
        Ok(bytes) => {
            // 3.0.0 的旧设置没有 auto_open 字段；升级到 3.1 时套用新默认（跟随系统、提示音开、不自动打开）
            let legacy = serde_json::from_slice::<serde_json::Value>(&bytes)
                .ok()
                .and_then(|v| v.as_object().map(|o| !o.contains_key("auto_open")))
                .unwrap_or(false);
            match serde_json::from_slice::<Settings>(&bytes) {
                Ok(mut s) => {
                    if legacy {
                        s.theme = "system".into();
                        s.sound = true;
                        s.auto_open = false;
                        let _ = save(&s);
                    }
                    s.sanitize();
                    s
                }
                Err(_) => Settings::default(),
            }
        }
        Err(_) => Settings::default(),
    }
}

pub fn save(s: &Settings) -> Result<(), String> {
    let dir = crate::hosts::data_dir();
    fs::create_dir_all(&dir).map_err(|e| format!("建不了数据目录：{e}"))?;
    let path = settings_path();
    let tmp = path.with_extension("json.tmp");
    let data = serde_json::to_vec_pretty(s).map_err(|e| e.to_string())?;
    fs::write(&tmp, &data).map_err(|e| format!("保存设置失败：{e}"))?;
    fs::rename(&tmp, &path).or_else(|_| {
        let _ = fs::remove_file(&path);
        fs::rename(&tmp, &path)
    }).or_else(|_| fs::write(&path, &data)).map_err(|e| format!("保存设置失败：{e}"))
}