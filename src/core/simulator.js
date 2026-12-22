'use strict';
// Rehearsal mode signal source. It lets anyone without a camera or an API key
// try the full flow, and it's what the automated tests drive. It produces
// packets shaped like decoded SmartSpectra metrics, and the UI labels the
// whole session "Simulated" so nobody mistakes it for a live reading.

function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class SignalSimulator {
  /**
   * @param {object} o
   * @param {() => ({phase: string, guide: number|null})} o.getState  current session phase and guide value 0..1
   * @param {boolean} [o.talking=true] emit face.talking
   */
  constructor({ getState, talking = true, seed = 2027 } = {}) {
    this.getState = getState || (() => ({ phase: 'checkin', guide: null }));
    this.talkingEnabled = talking;
    this.rand = mulberry32(seed);
    this.t = 0;
    this.breathPhase = 0;
    this.breathRate = 17;     // a typical rushed, pre-talk pace
    this.pulse = 92;
    this.rmssd = 26;
    this.chest = 0;
    this.lastEmit = 0;
    this.traceBuf = [];
    this.rehearseStart = null;
    this.prevPhase = null;
    this.talkingNow = false;
  }

  noise(a) { return (this.rand() - 0.5) * 2 * a; }

  /**
   * Advance by dt seconds (call at ~30 Hz). Returns a metrics packet every
   * ~0.5 s, otherwise null.
   */
  step(dt) {
    this.t += dt;
    const { phase, guide } = this.getState();
    if (phase !== this.prevPhase) {
      if (phase === 'rehearse') this.rehearseStart = this.t;
      this.prevPhase = phase;
    }

    // Talking: a ~11 s opening line starting 3 s into rehearse.
    const r = this.rehearseStart !== null && phase === 'rehearse' ? this.t - this.rehearseStart : null;
    this.talkingNow = r !== null && r >= 3 && r <= 14;

    // Breathing: follows the guide (a little late, a little loose) during the
    // tide and cooldown; otherwise breathes at its own pace.
    const following = (phase === 'tide' || phase === 'cooldown') && guide !== null;
    let target;
    if (following) {
      this.guideHist = this.guideHist || [];
      this.guideHist.push({ t: this.t, v: guide });
      // How late they follow changes from breath to breath (0.3 to 1.8 s).
      this.delay = this.delay ?? 0.7;
      while (this.guideHist.length > 1 && this.guideHist[1].t <= this.t - this.delay) this.guideHist.shift();
      // ~0.7 s behind the guide, with breath-to-breath depth changes and a
      // little wobble, the way a real person follows.
      this.depth = this.depth ?? 1;
      if (guide < 0.02 && !this.wasLow) { this.depth = 0.6 + this.rand() * 0.7; this.delay = 0.3 + this.rand() * 1.5; }
      this.wasLow = guide < 0.02;
      target = (this.guideHist[0].v * 2 - 1) * this.depth + this.noise(0.35);
      this.chest += (target - this.chest) * Math.min(1, dt * 3);
    } else {
      this.breathPhase += (dt * this.breathRate) / 60;
      this.chest = Math.sin(2 * Math.PI * this.breathPhase);
    }
    if (this.talkingNow) this.chest = this.chest * 0.3 + this.noise(0.5);
    // Slow wobble rather than frame-to-frame jitter, like a real chest trace.
    this.wobble = (this.wobble || 0) * 0.94 + this.noise(0.05);
    const chestOut = this.chest * 0.8 + this.wobble + this.noise(0.015);
    this.traceBuf.push({ value: chestOut, timestamp: Math.round(this.t * 1e6) });

    // Pulse and HRV drift toward targets that depend on what the person is doing.
    let pulseTarget = 92, rmssdTarget = 26;
    if (phase === 'tide' || phase === 'cooldown') { pulseTarget = 77; rmssdTarget = 41; }
    if (phase === 'rehearse') { pulseTarget = this.talkingNow ? 99 : 84; rmssdTarget = 30; }
    const rate = this.talkingNow ? 0.35 : phase === 'cooldown' ? 0.22 : 0.05;
    this.pulse += (pulseTarget - this.pulse) * Math.min(1, dt * rate);
    this.rmssd += (rmssdTarget - this.rmssd) * Math.min(1, dt * 0.04);

    if (this.t - this.lastEmit < 0.5) return null;
    this.lastEmit = this.t;

    // Reported breathing rate: the guide's rate when following, else own pace.
    const shownRate = following && this.guideRate ? this.guideRate + this.noise(0.6) : this.breathRate + this.noise(0.8);
    const ts = Math.round(this.t * 1e6);
    const packet = {
      breathing: {
        rate: this.t > 4 ? [{ value: shownRate, confidence: 0.9, stable: this.t > 8, timestamp: ts }] : [],
        upperTrace: this.traceBuf,
      },
      cardio: {
        pulseRate: this.t > 6 ? [{ value: this.pulse + this.noise(1.2), confidence: 0.85, stable: this.t > 10, timestamp: ts }] : [],
        hrv: this.t > 15 ? [{ rmssd: this.rmssd + this.noise(1.5), stable: true, confidence: 0.8, timestamp: ts }] : [],
      },
      face: { talking: this.talkingEnabled ? [{ detected: this.talkingNow, stable: true, timestamp: ts }] : [] },
    };
    this.traceBuf = [];
    return packet;
  }

  setGuideRate(rate) { this.guideRate = rate; }
}

module.exports = { SignalSimulator };
