'use strict';
// "In sync" score: how closely the live chest-breathing trace follows the
// guide over the last few seconds. It is a rhythm match (Pearson correlation
// with a small lag search, because people follow a guide a beat late), shown
// as 0-100. It measures following a rhythm, nothing about health.

const WINDOW_SEC = 12;
const MAX_LAG_SEC = 2;
const STEP_SEC = 0.1;

class SyncMeter {
  constructor({ windowSec = WINDOW_SEC, maxLagSec = MAX_LAG_SEC } = {}) {
    this.windowSec = windowSec;
    this.maxLagSec = maxLagSec;
    this.guide = []; // {t (s), v}
    this.live = [];  // {t (s), v}
    this.polarity = 1;
  }

  addGuide(tSec, v) { this.guide.push({ t: tSec, v }); this.trim(tSec); }
  addLive(tSec, v) { this.live.push({ t: tSec, v }); this.trim(tSec); }

  trim(now) {
    const keep = now - this.windowSec - this.maxLagSec - 1;
    while (this.guide.length && this.guide[0].t < keep) this.guide.shift();
    while (this.live.length && this.live[0].t < keep) this.live.shift();
  }

  /** @returns {number|null} 0..100, or null when there isn't enough signal yet */
  score(now) {
    if (this.live.length < 20 || this.guide.length < 20) return null;
    const start = now - this.windowSec;
    if (this.live[0].t > start + 2) return null; // need most of a window of live trace
    const n = Math.round(this.windowSec / STEP_SEC);
    const liveS = resample(this.live, start, STEP_SEC, n);
    if (!liveS || variance(liveS) < 1e-12) return null;
    let best = 0, sign = 1;
    const lags = Math.round(this.maxLagSec / STEP_SEC);
    for (let k = 0; k <= lags; k++) {
      // live lags behind guide by k steps: compare live(t) with guide(t - k*step)
      const g = resample(this.guide, start - k * STEP_SEC, STEP_SEC, n);
      if (!g) continue;
      const r = pearson(g, liveS);
      if (Math.abs(r) > best) { best = Math.abs(r); sign = r < 0 ? -1 : 1; } // trace polarity is camera-dependent
    }
    this.polarity = sign; // lets the display draw the live line the same way up as the guide
    return Math.round(100 * Math.max(0, Math.min(1, best)));
  }
}

function resample(series, start, step, n) {
  if (series.length < 2) return null;
  const out = new Array(n);
  let j = 0;
  for (let i = 0; i < n; i++) {
    const t = start + i * step;
    while (j < series.length - 2 && series[j + 1].t < t) j++;
    const a = series[j], b = series[j + 1];
    if (t <= a.t) { out[i] = a.v; continue; }
    if (t >= b.t) { out[i] = b.v; continue; }
    out[i] = a.v + ((b.v - a.v) * (t - a.t)) / (b.t - a.t);
  }
  return out;
}

function mean(a) { let s = 0; for (const x of a) s += x; return s / a.length; }
function variance(a) { const m = mean(a); let s = 0; for (const x of a) s += (x - m) ** 2; return s / a.length; }
function pearson(a, b) {
  const ma = mean(a), mb = mean(b);
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i] - ma, y = b[i] - mb;
    num += x * y; da += x * x; db += y * y;
  }
  if (da === 0 || db === 0) return 0;
  return num / Math.sqrt(da * db);
}

module.exports = { SyncMeter, pearson, resample };
