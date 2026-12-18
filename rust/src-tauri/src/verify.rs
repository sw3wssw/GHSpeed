//! 实测层：不靠猜。真的走系统解析访问 GitHub，真的下载一段数据，真的敲一次上传入口。

use crate::sources::build_client;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use std::time::{Duration, Instant};

pub const DOWNLOAD_LIMIT: u64 = 2 << 20; // 2MB
pub const DOWNLOAD_URL: &str = "https://codeload.github.com/git/git/tar.gz/refs/heads/master";
pub const PUSH_PROBE_URL: &str = "https://github.com/git/git.git/info/refs?service=git-receive-pack";

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct VerifyRow {
    pub name: String,
    pub ok: bool,
    pub latency_ms: u64,
    pub note: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SpeedResult {
    pub ok: bool,
    pub bytes: u64,
    pub elapsed_ms: u64,
    pub kbps: f64,
    pub mbps: f64,
    pub err: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PushInfo {
    pub ok: bool,
    pub code: u16,
    pub latency_ms: u64,
}

fn short_err(e: &reqwest::Error) -> String {
    if e.is_timeout() {
        "超时".into()
    } else if e.is_connect() {
        "连不上".into()
    } else {
        "请求失败".into()
    }
}

/// 五项端到端验证，走系统正常解析（hosts 已生效），模拟用户真访问。
pub async fn verify_all() -> Vec<VerifyRow> {
    let items: [(&str, &str); 5] = [
        ("打开 GitHub 首页", "https://github.com/"),
        ("调用 GitHub 接口", "https://api.github.com/"),
        ("读取仓库里的文件", "https://raw.githubusercontent.com/"),
        ("克隆 / 拉取仓库", "https://github.com/git/git.git/info/refs?service=git-upload-pack"),
        ("推送 / 更新仓库", "https://github.com/git/git.git/info/refs?service=git-receive-pack"),
    ];
    let futs = items.iter().map(|(name, url)| async move {
        let client = build_client(Duration::from_secs(10));
        let mut row = VerifyRow {
            name: name.to_string(),
            ok: false,
            latency_ms: 0,
            note: String::new(),
        };
        let start = Instant::now();
        match client.get(*url).header("Accept", "*/*").send().await {
            Ok(resp) => {
                row.latency_ms = start.elapsed().as_millis() as u64;
                let code = resp.status().as_u16();
                row.ok = (200..400).contains(&code) || code == 401 || code == 403;
                if !row.ok {
                    row.note = format!("HTTP {code}");
                }
            }
            Err(e) => {
                row.note = short_err(&e);
            }
        }
        row
    });
    futures_util::future::join_all(futs).await
}

/// 从 GitHub 真实拉取一个仓库归档流，读满 2MB 就断开，用真实字节数除以真实耗时。
pub async fn measure_download() -> SpeedResult {
    let mut out = SpeedResult::default();
    let client = build_client(Duration::from_secs(20));
    let start = Instant::now();
    let resp = match client.get(DOWNLOAD_URL).header("Accept", "*/*").send().await {
        Ok(r) => r,
        Err(e) => {
            out.err = short_err(&e);
            return out;
        }
    };
    let status = resp.status().as_u16();
    if status != 200 {
        out.err = format!("HTTP {status}");
        return out;
    }
    let mut stream = resp.bytes_stream();
    let mut n: u64 = 0;
    let mut stream_err: Option<String> = None;
    while n < DOWNLOAD_LIMIT {
        match stream.next().await {
            Some(Ok(chunk)) => {
                n += chunk.len() as u64;
            }
            Some(Err(e)) => {
                stream_err = Some(short_err(&e));
                break;
            }
            None => break,
        }
    }
    let elapsed = start.elapsed();
    out.bytes = n.min(DOWNLOAD_LIMIT);
    out.elapsed_ms = elapsed.as_millis().max(1) as u64;
    out.kbps = out.bytes as f64 / 1024.0 / elapsed.as_secs_f64().max(0.001);
    out.mbps = out.kbps / 1024.0;
    if let Some(e) = stream_err {
        out.err = e;
        return out;
    }
    if out.bytes < 64 * 1024 {
        out.err = "数据太少，测不准".into();
        return out;
    }
    out.ok = true;
    out
}

/// 探一次 GitHub 的写入口。未登录访问会返回 401，这恰恰说明这条路能走到接收端。
pub async fn check_push_channel() -> PushInfo {
    let mut info = PushInfo::default();
    let client = build_client(Duration::from_secs(10));
    let start = Instant::now();
    match client.get(PUSH_PROBE_URL).header("Accept", "*/*").send().await {
        Ok(resp) => {
            info.latency_ms = start.elapsed().as_millis() as u64;
            info.code = resp.status().as_u16();
            info.ok = info.code == 401 || info.code == 200 || info.code == 403;
        }
        Err(_) => {
            info.ok = false;
        }
    }
    info
}