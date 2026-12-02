// Activity, as on the computer: today's work time, prompts, runs, tokens by agent and merges; this week a bar a day; and
// each month's totals. One workspace or all of them (#199). Counted on the computer, with no telemetry.
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { Page } from '@/components/screen';
import { AgentMark, Card, Empty, Group, Label, Row } from '@/components/ui';
import { api } from '@/relay/connection';
import { agentName } from '@/relay/types';
import { useCodeshi } from '@/state/codeshi';
import { useLoad } from '@/state/load';
import { useColors } from '@/theme';

type Day = { date: string; activeMs: number; breaks: number; longestMs: number; prompts: number; runs: number; tokens: number; agents: Record<string, number>; cards: number; merges: number; games: number };
type Month = { month: string; days: Day[]; totals: Omit<Day, 'date'> & { daysWorked: number } };
const hours = (ms: number) => { const minutes = Math.round((ms || 0) / 60000); return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`; };
const compact = (n: number) => n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n || 0);
const iso = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

export default function Activity() {
  const colors = useColors();
  const { projects } = useCodeshi();
  const [workspace, setWorkspace] = useState<string | null>(null);
  const { data, error, loading, refresh } = useLoad(() => api(`/api/activity${workspace ? `?${new URLSearchParams({ workspace })}` : ''}`), `activity:${workspace || 'all'}`);
  const months: Month[] = data?.months || [];
  const byDate = new Map(months.flatMap(month => month.days.map(day => [day.date, day] as const)));
  const today = byDate.get(data?.today) || null;
  const week = Array.from({ length: 7 }, (_, index) => { const date = new Date(); date.setDate(date.getDate() - (6 - index)); return { date, day: byDate.get(iso(date)) || null }; });
  const most = Math.max(1, ...week.map(item => item.day?.activeMs || 0), ...week.map(item => (item.day?.runs || 0) * 60000));
  const agents = Object.entries(today?.agents || {}).sort((a, b) => b[1] - a[1]);
  const stat = (label: string, value: string) => (
    <View style={styles.stat}><Text style={[styles.statValue, { color: colors.textStrong }]}>{value}</Text><Text style={[styles.statLabel, { color: colors.muted }]}>{label}</Text></View>
  );
  return (
    <Page tab loading={loading && !data} error={!data ? error : ''} refresh={refresh}>
      {(projects?.length || 0) > 1 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
          {[{ id: null, name: 'All workspaces' }, ...(projects || []).map(item => ({ id: item.id, name: item.name }))].map(item => (
            <Pressable key={item.id || 'all'} accessibilityRole="button" accessibilityState={{ selected: workspace === item.id }} onPress={() => setWorkspace(item.id)}
              style={[styles.chip, { backgroundColor: workspace === item.id ? colors.accent : colors.raised, borderColor: workspace === item.id ? colors.accent : colors.border }]}>
              <Text style={{ color: workspace === item.id ? colors.onAccent : colors.text, fontSize: 14, fontWeight: '600' }}>{item.name}</Text>
            </Pressable>
          ))}
        </ScrollView>
      ) : null}
      {data && data.tracking === false ? <Empty icon="chart.bar" title="Activity is off" text="Turn it on in Settings › General › Work time on the computer." /> : data ? (
        <>
          <Card style={styles.card}>
            <Label>Today</Label>
            <Text style={[styles.big, { color: colors.textStrong }]}>{hours(data.activeMs ?? today?.activeMs ?? 0)}</Text>
            <View style={styles.stats}>{stat('Prompts', String(today?.prompts || 0))}{stat('Runs', String(today?.runs || 0))}{stat('Tokens', compact(today?.tokens || 0))}{stat('Merges', String(today?.merges || 0))}</View>
          </Card>
          <Card style={styles.card}>
            <Label>This week</Label>
            <View style={styles.bars} accessibilityLabel="Work time each day this week">
              {week.map(({ date, day }) => (
                <View key={iso(date)} style={styles.barColumn}>
                  <View style={[styles.barTrack, { borderBottomColor: colors.borderStrong }]}>
                    <View style={[styles.bar, { height: `${Math.max(day ? 3 : 0, Math.round(100 * Math.max(day?.activeMs || 0, (day?.runs || 0) * 60000) / most))}%`, backgroundColor: iso(date) === data.today ? colors.accent : colors.borderStrong }]} />
                  </View>
                  <Text style={[styles.barLabel, { color: colors.muted }]}>{date.toLocaleDateString(undefined, { weekday: 'narrow' })}</Text>
                </View>
              ))}
            </View>
          </Card>
          {agents.length ? (
            <Group title="Tokens today">
              {agents.map(([provider, tokens], index) => <Row key={provider} title={agentName(provider)} side={compact(tokens)} leading={<AgentMark provider={provider} size={10} />} chevron={false} last={index === agents.length - 1} />)}
            </Group>
          ) : null}
          {months.filter(month => month.days.length).map(month => (
            <Group key={month.month} title={new Date(`${month.month}-01T12:00:00`).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}>
              <Row title="Work time" side={hours(month.totals.activeMs)} chevron={false} />
              <Row title="Days worked" side={String(month.totals.daysWorked || 0)} chevron={false} />
              <Row title="Prompts and runs" side={`${month.totals.prompts || 0} · ${month.totals.runs || 0}`} chevron={false} />
              <Row title="Tokens" side={compact(month.totals.tokens || 0)} chevron={false} />
              <Row title="Cards done and merges" side={`${month.totals.cards || 0} · ${month.totals.merges || 0}`} chevron={false} last />
            </Group>
          ))}
          {workspace && data.workspacesSince ? <Text style={[styles.note, { color: colors.muted }]}>Workspaces are counted separately since {new Date(data.workspacesSince).toLocaleDateString()}.</Text> : null}
        </>
      ) : null}
    </Page>
  );
}

const styles = StyleSheet.create({
  chips: { paddingHorizontal: 16, gap: 8, marginBottom: 16 },
  chip: { borderRadius: 18, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 14, paddingVertical: 7 },
  card: { marginHorizontal: 16, marginBottom: 18 },
  big: { fontSize: 40, fontWeight: '700', fontVariant: ['tabular-nums'] },
  stats: { flexDirection: 'row', justifyContent: 'space-between' },
  stat: { alignItems: 'flex-start', gap: 2 },
  statValue: { fontSize: 19, fontWeight: '700', fontVariant: ['tabular-nums'] },
  statLabel: { fontSize: 12 },
  bars: { flexDirection: 'row', justifyContent: 'space-between', height: 120, alignItems: 'flex-end', gap: 8 },
  barColumn: { flex: 1, alignItems: 'center', gap: 6, height: '100%' },
  barTrack: { flex: 1, width: '100%', justifyContent: 'flex-end', borderBottomWidth: StyleSheet.hairlineWidth },
  bar: { width: '100%', borderRadius: 6 },
  barLabel: { fontSize: 12 },
  note: { fontSize: 13, marginHorizontal: 32 },
});
