import { type ReactNode, useState } from 'react';
import { ActivityIndicator, Platform, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';

import { Empty, Icon } from '@/components/ui';
import { useRelay } from '@/state/codeshi';
import { useColors } from '@/theme';

// iOS's large titles that shrink into the bar as you scroll, in Codeshi's colours. iOS draws its own edge effect
// behind the bar, so no blur is added on top of it.
export function useLargeTitle() {
  const colors = useColors();
  return {
    headerLargeTitle: true,
    headerTransparent: Platform.OS === 'ios',
    headerShadowVisible: false,
    headerLargeTitleShadowVisible: false,
    headerTintColor: colors.accent,
    headerTitleStyle: { color: colors.textStrong },
    headerLargeTitleStyle: { color: colors.textStrong },
    contentStyle: { backgroundColor: colors.bg },
  } as const;
}

// The connection, said plainly when it isn't working: reconnecting, or the computer can't be reached.
// In the demo, a line says so on every page. Development builds can hide it for App Store screenshots
// (EXPO_PUBLIC_CODESHI_SHOTS=1), since a paired app shows no such line; release builds always show it.
const SHOTS = __DEV__ && process.env.EXPO_PUBLIC_CODESHI_SHOTS === '1';
export function ConnectionBanner() {
  const colors = useColors();
  const relay = useRelay();
  if (relay.demo) return SHOTS ? null : (
    <View accessibilityRole="text" style={[styles.banner, { backgroundColor: colors.accentBg, borderColor: colors.border }]}>
      <Icon name="play.circle" size={15} color={colors.accent} />
      <Text style={[styles.text, { color: colors.text }]}>Demo: sample workspaces on this phone. Nothing runs on a computer. Leave it in Settings.</Text>
    </View>
  );
  if (relay.phase === 'active' && relay.online) return null;
  const text = relay.phase === 'connecting' ? (relay.message || 'Connecting to your computer…') : 'Can’t reach your computer. Codeshi keeps trying.';
  return (
    <View accessibilityRole="alert" style={[styles.banner, { backgroundColor: colors.warningBg, borderColor: colors.warningBorder }]}>
      <Icon name="wifi.exclamationmark" size={15} color={colors.warning} />
      <Text style={[styles.text, { color: colors.text }]}>{text}</Text>
    </View>
  );
}

// A scrolling page with pull to refresh, the connection line, and what it says while loading or when loading failed.
export function Page({ loading, error, refresh, children, footer }: { loading?: boolean; error?: string; refresh?: () => Promise<unknown>; children?: ReactNode; footer?: ReactNode }) {
  const colors = useColors();
  const [pulling, setPulling] = useState(false);
  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" style={{ backgroundColor: colors.bg }} contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled"
      refreshControl={refresh ? <RefreshControl refreshing={pulling} onRefresh={async () => { setPulling(true); await refresh(); setPulling(false); }} tintColor={colors.muted} /> : undefined}>
      <ConnectionBanner />
      {loading ? <View style={styles.loading}><ActivityIndicator color={colors.muted} /></View>
        : error ? <Empty icon="exclamationmark.triangle" title="Couldn’t load this" text={error} /> : children}
      {footer}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { paddingTop: 12, paddingBottom: 40 },
  loading: { paddingVertical: 60 },
  banner: { marginHorizontal: 16, marginBottom: 14, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 12, paddingVertical: 10, flexDirection: 'row', alignItems: 'center', gap: 8 },
  text: { flex: 1, fontSize: 14, lineHeight: 19 },
});
