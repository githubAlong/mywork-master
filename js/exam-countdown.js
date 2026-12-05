/* 考试倒计时模块（多班通用，可嵌入学生端任意页面） */
const STORAGE_KEY = 'wb_exam_countdown_v1';
const CIRCUMFERENCE = 2 * Math.PI * 105; // r=105 -> ~659.734

const PRESETS = [
  { label: '5 分钟', sec: 300 },
  { label: '10 分钟', sec: 600 },
  { label: '40 分钟', sec: 2400 },
  { label: '75 分钟', sec: 4500 },
  { label: '120 分钟', sec: 7200 },
  { label: '155 分钟', sec: 9300 },
];

const COLOR_THEMES = [
  { id: 'rainbow', name: '彩虹', grad: 'linear-gradient(90deg,#ff375f,#ff9f0a,#34c759,#007aff,#af52de,#ff375f)' },
  { id: 'ocean', name: '海洋', grad: 'linear-gradient(90deg,#007aff,#00c7be,#34c759,#007aff)' },
  { id: 'sunset', name: '晚霞', grad: 'linear-gradient(90deg,#ff9f0a,#ff375f,#af52de,#ff9f0a)' },
  { id: 'neon', name: '霓虹', grad: 'linear-gradient(90deg,#00c7d6,#7d5fff,#ff2d95,#00c7d6)' },
  { id: 'mono', name: '经典蓝紫', grad: 'linear-gradient(90deg,#007aff,#af52de,#007aff)' },
  { id: 'forest', name: '森林绿', grad: 'linear-gradient(90deg,#34c759,#00c7be,#a8e063,#34c759)' },
  { id: 'gold', name: '黄金', grad: 'linear-gradient(90deg,#ff9f0a,#ffd60a,#ff9500,#ff9f0a)' },
  { id: 'rose', name: '玫瑰红', grad: 'linear-gradient(90deg,#ff2d55,#ff6482,#ff8fa3,#ff2d55)' },
  { id: 'ice', name: '冰蓝', grad: 'linear-gradient(90deg,#5ac8fa,#007aff,#5856d6,#5ac8fa)' },
  { id: 'magma', name: '熔岩', grad: 'linear-gradient(90deg,#ff3b30,#ff9f0a,#ff2d55,#ff3b30)' },
];

function pad2(n) {
  return String(Math.max(0, Math.floor(n))).padStart(2, '0');
}

function fmtHMS(sec) {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return `${pad2(h)}:${pad2(m)}:${pad2(r)}`;
}

function parseTimeRangeSec(startStr, endStr) {
  const [sh, sm] = String(startStr || '09:00').split(':').map(Number);
  const [eh, em] = String(endStr || '11:00').split(':').map(Number);
  if (![sh, sm, eh, em].every(Number.isFinite)) return 0;
  let diff = (eh * 60 + em) - (sh * 60 + sm);
  if (diff <= 0) diff += 24 * 60;
  return diff * 60;
}

function loadPrefs() {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}'); }
  catch { return {}; }
}

function savePrefs(patch) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...loadPrefs(), ...patch })); }
  catch {}
}

function playBell(type = 'end') {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const notes = type === 'warn15'
      ? [659.25, 880, 659.25]
      : [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const t0 = ctx.currentTime + i * 0.22;
      gain.gain.setValueAtTime(0.001, t0);
      gain.gain.exponentialRampToValueAtTime(0.28, t0 + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.45);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + 0.48);
    });
  } catch {}
}

function speakNotice(text) {
  try {
    if (!('speechSynthesis' in window)) return;
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'zh-CN';
    u.rate = 0.95;
    window.speechSynthesis.speak(u);
  } catch {}
}

export function mountExamCountdown(container, { defaultClass = '' } = {}) {
  const saved = loadPrefs();
  const defaultSlogan = saved.slogan
    || (defaultClass ? `${defaultClass} 沉着应考，全力以赴！` : '沉着应考，全力以赴！考试加油！');

  const state = {
    totalSec: 300,
    leftSec: 300,
    running: false,
    paused: false,
    done: false,
    subject: saved.subject || '',
    slogan: defaultSlogan,
    sound: saved.sound !== false,
    autoFull: Boolean(saved.autoFull),
    exam15: saved.exam15 !== false,
    warned15: false,
    colorId: saved.colorId || 'mono',
    theme: saved.theme || (document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light'),
    timer: null,
    endAt: 0,
    origTitle: document.title,
  };

  container.innerHTML = `
    <div class="ecd-root" id="ecd-root" data-ecd-theme="${state.theme}">
      <div class="ecd-topbar">
        <div class="ecd-brand">
          <div class="ecd-logo" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 1.5M9 2h6M12 2v3"/>
            </svg>
          </div>
          <div>
            <h2 class="ecd-title">考试倒计时</h2>
            <p class="ecd-sub">沉着应考，把握每一分</p>
          </div>
        </div>
        <button type="button" class="ecd-icon-btn" id="ecd-theme-btn" title="切换深浅色" aria-label="切换深浅色">◐</button>
      </div>

      <div class="ecd-card" id="ecd-card">
        <div class="ecd-status-row">
          <span class="ecd-status" id="ecd-status"><span class="ecd-dot"></span><span id="ecd-status-text">准备就绪</span></span>
          <span class="ecd-shortcut-hint">Space 开始/暂停 · R 重置 · F 全屏</span>
        </div>

        <div class="ecd-dial">
          <svg viewBox="0 0 244 244" aria-hidden="true">
            <defs>
              <linearGradient id="ecd-grad" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stop-color="#007aff"/>
                <stop offset="100%" stop-color="#af52de"/>
              </linearGradient>
            </defs>
            <circle class="ecd-track" cx="122" cy="122" r="105"/>
            <circle class="ecd-bar" id="ecd-bar" cx="122" cy="122" r="105" stroke="url(#ecd-grad)"
              stroke-dasharray="${CIRCUMFERENCE.toFixed(3)}" stroke-dashoffset="0"/>
          </svg>
          <div class="ecd-dial-center">
            <div class="ecd-time" id="ecd-time">00:05:00</div>
            <div class="ecd-dial-label" id="ecd-dial-label">剩余时间</div>
          </div>
        </div>

        <div class="ecd-done-banner" id="ecd-done-banner">⏰ 考试结束，请停止作答</div>

        <div class="ecd-controls">
          <button type="button" class="ecd-btn ecd-btn-main" id="ecd-main-btn">▶ 开始</button>
          <button type="button" class="ecd-btn" id="ecd-reset-btn">重置</button>
          <button type="button" class="ecd-btn" id="ecd-fs-btn">⛶ 全屏</button>
        </div>

        <div class="ecd-sec">
          <div class="ecd-sec-title">快捷设置</div>
          <div class="ecd-presets" id="ecd-presets">
            ${PRESETS.map((p, i) => `<button type="button" class="ecd-chip${i === 0 ? ' on' : ''}" data-sec="${p.sec}">${p.label}</button>`).join('')}
          </div>
        </div>

        <div class="ecd-sec">
          <div class="ecd-sec-title">自定义时间</div>
          <div class="ecd-setter">
            <div class="ecd-unit">
              <span class="ecd-unit-label">时</span>
              <div class="ecd-stepper">
                <button type="button" class="ecd-step" data-unit="h" data-d="-1">−</button>
                <input class="ecd-num" id="ecd-h" inputmode="numeric" maxlength="2" value="00" aria-label="小时">
                <button type="button" class="ecd-step" data-unit="h" data-d="1">+</button>
              </div>
            </div>
            <div class="ecd-unit">
              <span class="ecd-unit-label">分</span>
              <div class="ecd-stepper">
                <button type="button" class="ecd-step" data-unit="m" data-d="-1">−</button>
                <input class="ecd-num" id="ecd-m" inputmode="numeric" maxlength="2" value="05" aria-label="分钟">
                <button type="button" class="ecd-step" data-unit="m" data-d="1">+</button>
              </div>
            </div>
            <div class="ecd-unit">
              <span class="ecd-unit-label">秒</span>
              <div class="ecd-stepper">
                <button type="button" class="ecd-step" data-unit="s" data-d="-1">−</button>
                <input class="ecd-num" id="ecd-s" inputmode="numeric" maxlength="2" value="00" aria-label="秒">
                <button type="button" class="ecd-step" data-unit="s" data-d="1">+</button>
              </div>
            </div>
          </div>
        </div>

        <div class="ecd-sec">
          <div class="ecd-sec-title">考试安排 · 按起止时间自动倒计时</div>
          <div class="ecd-exam-grid">
            <div class="ecd-field full">
              <label for="ecd-es-subject">考试科目（可选）</label>
              <input class="ecd-input" id="ecd-es-subject" maxlength="16" placeholder="如：数学（可留空）">
            </div>
            <div class="ecd-field">
              <label for="ecd-es-start">开始时间</label>
              <input class="ecd-input" id="ecd-es-start" type="time" value="09:00">
            </div>
            <div class="ecd-field">
              <label for="ecd-es-end">结束时间</label>
              <input class="ecd-input" id="ecd-es-end" type="time" value="11:00">
            </div>
            <div class="ecd-field full">
              <label for="ecd-es-slogan">全屏顶部标语（各班可自定义）</label>
              <input class="ecd-input" id="ecd-es-slogan" maxlength="32" placeholder="如：高二(5)班考试加油！">
            </div>
          </div>
          <div class="ecd-exam-foot">
            <span class="ecd-dur">考试时长：<b id="ecd-es-dur">02:00:00</b></span>
            <button type="button" class="ecd-apply-btn" id="ecd-es-start-btn">✓ 确定并开始倒计时</button>
          </div>
        </div>

        <div class="ecd-sec">
          <div class="ecd-sw-list">
            <label class="ecd-sw">
              <span>提示音</span>
              <input type="checkbox" id="ecd-sound-sw" ${state.sound ? 'checked' : ''}>
            </label>
            <label class="ecd-sw">
              <span>到点自动进全屏</span>
              <input type="checkbox" id="ecd-full-sw" ${state.autoFull ? 'checked' : ''}>
            </label>
            <label class="ecd-sw">
              <span>🎓 高考15分钟提醒<small>剩余15分钟时响铃播报</small></span>
              <input type="checkbox" id="ecd-exam15-sw" ${state.exam15 ? 'checked' : ''}>
            </label>
          </div>
        </div>

        <div class="ecd-sec">
          <div class="ecd-sec-title">数字颜色</div>
          <div class="ecd-colors" id="ecd-colors">
            ${COLOR_THEMES.map((c) => `<button type="button" class="ecd-cdot${c.id === state.colorId ? ' on' : ''}" data-c="${c.id}" title="${c.name}" aria-label="${c.name}" style="background:${c.grad}"></button>`).join('')}
          </div>
        </div>
      </div>
    </div>
  `;

  // 全屏大屏和 15 分钟提醒横幅挂在 body 上，保证全屏覆盖不受父容器限制
  const toast = document.createElement('div');
  toast.className = 'ecd-exam-toast';
  toast.id = 'ecd-exam-toast';
  toast.textContent = '🎓 距离考试结束还有 15 分钟，请把握答题时间并核对答题卡！';
  document.body.appendChild(toast);

  const fsOverlay = document.createElement('div');
  fsOverlay.className = 'ecd-fs-overlay';
  fsOverlay.id = 'ecd-fs-overlay';
  fsOverlay.innerHTML = `
    <div class="ecd-fs-top">
      <div class="ecd-fs-brand">考试倒计时</div>
      <div class="ecd-fs-slogan" id="ecd-fs-slogan"></div>
      <div class="ecd-fs-status" id="ecd-fs-status">准备就绪</div>
    </div>
    <div class="ecd-fs-center">
      <div class="ecd-fs-subject" id="ecd-fs-subject">剩余时间</div>
      <div class="ecd-fs-time" id="ecd-fs-time">00:05:00</div>
      <div class="ecd-fs-progress"><div class="ecd-fs-bar" id="ecd-fs-bar"></div></div>
    </div>
    <div class="ecd-fs-bottom">
      <div class="ecd-fs-actions">
        <button type="button" class="ecd-fs-btn" id="ecd-fs-toggle">▶ 开始</button>
        <button type="button" class="ecd-fs-btn" id="ecd-fs-reset">重置</button>
      </div>
      <button type="button" class="ecd-fs-btn" id="ecd-fs-exit">退出全屏 Esc</button>
    </div>
  `;
  document.body.appendChild(fsOverlay);

  const $ = (sel) => container.querySelector(sel);
  const root = $('#ecd-root');
  const card = $('#ecd-card');
  const statusEl = $('#ecd-status');
  const statusText = $('#ecd-status-text');
  const timeEl = $('#ecd-time');
  const dialLabel = $('#ecd-dial-label');
  const barEl = $('#ecd-bar');
  const mainBtn = $('#ecd-main-btn');
  const hIn = $('#ecd-h');
  const mIn = $('#ecd-m');
  const sIn = $('#ecd-s');
  const esSubject = $('#ecd-es-subject');
  const esStart = $('#ecd-es-start');
  const esEnd = $('#ecd-es-end');
  const esSlogan = $('#ecd-es-slogan');
  const esDur = $('#ecd-es-dur');

  const fsSlogan = fsOverlay.querySelector('#ecd-fs-slogan');
  const fsStatus = fsOverlay.querySelector('#ecd-fs-status');
  const fsSubject = fsOverlay.querySelector('#ecd-fs-subject');
  const fsTime = fsOverlay.querySelector('#ecd-fs-time');
  const fsBar = fsOverlay.querySelector('#ecd-fs-bar');
  const fsToggle = fsOverlay.querySelector('#ecd-fs-toggle');

  esSubject.value = state.subject;
  esSlogan.value = state.slogan;

  function applyColor(id) {
    const theme = COLOR_THEMES.find((c) => c.id === id) || COLOR_THEMES[4];
    state.colorId = theme.id;
    root.style.setProperty('--ecd-cdgrad', theme.grad);
    fsOverlay.style.setProperty('--ecd-cdgrad', theme.grad);
    container.querySelectorAll('.ecd-cdot').forEach((b) => b.classList.toggle('on', b.dataset.c === theme.id));
    savePrefs({ colorId: theme.id });
  }

  function syncInputsFromTotal() {
    const s = state.totalSec;
    hIn.value = pad2(Math.floor(s / 3600));
    mIn.value = pad2(Math.floor((s % 3600) / 60));
    sIn.value = pad2(s % 60);
    container.querySelectorAll('.ecd-chip').forEach((c) => c.classList.toggle('on', Number(c.dataset.sec) === s));
  }

  function setInputsDisabled(disabled) {
    [hIn, mIn, sIn].forEach((el) => { el.disabled = disabled; });
    container.querySelectorAll('.ecd-step').forEach((el) => { el.disabled = disabled; });
  }

  function show15MinToast() {
    toast.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => toast.classList.remove('show'), 8000);
  }

  function render() {
    const text = fmtHMS(state.leftSec);
    timeEl.textContent = text;
    fsTime.textContent = text;

    const label = state.subject ? state.subject : '剩余时间';
    dialLabel.textContent = label;
    fsSubject.textContent = label;
    fsSlogan.textContent = state.slogan || '沉着应考，全力以赴！考试加油！';

    const ratio = state.totalSec > 0 ? Math.max(0, Math.min(1, state.leftSec / state.totalSec)) : 0;
    barEl.style.strokeDashoffset = String((CIRCUMFERENCE * (1 - ratio)).toFixed(3));
    fsBar.style.width = `${(ratio * 100).toFixed(2)}%`;

    const warn = state.running && state.leftSec > 0 && state.leftSec <= 10;
    timeEl.classList.toggle('warn', warn);
    fsTime.classList.toggle('warn', warn);

    card.classList.toggle('done', state.done);
    card.classList.toggle('ring', state.done);

    statusEl.className = 'ecd-status'
      + (state.running ? ' running' : state.paused ? ' paused' : state.done ? ' done' : '');
    const stText = state.running ? '倒计时中' : state.paused ? '已暂停' : state.done ? '考试结束' : '准备就绪';
    statusText.textContent = stText;
    fsStatus.textContent = stText;

    if (state.done) {
      mainBtn.textContent = '↻ 再来一次';
      mainBtn.classList.remove('pause');
      fsToggle.textContent = '↻ 再来一次';
    } else if (state.running) {
      mainBtn.textContent = '❚❚ 暂停';
      mainBtn.classList.add('pause');
      fsToggle.textContent = '❚❚ 暂停';
    } else if (state.paused) {
      mainBtn.textContent = '▶ 继续';
      mainBtn.classList.remove('pause');
      fsToggle.textContent = '▶ 继续';
    } else {
      mainBtn.textContent = '▶ 开始';
      mainBtn.classList.remove('pause');
      fsToggle.textContent = '▶ 开始';
    }

    setInputsDisabled(state.running);
    if (state.running) {
      document.title = state.subject
        ? `${text} · ${state.subject} · 考试倒计时`
        : `${text} · 考试倒计时`;
    } else {
      document.title = state.origTitle;
    }
  }

  function stopTick() {
    if (state.timer) {
      clearInterval(state.timer);
      state.timer = null;
    }
  }

  function finish() {
    stopTick();
    state.running = false;
    state.paused = false;
    state.done = true;
    state.leftSec = 0;
    render();
    if (state.sound) {
      playBell('end');
      speakNotice('考试结束，请停止作答');
    }
    if (state.autoFull) openFullscreen();
  }

  function tick() {
    const rem = Math.ceil((state.endAt - Date.now()) / 1000);
    if (rem <= 0) {
      finish();
      return;
    }
    state.leftSec = rem;
    if (state.exam15 && !state.warned15 && state.totalSec > 900 && rem <= 900) {
      state.warned15 = true;
      show15MinToast();
      if (state.sound) {
        playBell('warn15');
        speakNotice('距离考试结束还有十五分钟，请把握时间');
      }
    }
    render();
  }

  function start() {
    if (state.totalSec <= 0) return;
    if (state.done || state.leftSec <= 0) {
      state.leftSec = state.totalSec;
      state.done = false;
      state.warned15 = false;
    }
    state.running = true;
    state.paused = false;
    state.endAt = Date.now() + state.leftSec * 1000;
    stopTick();
    state.timer = setInterval(tick, 250);
    render();
  }

  function pause() {
    if (!state.running) return;
    stopTick();
    state.leftSec = Math.max(0, Math.ceil((state.endAt - Date.now()) / 1000));
    state.running = false;
    state.paused = true;
    render();
  }

  function reset() {
    stopTick();
    state.running = false;
    state.paused = false;
    state.done = false;
    state.warned15 = false;
    state.leftSec = state.totalSec;
    render();
  }

  function setDuration(sec) {
    const clean = Math.max(1, Math.min(99 * 3600 + 59 * 60 + 59, Math.floor(sec)));
    stopTick();
    state.totalSec = clean;
    state.leftSec = clean;
    state.running = false;
    state.paused = false;
    state.done = false;
    state.warned15 = false;
    syncInputsFromTotal();
    render();
  }

  function readCustomInputs() {
    const h = Math.max(0, Math.min(99, parseInt(hIn.value, 10) || 0));
    const m = Math.max(0, Math.min(59, parseInt(mIn.value, 10) || 0));
    const s = Math.max(0, Math.min(59, parseInt(sIn.value, 10) || 0));
    setDuration(h * 3600 + m * 60 + s || 60);
  }

  function openFullscreen() {
    fsOverlay.classList.add('show');
    try { document.documentElement.requestFullscreen?.().catch?.(() => {}); } catch {}
  }

  function closeFullscreen() {
    fsOverlay.classList.remove('show');
    try { if (document.fullscreenElement) document.exitFullscreen?.().catch?.(() => {}); } catch {}
  }

  // 事件绑定
  $('#ecd-theme-btn').onclick = () => {
    state.theme = state.theme === 'dark' ? 'light' : 'dark';
    root.setAttribute('data-ecd-theme', state.theme);
    savePrefs({ theme: state.theme });
  };

  mainBtn.onclick = () => (state.running ? pause() : start());
  $('#ecd-reset-btn').onclick = reset;
  $('#ecd-fs-btn').onclick = openFullscreen;

  fsToggle.onclick = () => (state.running ? pause() : start());
  fsOverlay.querySelector('#ecd-fs-reset').onclick = reset;
  fsOverlay.querySelector('#ecd-fs-exit').onclick = closeFullscreen;

  $('#ecd-presets').onclick = (e) => {
    const btn = e.target.closest('[data-sec]');
    if (!btn) return;
    setDuration(Number(btn.dataset.sec));
  };

  container.querySelectorAll('.ecd-step').forEach((btn) => {
    btn.onclick = () => {
      if (state.running) return;
      const unit = btn.dataset.unit;
      const delta = Number(btn.dataset.d);
      const map = { h: [hIn, 99], m: [mIn, 59], s: [sIn, 59] };
      const [el, max] = map[unit];
      let val = (parseInt(el.value, 10) || 0) + delta;
      if (val < 0) val = max;
      if (val > max) val = 0;
      el.value = pad2(val);
      readCustomInputs();
    };
  });

  [hIn, mIn, sIn].forEach((el) => {
    el.onchange = readCustomInputs;
  });

  const updateExamDur = () => {
    esDur.textContent = fmtHMS(parseTimeRangeSec(esStart.value, esEnd.value));
  };
  esStart.oninput = updateExamDur;
  esEnd.oninput = updateExamDur;
  esSlogan.oninput = () => {
    state.slogan = esSlogan.value.trim();
    savePrefs({ slogan: state.slogan });
    render();
  };
  $('#ecd-es-start-btn').onclick = () => {
    state.subject = esSubject.value.trim();
    state.slogan = esSlogan.value.trim();
    savePrefs({ subject: state.subject, slogan: state.slogan });
    const sec = parseTimeRangeSec(esStart.value, esEnd.value);
    if (sec > 0) {
      setDuration(sec);
      start();
    }
  };

  $('#ecd-sound-sw').onchange = (e) => {
    state.sound = e.target.checked;
    savePrefs({ sound: state.sound });
  };
  $('#ecd-full-sw').onchange = (e) => {
    state.autoFull = e.target.checked;
    savePrefs({ autoFull: state.autoFull });
  };
  $('#ecd-exam15-sw').onchange = (e) => {
    state.exam15 = e.target.checked;
    savePrefs({ exam15: state.exam15 });
  };

  $('#ecd-colors').onclick = (e) => {
    const btn = e.target.closest('[data-c]');
    if (!btn) return;
    applyColor(btn.dataset.c);
  };

  const onKeyDown = (e) => {
    const tag = (e.target?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || e.target?.isContentEditable) return;
    if (e.code === 'Space') {
      e.preventDefault();
      state.running ? pause() : start();
    } else if (e.key === 'r' || e.key === 'R') {
      reset();
    } else if (e.key === 'f' || e.key === 'F') {
      fsOverlay.classList.contains('show') ? closeFullscreen() : openFullscreen();
    } else if (e.key === 'Escape' && fsOverlay.classList.contains('show')) {
      closeFullscreen();
    }
  };
  window.addEventListener('keydown', onKeyDown);

  applyColor(state.colorId);
  syncInputsFromTotal();
  updateExamDur();
  render();

  return function unmount() {
    stopTick();
    window.removeEventListener('keydown', onKeyDown);
    document.title = state.origTitle;
    toast.remove();
    fsOverlay.remove();
  };
}
