// Connecting the app to Codeshi on your computer: scan the QR code from Remote access → Away from home, check the
// number matches, and choose Allow on the computer. A link or code from Move to another browser works too.
import * as Clipboard from 'expo-clipboard';
import { Image } from 'expo-image';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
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
  const [code, setCode] = useState('');
  const [problem, setProblem] = useState('');
  const connect = (text: string) => { setProblem(''); relay.pair(text).catch(error => setProblem(error?.message || 'That didn’t work. Try again.')); };
  const paste = async () => {
    const text = (await Clipboard.getStringAsync().catch(() => '')).trim();
    if (!text) { setProblem('Nothing to paste. Copy the link from Move to another browser, or type its code below.'); return; }
    connect(text);
  };
  const message = problem || state.message;

  if (state.phase === 'approve') return (
    <View style={[styles.center, { backgroundColor: colors.bg, paddingTop: insets.top }]}>
      <Text style={[styles.title, { color: colors.textStrong }]}>Allow it on your computer</Text>
      <Text accessibilityLabel={`Number ${state.code.split('').join(' ')}`} style={[styles.code, { color: colors.textStrong }]}>{state.code}</Text>
      <Text style={[styles.text, { color: colors.muted }]}>Check that Codeshi shows this number, then choose Allow. This app will be able to send prompts and answer approvals.</Text>
      <ActivityIndicator color={colors.muted} style={{ marginTop: 18 }} />
    </View>
  );

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: colors.bg }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={[styles.page, { paddingTop: insets.top + 48, paddingBottom: insets.bottom + 24 }]} keyboardShouldPersistTaps="handled">
        <Image source={require('@/assets/images/icon.png')} style={styles.logo} contentFit="contain" accessibilityIgnoresInvertColors />
        <Text style={[styles.title, { color: colors.textStrong }]}>Connect to Codeshi</Text>
        <Text style={[styles.text, { color: colors.muted }]}>On your computer, open Codeshi and choose Remote access → Away from home → Enable remote access. Then scan the QR code it shows.</Text>
        <View style={styles.actions}>
          <Button title="Scan QR code" kind="primary" icon="qrcode.viewfinder" onPress={() => router.push('/scan')} disabled={state.phase === 'connecting'} />
          <Button title="Paste link from another browser" icon="doc.on.clipboard" onPress={paste} disabled={state.phase === 'connecting'} />
        </View>
        <Text style={[styles.label, { color: colors.muted }]}>Or type the code from Move to another browser</Text>
        <View style={styles.codeRow}>
          <TextInput value={code} onChangeText={setCode} placeholder="XXXX XXXX" placeholderTextColor={colors.muted} autoCapitalize="characters" autoCorrect={false} maxLength={20}
            onSubmitEditing={() => code.trim() && connect(code.trim())} returnKeyType="go" accessibilityLabel="Code from Move to another browser"
            style={[styles.input, { color: colors.textStrong, backgroundColor: colors.input, borderColor: colors.border }]} />
          <Button title="Connect" onPress={() => connect(code.trim())} disabled={!code.trim() || state.phase === 'connecting'} />
        </View>
        {state.phase === 'connecting' ? <View style={styles.status}><ActivityIndicator color={colors.muted} /><Text style={[styles.text, { color: colors.muted }]}>Connecting…</Text></View> : null}
        {message && state.phase !== 'connecting' ? <Text accessibilityRole="alert" style={[styles.problem, { color: colors.danger }]}>{message}</Text> : null}
        <Text style={[styles.small, { color: colors.muted }]}>Your computer must be awake, online and running Codeshi. What you send and receive is encrypted on this phone and your computer.</Text>
        <View style={[styles.demo, { borderTopColor: colors.border }]}>
          <Text style={[styles.text, { color: colors.muted }]}>No computer with Codeshi nearby?</Text>
          <Button title="Try the demo" icon="play.circle" onPress={() => relay.startDemo()} disabled={state.phase === 'connecting'} />
          <Text style={[styles.small, { color: colors.muted, marginTop: 0 }]}>Sample workspaces on this phone. Nothing connects to a computer, and nothing you do in it is sent anywhere.</Text>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  page: { paddingHorizontal: 24, gap: 14, maxWidth: 520, width: '100%', alignSelf: 'center' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 32, gap: 14 },
  logo: { width: 76, height: 76, borderRadius: 18, alignSelf: 'center', marginBottom: 8 },
  title: { fontSize: 28, fontWeight: '700', textAlign: 'center' },
  text: { fontSize: 16, lineHeight: 22, textAlign: 'center' },
  code: { fontSize: 46, fontWeight: '700', letterSpacing: 6, fontVariant: ['tabular-nums'], marginVertical: 6 },
  actions: { gap: 10, marginTop: 12 },
  label: { fontSize: 13, marginTop: 14 },
  codeRow: { flexDirection: 'row', gap: 10 },
  input: { flex: 1, minHeight: 44, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 14, fontSize: 17, letterSpacing: 2 },
  status: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, marginTop: 6 },
  problem: { fontSize: 15, lineHeight: 21, textAlign: 'center' },
  small: { fontSize: 13, lineHeight: 18, textAlign: 'center', marginTop: 18 },
  demo: { gap: 10, marginTop: 18, paddingTop: 22, borderTopWidth: StyleSheet.hairlineWidth },
});
