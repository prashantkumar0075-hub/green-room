'use strict';
// Plain-language ready card. Every line compares the person only with their
// own reading from a few minutes earlier, and none of it says anything about
// health.

const r = (x) => Math.round(x);

function readyCard(s, { speakerName = '', talkTitle = '' } = {}) {
  const lines = [];
  const b = s.breathing, p = s.pulse, h = s.hrv;

  if (b.start != null && b.end != null) {
    lines.push({ key: 'breathing', label: 'Breathing', from: r(b.start), to: r(b.end), unit: 'breaths/min',
      text: `Your breathing went from ${r(b.start)} to ${r(b.end)} breaths a minute.` });
  }
  if (p.start != null && p.end != null) {
    lines.push({ key: 'pulse', label: 'Pulse', from: r(p.start), to: r(p.end), unit: 'bpm',
      text: `Your pulse read ${r(p.start)} at check-in and ${r(p.end)} at the end of the tide.` });
  }
  if (h.start != null && h.end != null) {
    lines.push({ key: 'hrv', label: 'HRV (RMSSD)', from: r(h.start), to: r(h.end), unit: 'ms',
      text: `Beat-to-beat variation (RMSSD) went from ${r(h.start)} to ${r(h.end)} ms.` });
  }
  if (s.sync.final != null) {
    lines.push({ key: 'sync', label: 'In sync', from: null, to: r(s.sync.final), unit: '%',
      text: `You matched the guide ${r(s.sync.final)}% over the last 30 seconds (best ${r(s.sync.best)}%).` });
  }
  if (s.speech.seconds != null) {
    const settle = s.speech.settleSec;
    lines.push({ key: 'speech', label: 'After your opening', from: null, to: settle != null ? r(settle) : null, unit: 's',
      text: settle != null
        ? `After your ${r(s.speech.seconds)}-second opening, your pulse was back within 4 beats of your pre-talk reading in ${r(settle)} seconds.`
        : `You rehearsed a ${r(s.speech.seconds)}-second opening. Your pulse hadn't returned to its pre-talk reading by the end of the cooldown, so take one more slow breath before you start.` });
  }

  const settled = (b.start != null && b.end != null && b.end < b.start) || (p.start != null && p.end != null && p.end < p.start);
  const headline = settled ? 'Steady. You’re ready.' : 'Warm-up done. Trust your first line.';
  const who = speakerName ? `${speakerName}, ` : '';
  const sub = talkTitle ? `${who}next up: ${talkTitle}` : (speakerName ? `${speakerName}, you’re up next.` : '');

  return {
    headline, sub, lines,
    footnote: 'Camera-based readings for general wellness only. Not a medical device, and not a measure of health or stress.',
  };
}

module.exports = { readyCard };
