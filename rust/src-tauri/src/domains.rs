//! GitHub 全家桶域名清单 + 每个域名的内置候选 IP（在线源全挂时兜底）。
//! 32 个域名 / 94 条候选 / 去重 40 个 IP；前 90 条与 2.1.0 完全一致，另补 4 个官方新边缘 IP 兜底。

use std::collections::HashMap;

pub const MAX_CANDIDATES: usize = 12;

pub struct DomainSpec {
    pub host: &'static str,
    pub ips: &'static [&'static str],
    pub group: &'static str,
}

pub const GROUP_MAIN: &str = "主站";
pub const GROUP_ASSETS: &str = "页面资源";
pub const GROUP_DOWNLOAD: &str = "代码与下载";

pub const DOMAINS: &[DomainSpec] = &[
    // 主站与接口（前 6 个沿用 2.1.0 内置池；后 4 个取自 GitHub 官方 meta 边缘地址，补旧 IP 失效时的覆盖）
    DomainSpec { host: "github.com", ips: &["140.82.112.3", "140.82.113.3", "140.82.114.3", "140.82.116.3", "20.205.243.166", "20.27.177.113", "20.200.245.247", "20.29.134.23", "20.64.190.225", "20.26.156.215"], group: GROUP_MAIN },
    DomainSpec { host: "www.github.com", ips: &["140.82.112.3", "140.82.113.3", "20.205.243.166"], group: GROUP_MAIN },
    DomainSpec { host: "api.github.com", ips: &["140.82.112.5", "140.82.113.5", "140.82.114.5", "20.205.243.168"], group: GROUP_MAIN },
    DomainSpec { host: "gist.github.com", ips: &["140.82.112.4", "140.82.113.4", "20.205.243.167"], group: GROUP_MAIN },
    DomainSpec { host: "github.io", ips: &["185.199.108.153", "185.199.109.153", "185.199.110.153", "185.199.111.153"], group: GROUP_MAIN },
    DomainSpec { host: "github.blog", ips: &["185.199.108.153", "185.199.109.153"], group: GROUP_MAIN },
    DomainSpec { host: "githubstatus.com", ips: &["140.82.112.17", "140.82.113.17"], group: GROUP_MAIN },
    DomainSpec { host: "uploads.github.com", ips: &["140.82.112.3", "140.82.113.3", "20.205.243.166"], group: GROUP_MAIN },
    DomainSpec { host: "central.github.com", ips: &["140.82.112.3", "140.82.113.3"], group: GROUP_MAIN },
    // 静态资源、头像、图片
    DomainSpec { host: "github.githubassets.com", ips: &["185.199.108.154", "185.199.109.154", "185.199.110.154", "185.199.111.154"], group: GROUP_ASSETS },
    DomainSpec { host: "avatars.githubusercontent.com", ips: &["185.199.108.133", "185.199.109.133", "185.199.110.133", "185.199.111.133"], group: GROUP_ASSETS },
    DomainSpec { host: "avatars0.githubusercontent.com", ips: &["185.199.108.133", "185.199.111.133"], group: GROUP_ASSETS },
    DomainSpec { host: "avatars1.githubusercontent.com", ips: &["185.199.108.133", "185.199.111.133"], group: GROUP_ASSETS },
    DomainSpec { host: "avatars2.githubusercontent.com", ips: &["185.199.108.133", "185.199.111.133"], group: GROUP_ASSETS },
    DomainSpec { host: "avatars3.githubusercontent.com", ips: &["185.199.108.133", "185.199.111.133"], group: GROUP_ASSETS },
    DomainSpec { host: "avatars4.githubusercontent.com", ips: &["185.199.108.133", "185.199.111.133"], group: GROUP_ASSETS },
    DomainSpec { host: "avatars5.githubusercontent.com", ips: &["185.199.108.133", "185.199.111.133"], group: GROUP_ASSETS },
    DomainSpec { host: "camo.githubusercontent.com", ips: &["185.199.108.133", "185.199.111.133"], group: GROUP_ASSETS },
    DomainSpec { host: "media.githubusercontent.com", ips: &["185.199.108.133", "185.199.111.133"], group: GROUP_ASSETS },
    DomainSpec { host: "user-images.githubusercontent.com", ips: &["185.199.108.133", "185.199.111.133"], group: GROUP_ASSETS },
    DomainSpec { host: "private-user-images.githubusercontent.com", ips: &["185.199.108.133", "185.199.111.133"], group: GROUP_ASSETS },
    DomainSpec { host: "objects.githubusercontent.com", ips: &["185.199.108.133", "185.199.109.133", "185.199.110.133", "185.199.111.133"], group: GROUP_ASSETS },
    // 代码、发布包、克隆下载
    DomainSpec { host: "raw.githubusercontent.com", ips: &["185.199.108.133", "185.199.109.133", "185.199.110.133", "185.199.111.133"], group: GROUP_DOWNLOAD },
    DomainSpec { host: "gist.githubusercontent.com", ips: &["185.199.108.133", "185.199.111.133"], group: GROUP_DOWNLOAD },
    DomainSpec { host: "codeload.github.com", ips: &["140.82.112.9", "140.82.113.9", "140.82.114.9", "20.205.243.165"], group: GROUP_DOWNLOAD },
    DomainSpec { host: "nodeload.github.com", ips: &["140.82.112.9", "140.82.113.9"], group: GROUP_DOWNLOAD },
    DomainSpec { host: "github-releases.githubusercontent.com", ips: &["185.199.108.133", "185.199.111.133"], group: GROUP_DOWNLOAD },
    DomainSpec { host: "release-assets.githubusercontent.com", ips: &["185.199.108.133", "185.199.111.133"], group: GROUP_DOWNLOAD },
    DomainSpec { host: "objects-origin.githubusercontent.com", ips: &["185.199.108.133", "185.199.111.133"], group: GROUP_DOWNLOAD },
    DomainSpec { host: "github.global.ssl.fastly.net", ips: &["199.232.69.194", "151.101.0.194", "151.101.64.194", "151.101.128.194", "151.101.192.194"], group: GROUP_DOWNLOAD },
    DomainSpec { host: "assets-cdn.github.com", ips: &["185.199.108.153", "185.199.109.153", "185.199.110.153", "185.199.111.153"], group: GROUP_DOWNLOAD },
    DomainSpec { host: "raw.github.com", ips: &["185.199.108.133", "185.199.111.133"], group: GROUP_DOWNLOAD },
];

pub fn domain_names() -> Vec<String> {
    DOMAINS.iter().map(|d| d.host.to_string()).collect()
}

pub fn group_of(host: &str) -> &'static str {
    DOMAINS
        .iter()
        .find(|d| d.host == host)
        .map(|d| d.group)
        .unwrap_or("")
}

/// 内置 IP 池 → (host, [ip...])
pub fn seed_map() -> HashMap<String, Vec<String>> {
    let mut m = HashMap::with_capacity(DOMAINS.len());
    for d in DOMAINS {
        m.insert(
            d.host.to_string(),
            d.ips.iter().map(|s| s.to_string()).collect(),
        );
    }
    m
}

/// 判断一条 hosts 记录是否属于 GitHub，用于清理冲突项。
pub fn is_github_host(h: &str) -> bool {
    let h = h.to_ascii_lowercase();
    h.contains("github") || h.contains("githubusercontent") || h.starts_with("ghcr.io")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn counts_cover_legacy() {
        assert_eq!(DOMAINS.len(), 32);
        let entries: usize = DOMAINS.iter().map(|d| d.ips.len()).sum();
        assert_eq!(entries, 94);
        let uniq: HashSet<&str> = DOMAINS.iter().flat_map(|d| d.ips.iter().copied()).collect();
        assert_eq!(uniq.len(), 40);
        // 旧版 90 条 / 36 个去重 IP 的基线一个都不能少
        assert!(entries >= 90 && uniq.len() >= 36);
        let main = DOMAINS.iter().filter(|d| d.group == GROUP_MAIN).count();
        let assets = DOMAINS.iter().filter(|d| d.group == GROUP_ASSETS).count();
        let dl = DOMAINS.iter().filter(|d| d.group == GROUP_DOWNLOAD).count();
        assert_eq!((main, assets, dl), (9, 13, 10));
    }

    #[test]
    fn github_host_matcher() {
        assert!(is_github_host("github.com"));
        assert!(is_github_host("RAW.githubusercontent.com"));
        assert!(is_github_host("ghcr.io"));
        assert!(!is_github_host("example.com"));
    }
}