//! 线路来源：并发拉取公开 hosts 数据源，同时用本机 DNS 和内置池兜底。
//! 拿够就开跑，不等最慢的那个源（与 2.1.0 相同：12 个源、预算 1s、拿到 3 个就够）。

use crate::domains;
use serde::Serialize;
use std::collections::HashMap;
use std::net::IpAddr;
use std::time::Duration;

pub const USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) GHSpeed/3.0";

pub const HOST_SOURCES: [&str; 12] = [
    "https://gitlab.com/ineo6/hosts/-/raw/master/hosts",
    "https://cdn.jsdelivr.net/gh/ineo6/hosts@master/hosts",
    "https://fastly.jsdelivr.net/gh/ineo6/hosts@master/hosts",
    "https://gcore.jsdelivr.net/gh/ineo6/hosts@master/hosts",
    "https://testingcf.jsdelivr.net/gh/ineo6/hosts@master/hosts",
    "https://raw.gitmirror.com/ineo6/hosts/master/hosts",
    "https://ghproxy.net/https://raw.githubusercontent.com/ineo6/hosts/master/hosts",
    "https://gh-proxy.com/https://raw.githubusercontent.com/ineo6/hosts/master/hosts",
    "https://raw.gitmirror.com/521xueweihan/GitHub520/main/hosts",
    "https://cdn.jsdelivr.net/gh/521xueweihan/GitHub520@main/hosts",
    "https://hub.gitmirror.com/https://raw.githubusercontent.com/ineo6/hosts/master/hosts",
    "https://raw.kgithub.com/ineo6/hosts/master/hosts",
];

pub const SOURCE_BUDGET: Duration = Duration::from_millis(1000);
pub const SOURCE_ENOUGH: usize = 3;
const SOURCE_TIMEOUT: Duration = Duration::from_millis(3000);
const DNS_TIMEOUT: Duration = Duration::from_millis(600);

#[derive(Debug, Clone, Serialize)]
pub struct SourceStat {
    pub label: String,
    pub url: String,
    pub ok: bool,
    pub count: usize,
    pub note: String,
}

pub fn source_label(url: &str) -> String {
    let rest = url.trim_start_matches("https://").trim_start_matches("http://");
    let mut parts = rest.splitn(3, '/');
    let host = parts.next().unwrap_or(rest);
    let path = parts.next().unwrap_or("");
    let repo = if path.contains("ineo6") {
        "ineo6/hosts"
    } else if path.contains("521xueweihan") {
        "GitHub520"
    } else {
        ""
    };
    if repo.is_empty() {
        host.to_string()
    } else {
        format!("{host} · {repo}")
    }
}

/// 解析 hosts 文本：IP host1 host2 ...
pub fn parse_hosts_body(body: &str) -> HashMap<String, Vec<String>> {
    let mut res: HashMap<String, Vec<String>> = HashMap::new();
    for raw in body.lines() {
        let mut line = raw.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if let Some(pos) = line.find('#') {
            line = line[..pos].trim();
        }
        let mut fields = line.split_whitespace();
        let ip = match fields.next() {
            Some(ip) => ip,
            None => continue,
        };
        if ip.parse::<std::net::Ipv4Addr>().is_err() {
            continue;
        }
        for h in fields {
            let h = h.trim().to_ascii_lowercase();
            if h.is_empty() || !h.contains('.') {
                continue;
            }
            res.entry(h).or_default().push(ip.to_string());
        }
    }
    res
}

fn count_map(m: &HashMap<String, Vec<String>>) -> usize {
    m.values().map(|v| v.len()).sum()
}

async fn fetch_one(client: &reqwest::Client, url: &str) -> Result<HashMap<String, Vec<String>>, String> {
    let resp = client
        .get(url)
        .header("User-Agent", USER_AGENT)
        .header("Accept", "*/*")
        .send()
        .await
        .map_err(|e| short_req_err(&e))?;
    if resp.status().as_u16() != 200 {
        return Err(format!("HTTP {}", resp.status().as_u16()));
    }
    let mut body: Vec<u8> = Vec::with_capacity(4096);
    let mut stream = resp;
    while let Some(chunk) = stream.chunk().await.map_err(|e| short_req_err(&e))? {
        let room = 512 * 1024usize.saturating_sub(body.len());
        if room == 0 {
            break;
        }
        let take = chunk.len().min(room);
        body.extend_from_slice(&chunk[..take]);
        if body.len() >= 512 * 1024 {
            break;
        }
    }
    let text = String::from_utf8_lossy(&body);
    let map = parse_hosts_body(&text);
    if map.is_empty() {
        return Err("没有可用内容".into());
    }
    Ok(map)
}

fn short_req_err(e: &reqwest::Error) -> String {
    if e.is_timeout() {
        "超时".into()
    } else if e.is_connect() {
        "连不上".into()
    } else {
        "拿不到".into()
    }
}

pub fn build_client(timeout: Duration) -> reqwest::Client {
    reqwest::Client::builder()
        .timeout(timeout)
        .connect_timeout(timeout)
        .no_proxy()
        .redirect(reqwest::redirect::Policy::limited(4))
        .pool_max_idle_per_host(0)
        .user_agent(USER_AGENT)
        .build()
        .expect("http client")
}

/// 并发拉所有源，够数就走，或者到点就走；同时记录每个源的情况。
pub async fn fetch_sources() -> (HashMap<String, Vec<String>>, Vec<SourceStat>) {
    let client = build_client(SOURCE_TIMEOUT);
    let (tx, mut rx) = tokio::sync::mpsc::channel::<(usize, Result<HashMap<String, Vec<String>>, String>)>(16);

    let mut handles = Vec::with_capacity(HOST_SOURCES.len());
    for (i, url) in HOST_SOURCES.iter().enumerate() {
        let client = client.clone();
        let url = url.to_string();
        let tx = tx.clone();
        handles.push(tokio::spawn(async move {
            let r = fetch_one(&client, &url).await;
            let _ = tx.send((i, r)).await;
        }));
    }
    drop(tx);

    let mut merged: HashMap<String, Vec<String>> = HashMap::new();
    let mut stats: Vec<SourceStat> = HOST_SOURCES
        .iter()
        .map(|u| SourceStat {
            label: source_label(u),
            url: u.to_string(),
            ok: false,
            count: 0,
            note: "没等到".into(),
        })
        .collect();

    let deadline = tokio::time::Instant::now() + SOURCE_BUDGET;
    let mut received = 0usize;
    let mut ok_count = 0usize;
    while received < HOST_SOURCES.len() {
        let next = tokio::time::timeout_at(deadline, rx.recv()).await;
        let (i, r) = match next {
            Ok(Some(v)) => v,
            Ok(None) => break,
            Err(_) => break,
        };
        received += 1;
        match r {
            Ok(map) => {
                let n = count_map(&map);
                stats[i].ok = true;
                stats[i].count = n;
                stats[i].note = "正常".into();
                ok_count += 1;
                for (h, ips) in map {
                    merged.entry(h).or_default().extend(ips);
                }
                if ok_count >= SOURCE_ENOUGH {
                    break;
                }
            }
            Err(e) => {
                stats[i].note = e;
            }
        }
    }
    for h in handles {
        h.abort();
    }
    (merged, stats)
}

/// 用本机 DNS 补充候选（每域名最多等 600ms，只收 IPv4）。
pub async fn seed_from_dns(hosts: &[String]) -> HashMap<String, Vec<String>> {
    let mut set = tokio::task::JoinSet::new();
    for h in hosts.to_vec() {
        set.spawn(async move {
            let ips: Option<Vec<String>> = {
                let host = h.as_str();
                let fut = tokio::net::lookup_host((host, 443u16));
                match tokio::time::timeout(DNS_TIMEOUT, fut).await {
                    Ok(Ok(addrs)) => {
                        let list: Vec<String> = addrs
                            .filter_map(|a| match a.ip() {
                                IpAddr::V4(v4) => Some(v4.to_string()),
                                IpAddr::V6(_) => None,
                            })
                            .collect();
                        if list.is_empty() { None } else { Some(list) }
                    }
                    _ => None,
                }
            };
            ips.map(|ips| (h, ips))
        });
    }
    let mut res: HashMap<String, Vec<String>> = HashMap::new();
    while let Some(r) = set.join_next().await {
        if let Ok(Some((h, ips))) = r {
            res.insert(h, ips);
        }
    }
    res
}

/// 用阿里公共 DNS 的 DoH 接口补充候选：本机 DNS 被污染/返回过时 IP 时，这里能拿到更接近当前可用的地址。
/// 只取 IPv4 A 记录；任一域名失败就跳过，不拖慢整体流程。
pub async fn seed_from_doh(hosts: &[String]) -> HashMap<String, Vec<String>> {
    let client = build_client(Duration::from_millis(900));
    let mut set = tokio::task::JoinSet::new();
    for h in hosts.to_vec() {
        let client = client.clone();
        set.spawn(async move {
            let url = format!("https://dns.alidns.com/resolve?name={}&type=A", h);
            let resp = client.get(&url).send().await.ok()?;
            if !resp.status().is_success() {
                return None;
            }
            let body = resp.bytes().await.ok()?;
            let v: serde_json::Value = serde_json::from_slice(&body).ok()?;
            let mut ips: Vec<String> = Vec::new();
            if let Some(ans) = v.get("Answer").and_then(|a| a.as_array()) {
                for item in ans {
                    let t = item.get("type").and_then(|x| x.as_u64()).unwrap_or(0);
                    if t != 1 {
                        continue;
                    }
                    if let Some(data) = item.get("data").and_then(|x| x.as_str()) {
                        if data.parse::<std::net::Ipv4Addr>().is_ok() && !ips.iter().any(|x| x == data) {
                            ips.push(data.to_string());
                        }
                    }
                }
            }
            if ips.is_empty() { None } else { Some((h, ips)) }
        });
    }
    let mut res: HashMap<String, Vec<String>> = HashMap::new();
    while let Some(r) = set.join_next().await {
        if let Ok(Some((h, ips))) = r {
            res.insert(h, ips);
        }
    }
    res
}

#[allow(dead_code)]
pub fn builtin_count() -> usize {
    domains::DOMAINS.iter().map(|d| d.ips.len()).sum()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_body_works() {
        let body = "# comment\n140.82.113.3 github.com  WWW.github.com # inline\nnot-an-ip foo.com\n2001:db8::1 v6.example.com\n185.199.108.133 raw.githubusercontent.com\n";
        let m = parse_hosts_body(body);
        assert_eq!(m.get("github.com").unwrap(), &vec!["140.82.113.3".to_string()]);
        assert_eq!(m.get("www.github.com").unwrap().len(), 1);
        assert!(!m.contains_key("foo.com"));
        assert!(!m.contains_key("v6.example.com"));
        assert_eq!(m.get("raw.githubusercontent.com").unwrap().len(), 1);
    }

    #[test]
    fn labels_are_short() {
        assert_eq!(source_label(HOST_SOURCES[0]), "gitlab.com · ineo6/hosts");
        assert_eq!(source_label(HOST_SOURCES[8]), "raw.gitmirror.com · GitHub520");
        assert!(!source_label(HOST_SOURCES[6]).is_empty());
    }

    }