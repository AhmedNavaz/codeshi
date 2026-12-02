// The Codeshi app connected only on Wi-Fi (Remote access → Same Wi-Fi): it scans the Same Wi-Fi QR code, pairs with a
// sealed key exchange, and is then answered by the same code as Away from home, with no Firebase at all.
import assert from 'node:assert/strict';
import test from 'node:test';
import { token, roomKey, seal, open, handoverKeys, handoverShared } from '../public/phone-firebase.mjs';
import { createPhoneAccess } from '../src/phone-access.mjs';
import { createRemotePhoneAccess } from '../src/phone-remote.mjs';

const networks = () => [{ name: 'Test network', address: '127.0.0.1' }];

async function fixture(t) {
  const calls = [];
  const bridge = {
    local: () => ({ port: 5555, accessToken: 'private-desktop-token' }),
    handle: async (req, res) => {
      const chunks = []; for await (const chunk of req) chunks.push(chunk);
      calls.push({ path: req.url, method: req.method, phone: req.phoneClient, token: req.headers['x-ai-relay-token'] });
      res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: true, call: calls.length }));
    },
  };
  // No Firebase settings at all: a Wi-Fi-only connection never needs them.
  const remote = createRemotePhoneAccess({ ...bridge });
  const access = createPhoneAccess({ ...bridge, interfaces: networks, remote });
  t.after(() => access.close());
  const started = await access.manage({ action: 'start' });
  const base = started.url;
  const secretOf = state => new URL(state.invite.url).hash.match(/#pair=([a-f0-9]{64})/)[1];

  // What the app does with the Same Wi-Fi QR code.
  async function pair({ secret = secretOf(access.status()), code = '123456', deviceId = 'iphone-device-1' } = {}) {
    const mine = await handoverKeys(), request = { kind: 'pair', id: token(16), at: Date.now(), pub: mine.pub, code, name: 'Codeshi app · iPhone', deviceId };
    const response = await fetch(`${base}/codeshi/pair`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ box: await seal(await roomKey(secret), 'local-pair', 'request', request) }) });
    if (response.status !== 200) return { status: response.status, body: await response.json() };
    const reply = await response.json();
    const shared = await handoverShared(mine.privateKey, reply.pub, `local-pair:${request.id}`);
    const connection = await open(shared, 'local-pair', 'handover', reply.box);
    return { status: 200, reply, connection, key: await roomKey(connection.secret) };
  }
  async function send(connection, value, { request = { id: token(16), at: Date.now(), ...value } } = {}) {
    const key = await roomKey(connection.secret);
    const response = await fetch(`${base}/codeshi/${connection.room}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ box: await seal(key, connection.room, 'request', request) }) });
    const body = response.status === 200 ? await response.json() : null;
    return { status: response.status, reply: body?.box ? await open(key, connection.room, 'direct', body.box) : null, request };
  }
  return { access, remote, base, calls, pair, send };
}

test('the app pairs on Same Wi-Fi with the QR code, waits for approval, then works with no Firebase', async t => {
  const f = await fixture(t);
  const used = new URL(f.access.status().invite.url).hash.slice(6);
  const paired = await f.pair();
  assert.equal(paired.status, 200);
  assert.equal(paired.connection.state, 'pending');
  assert.equal(paired.connection.code, '123456');
  assert.match(paired.connection.room, /^[a-f0-9]{64}$/);
  assert.equal(JSON.stringify(paired.reply).includes(paired.connection.secret), false, 'The connection secret only travels sealed.');
  const device = f.access.status().devices.find(row => row.app);
  assert.equal(device.state, 'pending');
  assert.equal(device.code, '123456', 'The computer shows the number the app shows.');
  assert.equal(f.access.status().remote.devices.length, 0, 'It isn’t an Away from home phone.');

  assert.equal((await f.pair({ secret: used })).status, 403, 'The QR code works once.');

  const waiting = await f.send(paired.connection, { kind: 'session' });
  assert.equal(waiting.reply.state, 'pending');
  assert.equal((await f.send(paired.connection, { kind: 'api', method: 'GET', path: '/api/projects' })).reply.status, 401);
  assert.equal(f.calls.length, 0);

  await f.access.manage({ action: 'allow', id: device.id });
  const session = await f.send(paired.connection, { kind: 'session' });
  assert.equal(session.reply.state, 'active');
  assert.equal(session.reply.direct, undefined);
  assert.deepEqual(Object.keys(session.reply.changes).sort(), ['projects', 'update']);
  f.remote.notify('projects');
  const later = await f.send(paired.connection, { kind: 'session' });
  assert.equal(later.reply.changes.projects, session.reply.changes.projects + 1, 'The app learns what changed by checking in.');

  const read = await f.send(paired.connection, { kind: 'api', method: 'GET', path: '/api/projects' });
  assert.equal(read.reply.status, 200);
  assert.deepEqual(f.calls.at(-1), { path: '/api/projects', method: 'GET', phone: true, token: 'private-desktop-token' });
  // A repeat of the same request gets the same reply and isn't run again.
  const repeat = await f.send(paired.connection, {}, { request: read.request });
  assert.equal(repeat.reply.body.call, read.reply.body.call);
  assert.equal(f.calls.length, 1);
  // The same allowlist and Face ID rule as Away from home.
  assert.equal((await f.send(paired.connection, { kind: 'api', method: 'GET', path: '/api/phone' })).reply.status, 403);
  const merge = await f.send(paired.connection, { kind: 'api', method: 'POST', path: `/api/tasks/${'1'.repeat(8)}-1111-1111-1111-${'1'.repeat(12)}/merge`, body: {} });
  assert.equal(merge.reply.status, 403);
  assert.equal(f.calls.length, 1);
  assert.equal(f.access.status().devices.find(row => row.app).activeNow, true);
});

test('a Wi-Fi app connection refuses the wrong key, unknown connections and an old QR code', async t => {
  const f = await fixture(t);
  const paired = await f.pair();
  await f.access.manage({ action: 'allow', id: f.access.status().devices.find(row => row.app).id });
  const wrong = await f.send({ room: paired.connection.room, secret: token() }, { kind: 'session' });
  assert.equal(wrong.reply, null, 'Without the key nothing is answered.');
  assert.equal((await fetch(`${f.base}/codeshi/${'a'.repeat(64)}`)).status, 404);
  assert.equal((await fetch(`${f.base}/codeshi/${paired.connection.room}`)).status, 204);
  assert.equal((await f.pair({ secret: token() })).status, 403, 'A guessed or old QR code doesn’t pair.');
  // The pairing request is sealed with the QR code's secret; the app's ordinary requests can't pair.
  assert.equal((await f.send(paired.connection, { kind: 'pair', code: '654321' })).reply, null);
});

test('turning off Same Wi-Fi access disconnects the Wi-Fi app at once', async t => {
  const f = await fixture(t);
  const paired = await f.pair();
  await f.access.manage({ action: 'allow', id: f.access.status().devices.find(row => row.app).id });
  assert.equal((await f.send(paired.connection, { kind: 'session' })).reply.state, 'active');
  await f.access.manage({ action: 'stop' });
  assert.equal(f.remote.local.has(paired.connection.room), false);
  await f.access.manage({ action: 'start' });
  assert.equal(f.access.status().devices.length, 0);
  assert.equal((await fetch(`${f.access.status().url}/codeshi/${paired.connection.room}`)).status, 404);
});

test('allowing the app on Wi-Fi replaces its older Wi-Fi pairing, and removing it here ends it', async t => {
  const f = await fixture(t);
  const first = await f.pair();
  await f.access.manage({ action: 'allow', id: f.access.status().devices.find(row => row.app).id });
  await f.access.manage({ action: 'invite' });
  const second = await f.pair({ code: '222222' });
  const pending = f.access.status().devices.find(row => row.app && row.state === 'pending');
  await f.access.manage({ action: 'allow', id: pending.id });
  assert.deepEqual(f.access.status().devices.map(row => row.code), ['222222'], 'One phone, one connection.');
  assert.equal(f.remote.local.has(first.connection.room), false);
  await f.access.manage({ action: 'revoke', id: pending.id });
  assert.equal(f.access.status().devices.length, 0);
  assert.equal((await f.send(second.connection, { kind: 'session' })).status, 404);
});
