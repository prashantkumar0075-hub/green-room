'use strict';
// Automated UI run: launches Green Room, runs a simulated warm-up at 8x speed,
// saves a screenshot per step to qa-output/, and fails on any console error.
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');

const out = path.join(__dirname, '..', 'qa-output');
fs.rmSync(out, { recursive: true, force: true });
const electron = require('electron'); // path to the binary
const args = ['.'];
if (process.getuid && process.getuid() === 0) args.push('--no-sandbox'); // CI containers run as root
let cmd = electron, cmdArgs = args;
if (process.platform === 'linux' && !process.env.DISPLAY) { cmd = 'xvfb-run'; cmdArgs = ['-a', '-s', '-screen 0 1400x900x24', electron, ...args]; }

const r = spawnSync(cmd, cmdArgs, { cwd: path.join(__dirname, '..'), env: { ...process.env, GREENROOM_QA: out }, stdio: 'inherit', timeout: 180000 });
const shots = fs.existsSync(out) ? fs.readdirSync(out).filter((f) => f.endsWith('.png')) : [];
const log = fs.existsSync(path.join(out, 'console.log')) ? fs.readFileSync(path.join(out, 'console.log'), 'utf8').trim() : '(no log)';
console.log(`screenshots: ${shots.join(', ') || 'none'}`);
console.log(`console warnings/errors: ${log || 'none'}`);
const ok = r.status === 0 && shots.some((f) => f.includes('ready-card')) && !/\[(error|warning|2|3|crash)\]/.test(log) && /demo video is saved/.test(log);
console.log(ok ? 'QA PASSED' : 'QA FAILED');
process.exit(ok ? 0 : 1);
