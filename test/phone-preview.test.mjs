import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { allowedAddress, createPictureBudget, createPreviewRoutes, previewTargets } from '../src/phone-preview.mjs';
import { createLanShares, downstreamHeaders, lanAddresses, privateAddress, shareTarget, upstreamHeaders, withoutShareCookie } from '../src/lan-preview.mjs';
import { createTunnelShares, downloadCloudflared } from '../src/tunnel-preview.mjs';
import { adbText, androidDevices, bootedSimulators, createSimulators, imageSize } from '../src/simulators.mjs';
import { checkSummary, githubOverview, overviewFrom } from '../src/github-overview.mjs';
import { createWorkspaceRoutes } from '../src/workspace-routes.mjs';
import { phoneRemoteRoute } from '../src/phone-remote.mjs';
import { appCommandURLs } from '../src/project-commands.mjs';

// ---- The phone's allowlist.
test('a paired phone may read Preview and GitHub and act on pictures, video, LAN shares, and tunnels', () => {
  for (const path of ['/api/git/github?projectId=a', '/api/preview?projectId=a', '/api/preview/simulators', '/api/preview/simulator?id=ios:ABC']) assert.equal(phoneRemoteRoute('GET', path)?.level, 'look', path);
  for (const path of ['/api/git/github-context', '/api/preview/page/open', '/api/preview/page/input', '/api/preview/page/shot', '/api/preview/page/pick', '/api/preview/page/close',
    '/api/preview/simulator/input', '/api/preview/simulator/pick', '/api/preview/video/start', '/api/preview/video/answer', '/api/preview/video/stop', '/api/preview/lan/start', '/api/preview/lan/stop', '/api/preview/tunnel/start', '/api/preview/tunnel/stop']) assert.equal(phoneRemoteRoute('POST', path, {})?.level, 'act', path);
  for (const [method, path] of [['GET', '/api/preview/page'], ['POST', '/api/preview'], ['POST', '/api/preview/lan'], ['GET', '/api/preview/lan/start'], ['POST', '/api/git/github']]) assert.equal(phoneRemoteRoute(method, path, {}), null, `${method} ${path}`);
});

// ---- Expo's app links in Run output.
test('Expo links open on the phone only when they point at the local network or Expo’s tunnel', () => {
  const output = '› Metro waiting on exp://192.168.1.5:8081\n› Using development build\n› Metro waiting on exp+storefront://expo-development-client/?url=http%3A%2F%2F192.168.1.5%3A8081\n'
    + 'exp://evil.example.com:8081 exp://8.8.8.8:80 exp://abc-anonymous-8081.exp.direct exp+x://expo-development-client/?url=http%3A%2F%2Fevil.com exp://100.101.2.3:8081.';
  assert.deepEqual(appCommandURLs(output), ['exp://192.168.1.5:8081', 'exp+storefront://expo-development-client/?url=http%3A%2F%2F192.168.1.5%3A8081', 'exp://abc-anonymous-8081.exp.direct', 'exp://100.101.2.3:8081']);
  assert.deepEqual(appCommandURLs('\x1b[1mexp://user:pw@192.168.1.5:8081\x1b[0m'), []);
});

// ---- Targets and the picture allowance.
const state = {
  commands: [{ id: 'dev', name: 'Dev server' }, { id: 'test', name: 'Tests' }, { id: 'old', name: 'Old' }, { id: 'app', name: 'Expo' }],
  sessions: {
    dev: { status: 'running', urls: ['http://localhost:5173/', 'http://localhost:5173/'] },
    test: { status: 'exited', urls: ['http://localhost:9999/'] },
    old: { status: 'running', urls: ['http://192.168.1.5:3000/'] },
    app: { status: 'running', urls: [], apps: ['exp://192.168.1.5:8081'] },
  },
};
test('the phone can open only addresses a running command printed, under any of the computer’s local names', () => {
  const { web, apps } = previewTargets(state);
  assert.deepEqual(web, [{ url: 'http://localhost:5173/', name: 'Dev server', commandId: 'dev' }]);
  assert.deepEqual(apps, [{ url: 'exp://192.168.1.5:8081', name: 'Expo', commandId: 'app', expoGo: true }]);
  assert.equal(allowedAddress('http://127.0.0.1:5173/cart?x=1', web), true);
  assert.equal(allowedAddress('http://[::1]:5173/', web), true);
  for (const url of ['http://localhost:9999/', 'https://localhost:5173/', 'http://192.168.1.5:5173/', 'http://user:pw@localhost:5173/', 'file:///etc/passwd', 'javascript:alert(1)', '']) assert.equal(allowedAddress(url, web), false, url);
});

test('pictures are capped for each page and for the day, and the count starts again the next day', () => {
  let clock = new Date('2026-12-01T10:00:00').getTime();
  const budget = createPictureBudget({ session: 2, day: 3, now: () => clock });
  budget.take('a'); budget.take('a');
  assert.throws(() => budget.take('a'), error => error.status === 429 && /its 2 pictures/.test(error.message));
  budget.take('b');
  assert.throws(() => budget.take('c'), error => error.status === 429 && /3 pictures today/.test(error.message));
  clock += 24 * 60 * 60_000;
  assert.equal(budget.take('c').today, 1);
});

// ---- The routes, with a stand-in for the desktop app.
function harness({ desktop = true, running = state } = {}) {
  const attachments = [];
  const registry = {
    get: id => { if (id !== 'p1') throw Object.assign(Error('No workspace.'), { status: 404 }); return { id, folders: [{ name: 'app', path: '/work/app' }] }; },
    broker: () => ({ attachments: { put: input => { attachments.push(input); return { id: 'a'.repeat(64), name: input.name }; } } }),
  };
  const commands = { state: () => running };
  const calls = [];
  let picture = Buffer.from('first');
  const control = {
    pages: {
      opened: new Set(),
      async open(input) { calls.push(['open', input.url, input.device.width, input.allowed('http://127.0.0.1:5173/x'), input.allowed('http://localhost:9999/')]); this.opened.add('page-1'); return 'page-1'; },
      has(id) { return this.opened.has(id); },
      async shot() { return { data: picture, width: 780, height: 1688, viewport: { width: 390, height: 844 }, url: 'http://localhost:5173/', title: 'Shop', canGoBack: false }; },
      async input(id, action) { calls.push(['input', id, action.action]); },
      async pick(id, input) { calls.push(['pick', id, input.fx, input.folders.length]); return { name: 'preview-button.png', data: Buffer.from('png'), thumbnail: Buffer.from('jpg'), element: { tag: 'button' }, text: 'In the phone-size preview of localhost:5173, the “Buy” button (#buy): ' }; },
      close(id) { calls.push(['close', id]); this.opened.delete(id); },
    },
    video: { async start(source) { calls.push(['video', source.kind]); return { id: 'v1', offer: 'sdp', iceServers: [] }; }, async answer() { return { state: 'connecting' }; }, async stop(id) { calls.push(['stop-video', id]); } },
  };
  const shares = { started: [], addresses: () => ['192.168.1.5'], list: () => [], start: async input => { shares.started.push(input); return { id: 's1', links: [] }; }, stop: () => true, close() {} };
  const simulators = { list: async () => ({ devices: [{ id: 'ios:ABC', platform: 'ios', name: 'iPhone 17', os: 'iOS 27.0', taps: false }], tools: {} }), shot: async () => ({ image: Buffer.from('sim').toString('base64'), width: 600, height: 1300 }), input: async (id, action) => { calls.push(['sim', id, action.action]); return { done: true }; } };
  const routes = createPreviewRoutes({ registry, commands, simulators, shares, settle: async () => {}, json: (res, status, value) => { res.status = status; res.value = value; }, body: async req => req.input });
  if (desktop) routes.setDesktop(control);
  const call = async (method, path, input) => {
    const url = new URL(path, 'http://x'), res = {};
    const handled = await routes.route({ req: { method, input: input ?? {} }, res, url }).catch(error => { res.status = error.status || 500; res.value = { error: error.message }; return true; });
    return { handled, ...res };
  };
  return { call, calls, attachments, shares, routes, setPicture: value => { picture = value; } };
}

test('a page opens at phone size, sends a picture, and doesn’t send the same picture twice', async () => {
  const { call, calls } = harness();
  const opened = await call('POST', '/api/preview/page/open?projectId=p1', { url: 'http://localhost:5173/', device: 'phone' });
  assert.equal(opened.status, 200);
  assert.deepEqual(calls[0], ['open', 'http://localhost:5173/', 390, true, false]);
  assert.equal(opened.value.image, Buffer.from('first').toString('base64'));
  assert.equal(opened.value.used, 1);
  const same = await call('POST', '/api/preview/page/shot?projectId=p1', { id: 'page-1', since: opened.value.hash });
  assert.equal(same.value.same, true); assert.equal(same.value.image, undefined); assert.equal(same.value.used, 1);
  const tapped = await call('POST', '/api/preview/page/input?projectId=p1', { id: 'page-1', action: 'tap', fx: 0.5, fy: 0.1, since: opened.value.hash });
  assert.deepEqual(calls.at(-1), ['input', 'page-1', 'tap']);
  assert.equal(tapped.value.same, true);
  const quiet = await call('POST', '/api/preview/page/input?projectId=p1', { id: 'page-1', action: 'tap', picture: false });
  assert.deepEqual(quiet.value, { done: true });
});

test('the phone can’t open or navigate to an address the workspace didn’t print, nor another workspace’s page', async () => {
  const { call } = harness();
  assert.equal((await call('POST', '/api/preview/page/open?projectId=p1', { url: 'http://localhost:9999/' })).status, 403);
  assert.equal((await call('POST', '/api/preview/lan/start?projectId=p1', { url: 'http://localhost:6379/' })).status, 403);
  await call('POST', '/api/preview/page/open?projectId=p1', { url: 'http://localhost:5173/' });
  assert.equal((await call('POST', '/api/preview/page/input?projectId=p1', { id: 'page-1', action: 'navigate', url: 'http://localhost:9999/admin' })).status, 403);
  assert.equal((await call('POST', '/api/preview/page/input?projectId=p2', { id: 'page-1', action: 'tap' })).status, 404);
  assert.equal((await call('POST', '/api/preview/page/input?projectId=p1', { id: 'nope', action: 'tap' })).status, 404);
});

test('Point and tell adds the picked part as an attachment and gives the phone its sentence and a thumbnail', async () => {
  const { call, attachments } = harness();
  await call('POST', '/api/preview/page/open?projectId=p1', { url: 'http://localhost:5173/' });
  const picked = await call('POST', '/api/preview/page/pick?projectId=p1', { id: 'page-1', fx: 0.2, fy: 0.3, note: '  Make it bigger  ' });
  assert.equal(picked.status, 200);
  assert.equal(picked.value.text, 'In the phone-size preview of localhost:5173, the “Buy” button (#buy): Make it bigger');
  assert.equal(picked.value.thumbnail, `data:image/jpeg;base64,${Buffer.from('jpg').toString('base64')}`);
  assert.deepEqual(attachments, [{ name: 'preview-button.png', data: Buffer.from('png').toString('base64') }]);
});

test('without the desktop app, pages and video say why, while simulators and the Wi-Fi share still work', async () => {
  const { call, shares } = harness({ desktop: false });
  const opened = await call('POST', '/api/preview/page/open?projectId=p1', { url: 'http://localhost:5173/' });
  assert.equal(opened.status, 409); assert.match(opened.value.error, /desktop app/);
  assert.equal((await call('GET', '/api/preview?projectId=p1')).value.desktop, false);
  assert.equal((await call('GET', '/api/preview/simulators')).value.devices.length, 1);
  assert.equal((await call('GET', '/api/preview/simulator?id=ios:ABC')).value.width, 600);
  assert.equal((await call('POST', '/api/preview/lan/start?projectId=p1', { url: 'http://127.0.0.1:5173/' })).status, 200);
  assert.deepEqual(shares.started, [{ projectId: 'p1', url: 'http://127.0.0.1:5173/' }]);
});

test('video starts for the workspace’s own page and stops when the page closes', async () => {
  const { call, calls } = harness();
  await call('POST', '/api/preview/page/open?projectId=p1', { url: 'http://localhost:5173/' });
  assert.equal((await call('POST', '/api/preview/video/start?projectId=p1', { kind: 'page', id: 'other' })).status, 404);
  const started = await call('POST', '/api/preview/video/start?projectId=p1', { kind: 'page', id: 'page-1' });
  assert.equal(started.value.offer, 'sdp');
  assert.equal((await call('POST', '/api/preview/video/answer?projectId=p2', { id: 'v1', answer: 'x' })).status, 404);
  await call('POST', '/api/preview/page/close?projectId=p1', { id: 'page-1' });
  assert.ok(calls.some(entry => entry[0] === 'stop-video' && entry[1] === 'v1'));
  assert.ok(calls.some(entry => entry[0] === 'close' && entry[1] === 'page-1'));
});

// ---- Live on this Wi-Fi.
test('only private and Tailscale addresses count as the local network', () => {
  for (const address of ['192.168.1.5', '10.0.0.2', '172.16.4.1', '172.31.255.1', '100.64.0.1', '100.127.1.1', '::ffff:192.168.1.5', 'fe80::1', 'fd12::1', '127.0.0.1']) assert.equal(privateAddress(address), true, address);
  for (const address of ['8.8.8.8', '172.32.0.1', '100.128.0.1', '2001:db8::1', '', 'localhost']) assert.equal(privateAddress(address), false, address);
  assert.deepEqual(lanAddresses({ utun4: [{ address: '100.101.2.3', family: 'IPv4' }], lo0: [{ address: '127.0.0.1', family: 'IPv4', internal: true }], en0: [{ address: '192.168.1.5', family: 'IPv4' }, { address: 'fe80::1', family: 'IPv6' }], en5: [{ address: '8.8.8.8', family: 'IPv4' }] }), ['192.168.1.5', '100.101.2.3']);
  assert.equal(shareTarget('http://192.168.1.5:3000/'), null);
  assert.equal(shareTarget('http://user:pw@localhost:3000/'), null);
  assert.equal(shareTarget('http://localhost:3000/a')?.href, 'http://localhost:3000/a');
});

test('the dev server sees its own address and the page’s cookies, never the share’s key', () => {
  const target = new URL('http://localhost:5173/');
  assert.equal(withoutShareCookie('a=1; codeshi-preview-x=secret; b=2', 'codeshi-preview-x'), 'a=1; b=2');
  assert.equal(withoutShareCookie('codeshi-preview-x=secret', 'codeshi-preview-x'), null);
  assert.deepEqual(upstreamHeaders({ host: '192.168.1.5:61000', origin: 'http://192.168.1.5:61000', referer: 'http://192.168.1.5:61000/cart?x=1', cookie: 'codeshi-preview-x=k; sid=9', 'x-forwarded-for': '1.2.3.4', accept: '*/*' }, target, 'codeshi-preview-x'),
    { host: 'localhost:5173', origin: 'http://localhost:5173', referer: 'http://localhost:5173/cart?x=1', cookie: 'sid=9', accept: '*/*' });
  assert.deepEqual(downstreamHeaders({ location: 'http://localhost:5173/login?next=%2F', 'set-cookie': ['sid=1; Domain=localhost; Path=/; Secure; SameSite=None', 'theme=dark'] }, target),
    { location: '/login?next=%2F', 'set-cookie': ['sid=1; Path=/; SameSite=Lax', 'theme=dark'] });
  assert.equal(downstreamHeaders({ location: 'https://example.com/' }, target).location, 'https://example.com/');
});

const request = (url, headers = {}) => new Promise((resolve, reject) => {
  http.get(url, { headers }, res => { let body = ''; res.on('data', chunk => { body += chunk; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body })); }).on('error', reject);
});
test('a share lets in only the phone with its key, proxies the dev server and its live-reload WebSocket, and closes', async t => {
  const dev = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/plain' }); res.end(JSON.stringify({ host: req.headers.host, cookie: req.headers.cookie || null, path: req.url })); });
  dev.on('upgrade', (req, socket) => {
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nX-Host: ${req.headers.host}\r\nX-Origin: ${req.headers.origin}\r\n\r\n`);
    socket.on('data', data => socket.write(`echo:${data}`));
  });
  await new Promise(resolve => dev.listen(0, '127.0.0.1', resolve));
  const shares = createLanShares({ host: '127.0.0.1', interfaces: () => ({ en0: [{ address: '192.168.1.5', family: 'IPv4' }] }) });
  t.after(() => { shares.close(); dev.close(); });
  const share = await shares.start({ projectId: 'p1', url: `http://127.0.0.1:${dev.address().port}/shop` });
  assert.equal(share.links.length, 1);
  assert.match(share.links[0].url, /^http:\/\/192\.168\.1\.5:\d+\/shop\?codeshi-preview=[0-9a-f]{48}$/);
  // The same address in the same workspace reuses the share.
  assert.equal((await shares.start({ projectId: 'p1', url: `http://127.0.0.1:${dev.address().port}/` })).id, share.id);
  const local = link => link.replace('192.168.1.5', '127.0.0.1');
  const key = new URL(share.links[0].url).searchParams.get('codeshi-preview');

  assert.equal((await request(local(share.links[0].url).replace(key, 'f'.repeat(48)))).status, 403);
  assert.equal((await request(local(`http://192.168.1.5:${share.port}/shop`))).status, 403);
  assert.equal((await request(local(share.links[0].ping))).status, 204);
  const entered = await request(local(share.links[0].url));
  assert.equal(entered.status, 302); assert.equal(entered.headers.location, '/shop');
  const cookie = entered.headers['set-cookie'][0].split(';')[0];
  assert.match(entered.headers['set-cookie'][0], /HttpOnly; SameSite=Lax/);
  const page = await request(`http://127.0.0.1:${share.port}/shop?q=1`, { cookie: `${cookie}; sid=7` });
  assert.equal(page.status, 200);
  assert.deepEqual(JSON.parse(page.body), { host: `127.0.0.1:${dev.address().port}`, cookie: 'sid=7', path: '/shop?q=1' });

  const echoed = await new Promise((resolve, reject) => {
    const socket = net.connect(share.port, '127.0.0.1', () => socket.write(`GET /hmr HTTP/1.1\r\nHost: 192.168.1.5:${share.port}\r\nOrigin: http://192.168.1.5:${share.port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nCookie: ${cookie}\r\n\r\n`));
    let text = '';
    socket.on('data', data => { text += data; if (text.includes('\r\n\r\n') && !text.includes('echo:')) socket.write('ping'); if (text.includes('echo:ping')) { socket.destroy(); resolve(text); } });
    socket.on('error', reject);
  });
  assert.match(echoed, /101 Switching Protocols/);
  assert.match(echoed, new RegExp(`X-Host: 127\\.0\\.0\\.1:${dev.address().port}`));
  assert.match(echoed, new RegExp(`X-Origin: http://127\\.0\\.0\\.1:${dev.address().port}`));

  const refused = await new Promise(resolve => {
    const socket = net.connect(share.port, '127.0.0.1', () => socket.write('GET /hmr HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'));
    let text = ''; socket.on('data', data => { text += data; }); socket.on('close', () => resolve(text)); socket.on('error', () => resolve(text));
  });
  assert.match(refused, /403 Forbidden/);

  assert.equal(shares.stop(share.id), true);
  await assert.rejects(request(`http://127.0.0.1:${share.port}/shop`, { cookie }));
});

test('a share closes after it has gone unused for its idle time', async t => {
  let clock = 0;
  const dev = http.createServer((req, res) => res.end('ok'));
  await new Promise(resolve => dev.listen(0, '127.0.0.1', resolve));
  t.mock.timers.enable({ apis: ['setInterval'] });
  const shares = createLanShares({ host: '127.0.0.1', now: () => clock, idle: 1000, interfaces: () => ({ en0: [{ address: '10.0.0.4', family: 'IPv4' }] }) });
  t.after(() => { shares.close(); dev.close(); });
  const share = await shares.start({ projectId: 'p1', url: `http://localhost:${dev.address().port}/` });
  assert.equal(shares.list('p1').length, 1);
  clock = 5000; t.mock.timers.tick(60_000);
  assert.equal(shares.list('p1').length, 0);
  assert.equal(shares.stop(share.id), false);
});

test('a share needs the computer to be on a local network', async () => {
  const shares = createLanShares({ host: '127.0.0.1', interfaces: () => ({ lo0: [{ address: '127.0.0.1', family: 'IPv4', internal: true }] }) });
  await assert.rejects(shares.start({ projectId: 'p1', url: 'http://localhost:5173/' }), error => error.status === 409 && /isn’t on a Wi-Fi/.test(error.message));
  await assert.rejects(shares.start({ projectId: 'p1', url: 'http://10.0.0.1:5173/' }), error => error.status === 400);
  shares.close();
});

// ---- Live Tunnel (auto-download + pending poll).
function fakeCloudflaredSpawn(url = 'https://sample-tunnel.trycloudflare.com') {
  const calls = [];
  const spawnProcess = (bin, args) => {
    calls.push([bin, ...args]);
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), killed: false, kill() { this.killed = true; this.emit('exit', 0); } });
    queueMicrotask(() => child.stderr.emit('data', Buffer.from(`Your quick Tunnel has been created! Visit it at ${url}\n`)));
    return child;
  };
  return { calls, spawnProcess };
}

test('Live Tunnel auto-downloads cloudflared on first use, reports progress while downloading, and caches it', async () => {
  let finishDownload, downloads = 0;
  const { calls, spawnProcess } = fakeCloudflaredSpawn();
  const tunnels = createTunnelShares({
    installWaitMs: 25,
    findBinary: () => null,
    canAutoDownload: () => true,
    downloadBinary: ({ onProgress }) => {
      downloads++;
      onProgress?.({ percent: 45 });
      return new Promise(resolve => { finishDownload = () => resolve('/data/bin/cloudflared'); });
    },
    spawnProcess,
  });
  assert.equal(tunnels.available(), true);
  assert.equal(tunnels.installed(), false);
  const first = await tunnels.start({ projectId: 'p1', url: 'http://localhost:3000/app' });
  assert.equal(first.pending, true);
  assert.equal(first.percent, 45);
  assert.match(first.message, /45%/);
  // A second poll while still downloading shares the same download instead of starting another.
  const second = await tunnels.start({ projectId: 'p1', url: 'http://localhost:3000/app' });
  assert.equal(second.pending, true);
  assert.equal(downloads, 1);
  finishDownload();
  const ready = await tunnels.start({ projectId: 'p1', url: 'http://localhost:3000/app?x=1' });
  assert.equal(ready.url, 'https://sample-tunnel.trycloudflare.com/app?x=1');
  assert.equal(tunnels.installed(), true);
  assert.deepEqual(calls[0], ['/data/bin/cloudflared', 'tunnel', '--no-autoupdate', '--url', 'http://localhost:3000']);
  tunnels.close();
});

test('downloadCloudflared rejects binaries whose SHA-256 does not match and leaves no partial file', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'codeshi-cf-bad-'));
  try {
    const body = new ReadableStream({ start(controller) { controller.enqueue(Buffer.from('corrupted-binary')); controller.close(); } });
    await assert.rejects(
      downloadCloudflared({
        dataRoot: tmp,
        platform: 'linux',
        arch: 'x64',
        fetchImpl: async () => new Response(body, { status: 200, headers: { 'content-length': '16' } }),
      }),
      error => error.status === 502 && /integrity verification/.test(error.message),
    );
    assert.deepEqual(fs.readdirSync(path.join(tmp, 'bin')), []);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ---- Simulators.
test('simulators and emulators are read from simctl and adb, and typed text is escaped for the emulator’s shell', () => {
  assert.deepEqual(bootedSimulators({ devices: { 'com.apple.CoreSimulator.SimRuntime.iOS-27-0': [{ udid: 'AAAA-1', name: 'iPhone 17 Pro', state: 'Booted' }, { udid: 'BBBB', name: 'iPad', state: 'Shutdown' }, { udid: 'bad id;rm', name: 'X', state: 'Booted' }] } }),
    [{ id: 'ios:AAAA-1', platform: 'ios', name: 'iPhone 17 Pro', os: 'iOS 27.0' }]);
  assert.deepEqual(androidDevices('List of devices attached\nemulator-5554          device product:sdk model:Pixel_8 device:emu\nR58N offline\n\n'),
    [{ id: 'android:emulator-5554', platform: 'android', name: 'Pixel 8', os: 'Android', emulator: true }]);
  assert.equal(adbText('a b$(rm -rf ~);`x`'), 'a%sb\\$\\(rm%s\\-rf%s\\~\\)\\;\\`x\\`');
  assert.throws(() => adbText('héllo'), /plain characters/);
  assert.throws(() => adbText(''), /plain characters/);
});

test('picture sizes are read from PNG and JPEG headers', () => {
  const png = Buffer.alloc(24); png.writeUInt32BE(0x89504e47, 0); png.writeUInt32BE(1179, 16); png.writeUInt32BE(2556, 20);
  assert.deepEqual(imageSize(png), { width: 1179, height: 2556 });
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0, 0, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x03, 0x18, 0x04, 0xb0, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(imageSize(jpeg), { width: 1200, height: 792 });
  assert.equal(imageSize(Buffer.from('nope')), null);
});

test('simulator pictures and input run simctl and adb with their arguments as a list', async () => {
  const calls = [];
  const png = Buffer.alloc(24); png.writeUInt32BE(0x89504e47, 0); png.writeUInt32BE(1080, 16); png.writeUInt32BE(2400, 20);
  const exec = async (file, args) => {
    calls.push([file, ...args]);
    if (args[0] === 'simctl' && args[1] === 'list') return JSON.stringify({ devices: { 'x.SimRuntime.iOS-27-0': [{ udid: 'AAAA', name: 'iPhone 17', state: 'Booted' }] } });
    if (args[0] === 'devices') return 'List of devices attached\nemulator-5554 device model:Pixel_8\n';
    if (args.includes('screencap')) return png;
    // Like simctl, which writes the picture only to the file it's given.
    if (args.includes('screenshot')) { fs.writeFileSync(args.at(-1), png); return ''; }
    return '';
  };
  const sims = createSimulators({ exec, sips: null, tools: { xcrun: () => '/usr/bin/xcrun', adb: () => '/sdk/adb', idb: () => null } });
  const listed = await sims.list();
  assert.deepEqual(listed.devices.map(device => [device.id, device.taps]), [['ios:AAAA', false], ['android:emulator-5554', true]]);
  assert.equal((await sims.shot('ios:AAAA')).full.width, 1080);
  const screenshot = calls.find(call => call.includes('screenshot'));
  assert.deepEqual(screenshot.slice(0, 6), ['/usr/bin/xcrun', 'simctl', 'io', 'AAAA', 'screenshot', '--type=jpeg']);
  assert.ok(path.isAbsolute(screenshot[6]) && screenshot[6].startsWith(os.tmpdir()), 'the picture goes to a temporary folder');
  assert.equal(fs.existsSync(path.dirname(screenshot[6])), false, 'and the folder is removed afterwards');
  // A simulator that answers without a picture is a failure, not an empty picture for the phone.
  const silent = createSimulators({ exec: async () => '', sips: null, tools: { xcrun: () => '/usr/bin/xcrun', adb: () => '/sdk/adb', idb: () => null } });
  await assert.rejects(silent.shot('ios:AAAA'), error => error.status === 409 && /couldn’t take a picture/.test(error.message));
  await assert.rejects(silent.shot('android:emulator-5554'), error => error.status === 409);
  await sims.input('android:emulator-5554', { action: 'tap', fx: 0.5, fy: 0.25 });
  assert.deepEqual(calls.at(-1), ['/sdk/adb', '-s', 'emulator-5554', 'shell', 'input', 'tap', '540', '600']);
  await sims.input('android:emulator-5554', { action: 'type', text: 'hi there' });
  assert.deepEqual(calls.at(-1), ['/sdk/adb', '-s', 'emulator-5554', 'shell', 'input', 'text', 'hi%sthere']);
  await assert.rejects(sims.input('ios:AAAA', { action: 'tap', fx: 0.5, fy: 0.5 }), error => error.status === 409 && /idb/.test(error.message));
  await sims.input('ios:AAAA', { action: 'appearance', dark: true });
  assert.deepEqual(calls.at(-1), ['/usr/bin/xcrun', 'simctl', 'ui', 'AAAA', 'appearance', 'dark']);
  await assert.rejects(sims.input('android:emulator-5554', { action: 'open', url: "x://a'; reboot" }), /Enter a link/);
  await assert.rejects(sims.shot('ios:AA AA'), /Choose a running simulator/);
});

// ---- GitHub on the phone.
test('the GitHub overview lists open work, what was finished and Actions runs, with checks summed up', async () => {
  assert.deepEqual(checkSummary([{ __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'FAILURE' }, { __typename: 'CheckRun', status: 'IN_PROGRESS' }, { __typename: 'StatusContext', state: 'SUCCESS' }]), { total: 3, failed: 1, pending: 1, passed: 1, state: 'failing' });
  assert.equal(checkSummary([]).state, 'none');
  const calls = [];
  const run = async (bin, args, options) => {
    calls.push([bin, ...args]);
    if (bin !== 'gh') return options.cwd === '/w/app' ? 'git@github.com:acme/app.git\n' : '';
    if (args[0] === 'issue' && args.includes('open')) return JSON.stringify([{ number: 4, title: 'Login fails', labels: [{ name: 'bug', color: 'd73a4a' }], comments: [{}, {}], author: { login: 'ana' }, updatedAt: '2026-11-30T10:00:00Z', assignees: [{ login: 'bo' }], milestone: { title: 'v1' }, url: 'https://github.com/acme/app/issues/4' }]);
    if (args[0] === 'pr' && args.includes('open')) return JSON.stringify([{ number: 5, title: 'Fix login', isDraft: false, author: { login: 'ana' }, updatedAt: '2026-11-30T11:00:00Z', reviewDecision: 'CHANGES_REQUESTED', statusCheckRollup: [{ __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'SUCCESS' }], headRefName: 'fix', url: 'https://github.com/acme/app/pull/5' }]);
    if (args[0] === 'issue') return JSON.stringify([{ number: 2, title: 'Old', closedAt: '2026-11-01T00:00:00Z', stateReason: 'COMPLETED', url: 'javascript:alert(1)' }]);
    if (args[0] === 'pr') return JSON.stringify([{ number: 3, title: 'Merged', mergedAt: '2026-11-20T00:00:00Z', author: { login: 'bo' }, url: 'https://github.com/acme/app/pull/3' }]);
    if (args[0] === 'run') throw Error('Actions disabled');
    throw Error(`unexpected ${args.join(' ')}`);
  };
  const value = await githubOverview([{ id: 'f0', name: 'docs', path: '/w/docs' }, { id: 'f1', name: 'app', path: '/w/app' }], {}, { run });
  assert.equal(value.repo, 'acme/app'); assert.equal(value.folderId, 'f1');
  assert.deepEqual(value.repos, [{ folderId: 'f1', folder: 'app', repo: 'acme/app' }]);
  assert.deepEqual(value.issues[0], { number: 4, title: 'Login fails', url: 'https://github.com/acme/app/issues/4', author: 'ana', updatedAt: '2026-11-30T10:00:00Z', comments: 2, labels: [{ name: 'bug', color: 'd73a4a' }], assignees: ['bo'], milestone: 'v1' });
  assert.equal(value.pulls[0].review, 'changes'); assert.equal(value.pulls[0].checks.state, 'passing');
  assert.deepEqual(value.done.map(item => [item.kind, item.number, item.url]), [['pull', 3, 'https://github.com/acme/app/pull/3'], ['issue', 2, null]]);
  assert.deepEqual(value.runs, []);
  assert.ok(calls.every(call => call[0] !== 'gh' || call.includes('--repo')));
  await assert.rejects(githubOverview([{ id: 'f0', name: 'docs', path: '/w/docs' }], {}, { run }), error => error.status === 404 && /GitHub remote/.test(error.message));
  assert.equal(overviewFrom({ repo: 'a/b', issues: [{ number: 1, title: 'x'.repeat(500) }] }).issues[0].title.length, 200);
});

test('the GitHub overview is kept for 30 seconds unless the phone asks for it fresh', async () => {
  let reads = 0, clock = 0;
  const routes = createWorkspaceRoutes({ registry: { get: () => ({ folders: [] }) }, body: async () => ({}), json: (res, status, value) => Object.assign(res, { status, value }), readOverview: async () => ({ n: ++reads }), now: () => clock });
  const read = async query => { const res = {}; await routes({ req: { method: 'GET' }, res, url: new URL(`http://x/api/git/github?projectId=p1${query}`) }); return res.value.n; };
  assert.equal(await read(''), 1);
  assert.equal(await read(''), 1);
  assert.equal(await read('&fresh=1'), 2);
  clock = 31_000;
  assert.equal(await read(''), 3);
  assert.equal(await read('&folderId=f2'), 4);
});
