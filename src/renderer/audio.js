// Soft sound cues: a gentle rising tone while breathing in and a falling one
// while breathing out, so people can follow with their eyes closed.
export class CueSounds {
  constructor() { this.ctx = null; this.enabled = true; this.node = null; }

  unlock() {
    if (this.ctx) { this.ctx.resume?.(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (AC) this.ctx = new AC();
  }

  play(cue, seconds) {
    if (!this.enabled || !this.ctx) return;
    this.stop();
    const ctx = this.ctx, t = ctx.currentTime;
    const dur = Math.max(1, Math.min(7, seconds));
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    const [from, to] = cue === 'in' ? [220, 330] : [330, 196];
    osc.frequency.setValueAtTime(from, t);
    osc.frequency.exponentialRampToValueAtTime(to, t + dur);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.05, t + Math.min(0.6, dur / 3));
    gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t);
    osc.stop(t + dur + 0.05);
    this.node = osc;
  }

  stop() {
    if (this.node) { try { this.node.stop(); } catch { /* already stopped */ } this.node = null; }
  }
}
