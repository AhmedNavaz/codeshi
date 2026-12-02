// Capture the real native demo UI. Requires already-booted simulators with the development app open.
// This writes raw captures only; it never uploads to App Store Connect or starts/builds an app.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = fileURLToPath(new URL('../../', import.meta.url));
const { values } = parseArgs({ options: {
  'iphone-69': { type: 'string', default: process.env.CODESHI_SHOTS_69 },
  'iphone-63': { type: 'string', default: process.env.CODESHI_SHOTS_63 },
  port: { type: 'string', default: '8099' },
  output: { type: 'string', default: path.join(root, 'output/app-store') },
  help: { type: 'boolean', short: 'h' },
} });

if (values.help) {
  console.log('Usage: node mobile/store/capture.mjs --iphone-69 <UDID> --iphone-63 <UDID> [--port 8099] [--output <directory>]');
  console.log('Either simulator may be omitted. Environment alternatives: CODESHI_SHOTS_69 and CODESHI_SHOTS_63.');
  process.exit(0);
}

const output = path.resolve(values.output);
const devices = [
  { udid: values['iphone-69'], dir: path.join(output, 'screens'), label: '6.9-inch' },
  { udid: values['iphone-63'], dir: path.join(output, 'screens-6.3'), label: '6.3-inch' },
].filter(device => device.udid);
if (!devices.length) throw new Error('Supply --iphone-69 and/or --iphone-63 with booted simulator UDIDs. See --help.');
if (new Set(devices.map(device => device.udid)).size !== devices.length) throw new Error('Each display size needs a different simulator.');
const port = Number(values.port);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('--port must be an integer from 1024 to 65535.');
const booted = JSON.parse(execFileSync('xcrun', ['simctl', 'list', 'devices', 'booted', '--json'], { encoding: 'utf8' }));
const available = Object.values(booted.devices).flat();
for (const device of devices) {
  if (!available.some(item => item.udid === device.udid && item.state === 'Booted')) throw new Error(`${device.label} simulator ${device.udid} is not booted.`);
  fs.mkdirSync(device.dir, { recursive: true });
}

const steps = [
  { route: '/', name: '01-home', waitMs: 5000 },
  { route: '/workspace/demo-storefront?sheet=none', name: '02-chat', waitMs: 4500 },
  { route: '/workspace/demo-storefront?sheet=tools', name: '03-tools', waitMs: 3500 },
  // Dismiss the native modal before pushing another screen.
  { route: '/workspace/demo-storefront?sheet=none', name: null, waitMs: 2200 },
  { route: '/workspace/demo-api', name: '04-approval', waitMs: 4000 },
  { route: '/workspace/demo-storefront/pictures?kind=simulator&target=ios%3ADEMO-IPHONE&name=Checkout&taps=1', name: '05-preview', waitMs: 6000 },
  { route: '/workspace/demo-storefront/terminal?session=term-1', name: '06-terminal', waitMs: 8000 },
  { route: '/workspace/demo-storefront/review?task=task-rounding', name: '07-review', waitMs: 4000 },
  { route: '/workspace/demo-storefront/github', name: '08-github', waitMs: 4000 },
  { route: '/workspace/demo-storefront/plan', name: '09-plan', waitMs: 4000 },
  { route: '/workspace/demo-storefront/changes', name: '10-changes', waitMs: 4000 },
];

let currentRoute = '/';
const clients = new Map();
const server = http.createServer((req, res) => {
  const client = req.headers['x-codeshi-driver-client'];
  const reportedRoute = req.headers['x-codeshi-driver-route'];
  try {
    if (typeof client === 'string' && typeof reportedRoute === 'string') {
      clients.set(client, { at: Date.now(), route: decodeURIComponent(reportedRoute) });
    }
  } catch {
    res.writeHead(400).end('Invalid route header');
    return;
  }
  res.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'no-store' }).end(currentRoute);
});
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitForRoute(route) {
  const deadline = Date.now() + 120_000;
  while ([...clients.values()].filter(client => Date.now() - client.at < 4000 && client.route === route).length < devices.length) {
    if (Date.now() > deadline) throw new Error(`Waiting for ${devices.length} app(s) to acknowledge ${route}. Check Metro, the demo, and EXPO_PUBLIC_CODESHI_DRIVER.`);
    await sleep(250);
  }
}

await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(port, '127.0.0.1', resolve);
});
console.log(`Driver listening on http://127.0.0.1:${port}; waiting for ${devices.length} app(s).`);
try {
  for (const step of steps) {
    currentRoute = step.route;
    fs.writeFileSync(path.join(output, 'route.txt'), `${step.route}\n`);
    console.log(`Opening ${step.route}`);
    // The app acknowledges navigation, then the settle delay allows data, animations and web views to finish.
    await waitForRoute(step.route);
    await sleep(step.waitMs);
    if (!step.name) continue;
    for (const device of devices) {
      const target = path.join(device.dir, `${step.name}.png`);
      execFileSync('xcrun', ['simctl', 'io', device.udid, 'screenshot', target], { stdio: 'ignore' });
      console.log(`Saved ${device.label}: ${target}`);
    }
  }
} finally {
  server.close();
}
console.log('Raw captures complete. Inspect every image before copying it into the gallery.');
