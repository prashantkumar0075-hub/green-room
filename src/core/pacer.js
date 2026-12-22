'use strict';
// Adaptive breath guide. It starts at the pace the person is already
// breathing, then eases toward a slow, comfortable rhythm, and only steps
// down when they are keeping up. It never asks anyone to breathe faster
// than they started, and it never goes below the floor.

const DEFAULTS = Object.freeze({
  targetRate: 6,        // breaths per minute the guide eases toward
  floorRate: 5.5,       // never slower than this
  ceilingRate: 16,      // never start faster than this, whatever the check-in read
  stepShare: 0.12,      // each step closes 12% of the gap to the target...
  minStep: 0.25,        // ...but moves at least this much
  keepUpTolerance: 2,   // measured rate within this many breaths/min counts as keeping up
  inhaleShare: 0.4,     // 40% in, 60% out: a slightly longer out-breath
});

class Pacer {
  constructor(startRate, opts = {}) {
    this.o = { ...DEFAULTS, ...opts };
    const start = Number.isFinite(startRate) ? startRate : 12;
    this.rate = clamp(start, this.o.targetRate, this.o.ceilingRate);
    this.phase = 0;          // 0..1 within the current breath
    this.cycles = 0;
  }

  /** Advance the guide by dtSec. Returns true when a new breath begins. */
  tick(dtSec, measuredRate) {
    this.phase += (dtSec * this.rate) / 60;
    let newBreath = false;
    while (this.phase >= 1) {
      this.phase -= 1;
      this.cycles += 1;
      newBreath = true;
      // Step down after each breath, only if they kept up with the last one.
      if (this.isKeepingUp(measuredRate)) {
        const step = Math.max(this.o.minStep, (this.rate - this.o.targetRate) * this.o.stepShare);
        this.rate = Math.max(this.o.floorRate, this.o.targetRate, this.rate - step);
      }
    }
    return newBreath;
  }

  isKeepingUp(measuredRate) {
    if (!Number.isFinite(measuredRate)) return false;
    return Math.abs(measuredRate - this.rate) <= this.o.keepUpTolerance;
  }

  /** 'in' or 'out' for the current moment. */
  get cue() {
    return this.phase < this.o.inhaleShare ? 'in' : 'out';
  }

  /** Guide height 0..1: eases up during the in-breath, down during the out-breath. */
  get value() {
    return guideShape(this.phase, this.o.inhaleShare);
  }

  /** Seconds left in the current in- or out-breath, for the on-screen count. */
  get secondsLeftInCue() {
    const period = 60 / this.rate;
    const end = this.phase < this.o.inhaleShare ? this.o.inhaleShare : 1;
    return (end - this.phase) * period;
  }
}

function guideShape(phase, inhaleShare = DEFAULTS.inhaleShare) {
  const p = ((phase % 1) + 1) % 1;
  if (p < inhaleShare) return 0.5 - 0.5 * Math.cos(Math.PI * (p / inhaleShare));
  return 0.5 + 0.5 * Math.cos(Math.PI * ((p - inhaleShare) / (1 - inhaleShare)));
}

function clamp(x, lo, hi) { return Math.min(hi, Math.max(lo, x)); }

module.exports = { Pacer, guideShape, PACER_DEFAULTS: DEFAULTS };
