'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Pacer, guideShape } = require('../src/core/pacer');
const { SyncMeter } = require('../src/core/sync');
const { normalizeMetrics } = require('../src/core/signals');
const { settleTime, median } = require('../src/core/stats');
const { WarmupSession } = require('../src/core/session');
const { SignalSimulator } = require('../src/core/simulator');
const { readyCard } = require('../src/core/readyCard');

test('guide shape goes 0 -> 1 -> 0 over one breath', () => {
  assert.ok(Math.abs(guideShape(0)) < 1e-9);
  assert.ok(Math.abs(guideShape(0.4) - 1) < 1e-9);
  assert.ok(Math.abs(guideShape(0.999)) < 0.01);
});

test('pacer starts at the measured pace, clamped to its ceiling', () => {
  assert.equal(new Pacer(14).rate, 14);
  assert.equal(new Pacer(30).rate, 16);
  assert.equal(new Pacer(3).rate, 6);
  assert.equal(new Pacer(NaN).rate, 12);
});

test('pacer only steps down while the person keeps up, and never below target', () => {
  const p = new Pacer(14);
  for (let i = 0; i < 40 * 60; i++) p.tick(1 / 30, 25); // not keeping up
  assert.equal(p.rate, 14);
  for (let i = 0; i < 30 * 600; i++) p.tick(1 / 30, p.rate); // keeping up
  assert.equal(p.rate, 6);
});

test('sync is high when the trace follows the guide and low for noise', () => {
  const good = new SyncMeter(), bad = new SyncMeter();
  let seed = 1; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 600; i++) {
    const t = i / 30, g = guideShape(t / 6);
    good.addGuide(t, g); bad.addGuide(t, g);
    good.addLive(t, -(guideShape((t - 0.8) / 6)) + (rnd() - 0.5) * 0.1); // late and inverted
    bad.addLive(t, rnd());
  }
  assert.ok(good.score(20) >= 85, `good ${good.score(20)}`);
  assert.ok(bad.score(20) <= 35, `bad ${bad.score(20)}`);
});

test('sync waits for enough signal', () => {
  const s = new SyncMeter();
  s.addGuide(0, 0); s.addLive(0, 0);
  assert.equal(s.score(1), null);
});

test('normalizeMetrics reads every field and tolerates gaps and Long timestamps', () => {
  const long = { toNumber: () => 1234567 };
  const n = normalizeMetrics({
    breathing: { rate: [{ value: 0 }, { value: 15.2, confidence: 0.9, stable: true }], upperTrace: [{ value: 0.1, timestamp: long }, { value: NaN, timestamp: 2 }] },
    cardio: { pulseRate: [{ value: 81, confidence: 0.7 }], hrv: [{ rmssd: 33, stable: true }] },
    face: { talking: [{ detected: true }] },
  });
  assert.equal(n.breathingRate, 15.2);
  assert.equal(n.breathingRateStable, true);
  assert.deepEqual(n.chestTrace, [{ t: 1234567, v: 0.1 }]);
  assert.equal(n.pulseRate, 81);
  assert.equal(n.hrvRmssd, 33);
  assert.equal(n.talking, true);
  const empty = normalizeMetrics({});
  assert.equal(empty.breathingRate, null);
  assert.equal(empty.talking, null);
  assert.equal(normalizeMetrics(null).pulseRate, null);
});

test('settleTime finds the first held return to the reference', () => {
  const readings = [90, 95, 99, 92, 84, 82, 81, 80, 80, 80, 80, 80, 80].map((v, i) => ({ t: i, v }));
  assert.equal(settleTime(readings, 2, 80, 4, 5), 2); // 84 at t=4 is within 4 of 80
  assert.equal(settleTime(readings, 0, 60), null);
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([]), null);
});

function runFullSession({ talking = true } = {}) {
  const session = new WarmupSession({ talkingSupported: talking });
  const sim = new SignalSimulator({
    getState: () => ({ phase: session.phase, guide: session.pacer ? session.pacer.value : null }),
    talking,
  });
  const phases = [];
  session.start(0);
  const dt = 1 / 30;
  for (let i = 1; i < 30 * 400 && session.phase !== 'card'; i++) {
    const t = i * dt;
    if (session.pacer) sim.setGuideRate(session.pacer.rate);
    const pkt = sim.step(dt);
    if (pkt) session.onMetrics(normalizeMetrics(pkt), t);
    const changed = session.tick(t);
    if (changed) phases.push([changed, Math.round(t)]);
  }
  return { session, phases };
}

test('a full simulated warm-up runs every phase and produces a sensible card', () => {
  const { session, phases } = runFullSession();
  assert.deepEqual(phases.map(p => p[0]), ['tide', 'rehearse', 'cooldown', 'card']);
  const s = session.summary();
  assert.ok(s.breathing.start > 14 && s.breathing.start < 20, `breathing start ${s.breathing.start}`);
  assert.ok(s.breathing.end < s.breathing.start, 'breathing slowed');
  assert.ok(s.pulse.end < s.pulse.start, 'pulse lower after tide');
  assert.ok(s.sync.final >= 60, `sync ${s.sync.final}`);
  assert.ok(s.speech.seconds > 8 && s.speech.seconds < 14, `speech ${s.speech.seconds}`);
  assert.ok(s.pulse.speechPeak > s.pulse.preTalk);
  const card = readyCard(s, { speakerName: 'Ananya', talkTitle: 'Q1 onboarding roadmap' });
  assert.equal(card.headline, 'Steady. You’re ready.');
  assert.ok(card.lines.length >= 4);
  for (const l of card.lines) assert.ok(!/stress|anxiety|diagnos|treat|healthy|unhealthy/i.test(l.text), l.text);
});

test('without talking detection the rehearse step ends on its own after the max time', () => {
  const { phases } = runFullSession({ talking: false });
  const rehearse = phases.find(p => p[0] === 'rehearse')[1];
  const cooldown = phases.find(p => p[0] === 'cooldown')[1];
  assert.equal(cooldown - rehearse, 60);
});

test('finishSpeaking moves to cooldown at once', () => {
  const s = new WarmupSession();
  s.start(0); s.enter('rehearse', 10); s.pacer = new Pacer(7);
  s.finishSpeaking(17);
  assert.equal(s.phase, 'cooldown');
  assert.equal(s.summary().speech.seconds, 7);
});

test('ready card handles missing readings without inventing numbers', () => {
  const card = readyCard({ breathing: { start: null, end: null }, pulse: { start: null, end: null }, hrv: { start: null, end: null }, sync: { final: null, best: null }, speech: { seconds: null, settleSec: null } });
  assert.equal(card.lines.length, 0);
  assert.equal(card.headline, 'Warm-up done. Trust your first line.');
});

test('live trace chunks: repeated samples are dropped and the time unit is inferred', () => {
  const s = new WarmupSession();
  s.start(0);
  const chunk = (from) => Array.from({ length: 10 }, (_, i) => ({ t: (from + i) * 33333, v: Math.sin(i) }));
  s.addTrace(chunk(0), 1.0);
  s.addTrace(chunk(5), 1.2); // overlaps the first chunk by 5 samples
  assert.equal(s.sync.live.length, 15);
  assert.equal(s.traceScale, 1e-6);
  const gaps = s.sync.live.slice(1).map((p, i) => p.t - s.sync.live[i].t);
  assert.ok(gaps.slice(10).every(g => Math.abs(g - 0.033333) < 1e-3));
});

test('pacer handles a long frame without skipping its step-downs', () => {
  const a = new Pacer(14), b = new Pacer(14);
  for (let i = 0; i < 300; i++) a.tick(0.1, a.rate);
  for (let i = 0; i < 6; i++) b.tick(5, b.rate);
  assert.ok(Math.abs(a.rate - b.rate) < 1.5, `${a.rate} vs ${b.rate}`);
  assert.ok(b.rate < 12);
});

const { RateMeter, cameraConstraints, lowFrameRateMessage, CAMERA_TIERS, exposureForFps } = require('../src/core/rate');

test('rate meter reports frames per second over its window', () => {
  const m = new RateMeter(3);
  assert.equal(m.rate(0), null);
  for (let i = 0; i < 30 * 5; i++) m.add(i / 30);
  assert.ok(Math.abs(m.rate(5) - 30) <= 0.5, String(m.rate(5)));
  const slow = new RateMeter(3);
  for (let i = 0; i < 12 * 5; i++) slow.add(i / 12);
  assert.ok(Math.abs(slow.rate(5) - 12) <= 0.5, String(slow.rate(5)));
});

test('camera constraints ask for 30 fps and step down in resolution', () => {
  assert.deepEqual(cameraConstraints(0).video.frameRate, { ideal: 30, max: 30 });
  assert.equal(cameraConstraints(0).video.width.ideal, 1280);
  assert.equal(cameraConstraints(1).video.width.ideal, 640);
  assert.equal(cameraConstraints(9).video.width.ideal, CAMERA_TIERS[CAMERA_TIERS.length - 1].width);
  assert.equal(cameraConstraints(0).audio, false);
});

test('low frame rate message gives the measured rate, a light tip and the next setting', () => {
  const m = lowFrameRateMessage({ cameraFps: 14.6, sdkFps: 9.2, tier: 0 });
  assert.match(m, /about 9 frames a second \(your camera sent 15\)/);
  assert.match(m, /dim light/);
  assert.match(m, /640×480/);
  const last = lowFrameRateMessage({ cameraFps: 29.8, sdkFps: 27, tier: 1 });
  assert.doesNotMatch(last, /dim light|Try again uses/);
  assert.match(lowFrameRateMessage({ cameraFps: null, sdkFps: null, tier: 0 }), /didn’t receive enough frames/);
  assert.match(lowFrameRateMessage({ cameraFps: 14.2, sdkFps: null, tier: 0 }), /^Your camera sent about 14 frames a second.*dim light.*640×480/);
});

test('exposure for 30 fps is short enough, clamped to the camera range, or skipped', () => {
  assert.deepEqual(exposureForFps({ exposureMode: ['continuous', 'manual'], exposureTime: { min: 1, max: 10000 } }), { exposureMode: 'manual', exposureTime: 300 });
  assert.deepEqual(exposureForFps({ exposureMode: ['manual'], exposureTime: { min: 1, max: 156 } }), { exposureMode: 'manual', exposureTime: 156 });
  assert.equal(exposureForFps({ exposureMode: ['manual'], exposureTime: { min: 400, max: 10000 } }), null); // can't go short enough
  assert.equal(exposureForFps({ exposureMode: ['continuous'], exposureTime: { min: 1, max: 10000 } }), null);
  assert.equal(exposureForFps({}), null);
  assert.equal(exposureForFps(null), null);
});
