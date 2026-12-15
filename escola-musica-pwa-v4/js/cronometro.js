import { showToast } from './supabase-client.js';

let audioCtx = null;
let alarmLoopId = null;

function ensureAudioContext() {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  if (!audioCtx) {
    audioCtx = new Ctx();
  }
  if (audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

function playChimeOnce() {
  const ctx = ensureAudioContext();
  if (!ctx) return;

  const notes = [523.25, 659.25, 783.99, 1046.5];
  const now = ctx.currentTime;

  notes.forEach((freq, idx) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, now + idx * 0.11);

    gain.gain.setValueAtTime(0.001, now + idx * 0.11);
    gain.gain.exponentialRampToValueAtTime(0.22, now + idx * 0.11 + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.11 + 0.42);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now + idx * 0.11);
    osc.stop(now + idx * 0.11 + 0.45);
  });
}

function formatStopwatch(ms) {
  const totalSec = Math.floor(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  const tenths = Math.floor((ms % 1000) / 100);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${tenths}`;
}

function formatCountdown(ms) {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function initPracticeTimer(containerId) {
  const root = document.getElementById(containerId);
  if (!root) return;

  const state = {
    mode: 'countdown', // 'stopwatch' | 'countdown'
    collapsed: false,
    running: false,
    swElapsedMs: 0,
    swLastTick: 0,
    laps: [],
    cdDurationMs: 10 * 60 * 1000,
    cdRemainingMs: 10 * 60 * 1000,
    cdLastTick: 0,
    alarmTime: '', // HH:MM
    alarmTriggeredMinute: '',
    ringing: false,
    rafId: null,
  };

  root.innerHTML = `
    <div id="${containerId}-box" class="practice-timer">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-center gap-2">
          <span style="font-size: 1.15rem;">⏱️</span>
          <div>
            <div class="text-sm font-bold">Cronômetro & Alarme de Prática</div>
            <div class="text-xs" style="opacity: 0.8;">Controle seu tempo de estudo e receba um aviso sonoro</div>
          </div>
        </div>
        <div class="flex items-center gap-2">
          <button type="button" class="timer-pill-btn is-active" data-timer-mode="countdown">Temporizador / Alarme</button>
          <button type="button" class="timer-pill-btn" data-timer-mode="stopwatch">Cronômetro</button>
          <button type="button" class="timer-pill-btn" data-timer-toggle>Ocultar</button>
        </div>
      </div>

      <div id="${containerId}-body" class="mt-4 flex flex-wrap items-center justify-between gap-4">
        <div>
          <div id="${containerId}-display" class="timer-display">10:00</div>
          <div id="${containerId}-status" class="text-xs mt-1" style="opacity: 0.82;">Pronto para iniciar</div>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <button type="button" class="btn btn-sm" style="background: #fff; color: var(--brand-800);" data-timer-start>
            ▶ Iniciar
          </button>
          <button type="button" class="timer-pill-btn" data-timer-reset>↺ Zerar</button>
          <button type="button" class="timer-pill-btn hidden" data-timer-lap>🏁 Volta</button>
          <button type="button" class="timer-pill-btn" data-timer-test>🔔 Testar Som</button>
          <button type="button" class="btn btn-sm hidden" style="background: #fff; color: #be123c;" data-timer-stop-alarm>
            🔇 Parar Alarme
          </button>
        </div>
      </div>

      <div id="${containerId}-cd-controls" class="mt-3 flex flex-wrap items-center gap-2">
        <span class="text-xs" style="opacity: 0.82;">Tempo rápido:</span>
        <button type="button" class="timer-pill-btn" data-preset-min="5">5 min</button>
        <button type="button" class="timer-pill-btn is-active" data-preset-min="10">10 min</button>
        <button type="button" class="timer-pill-btn" data-preset-min="15">15 min</button>
        <button type="button" class="timer-pill-btn" data-preset-min="20">20 min</button>
        <button type="button" class="timer-pill-btn" data-preset-min="30">30 min</button>

        <div class="flex items-center gap-1" style="margin-left: auto;">
          <label class="text-xs" for="${containerId}-custom-min" style="opacity: 0.85;">Min:</label>
          <input
            id="${containerId}-custom-min"
            type="number"
            min="1"
            max="180"
            value="10"
            class="timer-input"
            style="width: 4rem;"
          />
          <label class="text-xs" for="${containerId}-alarm-clock" style="opacity: 0.85; margin-left: 0.5rem;">Alarme às:</label>
          <input
            id="${containerId}-alarm-clock"
            type="time"
            class="timer-input"
            title="Tocar alarme neste horário"
          />
        </div>
      </div>

      <div id="${containerId}-laps" class="mt-3 hidden text-xs" style="opacity: 0.9;"></div>
    </div>
  `;

  const boxEl = document.getElementById(`${containerId}-box`);
  const bodyEl = document.getElementById(`${containerId}-body`);
  const cdControlsEl = document.getElementById(`${containerId}-cd-controls`);
  const displayEl = document.getElementById(`${containerId}-display`);
  const statusEl = document.getElementById(`${containerId}-status`);
  const lapsEl = document.getElementById(`${containerId}-laps`);
  const startBtn = root.querySelector('[data-timer-start]');
  const lapBtn = root.querySelector('[data-timer-lap]');
  const stopAlarmBtn = root.querySelector('[data-timer-stop-alarm]');
  const customMinInput = document.getElementById(`${containerId}-custom-min`);
  const alarmClockInput = document.getElementById(`${containerId}-alarm-clock`);

  function stopAlarm() {
    state.ringing = false;
    boxEl.classList.remove('is-ringing');
    stopAlarmBtn.classList.add('hidden');
    if (alarmLoopId) {
      clearInterval(alarmLoopId);
      alarmLoopId = null;
    }
    updateDisplay();
  }

  function triggerAlarm(reason) {
    stopAlarm();
    state.ringing = true;
    boxEl.classList.add('is-ringing');
    stopAlarmBtn.classList.remove('hidden');
    statusEl.textContent = reason;
    showToast(`⏰ ${reason}`, 'info');

    playChimeOnce();
    let rings = 1;
    alarmLoopId = setInterval(() => {
      if (!state.ringing || rings >= 12) {
        clearInterval(alarmLoopId);
        alarmLoopId = null;
        return;
      }
      playChimeOnce();
      rings += 1;
    }, 2200);
  }

  function updateDisplay() {
    if (state.mode === 'stopwatch') {
      displayEl.textContent = formatStopwatch(state.swElapsedMs);
      if (!state.ringing) {
        statusEl.textContent = state.running ? 'Cronômetro em andamento...' : 'Cronômetro pausado';
      }
    } else {
      displayEl.textContent = formatCountdown(state.cdRemainingMs);
      if (!state.ringing) {
        const alarmTxt = state.alarmTime ? ` • Alarme às ${state.alarmTime}` : '';
        statusEl.textContent = state.running
          ? `Contagem regressiva ativa${alarmTxt}`
          : `Pronto${alarmTxt}`;
      }
    }
    startBtn.textContent = state.running ? '⏸ Pausar' : '▶ Iniciar';
  }

  function renderLaps() {
    if (state.mode !== 'stopwatch' || state.laps.length === 0) {
      lapsEl.classList.add('hidden');
      lapsEl.innerHTML = '';
      return;
    }
    lapsEl.classList.remove('hidden');
    lapsEl.innerHTML = `
      <div class="flex flex-wrap gap-2">
        ${state.laps
          .slice(0, 6)
          .map((lap, idx) => `<span class="timer-pill-btn">#${state.laps.length - idx}: ${lap}</span>`)
          .join('')}
      </div>`;
  }

  function tick() {
    if (!state.running) return;
    const now = performance.now();

    if (state.mode === 'stopwatch') {
      state.swElapsedMs += now - state.swLastTick;
      state.swLastTick = now;
    } else {
      state.cdRemainingMs -= now - state.cdLastTick;
      state.cdLastTick = now;
      if (state.cdRemainingMs <= 0) {
        state.cdRemainingMs = 0;
        state.running = false;
        updateDisplay();
        triggerAlarm('Tempo de prática concluído!');
        return;
      }
    }

    updateDisplay();
    state.rafId = requestAnimationFrame(tick);
  }

  // Checagem de alarme por horário a cada segundo
  setInterval(() => {
    if (!state.alarmTime) return;
    const d = new Date();
    const hhmm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    if (hhmm === state.alarmTime && state.alarmTriggeredMinute !== hhmm) {
      state.alarmTriggeredMinute = hhmm;
      triggerAlarm(`Alarme das ${hhmm} disparado!`);
    }
  }, 1000);

  root.addEventListener('click', (e) => {
    const toggleBtn = e.target.closest('[data-timer-toggle]');
    if (toggleBtn) {
      state.collapsed = !state.collapsed;
      bodyEl.classList.toggle('hidden', state.collapsed);
      cdControlsEl.classList.toggle('hidden', state.collapsed || state.mode !== 'countdown');
      if (state.collapsed) lapsEl.classList.add('hidden');
      else renderLaps();
      toggleBtn.textContent = state.collapsed ? 'Abrir' : 'Ocultar';
      return;
    }

    const modeBtn = e.target.closest('[data-timer-mode]');
    if (modeBtn) {
      const nextMode = modeBtn.dataset.timerMode;
      if (nextMode === state.mode) return;
      state.running = false;
      if (state.rafId) cancelAnimationFrame(state.rafId);
      state.mode = nextMode;
      root.querySelectorAll('[data-timer-mode]').forEach((b) =>
        b.classList.toggle('is-active', b === modeBtn)
      );
      cdControlsEl.classList.toggle('hidden', state.collapsed || nextMode !== 'countdown');
      lapBtn.classList.toggle('hidden', nextMode !== 'stopwatch');
      renderLaps();
      updateDisplay();
      return;
    }

    if (e.target.closest('[data-timer-start]')) {
      ensureAudioContext();
      if (state.ringing) stopAlarm();

      if (state.running) {
        state.running = false;
        if (state.rafId) cancelAnimationFrame(state.rafId);
      } else {
        if (state.mode === 'countdown' && state.cdRemainingMs <= 0) {
          state.cdRemainingMs = state.cdDurationMs;
        }
        state.running = true;
        const now = performance.now();
        state.swLastTick = now;
        state.cdLastTick = now;
        state.rafId = requestAnimationFrame(tick);
      }
      updateDisplay();
      return;
    }

    if (e.target.closest('[data-timer-reset]')) {
      state.running = false;
      if (state.rafId) cancelAnimationFrame(state.rafId);
      stopAlarm();
      if (state.mode === 'stopwatch') {
        state.swElapsedMs = 0;
        state.laps = [];
        renderLaps();
      } else {
        state.cdRemainingMs = state.cdDurationMs;
      }
      updateDisplay();
      return;
    }

    if (e.target.closest('[data-timer-lap]')) {
      state.laps.unshift(formatStopwatch(state.swElapsedMs));
      renderLaps();
      return;
    }

    if (e.target.closest('[data-timer-test]')) {
      ensureAudioContext();
      playChimeOnce();
      showToast('Som de alarme testado!', 'info');
      return;
    }

    if (e.target.closest('[data-timer-stop-alarm]')) {
      stopAlarm();
      return;
    }

    const presetBtn = e.target.closest('[data-preset-min]');
    if (presetBtn) {
      const mins = Number(presetBtn.dataset.presetMin);
      state.running = false;
      if (state.rafId) cancelAnimationFrame(state.rafId);
      stopAlarm();
      state.cdDurationMs = mins * 60 * 1000;
      state.cdRemainingMs = state.cdDurationMs;
      customMinInput.value = String(mins);
      root.querySelectorAll('[data-preset-min]').forEach((b) =>
        b.classList.toggle('is-active', b === presetBtn)
      );
      updateDisplay();
    }
  });

  customMinInput?.addEventListener('change', () => {
    const mins = Math.max(1, Math.min(180, Number(customMinInput.value || 10)));
    customMinInput.value = String(mins);
    state.running = false;
    if (state.rafId) cancelAnimationFrame(state.rafId);
    state.cdDurationMs = mins * 60 * 1000;
    state.cdRemainingMs = state.cdDurationMs;
    root.querySelectorAll('[data-preset-min]').forEach((b) =>
      b.classList.toggle('is-active', Number(b.dataset.presetMin) === mins)
    );
    updateDisplay();
  });

  alarmClockInput?.addEventListener('change', () => {
    state.alarmTime = alarmClockInput.value;
    state.alarmTriggeredMinute = '';
    if (state.alarmTime) {
      ensureAudioContext();
      showToast(`Alarme programado para ${state.alarmTime}.`, 'info');
    }
    updateDisplay();
  });

  updateDisplay();
}
