// Native iOS & Android push notification and iOS Live Activity delivery for paired phones (#23, #207).
//
// Each alert's title, workspace name and projectId are encrypted on this computer with AES-256-GCM using a per-pairing
// notification key stored in the phone's shared Keychain (iOS) or SecureStore (Android). The push sender Worker never
// receives plaintext workspace names or messages; it only sees opaque ciphertext, a hashed collapse tag, and this
// computer's P-256 signature proving ownership of the bound sender key.
// Live Activity updates carry only integer working/needs counts and timestamps — never workspace names or messages.
import { createCipheriv, createDecipheriv, createHash, randomBytes, sign } from 'node:crypto';
import { pushKeys } from './web-push.mjs';

const PUSH_AAD = Buffer.from('codeshi-push-v1');
const DEFAULT_HOSTS = [/^push\.codeshi\.dev$/, /^[a-z0-9-]+\.codeshi\.dev$/, /^[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev$/];
const PLATFORMS = new Set(['ios', 'android']);
const ENVIRONMENTS = new Set(['production', 'sandbox']);

const b64u = value => Buffer.from(value).toString('base64url');
const unb64u = value => Buffer.from(String(value), 'base64url');

function isGrant(value) {
  return typeof value === 'string' && value.length >= 24 && value.length <= 2048 && /^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value);
}

export function nativePushEndpoint(input, { allowedOrigins = [] } = {}) {
  if (typeof input !== 'string' || input.length > 512) return null;
  let url;
  try { url = new URL(input); } catch { return null; }
  if (url.username || url.password || url.search || url.hash) return null;
  if (url.pathname !== '/' && url.pathname !== '') return null;
  const origin = url.origin;
  const explicitlyAllowed = allowedOrigins.includes(origin);
  if (!explicitlyAllowed) {
    if (url.protocol !== 'https:' || url.port) return null;
    if (!DEFAULT_HOSTS.some(pattern => pattern.test(url.hostname))) return null;
  }
  return origin;
}

export function nativePushSubscription(input, options = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const endpoint = nativePushEndpoint(input.endpoint, options);
  if (!endpoint) return null;
  if (!PLATFORMS.has(input.platform) || !isGrant(input.grant)) return null;
  const environment = input.environment == null ? 'production' : input.environment;
  if (!ENVIRONMENTS.has(environment)) return null;
  if (typeof input.encryptionKey !== 'string' || !/^[A-Za-z0-9_-]+$/.test(input.encryptionKey)) return null;
  const keyBytes = unb64u(input.encryptionKey);
  if (keyBytes.length !== 32) return null;
  const kid = input.kid == null ? null : (typeof input.kid === 'string' && /^[A-Za-z0-9_-]{4,32}$/.test(input.kid) ? input.kid : null);
  if (input.kid != null && !kid) return null;
  return { endpoint, platform: input.platform, grant: input.grant, encryptionKey: b64u(keyBytes), environment, ...(kid ? { kid } : {}) };
}

export function liveActivityRegistration(input, options = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const enabled = input.enabled === true;
  const endpoint = input.endpoint ? nativePushEndpoint(input.endpoint, options) : null;
  if (input.endpoint && !endpoint) return null;
  const pushToStartGrant = input.pushToStartGrant == null ? null : (isGrant(input.pushToStartGrant) ? input.pushToStartGrant : null);
  if (input.pushToStartGrant != null && !pushToStartGrant) return null;
  const updateGrant = input.updateGrant == null ? null : (isGrant(input.updateGrant) ? input.updateGrant : null);
  if (input.updateGrant != null && !updateGrant) return null;
  const activityId = typeof input.activityId === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(input.activityId) ? input.activityId : null;
  const environment = input.environment == null ? 'production' : input.environment;
  if (!ENVIRONMENTS.has(environment)) return null;
  if ((pushToStartGrant || updateGrant) && !endpoint) return null;
  return { enabled, endpoint, pushToStartGrant, updateGrant, activityId, environment };
}

// Hashes the workspace portion of an alert tag so neither workspace name nor projectId appears in push headers.
export function opaqueTag(tag) {
  if (typeof tag !== 'string' || !tag.trim()) return null;
  const [moment, rest] = tag.split(':');
  const prefix = ['attention', 'finished', 'stopped'].includes(moment) ? moment : null;
  const digest = createHash('sha256').update(rest || tag).digest('hex').slice(0, 16);
  return prefix ? `${prefix}:${digest}` : digest;
}

// Produces base64url(12-byte IV || ciphertext || 16-byte GCM tag), matching Apple CryptoKit AES.GCM.SealedBox(combined:)
// and Android Cipher("AES/GCM/NoPadding") with AAD "codeshi-push-v1".
export function encryptNativeAlert(encryptionKeyB64, message, { iv = randomBytes(12) } = {}) {
  const key = unb64u(encryptionKeyB64);
  if (key.length !== 32) throw new Error('Notification key must be 32 bytes.');
  const safe = {
    title: typeof message?.title === 'string' ? message.title.trim().slice(0, 80) : 'Codeshi',
    body: typeof message?.body === 'string' ? message.body.trim().slice(0, 100) : '',
    ...(typeof message?.tag === 'string' && message.tag ? { tag: message.tag.slice(0, 80) } : {}),
    ...(typeof message?.projectId === 'string' && message.projectId ? { projectId: message.projectId.slice(0, 80) } : {}),
  };
  const plaintext = Buffer.from(JSON.stringify(safe), 'utf8');
  if (plaintext.length > 512) throw new Error('Encrypted alert payload is too large.');
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(PUSH_AAD);
  const combined = Buffer.concat([iv, cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
  return b64u(combined);
}

export function decryptNativeAlert(encryptionKeyB64, ciphertextB64) {
  try {
    const key = unb64u(encryptionKeyB64);
    const combined = unb64u(ciphertextB64);
    if (key.length !== 32 || combined.length < 12 + 16 + 2) return null;
    const iv = combined.subarray(0, 12);
    const tag = combined.subarray(combined.length - 16);
    const body = combined.subarray(12, combined.length - 16);
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(PUSH_AAD);
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
    return JSON.parse(plaintext);
  } catch {
    return null;
  }
}

export function signPushRequest(keys, method, pathname, rawBody, timestampSec) {
  const digest = createHash('sha256').update(rawBody).digest('hex');
  const canonical = `${method.toUpperCase()}\n${pathname}\n${timestampSec}\n${digest}`;
  const sig = sign('sha256', Buffer.from(canonical), { key: keys.privateKey, dsaEncoding: 'ieee-p1363' });
  return b64u(sig);
}

export function createNativePush({ keyFile, serviceURL = null, fetch: send = globalThis.fetch, now = Date.now } = {}) {
  let keys = null;
  const ownKeys = () => (keys ||= pushKeys(keyFile));
  const configuredURL = (() => {
    const raw = serviceURL ?? process.env.CODESHI_PUSH_SERVICE_URL ?? null;
    if (!raw || typeof raw !== 'string') return null;
    try { return new URL(raw).origin; } catch { return null; }
  })();
  const allowedOrigins = configuredURL ? [configuredURL] : [];

  async function postSigned(endpoint, payload) {
    const validEndpoint = nativePushEndpoint(endpoint, { allowedOrigins });
    if (!validEndpoint) return 'gone';
    const pathname = '/v1/send';
    const rawBody = JSON.stringify(payload);
    const ts = Math.floor(now() / 1000);
    const signature = signPushRequest(ownKeys(), 'POST', pathname, rawBody, ts);
    try {
      const response = await send(`${validEndpoint}${pathname}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Codeshi-Timestamp': String(ts),
          'X-Codeshi-Signature': signature,
        },
        body: rawBody,
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
      });
      if (response.status === 410) return 'gone';
      if (response.ok) return 'sent';
      return 'failed';
    } catch {
      return 'failed';
    }
  }

  return {
    senderKey: () => ownKeys().publicKey,
    serviceURL: () => configuredURL,
    allowedOrigins: () => allowedOrigins,
    validateSubscription: input => nativePushSubscription(input, { allowedOrigins }),
    validateLiveActivity: input => liveActivityRegistration(input, { allowedOrigins }),
    async sendAlert(subscription, message, { urgency = 'normal', ttl = 3600 } = {}) {
      const checked = nativePushSubscription(subscription, { allowedOrigins });
      if (!checked) return 'gone';
      let ciphertext;
      try { ciphertext = encryptNativeAlert(checked.encryptionKey, message); } catch { return 'failed'; }
      const tag = opaqueTag(message?.tag);
      return postSigned(checked.endpoint, {
        grant: checked.grant,
        ciphertext,
        ...(checked.kid ? { kid: checked.kid } : {}),
        ...(tag ? { tag } : {}),
        urgency: urgency === 'high' ? 'high' : 'normal',
        ttl: Number.isInteger(ttl) ? Math.max(60, Math.min(43200, ttl)) : 3600,
      });
    },
    async sendLiveActivity(endpoint, grant, { event, working, needs, timestamp = Math.floor(now() / 1000), staleDate, dismissalDate }) {
      if (!isGrant(grant)) return 'gone';
      const w = Math.max(0, Math.min(999, Math.floor(Number(working) || 0)));
      const n = Math.max(0, Math.min(999, Math.floor(Number(needs) || 0)));
      return postSigned(endpoint, {
        grant,
        event,
        working: w,
        needs: n,
        timestamp,
        ...(Number.isInteger(staleDate) ? { staleDate } : {}),
        ...(Number.isInteger(dismissalDate) ? { dismissalDate } : {}),
      });
    },
  };
}
