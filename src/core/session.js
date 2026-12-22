'use strict';
// The Green Room warm-up, as a clock-driven state machine with no DOM.
//   checkin   ~20 s  read where you are right now (your own reference point)
//   tide      ~90 s  follow the adaptive breath guide; the stage lights follow you
//   rehearse  up to 60 s  say your opening line out loud
//   cooldown  ~20 s  breathe with the guide again while your pulse settles
//   card      the ready card
const { Pacer } = require('./pacer');
const { SyncMeter } = require('./sync');
const { Window, median, settleTime } = require('./stats');

const DEFAULT_DURATIONS = Object.freeze({
  checkin: 20, checkinMax: 40, tide: 90, rehearseWait: 20, rehearseMax: 60,
  quietToFinish: 3, cooldown: 20,
});

class WarmupSession {
  constructor({ durations = {}, talkingSupported = true } = {}) {
    this.d = { ...DEFAULT_DURATIONS, ...durations };
    this.talkingSupported = talkingSupported;
    this.phase = 'idle';
    this.phaseStart = 0;
    this.now = 0;
    this.breathing = new Window();
    this.pulse = new Window();
    this.hrv = new Window();
    this.syncScores = new Window();
    this.sync = new SyncMeter();
    this.pacer = null;
    this.baseline = { breathing: null, pulse: null, hrv: null };
    this.marks = {};
    this.lastTalkingAt = null;
    this.speechStart = null;
    this.speechEnd = null;
    this.latestBreathing = null;
    this.latestSync = null;
  }

  start(tSec) { this.now = tSec; this.enter('checkin', tSec); }

  enter(phase, tSec) {
    this.phase = phase;
    this.phaseStart = tSec;
    this.marks[phase] = tSec;
  }

  get elapsedInPhase() { return this.now - this.phaseStart; }

  /** Feed one normalized metrics packet received at tSec (seconds). */
  onMetrics(n, tSec) {
    this.now = Math.max(this.now, tSec);
    if (n.breathingRate !== null) { this.breathing.add(tSec, n.breathingRate); this.latestBreathing = n.breathingRate; }
    if (n.pulseRate !== null) this.pulse.add(tSec, n.pulseRate);
    if (n.hrvRmssd !== null && n.hrvStable) this.hrv.add(tSec, n.hrvRmssd);
    if (n.chestTrace.length) this.addTrace(n.chestTrace, tSec);
    if (n.talking === true) {
      this.lastTalkingAt = tSec;
      if (this.phase === 'rehearse' && this.speechStart === null) this.speechStart = tSec;
    }
  }

  // Trace samples carry SDK timestamps. Packets can repeat samples, so only
  // newer ones are kept, and the chunk is placed so its newest sample lands at
  // tSec while keeping the SDK's own spacing (unit inferred from that spacing).
  addTrace(trace, tSec) {
    const fresh = trace.filter(s => this.lastTraceT === undefined || s.t > this.lastTraceT);
    if (!fresh.length) return;
    if (!this.traceScale) {
      const diffs = [];
      for (let i = 1; i < trace.length; i++) diffs.push(trace[i].t - trace[i - 1].t);
      const d = median(diffs.filter(x => x > 0));
      if (d !== null) this.traceScale = d > 1000 ? 1e-6 : d > 1 ? 1e-3 : 1;
    }
    const scale = this.traceScale || 1e-6;
    const lastT = fresh[fresh.length - 1].t;
    for (const s of fresh) this.sync.addLive(tSec - (lastT - s.t) * scale, s.v);
    this.lastTraceT = lastT;
  }

  /** Call the user's "I've finished speaking" button. */
  finishSpeaking(tSec) {
    if (this.phase !== 'rehearse') return;
    if (this.speechStart === null) this.speechStart = this.phaseStart;
    this.speechEnd = tSec;
    this.enter('cooldown', tSec);
    this.pacer = new Pacer(this.pacer ? this.pacer.rate : 8);
  }

  /** Advance the clock. Returns the phase name if it changed this tick. */
  tick(tSec) {
    const dt = Math.max(0, tSec - this.now);
    this.now = tSec;
    const before = this.phase;

    if (this.pacer && (this.phase === 'tide' || this.phase === 'cooldown')) {
      this.pacer.tick(dt, this.latestBreathing);
      this.sync.addGuide(tSec, this.pacer.value);
      // Scored about 10 times a second; only the tide counts toward the card.
      if (!this.lastScoreAt || tSec - this.lastScoreAt >= 0.1) {
        this.lastScoreAt = tSec;
        const s = this.sync.score(tSec);
        this.latestSync = s;
        if (s !== null && this.phase === 'tide') this.syncScores.add(tSec, s);
      }
    }

    switch (this.phase) {
      case 'checkin': {
        const haveReading = this.breathing.medianSince(this.phaseStart) !== null;
        if ((this.elapsedInPhase >= this.d.checkin && haveReading) || this.elapsedInPhase >= this.d.checkinMax) {
          this.baseline.breathing = this.breathing.medianSince(this.phaseStart);
          this.baseline.pulse = this.pulse.medianSince(this.phaseStart);
          this.baseline.hrv = this.hrv.medianSince(this.phaseStart);
          this.pacer = new Pacer(this.baseline.breathing ?? 12);
          this.enter('tide', tSec);
        }
        break;
      }
      case 'tide':
        if (this.elapsedInPhase >= this.d.tide) { this.marks.preTalkPulse = this.pulse.medianSince(tSec - 15); this.enter('rehearse', tSec); }
        break;
      case 'rehearse': {
        const e = this.elapsedInPhase;
        if (this.talkingSupported && this.speechStart !== null && this.lastTalkingAt !== null &&
            tSec - this.lastTalkingAt >= this.d.quietToFinish) {
          this.speechEnd = this.lastTalkingAt;
          this.enter('cooldown', tSec);
          this.pacer = new Pacer(this.pacer ? this.pacer.rate : 8);
        } else if (e >= this.d.rehearseMax) {
          this.finishSpeaking(tSec);
        }
        break;
      }
      case 'cooldown':
        if (this.elapsedInPhase >= this.d.cooldown) this.enter('card', tSec);
        break;
      default:
        break;
    }
    return this.phase !== before ? this.phase : null;
  }

  summary() {
    const m = this.marks;
    const tideEnd = m.rehearse ?? this.now;
    const endBreathing = this.breathing.medianBetween(tideEnd - 20, tideEnd);
    const endPulse = this.pulse.medianBetween(tideEnd - 15, tideEnd);
    const endHrv = this.hrv.medianBetween(tideEnd - 30, tideEnd);
    const finalSync = this.syncScores.medianBetween(tideEnd - 30, tideEnd);
    const bestSync = this.syncScores.items.length ? Math.max(...this.syncScores.items.map(i => i.v)) : null;
    const preTalk = m.preTalkPulse ?? endPulse;
    let speechPeak = null, settleSec = null;
    if (this.speechStart !== null && this.speechEnd !== null) {
      const during = this.pulse.items.filter(i => i.t >= this.speechStart && i.t <= this.speechEnd + 5).map(i => i.v);
      speechPeak = during.length ? Math.max(...during) : null;
      settleSec = settleTime(this.pulse.items, this.speechEnd, preTalk);
    }
    return {
      breathing: { start: this.baseline.breathing, end: endBreathing },
      pulse: { start: this.baseline.pulse, end: endPulse, preTalk, speechPeak },
      hrv: { start: this.baseline.hrv, end: endHrv },
      sync: { final: finalSync, best: bestSync },
      speech: { seconds: this.speechStart !== null && this.speechEnd !== null ? Math.max(0, this.speechEnd - this.speechStart) : null, settleSec },
    };
  }
}

module.exports = { WarmupSession, DEFAULT_DURATIONS, median };
