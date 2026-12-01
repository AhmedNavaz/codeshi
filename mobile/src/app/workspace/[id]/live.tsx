// Live on this Wi-Fi: the workspace's dev server itself, in a web view, with hot reload and real touch, as it looks in
// iPhone Safari. The computer opens a share in front of the dev server for this phone only (src/lan-preview.mjs), which
// asks for Face ID since it opens a port on the network; the page comes straight over the Wi-Fi, never through the relay.
// Leaving this screen closes the share.
import { WebView, type DomWebViewRef } from '@expo/dom-webview';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button, Empty, Icon } from '@/components/ui';
import { api } from '@/relay/connection';
import { useRelay } from '@/state/codeshi';
import { useColors } from '@/theme';

type Link = { address: string; url: string; ping: string };
type Phase = 'starting' | 'finding' | 'open' | 'unreachable' | 'failed';

// The first of the computer's addresses that answers, tried together, each for a few seconds.
async function reachable(links: Link[]): Promise<Link | null> {
  const attempts = links.map(link => new Promise<Link>((resolve, reject) => {
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 3500);
    fetch(link.ping, { signal: controller.signal, cache: 'no-store' }).then(response => (response.status === 204 ? resolve(link) : reject(Error(String(response.status))))).catch(reject).finally(() => clearTimeout(timer));
  }));
  try { return await Promise.any(attempts); } catch { return null; }
}
// Tells the app the page's title and path as you move around it.
const REPORT = `(() => { let last = ''; const send = () => { const value = JSON.stringify({ title: document.title, path: location.pathname + location.search }); if (value !== last && window.ReactNativeWebView) { last = value; window.ReactNativeWebView.postMessage(value); } }; send(); addEventListener('load', send); addEventListener('popstate', send); setInterval(send, 1000); })(); true;`;

export default function Live() {
  const { id, target, name } = useLocalSearchParams<{ id: string; target: string; name?: string }>();
  const router = useRouter();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const relay = useRelay();
  const [phase, setPhase] = useState<Phase>('starting');
  const [link, setLink] = useState<Link | null>(null);
  const [message, setMessage] = useState('');
  const [page, setPage] = useState({ title: '', path: '' });
  const [key, setKey] = useState(0);
  const web = useRef<DomWebViewRef>(null), share = useRef<string | null>(null);

  const stop = useCallback(() => {
    const current = share.current; share.current = null;
    if (current) api('/api/preview/lan/stop', { project: id, body: { id: current } }).catch(() => {});
  }, [id]);
  const start = useCallback(async () => {
    setPhase('starting'); setMessage(''); setLink(null);
    try {
      const value = await api('/api/preview/lan/start', { project: id, body: { url: target }, confirm: `Share ${name || 'your dev server'} with this phone on your Wi-Fi` });
      share.current = value.id; setPhase('finding');
      const found = await reachable(value.links || []);
      if (found) { setLink(found); setPhase('open'); } else setPhase('unreachable');
    } catch (failure: any) { setMessage(failure?.message || 'Try again.'); setPhase('failed'); }
  }, [id, target, name]);
  useEffect(() => { start(); return stop; }, [start, stop]);

  const usePictures = () => router.replace({ pathname: '/workspace/[id]/pictures' as any, params: { id, kind: 'page', target, name: name || '' } });
  const run = (script: string) => web.current?.injectJavaScript(`${script}; true;`);
  return (
    <>
      <Stack.Screen options={{ title: page.title || name || 'Live on this Wi-Fi' }} />
      <View style={[styles.page, { backgroundColor: colors.bg }]}>
        {phase === 'open' && link ? (
          <WebView key={key} ref={web} source={{ uri: link.url }} style={styles.web} containerStyle={styles.web} injectedJavaScript={REPORT}
            onMessage={event => { try { const value = JSON.parse(event.nativeEvent.data); setPage({ title: String(value.title || '').slice(0, 80), path: String(value.path || '') }); } catch { /* Ignored. */ } }}
            onContentProcessDidTerminate={() => setKey(value => value + 1)} webviewDebuggingEnabled={__DEV__} contentInsetAdjustmentBehavior="never" automaticallyAdjustContentInsets={false} />
        ) : phase === 'starting' || phase === 'finding' ? (
          <View style={styles.center}>
            <ActivityIndicator color={colors.muted} />
            <Text style={[styles.status, { color: colors.muted }]}>{phase === 'starting' ? 'Sharing the dev server on your Wi-Fi…' : 'Finding your computer on this network…'}</Text>
          </View>
        ) : phase === 'unreachable' ? (
          <Empty icon="wifi.exclamationmark" title="This phone can’t reach your computer"
            text={'Check that both are on the same Wi-Fi. Guest and office networks often keep devices apart. If the Mac asked whether Codeshi may accept incoming connections, allow it. If you turned off Local Network for Codeshi on this phone, turn it on in Settings › Codeshi.\n\nPictures work from anywhere.'}>
            <View style={styles.row}><Button title="Try again" compact onPress={start} /><Button title="Use pictures" kind="primary" compact onPress={usePictures} disabled={!relay.online} /></View>
          </Empty>
        ) : (
          <Empty icon="exclamationmark.triangle" title="Not shared" text={message}>
            <View style={styles.row}><Button title="Try again" compact onPress={start} /><Button title="Use pictures" kind="primary" compact onPress={usePictures} /></View>
          </Empty>
        )}
        {phase === 'open' ? (
          <View style={[styles.bar, { paddingBottom: Math.max(insets.bottom, 10), borderTopColor: colors.border, backgroundColor: colors.bg }]}>
            <Tool icon="chevron.left" label="Back" onPress={() => run('history.back()')} />
            <Tool icon="chevron.right" label="Forward" onPress={() => run('history.forward()')} />
            <Tool icon="arrow.clockwise" label="Reload" onPress={() => web.current?.reload()} />
            <Text style={[styles.path, { color: colors.muted }]} numberOfLines={1}>{link?.address}{page.path && page.path !== '/' ? page.path : ''}</Text>
            <Tool icon="safari" label="Open in Safari" onPress={() => link && Linking.openURL(link.url)} />
            <Tool icon="photo.on.rectangle" label="Pictures instead" onPress={usePictures} />
          </View>
        ) : null}
      </View>
    </>
  );
}

function Tool({ icon, label, onPress }: { icon: any; label: string; onPress(): void }) {
  const colors = useColors();
  return <Pressable accessibilityRole="button" accessibilityLabel={label} hitSlop={8} onPress={onPress} style={styles.tool}><Icon name={icon} size={19} color={colors.accent} /></Pressable>;
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  web: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 32 },
  status: { fontSize: 15, textAlign: 'center' },
  row: { flexDirection: 'row', gap: 10, marginTop: 6 },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingTop: 8, borderTopWidth: StyleSheet.hairlineWidth },
  tool: { width: 40, height: 36, alignItems: 'center', justifyContent: 'center' },
  path: { flex: 1, fontSize: 12, textAlign: 'center' },
});
