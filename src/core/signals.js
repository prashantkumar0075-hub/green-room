'use strict';
// Turns a decoded SmartSpectra Metrics message into the small, flat shape
// Green Room works with. Every field is optional because each metrics packet
// only carries what the SDK produced since the last one.

function toNumber(x) {
  if (x == null) return null;
  if (typeof x === 'number') return x;
  if (typeof x === 'bigint') return Number(x);
  if (typeof x.toNumber === 'function') return x.toNumber(); // protobufjs Long
  const n = Number(x);
  return Number.isFinite(n) ? n : null;
}

function last(arr) {
  return Array.isArray(arr) && arr.length ? arr[arr.length - 1] : null;
}

function finite(v) {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/**
 * @param {object} m decoded presage.smartspectra.Metrics (or a plain object of the same shape)
 * @returns {{
 *   breathingRate: number|null, breathingRateConfidence: number|null, breathingRateStable: boolean,
 *   chestTrace: {t: number, v: number}[],
 *   pulseRate: number|null, pulseRateConfidence: number|null, pulseRateStable: boolean,
 *   hrvRmssd: number|null, hrvStable: boolean,
 *   talking: boolean|null
 * }}
 */
function normalizeMetrics(m) {
  const out = {
    breathingRate: null, breathingRateConfidence: null, breathingRateStable: false,
    chestTrace: [],
    pulseRate: null, pulseRateConfidence: null, pulseRateStable: false,
    hrvRmssd: null, hrvStable: false,
    talking: null,
  };
  if (!m || typeof m !== 'object') return out;

  const br = last(m.breathing && m.breathing.rate);
  if (br && finite(br.value) !== null && br.value > 0) {
    out.breathingRate = br.value;
    out.breathingRateConfidence = finite(br.confidence);
    out.breathingRateStable = !!br.stable;
  }

  const trace = (m.breathing && m.breathing.upperTrace) || [];
  for (const s of trace) {
    const t = toNumber(s.timestamp);
    const v = finite(s.value);
    if (t !== null && v !== null) out.chestTrace.push({ t, v });
  }

  const pr = last(m.cardio && m.cardio.pulseRate);
  if (pr && finite(pr.value) !== null && pr.value > 0) {
    out.pulseRate = pr.value;
    out.pulseRateConfidence = finite(pr.confidence);
    out.pulseRateStable = !!pr.stable;
  }

  const hrv = last(m.cardio && m.cardio.hrv);
  if (hrv && finite(hrv.rmssd) !== null && hrv.rmssd > 0) {
    out.hrvRmssd = hrv.rmssd;
    out.hrvStable = !!hrv.stable;
  }

  const talk = last(m.face && m.face.talking);
  if (talk && typeof talk.detected === 'boolean') out.talking = talk.detected;

  return out;
}

module.exports = { normalizeMetrics, toNumber };
