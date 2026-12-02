// Modal sheet to read, edit, reorder, pause/resume, and remove prompts waiting in the workspace queue.
import * as Haptics from 'expo-haptics';
import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { EFFORT_NAMES } from '@/components/asks';
import { AgentMark, Button, Card, Empty, Icon, Label } from '@/components/ui';
import { AGENTS, agentName, type QueuePaused, type QueuedPrompt } from '@/relay/types';
import { type ModelRow } from '@/state/codeshi';
import { mono, useColors } from '@/theme';

const modelId = (row: ModelRow) => row.id || row.model || row.value || '';
const modelLabel = (row: ModelRow) => row.displayName || row.name || modelId(row) || 'Default';
const effortsOf = (row?: ModelRow) =>
  row?.supportedEffortLevels || row?.supportedReasoningEfforts?.map(level => level.reasoningEffort) || [];
const accessText = (mode?: string, approvalPolicy?: string) =>
  mode === 'read' ? 'Read only' : approvalPolicy === 'auto' ? 'Full auto' : 'Asks first';

export function QueueSheet({
  visible,
  queue,
  queuePaused,
  queueWaitsForSlot,
  geminiFolderBlocked,
  available,
  signedOut,
  charged,
  modelsFor,
  modelName,
  onEnsureModels,
  onClose,
  onQueueAction,
}: {
  visible: boolean;
  queue: QueuedPrompt[];
  queuePaused?: QueuePaused | boolean | null;
  queueWaitsForSlot?: boolean;
  geminiFolderBlocked: boolean;
  available: (provider: string) => boolean;
  signedOut: (provider: string) => boolean;
  charged: (provider: string) => boolean;
  modelsFor: (provider: string) => ModelRow[];
  modelName: (provider: string, model: string, fallback?: string) => string;
  onEnsureModels?: () => void;
  onClose: () => void;
  onQueueAction: (body: Record<string, unknown>) => Promise<void>;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const [busy, setBusy] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftText, setDraftText] = useState('');
  const [editProvider, setEditProvider] = useState('');
  const [editModel, setEditModel] = useState('');
  const [editEffort, setEditEffort] = useState('');

  useEffect(() => {
    if (!visible) {
      setEditingId(null);
      return;
    }
    onEnsureModels?.();
  }, [visible, onEnsureModels]);

  useEffect(() => {
    if (editingId && !queue.some(item => item.id === editingId)) {
      setEditingId(null);
    }
  }, [editingId, queue]);

  const pausedObj: QueuePaused | null =
    queuePaused && typeof queuePaused === 'object'
      ? queuePaused
      : queuePaused
        ? { reason: 'The queue is paused.' }
        : null;
  const pausedReason = pausedObj?.reason || (pausedObj ? 'The queue is paused.' : '');
  const isQuotaPaused = Boolean(
    pausedObj && (/routing paused|quota/i.test(pausedReason) || /% used/i.test(pausedReason)),
  );
  const blockedMatch = pausedReason.match(/Routing paused before starting (\w+)/i);
  const switchAlt = blockedMatch && queue[0]
    ? AGENTS.find(
        p =>
          p !== blockedMatch[1].toLowerCase() &&
          available(p) &&
          !signedOut(p) &&
          !(p === 'gemini' && geminiFolderBlocked),
      ) || null
    : null;

  const eligibleAgents = AGENTS.filter(
    provider => available(provider) && !signedOut(provider) && !(provider === 'gemini' && geminiFolderBlocked),
  );

  const runAction = async (body: Record<string, unknown>, closeAfter = false) => {
    if (busy) return;
    setBusy(true);
    try {
      await onQueueAction(body);
      if (closeAfter) onClose();
    } catch (error: any) {
      Alert.alert('Queue update failed', error?.message || 'Try again.');
    } finally {
      setBusy(false);
    }
  };

  const startEdit = (item: QueuedPrompt) => {
    Haptics.selectionAsync().catch(() => {});
    setEditingId(item.id);
    setDraftText(item.text);
    setEditProvider(item.provider || 'claude');
    setEditModel(item.model || '');
    setEditEffort(item.effort || '');
  };

  const saveEdit = async (item: QueuedPrompt) => {
    const trimmed = draftText.trim();
    if (!trimmed) {
      Alert.alert('Empty message', 'Enter a message or remove this item from the queue.');
      return;
    }
    const payload: Record<string, unknown> = { action: 'update', id: item.id, text: trimmed };
    const origProvider = item.provider || '';
    const providerChanged = Boolean(editProvider && origProvider && editProvider !== origProvider);
    if (providerChanged) payload.provider = editProvider;
    const nextModel = editModel || null;
    const nextEffort = editEffort || null;
    if (nextModel !== (item.model || null) || providerChanged) payload.model = nextModel;
    if (nextEffort !== (item.effort || null) || providerChanged) payload.effort = nextEffort;

    setBusy(true);
    try {
      await onQueueAction(payload);
      setEditingId(null);
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    } catch (error: any) {
      Alert.alert('Could not save', error?.message || 'Try again.');
    } finally {
      setBusy(false);
    }
  };

  const subtitle = !queue.length
    ? 'Nothing queued'
    : pausedObj
      ? `Paused · ${queue.length} queued`
      : queueWaitsForSlot
        ? `${queue.length} queued · Starts when a task finishes`
        : `${queue.length} queued · Runs in order`;

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <KeyboardAvoidingView
        style={[styles.sheet, { backgroundColor: colors.bg }]}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        keyboardVerticalOffset={Platform.OS === 'ios' ? 48 : 0}
      >
        <View style={[styles.header, { borderBottomColor: colors.border }]}>
          <View style={styles.headerText}>
            <Text style={[styles.title, { color: colors.textStrong }]}>Up next</Text>
            <Text style={[styles.subtitle, { color: colors.muted }]} numberOfLines={1}>
              {subtitle}
            </Text>
          </View>
          <View style={styles.headerActions}>
            {queue.length > 0 && !pausedObj ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Pause queue"
                disabled={busy}
                onPress={() => {
                  Haptics.selectionAsync().catch(() => {});
                  runAction({ action: 'pause' });
                }}
                hitSlop={8}
                style={[styles.headerBtn, { backgroundColor: colors.strong, opacity: busy ? 0.5 : 1 }]}
              >
                <Icon name="pause.fill" size={12} color={colors.textStrong} />
                <Text style={[styles.headerBtnText, { color: colors.textStrong }]}>Pause</Text>
              </Pressable>
            ) : null}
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
        </View>

        <ScrollView
          contentContainerStyle={[styles.body, { paddingBottom: Math.max(insets.bottom + 24, 32) }]}
          keyboardShouldPersistTaps="handled"
        >
          {pausedObj ? (
            <Card tone="need" style={styles.banner}>
              <View style={styles.bannerTop}>
                <Icon name="pause.circle.fill" size={18} color={colors.warning} />
                <Text style={[styles.bannerTitle, { color: colors.textStrong }]}>Queue paused</Text>
              </View>
              <Text selectable style={[styles.bannerText, { color: colors.text }]}>
                {pausedReason}
              </Text>
              <View style={styles.bannerActions}>
                <Button
                  title="Resume queue"
                  kind="primary"
                  compact
                  busy={busy}
                  icon="play.fill"
                  onPress={() => runAction({ action: 'resume' })}
                />
                {isQuotaPaused && !pausedObj.proceedTried ? (
                  <Button
                    title="Use remaining quota"
                    kind="secondary"
                    compact
                    disabled={busy}
                    onPress={() => runAction({ action: 'resume', proceedWithNearQuota: true })}
                  />
                ) : null}
                {switchAlt && queue[0] ? (
                  <Button
                    title={`Switch to ${agentName(switchAlt)}`}
                    kind="secondary"
                    compact
                    disabled={busy}
                    onPress={() => runAction({ action: 'switch_provider', id: queue[0].id, provider: switchAlt })}
                  />
                ) : null}
              </View>
            </Card>
          ) : null}

          {!queue.length ? (
            <Empty
              icon="tray"
              title="Nothing is queued"
              text="Messages sent while a run is working appear here so you can read, edit, or reorder them."
            />
          ) : (
            queue.map((item, index) => {
              const editing = editingId === item.id;
              const provider = item.provider || '';
              const mName = item.model ? modelName(provider, item.model) : '';
              const effortLabel = item.effort ? `${EFFORT_NAMES[item.effort] || item.effort} effort` : '';
              const metaParts = [
                provider ? agentName(provider) : '',
                mName,
                effortLabel,
                accessText(item.mode, item.approvalPolicy),
                item.movedFrom ? `Moved from ${agentName(item.movedFrom)}` : '',
              ].filter(Boolean);

              if (editing) {
                const pRows = modelsFor(editProvider);
                const selectedRow = pRows.find(row => modelId(row) === editModel);
                const supportedEfforts = effortsOf(selectedRow);
                const agentChoices = eligibleAgents.includes(editProvider as any)
                  ? eligibleAgents
                  : [editProvider, ...eligibleAgents].filter(Boolean);
                const providerChanged = Boolean(editProvider && item.provider && editProvider !== item.provider);
                const modelChanged = (editModel || null) !== (item.model || null);

                return (
                  <Card key={item.id} style={styles.itemCard}>
                    <View style={styles.itemHead}>
                      <View style={[styles.posBadge, { backgroundColor: colors.accentBg }]}>
                        <Text style={[styles.posText, { color: colors.accent }]}>{index + 1}</Text>
                      </View>
                      <Text style={[styles.editingLabel, { color: colors.textStrong }]}>Edit queued prompt</Text>
                    </View>

                    <TextInput
                      value={draftText}
                      onChangeText={setDraftText}
                      multiline
                      autoFocus
                      placeholder="Message"
                      placeholderTextColor={colors.muted}
                      maxLength={100000}
                      accessibilityLabel="Edit queued message"
                      style={[
                        styles.editor,
                        {
                          color: colors.textStrong,
                          backgroundColor: colors.input,
                          borderColor: colors.borderStrong,
                        },
                      ]}
                    />

                    {agentChoices.length > 0 ? (
                      <View style={styles.editSection}>
                        <Label style={styles.editLabel}>Agent</Label>
                        <View style={styles.pillRow}>
                          {agentChoices.map(prov => {
                            const selected = editProvider === prov;
                            const note = charged(prov) ? ' · API' : '';
                            return (
                              <Pressable
                                key={prov}
                                accessibilityRole="button"
                                disabled={busy}
                                onPress={() => {
                                  Haptics.selectionAsync().catch(() => {});
                                  setEditProvider(prov);
                                  if (prov === item.provider) {
                                    setEditModel(item.model || '');
                                    setEditEffort(item.effort || '');
                                  } else {
                                    setEditModel('');
                                    setEditEffort('');
                                  }
                                }}
                                style={[
                                  styles.choiceChip,
                                  {
                                    backgroundColor: selected ? colors.accentBg : colors.strong,
                                    borderColor: selected ? colors.accent : colors.border,
                                  },
                                ]}
                              >
                                <AgentMark provider={prov} size={8} />
                                <Text style={[styles.choiceText, { color: selected ? colors.accent : colors.textStrong }]}>
                                  {agentName(prov)}{note}
                                </Text>
                              </Pressable>
                            );
                          })}
                        </View>
                      </View>
                    ) : null}

                    <View style={styles.editSection}>
                      <Label style={styles.editLabel}>Model</Label>
                      <View style={styles.pillRow}>
                        <Pressable
                          accessibilityRole="button"
                          disabled={busy}
                          onPress={() => {
                            Haptics.selectionAsync().catch(() => {});
                            setEditModel('');
                            setEditEffort('');
                          }}
                          style={[
                            styles.choiceChip,
                            {
                              backgroundColor: !editModel ? colors.accentBg : colors.strong,
                              borderColor: !editModel ? colors.accent : colors.border,
                            },
                          ]}
                        >
                          <Text style={[styles.choiceText, { color: !editModel ? colors.accent : colors.textStrong }]}>
                            Default
                          </Text>
                        </Pressable>
                        {pRows.map(row => {
                          const id = modelId(row);
                          const selected = editModel === id;
                          return (
                            <Pressable
                              key={id}
                              accessibilityRole="button"
                              disabled={busy}
                              onPress={() => {
                                Haptics.selectionAsync().catch(() => {});
                                setEditModel(id);
                                const nextEfforts = effortsOf(row);
                                if (editEffort && !nextEfforts.includes(editEffort)) setEditEffort('');
                              }}
                              style={[
                                styles.choiceChip,
                                {
                                  backgroundColor: selected ? colors.accentBg : colors.strong,
                                  borderColor: selected ? colors.accent : colors.border,
                                },
                              ]}
                            >
                              <Text style={[styles.choiceText, { color: selected ? colors.accent : colors.textStrong }]}>
                                {modelLabel(row)}
                              </Text>
                            </Pressable>
                          );
                        })}
                        {editModel && !pRows.some(r => modelId(r) === editModel) ? (
                          <View style={[styles.choiceChip, { backgroundColor: colors.accentBg, borderColor: colors.accent }]}>
                            <Text style={[styles.choiceText, { color: colors.accent }]}>{editModel}</Text>
                          </View>
                        ) : null}
                      </View>
                    </View>

                    {supportedEfforts.length > 0 ? (
                      <View style={styles.editSection}>
                        <Label style={styles.editLabel}>Effort</Label>
                        <View style={styles.pillRow}>
                          <Pressable
                            accessibilityRole="button"
                            disabled={busy}
                            onPress={() => {
                              Haptics.selectionAsync().catch(() => {});
                              setEditEffort('');
                            }}
                            style={[
                              styles.choiceChip,
                              {
                                backgroundColor: !editEffort ? colors.accentBg : colors.strong,
                                borderColor: !editEffort ? colors.accent : colors.border,
                              },
                            ]}
                          >
                            <Text style={[styles.choiceText, { color: !editEffort ? colors.accent : colors.textStrong }]}>
                              Default
                            </Text>
                          </Pressable>
                          {supportedEfforts.map(level => {
                            const selected = editEffort === level;
                            return (
                              <Pressable
                                key={level}
                                accessibilityRole="button"
                                disabled={busy}
                                onPress={() => {
                                  Haptics.selectionAsync().catch(() => {});
                                  setEditEffort(level);
                                }}
                                style={[
                                  styles.choiceChip,
                                  {
                                    backgroundColor: selected ? colors.accentBg : colors.strong,
                                    borderColor: selected ? colors.accent : colors.border,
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

                    {item.routing && (providerChanged || modelChanged) ? (
                      <Text style={[styles.routingHint, { color: colors.muted }]}>
                        Choosing an agent or model takes this prompt off automatic routing.
                      </Text>
                    ) : null}

                    <View style={styles.editActions}>
                      <Button
                        title="Cancel"
                        kind="secondary"
                        compact
                        disabled={busy}
                        style={styles.flexBtn}
                        onPress={() => setEditingId(null)}
                      />
                      <Button
                        title="Save"
                        kind="primary"
                        compact
                        busy={busy}
                        disabled={!draftText.trim()}
                        style={styles.flexBtn}
                        onPress={() => saveEdit(item)}
                      />
                    </View>
                  </Card>
                );
              }

              return (
                <Card key={item.id} style={styles.itemCard}>
                  <View style={styles.itemHead}>
                    <View style={[styles.posBadge, { backgroundColor: colors.strong }]}>
                      <Text style={[styles.posText, { color: colors.textStrong }]}>{index + 1}</Text>
                    </View>
                    {provider ? <AgentMark provider={provider} size={8} /> : null}
                    <Text style={[styles.metaLine, { color: colors.muted }]} numberOfLines={2}>
                      {metaParts.join(' · ') || 'Queued'}
                    </Text>
                  </View>

                  <Text selectable style={[styles.promptText, { color: colors.textStrong }]}>
                    {item.text}
                  </Text>

                  {item.routing?.reason ? (
                    <Text style={[styles.noteLine, { color: colors.muted }]}>
                      Routing · {item.routing.reason}
                    </Text>
                  ) : null}

                  {item.attachments?.length ? (
                    <Text style={[styles.noteLine, { color: colors.muted }]}>
                      📎 {item.attachments.map(att => att.name).join(', ')}
                    </Text>
                  ) : null}

                  {item.author?.name ? (
                    <Text style={[styles.noteLine, { color: colors.muted }]}>
                      From {item.author.name}
                    </Text>
                  ) : null}

                  <View style={[styles.rowActions, { borderTopColor: colors.border }]}>
                    <View style={styles.moveGroup}>
                      {index > 0 ? (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={`Move prompt ${index + 1} up`}
                          disabled={busy}
                          onPress={() => {
                            Haptics.selectionAsync().catch(() => {});
                            runAction({ action: 'move', id: item.id, index: index - 1 });
                          }}
                          hitSlop={6}
                          style={[styles.actionBtn, { backgroundColor: colors.strong, opacity: busy ? 0.5 : 1 }]}
                        >
                          <Icon name="arrow.up" size={13} color={colors.textStrong} weight="semibold" />
                          <Text style={[styles.actionText, { color: colors.textStrong }]}>Up</Text>
                        </Pressable>
                      ) : null}
                      {index < queue.length - 1 ? (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={`Move prompt ${index + 1} down`}
                          disabled={busy}
                          onPress={() => {
                            Haptics.selectionAsync().catch(() => {});
                            runAction({ action: 'move', id: item.id, index: index + 1 });
                          }}
                          hitSlop={6}
                          style={[styles.actionBtn, { backgroundColor: colors.strong, opacity: busy ? 0.5 : 1 }]}
                        >
                          <Icon name="arrow.down" size={13} color={colors.textStrong} weight="semibold" />
                          <Text style={[styles.actionText, { color: colors.textStrong }]}>Down</Text>
                        </Pressable>
                      ) : null}
                    </View>

                    <View style={styles.editGroup}>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`Edit queued prompt ${index + 1}`}
                        disabled={busy}
                        onPress={() => startEdit(item)}
                        hitSlop={6}
                        style={[styles.actionBtn, { backgroundColor: colors.strong, opacity: busy ? 0.5 : 1 }]}
                      >
                        <Icon name="pencil" size={13} color={colors.textStrong} weight="semibold" />
                        <Text style={[styles.actionText, { color: colors.textStrong }]}>Edit</Text>
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`Remove queued prompt ${index + 1}`}
                        disabled={busy}
                        onPress={() => {
                          Haptics.selectionAsync().catch(() => {});
                          runAction({ action: 'remove', id: item.id }, queue.length === 1);
                        }}
                        hitSlop={6}
                        style={[styles.actionBtn, { backgroundColor: colors.dangerBg, opacity: busy ? 0.5 : 1 }]}
                      >
                        {busy ? (
                          <ActivityIndicator size="small" color={colors.danger} />
                        ) : (
                          <Icon name="trash" size={13} color={colors.danger} weight="semibold" />
                        )}
                        <Text style={[styles.actionText, { color: colors.danger }]}>Remove</Text>
                      </Pressable>
                    </View>
                  </View>
                </Card>
              );
            })
          )}
        </ScrollView>
      </KeyboardAvoidingView>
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
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  headerBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
  },
  headerBtnText: { fontSize: 13, fontWeight: '700' },
  doneBtn: { paddingHorizontal: 14, paddingVertical: 7, borderRadius: 999 },
  doneText: { fontSize: 14, fontWeight: '700' },
  body: { paddingHorizontal: 16, paddingTop: 16, gap: 14 },
  banner: { gap: 10 },
  bannerTop: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  bannerTitle: { fontSize: 15, fontWeight: '700' },
  bannerText: { fontSize: 14, lineHeight: 20 },
  bannerActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  itemCard: { gap: 12 },
  itemHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  posBadge: {
    minWidth: 24,
    height: 24,
    borderRadius: 8,
    paddingHorizontal: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  posText: { fontSize: 12, fontWeight: '800', fontVariant: ['tabular-nums'], fontFamily: mono },
  metaLine: { flex: 1, fontSize: 12, fontWeight: '600', lineHeight: 16 },
  promptText: { fontSize: 16, lineHeight: 22 },
  noteLine: { fontSize: 12, lineHeight: 17 },
  rowActions: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  moveGroup: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  editGroup: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  actionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 10,
  },
  actionText: { fontSize: 13, fontWeight: '600' },
  editingLabel: { fontSize: 15, fontWeight: '700' },
  editor: {
    borderRadius: 14,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 16,
    lineHeight: 22,
    minHeight: 96,
    maxHeight: 220,
    textAlignVertical: 'top',
  },
  editSection: { gap: 8 },
  editLabel: { marginLeft: 2 },
  pillRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  choiceChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 10,
    borderWidth: 1,
  },
  choiceText: { fontSize: 13, fontWeight: '600' },
  routingHint: { fontSize: 12, lineHeight: 17 },
  editActions: { flexDirection: 'row', gap: 10, paddingTop: 4 },
  flexBtn: { flex: 1 },
});
