//! 探测层：每个「域名 + IP」做一次真实 TLS 握手 + HTTP 请求。
//! 分两段：先把所有候选快速过一遍首页，再只对 github.com 的最快 5 个验证 git 通道（N×3 → N+6）。
//! 并发 256、单条超时 800ms，与 2.1.0 一致。

use futures_util::stream::FuturesUnordered;
use futures_util::StreamExt;
use rustls::pki_types::ServerName;
use rustls::{ClientConfig, RootCertStore};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::net::SocketAddr;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio_rustls::TlsConnector;

use crate::domains::MAX_CANDIDATES;
use crate::sources::USER_AGENT;

pub const PROBE_TIMEOUT: Duration = Duration::from_millis(800);
pub const WORKERS: usize = 256;
const SEEN_LIMIT: usize = 4096;
const GIT_TOP_N: usize = 5;

#[allow(deprecated)]
pub fn init_crypto() {
    let _ = rustls::crypto::ring::default_provider().install_default();
}

#[allow(deprecated)]
fn tls_config() -> Arc<ClientConfig> {
    static CFG: OnceLock<Arc<ClientConfig>> = OnceLock::new();
    CFG.get_or_init(|| {
        init_crypto();
        let mut roots = RootCertStore::empty();
        roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
        let cfg = ClientConfig::builder()
            .with_root_certificates(roots)
            .with_no_client_auth();
        Arc::new(cfg)
    })
    .clone()
}

#[derive(Debug, Clone, Serialize)]
pub struct NodeCheck {
    pub host: String,
    pub ip: String,
    pub lat_ms: u64,
    pub web_ok: bool,
    pub git_ok: bool,
    pub push_ok: bool,
    pub err: String,
}

fn classify_tls_err(e: &std::io::Error) -> String {
    let s = format!("{e:?}");
    let lower = s.to_ascii_lowercase();
    if lower.contains("certificate")
        || lower.contains("notvalidforname")
        || lower.contains("unknownissuer")
        || lower.contains("certnotvalid")
        || lower.contains("badcertificate")
    {
        "证书不符".into()
    } else if lower.contains("timedout") || lower.contains("timeout") {
        "超时".into()
    } else if lower.contains("unexpectedeof") || lower.contains("connectionaborted") || lower.contains("connectionreset") {
        "连不上".into()
    } else {
        "握手失败".into()
    }
}

/// raw_get 直连指定 IP，SNI 用目标域名发一条 GET。
/// 证书链与主机名均由 rustls 严格校验（webpki 根证书，不跳过任何校验）。
pub async fn raw_get(host: &str, ip: &str, path: &str, timeout: Duration) -> Result<(u16, String, u64), String> {
    let start = Instant::now();
    let addr: SocketAddr = format!("{ip}:443").parse().map_err(|_| "地址不对".to_string())?;
    // 与旧版 net.Dialer{Timeout: 800ms} 一致：TCP 连接 + TLS 握手共用一个 800ms 预算，
    // 避免卡死的候选把两段超时叠加成 1.6s，拖慢整轮测速。
    let handshake = async {
        let tcp = TcpStream::connect(addr).await.map_err(|_| "连不上".to_string())?;
        let _ = tcp.set_nodelay(true);
        let connector = TlsConnector::from(tls_config());
        let server_name = ServerName::try_from(host.to_string()).map_err(|_| "域名不对".to_string())?;
        connector
            .connect(server_name, tcp)
            .await
            .map_err(|e| classify_tls_err(&e))
    };
    let mut tls = match tokio::time::timeout(timeout, handshake).await {
        Ok(Ok(s)) => s,
        Ok(Err(e)) => return Err(e),
        Err(_) => return Err("超时".into()),
    };
    let lat = start.elapsed().as_millis() as u64;

    let req = format!(
        "GET {path} HTTP/1.1\r\nHost: {host}\r\nUser-Agent: {USER_AGENT}\r\nAccept: */*\r\nConnection: close\r\n\r\n"
    );
    let io = async {
        tls.write_all(req.as_bytes()).await.map_err(|_| "发送失败".to_string())?;
        let mut buf: Vec<u8> = Vec::with_capacity(2048);
        let mut tmp = [0u8; 2048];
        loop {
            let n = tls.read(&mut tmp).await.map_err(|_| "无响应".to_string())?;
            if n == 0 {
                break;
            }
            buf.extend_from_slice(&tmp[..n]);
            if buf.windows(4).any(|w| w == b"\r\n\r\n") || buf.len() > 16384 {
                break;
            }
        }
        Ok::<Vec<u8>, String>(buf)
    };
    let buf = match tokio::time::timeout(timeout, io).await {
        Ok(Ok(b)) => b,
        Ok(Err(e)) => return Err(e),
        Err(_) => return Err("超时".into()),
    };

    let head = String::from_utf8_lossy(&buf);
    let mut lines = head.split("\r\n");
    let status_line = lines.next().unwrap_or("");
    let code: u16 = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse().ok())
        .ok_or_else(|| "无响应".to_string())?;
    let mut ctype = String::new();
    for l in lines.take(32) {
        if l.is_empty() {
            break;
        }
        if let Some((k, v)) = l.split_once(':') {
            if k.eq_ignore_ascii_case("content-type") {
                ctype = v.trim().to_string();
            }
        }
    }
    Ok((code, ctype, lat))
}

/// 只做一次握手，判断这个 IP 能不能打开这个域名的首页。
pub async fn probe(host: &str, ip: &str, timeout: Duration) -> NodeCheck {
    let mut r = NodeCheck {
        host: host.to_string(),
        ip: ip.to_string(),
        lat_ms: 0,
        web_ok: false,
        git_ok: false,
        push_ok: false,
        err: String::new(),
    };
    match raw_get(host, ip, "/", timeout).await {
        Ok((code, _, lat)) => {
            r.lat_ms = lat;
            r.web_ok = (200..400).contains(&code);
            if !r.web_ok {
                r.err = format!("HTTP {code}");
            }
        }
        Err(e) => r.err = e,
    }
    r
}

/// 验证 github.com 上的读（clone）和写（push）通道。
pub async fn check_git(ip: &str, timeout: Duration) -> (bool, bool) {
    let clone = raw_get(
        "github.com",
        ip,
        "/git/git.git/info/refs?service=git-upload-pack",
        timeout,
    )
    .await;
    let git_ok = matches!(&clone, Ok((200, ct, _)) if ct.to_ascii_lowercase().contains("x-git-upload-pack-advertisement"));
    let push = raw_get(
        "github.com",
        ip,
        "/git/git.git/info/refs?service=git-receive-pack",
        timeout,
    )
    .await;
    let push_ok = matches!(&push, Ok((c, _, _)) if *c == 401 || *c == 200 || *c == 403);
    (git_ok, push_ok)
}

pub struct ProbeOutcome {
    pub checks: Vec<NodeCheck>,
    pub total: usize,
    pub cancelled: bool,
}

struct Job {
    host: String,
    ip: String,
}

async fn wait_cancel(flag: Arc<AtomicBool>) {
    loop {
        if flag.load(Ordering::Relaxed) {
            return;
        }
        tokio::time::sleep(Duration::from_millis(30)).await;
    }
}

async fn push_map(
    job_tx: &async_channel::Sender<Job>,
    seen: &mut HashSet<String>,
    per_host: &mut HashMap<String, usize>,
    total: &AtomicUsize,
    map: HashMap<String, Vec<String>>,
    capped: bool,
) {
    for (h, ips) in map {
        for ip in ips {
            if seen.len() >= SEEN_LIMIT {
                return;
            }
            let key = format!("{h}|{ip}");
            if seen.contains(&key) {
                continue;
            }
            if capped {
                let c = per_host.entry(h.clone()).or_insert(0);
                if *c >= MAX_CANDIDATES {
                    continue;
                }
                *c += 1;
            } else {
                *per_host.entry(h.clone()).or_insert(0) += 1;
            }
            seen.insert(key);
            total.fetch_add(1, Ordering::Relaxed);
            if job_tx.send(Job { host: h.clone(), ip }).await.is_err() {
                return;
            }
        }
    }
}

/// 边来边测：先测内置池，DNS 和在线源到了就接着测。
/// 进度回调参数：(已测, 已发现的候选总数, 已可用数, 当前最快延迟)
pub async fn probe_stream(
    seed: HashMap<String, Vec<String>>,
    mut more: tokio::sync::mpsc::Receiver<HashMap<String, Vec<String>>>,
    timeout: Duration,
    cancel: Arc<AtomicBool>,
    on_progress: Arc<dyn Fn(usize, usize, usize, Option<u64>) + Send + Sync>,
) -> ProbeOutcome {
    let (job_tx, job_rx) = async_channel::unbounded::<Job>();
    let (res_tx, res_rx) = async_channel::unbounded::<NodeCheck>();
    let total = Arc::new(AtomicUsize::new(0));

    let feeder = {
        let job_tx = job_tx.clone();
        let total = total.clone();
        tokio::spawn(async move {
            let mut seen: HashSet<String> = HashSet::new();
            let mut per_host: HashMap<String, usize> = HashMap::new();
            push_map(&job_tx, &mut seen, &mut per_host, &total, seed, false).await;
            while let Some(m) = more.recv().await {
                push_map(&job_tx, &mut seen, &mut per_host, &total, m, true).await;
            }
        })
    };
    drop(job_tx);

    let mut pool = FuturesUnordered::new();
    for _ in 0..WORKERS {
        let rx = job_rx.clone();
        let tx = res_tx.clone();
        pool.push(async move {
            while let Ok(job) = rx.recv().await {
                let r = probe(&job.host, &job.ip, timeout).await;
                if tx.send(r).await.is_err() {
                    break;
                }
            }
        });
    }
    drop(job_rx);
    drop(res_tx);

    let mut results: Vec<NodeCheck> = Vec::with_capacity(512);
    let mut alive = 0usize;
    let mut best_lat: Option<u64> = None;
    let mut cancelled = false;

    loop {
        tokio::select! {
            biased;
            _ = wait_cancel(cancel.clone()) => { cancelled = true; break; }
            r = res_rx.recv() => {
                match r {
                    Ok(nc) => {
                        if nc.web_ok {
                            alive += 1;
                            best_lat = Some(best_lat.map_or(nc.lat_ms, |b| b.min(nc.lat_ms)));
                        }
                        results.push(nc);
                        let done = results.len();
                        if done % 4 == 0 {
                            let t = total.load(Ordering::Relaxed);
                            on_progress(done, t, alive, best_lat);
                        }
                    }
                    Err(_) => break,
                }
            }
            Some(_) = pool.next(), if !pool.is_empty() => {}
        }
    }

    feeder.abort();
    drop(pool);

    let total_n = total.load(Ordering::Relaxed);
    if !cancelled {
        on_progress(results.len(), total_n, alive, best_lat);
    }
    ProbeOutcome {
        checks: results,
        total: total_n,
        cancelled,
    }
}

/// 从 github.com 的可用结果里挑最快的几个，并发验证 git 通道，把结果写回原表。
pub async fn check_git_top(results: &mut [NodeCheck], timeout: Duration) {
    let mut idx: Vec<usize> = results
        .iter()
        .enumerate()
        .filter(|(_, r)| r.host == "github.com" && r.web_ok)
        .map(|(i, _)| i)
        .collect();
    if idx.is_empty() {
        return;
    }
    idx.sort_by_key(|&i| results[i].lat_ms);
    idx.truncate(GIT_TOP_N);

    let futs = idx.iter().map(|&i| {
        let ip = results[i].ip.clone();
        async move {
            let (g, p) = check_git(&ip, timeout).await;
            (i, g, p)
        }
    });
    for (i, g, p) in futures_util::future::join_all(futs).await {
        results[i].git_ok = g;
        results[i].push_ok = p;
    }
}

pub fn is_usable(c: &NodeCheck) -> bool {
    c.web_ok && (c.host != "github.com" || c.git_ok)
}

/// 每个域名挑一条最快的可用线路，主站不通就整批作废。
pub fn pick_best(checks: &[NodeCheck]) -> Option<HashMap<String, String>> {
    let mut group: HashMap<&str, Vec<&NodeCheck>> = HashMap::new();
    for c in checks {
        if is_usable(c) {
            group.entry(c.host.as_str()).or_default().push(c);
        }
    }
    if !group.contains_key("github.com") {
        return None;
    }
    let mut best = HashMap::with_capacity(group.len());
    for (host, list) in group {
        let top = list.iter().min_by_key(|c| c.lat_ms).unwrap();
        best.insert(host.to_string(), top.ip.clone());
    }
    Some(best)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn nc(host: &str, ip: &str, lat: u64, web: bool, git: bool) -> NodeCheck {
        NodeCheck {
            host: host.into(),
            ip: ip.into(),
            lat_ms: lat,
            web_ok: web,
            git_ok: git,
            push_ok: false,
            err: String::new(),
        }
    }

    #[test]
    fn pick_best_respects_rules() {
        let checks = vec![
            nc("github.com", "1.1.1.1", 300, true, false), // 网页通但 git 不通 → 不可用
            nc("github.com", "2.2.2.2", 200, true, true),
            nc("github.com", "3.3.3.3", 100, true, true),
            nc("api.github.com", "4.4.4.4", 400, true, false),
            nc("api.github.com", "5.5.5.5", 150, true, false),
            nc("raw.githubusercontent.com", "6.6.6.6", 90, false, false),
        ];
        let best = pick_best(&checks).unwrap();
        assert_eq!(best.get("github.com").unwrap(), "3.3.3.3");
        assert_eq!(best.get("api.github.com").unwrap(), "5.5.5.5");
        assert!(!best.contains_key("raw.githubusercontent.com"));
        assert_eq!(best.len(), 2);
    }

    #[test]
    fn pick_best_none_when_main_blocked() {
        let checks = vec![
            nc("github.com", "1.1.1.1", 300, true, false),
            nc("api.github.com", "4.4.4.4", 400, true, false),
        ];
        assert!(pick_best(&checks).is_none());
    }

    }