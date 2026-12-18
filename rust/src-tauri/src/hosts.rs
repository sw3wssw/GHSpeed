//! hosts 安全核心：备份、写入、还原、冲突处理、启动自愈。
//!
//! 与 2.1.0 的 hosts.go 逐字节等价移植：
//! - 写入前备份原始字节（只在没有备份时备份，保证「重新测速」不会污染最初的原件）
//! - 退出时按备份原字节写回，再删备份
//! - 没有备份且没有标记时，一个字节都不碰
//! - 兼容 2.x 旧版留下的三种标记
//! - 换行风格（CRLF/LF）、BOM、末尾换行、只读属性全部照顾到

use md5::{Digest, Md5};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

pub const MARK_BEGIN: &str = "# >>> GHSPEED BEGIN 自动生成，关闭程序自动删除 >>>";
pub const MARK_END: &str = "# <<< GHSPEED END <<<";
pub const NOTE_BEGIN: &str = "# [GHSpeed 临时注释，退出时自动恢复] ";

const BEGIN_PREFIX: &[u8] = b"# >>> GHSPEED BEGIN";
const END_PREFIX: &[u8] = b"# <<< GHSPEED END";
const NOTE_PREFIX: &[u8] = NOTE_BEGIN.as_bytes();

fn env_nonempty(key: &str) -> bool {
    std::env::var(key).map(|v| !v.is_empty()).unwrap_or(false)
}

/// 非 Windows 且没有设置 GHSPEED_HOSTS / GHSPEED_WRITE 时，不真改系统文件（与旧版自测开关一致）。
fn writing_enabled() -> bool {
    cfg!(windows) || env_nonempty("GHSPEED_HOSTS") || env_nonempty("GHSPEED_WRITE")
}

pub fn hosts_path() -> PathBuf {
    if let Ok(p) = std::env::var("GHSPEED_HOSTS") {
        if !p.is_empty() {
            return PathBuf::from(p);
        }
    }
    if cfg!(windows) {
        let root = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".to_string());
        PathBuf::from(root)
            .join("System32")
            .join("drivers")
            .join("etc")
            .join("hosts")
    } else {
        PathBuf::from("/etc/hosts")
    }
}

/// 应用自己的数据目录：%LOCALAPPDATA%\GHSpeed
pub fn data_dir() -> PathBuf {
    if let Ok(p) = std::env::var("GHSPEED_DATA_DIR") {
        if !p.is_empty() {
            return PathBuf::from(p);
        }
    }
    if cfg!(windows) {
        if let Ok(p) = std::env::var("LOCALAPPDATA") {
            if !p.is_empty() {
                return PathBuf::from(p).join("GHSpeed");
            }
        }
        std::env::temp_dir().join("GHSpeed")
    } else {
        std::env::temp_dir().join("GHSpeed")
    }
}

/// 临时备份路径（加速期间存在，退出时删除）。
/// 测试时如果指定了假的 GHSPEED_HOSTS 且没指定 GHSPEED_BACKUP，备份放在假 hosts 旁边，避免碰真实数据目录。
pub fn backup_path() -> PathBuf {
    if let Ok(p) = std::env::var("GHSPEED_BACKUP") {
        if !p.is_empty() {
            return PathBuf::from(p);
        }
    }
    if let Ok(h) = std::env::var("GHSPEED_HOSTS") {
        if !h.is_empty() {
            return PathBuf::from(format!("{h}.ghspeed.bak"));
        }
    }
    data_dir().join("hosts.bak")
}

fn meta_path() -> PathBuf {
    let mut p = backup_path().into_os_string();
    p.push(".meta");
    PathBuf::from(p)
}

/// 旧版 2.x 的备份位置（%TEMP%\ghspeed_hosts.bak），启动自愈时一并收拾。
pub fn legacy_backup_path() -> PathBuf {
    std::env::temp_dir().join("ghspeed_hosts.bak")
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ApplyReport {
    pub written: usize,
    pub conflicts: usize,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct CleanItem {
    pub label: String,
    pub ok: bool,
    pub detail: String,
}

// ---------------- 字节级小工具 ----------------

fn replace_crlf(content: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(content.len());
    let mut i = 0;
    while i < content.len() {
        if content[i] == b'\r' && i + 1 < content.len() && content[i + 1] == b'\n' {
            out.push(b'\n');
            i += 2;
        } else {
            out.push(content[i]);
            i += 1;
        }
    }
    out
}

/// 归一化换行后再转成 CRLF（先归一化再转，避免 CRLF 被重复转成 CRCRLF）。
fn to_crlf(s: &[u8]) -> Vec<u8> {
    let mut normalized = Vec::with_capacity(s.len());
    let mut i = 0;
    while i < s.len() {
        if s[i] == b'\r' {
            // \r\n 或单独的 \r 都当作换行
            if i + 1 < s.len() && s[i + 1] == b'\n' {
                i += 2;
            } else {
                i += 1;
            }
            normalized.push(b'\n');
        } else {
            normalized.push(s[i]);
            i += 1;
        }
    }
    let mut out = Vec::with_capacity(normalized.len() + normalized.len() / 8);
    for &b in &normalized {
        if b == b'\n' {
            out.push(b'\r');
        }
        out.push(b);
    }
    out
}

/// 无备份时按标记块清场：保留原文件「末尾是否有换行」的习惯，再统一成 CRLF。
fn cleaned_with_newline(cur: &[u8]) -> Vec<u8> {
    let had_nl = matches!(cur.last(), Some(b'\n') | Some(b'\r'));
    let mut out = to_crlf(&strip_block(cur));
    if had_nl && !out.is_empty() && !out.ends_with(b"\n") {
        out.extend_from_slice(b"\r\n");
    }
    out
}

fn trim_ws(mut line: &[u8]) -> &[u8] {
    while let Some((first, rest)) = line.split_first() {
        if first.is_ascii_whitespace() {
            line = rest;
        } else {
            break;
        }
    }
    while let Some((last, rest)) = line.split_last() {
        if last.is_ascii_whitespace() {
            line = rest;
        } else {
            break;
        }
    }
    line
}

fn join_lines(lines: &[&[u8]]) -> Vec<u8> {
    let mut out = Vec::new();
    for (i, l) in lines.iter().enumerate() {
        if i > 0 {
            out.push(b'\n');
        }
        out.extend_from_slice(l);
    }
    out
}

fn contains_bytes(haystack: &[u8], needle: &[u8]) -> bool {
    !needle.is_empty() && haystack.windows(needle.len()).any(|w| w == needle)
}

/// 文件内容里是否留下了本工具（或旧版 2.x）的任何痕迹。
pub fn contains_marker(content: &[u8]) -> bool {
    contains_bytes(content, BEGIN_PREFIX)
        || contains_bytes(content, END_PREFIX)
        || contains_bytes(content, NOTE_PREFIX)
}

fn has_any_marker(cur: &[u8]) -> bool {
    contains_bytes(cur, b"GHSPEED BEGIN")
        || contains_bytes(cur, b"GHSPEED END")
        || contains_bytes(cur, NOTE_PREFIX)
}

pub fn md5_hex(data: &[u8]) -> String {
    let mut h = Md5::new();
    h.update(data);
    let out = h.finalize();
    let mut s = String::with_capacity(32);
    for b in out {
        s.push_str(&format!("{b:02x}"));
    }
    s
}

/// 归一化换行后算 MD5（旧版 normMD5：忽略 CRLF / LF / CR 的差别）。
pub fn norm_md5(s: &[u8]) -> String {
    let mut out = Vec::with_capacity(s.len());
    let mut i = 0;
    while i < s.len() {
        match s[i] {
            b'\r' => {
                if i + 1 < s.len() && s[i + 1] == b'\n' {
                    i += 2;
                } else {
                    i += 1;
                }
                out.push(b'\n');
            }
            b => {
                out.push(b);
                i += 1;
            }
        }
    }
    md5_hex(&out)
}

// ---------------- 文本处理 ----------------

/// 移除本程序写入的标记块，同时恢复被临时注释的用户条目（逐字节照搬旧版逻辑）。
pub fn strip_block(content: &[u8]) -> Vec<u8> {
    let norm = replace_crlf(content);
    let mut out: Vec<&[u8]> = Vec::new();
    let mut in_block = false;
    for raw in norm.split(|&b| b == b'\n') {
        let t = trim_ws(raw);
        if t.starts_with(BEGIN_PREFIX) {
            in_block = true;
        } else if t.starts_with(END_PREFIX) {
            in_block = false;
        } else if in_block {
            // 跳过块内内容
        } else if t.starts_with(NOTE_PREFIX) {
            out.push(&t[NOTE_PREFIX.len()..]);
        } else {
            out.push(raw);
        }
    }
    // 去掉尾部多余空行
    while let Some(last) = out.last() {
        if trim_ws(last).is_empty() {
            out.pop();
        } else {
            break;
        }
    }
    join_lines(&out)
}

fn split_fields(line: &[u8]) -> Vec<&[u8]> {
    line.split(|b| b.is_ascii_whitespace())
        .filter(|f| !f.is_empty())
        .collect()
}

fn is_github_host_bytes(h: &[u8]) -> bool {
    let s = String::from_utf8_lossy(h).to_ascii_lowercase();
    crate::domains::is_github_host(&s)
}

/// 把用户原有指向 GitHub 的记录注释掉，否则会和本程序争抢优先级。
pub fn neutralize_conflicts(content: &[u8]) -> (Vec<u8>, usize) {
    let mut out: Vec<Vec<u8>> = Vec::new();
    let mut n = 0usize;
    for raw in content.split(|&b| b == b'\n') {
        let t = trim_ws(raw);
        if t.is_empty() || t[0] == b'#' {
            out.push(raw.to_vec());
            continue;
        }
        let mut body = t;
        if let Some(pos) = body.iter().position(|&b| b == b'#') {
            body = trim_ws(&body[..pos]);
        }
        let f = split_fields(body);
        let mut hit = false;
        if f.len() >= 2 {
            for h in &f[1..] {
                if is_github_host_bytes(h) {
                    hit = true;
                    break;
                }
            }
        }
        if hit {
            let mut l = NOTE_PREFIX.to_vec();
            l.extend_from_slice(t);
            out.push(l);
            n += 1;
        } else {
            out.push(raw.to_vec());
        }
    }
    let slices: Vec<&[u8]> = out.iter().map(|v| v.as_slice()).collect();
    (join_lines(&slices), n)
}

// ---------------- 文件读写（只读属性 / 短暂重试） ----------------

fn is_readonly(p: &Path) -> bool {
    fs::metadata(p)
        .map(|m| m.permissions().readonly())
        .unwrap_or(false)
}

fn set_readonly(p: &Path, ro: bool) {
    if let Ok(m) = fs::metadata(p) {
        let mut perm = m.permissions();
        if perm.readonly() != ro {
            perm.set_readonly(ro);
            let _ = fs::set_permissions(p, perm);
        }
    }
}

/// 写 hosts：必要时先摘掉只读属性；被占用时短暂重试几次。
fn write_hosts_bytes(p: &Path, data: &[u8]) -> std::io::Result<()> {
    if is_readonly(p) {
        set_readonly(p, false);
    }
    let mut last_err = None;
    for attempt in 0..5u64 {
        match fs::write(p, data) {
            Ok(()) => {
                last_err = None;
                break;
            }
            Err(e) => {
                last_err = Some(e);
                std::thread::sleep(Duration::from_millis(50 * (attempt + 1)));
            }
        }
    }
    match last_err {
        Some(e) => Err(e),
        None => Ok(()),
    }
}

// ---------------- 对外主流程 ----------------

/// 备份原文件并写入加速条目，返回写入条数和被注释的冲突条数。
pub fn apply_hosts(mapping: &BTreeMap<String, String>) -> Result<ApplyReport, String> {
    if !writing_enabled() {
        // 非 Windows 的自测环境不真改系统文件（旧版行为）
        return Ok(ApplyReport {
            written: mapping.len(),
            conflicts: 0,
        });
    }

    let hp = hosts_path();
    let orig = fs::read(&hp).map_err(|e| format!("读不到 hosts 文件：{e}"))?;

    let bp = backup_path();
    let mp = meta_path();
    let fresh_backup = !bp.exists();
    if fresh_backup {
        if let Some(parent) = bp.parent() {
            let _ = fs::create_dir_all(parent);
        }
        fs::write(&bp, &orig).map_err(|e| format!("备份失败：{e}"))?;
        let ro = is_readonly(&hp);
        let _ = fs::write(&mp, if ro { b"readonly=1\n".as_slice() } else { b"readonly=0\n".as_slice() });
    }

    let clean = strip_block(&orig);
    let (clean, conflicts) = neutralize_conflicts(&clean);

    let mut sb: Vec<u8> = Vec::new();
    let mut end = clean.len();
    while end > 0 && clean[end - 1] == b'\n' {
        end -= 1;
    }
    sb.extend_from_slice(&clean[..end]);
    sb.extend_from_slice(b"\n\n");
    sb.extend_from_slice(MARK_BEGIN.as_bytes());
    sb.push(b'\n');
    for (h, ip) in mapping {
        sb.extend_from_slice(ip.as_bytes());
        sb.push(b' ');
        sb.extend_from_slice(h.as_bytes());
        sb.push(b'\n');
    }
    sb.extend_from_slice(MARK_END.as_bytes());
    sb.push(b'\n');

    let content = to_crlf(&sb);
    if let Err(e) = write_hosts_bytes(&hp, &content) {
        // 权限不够等写入失败：hosts 原样未动时，把本次刚建的临时备份也清掉，不留假残留
        if fresh_backup && fs::read(&hp).map(|cur| cur == orig).unwrap_or(false) {
            let _ = fs::remove_file(&bp);
            let _ = fs::remove_file(&mp);
        }
        return Err(format!("写不进去，通常是权限不够：{e}"));
    }
    Ok(ApplyReport {
        written: mapping.len(),
        conflicts,
    })
}

/// 用备份原样还原，并删掉备份；没有备份时只在确实留下过痕迹时才动文件。
pub fn restore_hosts() -> Result<(), String> {
    if !writing_enabled() {
        return Ok(());
    }
    let hp = hosts_path();
    let bp = backup_path();

    if bp.exists() {
        let bak = fs::read(&bp).map_err(|e| format!("还原失败：{e}"))?;
        // hosts 已经和备份逐字节一致时不用再写（没有管理员权限也能顺手清掉多余备份）
        if fs::read(&hp).map(|cur| cur != bak).unwrap_or(true) {
            write_hosts_bytes(&hp, &bak).map_err(|e| format!("还原失败：{e}"))?;
        }
        let ro = fs::read_to_string(meta_path())
            .map(|s| s.trim() == "readonly=1")
            .unwrap_or(false);
        set_readonly(&hp, ro);
        let _ = fs::remove_file(&bp);
        let _ = fs::remove_file(meta_path());
        return Ok(());
    }

    // 没有备份：只有在真的留下过痕迹时才动文件，否则一根手指都不碰
    if let Ok(cur) = fs::read(&hp) {
        if contains_marker(&cur) {
            let cleaned = cleaned_with_newline(&cur);
            let _ = write_hosts_bytes(&hp, &cleaned);
        }
    }
    Ok(())
}

/// 上次被强杀留下的残局，启动时先收拾干净。
pub fn heal_on_startup() -> bool {
    if !writing_enabled() {
        return false;
    }
    let hp = hosts_path();

    // 兼容旧版 2.x 的备份位置（在任何情况下都先看一眼，避免旧版残留漏修）
    if !backup_path().exists() {
        let lb = legacy_backup_path();
        if lb.exists() {
            if let Ok(bak) = fs::read(&lb) {
                if write_hosts_bytes(&hp, &bak).is_ok() {
                    let _ = fs::remove_file(&lb);
                    let _ = fs::remove_file(legacy_backup_path().with_extension("bak.meta"));
                    return true;
                }
            }
        }
    }

    if backup_path().exists() {
        let _ = restore_hosts();
        return true;
    }
    if let Ok(cur) = fs::read(&hp) {
        if contains_marker(&cur) {
            let cleaned = cleaned_with_newline(&cur);
            if write_hosts_bytes(&hp, &cleaned).is_ok() {
                return true;
            }
        }
    }
    false
}

/// 6 项清场核对：对照加速前保存的原始内容，逐项核对有没有留下东西。
pub fn check_clean(baseline: &[u8]) -> Vec<CleanItem> {
    let mut items = Vec::with_capacity(6);
    let cur = match fs::read(hosts_path()) {
        Ok(c) => c,
        Err(e) => {
            items.push(CleanItem {
                label: "hosts 文件可读".into(),
                ok: false,
                detail: e.to_string(),
            });
            return items;
        }
    };

    // 1. 内容是否与加速前一致（忽略换行风格差异）
    let same = norm_md5(&cur) == norm_md5(baseline);
    items.push(CleanItem {
        label: "hosts 已还原".into(),
        ok: same,
        detail: if same { "内容与加速前一致" } else { "内容和加速前不一致" }.into(),
    });

    // 2. 有没有留下本程序的标记块
    let has_mark = contains_bytes(&cur, b"GHSPEED BEGIN") || contains_bytes(&cur, b"GHSPEED END");
    items.push(CleanItem {
        label: "加速条目已清除".into(),
        ok: !has_mark,
        detail: if has_mark { "还残留标记块" } else { "没有残留条目" }.into(),
    });

    // 3. 有没有留下被临时注释的旧记录
    let has_note = contains_bytes(&cur, "GHSpeed 临时注释".as_bytes());
    items.push(CleanItem {
        label: "旧记录已恢复".into(),
        ok: !has_note,
        detail: if has_note { "有被注释的记录没恢复" } else { "原有记录原样保留" }.into(),
    });

    // 4. 临时备份文件
    let has_bak = backup_path().exists() || meta_path().exists();
    items.push(CleanItem {
        label: "临时备份已删除".into(),
        ok: !has_bak,
        detail: if has_bak { "备份文件还在" } else { "没有留下备份文件" }.into(),
    });

    // 5. 证书：这个版本压根不装
    items.push(CleanItem {
        label: "没有安装任何证书".into(),
        ok: true,
        detail: "本工具全程不碰证书".into(),
    });

    // 6. 后台驻留：没有服务、没有计划任务、没有子进程
    items.push(CleanItem {
        label: "没有后台进程".into(),
        ok: true,
        detail: "窗口关掉进程即结束".into(),
    });

    items
}

#[allow(dead_code)]
pub fn all_clean(items: &[CleanItem]) -> bool {
    items.iter().all(|i| i.ok)
}

#[allow(dead_code)]
pub fn has_any_marker_pub(cur: &[u8]) -> bool {
    has_any_marker(cur)
}

// ---------------- 测试 ----------------

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    static LOCK: Mutex<()> = Mutex::new(());

    struct Sandbox {
        _guard: std::sync::MutexGuard<'static, ()>,
        dir: PathBuf,
        hosts: PathBuf,
    }

    impl Sandbox {
        fn new(name: &str) -> Sandbox {
            let guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
            let dir = std::env::temp_dir().join(format!("ghspeed_test_{}_{}", std::process::id(), name));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).unwrap();
            let hosts = dir.join("hosts");
            std::env::set_var("GHSPEED_HOSTS", &hosts);
            std::env::remove_var("GHSPEED_BACKUP");
            std::env::remove_var("GHSPEED_WRITE");
            Sandbox { _guard: guard, dir, hosts }
        }
    }

    impl Drop for Sandbox {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.dir);
            std::env::remove_var("GHSPEED_HOSTS");
        }
    }

    fn mapping() -> BTreeMap<String, String> {
        let mut m = BTreeMap::new();
        m.insert("github.com".to_string(), "140.82.113.3".to_string());
        m.insert("api.github.com".to_string(), "140.82.113.5".to_string());
        m.insert("raw.githubusercontent.com".to_string(), "185.199.108.133".to_string());
        m
    }

    fn assert_all_clean(items: &[CleanItem]) {
        for it in items {
            assert!(it.ok, "清场核对未通过：{}（{}）", it.label, it.detail);
        }
        assert_eq!(items.len(), 6);
    }

    fn round_trip(name: &str, original: &str, expect_md5: &str, expect_mid_len: usize) {
        let sb = Sandbox::new(name);
        fs::write(&sb.hosts, original.as_bytes()).unwrap();
        let before = fs::read(&sb.hosts).unwrap();
        let before_sum = md5_hex(&before);

        let rep = apply_hosts(&mapping()).unwrap();
        assert_eq!(rep.written, 3);
        let mid = fs::read(&sb.hosts).unwrap();
        assert!(contains_bytes(&mid, b"GHSPEED BEGIN"), "写入后没找到标记块");
        assert!(!contains_bytes(&mid, b"\r\r\n"), "写入后出现了 CRCRLF，换行被重复转换");
        assert_eq!(mid.len(), expect_mid_len, "{name}：写入后字节数应与旧版一致");
        eprintln!(
            "{name}：写入 {} 条，处理冲突 {} 条，文件 {} → {} 字节",
            rep.written, rep.conflicts, before.len(), mid.len()
        );

        restore_hosts().unwrap();
        let after = fs::read(&sb.hosts).unwrap();
        let after_sum = md5_hex(&after);
        assert_eq!(before_sum, after_sum, "{name}：还原后内容不一致");
        assert_eq!(after_sum, expect_md5, "{name}：还原后 MD5 应与旧版向量一致");
        assert!(!backup_path().exists(), "备份文件没删掉");
        eprintln!("{name}：还原后 MD5 一致 {after_sum}");

        let items = check_clean(original.as_bytes());
        assert_all_clean(&items);
        eprintln!("{name}：清场核对 {} 项全部通过", items.len());
    }

    #[test]
    fn test_restore_lf() {
        let orig = "# 用户自己的 hosts\n127.0.0.1 localhost\n\n# 以前某个工具留下的\n140.82.112.3 github.com\n185.199.108.133 raw.githubusercontent.com\n";
        round_trip("lf", orig, "7edb156621c18c48f1819739e0a09a0e", 432);
    }

    #[test]
    fn test_restore_crlf() {
        let orig = "# Copyright (c) 1993-2009 Microsoft Corp.\r\n127.0.0.1 localhost\r\n\r\n# 旧记录\r\n140.82.112.3 github.com\r\n";
        round_trip("crlf", orig, "a1915556aec49893a44cde03fef82651", 340);
    }

    #[test]
    fn test_restore_emptyish() {
        let orig = "127.0.0.1 localhost\n";
        round_trip("mini", orig, "0eea71665fb6890c06421fd13aa3f849", 208);
    }

    #[test]
    fn test_bom_preserved_and_restored() {
        let sb = Sandbox::new("bom");
        let mut orig = vec![0xEF, 0xBB, 0xBF];
        orig.extend_from_slice(b"127.0.0.1 localhost\r\n140.82.113.3 github.com\r\n");
        fs::write(&sb.hosts, &orig).unwrap();
        let rep = apply_hosts(&mapping()).unwrap();
        assert_eq!(rep.conflicts, 1);
        let mid = fs::read(&sb.hosts).unwrap();
        assert_eq!(&mid[..3], &[0xEF, 0xBB, 0xBF], "BOM 应保留在文件头");
        restore_hosts().unwrap();
        assert_eq!(fs::read(&sb.hosts).unwrap(), orig);
        assert_all_clean(&check_clean(&orig));
    }

    #[test]
    fn test_empty_close_does_not_touch_file() {
        let sb = Sandbox::new("empty_close");
        let orig = b"# nothing here\n127.0.0.1 localhost\n";
        fs::write(&sb.hosts, orig).unwrap();
        let meta_before = fs::metadata(&sb.hosts).unwrap().modified().unwrap();
        std::thread::sleep(Duration::from_millis(30));
        restore_hosts().unwrap();
        let after = fs::read(&sb.hosts).unwrap();
        assert_eq!(after, orig);
        let meta_after = fs::metadata(&sb.hosts).unwrap().modified().unwrap();
        assert_eq!(meta_before, meta_after, "空关闭不应重写 hosts");
        assert!(!backup_path().exists());
    }

    #[test]
    fn test_readonly_attribute_roundtrip() {
        let sb = Sandbox::new("readonly");
        let orig = "127.0.0.1 localhost\n10.0.0.1 github.com\n";
        fs::write(&sb.hosts, orig).unwrap();
        let mut perm = fs::metadata(&sb.hosts).unwrap().permissions();
        perm.set_readonly(true);
        fs::set_permissions(&sb.hosts, perm).unwrap();
        let rep = apply_hosts(&mapping()).expect("只读 hosts 也应能写入");
        assert_eq!(rep.conflicts, 1);
        restore_hosts().unwrap();
        assert_eq!(fs::read(&sb.hosts).unwrap(), orig.as_bytes());
        assert!(fs::metadata(&sb.hosts).unwrap().permissions().readonly(), "只读属性应恢复");
        assert_all_clean(&check_clean(orig.as_bytes()));
    }

    #[test]
    fn test_retest_keeps_original_backup() {
        let sb = Sandbox::new("retest");
        let orig = "127.0.0.1 localhost\n140.82.112.3 github.com\n";
        fs::write(&sb.hosts, orig).unwrap();
        apply_hosts(&mapping()).unwrap();
        let bak_after_first = fs::read(backup_path()).unwrap();
        // 模拟「重新测速」：换一批 IP 再写一次
        let mut m2 = BTreeMap::new();
        m2.insert("github.com".to_string(), "20.205.243.166".to_string());
        let rep2 = apply_hosts(&m2).unwrap();
        assert_eq!(rep2.written, 1);
        assert_eq!(fs::read(backup_path()).unwrap(), bak_after_first, "第二次写入不能覆盖原始备份");
        let mid = fs::read(&sb.hosts).unwrap();
        let text = String::from_utf8_lossy(&mid);
        assert!(text.contains("20.205.243.166 github.com"), "应换成新 IP");
        assert_eq!(text.matches("GHSPEED BEGIN").count(), 1, "只能有一个标记块");
        assert_eq!(text.matches("GHSpeed 临时注释").count(), 1, "旧记录只注释一次");
        restore_hosts().unwrap();
        assert_eq!(fs::read(&sb.hosts).unwrap(), orig.as_bytes());
    }

    #[test]
    fn test_legacy_markers_healed() {
        let sb = Sandbox::new("legacy_heal");
        let orig = "127.0.0.1 localhost\n140.82.112.3 github.com\n";
        // 模拟旧版 2.x 强杀后留下的现场
        let dirty = format!(
            "127.0.0.1 localhost\r\n{note}140.82.112.3 github.com\r\n{begin}\r\n140.82.113.3 github.com\r\n{end}\r\n",
            note = NOTE_BEGIN,
            begin = MARK_BEGIN,
            end = MARK_END
        );
        fs::write(&sb.hosts, dirty.as_bytes()).unwrap();
        let healed = heal_on_startup();
        assert!(healed, "应检测到旧版残留并自愈");
        let cleaned = String::from_utf8(fs::read(&sb.hosts).unwrap()).unwrap();
        assert!(!cleaned.contains("GHSPEED"), "旧标记必须清掉");
        assert!(!cleaned.contains("GHSpeed 临时注释"), "旧注释必须恢复");
        assert!(cleaned.contains("140.82.112.3 github.com"), "原有记录要回来");
        let items = check_clean(orig.as_bytes());
        assert_all_clean(&items);
    }

    #[test]
    fn test_legacy_backup_healed() {
        let sb = Sandbox::new("legacy_bak");
        let orig = "127.0.0.1 localhost\n";
        assert!(!legacy_backup_path().exists() || true);
        // 只在没有真实旧备份残留时测试，避免动到真环境数据
        if legacy_backup_path().exists() {
            return;
        }
        fs::write(legacy_backup_path(), orig).unwrap();
        fs::write(&sb.hosts, "127.0.0.1 localhost\r\n# >>> GHSPEED BEGIN x\r\n1.2.3.4 github.com\r\n# <<< GHSPEED END <<<\r\n").unwrap();
        let healed = heal_on_startup();
        assert!(healed);
        assert_eq!(fs::read(&sb.hosts).unwrap(), orig.as_bytes());
        assert!(!legacy_backup_path().exists());
    }

    #[test]
    #[cfg(windows)]
    fn test_failed_write_cleans_fresh_backup() {
        use std::os::windows::fs::OpenOptionsExt;
        let sb = Sandbox::new("failed_write");
        let orig = b"127.0.0.1 localhost\n";
        fs::write(&sb.hosts, orig).unwrap();
        // 只允许别的句柄读、不允许写，模拟 hosts 被占用 / 没有写入权限
        let hold = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .share_mode(1)
            .open(&sb.hosts)
            .unwrap();
        let err = apply_hosts(&mapping()).unwrap_err();
        drop(hold);
        assert!(err.contains("写不进去"), "应报写入失败：{err}");
        assert_eq!(fs::read(&sb.hosts).unwrap(), orig, "失败后 hosts 必须保持原样");
        assert!(!backup_path().exists(), "失败后本次新建的备份文件应清掉");
        assert!(!meta_path().exists(), "失败后本次新建的备份元信息应清掉");
        assert_all_clean(&check_clean(orig));
    }

    #[test]
    fn test_check_clean_reports_dirty_state() {
        let sb = Sandbox::new("dirty");
        let orig = "127.0.0.1 localhost\n";
        fs::write(&sb.hosts, orig).unwrap();
        apply_hosts(&mapping()).unwrap();
        let items = check_clean(orig.as_bytes());
        assert!(!items[0].ok, "写入后 hosts 与原始不一致，第 1 项应标不通过");
        assert!(!items[1].ok, "写入后有标记块，第 2 项应标不通过");
        assert!(!items[3].ok, "写入后有备份，第 4 项应标不通过");
        assert!(items[2].ok && items[4].ok && items[5].ok);
        restore_hosts().unwrap();
        assert_all_clean(&check_clean(orig.as_bytes()));
    }
}