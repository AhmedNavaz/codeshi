// A Run command's output, read only, following along while it runs. Restart and Stop are here too.
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { type ComponentRef, useEffect, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Page } from '@/components/screen';
import { Button } from '@/components/ui';
import { api } from '@/relay/connection';
import { act, useLoad } from '@/state/load';
import { openApp } from './preview';
import { mono, useColors } from '@/theme';

export default function Output() {
  const { id, command, name } = useLocalSearchParams<{ id: string; command: string; name?: string }>();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const [busy, setBusy] = useState('');
  const { data, error, loading, refresh } = useLoad(() => api(`/api/commands?${new URLSearchParams({ output: command })}`, { project: id }), `output:${id}:${command}`);
  const session = data?.sessions?.[command];
  const running = session && ['starting', 'running'].includes(session.status);
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  // Output grows while it runs, so it's asked for every two seconds as well as on updates.
  useEffect(() => { if (!running) return; const timer = setInterval(refresh, 2000); return () => clearInterval(timer); }, [running, refresh]);
  const action = async (kind: 'start' | 'stop' | 'restart') => { setBusy(kind); await act(() => api(`/api/commands/${kind}`, { project: id, body: { id: command } }), refresh); setBusy(''); };
  const output = String(session?.output || '').slice(-60000);
  return (
    <>
      <Stack.Screen options={{ title: name || 'Output' }} />
      {loading && !data ? <Page loading /> : !data && error ? <Page error={error} refresh={refresh} /> : (
        <View style={[styles.page, { backgroundColor: colors.bg, paddingBottom: Math.max(insets.bottom, 16) + 12 }]}>
          <View style={styles.bar}>
            <Text style={[styles.status, { color: colors.muted }]}>{running ? 'Running' : session ? (session.exitCode === 0 ? 'Finished' : session.exitCode != null ? `Stopped · exit ${session.exitCode}` : 'Stopped') : 'Not run yet'}</Text>
            {running ? <Button title="Restart" compact busy={busy === 'restart'} onPress={() => action('restart')} /> : null}
            <Button title={running ? 'Stop' : 'Start'} kind={running ? 'danger' : 'primary'} compact icon={running ? 'stop.fill' : 'play.fill'} busy={busy === 'start' || busy === 'stop'} onPress={() => action(running ? 'stop' : 'start')} />
          </View>
          <ScrollView ref={scroll} style={[styles.box, { backgroundColor: colors.panel, borderColor: colors.border }]} onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: false })}>
            <Text selectable style={[styles.output, { color: colors.textStrong }]}>{output || (session ? 'No output yet.' : 'Start it to see its output here.')}</Text>
          </ScrollView>
          {session?.urls?.length ? <Text selectable style={[styles.urls, { color: colors.muted }]}>Serving at {session.urls.join(', ')} on the computer</Text> : null}
          {running && (session?.urls?.length || session?.apps?.length) ? (
            <View style={styles.bar}>
              {session.urls?.length ? <Button title="Preview" kind="primary" compact icon="eye" onPress={() => router.push({ pathname: '/workspace/[id]/preview' as any, params: { id } })} /> : null}
              {(session.apps || []).slice(0, 2).map((url: string) => <Button key={url} title={url.startsWith('exp://') ? 'Open in Expo Go' : 'Open on this phone'} compact icon="iphone.and.arrow.forward" onPress={() => openApp(url, url.startsWith('exp://'))} />)}
            </View>
          ) : null}
        </View>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, padding: 16, gap: 12 },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  status: { flex: 1, fontSize: 14 },
  box: { flex: 1, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth },
  output: { fontFamily: mono, fontSize: 12, lineHeight: 17, padding: 12 },
  urls: { fontSize: 13, fontFamily: mono },
});
