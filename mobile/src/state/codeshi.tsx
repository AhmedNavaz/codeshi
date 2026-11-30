// What every screen shares: the connection, the workspaces, what needs you, and each agent's status. It refreshes when
// the computer says something changed, at most as often as the phone page asks, since every request is a relay round trip.
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Alert, Linking } from 'react-native';

import { api, parseConnection, relay, type RelayState } from '@/relay/connection';
import { AGENTS, type Need, type Project, type Provider } from '@/relay/types';

const NEEDS_EVERY_MS = 15000, MINUTE = 60000;

export type Account = { authenticated?: boolean; billingSource?: string; email?: string; plan?: string };
export type Usage = { available?: boolean; windows?: { usedPercent?: number; label?: string; resetsAt?: string; disabled?: boolean; scope?: unknown; scopes?: unknown }[] };
export type ModelRow = { id?: string; model?: string; value?: string; displayName?: string; name?: string; supportedEffortLevels?: string[]; supportedReasoningEfforts?: { reasoningEffort: string }[] };

type Value = {
  projects: Project[] | null; needs: Need[] | null;
  providers: Record<string, { available?: boolean }>; accounts: Record<string, Account>; usage: Record<string, Usage>; models: Record<string, ModelRow[]>;
  refreshProjects(): Promise<void>; refreshNeeds(force?: boolean): Promise<void>; loadAgents(projectId: string | null, force?: boolean): Promise<void>;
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
  const busy = useRef({ projects: false, needs: false, needsAt: 0, checkedAt: {} as Record<string, number>, modelsFor: {} as Record<string, string> });

  useEffect(() => {
    // Development builds only: a simulator can't scan a QR code, so the bundler can be given the link instead
    // (EXPO_PUBLIC_CODESHI_PAIR_LINK, see mobile/README.md). Release builds drop this, since __DEV__ is false there.
    const link = __DEV__ ? process.env.EXPO_PUBLIC_CODESHI_PAIR_LINK : undefined;
    // Used once, the first time the app is unpaired, which may be after an old saved connection turns out to be gone.
    let off = () => {};
    if (link) off = relay.subscribe(state => { if (state.phase === 'unpaired') { off(); relay.pair(link).catch(() => { /* The pairing screen says why. */ }); } });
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
  const loadAgents = useCallback(async (projectId: string | null, force = false) => {
    if (relay.state.phase !== 'active') return;
    let available: Record<string, { available?: boolean }> = {};
    try { available = (await api('/api/status', { project: projectId })).providers || {}; setProviders(available); } catch { return; }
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
      if (projectId && (force || busy.current.modelsFor[provider] !== projectId)) {
        try { const data = await api(`/api/providers/${provider}/models`, { project: projectId }); setModels(current => ({ ...current, [provider]: data.models || [] })); busy.current.modelsFor[provider] = projectId; }
        catch { /* The picker keeps what it had. */ }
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
    if (state.phase === 'active') { refreshProjects(); refreshNeeds(true); }
    if (state.phase === 'unpaired') { setProjects(null); setNeeds(null); setAccounts({}); setUsage({}); setModels({}); }
  }, [state.phase, refreshProjects, refreshNeeds]);

  const value = useMemo(() => ({ projects, needs, providers, accounts, usage, models, refreshProjects, refreshNeeds, loadAgents }),
    [projects, needs, providers, accounts, usage, models, refreshProjects, refreshNeeds, loadAgents]);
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
