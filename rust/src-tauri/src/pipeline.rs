//! 加速主流程：六步（找线路 → 测速度 → 挑最快的 → 写进系统 → 刷新缓存 → 实测），
//! 每步计时、实时进度事件、失败自动重试（最多 3 次尝试）、随时可取消并回滚。

use crate::domains;
use crate::history::{self, HistoryEntry};
use crate::hosts;
use crate::probe;
use crate::sources;
use crate::verify::{self, PushInfo, SpeedResult, VerifyRow};
use crate::winsys;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

pub const MAX_ATTEMPTS: u32 = 3; // 正式 1 次 + 自动重试 2 次
pub const STEP_IDS: [&str; 6] = ["find", "probe", "pick", "write", "flush", "verify"];
pub const STEP_NAMES: [&str; 6] = ["找线路", "测速度", "挑最快的", "写进系统", "刷新缓存", "实测"];
pub const RETRY_WAIT_MS: u64 = 800;

#[derive(Debug, Clone, Serialize)]
pub struct StepMeta {
    pub id: String,
    pub name: String,
}

pub fn step_meta() -> Vec<StepMeta> {
    STEP_IDS
        .iter()
        .zip(STEP_NAMES.iter())
        .map(|(id, name)| StepMeta {
            id: id.to_string(),
            name: name.to_string(),
        })
        .collect()
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct ProgressData {
    pub percent: u32,
    pub step: usize,
    pub done: usize,
    pub total: usize,
    pub alive: usize,
    pub latency_ms: Option<u64>,
    pub label: String,
    pub phase: String,
    /// 当前正在进行的尝试次数（1..=MAX_ATTEMPTS）
    pub attempt: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum RunEvent {
    Started {
        attempt: u32,
        max_attempts: u32,
        steps: Vec<StepMeta>,
        percent: u32,
    },
    Step {
        index: usize,
        status: String,
        msg: String,
        ms: u64,
    },
    Progress {
        data: ProgressData,
    },
    Retry {
        attempt: u32,
        max_attempts: u32,
        reason: String,
        wait_ms: u64,
    },
    Done {
        result: AccelerationResult,
    },
    Failed {
        report: FailReport,
    },
    Cancelled,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct DomainLine {
    pub host: String,
    pub ip: String,
    pub latency_ms: u64,
    pub group: String,
    pub git_ok: bool,
    pub push_ok: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct StepTiming {
    pub id: String,
    pub name: String,
    pub ms: u64,
    pub msg: String,
    pub ok: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SourceInfo {
    pub label: String,
    pub url: String,
    pub ok: bool,
    pub count: usize,
    pub note: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SourceSummary {
    pub builtin: usize,
    pub dns: usize,
    pub dns_domains: usize,
    pub online_ok: usize,
    pub online: Vec<SourceInfo>,
    pub domains_seen: usize,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct AccelerationResult {
    pub ok: bool,
    pub time: String,
    pub timestamp: u64,
    pub github_ip: String,
    pub github_latency_ms: u64,
    pub domains: Vec<DomainLine>,
    pub written: usize,
    pub conflicts: usize,
    pub alive: usize,
    pub probed: usize,
    pub sources: SourceSummary,
    pub steps: Vec<StepTiming>,
    pub total_ms: u64,
    pub attempts: u32,
    pub retries: u32,
    pub verify: Vec<VerifyRow>,
    pub download: SpeedResult,
    pub push: PushInfo,
    pub history_id: u64,
    pub auto_opened: bool,
    pub auto_browser: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct FailReport {
    pub reason: String,
    pub time: String,
    pub timestamp: u64,
    pub attempts: u32,
    pub total_ms: u64,
    pub steps: Vec<StepTiming>,
    pub history_id: u64,
    pub details: Vec<String>,
    pub probed: usize,
    pub alive: usize,
}

pub struct RunInput {
    pub cancel: Arc<AtomicBool>,
    pub emit: Arc<dyn Fn(RunEvent) + Send + Sync>,
    pub hosts_lock: Arc<Mutex<()>>,
    /// (浏览器名, 路径)：设置了才在成功后自动打开 GitHub
    pub browser: Option<(String, String)>,
}

pub enum RunOutcome {
    Success(AccelerationResult),
    Failed(FailReport),
    Cancelled,
}

fn now_string() -> String {
    chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string()
}

fn timestamp_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

async fn wait_cancel(flag: Arc<AtomicBool>) {
    loop {
        if flag.load(Ordering::Relaxed) {
            return;
        }
        tokio::time::sleep(Duration::from_millis(30)).await;
    }
}

fn rollback(input: &RunInput) {
    {
        let _g = input.hosts_lock.lock().unwrap_or_else(|e| e.into_inner());
        let _ = hosts::restore_hosts();
    }
    winsys::flush_dns();
}

struct AttemptCtx {
    attempt: u32,
    steps: Vec<StepTiming>,
}

impl AttemptCtx {
    fn new(attempt: u32) -> AttemptCtx {
        let mut steps = Vec::with_capacity(6);
        for i in 0..6 {
            steps.push(StepTiming {
                id: STEP_IDS[i].to_string(),
                name: STEP_NAMES[i].to_string(),
                ms: 0,
                msg: String::new(),
                ok: false,
            });
        }
        AttemptCtx { attempt, steps }
    }

    fn running(&mut self, emit: &Arc<dyn Fn(RunEvent) + Send + Sync>, i: usize, msg: &str) -> Instant {
        self.steps[i].msg = msg.to_string();
        emit(RunEvent::Step {
            index: i,
            status: "running".into(),
            msg: msg.to_string(),
            ms: 0,
        });
        Instant::now()
    }

    fn finish(
        &mut self,
        emit: &Arc<dyn Fn(RunEvent) + Send + Sync>,
        i: usize,
        status: &str,
        msg: String,
        t: Instant,
    ) -> u64 {
        let ms = t.elapsed().as_millis() as u64;
        self.steps[i].ms = ms;
        self.steps[i].msg = msg.clone();
        self.steps[i].ok = status == "done";
        emit(RunEvent::Step {
            index: i,
            status: status.to_string(),
            msg,
            ms,
        });
        ms
    }

    fn progress(
        &self,
        emit: &Arc<dyn Fn(RunEvent) + Send + Sync>,
        percent: u32,
        step: usize,
        label: &str,
    ) {
        emit(RunEvent::Progress {
            data: ProgressData {
                percent,
                step,
                label: label.to_string(),
                phase: STEP_IDS[step].to_string(),
                attempt: self.attempt,
                ..Default::default()
            },
        });
    }
}

enum AttemptOutcome {
    Success(AccelerationResult),
    Failed {
        reason: String,
        details: Vec<String>,
        steps: Vec<StepTiming>,
        probed: usize,
        alive: usize,
    },
    Cancelled,
}

fn failed(ctx: &AttemptCtx, reason: String, details: Vec<String>, probed: usize, alive: usize) -> AttemptOutcome {
    AttemptOutcome::Failed {
        reason,
        details,
        steps: ctx.steps.clone(),
        probed,
        alive,
    }
}

fn group_order(g: &str) -> u8 {
    match g {
        domains::GROUP_MAIN => 0,
        domains::GROUP_ASSETS => 1,
        domains::GROUP_DOWNLOAD => 2,
        _ => 3,
    }
}

async fn run_attempt(input: &RunInput, ctx: &mut AttemptCtx) -> AttemptOutcome {
    let emit = &input.emit;
    let cancel = &input.cancel;
    let cancelled = || cancel.load(Ordering::Relaxed);

    // ---------- 1. 找线路 ----------
    let t = ctx.running(emit, 0, "内置线路先上，在线源边到边加");
    let seed = domains::seed_map();
    let seed_count: usize = seed.values().map(|v| v.len()).sum();
    let (more_tx, more_rx) = tokio::sync::mpsc::channel::<HashMap<String, Vec<String>>>(4);

    let stats_online: Arc<Mutex<Vec<SourceInfo>>> = Arc::new(Mutex::new(Vec::new()));
    let stats_dns: Arc<Mutex<(usize, usize)>> = Arc::new(Mutex::new((0usize, 0usize)));

    let names = domains::domain_names();
    let names_doh: Vec<String> = names
        .iter()
        .filter(|h| {
            matches!(
                h.as_str(),
                "github.com" | "www.github.com" | "api.github.com" | "gist.github.com" | "uploads.github.com" | "central.github.com" | "codeload.github.com"
            )
        })
        .cloned()
        .collect();
    let h_dns = {
        let tx = more_tx.clone();
        let sd = stats_dns.clone();
        tokio::spawn(async move {
            let m = sources::seed_from_dns(&names).await;
            let ips: usize = m.values().map(|v| v.len()).sum();
            let doms = m.len();
            if let Ok(mut g) = sd.lock() {
                *g = (ips, doms);
            }
            let _ = tx.send(m).await;
        })
    };
    let h_doh = {
        let tx = more_tx.clone();
        tokio::spawn(async move {
            let m = sources::seed_from_doh(&names_doh).await;
            let _ = tx.send(m).await;
        })
    };
    let h_online = {
        let tx = more_tx.clone();
        let so = stats_online.clone();
        tokio::spawn(async move {
            let (m, st) = sources::fetch_sources().await;
            if let Ok(mut g) = so.lock() {
                *g = st
                    .iter()
                    .map(|s| SourceInfo {
                        label: s.label.clone(),
                        url: s.url.clone(),
                        ok: s.ok,
                        count: s.count,
                        note: s.note.clone(),
                    })
                    .collect();
            }
            let _ = tx.send(m).await;
        })
    };
    drop(more_tx);

    ctx.finish(
        emit,
        0,
        "done",
        format!("先用内置 {} 条，其余边到边加", seed_count),
        t,
    );
    ctx.progress(emit, 8, 0, &format!("内置 {} 条已就位", seed_count));

    if cancelled() {
        h_dns.abort();
        h_doh.abort();
        h_online.abort();
        return AttemptOutcome::Cancelled;
    }

    // ---------- 2. 测速度 ----------
    let t = ctx.running(emit, 1, "一条线路只握一次手，边来边测");
    let on_prog: Arc<dyn Fn(usize, usize, usize, Option<u64>) + Send + Sync> = {
        let emit = emit.clone();
        let attempt = ctx.attempt;
        Arc::new(move |done: usize, total: usize, alive: usize, best: Option<u64>| {
            let pct = 8 + if total == 0 { 0 } else { ((48 * done / total) as u32).min(48) };
            emit(RunEvent::Progress {
                data: ProgressData {
                    percent: pct.min(56),
                    step: 1,
                    done,
                    total,
                    alive,
                    latency_ms: best,
                    label: format!("已测 {done} / {total} 条"),
                    phase: "probe".into(),
                    attempt,
                },
            });
        })
    };
    let probe_out = probe::probe_stream(
        seed,
        more_rx,
        probe::PROBE_TIMEOUT,
        cancel.clone(),
        on_prog,
    )
    .await;
    h_dns.abort();
    h_doh.abort();
    h_online.abort();
    if probe_out.cancelled || cancelled() {
        return AttemptOutcome::Cancelled;
    }

    let mut checks = probe_out.checks;
    let probed = probe_out.total;
    let alive = checks.iter().filter(|c| c.web_ok).count();
    let domains_seen: usize = {
        let mut s = std::collections::HashSet::new();
        for c in &checks {
            s.insert(c.host.clone());
        }
        s.len()
    };

    let (dns_ips, dns_domains) = *stats_dns.lock().unwrap_or_else(|e| e.into_inner());
    let online_list = stats_online.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let online_ok = online_list.iter().filter(|s| s.ok).count();
    let sources_summary = SourceSummary {
        builtin: seed_count,
        dns: dns_ips,
        dns_domains,
        online_ok,
        online: online_list,
        domains_seen,
    };

    if alive == 0 {
        ctx.finish(emit, 1, "failed", "全部连不上".into(), t);
        return failed(
            ctx,
            "线路全试过了，一条都连不上".into(),
            vec![format!("一共试了 {probed} 条候选线路，全部连不上")],
            probed,
            alive,
        );
    }
    ctx.finish(
        emit,
        1,
        "done",
        format!("{} 条可用 · {:.1} 秒", alive, t.elapsed().as_secs_f64()),
        t,
    );
    ctx.progress(emit, 56, 1, &format!("{} 条可用线路", alive));

    if cancelled() {
        return AttemptOutcome::Cancelled;
    }

    // ---------- 3. 挑最快的 ----------
    let t = ctx.running(emit, 2, "只对主站最快的 5 条验 git 通道");
    probe::check_git_top(&mut checks, probe::PROBE_TIMEOUT).await;
    if cancelled() {
        return AttemptOutcome::Cancelled;
    }
    let best_opt = probe::pick_best(&checks);
    let Some(best_map) = best_opt else {
        ctx.finish(emit, 2, "failed", "没有线路能同时打开网页和 git".into(), t);
        return failed(
            ctx,
            "线路质量太差，网页和 git 都通不了".into(),
            vec!["没有找到同时能打开网页、又能走 git 的线路".into()],
            probed,
            alive,
        );
    };

    let mut lines: Vec<DomainLine> = Vec::with_capacity(best_map.len());
    for (host, ip) in &best_map {
        let info = checks.iter().find(|c| &c.host == host && &c.ip == ip);
        let (lat, git, push) = info
            .map(|c| (c.lat_ms, c.git_ok, c.push_ok))
            .unwrap_or((0, false, false));
        lines.push(DomainLine {
            host: host.clone(),
            ip: ip.clone(),
            latency_ms: lat,
            group: domains::group_of(host).to_string(),
            git_ok: git,
            push_ok: push,
        });
    }
    lines.sort_by(|a, b| {
        group_order(&a.group)
            .cmp(&group_order(&b.group))
            .then_with(|| a.host.cmp(&b.host))
    });
    let main_ip = best_map.get("github.com").cloned().unwrap_or_default();
    let main_lat = lines
        .iter()
        .find(|l| l.host == "github.com")
        .map(|l| l.latency_ms)
        .unwrap_or(0);
    ctx.finish(
        emit,
        2,
        "done",
        format!("{} 个域名 · 主站走 {}", best_map.len(), main_ip),
        t,
    );
    ctx.progress(emit, 66, 2, &format!("主站走 {main_ip}"));

    if cancelled() {
        return AttemptOutcome::Cancelled;
    }

    // ---------- 4. 写进系统 ----------
    let t = ctx.running(emit, 3, "把可用线路写进系统 hosts");
    let bmap: BTreeMap<String, String> = best_map
        .iter()
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();
    let apply_res = {
        let _g = input.hosts_lock.lock().unwrap_or_else(|e| e.into_inner());
        hosts::apply_hosts(&bmap)
    };
    let (written, conflicts) = match apply_res {
        Ok(rep) => {
            let mut msg = format!("写入 {} 条", rep.written);
            if rep.conflicts > 0 {
                msg.push_str(&format!("，处理 {} 条旧记录", rep.conflicts));
            }
            ctx.finish(emit, 3, "done", msg, t);
            (rep.written, rep.conflicts)
        }
        Err(e) => {
            ctx.finish(emit, 3, "failed", "没有权限，需要管理员".into(), t);
            return failed(
                ctx,
                "没有权限修改系统设置".into(),
                vec![e],
                probed,
                alive,
            );
        }
    };
    ctx.progress(emit, 78, 3, &format!("写入 {written} 条"));

    if cancelled() {
        return AttemptOutcome::Cancelled;
    }

    // ---------- 5. 刷新缓存 ----------
    let t = ctx.running(emit, 4, "让系统忘掉旧解析");
    let _ = tokio::task::spawn_blocking(winsys::flush_dns).await;
    ctx.finish(emit, 4, "done", "已刷新".into(), t);
    ctx.progress(emit, 84, 4, "已刷新");

    if cancelled() {
        return AttemptOutcome::Cancelled;
    }

    // ---------- 6. 实测 ----------
    let t = ctx.running(emit, 5, "验证、测速、上传入口三件事一起测");
    ctx.progress(emit, 88, 5, "验证、测速、上传入口三件事一起测");
    let verify_fut = async {
        tokio::join!(
            verify::verify_all(),
            verify::measure_download(),
            verify::check_push_channel()
        )
    };
    let joined = tokio::select! {
        biased;
        _ = wait_cancel(cancel.clone()) => None,
        r = verify_fut => Some(r),
    };
    let Some((vres, sp, push)) = joined else {
        return AttemptOutcome::Cancelled;
    };
    if cancelled() {
        return AttemptOutcome::Cancelled;
    }

    if let Some(bad) = vres.iter().find(|r| !r.ok) {
        let reason = format!("{} 没通", bad.name);
        ctx.finish(emit, 5, "failed", reason.clone(), t);
        let details: Vec<String> = vres
            .iter()
            .filter(|r| !r.ok)
            .map(|r| {
                format!(
                    "{}：{}",
                    r.name,
                    if r.note.is_empty() { "没通".to_string() } else { r.note.clone() }
                )
            })
            .collect();
        return failed(ctx, reason, details, probed, alive);
    }

    let msg = if sp.ok {
        format!(
            "下载 {:.1} MB / {:.1} 秒 / {:.0} KB/s",
            sp.bytes as f64 / 1_048_576.0,
            sp.elapsed_ms as f64 / 1000.0,
            sp.kbps
        )
    } else {
        format!("下载测速失败：{}", sp.err)
    };
    ctx.finish(emit, 5, "done", msg, t);
    ctx.progress(emit, 100, 5, "全部通过");

    let res = AccelerationResult {
        ok: true,
        github_ip: main_ip,
        github_latency_ms: main_lat,
        domains: lines,
        written,
        conflicts,
        alive,
        probed,
        sources: sources_summary,
        steps: ctx.steps.clone(),
        verify: vres,
        download: sp,
        push,
        ..Default::default()
    };
    AttemptOutcome::Success(res)
}

/// 跑完整加速（含自动重试）。成功后自动写使用记录，并按设置决定是否自动打开 GitHub。
pub async fn run_acceleration(input: RunInput) -> RunOutcome {
    let t0 = Instant::now();
    let emit = input.emit.clone();
    let mut last_reason = String::new();
    let mut last_details: Vec<String> = Vec::new();
    let mut last_steps: Vec<StepTiming> = Vec::new();
    let mut last_probed = 0usize;
    let mut last_alive = 0usize;

    for attempt in 1..=MAX_ATTEMPTS {
        if input.cancel.load(Ordering::Relaxed) {
            rollback(&input);
            emit(RunEvent::Cancelled);
            return RunOutcome::Cancelled;
        }
        let mut ctx = AttemptCtx::new(attempt);
        emit(RunEvent::Started {
            attempt,
            max_attempts: MAX_ATTEMPTS,
            steps: step_meta(),
            percent: 0,
        });
        match run_attempt(&input, &mut ctx).await {
            AttemptOutcome::Success(mut res) => {
                res.ok = true;
                res.total_ms = t0.elapsed().as_millis() as u64;
                res.attempts = attempt;
                res.retries = attempt - 1;
                res.time = now_string();
                res.timestamp = timestamp_ms();
                res.history_id = res.timestamp;
                let entry = HistoryEntry {
                    id: res.history_id,
                    time: res.time.clone(),
                    ok: true,
                    ip: res.github_ip.clone(),
                    latency_ms: res.github_latency_ms,
                    total_ms: res.total_ms,
                    speed_kbps: res.download.kbps,
                    domains: res.written,
                    attempts: attempt,
                    note: format!(
                        "{} 个域名{}",
                        res.written,
                        if res.download.ok {
                            format!(" · {:.0} KB/s", res.download.kbps)
                        } else {
                            String::new()
                        }
                    ),
                };
                history::append_entry(&entry, Some(&res));

                res.auto_opened = false;
                res.auto_browser = String::new();
                if let Some((name, path)) = &input.browser {
                    let target = if path.is_empty() { None } else { Some(path.as_str()) };
                    if winsys::open_url("https://github.com", target).is_ok() {
                        res.auto_opened = true;
                        res.auto_browser = name.clone();
                    }
                }
                emit(RunEvent::Done { result: res.clone() });
                return RunOutcome::Success(res);
            }
            AttemptOutcome::Failed {
                reason,
                details,
                steps,
                probed,
                alive,
            } => {
                rollback(&input);
                last_reason = reason;
                last_details = details;
                last_steps = steps;
                last_probed = probed;
                last_alive = alive;
                if attempt < MAX_ATTEMPTS {
                    emit(RunEvent::Retry {
                        attempt: attempt + 1,
                        max_attempts: MAX_ATTEMPTS,
                        reason: last_reason.clone(),
                        wait_ms: RETRY_WAIT_MS,
                    });
                    let deadline = Instant::now() + Duration::from_millis(RETRY_WAIT_MS);
                    while Instant::now() < deadline {
                        if input.cancel.load(Ordering::Relaxed) {
                            rollback(&input);
                            emit(RunEvent::Cancelled);
                            return RunOutcome::Cancelled;
                        }
                        tokio::time::sleep(Duration::from_millis(30)).await;
                    }
                }
            }
            AttemptOutcome::Cancelled => {
                rollback(&input);
                emit(RunEvent::Cancelled);
                return RunOutcome::Cancelled;
            }
        }
    }

    let ts = timestamp_ms();
    let report = FailReport {
        reason: last_reason.clone(),
        time: now_string(),
        timestamp: ts,
        attempts: MAX_ATTEMPTS,
        total_ms: t0.elapsed().as_millis() as u64,
        steps: last_steps,
        history_id: ts,
        details: last_details,
        probed: last_probed,
        alive: last_alive,
    };
    let entry = HistoryEntry {
        id: ts,
        time: report.time.clone(),
        ok: false,
        ip: String::new(),
        latency_ms: 0,
        total_ms: report.total_ms,
        speed_kbps: 0.0,
        domains: 0,
        attempts: MAX_ATTEMPTS,
        note: last_reason,
    };
    history::append_entry(&entry, None);
    emit(RunEvent::Failed {
        report: report.clone(),
    });
    RunOutcome::Failed(report)
}