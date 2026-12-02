// Modal sheet to change how the next chat message runs: switch Routing mode (Smart, Saver, Ultra, or Manual)
// and, in Manual mode, choose Agent, Model, Effort, and Access — right from the phone.
import * as Haptics from 'expo-haptics';
import { type SymbolViewProps } from 'expo-symbols';
import { Alert, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { EFFORT_NAMES } from '@/components/asks';
import { AgentMark, Icon, IconTile, Label, type Tint } from '@/components/ui';
import { AGENTS, agentName } from '@/relay/types';
import { type ModelRow } from '@/state/codeshi';
import { useColors } from '@/theme';

export type RoutingChoice = 'smart' | 'saver' | 'ultra' | null;
export type RunSettings = { provider: string; model: string; effort: string | null; mode: string; approvalPolicy: string };

type SymbolName = SymbolViewProps['name'];

const ROUTING_MODES: { value: RoutingChoice; title: string; detail: string; icon: SymbolName; tint: Tint }[] = [
  { value: 'smart', title: 'Smart', detail: 'Automatically picks the best agent and model for each message.', icon: 'sparkles', tint: 'accent' },
  { value: 'saver', title: 'Saver', detail: 'Prefers lighter models to conserve your subscription quota.', icon: 'leaf.fill', tint: 'success' },
  { value: 'ultra', title: 'Ultra', detail: 'Always chooses the strongest available model and effort.', icon: 'bolt.fill', tint: 'warning' },
  { value: null, title: 'Manual', detail: 'Pick the exact agent, model, effort, and access yourself.', icon: 'slider.horizontal.3', tint: 'info' },
];

const modelId = (row: ModelRow) => row.id || row.model || row.value || '';
const modelLabel = (row: ModelRow) => row.displayName || row.name || modelId(row) || 'Default';
const effortsOf = (row?: ModelRow) => row?.supportedEffortLevels || row?.supportedReasoningEfforts?.map(level => level.reasoningEffort) || [];

export function RunModeSheet({
  visible,
  routingMode,
  settings,
  running,
  geminiFolderBlocked,
  available,
  signedOut,
  charged,
  modelsFor,
  onClose,
  onSelectRouting,
  onChangeSettings,
}: {
  visible: boolean;
  routingMode: RoutingChoice;
  settings: RunSettings;
  running: boolean;
  geminiFolderBlocked: boolean;
  available: (provider: string) => boolean;
  signedOut: (provider: string) => boolean;
  charged: (provider: string) => boolean;
  modelsFor: (provider: string) => ModelRow[];
  onClose: () => void;
  onSelectRouting: (mode: RoutingChoice) => void;
  onChangeSettings: (patch: Partial<RunSettings>) => void;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const providerRows = modelsFor(settings.provider);
  const currentRow = providerRows.find(row => modelId(row) === settings.model);
  const efforts = effortsOf(currentRow);
  const eligibleAgents = AGENTS.filter(provider => available(provider) && !(provider === 'gemini' && geminiFolderBlocked));

  const chooseAuto = () => {
    Alert.alert(
      'Full auto-approval?',
      `${agentName(settings.provider)} will run commands and change files without asking.`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Allow', style: 'destructive', onPress: () => onChangeSettings({ mode: 'edit', approvalPolicy: 'auto' }) },
      ],
    );
  };

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <View style={[styles.sheet, { backgroundColor: colors.bg }]}>
        <View style={[styles.header, { borderBottomColor: colors.border }]}>
          <View style={styles.headerText}>
            <Text style={[styles.title, { color: colors.textStrong }]}>How messages run</Text>
            <Text style={[styles.subtitle, { color: colors.muted }]}>
              {running ? 'Locked while this run is working' : 'Routing mode, agent, model & access'}
            </Text>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Done"
            onPress={onClose}
            hitSlop={10}
            style={[styles.doneBtn, { backgroundColor: colors.accentBg }]}
          >
            <Text style={[styles.doneText, { color: colors.accent }]}>Done</Text>
          </Pressable>
        </View>

        <ScrollView contentContainerStyle={[styles.body, { paddingBottom: Math.max(insets.bottom + 24, 32) }]}>
          <View style={styles.section}>
            <Label style={styles.label}>Routing</Label>
            <View style={[styles.card, { backgroundColor: colors.raised, borderColor: colors.border }]}>
              {ROUTING_MODES.map((option, index) => {
                const selected = routingMode === option.value;
                return (
                  <Pressable
                    key={option.title}
                    accessibilityRole="button"
                    disabled={running}
                    onPress={() => {
                      Haptics.selectionAsync().catch(() => {});
                      onSelectRouting(option.value);
                    }}
                    style={({ pressed }) => [
                      styles.optionRow,
                      index < ROUTING_MODES.length - 1 && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
                      { opacity: running ? 0.5 : pressed ? 0.8 : 1 },
                    ]}
                  >
                    <IconTile name={option.icon} tint={selected ? option.tint : 'muted'} size={32} />
                    <View style={styles.optionText}>
                      <Text style={[styles.optionTitle, { color: colors.textStrong }]}>{option.title}</Text>
                      <Text style={[styles.optionDetail, { color: colors.muted }]}>{option.detail}</Text>
                    </View>
                    {selected ? <Icon name="checkmark.circle.fill" size={20} color={colors.accent} /> : null}
                  </Pressable>
                );
              })}
            </View>
          </View>

          {routingMode === null ? (
            <>
              <View style={styles.section}>
                <Label style={styles.label}>Agent</Label>
                <View style={styles.pillRow}>
                  {(eligibleAgents.length ? eligibleAgents : AGENTS).map(provider => {
                    const selected = settings.provider === provider;
                    const note = signedOut(provider) ? ' (signed out)' : charged(provider) ? ' · API' : '';
                    return (
                      <Pressable
                        key={provider}
                        accessibilityRole="button"
                        disabled={running}
                        onPress={() => {
                          Haptics.selectionAsync().catch(() => {});
                          onChangeSettings({ provider });
                        }}
                        style={[
                          styles.choiceChip,
                          {
                            backgroundColor: selected ? colors.accentBg : colors.raised,
                            borderColor: selected ? colors.accent : colors.border,
                            opacity: running ? 0.5 : 1,
                          },
                        ]}
                      >
                        <AgentMark provider={provider} size={9} />
                        <Text style={[styles.choiceText, { color: selected ? colors.accent : colors.textStrong }]}>
                          {agentName(provider)}{note}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>

              <View style={styles.section}>
                <Label style={styles.label}>Model</Label>
                <View style={styles.pillRow}>
                  <Pressable
                    accessibilityRole="button"
                    disabled={running}
                    onPress={() => {
                      Haptics.selectionAsync().catch(() => {});
                      onChangeSettings({ model: '' });
                    }}
                    style={[
                      styles.choiceChip,
                      {
                        backgroundColor: !settings.model ? colors.accentBg : colors.raised,
                        borderColor: !settings.model ? colors.accent : colors.border,
                        opacity: running ? 0.5 : 1,
                      },
                    ]}
                  >
                    <Text style={[styles.choiceText, { color: !settings.model ? colors.accent : colors.textStrong }]}>Default</Text>
                  </Pressable>
                  {providerRows.map(row => {
                    const id = modelId(row);
                    const selected = settings.model === id;
                    return (
                      <Pressable
                        key={id}
                        accessibilityRole="button"
                        disabled={running}
                        onPress={() => {
                          Haptics.selectionAsync().catch(() => {});
                          onChangeSettings({ model: id });
                        }}
                        style={[
                          styles.choiceChip,
                          {
                            backgroundColor: selected ? colors.accentBg : colors.raised,
                            borderColor: selected ? colors.accent : colors.border,
                            opacity: running ? 0.5 : 1,
                          },
                        ]}
                      >
                        <Text style={[styles.choiceText, { color: selected ? colors.accent : colors.textStrong }]}>
                          {modelLabel(row)}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>

              {efforts.length ? (
                <View style={styles.section}>
                  <Label style={styles.label}>Effort</Label>
                  <View style={styles.pillRow}>
                    {efforts.map(level => {
                      const selected = settings.effort === level;
                      return (
                        <Pressable
                          key={level}
                          accessibilityRole="button"
                          disabled={running}
                          onPress={() => {
                            Haptics.selectionAsync().catch(() => {});
                            onChangeSettings({ effort: level });
                          }}
                          style={[
                            styles.choiceChip,
                            {
                              backgroundColor: selected ? colors.accentBg : colors.raised,
                              borderColor: selected ? colors.accent : colors.border,
                              opacity: running ? 0.5 : 1,
                            },
                          ]}
                        >
                          <Text style={[styles.choiceText, { color: selected ? colors.accent : colors.textStrong }]}>
                            {EFFORT_NAMES[level] || level}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>
              ) : null}
            </>
          ) : null}

          <View style={styles.section}>
            <Label style={styles.label}>Access</Label>
            <View style={[styles.card, { backgroundColor: colors.raised, borderColor: colors.border }]}>
              {[
                { key: 'read', title: 'Read only', detail: 'Can inspect code and answer questions, never edits files.', active: settings.mode === 'read', onPress: () => onChangeSettings({ mode: 'read', approvalPolicy: 'ask' }) },
                { key: 'ask', title: 'Can edit · asks first', detail: 'Asks for approval before running commands or risky edits.', active: settings.mode === 'edit' && settings.approvalPolicy !== 'auto', onPress: () => onChangeSettings({ mode: 'edit', approvalPolicy: 'ask' }) },
                { key: 'auto', title: 'Can edit · full auto', detail: 'Runs commands and edits files without asking.', active: settings.mode === 'edit' && settings.approvalPolicy === 'auto', onPress: chooseAuto },
              ].map((item, index) => (
                <Pressable
                  key={item.key}
                  accessibilityRole="button"
                  disabled={running}
                  onPress={() => {
                    Haptics.selectionAsync().catch(() => {});
                    item.onPress();
                  }}
                  style={({ pressed }) => [
                    styles.optionRow,
                    index < 2 && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
                    { opacity: running ? 0.5 : pressed ? 0.8 : 1 },
                  ]}
                >
                  <View style={styles.optionText}>
                    <Text style={[styles.optionTitle, { color: colors.textStrong }]}>{item.title}</Text>
                    <Text style={[styles.optionDetail, { color: colors.muted }]}>{item.detail}</Text>
                  </View>
                  {item.active ? <Icon name="checkmark.circle.fill" size={20} color={colors.accent} /> : null}
                </Pressable>
              ))}
            </View>
          </View>
        </ScrollView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  sheet: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingVertical: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerText: { flex: 1, gap: 2, paddingRight: 12 },
  title: { fontSize: 20, fontWeight: '800', letterSpacing: -0.4 },
  subtitle: { fontSize: 13 },
  doneBtn: { paddingHorizontal: 14, paddingVertical: 7, borderRadius: 999 },
  doneText: { fontSize: 14, fontWeight: '700' },
  body: { paddingHorizontal: 16, paddingTop: 18, gap: 22 },
  section: { gap: 10 },
  label: { marginLeft: 4 },
  card: { borderRadius: 18, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  optionRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 13 },
  optionText: { flex: 1, gap: 2 },
  optionTitle: { fontSize: 15, fontWeight: '600', letterSpacing: -0.2 },
  optionDetail: { fontSize: 12, lineHeight: 16 },
  pillRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  choiceChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingHorizontal: 13,
    paddingVertical: 9,
    borderRadius: 12,
    borderWidth: 1,
  },
  choiceText: { fontSize: 14, fontWeight: '600' },
});
