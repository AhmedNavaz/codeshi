// Connecting the app to Codeshi on your computer: scan the QR code from Remote access (Same Wi-Fi or Away from home),
// check the number matches, and choose Allow on the computer.
import { Image } from 'expo-image';
import { useRouter } from 'expo-router';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button } from '@/components/ui';
import { relay } from '@/relay/connection';
import { useRelay } from '@/state/codeshi';
import { useColors } from '@/theme';

export default function Pair() {
  const router = useRouter();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const state = useRelay();

  if (state.phase === 'approve') return (
    <View style={[styles.center, { backgroundColor: colors.bg, paddingTop: insets.top }]}>
      <Text style={[styles.title, { color: colors.textStrong }]}>Allow it on your computer</Text>
      <Text accessibilityLabel={`Number ${state.code.split('').join(' ')}`} style={[styles.code, { color: colors.textStrong }]}>{state.code}</Text>
      <Text style={[styles.text, { color: colors.muted }]}>Check that Codeshi shows this number, then choose Allow. This app will be able to send prompts and answer approvals.</Text>
      <ActivityIndicator color={colors.muted} style={{ marginTop: 18 }} />
    </View>
  );

  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.bg }} contentContainerStyle={[styles.page, { paddingTop: insets.top + 48, paddingBottom: insets.bottom + 24 }]}>
      <Image source={require('@/assets/images/icon.png')} style={styles.logo} contentFit="contain" accessibilityIgnoresInvertColors />
      <Text style={[styles.title, { color: colors.textStrong }]}>Connect to Codeshi</Text>
      <Text style={[styles.text, { color: colors.muted }]}>On your computer, open Codeshi and choose Remote access. Then scan the QR code it shows.</Text>
      <View style={styles.ways}>
        <Text style={[styles.way, { color: colors.muted }]}><Text style={[styles.wayName, { color: colors.textStrong }]}>Same Wi-Fi</Text>  Connects only on your network, with no internet needed.</Text>
        <Text style={[styles.way, { color: colors.muted }]}><Text style={[styles.wayName, { color: colors.textStrong }]}>Away from home</Text>  Works anywhere, and connects directly when you’re on the same Wi-Fi.</Text>
      </View>
      <View style={styles.actions}>
        <Button title="Scan QR code" kind="primary" icon="qrcode.viewfinder" onPress={() => router.push('/scan')} disabled={state.phase === 'connecting'} />
      </View>
      {state.phase === 'connecting' ? <View style={styles.status}><ActivityIndicator color={colors.muted} /><Text style={[styles.text, { color: colors.muted }]}>Connecting…</Text></View> : null}
      {state.message && state.phase !== 'connecting' ? <Text accessibilityRole="alert" style={[styles.problem, { color: colors.danger }]}>{state.message}</Text> : null}
      <Text style={[styles.small, { color: colors.muted }]}>Your computer must be awake and running Codeshi. What you send and receive is encrypted on this phone and your computer.</Text>
      <View style={[styles.demo, { borderTopColor: colors.border }]}>
        <Text style={[styles.text, { color: colors.muted }]}>No computer with Codeshi nearby?</Text>
        <Button title="Try the demo" icon="play.circle" onPress={() => relay.startDemo()} disabled={state.phase === 'connecting'} />
        <Text style={[styles.small, { color: colors.muted, marginTop: 0 }]}>Sample workspaces on this phone. Nothing connects to a computer, and nothing you do in it is sent anywhere.</Text>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { paddingHorizontal: 24, gap: 14, maxWidth: 520, width: '100%', alignSelf: 'center' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 32, gap: 14 },
  logo: { width: 76, height: 76, borderRadius: 18, alignSelf: 'center', marginBottom: 8 },
  title: { fontSize: 28, fontWeight: '700', textAlign: 'center' },
  text: { fontSize: 16, lineHeight: 22, textAlign: 'center' },
  ways: { gap: 8, marginTop: 4 },
  way: { fontSize: 15, lineHeight: 21 },
  wayName: { fontWeight: '600' },
  code: { fontSize: 46, fontWeight: '700', letterSpacing: 6, fontVariant: ['tabular-nums'], marginVertical: 6 },
  actions: { gap: 10, marginTop: 12 },
  status: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, marginTop: 6 },
  problem: { fontSize: 15, lineHeight: 21, textAlign: 'center' },
  small: { fontSize: 13, lineHeight: 18, textAlign: 'center', marginTop: 18 },
  demo: { gap: 10, marginTop: 18, paddingTop: 22, borderTopWidth: StyleSheet.hairlineWidth },
});
