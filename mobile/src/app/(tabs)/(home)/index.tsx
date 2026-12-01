// The control room: your computer (online or not, its battery, Keep awake), what's working now with each run's step and a
// Stop, what needs you, and your workspaces. Everything is read from the computer as it is, over the relay.
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Pressable, RefreshControl, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useReducedMotion, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated';

import { ConnectionBanner } from '@/components/screen';
import { AgentMark, Button, Card, Empty, Icon, IconTile, Orb, Pill, Section, StatTile } from '@/components/ui';
import { api } from '@/relay/connection';
import { L } from '@/relay/logic';
import { agentName, type Need, type Project } from '@/relay/types';
import { useCodeshi, useRelay } from '@/state/codeshi';
import { act, useLoad } from '@/state/load';
import { rounded, useColors } from '@/theme';

type Computer = { name: string; platform: string; version: string | null; uptime: number; battery: { percent: number; charging: boolean; charged: boolean; plugged: boolean } | null; keepAwake: { supported: boolean; enabled: boolean; active: boolean } };
type Live = { key: string; projectId: string; workspace: string; conversationId: string; taskId: string | null; title: string; provider?: string; startedAt?: string; step: string; waiting: boolean };

const NEED_WORDS: Record<string, string> = { approval: 'Needs approval', question: 'Has a question', handoff: 'Handoff', retry: 'Tests failed', plan: 'Plan to approve', check: 'Tests failed', review: 'Ready to merge', card: 'Card to review', held: 'Paused', limit: 'Usage limit', schedule: 'Didn’t run' };
const URGENT = new Set(['approval', 'question', 'handoff', 'retry', 'plan']);
const uptime = (seconds: number) => { const days = Math.floor(seconds / 86400), hours = Math.floor((seconds % 86400) / 3600), minutes = Math.floor((seconds % 3600) / 60); return days ? `${days}d ${hours}h` : hours ? `${hours}h ${minutes}m` : `${minutes}m`; };
const compact = (n: number) => n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n || 0);
const greeting = () => { const hour = new Date().getHours(); return hour < 5 ? 'Up late' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'; };
const os = (platform?: string) => platform === 'darwin' ? 'macOS' : platform === 'win32' ? 'Windows' : platform === 'linux' ? 'Linux' : '';

// What each running workspace is doing: its chat's step, or each of its working tasks.
async function liveRuns(projects: Project[]): Promise<Live[]> {
  const out: Live[] = [];
  for (const project of projects.filter(item => item.runningConversationId)) {
    try {
      if (project.runningConversationId !== 'parallel-task') {
        const c = await api('/api/conversation?tail=1', { project: project.id });
        if (c.activeRun || c.status === 'running') out.push({ key: `${project.id}:chat`, projectId: project.id, workspace: project.name, conversationId: c.id, taskId: null, title: 'Workspace chat', provider: c.activeRun?.provider || c.provider, startedAt: c.activeRun?.startedAt, step: c.step?.text ? L.describeStep(c.step.text) : '', waiting: (c.pendingApprovals || []).length > 0 });
      }
      const tasks = (await api('/api/tasks', { project: project.id })).tasks || [];
      for (const task of tasks.filter((item: any) => item.status === 'running' && item.conversationId)) {
        out.push({ key: `${project.id}:${task.id}`, projectId: project.id, workspace: project.name, conversationId: task.conversationId, taskId: task.id, title: task.title, provider: task.provider, startedAt: task.startedAt, step: '', waiting: (task.approvals || 0) > 0 });
      }
    } catch { /* The next update tries again. */ }
  }
  return out;
}

function Shimmer({ color }: { color: string }) {
  const reduce = useReducedMotion(), x = useSharedValue(0);
  useEffect(() => { if (!reduce) x.value = withRepeat(withTiming(1, { duration: 1600, easing: Easing.inOut(Easing.quad) }), -1, true); }, [reduce, x]);
  const bar = useAnimatedStyle(() => ({ left: `${x.value * 65}%` }));
  return <View style={styles.track}><Animated.View style={[styles.bar, { backgroundColor: color, shadowColor: color }, reduce ? { left: '0%', width: '100%', opacity: 0.4 } : bar]} /></View>;
}

function RunCard({ run, onDone }: { run: Live; onDone(): void }) {
  const colors = useColors(), router = useRouter();
  const [armed, setArmed] = useState(false), [now, setNow] = useState(Date.now());
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, []);
  const stop = async () => {
    if (!armed) { setArmed(true); setTimeout(() => setArmed(false), 3000); return; }
    setArmed(false);
    await act(() => api(`/api/conversations/${run.conversationId}/stop`, { project: run.projectId, body: {} }), onDone, 'Not stopped');
  };
  const open = () => router.push({ pathname: '/workspace/[id]', params: run.taskId ? { id: run.projectId, task: run.taskId } : { id: run.projectId } });
  return (
    <Card tone={run.waiting ? 'need' : 'live'} style={styles.run} onPress={open}>
      <View style={styles.runHead}>
        <Orb state={run.waiting ? 'need' : 'working'} />
        <Text style={[styles.runWorkspace, { color: colors.muted }]} numberOfLines={1}>{run.workspace}</Text>
        <Text style={[styles.runTime, { color: colors.textStrong }]}>{run.startedAt ? L.duration(now - new Date(run.startedAt).getTime()) : ''}</Text>
      </View>
      <Text style={[styles.runTitle, { color: colors.textStrong }]} numberOfLines={2}>{run.title}</Text>
      <View style={styles.runMeta}>
        <AgentMark provider={run.provider} />
        <Text style={[styles.runStep, { color: run.waiting ? colors.warning : colors.text }]} numberOfLines={1}>{run.waiting ? 'Waiting for your approval' : run.step || `${agentName(run.provider)} is working…`}</Text>
      </View>
      <Shimmer color={run.waiting ? colors.warning : colors.accent} />
      <View style={styles.runActions}>
        <Button title="Open" compact icon="arrow.up.right" onPress={open} style={styles.flex} />
        <Button title={armed ? 'Tap to stop' : 'Stop'} compact kind={armed ? 'danger' : 'secondary'} icon="stop.fill" onPress={stop} style={styles.flex} />
      </View>
    </Card>
  );
}

export default function Home() {
  const router = useRouter();
  const colors = useColors();
  const relay = useRelay();
  const { projects, needs, refreshProjects, refreshNeeds } = useCodeshi();
  const [pulling, setPulling] = useState(false);
  const computer = useLoad<Computer>(() => api('/api/computer'), 'computer', { live: false });
  const activity = useLoad(() => api('/api/activity'), 'activity-today', { live: false });
  const running = (projects || []).filter(item => item.runningConversationId);
  const live = useLoad<Live[]>(() => liveRuns(projects || []), `live:${running.map(item => `${item.id}:${item.runningConversationId}`).join(',')}`, { every: 5000 });
  // The computer and today's numbers every half minute while Home is open.
  useFocusEffect(useCallback(() => { const timer = setInterval(() => { computer.refresh(); activity.refresh(); }, 30000); return () => clearInterval(timer); }, [computer.refresh, activity.refresh]));
  const known: Need[] = (needs || []).filter(item => NEED_WORDS[item.kind]);
  const urgent = known.filter(item => URGENT.has(item.kind));
  const toMerge = known.filter(item => item.kind === 'review' || item.kind === 'card').length;
  const today = (activity.data?.months || []).flatMap((month: any) => month.days).find((day: any) => day.date === activity.data?.today);
  const online = relay.phase === 'active' && relay.online;
  const c = computer.data;
  const refresh = async () => { setPulling(true); await Promise.all([refreshProjects(), refreshNeeds(true), computer.refresh(), live.refresh(), activity.refresh()]); setPulling(false); };
  const setAwake = async (enabled: boolean) => {
    if (!c?.keepAwake.supported) { Alert.alert('Keep awake', 'Keep awake works when Codeshi runs as the desktop app on your computer.'); return; }
    computer.setData({ ...c, keepAwake: { ...c.keepAwake, enabled } });
    await act(() => api('/api/keep-awake', { body: { enabled } }), computer.refresh, 'Keep awake didn’t change');
  };
  const openNeed = (item: Need) => router.push(item.kind === 'review' && item.taskId ? { pathname: '/workspace/[id]/review', params: { id: item.projectId, task: item.taskId } } : { pathname: '/workspace/[id]', params: item.taskId ? { id: item.projectId, task: item.taskId } : { id: item.projectId } });
  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" style={{ backgroundColor: colors.bg }} contentContainerStyle={{ paddingTop: 8, paddingBottom: 120 }}
      refreshControl={<RefreshControl refreshing={pulling} onRefresh={refresh} tintColor={colors.muted} />}>
      <View style={styles.top}>
        <Text style={[styles.greeting, { color: colors.muted }]}>{greeting()}</Text>
        <Text style={[styles.title, { color: colors.textStrong }]}>Control room</Text>
      </View>

      {relay.demo ? <ConnectionBanner /> : null}
      <Card tone={online ? 'success' : 'danger'} style={styles.computer}>
        <View style={styles.computerHead}>
          <IconTile name={c?.platform === 'darwin' ? 'laptopcomputer' : 'desktopcomputer'} tint={online ? 'success' : 'danger'} size={42} />
          <View style={styles.flex}>
            <Text style={[styles.computerName, { color: colors.textStrong }]} numberOfLines={1}>{c?.name || 'Your computer'}</Text>
            <Text style={[styles.computerMeta, { color: colors.muted }]} numberOfLines={1}>{[c?.version ? `Codeshi ${c.version}` : '', c ? `up ${uptime(c.uptime)}` : '', os(c?.platform)].filter(Boolean).join(' · ') || 'Connecting…'}</Text>
          </View>
          <View style={styles.status}><Orb state={online ? 'online' : 'offline'} size={8} /><Text style={[styles.statusText, { color: online ? colors.success : colors.danger }]}>{online ? 'Online' : relay.phase === 'connecting' ? 'Connecting' : 'Unreachable'}</Text></View>
        </View>
        <View style={[styles.divider, { backgroundColor: colors.border }]} />
        <View style={styles.facts}>
          <View style={styles.factRow}>
            <Icon name={!c?.battery ? 'powerplug' : c.battery.charging ? 'battery.100.bolt' : c.battery.percent > 60 ? 'battery.75' : c.battery.percent > 25 ? 'battery.50' : 'battery.25'} size={20} color={c?.battery && c.battery.percent <= 20 && !c.battery.charging ? colors.danger : colors.text} />
            <Text style={[styles.factText, { color: colors.text }]}>{c?.battery ? `Battery ${c.battery.percent}%${c.battery.charging ? ' · charging' : c.battery.plugged ? ' · plugged in' : ''}` : 'On power'}</Text>
          </View>
          <View style={styles.factRow}>
            <Icon name={c?.keepAwake.enabled ? 'sun.max.fill' : 'moon.zzz'} size={18} color={c?.keepAwake.enabled ? colors.warning : colors.muted} />
            <View style={styles.flex}>
              <Text style={[styles.factText, { color: colors.text }]}>Keep awake</Text>
              <Text style={[styles.hint, { color: colors.muted }]}>{!c ? 'Checking…' : !c.keepAwake.supported ? 'Only when Codeshi runs as the desktop app' : c.keepAwake.active ? 'Keeping the display awake now' : c.keepAwake.enabled ? 'On whenever an agent works' : 'Off'}</Text>
            </View>
            <Switch value={Boolean(c?.keepAwake.enabled)} onValueChange={setAwake} disabled={!c || !online || !c.keepAwake.supported} trackColor={{ true: colors.accent }} accessibilityLabel="Keep the computer awake while agents work" />
          </View>
        </View>
      </Card>

      <View style={styles.tiles}>
        <StatTile value={String((live.data || []).length || running.length)} label="Working" icon="bolt.fill" tint="accent" />
        <StatTile value={String(urgent.length)} label="Needs you" icon="exclamationmark.bubble.fill" tint={urgent.length ? 'warning' : 'muted'} />
      </View>
      <View style={[styles.tiles, { marginBottom: 28 }]}>
        <StatTile value={String(toMerge)} label="To merge" icon="arrow.triangle.merge" tint="success" onPress={() => router.push('/tasks')} />
        <StatTile value={compact(today?.tokens || 0)} label="Tokens today" icon="sparkles" tint="info" onPress={() => router.push('/activity')} />
      </View>

      {(live.data || []).length ? (
        <Section title="Live now">
          {(live.data || []).map(run => <RunCard key={run.key} run={run} onDone={() => { live.refresh(); refreshProjects(); }} />)}
        </Section>
      ) : null}

      {known.length ? (
        <Section title="Needs you">
          {known.map(item => (
            <Card key={item.id} tone={URGENT.has(item.kind) ? 'need' : undefined} style={styles.need} onPress={() => openNeed(item)}>
              <View style={styles.needRow}>
                <IconTile name={item.kind === 'approval' ? 'hand.raised.fill' : item.kind === 'question' ? 'questionmark.bubble.fill' : item.kind === 'review' ? 'arrow.triangle.merge' : item.kind === 'retry' || item.kind === 'check' ? 'xmark.octagon.fill' : 'bell.fill'}
                  tint={URGENT.has(item.kind) ? 'warning' : item.kind === 'review' || item.kind === 'card' ? 'success' : item.kind === 'check' || item.kind === 'retry' ? 'danger' : 'muted'} size={36} />
                <View style={styles.flex}>
                  <Text style={[styles.needTitle, { color: colors.textStrong }]} numberOfLines={1}>{(projects?.length || 0) > 1 && item.workspace ? `${item.workspace} · ${item.title || 'Workspace chat'}` : item.title || 'Workspace chat'}</Text>
                  <Text style={[styles.needDetail, { color: colors.muted }]} numberOfLines={2}>{item.detail}</Text>
                </View>
                <Pill text={NEED_WORDS[item.kind]} tint={URGENT.has(item.kind) ? 'warning' : 'muted'} />
              </View>
            </Card>
          ))}
        </Section>
      ) : null}

      {!known.length && !(live.data || []).length && projects ? (
        <Empty icon="checkmark.seal" title="All quiet" text="Nothing is running and nothing needs you. Start something from a workspace." />
      ) : null}

      {(projects || []).length ? (
        <Section title="Workspaces" action="All" onAction={() => router.push('/workspaces')}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.strip}>
            {(projects || []).map(item => (
              <Pressable key={item.id} accessibilityRole="button" onPress={() => router.push({ pathname: '/workspace/[id]', params: { id: item.id } })}
                style={({ pressed }) => [styles.chip, { backgroundColor: colors.raised, borderColor: item.pendingApprovals ? colors.warningBorder : colors.border, transform: [{ scale: pressed ? 0.97 : 1 }] }]}>
                <Orb state={item.pendingApprovals ? 'need' : item.runningConversationId ? 'working' : 'idle'} size={8} />
                <Text style={[styles.chipText, { color: colors.textStrong }]} numberOfLines={1}>{item.name}</Text>
              </Pressable>
            ))}
          </ScrollView>
        </Section>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  top: { marginHorizontal: 20, marginBottom: 18 },
  greeting: { fontSize: 15, fontWeight: '600' },
  title: { fontSize: 34, fontWeight: '800', letterSpacing: -1, fontFamily: rounded },
  computer: { marginHorizontal: 16, marginBottom: 14, padding: 18 },
  computerHead: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  computerName: { fontSize: 19, fontWeight: '800', letterSpacing: -0.4 },
  computerMeta: { fontSize: 13, marginTop: 2 },
  status: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  statusText: { fontSize: 13, fontWeight: '700' },
  divider: { height: StyleSheet.hairlineWidth, marginVertical: 4 },
  facts: { gap: 12 },
  factRow: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 32 },
  factText: { fontSize: 15, fontWeight: '600' },
  hint: { fontSize: 13 },
  tiles: { flexDirection: 'row', gap: 12, marginHorizontal: 16, marginBottom: 12 },
  run: { marginHorizontal: 16, marginBottom: 12 },
  runHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  runWorkspace: { flex: 1, fontSize: 13, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.6 },
  runTime: { fontSize: 15, fontWeight: '700', fontVariant: ['tabular-nums'], fontFamily: rounded },
  runTitle: { fontSize: 18, fontWeight: '700', letterSpacing: -0.3 },
  runMeta: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  runStep: { flex: 1, fontSize: 14 },
  track: { height: 3, borderRadius: 2, overflow: 'hidden', backgroundColor: 'rgba(127,127,127,0.18)', marginTop: 2 },
  bar: { position: 'absolute', top: 0, bottom: 0, width: '35%', borderRadius: 2, shadowOpacity: 0.8, shadowRadius: 6, shadowOffset: { width: 0, height: 0 } },
  runActions: { flexDirection: 'row', gap: 10, marginTop: 2 },
  need: { marginHorizontal: 16, marginBottom: 10, padding: 14 },
  needRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  needTitle: { fontSize: 16, fontWeight: '700' },
  needDetail: { fontSize: 13, lineHeight: 18, marginTop: 2 },
  strip: { paddingHorizontal: 16, gap: 10 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 14, paddingVertical: 12, maxWidth: 220 },
  chipText: { fontSize: 15, fontWeight: '600' },
});
