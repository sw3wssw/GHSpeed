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
    /// 浏览器 id（空 = 不自动打开）
    pub browser_id: String,
    pub browser_name: String,
    pub browser_path: String,
    pub onboarding_seen: bool,
    /// 提示音（默认关）
    pub sound: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            theme: "dark".into(),
            browser_id: String::new(),
            browser_name: String::new(),
            browser_path: String::new(),
            onboarding_seen: false,
            sound: false,
        }
    }
}

impl Settings {
    pub fn sanitize(&mut self) {
        if !matches!(self.theme.as_str(), "dark" | "light" | "system") {
            self.theme = "dark".into();
        }
        if self.browser_path.is_empty() {
            self.browser_id.clear();
            self.browser_name.clear();
        }
    }
}

pub fn load() -> Settings {
    match fs::read(settings_path()) {
        Ok(bytes) => match serde_json::from_slice::<Settings>(&bytes) {
            Ok(mut s) => {
                s.sanitize();
                s
            }
            Err(_) => Settings::default(),
        },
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