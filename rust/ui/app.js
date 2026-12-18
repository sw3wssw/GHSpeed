/* ============================================================
   GHSpeed 3.0.1 —— 极简播放器风前端（原生 JS，无打包器）
   只围绕一件事：一键加速。其余都是它旁边的安静入口。
   ============================================================ */
(() => {
  'use strict';

  const T = window.__TAURI__;
  const invoke = T.core.invoke;
  const listen = T.event.listen;
  const win = T.window.getCurrentWindow();

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const errText = (e) => (typeof e === 'string' ? e : (e && e.message) || JSON.stringify(e) || '未知错误');
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const fmtMs = (ms) => (ms >= 1000 ? `${(ms / 1000).toFixed(2)} 秒` : `${Math.max(0, Math.round(ms || 0))} ms`);
  const fmtSec = (ms) => `${((ms || 0) / 1000).toFixed(2)} 秒`;
  const fmtKB = (kbps) => (kbps >= 1024 ? `${(kbps / 1024).toFixed(2)} MB/s` : `${Math.max(0, Math.round(kbps || 0))} KB/s`);
  const shortTime = (s) => {
    const t = String(s || '');
    return t.length >= 16 ? t.slice(5, 16) : (t || '—');
  };

  const CHECK_PATH = 'M5 12.5l4.5 4.5L19 7.5';
  const CROSS_PATH = 'M6.5 6.5l11 11M17.5 6.5l-11 11';
  const checkSvg = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${CHECK_PATH}"/></svg>`;
  const crossSvg = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${CROSS_PATH}"/></svg>`;

  const STEP_DEFAULT = [
    { id: 'find', name: '找线路' },
    { id: 'probe', name: '测速度' },
    { id: 'pick', name: '挑最快的' },
    { id: 'write', name: '写进系统' },
    { id: 'flush', name: '刷新缓存' },
    { id: 'verify', name: '实测' },
  ];
  const SPEED_STEPS = [
    { id: 'find', name: '找线路' },
    { id: 'probe', name: '测速度' },
    { id: 'pick', name: '挑最快的' },
  ];

  const DEFAULT_SETTINGS = {
    theme: 'system',
    browser_id: '',
    browser_name: '',
    browser_path: '',
    onboarding_seen: true,
    sound: true,
    auto_open: false,
  };

  const state = {
    boot: null,
    settings: { ...DEFAULT_SETTINGS },
    browsers: [],
    online: false,
    proxyWarn: false,
    view: 'idle', // idle | run | success | fail | test
    mode: 'accel', // accel | speed
    run: null,
    result: null,
    fail: null,
    lastEntry: null,
    history: [],
    historyLoaded: false,
    speedRunning: false,
    speedReport: null,
    drawerOpen: false,
    pollBusy: false,
  };

  /* ------------------------------------------------------------
     轻提示
     ------------------------------------------------------------ */
  let toastTimer = 0;
  function toast(text, ms = 2800) {
    const el = $('#toast');
    if (!el) return;
    el.textContent = text;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), ms);
  }

  /* ------------------------------------------------------------
     主题
     ------------------------------------------------------------ */
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  function resolvedTheme() {
    const t = state.settings.theme;
    if (t === 'system') return mq.matches ? 'dark' : 'light';
    return t === 'light' ? 'light' : 'dark';
  }
  function applyTheme() {
    const theme = resolvedTheme();
    document.documentElement.dataset.theme = theme;
    try {
      if (win.setTheme) win.setTheme(theme).catch(() => {});
    } catch (_) { /* 忽略 */ }
  }
  mq.addEventListener('change', () => {
    if (state.settings.theme === 'system') applyTheme();
  });

  /* ------------------------------------------------------------
     设置保存
     ------------------------------------------------------------ */
  async function saveSettings(patch) {
    Object.assign(state.settings, patch);
    try {
      const saved = await invoke('update_settings', { settings: state.settings });
      if (saved) state.settings = Object.assign({}, DEFAULT_SETTINGS, saved);
    } catch (e) {
      toast('设置没保存上：' + errText(e));
    }
    applyTheme();
    renderSettings();
  }

  /* ------------------------------------------------------------
     提示音（很轻的两声）
     ------------------------------------------------------------ */
  let audioCtx = null;
  function playTone(kind) {
    if (!state.settings.sound) return;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      audioCtx = audioCtx || new AC();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      const now = audioCtx.currentTime;
      const notes = kind === 'ok'
        ? [[587.33, 0], [783.99, 0.12]]
        : [[349.23, 0], [261.63, 0.13]];
      notes.forEach(([freq, t]) => {
        const o = audioCtx.createOscillator();
        const g = audioCtx.createGain();
        o.type = 'sine';
        o.frequency.value = freq;
        g.gain.setValueAtTime(0.0001, now + t);
        g.gain.linearRampToValueAtTime(0.055, now + t + 0.025);
        g.gain.exponentialRampToValueAtTime(0.0001, now + t + 0.42);
        o.connect(g).connect(audioCtx.destination);
        o.start(now + t);
        o.stop(now + t + 0.46);
      });
    } catch (_) { /* 没声音也不影响 */ }
  }

  /* ------------------------------------------------------------
     视图切换
     ------------------------------------------------------------ */
  const VIEW_IDS = {
    idle: '#view-idle',
    run: '#view-run',
    success: '#view-success',
    fail: '#view-fail',
    test: '#view-test',
  };
  function showView(name) {
    state.view = name;
    Object.keys(VIEW_IDS).forEach((key) => {
      const el = $(VIEW_IDS[key]);
      if (el) el.classList.toggle('hidden', key !== name);
    });
    syncProxyNote();
  }

  function bounce(el) {
    if (!el) return;
    el.classList.remove('bounce');
    void el.offsetWidth;
    el.classList.add('bounce');
  }

  /* ------------------------------------------------------------
     代理提醒
     ------------------------------------------------------------ */
  function syncProxyNote() {
    const note = $('#proxy-note');
    if (!note) return;
    note.classList.toggle('hidden', !(state.view === 'idle' && state.proxyWarn));
  }
  async function pollProxy() {
    if (state.pollBusy || state.view !== 'idle' || document.hidden) return;
    if (state.drawerOpen) return;
    state.pollBusy = true;
    try {
      const on = await invoke('recheck_proxy');
      if (state.proxyWarn !== !!on) {
        state.proxyWarn = !!on;
        syncProxyNote();
      }
    } catch (_) { /* 忽略 */ }
    state.pollBusy = false;
  }

  /* ------------------------------------------------------------
     静止态
     ------------------------------------------------------------ */
  function updateLastLine() {
    const el = $('#last-line');
    if (!el) return;
    const e = state.lastEntry;
    if (!e) {
      el.textContent = '';
      return;
    }
    if (e.ok) {
      el.textContent = `上次：已连上 · ${e.ip || '—'} · ${Math.round(e.latency_ms || 0)} ms · ${fmtSec(e.total_ms)}`;
    } else {
      const reason = String(e.note || '线路都没通').replace(/\s+/g, ' ').trim();
      el.textContent = `上次：没连上 · ${reason.length > 26 ? reason.slice(0, 26) + '…' : reason}`;
    }
  }

  function showIdle() {
    state.mode = 'accel';
    state.run = null;
    updateLastLine();
    showView('idle');
  }

  /* ------------------------------------------------------------
     历史记录
     ------------------------------------------------------------ */
  async function refreshHistory(force = true) {
    if (state.historyLoaded && !force) return;
    try {
      const h = await invoke('get_history');
      const entries = (h && h.entries) || [];
      state.history = entries;
      state.lastEntry = entries[0] || null;
      state.historyLoaded = true;
    } catch (_) {
      state.history = [];
      state.lastEntry = null;
      state.historyLoaded = true;
    }
    renderHistoryList();
    updateLastLine();
  }

  function renderHistoryList() {
    const list = $('#history-list');
    if (!list) return;
    const entries = state.history || [];
    if (!entries.length) {
      list.innerHTML = '<div class="history-empty">还没有记录<br>加速一次之后，这里会记下结果</div>';
      return;
    }
    list.innerHTML = entries.map((e) => {
      const ok = !!e.ok;
      const status = ok ? '已连上' : '没连上';
      let sub;
      if (ok) {
        sub = `${esc(e.ip || '—')} · 用时 ${fmtSec(e.total_ms)}`;
      } else {
        const reason = String(e.note || '线路都没通').replace(/\s+/g, ' ').trim();
        sub = `用时 ${fmtSec(e.total_ms)} · ${esc(reason)}`;
      }
      return `<div class="hist-item">
        <div class="hist-main">
          <div class="hist-top">
            <span class="hist-time">${esc(shortTime(e.time))}</span>
            <span class="hist-status ${ok ? '' : 'bad'}">${status}</span>
          </div>
          <div class="hist-sub" title="${sub}">${sub}</div>
        </div>
        <button class="hist-again" data-id="${esc(e.id)}">再加速</button>
      </div>`;
    }).join('');
  }

  function openDrawer() {
    state.drawerOpen = true;
    $('#drawer').classList.add('open');
    $('#drawer').setAttribute('aria-hidden', 'false');
    $('#scrim').classList.add('open');
    refreshHistory(true);
  }
  function closeDrawer() {
    state.drawerOpen = false;
    $('#drawer').classList.remove('open');
    $('#drawer').setAttribute('aria-hidden', 'true');
    $('#scrim').classList.remove('open');
  }

  async function clearHistory() {
    try {
      await invoke('clear_history');
      await refreshHistory(true);
      toast('使用记录已清空');
    } catch (e) {
      toast('清空失败：' + errText(e));
    }
  }

  /* ------------------------------------------------------------
     加速流程
     ------------------------------------------------------------ */
  function makeRunSteps(defs) {
    return defs.map((s) => ({ id: s.id, name: s.name, status: 'pending', msg: '等待中', ms: null }));
  }

  function renderStepsMarkup(steps) {
    return steps.map((s, i) => `<li class="step ${s.status}" data-i="${i}" data-status="${s.status}">
      <span class="step-mark">
        <span class="step-num">${i + 1}</span>
        <svg class="step-check" viewBox="0 0 24 24" aria-hidden="true"><path d="${CHECK_PATH}"/></svg>
        <span class="step-dot"></span>
      </span>
      <span class="step-name">${esc(s.name)}</span>
      <span class="step-msg">${esc(s.msg || '等待中')}</span>
      <span class="step-time">—</span>
    </li>`).join('');
  }

  function stepTimeText(s) {
    if (s.status === 'pending') return '—';
    if (s.status === 'running') return '进行中';
    if (s.status === 'skipped') return '跳过';
    if (s.ms == null) return '完成';
    return fmtMs(s.ms);
  }

  function syncRunUI(rebuild = false) {
    const r = state.run;
    if (!r) return;
    const stepsEl = $('#steps');
    if (rebuild && stepsEl) stepsEl.innerHTML = renderStepsMarkup(r.steps);

    const pct = clamp(Math.round(r.percent || 0), 0, 100);
    const bar = $('#run-bar');
    if (bar) bar.style.width = `${pct}%`;
    const pc = $('#run-percent');
    if (pc) pc.textContent = `${pct}%`;
    const at = $('#run-attempt');
    if (at) {
      at.textContent = state.mode === 'speed'
        ? '仅测速 · 不改系统'
        : `第 ${Math.max(1, r.attempt || 1)} 次尝试`;
    }
    const label = $('#run-label');
    if (label && label.textContent !== (r.label || '')) label.textContent = r.label || '正在准备';

    const stop = $('#btn-stop');
    if (stop) stop.classList.toggle('hidden', state.mode === 'speed');

    if (!rebuild && stepsEl) {
      const items = $$('.step', stepsEl);
      r.steps.forEach((s, i) => {
        const li = items[i];
        if (!li) return;
        if (li.dataset.status !== s.status) {
          li.dataset.status = s.status;
          li.className = `step ${s.status}`;
        }
        const msgEl = li.querySelector('.step-msg');
        const msg = s.msg || (s.status === 'pending' ? '等待中' : s.status === 'running' ? '进行中' : '');
        if (msgEl && msgEl.textContent !== msg) msgEl.textContent = msg;
        const timeEl = li.querySelector('.step-time');
        const tt = stepTimeText(s);
        if (timeEl && timeEl.textContent !== tt) timeEl.textContent = tt;
      });
    } else if (stepsEl) {
      const items = $$('.step', stepsEl);
      r.steps.forEach((s, i) => {
        const li = items[i];
        if (li) {
          const timeEl = li.querySelector('.step-time');
          if (timeEl) timeEl.textContent = stepTimeText(s);
        }
      });
    }
  }

  async function startRun() {
    if (state.speedRunning) return;
    if (state.view === 'run' && state.mode === 'accel') return;
    closeDrawer();
    state.mode = 'accel';
    state.result = null;
    state.fail = null;
    state.proxyWarn = false;
    state.run = {
      attempt: 1,
      max: 3,
      percent: 0,
      steps: makeRunSteps(STEP_DEFAULT),
      label: '正在准备',
    };
    const stop = $('#btn-stop');
    if (stop) { stop.classList.remove('hidden'); stop.disabled = false; }
    showView('run');
    syncRunUI(true);
    try {
      await invoke('start_acceleration');
    } catch (e) {
      state.run = null;
      showIdle();
      toast('启动失败：' + errText(e));
    }
  }

  async function cancelRun() {
    if (state.mode !== 'accel' || state.view !== 'run') return;
    const stop = $('#btn-stop');
    if (stop) stop.disabled = true;
    if (state.run) {
      state.run.label = '正在还原系统设置…';
      syncRunUI(false);
    }
    try { await invoke('cancel_run'); } catch (_) { /* 忽略 */ }
  }

  function onRunEvent(ev) {
    const p = ev.payload || {};
    switch (p.type) {
      case 'started': {
        state.mode = 'accel';
        state.run = {
          attempt: p.attempt || 1,
          max: p.max_attempts || 3,
          percent: p.percent || 0,
          steps: (p.steps || STEP_DEFAULT).map((s) => ({ id: s.id, name: s.name, status: 'pending', msg: '等待中', ms: null })),
          label: '正在准备',
        };
        const stop = $('#btn-stop');
        if (stop) { stop.classList.remove('hidden'); stop.disabled = false; }
        showView('run');
        syncRunUI(true);
        break;
      }
      case 'step': {
        if (!state.run || state.mode !== 'accel') break;
        const s = state.run.steps[p.index];
        if (s) {
          s.status = p.status || s.status;
          s.msg = p.msg || '';
          s.ms = typeof p.ms === 'number' ? p.ms : s.ms;
        }
        syncRunUI(false);
        break;
      }
      case 'progress': {
        if (!state.run || state.mode !== 'accel') break;
        const d = p.data || {};
        if (typeof d.percent === 'number') state.run.percent = d.percent;
        if (d.attempt) state.run.attempt = d.attempt;
        if (d.label) {
          let label = d.label;
          if (d.phase === 'probe' && d.total > 0) {
            const live = `已测 ${d.done} / ${d.total} 条 · 可用 ${d.alive} 条`;
            label = `${live}${d.latency_ms ? ` · 最快 ${d.latency_ms} ms` : ''}`;
            const probeStep = state.run.steps[1];
            if (probeStep && probeStep.status === 'running') probeStep.msg = live;
          }
          state.run.label = label;
        }
        syncRunUI(false);
        break;
      }
      case 'retry': {
        if (!state.run || state.mode !== 'accel') break;
        state.run.attempt = p.attempt || state.run.attempt;
        state.run.label = `上一次没成功，马上再试：${p.reason || '换条路'}`;
        syncRunUI(false);
        break;
      }
      case 'done': {
        const res = p.result || {};
        state.mode = 'accel';
        state.run = null;
        state.result = res;
        state.fail = null;
        state.online = true;
        renderSuccess(res);
        showView('success');
        requestAnimationFrame(() => bounce($('#btn-open-github')));
        playTone('ok');
        if (res.auto_opened) toast(`已用 ${res.auto_browser || '默认浏览器'} 打开 GitHub`, 3200);
        refreshHistory(true);
        break;
      }
      case 'failed': {
        const report = p.report || {};
        state.mode = 'accel';
        state.run = null;
        state.result = null;
        state.fail = report;
        state.online = false;
        renderFail(report);
        showView('fail');
        playTone('bad');
        refreshHistory(true);
        break;
      }
      case 'cancelled': {
        state.run = null;
        state.online = false;
        showIdle();
        toast('已停止，hosts 已还原');
        break;
      }
      default:
        break;
    }
  }

  /* ------------------------------------------------------------
     仅测速（不写 hosts）
     ------------------------------------------------------------ */
  async function startSpeedtest() {
    if (state.speedRunning) return;
    if (state.view === 'run' && state.mode === 'accel') return;
    closeDrawer();
    state.mode = 'speed';
    state.speedRunning = true;
    state.speedReport = null;
    state.run = {
      attempt: 0,
      max: 0,
      percent: 0,
      steps: makeRunSteps(SPEED_STEPS),
      label: '正在收集候选线路',
    };
    state.run.steps[0].status = 'running';
    state.run.steps[0].msg = '正在收集候选线路';
    showView('run');
    syncRunUI(true);
    try {
      await invoke('speedtest');
    } catch (e) {
      state.speedRunning = false;
      state.run = null;
      showIdle();
      toast('启动测速失败：' + errText(e));
    }
  }

  function onSpeedProgress(p) {
    if (state.mode !== 'speed' || !state.run) return;
    const r = state.run;
    const s0 = r.steps[0], s1 = r.steps[1], s2 = r.steps[2];
    if (p.total > 0) {
      r.percent = clamp(Math.round((p.done / p.total) * 100), 3, 100);
      if (s0.status !== 'done') { s0.status = 'done'; s0.msg = '候选线路已就绪'; }
      const countMsg = `已测 ${p.done} / ${p.total} 条 · 可用 ${p.alive || 0} 条${p.best_ms ? ` · 最快 ${p.best_ms} ms` : ''}`;
      if (p.done >= p.total) {
        if (s1.status !== 'done') { s1.status = 'done'; s1.msg = `可用 ${p.alive || 0} 条`; }
        s2.status = 'running';
        s2.msg = '正在核对克隆与上传通道';
        r.label = `${countMsg} · 正在核对通道`;
      } else {
        s1.status = 'running';
        s1.msg = countMsg;
        s2.status = 'pending';
        r.label = countMsg;
      }
    } else {
      s0.status = 'running';
      s0.msg = '正在收集候选线路';
      r.label = '正在收集候选线路';
    }
    syncRunUI(false);
  }

  function renderTest(rep) {
    rep = rep || {};
    const rows = rep.rows || [];
    const summary = `测了 ${rep.probed || 0} 条 · ${rep.alive || 0} 条能用 · 用时 ${fmtSec(rep.elapsed_ms)}`;
    const sumEl = $('#test-summary');
    if (sumEl) sumEl.textContent = rep.error ? `${summary} · ${rep.error}` : summary;
    const countEl = $('#test-count');
    if (countEl) countEl.textContent = `${rows.length} 条`;
    const tbody = $('#test-table');
    if (!tbody) return;
    if (!rows.length) {
      tbody.innerHTML = `<tr><td colspan="6" style="padding:22px 0;color:var(--text-3);">一条能用的线路都没测出来，换个网络或关掉代理再试一次</td></tr>`;
      return;
    }
    tbody.innerHTML = rows.map((r, i) => `<tr>
      <td class="td-rank">${i + 1}</td>
      <td class="td-host">${esc(r.host)}${r.main ? ' <span style="color:var(--text-3);font-size:11px;">· 主站</span>' : ''}</td>
      <td class="td-ip">${esc(r.ip || '—')}</td>
      <td class="td-lat">${r.latency_ms || 0} ms</td>
      <td class="${r.git_ok ? 'ok' : 'no'}">${r.git_ok ? '✓' : '—'}</td>
      <td class="${r.push_ok ? 'ok' : 'no'}">${r.push_ok ? '✓' : '—'}</td>
    </tr>`).join('');
  }

  function onSpeedDone(rep) {
    rep = rep || {};
    state.speedRunning = false;
    if (state.mode !== 'speed') return;
    state.speedReport = rep;
    state.run = null;
    renderTest(rep);
    showView('test');
    if ((rep.rows || []).length > 0) playTone('ok');
    else playTone('bad');
  }

  /* ------------------------------------------------------------
     成功态渲染
     ------------------------------------------------------------ */
  function renderSuccess(res) {
    res = res || {};
    const ip = $('#res-ip');
    const lat = $('#res-lat');
    const spd = $('#res-speed');
    if (ip) ip.textContent = res.github_ip || '—';
    if (lat) lat.textContent = res.github_latency_ms != null ? `${Math.round(res.github_latency_ms)} ms` : '—';
    if (spd) {
      if (res.download && res.download.ok) spd.textContent = fmtKB(res.download.kbps || 0);
      else spd.textContent = res.download && res.download.kbps ? fmtKB(res.download.kbps) : '下载测速未通过';
    }

    const verifyEl = $('#verify-list');
    if (verifyEl) {
      const rows = res.verify || [];
      verifyEl.innerHTML = rows.length
        ? rows.map((v) => `<li>
            <span class="v-left">
              <span class="v-check ${v.ok ? '' : 'bad'}">${v.ok ? checkSvg : crossSvg}</span>
              <span class="v-name">${esc(v.name)}</span>
              ${v.note ? `<span class="v-note" title="${esc(v.note)}">${esc(v.note)}</span>` : ''}
            </span>
            <span class="v-lat">${v.latency_ms ? `${Math.round(v.latency_ms)} ms` : '—'}</span>
          </li>`).join('')
        : '<li><span class="v-left"><span class="v-name" style="color:var(--text-3)">没有实测明细</span></span></li>';
    }

    const sumEl = $('#summary-grid');
    if (sumEl) {
      const items = [
        ['候选线路', `${res.probed || 0} 条`],
        ['可用线路', `${res.alive || 0} 条`],
        ['写入域名', `${res.written || (res.domains || []).length} 个`],
        ['总耗时', fmtSec(res.total_ms)],
        ['尝试轮次', `${res.attempts || 1} 轮`],
        ['完成时间', res.time ? res.time.slice(5) : '—'],
      ];
      sumEl.innerHTML = items.map(([k, v]) => `<div class="sum-item"><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('');
    }

    const timingEl = $('#steps-timing');
    if (timingEl) {
      const steps = res.steps || [];
      timingEl.innerHTML = steps.map((s) => `<div class="timing-item" title="${esc(s.msg || '')}">
        <div class="t-name">${esc(s.name)}</div>
        <div class="t-val">${fmtMs(s.ms || 0)}</div>
      </div>`).join('');
    }

    const srcEl = $('#source-grid');
    if (srcEl) {
      const s = res.sources || {};
      const items = [];
      items.push(['内置线路', `${s.builtin || 0} 条`, false]);
      items.push(['DNS 解析', `${s.dns || 0} 条${s.dns_domains ? ` · ${s.dns_domains} 个域名` : ''}`, false]);
      (s.online || []).forEach((o) => {
        const name = o.label || o.url || '在线来源';
        const val = o.ok ? `${o.count || 0} 条${o.note ? ` · ${o.note}` : ''}` : `不可用${o.note ? ` · ${o.note}` : ''}`;
        items.push([name, val, !o.ok]);
      });
      if (s.domains_seen) items.push(['扫描域名', `${s.domains_seen} 个`, false]);
      srcEl.innerHTML = items.map(([k, v, bad]) => `<div class="source-item">
        <span class="source-name">${esc(k)}</span>
        <span class="source-val ${bad ? 'bad' : ''}" title="${esc(v)}">${esc(v)}</span>
      </div>`).join('');
    }

    const domains = res.domains || [];
    const countEl = $('#domain-count');
    if (countEl) countEl.textContent = `${domains.length} 个`;
    const tbody = $('#domain-table');
    if (tbody) {
      tbody.innerHTML = domains.length
        ? domains.map((d) => `<tr>
            <td class="td-host">${esc(d.host)}</td>
            <td class="td-ip">${esc(d.ip || '—')}</td>
            <td class="td-lat">${d.latency_ms || 0} ms</td>
            <td class="${d.git_ok ? 'ok' : 'no'}">${d.git_ok ? '✓' : '—'}</td>
            <td class="${d.push_ok ? 'ok' : 'no'}">${d.push_ok ? '✓' : '—'}</td>
          </tr>`).join('')
        : '<tr><td colspan="5" style="padding:18px 0;color:var(--text-3)">没有写入域名</td></tr>';
    }
    const scroll = $('#result-scroll');
    if (scroll) scroll.scrollTop = 0;
  }

  /* ------------------------------------------------------------
     失败态
     ------------------------------------------------------------ */
  function renderFail(f) {
    f = f || {};
    const reason = $('#fail-reason');
    if (reason) reason.textContent = f.reason || '没找到能用的线路';
    const meta = $('#fail-meta');
    if (meta) {
      const parts = [];
      if (f.attempts) parts.push(`试了 ${f.attempts} 轮`);
      if (f.probed || f.alive) parts.push(`${f.probed || 0} 条候选 / ${f.alive || 0} 条可用`);
      parts.push('系统已还原');
      meta.textContent = parts.join(' · ');
    }
  }

  async function copyDiagnostics() {
    const f = state.fail || {};
    const ver = state.boot && state.boot.app ? state.boot.app.version : '3.0.1';
    const lines = [
      `GHSpeed ${ver} 诊断信息`,
      `时间：${f.time || ''}`,
      `结果：${f.reason || ''}`,
      `尝试次数：${f.attempts || 0}，总耗时：${f.total_ms || 0} ms`,
      `候选线路：${f.probed || 0}，可用：${f.alive || 0}`,
      '步骤：',
      ...(f.steps || []).map((s) => `  - ${s.name}：${s.ok ? '完成' : (s.msg || '未执行')}${s.ms ? `（${s.ms} ms）` : ''}`),
      ...(f.details || []).map((d) => `说明：${d}`),
    ];
    const text = lines.join('\n');
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        toast('诊断信息已复制');
        return;
      }
    } catch (_) { /* 走兜底 */ }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      toast('诊断信息已复制');
    } catch (_) {
      toast('复制失败，截图发给作者也行');
    }
  }

  /* ------------------------------------------------------------
     检查残留弹窗
     ------------------------------------------------------------ */
  async function checkClean() {
    let r;
    try {
      r = await invoke('check_clean');
    } catch (e) {
      toast('自检失败：' + errText(e));
      return;
    }
    const items = r.items || [];
    let title = '系统很干净';
    let sub = `检查时间 ${r.checked_at || ''} · 共 ${items.length} 项`;
    let bad = false;
    if (!r.all_ok) {
      if (r.online || r.running) {
        title = '正在加速中，临时记录是正常的';
        sub = '关闭程序时会自动还原，不用手动处理';
      } else {
        title = '发现还没清理干净的地方';
        sub = `检查时间 ${r.checked_at || ''} · 共 ${items.length} 项 · 重开一次程序会自动修复`;
        bad = true;
      }
    }
    const sumEl = $('#clean-summary');
    if (sumEl) sumEl.innerHTML = `<div class="clean-title ${bad ? 'bad' : ''}">${esc(title)}</div><div class="clean-sub">${esc(sub)}</div>`;
    const listEl = $('#clean-list');
    if (listEl) {
      listEl.innerHTML = items.map((it) => `<li>
        <span class="c-icon ${it.ok ? '' : 'bad'}">${it.ok ? checkSvg : crossSvg}</span>
        <span class="c-label">${esc(it.label)}</span>
        ${it.detail ? `<span class="c-detail" title="${esc(it.detail)}">${esc(it.detail)}</span>` : ''}
      </li>`).join('');
    }
    openModal('#clean-modal');
  }

  /* ------------------------------------------------------------
     设置弹窗
     ------------------------------------------------------------ */
  function renderSettings() {
    const s = state.settings;
    $$('#theme-seg button').forEach((b) => {
      const on = b.dataset.choice === s.theme;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    const swSound = $('#sw-sound');
    if (swSound) swSound.setAttribute('aria-checked', s.sound ? 'true' : 'false');
    const swAuto = $('#sw-auto-open');
    if (swAuto) swAuto.setAttribute('aria-checked', s.auto_open ? 'true' : 'false');

    const row = $('#browser-row');
    if (row) row.classList.toggle('disabled', !s.auto_open);
    const sel = $('#browser-select');
    if (sel) {
      const cur = s.browser_id || '';
      const opts = ['<option value="">系统默认浏览器</option>'];
      (state.browsers || []).forEach((b) => {
        const val = esc(b.id || b.path);
        opts.push(`<option value="${val}" ${val === esc(cur) ? 'selected' : ''}>${esc(b.name)}</option>`);
      });
      sel.innerHTML = opts.join('');
      const exists = (state.browsers || []).some((b) => (b.id || b.path) === cur);
      sel.value = exists ? cur : '';
    }

    const pathEl = $('#data-path');
    if (pathEl) {
      const dir = (state.boot && state.boot.data_dir) || '';
      pathEl.textContent = dir;
      pathEl.title = dir;
    }
    const about = $('#about-line');
    if (about) {
      const app = (state.boot && state.boot.app) || { version: '3.0.1', author: 'sw3wssw' };
      about.textContent = `GHSpeed ${app.version} · 作者 ${app.author} · MIT + Commons Clause`;
    }
  }

  function openModal(sel) {
    const layer = $(sel);
    if (!layer) return;
    layer.classList.remove('hidden');
  }
  function closeModal(sel) {
    const layer = $(sel);
    if (layer) layer.classList.add('hidden');
  }
  function anyModalOpen() {
    return !$('#settings-modal').classList.contains('hidden') || !$('#clean-modal').classList.contains('hidden');
  }

  /* ------------------------------------------------------------
     绑定
     ------------------------------------------------------------ */
  function bind() {
    // 顶栏
    $('#btn-menu').addEventListener('click', () => {
      if (state.drawerOpen) closeDrawer();
      else openDrawer();
    });
    $('#btn-settings').addEventListener('click', () => {
      if (state.drawerOpen) closeDrawer();
      renderSettings();
      openModal('#settings-modal');
    });
    $('#btn-min').addEventListener('click', () => { win.minimize().catch(() => {}); });
    $('#btn-close').addEventListener('click', async () => {
      try { await invoke('exit_app'); } catch (_) { /* 程序马上退出 */ }
    });
    $('#topbar').addEventListener('dblclick', (e) => {
      if (e.target.closest('button')) return;
      win.toggleMaximize().catch(() => {});
    });

    // 静止态
    $('#btn-start').addEventListener('click', startRun);
    $('#link-testonly').addEventListener('click', startSpeedtest);
    $('#link-clean-idle').addEventListener('click', checkClean);

    // 加速中
    $('#btn-stop').addEventListener('click', cancelRun);

    // 成功态
    $('#btn-open-github').addEventListener('click', async () => {
      try { await invoke('open_github'); }
      catch (e) { toast('打不开浏览器：' + errText(e)); }
    });
    $('#link-again').addEventListener('click', startRun);
    $('#link-testonly-success').addEventListener('click', startSpeedtest);
    $('#link-clean-success').addEventListener('click', checkClean);

    // 仅测速结果
    $('#btn-test-apply').addEventListener('click', startRun);
    $('#link-test-again').addEventListener('click', startSpeedtest);
    $('#link-clean-test').addEventListener('click', checkClean);

    // 失败态
    $('#btn-retry').addEventListener('click', startRun);
    $('#link-diag').addEventListener('click', copyDiagnostics);
    $('#link-clean-fail').addEventListener('click', checkClean);

    // 抽屉
    $('#scrim').addEventListener('click', closeDrawer);
    $('#drawer-close').addEventListener('click', closeDrawer);
    $('#btn-clear-history').addEventListener('click', clearHistory);
    $('#history-list').addEventListener('click', (e) => {
      const btn = e.target.closest('.hist-again');
      if (!btn) return;
      closeDrawer();
      startRun();
    });

    // 设置弹窗
    $('#settings-close').addEventListener('click', () => closeModal('#settings-modal'));
    $('#settings-modal').addEventListener('mousedown', (e) => {
      if (e.target === $('#settings-modal')) closeModal('#settings-modal');
    });
    $('#theme-seg').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-choice]');
      if (!b) return;
      const choice = b.dataset.choice;
      if (choice !== state.settings.theme) saveSettings({ theme: choice });
    });
    $('#sw-sound').addEventListener('click', () => {
      const next = !state.settings.sound;
      saveSettings({ sound: next });
      if (next) playTone('ok');
    });
    $('#sw-auto-open').addEventListener('click', () => {
      saveSettings({ auto_open: !state.settings.auto_open });
    });
    $('#browser-select').addEventListener('change', (e) => {
      const id = e.target.value;
      if (!id) {
        saveSettings({ browser_id: '', browser_name: '', browser_path: '' });
        return;
      }
      const b = (state.browsers || []).find((x) => (x.id || x.path) === id);
      if (b) saveSettings({ browser_id: b.id || '', browser_name: b.name || '', browser_path: b.path || '' });
    });
    $('#btn-open-data').addEventListener('click', async () => {
      try { await invoke('open_data_dir'); }
      catch (e) { toast('打不开文件夹：' + errText(e)); }
    });
    $('#btn-open-repo').addEventListener('click', async () => {
      const url = (state.boot && state.boot.app && state.boot.app.repo_url) || 'https://github.com/sw3wssw/GHSpeed';
      try { await invoke('open_external', { url }); }
      catch (e) { toast('打不开链接：' + errText(e)); }
    });

    // 残留弹窗
    $('#clean-close').addEventListener('click', () => closeModal('#clean-modal'));
    $('#clean-modal').addEventListener('mousedown', (e) => {
      if (e.target === $('#clean-modal')) closeModal('#clean-modal');
    });

    // 键盘
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (!$('#clean-modal').classList.contains('hidden')) { closeModal('#clean-modal'); return; }
      if (!$('#settings-modal').classList.contains('hidden')) { closeModal('#settings-modal'); return; }
      if (state.drawerOpen) closeDrawer();
    });
  }

  /* ------------------------------------------------------------
     启动
     ------------------------------------------------------------ */
  async function init() {
    bind();
    await listen('gh://run', onRunEvent);
    await listen('gh://speed', (e) => onSpeedProgress(e.payload || {}));
    await listen('gh://speed-done', (e) => onSpeedDone(e.payload || {}));

    try {
      const boot = await invoke('bootstrap');
      state.boot = boot;
      state.settings = Object.assign({}, DEFAULT_SETTINGS, boot.settings || {});
      state.browsers = boot.browsers || [];
      state.proxyWarn = !!boot.proxy_warn;
      state.online = !!boot.online;
    } catch (e) {
      toast('初始化失败：' + errText(e));
    }

    applyTheme();
    renderSettings();
    await refreshHistory(true);

    if (state.online && state.boot && state.boot.last_result) {
      state.result = state.boot.last_result;
      renderSuccess(state.result);
      showView('success');
      requestAnimationFrame(() => bounce($('#btn-open-github')));
    } else {
      showIdle();
    }

    if (state.boot && state.boot.boot_note) toast(state.boot.boot_note + '，系统已打扫干净', 3800);

    try { await invoke('ui_ready'); } catch (_) { /* 忽略 */ }
    setInterval(pollProxy, 3000);
  }

  window.addEventListener('DOMContentLoaded', init);
})();