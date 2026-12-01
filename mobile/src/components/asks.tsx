// What needs you in a conversation, one thing at a time, above the message box: an approval with the exact command, an
// agent's questions, a handoff or a retry. Same words and the same requests as the phone page, so the computer's checks
// decide everything. Buttons on a new request wait half a second, so a tap meant for Send can't approve it.
import * as Haptics from 'expo-haptics';
import { type ComponentRef, type ReactNode, type RefObject, useRef, useState } from 'react';
import { ActionSheetIOS, Alert, Linking, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';

import { AgentMark, Button, Card } from '@/components/ui';
import { agentName, type Approval, type Question } from '@/relay/types';
import { mono, useColors } from '@/theme';

const ARM_MS = 500;
type Scroller = ComponentRef<typeof ScrollView>;
export const EFFORT_NAMES: Record<string, string> = { none: 'None', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'X-high', max: 'Max', ultra: 'Ultra' };

function Head({ provider, title, count }: { provider?: string; title: string; count?: string }) {
  const colors = useColors();
  return (
    <View style={styles.head}>
      <AgentMark provider={provider} size={10} />
      <Text style={[styles.title, { color: colors.textStrong }]} numberOfLines={2}>{title}</Text>
      {count ? <Text style={[styles.count, { color: colors.muted }]}>{count}</Text> : null}
    </View>
  );
}
// A card's text, options and details. A long question or several long options used to push the card's buttons below
// the screen, where nothing could scroll to them. The card can now shrink to the room above the keyboard and the home
// indicator: this part scrolls (its scroll bar flashes when there's more), and the buttons under it stay in view.
function Body({ children, scrollRef }: { children: ReactNode; scrollRef?: RefObject<Scroller | null> }) {
  const own = useRef<Scroller>(null), scroll = scrollRef || own, size = useRef({ view: 0, content: 0, flashed: false });
  const check = () => {
    const { view, content, flashed } = size.current;
    if (!flashed && view && content > view + 1) { size.current.flashed = true; scroll.current?.flashScrollIndicators(); }
  };
  return (
    <ScrollView ref={scroll} style={styles.body} contentContainerStyle={styles.bodyContent} keyboardShouldPersistTaps="handled" nestedScrollEnabled
      onLayout={event => { size.current.view = event.nativeEvent.layout.height; check(); }}
      onContentSizeChange={(_, height) => { size.current.content = height; check(); }}>
      {children}
    </ScrollView>
  );
}
function Code({ text }: { text: string }) {
  const colors = useColors();
  return (
    <ScrollView style={[styles.codeBox, { backgroundColor: colors.panel, borderColor: colors.border }]} nestedScrollEnabled>
      <Text selectable style={[styles.code, { color: colors.textStrong }]}>{text}</Text>
    </ScrollView>
  );
}

export function ApprovalCard({ item, total, answer }: { item: Approval; total: number; answer(allow: boolean, remember?: 'run' | 'workspace'): Promise<void> }) {
  const colors = useColors();
  const [busy, setBusy] = useState(false);
  const command = item.command || item.input?.command, target = item.input?.file_path || item.input?.path;
  const files = item.kind?.includes?.('fileChange') || target, access = item.kind === 'item/permissions/requestApproval';
  const title = `${agentName(item.provider)} ${command ? 'wants to run a command' : item.connector ? `wants to use ${item.connector}` : access ? 'wants more access' : files ? 'wants to change files' : 'needs your permission'}`;
  const [full, setFull] = useState(false);
  const go = async (allow: boolean, remember?: 'run' | 'workspace') => {
    setBusy(true);
    try { await answer(allow, remember); Haptics.notificationAsync(allow ? Haptics.NotificationFeedbackType.Success : Haptics.NotificationFeedbackType.Warning).catch(() => {}); }
    catch (error: any) { Alert.alert('Not sent', error?.message || 'Try again.'); }
    finally { setBusy(false); }
  };
  const moreWays = () => {
    if (!item.scope) return;
    const options = [`Allow for this run · ${item.scope.label}`, `Always allow in this workspace · ${item.scope.label}`];
    const pick = (index: number) => { if (index === 0) go(true, 'run'); if (index === 1) go(true, 'workspace'); };
    if (Platform.OS === 'ios') ActionSheetIOS.showActionSheetWithOptions({ options: [...options, 'Cancel'], cancelButtonIndex: 2, message: 'You can revoke “Always allow” in Workspace settings on the computer.' }, pick);
    else Alert.alert('More ways to allow', undefined, [{ text: options[0], onPress: () => pick(0) }, { text: options[1], onPress: () => pick(1) }, { text: 'Cancel', style: 'cancel' }]);
  };
  return (
    <Card tone="need" style={styles.ask}>
      <Head provider={item.provider} title={title} count={total > 1 ? `1 of ${total}` : undefined} />
      <Body>
        {item.title && item.title !== command ? <Text style={[styles.text, { color: colors.text }]}>{item.title}</Text> : null}
        {item.connector || access ? (item.details ? <Code text={item.details} /> : null)
          : command ? <Code text={String(command)} />
          : target ? <Code text={String(target)} />
          : !item.title ? <Text style={[styles.text, { color: colors.text }]}>{files ? 'Review the requested file changes before continuing.' : `Requested action: ${item.kind || 'tool use'}`}</Text> : null}
        {item.input && !command ? (
          <Pressable onPress={() => setFull(value => !value)} accessibilityRole="button"><Text style={[styles.link, { color: colors.accent }]}>{full ? 'Hide full request' : 'Full request'}</Text></Pressable>
        ) : null}
        {full && item.input ? <Code text={JSON.stringify(item.input, null, 2)} /> : null}
      </Body>
      <View style={styles.actions}>
        <Button title="Deny" onPress={() => go(false)} busy={busy} armDelay={ARM_MS} style={styles.flex} />
        <Button title="Approve" kind="primary" onPress={() => go(true)} busy={busy} armDelay={ARM_MS} style={styles.flex} />
      </View>
      {item.scope ? <Button title="More ways to allow" kind="plain" compact onPress={moreWays} disabled={busy} armDelay={ARM_MS} /> : null}
    </Card>
  );
}

// An agent's questions, one at a time. Choosing moves on; the last one sends. Skip lets the agent decide.
export function QuestionCard({ item, answer }: { item: Question; answer(result: string[][] | null): Promise<void> }) {
  const colors = useColors();
  const questions = item.questions || [];
  const [index, setIndex] = useState(0);
  const [picked, setPicked] = useState<string[][]>(() => questions.map(() => []));
  const [own, setOwn] = useState<string[]>(() => questions.map(() => ''));
  const [sending, setSending] = useState(false);
  const body = useRef<Scroller>(null);
  const values = (at: number) => [...picked[at], ...(own[at].trim() ? [own[at].trim()] : [])];
  const ready = questions.every((_, at) => values(at).length);
  const question = questions[index];
  if (!question) return null;
  const send = async (result: string[][] | null) => {
    setSending(true);
    try { await answer(result); } catch (error: any) { Alert.alert('Not sent', error?.message || 'Your answer could not be sent. Please try again.'); } finally { setSending(false); }
  };
  const choose = (label: string) => {
    const next = picked.map(list => [...list]);
    if (question.multiple) next[index] = next[index].includes(label) ? next[index].filter(value => value !== label) : [...next[index], label];
    else { next[index] = [label]; setOwn(current => current.map((value, at) => at === index ? '' : value)); }
    setPicked(next);
    if (!question.multiple) {
      const missing = questions.findIndex((_, at) => at !== index && !(next[at].length || own[at].trim()));
      if (missing >= 0) setIndex(missing);
    }
  };
  return (
    <Card tone="need" style={styles.ask}>
      <Head provider={item.provider} title={question.header || `${agentName(item.provider)} has a question`} count={questions.length > 1 ? `${index + 1} of ${questions.length}` : undefined} />
      <Body key={index} scrollRef={body}>
        <Text style={[styles.text, styles.strong, { color: colors.textStrong }]}>{question.question}</Text>
        {question.link ? <Pressable onPress={() => Linking.openURL(question.link!)}><Text style={[styles.link, { color: colors.accent }]}>Open {new URL(question.link).host}</Text></Pressable> : null}
        {(question.options || []).map(option => {
          const on = picked[index].includes(option.label);
          return (
            <Pressable key={option.label} accessibilityRole={question.multiple ? 'checkbox' : 'radio'} accessibilityState={{ checked: on }} onPress={() => choose(option.label)}
              style={[styles.option, { borderColor: on ? colors.accent : colors.border, backgroundColor: on ? colors.input : 'transparent' }]}>
              <View style={styles.optionHead}>
                <Text style={[styles.optionTitle, { color: colors.textStrong }]}>{option.label.replace(/\s*\(recommended\)\s*$/i, '') || option.label}</Text>
                {option.recommended ? <Text style={[styles.tag, { color: colors.accent, borderColor: colors.accent }]}>Recommended</Text> : null}
              </View>
              {option.description ? <Text style={[styles.optionText, { color: colors.muted }]}>{option.description}</Text> : null}
            </Pressable>
          );
        })}
        {question.other ? (
          <TextInput value={own[index]} onChangeText={value => { setOwn(current => current.map((text, at) => at === index ? value : text)); if (!question.multiple && value.trim()) setPicked(current => current.map((list, at) => at === index ? [] : list)); }}
            placeholder={question.options?.length ? 'Something else…' : 'Your answer'} placeholderTextColor={colors.muted} secureTextEntry={question.secret} maxLength={2000}
            // The keyboard leaves the card less room, so the field (the last thing in it) is scrolled back into view.
            onFocus={() => setTimeout(() => body.current?.scrollToEnd({ animated: true }), 350)}
            accessibilityLabel={question.question} style={[styles.input, { color: colors.textStrong, backgroundColor: colors.input, borderColor: colors.border }]} />
        ) : null}
        {question.multiple ? <Text style={[styles.hint, { color: colors.muted }]}>Choose all that apply.</Text> : null}
        {item.blocking === false ? <Text style={[styles.hint, { color: colors.muted }]}>Codex can keep working while you answer. After the run finishes, your answer goes into your draft for you to send.</Text> : null}
      </Body>
      <View style={styles.actions}>
        <Button title="Skip" onPress={() => send(null)} busy={sending} armDelay={ARM_MS} style={styles.flex} />
        <Button title={ready ? (item.blocking === false ? 'Send answer' : 'Submit') : 'Next'} kind="primary" busy={sending} disabled={!ready && !values(index).length} armDelay={ARM_MS + 20} style={styles.flex}
          onPress={() => { if (ready) send(questions.map((_, at) => values(at))); else { const missing = questions.findIndex((_, at) => at !== index && !values(at).length); if (missing >= 0) setIndex(missing); } }} />
      </View>
    </Card>
  );
}

export function HandoffCard({ offer, respond, modelName }: { offer: any; respond(accept: boolean, billing: boolean, queueBilling: boolean): Promise<void>; modelName(provider: string, id: string, fallback?: string): string }) {
  const colors = useColors();
  const [billing, setBilling] = useState(false), [queueBilling, setQueueBilling] = useState(false), [busy, setBusy] = useState(false);
  const charges = offer.to.billingSource !== 'subscription', queued = offer.queue;
  const same = offer.from.provider === offer.to.provider;
  const otherAccount = same && (offer.from.account?.id || 'existing') !== (offer.to.account?.id || 'existing');
  const fromName = otherAccount ? offer.from.account?.name || agentName(offer.from.provider) : same && offer.from.model ? modelName(offer.from.provider, offer.from.model, offer.from.modelName) : offer.from.account?.name || agentName(offer.from.provider);
  const model = offer.to.model ? modelName(offer.to.provider, offer.to.model, offer.to.modelName) : '';
  let detail = `${otherAccount ? `Switch to ${offer.to.account?.name || agentName(offer.to.provider)}, another ${agentName(offer.to.provider)} account with room, keeping ${model || 'the same model'},` : same ? `Switch to ${model || 'another model'}, another ${agentName(offer.to.provider)} model with room,` : `Hand off to ${offer.to.account?.name || agentName(offer.to.provider)}${model ? ` · ${model}` : ''}`} to continue${offer.task ? ` “${String(offer.task).replace(/[.!?]+$/, '')}”` : ' this task'}. ${offer.to.mode === 'read' ? 'Read only' : 'Can edit files'}, ${offer.to.approvalPolicy === 'auto' ? 'full auto-approval' : 'asks before changes'}.`;
  if (offer.to.quota === 'unknown') detail += ' It doesn’t report its usage, so it may be near a limit.';
  if (offer.to.quota === 'stale') detail += ' Its usage reading is out of date.';
  if (queued?.count) detail += ` ${queued.count} queued prompt${queued.count === 1 ? ' moves' : 's move'} with it.`;
  if (queued?.stays) detail += ` ${queued.stays} queued prompt${queued.stays === 1 ? ' stays' : 's stay'} with ${agentName(offer.from.provider)}.`;
  const go = async (accept: boolean) => { setBusy(true); try { await respond(accept, accept && billing, accept && queueBilling); } catch (error: any) { Alert.alert('Not sent', error?.message || 'Try again.'); } finally { setBusy(false); } };
  const Tick = ({ value, change, text }: { value: boolean; change(next: boolean): void; text: string }) => (
    <View style={styles.tick}><Switch value={value} onValueChange={change} trackColor={{ true: colors.accent }} /><Text style={[styles.tickText, { color: colors.text }]}>{text}</Text></View>
  );
  return (
    <Card tone="need" style={styles.ask}>
      <Head provider={offer.from.provider} title={`${fromName} has used ${Math.round(offer.from.usedPercent)}% of its ${offer.from.window ? `${offer.from.window} ` : ''}limit`} />
      <Body>
        <Text style={[styles.text, { color: colors.text }]}>{detail}</Text>
        {charges ? <Tick value={billing} change={setBilling} text={offer.to.billingSource === 'api' ? `Accept charges: ${agentName(offer.to.provider)} bills your API account.` : `Accept possible charges: ${agentName(offer.to.provider)}’s billing could not be confirmed.`} /> : null}
        {queued?.billingRequired ? <Tick value={queueBilling} change={setQueueBilling} text={`Also accept charges for ${queued.count} queued prompt${queued.count === 1 ? '' : 's'}. Without this, ${queued.count === 1 ? 'it stays' : 'they stay'} with ${agentName(offer.from.provider)}.`} /> : null}
      </Body>
      <View style={styles.actions}>
        <Button title="Not now" onPress={() => go(false)} busy={busy} armDelay={ARM_MS} style={styles.flex} />
        <Button title={same ? 'Switch model' : 'Hand off'} kind="primary" onPress={() => go(true)} busy={busy} disabled={charges && !billing} armDelay={ARM_MS} style={styles.flex} />
      </View>
    </Card>
  );
}

export function RetryCard({ offer, respond, modelName }: { offer: any; respond(accept: boolean): Promise<void>; modelName(provider: string, id: string, fallback?: string): string }) {
  const colors = useColors();
  const [busy, setBusy] = useState(false);
  const model = offer.model ? modelName(offer.provider, offer.model, offer.modelName) : '';
  const choice = [agentName(offer.provider), model, offer.effort ? `${EFFORT_NAMES[offer.effort] || offer.effort} effort` : ''].filter(Boolean).join(' · ');
  const go = async (accept: boolean) => { setBusy(true); try { await respond(accept); } catch (error: any) { Alert.alert('Not sent', error?.message || 'Try again.'); } finally { setBusy(false); } };
  return (
    <Card tone="danger" style={styles.ask}>
      <Text style={[styles.title, styles.fixed, { color: colors.textStrong }]}>The tests failed. Retry with {choice}?</Text>
      <Body>
        <Text style={[styles.text, { color: colors.text }]}>{`${offer.blocked ? `${offer.blocked}, so routing asked first. ` : ''}${agentName(offer.provider)} gets the end of the test output and tries once more. ${offer.command} runs again afterwards.`}</Text>
      </Body>
      <View style={styles.actions}>
        <Button title="Not now" onPress={() => go(false)} busy={busy} armDelay={ARM_MS} style={styles.flex} />
        <Button title="Retry" kind="primary" onPress={() => go(true)} busy={busy} armDelay={ARM_MS} style={styles.flex} />
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 0 },
  title: { flex: 1, fontSize: 16, fontWeight: '600', lineHeight: 21 },
  // A card that may be taller than the room it has: it shrinks, and only its Body does. The title row and buttons don't.
  ask: { flexShrink: 1 },
  fixed: { flex: 0, flexShrink: 0 },
  body: { flexGrow: 0, flexShrink: 1 },
  bodyContent: { gap: 10 },
  count: { fontSize: 13 },
  text: { fontSize: 15, lineHeight: 21 },
  strong: { fontWeight: '600' },
  codeBox: { maxHeight: 150, borderRadius: 9, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 10, paddingVertical: 8 },
  code: { fontFamily: mono, fontSize: 13, lineHeight: 18 },
  link: { fontSize: 15, fontWeight: '500' },
  actions: { flexDirection: 'row', gap: 10, flexShrink: 0 },
  flex: { flex: 1 },
  option: { borderWidth: 1, borderRadius: 11, paddingHorizontal: 12, paddingVertical: 10, gap: 3 },
  optionHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  optionTitle: { flex: 1, fontSize: 15, fontWeight: '600' },
  optionText: { fontSize: 14, lineHeight: 19 },
  tag: { fontSize: 11, fontWeight: '600', borderWidth: 1, borderRadius: 5, paddingHorizontal: 5, paddingVertical: 1, overflow: 'hidden' },
  input: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 15 },
  hint: { fontSize: 13, lineHeight: 18 },
  tick: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  tickText: { flex: 1, fontSize: 14, lineHeight: 19 },
});
