'use strict';
// Green Room renderer: setup and consent, the live warm-up, and the ready card.
import {
  SmartSpectraSDK, breathingMetrics, MetricType, ValidationCode, SmartSpectraErrorCode,
} from '@smartspectra/node-sdk/renderer';
import { decodeMetrics } from '@smartspectra/node-sdk/messages';
import { normalizeMetrics } from '../core/signals';
import { WarmupSession, DEFAULT_DURATIONS } from '../core/session';
import { guideShape } from '../core/pacer';
import { SignalSimulator } from '../core/simulator';
import { readyCard } from '../core/readyCard';
import { RateMeter, CAMERA_TIERS, TARGET_FPS, cameraConstraints, lowFrameRateMessage, exposureForFps } from '../core/rate';
import { CueSounds } from './audio';
import { drawStage } from './stage';

const $ = (id) => document.getElementById(id);
const qs = new URLSearchParams(location.search);
const QA = qs.get('qa') === '1';
const QA_LIVE = qs.get('qa') === 'live';

// Metric sets to try, richest first. If the key isn't authorised for one,
// Green Room steps down to the next instead of failing the warm-up.
const METRIC_SETS = [
  { name: 'full', metrics: [...breathingMetrics, MetricType.PULSE_RATE, MetricType.HRV, MetricType.TALKING], hrv: true, talking: true },
  { name: 'no-hrv', metrics: [...breathingMetrics, MetricType.PULSE_RATE, MetricType.TALKING], hrv: false, talking: true },
  { name: 'pulse', metrics: [...breathingMetrics, MetricType.PULSE_RATE], hrv: false, talking: false },
  { name: 'breathing', metrics: [...breathingMetrics], hrv: false, talking: false },
];

const PHASES = {
  checkin: { title: 'Check-in', hint: 'Sit comfortably and breathe as you normally would. Green Room is finding your starting point.', say: 'Check-in. Breathe as you normally would.' },
  tide: { title: 'Tide', hint: 'Breathe with the gold wave. It starts at your pace and slows only while you keep up.', say: 'Tide. Breathe with the guide. In while it rises, out while it falls.' },
  rehearse: { title: 'Opening line', hint: '', say: 'Opening line. Say your first lines out loud.' },
  cooldown: { title: 'Cooldown', hint: 'Back to the wave for a few slow breaths while your pulse settles.', say: 'Cooldown. Breathe with the guide again.' },
};

const VALIDATION_TEXT = {
  [ValidationCode.kOk]: ['Good signal', 'ok'],
  [ValidationCode.kNoFaceFound]: ['Looking for your face. Sit facing the camera.', 'warn'],
  [ValidationCode.kMultipleFacesFound]: ['More than one face in view. Make sure you are alone in frame.', 'warn'],
  [ValidationCode.kFaceNotCentered]: ['Move to the middle of the frame.', 'warn'],
  [ValidationCode.kFaceSizeOutOfRange]: ['Adjust your distance from the camera.', 'warn'],
  [ValidationCode.kTooDark]: ['It is too dark. Face a window or a lamp.', 'warn'],
  [ValidationCode.kTooBright]: ['It is too bright behind or on you. Turn away from strong light.', 'warn'],
  [ValidationCode.kChestNotVisible]: ['Sit back a little so your shoulders and upper chest are in view.', 'warn'],
  [ValidationCode.kCameraTuning]: ['Camera is adjusting…', 'warn'],
  [ValidationCode.kFrameRateTooLow]: ['The camera frame rate is low. Close other apps using the camera.', 'warn'],
  [ValidationCode.kExcessiveMotion]: ['Try to keep still.', 'warn'],
  [ValidationCode.kFaceTooClose]: ['Lean back a little.', 'warn'],
  [ValidationCode.kFaceTooFar]: ['Move a little closer.', 'warn'],
  [ValidationCode.kFaceTooHigh]: ['Lower the camera or sit up less.', 'warn'],
  [ValidationCode.kFaceTooLow]: ['Raise the camera or sit up a little.', 'warn'],
  [ValidationCode.kFaceNotForward]: ['Face the camera straight on.', 'warn'],
};

const ERROR_TEXT = {
  [SmartSpectraErrorCode.kAuthenticationFailed]: 'SmartSpectra didn’t accept the API key. Check SMARTSPECTRA_API_KEY in your .env file.',
  [SmartSpectraErrorCode.kCreditExhausted]: 'Your SmartSpectra account has no scanning credits left for now. You can still try the simulated rehearsal.',
  [SmartSpectraErrorCode.kNetworkError]: 'Green Room couldn’t reach Presage to check your API key. Check your internet connection and try again.',
  [SmartSpectraErrorCode.kServerError]: 'Presage’s service had a problem. Try again in a minute.',
  [SmartSpectraErrorCode.kInputUnavailable]: 'Green Room couldn’t open your camera. Close other apps that use it and try again.',
  [SmartSpectraErrorCode.kSustainedLowFrameRate]: 'Your camera’s frame rate stayed too low for a reading. Close other apps that use the camera and try again.',
};

const state = {
  config: { apiKey: '', telemetry: false, qa: false },
  mode: null,            // 'live' | 'sim'
  sdk: null,
  setIndex: 0,
  sim: null,
  lastTick: 0,
  speed: 1,
  t0: 0,
  session: null,
  raf: 0,
  latest: { breathing: null, pulse: null, hrv: null },
  talkingNow: false,
  lastCue: null,
  sounds: new CueSounds(),
  stopping: false,
  recorder: null,
  stream: null,          // our own camera stream, handed to the SDK
  cameraTier: 0,         // index into CAMERA_TIERS
  cameraRate: new RateMeter(3),  // frames the camera delivered
  sdkRate: new RateMeter(3),     // frames the SDK accepted
  lastDraw: 0,
};

const clock = () => ((performance.now() - state.t0) / 1000) * state.speed;

// ---------- Setup ----------

// Choices from the last warm-up on this computer (no readings, no key):
// sound cues, recording, name, talk and opening line; never persist consent.
const PREFS_KEY = 'greenroom.prefs.v1';
function restorePrefs() {
  let p = null;
  try { p = JSON.parse(localStorage.getItem(PREFS_KEY) || 'null'); } catch { p = null; }
  if (!p || QA) return;
  // Legacy saved consent cannot authorize the revised disclosure.
  if (typeof p.audio === 'boolean') $('audioCues').checked = p.audio;
  if (typeof p.record === 'boolean') $('recordDemo').checked = p.record;
  if (p.name) $('nameInput').value = p.name;
  if (p.talk) $('talkInput').value = p.talk;
  if (p.line) $('lineInput').value = p.line;
}
function savePrefs() {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify({
      audio: $('audioCues').checked, record: $('recordDemo').checked,
      name: $('nameInput').value.trim(), talk: $('talkInput').value.trim(), line: $('lineInput').value.trim(),
    }));
  } catch { /* storage unavailable; nothing to keep */ }
}

async function init() {
  try { state.config = await window.greenRoom.getConfig(); } catch { /* plain browser preview */ }
  const consent = $('consentCheck');
  const keyFromConfig = !!state.config.apiKey;
  $('keyBox').classList.toggle('hidden', keyFromConfig);
  const hasKey = () => keyFromConfig || $('keyInput').value.trim().length > 0;
  const syncStart = () => {
    $('startLive').disabled = !(consent.checked && hasKey());
    $('keyNote').classList.toggle('hidden', hasKey());
  };
  $('keyNote').textContent = 'Live mode needs your SmartSpectra API key. You can try the simulated rehearsal without one.';
  restorePrefs();
  consent.addEventListener('change', syncStart);
  $('keyInput').addEventListener('input', syncStart);
  syncStart();
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  $('reducedMotion').checked = reduce;

  $('setupForm').addEventListener('submit', (e) => { e.preventDefault(); if (!$('startLive').disabled) begin('live'); });
  $('startSim').addEventListener('click', () => begin('sim'));
  $('stopBtn').addEventListener('click', () => stopAll('Stopped. Your camera is off.'));
  $('doneSpeaking').addEventListener('click', () => {
    if (state.session && state.session.phase === 'rehearse') {
      state.session.finishSpeaking(clock());
      onPhase('cooldown');
    }
  });
  $('again').addEventListener('click', () => showScreen('welcome'));
  $('saveCard').addEventListener('click', saveCardImage);
  $('audioCues').addEventListener('change', () => { state.sounds.enabled = $('audioCues').checked; });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state.session) { e.preventDefault(); stopAll('Stopped. Your camera is off.'); }
    if ((e.key === 'm' || e.key === 'M') && !/INPUT|TEXTAREA/.test(document.activeElement.tagName)) {
      $('audioCues').checked = !$('audioCues').checked;
      state.sounds.enabled = $('audioCues').checked;
      announce(state.sounds.enabled ? 'Sound cues on' : 'Sound cues off');
    }
  });
  window.addEventListener('resize', () => resizeCanvas());

  if (QA_LIVE) {
    // QA only: read the measured rates and drive the low-frame-rate path.
    window.__qa = {
      rates: () => ({ camera: state.cameraRate.rate(performance.now() / 1000), sdk: state.sdkRate.rate(performance.now() / 1000), tier: state.cameraTier, track: state.stream ? state.stream.getVideoTracks()[0].getSettings() : null }),
      failLowFps: () => fail(SmartSpectraErrorCode.kSustainedLowFrameRate, '', true),
      pauseReadings: () => pauseReadings(),
      phase: () => (state.session ? state.session.phase : document.title),
    };
    $('consentCheck').checked = true;
    $('keyInput').value = 'qa-invalid-key';
    $('recordDemo').checked = true;
    $('consentCheck').dispatchEvent(new Event('change'));
    $('consentCheck').dispatchEvent(new Event('change'));
  }
  if (QA) {
    // The QA runner clicks "Try a simulated rehearsal" itself (a real user
    // gesture, needed for the optional screen recording).
    $('nameInput').value = 'Ananya';
    $('talkInput').value = 'Q1 onboarding roadmap review';
    $('audioCues').checked = false;
    $('recordDemo').checked = true;
  }
}

function showScreen(id) {
  for (const s of ['welcome', 'warmup', 'cardScreen']) $(s).classList.toggle('hidden', s !== id);
  if (id === 'welcome') {
    document.title = 'Green Room'; $('modeBadge').classList.add('hidden');
    $('consentCheck').checked = false;
    $('consentCheck').dispatchEvent(new Event('change'));
  }
}

async function begin(mode, { tier = 0 } = {}) {
  if (mode === 'live' && !$('consentCheck').checked) {
    announce('Please read and confirm the live data processing consent first.');
    $('consentCheck').focus();
    return;
  }
  hideError();
  state.cameraTier = tier;
  state.mode = mode;
  state.speed = (mode === 'sim' && QA) || QA_LIVE ? 8 : 1;
  state.readingsPaused = false;
  if (mode === 'live') savePrefs();
  if (mode === 'live' && !state.config.apiKey) {
    state.config.apiKey = $('keyInput').value.trim();
    if ($('rememberKey').checked) { try { await window.greenRoom.saveKey(state.config.apiKey); } catch { /* not saved; still works */ } }
  }
  await startRecording();
  state.sounds.enabled = $('audioCues').checked;
  state.sounds.unlock(); // created on this click so the browser allows sound
  state.latest = { breathing: null, pulse: null, hrv: null };
  state.lastCue = null;
  state.stopping = false;

  $('traceLegend').textContent = mode === 'live' ? 'Your breathing (live)' : 'Simulated breathing';
  const badge = $('modeBadge');
  badge.textContent = mode === 'live' ? 'Live · SmartSpectra' : 'Simulated rehearsal · not your readings';
  badge.className = `badge ${mode === 'live' ? 'live' : 'sim'}`;
  $('simPreview').classList.toggle('hidden', mode !== 'sim');
  $('preview').classList.toggle('hidden', mode === 'sim');
  $('stopBtn').classList.remove('hidden');
  $('prompterText').textContent = $('lineInput').value.trim() || 'Good morning, everyone.';
  showScreen('warmup');
  resizeCanvas();

  if (mode === 'live') {
    setQuality('Turning on your camera…', '');
    state.setIndex = 0;
    try {
      await openCamera();
      await startSdk();
    } catch (err) {
      return fail(err && typeof err.code === 'number' ? err.code : null, err && err.message);
    }
    $('cameraPill').classList.remove('hidden');
  } else {
    setQuality('Rehearsal mode: these signals are generated, not measured.', 'warn');
  }

  const set = METRIC_SETS[state.setIndex];
  state.session = new WarmupSession({ talkingSupported: mode === 'sim' ? true : set.talking });
  if (mode === 'sim') {
    state.sim = new SignalSimulator({
      getState: () => ({ phase: state.session.phase, guide: state.session.pacer ? state.session.pacer.value : null }),
    });
  }
  state.t0 = performance.now();
  state.lastTick = 0;
  state.session.start(0);
  onPhase('checkin');
  state.raf = requestAnimationFrame(loop);
}

// ---------- SmartSpectra (live) ----------

async function startSdk() {
  for (; state.setIndex < METRIC_SETS.length; state.setIndex++) {
    const set = METRIC_SETS[state.setIndex];
    const sdk = new SmartSpectraSDK({
      apiKey: state.config.apiKey,
      requestedMetrics: set.metrics,
      enableTelemetry: state.config.telemetry,
    });
    wireSdk(sdk);
    if (state.stream) sdk.useMediaStream(state.stream);
    state.sdk = sdk;
    try {
      await sdk.start();
      updateCapabilityHints();
      return;
    } catch (err) {
      try { sdk.destroy(); } catch { /* already gone */ }
      state.sdk = null;
      if (err && (err.code === SmartSpectraErrorCode.kMetricNotAuthorized || err.code === SmartSpectraErrorCode.kConfigurationFailed)) continue;
      throw err;
    }
  }
  const e = new Error('This API key isn’t authorised for breathing metrics.');
  e.code = SmartSpectraErrorCode.kMetricNotAuthorized;
  throw e;
}

// Green Room opens the camera itself and checks its real frame rate before
// SmartSpectra starts. In dim light webcams lengthen their exposure and drop
// to 15-20 fps, below what SmartSpectra needs, so Green Room tries a shorter
// exposure and then a lighter resolution, and keeps whichever setting gives
// the most frames. It never blocks the warm-up itself; SmartSpectra decides.
async function openCamera() {
  if (state.stream) return;
  setQuality('Checking your camera…', '');
  let best = null;
  for (let tier = state.cameraTier; tier < CAMERA_TIERS.length; tier++) {
    let cam;
    try { cam = await tryCamera(tier); } catch (err) { if (best) break; throw err; }
    if (!best || cam.fps > best.fps + 1) { if (best) stopStream(best.stream); best = { ...cam, tier }; } else stopStream(cam.stream);
    if (best.fps >= TARGET_FPS) break;
  }
  state.cameraTier = best.tier;
  state.stream = best.stream;
  state.cameraFps = best.fps;
  state.cameraRate.reset();
  state.sdkRate.reset();
  const v = $('preview');
  v.srcObject = best.stream;
  const count = () => {
    if (v.srcObject !== best.stream) return;
    state.cameraRate.add(performance.now() / 1000);
    v.requestVideoFrameCallback(count);
  };
  if (typeof v.requestVideoFrameCallback === 'function') v.requestVideoFrameCallback(count);
  if (best.fps < TARGET_FPS) {
    setQuality(`Your camera is sending about ${Math.round(best.fps)} frames a second and SmartSpectra works best near 30. More light on your face lets the camera speed up.`, 'warn');
  } else {
    setQuality(`Camera ready at ${Math.round(best.fps)} frames a second`, 'ok');
  }
}

async function tryCamera(tier) {
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia(cameraConstraints(tier));
  } catch (err) {
    const e = new Error(err && err.message);
    e.code = SmartSpectraErrorCode.kInputUnavailable;
    throw e;
  }
  const track = stream.getVideoTracks()[0];
  let fps = await measureFps(stream, 1500);
  if (fps < TARGET_FPS && track && typeof track.getCapabilities === 'function') {
    const shorter = exposureForFps(track.getCapabilities(), 30);
    if (shorter) {
      const previousMode = track.getSettings().exposureMode || 'continuous';
      try {
        await track.applyConstraints({ advanced: [shorter] });
        const after = await measureFps(stream, 1500);
        if (after > fps + 1) fps = after;
        else await track.applyConstraints({ advanced: [{ exposureMode: previousMode }] });
      } catch { /* camera refused; keep its own exposure */ }
    }
  }
  return { stream, fps };
}

// Counts the frames the camera actually delivers, on a hidden video element.
function measureFps(stream, ms) {
  return new Promise((resolve) => {
    const v = document.createElement('video');
    v.muted = true; v.playsInline = true; v.srcObject = stream;
    const settingsFps = () => (stream.getVideoTracks()[0]?.getSettings().frameRate) || 0;
    if (typeof v.requestVideoFrameCallback !== 'function') { resolve(settingsFps()); return; }
    let n = 0, start = null, done = false;
    const tick = (now) => {
      if (done) return;
      if (start === null) start = now; else n++;
      v.requestVideoFrameCallback(tick);
    };
    v.requestVideoFrameCallback(tick);
    v.play().catch(() => {});
    setTimeout(() => {
      done = true;
      const elapsed = start === null ? 0 : (performance.now() - start) / 1000;
      v.srcObject = null;
      resolve(elapsed > 0.3 ? n / elapsed : settingsFps());
    }, ms + 300);
  });
}

function stopStream(stream) {
  for (const tr of stream.getTracks()) { try { tr.stop(); } catch { /* already stopped */ } }
}

function wireSdk(sdk) {
  sdk.on('streamAvailable', (stream) => { $('preview').srcObject = stream; });
  sdk.on('frameSentThrough', (sent) => { if (sent && sdk === state.sdk) state.sdkRate.add(performance.now() / 1000); });
  sdk.on('validationStatus', (code) => {
    if (sdk !== state.sdk) return;
    let [text, cls] = VALIDATION_TEXT[code] || ['Adjusting…', 'warn'];
    if (code === ValidationCode.kFrameRateTooLow) {
      const fps = state.cameraRate.rate(performance.now() / 1000);
      text = fps != null && fps < 20
        ? `Your camera is sending about ${Math.round(fps)} frames a second. Webcams slow down in dim light, so face a window or a lamp.`
        : 'Frames are arriving too slowly. Green Room is keeping its own work light.';
    }
    setQuality(text, cls);
  });
  sdk.on('metrics', (buf) => {
    if (sdk !== state.sdk || !state.session) return;
    let decoded;
    try { decoded = decodeMetrics(buf); } catch { return; }
    ingest(normalizeMetrics(decoded));
  });
  sdk.on('error', (code, message, retryable) => {
    if (sdk !== state.sdk || state.stopping) return;
    // A metric the key can't use: carry on with a smaller set.
    if (code === SmartSpectraErrorCode.kMetricNotAuthorized && state.setIndex < METRIC_SETS.length - 1) {
      downgrade();
      return;
    }
    // Low frame rate mid-warm-up: keep the warm-up going with the readings
    // gathered so far, and let the person resume readings with one press.
    if (code === SmartSpectraErrorCode.kSustainedLowFrameRate && state.session) {
      pauseReadings();
      return;
    }
    fail(code, message, retryable);
  });
}

async function pauseReadings() {
  const old = state.sdk;
  state.sdk = null;
  state.readingsPaused = true;
  try { old.destroy(); } catch { /* already gone */ }
  const now = performance.now() / 1000;
  const fps = state.cameraRate.rate(now) ?? state.cameraFps ?? null;
  const q = $('quality');
  q.className = 'quality warn';
  q.textContent = `Readings paused: the camera is sending ${fps != null ? `about ${Math.round(fps)}` : 'too few'} frames a second. More light on your face helps. The warm-up carries on. `;
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'btn ghost';
  b.textContent = 'Resume readings';
  b.addEventListener('click', resumeReadings);
  q.append(b);
}

async function resumeReadings() {
  if (!state.session || !state.readingsPaused) return;
  state.readingsPaused = false;
  setQuality('Resuming readings…', '');
  try {
    await startSdk();
  } catch (err) {
    if (err && err.code === SmartSpectraErrorCode.kSustainedLowFrameRate) pauseReadings();
    else fail(err && err.code, err && err.message);
  }
}

async function downgrade() {
  const old = state.sdk;
  state.sdk = null;
  try { await old.stop(); } catch { /* ignore */ }
  try { old.destroy(); } catch { /* ignore */ }
  state.setIndex += 1;
  try {
    await startSdk();
    if (state.session) state.session.talkingSupported = METRIC_SETS[state.setIndex].talking;
  } catch (err) {
    fail(err && err.code, err && err.message);
  }
}

function updateCapabilityHints() {
  const set = METRIC_SETS[state.setIndex];
  $('sHrv').textContent = set.hrv ? 'needs ~30 s of steady signal' : 'not enabled for this key';
}

// ---------- Shared signal path ----------

function ingest(n, t = clock()) {
  state.session.onMetrics(n, t);
  if (n.breathingRate !== null) state.latest.breathing = n.breathingRate;
  if (n.pulseRate !== null) state.latest.pulse = n.pulseRate;
  if (n.hrvRmssd !== null && n.hrvStable) state.latest.hrv = n.hrvRmssd;
  if (n.talking !== null) state.talkingNow = n.talking;
}

const STEP = 1 / 30;

// Advances the session in fixed 1/30 s steps, so a slow or throttled frame
// never makes the guide skip breaths or the sync meter miss samples.
function loop() {
  const s = state.session;
  if (!s) return;
  const target = clock();
  let steps = 0;
  while (state.lastTick + STEP <= target && steps < 30 * 20) {
    state.lastTick += STEP;
    steps++;
    if (state.mode === 'sim') {
      if (s.pacer) state.sim.setGuideRate(s.pacer.rate);
      const pkt = state.sim.step(STEP);
      if (pkt) ingest(normalizeMetrics(pkt), state.lastTick);
    }
    const changed = s.tick(state.lastTick);
    if (changed) onPhase(changed);
    if (!state.session) return; // finished
  }
  if (steps >= 30 * 20) state.lastTick = target; // the machine slept; don't replay minutes

  // Drawing runs on the same thread that hands camera frames to the SDK,
  // so the stage is redrawn at most 24 times a second.
  const nowMs = performance.now();
  if (nowMs - state.lastDraw < 41) { state.raf = requestAnimationFrame(loop); return; }
  state.lastDraw = nowMs;
  updateCue(s);
  updateTiles(s);
  updateTimer(s);
  drawStage($('stageCanvas'), {
    session: s, now: state.lastTick, guideShape,
    reducedMotion: $('reducedMotion').checked,
    talking: state.talkingNow,
  });
  state.raf = requestAnimationFrame(loop);
}

function onPhase(phase) {
  if (phase === 'card') return finish();
  const p = PHASES[phase];
  document.title = `Green Room · ${p.title}`;
  $('phaseTitle').textContent = p.title;
  $('phaseHint').textContent = p.hint;
  $('prompter').classList.toggle('hidden', phase !== 'rehearse');
  $('cue').classList.toggle('hidden', phase === 'rehearse');
  if (phase === 'rehearse') {
    const auto = state.session.talkingSupported;
    $('prompterHint').textContent = auto
      ? 'Say it out loud, at your own pace. Green Room moves on a few seconds after you stop talking.'
      : 'Say it out loud, at your own pace, then press the button.';
    $('prompterHint').classList.remove('talking');
    state.sounds.stop();
  }
  for (const li of $('progressList').children) {
    const order = ['checkin', 'tide', 'rehearse', 'cooldown', 'card'];
    const i = order.indexOf(li.dataset.phase), cur = order.indexOf(phase);
    li.classList.toggle('done', i < cur);
    li.classList.toggle('now', i === cur);
    if (i === cur) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current');
  }
  announce(p.say);
}

function updateCue(s) {
  const el = $('cue');
  if (s.phase === 'checkin') {
    el.textContent = state.latest.breathing === null ? 'Reading…' : '';
    return;
  }
  if (s.phase === 'rehearse') {
    const hint = $('prompterHint');
    if (s.talkingSupported && state.talkingNow) { hint.textContent = 'Listening… keep going.'; hint.classList.add('talking'); }
    else if (s.talkingSupported && s.speechStart !== null && !state.talkingNow) { hint.textContent = 'Got it. Pause for a moment, or press the button if you’re done.'; hint.classList.remove('talking'); }
    else if (s.talkingSupported && s.elapsedInPhase > DEFAULT_DURATIONS.rehearseWait) { hint.textContent = 'I haven’t heard you start yet. Speak up a little, or press the button when you’ve finished.'; }
    return;
  }
  if (!s.pacer) return;
  const cue = s.pacer.cue;
  const secs = Math.max(1, Math.ceil(s.pacer.secondsLeftInCue / 1));
  el.innerHTML = '';
  el.append(cue === 'in' ? 'Breathe in' : 'Breathe out');
  const small = document.createElement('small');
  small.textContent = String(secs);
  el.append(small);
  if (cue !== state.lastCue) {
    state.lastCue = cue;
    const period = 60 / s.pacer.rate;
    state.sounds.play(cue, cue === 'in' ? period * 0.4 : period * 0.6);
  }
}

function fmt(v, d = 0) { return v === null || v === undefined || !Number.isFinite(v) ? '–' : v.toFixed(d); }

function updateTiles(s) {
  $('vBreath').textContent = fmt(state.latest.breathing);
  $('sBreath').textContent = s.pacer && (s.phase === 'tide' || s.phase === 'cooldown') ? `Guide: ${s.pacer.rate.toFixed(1)}` : '';
  $('vPulse').textContent = fmt(state.latest.pulse);
  const base = s.baseline.pulse;
  const sp = $('sPulse');
  if (base !== null && state.latest.pulse !== null) {
    const d = Math.round(state.latest.pulse - base);
    sp.textContent = d === 0 ? 'same as check-in' : `${d > 0 ? '+' : '−'}${Math.abs(d)} vs check-in`;
    sp.className = `t-sub ${d < 0 ? 'down' : d > 0 ? 'up' : ''}`;
  } else {
    sp.textContent = s.phase === 'checkin' ? 'reading your start' : '';
    sp.className = 't-sub';
  }
  $('vHrv').textContent = fmt(state.latest.hrv);
  if (state.latest.hrv !== null && s.baseline.hrv !== null) $('sHrv').textContent = `${Math.round(s.baseline.hrv)} at check-in`;
  else if (state.mode === 'sim') $('sHrv').textContent = 'needs ~30 s of steady signal';
  $('vSync').textContent = s.phase === 'tide' || s.phase === 'cooldown' ? fmt(s.latestSync) : '–';
}

function updateTimer(s) {
  const d = s.d, e = s.elapsedInPhase;
  let left = null;
  if (s.phase === 'checkin') left = d.checkin - e;
  if (s.phase === 'tide') left = d.tide - e;
  if (s.phase === 'rehearse') left = d.rehearseMax - e;
  if (s.phase === 'cooldown') left = d.cooldown - e;
  $('timer').textContent = left === null ? '' : left > 0 ? `${Math.ceil(left)} s left in this step` : 'Waiting for a steady reading…';
}

// ---------- Finish, stop and errors ----------

async function releaseCamera() {
  state.stopping = true;
  cancelAnimationFrame(state.raf);
  state.sounds.stop();
  const sdk = state.sdk;
  state.sdk = null;
  if (sdk) {
    try { await sdk.stop(); } catch { /* already stopped */ }
    try { sdk.destroy(); } catch { /* already gone */ }
  }
  const v = $('preview');
  if (v.srcObject) { for (const tr of v.srcObject.getTracks()) tr.stop(); v.srcObject = null; }
  if (state.stream) { for (const tr of state.stream.getTracks()) tr.stop(); state.stream = null; }
  $('cameraPill').classList.add('hidden');
  $('stopBtn').classList.add('hidden');
}

async function finish() {
  const s = state.session;
  const summary = s.summary();
  state.session = null;
  await releaseCamera();
  renderCard(readyCard(summary, { speakerName: $('nameInput').value.trim(), talkTitle: $('talkInput').value.trim() }));
  showScreen('cardScreen');
  announce('Warm-up done. Your camera is off. Here is your ready card.');
  $('again').focus();
  const vendorNote = state.mode === 'live' ? ' SDK Insights requests and responses may be retained by Presage.' : '';
  $('cardNote').textContent = 'Your camera is off. Green Room does not save the ready card unless you choose to save it.' + vendorNote;
  if (state.recorder) {
    $('cardNote').textContent = 'Your camera is off. Saving your demo video…';
    setTimeout(async () => {
      const file = await finishRecording(true);
      $('cardNote').textContent = file
        ? `Your camera is off. Your demo video is saved: ${file}` + vendorNote
        : 'Your camera is off. The demo video couldn’t be saved.' + vendorNote;
      document.title = 'Green Room · Ready card';
    }, 5000);
  } else {
    document.title = 'Green Room · Ready card';
  }
}

// ---------- Optional demo recording (of this window only) ----------

async function startRecording() {
  state.recorder = null;
  if (!$('recordDemo').checked) return;
  try {
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 24, max: 24 } }, audio: false });
    const type = ['video/webm;codecs=vp8', 'video/webm;codecs=vp9', 'video/webm'].find((t) => MediaRecorder.isTypeSupported(t));
    const rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 3_000_000 });
    const chunks = [];
    rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
    rec.start(1000);
    state.recorder = { rec, stream, chunks, type };
  } catch (err) {
    console.warn('Demo recording could not start:', err && err.name, err && err.message);
    showError('The demo recording couldn’t start, so this warm-up won’t be recorded.', false);
  }
}

async function finishRecording(save) {
  const r = state.recorder;
  state.recorder = null;
  if (!r) return null;
  await new Promise((resolve) => { r.rec.onstop = resolve; try { r.rec.stop(); } catch { resolve(); } });
  for (const tr of r.stream.getTracks()) tr.stop();
  if (!save || !r.chunks.length) return null;
  try {
    const blob = new Blob(r.chunks, { type: r.type });
    return await window.greenRoom.saveRecording(new Uint8Array(await blob.arrayBuffer()));
  } catch {
    return null;
  }
}

async function stopAll(message) {
  state.session = null;
  await releaseCamera();
  await finishRecording(false);
  showScreen('welcome');
  announce(message);
}

async function fail(code, message, retryable) {
  const now = performance.now() / 1000;
  state.lastCameraFps = state.cameraRate.rate(now);
  state.lastSdkFps = state.sdkRate.rate(now);
  state.session = null;
  await releaseCamera();
  await finishRecording(false);
  showScreen('welcome');
  if (code === SmartSpectraErrorCode.kSustainedLowFrameRate) {
    const now = performance.now() / 1000;
    const nextTier = Math.min(state.cameraTier + 1, CAMERA_TIERS.length - 1);
    showError(lowFrameRateMessage({ cameraFps: state.lastCameraFps ?? state.cameraRate.rate(now), sdkFps: state.lastSdkFps ?? state.sdkRate.rate(now), tier: state.cameraTier }), true, nextTier);
    return;
  }
  const text = (code !== null && ERROR_TEXT[code]) || `Something went wrong with the camera reading${message ? `: ${message}` : ''}. Try again.`;
  showError(text, retryable || code === SmartSpectraErrorCode.kNetworkError, state.cameraTier);
}

function showError(text, canRetry, retryTier = 0) {
  const b = $('errorBanner');
  b.textContent = text;
  if (canRetry) {
    const retry = document.createElement('button');
    retry.className = 'btn';
    retry.type = 'button';
    retry.textContent = 'Try again';
    retry.addEventListener('click', () => begin('live', { tier: retryTier }));
    b.append(retry);
  }
  b.classList.remove('hidden');
}
function hideError() { $('errorBanner').classList.add('hidden'); $('errorBanner').textContent = ''; }

function setQuality(text, cls) {
  const q = $('quality');
  if (q.textContent !== text) q.textContent = text;
  q.className = `quality ${cls || ''}`;
}

let lastAnnounce = '';
function announce(text) {
  if (text === lastAnnounce) return;
  lastAnnounce = text;
  $('announcer').textContent = text;
}

// ---------- Ready card ----------

let lastCard = null;
function renderCard(card) {
  lastCard = card;
  $('cardMode').textContent = state.mode === 'live' ? 'Ready card · live SmartSpectra reading' : 'Ready card · simulated rehearsal, not your readings';
  $('cardHeadline').textContent = card.headline;
  $('cardSub').textContent = card.sub;
  $('cardSub').classList.toggle('hidden', !card.sub);
  const ul = $('cardLines');
  ul.innerHTML = '';
  if (!card.lines.length) {
    const li = document.createElement('li');
    li.textContent = 'Green Room didn’t get a steady enough reading this time. Try sitting a little closer, facing a light.';
    ul.append(li);
  }
  for (const l of card.lines) {
    const li = document.createElement('li');
    const k = document.createElement('span'); k.className = 'k'; k.textContent = l.label;
    const num = document.createElement('span'); num.className = 'num';
    if (l.from !== null) { num.append(String(l.from)); const a = document.createElement('span'); a.className = 'arrow'; a.textContent = '→'; num.append(a); }
    num.append(l.to === null ? '–' : String(l.to));
    const u = document.createElement('span'); u.className = 'u'; u.textContent = l.unit; num.append(u);
    const txt = document.createElement('span'); txt.className = 'txt'; txt.textContent = l.text; num.append(txt);
    li.append(k, num);
    ul.append(li);
  }
  $('cardFoot').textContent = card.footnote;
}

function saveCardImage() {
  if (!lastCard) return;
  const W = 1200, H = 260 + lastCard.lines.length * 110 + 80;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  const grad = g.createLinearGradient(0, 0, W, H);
  grad.addColorStop(0, '#241c33'); grad.addColorStop(1, '#120e19');
  g.fillStyle = grad; g.fillRect(0, 0, W, H);
  g.strokeStyle = '#f2c46d88'; g.lineWidth = 3; g.strokeRect(12, 12, W - 24, H - 24);
  g.fillStyle = '#f2c46d'; g.font = '600 22px "Segoe UI", system-ui, sans-serif';
  g.fillText(state.mode === 'live' ? 'GREEN ROOM · READY CARD' : 'GREEN ROOM · READY CARD (SIMULATED)', 60, 80);
  g.fillStyle = '#f4efe6'; g.font = '700 56px "Segoe UI", system-ui, sans-serif';
  g.fillText(lastCard.headline, 60, 150);
  g.fillStyle = '#b7adc4'; g.font = '28px "Segoe UI", system-ui, sans-serif';
  if (lastCard.sub) g.fillText(lastCard.sub, 60, 198);
  let y = 270;
  for (const l of lastCard.lines) {
    g.fillStyle = '#b7adc4'; g.font = '24px "Segoe UI", system-ui, sans-serif'; g.fillText(l.label, 60, y);
    g.fillStyle = '#f4efe6'; g.font = '700 40px "Segoe UI", system-ui, sans-serif';
    const v = `${l.from !== null ? `${l.from} → ` : ''}${l.to === null ? '–' : l.to} ${l.unit}`;
    g.fillText(v, 340, y + 4);
    g.fillStyle = '#9a90a8'; g.font = '20px "Segoe UI", system-ui, sans-serif';
    g.fillText(l.text, 340, y + 40);
    y += 110;
  }
  g.fillStyle = '#8c829a'; g.font = '18px "Segoe UI", system-ui, sans-serif';
  g.fillText(lastCard.footnote, 60, H - 40);
  c.toBlob((blob) => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'green-room-ready-card.png';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }, 'image/png');
}

function resizeCanvas() {
  const c = $('stageCanvas');
  const r = c.getBoundingClientRect();
  const dpr = 1; // full-resolution redraws compete with the camera pipeline
  c.width = Math.max(1, Math.round(r.width * dpr));
  c.height = Math.max(1, Math.round(r.height * dpr));
}

init();
