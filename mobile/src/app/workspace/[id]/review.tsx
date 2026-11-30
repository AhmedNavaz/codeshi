// Review and merge (#88): every file the task changed, against the folder as it is now, with its lines. The tests can run on
// the combined result in a temporary copy. Merging, keeping as a branch and discarding are confirmed with Face ID.
// A conflict stops the whole merge and overwrites nothing.
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';

import { Diff } from '@/components/diff';
import { Page } from '@/components/screen';
import { Button, Card, Group, Icon, Label, Row } from '@/components/ui';
import { api } from '@/relay/connection';
import { agentName } from '@/relay/types';
import { act, useLoad } from '@/state/load';
import { mono, useColors } from '@/theme';

type File = { path: string; change: 'add' | 'delete' | 'update'; added?: number; removed?: number; status: string; reason?: string; kind?: string; diff?: string; resolved?: boolean };
type Review = {
  files: File[]; digest: string; conflicts: number; check: { status: string; output?: string; command?: string; exitCode?: number } | null; canCheck: boolean;
  testCommand: string | null; testing: boolean; folder: string; resolve: { can: boolean; why?: string; provider?: string; unresolved?: number; combined?: number };
  task: { id: string; title: string; provider?: string; status: string };
};

export default function ReviewScreen() {
  const { id, task } = useLocalSearchParams<{ id: string; task: string }>();
  const router = useRouter();
  const colors = useColors();
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState('');
  // Reviewing works out the merge again each time, so it isn't reloaded on every update, only when asked.
  const { data, error, loading, refresh } = useLoad<Review>(() => api(`/api/tasks/${task}/review`, { project: id, body: {} }), `review:${id}:${task}`, { live: false });
  const r = data;
  const run = async (label: string, work: () => Promise<unknown>, done?: (value: any) => void) => {
    setBusy(label);
    const value = await act(work, undefined, 'Not done');
    setBusy('');
    if (value) done?.(value); else refresh();
  };
  const merge = () => {
    if (!r) return;
    const failed = r.check && r.check.status !== 'passed';
    const go = () => run('merge', () => api(`/api/tasks/${task}/merge`, { project: id, body: { digest: r.digest, acceptFailedCheck: Boolean(failed) }, confirm: `Merge “${r.task.title}” into ${r.folder}` }),
      value => { Alert.alert('Merged', value.merged ? `${value.merged} file${value.merged === 1 ? '' : 's'} merged into ${r.folder}.` : 'Nothing was left to merge.'); router.back(); });
    if (failed) Alert.alert('The tests failed', 'They failed on the combined result. Merge anyway?', [{ text: 'Cancel', style: 'cancel' }, { text: 'Merge anyway', style: 'destructive', onPress: go }]);
    else go();
  };
  const keep = () => r && run('keep', () => api(`/api/tasks/${task}/keep`, { project: id, body: {}, confirm: `Keep “${r.task.title}” as a branch` }),
    value => { Alert.alert('Kept as a branch', `${value.branch}. Nothing was merged into ${r.folder}.`); router.back(); });
  const discard = () => r && Alert.alert('Discard these changes?', `“${r.task.title}”’s changes are deleted with its copy. This can’t be undone.`, [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Discard', style: 'destructive', onPress: () => run('discard', () => api(`/api/tasks/${task}/discard`, { project: id, body: {}, confirm: `Discard “${r.task.title}”’s changes` }), () => router.back()) },
  ]);
  const resolve = () => r && run('resolve', () => api(`/api/tasks/${task}/resolve`, { project: id, body: { digest: r.digest } }), value => {
    if (value.started) { Alert.alert('Resolving', `${agentName(r.resolve.provider)} is combining ${value.files} file${value.files === 1 ? '' : 's'} in the task’s copy. Review it again when it’s done.`); router.replace({ pathname: '/workspace/[id]', params: { id, task } }); }
    else refresh();
  });
  const check = () => r && run('check', () => api(`/api/tasks/${task}/check`, { project: id, body: { digest: r.digest } }), () => refresh());

  const symbol = (file: File) => file.status === 'conflict' ? 'exclamationmark.triangle.fill' : file.change === 'add' ? 'plus.circle' : file.change === 'delete' ? 'minus.circle' : 'pencil.circle';
  const tint = (file: File) => file.status === 'conflict' ? colors.danger : file.change === 'add' ? colors.success : file.change === 'delete' ? colors.danger : colors.muted;
  return (
    <>
      <Stack.Screen options={{ title: r?.task.title || 'Review and merge' }} />
      <Page loading={loading && !r} error={!r ? error : ''} refresh={refresh}>
        {r ? (
          <>
            <View style={styles.summary}>
              <Text style={[styles.summaryText, { color: colors.text }]}>
                {r.files.length ? `${r.files.length} file${r.files.length === 1 ? '' : 's'} into ${r.folder}` : `Nothing to merge into ${r.folder}`}
                {r.conflicts ? ` · ${r.conflicts} conflict${r.conflicts === 1 ? '' : 's'}` : ''}
              </Text>
            </View>
            {r.conflicts ? (
              <Card tone="danger" style={styles.card}>
                <Text style={[styles.text, { color: colors.text }]}>Some files changed in the folder too, in the same places. Nothing is merged while they conflict, so both versions are safe.</Text>
                {r.resolve.can ? <Button title={`Resolve with ${agentName(r.resolve.provider)}`} kind="primary" busy={busy === 'resolve'} onPress={resolve} /> : r.resolve.why ? <Text style={[styles.small, { color: colors.muted }]}>{r.resolve.why}</Text> : null}
              </Card>
            ) : null}
            <Group title="Files">
              {r.files.map((file, index) => (
                <View key={file.path}>
                  <Row title={file.path} mono lines={3} last={index === r.files.length - 1 && open !== file.path}
                    detail={file.status === 'conflict' ? file.reason || 'Conflicts' : [file.change === 'add' ? 'Added' : file.change === 'delete' ? 'Deleted' : 'Changed', file.added || file.removed ? `+${file.added || 0} −${file.removed || 0}` : '', file.resolved ? 'Combined by an agent' : ''].filter(Boolean).join(' · ')}
                    leading={<Icon name={symbol(file) as any} size={17} color={tint(file)} />} chevron={false}
                    side={file.diff ? <Icon name={open === file.path ? 'chevron.up' : 'chevron.down'} size={13} color={colors.borderStrong} /> : undefined}
                    onPress={file.diff ? () => setOpen(current => (current === file.path ? null : file.path)) : undefined} />
                  {open === file.path && file.diff ? <View style={[styles.diff, { borderBottomColor: colors.border }]}><Diff diff={file.diff} /></View> : null}
                </View>
              ))}
            </Group>
            {r.canCheck || r.check ? (
              <Group title="Tests on the combined result" footer={r.testCommand ? `Runs ${r.testCommand} in a temporary copy, never in your folder.` : undefined}>
                <Row title={r.testing ? 'Running…' : !r.check ? 'Not run yet' : r.check.status === 'passed' ? 'Passed' : r.check.status === 'failed' ? 'Failed' : r.check.status}
                  leading={<Icon name={r.check?.status === 'passed' ? 'checkmark.circle.fill' : r.check ? 'xmark.circle.fill' : 'circle.dashed'} size={17} color={r.check?.status === 'passed' ? colors.success : r.check ? colors.danger : colors.muted} />}
                  side={r.canCheck && !r.testing && !r.conflicts ? <Button title={r.check ? 'Run again' : 'Run tests'} compact busy={busy === 'check'} onPress={check} /> : undefined} last={!r.check?.output} />
                {r.check?.output && r.check.status !== 'passed' ? <Text selectable style={[styles.output, { color: colors.text, backgroundColor: colors.panel }]}>{String(r.check.output).slice(-3000)}</Text> : null}
              </Group>
            ) : null}
            <View style={styles.actions}>
              <Button title={`Merge into ${r.folder}`} kind="primary" icon="faceid" busy={busy === 'merge'} disabled={Boolean(r.conflicts) || !r.files.length || Boolean(busy)} onPress={merge} />
              <Button title="Keep as a branch" icon="faceid" busy={busy === 'keep'} disabled={Boolean(busy)} onPress={keep} />
              <Button title="Discard changes" kind="danger" busy={busy === 'discard'} disabled={Boolean(busy)} onPress={discard} />
              <Label style={styles.note}>Merging, keeping and discarding ask for Face ID.</Label>
            </View>
            <Pressable onPress={() => router.push({ pathname: '/workspace/[id]', params: { id, task } })} accessibilityRole="link" style={styles.link}>
              <Text style={[styles.linkText, { color: colors.accent }]}>Open the task’s chat</Text>
            </Pressable>
          </>
        ) : null}
      </Page>
    </>
  );
}

const styles = StyleSheet.create({
  summary: { marginHorizontal: 32, marginBottom: 12 },
  summaryText: { fontSize: 15 },
  card: { marginHorizontal: 16, marginBottom: 22 },
  text: { fontSize: 15, lineHeight: 21 },
  small: { fontSize: 13, lineHeight: 18 },
  diff: { borderBottomWidth: StyleSheet.hairlineWidth },
  output: { fontFamily: mono, fontSize: 12, lineHeight: 17, padding: 12 },
  actions: { marginHorizontal: 16, gap: 10 },
  note: { textAlign: 'center', marginTop: 4, textTransform: 'none', letterSpacing: 0, fontWeight: '400' },
  link: { alignSelf: 'center', marginTop: 22, padding: 8 },
  linkText: { fontSize: 16 },
});
