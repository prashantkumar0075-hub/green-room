'use strict';
// Counts events (camera frames, frames the SDK accepted) and reports their
// rate over a sliding window, so Green Room can show the real frame rate
// instead of guessing.

class RateMeter {
  constructor(windowSec = 3) { this.windowSec = windowSec; this.times = []; }
  add(tSec) {
    this.times.push(tSec);
    const cut = tSec - this.windowSec - 1;
    while (this.times.length && this.times[0] < cut) this.times.shift();
  }
  /** Events per second over the last windowSec, or null before a full window. */
  rate(nowSec) {
    const from = nowSec - this.windowSec;
    if (!this.times.length || this.times[0] > from + 0.5) return null;
    let n = 0;
    for (let i = this.times.length - 1; i >= 0 && this.times[i] >= from; i--) n++;
    return n / this.windowSec;
  }
  reset() { this.times = []; }
}

// Camera settings tried in order. The SDK is tuned for 1280x720 at 30 fps;
// 640x480 needs about a third of the work per frame on slower laptops.
const CAMERA_TIERS = Object.freeze([
  { width: 1280, height: 720, label: '1280×720' },
  { width: 640, height: 480, label: '640×480' },
]);

function cameraConstraints(tier) {
  const t = CAMERA_TIERS[Math.min(tier, CAMERA_TIERS.length - 1)];
  return { video: { width: { ideal: t.width }, height: { ideal: t.height }, frameRate: { ideal: 30, max: 30 } }, audio: false };
}

/** Plain-language message for a low frame rate stop. */
function lowFrameRateMessage({ cameraFps, sdkFps, tier }) {
  const parts = [];
  if (sdkFps != null) {
    const cam = cameraFps != null && cameraFps - sdkFps > 3 ? ` (your camera sent ${Math.round(cameraFps)})` : '';
    parts.push(`SmartSpectra received about ${Math.round(sdkFps)} frames a second${cam}, which is too few for a steady reading.`);
  } else if (cameraFps != null) {
    parts.push(`Your camera sent about ${Math.round(cameraFps)} frames a second, which is too few for a steady reading.`);
  } else {
    parts.push('SmartSpectra didn’t receive enough frames a second for a steady reading.');
  }
  if (cameraFps != null && cameraFps < 20) parts.push('Webcams slow down in dim light, so face a window or a lamp.');
  if (tier < CAMERA_TIERS.length - 1) parts.push(`Try again uses a lighter ${CAMERA_TIERS[tier + 1].label} camera setting.`);
  return parts.join(' ');
}

// SmartSpectra's own device check asks for 27 fps; below that its session
// can stop for low frame rate.
const TARGET_FPS = 27;

/**
 * Webcams lengthen their exposure in dim light, which caps the frame rate
 * (a 50 ms exposure allows at most 20 fps). Returns the constraint that sets
 * an exposure short enough for `fps`, or null if the camera can't.
 * exposureTime is in 100-microsecond units (Media Capture spec).
 */
function exposureForFps(caps, fps = 30) {
  if (!caps || !Array.isArray(caps.exposureMode) || !caps.exposureMode.includes('manual')) return null;
  const range = caps.exposureTime;
  if (!range || !Number.isFinite(range.min) || !Number.isFinite(range.max)) return null;
  const target = Math.floor((10000 / fps) * 0.9); // 90% of the frame interval
  const value = Math.min(range.max, Math.max(range.min, target));
  if (value > target) return null;
  return { exposureMode: 'manual', exposureTime: value };
}

module.exports = { RateMeter, CAMERA_TIERS, TARGET_FPS, cameraConstraints, lowFrameRateMessage, exposureForFps };
