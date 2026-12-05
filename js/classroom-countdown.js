import { ls, pad2 } from './core.js';
import { activeAccountId } from './localdb.js';
import { onViewLeave } from './ui.js';

const MAX_SECONDS = 99 * 60 + 59;
const DEFAULT_SECONDS = 5 * 60;

export function renderClassroomCountdown(box) {
  const key = 'classroom_countdown:' + activeAccountId();
  let { duration, remaining, deadline } = ls.get(key, null) || {};
  if (!Number.isInteger(duration) || duration < 1 || duration > MAX_SECONDS) {
    duration = DEFAULT_SECONDS;
    remaining = null;
    deadline = null;
  }

  box.innerHTML = `
    <form class="card card-pad classroom-countdown" aria-label="课堂倒计时">
      <div class="classroom-countdown-time" role="timer" aria-label="剩余时间">00:00</div>
      <div class="classroom-countdown-status muted" role="status"></div>
      <div class="row wrap classroom-countdown-fields">
        <label class="field"><span class="field-label">分钟</span>
          <input class="input" name="minutes" type="number" inputmode="numeric" min="0" max="99" step="1" required>
        </label>
        <label class="field"><span class="field-label">秒钟</span>
          <input class="input" name="seconds" type="number" inputmode="numeric" min="0" max="59" step="1" required>
        </label>
      </div>
      <div class="row wrap classroom-countdown-actions">
        <button class="btn primary" type="submit">开始</button>
        <button class="btn ghost" type="button" data-reset>重置</button>
      </div>
    </form>`;

  const form = box.querySelector('form');
  const minutes = form.elements.minutes;
  const seconds = form.elements.seconds;
  const time = form.querySelector('[role="timer"]');
  const status = form.querySelector('[role="status"]');
  const toggle = form.querySelector('[type="submit"]');
  let interval;

  const save = () => ls.set(key, { duration, remaining, deadline });
  const setFields = () => {
    minutes.value = Math.floor(duration / 60);
    seconds.value = duration % 60;
  };
  const paint = () => {
    if (deadline && deadline <= Date.now()) {
      deadline = null;
      remaining = 0;
      clearInterval(interval);
      save();
    }
    const ms = deadline ? deadline - Date.now() : remaining ?? duration * 1000;
    const total = Math.max(0, Math.ceil(ms / 1000));
    const label = `${pad2(Math.floor(total / 60))}:${pad2(total % 60)}`;
    if (time.textContent !== label) time.textContent = label;
    const message = deadline ? '计时中' : remaining === 0 ? '时间到' : remaining ? '已暂停' : '准备开始';
    if (status.textContent !== message) status.textContent = message;
    status.classList.toggle('classroom-countdown-complete', remaining === 0);
    const buttonLabel = deadline ? '暂停' : remaining ? '继续' : '开始';
    if (toggle.textContent !== buttonLabel) toggle.textContent = buttonLabel;
    minutes.disabled = seconds.disabled = Boolean(deadline || remaining);
  };

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const now = Date.now();
    if (deadline) {
      remaining = Math.max(0, deadline - now);
      deadline = null;
      clearInterval(interval);
    } else {
      const ms = remaining || duration * 1000;
      deadline = now + ms;
      remaining = null;
      interval = setInterval(paint, 200);
    }
    save();
    paint();
  });

  form.addEventListener('input', () => {
    const value = minutes.valueAsNumber * 60 + seconds.valueAsNumber;
    seconds.setCustomValidity(value === 0 ? '请设置大于 0 秒的时长' : '');
    if (!minutes.validity.valid || !seconds.validity.valid) return;
    duration = value;
    remaining = null;
    save();
    paint();
  });

  form.querySelector('[data-reset]').addEventListener('click', () => {
    clearInterval(interval);
    deadline = null;
    remaining = null;
    seconds.setCustomValidity('');
    setFields();
    save();
    paint();
  });

  setFields();
  paint();
  if (deadline) interval = setInterval(paint, 200);
  onViewLeave(() => clearInterval(interval));
}
