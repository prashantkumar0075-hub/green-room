// Draws the stage: curtain, three spotlights whose brightness follows the
// "in sync" score, and the tide: the guide wave (gold, with the next few
// seconds shown ahead) and your live chest-breathing trace (white).
const PAST = 10;   // seconds of history on screen
const AHEAD = 4;   // seconds of guide shown ahead of "now"

export function drawStage(canvas, { session, now, guideShape, reducedMotion, talking }) {
  const g = canvas.getContext('2d');
  const W = canvas.width, H = canvas.height;
  if (!W || !H) return;
  const dpr = 1; // the canvas is sized at 1x (see resizeCanvas in app.js)

  // Curtain: drawn once per size and reused, to keep each frame cheap.
  g.drawImage(curtain(W, H), 0, 0);

  // Spotlights: dim at check-in, brighten with sync during the tide.
  const sync = session.phase === 'tide' ? (session.latestSync ?? 0) / 100
    : session.phase === 'cooldown' || session.phase === 'rehearse' ? 0.55 : 0.08;
  const sway = reducedMotion ? 0 : Math.sin(now * 0.4) * 0.03;
  const spots = [0.2, 0.5, 0.8];
  g.globalCompositeOperation = 'lighter';
  spots.forEach((sx, i) => {
    const level = session.phase === 'rehearse' && i !== 1 ? sync * 0.35 : sync;
    const x = W * (sx + (i === 1 ? 0 : sway * (i === 0 ? 1 : -1)));
    const beam = g.createLinearGradient(x, 0, x, H);
    beam.addColorStop(0, `rgba(255, 214, 140, ${0.05 + 0.32 * level})`);
    beam.addColorStop(1, 'rgba(255, 214, 140, 0)');
    g.fillStyle = beam;
    g.beginPath();
    g.moveTo(x - W * 0.02, 0);
    g.lineTo(x + W * 0.02, 0);
    g.lineTo(x + W * 0.16, H * 0.95);
    g.lineTo(x - W * 0.16, H * 0.95);
    g.closePath();
    g.fill();
  });
  // Floor pool of light
  const pool = g.createRadialGradient(W / 2, H * 0.96, 10, W / 2, H * 0.96, W * 0.45);
  pool.addColorStop(0, `rgba(255, 214, 140, ${0.08 + 0.3 * sync})`);
  pool.addColorStop(1, 'rgba(255, 214, 140, 0)');
  g.fillStyle = pool;
  g.fillRect(0, H * 0.6, W, H * 0.4);
  g.globalCompositeOperation = 'source-over';

  // Tide geometry
  const top = H * 0.48, bottom = H * 0.86;
  const mid = (top + bottom) / 2, amp = (bottom - top) / 2;
  const left = W * 0.06, right = W * 0.94;
  const nowX = left + (right - left) * (PAST / (PAST + AHEAD));
  const xOf = (t) => left + ((t - (now - PAST)) / (PAST + AHEAD)) * (right - left);
  const dim = session.phase === 'rehearse' ? 0.35 : 1;

  // "Now" marker
  g.strokeStyle = `rgba(255,255,255,${0.18 * dim})`;
  g.lineWidth = 1 * dpr;
  g.setLineDash([4 * dpr, 6 * dpr]);
  g.beginPath(); g.moveTo(nowX, top - 16 * dpr); g.lineTo(nowX, bottom + 16 * dpr); g.stroke();
  g.setLineDash([]);

  // Guide: history plus the next few seconds
  const guidePts = session.sync.guide.filter((p) => p.t >= now - PAST);
  if (session.pacer && (session.phase === 'tide' || session.phase === 'cooldown')) {
    const { phase, rate } = session.pacer;
    const share = session.pacer.o.inhaleShare;
    for (let dt = 0.05; dt <= AHEAD; dt += 0.05) guidePts.push({ t: now + dt, v: guideShape(phase + (dt * rate) / 60, share), ahead: true });
  }
  if (guidePts.length > 1) {
    g.lineWidth = 10 * dpr;
    g.lineCap = 'round';
    g.lineJoin = 'round';
    // Opaque colours: overlapping translucent caps would show as beads.
    g.strokeStyle = dim < 1 ? 'rgb(64, 52, 38)' : 'rgb(124, 98, 58)';
    pathOf(g, guidePts.filter((p) => !p.ahead), xOf, (v) => mid + amp - v * 2 * amp);
    g.stroke();
    g.strokeStyle = dim < 1 ? 'rgb(44, 37, 30)' : 'rgb(72, 60, 42)';
    pathOf(g, guidePts.filter((p) => p.ahead), xOf, (v) => mid + amp - v * 2 * amp);
    g.stroke();
    // Guide dot at "now"
    if (session.pacer && session.phase !== 'rehearse') {
      const y = mid + amp - session.pacer.value * 2 * amp;
      const glow = g.createRadialGradient(nowX, y, 0, nowX, y, 26 * dpr);
      glow.addColorStop(0, 'rgba(255, 230, 170, 0.95)');
      glow.addColorStop(1, 'rgba(255, 230, 170, 0)');
      g.fillStyle = glow;
      g.beginPath(); g.arc(nowX, y, 26 * dpr, 0, Math.PI * 2); g.fill();
    }
  }

  // Live chest trace, scaled to its own recent range, drawn the same way up as the guide.
  const live = session.sync.live.filter((p) => p.t >= now - PAST && p.t <= now);
  if (live.length > 4) {
    let lo = Infinity, hi = -Infinity;
    for (const p of live) { if (p.v < lo) lo = p.v; if (p.v > hi) hi = p.v; }
    const span = hi - lo || 1;
    const pol = session.sync.polarity || 1;
    const yOf = (v) => {
      const z = (v - lo) / span;                 // 0..1
      const zz = pol > 0 ? z : 1 - z;
      return mid + amp * 0.9 - zz * 1.8 * amp;
    };
    g.lineWidth = 2.5 * dpr;
    g.strokeStyle = talking ? 'rgba(255,255,255,0.35)' : 'rgba(255,255,255,0.92)';
    pathOf(g, live, xOf, yOf);
    g.stroke();
  } else {
    g.fillStyle = 'rgba(255,255,255,0.45)';
    g.font = `${14 * dpr}px "Segoe UI", system-ui, sans-serif`;
    g.textAlign = 'center';
    g.fillText('Waiting for your breathing signal…', W / 2, mid);
  }
}

// Breaks the line wherever samples are more than half a second apart (for
// example the guide pausing during the opening line).
let curtainCache = null;
function curtain(W, H) {
  if (curtainCache && curtainCache.width === W && curtainCache.height === H) return curtainCache;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  const bg = g.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#1d1029');
  bg.addColorStop(0.7, '#0b0810');
  bg.addColorStop(1, '#07060b');
  g.fillStyle = bg;
  g.fillRect(0, 0, W, H);
  g.globalAlpha = 0.18;
  for (let x = 0; x < W; x += 46) {
    const fold = g.createLinearGradient(x, 0, x + 46, 0);
    fold.addColorStop(0, '#000');
    fold.addColorStop(0.5, '#3a1d4a');
    fold.addColorStop(1, '#000');
    g.fillStyle = fold;
    g.fillRect(x, 0, 46, H * 0.75);
  }
  curtainCache = c;
  return c;
}

function pathOf(g, pts, xOf, yOf) {
  g.beginPath();
  let prevT = null;
  for (const p of pts) {
    const x = xOf(p.t), y = yOf(p.v);
    if (prevT === null || p.t - prevT > 0.5) g.moveTo(x, y); else g.lineTo(x, y);
    prevT = p.t;
  }
}
