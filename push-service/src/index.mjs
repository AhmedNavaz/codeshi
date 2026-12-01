// Stateless, zero-storage Cloudflare Worker push sender for the Codeshi native app (#23, #207).
//
// Security and privacy model:
// - Never stores tokens, keys, pairings or notification contents. Never logs request bodies, tokens or keys.
// - A paired phone binds its native push token (APNs device token, ActivityKit push-to-start/update token, or Android
//   FCM token) to its paired computer's P-256 public key via POST /v1/bind, receiving an HMAC-signed stateless grant.
// - The computer sends via POST /v1/send by presenting that grant AND signing the request timestamp + body hash with
//   the matching P-256 private key. Without both a valid grant and a valid sender signature, requests are rejected.
// - Alert notifications carry only opaque ciphertext (decrypted on the phone by the iOS Notification Service Extension
//   or Android push handler) plus hardcoded generic fallback text ("Codeshi"). Any caller-supplied plaintext title/body
//   is rejected.
// - Live Activity updates carry only integer working/needs counts and timestamps, matching expo-widgets'
//   LiveActivityAttributes schema.

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const MAX_BIND_BYTES = 2048;
const MAX_SEND_BYTES = 4096;
const GRANT_TTL_SECONDS = 45 * 24 * 3600;
const TIMESTAMP_SKEW_SECONDS = 300;
const APNS_JWT_TTL_MS = 45 * 60 * 1000;
const FCM_TOKEN_TTL_MS = 50 * 60 * 1000;
const FALLBACK_TITLE = 'Codeshi';
const FALLBACK_BODY = 'Open Codeshi to see what’s waiting.';
const LIVE_ACTIVITY_NAME = 'CodeshiStatus';
const LIVE_ACTIVITY_URL = 'codeshi://';
const LIVE_ACTIVITY_ATTRIBUTES_TYPE = 'LiveActivityAttributes';

const PLATFORMS = new Set(['ios', 'android']);
const KINDS = new Set(['alert', 'live-activity-start', 'live-activity-update']);
const ENVIRONMENTS = new Set(['production', 'sandbox']);
const URGENCIES = new Set(['high', 'normal']);
const FORBIDDEN_ALERT_FIELDS = new Set(['title', 'body', 'alert', 'aps', 'notification', 'message', 'text', 'workspace', 'projectName']);

export function b64uEncode(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = '';
  for (let i = 0; i < view.length; i++) binary += String.fromCharCode(view[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function b64uDecode(text) {
  if (typeof text !== 'string' || !/^[A-Za-z0-9_-]+$/.test(text)) return null;
  const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

function hex(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let out = '';
  for (let i = 0; i < view.length; i++) out += view[i].toString(16).padStart(2, '0');
  return out;
}

async function sha256Hex(input) {
  const data = typeof input === 'string' ? encoder.encode(input) : input;
  const digest = await crypto.subtle.digest('SHA-256', data);
  return hex(new Uint8Array(digest));
}

function pemToDer(pem) {
  if (typeof pem !== 'string') throw new Error('Missing PEM key.');
  const stripped = pem.replace(/-----BEGIN [A-Z0-9 ]+-----/g, '').replace(/-----END [A-Z0-9 ]+-----/g, '').replace(/\s+/g, '');
  if (!stripped) throw new Error('Empty PEM key.');
  const binary = atob(stripped);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export function isValidSenderKey(value) {
  const raw = b64uDecode(value);
  return Boolean(raw && raw.length === 65 && raw[0] === 0x04);
}

export function normalizeNativeToken(platform, token) {
  if (typeof token !== 'string') return null;
  const trimmed = token.trim();
  if (platform === 'ios') return /^[a-fA-F0-9]{64,256}$/.test(trimmed) ? trimmed.toLowerCase() : null;
  if (platform === 'android') return /^[A-Za-z0-9:_-]{20,512}$/.test(trimmed) ? trimmed : null;
  return null;
}

function isSafeTag(tag) {
  return typeof tag === 'string' && /^(?:[a-f0-9]{8,32}|(?:attention|finished|stopped)(?::[a-f0-9]{8,32})?)$/.test(tag);
}

async function importGrantKey(secret) {
  if (typeof secret !== 'string' || secret.length < 16) throw new Error('GRANT_SECRET is not configured.');
  return crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

export async function mintGrant(secret, claims, nowSec = Math.floor(Date.now() / 1000)) {
  const key = await importGrantKey(secret);
  const payload = {
    v: 1,
    p: claims.platform,
    k: claims.kind,
    t: claims.token,
    s: claims.senderKey,
    e: claims.environment || 'production',
    iat: nowSec,
    exp: nowSec + GRANT_TTL_SECONDS,
  };
  const encoded = b64uEncode(encoder.encode(JSON.stringify(payload)));
  const mac = await crypto.subtle.sign('HMAC', key, encoder.encode(`v1.${encoded}`));
  return { grant: `v1.${encoded}.${b64uEncode(new Uint8Array(mac))}`, expiresAt: payload.exp * 1000 };
}

export async function verifyGrant(secret, grant, nowSec = Math.floor(Date.now() / 1000)) {
  if (typeof grant !== 'string' || grant.length > 2048) return null;
  const parts = grant.split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') return null;
  const macBytes = b64uDecode(parts[2]);
  const payloadBytes = b64uDecode(parts[1]);
  if (!macBytes || !payloadBytes) return null;
  const key = await importGrantKey(secret);
  const ok = await crypto.subtle.verify('HMAC', key, macBytes, encoder.encode(`v1.${parts[1]}`));
  if (!ok) return null;
  let claims;
  try {
    claims = JSON.parse(decoder.decode(payloadBytes));
  } catch {
    return null;
  }
  if (!claims || claims.v !== 1 || !PLATFORMS.has(claims.p) || !KINDS.has(claims.k) || !ENVIRONMENTS.has(claims.e)) return null;
  if (!isValidSenderKey(claims.s) || !normalizeNativeToken(claims.p, claims.t)) return null;
  if (!Number.isInteger(claims.exp) || claims.exp <= nowSec) return null;
  return claims;
}

export async function verifySenderSignature({ senderKey, signature, timestamp, method, pathname, rawBody, nowSec = Math.floor(Date.now() / 1000) }) {
  const ts = Number(timestamp);
  if (!Number.isInteger(ts) || Math.abs(nowSec - ts) > TIMESTAMP_SKEW_SECONDS) return false;
  const rawPub = b64uDecode(senderKey);
  const rawSig = b64uDecode(signature);
  if (!rawPub || rawPub.length !== 65 || rawPub[0] !== 0x04 || !rawSig || rawSig.length !== 64) return false;
  try {
    const publicKey = await crypto.subtle.importKey('raw', rawPub, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    const canonical = `${method.toUpperCase()}\n${pathname}\n${ts}\n${await sha256Hex(rawBody)}`;
    return await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, publicKey, rawSig, encoder.encode(canonical));
  } catch {
    return false;
  }
}

export function buildApnsAlertPayload({ ciphertext, kid }) {
  return {
    aps: {
      alert: { title: FALLBACK_TITLE, body: FALLBACK_BODY },
      'mutable-content': 1,
      sound: 'default',
    },
    codeshi: {
      v: 1,
      ct: ciphertext,
      ...(kid ? { kid } : {}),
    },
  };
}

export function buildFcmDataPayload({ token, ciphertext, kid, tag, urgency, ttl }) {
  return {
    message: {
      token,
      android: {
        priority: urgency === 'high' ? 'HIGH' : 'NORMAL',
        ttl: `${ttl}s`,
        ...(tag ? { collapse_key: tag } : {}),
      },
      data: {
        v: '1',
        ct: ciphertext,
        ...(kid ? { kid } : {}),
        ...(tag ? { tag } : {}),
      },
    },
  };
}

export function buildApnsLiveActivityPayload({ event, working, needs, timestamp, staleDate, dismissalDate }) {
  const props = JSON.stringify({ working, needs });
  const aps = {
    timestamp,
    event,
    'content-state': {
      name: LIVE_ACTIVITY_NAME,
      props,
    },
  };
  if (event === 'start') {
    aps['attributes-type'] = LIVE_ACTIVITY_ATTRIBUTES_TYPE;
    aps.attributes = { url: LIVE_ACTIVITY_URL };
    aps.alert = {
      title: FALLBACK_TITLE,
      body: needs > 0 ? `${needs} need you` : `${working} working`,
    };
  }
  if (event !== 'end' && Number.isInteger(staleDate)) aps['stale-date'] = staleDate;
  if (event === 'end' && Number.isInteger(dismissalDate)) aps['dismissal-date'] = dismissalDate;
  return { aps };
}

function createWindowLimiter({ max, windowMs }) {
  const buckets = new Map();
  return (key, nowMs) => {
    const bucket = buckets.get(key);
    if (!bucket || nowMs >= bucket.resetAt) {
      if (buckets.size > 4096) {
        for (const [k, v] of buckets) if (nowMs >= v.resetAt) buckets.delete(k);
      }
      buckets.set(key, { count: 1, resetAt: nowMs + windowMs });
      return { ok: true, retryAfter: 0 };
    }
    if (bucket.count >= max) return { ok: false, retryAfter: Math.max(1, Math.ceil((bucket.resetAt - nowMs) / 1000)) };
    bucket.count += 1;
    return { ok: true, retryAfter: 0 };
  };
}

function json(status, body, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...extraHeaders,
    },
  });
}

async function readTextLimited(request, maxBytes) {
  const declared = Number(request.headers.get('content-length') || 0);
  if (Number.isFinite(declared) && declared > maxBytes) return { error: json(413, { error: 'Request is too large.' }) };
  const buf = await request.arrayBuffer();
  if (buf.byteLength > maxBytes) return { error: json(413, { error: 'Request is too large.' }) };
  return { text: decoder.decode(buf) };
}

function createCredentialCaches(fetchImpl, now) {
  let apnsCache = null;
  let fcmCache = null;

  async function apnsJwt(env) {
    const nowMs = now();
    if (apnsCache && apnsCache.keyId === env.APNS_KEY_ID && apnsCache.teamId === env.APNS_TEAM_ID && nowMs < apnsCache.expiresAt) {
      return apnsCache.token;
    }
    if (!env.APNS_KEY_P8 || !env.APNS_KEY_ID || !env.APNS_TEAM_ID) throw new Error('APNs credentials are not configured.');
    const privateKey = await crypto.subtle.importKey('pkcs8', pemToDer(env.APNS_KEY_P8), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
    const header = b64uEncode(encoder.encode(JSON.stringify({ alg: 'ES256', kid: env.APNS_KEY_ID })));
    const claims = b64uEncode(encoder.encode(JSON.stringify({ iss: env.APNS_TEAM_ID, iat: Math.floor(nowMs / 1000) })));
    const signingInput = `${header}.${claims}`;
    const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, encoder.encode(signingInput));
    const token = `${signingInput}.${b64uEncode(new Uint8Array(sig))}`;
    apnsCache = { keyId: env.APNS_KEY_ID, teamId: env.APNS_TEAM_ID, token, expiresAt: nowMs + APNS_JWT_TTL_MS };
    return token;
  }

  async function fcmAccessToken(env) {
    const nowMs = now();
    if (fcmCache && nowMs < fcmCache.expiresAt) return fcmCache;
    if (!env.FCM_SERVICE_ACCOUNT_JSON) throw new Error('FCM credentials are not configured.');
    const account = typeof env.FCM_SERVICE_ACCOUNT_JSON === 'string' ? JSON.parse(env.FCM_SERVICE_ACCOUNT_JSON) : env.FCM_SERVICE_ACCOUNT_JSON;
    if (!account?.project_id || !account?.client_email || !account?.private_key) throw new Error('FCM service account is incomplete.');
    const privateKey = await crypto.subtle.importKey('pkcs8', pemToDer(account.private_key), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
    const iat = Math.floor(nowMs / 1000);
    const header = b64uEncode(encoder.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' })));
    const claims = b64uEncode(encoder.encode(JSON.stringify({
      iss: account.client_email,
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: 'https://oauth2.googleapis.com/token',
      iat,
      exp: iat + 3600,
    })));
    const signingInput = `${header}.${claims}`;
    const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, encoder.encode(signingInput));
    const assertion = `${signingInput}.${b64uEncode(new Uint8Array(sig))}`;
    const response = await fetchImpl('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=${encodeURIComponent(assertion)}`,
    });
    if (!response.ok) throw new Error(`FCM OAuth token request failed (${response.status}).`);
    const data = await response.json();
    if (!data?.access_token) throw new Error('FCM OAuth response missing access_token.');
    fcmCache = { projectId: account.project_id, accessToken: data.access_token, expiresAt: nowMs + FCM_TOKEN_TTL_MS };
    return fcmCache;
  }

  return { apnsJwt, fcmAccessToken };
}

function isApnsGone(status, reason) {
  if (status === 410) return true;
  return status === 400 && ['BadDeviceToken', 'Unregistered', 'DeviceTokenNotForTopic'].includes(reason);
}

function isFcmGone(status, body) {
  if (status === 404) return true;
  const code = body?.error?.details?.find?.(d => d?.errorCode)?.errorCode || body?.error?.status || '';
  return code === 'UNREGISTERED' || (status === 400 && /registration token/i.test(body?.error?.message || ''));
}

export function createWorkerHandler({ fetch: fetchImpl = globalThis.fetch.bind(globalThis), now = Date.now } = {}) {
  const bindIpLimit = createWindowLimiter({ max: 30, windowMs: 60_000 });
  const bindSenderLimit = createWindowLimiter({ max: 20, windowMs: 60_000 });
  const alertSendLimit = createWindowLimiter({ max: 60, windowMs: 60_000 });
  const liveActivityLimit = createWindowLimiter({ max: 120, windowMs: 60_000 });
  const creds = createCredentialCaches(fetchImpl, now);

  async function checkBindingLimit(env, key) {
    if (!env?.RATE_LIMITER?.limit) return true;
    try {
      const outcome = await env.RATE_LIMITER.limit({ key });
      return outcome?.success !== false;
    } catch {
      return true;
    }
  }

  async function sendApns({ env, token, environment, pushType, topic, priority, expiration, collapseId, payload }) {
    const jwt = await creds.apnsJwt(env);
    const host = environment === 'sandbox' ? 'https://api.sandbox.push.apple.com' : 'https://api.push.apple.com';
    const headers = {
      authorization: `bearer ${jwt}`,
      'apns-push-type': pushType,
      'apns-topic': topic,
      'apns-priority': String(priority),
      'apns-expiration': String(expiration),
      'content-type': 'application/json',
      ...(collapseId ? { 'apns-collapse-id': collapseId } : {}),
    };
    const response = await fetchImpl(`${host}/3/device/${token}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
    if (response.ok) return { status: 'sent' };
    let reason = '';
    try { reason = (await response.json())?.reason || ''; } catch { /* Non-JSON error body. */ }
    if (isApnsGone(response.status, reason)) return { status: 'gone' };
    if (response.status === 429) return { status: 'rate_limited', retryAfter: Number(response.headers.get('retry-after')) || 60 };
    return { status: 'failed', upstreamStatus: response.status };
  }

  async function sendFcm({ env, token, ciphertext, kid, tag, urgency, ttl }) {
    const { projectId, accessToken } = await creds.fcmAccessToken(env);
    const response = await fetchImpl(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/messages:send`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${accessToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(buildFcmDataPayload({ token, ciphertext, kid, tag, urgency, ttl })),
    });
    if (response.ok) return { status: 'sent' };
    let body = null;
    try { body = await response.json(); } catch { /* Ignore */ }
    if (isFcmGone(response.status, body)) return { status: 'gone' };
    if (response.status === 429) return { status: 'rate_limited', retryAfter: Number(response.headers.get('retry-after')) || 60 };
    return { status: 'failed', upstreamStatus: response.status };
  }

  return async function handleRequest(request, env = {}) {
    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname === '/health') {
      return json(200, { ok: true, service: 'codeshi-push', version: 1 });
    }
    if (request.method !== 'POST') return json(405, { error: 'Method not allowed.' });
    if (!(request.headers.get('content-type') || '').toLowerCase().startsWith('application/json')) {
      return json(415, { error: 'Use application/json.' });
    }
    if (!env.GRANT_SECRET) return json(503, { error: 'Push service is not configured.' });

    const nowMs = now();
    const nowSec = Math.floor(nowMs / 1000);
    const allowSandbox = String(env.ALLOW_SANDBOX ?? 'true') !== 'false';
    const bundleId = env.APNS_BUNDLE_ID || 'com.codeshi.remote';

    if (url.pathname === '/v1/bind') {
      const ip = request.headers.get('cf-connecting-ip') || 'local';
      const ipCheck = bindIpLimit(ip, nowMs);
      if (!ipCheck.ok || !(await checkBindingLimit(env, `bind:${ip}`))) {
        return json(429, { error: 'Too many registration requests.' }, { 'Retry-After': String(ipCheck.retryAfter || 60) });
      }
      const read = await readTextLimited(request, MAX_BIND_BYTES);
      if (read.error) return read.error;
      let body;
      try { body = JSON.parse(read.text); } catch { return json(400, { error: 'Invalid JSON.' }); }
      if (!body || typeof body !== 'object' || Array.isArray(body)) return json(400, { error: 'Expected a JSON object.' });

      const { platform, kind, token, senderKey, environment = 'production' } = body;
      if (!PLATFORMS.has(platform) || !KINDS.has(kind)) return json(400, { error: 'Unsupported platform or token kind.' });
      if (kind !== 'alert' && platform !== 'ios') return json(400, { error: 'Live Activity tokens are only supported on iOS.' });
      if (!ENVIRONMENTS.has(environment)) return json(400, { error: 'Invalid environment.' });
      if (environment === 'sandbox' && !allowSandbox) return json(403, { error: 'Sandbox tokens are disabled.' });
      if (!isValidSenderKey(senderKey)) return json(400, { error: 'Invalid sender key.' });
      const normalized = normalizeNativeToken(platform, token);
      if (!normalized) return json(400, { error: 'Invalid device push token.' });

      const senderCheck = bindSenderLimit(senderKey, nowMs);
      if (!senderCheck.ok) return json(429, { error: 'Too many token registrations.' }, { 'Retry-After': String(senderCheck.retryAfter) });

      const issued = await mintGrant(env.GRANT_SECRET, { platform, kind, token: normalized, senderKey, environment }, nowSec);
      return json(200, issued);
    }

    if (url.pathname === '/v1/send') {
      const read = await readTextLimited(request, MAX_SEND_BYTES);
      if (read.error) return read.error;
      let body;
      try { body = JSON.parse(read.text); } catch { return json(400, { error: 'Invalid JSON.' }); }
      if (!body || typeof body !== 'object' || Array.isArray(body)) return json(400, { error: 'Expected a JSON object.' });

      const claims = await verifyGrant(env.GRANT_SECRET, body.grant, nowSec);
      if (!claims) return json(401, { error: 'Invalid or expired push grant.' });
      if (claims.e === 'sandbox' && !allowSandbox) return json(403, { error: 'Sandbox delivery is disabled.' });

      const signature = request.headers.get('x-codeshi-signature') || '';
      const timestamp = request.headers.get('x-codeshi-timestamp') || '';
      const authed = await verifySenderSignature({
        senderKey: claims.s,
        signature,
        timestamp,
        method: request.method,
        pathname: url.pathname,
        rawBody: read.text,
        nowSec,
      });
      if (!authed) return json(401, { error: 'Invalid sender signature.' });

      const limiter = claims.k === 'alert' ? alertSendLimit : liveActivityLimit;
      const limitCheck = limiter(`${claims.k}:${claims.s}`, nowMs);
      if (!limitCheck.ok || !(await checkBindingLimit(env, `send:${claims.k}:${claims.s}`))) {
        return json(429, { status: 'rate_limited', error: 'Rate limit exceeded.' }, { 'Retry-After': String(limitCheck.retryAfter || 60) });
      }

      if (claims.k === 'alert') {
        for (const key of Object.keys(body)) {
          if (FORBIDDEN_ALERT_FIELDS.has(key)) return json(400, { error: 'Alert payloads must be encrypted; plaintext fields are refused.' });
        }
        const { ciphertext, kid = null, tag = null, urgency = 'normal', ttl = 3600 } = body;
        if (typeof ciphertext !== 'string' || ciphertext.length < 32 || ciphertext.length > 2048 || !/^[A-Za-z0-9_-]+$/.test(ciphertext)) {
          return json(400, { error: 'Invalid encrypted alert payload.' });
        }
        if (kid !== null && (typeof kid !== 'string' || !/^[A-Za-z0-9_-]{4,32}$/.test(kid))) {
          return json(400, { error: 'Invalid key identifier.' });
        }
        if (tag !== null && !isSafeTag(tag)) return json(400, { error: 'Invalid notification tag.' });
        if (!URGENCIES.has(urgency)) return json(400, { error: 'Invalid urgency.' });
        const boundedTtl = Number.isInteger(ttl) ? Math.max(60, Math.min(43200, ttl)) : 3600;

        try {
          const result = claims.p === 'ios'
            ? await sendApns({
              env,
              token: claims.t,
              environment: claims.e,
              pushType: 'alert',
              topic: bundleId,
              priority: urgency === 'high' ? 10 : 5,
              expiration: nowSec + boundedTtl,
              collapseId: tag || undefined,
              payload: buildApnsAlertPayload({ ciphertext, kid }),
            })
            : await sendFcm({ env, token: claims.t, ciphertext, kid, tag, urgency, ttl: boundedTtl });
          if (result.status === 'sent') return json(200, { status: 'sent' });
          if (result.status === 'gone') return json(410, { status: 'gone' });
          if (result.status === 'rate_limited') return json(429, { status: 'rate_limited' }, { 'Retry-After': String(result.retryAfter || 60) });
          return json(502, { status: 'failed' });
        } catch {
          return json(503, { status: 'failed', error: 'Upstream push provider unavailable.' });
        }
      }

      // Live Activity push-to-start or update/end (iOS only, counts only).
      if (claims.p !== 'ios') return json(400, { error: 'Live Activity is iOS only.' });
      const { event, working, needs, timestamp: eventTs, staleDate, dismissalDate } = body;
      if (claims.k === 'live-activity-start' && event !== 'start') return json(400, { error: 'Push-to-start grant requires event=start.' });
      if (claims.k === 'live-activity-update' && event !== 'update' && event !== 'end') return json(400, { error: 'Update grant requires event=update or event=end.' });
      if (!Number.isInteger(working) || working < 0 || working > 999 || !Number.isInteger(needs) || needs < 0 || needs > 999) {
        return json(400, { error: 'Live Activity counts must be whole numbers from 0 to 999.' });
      }
      const ts = Number.isInteger(eventTs) && Math.abs(nowSec - eventTs) <= TIMESTAMP_SKEW_SECONDS ? eventTs : nowSec;
      const boundedStale = Number.isInteger(staleDate) ? Math.max(ts + 30, Math.min(ts + 3600, staleDate)) : ts + 300;
      const boundedDismiss = Number.isInteger(dismissalDate) ? Math.max(ts, Math.min(ts + 3600, dismissalDate)) : ts;

      try {
        const result = await sendApns({
          env,
          token: claims.t,
          environment: claims.e,
          pushType: 'liveactivity',
          topic: `${bundleId}.push-type.liveactivity`,
          priority: event === 'start' || needs > 0 ? 10 : 5,
          expiration: nowSec + 300,
          payload: buildApnsLiveActivityPayload({ event, working, needs, timestamp: ts, staleDate: boundedStale, dismissalDate: boundedDismiss }),
        });
        if (result.status === 'sent') return json(200, { status: 'sent' });
        if (result.status === 'gone') return json(410, { status: 'gone' });
        if (result.status === 'rate_limited') return json(429, { status: 'rate_limited' }, { 'Retry-After': String(result.retryAfter || 60) });
        return json(502, { status: 'failed' });
      } catch {
        return json(503, { status: 'failed', error: 'APNs delivery unavailable.' });
      }
    }

    return json(404, { error: 'Not found.' });
  };
}

const defaultHandler = createWorkerHandler();
export default {
  fetch(request, env) {
    return defaultHandler(request, env);
  },
};
