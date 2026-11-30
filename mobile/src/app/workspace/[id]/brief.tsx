// Brief: what every agent in this workspace is told. Memory (conventions, decisions, working fixes and failed approaches),
// with Keep on what Codeshi suggests; the skills turned on; and the task limits.
import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { ActionSheetIOS, Alert, Platform, StyleSheet, TextInput, View } from 'react-native';

import { Page } from '@/components/screen';
import { Button, Group, Icon, Row } from '@/components/ui';
import { api } from '@/relay/connection';
import { act, useLoad } from '@/state/load';
import { useColors } from '@/theme';

type Memory = { id: string; kind: string; text: string; status: string; folderId?: string | null; stale?: boolean; needsRecheck?: boolean };
type Suggestion = { key: string; kind: string; text: string; folderId?: string | null };
const KINDS: Record<string, string> = { convention: 'Convention', decision: 'Decision', solution: 'Working fix', 'failed-approach': 'Failed approach' };

export default function Brief() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const colors = useColors();
  const memory = useLoad(() => api('/api/memory', { project: id }), `memory:${id}`);
  const skills = useLoad(() => api('/api/skills', { project: id }), `skills:${id}`, { live: false });
  const budget = useLoad(() => api('/api/budget', { project: id }), `budget:${id}`, { live: false });
  const [text, setText] = useState('');
  const [kind, setKind] = useState('convention');
  // Memory belongs to the workspace, so its changes go through the Workspace chat.
  const change = async (body: object) => act(async () => {
    const c = await api('/api/conversation?tail=1', { project: id });
    return api(`/api/conversations/${c.id}/memory`, { project: id, body });
  }, memory.refresh);
  const entries: Memory[] = (memory.data?.entries || []).filter((entry: Memory) => entry.status === 'active');
  const suggestions: Suggestion[] = memory.data?.suggestions || [];
  const menu = (entry: Memory) => {
    const options = [{ label: 'Retire', run: () => change({ action: 'retire', id: entry.id }) }, { label: 'Remove', run: () => change({ action: 'remove', id: entry.id }) }];
    if (Platform.OS === 'ios') ActionSheetIOS.showActionSheetWithOptions({ title: KINDS[entry.kind], message: entry.text, options: [...options.map(option => option.label), 'Cancel'], cancelButtonIndex: 2, destructiveButtonIndex: 1 }, index => options[index]?.run());
    else Alert.alert(KINDS[entry.kind], entry.text, [...options.map(option => ({ text: option.label, onPress: option.run })), { text: 'Cancel', style: 'cancel' as const }]);
  };
  const pickKind = () => {
    const keys = Object.keys(KINDS);
    if (Platform.OS === 'ios') ActionSheetIOS.showActionSheetWithOptions({ title: 'Kind of memory', options: [...keys.map(key => KINDS[key]), 'Cancel'], cancelButtonIndex: keys.length }, index => { if (keys[index]) setKind(keys[index]); });
  };
  const limits = budget.data?.policy;
  const enabled: string[] = skills.data?.enabled || [];
  const available: { name: string; description?: string; folder: string }[] = skills.data?.available || [];
  return (
    <Page loading={memory.loading && !memory.data} error={!memory.data ? memory.error : ''} refresh={async () => { await Promise.all([memory.refresh(), skills.refresh(), budget.refresh()]); }}>
      {suggestions.length ? (
        <Group title="Suggested" footer="Codeshi noticed these, with no model. Nothing is kept until you choose Keep.">
          {suggestions.map((item, index) => (
            <Row key={item.key} title={item.text} lines={4} detail={KINDS[item.kind]} chevron={false} last={index === suggestions.length - 1}
              side={<View style={styles.pair}><Button title="Keep" compact kind="plain" onPress={() => change({ action: 'add', kind: item.kind, text: item.text, folderId: item.folderId || null, suggestion: item.key })} /><Button title="Dismiss" compact kind="plain" onPress={() => change({ action: 'dismiss', key: item.key })} /></View>} />
          ))}
        </Group>
      ) : null}
      <Group title={`Memory · ${entries.length}`} footer="Every agent in this workspace is told these. Hold one to retire or remove it.">
        {entries.map(entry => (
          <Row key={entry.id} title={entry.text} lines={4} detail={[KINDS[entry.kind], entry.needsRecheck || entry.stale ? 'Needs recheck' : ''].filter(Boolean).join(' · ')}
            leading={<Icon name={entry.kind === 'failed-approach' ? 'xmark.circle' : entry.kind === 'solution' ? 'wrench.and.screwdriver' : entry.kind === 'decision' ? 'checkmark.seal' : 'text.book.closed'} size={15} />}
            chevron={false} onLongPress={() => menu(entry)} />
        ))}
        <View style={styles.add}>
          <TextInput value={text} onChangeText={setText} placeholder="Remember that…" placeholderTextColor={colors.muted} multiline maxLength={2000} style={[styles.input, { color: colors.textStrong }]} accessibilityLabel="New memory" />
          {text.trim() ? <Button title={KINDS[kind]} compact kind="plain" onPress={pickKind} /> : null}
          {text.trim() ? <Button title="Add" compact kind="plain" onPress={async () => { if (await change({ action: 'add', kind, text: text.trim() })) setText(''); }} /> : null}
        </View>
      </Group>
      <Group title="Skills" footer="Turn skills on or off for this workspace on the computer.">
        {available.length ? available.map((skill, index) => (
          <Row key={skill.folder} title={skill.name} detail={skill.description} lines={2} chevron={false} last={index === available.length - 1}
            side={enabled.includes(skill.folder) || enabled.includes(skill.name) ? <Icon name="checkmark" size={15} color={colors.accent} weight="semibold" /> : undefined} />
        )) : <Row title="No skills here yet" chevron={false} last />}
      </Group>
      {limits ? (
        <Group title="Task limits" footer="Raise or change limits on the computer.">
          <Row title="Tasks at once" side={String(limits.maxConcurrent ?? 'No limit')} chevron={false} />
          <Row title="Working time per task" side={limits.maxWorkingMinutes ? `${limits.maxWorkingMinutes} min` : 'No limit'} chevron={false} />
          <Row title="Tokens per task" side={limits.maxTokens ? Number(limits.maxTokens).toLocaleString() : 'No limit'} chevron={false} />
          <Row title="Retries" side={String(limits.maxRetries ?? '—')} chevron={false} last />
        </Group>
      ) : null}
    </Page>
  );
}

const styles = StyleSheet.create({
  pair: { flexDirection: 'row' },
  add: { flexDirection: 'row', alignItems: 'center', paddingLeft: 16, paddingRight: 6, minHeight: 48 },
  input: { flex: 1, fontSize: 16, paddingVertical: 10 },
});
