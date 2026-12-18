/* ============================================================
   GHSpeed 3.0.0 —— 前端逻辑（原生 JS，无打包器，走 window.__TAURI__）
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
  const icon = (id, cls = '') => `<svg class="${cls}" aria-hidden="true"><use href="#i-${id}"/></svg>`;
  const errText = (e) => (typeof e === 'string' ? e : (e && e.message) || JSON.stringify(e) || '未知错误');
  const fmtMs = (ms) => (ms >= 1000 ? `${(ms / 1000).toFixed(2)} 秒` : `${Math.max(0, Math.round(ms))} ms`);
  const fmtSec = (ms) => `${(ms / 1000).toFixed(2)} 秒`;
  const fmtKB = (kbps) => (kbps >= 1024 ? `${(kbps / 1024).toFixed(2)} MB/s` : `${Math.round(kbps)} KB/s`);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  const STEP_DEFAULT = [
    { id: 'find', name: '找线路' },
    { id: 'probe', name: '测速度' },
    { id: 'pick', name: '挑最快的' },
    { id: 'write', name: '写进系统' },
    { id: 'flush', name: '刷新缓存' },
    { id: 'verify', name: '实测' },
  ];

  const state = {
    boot: null,
    settings: { theme: 'dark', browser_id: '', browser_name: '', browser_path: '', onboarding_seen: false, sound: false },
    browsers: [],
    online: false,
    view: 'home',
    phase: 'idle', // idle | running | success | failed
    run: null,
    result: null,
    fail: null,
    lastResult: null,
    lastFail: null,
    proxyWarn: false,
    speed: { running: false, report: null, progress: null },
    onboardingIdx: 0,
    history: { entries: [], loaded: false },
  };

  /* ------------------------------------------------------------
     Toast
     ------------------------------------------------------------ */
  const toastIcons = { ok: 'check', bad: 'alert', warn: 'alert', info: 'info' };
  function toast(kind, text, ms = 3200) {
    const wrap = $('#toasts');
    const el = document.createElement('div');
    el.className = `toast ${kind}`;
    el.innerHTML = `${icon(toastIcons[kind] || 'info')}<span>${esc(text)}</span>`;
    wrap.appendChild(el);
    while (wrap.children.length > 4) wrap.firstElementChild.remove();
    setTimeout(() => {
      el.classList.add('out');
      setTimeout(() => el.remove(), 320);
    }, ms);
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
  async function saveSettings(patch, opts = {}) {
    Object.assign(state.settings, patch);
    try {
      const saved = await invoke('update_settings', { settings: state.settings });
      state.settings = saved;
    } catch (e) {
      toast('bad', '设置没保存上：' + errText(e));
    }
    applyTheme();
    if (opts.rerender) renderSettings();
  }

  /* ------------------------------------------------------------
     导航 & 胶囊
     ------------------------------------------------------------ */
  function movePill() {
    const nav = $('#nav');
    const pill = $('#nav-pill');
    const active = $('.nav-btn.active', nav);
    if (!active) return;
    const nr = nav.getBoundingClientRect();
    const ar = active.getBoundingClientRect();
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
    if (view === 'settings') renderSettings();
    if (view === 'about') renderAbout();
    if (view === 'home') renderHome();
  }

  /* ------------------------------------------------------------
     状态标签
     ------------------------------------------------------------ */
  function updateStatusChip() {
    const chip = $('#status-chip');
    const txt = $('#status-text');
    if (!chip) return;
    let cls = 'offline', label = '未加速', title = '当前没有修改系统设置';
    if (state.phase === 'running') { cls = 'busy'; label = '正在加速'; title = '正在挑线路、写 hosts'; }
    else if (state.phase === 'success') { cls = 'online'; label = '加速中'; title = '点一下可以还原 hosts'; }
    else if (state.phase === 'failed') { cls = 'bad'; label = '未连上'; title = '上一次尝试没成功，系统已还原'; }
    chip.className = `chip ${cls}`;
    chip.title = title;
    txt.textContent = label;
  }

  /* ------------------------------------------------------------
     首页
     ------------------------------------------------------------ */
  function proxyStripHTML() {
    if (!state.proxyWarn || state.phase === 'running') return '';
    return `<div class="warn-strip">${icon('alert')}<span><b>系统代理开着，先关掉更稳。</b>测速走直连不经代理，但开着代理可能影响线路判断。</span><button id="btn-recheck-proxy" class="btn ghost">重新检测</button></div>`;
  }

  function lastStripHTML() {
    const r = state.lastResult;
    if (!r) return '';
    const when = (r.time || '').slice(5, 16);
    return `<div class="glass last-strip">
      <span class="ls-ico">${icon('check')}</span>
      <div class="ls-main"><b>上次最佳线路：${esc(r.github_ip)} · ${r.github_latency_ms} ms</b><span>${esc(when)} · 写入 ${r.written} 个域名${r.download && r.download.ok ? ' · ' + fmtKB(r.download.kbps) : ''}</span></div>
      <div class="ls-right"><button id="btn-start-last" class="btn primary small">${icon('bolt')}再加速一次</button></div>
    </div>`;
  }

  function idleHTML() {
    return `<div class="home-state idle">
      ${proxyStripHTML()}
      <div class="hero">
        <div class="orb-wrap">
          <div class="orb-ring"></div>
          <div class="orb-ring r2"></div>
          <button id="orb-btn" class="orb" title="开始加速">${icon('bolt')}</button>
        </div>
        <h1 class="hero-title">${state.lastResult ? '再来一次？' : '还没加速'}</h1>
        <p class="hero-sub">点一下，给 GitHub 挑条最快的路。改完不用管——关掉程序，它自己会把系统还原得干干净净。</p>
        <div class="hero-actions">
          <button id="btn-start" class="btn primary big">${icon('bolt')}开始加速</button>
          <button id="btn-exit" class="btn ghost big" title="退出程序（没加速时直接关，不碰系统）">${icon('x')}退出</button>
        </div>
        <div class="hero-chips">
          <span class="chip-soft">${icon('globe')}32 个 GitHub 域名</span>
          <span class="chip-soft">${icon('refresh')}失败自动重试 3 次</span>
          <span class="chip-soft">${icon('shield')}退出逐字节还原</span>
          <button id="btn-check-clean" class="chip-soft" title="检查 hosts、备份、缓存等 6 项有没有残留">${icon('shield')}检查残留</button>
          <button id="btn-goto-speed" class="chip-soft" title="看线路测速结果">${icon('globe')}测速结果</button>
        </div>
      </div>
      ${lastStripHTML()}
    </div>`;
  }

  function runHTML() {
    const r = state.run;
    return `<div class="home-state run">
      <div class="run-grid">
        <div class="run-left">
          <div class="orb small">
            <svg class="ring" viewBox="0 0 120 120" aria-hidden="true">
              <circle cx="60" cy="60" r="54" fill="none" stroke="rgba(255,255,255,.22)" stroke-width="5"/>
              <circle id="orb-ring-fg" cx="60" cy="60" r="54" fill="none" stroke="#ffffff" stroke-width="5" stroke-linecap="round" stroke-dasharray="339.29" stroke-dashoffset="339.29"/>
            </svg>
            <span class="orb-pct" id="orb-pct">0<small>%</small></span>
            <span class="orb-sub">正在加速</span>
          </div>
          <div class="run-status">
            <span class="pill-soft" id="run-attempt">第 ${r.attempt} / ${r.max} 次尝试</span>
            <h2 id="run-title">正在准备…</h2>
            <p id="run-sub"></p>
          </div>
          <button id="btn-cancel" class="btn ghost">${icon('stop')}停止并还原</button>
        </div>
        <div class="glass card steps-card">
          <div class="progress-head"><span>进度</span><b id="run-percent">0%</b></div>
          <div class="progress"><span id="run-bar"></span></div>
          <div id="retry-banner" class="retry-banner hidden"></div>
          <ol id="steps" class="steps">
            ${r.steps.map((s, i) => `<li class="step pending" data-i="${i}" data-status="pending">
              <span class="step-ico">${i + 1}</span>
              <div class="step-main">
                <div class="step-row"><b>${esc(s.name)}</b><span class="step-ms">—</span></div>
                <p class="step-msg">${esc(s.msg || '等待中')}</p>
              </div>
            </li>`).join('')}
          </ol>
        </div>
      </div>
    </div>`;
  }

  function groupName(g) {
    return g === 'main' ? '主站' : g === 'assets' ? '网页资源' : g === 'download' ? '下载加速' : '其他';
  }

  function successHTML(res) {
    const secs = (res.total_ms / 1000).toFixed(2);
    const dl = res.download || { ok: false, bytes: 0, elapsed_ms: 0, kbps: 0, err: '' };
    const push = res.push || { ok: false, code: 0, latency_ms: 0 };
    const vlist = res.verify || [];
    const vOk = vlist.filter((v) => v.ok).length;
    const doms = res.domains || [];
    const subParts = [];
    if (res.retries > 0) subParts.push(`自动重试 ${res.retries} 次后成功`);
    else subParts.push('一次通过');
    if (res.time) subParts.push(res.time);
    if (res.auto_opened) subParts.push(`已用 ${esc(res.auto_browser)} 打开 GitHub`);
    const lat = res.github_latency_ms || 0;
    const latWord = lat < 100 ? '飞快' : lat < 250 ? '不错' : lat < 500 ? '能用' : '有点慢';

    const dlValue = dl.ok ? (dl.kbps >= 1024 ? `${(dl.kbps / 1024).toFixed(2)}<small>MB/s</small>` : `${Math.round(dl.kbps)}<small>KB/s</small>`) : `—`;
    const dlSub = dl.ok ? `实测 ${(dl.bytes / 1048576).toFixed(2)} MB / ${(dl.elapsed_ms / 1000).toFixed(1)} 秒` : `测速没跑起来：${esc(dl.err || '未知原因')}`;

    // 域名分组
    const groups = {};
    doms.forEach((d) => { (groups[d.group] = groups[d.group] || []).push(d); });

    return `<div class="home-state result">
      <div class="res-scroll">
        <div class="glass card res-hero">
          <div class="orb res-orb ok">${icon('check')}</div>
          <div class="res-title">
            <h1>已连上，用时 <b>${secs}</b> 秒</h1>
            <p>${subParts.join(' · ')}</p>
          </div>
          <div class="res-actions">
            <button id="btn-open-github" class="btn primary">${icon('github')}打开 GitHub</button>
            <button id="btn-again" class="btn ghost">${icon('refresh')}再加速一次</button>
            <button id="btn-restore-exit" class="btn ghost">${icon('unplug')}还原并退出</button>
          </div>
        </div>

        <div class="metric-row">
          <div class="metric">
            <span class="m-label">${icon('globe')}主站线路</span>
            <span class="m-value" title="${esc(res.github_ip)}">${esc(res.github_ip || '—')}</span>
            <span class="m-sub">github.com 走这条</span>
          </div>
          <div class="metric good">
            <span class="m-label">${icon('bolt')}主站延迟</span>
            <span class="m-value">${lat}<small>ms</small></span>
            <span class="m-bar"><i style="width:${clamp(Math.round(100 - lat / 8), 12, 100)}%"></i></span>
            <span class="m-sub">${latWord}${res.retries > 0 ? ` · 第 ${res.attempts} 次尝试成功` : ''}</span>
          </div>
          <div class="metric ${dl.ok ? 'good' : ''}">
            <span class="m-label">${icon('refresh')}下载速度</span>
            <span class="m-value">${dlValue}</span>
            <span class="m-sub">${dlSub}</span>
          </div>
          <div class="metric">
            <span class="m-label">${icon('shield')}写入域名</span>
            <span class="m-value">${res.written}<small>个</small></span>
            <span class="m-sub">可用 ${res.alive} / 候选 ${res.probed}</span>
          </div>
        </div>

        <div class="res-grid">
          <div class="glass card verify-card">
            <div class="panel-head"><h3>实测结果</h3><span class="pill-soft">${vOk} / ${vlist.length} 通过</span></div>
            ${vlist.map((v) => `<div class="v-row">
              <span class="v-ico ${v.ok ? 'ok' : 'bad'}">${icon(v.ok ? 'check' : 'x')}</span>
              <span class="v-name">${esc(v.name)}</span>
              <span class="v-note" title="${esc(v.note || '')}">${esc(v.note || (v.ok ? '正常' : '没通'))}</span>
              <span class="v-ms">${v.latency_ms ? fmtMs(v.latency_ms) : ''}</span>
            </div>`).join('')}
            <div class="speed-line">
              <span class="speed-pill ${dl.ok ? 'ok' : 'bad'}">${icon('refresh')}下载 <b>${dl.ok ? fmtKB(dl.kbps) : '没测成'}</b></span>
              <span class="speed-pill ${push.ok ? 'ok' : 'bad'}">${icon('unplug')}上传通道 <b>${push.ok ? '已打通' : '没通'}${push.code ? ` · ${push.code}` : ''}</b></span>
              ${res.conflicts > 0 ? `<span class="speed-pill">${icon('list')}处理旧记录 <b>${res.conflicts} 条</b></span>` : ''}
            </div>
          </div>

          <div class="glass card domains-card">
            <div class="panel-head">
              <h3>加速域名</h3><span class="pill-soft">${doms.length} 个</span>
              <button id="btn-toggle-dom" class="link-btn">展开${icon('chevron')}</button>
            </div>
            <div class="dom-preview" id="dom-preview">
              ${doms.slice(0, 6).map((d) => `<code>${esc(d.host)} → ${esc(d.ip)}</code>`).join('')}${doms.length > 6 ? `<span> 等 ${doms.length} 个域名</span>` : ''}
            </div>
            <div class="dom-wrap" id="dom-wrap">
              ${Object.keys(groups).map((g) => `<div class="dom-group">
                <div class="dom-group-title">${groupName(g)} · ${groups[g].length} 个</div>
                ${groups[g].map((d) => `<div class="dom-row">
                  <span class="dom-host">${esc(d.host)}</span>
                  <span class="dom-ip mono">${esc(d.ip)}</span>
                  <span class="dom-ms">${d.latency_ms} ms</span>
                  ${d.host === 'github.com' && d.git_ok ? '<span class="tag-mini">git</span>' : ''}
                </div>`).join('')}
              </div>`).join('')}
              <div class="dom-preview" style="margin-top:8px">
                找到 ${res.sources.builtin} 条内置线路 · DNS 补充 ${res.sources.dns} 条 · 在线源 ${res.sources.online_ok} 个可用
              </div>
            </div>
          </div>
        </div>

        <div class="glass card timing-card">
          <div class="panel-head">
            <h3>每一步花了多久</h3>
            <span class="pill-soft">总耗时 ${secs} 秒 · ${res.attempts > 1 ? `自动重试 ${res.retries} 次后成功` : '一次通过'}</span>
          </div>
          <div class="timing-row">
            ${(res.steps || []).map((s) => `<div class="timing-chip ${s.ok ? 'ok' : 'bad'}" title="${esc(s.msg || '')}">
              <b>${esc(s.name)}</b><span>${s.ms ? fmtMs(s.ms) : '—'}</span>
            </div>`).join('')}
          </div>
          <p class="source-line">测了 <b>${res.probed}</b> 条候选线路，<b>${res.alive}</b> 条能用 · 写入 <b>${res.written}</b> 个域名${res.conflicts > 0 ? `（顺手处理 ${res.conflicts} 条旧记录）` : ''} · 来源：内置 <b>${res.sources.builtin}</b> 条 + DNS <b>${res.sources.dns}</b> 条（${res.sources.dns_domains} 个域名）+ 在线源 <b>${res.sources.online_ok}/${(res.sources.online || []).length}</b> 个可用</p>
        </div>
      </div>
    </div>`;
  }

  function failHTML(f) {
    const secs = (f.total_ms / 1000).toFixed(2);
    const steps = f.steps || [];
    const details = f.details || [];
    return `<div class="home-state result">
      <div class="res-scroll">
        <div class="glass card res-hero">
          <div class="orb res-orb bad">${icon('x')}</div>
          <div class="res-title">
            <h1>${esc(f.reason)}</h1>
            <p>自动重试了 ${Math.max(0, f.attempts - 1)} 次（一共 ${f.attempts} 次），耗时 ${secs} 秒 · 已经自动还原，系统里没留东西</p>
          </div>
          <div class="res-actions">
            <button id="btn-retry" class="btn primary">${icon('refresh')}再试一次</button>
            <button id="btn-copy-diag" class="btn ghost">${icon('copy')}复制诊断信息</button>
            <button id="btn-fail-exit" class="btn ghost" title="没加速时退出不碰系统">${icon('x')}退出</button>
          </div>
        </div>

        <div class="glass card">
          <div class="guide-title">${icon('spark')}按这三步排查，八成能好</div>
          <div class="guide-grid">
            <div class="guide-item">
              <div class="guide-num">1</div>
              <b>先确认网是通的</b>
              <span>随便打开一个别的网站试试。校园网、宿舍网先去登录认证页把网连上，再回来点「再试一次」。</span>
            </div>
            <div class="guide-item">
              <div class="guide-num">2</div>
              <b>关掉代理和加速器</b>
              <span>系统代理、游戏加速器、别的加速工具都会干扰测速和 hosts。全部关掉，再点「再试一次」。</span>
            </div>
            <div class="guide-item">
              <div class="guide-num">3</div>
              <b>回来点「再试一次」</b>
              <span>前两步都确认过了还不行：连手机热点试一次，能通就是原网络的问题；或者晚高峰过了再点「再试一次」。</span>
            </div>
          </div>
        </div>

        <div class="glass card">
          <div class="panel-head"><h3>这次卡在哪一步</h3><span class="pill-soft">候选 ${f.probed} 条 · 能用 ${f.alive} 条</span></div>
          <div class="fail-steps">
            ${steps.map((s, i) => `<div class="v-row">
              <span class="v-ico ${s.ok ? 'ok' : (s.msg ? 'bad' : '')}">${s.ok ? icon('check') : (s.msg ? icon('x') : String(i + 1))}</span>
              <span class="v-name">${esc(s.name)}</span>
              <span class="v-note">${esc(s.msg || '没走到这一步')}</span>
              <span class="v-ms">${s.ms ? fmtMs(s.ms) : ''}</span>
            </div>`).join('')}
          </div>
          ${details.length ? `<div class="diag-box">${details.map((d) => `· ${esc(d)}`).join('\n')}</div>` : ''}
        </div>
      </div>
    </div>`;
  }

  function renderHome() {
    const body = $('#home-body');
    if (!body) return;
    if (state.phase === 'idle') {
      body.innerHTML = idleHTML();
      bindIdle();
    } else if (state.phase === 'running') {
      if (!$('.home-state.run', body) || !$('#steps', body)) {
        body.innerHTML = runHTML();
      }
      bindRun();
      syncRunUI();
    } else if (state.phase === 'success' && state.result) {
      body.innerHTML = successHTML(state.result);
      bindSuccess();
    } else if (state.phase === 'failed' && state.fail) {
      body.innerHTML = failHTML(state.fail);
      bindFail();
    } else {
      state.phase = 'idle';
      body.innerHTML = idleHTML();
      bindIdle();
    }
    updateStatusChip();
  }

  function bindIdle() {
    const start = () => startRun();
    const orb = $('#orb-btn');
    if (orb) orb.addEventListener('click', start);
    const b = $('#btn-start');
    if (b) b.addEventListener('click', start);
    const bl = $('#btn-start-last');
    if (bl) bl.addEventListener('click', start);
    const cc = $('#btn-check-clean');
    if (cc) cc.addEventListener('click', checkClean);
    const ex = $('#btn-exit');
    if (ex) ex.addEventListener('click', doExit);
    const gs = $('#btn-goto-speed');
    if (gs) gs.addEventListener('click', () => {
      switchView('settings');
      setTimeout(() => {
        const el = $('#speed-area');
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 120);
    });
    const rp = $('#btn-recheck-proxy');
    if (rp) rp.addEventListener('click', async () => {
      try {
        const on = await invoke('recheck_proxy');
        state.proxyWarn = !!on;
        toast(on ? 'warn' : 'ok', on ? '代理还开着，建议关掉' : '系统代理已关闭，没问题了');
        if (state.phase === 'idle') renderHome();
      } catch (e) { toast('bad', '检测失败：' + errText(e)); }
    });
  }

  function bindRun() {
    const c = $('#btn-cancel');
    if (c && !c.dataset.bound) {
      c.dataset.bound = '1';
      c.addEventListener('click', async () => {
        c.disabled = true;
        try { await invoke('cancel_run'); } catch (_) { /* 忽略 */ }
      });
    }
  }

  function bindSuccess() {
    const og = $('#btn-open-github');
    if (og) og.addEventListener('click', async () => {
      try { await invoke('open_github'); } catch (e) { toast('bad', '打不开浏览器：' + errText(e)); }
    });
    const ag = $('#btn-again');
    if (ag) ag.addEventListener('click', () => startRun());
    const re = $('#btn-restore-exit');
    if (re) re.addEventListener('click', () => { invoke('exit_app').catch(() => {}); });
    const tg = $('#btn-toggle-dom');
    if (tg) tg.addEventListener('click', () => {
      const wrap = $('#dom-wrap');
      const preview = $('#dom-preview');
      const open = wrap.classList.toggle('open');
      tg.classList.toggle('open', open);
      tg.innerHTML = `${open ? '收起' : '展开'}${icon('chevron')}`;
      if (preview) preview.style.display = open ? 'none' : '';
    });
  }

  function bindFail() {
    const rt = $('#btn-retry');
    if (rt) rt.addEventListener('click', () => startRun());
    const cp = $('#btn-copy-diag');
    const fe = $('#btn-fail-exit');
    if (fe) fe.addEventListener('click', () => { invoke('exit_app').catch(() => {}); });
    if (cp) cp.addEventListener('click', () => {
      const f = state.fail || {};
      const lines = [
        `GHSpeed ${state.boot ? state.boot.app.version : ''} 诊断信息`,
        `时间：${f.time || ''}`,
        `结果：${f.reason || ''}`,
        `尝试次数：${f.attempts || 0}，总耗时：${f.total_ms || 0} ms`,
        `候选线路：${f.probed || 0}，可用：${f.alive || 0}`,
        '步骤：',
        ...(f.steps || []).map((s) => `  - ${s.name}：${s.ok ? '完成' : (s.msg || '未执行')}${s.ms ? `（${s.ms} ms）` : ''}`),
        ...(f.details || []).map((d) => `说明：${d}`),
      ];
      copyText(lines.join('\n'));
    });
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        toast('ok', '诊断信息已复制，发给作者就能帮你看看');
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
      toast('ok', '诊断信息已复制，发给作者就能帮你看看');
    } catch (_) {
      toast('bad', '复制没成功，截图发给作者也行');
    }
  }

  /* ------------------------------------------------------------
     加速流程 & 事件
     ------------------------------------------------------------ */
  async function startRun() {
    if (state.phase === 'running') return;
    state.phase = 'running';
    state.fail = null;
    state.proxyWarn = false;
    state.run = {
      attempt: 1,
      max: 3,
      percent: 0,
      steps: STEP_DEFAULT.map((s) => ({ ...s, status: 'pending', msg: '等待中', ms: 0 })),
      retry: null,
      subLabel: '',
    };
    if (state.view !== 'home') switchView('home'); else renderHome();
    try {
      await invoke('start_acceleration');
    } catch (e) {
      state.phase = 'idle';
      renderHome();
      toast('bad', '启动失败：' + errText(e));
    }
  }

  function stepIconHTML(status, idx) {
    if (status === 'running') return '<span class="spinner"></span>';
    if (status === 'done') return icon('check');
    if (status === 'failed') return icon('x');
    return String(idx + 1);
  }

  function syncRunUI() {
    if (state.phase !== 'running' || !state.run) return;
    const r = state.run;
    const perc = clamp(Math.round(r.percent || 0), 0, 100);
    const bar = $('#run-bar');
    if (bar) bar.style.width = `${perc}%`;
    const pc = $('#run-percent');
    if (pc) pc.textContent = `${perc}%`;
    const orbPct = $('#orb-pct');
    if (orbPct) orbPct.innerHTML = `${perc}<small>%</small>`;
    const ring = $('#orb-ring-fg');
    if (ring) ring.style.strokeDashoffset = String(339.29 * (1 - perc / 100));
    const at = $('#run-attempt');
    if (at) at.textContent = `第 ${r.attempt} / ${r.max} 次尝试`;

    const runningIdx = r.steps.findIndex((s) => s.status === 'running');
    const titleEl = $('#run-title');
    if (titleEl) {
      titleEl.textContent = runningIdx >= 0
        ? `正在${r.steps[runningIdx].name}…`
        : (r.retry ? `再试一次…（第 ${r.attempt}/${r.max} 次）` : (r.attempt > 1 ? '再试一次…' : '正在准备…'));
    }
    const subEl = $('#run-sub');
    if (subEl) {
      let sub = r.subLabel || '';
      if (!sub && runningIdx >= 0) sub = r.steps[runningIdx].msg || '';
      if (!sub && r.retry) sub = r.retry.reason || '';
      if (subEl.textContent !== sub) subEl.textContent = sub;
    }

    const rb = $('#retry-banner');
    if (rb) {
      if (r.retry) {
        rb.classList.remove('hidden');
        rb.innerHTML = `${icon('refresh')}<span>第 ${Math.max(1, r.retry.attempt - 1)} 次没成功：${esc(r.retry.reason)}。${(r.retry.wait_ms / 1000).toFixed(1)} 秒后自动重试（第 ${r.retry.attempt}/${r.retry.max_attempts} 次）</span>`;
      } else {
        rb.classList.add('hidden');
        rb.innerHTML = '';
      }
    }

    $$('#steps .step').forEach((li) => {
      const i = Number(li.dataset.i);
      const s = r.steps[i];
      if (!s) return;
      if (li.dataset.status !== s.status) {
        li.dataset.status = s.status;
        li.className = `step ${s.status}`;
        const ico = li.querySelector('.step-ico');
        if (ico) ico.innerHTML = stepIconHTML(s.status, i);
        const msEl = li.querySelector('.step-ms');
        if (msEl) msEl.textContent = s.status === 'pending' ? '—' : (s.status === 'running' ? '进行中' : fmtMs(s.ms || 0));
      }
      const msgEl = li.querySelector('.step-msg');
      if (msgEl && msgEl.textContent !== (s.msg || '')) msgEl.textContent = s.msg || '';
    });
  }

  function onRunEvent(ev) {
    const p = ev.payload || {};
    switch (p.type) {
      case 'started': {
        state.phase = 'running';
        state.run = {
          attempt: p.attempt || 1,
          max: p.max_attempts || 3,
          percent: p.percent || 0,
          steps: (p.steps || STEP_DEFAULT).map((s) => ({ id: s.id, name: s.name, status: 'pending', msg: '等待中', ms: 0 })),
          retry: null,
          subLabel: '',
        };
        if (state.view !== 'home') switchView('home'); else renderHome();
        break;
      }
      case 'step': {
        if (!state.run) break;
        const i = p.index;
        const s = state.run.steps[i];
        if (s) {
          s.status = p.status;
          s.msg = p.msg || '';
          s.ms = p.ms || 0;
          if (p.status !== 'running') state.run.subLabel = '';
        }
        syncRunUI();
        break;
      }
      case 'progress': {
        if (!state.run) break;
        const d = p.data || {};
        if (typeof d.percent === 'number') state.run.percent = d.percent;
        if (d.attempt) state.run.attempt = d.attempt;
        if (d.label) state.run.subLabel = d.label;
        if (typeof d.total === 'number' && d.total > 0 && d.phase === 'probe') {
          state.run.subLabel = `已测 ${d.done} / ${d.total} 条 · 可用 ${d.alive} 条${d.latency_ms ? ` · 最快 ${d.latency_ms} ms` : ''}`;
        }
        syncRunUI();
        break;
      }
      case 'retry': {
        if (!state.run) break;
        state.run.retry = p;
        state.run.attempt = p.attempt;
        state.run.subLabel = '';
        syncRunUI();
        break;
      }
      case 'done': {
        const res = p.result;
        state.phase = 'success';
        state.result = res;
        state.lastResult = res;
        state.online = true;
        state.run = null;
        state.history.loaded = false;
        renderHome();
        playChime();
        toast('ok', `加速成功，用时 ${fmtSec(res.total_ms)}${res.auto_opened ? `，已用 ${res.auto_browser} 打开 GitHub` : ''}`, 4200);
        break;
      }
      case 'failed': {
        state.phase = 'failed';
        state.fail = p.report;
        state.lastFail = p.report;
        state.online = false;
        state.run = null;
        state.history.loaded = false;
        renderHome();
        toast('bad', '这次没成功，已经自动还原。看看下面的三步排查', 4200);
        break;
      }
      case 'cancelled': {
        state.phase = 'idle';
        state.run = null;
        state.online = false;
        renderHome();
        toast('warn', '已停止，hosts 已还原');
        break;
      }
      default:
        break;
    }
  }

  /* 提示音 */
  let audioCtx = null;
  function playChime() {
    if (!state.settings.sound) return;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      audioCtx = audioCtx || new AC();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      const now = audioCtx.currentTime;
      [[880, 0], [1318.5, 0.11]].forEach(([freq, t]) => {
        const o = audioCtx.createOscillator();
        const g = audioCtx.createGain();
        o.type = 'sine';
        o.frequency.value = freq;
        g.gain.setValueAtTime(0.0001, now + t);
        g.gain.linearRampToValueAtTime(0.16, now + t + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, now + t + 0.5);
        o.connect(g).connect(audioCtx.destination);
        o.start(now + t);
        o.stop(now + t + 0.55);
      });
    } catch (_) { /* 没声音也不影响 */ }
  }

  /* ------------------------------------------------------------
     历史
     ------------------------------------------------------------ */
  async function loadHistory(force) {
    if (state.history.loaded && !force) return state.history;
    try {
      const h = await invoke('get_history');
      state.history = { entries: (h && h.entries) || [], loaded: true };
    } catch (e) {
      state.history = { entries: [], loaded: true };
      toast('bad', '读不到历史记录：' + errText(e));
    }
    return state.history;
  }

  async function renderHistory() {
    const list = $('#history-list');
    const count = $('#history-count');
    if (!list) return;
    await loadHistory(true);
    const entries = state.history.entries || [];
    if (count) count.textContent = `${entries.length} 条`;
    const btn = $('#btn-clear-history');
    if (btn) btn.disabled = entries.length === 0;
    if (!entries.length) {
      list.innerHTML = `<div class="empty-box">
        <div class="e-ico">${icon('clock')}</div>
        <b>还没有记录</b>
        <span>加速一次之后，这里会记下每一次的成败、线路和速度</span>
      </div>`;
      return;
    }
    list.innerHTML = entries.map((e) => {
      const title = e.ok ? `成功 · 主站 ${esc(e.ip)}` : `失败 · ${esc(e.note || '原因不明')}`;
      const meta = e.ok
        ? `${esc(e.time)} · 写入 ${e.domains} 个域名 · 共 ${fmtSec(e.total_ms)}${e.attempts > 1 ? ` · 第 ${e.attempts} 次成功` : ''}`
        : `${esc(e.time)} · 一共试了 ${e.attempts} 次 · 耗时 ${fmtSec(e.total_ms)} · 已自动还原`;
      const tags = e.ok
        ? `<span class="hist-tag ok">${e.latency_ms} ms</span>${e.speed_kbps > 0 ? `<span class="hist-tag">${fmtKB(e.speed_kbps)}</span>` : ''}`
        : `<span class="hist-tag bad">${e.attempts} 次尝试</span>`;
      return `<div class="hist-row">
        <span class="hist-dot ${e.ok ? 'ok' : 'bad'}"></span>
        <div class="hist-main"><b>${title}</b><span>${meta}</span></div>
        <div class="hist-tags">${tags}</div>
      </div>`;
    }).join('');
  }

  function askClearHistory() {
    openModal({
      title: '清空全部加速记录？',
      body: `<p class="confirm-text">只删历史列表，不动设置，也不碰系统里的任何文件。</p><p class="confirm-sub">清掉就找不回来了。</p>`,
      buttons: [
        { label: '再想想', cls: 'ghost', onClick: (close) => close() },
        {
          label: '清空', cls: 'danger-ghost', onClick: async (close) => {
            try {
              await invoke('clear_history');
              state.history.loaded = false;
              close();
              await renderHistory();
              toast('ok', '记录已清空');
            } catch (e) { toast('bad', '清空失败：' + errText(e)); }
          },
        },
      ],
    });
  }

  /* ------------------------------------------------------------
     设置
     ------------------------------------------------------------ */
  function renderSettings() {
    // 主题
    $$('#theme-opts .theme-opt').forEach((b) => b.classList.toggle('active', b.dataset.theme === state.settings.theme));
    // 浏览器
    const bl = $('#browser-list');
    if (bl) {
      const cur = state.settings.browser_path || '';
      const noneActive = !cur;
      const rows = [
        `<label class="browser-opt ${noneActive ? 'active' : ''}" data-id="">
          <input type="radio" name="gh-browser" value="" ${noneActive ? 'checked' : ''}>
          <span class="radio"></span>
          <span class="b-ico">${icon('globe')}</span>
          <span class="b-main"><span class="b-name">不自动打开</span><span class="b-path">加速成功后只弹提示，GitHub 我自己点开</span></span>
        </label>`,
      ];
      (state.browsers || []).forEach((b) => {
        const active = cur && (b.path === cur || (state.settings.browser_id && b.id === state.settings.browser_id));
        rows.push(`<label class="browser-opt ${active ? 'active' : ''}" data-id="${esc(b.id)}">
          <input type="radio" name="gh-browser" value="${esc(b.id)}" ${active ? 'checked' : ''}>
          <span class="radio"></span>
          <span class="b-ico">${icon('browser')}</span>
          <span class="b-main"><span class="b-name">${esc(b.name)}</span><span class="b-path" title="${esc(b.path)}">${esc(b.path)}</span></span>
        </label>`);
      });
      bl.innerHTML = rows.join('');
    }
    // 声音
    const st = $('#sound-toggle');
    if (st) st.checked = !!state.settings.sound;
    // 数据目录
    const dd = $('#data-dir');
    if (dd && state.boot) dd.textContent = state.boot.data_dir || '—';
    renderSpeedArea();
  }

  function bindSettings() {
    $('#theme-opts').addEventListener('click', (e) => {
      const btn = e.target.closest('.theme-opt');
      if (!btn) return;
      saveSettings({ theme: btn.dataset.theme }).then(() => {
        $$('#theme-opts .theme-opt').forEach((b) => b.classList.toggle('active', b.dataset.theme === state.settings.theme));
      });
    });
    $('#browser-list').addEventListener('change', (e) => {
      const input = e.target.closest('input[name="gh-browser"]');
      if (!input) return;
      const id = input.value;
      if (!id) {
        saveSettings({ browser_id: '', browser_name: '', browser_path: '' }, { rerender: true });
      } else {
        const b = (state.browsers || []).find((x) => x.id === id);
        if (b) saveSettings({ browser_id: b.id, browser_name: b.name, browser_path: b.path }, { rerender: true });
      }
    });
    $('#btn-rescan-browsers').addEventListener('click', async () => {
      try {
        state.browsers = await invoke('list_browsers');
        renderSettings();
        toast('ok', state.browsers.length ? `找到 ${state.browsers.length} 个浏览器` : '一个浏览器都没扫到，可以选“不自动打开”');
      } catch (e) { toast('bad', '扫描失败：' + errText(e)); }
    });
    $('#sound-toggle').addEventListener('change', (e) => {
      saveSettings({ sound: e.target.checked });
      if (e.target.checked) toast('ok', '提示音已打开，成功后叮咚一下');
    });
    $('#btn-speedtest').addEventListener('click', startSpeedtest);
    $('#btn-recheck-lines').addEventListener('click', () => {
      if (state.phase === 'running') { toast('warn', '正在加速中，等它跑完再测'); return; }
      switchView('home');
      startRun();
    });
  }

  /* 线路测速（只测不写） */
  async function startSpeedtest() {
    if (state.speed.running) return;
    if (state.phase === 'running') { toast('warn', '正在加速中，等它跑完再测'); return; }
    state.speed = { running: true, report: null, progress: { done: 0, total: 0, alive: 0 } };
    renderSpeedArea();
    try {
      await invoke('speedtest');
    } catch (e) {
      state.speed.running = false;
      renderSpeedArea();
      toast('bad', errText(e));
    }
  }

  function renderSpeedArea() {
    const area = $('#speed-area');
    if (!area) return;
    const sp = state.speed;
    if (sp.running) {
      const p = sp.progress || { done: 0, total: 0, alive: 0 };
      const pct = p.total > 0 ? clamp(Math.round((p.done / p.total) * 100), 2, 100) : 4;
      area.innerHTML = `<div class="speed-progress">
          <div class="progress"><span id="speed-bar" style="width:${pct}%"></span></div>
          <span id="speed-progress-text">${speedProgressText(p)}</span>
        </div>
        <p class="empty-hint">只做测速，不会写 hosts，也不会有任何残留。</p>`;
      return;
    }
    const rep = sp.report;
    if (!rep) {
      area.innerHTML = `<p class="empty-hint">点「重新测速」后会回到首页开始挑线并重写 hosts；点「仅测速」只看看现在哪些线路活着，不修改任何系统设置。</p>`;
      return;
    }
    const rows = rep.rows || [];
    if (!rows.length) {
      area.innerHTML = `<p class="empty-hint">${rep.error ? esc(rep.error) : '一条能用的线路都没测出来'}——多半是当前网络不通，或者有代理/加速器在干扰。测了 ${rep.probed} 条候选，用时 ${(rep.elapsed_ms / 1000).toFixed(1)} 秒。</p>`;
      return;
    }
    const fastest = Math.max(1, rows[0].latency_ms || 1);
    area.innerHTML = `
      <p class="empty-hint">${esc(rep.finished_at || '')} · 测了 ${rep.probed} 条候选，${rep.alive} 条能用，用时 ${(rep.elapsed_ms / 1000).toFixed(1)} 秒 · 下面是最快的 ${Math.min(rows.length, 10)} 条</p>
      <div class="speed-rows">
        ${rows.slice(0, 10).map((r, i) => {
          const w = clamp(Math.round((fastest / Math.max(1, r.latency_ms)) * 100), 8, 100);
          const shortHost = r.host.replace(/^www\./, '');
          return `<div class="speed-row ${i === 0 ? 'top' : ''}">
            <span class="speed-rank">${i + 1}</span>
            <span class="speed-host" title="${esc(r.host)}">${esc(shortHost)}${r.main ? '<span class="tag-mini">主站</span>' : ''}</span>
            <span class="speed-ip mono">${esc(r.ip)}</span>
            <span class="speed-ms">${r.latency_ms} ms</span>
            <span class="speed-bar"><i style="width:${w}%"></i></span>
            <span class="speed-tags">${r.git_ok ? '<span class="tag-mini">git</span>' : ''}${r.push_ok ? '<span class="tag-mini">上传</span>' : ''}</span>
          </div>`;
        }).join('')}
      </div>`;
  }

  function speedProgressText(p) {
    if (!p.total) return '正在收集线路…';
    return `已测 ${p.done} / ${p.total} 条 · 能用 ${p.alive} 条${p.best_ms ? ` · 最快 ${p.best_ms} ms` : ''}`;
  }

  function onSpeedProgress(p) {
    if (!state.speed.running) return;
    state.speed.progress = p;
    const bar = $('#speed-bar');
    const txt = $('#speed-progress-text');
    if (bar && p.total > 0) bar.style.width = `${clamp(Math.round((p.done / p.total) * 100), 2, 100)}%`;
    if (txt) txt.textContent = speedProgressText(p);
  }

  function onSpeedDone(rep) {
    state.speed.running = false;
    state.speed.report = rep;
    renderSpeedArea();
    if (rep.error) toast('warn', `测速结束：${rep.error}`);
    else if (rep.alive > 0) toast('ok', `测速完成：${rep.alive} 条线路能用，最快 ${rep.rows[0] ? rep.rows[0].latency_ms + ' ms' : '—'}`);
    else toast('warn', '一条能用的线路都没测出来');
  }

  /* ------------------------------------------------------------
     关于
     ------------------------------------------------------------ */
  function renderAbout() {
    if (!state.boot) return;
    const app = state.boot.app;
    const setText = (id, v) => { const el = $(id); if (el) el.textContent = v; };
    setText('#about-version', app.version);
    setText('#about-author', app.author);
  }

  /* ------------------------------------------------------------
     残留自检
     ------------------------------------------------------------ */
  async function checkClean() {
    let r;
    try {
      r = await invoke('check_clean');
    } catch (e) {
      toast('bad', '自检失败：' + errText(e));
      return;
    }
    const items = r.items || [];
    let heroCls = r.all_ok ? 'ok' : 'bad';
    let heroIcon = r.all_ok ? 'shield' : 'alert';
    let heroTitle = r.all_ok ? '系统很干净，没有任何残留' : '发现还没清理干净的地方';
    let heroSub = `检查时间 ${r.checked_at} · 共 ${items.length} 项`;
    if (!r.all_ok && (r.online || r.running)) {
      heroCls = 'ok';
      heroIcon = 'shield';
      heroTitle = r.running ? '正在加速中，hosts 里的临时记录是正常的' : '加速生效中，hosts 里的临时线路是正常的';
      heroSub = '用完点「还原并退出」或直接关掉程序，它自己会清干净';
    } else if (!r.all_ok) {
      heroSub = `检查时间 ${r.checked_at} · 共 ${items.length} 项 · 关掉程序重开一次会自动修复`;
    }
    openModal({
      title: '残留自检',
      body: `<div class="clean-hero ${heroCls}">${icon(heroIcon)}<div><b>${heroTitle}</b><span>${heroSub}</span></div></div>
        <div class="clean-list">
          ${items.map((it) => `<div class="clean-item">
            <span class="v-ico ${it.ok ? 'ok' : 'bad'}">${icon(it.ok ? 'check' : 'x')}</span>
            <div class="ci-main"><div class="ci-label">${esc(it.label)}</div><div class="ci-detail">${esc(it.detail || '')}</div></div>
          </div>`).join('')}
        </div>`,
      buttons: [{ label: '知道了', cls: 'primary', onClick: (close) => close() }],
    });
  }

  function askRestore() {
    openModal({
      title: '还原 hosts，断开加速？',
      body: `<p class="confirm-text">会立刻把系统 hosts 恢复原样并刷新 DNS 缓存，程序不退出。</p><p class="confirm-sub">之后随时可以再点「开始加速」。</p>`,
      buttons: [
        { label: '先不还原', cls: 'ghost', onClick: (close) => close() },
        {
          label: '还原', cls: 'primary', onClick: async (close) => {
            try {
              await invoke('restore_now');
              state.phase = 'idle';
              state.online = false;
              state.result = null;
              close();
              renderHome();
              toast('ok', 'hosts 已还原，DNS 缓存已刷新');
            } catch (e) { toast('bad', '还原失败：' + errText(e)); }
          },
        },
      ],
    });
  }

  /* ------------------------------------------------------------
     通用弹窗
     ------------------------------------------------------------ */
  function openModal({ title, body, buttons = [] }) {
    const ov = $('#modal');
    $('#modal-title').textContent = title;
    $('#modal-body').innerHTML = body;
    const foot = $('#modal-foot');
    foot.innerHTML = '';
    const close = () => closeModal();
    buttons.forEach((b) => {
      const btn = document.createElement('button');
      btn.className = `btn ${b.cls || 'ghost'}`;
      btn.textContent = b.label;
      btn.addEventListener('click', () => b.onClick && b.onClick(close));
      foot.appendChild(btn);
    });
    ov.classList.remove('hidden');
  }
  function closeModal() {
    $('#modal').classList.add('hidden');
  }

  /* ------------------------------------------------------------
     新手引导
     ------------------------------------------------------------ */
  const SLIDES = [
    {
      art: 'a1', icon: 'bolt', title: '你好，我是 GHSpeed',
      html: `<p>我只干一件事：<b>让 GitHub 在国内快起来</b>。打不开、转圈圈、图片裂了、<code>git clone</code> 卡住——很多时候不是网断了，是线路没选对。</p>
        <div class="ob-points">
          <div class="ob-point"><span class="v-ico ok">${icon('check')}</span><span>一键测速：几十条线路里，挑最快的那条给 GitHub 用</span></div>
          <div class="ob-point"><span class="v-ico ok">${icon('check')}</span><span>32 个域名一起安排：网页、头像、脚本、下载都走快线</span></div>
          <div class="ob-point"><span class="v-ico ok">${icon('check')}</span><span>不用懂技术：点一下「开始加速」，剩下的交给我</span></div>
        </div>`,
    },
    {
      art: 'a2', icon: 'shield', title: '安全吗？会不会改坏系统？',
      html: `<p>放心，我只临时改一个系统文件：<b>hosts</b>（可以理解成“网站地址簿”），而且只动 GitHub 相关的几十行。</p>
        <div class="ob-points">
          <div class="ob-point"><span class="v-ico ok">${icon('check')}</span><span>不装驱动、不改注册表、不留后台服务、不碰你的个人文件</span></div>
          <div class="ob-point"><span class="v-ico ok">${icon('check')}</span><span>关闭窗口、点停止、哪怕直接关机——下次打开都会先自动打扫干净</span></div>
          <div class="ob-point"><span class="v-ico ok">${icon('check')}</span><span>随时可以点「检查残留」自检，6 项一目了然</span></div>
        </div>`,
    },
    {
      art: 'a3', icon: 'spark', title: '三步就会用',
      html: `<p>别被上面的字吓到，用起来就三步：</p>
        <div class="ob-points">
          <div class="ob-point"><span class="v-ico ok">${icon('check')}</span><span><b>先把校园网登录好</b>；双击程序会弹管理员确认（改 hosts 必须要），点「是」</span></div>
          <div class="ob-point"><span class="v-ico ok">${icon('check')}</span><span><b>点「开始加速」</b>，等几秒：自动测速、挑线、写入、实测，成功后点「打开 GitHub」就能用</span></div>
          <div class="ob-point"><span class="v-ico ok">${icon('check')}</span><span><b>不想用了直接关窗口</b>，系统自动还原，干干净净；想成功后自动开浏览器，在设置里选</span></div>
        </div>`,
    },
  ];

  function openOnboarding(idx) {
    state.onboardingIdx = idx;
    const ov = $('#onboarding');
    const s = SLIDES[idx];
    const dir = idx === 0 ? '' : 'from-right';
    $('#ob-slides').innerHTML = `<div class="ob-slide ${dir}">
      <div class="ob-art ${s.art}">${icon(s.icon)}</div>
      <h2>${s.title}</h2>
      ${s.html}
    </div>`;
    $('#ob-bar').style.width = `${((idx + 1) / SLIDES.length) * 100}%`;
    $('#ob-dots').innerHTML = SLIDES.map((_, i) => `<span class="ob-dot ${i === idx ? 'active' : ''}"></span>`).join('');
    $('#ob-next').textContent = idx === SLIDES.length - 1 ? '开始使用' : '下一步';
    $('#ob-skip').style.visibility = idx === SLIDES.length - 1 ? 'hidden' : 'visible';
    ov.classList.remove('hidden');
  }

  async function finishOnboarding() {
    $('#onboarding').classList.add('hidden');
    if (!state.settings.onboarding_seen) await saveSettings({ onboarding_seen: true });
  }

  function bindOnboarding() {
    $('#ob-next').addEventListener('click', () => {
      if (state.onboardingIdx >= SLIDES.length - 1) finishOnboarding();
      else openOnboarding(state.onboardingIdx + 1);
    });
    $('#ob-skip').addEventListener('click', finishOnboarding);
  }

  /* ------------------------------------------------------------
     标题栏 / 窗口控制
     ------------------------------------------------------------ */
  function bindTitlebar() {
    $('#btn-min').addEventListener('click', () => { win.minimize().catch(() => {}); });
    $('#btn-max').addEventListener('click', () => { win.toggleMaximize().catch(() => {}); });
    $('#btn-close').addEventListener('click', () => { doExit(); });
    $('#titlebar').addEventListener('dblclick', (e) => {
      if (e.target.closest('.win-controls') || e.target.closest('#nav') || e.target.closest('#status-chip')) return;
      win.toggleMaximize().catch(() => {});
    });
    $('#status-chip').addEventListener('click', () => {
      if (state.phase === 'success') askRestore();
    });
  }

  async function doExit() {
    try { await invoke('exit_app'); } catch (_) { /* 程序马上退出 */ }
  }

  /* ------------------------------------------------------------
     启动
     ------------------------------------------------------------ */
  function bindStatic() {
    $$('.nav-btn').forEach((b) => b.addEventListener('click', () => switchView(b.dataset.view)));
    window.addEventListener('resize', movePill);
    $('#btn-clear-history').addEventListener('click', askClearHistory);
    $('#modal-close').addEventListener('click', closeModal);
    $('#modal').addEventListener('mousedown', (e) => { if (e.target === $('#modal')) closeModal(); });
    $('#btn-open-repo').addEventListener('click', async () => {
      try { await invoke('open_external', { url: state.boot.app.repo_url }); }
      catch (e) { toast('bad', '打不开链接：' + errText(e)); }
    });
    $('#btn-replay-onboarding').addEventListener('click', () => openOnboarding(0));
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (!$('#modal').classList.contains('hidden')) { closeModal(); return; }
      if (!$('#onboarding').classList.contains('hidden')) finishOnboarding();
    });
  }

  async function init() {
    bindTitlebar();
    bindStatic();
    bindSettings();
    bindOnboarding();

    await listen('gh://run', onRunEvent);
    await listen('gh://speed', (e) => onSpeedProgress(e.payload || {}));
    await listen('gh://speed-done', (e) => onSpeedDone(e.payload || {}));

    try {
      const boot = await invoke('bootstrap');
      state.boot = boot;
      state.settings = boot.settings;
      state.browsers = boot.browsers || [];
      state.lastResult = boot.last_result || null;
      state.lastFail = boot.last_fail || null;
      state.online = !!boot.online;
      state.proxyWarn = !!boot.proxy_warn;
      if (boot.online && boot.last_result) {
        state.phase = 'success';
        state.result = boot.last_result;
      } else if (boot.last_fail && !boot.last_result) {
        state.phase = 'idle';
      }
    } catch (e) {
      toast('bad', '初始化失败：' + errText(e));
    }

    applyTheme();
    renderHome();
    renderSettings();
    renderAbout();
    renderHistory();
    requestAnimationFrame(() => movePill());
    setTimeout(movePill, 250);

    if (state.boot && state.boot.boot_note) toast('warn', state.boot.boot_note + '，系统已打扫干净', 4200);
    if (state.boot && !state.settings.onboarding_seen) openOnboarding(0);

    try { await invoke('ui_ready'); } catch (_) { /* 忽略 */ }
  }

  window.addEventListener('DOMContentLoaded', init);
})();