import { type ReactNode, useEffect, useState } from 'react';
import { Platform, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useReducedMotion, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated';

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

// Subtle pulsing skeleton shown on first open before cached data exists, so sections feel structured immediately.
export function PageSkeleton({ rows = 4 }: { rows?: number }) {
  const colors = useColors();
  const reduce = useReducedMotion();
  const pulse = useSharedValue(0.45);
  useEffect(() => {
    if (!reduce) pulse.value = withRepeat(withTiming(0.95, { duration: 850, easing: Easing.inOut(Easing.quad) }), -1, true);
  }, [pulse, reduce]);
  const fade = useAnimatedStyle(() => ({ opacity: reduce ? 0.65 : pulse.value }));
  return (
    <Animated.View style={[styles.skeletonWrap, fade]} accessibilityLabel="Loading">
      <View style={[styles.skeletonCard, { backgroundColor: colors.raised, borderColor: colors.border }]}>
        {Array.from({ length: rows }).map((_, index) => (
          <View key={index} style={[styles.skeletonRow, index < rows - 1 && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border }]}>
            <View style={[styles.skeletonIcon, { backgroundColor: colors.strong }]} />
            <View style={styles.skeletonLines}>
              <View style={[styles.skeletonLine, { width: index % 2 === 0 ? '62%' : '48%', backgroundColor: colors.strong }]} />
              <View style={[styles.skeletonSub, { width: index % 2 === 0 ? '40%' : '70%', backgroundColor: colors.border }]} />
            </View>
          </View>
        ))}
      </View>
    </Animated.View>
  );
}

// Room under a tab's last row, so it scrolls clear of the floating tab bar and the screen's rounded corners rather than
// stopping behind them.
export const TAB_BAR_CLEARANCE = 120;

// A scrolling page with pull to refresh, the connection line, and what it says while loading or when loading failed.
// tab: the page is under the tab bar.
export function Page({ loading, error, refresh, children, footer, tab }: { loading?: boolean; error?: string; refresh?: () => Promise<unknown>; children?: ReactNode; footer?: ReactNode; tab?: boolean }) {
  const colors = useColors();
  const [pulling, setPulling] = useState(false);
  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" style={{ backgroundColor: colors.bg }} contentContainerStyle={[styles.page, tab && { paddingBottom: TAB_BAR_CLEARANCE }]} keyboardShouldPersistTaps="handled"
      refreshControl={refresh ? <RefreshControl refreshing={pulling} onRefresh={async () => { setPulling(true); await refresh(); setPulling(false); }} tintColor={colors.muted} /> : undefined}>
      <ConnectionBanner />
      {loading ? <PageSkeleton />
        : error ? <Empty icon="exclamationmark.triangle" title="Couldn’t load this" text={error} /> : children}
      {footer}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { paddingTop: 12, paddingBottom: 40 },
  banner: { marginHorizontal: 16, marginBottom: 14, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 12, paddingVertical: 10, flexDirection: 'row', alignItems: 'center', gap: 8 },
  text: { flex: 1, fontSize: 14, lineHeight: 19 },
  skeletonWrap: { marginHorizontal: 16, gap: 14 },
  skeletonCard: { borderRadius: 20, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  skeletonRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 14 },
  skeletonIcon: { width: 32, height: 32, borderRadius: 10 },
  skeletonLines: { flex: 1, gap: 8 },
  skeletonLine: { height: 13, borderRadius: 6 },
  skeletonSub: { height: 10, borderRadius: 5 },
});
