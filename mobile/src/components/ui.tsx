// The control room's parts: glass cards, rows with tinted icon tiles, live dots that pulse while something works, stat
// tiles with big numbers, pills and buttons. Every screen is built from these, so the look lives here.
import * as Haptics from 'expo-haptics';
import { SymbolView, type SymbolViewProps } from 'expo-symbols';
import { type ReactNode, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, type StyleProp, StyleSheet, Text, type TextStyle, View, type ViewStyle } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useReducedMotion, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated';

import { mono, type Palette, rounded, useColors } from '@/theme';

type SymbolName = SymbolViewProps['name'];

export function Icon({ name, size = 17, color, weight = 'medium' }: { name: SymbolName; size?: number; color?: string; weight?: SymbolViewProps['weight'] }) {
  const colors = useColors();
  return <SymbolView name={name} size={size} tintColor={color || colors.muted} weight={weight} resizeMode="scaleAspectFit" style={{ width: size, height: size }} />;
}

// An icon on a small tinted square, as a row's or a tile's mark.
export type Tint = 'accent' | 'success' | 'warning' | 'danger' | 'info' | 'muted';
export const tintOf = (colors: Palette, tint: Tint) => ({
  accent: [colors.accent, colors.accentBg], success: [colors.success, colors.successBg], warning: [colors.warning, colors.warningBg],
  danger: [colors.danger, colors.dangerBg], info: [colors.info, colors.infoBg], muted: [colors.muted, colors.strong],
}[tint] as [string, string]);
export function IconTile({ name, tint = 'muted', size = 30 }: { name: SymbolName; tint?: Tint; size?: number }) {
  const colors = useColors(), [fore, back] = tintOf(colors, tint);
  return <View style={{ width: size, height: size, borderRadius: size * 0.3, backgroundColor: back, alignItems: 'center', justifyContent: 'center' }}><Icon name={name} size={size * 0.52} color={fore} weight="semibold" /></View>;
}

// A workspace's, task's or computer's state. Working and needs-you pulse, unless the phone asks for less motion.
export type OrbState = 'working' | 'need' | 'stopped' | 'done' | 'idle' | 'online' | 'offline';
export function Orb({ state, size = 9 }: { state: OrbState; size?: number }) {
  const colors = useColors(), reduce = useReducedMotion();
  const color = state === 'need' ? colors.warning : state === 'working' ? colors.accent : state === 'stopped' || state === 'offline' ? colors.danger
    : state === 'done' || state === 'online' ? colors.success : colors.faint;
  const live = (state === 'working' || state === 'need' || state === 'online') && !reduce;
  const pulse = useSharedValue(0);
  useEffect(() => { if (live) pulse.value = withRepeat(withTiming(1, { duration: state === 'online' ? 2400 : 1400, easing: Easing.out(Easing.quad) }), -1, false); else pulse.value = 0; }, [live, pulse, state]);
  const ring = useAnimatedStyle(() => ({ opacity: live ? 0.55 * (1 - pulse.value) : 0, transform: [{ scale: 1 + pulse.value * 1.6 }] }));
  return (
    <View accessibilityElementsHidden importantForAccessibility="no" style={{ width: size, height: size }}>
      <Animated.View style={[StyleSheet.absoluteFill, { borderRadius: size / 2, backgroundColor: color }, ring]} />
      <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: color, shadowColor: color, shadowOpacity: live ? 0.9 : 0, shadowRadius: 6, shadowOffset: { width: 0, height: 0 } }} />
    </View>
  );
}

export function AgentMark({ provider, size = 8 }: { provider?: string | null; size?: number }) {
  const colors = useColors();
  return <View style={{ width: size, height: size, borderRadius: size * 0.3, backgroundColor: (provider && colors.agents[provider]) || colors.muted }} />;
}

export function Pill({ text, tint = 'muted', icon }: { text: string; tint?: Tint; icon?: SymbolName }) {
  const colors = useColors(), [fore, back] = tintOf(colors, tint);
  return (
    <View style={[styles.pill, { backgroundColor: back }]}>
      {icon ? <Icon name={icon} size={11} color={fore} weight="bold" /> : null}
      <Text style={[styles.pillText, { color: fore }]} numberOfLines={1}>{text}</Text>
    </View>
  );
}

type ButtonKind = 'primary' | 'secondary' | 'plain' | 'danger';
// A request can appear right where a thumb is about to tap, so its buttons can wait a moment before they work.
export function Button({ title, onPress, kind = 'secondary', disabled, busy, icon, armDelay = 0, style, compact }: {
  title: string; onPress(): void; kind?: ButtonKind; disabled?: boolean; busy?: boolean; icon?: SymbolName; armDelay?: number; style?: StyleProp<ViewStyle>; compact?: boolean;
}) {
  const colors = useColors();
  const [armed, setArmed] = useState(armDelay === 0);
  useEffect(() => { if (!armDelay) return; const timer = setTimeout(() => setArmed(true), armDelay); return () => clearTimeout(timer); }, [armDelay]);
  const off = disabled || busy || !armed;
  const background = kind === 'primary' ? colors.accent : kind === 'danger' ? colors.dangerBg : kind === 'plain' ? 'transparent' : colors.strong;
  const foreground = kind === 'primary' ? colors.onAccent : kind === 'danger' ? colors.danger : kind === 'plain' ? colors.accent : colors.textStrong;
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ disabled: off, busy }} disabled={off}
      onPress={() => { Haptics.selectionAsync().catch(() => {}); onPress(); }}
      style={({ pressed }) => [styles.button, compact && styles.compact, {
        backgroundColor: background, borderColor: kind === 'secondary' ? colors.border : kind === 'danger' ? colors.dangerBorder : 'transparent',
        opacity: off ? 0.42 : 1, transform: [{ scale: pressed ? 0.97 : 1 }],
      }, kind === 'primary' && !off && { shadowColor: colors.accent, shadowOpacity: colors.dark ? 0.55 : 0.3, shadowRadius: 14, shadowOffset: { width: 0, height: 4 } }, style]}>
      {busy ? <ActivityIndicator size="small" color={foreground} /> : icon ? <Icon name={icon} size={compact ? 13 : 15} color={foreground} weight="semibold" /> : null}
      <Text style={[styles.buttonText, compact && styles.compactText, { color: foreground }]} numberOfLines={1}>{title}</Text>
    </Pressable>
  );
}

// A glass card. A tone gives it a coloured edge and glow: something that needs you, failed, or is live.
export function Card({ children, tone, style, onPress }: { children: ReactNode; tone?: 'need' | 'danger' | 'live' | 'success'; style?: StyleProp<ViewStyle>; onPress?(): void }) {
  const colors = useColors();
  const edge = tone === 'need' ? colors.warningBorder : tone === 'danger' ? colors.dangerBorder : tone === 'live' ? colors.accentBg : tone === 'success' ? colors.successBg : colors.border;
  const glow = tone === 'need' ? colors.warning : tone === 'live' ? colors.accent : tone === 'danger' ? colors.danger : colors.shadow;
  const body = [styles.card, {
    backgroundColor: colors.raised, borderColor: edge,
    shadowColor: glow, shadowOpacity: tone && colors.dark ? 0.35 : colors.shadowOpacity, shadowRadius: tone && colors.dark ? 18 : 14, shadowOffset: { width: 0, height: colors.dark ? 0 : 6 },
  }, style];
  return onPress ? <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [body, { transform: [{ scale: pressed ? 0.985 : 1 }] }]}>{children}</Pressable> : <View style={body}>{children}</View>;
}

export function Label({ children, style }: { children: ReactNode; style?: StyleProp<TextStyle> }) {
  const colors = useColors();
  return <Text style={[styles.label, { color: colors.muted }, style]}>{children}</Text>;
}

// A section's title with an optional action on the right.
export function Section({ title, action, onAction, children, style }: { title?: string; action?: string; onAction?(): void; children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const colors = useColors();
  return (
    <View style={[styles.section, style]}>
      {title ? (
        <View style={styles.sectionHead}>
          <Text style={[styles.sectionTitle, { color: colors.textStrong }]}>{title}</Text>
          {action ? <Pressable accessibilityRole="button" hitSlop={8} onPress={onAction}><Text style={[styles.sectionAction, { color: colors.accent }]}>{action}</Text></Pressable> : null}
        </View>
      ) : null}
      {children}
    </View>
  );
}

// A big number with what it counts, for the dashboard.
export function StatTile({ value, label, icon, tint = 'muted', onPress, style }: { value: string; label: string; icon: SymbolName; tint?: Tint; onPress?(): void; style?: StyleProp<ViewStyle> }) {
  const colors = useColors();
  return (
    <Card onPress={onPress} style={[styles.tile, style]}>
      <IconTile name={icon} tint={tint} size={28} />
      <Text style={[styles.tileValue, { color: colors.textStrong }]} numberOfLines={1} adjustsFontSizeToFit>{value}</Text>
      <Text style={[styles.tileLabel, { color: colors.muted }]} numberOfLines={1}>{label}</Text>
    </Card>
  );
}

// One row of a list card. An icon gets a tinted tile; any other leading mark is shown as is.
export function Row({ title, detail, side, onPress, onLongPress, leading, icon, tint, last, destructive, chevron = Boolean(onPress), mono: monospace, lines = 2 }: {
  title: string; detail?: string | null; side?: ReactNode; onPress?(): void; onLongPress?(): void; leading?: ReactNode; icon?: SymbolName; tint?: Tint;
  last?: boolean; destructive?: boolean; chevron?: boolean; mono?: boolean; lines?: number;
}) {
  const colors = useColors();
  const mark = icon ? <IconTile name={icon} tint={tint || 'muted'} /> : leading ? <View style={styles.leading}>{leading}</View> : null;
  const body = (
    <View style={[styles.row, !mark && styles.rowPlain]}>
      {mark}
      <View style={[styles.rowMain, !last && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border }]}>
        <View style={styles.rowText}>
          <Text style={[styles.rowTitle, { color: destructive ? colors.danger : colors.textStrong }, monospace && { fontFamily: mono, fontSize: 14 }]} numberOfLines={1}>{title}</Text>
          {detail ? <Text style={[styles.rowDetail, { color: colors.muted }]} numberOfLines={lines}>{detail}</Text> : null}
        </View>
        {typeof side === 'string' ? <Text style={[styles.rowSide, { color: colors.muted }]} numberOfLines={1}>{side}</Text> : side}
        {chevron ? <Icon name="chevron.right" size={12} color={colors.faint} weight="bold" /> : null}
      </View>
    </View>
  );
  return onPress || onLongPress
    ? <Pressable accessibilityRole="button" onPress={onPress} onLongPress={onLongPress} style={({ pressed }) => ({ backgroundColor: pressed ? colors.strong : 'transparent' })}>{body}</Pressable>
    : body;
}

// A titled list card.
export function Group({ title, footer, children }: { title?: string; footer?: string; children: ReactNode }) {
  const colors = useColors();
  return (
    <View style={styles.group}>
      {title ? <Label style={styles.groupTitle}>{title}</Label> : null}
      <View style={{ borderRadius: 20, shadowColor: colors.shadow, shadowOpacity: colors.dark ? 0 : colors.shadowOpacity, shadowRadius: 14, shadowOffset: { width: 0, height: 6 } }}>
        <View style={[styles.groupBody, { backgroundColor: colors.raised, borderColor: colors.border }]}>{children}</View>
      </View>
      {footer ? <Text style={[styles.footer, { color: colors.muted }]}>{footer}</Text> : null}
    </View>
  );
}

export function Empty({ icon, title, text, children }: { icon: SymbolName; title: string; text?: string; children?: ReactNode }) {
  const colors = useColors();
  return (
    <View style={styles.empty}>
      <View style={[styles.emptyIcon, { backgroundColor: colors.raised, borderColor: colors.border }]}><Icon name={icon} size={26} color={colors.muted} weight="regular" /></View>
      <Text style={[styles.emptyTitle, { color: colors.textStrong }]}>{title}</Text>
      {text ? <Text style={[styles.emptyText, { color: colors.muted }]}>{text}</Text> : null}
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  pill: { flexDirection: 'row', alignItems: 'center', gap: 4, borderRadius: 999, paddingHorizontal: 9, paddingVertical: 4, alignSelf: 'flex-start' },
  pillText: { fontSize: 12, fontWeight: '700', letterSpacing: 0.2 },
  button: { minHeight: 48, paddingHorizontal: 18, borderRadius: 14, borderWidth: StyleSheet.hairlineWidth, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  compact: { minHeight: 34, paddingHorizontal: 12, borderRadius: 10, gap: 6 },
  buttonText: { fontSize: 16, fontWeight: '700', letterSpacing: -0.1 },
  compactText: { fontSize: 14, fontWeight: '600' },
  card: { borderRadius: 22, borderWidth: StyleSheet.hairlineWidth, padding: 16, gap: 10 },
  label: { fontSize: 12, fontWeight: '700', letterSpacing: 0.8, textTransform: 'uppercase' },
  section: { marginBottom: 26 },
  sectionHead: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', marginHorizontal: 20, marginBottom: 10 },
  sectionTitle: { fontSize: 20, fontWeight: '800', letterSpacing: -0.4 },
  sectionAction: { fontSize: 15, fontWeight: '600' },
  tile: { flex: 1, padding: 14, gap: 6, borderRadius: 20 },
  tileValue: { fontSize: 30, fontWeight: '800', letterSpacing: -1, fontVariant: ['tabular-nums'], fontFamily: rounded, marginTop: 4 },
  tileLabel: { fontSize: 13, fontWeight: '600' },
  row: { minHeight: 56, paddingLeft: 14, flexDirection: 'row', alignItems: 'center', gap: 12 },
  rowPlain: { paddingLeft: 16 },
  leading: { width: 30, alignItems: 'center' },
  rowMain: { flex: 1, minHeight: 56, paddingVertical: 11, paddingRight: 14, flexDirection: 'row', alignItems: 'center', gap: 10 },
  rowText: { flex: 1, gap: 2 },
  rowTitle: { fontSize: 16, fontWeight: '500', letterSpacing: -0.2 },
  rowDetail: { fontSize: 13, lineHeight: 18 },
  rowSide: { fontSize: 14, maxWidth: 150, fontWeight: '500' },
  group: { marginHorizontal: 16, marginBottom: 26 },
  groupTitle: { marginLeft: 6, marginBottom: 8 },
  groupBody: { borderRadius: 20, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  footer: { fontSize: 13, lineHeight: 18, marginHorizontal: 8, marginTop: 8 },
  empty: { alignItems: 'center', paddingHorizontal: 32, paddingVertical: 48, gap: 10 },
  emptyIcon: { width: 60, height: 60, borderRadius: 18, borderWidth: StyleSheet.hairlineWidth, alignItems: 'center', justifyContent: 'center', marginBottom: 4 },
  emptyTitle: { fontSize: 18, fontWeight: '700', textAlign: 'center', letterSpacing: -0.3 },
  emptyText: { fontSize: 15, lineHeight: 21, textAlign: 'center' },
});
