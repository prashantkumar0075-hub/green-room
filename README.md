# Green Room

**A three-minute warm-up for the minutes before you speak, driven by your live breathing and pulse.**

Built for the [Presage SmartSpectra SDK Challenge: Round Two](https://dev.to/challenges/presage-2026-12-09) on the [SmartSpectra Node.js / Electron SDK](https://www.npmjs.com/package/@smartspectra/node-sdk) (v3.5.0).

Before a client demo, a conference talk or an interview, most of us breathe fast and shallow without noticing. Breathing apps hand you a fixed pace, and if it's too far from where you are, you give up after two breaths. Green Room reads where you actually are through your webcam, starts the breath guide at *your* pace, and slows it only while you keep up. Then it has you say your opening line out loud and watches how quickly your pulse comes back afterwards.

![Green Room warm-up](https://raw.githubusercontent.com/prashantkumar0075-hub/green-room/main/docs/screenshots/03-tide.png)

**[Watch the 2-minute demo](https://github.com/prashantkumar0075-hub/green-room/blob/main/docs/green-room-demo.mp4)**: a real, live warm-up on a laptop webcam with SmartSpectra.

## What happens in a warm-up

| Step | Length | What the SDK reads | What Green Room does with it |
| --- | --- | --- | --- |
| **Check-in** | 20 s | breathing rate, pulse rate, HRV, chest-breathing trace | Takes your own starting point (medians, not single readings). |
| **Tide** | 90 s | breathing rate + live chest-breathing trace | A gold breath guide starts at your measured pace. After each breath, if your measured rate is within 2 breaths/min of the guide, the guide slows by 12% of the gap to 6 breaths/min. If you fall behind, it waits for you. Your live chest trace is drawn over the guide, and three stage spotlights brighten with your **In sync** score. |
| **Opening line** | up to 60 s | face *talking* detection, pulse rate | Shows your opening line as a teleprompter. It notices when you start speaking and moves on 3 s after you stop. |
| **Cooldown** | 20 s | pulse rate, breathing trace | Back to the guide while it times how long your pulse takes to return within 4 bpm of your pre-talk reading. |
| **Ready card** | | | Plain-language card comparing you only with your own check-in. Save it as a PNG if you like. |

### The "In sync" score
Pearson correlation between the guide wave and your live chest-breathing trace (`breathing.upperTrace`) over the last 12 seconds, searching 0 to 2 s of lag because people follow a guide a beat late. The absolute value is used because the trace's polarity depends on the camera. Shown as 0 to 100. It measures following a rhythm, nothing about health.

## SmartSpectra integration

- **Electron, the SDK's recommended desktop path:** `bindSmartSpectraIpc(win)` in the main process (`main.js`), the SDK preload bundled into `dist/preload.js`, and the renderer-side `SmartSpectraSDK` from `@smartspectra/node-sdk/renderer`, which captures the camera and streams frames to the native runtime.
- **Metrics requested:** `breathingMetrics` (chest and abdomen traces, breathing rate) plus `PULSE_RATE`, `HRV` and `TALKING`. If the API key isn't authorised for one of them (`kMetricNotAuthorized`), Green Room restarts with a smaller set instead of failing: no HRV → no talking detection (a "I've finished speaking" button takes over) → breathing only.
- **Decoding:** `decodeMetrics()` from `@smartspectra/node-sdk/messages`, then `src/core/signals.js` flattens the newest `breathing.rate`, `breathing.upperTrace`, `cardio.pulseRate`, `cardio.hrv` (RMSSD, `stable` only) and `face.talking`. Repeated trace samples across packets are dropped.
- **Guidance:** every `validationStatus` code is turned into a plain instruction ("Move a little closer", "It is too dark. Face a window or a lamp.").
- **Errors:** authentication, credits, network, camera and low-frame-rate errors each get a clear message; retryable ones get a *Try again* button. The camera is always released.

## Consent and data handling

- The camera stays off until you explicitly tick the live data processing consent box for the current warm-up and press **Start live warm-up**. A red **Camera on** indicator and a **Stop** button (or <kbd>Esc</kbd>) are on screen the whole time. The camera is released when the warm-up ends, on Stop, on any error and when the window closes.
- Electron grants the camera only to Green Room's own bundled page, video only. Every other permission is denied, navigation and pop-ups are blocked, and the page runs with a strict Content Security Policy.
- Green Room keeps readings in memory; it does not upload local recordings or ready cards. It saves local preferences (not consent or readings). It creates these user-requested files: the ready-card PNG when you press **Save card as image**, a recording of its own window when you tick **Record this warm-up**, and your API key (encrypted) when you tick **Remember it**.
- SmartSpectra processes raw camera frames locally. The SDK contacts Presage for key/usage validation and models. Its [automatic Insights processing](https://presagetech.com/docs/smartspectra-sdk/llm-insights) sends derived vitals (such as pulse, breathing and HRV) and session/request metadata to Presage and may use Anthropic; Presage stores Insights requests and responses under its [privacy policy](https://presagetech.com/legal/privacy-policy). No raw camera frames are uploaded.
- Green Room disables optional SDK diagnostics telemetry by default (`GREENROOM_TELEMETRY=1` opts in); this does not disable automatic Insights processing. See [SDK telemetry and privacy](https://presagetech.com/docs/smartspectra-sdk/telemetry-and-privacy). Green Room does not explicitly request or display LLM Insights. If you do not consent to live SDK processing, use the camera-off simulated rehearsal.
- Readings are for general wellness only. Green Room isn't a medical device, makes no diagnosis or treatment claims, and never labels anyone as stressed or anxious. It only compares you with your own reading from a few minutes earlier.

## Accessibility

- Soft rising and falling tones for in- and out-breaths, so you can do the whole warm-up with your eyes closed (<kbd>M</kbd> toggles them).
- Full keyboard use, visible focus, a skip link, and screen-reader announcements for each step.
- Reduced-motion option (follows the system setting by default).
- High-contrast dark theme sized for a laptop across the room.

## Run it

Requirements: Node.js 20 or later (24 LTS recommended), a webcam, and Windows x64, macOS on Apple Silicon or Linux x64/ARM64 (glibc 2.35+).

```bash
git clone https://github.com/prashantkumar0075-hub/green-room.git
cd green-room
npm install
npm start
```

Paste your API key from [physiology.presagetech.com](https://physiology.presagetech.com) into the key box on the start screen (tick *Remember it on this computer* to keep it, encrypted with your OS keychain where available). Or put `SMARTSPECTRA_API_KEY=…` in a `.env` file (see `.env.example`).

**Recording your own demo:** tick *Record this warm-up* on the start screen. Green Room records only its own window (no microphone) and saves a WebM file to `Videos/Green Room` on your computer when the ready card appears.

**Windows build:** `npm run package:win` produces a ready-to-run `out/Green Room-win32-x64/Green Room.exe`.

No API key or camera? Press **Try a simulated rehearsal** on the start screen. It runs the full flow on generated signals, clearly labelled *Simulated rehearsal · not your readings* everywhere.

### Tests

```bash
npm test     # 17 unit tests: pacer, sync score, metric decoding, session flow, ready card wording
npm run qa   # launches the app, runs a simulated warm-up at 8x, saves a screenshot per step to qa-output/ and fails on any console error
```

## Project layout

```
main.js                 Electron main: SmartSpectra IPC bridge, camera-only permissions, no disk writes
src/preload.js          SDK preload + a one-call config bridge (bundled with esbuild)
src/renderer/           UI: app.js (flow + SDK wiring), stage.js (canvas), audio.js (tones), index.html, styles.css
src/core/               DOM-free logic: signals, pacer, sync, session, readyCard, stats, simulator
test/                   node:test unit tests
scripts/qa.js           automated UI run
```

## Credits

- [SmartSpectra SDK](https://github.com/Presage-Security/SmartSpectra) by Presage Technologies (dependency, its own license).
- Electron and esbuild.
- Green Room's code is MIT licensed.
