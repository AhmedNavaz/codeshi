// The Codeshi app's direct way on the same network (src/phone-direct.mjs): the same sealed requests as through
// Firebase, answered by the same code, and never run twice whichever way a copy comes.
import assert from 'node:assert/strict';
import test from 'node:test';
import { token, roomKey, seal, open } from '../public/phone-firebase.mjs';
import { createRemotePhoneAccess } from '../src/phone-remote.mjs';
import { createDirectListener, directPeer } from '../src/phone-direct.mjs';

const config = { projectId: 'codeshi-phone', apiKey: 'test-key-for-phone-access-only', databaseURL: 'https://codeshi-phone-default-rtdb.europe-west1.firebasedatabase.app', phoneURL: 'https://codeshi-phone.web.app' };
const clone = value => value === undefined ? null : JSON.parse(JSON.stringify(value));
const wait = async predicate => {
  const until = Date.now() + 3000;
  while (!predicate()) { if (Date.now() > until) throw Error('Remote condition did not arrive.'); await new Promise(resolve => setTimeout(resolve, 5)); }
};
class MemoryFirebase {
  values = new Map(); watches = new Map(); writes = [];
  async identity() { return { uid: 'computer' }; }
  async request(key, method = 'GET', value) {
    if (method === 'DELETE') { for (const name of this.values.keys()) if (name === key || name.startsWith(`${key}/`)) this.values.delete(name); return null; }
    if (method === 'GET') return key === 'owners/computer' ? {} : clone(this.values.get(key));
    this.values.set(key, clone(value)); this.writes.push({ key, value: clone(value) });
    for (const listener of this.watches.get(key) || []) queueMicrotask(() => listener(clone(value)));
    return null;
  }
  watch(key, changed) { const values = this.watches.get(key) || new Set(); values.add(changed); this.watches.set(key, values); return () => values.delete(changed); }
  close() { this.watches.clear(); }
}
// The computer reports one Wi-Fi address; the tests reach the listener on this machine's loopback, also private.
const interfaces = () => ({ en0: [{ address: '192.168.50.10', family: 'IPv4', internal: false }], lo0: [{ address: '127.0.0.1', family: 'IPv4', internal: true }] });

async function fixture(t) {
  const firebase = new MemoryFirebase(), calls = [];
  const access = createRemotePhoneAccess({ config, clientFactory: () => firebase, local: () => ({ port: 5555, accessToken: 'private-desktop-token' }), directOptions: { host: '127.0.0.1', interfaces },
    handle: async (req, res) => {
      const chunks = []; for await (const chunk of req) chunks.push(chunk);
      calls.push({ path: req.url, method: req.method, body: JSON.parse(Buffer.concat(chunks).toString() || '{}') });
      res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: true, call: calls.length }));
    } });
  t.after(() => access.close());
  const state = await access.manage({ action: 'start' });
  const [room, secret] = new URLSearchParams(new URL(state.invite.url).hash.slice(1)).get('remote').split('.'), key = await roomKey(secret);
  // Through Firebase, as the app does when the direct way isn't there.
  async function send(value, { request = { id: token(16), at: Date.now(), ...value } } = {}) {
    await firebase.request(`rooms/${room}/request`, 'PUT', { uid: 'phone', box: await seal(key, room, 'request', request) });
    let result;
    await wait(() => { const out = firebase.values.get(`rooms/${room}/out`); if (out && out !== result?.out) { const entry = { out }; result = entry; open(key, room, 'out', out).then(reply => { entry.value = reply; }); } return result?.value?.id === request.id; });
    return { value: result.value, request };
  }
  const url = () => `http://127.0.0.1:${access.status().direct.port}/codeshi/${room}`;
  // Straight to the listener, as the app does on the same network.
  async function direct(value, { request = { id: token(16), at: Date.now(), ...value }, sealWith = key } = {}) {
    const response = await fetch(url(), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ box: await seal(sealWith, room, 'request', request) }) });
    const body = response.status === 200 ? await response.json() : null;
    return { status: response.status, box: body?.box ?? null, reply: body?.box ? await open(key, room, 'direct', body.box) : null, request };
  }
  async function approve() { await send({ kind: 'pair', code: '123456' }); await access.manage({ action: 'allow', id: room }); }
  return { access, firebase, calls, room, key, send, direct, approve, url };
}

test('an approved app learns where to reach the computer directly, inside a sealed reply', async t => {
  const f = await fixture(t);
  const pending = await f.send({ kind: 'pair', code: '123456' });
  assert.equal(pending.value.direct, undefined, 'A phone waiting for approval isn’t told.');
  await f.access.manage({ action: 'allow', id: f.room });
  const session = await f.send({ kind: 'session' });
  assert.deepEqual(session.value.direct.addresses, ['192.168.50.10']);
  assert.ok(Number.isInteger(session.value.direct.port) && session.value.direct.port > 0);
  assert.equal(JSON.stringify(f.firebase.writes).includes('192.168.50.10'), false, 'The address is only ever written sealed.');
});

test('only an approved connection is answered directly, and a wrong path looks the same as an unknown connection', async t => {
  const f = await fixture(t);
  const port = f.access.status().direct.port;
  assert.equal((await fetch(f.url())).status, 404, 'Not approved yet.');
  assert.equal((await f.direct({ kind: 'api', method: 'GET', path: '/api/projects' })).status, 404);
  await f.approve();
  assert.equal((await fetch(f.url())).status, 204);
  assert.equal((await fetch(`http://127.0.0.1:${port}/codeshi/${'a'.repeat(64)}`)).status, 404);
  assert.equal((await fetch(`http://127.0.0.1:${port}/`)).status, 404);
  assert.equal((await fetch(f.url(), { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' })).status, 415);
  assert.equal(f.calls.length, 0);
});

test('a direct request runs once through the same handler, and its reply is sealed and never written to Firebase', async t => {
  const f = await fixture(t);
  await f.approve();
  const writes = f.firebase.writes.length;
  const result = await f.direct({ kind: 'api', method: 'POST', path: '/api/conversations/c/queue', body: { action: 'add', text: 'Only once' } });
  assert.equal(result.status, 200);
  assert.equal(JSON.stringify(result.box).includes('Only once'), false);
  assert.equal(result.reply.id, result.request.id);
  assert.equal(result.reply.status, 200);
  assert.deepEqual(result.reply.body, { ok: true, call: 1 });
  await assert.rejects(open(f.key, f.room, 'out', result.box), 'A direct reply can’t pass for one from Firebase.');
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].path, '/api/conversations/c/queue');
  assert.equal(f.firebase.writes.slice(writes).some(write => write.key.endsWith('/out')), false);
});

test('the same request sent again through Firebase after the direct way gets the same reply and isn’t run again', async t => {
  const f = await fixture(t);
  await f.approve();
  const first = await f.direct({ kind: 'api', method: 'POST', path: '/api/conversations/c/stop', body: {} });
  const again = await f.send(null, { request: first.request });
  assert.deepEqual(again.value.body, first.reply.body);
  assert.equal(f.calls.length, 1);
  // And the other way round: through Firebase first, then directly.
  const viaFirebase = await f.send({ kind: 'api', method: 'POST', path: '/api/conversations/c/messages', body: { text: 'Hello' } });
  const viaDirect = await f.direct(null, { request: viaFirebase.request });
  assert.deepEqual(viaDirect.reply.body, viaFirebase.value.body);
  assert.equal(f.calls.length, 2);
});

test('the direct way keeps the allowlist, the time window and the key, and answers only reading, acting and checking in', async t => {
  const f = await fixture(t);
  await f.approve();
  assert.equal((await f.direct({ kind: 'api', method: 'POST', path: '/api/phone-access', body: {} })).reply.status, 403);
  assert.equal((await f.direct({ kind: 'api', method: 'POST', path: '/api/git/commit', body: { message: 'x' } })).reply.status, 403, 'A change still needs Face ID.');
  assert.equal((await f.direct({ kind: 'api', method: 'POST', path: '/api/conversations/c/stop' }, { request: { id: token(16), at: Date.now() - 60_000, kind: 'api', method: 'POST', path: '/api/conversations/c/stop' } })).reply.status, 408);
  const other = await roomKey(token());
  assert.deepEqual(await f.direct({ kind: 'api', method: 'GET', path: '/api/projects' }, { sealWith: other }).then(result => [result.status, result.box]), [200, null]);
  for (const kind of ['logout', 'handover', 'pair', 'push']) assert.equal((await f.direct({ kind, code: '654321' })).box, null, `${kind} stays on Firebase.`);
  assert.equal(f.access.status().devices.length, 1, 'Logging out directly did nothing.');
  assert.equal(f.calls.length, 0);
  const session = await f.direct({ kind: 'session' });
  assert.equal(session.reply.state, 'active');
  assert.equal(session.reply.direct.port, f.access.status().direct.port);
});

test('an update says where the computer listens now, so the app keeps up after Codeshi restarts on another port', async t => {
  const f = await fixture(t);
  await f.approve();
  f.access.notify();
  let update = null;
  await wait(() => { const out = f.firebase.values.get(`rooms/${f.room}/out`); if (out) open(f.key, f.room, 'out', out).then(value => { if (value.event) update = value; }); return update; });
  assert.deepEqual(update.direct, f.access.status().direct);
  assert.equal(JSON.stringify(f.firebase.values.get(`rooms/${f.room}/out`)).includes('192.168.50.10'), false);
});

test('turning remote access off closes the direct way', async t => {
  const f = await fixture(t);
  await f.approve();
  const url = f.url();
  await f.access.manage({ action: 'stop' });
  assert.equal(f.access.status().direct, null);
  await assert.rejects(fetch(url));
});

test('the listener answers only on and from private addresses, and refuses an oversized body', async t => {
  let asked = 0;
  const listener = createDirectListener({ host: '127.0.0.1', interfaces, known: () => true, answer: async () => { asked++; return { sealed: true }; } });
  t.after(() => listener.stop());
  const { port, addresses } = await listener.start();
  assert.deepEqual(addresses, ['192.168.50.10']);
  const room = 'b'.repeat(64);
  const reply = await fetch(`http://127.0.0.1:${port}/codeshi/${room}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ box: { a: 1 } }) });
  assert.deepEqual(await reply.json(), { box: { sealed: true } });
  await assert.rejects(fetch(`http://127.0.0.1:${port}/codeshi/${room}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ box: 'x'.repeat(1_700_000) }) }));
  assert.equal(asked, 1);
  // A public address on either end, such as a forwarded port, gets no answer at all.
  assert.equal(directPeer('192.168.1.4', '192.168.1.20'), true);
  assert.equal(directPeer('100.101.1.2', '100.64.0.9'), true, 'Tailscale.');
  assert.equal(directPeer('::ffff:10.0.0.2', '::ffff:10.0.0.7'), true);
  assert.equal(directPeer('203.0.113.5', '192.168.1.20'), false);
  assert.equal(directPeer('192.168.1.4', '198.51.100.7'), false);
  assert.equal(directPeer(undefined, '192.168.1.20'), false);
});
