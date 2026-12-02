import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createWorkerHandler } from '../push-service/src/index.mjs';
import { roomKey, seal, open } from '../public/phone-firebase.mjs';
import { createNativePush, decryptNativeAlert, encryptNativeAlert, nativePushEndpoint, opaqueTag } from '../src/native-push.mjs';
import { createRemotePhoneAccess } from '../src/phone-remote.mjs';
import { createWebPush } from '../src/web-push.mjs';

const config = {
  projectId: 'codeshi-phone',
  apiKey: 'test-key-for-phone-access-only',
  databaseURL: 'https://codeshi-phone-default-rtdb.europe-west1.firebasedatabase.app',
  phoneURL: 'https://codeshi-phone.web.app',
};
const clone = value => (value === undefined ? null : JSON.parse(JSON.stringify(value)));
const wait = async predicate => {
  const until = Date.now() + 3000;
  while (!(await predicate())) {
    if (Date.now() > until) throw Error('Remote condition did not arrive.');
    await new Promise(resolve => setTimeout(resolve, 5));
  }
};

class MemoryFirebase {
  values = new Map();
  watches = new Map();
  async identity() { return { uid: 'computer' }; }
  async request(key, method = 'GET', value) {
    if (method === 'DELETE') {
      for (const name of this.values.keys()) if (name === key || name.startsWith(`${key}/`)) this.values.delete(name);
      return null;
    }
    if (method === 'GET') {
      if (key === 'owners/computer') return Object.fromEntries([...this.values.keys()].filter(name => name.startsWith(`${key}/`)).map(name => [name.split('/').at(-1), true]));
      return clone(this.values.get(key));
    }
    this.values.set(key, clone(value));
    for (const listener of this.watches.get(key) || []) queueMicrotask(() => listener(clone(value)));
    return null;
  }
  watch(key, changed) {
    const values = this.watches.get(key) || new Set();
    values.add(changed);
    this.watches.set(key, values);
    return () => values.delete(changed);
  }
  close() { this.watches.clear(); }
}

const { privateKey: apnsPrivateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const WORKER_ENV = {
  GRANT_SECRET: 'integration-test-grant-secret-32-chars',
  APNS_KEY_P8: apnsPrivateKey.export({ type: 'pkcs8', format: 'pem' }),
  APNS_KEY_ID: 'TESTKEY123',
  APNS_TEAM_ID: '2W983VKWJH',
  APNS_BUNDLE_ID: 'com.codeshi.remote',
  ALLOW_SANDBOX: 'true',
};

test('encryptNativeAlert uses AES-256-GCM combined layout with AAD and opaqueTag hides workspace IDs', () => {
  const key = randomBytes(32).toString('base64url');
  const ct = encryptNativeAlert(key, { title: 'Waiting for you', body: 'secret-repo', tag: 'attention:proj-123', projectId: 'proj-123' });
  assert.ok(!ct.includes('secret-repo'));
  const plain = decryptNativeAlert(key, ct);
  assert.deepEqual(plain, { title: 'Waiting for you', body: 'secret-repo', tag: 'attention:proj-123', projectId: 'proj-123' });

  // Wrong key fails cleanly.
  assert.equal(decryptNativeAlert(randomBytes(32).toString('base64url'), ct), null);

  // Endpoint allowlist refuses arbitrary hosts & plain HTTP unless explicitly configured.
  assert.equal(nativePushEndpoint('https://push.codeshi.dev'), 'https://push.codeshi.dev');
  assert.equal(nativePushEndpoint('https://evil.example.com'), null);
  assert.equal(nativePushEndpoint('http://push.codeshi.dev'), null);
  assert.equal(nativePushEndpoint('http://127.0.0.1:8787', { allowedOrigins: ['http://127.0.0.1:8787'] }), 'http://127.0.0.1:8787');

  // Opaque tag never includes raw projectId.
  const tag = opaqueTag('attention:my-secret-workspace-id');
  assert.match(tag, /^attention:[a-f0-9]{16}$/);
  assert.ok(!tag.includes('my-secret-workspace-id'));
});

test('end-to-end native push & Live Activity flow from paired computer through Cloudflare Worker to APNs', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codeshi-native-push-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let clock = 1_780_000_000_000;
  const apnsCalls = [];
  let nextApnsStatus = 200;
  let nextApnsBody = '';

  const worker = createWorkerHandler({
    now: () => clock,
    fetch: async (url, init) => {
      apnsCalls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
      return new Response(nextApnsBody, { status: nextApnsStatus });
    },
  });
  const workerFetch = (url, init) => worker(new Request(url, init), WORKER_ENV);

  const keyFile = path.join(dir, 'phone-push-key.json');
  const storeFile = path.join(dir, 'phone-firebase-auth.json');
  const firebase = new MemoryFirebase();
  const webPush = createWebPush({ keyFile, now: () => clock });
  const nativePush = createNativePush({ keyFile, serviceURL: 'https://push.codeshi.dev', fetch: workerFetch, now: () => clock });

  const access = createRemotePhoneAccess({
    config,
    storeFile,
    clientFactory: () => firebase,
    push: webPush,
    nativePush,
    now: () => clock,
    local: () => ({ port: 5555, accessToken: 'desktop-token' }),
    handle: async (_req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{}'); },
  });
  t.after(() => access.close());

  // 1. Pair & approve phone
  const started = await access.manage({ action: 'start' });
  const [roomId, secret] = new URLSearchParams(new URL(started.invite.url).hash.slice(1)).get('remote').split('.');
  const rKey = await roomKey(secret);
  let reqSeq = 1;
  async function phoneSend(payload) {
    const id = String(reqSeq++).padStart(32, 'a');
    await firebase.request(`rooms/${roomId}/request`, 'PUT', { uid: 'phone-1', box: await seal(rKey, roomId, 'request', { ...payload, id, at: clock }) });
    let reply = null;
    await wait(async () => {
      const box = firebase.values.get(`rooms/${roomId}/out`);
      if (!box) return false;
      const decoded = await open(rKey, roomId, 'out', box).catch(() => null);
      if (decoded?.id === id) { reply = decoded; return true; }
      return false;
    });
    return reply;
  }

  // Pair
  const pairReply = await phoneSend({ kind: 'pair', name: 'Codeshi app · iPhone', code: '123456', deviceId: 'iphone-device-1' });
  assert.equal(pairReply.state, 'pending');
  await access.manage({ action: 'allow', id: roomId });

  // 2. Ask computer for push info
  const info = await phoneSend({ kind: 'push' });
  assert.equal(info.status, 200);
  assert.equal(info.body.key, nativePush.senderKey());
  assert.equal(info.body.serviceURL, 'https://push.codeshi.dev');
  assert.equal(info.body.nativeSubscribed, false);

  // 3. Phone binds APNs alert token with Worker and subscribes over sealed room
  const alertKey = randomBytes(32).toString('base64url');
  const bindAlert = await (await workerFetch('https://push.codeshi.dev/v1/bind', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ platform: 'ios', kind: 'alert', token: 'a'.repeat(64), senderKey: info.body.key, environment: 'production' }),
  })).json();
  const subReply = await phoneSend({
    kind: 'push',
    action: 'native-subscribe',
    subscription: { endpoint: 'https://push.codeshi.dev', platform: 'ios', grant: bindAlert.grant, encryptionKey: alertKey, kid: 'kid00001' },
  });
  assert.equal(subReply.status, 200);
  assert.equal(subReply.body.nativeSubscribed, true);
  assert.equal(access.status().devices[0].notifications, true);

  // 4. Foreground suppression: phone is active right now, so alert is held, not sent immediately.
  const plan = { moment: 'attention', urgency: 'high', ttl: 3600, message: { title: 'Waiting for you', body: 'my-private-app', tag: 'attention:proj-99', projectId: 'proj-99' } };
  assert.equal(await access.alert(plan), 0);
  assert.equal(apnsCalls.length, 0);

  // Phone goes to background -> held alert releases and arrives encrypted at APNs!
  await firebase.request(`rooms/${roomId}/request`, 'PUT', {
    uid: 'phone-1',
    box: await seal(rKey, roomId, 'request', { kind: 'session', active: false, quiet: true, id: String(reqSeq++).padStart(32, 'b'), at: clock }),
  });
  await wait(() => apnsCalls.length === 1);
  assert.equal(apnsCalls[0].headers['apns-push-type'], 'alert');
  assert.equal(apnsCalls[0].body.aps.alert.title, 'Codeshi');
  assert.equal(JSON.stringify(apnsCalls[0].body).includes('my-private-app'), false, 'Workspace name must never appear in plaintext.');
  const decrypted = decryptNativeAlert(alertKey, apnsCalls[0].body.codeshi.ct);
  assert.deepEqual(decrypted, plan.message);

  // 5. Register Live Activity push-to-start token -> trigger remote start -> report update token -> update -> end
  const bindStart = await (await workerFetch('https://push.codeshi.dev/v1/bind', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ platform: 'ios', kind: 'live-activity-start', token: 'b'.repeat(64), senderKey: info.body.key }),
  })).json();
  const laReg = await phoneSend({
    kind: 'push',
    action: 'live-activity-register',
    liveActivity: { enabled: true, endpoint: 'https://push.codeshi.dev', pushToStartGrant: bindStart.grant },
  });
  assert.equal(laReg.status, 200);
  assert.deepEqual(laReg.body.liveActivity, { enabled: true, remote: true });

  // While the app is open, or just left, it shows its own card: none is started by push, so there's never two.
  clock += 2000;
  assert.equal(await access.syncLiveActivity({ working: 2, needs: 0 }), 0);
  assert.equal(apnsCalls.length, 1);

  // Computer starts Live Activity remotely via push-to-start once the app has been away a while
  clock += 61_000;
  assert.equal(await access.syncLiveActivity({ working: 2, needs: 0 }), 1);
  assert.equal(apnsCalls.length, 2);
  assert.equal(apnsCalls[1].headers['apns-push-type'], 'liveactivity');
  assert.equal(apnsCalls[1].body.aps.event, 'start');
  assert.equal(apnsCalls[1].body.aps['content-state'].props, JSON.stringify({ working: 2, needs: 0 }));

  // Duplicate counts are skipped (no spam)
  clock += 2000;
  assert.equal(await access.syncLiveActivity({ working: 2, needs: 0 }), 0);
  assert.equal(apnsCalls.length, 2);

  // The pushed card never sent back its update key, so it can't be ended from here. When work stops and starts again it
  // isn't joined by a second card.
  clock += 2000;
  assert.equal(await access.syncLiveActivity({ working: 0, needs: 0 }), 0);
  clock += 2000;
  assert.equal(await access.syncLiveActivity({ working: 1, needs: 0 }), 0);
  assert.equal(apnsCalls.length, 2, 'One card on the lock screen, not two.');

  // Phone reports activity update token -> computer sends update, then ends when idle
  const bindUpdate = await (await workerFetch('https://push.codeshi.dev/v1/bind', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ platform: 'ios', kind: 'live-activity-update', token: 'c'.repeat(64), senderKey: info.body.key }),
  })).json();
  await phoneSend({
    kind: 'push',
    action: 'live-activity-register',
    liveActivity: { enabled: true, endpoint: 'https://push.codeshi.dev', updateGrant: bindUpdate.grant, activityId: 'act-1' },
  });

  clock += 2000;
  assert.equal(await access.syncLiveActivity({ working: 1, needs: 1 }), 1);
  assert.equal(apnsCalls[2].body.aps.event, 'update');
  assert.equal(apnsCalls[2].body.aps['content-state'].props, JSON.stringify({ working: 1, needs: 1 }));

  // Idle -> sends end and clears updateGrant
  clock += 2000;
  assert.equal(await access.syncLiveActivity({ working: 0, needs: 0 }), 1);
  assert.equal(apnsCalls[3].body.aps.event, 'end');

  // 6. APNs 410 gone discards nativePush subscription automatically
  clock += 30_000;
  nextApnsStatus = 410;
  nextApnsBody = JSON.stringify({ reason: 'Unregistered' });
  assert.equal(await access.alert(plan), 0);
  assert.equal(access.status().devices[0].notifications, false, 'Dead token must be discarded immediately.');
});
