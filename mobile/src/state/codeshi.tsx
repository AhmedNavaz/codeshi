// What every screen shares: the connection, the workspaces, what needs you, and each agent's status. It refreshes when
// the computer says something changed, at most as often as the phone page asks, since every request is a relay round trip.
import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Alert, Linking, Platform } from 'react-native';

import {
  startLiveActivityRemoteSync,
  stopLiveActivityRemoteSync,
  syncActivity,
  syncAndroidOngoingStatus,
  syncOverview,
} from '@/live-activity/sync';
import {
  configureNotificationBehavior,
  disableNativePush,
  enableNativePush,
  extractProjectIdFromResponse,
  getNativePushPermission,
  type NativePushStatus,
  presentEncryptedAndroidNotification,
  readPushPreference,
  registerNativePushToken,
} from '@/notifications/push';
import { api, parseConnection, relay, type RelayState } from '@/relay/connection';
import { AGENTS, type Need, type Project, type Provider } from '@/relay/types';

const NEEDS_EVERY_MS = 15000, MINUTE = 60000, STATUS_EVERY_MS = 30000, MODELS_EVERY_MS = 5 * MINUTE;

export type Account = { authenticated?: boolean; billingSource?: string; email?: string; plan?: string };
export type Usage = { available?: boolean; windows?: { usedPercent?: number; label?: string; resetsAt?: string; disabled?: boolean; scope?: unknown; scopes?: unknown }[] };
export type ModelRow = { id?: string; model?: string; value?: string; displayName?: string; name?: string; supportedEffortLevels?: string[]; supportedReasoningEfforts?: { reasoningEffort: string }[] };

type Value = {
  projects: Project[] | null; needs: Need[] | null;
  providers: Record<string, { available?: boolean }>; accounts: Record<string, Account>; usage: Record<string, Usage>; models: Record<string, ModelRow[]>;
  refreshProjects(): Promise<void>; refreshNeeds(force?: boolean): Promise<void>; loadAgents(projectId: string | null, force?: boolean): Promise<void>;
  notifications: NativePushStatus; setNotifications(enabled: boolean): Promise<{ status: NativePushStatus; message?: string }>;
  liveActivity: boolean; liveActivityRemote: boolean; setLiveActivity(enabled: boolean): Promise<void>;
  ongoingStatus: boolean; setOngoingStatus(enabled: boolean): Promise<void>;
  pendingWorkspaceId: string | null; clearPendingWorkspace(): void;
};
const Context = createContext<Value | null>(null);

export const useRelay = (): RelayState => useSyncExternalStore(listener => relay.subscribe(listener), () => relay.state);

export function CodeshiProvider({ children }: { children: ReactNode }) {
  const state = useRelay();
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [needs, setNeeds] = useState<Need[] | null>(null);
  const [providers, setProviders] = useState<Value['providers']>({});
  const [accounts, setAccounts] = useState<Record<string, Account>>({});
  const [usage, setUsage] = useState<Record<string, Usage>>({});
  const [models, setModels] = useState<Record<string, ModelRow[]>>({});
  const [notifications, setNotificationsState] = useState<NativePushStatus>('off');
  const [liveActivity, setLiveActivityState] = useState<boolean | null>(null);
  const [liveActivityRemote, setLiveActivityRemote] = useState(false);
  const [ongoingStatus, setOngoingStatusState] = useState<boolean | null>(null);
  const [pendingWorkspaceId, setPendingWorkspaceId] = useState<string | null>(null);
  const clearPendingWorkspace = useCallback(() => setPendingWorkspaceId(null), []);

  useEffect(() => {
    configureNotificationBehavior();
    SecureStore.getItemAsync('codeshi.live-activity').then(value => setLiveActivityState(value === 'on')).catch(() => setLiveActivityState(false));
    SecureStore.getItemAsync('codeshi.android-ongoing').then(value => setOngoingStatusState(value === 'on')).catch(() => setOngoingStatusState(false));
    Promise.all([readPushPreference(), getNativePushPermission()]).then(([pref, perm]) => {
      if (perm === 'denied') setNotificationsState('denied');
      else setNotificationsState(pref && perm === 'granted' ? 'on' : 'off');
    }).catch(() => setNotificationsState('off'));
  }, []);

  const setNotifications = useCallback(async (enabled: boolean): Promise<{ status: NativePushStatus; message?: string }> => {
    if (!enabled) {
      await disableNativePush({ notifyComputer: true });
      setNotificationsState('off');
      return { status: 'off' };
    }
    const result = await enableNativePush();
    setNotificationsState(result.status);
    return result;
  }, []);

  const setLiveActivity = useCallback(async (enabled: boolean) => {
    await SecureStore.setItemAsync('codeshi.live-activity', enabled ? 'on' : 'off');
    setLiveActivityState(enabled);
    if (!enabled) {
      await stopLiveActivityRemoteSync({ notifyComputer: true });
      syncActivity(null);
    }
  }, []);

  const setOngoingStatus = useCallback(async (enabled: boolean) => {
    if (enabled && Platform.OS === 'android') {
      const current = await Notifications.getPermissionsAsync();
      if (!current.granted) {
        const asked = await Notifications.requestPermissionsAsync();
        if (!asked.granted) throw new Error('Turn on notifications for Codeshi in Android Settings first.');
      }
    }
    await SecureStore.setItemAsync('codeshi.android-ongoing', enabled ? 'on' : 'off');
    setOngoingStatusState(enabled);
    if (!enabled) syncAndroidOngoingStatus(null);
  }, []);

  const busy = useRef({ projects: false, needs: false, needsAt: 0, checkedAt: {} as Record<string, number>, modelsFor: {} as Record<string, string>, modelLists: {} as Record<string, { at: number; rows: ModelRow[] }>, status: { at: 0, providers: null as Value['providers'] | null } });

  useEffect(() => {
    // Development builds only: a simulator can't scan a QR code, so the bundler can be given the link instead
    // (EXPO_PUBLIC_CODESHI_PAIR_LINK, see mobile/README.md). Release builds drop this, since __DEV__ is false there.
    const link = __DEV__ ? process.env.EXPO_PUBLIC_CODESHI_PAIR_LINK : undefined;
    // Used once, the first time the app is unpaired, which may be after an old saved connection turns out to be gone.
    let off = () => {};
    if (link) off = relay.subscribe(state => { if (state.phase === 'unpaired') { off(); relay.pair(link).catch(() => { /* The pairing screen says why. */ }); } });
    // Development builds only: EXPO_PUBLIC_CODESHI_DEMO=1 opens the demo on launch, as Try the demo does, for screenshots
    // of a simulator nobody can tap.
    else if (__DEV__ && process.env.EXPO_PUBLIC_CODESHI_DEMO === '1') off = relay.subscribe(state => { if (state.phase === 'unpaired') { off(); relay.startDemo(); } });
    relay.start();
    return () => off();
  }, []);
  // A connection link opened in the app, such as codeshi://pair#remote=…. It never replaces a working connection
  // without asking, so a link from someone else can't quietly move the app to their computer.
  useEffect(() => {
    const take = (url?: string | null) => {
      if (!url || !parseConnection(url)?.session) return;
      if (!relay.state.known) { relay.pair(url).catch(() => { /* The pairing screen says why. */ }); return; }
      Alert.alert('Connect to another computer?', 'This app is connected to a computer already. Connecting with this link disconnects it from that one.', [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Connect', style: 'destructive', onPress: () => { relay.logout().then(() => relay.pair(url)).catch(() => {}); } },
      ]);
    };
    Linking.getInitialURL().then(take).catch(() => {});
    const subscription = Linking.addEventListener('url', event => take(event.url));
    return () => subscription.remove();
  }, []);

  // Notification tap handling (opens the relevant workspace and fetches current state; never approves from a notification),
  // token rotation sync, and Android encrypted data-push presentation.
  useEffect(() => {
    if (Platform.OS !== 'ios' && Platform.OS !== 'android') return;
    let mounted = true;
    const handleResponse = (response: Notifications.NotificationResponse | null) => {
      extractProjectIdFromResponse(response).then(projectId => {
        if (mounted && projectId) setPendingWorkspaceId(projectId);
      }).catch(() => {});
    };
    Notifications.getLastNotificationResponseAsync().then(handleResponse).catch(() => {});
    const responseSub = Notifications.addNotificationResponseReceivedListener(handleResponse);
    const receiveSub = Notifications.addNotificationReceivedListener(notification => {
      if (Platform.OS === 'android') {
        const data = notification?.request?.content?.data as Record<string, unknown> | undefined;
        if (data && typeof data.ct === 'string') presentEncryptedAndroidNotification(data).catch(() => {});
      }
    });
    const tokenSub = Notifications.addPushTokenListener(event => {
      const nextToken = typeof event?.data === 'string' ? event.data : undefined;
      if (!nextToken) return;
      readPushPreference().then(optedIn => {
        if (!optedIn || relay.state.phase !== 'active' || relay.state.demo) return;
        registerNativePushToken(nextToken).then(res => { if (mounted) setNotificationsState(res.status); }).catch(() => {});
      }).catch(() => {});
    });
    return () => {
      mounted = false;
      responseSub.remove();
      receiveSub.remove();
      tokenSub.remove();
    };
  }, []);

  const refreshProjects = useCallback(async () => {
    if (busy.current.projects || relay.state.phase !== 'active') return;
    busy.current.projects = true;
    try { setProjects(await api('/api/projects')); } catch { /* The header shows the connection. */ } finally { busy.current.projects = false; }
  }, []);
  const refreshNeeds = useCallback(async (force = false) => {
    const now = Date.now();
    if (busy.current.needs || relay.state.phase !== 'active' || (!force && now - busy.current.needsAt < NEEDS_EVERY_MS)) return;
    busy.current.needs = true;
    try {
      const data = await api('/api/needs-you');
      setNeeds(Array.isArray(data.items) ? data.items.filter((item: Need) => typeof item?.projectId === 'string') : []);
      busy.current.needsAt = Date.now();
    } catch (error: any) { if ([403, 404].includes(error?.status)) setNeeds(null); }
    finally { busy.current.needs = false; }
  }, []);
  // Each account check runs the agent's command on the computer, so it's at most once a minute, as on the desktop.
  // Which agents are installed changes rarely, so opening workspace after workspace asks at most every half minute: each
  // request waits its turn in the one mailbox, in front of the conversation you just opened.
  const loadAgents = useCallback(async (projectId: string | null, force = false) => {
    if (relay.state.phase !== 'active') return;
    let available: Record<string, { available?: boolean }> = {};
    const status = busy.current.status;
    if (!force && status.providers && Date.now() - status.at < STATUS_EVERY_MS) available = status.providers;
    else {
      try { available = (await api('/api/status', { project: projectId })).providers || {}; setProviders(available); busy.current.status = { at: Date.now(), providers: available }; }
      catch { return; }
    }
    for (const provider of AGENTS.filter(name => available[name]?.available)) {
      if (force || Date.now() - (busy.current.checkedAt[provider] || 0) >= MINUTE) {
        busy.current.checkedAt[provider] = Date.now();
        try {
          const account: Account = await api(`/api/providers/${provider}/account`);
          setAccounts(current => ({ ...current, [provider]: account }));
          if (account.authenticated === true) {
            const value: Usage | null = await api(`/api/providers/${provider}/usage`).catch(() => null);
            if (value) setUsage(current => ({ ...current, [provider]: value }));
          }
        } catch { /* Sending still checks the connection. */ }
      }
      // Each workspace's list is kept for a few minutes, so going back and forth between two doesn't ask again.
      const listed = projectId ? busy.current.modelLists[`${provider}:${projectId}`] : undefined;
      if (projectId && !force && listed && Date.now() - listed.at < MODELS_EVERY_MS) {
        if (busy.current.modelsFor[provider] !== projectId) { setModels(current => ({ ...current, [provider]: listed.rows })); busy.current.modelsFor[provider] = projectId; }
      } else if (projectId) {
        try {
          const data = await api(`/api/providers/${provider}/models`, { project: projectId }), rows = data.models || [];
          setModels(current => ({ ...current, [provider]: rows })); busy.current.modelsFor[provider] = projectId;
          busy.current.modelLists[`${provider}:${projectId}`] = { at: Date.now(), rows };
        } catch { /* The picker keeps what it had. */ }
      }
    }
  }, []);

  // A run starting or ending changes a workspace's state too, so updates refresh the list at most every five seconds.
  const projectsAt = useRef(0);
  useEffect(() => relay.onEvent(type => {
    if (type === 'ready') { refreshProjects(); refreshNeeds(true); }
    if (type === 'projects') refreshProjects();
    if (type === 'update') {
      refreshNeeds();
      if (Date.now() - projectsAt.current > 5000) { projectsAt.current = Date.now(); refreshProjects(); }
    }
  }), [refreshProjects, refreshNeeds]);
  useEffect(() => {
    if (state.phase === 'active') {
      refreshProjects(); refreshNeeds(true);
      // Re-register native push token on reconnect if opted in, so rotated tokens or expired grants stay current.
      if (!state.demo) {
        readPushPreference().then(optedIn => {
          if (optedIn) registerNativePushToken().then(res => setNotificationsState(res.status)).catch(() => {});
        }).catch(() => {});
      }
    }
    if (state.phase === 'unpaired') {
      setProjects(null); setNeeds(null); setAccounts({}); setUsage({}); setModels({});
      busy.current.status = { at: 0, providers: null }; busy.current.checkedAt = {}; busy.current.modelsFor = {}; busy.current.modelLists = {};
      // Clean up push credentials & active status surfaces when disconnected or unpaired.
      disableNativePush({ notifyComputer: false }).catch(() => {});
      setNotificationsState('off');
      stopLiveActivityRemoteSync({ notifyComputer: false }).catch(() => {});
      setLiveActivityRemote(false);
      syncAndroidOngoingStatus(null);
      setPendingWorkspaceId(null);
    }
  }, [state.phase, state.demo, refreshProjects, refreshNeeds]);

  // Remote Live Activity token observation (push-to-start + update token) when enabled on an approved pairing.
  useEffect(() => {
    if (Platform.OS !== 'ios' || liveActivity === null) return;
    if (liveActivity && state.phase === 'active' && !state.demo) {
      startLiveActivityRemoteSync(setLiveActivityRemote);
    } else if (!liveActivity || state.phase === 'unpaired' || state.demo) {
      stopLiveActivityRemoteSync({ notifyComputer: false }).catch(() => {});
      setLiveActivityRemote(false);
    }
  }, [liveActivity, state.phase, state.demo]);

  // Local iOS Live Activity updates while the app is open; remote updates take over when push tokens are registered.
  // Never infer that work ended from an offline connection or a failed request.
  useEffect(() => {
    if (liveActivity === null) return;
    if (!liveActivity || state.phase === 'unpaired' || state.demo) { syncActivity(null); return; }
    if (state.phase !== 'active' || !state.online || !projects || !needs) return;
    syncActivity({ working: projects.filter(project => project.runningConversationId).length, needs: needs.length }, { remoteActive: liveActivityRemote });
  }, [liveActivity, liveActivityRemote, state.phase, state.online, state.demo, projects, needs]);

  // Android ongoing status notification (separate from iOS Live Activity).
  useEffect(() => {
    if (Platform.OS !== 'android' || ongoingStatus === null) return;
    if (!ongoingStatus || state.phase === 'unpaired' || state.demo) { syncAndroidOngoingStatus(null); return; }
    if (state.phase !== 'active' || !state.online || !projects || !needs) return;
    syncAndroidOngoingStatus({ working: projects.filter(project => project.runningConversationId).length, needs: needs.length });
  }, [ongoingStatus, state.phase, state.online, state.demo, projects, needs]);

  useEffect(() => {
    if (state.phase === 'unpaired' || state.demo) { syncOverview(null); return; }
    if (state.phase !== 'active' || !state.online || !projects || !needs) return;
    syncOverview({ working: projects.filter(project => project.runningConversationId).length, needs: needs.length });
  }, [state.phase, state.online, state.demo, projects, needs]);

  const value = useMemo(() => ({
    projects, needs, providers, accounts, usage, models, refreshProjects, refreshNeeds, loadAgents,
    notifications, setNotifications,
    liveActivity: liveActivity === true, liveActivityRemote, setLiveActivity,
    ongoingStatus: ongoingStatus === true, setOngoingStatus,
    pendingWorkspaceId, clearPendingWorkspace,
  }), [
    projects, needs, providers, accounts, usage, models, refreshProjects, refreshNeeds, loadAgents,
    notifications, setNotifications, liveActivity, liveActivityRemote, setLiveActivity,
    ongoingStatus, setOngoingStatus, pendingWorkspaceId, clearPendingWorkspace,
  ]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useCodeshi() {
  const value = useContext(Context);
  if (!value) throw new Error('useCodeshi needs CodeshiProvider.');
  return value;
}

export const usedPercent = (provider: Provider, accounts: Record<string, Account>, usage: Record<string, Usage>) => {
  const result = usage[provider];
  if (!result?.available || accounts[provider]?.authenticated !== true) return null;
  const rows = (result.windows || []).filter(row => Number.isFinite(row.usedPercent) && !row.disabled && !row.scope && !row.scopes);
  return rows.length ? Math.max(...rows.map(row => row.usedPercent as number)) : null;
};
