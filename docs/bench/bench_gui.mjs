// GHSpeed 3.0.1（Rust 极简界面版）同机基准：通过 WebView2 CDP 点「开始加速」并计时到结果页渲染。
// 需要带 `--features debug-port` 构建的 exe；需在管理员上下文运行（要写 hosts）。
// 用法：node bench_gui.mjs <exe> <输出 json> [结果截图 png] [端口]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';

const [, , exeArg, outArg, shotArg, portArg] = process.argv;
if (!exeArg || !outArg) {
  console.error('usage: node bench_gui.mjs <exe> <out.json> [shot.png] [port]');
  process.exit(2);
}
const PORT = portArg || '9333';
const HOSTS = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'drivers', 'etc', 'hosts');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function hostsMd5() {
  try {
    return crypto.createHash('md5').update(fs.readFileSync(HOSTS)).digest('hex');
  } catch {
    return '';
  }
}
const md5Before = hostsMd5();

function spawnApp() {
  const env = { ...process.env, GHSPEED_DEBUG_PORT: PORT };
  env.PATH = `${process.env.SystemRoot}\\System32;${process.env.SystemRoot};${env.PATH || ''}`;
  return spawn(exeArg, [], { env, stdio: 'ignore', windowsHide: false });
}

async function waitTarget(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json`);
      const list = await r.json();
      const page = list.find((t) => t.type === 'page' && t.url && !t.url.startsWith('devtools')) || list.find((t) => t.type === 'page');
      if (page && page.webSocketDebuggerUrl) return page;
    } catch { /* not up yet */ }
    await sleep(20);
  }
  throw new Error('CDP target timeout');
}

function connect(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    let id = 0;
    const pending = new Map();
    ws.addEventListener('open', () => resolve({
      send(method, params = {}) {
        return new Promise((res, rej) => {
          const i = ++id;
          pending.set(i, { res, rej });
          ws.send(JSON.stringify({ id: i, method, params }));
        });
      },
      close() { try { ws.close(); } catch { /* ignore */ } },
    }));
    ws.addEventListener('message', (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) {
        const p = pending.get(m.id);
        pending.delete(m.id);
        if (m.error) p.rej(new Error(JSON.stringify(m.error)));
        else p.res(m.result);
      }
    });
    ws.addEventListener('error', () => reject(new Error('CDP ws error')));
  });
}

const SNAP_EXPR = `(() => {
  const q = (s) => document.querySelector(s);
  const stepStatus = (li) => li.classList.contains('done') ? 'done' : li.classList.contains('running') ? 'running' : li.classList.contains('failed') ? 'failed' : 'pending';
  const steps = [...document.querySelectorAll('#steps .step')].map((li) => ({
    status: stepStatus(li),
    name: li.querySelector('b') ? li.querySelector('b').textContent : '',
    msg: li.querySelector('p') ? li.querySelector('p').textContent : '',
  }));
  const visible = (id) => q(id) && !q(id).classList.contains('hidden');
  const phase = visible('#home-success') ? 'success' : visible('#home-fail') ? 'failed' : visible('#home-run') ? 'running' : visible('#home-idle') ? 'idle' : 'unknown';
  return {
    phase,
    pct: q('#run-percent') ? q('#run-percent').textContent : '',
    attempt: q('#run-attempt') ? q('#run-attempt').textContent : '',
    retry: q('#retry-banner') && !q('#retry-banner').classList.contains('hidden') ? q('#retry-banner').textContent : '',
    steps,
  };
})()`;

async function main() {
  const launchedAt = Date.now();
  const child = spawnApp();
  const pid = child.pid;
  let target;
  try {
    target = await waitTarget(15000);
    const c = await connect(target.webSocketDebuggerUrl);
    const evaluate = async (expression) => {
      const res = await c.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
      if (res.exceptionDetails) throw new Error('eval exception: ' + JSON.stringify(res.exceptionDetails));
      return res.result ? res.result.value : undefined;
    };

    // 等界面可交互（#btn-start 渲染出来）
    let uiReady = false;
    for (let i = 0; i < 300; i++) {
      try {
        if (await evaluate(`!!document.querySelector('#btn-start')`)) { uiReady = true; break; }
      } catch { /* page navigating */ }
      await sleep(20);
    }
    if (!uiReady) throw new Error('UI never reached idle home');
    const uiMs = Date.now() - launchedAt;
    await sleep(120);
    // 3.1 首次启动会弹新手引导，基准测量前先跳过，避免挡住 #btn-start
    await evaluate(`(() => { const ob = document.querySelector('#onboarding'); if (ob && !ob.classList.contains('hidden')) { const s = document.querySelector('#ob-skip'); if (s) s.style.visibility === 'hidden' ? document.querySelector('#ob-next').click() : s.click(); } return 'ok'; })()`);
    await sleep(120);

    const stepsTimeline = [];
    const firstDone = {};
    const clickAt = Date.now();
    const clickRes = await evaluate(`(() => { const b = document.querySelector('#btn-start'); if (!b) return 'no-btn'; b.click(); return 'clicked'; })()`);
    if (clickRes !== 'clicked') throw new Error('start click failed: ' + clickRes);

    let snap = { phase: 'running', steps: [] };
    let retries = 0;
    let lastRetry = '';
    const deadline = Date.now() + 130000;
    while (Date.now() < deadline) {
      try {
        snap = await evaluate(SNAP_EXPR);
      } catch { await sleep(20); continue; }
      const now = Date.now() - clickAt;
      if (snap.retry && snap.retry !== lastRetry) { retries++; lastRetry = snap.retry; }
      for (const s of snap.steps || []) {
        if (s.status === 'done' && firstDone[s.name] === undefined) {
          firstDone[s.name] = now;
          stepsTimeline.push({ name: s.name, doneAt: now, msg: s.msg });
        }
      }
      if (snap.phase === 'success' || snap.phase === 'failed') break;
      await sleep(15);
    }
    const resultAt = Date.now();
    const wallTotalMs = resultAt - clickAt;
    if (snap.phase !== 'success' && snap.phase !== 'failed') snap.phase = 'timeout';

    if (shotArg) {
      await sleep(1300); // 等结果页进场动效结束再截，避免半透明过渡帧
      const shot = await c.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
      fs.mkdirSync(path.dirname(shotArg), { recursive: true });
      fs.writeFileSync(shotArg, Buffer.from(shot.data, 'base64'));
    }

    let history = null;
    try {
      history = await evaluate(`window.__TAURI__.core.invoke('get_history')`);
    } catch (e) { history = { error: String(e) }; }
    const newestEntry = history && history.entries && history.entries[0] ? history.entries[0] : null;
    const lastResult = history && history.last_result && newestEntry && history.last_result.time === newestEntry.time ? history.last_result : null;

    // 退出应用（会还原 hosts + 清缓存）
    try { await evaluate(`window.__TAURI__.core.invoke('exit_app')`); } catch { /* ignore */ }
    for (let i = 0; i < 100 && child.exitCode === null; i++) await sleep(50);
    if (child.exitCode === null) { try { child.kill(); } catch { /* ignore */ } await sleep(200); }
    c.close();

    await sleep(300);
    const md5After = hostsMd5();
    const out = {
      tool: 'rust-3.0.1',
      exe: exeArg,
      pid,
      started_at: new Date(clickAt).toISOString(),
      outcome: snap.phase,
      ui_ms: uiMs,
      wall_total_ms: wallTotalMs,
      steps_timeline: stepsTimeline,
      retry_banners: retries,
      result: lastResult,
      newest_entry: newestEntry,
      hosts_before_md5: md5Before,
      hosts_after_md5: md5After,
      hosts_restored: md5Before === md5After,
    };
    fs.mkdirSync(path.dirname(outArg), { recursive: true });
    fs.writeFileSync(outArg, JSON.stringify(out, null, 2) + '\n');
    console.log(JSON.stringify({
      outcome: out.outcome,
      ui_ms: out.ui_ms,
      wall_total_ms: out.wall_total_ms,
      total_ms: newestEntry ? newestEntry.total_ms : null,
      ok: newestEntry ? newestEntry.ok : null,
      ip: newestEntry ? newestEntry.ip : null,
      latency: newestEntry ? newestEntry.latency_ms : null,
      attempts: newestEntry ? newestEntry.attempts : null,
      note: newestEntry ? newestEntry.note : null,
      hosts_restored: out.hosts_restored,
      shot: shotArg || '',
    }));
  } finally {
    if (child.exitCode === null) { try { child.kill(); } catch { /* ignore */ } }
  }
}

main().catch((e) => { console.error('ERR', e && e.message ? e.message : e); process.exit(1); });