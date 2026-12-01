// Preview: the workspace's app, as you'd check it on the computer. For each address a running command printed: live on
// this Wi-Fi in the app, as pictures you can tap from anywhere, or as live video. Expo's app links open on this phone,
// and the simulators running on the computer can be watched and tapped too.
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { Alert, Linking, StyleSheet, Text, View } from 'react-native';

import { Page } from '@/components/screen';
import { Button, Card, Empty, Group, IconTile, Row } from '@/components/ui';
import { api } from '@/relay/connection';
import { useLoad } from '@/state/load';
import { mono, useColors } from '@/theme';

export type PreviewState = {
  web: { url: string; name: string; commandId: string }[];
  apps: { url: string; name: string; expoGo: boolean }[];
  desktop: boolean; lanAddresses: number;
  budget: { today: number; dayLimit: number };
};
export type SimulatorList = { devices: { id: string; platform: 'ios' | 'android'; name: string; os: string; taps: boolean }[]; tools: { xcode: boolean; adb: boolean; idb: boolean } };

// Expo Go, or the development build the link names, opens it. Neither installed: iOS says it can't open the link.
// Codeshi 1.1 and earlier on the computer don't know Preview or GitHub, and refuse them with this answer.
export function newerComputer(failure: any): never {
  if (failure?.status === 403 && /available only on the computer/.test(String(failure?.message || ''))) throw Object.assign(new Error('Update Codeshi on your computer to use this page from the phone.'), { status: 426 });
  throw failure;
}

export async function openApp(url: string, expoGo: boolean) {
  try { await Linking.openURL(url); }
  catch { Alert.alert(expoGo ? 'Install Expo Go' : 'Install your development build', expoGo ? 'This link opens in Expo Go, which isn’t on this phone.' : 'This link opens your app’s development build, which isn’t on this phone. Install it once from the computer (npx expo run:ios --device).'); }
}

export default function Preview() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const colors = useColors();
  const state = useLoad<PreviewState>(() => api('/api/preview', { project: id }).catch(newerComputer), `preview:${id}`);
  const sims = useLoad<SimulatorList>(() => api('/api/preview/simulators', { project: id }).catch(newerComputer), `simulators:${id}`, { live: false });
  const data = state.data;
  const go = (pathname: string, params: Record<string, string>) => router.push({ pathname: pathname as any, params: { id, ...params } });
  const refresh = async () => { await Promise.all([state.refresh(), sims.refresh()]); };
  const host = (url: string) => { try { const parsed = new URL(url); return parsed.host + (parsed.pathname === '/' ? '' : parsed.pathname); } catch { return url; } };
  return (
    <>
      <Stack.Screen options={{ title: 'Preview' }} />
      <Page loading={state.loading && !data} error={!data ? state.error : ''} refresh={refresh}
        footer={data ? <Text style={[styles.footer, { color: colors.muted }]}>Pictures pass through the relay, which everyone using Codeshi shares, so they’re capped: {data.budget.today} of {data.budget.dayLimit} used today. Live on this Wi-Fi and video go straight from your computer.</Text> : null}>
        {data ? (
          <>
            {data.web.length ? data.web.map(target => (
              <Card key={target.url} style={styles.card}>
                <View style={styles.head}>
                  <IconTile name="globe" tint="accent" size={36} />
                  <View style={styles.headText}>
                    <Text style={[styles.name, { color: colors.textStrong }]} numberOfLines={1}>{target.name}</Text>
                    <Text style={[styles.url, { color: colors.muted }]} numberOfLines={1} selectable>{host(target.url)}</Text>
                  </View>
                </View>
                <View style={styles.actions}>
                  <Button title="Pictures" kind="primary" icon="photo.on.rectangle" compact disabled={!data.desktop} onPress={() => go('/workspace/[id]/pictures', { kind: 'page', target: target.url, name: target.name })} style={styles.action} />
                  <Button title="Live on Wi-Fi" icon="wifi" compact disabled={!data.lanAddresses} onPress={() => go('/workspace/[id]/live', { target: target.url, name: target.name })} style={styles.action} />
                </View>
                <Button title="Live video" kind="plain" icon="video" compact disabled={!data.desktop} onPress={() => go('/workspace/[id]/pictures', { kind: 'page', target: target.url, name: target.name, video: '1' })} />
                {!data.desktop ? <Text style={[styles.note, { color: colors.muted }]}>Pictures and video need Codeshi’s desktop app on the computer.</Text> : null}
                {!data.lanAddresses ? <Text style={[styles.note, { color: colors.muted }]}>The computer isn’t on a Wi-Fi or local network, so Live on Wi-Fi is off.</Text> : null}
              </Card>
            )) : (
              <Empty icon="play.rectangle" title="No dev server running" text="Start your dev server in Run. Its address shows here, to open as pictures, live on this Wi-Fi, or as video.">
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
  actions: { flexDirection: 'row', gap: 10 },
  action: { flex: 1 },
  note: { fontSize: 13, lineHeight: 18 },
  footer: { fontSize: 13, lineHeight: 18, marginHorizontal: 24, textAlign: 'center' },
});
