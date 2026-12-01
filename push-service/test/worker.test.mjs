import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import test from 'node:test';
import { b64uEncode, createWorkerHandler } from '../src/index.mjs';

const { privateKey: apnsPrivateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const APNS_KEY_P8 = apnsPrivateKey.export({ type: 'pkcs8', format: 'pem' });

const { privateKey: fcmPrivateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const FCM_SERVICE_ACCOUNT_JSON = JSON.stringify({
  project_id: 'codeshi-phone-test',
  client_email: 'push@codeshi-phone-test.iam.gserviceaccount.com',
  private_key: fcmPrivateKey.export({ type: 'pkcs8', format: 'pem' }),
});

function makeSenderKeys() {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = privateKey.export({ format: 'jwk' });
  const rawPub = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]);
  return { privateKey, publicKey: b64uEncode(rawPub) };
}

function signBody(privateKey, pathname, rawBody, timestampSec) {
  const hash = createHash('sha256').update(rawBody).digest('hex');
  const canonical = `POST\n${pathname}\n${timestampSec}\n${hash}`;
  const sig = sign('sha256', Buffer.from(canonical), { key: privateKey, dsaEncoding: 'ieee-p1363' });
  return b64uEncode(sig);
}

function makeEnv(extra = {}) {
  return {
    GRANT_SECRET: 'test-grant-secret-at-least-32-chars-long',
    APNS_KEY_P8,
    APNS_KEY_ID: 'KEYID12345',
    APNS_TEAM_ID: '2W983VKWJH',
    APNS_BUNDLE_ID: 'com.codeshi.remote',
    FCM_SERVICE_ACCOUNT_JSON,
    ALLOW_SANDBOX: 'true',
    ...extra,
  };
}

const IOS_TOKEN = 'a'.repeat(64);
const ANDROID_TOKEN = 'fcmToken_example-1234567890:APA91bFakeRegistrationTokenValue';

test('binds an iOS alert token and delivers encrypted APNs notification with generic fallback only', async () => {
  const upstream = [];
  let clock = 1_780_000_000_000;
  const handler = createWorkerHandler({
    now: () => clock,
    fetch: async (url, init) => {
      upstream.push({ url, headers: init.headers, body: JSON.parse(init.body) });
      return new Response('', { status: 200 });
    },
  });
  const env = makeEnv();
  const sender = makeSenderKeys();

  const bindRes = await handler(new Request('https://push.codeshi.dev/v1/bind', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ platform: 'ios', kind: 'alert', token: IOS_TOKEN, senderKey: sender.publicKey, environment: 'sandbox' }),
  }), env);
  assert.equal(bindRes.status, 200);
  const { grant } = await bindRes.json();
  assert.match(grant, /^v1\./);

  const ciphertext = b64uEncode(Buffer.alloc(48, 7));
  const payload = JSON.stringify({ grant, ciphertext, kid: 'abcd1234', tag: 'attention:deadbeef', urgency: 'high', ttl: 1200 });
  const ts = Math.floor(clock / 1000);
  const sendRes = await handler(new Request('https://push.codeshi.dev/v1/send', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Codeshi-Timestamp': String(ts),
      'X-Codeshi-Signature': signBody(sender.privateKey, '/v1/send', payload, ts),
    },
    body: payload,
  }), env);
  assert.equal(sendRes.status, 200);
  assert.deepEqual(await sendRes.json(), { status: 'sent' });

  assert.equal(upstream.length, 1);
  assert.equal(upstream[0].url, `https://api.sandbox.push.apple.com/3/device/${IOS_TOKEN}`);
  assert.equal(upstream[0].headers['apns-push-type'], 'alert');
  assert.equal(upstream[0].headers['apns-topic'], 'com.codeshi.remote');
  assert.equal(upstream[0].headers['apns-priority'], '10');
  assert.equal(upstream[0].headers['apns-collapse-id'], 'attention:deadbeef');
  assert.equal(upstream[0].body.aps.alert.title, 'Codeshi');
  assert.equal(upstream[0].body.aps['mutable-content'], 1);
  assert.deepEqual(upstream[0].body.codeshi, { v: 1, ct: ciphertext, kid: 'abcd1234' });
});

test('refuses forged sender signatures, plaintext alert fields, and expired grants', async () => {
  let clock = 1_780_000_000_000;
  const handler = createWorkerHandler({ now: () => clock, fetch: async () => new Response('', { status: 200 }) });
  const env = makeEnv();
  const sender = makeSenderKeys();
  const attacker = makeSenderKeys();

  const { grant } = await (await handler(new Request('https://push.codeshi.dev/v1/bind', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ platform: 'ios', kind: 'alert', token: IOS_TOKEN, senderKey: sender.publicKey }),
  }), env)).json();

  const ts = Math.floor(clock / 1000);
  const ciphertext = b64uEncode(Buffer.alloc(48, 3));

  // Wrong sender private key.
  const body1 = JSON.stringify({ grant, ciphertext });
  const forged = await handler(new Request('https://push.codeshi.dev/v1/send', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Codeshi-Timestamp': String(ts), 'X-Codeshi-Signature': signBody(attacker.privateKey, '/v1/send', body1, ts) },
    body: body1,
  }), env);
  assert.equal(forged.status, 401);

  // Plaintext title/body refused even with valid signature.
  const body2 = JSON.stringify({ grant, ciphertext, title: 'secret workspace' });
  const plain = await handler(new Request('https://push.codeshi.dev/v1/send', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Codeshi-Timestamp': String(ts), 'X-Codeshi-Signature': signBody(sender.privateKey, '/v1/send', body2, ts) },
    body: body2,
  }), env);
  assert.equal(plain.status, 400);

  // Stale timestamp refused.
  const stale = await handler(new Request('https://push.codeshi.dev/v1/send', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Codeshi-Timestamp': String(ts - 600), 'X-Codeshi-Signature': signBody(sender.privateKey, '/v1/send', body1, ts - 600) },
    body: body1,
  }), env);
  assert.equal(stale.status, 401);

  // Expired grant refused.
  clock += 46 * 24 * 3600 * 1000;
  const expiredTs = Math.floor(clock / 1000);
  const expired = await handler(new Request('https://push.codeshi.dev/v1/send', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Codeshi-Timestamp': String(expiredTs), 'X-Codeshi-Signature': signBody(sender.privateKey, '/v1/send', body1, expiredTs) },
    body: body1,
  }), env);
  assert.equal(expired.status, 401);
});

test('delivers iOS Live Activity push-to-start, update and end with counts only, and maps 410/BadDeviceToken to gone', async () => {
  const upstream = [];
  let apnsStatus = 200;
  let apnsBody = '';
  const clock = 1_780_000_000_000;
  const handler = createWorkerHandler({
    now: () => clock,
    fetch: async (url, init) => {
      upstream.push({ url, headers: init.headers, body: JSON.parse(init.body) });
      return new Response(apnsBody, { status: apnsStatus });
    },
  });
  const env = makeEnv();
  const sender = makeSenderKeys();
  const ts = Math.floor(clock / 1000);

  const startGrant = (await (await handler(new Request('https://push.codeshi.dev/v1/bind', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ platform: 'ios', kind: 'live-activity-start', token: 'b'.repeat(64), senderKey: sender.publicKey }),
  }), env)).json()).grant;

  const updateGrant = (await (await handler(new Request('https://push.codeshi.dev/v1/bind', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ platform: 'ios', kind: 'live-activity-update', token: 'c'.repeat(64), senderKey: sender.publicKey }),
  }), env)).json()).grant;

  const send = async obj => {
    const raw = JSON.stringify(obj);
    return handler(new Request('https://push.codeshi.dev/v1/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Codeshi-Timestamp': String(ts), 'X-Codeshi-Signature': signBody(sender.privateKey, '/v1/send', raw, ts) },
      body: raw,
    }), env);
  };

  // Start via push-to-start grant
  const r1 = await send({ grant: startGrant, event: 'start', working: 2, needs: 0, timestamp: ts, staleDate: ts + 300 });
  assert.equal(r1.status, 200);
  assert.equal(upstream[0].headers['apns-push-type'], 'liveactivity');
  assert.equal(upstream[0].headers['apns-topic'], 'com.codeshi.remote.push-type.liveactivity');
  assert.equal(upstream[0].body.aps.event, 'start');
  assert.equal(upstream[0].body.aps['attributes-type'], 'LiveActivityAttributes');
  assert.deepEqual(upstream[0].body.aps.attributes, { url: 'codeshi://' });
  assert.deepEqual(upstream[0].body.aps['content-state'], { name: 'CodeshiStatus', props: JSON.stringify({ working: 2, needs: 0 }) });

  // Update via update grant
  const r2 = await send({ grant: updateGrant, event: 'update', working: 1, needs: 1, timestamp: ts, staleDate: ts + 300 });
  assert.equal(r2.status, 200);
  assert.equal(upstream[1].body.aps.event, 'update');
  assert.deepEqual(upstream[1].body.aps['content-state'], { name: 'CodeshiStatus', props: JSON.stringify({ working: 1, needs: 1 }) });

  // End via update grant
  const r3 = await send({ grant: updateGrant, event: 'end', working: 0, needs: 0, timestamp: ts, dismissalDate: ts });
  assert.equal(r3.status, 200);
  assert.equal(upstream[2].body.aps.event, 'end');
  assert.equal(upstream[2].body.aps['dismissal-date'], ts);

  // Dead token returns 410 gone
  apnsStatus = 400;
  apnsBody = JSON.stringify({ reason: 'BadDeviceToken' });
  const r4 = await send({ grant: updateGrant, event: 'update', working: 1, needs: 0, timestamp: ts });
  assert.equal(r4.status, 410);
  assert.deepEqual(await r4.json(), { status: 'gone' });
});

test('delivers Android encrypted alert via FCM HTTP v1 data-only message and maps UNREGISTERED to gone', async () => {
  const calls = [];
  let fcmStatus = 200;
  let fcmResponse = { name: 'projects/codeshi-phone-test/messages/1' };
  const clock = 1_780_000_000_000;
  const handler = createWorkerHandler({
    now: () => clock,
    fetch: async (url, init) => {
      calls.push({ url, init });
      if (url === 'https://oauth2.googleapis.com/token') {
        return new Response(JSON.stringify({ access_token: 'ya29.test-token', expires_in: 3600 }), { status: 200 });
      }
      return new Response(JSON.stringify(fcmResponse), { status: fcmStatus });
    },
  });
  const env = makeEnv();
  const sender = makeSenderKeys();
  const ts = Math.floor(clock / 1000);

  const { grant } = await (await handler(new Request('https://push.codeshi.dev/v1/bind', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ platform: 'android', kind: 'alert', token: ANDROID_TOKEN, senderKey: sender.publicKey }),
  }), env)).json();

  const ciphertext = b64uEncode(Buffer.alloc(52, 9));
  const raw = JSON.stringify({ grant, ciphertext, kid: 'k1234567', tag: 'finished:12345678', urgency: 'normal', ttl: 3600 });
  const res = await handler(new Request('https://push.codeshi.dev/v1/send', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Codeshi-Timestamp': String(ts), 'X-Codeshi-Signature': signBody(sender.privateKey, '/v1/send', raw, ts) },
    body: raw,
  }), env);
  assert.equal(res.status, 200);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].url, 'https://fcm.googleapis.com/v1/projects/codeshi-phone-test/messages:send');
  const sentBody = JSON.parse(calls[1].init.body);
  assert.equal(sentBody.message.token, ANDROID_TOKEN);
  assert.equal(sentBody.message.notification, undefined, 'Never sends plaintext notification via FCM.');
  assert.deepEqual(sentBody.message.data, { v: '1', ct: ciphertext, kid: 'k1234567', tag: 'finished:12345678' });

  // Unregistered Android token -> 410 gone
  fcmStatus = 404;
  fcmResponse = { error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } };
  const gone = await handler(new Request('https://push.codeshi.dev/v1/send', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Codeshi-Timestamp': String(ts), 'X-Codeshi-Signature': signBody(sender.privateKey, '/v1/send', raw, ts) },
    body: raw,
  }), env);
  assert.equal(gone.status, 410);
});
