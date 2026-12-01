// End-to-end encrypted native push notifications for iOS and Android (#23, #207).
//
// - Opt-in only, after pairing is approved.
// - Generates a dedicated per-pairing 256-bit AES-GCM notification key stored in a narrowly scoped iOS Keychain access
//   group (separate from the pairing room key and Face ID key) so the Notification Service Extension can decrypt alerts
//   while the phone is locked after first unlock.
// - Binds the native APNs/FCM token to the paired computer's P-256 public key via the stateless push service Worker,
//   then sends the grant and notification key to the computer over the existing sealed relay connection.
// - Never approves anything from a notification: tapping opens the relevant workspace and fetches current state.
import Constants from 'expo-constants';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

import remoteSettings from '../../../remote/firebase-public.json';
import { relay } from '@/relay/connection';

const PREF_KEY = 'codeshi.native-push';
const PUSH_KEY_NAME = 'codeshi.push-key';
const PUSH_KEY_SERVICE = 'codeshi-push';
const PUSH_AAD = new TextEncoder().encode('codeshi-push-v1');
const FALLBACK_TITLE = 'Codeshi';
const FALLBACK_BODY = 'Open Codeshi to see what’s waiting.';

export const ANDROID_CHANNELS = {
  attention: 'codeshi-attention',
  updates: 'codeshi-updates',
  ongoing: 'codeshi-ongoing',
} as const;

export type NativePushStatus = 'off' | 'on' | 'denied' | 'unconfigured' | 'unsupported';
export type StoredPushKey = { key: string; kid: string };
export type DecryptedAlert = { title?: string; body?: string; tag?: string; projectId?: string };

const bundleId = Constants.expoConfig?.ios?.bundleIdentifier || 'com.codeshi.remote';
const teamId = (Constants.expoConfig?.ios as { appleTeamId?: string } | undefined)?.appleTeamId || '';

const sharedKeyOptions = (useAccessGroup = true): SecureStore.SecureStoreOptions => ({
  keychainService: PUSH_KEY_SERVICE,
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
  ...(Platform.OS === 'ios' && useAccessGroup && teamId ? { accessGroup: `${teamId}.${bundleId}.notifications` } : {}),
});

function b64uEncode(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function b64uDecode(text: string): Uint8Array | null {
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

export function pushEnvironment(): 'production' | 'sandbox' {
  return __DEV__ ? 'sandbox' : 'production';
}

export function resolvePushServiceURL(computerServiceURL?: string | null): string | null {
  const devOverride = __DEV__ ? process.env.EXPO_PUBLIC_CODESHI_PUSH_URL : undefined;
  const bundled = typeof (remoteSettings as { pushURL?: unknown }).pushURL === 'string'
    ? (remoteSettings as { pushURL?: string }).pushURL
    : null;
  const candidate = computerServiceURL || bundled || devOverride || null;
  if (!candidate || typeof candidate !== 'string') return null;
  try {
    const url = new URL(candidate);
    if (url.protocol !== 'https:' && !__DEV__) return null;
    return url.origin;
  } catch {
    return null;
  }
}

export async function readPushPreference(): Promise<boolean> {
  try {
    return (await SecureStore.getItemAsync(PREF_KEY)) === 'on';
  } catch {
    return false;
  }
}

async function writePushPreference(enabled: boolean): Promise<void> {
  await SecureStore.setItemAsync(PREF_KEY, enabled ? 'on' : 'off');
}

export async function readStoredPushKey(): Promise<StoredPushKey | null> {
  for (const useGroup of [true, false]) {
    try {
      const raw = await SecureStore.getItemAsync(PUSH_KEY_NAME, sharedKeyOptions(useGroup));
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      if (typeof parsed?.key === 'string' && typeof parsed?.kid === 'string') return parsed;
    } catch { /* Try fallback without accessGroup for unsigned simulator builds. */ }
  }
  return null;
}

async function saveStoredPushKey(value: StoredPushKey): Promise<void> {
  const serialized = JSON.stringify(value);
  try {
    await SecureStore.setItemAsync(PUSH_KEY_NAME, serialized, sharedKeyOptions(true));
  } catch {
    await SecureStore.setItemAsync(PUSH_KEY_NAME, serialized, sharedKeyOptions(false));
  }
}

export async function deleteStoredPushKey(): Promise<void> {
  await Promise.allSettled([
    SecureStore.deleteItemAsync(PUSH_KEY_NAME, sharedKeyOptions(true)),
    SecureStore.deleteItemAsync(PUSH_KEY_NAME, sharedKeyOptions(false)),
  ]);
}

function generatePushKey(): StoredPushKey {
  const keyBytes = crypto.getRandomValues(new Uint8Array(32));
  const kidBytes = crypto.getRandomValues(new Uint8Array(6));
  return { key: b64uEncode(keyBytes), kid: b64uEncode(kidBytes) };
}

export async function decryptAlertCiphertext(ciphertext: string, kid?: string | null): Promise<DecryptedAlert | null> {
  const stored = await readStoredPushKey();
  if (!stored) return null;
  if (kid && stored.kid && kid !== stored.kid) return null;
  const keyBytes = b64uDecode(stored.key);
  const combined = b64uDecode(ciphertext);
  if (!keyBytes || keyBytes.length !== 32 || !combined || combined.length < 30) return null;
  try {
    const cryptoKey = await crypto.subtle.importKey('raw', keyBytes as unknown as BufferSource, { name: 'AES-GCM' }, false, ['decrypt']);
    const iv = combined.slice(0, 12);
    const bodyWithTag = combined.slice(12);
    const plainBuffer = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: iv as unknown as BufferSource, additionalData: PUSH_AAD as unknown as BufferSource },
      cryptoKey,
      bodyWithTag as unknown as BufferSource
    );
    const parsed = JSON.parse(new TextDecoder().decode(new Uint8Array(plainBuffer)));
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      title: typeof parsed.title === 'string' ? parsed.title.slice(0, 80) : undefined,
      body: typeof parsed.body === 'string' ? parsed.body.slice(0, 100) : undefined,
      tag: typeof parsed.tag === 'string' ? parsed.tag.slice(0, 80) : undefined,
      projectId: typeof parsed.projectId === 'string' ? parsed.projectId.slice(0, 80) : undefined,
    };
  } catch {
    return null;
  }
}

export async function bindPushToken(params: {
  serviceURL: string;
  platform: 'ios' | 'android';
  kind: 'alert' | 'live-activity-start' | 'live-activity-update';
  token: string;
  senderKey: string;
  environment?: 'production' | 'sandbox';
}): Promise<{ grant: string; expiresAt: number }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetch(`${params.serviceURL}/v1/bind`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        platform: params.platform,
        kind: params.kind,
        token: params.token,
        senderKey: params.senderKey,
        environment: params.environment || pushEnvironment(),
      }),
      signal: controller.signal,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || typeof data?.grant !== 'string') {
      throw new Error(typeof data?.error === 'string' ? data.error : `Push registration failed (${response.status}).`);
    }
    return { grant: data.grant, expiresAt: Number(data.expiresAt) || 0 };
  } finally {
    clearTimeout(timer);
  }
}

export async function ensureAndroidNotificationChannels(): Promise<void> {
  if (Platform.OS !== 'android') return;
  await Notifications.setNotificationChannelAsync(ANDROID_CHANNELS.attention, {
    name: 'Needs you',
    importance: Notifications.AndroidImportance.HIGH,
    vibrationPattern: [0, 200, 120, 200],
    lightColor: '#c84b31',
  });
  await Notifications.setNotificationChannelAsync(ANDROID_CHANNELS.updates, {
    name: 'Finished & stopped',
    importance: Notifications.AndroidImportance.DEFAULT,
    lightColor: '#c84b31',
  });
  await Notifications.setNotificationChannelAsync(ANDROID_CHANNELS.ongoing, {
    name: 'Working now',
    importance: Notifications.AndroidImportance.LOW,
    enableVibrate: false,
    showBadge: false,
    sound: null,
  });
}

let handlerInstalled = false;
export function configureNotificationBehavior(): void {
  if (handlerInstalled || (Platform.OS !== 'ios' && Platform.OS !== 'android')) return;
  handlerInstalled = true;
  // Suppress lock-screen banners while Codeshi is in the foreground (the app already shows alerts).
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: false,
      shouldShowList: false,
      shouldPlaySound: false,
      shouldSetBadge: false,
    }),
  });
  ensureAndroidNotificationChannels().catch(() => {});
}

// Handles an encrypted Android data-only push by decrypting on-device and presenting a local notification.
export async function presentEncryptedAndroidNotification(data: Record<string, unknown>): Promise<void> {
  if (Platform.OS !== 'android') return;
  const ct = typeof data?.ct === 'string' ? data.ct : null;
  if (!ct) return;
  await ensureAndroidNotificationChannels();
  const kid = typeof data?.kid === 'string' ? data.kid : null;
  const decrypted = await decryptAlertCiphertext(ct, kid);
  const tag = typeof data?.tag === 'string' ? data.tag : '';
  const channelId = tag.startsWith('attention') ? ANDROID_CHANNELS.attention : ANDROID_CHANNELS.updates;
  await Notifications.scheduleNotificationAsync({
    content: {
      title: decrypted?.title || FALLBACK_TITLE,
      body: decrypted?.body || FALLBACK_BODY,
      data: decrypted?.projectId ? { projectId: decrypted.projectId } : {},
    },
    trigger: { channelId },
  });
}

export async function extractProjectIdFromResponse(response: Notifications.NotificationResponse | null): Promise<string | null> {
  const data = response?.notification?.request?.content?.data as Record<string, any> | undefined;
  if (!data || typeof data !== 'object') return null;
  if (typeof data.codeshiDecryptedProjectId === 'string' && data.codeshiDecryptedProjectId) return data.codeshiDecryptedProjectId;
  if (typeof data.projectId === 'string' && data.projectId) return data.projectId;
  const codeshi = data.codeshi && typeof data.codeshi === 'object' ? data.codeshi : data;
  if (typeof codeshi?.ct === 'string') {
    const decrypted = await decryptAlertCiphertext(codeshi.ct, typeof codeshi.kid === 'string' ? codeshi.kid : null);
    if (decrypted?.projectId) return decrypted.projectId;
  }
  return null;
}

export async function getNativePushPermission(): Promise<'granted' | 'denied' | 'undetermined'> {
  if (Platform.OS !== 'ios' && Platform.OS !== 'android') return 'denied';
  try {
    const result = await Notifications.getPermissionsAsync();
    if (result.granted) return 'granted';
    return result.canAskAgain === false ? 'denied' : 'undetermined';
  } catch {
    return 'denied';
  }
}

export async function registerNativePushToken(existingToken?: string): Promise<{ status: NativePushStatus; message?: string }> {
  if (Platform.OS !== 'ios' && Platform.OS !== 'android') return { status: 'unsupported', message: 'Notifications are available on iPhone and Android.' };
  if (!Device.isDevice) return { status: 'unsupported', message: 'Push notifications require a real phone with a signed build.' };
  if (relay.state.phase !== 'active' || relay.state.demo) return { status: 'off', message: 'Connect to your computer first.' };

  const currentPerm = await Notifications.getPermissionsAsync();
  let granted = currentPerm.granted;
  if (!granted) {
    if (currentPerm.canAskAgain === false) return { status: 'denied', message: 'Turn on notifications for Codeshi in your phone’s Settings.' };
    const asked = await Notifications.requestPermissionsAsync();
    granted = asked.granted;
  }
  if (!granted) return { status: 'denied', message: 'Notifications were declined. You can enable them later in your phone’s Settings.' };

  await ensureAndroidNotificationChannels();

  const info = await relay.push();
  const serviceURL = resolvePushServiceURL(info?.serviceURL);
  const senderKey = typeof info?.key === 'string' ? info.key : null;
  if (!serviceURL || !senderKey) {
    return { status: 'unconfigured', message: 'Update Codeshi on your computer to enable push notifications (push delivery service not active on this build).' };
  }

  const tokenValue = existingToken || (await Notifications.getDevicePushTokenAsync()).data;
  if (typeof tokenValue !== 'string' || !tokenValue) {
    return { status: 'unsupported', message: 'This device didn’t return a native push token.' };
  }

  let storedKey = await readStoredPushKey();
  if (!storedKey) {
    storedKey = generatePushKey();
    await saveStoredPushKey(storedKey);
  }

  const platform: 'ios' | 'android' = Platform.OS === 'ios' ? 'ios' : 'android';
  const environment = pushEnvironment();
  const { grant } = await bindPushToken({ serviceURL, platform, kind: 'alert', token: tokenValue, senderKey, environment });

  await relay.push({
    action: 'native-subscribe',
    subscription: {
      endpoint: serviceURL,
      platform,
      grant,
      encryptionKey: storedKey.key,
      kid: storedKey.kid,
      environment,
    },
  });

  await writePushPreference(true);
  return { status: 'on' };
}

export async function enableNativePush(): Promise<{ status: NativePushStatus; message?: string }> {
  // Always rotate to a fresh notification key when explicitly enabling.
  const freshKey = generatePushKey();
  await saveStoredPushKey(freshKey);
  try {
    return await registerNativePushToken();
  } catch (error: any) {
    await deleteStoredPushKey();
    throw error;
  }
}

export async function disableNativePush({ notifyComputer = true } = {}): Promise<void> {
  await writePushPreference(false).catch(() => {});
  await deleteStoredPushKey().catch(() => {});
  if (notifyComputer && relay.state.phase === 'active' && !relay.state.demo) {
    await relay.push({ action: 'native-unsubscribe' }).catch(() => {});
  }
}
