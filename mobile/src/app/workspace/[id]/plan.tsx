// The Plan (#132, #162): a workspace's cards by column, as a list or as columns you swipe between, with Run Ready and
// the workspace's schedules. A card opens its details.
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { ActionSheetIOS, Alert, Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import { Page } from '@/components/screen';
import { AgentMark, Button, Empty, Group, Icon, Orb, Row } from '@/components/ui';
import { api } from '@/relay/connection';
import { executionRevision } from '@/relay/types';
import { act, useLoad } from '@/state/load';
import { useColors } from '@/theme';
import { type BoardCard, cardDetail, cardOrb, COLUMN_NAMES, COLUMNS, type Schedule } from '@/components/plan';

const when = (schedule: Schedule) => {
  const next = schedule.nextAt ? new Date(schedule.nextAt).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : null;
  return [schedule.paused ? 'Paused' : next ? `Next ${next}` : 'Not scheduled', schedule.when?.kind === 'daily' ? 'Every day' : schedule.when?.kind === 'weekdays' ? 'Weekdays' : schedule.when?.kind === 'weekly' ? 'Every week' : schedule.when?.kind === 'once' ? 'Once' : ''].filter(Boolean).join(' · ');
};

export default function Plan() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const colors = useColors();
  const { width } = useWindowDimensions();
  const [view, setView] = useState<'list' | 'columns'>('list');
  const [running, setRunning] = useState(false);
  const { data, error, loading, refresh } = useLoad(() => api('/api/board', { project: id }), `board:${id}`);
  const cards: BoardCard[] = (data?.cards || []).filter((card: BoardCard) => !card.closed || card.column !== 'done');
  const schedules: Schedule[] = data?.schedules || [];
  const ready = cards.filter(card => card.column === 'ready' && !card.draft);
  const drafts = cards.filter(card => card.draft);
  const open = (card: BoardCard) => router.push({ pathname: '/workspace/[id]/card', params: { id, card: card.id } });
  async function runReady() {
    if (!ready.length) return;
    const missing = ready.filter(card => !card.agent && !card.auto);
    if (missing.length) { Alert.alert('Choose an agent first', `${missing.map(card => `“${card.title}”`).join(', ')} ${missing.length === 1 ? 'has' : 'have'} no agent yet. Open ${missing.length === 1 ? 'it' : 'them'} and choose one.`); return; }
    setRunning(true);
    await act(async () => {
      const c = await api('/api/conversation?tail=1', { project: id });
      await api('/api/board/run', { project: id, body: { ids: ready.map(card => card.id), executionRevision: executionRevision(c), billingConfirmed: false } });
    }, refresh, 'Not started');
    setRunning(false);
  }
  const draftsAction = (action: 'accept' | 'discard') => act(() => api('/api/board/drafts', { project: id, body: { action, ids: drafts.map(card => card.id) } }), refresh);
  function scheduleMenu(schedule: Schedule) {
    const options = [
      { label: schedule.paused ? 'Resume' : 'Pause', run: () => act(() => api(`/api/board/schedules/${schedule.id}/${schedule.paused ? 'resume' : 'pause'}`, { project: id, body: {} }), refresh) },
      { label: 'Run now', run: () => act(() => api(`/api/board/schedules/${schedule.id}/run`, { project: id, body: {} }), refresh) },
      { label: 'Remove', run: () => act(() => api(`/api/board/schedules/${schedule.id}/remove`, { project: id, body: {} }), refresh) },
    ];
    if (Platform.OS === 'ios') ActionSheetIOS.showActionSheetWithOptions({ title: schedule.title || 'Schedule', options: [...options.map(option => option.label), 'Cancel'], cancelButtonIndex: 3, destructiveButtonIndex: 2 }, index => options[index]?.run());
    else Alert.alert(schedule.title || 'Schedule', undefined, [...options.map(option => ({ text: option.label, onPress: option.run })), { text: 'Cancel', style: 'cancel' as const }]);
  }
  const header = (
    <View style={styles.toolbar}>
      <View style={[styles.segments, { backgroundColor: colors.dark ? colors.raised : colors.border }]} accessibilityRole="tablist">
        {(['list', 'columns'] as const).map(value => (
          <Pressable key={value} accessibilityRole="tab" accessibilityState={{ selected: view === value }} onPress={() => setView(value)}
            style={[styles.segment, view === value && { backgroundColor: colors.dark ? colors.strong : colors.input, borderColor: colors.dark ? colors.borderStrong : colors.borderStrong }]}>
            <Text style={[styles.segmentText, { color: view === value ? colors.textStrong : colors.muted }]}>{value === 'list' ? 'List' : 'Columns'}</Text>
          </Pressable>
        ))}
      </View>
      <Button title={ready.length ? `Run Ready · ${ready.length}` : 'Run Ready'} kind="primary" compact icon="play.fill" busy={running} disabled={!ready.length} onPress={runReady} />
    </View>
  );
  return (
    <>
      <Stack.Screen options={{
        headerRight: () => (
          <Pressable accessibilityRole="button" accessibilityLabel="New card" hitSlop={10} onPress={() => router.push({ pathname: '/workspace/[id]/card', params: { id, card: 'new' } })}>
            <Icon name="plus" size={20} color={colors.accent} weight="semibold" />
          </Pressable>
        ),
      }} />
      <Page loading={loading && !data} error={!data ? error : ''} refresh={refresh}>
        {data ? (
          <>
            {header}
            {drafts.length ? (
              <View style={[styles.drafts, { backgroundColor: colors.warningBg, borderColor: colors.warningBorder }]}>
                <Text style={[styles.draftsText, { color: colors.text }]}>{drafts.length} draft card{drafts.length === 1 ? '' : 's'} from an agent wait for you.</Text>
                <View style={styles.row}><Button title="Discard" compact onPress={() => draftsAction('discard')} /><Button title="Accept" kind="primary" compact onPress={() => draftsAction('accept')} /></View>
              </View>
            ) : null}
            {!cards.length ? <Empty icon="rectangle.split.3x1" title="No cards yet" text="Plan work as cards, then run the Ready ones as tasks. Tap + to add one." />
              : view === 'list' ? COLUMNS.map(column => {
                const list = cards.filter(card => card.column === column);
                return list.length ? (
                  <Group key={column} title={`${COLUMN_NAMES[column]} · ${list.length}`}>
                    {list.map((card, index) => (
                      <Row key={card.id} title={card.title} detail={cardDetail(card)} leading={<Orb state={cardOrb(card)} />} side={card.agent ? <AgentMark provider={card.agent.provider} /> : undefined}
                        last={index === list.length - 1} onPress={() => open(card)} />
                    ))}
                  </Group>
                ) : null;
              }) : (
                <ScrollView horizontal showsHorizontalScrollIndicator={false} decelerationRate="fast" snapToInterval={width - 40} contentContainerStyle={styles.columns}>
                  {COLUMNS.map(column => {
                    const list = cards.filter(card => card.column === column);
                    return (
                      <View key={column} style={[styles.column, { width: width - 52, backgroundColor: colors.panel, borderColor: colors.border }]}>
                        <Text style={[styles.columnTitle, { color: colors.textStrong }]}>{COLUMN_NAMES[column]} <Text style={{ color: colors.muted }}>{list.length}</Text></Text>
                        {list.map(card => (
                          <Pressable key={card.id} accessibilityRole="button" onPress={() => open(card)} style={({ pressed }) => [styles.tile, { backgroundColor: colors.raised, borderColor: card.taskState?.approvals ? colors.warningBorder : colors.border, opacity: pressed ? 0.8 : 1 }]}>
                            <View style={styles.tileHead}><Orb state={cardOrb(card)} size={8} /><Text style={[styles.tileTitle, { color: colors.textStrong }]} numberOfLines={3}>{card.title}</Text></View>
                            {card.notes ? <Text style={[styles.tileText, { color: colors.muted }]} numberOfLines={2}>{card.notes}</Text> : null}
                            <Text style={[styles.tileMeta, { color: colors.muted }]} numberOfLines={1}>{cardDetail(card)}</Text>
                          </Pressable>
                        ))}
                        {!list.length ? <Text style={[styles.tileText, { color: colors.muted, textAlign: 'center', paddingVertical: 18 }]}>No cards</Text> : null}
                      </View>
                    );
                  })}
                </ScrollView>
              )}
            {schedules.length ? (
              <Group title="Schedules" footer="Each runs as a task with the workspace’s access as it was when it was saved. Hold a schedule for more.">
                {schedules.map((schedule, index) => (
                  <Row key={schedule.id} title={schedule.title || cards.find(card => card.id === schedule.target?.cardId)?.title || schedule.target?.text || 'Scheduled prompt'} detail={when(schedule)}
                    leading={<Icon name={schedule.paused ? 'pause.circle' : 'clock'} size={16} />} last={index === schedules.length - 1} onLongPress={() => scheduleMenu(schedule)} onPress={() => scheduleMenu(schedule)} chevron={false} />
                ))}
              </Group>
            ) : null}
          </>
        ) : null}
      </Page>
    </>
  );
}

const styles = StyleSheet.create({
  toolbar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginHorizontal: 16, marginBottom: 18, gap: 12 },
  segments: { flexDirection: 'row', borderRadius: 10, padding: 2 },
  segment: { paddingHorizontal: 14, paddingVertical: 6, borderRadius: 8, borderWidth: StyleSheet.hairlineWidth, borderColor: 'transparent' },
  segmentText: { fontSize: 14, fontWeight: '600' },
  drafts: { marginHorizontal: 16, marginBottom: 18, borderRadius: 14, borderWidth: StyleSheet.hairlineWidth, padding: 12, gap: 10 },
  draftsText: { fontSize: 15, lineHeight: 20 },
  row: { flexDirection: 'row', gap: 10, justifyContent: 'flex-end' },
  columns: { paddingHorizontal: 16, gap: 12, paddingBottom: 18 },
  column: { borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, padding: 10, gap: 8, minHeight: 300 },
  columnTitle: { fontSize: 15, fontWeight: '700', marginLeft: 4, marginBottom: 2 },
  tile: { borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, padding: 10, gap: 5 },
  tileHead: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  tileTitle: { flex: 1, fontSize: 15, fontWeight: '600', lineHeight: 20 },
  tileText: { fontSize: 13, lineHeight: 18 },
  tileMeta: { fontSize: 12 },
});
