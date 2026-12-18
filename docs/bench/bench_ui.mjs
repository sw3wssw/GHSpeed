// UI microbenchmark draft: loads each version's static UI in headless Edge with mocked Tauri, measures JS+layout cost.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const [, , ver, dirArg, portArg] = process.argv;
const PORT = Number(portArg || 9411);

const RESULT = {
  ok: true, time: '2026-12-18 18:44:58', github_ip: '20.27.177.113', github_latency_ms: 144,
  domains: Array.from({ length: 21 }, (_, i) => {
    const host = ['api.github.com', 'github.blog', 'github.com', 'github.io', 'githubstatus.com', 'uploads.github.com',
      'avatars.githubusercontent.com', 'avatars0.githubusercontent.com', 'avatars1.githubusercontent.com', 'avatars2.githubusercontent.com',
      'avatars3.githubusercontent.com', 'avatars4.githubusercontent.com', 'avatars5.githubusercontent.com', 'media.githubusercontent.com',
      'codeload.github.com', 'gist.githubusercontent.com', 'nodeload.github.com', 'raw.github.com', 'raw.githubusercontent.com',
      'github.community', 'education.github.com'][i];
    const group = i < 6 ? '主站' : i < 14 ? '页面资源' : i < 19 ? '代码与下载' : '';
    return { host, ip: i === 2 ? '20.27.177.113' : `185.199.10${i % 9}.133`, latency_ms: i === 2 ? 144 : 280 + i * 7,
      group, git_ok: i === 2, push_ok: i === 2 };
  }),
  written: 21, conflicts: 1, alive: 72, probed: 185,
  sources: { builtin: 94, dns: 90, dns_domains: 30, online_ok: 3, online: [{ label: 'a', url: '', ok: true, count: 32, note: '' }, { label: 'b', url: '', ok: true, count: 32, note: '' }, { label: 'c', url: '', ok: true, count: 32, note: '' }], domains_seen: 42 },
  steps: [
    { id: 'find', name: '找线路', ms: 0, msg: '先用内置 94 条', ok: true },
    { id: 'probe', name: '测速度', ms: 2395, msg: '72 条可用 · 2.4 秒', ok: true },
    { id: 'pick', name: '挑最快的', ms: 1532, msg: '21 个域名', ok: true },
    { id: 'write', name: '写进系统', ms: 1, msg: '写入 21 条', ok: true },
    { id: 'flush', name: '刷新缓存', ms: 23, msg: '已刷新', ok: true },
    { id: 'verify', name: '实测', ms: 3000, msg: '下载 2.0 MB / 1.4 秒', ok: true },
  ],
  total_ms: 6951, attempts: 1, retries: 0,
  verify: [
    { name: '打开 GitHub 首页', ok: true, latency_ms: 192, note: '' },
    { name: '调用 GitHub 接口', ok: true, latency_ms: 411, note: '' },
    { name: '读取仓库里的文件', ok: true, latency_ms: 444, note: '' },
    { name: '克隆 / 拉取仓库', ok: true, latency_ms: 352, note: '' },
    { name: '推送 / 更新仓库', ok: true, latency_ms: 345, note: '' },
  ],
  download: { ok: true, bytes: 2097152, elapsed_ms: 1363, kbps: 1501.9, mbps: 1.47, err: '' },
  push: { ok: true, code: 0, latency_ms: 100 },
  history_id: 1, auto_opened: false, auto_browser: '',
};
const STEP_NAMES = ['找线路', '测速度', '挑最快的', '写进系统', '刷新缓存', '实测'];

const MOCK = `(() => {
  const listeners = {};
  const browsers = [
    { id: 'msedge', name: 'Microsoft Edge', path: 'C:\\\\Program Files (x86)\\\\Microsoft\\\\Edge\\\\Application\\\\msedge.exe' },
    { id: 'chrome', name: 'Google Chrome', path: 'C:\\\\Program Files\\\\Google\\\\Chrome\\\\Application\\\\chrome.exe' },
  ];
  const boot = {
    app: { version: '3.1.0', author: 'sw3wssw', license: 'MIT + Commons Clause', repo_url: 'https://github.com/sw3wssw/GHSpeed' },
    settings: { theme: 'dark', browser_id: '', browser_name: '', browser_path: '', onboarding_seen: true, sound: false, auto_open: false },
    browsers, last_result: null, online: false, proxy_warn: false, data_dir: 'C:\\\\Users\\\\demo\\\\AppData\\\\Local\\\\GHSpeed', boot_note: '',
  };
  const invoke = async (cmd, args) => {
    if (cmd === 'bootstrap') return JSON.parse(JSON.stringify(boot));
    if (cmd === 'update_settings') return JSON.parse(JSON.stringify(args.settings));
    if (cmd === 'get_history') return { entries: [], last_result: null };
    if (cmd === 'list_browsers') return JSON.parse(JSON.stringify(browsers));
    if (cmd === 'check_clean') return { all_ok: true, checked_at: '2026-12-18 18:00:00', items: [] };
    return null;
  };
  window.__TAURI__ = {
    core: { invoke },
    event: { listen: async (name, cb) => { listeners[name] = cb; return () => {}; } },
    window: { getCurrentWindow: () => ({ minimize: async () => {}, toggleMaximize: async () => {}, setTheme: async () => {}, close: async () => {}, startDragging: async () => {} }) },
  };
  window.__mock = {
    emit: (name, payload) => { if (listeners[name]) listeners[name]({ payload }); },
    steps: ${JSON.stringify(STEP_NAMES)},
    result: ${JSON.stringify(RESULT)},
  };
})();`;

function connect(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    let id = 0; const pending = new Map();
    ws.addEventListener('open', () => resolve({
      send(method, params = {}) { return new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); }); },
      close() { try { ws.close(); } catch {} },
    }));
    ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result); } });
    ws.addEventListener('error', () => reject(new Error('ws error')));
  });
}

async function main() {
  const profile = path.join(process.env.TEMP || 'C:\\Windows\\Temp', `ghspeed-ui-bench-${ver}-${Date.now()}`);
  const child = spawn(EDGE, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-background-timer-throttling',
    `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--window-size=1080,720', 'about:blank'], { stdio: 'ignore' });
  try {
    let target;
    for (let i = 0; i < 150 && !target; i++) {
      try { const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); target = list.find((t) => t.type === 'page'); } catch {}
      if (!target) await sleep(50);
    }
    if (!target) throw new Error('no CDP target');
    const c = await connect(target.webSocketDebuggerUrl);
    const send = (m, p) => c.send(m, p);
    const evaluate = async (expression) => {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error('eval: ' + JSON.stringify(r.exceptionDetails));
      return r.result ? r.result.value : undefined;
    };
    await send('Page.enable'); await send('Runtime.enable');
    await send('Page.addScriptToEvaluateOnNewDocument', { source: MOCK });
    const url = 'file:///' + dirArg.replace(/\\/g, '/') + '/index.html';
    await send('Page.navigate', { url });
    for (let i = 0; i < 200; i++) {
      try { if (await evaluate(`!!document.querySelector('#btn-start') && !!document.querySelector('#nav .nav-btn')`)) break; } catch {}
      await sleep(30);
    }
    await sleep(350);

    const click = (sel) => `document.querySelector('${sel}').click()`;
    const bench = async (name, setup, body, n) => {
      const code = `(() => { ${setup || ''} const t0 = performance.now(); for (let i = 0; i < ${n}; i++) { ${body} } document.body.offsetHeight; return (performance.now() - t0) / ${n}; })()`;
      const samples = [];
      for (let k = 0; k < 5; k++) { samples.push(await evaluate(code)); await sleep(60); }
      samples.sort((a, b) => a - b);
      return { name, n, median_ms: +samples[2].toFixed(4), samples: samples.map((v) => +v.toFixed(4)) };
    };

    const res = { version: ver, url, tests: [] };
    // 1) returning to home from settings: time ONLY the home switch + forced layout per iteration
    const homeOnly = async (name, n) => {
      const code = `(() => { let total = 0; for (let i = 0; i < ${n}; i++) {
        document.querySelector('[data-view="settings"]').click(); document.body.offsetHeight;
        const t0 = performance.now();
        document.querySelector('[data-view="home"]').click(); document.body.offsetHeight;
        total += performance.now() - t0; } return total / ${n}; })()`;
      const samples = [];
      for (let k = 0; k < 5; k++) { samples.push(await evaluate(code)); await sleep(60); }
      samples.sort((a, b) => a - b);
      return { name, n, median_ms: +samples[2].toFixed(4), samples: samples.map((v) => +v.toFixed(4)) };
    };
    res.tests.push(await homeOnly('home_only_idle', 200));
    // 2) drive run events to success
    await evaluate(`(() => { const m = window.__mock; m.emit('gh://run', { type: 'started', attempt: 1, max_attempts: 3, percent: 0, steps: m.steps.map(name => ({ id: name, name })) });
      for (let i = 0; i < 6; i++) m.emit('gh://run', { type: 'step', index: i, status: 'done', msg: '完成', ms: 10 + i });
      m.emit('gh://run', { type: 'done', result: m.result }); })()`);
    await sleep(200);
    res.tests.push(await homeOnly('home_only_success', 150));
    // 3) reset boot->idle? emit started then progress updates
    await evaluate(`(() => { const m = window.__mock; m.emit('gh://run', { type: 'started', attempt: 1, max_attempts: 3, percent: 0, steps: m.steps.map(name => ({ id: name, name })) }); })()`);
    await sleep(80);
    res.tests.push(await bench('progress_updates', '', `window.__mock.emit('gh://run', { type:'progress', data:{ percent: i % 100, step: 1, done: (i % 185) + 1, total: 185, alive: 72, latency_ms: 144, label: '', phase: 'probe', attempt: 1 } });`, 3000));
    // 4) step events: each iterate all 6, update one
    res.tests.push(await bench('step_cycle', '', `for (let k = 0; k < 6; k++) window.__mock.emit('gh://run', { type: 'step', index: k, status: 'running', msg: '测试中 ' + i, ms: 5 });`, 200));
    console.log(JSON.stringify(res, null, 2));
    c.close();
  } finally {
    try { child.kill(); } catch {}
    await sleep(300);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
