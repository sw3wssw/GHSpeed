/* GHSpeed 3.1 —— 精简液态玻璃界面逻辑（静态 DOM + 事件委托，无打包器） */
(() => {
  'use strict';
  const T = window.__TAURI__, invoke = T.core.invoke, listen = T.event.listen, win = T.window.getCurrentWindow();
  const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const icon = (id) => `<svg aria-hidden="true"><use href="#i-${id}"/></svg>`;
  const errText = (e) => (typeof e === 'string' ? e : (e && e.message) || '未知错误');
  const fmtMs = (ms) => (ms >= 1000 ? `${(ms / 1000).toFixed(2)} 秒` : `${Math.max(0, Math.round(ms))} ms`);
  const fmtSec = (ms) => `${(ms / 1000).toFixed(2)} 秒`;
  const fmtKB = (k) => (k >= 1024 ? `${(k / 1024).toFixed(2)} MB/s` : `${Math.round(k)} KB/s`);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const STEP_NAMES = ['找线路', '测速度', '挑最快的', '写进系统', '刷新缓存', '实测'];
  const GROUP_NAMES = { main: '主站', assets: '页面资源', download: '代码与下载', other: '其他', '主站': '主站', '页面资源': '页面资源', '代码与下载': '代码与下载' };

  const state = {
    boot: null, settings: { theme: 'dark', browser_id: '', browser_name: '', browser_path: '', onboarding_seen: true, sound: true, auto_open: false },
    browsers: [], online: false, view: 'home', phase: 'idle', run: null, result: null, fail: null, lastResult: null,
    proxyWarn: false, speed: { running: false, report: null, progress: null }, onboardingIdx: 0,
    history: { entries: [], loaded: false },
  };

  /* Toast */
  const toastIcons = { ok: 'check', bad: 'alert', warn: 'alert', info: 'info' };
  function toast(kind, text, ms = 3200) {
    const wrap = $('#toasts'), el = document.createElement('div');
    el.className = `toast ${kind}`; el.innerHTML = `${icon(toastIcons[kind] || 'info')}<span>${esc(text)}</span>`;
    wrap.appendChild(el);
    while (wrap.children.length > 4) wrap.firstElementChild.remove();
    setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 300); }, ms);
  }

  /* 主题 */
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  function applyTheme() {
    const t = state.settings.theme === 'system' ? (mq.matches ? 'dark' : 'light') : (state.settings.theme === 'light' ? 'light' : 'dark');
    document.documentElement.dataset.theme = t;
    try { win.setTheme && win.setTheme(t).catch(() => {}); } catch (_) {}
  }
  mq.addEventListener('change', () => { if (state.settings.theme === 'system') applyTheme(); });

  async function saveSettings(patch, rerender = false) {
    Object.assign(state.settings, patch);
    try { state.settings = await invoke('update_settings', { settings: state.settings }); }
    catch (e) { toast('bad', '设置没保存上：' + errText(e)); }
    applyTheme();
    if (rerender) renderSettings();
  }

  /* 导航 */
  function movePill() {
    const nav = $('#nav'), pill = $('#nav-pill'), active = $('.nav-btn.active', nav);
    if (!active) return;
    const nr = nav.getBoundingClientRect(), ar = active.getBoundingClientRect();
    pill.style.width = `${ar.width}px`;
    pill.style.transform = `translateX(${ar.left - nr.left - nav.clientLeft}px)`;
  }
  function switchView(view) {
    if (state.view === view) return;
    state.view = view;
    $$('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
    $$('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${view}`));
    movePill();
    if (view === 'history') renderHistory();
    else if (view === 'settings') renderSettings();
  }

  function updateChip() {
    const chip = $('#status-chip'), txt = $('#status-text');
    let cls = 'offline', label = '未加速', title = '当前没有修改系统设置';
    if (state.phase === 'running') { cls = 'busy'; label = '正在加速'; title = '正在挑线路、写 hosts'; }
    else if (state.phase === 'success') { cls = 'online'; label = '加速中'; title = '点「仅还原」或关掉窗口即可恢复'; }
    else if (state.phase === 'failed') { cls = 'bad'; label = '未连上'; title = '上一次尝试没成功，系统已还原'; }
    chip.className = `chip ${cls}`; chip.title = title; txt.textContent = label;
  }

  /* 首页 */
  function showHomeState() {
    const ph = state.phase;
    if (ph === 'running') {
      $('#home-idle').classList.add('hidden'); $('#home-run').classList.remove('hidden');
      $('#home-success').classList.add('hidden'); $('#home-fail').classList.add('hidden');
    } else if (ph === 'success' && state.result) {
      $('#home-idle').classList.add('hidden'); $('#home-run').classList.add('hidden');
      $('#home-success').classList.remove('hidden'); $('#home-fail').classList.add('hidden');
    } else if (ph === 'failed' && state.fail) {
      $('#home-idle').classList.add('hidden'); $('#home-run').classList.add('hidden');
      $('#home-success').classList.add('hidden'); $('#home-fail').classList.remove('hidden');
    } else {
      state.phase = 'idle';
      $('#home-run').classList.add('hidden'); $('#home-success').classList.add('hidden'); $('#home-fail').classList.add('hidden');
      $('#home-idle').classList.remove('hidden');
    }
  }
  function renderIdle() {
    $('#hero-title').textContent = state.lastResult ? '再来一次？' : '还没加速';
    $('#proxy-warn').classList.toggle('hidden', !state.proxyWarn);
    const strip = $('#last-strip'), r = state.lastResult;
    if (r) {
      strip.classList.remove('hidden');
      const when = (r.time || '').slice(5, 16);
      $('#last-main').textContent = `上次最佳线路：${r.github_ip || '—'} · ${r.github_latency_ms || 0} ms`;
      $('#last-sub').textContent = `${when} · 写入 ${r.written || 0} 个域名${r.download && r.download.ok ? ' · ' + fmtKB(r.download.kbps) : ''}`;
    } else strip.classList.add('hidden');
  }
  function renderHome() {
    showHomeState();
    if (state.phase === 'idle') renderIdle();
    else if (state.phase === 'running') syncRunUI();
    else if (state.phase === 'success') renderSuccess(state.result);
    else if (state.phase === 'failed') renderFail(state.fail);
    updateChip();
  }

  /* 进度环/步骤（节点静态缓存，只更新变化文本） */
  const R = { bar: null, pct: null, ring: null, rpct: null, attempt: null, title: null, sub: null, retry: null, steps: [], lastPct: -1, lastAt: '', lastTitle: '', lastSub: null, lastRetry: null };
  function cacheRun() {
    R.bar = $('#run-bar'); R.pct = $('#run-percent'); R.ring = $('#ring-fg'); R.rpct = $('#ring-pct');
    R.attempt = $('#run-attempt'); R.title = $('#run-title'); R.sub = $('#run-sub'); R.retry = $('#retry-banner');
    R.steps = $$('#steps .step').map((li) => ({ li, ico: $('.step-ico', li), ms: $('.step-ms', li), msg: $('.step-msg', li), status: '' }));
  }
  function resetRunUI() {
    R.lastPct = -1; R.lastAt = ''; R.lastTitle = ''; R.lastSub = null; R.lastRetry = null;
    $('#btn-cancel').disabled = false;
    R.retry.classList.add('hidden'); R.retry.innerHTML = '';
    R.sub.textContent = '';
    R.steps.forEach((s, i) => {
      s.status = 'pending';
      s.li.className = 'step pending';
      s.ico.textContent = String(i + 1);
      s.ms.textContent = '—';
      s.msg.textContent = '等待中';
    });
  }
  function stepIcon(status, i) {
    if (status === 'running') return '<span class="spinner"></span>';
    if (status === 'done') return icon('check');
    if (status === 'failed') return icon('x');
    return String(i + 1);
  }
  function syncRunUI() {
    if (state.phase !== 'running' || !state.run) return;
    const r = state.run, perc = clamp(Math.round(r.percent || 0), 0, 100);
    if (perc !== R.lastPct) {
      R.lastPct = perc;
      R.bar.style.width = `${perc}%`;
      R.pct.textContent = `${perc}%`;
      R.rpct.innerHTML = `${perc}<small>%</small>`;
      R.ring.style.strokeDashoffset = String(326.73 * (1 - perc / 100));
    }
    const at = `第 ${r.attempt} / ${r.max} 次尝试`;
    if (R.lastAt !== at) { R.lastAt = at; R.attempt.textContent = at; }
    const runningIdx = r.steps.findIndex((s) => s.status === 'running');
    const title = runningIdx >= 0 ? `正在${STEP_NAMES[runningIdx]}…` : (r.retry ? `再试一次…（第 ${r.attempt}/${r.max} 次）` : (r.attempt > 1 ? '再试一次…' : '正在准备…'));
    if (R.lastTitle !== title) { R.lastTitle = title; R.title.textContent = title; }
    let sub = r.subLabel || '';
    if (!sub && runningIdx >= 0) sub = r.steps[runningIdx].msg || '';
    if (!sub && r.retry) sub = r.retry.reason || '';
    if (R.lastSub !== sub) { R.lastSub = sub; R.sub.textContent = sub; }
    if (r.retry) {
      R.retry.classList.remove('hidden');
      const key = `${r.retry.attempt}|${r.retry.reason}|${r.retry.wait_ms}|${r.retry.max_attempts}`;
      if (R.lastRetry !== key) {
        R.lastRetry = key;
        R.retry.innerHTML = `${icon('refresh')}<span>第 ${Math.max(1, r.retry.attempt - 1)} 次没成功：${esc(r.retry.reason)}。${((r.retry.wait_ms || 0) / 1000).toFixed(1)} 秒后自动重试（第 ${r.retry.attempt}/${r.retry.max_attempts} 次）</span>`;
      }
    } else if (!R.retry.classList.contains('hidden')) { R.retry.classList.add('hidden'); R.retry.innerHTML = ''; R.lastRetry = null; }
    R.steps.forEach((s, i) => {
      const st = r.steps[i];
      if (!st) return;
      if (s.status !== st.status) {
        s.status = st.status;
        s.li.className = `step ${st.status}`;
        s.ico.innerHTML = stepIcon(st.status, i);
        s.ms.textContent = st.status === 'pending' ? '—' : (st.status === 'running' ? '进行中' : fmtMs(st.ms || 0));
      }
      const msg = st.msg || '';
      if (s.msg.textContent !== msg) s.msg.textContent = msg;
    });
  }

  /* 成功页 */
  function renderSuccess(res) {
    const dl = res.download || { ok: false, kbps: 0, bytes: 0, elapsed_ms: 0, err: '' };
    const vlist = res.verify || [], doms = res.domains || [], steps = res.steps || [];
    const vOk = vlist.filter((v) => v.ok).length, lat = res.github_latency_ms || 0;
    const latWord = lat < 100 ? '飞快' : lat < 250 ? '不错' : lat < 500 ? '能用' : '有点慢';
    const sub = [res.retries > 0 ? `自动重试 ${res.retries} 次后成功` : '一次通过'];
    if (res.time) sub.push(res.time);
    if (res.auto_opened) sub.push(`已用 ${res.auto_browser} 打开 GitHub`);
    $('#res-title').innerHTML = `已连上，用时 <b>${(res.total_ms / 1000).toFixed(2)}</b> 秒`;
    $('#res-sub').textContent = sub.join(' · ');
    $('#res-ip').textContent = res.github_ip || '—'; $('#res-ip').title = res.github_ip || '';
    $('#res-lat').innerHTML = `${lat}<small>ms</small>`;
    $('#res-lat-bar').style.width = `${clamp(Math.round(100 - lat / 8), 12, 100)}%`;
    $('#res-lat-sub').textContent = `${latWord}${res.retries > 0 ? ` · 第 ${res.attempts} 次成功` : ''}`;
    $('#res-dl').innerHTML = dl.ok ? (dl.kbps >= 1024 ? `${(dl.kbps / 1024).toFixed(2)}<small>MB/s</small>` : `${Math.round(dl.kbps)}<small>KB/s</small>`) : '—';
    $('#res-dl-sub').textContent = dl.ok ? `实测 ${(dl.bytes / 1048576).toFixed(2)} MB / ${(dl.elapsed_ms / 1000).toFixed(1)} 秒` : `没测成：${dl.err || '未知原因'}`;
    $('#res-written').innerHTML = `${res.written ?? 0}<small>个</small>`;
    $('#res-written-sub').textContent = `可用 ${res.alive ?? 0} / 候选 ${res.probed ?? 0}`;
    $('#verify-count').textContent = `${vOk} / ${vlist.length} 通过`;
    $('#verify-list').innerHTML = vlist.map((v) => `<div class="v-row">
      <span class="v-ico ${v.ok ? 'ok' : 'bad'}">${icon(v.ok ? 'check' : 'x')}</span>
      <span class="v-name">${esc(v.name)}</span>
      <span class="v-note" title="${esc(v.note || '')}">${esc(v.note || (v.ok ? '正常' : '没通'))}</span>
      <span class="v-ms">${v.latency_ms ? fmtMs(v.latency_ms) : ''}</span></div>`).join('');
    const push = res.push || { ok: false, code: 0 };
    $('#res-tags').innerHTML = `<span class="tag ${dl.ok ? 'ok' : 'bad'}">下载 <b>${dl.ok ? fmtKB(dl.kbps) : '没测成'}</b></span>
      <span class="tag ${push.ok ? 'ok' : ''}">上传通道 <b>${push.ok ? '已打通' : '未测通'}${push.code ? ` · ${push.code}` : ''}</b></span>
      ${res.conflicts > 0 ? `<span class="tag">处理旧记录 <b>${res.conflicts} 条</b></span>` : ''}`;
    const groups = {};
    doms.forEach((d) => { (groups[d.group || 'other'] = groups[d.group || 'other'] || []).push(d); });
    $('#dom-count').textContent = `${doms.length} 个`;
    $('#dom-list').innerHTML = Object.keys(groups).map((g) => `<div class="dom-group">${esc(GROUP_NAMES[g] || g || '其他')} · ${groups[g].length} 个</div>` + groups[g].map((d) => `<div class="dom-row">
      <span class="dom-host">${esc(d.host)}${d.host === 'github.com' && d.git_ok ? '<span class="mini">git</span>' : ''}</span>
      <span class="dom-ip" title="${esc(d.ip)}">${esc(d.ip)}</span><span class="dom-ms">${d.latency_ms} ms</span></div>`).join('')).join('');
    $('#timing-total').textContent = `总耗时 ${(res.total_ms / 1000).toFixed(2)} 秒 · ${res.attempts > 1 ? `自动重试 ${res.retries} 次后成功` : '一次通过'}`;
    $('#timing-row').innerHTML = steps.map((s) => `<div class="timing ${s.ok ? '' : 'bad'}" title="${esc(s.msg || '')}"><b>${esc(s.name)}</b><span>${s.ms ? fmtMs(s.ms) : '—'}</span></div>`).join('');
    const src = res.sources || { builtin: 0, dns: 0, dns_domains: 0, online_ok: 0, online: [] };
    $('#source-line').innerHTML = `测了 <b>${res.probed}</b> 条候选线路，<b>${res.alive}</b> 条能用 · 写入 <b>${res.written}</b> 个域名${res.conflicts > 0 ? `（顺手处理 ${res.conflicts} 条旧记录）` : ''} · 来源：内置 <b>${src.builtin}</b> 条 + DNS <b>${src.dns}</b> 条（${src.dns_domains} 个域名）+ 在线源 <b>${src.online_ok}/${(src.online || []).length}</b> 个可用`;
  }

  /* 失败页 */
  function renderFail(f) {
    const steps = f.steps || [], details = f.details || [];
    $('#fail-title').textContent = f.reason || '这次没连上';
    $('#fail-sub').textContent = `自动重试了 ${Math.max(0, (f.attempts || 1) - 1)} 次（一共 ${f.attempts || 1} 次），耗时 ${((f.total_ms || 0) / 1000).toFixed(2)} 秒 · 已经自动还原，系统里没留东西`;
    $('#fail-meta').textContent = `候选 ${f.probed || 0} 条 · 能用 ${f.alive || 0} 条`;
    $('#fail-steps').innerHTML = steps.map((s, i) => `<div class="v-row">
      <span class="v-ico ${s.ok ? 'ok' : (s.msg ? 'bad' : '')}">${s.ok ? icon('check') : (s.msg ? icon('x') : String(i + 1))}</span>
      <span class="v-name">${esc(s.name)}</span><span class="v-note">${esc(s.msg || '没走到这一步')}</span>
      <span class="v-ms">${s.ms ? fmtMs(s.ms) : ''}</span></div>`).join('');
    const box = $('#fail-details');
    if (details.length) { box.classList.remove('hidden'); box.textContent = details.map((d) => `· ${d}`).join('\n'); }
    else box.classList.add('hidden');
  }

  
  /* 加速流程与事件 */
  async function startRun() {
    if (state.phase === 'running') return;
    state.phase = 'running'; state.fail = null; state.proxyWarn = false;
    state.run = { attempt: 1, max: 3, percent: 0, steps: STEP_NAMES.map((name) => ({ name, status: 'pending', msg: '等待中', ms: 0 })), retry: null, subLabel: '' };
    if (state.view !== 'home') switchView('home');
    resetRunUI(); renderHome();
    try { await invoke('start_acceleration'); }
    catch (e) { state.phase = 'idle'; state.run = null; renderHome(); toast('bad', '启动失败：' + errText(e)); }
  }
  function onRunEvent(ev) {
    const p = ev.payload || {};
    switch (p.type) {
      case 'started':
        state.phase = 'running';
        state.run = { attempt: p.attempt || 1, max: p.max_attempts || 3, percent: p.percent || 0,
          steps: (p.steps || STEP_NAMES.map((name) => ({ name }))).map((s) => ({ name: s.name, status: 'pending', msg: '等待中', ms: 0 })), retry: null, subLabel: '' };
        if (state.view !== 'home') switchView('home');
        resetRunUI(); renderHome();
        break;
      case 'step': {
        if (!state.run) break;
        const s = state.run.steps[p.index];
        if (s) { s.status = p.status; s.msg = p.msg || ''; s.ms = p.ms || 0; if (p.status !== 'running') state.run.subLabel = ''; }
        syncRunUI();
        break;
      }
      case 'progress': {
        if (!state.run) break;
        const d = p.data || {};
        if (typeof d.percent === 'number') state.run.percent = d.percent;
        if (d.attempt) state.run.attempt = d.attempt;
        if (d.label) state.run.subLabel = d.label;
        if (typeof d.total === 'number' && d.total > 0 && d.phase === 'probe') state.run.subLabel = `已测 ${d.done} / ${d.total} 条 · 可用 ${d.alive} 条${d.latency_ms ? ` · 最快 ${d.latency_ms} ms` : ''}`;
        syncRunUI();
        break;
      }
      case 'retry':
        if (!state.run) break;
        state.run.retry = p; state.run.attempt = p.attempt || state.run.attempt; state.run.subLabel = '';
        syncRunUI();
        break;
      case 'done': {
        const res = p.result; if (!res) break;
        state.phase = 'success'; state.result = res; state.lastResult = res; state.online = true; state.run = null;
        state.history.loaded = false;
        renderHome(); playChime();
        toast('ok', `加速成功，用时 ${fmtSec(res.total_ms)}${res.auto_opened ? `，已用 ${res.auto_browser} 打开 GitHub` : ''}`, 4200);
        break;
      }
      case 'failed':
        state.phase = 'failed'; state.fail = p.report || {}; state.online = false; state.run = null; state.history.loaded = false;
        renderHome(); toast('bad', '这次没成功，已经自动还原。看看下面的三步排查', 4200);
        break;
      case 'cancelled':
        state.phase = 'idle'; state.run = null; state.online = false; renderHome(); toast('warn', '已停止，hosts 已还原');
        break;
    }
  }

  /* 提示音 */
  let audioCtx = null;
  function playChime() {
    if (!state.settings.sound) return;
    try {
      const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
      audioCtx = audioCtx || new AC(); if (audioCtx.state === 'suspended') audioCtx.resume();
      const now = audioCtx.currentTime;
      [[880, 0], [1318.5, 0.11]].forEach(([freq, t]) => {
        const o = audioCtx.createOscillator(), g = audioCtx.createGain();
        o.type = 'sine'; o.frequency.value = freq;
        g.gain.setValueAtTime(0.0001, now + t); g.gain.linearRampToValueAtTime(0.16, now + t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, now + t + 0.5);
        o.connect(g).connect(audioCtx.destination); o.start(now + t); o.stop(now + t + 0.55);
      });
    } catch (_) {}
  }

  /* 历史 */
  async function renderHistory(force = false) {
    if (!state.history.loaded || force) {
      try { const h = await invoke('get_history'); state.history.entries = (h && h.entries) || []; state.history.loaded = true; }
      catch (e) { state.history.entries = []; state.history.loaded = true; toast('bad', '读不到历史记录：' + errText(e)); }
    }
    const entries = state.history.entries, list = $('#history-list');
    $('#history-count').textContent = `${entries.length} 条`;
    $('#btn-clear').disabled = entries.length === 0;
    if (!entries.length) {
      list.innerHTML = `<div class="empty-box"><div class="e-ico">${icon('clock')}</div><b>还没有记录</b><span>加速一次之后，这里会记下每一次的成败、线路和速度</span></div>`;
      return;
    }
    list.innerHTML = entries.map((e) => {
      const title = e.ok ? `成功 · 主站 ${esc(e.ip)}` : `失败 · ${esc(e.note || '原因不明')}`;
      const meta = e.ok
        ? `${esc(e.time)} · 写入 ${e.domains} 个域名 · 共 ${fmtSec(e.total_ms)}${e.attempts > 1 ? ` · 第 ${e.attempts} 次成功` : ''}`
        : `${esc(e.time)} · 一共试了 ${e.attempts} 次 · 耗时 ${fmtSec(e.total_ms)} · 已自动还原`;
      const tags = e.ok ? `<span class="hist-tag ok">${e.latency_ms} ms</span>${e.speed_kbps > 0 ? `<span class="hist-tag">${fmtKB(e.speed_kbps)}</span>` : ''}` : `<span class="hist-tag bad">${e.attempts} 次尝试</span>`;
      return `<div class="glass hist-row"><span class="hist-dot ${e.ok ? 'ok' : 'bad'}"></span><div class="hist-main"><b>${title}</b><span>${meta}</span></div><div class="hist-tags">${tags}</div></div>`;
    }).join('');
  }
  function askClearHistory() {
    openModal({
      title: '清空全部加速记录？',
      body: `<p class="confirm-text">只删历史列表，不动设置，也不碰系统里的任何文件。</p><p class="confirm-sub">清掉就找不回来了。</p>`,
      buttons: [
        { label: '再想想', cls: 'ghost', onClick: (close) => close() },
        { label: '清空', cls: 'danger-ghost', onClick: async (close) => {
          try { await invoke('clear_history'); state.history.loaded = false; close(); await renderHistory(true); toast('ok', '记录已清空'); }
          catch (e) { toast('bad', '清空失败：' + errText(e)); }
        } },
      ],
    });
  }

  /* 设置 */
  const THEME_OPT = 'button.theme-opt';
  function browserKey() {
    const s = state.settings;
    if (!s.auto_open) return '__off__';
    if (!s.browser_path) return '__sys__';
    const found = state.browsers.find((b) => b.id === s.browser_id || (s.browser_path && b.path === s.browser_path));
    return found ? found.id : '__cur__';
  }
  function browserRows() {
    const s = state.settings, key = browserKey(), rows = [];
    rows.push({ key: '__off__', ico: 'globe', name: '不自动打开', path: '加速成功后只弹提示，GitHub 我自己点开' });
    rows.push({ key: '__sys__', ico: 'browser', name: '系统默认浏览器', path: '用 Windows 默认程序打开 GitHub' });
    state.browsers.forEach((b) => rows.push({ key: b.id, ico: 'browser', name: b.name, path: b.path }));
    if (key === '__cur__') rows.push({ key: '__cur__', ico: 'browser', name: s.browser_name || '当前选择的浏览器', path: s.browser_path });
    return rows.map((r) => `<label class="browser-opt ${r.key === key ? 'active' : ''}">
      <input type="radio" name="gh-browser" value="${esc(r.key)}" ${r.key === key ? 'checked' : ''}>
      <span class="radio"></span><span class="b-ico">${icon(r.ico)}</span>
      <span class="b-main"><span class="b-name">${esc(r.name)}</span><span class="b-path" title="${esc(r.path)}">${esc(r.path)}</span></span></label>`).join('');
  }
  function renderSettings() {
    $$('#theme-opts .theme-opt').forEach((b) => b.classList.toggle('active', b.dataset.theme === state.settings.theme));
    $('#browser-list').innerHTML = browserRows();
    $('#sound').checked = !!state.settings.sound;
    if (state.boot) $('#data-dir').textContent = state.boot.data_dir || '—';
    renderSpeedArea();
  }
  function onBrowserChange(e) {
    const input = e.target.closest('input[name="gh-browser"]'); if (!input) return;
    const val = input.value, s = state.settings;
    if (val === '__off__') saveSettings({ auto_open: false, browser_id: '', browser_name: '', browser_path: '' }, true);
    else if (val === '__sys__') saveSettings({ auto_open: true, browser_id: '', browser_name: '', browser_path: '' }, true);
    else if (val === '__cur__') { /* 保持现状 */ }
    else {
      const b = state.browsers.find((x) => x.id === val);
      if (b) saveSettings({ auto_open: true, browser_id: b.id, browser_name: b.name, browser_path: b.path }, true);
    }
  }

  /* 仅测速 */
  async function startSpeedtest() {
    if (state.speed.running) return;
    if (state.phase === 'running') { toast('warn', '正在加速中，等它跑完再测'); return; }
    state.speed = { running: true, report: null, progress: { done: 0, total: 0, alive: 0 } };
    renderSpeedArea();
    try { await invoke('speedtest'); }
    catch (e) { state.speed.running = false; renderSpeedArea(); toast('bad', errText(e)); }
  }
  function speedProgressText(p) {
    if (!p.total) return '正在收集线路…';
    return `已测 ${p.done} / ${p.total} 条 · 能用 ${p.alive} 条${p.best_ms ? ` · 最快 ${p.best_ms} ms` : ''}`;
  }
  function renderSpeedArea() {
    const area = $('#speed-area'), sp = state.speed;
    if (sp.running) {
      const p = sp.progress || { done: 0, total: 0, alive: 0 };
      const pct = p.total > 0 ? clamp(Math.round((p.done / p.total) * 100), 2, 100) : 4;
      area.innerHTML = `<div class="speed-progress"><div class="bar"><i id="speed-bar" style="width:${pct}%"></i></div><span id="speed-progress-text">${esc(speedProgressText(p))}</span></div><p class="empty-hint">只做测速，不会写 hosts，也不会有任何残留。</p>`;
      return;
    }
    const rep = sp.report;
    if (!rep) {
      area.innerHTML = `<p class="empty-hint">点「仅测速」只看看现在哪些线路活着，不修改任何系统设置；想真正加速请回首页点「开始加速」。</p>`;
      return;
    }
    const rows = rep.rows || [];
    if (!rows.length) {
      area.innerHTML = `<p class="empty-hint">${rep.error ? esc(rep.error) : '一条能用的线路都没测出来'}——多半是当前网络不通，或者有代理/加速器在干扰。测了 ${rep.probed || 0} 条候选，用时 ${((rep.elapsed_ms || 0) / 1000).toFixed(1)} 秒。</p>`;
      return;
    }
    const fastest = Math.max(1, rows[0].latency_ms || 1);
    area.innerHTML = `<p class="empty-hint">${esc(rep.finished_at || '')} · 测了 ${rep.probed} 条候选，${rep.alive} 条能用，用时 ${((rep.elapsed_ms || 0) / 1000).toFixed(1)} 秒 · 下面是最快的 ${Math.min(rows.length, 10)} 条</p>
      <div class="speed-rows">${rows.slice(0, 10).map((r, i) => {
        const w = clamp(Math.round((fastest / Math.max(1, r.latency_ms)) * 100), 8, 100);
        const host = String(r.host || '').replace(/^www\./, '');
        return `<div class="speed-row ${i === 0 ? 'top' : ''}"><span class="speed-rank">${i + 1}</span>
          <span class="speed-host" title="${esc(r.host)}">${esc(host)}${r.main ? '<span class="mini">主站</span>' : ''}</span>
          <span class="speed-ip">${esc(r.ip)}</span><span class="speed-ms">${r.latency_ms} ms</span>
          <span class="speed-bar"><i style="width:${w}%"></i></span>
          <span class="speed-tags">${r.git_ok ? '<span class="mini">git</span>' : ''}${r.push_ok ? '<span class="mini">上传</span>' : ''}</span></div>`;
      }).join('')}</div>`;
  }
  function onSpeedProgress(p) {
    if (!state.speed.running) return;
    state.speed.progress = p;
    const bar = $('#speed-bar'), txt = $('#speed-progress-text');
    if (bar && p.total > 0) bar.style.width = `${clamp(Math.round((p.done / p.total) * 100), 2, 100)}%`;
    if (txt) txt.textContent = speedProgressText(p);
  }
  function onSpeedDone(rep) {
    state.speed.running = false; state.speed.report = rep; renderSpeedArea();
    if (rep.error) toast('warn', `测速结束：${rep.error}`);
    else if (rep.alive > 0) toast('ok', `测速完成：${rep.alive} 条线路能用，最快 ${rep.rows && rep.rows[0] ? rep.rows[0].latency_ms + ' ms' : '—'}`);
    else toast('warn', '一条能用的线路都没测出来');
  }

  /* 关于 */
  function renderAbout() {
    if (!state.boot) return;
    const app = state.boot.app;
    $('#about-version').textContent = app.version;
    $('#about-author').textContent = app.author;
    $('#about-license').textContent = app.license || 'MIT + Commons Clause';
    $('#brand-ver').textContent = String(app.version || '3.1').replace(/^v/, '');
  }

  /* 残留自检 */
  async function checkClean() {
    let r;
    try { r = await invoke('check_clean'); } catch (e) { toast('bad', '自检失败：' + errText(e)); return; }
    const items = r.items || [];
    let cls = r.all_ok ? 'ok' : 'bad', ico = r.all_ok ? 'shield' : 'alert';
    let title = r.all_ok ? '系统很干净，没有任何残留' : '发现还没清理干净的地方';
    let sub = `检查时间 ${r.checked_at} · 共 ${items.length} 项`;
    if (!r.all_ok && (r.online || r.running)) {
      cls = 'ok'; ico = 'shield';
      title = r.running ? '正在加速中，hosts 里的临时记录是正常的' : '加速生效中，hosts 里的临时线路是正常的';
      sub = '用完点「仅还原」或直接关掉程序，它自己会清干净';
    } else if (!r.all_ok) sub = `检查时间 ${r.checked_at} · 共 ${items.length} 项 · 关掉程序重开一次会自动修复`;
    openModal({
      title: '残留自检',
      body: `<div class="clean-hero ${cls}">${icon(ico)}<div><b>${title}</b><span>${sub}</span></div></div><div class="clean-list">${items.map((it) => `<div class="clean-item"><span class="v-ico ${it.ok ? 'ok' : 'bad'}">${icon(it.ok ? 'check' : 'x')}</span><div class="ci-main"><div class="ci-label">${esc(it.label)}</div><div class="ci-detail">${esc(it.detail || '')}</div></div></div>`).join('')}</div>`,
      buttons: [{ label: '知道了', cls: 'primary', onClick: (close) => close() }],
    });
  }

  /* 通用弹窗 */
  function openModal({ title, body, buttons = [] }) {
    $('#modal-title').textContent = title;
    $('#modal-body').innerHTML = body;
    const foot = $('#modal-foot'); foot.innerHTML = '';
    const close = () => closeModal();
    buttons.forEach((b) => {
      const btn = document.createElement('button');
      btn.className = `btn ${b.cls || 'ghost'}`; btn.textContent = b.label;
      btn.addEventListener('click', () => b.onClick && b.onClick(close));
      foot.appendChild(btn);
    });
    $('#modal').classList.remove('hidden');
  }
  function closeModal() { $('#modal').classList.add('hidden'); }
  function askRestore() {
    openModal({
      title: '还原 hosts，断开加速？',
      body: `<p class="confirm-text">会立刻把系统 hosts 恢复原样并刷新 DNS 缓存，程序不退出。</p><p class="confirm-sub">之后随时可以再点「开始加速」。</p>`,
      buttons: [
        { label: '先不还原', cls: 'ghost', onClick: (close) => close() },
        { label: '还原', cls: 'primary', onClick: async (close) => {
          try {
            await invoke('restore_now');
            state.phase = 'idle'; state.online = false; state.result = null; close(); renderHome();
            toast('ok', 'hosts 已还原，DNS 缓存已刷新');
          } catch (e) { toast('bad', '还原失败：' + errText(e)); }
        } },
      ],
    });
  }

  /* 新手引导 */
  const SLIDES = [
    { icon: 'bolt', title: '你好，我是 GHSpeed', html: `<p>我只干一件事：<b>让 GitHub 在国内快起来</b>。打不开、转圈圈、图片裂了、<code>git clone</code> 卡住——很多时候不是网断了，是线路没选对。</p>
      <div class="ob-points"><div class="ob-point"><span class="v-ico ok">${icon('check')}</span><span>一键测速：几十条线路里，挑最快的那条给 GitHub 用</span></div>
      <div class="ob-point"><span class="v-ico ok">${icon('check')}</span><span>32 个域名一起安排：网页、头像、脚本、下载都走快线</span></div>
      <div class="ob-point"><span class="v-ico ok">${icon('check')}</span><span>不用懂技术：点一下「开始加速」，剩下的交给我</span></div></div>` },
    { icon: 'shield', title: '安全吗？会不会改坏系统？', html: `<p>放心，我只临时改一个系统文件：<b>hosts</b>（可以理解成“网站地址簿”），而且只动 GitHub 相关的几十行。</p>
      <div class="ob-points"><div class="ob-point"><span class="v-ico ok">${icon('check')}</span><span>不装驱动、不改注册表、不留后台服务、不碰你的个人文件</span></div>
      <div class="ob-point"><span class="v-ico ok">${icon('check')}</span><span>关闭窗口、点停止、哪怕直接关机——下次打开都会先自动打扫干净</span></div>
      <div class="ob-point"><span class="v-ico ok">${icon('check')}</span><span>随时可以点「检查残留」自检，6 项一目了然</span></div></div>` },
    { icon: 'spark', title: '三步就会用', html: `<p>别被上面的字吓到，用起来就三步：</p>
      <div class="ob-points"><div class="ob-point"><span class="v-ico ok">${icon('check')}</span><span><b>先把校园网登录好</b>；双击程序会弹管理员确认（改 hosts 必须要），点「是」</span></div>
      <div class="ob-point"><span class="v-ico ok">${icon('check')}</span><span><b>点「开始加速」</b>，等几秒：自动测速、挑线、写入、实测，成功后点「打开 GitHub」就能用</span></div>
      <div class="ob-point"><span class="v-ico ok">${icon('check')}</span><span><b>不想用了直接关窗口</b>，系统自动还原，干干净净；想成功后自动开浏览器，在设置里选</span></div></div>` },
  ];
  function openOnboarding(idx) {
    state.onboardingIdx = idx;
    const s = SLIDES[idx];
    $('#ob-slides').innerHTML = `<div class="ob-slide"><div class="ob-art">${icon(s.icon)}</div><h2>${s.title}</h2>${s.html}</div>`;
    $('#ob-bar').style.width = `${((idx + 1) / SLIDES.length) * 100}%`;
    $('#ob-dots').innerHTML = SLIDES.map((_, i) => `<span class="ob-dot ${i === idx ? 'active' : ''}"></span>`).join('');
    $('#ob-next').textContent = idx === SLIDES.length - 1 ? '开始使用' : '下一步';
    $('#ob-skip').style.visibility = idx === SLIDES.length - 1 ? 'hidden' : 'visible';
    $('#onboarding').classList.remove('hidden');
  }
  async function finishOnboarding() {
    $('#onboarding').classList.add('hidden');
    if (!state.settings.onboarding_seen) await saveSettings({ onboarding_seen: true });
  }

  async function doExit() { try { await invoke('exit_app'); } catch (_) {} }
  async function copyText(text) {
    try { if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(text); toast('ok', '诊断信息已复制，发给作者就能帮你看看'); return; } } catch (_) {}
    try {
      const ta = document.createElement('textarea'); ta.value = text; ta.style.cssText = 'position:fixed;opacity:0'; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove();
      toast('ok', '诊断信息已复制，发给作者就能帮你看看');
    } catch (_) { toast('bad', '复制没成功，截图发给作者也行'); }
  }

  /* 一次性静态事件绑定 */
  function bindStatic() {
    $$('.nav-btn').forEach((b) => b.addEventListener('click', () => switchView(b.dataset.view)));
    window.addEventListener('resize', movePill);
    $('#btn-start').addEventListener('click', startRun);
    $('#btn-again').addEventListener('click', startRun);
    $('#btn-retry').addEventListener('click', startRun);
    $('#btn-cancel').addEventListener('click', async (e) => { e.currentTarget.disabled = true; try { await invoke('cancel_run'); } catch (_) {} });
    $('#btn-clean').addEventListener('click', checkClean);
    $('#btn-open').addEventListener('click', async () => { try { await invoke('open_github'); } catch (e) { toast('bad', '打不开浏览器：' + errText(e)); } });
    $('#btn-restore').addEventListener('click', askRestore);
    $('#btn-reproxy').addEventListener('click', async () => {
      try { const on = await invoke('recheck_proxy'); state.proxyWarn = !!on; $('#proxy-warn').classList.toggle('hidden', !state.proxyWarn); toast(on ? 'warn' : 'ok', on ? '代理还开着，建议关掉' : '系统代理已关闭，没问题了'); }
      catch (e) { toast('bad', '检测失败：' + errText(e)); }
    });
    $('#btn-diag').addEventListener('click', () => {
      const f = state.fail || {};
      const lines = [`GHSpeed ${state.boot ? state.boot.app.version : ''} 诊断信息`, `时间：${f.time || ''}`, `结果：${f.reason || ''}`, `尝试次数：${f.attempts || 0}，总耗时：${f.total_ms || 0} ms`, `候选线路：${f.probed || 0}，可用：${f.alive || 0}`, '步骤：',
        ...(f.steps || []).map((s) => `  - ${s.name}：${s.ok ? '完成' : (s.msg || '未执行')}${s.ms ? `（${s.ms} ms）` : ''}`), ...(f.details || []).map((d) => `说明：${d}`)];
      copyText(lines.join('\n'));
    });
    $('#btn-clear').addEventListener('click', askClearHistory);
    $('#btn-repo').addEventListener('click', async () => { try { await invoke('open_external', { url: state.boot.app.repo_url }); } catch (e) { toast('bad', '打不开链接：' + errText(e)); } });
    $('#btn-onboard').addEventListener('click', () => openOnboarding(0));
    $('#btn-open-data').addEventListener('click', async () => { try { await invoke('open_data_dir'); } catch (e) { toast('bad', '打不开文件夹：' + errText(e)); } });
    $('#theme-opts').addEventListener('click', (e) => {
      const btn = e.target.closest(THEME_OPT); if (!btn) return;
      $$('#theme-opts .theme-opt').forEach((b) => b.classList.toggle('active', b === btn));
      saveSettings({ theme: btn.dataset.theme });
    });
    $('#browser-list').addEventListener('change', onBrowserChange);
    $('#btn-rescan').addEventListener('click', async () => {
      try { state.browsers = await invoke('list_browsers'); renderSettings(); toast('ok', state.browsers.length ? `找到 ${state.browsers.length} 个浏览器` : '一个浏览器都没扫到'); }
      catch (e) { toast('bad', '扫描失败：' + errText(e)); }
    });
    $('#sound').addEventListener('change', (e) => { saveSettings({ sound: e.target.checked }); if (e.target.checked) toast('ok', '提示音已打开，成功后叮咚一下'); });
    $('#btn-speedtest').addEventListener('click', startSpeedtest);
    $('#modal-close').addEventListener('click', closeModal);
    $('#modal').addEventListener('mousedown', (e) => { if (e.target === $('#modal')) closeModal(); });
    $('#ob-next').addEventListener('click', () => { if (state.onboardingIdx >= SLIDES.length - 1) finishOnboarding(); else openOnboarding(state.onboardingIdx + 1); });
    $('#ob-skip').addEventListener('click', finishOnboarding);
    $('#btn-min').addEventListener('click', () => { win.minimize().catch(() => {}); });
    $('#btn-max').addEventListener('click', () => { win.toggleMaximize().catch(() => {}); });
    $('#btn-close').addEventListener('click', doExit);
    $('#titlebar').addEventListener('dblclick', (e) => {
      if (e.target.closest('.win-controls') || e.target.closest('#nav') || e.target.closest('#status-chip') || e.target.closest('#btn-clean')) return;
      win.toggleMaximize().catch(() => {});
    });
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (!$('#modal').classList.contains('hidden')) { closeModal(); return; }
      if (!$('#onboarding').classList.contains('hidden')) finishOnboarding();
    });
  }

  async function init() {
    cacheRun(); bindStatic();
    await listen('gh://run', onRunEvent);
    await listen('gh://speed', (e) => onSpeedProgress(e.payload || {}));
    await listen('gh://speed-done', (e) => onSpeedDone(e.payload || {}));
    try {
      const boot = await invoke('bootstrap');
      state.boot = boot; state.settings = boot.settings; state.browsers = boot.browsers || [];
      state.lastResult = boot.last_result || null; state.online = !!boot.online; state.proxyWarn = !!boot.proxy_warn;
      if (boot.online && boot.last_result) { state.phase = 'success'; state.result = boot.last_result; }
    } catch (e) { toast('bad', '初始化失败：' + errText(e)); }
    applyTheme(); renderHome(); renderAbout();
    requestAnimationFrame(movePill); setTimeout(movePill, 200);
    if (state.boot && state.boot.boot_note) toast('warn', state.boot.boot_note + '，系统已打扫干净', 4200);
    if (state.boot && state.boot.settings && !state.boot.settings.onboarding_seen) openOnboarding(0);
    try { await invoke('ui_ready'); } catch (_) {}
    try { performance.mark('gh-ready'); } catch (_) {}
  }
  window.addEventListener('DOMContentLoaded', init);
})();