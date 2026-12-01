// Workspace tools: a quick-access horizontal strip right below the chat header plus a rich 2-column Bento Hub sheet
// so every tool in the workspace (Preview, Changes, Tasks, Run, Terminal, Plan, Files, GitHub, Timeline, Brief, Settings)
// is prominent, visual, and one tap away.
import * as Haptics from 'expo-haptics';
import { type SymbolViewProps } from 'expo-symbols';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Icon, IconTile, Label, type Tint, tintOf } from '@/components/ui';
import { useColors } from '@/theme';

type SymbolName = SymbolViewProps['name'];

export type ToolItem = {
  key: string;
  label: string;
  subtitle: string;
  pathname: string;
  icon: SymbolName;
  tint: Tint;
  group: 'build' | 'organize' | 'context';
  pinned?: boolean;
};

export const WORKSPACE_TOOLS: ToolItem[] = [
  { key: 'preview', label: 'Preview', subtitle: 'Live app & simulators', pathname: '/workspace/[id]/preview', icon: 'globe', tint: 'accent', group: 'build', pinned: true },
  { key: 'changes', label: 'Changes', subtitle: 'Diffs, stage & commit', pathname: '/workspace/[id]/changes', icon: 'doc.text.magnifyingglass', tint: 'warning', group: 'build', pinned: true },
  { key: 'tasks', label: 'Tasks', subtitle: 'Parallel work & merges', pathname: '/workspace/[id]/tasks', icon: 'checklist', tint: 'info', group: 'organize', pinned: true },
  { key: 'run', label: 'Run', subtitle: 'Dev servers & scripts', pathname: '/workspace/[id]/run', icon: 'play.fill', tint: 'success', group: 'build', pinned: true },
  { key: 'terminal', label: 'Terminal', subtitle: 'Live shell & CLI', pathname: '/workspace/[id]/terminal', icon: 'terminal', tint: 'muted', group: 'build', pinned: true },
  { key: 'files', label: 'Files', subtitle: 'Browse project code', pathname: '/workspace/[id]/files', icon: 'folder', tint: 'info', group: 'organize', pinned: true },
  { key: 'plan', label: 'Plan', subtitle: 'Cards & schedules', pathname: '/workspace/[id]/plan', icon: 'rectangle.3.group', tint: 'accent', group: 'organize' },
  { key: 'github', label: 'GitHub', subtitle: 'PRs, issues & Actions', pathname: '/workspace/[id]/github', icon: 'arrow.triangle.branch', tint: 'success', group: 'organize' },
  { key: 'timeline', label: 'Timeline', subtitle: 'Runs & checkpoints', pathname: '/workspace/[id]/timeline', icon: 'clock.arrow.circlepath', tint: 'warning', group: 'context' },
  { key: 'brief', label: 'Brief', subtitle: 'Memory & skills', pathname: '/workspace/[id]/brief', icon: 'doc.plaintext', tint: 'muted', group: 'context' },
  { key: 'settings', label: 'Settings', subtitle: 'Permissions & limits', pathname: '/workspace/[id]/settings', icon: 'slider.horizontal.3', tint: 'muted', group: 'context' },
];

const QUICK_TOOLS = WORKSPACE_TOOLS.filter(tool => tool.pinned);

export function WorkspaceToolsBar({
  taskCount,
  onSelect,
  onOpenAll,
}: {
  taskCount: number;
  onSelect: (pathname: string) => void;
  onOpenAll: () => void;
}) {
  const colors = useColors();
  return (
    <View style={[styles.barWrap, { borderBottomColor: colors.border, backgroundColor: colors.bg }]}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.barContent}
        keyboardShouldPersistTaps="handled"
      >
        {QUICK_TOOLS.map(tool => {
          const [fore, back] = tintOf(colors, tool.tint);
          const badge = tool.key === 'tasks' && taskCount > 0 ? taskCount : 0;
          return (
            <Pressable
              key={tool.key}
              accessibilityRole="button"
              accessibilityLabel={tool.label}
              onPress={() => {
                Haptics.selectionAsync().catch(() => {});
                onSelect(tool.pathname);
              }}
              style={({ pressed }) => [
                styles.chip,
                {
                  backgroundColor: colors.raised,
                  borderColor: colors.border,
                  transform: [{ scale: pressed ? 0.96 : 1 }],
                },
              ]}
            >
              <View style={[styles.chipDot, { backgroundColor: back }]}>
                <Icon name={tool.icon} size={12} color={fore} weight="semibold" />
              </View>
              <Text style={[styles.chipText, { color: colors.textStrong }]} numberOfLines={1}>
                {tool.label}
              </Text>
              {badge ? (
                <View style={[styles.chipBadge, { backgroundColor: colors.accentBg }]}>
                  <Text style={[styles.chipBadgeText, { color: colors.accent }]}>{badge}</Text>
                </View>
              ) : null}
            </Pressable>
          );
        })}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="All workspace tools"
          onPress={() => {
            Haptics.selectionAsync().catch(() => {});
            onOpenAll();
          }}
          style={({ pressed }) => [
            styles.chip,
            {
              backgroundColor: colors.accentBg,
              borderColor: 'transparent',
              transform: [{ scale: pressed ? 0.96 : 1 }],
            },
          ]}
        >
          <Icon name="square.grid.2x2" size={13} color={colors.accent} weight="semibold" />
          <Text style={[styles.chipText, { color: colors.accent }]} numberOfLines={1}>
            All tools
          </Text>
        </Pressable>
      </ScrollView>
    </View>
  );
}

export function WorkspaceToolsSheet({
  visible,
  workspaceName,
  taskCount,
  onClose,
  onSelect,
}: {
  visible: boolean;
  workspaceName: string;
  taskCount: number;
  onClose: () => void;
  onSelect: (pathname: string) => void;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();

  const sections: { key: ToolItem['group']; title: string }[] = [
    { key: 'build', title: 'Build & inspect' },
    { key: 'organize', title: 'Plan & ship' },
    { key: 'context', title: 'Workspace context' },
  ];

  const openTool = (pathname: string) => {
    Haptics.selectionAsync().catch(() => {});
    onClose();
    onSelect(pathname);
  };

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <View style={[styles.sheet, { backgroundColor: colors.bg }]}>
        <View style={[styles.sheetHeader, { borderBottomColor: colors.border }]}>
          <View style={styles.sheetTitleWrap}>
            <Text style={[styles.sheetTitle, { color: colors.textStrong }]} numberOfLines={1}>
              {workspaceName || 'Workspace'}
            </Text>
            <Text style={[styles.sheetSub, { color: colors.muted }]}>Workspace tools</Text>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Close"
            onPress={onClose}
            hitSlop={10}
            style={[styles.closeBtn, { backgroundColor: colors.strong }]}
          >
            <Icon name="xmark" size={14} color={colors.textStrong} weight="bold" />
          </Pressable>
        </View>
        <ScrollView contentContainerStyle={[styles.sheetBody, { paddingBottom: Math.max(insets.bottom + 24, 32) }]}>
          {sections.map(section => {
            const items = WORKSPACE_TOOLS.filter(tool => tool.group === section.key);
            return (
              <View key={section.key} style={styles.groupWrap}>
                <Label style={styles.groupLabel}>{section.title}</Label>
                <View style={styles.grid}>
                  {items.map(tool => {
                    const badge = tool.key === 'tasks' && taskCount > 0 ? taskCount : 0;
                    return (
                      <Pressable
                        key={tool.key}
                        accessibilityRole="button"
                        accessibilityLabel={`${tool.label}: ${tool.subtitle}`}
                        onPress={() => openTool(tool.pathname)}
                        style={({ pressed }) => [
                          styles.bentoCard,
                          {
                            backgroundColor: colors.raised,
                            borderColor: colors.border,
                            transform: [{ scale: pressed ? 0.97 : 1 }],
                          },
                        ]}
                      >
                        <View style={styles.bentoTop}>
                          <IconTile name={tool.icon} tint={tool.tint} size={36} />
                          {badge ? (
                            <View style={[styles.bentoBadge, { backgroundColor: colors.accentBg }]}>
                              <Text style={[styles.bentoBadgeText, { color: colors.accent }]}>{badge}</Text>
                            </View>
                          ) : (
                            <Icon name="chevron.right" size={11} color={colors.faint} weight="bold" />
                          )}
                        </View>
                        <View style={styles.bentoText}>
                          <Text style={[styles.bentoTitle, { color: colors.textStrong }]} numberOfLines={1}>
                            {tool.label}
                          </Text>
                          <Text style={[styles.bentoSub, { color: colors.muted }]} numberOfLines={1}>
                            {tool.subtitle}
                          </Text>
                        </View>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            );
          })}
        </ScrollView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  barWrap: { borderBottomWidth: StyleSheet.hairlineWidth },
  barContent: { paddingHorizontal: 14, paddingVertical: 8, gap: 8, alignItems: 'center' },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    paddingLeft: 6,
    paddingRight: 11,
    paddingVertical: 5,
  },
  chipDot: { width: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  chipText: { fontSize: 13, fontWeight: '600', letterSpacing: -0.1 },
  chipBadge: { minWidth: 18, height: 18, borderRadius: 9, paddingHorizontal: 5, alignItems: 'center', justifyContent: 'center' },
  chipBadgeText: { fontSize: 11, fontWeight: '700' },

  sheet: { flex: 1 },
  sheetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingVertical: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  sheetTitleWrap: { flex: 1, gap: 2, paddingRight: 12 },
  sheetTitle: { fontSize: 20, fontWeight: '800', letterSpacing: -0.4 },
  sheetSub: { fontSize: 13 },
  closeBtn: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  sheetBody: { paddingHorizontal: 16, paddingTop: 18, gap: 22 },
  groupWrap: { gap: 10 },
  groupLabel: { marginLeft: 4 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  bentoCard: {
    width: '48.4%',
    flexGrow: 1,
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 14,
    gap: 12,
  },
  bentoTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  bentoBadge: { minWidth: 22, height: 22, borderRadius: 11, paddingHorizontal: 7, alignItems: 'center', justifyContent: 'center' },
  bentoBadgeText: { fontSize: 12, fontWeight: '700' },
  bentoText: { gap: 2 },
  bentoTitle: { fontSize: 16, fontWeight: '700', letterSpacing: -0.2 },
  bentoSub: { fontSize: 12, lineHeight: 16 },
});
