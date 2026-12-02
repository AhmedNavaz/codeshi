// Modal sheet to start a new parallel task in any workspace (POST /api/tasks).
import * as Haptics from 'expo-haptics';
import { useEffect, useState } from 'react';
import {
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

import { AgentMark, Button, Icon, Label } from '@/components/ui';
import { api } from '@/relay/connection';
import { AGENTS, agentName, type Project } from '@/relay/types';
import { useCodeshi } from '@/state/codeshi';
import { useColors } from '@/theme';

type Props = {
  visible: boolean;
  onClose(): void;
  projects: Project[];
  initialProjectId?: string | null;
  lockProject?: boolean;
  onCreated(projectId: string, taskId: string): void;
};

export function NewTaskSheet({ visible, onClose, projects, initialProjectId, lockProject = false, onCreated }: Props) {
  const colors = useColors();
  const { providers, accounts, loadAgents } = useCodeshi();
  const [projectId, setProjectId] = useState<string>(initialProjectId || projects[0]?.id || '');
  const [prompt, setPrompt] = useState('');
  const [title, setTitle] = useState('');
  const [provider, setProvider] = useState<string>('auto');
  const [mode, setMode] = useState<'edit' | 'read'>('edit');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!visible) return;
    setProjectId(current => initialProjectId || (projects.some(p => p.id === current) ? current : projects[0]?.id || ''));
    loadAgents(initialProjectId || projects[0]?.id || null);
  }, [visible, initialProjectId, projects, loadAgents]);

  const availableAgents = AGENTS.filter(name => providers[name]?.available || accounts[name]?.available || accounts[name]?.installed);
  const chosenProvider = provider === 'auto' ? (availableAgents[0] || 'claude') : provider;
  const selectedProject = projects.find(item => item.id === projectId) || projects[0] || null;

  async function submit() {
    const text = prompt.trim();
    if (!text || !selectedProject || submitting) return;
    setSubmitting(true);
    try {
      const body: Record<string, unknown> = {
        text,
        ...(title.trim() ? { title: title.trim() } : {}),
        provider: chosenProvider,
        mode,
        approvalPolicy: 'ask',
      };
      const created = await api('/api/tasks', { project: selectedProject.id, body });
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      setPrompt('');
      setTitle('');
      onClose();
      const taskId = created?.id || created?.task?.id;
      if (taskId) onCreated(selectedProject.id, taskId);
    } catch (failure: any) {
      Alert.alert('Couldn’t start task', failure?.message || 'Try again.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <KeyboardAvoidingView style={[styles.root, { backgroundColor: colors.bg }]} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={[styles.header, { borderBottomColor: colors.border }]}>
          <Pressable accessibilityRole="button" onPress={onClose} hitSlop={10}>
            <Text style={[styles.cancel, { color: colors.muted }]}>Cancel</Text>
          </Pressable>
          <Text style={[styles.headerTitle, { color: colors.textStrong }]}>New task</Text>
          <Pressable
            accessibilityRole="button"
            disabled={!prompt.trim() || !selectedProject || submitting}
            onPress={submit}
            hitSlop={10}>
            <Text style={[styles.startLink, { color: prompt.trim() && selectedProject && !submitting ? colors.accent : colors.faint }]}>
              {submitting ? 'Starting…' : 'Start'}
            </Text>
          </Pressable>
        </View>

        <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
          {!lockProject && projects.length > 0 ? (
            <View style={styles.field}>
              <Label style={styles.label}>Workspace</Label>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
                {projects.map(item => {
                  const active = item.id === selectedProject?.id;
                  return (
                    <Pressable
                      key={item.id}
                      accessibilityRole="button"
                      accessibilityState={{ selected: active }}
                      onPress={() => setProjectId(item.id)}
                      style={[styles.chip, { backgroundColor: active ? colors.accent : colors.raised, borderColor: active ? colors.accent : colors.border }]}>
                      <Icon name="folder.fill" size={13} color={active ? colors.onAccent : colors.muted} />
                      <Text style={[styles.chipText, { color: active ? colors.onAccent : colors.textStrong }]} numberOfLines={1}>
                        {item.name}
                      </Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
            </View>
          ) : selectedProject ? (
            <View style={[styles.lockedWs, { backgroundColor: colors.raised, borderColor: colors.border }]}>
              <Icon name="folder.fill" size={15} color={colors.accent} />
              <Text style={[styles.lockedWsText, { color: colors.textStrong }]}>{selectedProject.name}</Text>
            </View>
          ) : null}

          <View style={styles.field}>
            <Label style={styles.label}>What should the agent work on?</Label>
            <TextInput
              value={prompt}
              onChangeText={setPrompt}
              placeholder="Describe the task clearly. It runs in its own isolated copy beside your main chat."
              placeholderTextColor={colors.muted}
              multiline
              autoFocus
              textAlignVertical="top"
              style={[styles.promptInput, { backgroundColor: colors.input, borderColor: colors.border, color: colors.textStrong }]}
            />
          </View>

          <View style={styles.field}>
            <Label style={styles.label}>Short title (optional)</Label>
            <TextInput
              value={title}
              onChangeText={setTitle}
              placeholder="e.g. Fix checkout rounding"
              placeholderTextColor={colors.muted}
              style={[styles.titleInput, { backgroundColor: colors.input, borderColor: colors.border, color: colors.textStrong }]}
              maxLength={120}
            />
          </View>

          <View style={styles.field}>
            <Label style={styles.label}>Agent</Label>
            <View style={styles.rowWrap}>
              {(['auto', ...(availableAgents.length ? availableAgents : AGENTS)] as string[]).map(item => {
                const active = provider === item;
                return (
                  <Pressable
                    key={item}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    onPress={() => setProvider(item)}
                    style={[styles.chip, { backgroundColor: active ? colors.accentBg : colors.raised, borderColor: active ? colors.accent : colors.border }]}>
                    {item === 'auto' ? <Icon name="sparkles" size={13} color={active ? colors.accent : colors.muted} /> : <AgentMark provider={item} size={8} />}
                    <Text style={[styles.chipText, { color: active ? colors.accent : colors.textStrong }]}>
                      {item === 'auto' ? 'Default' : agentName(item)}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>

          <View style={styles.field}>
            <Label style={styles.label}>Access</Label>
            <View style={styles.rowWrap}>
              {([['edit', 'Can edit (asks first)'], ['read', 'Read only']] as const).map(([value, label]) => {
                const active = mode === value;
                return (
                  <Pressable
                    key={value}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    onPress={() => setMode(value)}
                    style={[styles.chip, { backgroundColor: active ? colors.accentBg : colors.raised, borderColor: active ? colors.accent : colors.border }]}>
                    <Text style={[styles.chipText, { color: active ? colors.accent : colors.textStrong }]}>{label}</Text>
                  </Pressable>
                );
              })}
            </View>
          </View>

          <Button
            title="Start task"
            kind="primary"
            icon="play.fill"
            busy={submitting}
            disabled={!prompt.trim() || !selectedProject}
            onPress={submit}
            style={styles.submit}
          />
        </ScrollView>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 18, paddingVertical: 14, borderBottomWidth: StyleSheet.hairlineWidth },
  headerTitle: { fontSize: 17, fontWeight: '700' },
  cancel: { fontSize: 16 },
  startLink: { fontSize: 16, fontWeight: '700' },
  body: { padding: 16, gap: 18, paddingBottom: 40 },
  field: { gap: 8 },
  label: { marginLeft: 4 },
  chips: { gap: 8 },
  rowWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 6, borderRadius: 999, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 13, paddingVertical: 8 },
  chipText: { fontSize: 14, fontWeight: '600', maxWidth: 180 },
  lockedWs: { flexDirection: 'row', alignItems: 'center', gap: 8, alignSelf: 'flex-start', borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 12, paddingVertical: 8 },
  lockedWsText: { fontSize: 14, fontWeight: '600' },
  promptInput: { minHeight: 116, borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, padding: 14, fontSize: 16, lineHeight: 22 },
  titleInput: { borderRadius: 14, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 14, paddingVertical: 11, fontSize: 15 },
  submit: { marginTop: 4 },
});
