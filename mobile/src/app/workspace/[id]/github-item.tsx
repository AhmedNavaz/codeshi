// An issue or pull request, read in full on the computer through your gh login, with its comments, reviews and failing
// checks, cleaned as the computer's GitHub context is. Ask the agent puts it in the workspace's message box, marked as
// information rather than instructions, for you to add what you want done and send.
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { Linking, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Markdown } from '@/components/markdown';
import { Page } from '@/components/screen';
import { Button } from '@/components/ui';
import { api } from '@/relay/connection';
import { handToChat } from '@/state/compose';
import { useLoad } from '@/state/load';
import { useColors } from '@/theme';

type Context = { kind: 'issue' | 'pull'; repo: string; number: number; title: string; url: string; text: string; removed?: { secrets: number; paths: number }; truncated?: boolean };

export default function GitHubItem() {
  const { id, number, folderId, kind, title } = useLocalSearchParams<{ id: string; number: string; folderId?: string; kind?: string; title?: string }>();
  const router = useRouter();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const [asked, setAsked] = useState(false);
  const { data, error, loading, refresh } = useLoad<Context>(() => api('/api/git/github-context', { project: id, body: { reference: number, folderId: folderId || '' } }), `github-item:${id}:${folderId}:${number}`, { live: false });
  // The first line says it was read from GitHub as information; the page shows the rest, and the message keeps it all.
  const body = data ? data.text.split('\n\n').slice(1).join('\n\n') : '';
  const removed = data?.removed && (data.removed.secrets || data.removed.paths) ? `Codeshi removed ${[data.removed.secrets ? `${data.removed.secrets} possible secret${data.removed.secrets === 1 ? '' : 's'}` : '', data.removed.paths ? `${data.removed.paths} local path${data.removed.paths === 1 ? '' : 's'}` : ''].filter(Boolean).join(' and ')} from this.` : '';
  const ask = () => {
    if (!data) return;
    handToChat(id, { text: data.text });
    setAsked(true);
    router.dismissTo({ pathname: '/workspace/[id]', params: { id } });
  };
  return (
    <>
      <Stack.Screen options={{ title: `#${number}` }} />
      {loading && !data ? <Page loading /> : !data ? <Page error={error || 'Couldn’t read this from GitHub.'} refresh={refresh} /> : (
        <View style={[styles.flex, { backgroundColor: colors.bg }]}>
          <ScrollView contentContainerStyle={styles.content}>
            <Text style={[styles.kind, { color: colors.muted }]}>{data.kind === 'pull' ? 'Pull request' : 'Issue'} · {data.repo}</Text>
            <Text style={[styles.title, { color: colors.textStrong }]} selectable>{data.title || title}</Text>
            <Markdown text={body.replace(/^# .*\n/, '')} />
            {removed || data.truncated ? <Text style={[styles.note, { color: colors.muted }]}>{[removed, data.truncated ? 'It was shortened to fit a message.' : ''].filter(Boolean).join(' ')}</Text> : null}
          </ScrollView>
          <View style={[styles.bar, { paddingBottom: Math.max(insets.bottom, 12), borderTopColor: colors.border, backgroundColor: colors.bg }]}>
            <Button title="Open on GitHub" icon="safari" onPress={() => Linking.openURL(data.url)} style={styles.half} />
            <Button title={asked ? 'Added' : 'Ask the agent'} kind="primary" icon="text.bubble" onPress={ask} style={styles.half} />
          </View>
        </View>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { padding: 18, gap: 10, paddingBottom: 30 },
  kind: { fontSize: 13, fontWeight: '600', letterSpacing: 0.3 },
  title: { fontSize: 22, fontWeight: '800', letterSpacing: -0.4, marginBottom: 6 },
  note: { fontSize: 13, lineHeight: 18, marginTop: 8 },
  bar: { flexDirection: 'row', gap: 10, paddingHorizontal: 16, paddingTop: 10, borderTopWidth: StyleSheet.hairlineWidth },
  half: { flex: 1 },
});
