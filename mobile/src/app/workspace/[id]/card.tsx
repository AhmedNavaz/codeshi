// A Plan card's details: its title, description, agent and Done means checklist, edited in full; what it waits for; its
// answer and comments; and what you can do from its column: run it, stop it, accept it or send it back.
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActionSheetIOS, Alert, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { Markdown } from '@/components/markdown';
import { Page } from '@/components/screen';
import { AgentMark, Button, Group, Icon, Row } from '@/components/ui';
import { api } from '@/relay/connection';
import { AGENTS, agentName, executionRevision } from '@/relay/types';
import { useCodeshi } from '@/state/codeshi';
import { act, useLoad } from '@/state/load';
import { useColors } from '@/theme';
import { type BoardCard, COLUMN_NAMES } from '@/components/plan';


type Draft = { title: string; notes: string; provider: string | null; checks: { text: string; done: boolean }[]; column: 'backlog' | 'ready' };

export default function CardScreen() {
  const { id, card: cardId } = useLocalSearchParams<{ id: string; card: string }>();
  const router = useRouter();
  const colors = useColors();
  const { providers } = useCodeshi();
  const creating = cardId === 'new';
  const { data, error, loading, refresh } = useLoad(() => api('/api/board', { project: id }), `board:${id}`, { live: !creating });
  const card: BoardCard | null = creating ? null : (data?.cards || []).find((item: BoardCard) => item.id === cardId) || null;
  const cards: BoardCard[] = data?.cards || [];
  const [draft, setDraft] = useState<Draft | null>(creating ? { title: '', notes: '', provider: null, checks: [], column: 'backlog' } : null);
  const [newCheck, setNewCheck] = useState('');
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState('');
  const answer = useLoad(() => (card?.result || card?.column === 'review' || card?.column === 'done' ? api(`/api/board/cards/${cardId}/answer`, { project: id }) : Promise.resolve(null)), `answer:${cardId}:${card?.column}`, { live: false });
  const comments = useLoad(() => (card?.commentCount ? api(`/api/board/cards/${cardId}/comments`, { project: id }) : Promise.resolve({ comments: [] })), `comments:${cardId}:${card?.commentCount || 0}`, { live: false });
  // Editing starts from the card as it is, and saving says if it changed meanwhile.
  useEffect(() => { if (card && !draft) setDraft({ title: card.title, notes: card.notes || '', provider: card.agent?.provider || null, checks: card.checks || [], column: card.column === 'ready' ? 'ready' : 'backlog' }); }, [card, draft]);
  const editable = creating || (card && card.column !== 'doing');
  const changed = Boolean(card && draft && (draft.title !== card.title || draft.notes !== (card.notes || '') || draft.provider !== (card.agent?.provider || null) || JSON.stringify(draft.checks) !== JSON.stringify(card.checks || [])));
  const run = async (label: string, work: () => Promise<unknown>, after?: (value: any) => void) => {
    setBusy(label); const value = await act(work, refresh); setBusy(''); if (value) after?.(value);
  };
  const fields = () => ({ title: draft!.title.trim(), notes: draft!.notes, agent: draft!.provider ? { provider: draft!.provider } : null, checks: draft!.checks });
  const save = () => {
    if (!draft?.title.trim()) { Alert.alert('Give the card a title'); return; }
    if (creating) run('save', () => api('/api/board/cards', { project: id, body: { ...fields(), column: draft.column } }), () => router.back());
    else run('save', () => api(`/api/board/cards/${cardId}/edit`, { project: id, body: { ...fields(), revision: card!.revision } }), () => setDraft(null));
  };
  const chooseAgent = () => {
    const options = [...AGENTS.filter(provider => providers[provider]?.available !== false).map(provider => ({ label: agentName(provider), value: provider as string | null })), { label: 'No agent yet', value: null }];
    const pick = (index: number) => { if (options[index]) setDraft(current => current && { ...current, provider: options[index].value }); };
    if (Platform.OS === 'ios') ActionSheetIOS.showActionSheetWithOptions({ title: 'Agent for this card', options: [...options.map(option => option.label), 'Cancel'], cancelButtonIndex: options.length }, pick);
    else Alert.alert('Agent for this card', undefined, [...options.map((option, index) => ({ text: option.label, onPress: () => pick(index) })), { text: 'Cancel', style: 'cancel' as const }]);
  };
  const runCard = () => run('run', async () => {
    const c = await api('/api/conversation?tail=1', { project: id });
    return api('/api/board/run', { project: id, body: { ids: [cardId], executionRevision: executionRevision(c), billingConfirmed: false } });
  });
  const sendBack = () => Alert.prompt?.('Send back to Ready', 'Say what still needs doing. The agent gets it with the card.', [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Send back', onPress: (reason?: string) => run('back', () => api(`/api/board/cards/${cardId}/send-back`, { project: id, body: { reason: reason || '' } })) },
  ], 'plain-text');
  const remove = () => Alert.alert('Remove this card?', card?.title, [{ text: 'Cancel', style: 'cancel' }, { text: 'Remove', style: 'destructive', onPress: () => run('remove', () => api(`/api/board/cards/${cardId}/remove`, { project: id, body: {} }), () => router.back()) }]);
  const task = card?.taskState;
  const waitsFor = (card?.dependsOn || []).map(other => cards.find(item => item.id === other)?.title || 'A removed card');

  return (
    <>
      <Stack.Screen options={{
        title: creating ? 'New card' : card ? COLUMN_NAMES[card.column] : 'Card',
        headerRight: () => (editable && (creating || changed) ? <Button title="Save" kind="plain" compact busy={busy === 'save'} onPress={save} /> : undefined),
      }} />
      <Page loading={!creating && loading && !data} error={!creating && !data ? error : ''} refresh={creating ? undefined : refresh}>
        {draft && (creating || card) ? (
          <>
            <View style={[styles.box, { backgroundColor: colors.raised, borderColor: colors.border }]}>
              <TextInput value={draft.title} onChangeText={title => setDraft({ ...draft, title })} placeholder="Title" placeholderTextColor={colors.muted} editable={Boolean(editable)} maxLength={200}
                style={[styles.title, { color: colors.textStrong }]} accessibilityLabel="Title" multiline />
              <View style={[styles.rule, { backgroundColor: colors.border }]} />
              <TextInput value={draft.notes} onChangeText={notes => setDraft({ ...draft, notes })} placeholder="What should be done, and anything the agent should know" placeholderTextColor={colors.muted}
                editable={Boolean(editable)} multiline maxLength={20000} style={[styles.notes, { color: colors.text }]} accessibilityLabel="Description" />
            </View>
            {!editable ? <Text style={[styles.hint, { color: colors.muted }]}>An agent is working on this card. Stop it to change what it works from.</Text> : null}
            <Group title="Agent">
              <Row title={draft.provider ? agentName(draft.provider) : card?.auto ? 'Auto' : 'No agent yet'} detail={draft.provider ? 'At its default model and effort' : 'Choose one before it runs'} leading={<AgentMark provider={draft.provider} size={10} />}
                onPress={editable ? chooseAgent : undefined} last />
            </Group>
            <Group title="Done means" footer="What you’ll check before accepting it. The agent is told these too.">
              {draft.checks.map((check, index) => (
                <Row key={index} title={check.text} chevron={false}
                  leading={<Icon name={check.done ? 'checkmark.circle.fill' : 'circle'} size={18} color={check.done ? colors.success : colors.borderStrong} />}
                  onPress={() => setDraft({ ...draft, checks: draft.checks.map((item, at) => at === index ? { ...item, done: !item.done } : item) })}
                  onLongPress={editable ? () => setDraft({ ...draft, checks: draft.checks.filter((_, at) => at !== index) }) : undefined} />
              ))}
              {editable ? (
                <View style={styles.add}>
                  <TextInput value={newCheck} onChangeText={setNewCheck} placeholder="Add a check" placeholderTextColor={colors.muted} maxLength={300} returnKeyType="done"
                    onSubmitEditing={() => { if (newCheck.trim()) { setDraft({ ...draft, checks: [...draft.checks, { text: newCheck.trim(), done: false }] }); setNewCheck(''); } }}
                    style={[styles.addInput, { color: colors.textStrong }]} accessibilityLabel="Add a check" />
                </View>
              ) : null}
            </Group>
            {creating ? (
              <Group title="Column">
                {(['backlog', 'ready'] as const).map((column, index) => (
                  <Row key={column} title={COLUMN_NAMES[column]} chevron={false} last={index === 1} onPress={() => setDraft({ ...draft, column })}
                    side={draft.column === column ? <Icon name="checkmark" size={16} color={colors.accent} weight="semibold" /> : undefined} />
                ))}
              </Group>
            ) : null}
            {waitsFor.length ? <Group title="Waits for">{waitsFor.map((title, index) => <Row key={index} title={title} leading={<Icon name="arrow.turn.down.right" size={14} />} last={index === waitsFor.length - 1} />)}</Group> : null}
            {card ? (
              <View style={styles.actions}>
                {card.column === 'ready' ? <Button title="Run" kind="primary" icon="play.fill" busy={busy === 'run'} disabled={changed} onPress={runCard} /> : null}
                {card.column === 'backlog' ? <Button title="Move to Ready" busy={busy === 'move'} onPress={() => run('move', () => api(`/api/board/cards/${cardId}/move`, { project: id, body: { column: 'ready' } }))} /> : null}
                {card.column === 'ready' ? <Button title="Move to Backlog" busy={busy === 'move'} onPress={() => run('move', () => api(`/api/board/cards/${cardId}/move`, { project: id, body: { column: 'backlog' } }))} /> : null}
                {card.column === 'doing' ? <Button title="Stop" kind="danger" icon="stop.fill" busy={busy === 'stop'} onPress={() => run('stop', () => api(`/api/board/cards/${cardId}/stop`, { project: id, body: {} }))} /> : null}
                {card.column === 'review' && task?.hasWorktree ? <Button title="Review and merge" kind="primary" onPress={() => router.push({ pathname: '/workspace/[id]/review', params: { id, task: task.id } })} /> : null}
                {card.column === 'review' ? <Button title="Accept" kind={task?.hasWorktree ? 'secondary' : 'primary'} icon="checkmark" busy={busy === 'accept'} onPress={() => run('accept', () => api(`/api/board/cards/${cardId}/accept`, { project: id, body: {} }))} /> : null}
                {card.column === 'review' && Platform.OS === 'ios' ? <Button title="Send back" busy={busy === 'back'} onPress={sendBack} /> : null}
                {card.column === 'done' ? <Button title="Reopen in Ready" busy={busy === 'move'} onPress={() => run('move', () => api(`/api/board/cards/${cardId}/move`, { project: id, body: { column: 'ready' } }))} /> : null}
                {task?.conversationId ? <Button title="Open its chat" kind="plain" onPress={() => router.push({ pathname: '/workspace/[id]', params: { id, task: task.id } })} /> : null}
              </View>
            ) : null}
            {answer.data?.text || answer.data?.answer ? (
              <Group title="Answer">
                <View style={styles.answer}><Markdown text={String(answer.data.text || answer.data.answer)} /></View>
              </Group>
            ) : card?.result?.summary ? <Group title="Result"><View style={styles.answer}><Markdown text={card.result.summary} /></View></Group> : null}
            {card ? (
              <Group title={`Comments${comments.data?.comments?.length ? ` · ${comments.data.comments.length}` : ''}`}>
                {(comments.data?.comments || []).map((item: any, index: number) => (
                  <Row key={item.id || index} title={item.by?.kind === 'agent' ? `${agentName(item.by.provider)}${item.accepted ? '' : ' · waits for you'}` : 'You'} detail={item.text} lines={6} chevron={false} />
                ))}
                <View style={styles.add}>
                  <TextInput value={comment} onChangeText={setComment} placeholder="Add a comment" placeholderTextColor={colors.muted} multiline maxLength={4000} style={[styles.addInput, { color: colors.textStrong }]} accessibilityLabel="Add a comment" />
                  {comment.trim() ? <Button title="Add" kind="plain" compact busy={busy === 'comment'} onPress={() => run('comment', () => api(`/api/board/cards/${cardId}/comment`, { project: id, body: { text: comment.trim() } }), () => { setComment(''); comments.refresh(); })} /> : null}
                </View>
              </Group>
            ) : null}
            {card && card.column !== 'doing' ? (
              <Pressable accessibilityRole="button" onPress={remove} style={styles.remove}><Text style={{ color: colors.danger, fontSize: 16 }}>Remove card</Text></Pressable>
            ) : null}
          </>
        ) : null}
      </Page>
    </>
  );
}

const styles = StyleSheet.create({
  box: { marginHorizontal: 16, marginBottom: 10, borderRadius: 14, borderWidth: StyleSheet.hairlineWidth },
  title: { fontSize: 19, fontWeight: '700', paddingHorizontal: 14, paddingTop: 12, paddingBottom: 10 },
  rule: { height: StyleSheet.hairlineWidth, marginLeft: 14 },
  notes: { fontSize: 16, lineHeight: 22, minHeight: 90, paddingHorizontal: 14, paddingTop: 10, paddingBottom: 12, textAlignVertical: 'top' },
  hint: { fontSize: 13, marginHorizontal: 32, marginBottom: 16 },
  add: { flexDirection: 'row', alignItems: 'center', paddingLeft: 16, paddingRight: 10, minHeight: 48 },
  addInput: { flex: 1, fontSize: 16, paddingVertical: 10 },
  actions: { marginHorizontal: 16, gap: 10, marginBottom: 26 },
  answer: { padding: 14 },
  remove: { alignSelf: 'center', padding: 10 },
});
