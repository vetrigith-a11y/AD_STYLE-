/*
 * Lightweight synthesized UI sound effects via Web Audio API.
 * Zero external audio assets, zero latency, unlocked automatically on first user gesture.
 */

const STORAGE_KEY = "adstyle_ui_sound";
let ctx = null;
let lastClickAt = 0;

export function isUiSoundEnabled() {
  try {
    return localStorage.getItem(STORAGE_KEY) !== "off";
  } catch {
    return true;
  }
}

export function setUiSoundEnabled(enabled) {
  try {
    localStorage.setItem(STORAGE_KEY, enabled ? "on" : "off");
  } catch {
    // ignore storage quota errors
  }
}

function audioCtx() {
  if (typeof window === "undefined" || !isUiSoundEnabled()) return null;
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass) return null;
  if (!ctx) ctx = new AudioContextClass();
  if (ctx.state === "suspended") ctx.resume().catch(() => {});
  return ctx;
}

function tone(c, { freq, endFreq, start, dur, gain, type = "triangle" }) {
  const osc = c.createOscillator();
  const amp = c.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, start);
  if (endFreq && endFreq !== freq) {
    osc.frequency.exponentialRampToValueAtTime(endFreq, start + dur);
  }
  amp.gain.setValueAtTime(0.0001, start);
  amp.gain.linearRampToValueAtTime(gain, start + 0.005);
  amp.gain.exponentialRampToValueAtTime(0.0001, start + dur);
  osc.connect(amp);
  amp.connect(c.destination);
  osc.start(start);
  osc.stop(start + dur + 0.02);
}

/** Crisp tactile micro-click played on every button press across the Admin Dashboard. */
export function playClick() {
  const nowMs = performance.now();
  if (nowMs - lastClickAt < 45) return;
  lastClickAt = nowMs;
  const c = audioCtx();
  if (!c) return;
  const t = c.currentTime;
  tone(c, { freq: 720, endFreq: 310, start: t, dur: 0.042, gain: 0.06, type: "triangle" });
  tone(c, { freq: 1450, endFreq: 880, start: t, dur: 0.018, gain: 0.025, type: "sine" });
}

/** Distinct switch snap for Visible/Hidden and Toggle switches. */
export function playToggle(on) {
  const c = audioCtx();
  if (!c) return;
  const t = c.currentTime;
  if (on) {
    tone(c, { freq: 520, endFreq: 780, start: t, dur: 0.065, gain: 0.075, type: "triangle" });
  } else {
    tone(c, { freq: 540, endFreq: 310, start: t, dur: 0.07, gain: 0.065, type: "triangle" });
  }
}

/** Clean crystalline two-note tick chime after Publish / Upload / Save / Visible confirmation. */
export function playSuccess() {
  const c = audioCtx();
  if (!c) return;
  const t = c.currentTime;
  tone(c, { freq: 920, endFreq: 980, start: t, dur: 0.075, gain: 0.085, type: "sine" });
  tone(c, { freq: 1380, endFreq: 1420, start: t + 0.068, dur: 0.14, gain: 0.09, type: "sine" });
}

/** Firm confirming pop when a Hold-to-delete action completes. */
export function playDelete() {
  const c = audioCtx();
  if (!c) return;
  const t = c.currentTime;
  tone(c, { freq: 260, endFreq: 110, start: t, dur: 0.12, gain: 0.095, type: "triangle" });
  tone(c, { freq: 190, endFreq: 90, start: t + 0.055, dur: 0.09, gain: 0.05, type: "sine" });
}

/** Soft muted double-tap on action failure. */
export function playError() {
  const c = audioCtx();
  if (!c) return;
  const t = c.currentTime;
  tone(c, { freq: 290, endFreq: 210, start: t, dur: 0.08, gain: 0.06, type: "triangle" });
  tone(c, { freq: 230, endFreq: 165, start: t + 0.09, dur: 0.11, gain: 0.055, type: "triangle" });
}

let installed = false;

/** Installs global delegated click sound + tactile press pulse on all admin interactive controls. */
export function installGlobalUiFeedback() {
  if (installed || typeof document === "undefined") return;
  installed = true;

  document.addEventListener("pointerdown", (event) => {
    const target = event.target?.closest?.("button:not(:disabled), [role='button'], [role='switch'], [role='tab'], a[href]");
    if (!target || target.dataset.uiSound === "none") return;
    if (target.dataset.uiSound !== "custom") playClick();
    target.classList.remove("ui-tap-pulse");
    // Force reflow so rapid repeat clicks replay the tactile pulse cleanly.
    void target.offsetWidth;
    target.classList.add("ui-tap-pulse");
    clearTimeout(target._tapPulseTimer);
    target._tapPulseTimer = setTimeout(() => target.classList.remove("ui-tap-pulse"), 260);
  }, { passive: true, capture: true });
}
