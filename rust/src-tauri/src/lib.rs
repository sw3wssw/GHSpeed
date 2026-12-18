//! GHSpeed 3.1.0 —— Tauri 2 后端：状态管理、命令层、退出清理。

mod domains;
mod history;
mod hosts;
mod pipeline;
mod probe;
mod settings;
mod sources;
mod verify;
mod winsys;

use pipeline::{AccelerationResult, FailReport, RunEvent, RunInput, RunOutcome};
use serde::Serialize;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};

pub const VERSION: &str = "3.1.0";
pub const AUTHOR: &str = "sw3wssw";
pub const REPO_URL: &str = "https://github.com/sw3wssw/GHSpeed";
pub const LICENSE_NAME: &str = "MIT + Commons Clause（可二创，禁止售卖）";

struct Inner {
    online: bool,
    running: bool,
    baseline: Vec<u8>,
    boot_note: String,
    proxy_warn: bool,
    settings: settings::Settings,
    cancel: Arc<AtomicBool>,
    last_result: Option<AccelerationResult>,
    last_fail: Option<FailReport>,
}

pub struct AppState {
    inner: Mutex<Inner>,
    hosts_lock: Arc<Mutex<()>>,
    exiting: AtomicBool,
    speedtesting: AtomicBool,
}

#[derive(Serialize)]
struct SpeedRow {
    host: String,
    ip: String,
    latency_ms: u64,
    git_ok: bool,
    push_ok: bool,
    main: bool,
}

#[derive(Serialize)]
struct SpeedtestReport {
    rows: Vec<SpeedRow>,
    probed: usize,
    alive: usize,
    elapsed_ms: u64,
    error: String,
    finished_at: String,
}

#[derive(Serialize)]
struct AppInfo {
    version: String,
    author: String,
    repo_url: String,
    license: String,
}

#[derive(Serialize)]
struct Bootstrap {
    app: AppInfo,
    online: bool,
    running: bool,
    boot_note: String,
    proxy_warn: bool,
    settings: settings::Settings,
    browsers: Vec<winsys::BrowserInfo>,
    last_result: Option<AccelerationResult>,
    last_fail: Option<FailReport>,
    data_dir: String,
}

#[derive(Serialize)]
struct CleanReport {
    items: Vec<hosts::CleanItem>,
    all_ok: bool,
    online: bool,
    running: bool,
    checked_at: String,
}

fn now_string() -> String {
    chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string()
}

#[tauri::command]
fn bootstrap(state: State<'_, AppState>) -> Bootstrap {
    let g = state.inner.lock().unwrap_or_else(|e| e.into_inner());
    Bootstrap {
        app: AppInfo {
            version: VERSION.to_string(),
            author: AUTHOR.to_string(),
            repo_url: REPO_URL.to_string(),
            license: LICENSE_NAME.to_string(),
        },
        online: g.online,
        running: g.running,
        boot_note: g.boot_note.clone(),
        proxy_warn: g.proxy_warn,
        settings: g.settings.clone(),
        browsers: winsys::detect_browsers(),
        last_result: g.last_result.clone(),
        last_fail: g.last_fail.clone(),
        data_dir: hosts::data_dir().to_string_lossy().to_string(),
    }
}

#[tauri::command]
fn ui_ready(app: AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.set_focus();
    }
}

fn browser_option(s: &settings::Settings) -> Option<(String, String)> {
    if !s.auto_open {
        return None;
    }
    let name = if s.browser_name.is_empty() {
        "系统默认浏览器".to_string()
    } else {
        s.browser_name.clone()
    };
    Some((name, s.browser_path.clone()))
}

#[tauri::command]
fn start_acceleration(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    let (cancel, browser) = {
        let mut g = state.inner.lock().unwrap_or_else(|e| e.into_inner());
        if g.running {
            return Err("正在加速中，稍等一下".into());
        }
        g.running = true;
        g.cancel = Arc::new(AtomicBool::new(false));
        (g.cancel.clone(), browser_option(&g.settings))
    };
    let hosts_lock = state.hosts_lock.clone();
    let app2 = app.clone();
    tauri::async_runtime::spawn(async move {
        let app_emit = app2.clone();
        let emit: Arc<dyn Fn(RunEvent) + Send + Sync> = Arc::new(move |ev: RunEvent| {
            let _ = app_emit.emit("gh://run", &ev);
        });
        let outcome = pipeline::run_acceleration(RunInput {
            cancel,
            emit,
            hosts_lock,
            browser,
        })
        .await;
        let st = app2.state::<AppState>();
        let mut g = st.inner.lock().unwrap_or_else(|e| e.into_inner());
        g.running = false;
        match outcome {
            RunOutcome::Success(r) => {
                g.online = true;
                g.last_result = Some(r);
            }
            RunOutcome::Failed(f) => {
                g.online = false;
                g.last_fail = Some(f);
            }
            RunOutcome::Cancelled => {}
        }
    });
    Ok(())
}

#[tauri::command]
fn cancel_run(state: State<'_, AppState>) {
    let g = state.inner.lock().unwrap_or_else(|e| e.into_inner());
    g.cancel.store(true, Ordering::SeqCst);
}

#[tauri::command]
fn restore_now(state: State<'_, AppState>) -> Result<(), String> {
    let r = {
        let _g = state.hosts_lock.lock().unwrap_or_else(|e| e.into_inner());
        hosts::restore_hosts()
    };
    winsys::flush_dns();
    let mut g = state.inner.lock().unwrap_or_else(|e| e.into_inner());
    g.online = false;
    r
}

#[tauri::command]
fn exit_app(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let st = app.state::<AppState>();
        shutdown(&app, &st).await;
    });
}

/// 退出前统一收尾：取消加速 → 还原 hosts → 刷 DNS → 销毁窗口 → 删 WebView2 缓存目录 → 退出。
async fn shutdown(app: &AppHandle, state: &AppState) {
    if state.exiting.swap(true, Ordering::SeqCst) {
        return;
    }
    // 1. 取消正在进行的加速，并等它收尾（正常 100ms 内结束）
    let cancel = {
        let g = state.inner.lock().unwrap_or_else(|e| e.into_inner());
        g.cancel.clone()
    };
    cancel.store(true, Ordering::SeqCst);
    let deadline = std::time::Instant::now() + Duration::from_millis(3500);
    loop {
        let running = {
            let g = state.inner.lock().unwrap_or_else(|e| e.into_inner());
            g.running
        };
        if !running || std::time::Instant::now() >= deadline {
            break;
        }
        tokio::time::sleep(Duration::from_millis(40)).await;
    }

    // 2. 还原 hosts（幂等：没痕迹就一个字节都不碰）+ 刷 DNS
    {
        let _g = state.hosts_lock.lock().unwrap_or_else(|e| e.into_inner());
        let _ = hosts::restore_hosts();
    }
    winsys::flush_dns();

    // 3. 销毁窗口，然后让隐藏清理助手等主进程退出、WebView2 子进程释放文件后删掉缓存目录
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.hide();
        let _ = w.destroy();
    }
    let dir = winsys::webview_data_dir();
    let _ = std::fs::remove_dir_all(&dir);
    let _ = winsys::spawn_webview_cleanup();

    // 4. 退出
    app.exit(0);
}

/// 退出后的清理助手模式：等主进程彻底退出，再把 WebView2 缓存目录删干净（最多重试 8 秒）。
fn cleanup_webview_after_exit(pid: u32) {
    winsys::wait_pid_exit(pid, 15000);
    let dir = winsys::webview_data_dir();
    for _ in 0..80 {
        if !dir.exists() {
            break;
        }
        let _ = std::fs::remove_dir_all(&dir);
        if !dir.exists() {
            break;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

#[tauri::command]
fn check_clean(state: State<'_, AppState>) -> CleanReport {
    let g = state.inner.lock().unwrap_or_else(|e| e.into_inner());
    let items = hosts::check_clean(&g.baseline);
    let all_ok = items.iter().all(|i| i.ok);
    CleanReport {
        items,
        all_ok,
        online: g.online,
        running: g.running,
        checked_at: now_string(),
    }
}

#[tauri::command]
fn get_history() -> history::HistoryStore {
    history::load()
}

#[tauri::command]
fn clear_history() -> Result<(), String> {
    history::clear_entries()
}

#[tauri::command]
fn update_settings(state: State<'_, AppState>, mut settings: settings::Settings) -> Result<settings::Settings, String> {
    settings.sanitize();
    settings::save(&settings)?;
    let mut g = state.inner.lock().unwrap_or_else(|e| e.into_inner());
    g.settings = settings.clone();
    Ok(settings)
}

#[tauri::command]
fn open_github(state: State<'_, AppState>) -> Result<(), String> {
    let path = {
        let g = state.inner.lock().unwrap_or_else(|e| e.into_inner());
        if g.settings.browser_path.is_empty() {
            None
        } else {
            Some(g.settings.browser_path.clone())
        }
    };
    winsys::open_url("https://github.com", path.as_deref())
}

#[tauri::command]
fn open_data_dir() -> Result<(), String> {
    let dir = hosts::data_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("建不了数据目录：{e}"))?;
    winsys::open_folder(&dir)
}

#[tauri::command]
fn open_external(url: String) -> Result<(), String> {
    if !url.starts_with("https://github.com/") {
        return Err("只允许打开 GitHub 链接".into());
    }
    winsys::open_url(&url, None)
}

#[tauri::command]
fn recheck_proxy(state: State<'_, AppState>) -> bool {
    let on = winsys::detect_system_proxy().is_some();
    let mut g = state.inner.lock().unwrap_or_else(|e| e.into_inner());
    g.proxy_warn = on;
    on
}

#[tauri::command]
fn list_browsers() -> Vec<winsys::BrowserInfo> {
    winsys::detect_browsers()
}

/// 只测速、不写 hosts：设置页「重新测速」用。结果走 gh://speed 进度 + gh://speed-done 收尾。
#[tauri::command]
fn speedtest(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    if state.speedtesting.swap(true, Ordering::SeqCst) {
        return Err("正在测速中，稍等一下".into());
    }
    if state
        .inner
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .running
    {
        state.speedtesting.store(false, Ordering::SeqCst);
        return Err("正在加速中，等它跑完再测".into());
    }
    let app2 = app.clone();
    tauri::async_runtime::spawn(async move {
        let app_emit = app2.clone();
        let cancel = Arc::new(AtomicBool::new(false));
        let t0 = std::time::Instant::now();
        let seed = domains::seed_map();
        let (more_tx, more_rx) = tokio::sync::mpsc::channel::<HashMap<String, Vec<String>>>(4);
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
            tokio::spawn(async move {
                let _ = tx.send(sources::seed_from_dns(&names).await).await;
            })
        };
        let h_doh = {
            let tx = more_tx.clone();
            tokio::spawn(async move {
                let _ = tx.send(sources::seed_from_doh(&names_doh).await).await;
            })
        };
        let h_online = {
            let tx = more_tx.clone();
            tokio::spawn(async move {
                let (m, _) = sources::fetch_sources().await;
                let _ = tx.send(m).await;
            })
        };
        drop(more_tx);
        let emit_p = app_emit.clone();
        let on_prog: Arc<dyn Fn(usize, usize, usize, Option<u64>) + Send + Sync> =
            Arc::new(move |done: usize, total: usize, alive: usize, best: Option<u64>| {
                let _ = emit_p.emit(
                    "gh://speed",
                    serde_json::json!({ "done": done, "total": total, "alive": alive, "best_ms": best }),
                );
            });
        let out = probe::probe_stream(seed, more_rx, probe::PROBE_TIMEOUT, cancel, on_prog).await;
        h_dns.abort();
        h_doh.abort();
        h_online.abort();
        let mut checks = out.checks;
        probe::check_git_top(&mut checks, probe::PROBE_TIMEOUT).await;
        checks.retain(|c| c.web_ok);
        checks.sort_by_key(|c| c.lat_ms);
        let alive = checks.len();
        let rows: Vec<SpeedRow> = checks
            .iter()
            .take(20)
            .map(|c| SpeedRow {
                host: c.host.clone(),
                ip: c.ip.clone(),
                latency_ms: c.lat_ms,
                git_ok: c.git_ok,
                push_ok: c.push_ok,
                main: c.host == "github.com",
            })
            .collect();
        let report = SpeedtestReport {
            rows,
            probed: out.total,
            alive,
            elapsed_ms: t0.elapsed().as_millis() as u64,
            error: if out.cancelled {
                "已取消".to_string()
            } else {
                String::new()
            },
            finished_at: now_string(),
        };
        let _ = app_emit.emit("gh://speed-done", &report);
        let st = app2.state::<AppState>();
        st.speedtesting.store(false, Ordering::SeqCst);
    });
    Ok(())
}

pub fn run() {
    // 退出清理助手：由主进程在退出前拉起，等主进程退出后删掉 WebView2 缓存目录
    if std::env::args().nth(1).as_deref() == Some("--cleanup-webview") {
        let pid = std::env::args()
            .nth(2)
            .and_then(|s| s.parse::<u32>().ok())
            .unwrap_or(0);
        cleanup_webview_after_exit(pid);
        return;
    }

    probe::init_crypto();

    // 缺 WebView2：不白屏、不闪退，弹大白话提示并给官方下载入口
    if !winsys::webview2_installed() {
        winsys::show_webview2_missing_dialog();
        return;
    }

    // WebView2 缓存目录收拢到 %LOCALAPPDATA%\GHSpeed\WebView2，退出时清掉
    let wv_dir = winsys::webview_data_dir();
    std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", &wv_dir);

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
        }))
        .invoke_handler(tauri::generate_handler![
            bootstrap,
            start_acceleration,
            cancel_run,
            restore_now,
            exit_app,
            check_clean,
            get_history,
            clear_history,
            update_settings,
            open_github,
            open_data_dir,
            open_external,
            ui_ready,
            recheck_proxy,
            list_browsers,
            speedtest
        ])
        .setup(|app| {
            // 启动自愈：上次被强杀留下的残局先收拾干净（单实例过滤之后才执行，避免第二个实例误还原）
            let healed = hosts::heal_on_startup();
            if healed {
                winsys::flush_dns();
            }
            let baseline = std::fs::read(hosts::hosts_path()).unwrap_or_default();
            let proxy_warn = winsys::detect_system_proxy().is_some();
            let settings = settings::load();
            let last_result = history::get_last_result();
            let boot_note = if healed {
                "上次没正常关闭，已自动恢复".to_string()
            } else {
                String::new()
            };
            app.manage(AppState {
                inner: Mutex::new(Inner {
                    online: false,
                    running: false,
                    baseline,
                    boot_note,
                    proxy_warn,
                    settings,
                    cancel: Arc::new(AtomicBool::new(false)),
                    last_result,
                    last_fail: None,
                }),
                hosts_lock: Arc::new(Mutex::new(())),
                exiting: AtomicBool::new(false),
                speedtesting: AtomicBool::new(false),
            });

            let wv = winsys::webview_data_dir();
            // 单实例过滤之后才动缓存目录：顺手清掉上次强杀/异常退出留下的残渣
            let _ = std::fs::remove_dir_all(&wv);
            let _ = std::fs::create_dir_all(&wv);
            #[allow(unused_mut)]
            let mut builder = tauri::WebviewWindowBuilder::new(
                app,
                "main",
                tauri::WebviewUrl::App("index.html".into()),
            )
            .title("GHSpeed")
            .inner_size(1080.0, 720.0)
            .min_inner_size(960.0, 640.0)
            .resizable(true)
            .decorations(false)
            .center()
            .visible(false);
            #[cfg(windows)]
            {
                // 仅开发/测试构建启用：设了 GHSPEED_DEBUG_PORT 才开 WebView2 远程调试，正式 exe 不包含此逻辑
                #[cfg(feature = "debug-port")]
                if let Ok(port) = std::env::var("GHSPEED_DEBUG_PORT") {
                    if !port.is_empty() && port.len() <= 5 && port.chars().all(|c| c.is_ascii_digit()) {
                        let args = format!("--remote-debugging-port={port} --remote-allow-origins=*");
                        builder = builder.additional_browser_args(&args);
                    }
                }
                builder = builder.data_directory(wv);
            }
            let win = builder.build()?;
            // 兜底：即使前端脚本没来得及报到，1.5 秒后也把窗口亮出来
            let w2 = win.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(1500));
                if !w2.is_visible().unwrap_or(true) {
                    let _ = w2.show();
                }
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let app = window.app_handle().clone();
                tauri::async_runtime::spawn(async move {
                    let st = app.state::<AppState>();
                    shutdown(&app, &st).await;
                });
            }
        })
        .build(tauri::generate_context!())
        .expect("GHSpeed 启动失败");

    app.run(|_handle, _event| {});
}