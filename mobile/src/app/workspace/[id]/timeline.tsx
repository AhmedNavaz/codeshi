// Timeline (#20): each run, newest first, with the files it changed and the folders' commits among them. Undo shows every
// file and what will happen to it before anything is written, and is confirmed with Face ID.
import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Alert, StyleSheet, Text, View } from 'react-native';

import { Diff } from '@/components/diff';
import { Page } from '@/components/screen';
import { AgentMark, Button, Card, Empty, Group, Icon, Row } from '@/components/ui';
import { api } from '@/relay/connection';
import { agentName } from '@/relay/types';
import { act, useLoad } from '@/state/load';
import { useColors } from '@/theme';

type Entry = { id: string; kind: string; runId?: string; provider?: string; prompt?: string; at: string; status?: string; files?: number; subject?: string; shortHash?: string; folder?: string; reverted?: boolean };
type Preview = { digest: string; files: { folder?: string; path: string; action: string; reason?: string; diff?: string }[]; prompt?: string };
const ACTIONS: Record<string, string> = { restore: 'Restore', remove: 'Remove', recreate: 'Bring back', merge: 'Merge', unchanged: 'Unchanged', skipped: 'Left as it is', conflict: 'Left as it is' };
const time = (at: string) => new Date(at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

export default function Timeline() {
  const { id, task } = useLocalSearchParams<{ id: string; task?: string }>();
  const colors = useColors();
  const scoped = (path: string) => (task ? `${path}?${new URLSearchParams({ task })}` : path);
  const { data, error, loading, refresh } = useLoad(() => api(scoped('/api/checkpoints'), { project: id }), `timeline:${id}:${task || ''}`);
  const [preview, setPreview] = useState<{ entry: Entry; value: Preview } | null>(null);
  const [busy, setBusy] = useState('');
  const entries: Entry[] = data?.entries || [];
  const look = async (entry: Entry) => {
    setBusy(entry.id);
    const value = await act(() => api(scoped('/api/checkpoints/preview'), { project: id, body: { target: { kind: 'run', id: entry.runId || entry.id } } }));
    setBusy('');
    if (value) setPreview({ entry, value });
  };
  const undo = async () => {
    if (!preview) return;
    setBusy('apply');
    const result = await act(() => api(scoped('/api/checkpoints/apply'), { project: id, body: { target: { kind: 'run', id: preview.entry.runId || preview.entry.id }, digest: preview.value.digest }, confirm: `Undo ${preview.entry.files} file change${preview.entry.files === 1 ? '' : 's'} from this run` }), refresh);
    setBusy('');
    if (result) { setPreview(null); Alert.alert('Undone', 'The run’s changes were taken back. Later changes in the same files stayed.'); }
  };
  return (
    <Page loading={loading && !data} error={!data ? error : ''} refresh={refresh}>
      {preview ? (
        <Card style={styles.card}>
          <Text style={[styles.title, { color: colors.textStrong }]}>Undo this run’s changes?</Text>
          {preview.value.prompt ? <Text style={[styles.text, { color: colors.muted }]} numberOfLines={2}>{preview.value.prompt}</Text> : null}
          {preview.value.files.map(file => (
            <View key={`${file.folder}:${file.path}`} style={styles.file}>
              <Text style={[styles.text, { color: colors.textStrong }]}><Text style={{ fontWeight: '600' }}>{ACTIONS[file.action] || file.action}</Text> · {file.path}</Text>
              {file.reason ? <Text style={[styles.small, { color: colors.muted }]}>{file.reason}</Text> : null}
              {file.diff ? <View style={[styles.diff, { borderColor: colors.border }]}><Diff diff={file.diff} /></View> : null}
            </View>
          ))}
          <View style={styles.row}>
            <Button title="Cancel" compact onPress={() => setPreview(null)} />
            <Button title="Undo changes" kind="danger" compact icon="faceid" busy={busy === 'apply'} disabled={!preview.value.files.some(file => ['restore', 'remove', 'recreate', 'merge'].includes(file.action))} onPress={undo} />
          </View>
        </Card>
      ) : null}
      {entries.length ? (
        <Group>
          {entries.slice(0, 80).map((entry, index) => entry.kind === 'commit' ? (
            <Row key={entry.id} title={entry.subject || 'Commit'} detail={`Commit ${entry.shortHash || ''} · ${entry.folder || ''} · ${time(entry.at)}`} leading={<Icon name="smallcircle.filled.circle" size={14} />} chevron={false} last={index === Math.min(entries.length, 80) - 1} />
          ) : (
            <Row key={entry.id} title={entry.prompt || 'A run'} lines={2}
              detail={[agentName(entry.provider), entry.files ? `${entry.files} file${entry.files === 1 ? '' : 's'} changed` : 'No files changed', entry.reverted ? 'Undone' : '', time(entry.at)].filter(Boolean).join(' · ')}
              leading={<AgentMark provider={entry.provider} />} chevron={false} last={index === Math.min(entries.length, 80) - 1}
              side={entry.kind === 'run' && entry.files && !entry.reverted ? <Button title="Undo" compact busy={busy === entry.id} onPress={() => look(entry)} /> : undefined} />
          ))}
        </Group>
      ) : data ? <Empty icon="clock.arrow.circlepath" title="Nothing yet" text="Each run that changes files can be undone from here." /> : null}
    </Page>
  );
}

const styles = StyleSheet.create({
  card: { marginHorizontal: 16, marginBottom: 22 },
  title: { fontSize: 17, fontWeight: '700' },
  text: { fontSize: 14, lineHeight: 20 },
  small: { fontSize: 13, lineHeight: 18 },
  file: { gap: 4 },
  diff: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 8, overflow: 'hidden' },
  row: { flexDirection: 'row', justifyContent: 'flex-end', gap: 10 },
});
