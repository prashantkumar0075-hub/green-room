'use strict';
// Small helpers for "relative to your own start" comparisons.

function median(values) {
  const v = values.filter(Number.isFinite).slice().sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

/** Collects readings in a time window and reports their median. */
class Window {
  constructor() { this.items = []; }
  add(tSec, value) { if (Number.isFinite(value)) this.items.push({ t: tSec, v: value }); }
  medianSince(tSec) { return median(this.items.filter(i => i.t >= tSec).map(i => i.v)); }
  medianBetween(a, b) { return median(this.items.filter(i => i.t >= a && i.t <= b).map(i => i.v)); }
  get size() { return this.items.length; }
}

/**
 * Seconds after `fromSec` until the pulse readings stay within `tolerance`
 * of `reference` for `holdSec`. null if that never happened.
 */
function settleTime(readings, fromSec, reference, tolerance = 4, holdSec = 5) {
  if (!Number.isFinite(reference)) return null;
  let runStart = null;
  for (const r of readings) {
    if (r.t < fromSec) continue;
    if (Math.abs(r.v - reference) <= tolerance) {
      if (runStart === null) runStart = r.t;
      if (r.t - runStart >= holdSec) return Math.max(0, runStart - fromSec);
    } else {
      runStart = null;
    }
  }
  return null;
}

module.exports = { median, Window, settleTime };
