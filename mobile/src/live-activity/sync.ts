// Synchronizes outside-the-app status surfaces (#23, #207):
// - iOS Live Activity (local foreground updates + ActivityKit push-to-start and update token registration)
// - iOS Overview widget (aggregate counts with a scheduled stale entry)
// - Android ongoing status notification (separate silent sticky notification with counts only)
// None of these surfaces ever displays workspace names, commands, questions or replies.
import type { EventSubscription } from 'expo';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import { addPushToStartTokenListener, type LiveActivity } from 'expo-widgets';

import {
  ANDROID_CHANNELS,
  bindPushToken,
  ensureAndroidNotificationChannels,
  pushEnvironment,
  resolvePushServiceURL,
} from '@/notifications/push';
import { relay } from '@/relay/connection';
import Activity, { type ActivityStatus } from './Activity';
import Overview from './Overview';

const ONGOING_NOTIFICATION_ID = 'codeshi-ongoing-status';

export function syncOverview(value: ActivityStatus | null) {
  if (Platform.OS !== 'ios') return;
  const now = Date.now();
  const props = value ? { ...value, stale: false } : { working: 0, needs: 0, stale: true };
  try {
    Overview.updateTimeline([
      { date: new Date(now), props },
      ...(value ? [{ date: new Date(now + 60_000), props: { working: 0, needs: 0, stale: true } }] : []),
    ]);
  } catch { /* Widgets may be unavailable on this device. */ }
}

// Separate Android ongoing notification for active runs / attention counts (#207).
let androidPending = Promise.resolve();
let lastAndroidKey: string | null = null;
export function syncAndroidOngoingStatus(value: ActivityStatus | null) {
  if (Platform.OS !== 'android') return;
  const active = Boolean(value && (value.working > 0 || value.needs > 0));
  const key = active ? `${value!.working}:${value!.needs}` : 'off';
  if (key === lastAndroidKey) return;
  lastAndroidKey = key;
  androidPending = androidPending.catch(() => {}).then(async () => {
    if (!active) {
      await Notifications.dismissNotificationAsync(ONGOING_NOTIFICATION_ID).catch(() => {});
      return;
    }
    const perm = await Notifications.getPermissionsAsync();
    if (!perm.granted) return;
    await ensureAndroidNotificationChannels();
    const status = value!.needs > 0 ? `${value!.needs} need you` : `${value!.working} working`;
    await Notifications.scheduleNotificationAsync({
      identifier: ONGOING_NOTIFICATION_ID,
      content: {
        title: 'Codeshi',
        body: status,
        sticky: true,
        autoDismiss: false,
        priority: Notifications.AndroidNotificationPriority.LOW,
      },
      trigger: { channelId: ANDROID_CHANNELS.ongoing },
    });
  }).catch(() => { /* Notifications may be disabled on this device. */ });
}

// Remote iOS Live Activity token management (push-to-start + per-activity update tokens).
let remoteEnabled = false;
let lastStartToken: string | null = null;
let lastUpdateToken: string | null = null;
let lastUpdateActivityId: string | null = null;
let pushToStartSub: EventSubscription | null = null;
const instanceTokenSubs = new Map<string, EventSubscription>();
let onRemoteStatusChange: ((remote: boolean) => void) | null = null;

async function pushConfig(): Promise<{ serviceURL: string; senderKey: string } | null> {
  if (relay.state.phase !== 'active' || relay.state.demo) return null;
  try {
    const info = await relay.push();
    const serviceURL = resolvePushServiceURL(info?.serviceURL);
    const senderKey = typeof info?.key === 'string' ? info.key : null;
    if (!serviceURL || !senderKey) return null;
    return { serviceURL, senderKey };
  } catch {
    return null;
  }
}

async function registerStartToken(token: string) {
  if (!remoteEnabled || !token || token === lastStartToken) return;
  const cfg = await pushConfig();
  if (!cfg) return;
  try {
    const environment = pushEnvironment();
    const { grant } = await bindPushToken({
      serviceURL: cfg.serviceURL,
      platform: 'ios',
      kind: 'live-activity-start',
      token,
      senderKey: cfg.senderKey,
      environment,
    });
    await relay.push({
      action: 'live-activity-register',
      liveActivity: { enabled: true, endpoint: cfg.serviceURL, pushToStartGrant: grant, environment },
    });
    lastStartToken = token;
    onRemoteStatusChange?.(true);
  } catch { /* Retried on next reconnect or token event. */ }
}

async function registerUpdateToken(activityId: string, token: string) {
  if (!remoteEnabled || !token || (token === lastUpdateToken && activityId === lastUpdateActivityId)) return;
  const cfg = await pushConfig();
  if (!cfg) return;
  try {
    const environment = pushEnvironment();
    const { grant } = await bindPushToken({
      serviceURL: cfg.serviceURL,
      platform: 'ios',
      kind: 'live-activity-update',
      token,
      senderKey: cfg.senderKey,
      environment,
    });
    await relay.push({
      action: 'live-activity-register',
      liveActivity: { enabled: true, endpoint: cfg.serviceURL, updateGrant: grant, activityId, environment },
    });
    lastUpdateToken = token;
    lastUpdateActivityId = activityId;
    onRemoteStatusChange?.(true);
  } catch { /* Retried on next reconnect or token event. */ }
}

function observeInstanceToken(instance: LiveActivity<ActivityStatus>) {
  if (!remoteEnabled || Platform.OS !== 'ios') return;
  const id = instance.getId();
  if (!instanceTokenSubs.has(id)) {
    try {
      const sub = instance.addPushTokenListener(event => {
        if (event?.pushToken) registerUpdateToken(event.activityId || id, event.pushToken);
      });
      instanceTokenSubs.set(id, sub);
    } catch { /* Push tokens may be unavailable in unsigned/simulator builds. */ }
  }
  instance.getPushToken().then(token => {
    if (token) registerUpdateToken(id, token);
  }).catch(() => {});
}

function clearInstanceTokenSubs(keepIds = new Set<string>()) {
  for (const [id, sub] of instanceTokenSubs) {
    if (!keepIds.has(id)) {
      try { sub.remove(); } catch { /* Ignore */ }
      instanceTokenSubs.delete(id);
    }
  }
}

export function startLiveActivityRemoteSync(onRemote?: (remote: boolean) => void) {
  if (Platform.OS !== 'ios') return;
  remoteEnabled = true;
  onRemoteStatusChange = onRemote || null;
  if (!pushToStartSub) {
    try {
      pushToStartSub = addPushToStartTokenListener(event => {
        if (event?.activityPushToStartToken) registerStartToken(event.activityPushToStartToken);
      });
    } catch { /* Push-to-start requires iOS 17.2+ with Live Activity push enabled. */ }
  }
  // Attach to any existing activity (including one started remotely while the app was closed).
  try {
    const instances = Activity.getInstances();
    for (const instance of instances) observeInstanceToken(instance);
  } catch { /* Activities unavailable. */ }
}

export async function stopLiveActivityRemoteSync({ notifyComputer = true } = {}) {
  remoteEnabled = false;
  lastStartToken = null;
  lastUpdateToken = null;
  lastUpdateActivityId = null;
  onRemoteStatusChange?.(false);
  onRemoteStatusChange = null;
  try { pushToStartSub?.remove(); } catch { /* Ignore */ }
  pushToStartSub = null;
  clearInstanceTokenSubs();
  if (notifyComputer && Platform.OS === 'ios' && relay.state.phase === 'active' && !relay.state.demo) {
    await relay.push({ action: 'live-activity-unregister' }).catch(() => {});
  }
}

// Serialize updates so a slower native call cannot restore an older state after an end or disconnect.
let pending = Promise.resolve();
export function syncActivity(value: ActivityStatus | null, { remoteActive = false } = {}) {
  if (Platform.OS !== 'ios') return;
  pending = pending.catch(() => {}).then(async () => {
    const instances = Activity.getInstances();
    if (!value || (!value.working && !value.needs)) {
      await Promise.all(instances.map(instance => instance.end('immediate')));
      clearInstanceTokenSubs();
      lastUpdateToken = null;
      lastUpdateActivityId = null;
      return;
    }
    const stale = new Date(Date.now() + (remoteActive ? 300_000 : 60_000));
    let active: LiveActivity<ActivityStatus>;
    if (instances[0]) {
      active = instances[0];
      await active.update(value, stale);
    } else {
      active = Activity.start(value, 'codeshi://', stale);
    }
    if (remoteEnabled) observeInstanceToken(active);
    const keep = new Set([active.getId()]);
    await Promise.all(instances.slice(1).map(instance => instance.end('immediate')));
    clearInstanceTokenSubs(keep);
  }).catch(() => { /* Activities can be disabled in iOS settings or unavailable on this device. */ });
}
