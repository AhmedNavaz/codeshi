// The computer as a paired phone sees it (#207): its name, Codeshi's version, how long it has been up, its battery and
// Keep awake. Read when asked, with no telemetry. The battery is read at most once a minute.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';

const version = (() => { try { return JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version; } catch { return null; } })();
const BATTERY_EVERY = 60_000;
let battery = { at: 0, value: null, reading: null };

// macOS: `pmset -g batt`, such as "-InternalBattery-0 (id=…)	82%; discharging; 4:31 remaining". A Mac without a battery
// has no such line.
export function parsePmset(text) {
  const line = String(text || '').split('\n').find(row => /InternalBattery/.test(row));
  const found = line?.match(/(\d{1,3})%;\s*([a-zA-Z ]+?);/);
  if (!found) return null;
  const state = found[2].trim().toLowerCase();
  return { percent: Math.min(100, Number(found[1])), charging: state === 'charging' || state === 'finishing charge', charged: state === 'charged', plugged: /AC Power/.test(text) };
}
function readLinux() {
  try {
    const root = '/sys/class/power_supply', name = fs.readdirSync(root).find(item => /^BAT/.test(item));
    if (!name) return null;
    const percent = Number(fs.readFileSync(`${root}/${name}/capacity`, 'utf8')), state = fs.readFileSync(`${root}/${name}/status`, 'utf8').trim().toLowerCase();
    return Number.isFinite(percent) ? { percent, charging: state === 'charging', charged: state === 'full', plugged: state !== 'discharging' } : null;
  } catch { return null; }
}
function readBattery() {
  if (Date.now() - battery.at < BATTERY_EVERY) return Promise.resolve(battery.value);
  battery.reading ||= new Promise(resolve => {
    const done = value => { battery = { at: Date.now(), value, reading: null }; resolve(value); };
    if (process.platform === 'darwin') execFile('/usr/bin/pmset', ['-g', 'batt'], { timeout: 2000 }, (error, stdout) => done(error ? null : parsePmset(stdout)));
    else if (process.platform === 'linux') done(readLinux());
    else done(null);
  });
  return battery.reading;
}

export async function computerStatus({ keepAwake, startedAt }) {
  return {
    name: os.hostname().replace(/\.local$/, '').slice(0, 120),
    platform: process.platform,
    version,
    uptime: Math.round(os.uptime()),
    codeshiSince: startedAt,
    battery: await readBattery(),
    keepAwake,
  };
}
