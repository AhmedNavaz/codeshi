// Live preview of the workspace's dev server in an interactive web view, with hot reload and real touch.
// Supports two modes:
// - 'lan' (default): Same Wi-Fi via src/lan-preview.mjs, straight over local network without Face ID.
// - 'tunnel': Anywhere via a free temporary Cloudflare Quick Tunnel (src/tunnel-preview.mjs, auto-installed on first use).
import { WebView, type DomWebViewRef } from '@expo/dom-webview';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button, Empty, Icon } from '@/components/ui';
import { api } from '@/relay/connection';
import { useRelay } from '@/state/codeshi';
import { useColors } from '@/theme';

type Link = { address: string; url: string; ping?: string };
type Phase = 'starting' | 'finding' | 'open' | 'unreachable' | 'failed';

// The first of the computer's addresses that answers, tried together, each for a few seconds.
export async function findReachableLink(links: { address: string; url: string; ping: string }[]): Promise<Link | null> {
  if (!links.length) return null;
  const attempts = links.map(link => new Promise<Link>((resolve, reject) => {
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 3500);
    fetch(link.ping, { signal: controller.signal, cache: 'no-store' })
      .then(response => (response.status === 204 ? resolve(link) : reject(Error(String(response.status)))))
      .catch(reject)
      .finally(() => clearTimeout(timer));
  }));
  try { return await Promise.any(attempts); } catch { return null; }
}

// Tells the app the page's title and path as you move around it.
const REPORT = `(() => { let last = ''; const send = () => { const value = JSON.stringify({ title: document.title, path: location.pathname + location.search }); if (value !== last && window.ReactNativeWebView) { last = value; window.ReactNativeWebView.postMessage(value); } }; send(); addEventListener('load', send); addEventListener('popstate', send); setInterval(send, 1000); })(); true;`;

export default function Live() {
  const { id, target, name, mode } = useLocalSearchParams<{ id: string; target: string; name?: string; mode?: 'lan' | 'tunnel' }>();
  const isTunnel = mode === 'tunnel';
  const router = useRouter();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const relay = useRelay();
  const [phase, setPhase] = useState<Phase>('starting');
  const [link, setLink] = useState<Link | null>(null);
  const [message, setMessage] = useState('');
  const [statusText, setStatusText] = useState('');
  const [page, setPage] = useState({ title: '', path: '' });
  const [key, setKey] = useState(0);
  const web = useRef<DomWebViewRef>(null);
  const lanShare = useRef<string | null>(null);
  const openedInSafari = useRef(false);
  const runToken = useRef(0);
  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearPoll = useCallback(() => {
    if (pollTimer.current) { clearTimeout(pollTimer.current); pollTimer.current = null; }
  }, []);

  const stopLan = useCallback(() => {
    // Keep the LAN share alive if the user handed it off to Safari so the Safari tab keeps working.
    if (openedInSafari.current) return;
    const current = lanShare.current; lanShare.current = null;
    if (current) api('/api/preview/lan/stop', { project: id, priority: 'background', body: { id: current } }).catch(() => {});
  }, [id]);

  const start = useCallback(async () => {
    clearPoll();
    const token = ++runToken.current;
    setPhase('starting'); setMessage(''); setStatusText(''); setLink(null);
    try {
      if (isTunnel) {
        const pollTunnel = async (): Promise<void> => {
          const value = await api('/api/preview/tunnel/start', { project: id, priority: 'screen', body: { url: target } });
          if (runToken.current !== token) return;
          if (value?.pending) {
            setStatusText(String(value.message || 'Setting up Live Tunnel for the first time…'));
            await new Promise<void>(resolve => {
              pollTimer.current = setTimeout(() => { pollTimer.current = null; resolve(); }, 1800);
            });
            if (runToken.current !== token) return;
            return pollTunnel();
          }
          const host = (() => { try { return new URL(value.url).host; } catch { return value.publicUrl || value.url; } })();
          setLink({ address: host, url: value.url });
          setPhase('open');
        };
        await pollTunnel();
      } else {
        const value = await api('/api/preview/lan/start', { project: id, priority: 'screen', body: { url: target } });
        if (runToken.current !== token) return;
        lanShare.current = value.id;
        setPhase('finding');
        const found = await findReachableLink(value.links || []);
        if (runToken.current !== token) return;
        if (found) { setLink(found); setPhase('open'); } else setPhase('unreachable');
      }
    } catch (failure: any) {
      if (runToken.current !== token) return;
      setMessage(failure?.message || 'Try again.');
      setPhase('failed');
    }
  }, [id, target, isTunnel, clearPoll]);

  useEffect(() => {
    start();
    return () => { runToken.current++; clearPoll(); stopLan(); };
  }, [start, clearPoll, stopLan]);

  const useTunnel = () => router.replace({ pathname: '/workspace/[id]/live' as any, params: { id, target, name: name || '', mode: 'tunnel' } });
  const usePictures = () => router.replace({ pathname: '/workspace/[id]/pictures' as any, params: { id, kind: 'page', target, name: name || '' } });
  const run = (script: string) => web.current?.injectJavaScript(`${script}; true;`);
  const openSafari = () => {
    if (!link) return;
    openedInSafari.current = true;
    Linking.openURL(link.url).catch(() => {});
  };

  return (
    <>
      <Stack.Screen options={{ title: page.title || name || (isTunnel ? 'Live Tunnel' : 'Live on Wi-Fi') }} />
      <View style={[styles.page, { backgroundColor: colors.bg }]}>
        {phase === 'open' && link ? (
          <WebView key={key} ref={web} source={{ uri: link.url }} style={styles.web} containerStyle={styles.web} injectedJavaScript={REPORT}
            onMessage={event => { try { const value = JSON.parse(event.nativeEvent.data); setPage({ title: String(value.title || '').slice(0, 80), path: String(value.path || '') }); } catch { /* Ignored. */ } }}
            onContentProcessDidTerminate={() => setKey(value => value + 1)} webviewDebuggingEnabled={__DEV__} contentInsetAdjustmentBehavior="never" automaticallyAdjustContentInsets={false} />
        ) : phase === 'starting' || phase === 'finding' ? (
          <View style={styles.center}>
            <ActivityIndicator color={colors.muted} />
            <Text style={[styles.status, { color: colors.muted }]}>
              {isTunnel
                ? (statusText || 'Opening a free Live Tunnel…')
                : phase === 'starting' ? 'Preparing live preview on your Wi-Fi…' : 'Connecting to your computer on this network…'}
            </Text>
          </View>
        ) : phase === 'unreachable' ? (
          <Empty icon="wifi.exclamationmark" title="Not on the same Wi-Fi?"
            text={'This phone couldn’t reach your computer over local Wi-Fi. If you’re away from home or on a different network, open a free Live Tunnel instead.\n\nIf you are on the same Wi-Fi, allow Local Network for Codeshi in iOS Settings.'}>
            <View style={styles.row}>
              <Button title="Try again" compact onPress={start} />
              <Button title="Live Tunnel" kind="primary" icon="network" compact onPress={useTunnel} disabled={!relay.online} />
            </View>
            <Button title="Use pictures instead" kind="plain" compact onPress={usePictures} disabled={!relay.online} />
          </Empty>
        ) : (
          <Empty icon="exclamationmark.triangle" title={isTunnel ? 'Tunnel couldn’t start' : 'Not shared'} text={message}>
            <View style={styles.row}>
              <Button title="Try again" compact onPress={start} />
              <Button title="Use pictures" kind="primary" compact onPress={usePictures} />
            </View>
          </Empty>
        )}
        {phase === 'open' ? (
          <View style={[styles.bar, { paddingBottom: Math.max(insets.bottom, 10), borderTopColor: colors.border, backgroundColor: colors.bg }]}>
            <Tool icon="chevron.left" label="Back" onPress={() => run('history.back()')} />
            <Tool icon="chevron.right" label="Forward" onPress={() => run('history.forward()')} />
            <Tool icon="arrow.clockwise" label="Reload" onPress={() => web.current?.reload()} />
            <Text style={[styles.path, { color: colors.muted }]} numberOfLines={1}>{link?.address}{page.path && page.path !== '/' ? page.path : ''}</Text>
            <Tool icon="safari" label="Open in Safari" onPress={openSafari} />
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
