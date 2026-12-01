// Preview: the workspace's running app, right on your phone.
// Primary: Live on Wi-Fi (instant in-app or Safari, no Face ID), plus free Cloudflare Quick Tunnels when away from home.
// Also supports Point-and-tell Pictures, Live video, Expo app links, and iOS/Android simulators.
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { Alert, Linking, StyleSheet, Text, View } from 'react-native';

import { findReachableLink } from '@/app/workspace/[id]/live';
import { Page } from '@/components/screen';
import { Button, Card, Empty, Group, IconTile, Pill, Row } from '@/components/ui';
import { api } from '@/relay/connection';
import { useLoad } from '@/state/load';
import { mono, useColors } from '@/theme';

export type TunnelInfo = { id: string; target: string; url: string };
export type PreviewState = {
  web: { url: string; name: string; commandId: string }[];
  apps: { url: string; name: string; expoGo: boolean }[];
  desktop: boolean;
  lanAddresses: number;
  cloudflared?: boolean;
  tunnels?: TunnelInfo[];
  budget: { today: number; dayLimit: number };
};
export type SimulatorList = { devices: { id: string; platform: 'ios' | 'android'; name: string; os: string; taps: boolean }[]; tools: { xcode: boolean; adb: boolean; idb: boolean } };

// Codeshi 1.1 and earlier on the computer don't know Preview or GitHub, and refuse them with this answer.
export function newerComputer(failure: any): never {
  if (failure?.status === 403 && /available only on the computer/.test(String(failure?.message || ''))) throw Object.assign(new Error('Update Codeshi on your computer to use this page from the phone.'), { status: 426 });
  throw failure;
}

export async function openApp(url: string, expoGo: boolean) {
  try { await Linking.openURL(url); }
  catch { Alert.alert(expoGo ? 'Install Expo Go' : 'Install your development build', expoGo ? 'This link opens in Expo Go, which isn’t on this phone.' : 'This link opens your app’s development build, which isn’t on this phone. Install it once from the computer (npx expo run:ios --device).'); }
}

function sameOrigin(a: string, b: string) {
  try { return new URL(a).origin === new URL(b).origin; } catch { return a === b; }
}

export default function Preview() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const colors = useColors();
  const state = useLoad<PreviewState>(() => api('/api/preview', { project: id, priority: 'screen' }).catch(newerComputer), `preview:${id}`);
  const sims = useLoad<SimulatorList>(() => api('/api/preview/simulators', { project: id, priority: 'background' }).catch(newerComputer), `simulators:${id}`, { live: false });
  const data = state.data;
  const [safariBusy, setSafariBusy] = useState<string | null>(null);
  const [tunnelBusy, setTunnelBusy] = useState<string | null>(null);

  const go = (pathname: string, params: Record<string, string>) => router.push({ pathname: pathname as any, params: { id, ...params } });
  const refresh = async () => { await Promise.all([state.refresh(), sims.refresh()]); };
  const host = (url: string) => { try { const parsed = new URL(url); return parsed.host + (parsed.pathname === '/' ? '' : parsed.pathname); } catch { return url; } };

  async function openInSafari(targetUrl: string, activeTunnel?: TunnelInfo) {
    setSafariBusy(targetUrl);
    try {
      if (data?.lanAddresses) {
        const share = await api('/api/preview/lan/start', { project: id, priority: 'urgent', body: { url: targetUrl } });
        const found = await findReachableLink(share.links || []);
        if (found) {
          await Linking.openURL(found.url);
          return;
        }
        api('/api/preview/lan/stop', { project: id, priority: 'background', body: { id: share.id } }).catch(() => {});
      }
      if (activeTunnel) {
        await Linking.openURL(activeTunnel.url);
        return;
      }
      Alert.alert(
        'Not on the same Wi-Fi',
        'Couldn’t reach your computer over local Wi-Fi. Tap Live Tunnel (Away) to open a temporary URL that works from anywhere.',
      );
    } catch (failure: any) {
      Alert.alert('Couldn’t open in Safari', failure?.message || 'Try again.');
    } finally {
      setSafariBusy(null);
    }
  }

  async function stopTunnel(tunnel: TunnelInfo) {
    setTunnelBusy(tunnel.id);
    try {
      await api('/api/preview/tunnel/stop', { project: id, priority: 'urgent', body: { id: tunnel.id } });
      await state.refresh();
    } catch (failure: any) {
      Alert.alert('Couldn’t stop tunnel', failure?.message || 'Try again.');
    } finally {
      setTunnelBusy(null);
    }
  }

  function openTunnel(target: { url: string; name: string }) {
    if (data && data.cloudflared === false) {
      Alert.alert(
        'Live Tunnel unavailable',
        'Live Tunnel isn’t supported automatically on this computer’s OS or architecture yet.',
      );
      return;
    }
    go('/workspace/[id]/live', { target: target.url, name: target.name, mode: 'tunnel' });
  }

  return (
    <>
      <Stack.Screen options={{ title: 'Preview' }} />
      <Page loading={state.loading && !data} error={!data ? state.error : ''} refresh={refresh}
        footer={data ? <Text style={[styles.footer, { color: colors.muted }]}>Live on Wi-Fi connects directly to your computer with hot reload. Live Tunnel opens a free temporary link automatically when you’re away. Pictures ({data.budget.today}/{data.budget.dayLimit} today) support Point &amp; tell.</Text> : null}>
        {data ? (
          <>
            {data.web.length ? data.web.map(target => {
              const activeTunnel = (data.tunnels || []).find(t => sameOrigin(t.target, target.url));
              return (
                <Card key={target.url} style={styles.card}>
                  <View style={styles.head}>
                    <IconTile name="globe" tint="accent" size={38} />
                    <View style={styles.headText}>
                      <Text style={[styles.name, { color: colors.textStrong }]} numberOfLines={1}>{target.name}</Text>
                      <Text style={[styles.url, { color: colors.muted }]} numberOfLines={1} selectable>{host(target.url)}</Text>
                    </View>
                    {activeTunnel ? <Pill text="Tunnel live" tint="success" icon="network" /> : null}
                  </View>

                  <View style={styles.actions}>
                    <Button
                      title="Live on Wi-Fi"
                      kind="primary"
                      icon="wifi"
                      compact
                      disabled={!data.lanAddresses}
                      onPress={() => go('/workspace/[id]/live', { target: target.url, name: target.name, mode: 'lan' })}
                      style={styles.action}
                    />
                    <Button
                      title="Safari"
                      kind="secondary"
                      icon="safari"
                      compact
                      busy={safariBusy === target.url}
                      disabled={!data.lanAddresses && !activeTunnel}
                      onPress={() => openInSafari(target.url, activeTunnel)}
                      style={styles.safariBtn}
                    />
                  </View>

                  {activeTunnel ? (
                    <View style={[styles.tunnelBox, { backgroundColor: colors.strong, borderColor: colors.border }]}>
                      <Text style={[styles.tunnelUrl, { color: colors.textStrong }]} numberOfLines={1} selectable>
                        {host(activeTunnel.url)}
                      </Text>
                      <View style={styles.tunnelActions}>
                        <Button title="Open" kind="secondary" icon="globe" compact onPress={() => go('/workspace/[id]/live', { target: target.url, name: target.name, mode: 'tunnel' })} style={styles.action} />
                        <Button title="Safari" kind="secondary" icon="safari" compact onPress={() => { Linking.openURL(activeTunnel.url).catch(() => {}); }} style={styles.action} />
                        <Button title="Stop" kind="danger" icon="stop.fill" compact busy={tunnelBusy === activeTunnel.id} onPress={() => stopTunnel(activeTunnel)} />
                      </View>
                    </View>
                  ) : (
                    <Button
                      title="Live Tunnel (Away)"
                      kind="secondary"
                      icon="network"
                      compact
                      disabled={data.cloudflared === false}
                      onPress={() => openTunnel(target)}
                    />
                  )}

                  <View style={[styles.secondaryRow, { borderTopColor: colors.border }]}>
                    <Button title="Pictures" kind="plain" icon="photo.on.rectangle" compact disabled={!data.desktop} onPress={() => go('/workspace/[id]/pictures', { kind: 'page', target: target.url, name: target.name })} style={styles.action} />
                    <Button title="Live video" kind="plain" icon="video" compact disabled={!data.desktop} onPress={() => go('/workspace/[id]/pictures', { kind: 'page', target: target.url, name: target.name, video: '1' })} style={styles.action} />
                  </View>

                  {!data.lanAddresses ? <Text style={[styles.note, { color: colors.muted }]}>Your computer isn’t on a local Wi-Fi network, so Live on Wi-Fi is off. Use Live Tunnel or Pictures.</Text> : null}
                  {!data.desktop ? <Text style={[styles.note, { color: colors.muted }]}>Pictures and video need Codeshi’s desktop app running on the computer.</Text> : null}
                </Card>
              );
            }) : (
              <Empty icon="play.rectangle" title="No dev server running" text="Start your dev server in Run. Its address shows here to open live on Wi-Fi, in Safari, or via a free Live Tunnel.">
                <Button title="Open Run" icon="play.fill" compact onPress={() => go('/workspace/[id]/run', {})} />
              </Empty>
            )}

            {data.apps.length ? (
              <Group title="On this phone" footer="Expo’s links open your app on this phone. It loads its code from your computer, so both need to be on the same Wi-Fi, unless Expo was started with --tunnel.">
                {data.apps.map((item, index) => (
                  <Row key={item.url} title={item.expoGo ? 'Open in Expo Go' : 'Open in your development build'} detail={`${item.name} · ${item.url.replace(/^exp\+[^:]+:\/\/expo-development-client\/\?url=/, '').replace(/%3A/gi, ':').replace(/%2F/gi, '/')}`}
                    icon="iphone.and.arrow.forward" tint="accent" onPress={() => openApp(item.url, item.expoGo)} last={index === data.apps.length - 1} />
                ))}
              </Group>
            ) : null}

            <Group title="Simulators" footer={simulatorNote(sims.data)}>
              {sims.data?.devices.length ? sims.data.devices.map((device, index) => (
                <Row key={device.id} title={device.name} detail={`${device.os}${device.taps ? '' : ' · pictures only'}`} icon={device.platform === 'ios' ? 'iphone' : 'smartphone'} tint="info"
                  onPress={() => go('/workspace/[id]/pictures', { kind: 'simulator', target: device.id, name: device.name, taps: device.taps ? '1' : '' })} last={index === sims.data!.devices.length - 1} />
              )) : <Row title={sims.loading ? 'Looking…' : 'None running'} detail={sims.loading ? null : 'Start one on the computer, then pull down to refresh.'} icon="iphone.slash" tint="muted" last />}
            </Group>
          </>
        ) : null}
      </Page>
    </>
  );
}

function simulatorNote(data: SimulatorList | null) {
  if (!data) return 'iOS simulators and Android emulators running on the computer.';
  const notes = ['Pictures of the iOS simulators and Android emulators running on the computer.'];
  if (data.tools.xcode && !data.tools.idb) notes.push('Taps on iOS simulators need idb on the computer (brew install idb-companion, then pip install fb-idb).');
  if (!data.tools.adb) notes.push('Android emulators need adb from the Android SDK.');
  return notes.join(' ');
}

const styles = StyleSheet.create({
  card: { marginHorizontal: 16, marginBottom: 16 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  headText: { flex: 1, gap: 2 },
  name: { fontSize: 17, fontWeight: '700', letterSpacing: -0.2 },
  url: { fontSize: 13, fontFamily: mono },
  actions: { flexDirection: 'row', gap: 8 },
  action: { flex: 1 },
  safariBtn: { minWidth: 102 },
  tunnelBox: { borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, padding: 10, gap: 8 },
  tunnelUrl: { fontSize: 12, fontFamily: mono },
  tunnelActions: { flexDirection: 'row', gap: 8 },
  secondaryRow: { flexDirection: 'row', gap: 8, paddingTop: 6, borderTopWidth: StyleSheet.hairlineWidth },
  note: { fontSize: 13, lineHeight: 18 },
  footer: { fontSize: 13, lineHeight: 18, marginHorizontal: 24, textAlign: 'center' },
});
