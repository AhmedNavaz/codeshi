// One file's changes in a folder, or in a task's copy.
import { Stack, useLocalSearchParams } from 'expo-router';
import { StyleSheet, Text, View } from 'react-native';

import { Diff } from '@/components/diff';
import { Page } from '@/components/screen';
import { api } from '@/relay/connection';
import { useLoad } from '@/state/load';
import { mono, useColors } from '@/theme';

export default function DiffScreen() {
  const { id, folderId, path, task } = useLocalSearchParams<{ id: string; folderId: string; path: string; task?: string }>();
  const colors = useColors();
  const query = new URLSearchParams({ folderId, path, ...(task ? { taskId: task } : {}) });
  const { data, error, loading, refresh } = useLoad(() => api(`/api/git/diff?${query}`, { project: id }), `diff:${id}:${task || ''}:${folderId}:${path}`);
  const name = String(path || '').split('/').pop() || 'File';
  return (
    <>
      <Stack.Screen options={{ title: name }} />
      <Page loading={loading && !data} error={!data ? error : ''} refresh={refresh}>
        {data ? (
          <View>
            <Text selectable style={[styles.path, { color: colors.muted }]}>{path}</Text>
            {data.status === 'untracked' || data.code === '??' ? <Text style={[styles.note, { color: colors.muted }]}>A new file Git isn’t tracking yet.</Text> : null}
            <Diff diff={data.diff || ''} truncated={data.truncated} />
          </View>
        ) : null}
      </Page>
    </>
  );
}

const styles = StyleSheet.create({
  path: { fontFamily: mono, fontSize: 12, marginHorizontal: 16, marginBottom: 6 },
  note: { fontSize: 14, marginHorizontal: 16, marginBottom: 6 },
});
