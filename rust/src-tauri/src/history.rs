//! 使用记录：%LOCALAPPDATA%\GHSpeed\history.json
//! 每次加速记一条（时间、线路和 IP、耗时和延迟、成功失败），只存本机，不离开这台电脑。
//! 同文件里顺带保存「最近一次测速结果」，供测速结果页在重启后仍能查看。

use crate::pipeline::AccelerationResult;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;

pub const MAX_ENTRIES: usize = 200;

pub fn history_path() -> PathBuf {
    crate::hosts::data_dir().join("history.json")
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HistoryEntry {
    pub id: u64,
    pub time: String,
    pub ok: bool,
    pub ip: String,
    pub latency_ms: u64,
    pub total_ms: u64,
    pub speed_kbps: f64,
    pub domains: usize,
    pub attempts: u32,
    pub note: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct HistoryStore {
    pub last_result: Option<AccelerationResult>,
    pub entries: Vec<HistoryEntry>,
}

pub fn load() -> HistoryStore {
    match fs::read(history_path()) {
        Ok(bytes) => serde_json::from_slice::<HistoryStore>(&bytes).unwrap_or_default(),
        Err(_) => HistoryStore::default(),
    }
}

pub fn save(store: &HistoryStore) -> Result<(), String> {
    let dir = crate::hosts::data_dir();
    fs::create_dir_all(&dir).map_err(|e| format!("建不了数据目录：{e}"))?;
    let path = history_path();
    let tmp = path.with_extension("json.tmp");
    let data = serde_json::to_vec(store).map_err(|e| e.to_string())?;
    fs::write(&tmp, &data).map_err(|e| format!("保存记录失败：{e}"))?;
    fs::rename(&tmp, &path)
        .or_else(|_| {
            let _ = fs::remove_file(&path);
            fs::rename(&tmp, &path)
        })
        .or_else(|_| fs::write(&path, &data))
        .map_err(|e| format!("保存记录失败：{e}"))
}

/// 追加一条记录；成功时顺带更新最近一次测速的详细结果。
pub fn append_entry(entry: &HistoryEntry, last_result: Option<&AccelerationResult>) {
    let mut store = load();
    store.entries.insert(0, entry.clone());
    store.entries.truncate(MAX_ENTRIES);
    if let Some(r) = last_result {
        store.last_result = Some(r.clone());
    }
    let _ = save(&store);
}

/// 清空使用记录（最近一次测速结果保留，它不是「记录」，是当前测速页的数据）。
pub fn clear_entries() -> Result<(), String> {
    let mut store = load();
    store.entries.clear();
    save(&store)
}

pub fn get_last_result() -> Option<AccelerationResult> {
    load().last_result
}