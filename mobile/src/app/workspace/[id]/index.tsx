// A workspace's conversation: the Workspace chat, or one of its tasks. It reads and acts through the same requests as
// the phone page (public/phone.js), so approvals, billing checks, queues and task ownership are decided on the computer.
import { useHeaderHeight } from 'expo-router/react-navigation';
import * as Haptics from 'expo-haptics';
import { Stack, useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActionSheetIOS, ActivityIndicator, Alert, FlatList, KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Image } from 'expo-image';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ApprovalCard, HandoffCard, QuestionCard, RetryCard } from '@/components/asks';
import { Markdown } from '@/components/markdown';
import { choosePhotos } from '@/components/photos';
import { AttachedImages, ReplyImages } from '@/components/images';
import { QueueSheet } from '@/components/queue-sheet';
import { RunModeSheet, type RoutingChoice, type RunSettings } from '@/components/run-mode-sheet';
import { ConnectionBanner } from '@/components/screen';
import { AgentMark, Button, Empty, Icon, Orb } from '@/components/ui';
import { useVoiceInput } from '@/components/voice-input';
import { WorkspaceToolsBar, WorkspaceToolsSheet } from '@/components/workspace-tools';
import { api, relay } from '@/relay/connection';
import { L, Routing } from '@/relay/logic';
import { AGENTS, agentName, type Approval, type Conversation, executionRevision, type Folder, type Message, notSentReason, type Provider, type Question } from '@/relay/types';
import { type ModelRow, useCodeshi, usedPercent } from '@/state/codeshi';
import { takeHandoffs } from '@/state/compose';
import { mono, useColors } from '@/theme';

const STOPPED_BECAUSE: Record<string, string> = { quota: 'Usage limit reached.', authentication: 'Sign-in required.', permission: 'A permission request was declined.', protocol: 'The agent connection stopped.', interrupted: 'Run stopped.' };

// What the last few conversations showed, for this app session: opening one again shows it at once and asks the computer
// only for what changed since, instead of a spinner and the last 40 messages every time.
type Shown = { c: Conversation | null; messages: Message[]; cursor: number | null };
const shownBefore = new Map<string, Shown>(), SHOWN_KEPT = 12;
function keepShown(key: string, value: Shown) {
  shownBefore.delete(key); shownBefore.set(key, value);
  while (shownBefore.size > SHOWN_KEPT) shownBefore.delete(shownBefore.keys().next().value!);
}
let wasDemo = false;
relay.subscribe(state => {
  if (state.phase === 'unpaired' || state.demo !== wasDemo) {
    wasDemo = state.demo;
    shownBefore.clear();
  }
});

const modelId = (row: ModelRow) => row.id || row.model || row.value || '';
const modelLabel = (row: ModelRow) => row.displayName || row.name || modelId(row) || 'Default';

export default function WorkspaceScreen() {
  const { id, task, sheet } = useLocalSearchParams<{ id: string; task?: string; sheet?: string }>();
  const thread = task || null;
  const router = useRouter();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const headerHeight = useHeaderHeight();
  const { projects, providers, accounts, usage, models, loadAgents } = useCodeshi();
  const project = projects?.find(item => item.id === id) || null;

  const shownKey = `${id}:${thread || ''}`;
  const [c, setC] = useState<Conversation | null>(() => shownBefore.get(shownKey)?.c ?? null);
  const [messages, setMessages] = useState<Message[]>(() => shownBefore.get(shownKey)?.messages ?? []);
  const [loaded, setLoaded] = useState(() => shownBefore.has(shownKey));
  const [error, setError] = useState('');
  const [limit, setLimit] = useState(40);
  const [draft, setDraft] = useState('');
  // Photos attached to the next message: uploaded to the computer as soon as they're chosen, sent by ID.
  const [files, setFiles] = useState<{ id: string; name: string; uri: string }[]>([]);
  const [uploading, setUploading] = useState(0);
  const [sending, setSending] = useState(false);
  const [settings, setSettings] = useState<RunSettings>({ provider: 'claude', model: '', effort: null, mode: 'edit', approvalPolicy: 'ask' });
  const [stopArmed, setStopArmed] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [runSheetOpen, setRunSheetOpen] = useState(false);
  const [queueSheetOpen, setQueueSheetOpen] = useState(false);
  const [now, setNow] = useState(Date.now());
  const view = useRef(0), cursor = useRef<number | null>(null), refreshing = useRef(false), again = useRef(false), saving = useRef(0);
  const retry = useRef<{ key: string; id: string } | null>(null);

  const voice = useVoiceInput({ value: draft, onChange: setDraft });

  // ---- Keeping in step with the computer. Moving to another conversation starts from what it last showed (or nothing),
  // never from this one, so an answer still on its way can't land in the wrong one. Only what's new since then is asked for.
  const latest = useRef({ c, messages });
  latest.current = { c, messages };
  useEffect(() => {
    const kept = shownBefore.get(shownKey);
    view.current++; cursor.current = kept?.cursor ?? null; latest.current = { c: kept?.c ?? null, messages: kept?.messages ?? [] };
    setMessages(latest.current.messages); setC(latest.current.c); setLoaded(Boolean(kept)); setLimit(40); setError('');
    setToolsOpen(false); setQueueSheetOpen(false); setRunSheetOpen(false);
  }, [shownKey]);
  // Apply screenshot sheets after the conversation reset, including a direct first visit to ?sheet=tools.
  useEffect(() => {
    if (!__DEV__ || !process.env.EXPO_PUBLIC_CODESHI_DRIVER || !sheet) return;
    setToolsOpen(sheet === 'tools');
    setQueueSheetOpen(sheet === 'queue');
    setRunSheetOpen(sheet === 'run');
  }, [sheet, shownKey]);
  const refresh = useCallback(async () => {
    if (refreshing.current) { again.current = true; return; }
    refreshing.current = true;
    const at = view.current, query = new URLSearchParams({ tail: String(limit) });
    if (thread) query.set('task', thread);
    if (Number.isSafeInteger(cursor.current)) query.set('since', String(cursor.current));
    try {
      const update: Conversation = await api(`/api/conversation?${query}`, { project: id, priority: 'screen' });
      if (at !== view.current) return;
      const previous = latest.current.c, merged = L.mergeMessages(latest.current.messages, update);
      const next = { ...update, step: update.step || (update.delta ? previous?.step ?? null : null), earlier: update.delta ? previous?.earlier ?? 0 : update.earlier || 0 };
      cursor.current = Number.isSafeInteger(update.cursor) ? update.cursor! : null;
      latest.current = { c: next, messages: merged };
      setMessages(merged); setC(next);
      keepShown(`${id}:${thread || ''}`, { c: next, messages: merged, cursor: cursor.current });
      setLoaded(true); setError('');
      if (!saving.current && update.id) setSettings({ provider: update.provider || 'claude', model: update.model || '', effort: update.effort ?? update.efforts?.[update.provider || '']?.[update.model || 'default'] ?? null, mode: update.mode || 'edit', approvalPolicy: update.approvalPolicy || 'ask' });
    } catch (failure: any) {
      // A task that's gone: back to the Workspace chat. Anything else keeps what's on screen.
      if (failure?.status >= 400 && failure.status < 500 && failure.status !== 408 && thread) router.setParams({ task: undefined });
      else if (at === view.current) setError(failure?.message || '');
      setLoaded(true);
    } finally {
      refreshing.current = false;
      if (again.current) { again.current = false; refresh(); }
    }
  }, [id, thread, limit, router]);
  // Only while this conversation is in front: a page opened over it (Plan, Changes, a file) has the mailbox to itself,
  // and coming back asks once for what changed meanwhile.
  const focused = useRef(false);
  useFocusEffect(useCallback(() => {
    focused.current = true;
    refresh();
    return () => {
      focused.current = false;
      setToolsOpen(false);
      setQueueSheetOpen(false);
      setRunSheetOpen(false);
    };
  }, [refresh]));
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const off = relay.onEvent(type => { if ((type === 'update' || type === 'ready') && focused.current) { if (!timer) timer = setTimeout(() => { timer = null; refresh(); }, 150); } });
    return () => { off(); if (timer) clearTimeout(timer); };
  }, [refresh]);
  // Defer agent metadata fetches until the conversation itself has loaded so the chat never waits on background polls.
  useEffect(() => {
    if (!loaded) return;
    const timer = setTimeout(() => { loadAgents(id); }, 250);
    return () => clearTimeout(timer);
  }, [id, loaded, loadAgents]);
  // What GitHub or Preview handed over for this workspace goes into the message box, after anything already typed.
  useFocusEffect(useCallback(() => {
    const handed = takeHandoffs(id);
    if (!handed.length) return;
    setDraft(current => [current.trim(), ...handed.map(item => item.text.trim())].filter(Boolean).join('\n\n'));
    setFiles(current => [...current, ...handed.flatMap(item => item.files || [])].slice(0, 6));
  }, [id]));

  const running = Boolean(c && (c.status === 'running' || c.activeRun));
  const asks = c?.pendingApprovals || [];
  useEffect(() => { if (!running) return; const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, [running]);
  useEffect(() => { if (!running) setStopArmed(false); }, [running]);

  const endpoint = (action: string) => `/api/conversations/${c?.id}/${action}`;
  const rows = (provider: string) => (models[provider] || []).filter(row => row.value !== 'default');
  const modelName = (provider: string, model: string, fallback?: string) => fallback || modelLabel(rows(provider).find(row => modelId(row) === model) || { id: model });
  const available = (provider: string) => Boolean(providers[provider]?.available || accounts[provider]?.available || accounts[provider]?.installed);
  const signedOut = (provider: string) => accounts[provider]?.authenticated === false;
  const charged = (provider: string) => { const account = accounts[provider]; return Boolean(account) && account.billingSource !== 'subscription'; };
  const act = async (work: () => Promise<unknown>) => { try { await work(); } finally { await refresh(); } };
  const ensureModels = useCallback(() => {
    if (AGENTS.some(provider => !accounts[provider] || ((providers[provider]?.available || accounts[provider]?.available || accounts[provider]?.installed) && !models[provider]?.length))) {
      loadAgents(id);
    }
  }, [accounts, id, loadAgents, models, providers]);
  const runQueueAction = async (body: Record<string, unknown>) => {
    if (!c?.id) return;
    await act(() => api(endpoint('queue'), { project: id, priority: 'urgent', body }));
  };

  const folders = project?.folders?.length || 1;
  const geminiAccount = accounts.gemini;
  const geminiFolderBlocked = folders > 1 && (
    (geminiAccount?.authMode === 'google-oauth' || geminiAccount?.source === 'antigravity-acp')
      ? geminiAccount?.capabilities?.additionalDirectories === false
      : folders > 6
  );

  // ---- Under Routing, Codeshi picks the agent for each message with the same rules as the desktop.
  const routeFor = (text: string) => {
    const auto = c?.routing; if (!auto || !Routing) return null;
    const candidates = AGENTS.map(provider => ({
      provider, eligible: available(provider) && !signedOut(provider) && !(provider === 'gemini' && (settings.mode === 'read' || geminiFolderBlocked)) && (!c?.taskPolicy?.allowedProviders || c.taskPolicy.allowedProviders.includes(provider)),
      billingSource: accounts[provider]?.billingSource || 'unknown', usage: usage[provider], usedPercent: usedPercent(provider as Provider, accounts, usage), models: rows(provider),
    }));
    return Routing.route({ text, attachments: 0, mode: auto.mode, allowApi: auto.allowApi === true, candidates, current: c?.lastRun?.provider || settings.provider });
  };
  const billingAllowed = (provider: string) => new Promise<boolean>(resolve => {
    if (!charged(provider)) { resolve(true); return; }
    const account = accounts[provider];
    Alert.alert('Confirm charges', account.billingSource === 'api' ? `${agentName(provider)} bills your API account, not a subscription. This message may cost money.` : `${agentName(provider)}’s billing could not be confirmed. This message may cost money.`,
      [{ text: 'Cancel', style: 'cancel', onPress: () => resolve(false) }, { text: 'Accept and send', onPress: () => resolve(true) }]);
  });

  async function send() {
    if (voice.listening) voice.stop();
    const ids = files.map(file => file.id), text = draft.trim() || (ids.length ? 'Please review the attached files.' : '');
    if (!text || sending || uploading || !c) return;
    const queueing = running || Boolean(c.resume), routed = routeFor(text);
    if (routed?.error) { Alert.alert('Not sent', routed.error); return; }
    const provider = routed?.provider || settings.provider, model = routed ? routed.model : settings.model, effort = routed ? routed.effort : settings.effort;
    const note = routed ? { mode: routed.mode, reason: routed.reason, tier: routed.tier, escalation: routed.escalation || null } : undefined;
    const { mode, approvalPolicy } = settings, revision = executionRevision(c);
    setSending(true);
    try {
      if (!await billingAllowed(provider)) return;
      const billingConfirmed = charged(provider);
      // The same message sent again after a lost reply keeps its ID, so the computer runs it once.
      const key = JSON.stringify([id, thread, text, provider, model, effort, mode, approvalPolicy, ids, queueing]);
      if (retry.current?.key !== key) retry.current = { key, id: L.requestId(crypto) };
      if (queueing) await api(endpoint('queue'), { project: id, priority: 'urgent', body: { executionRevision: revision, action: 'add', text, provider, model: model || null, effort: effort || null, mode, approvalPolicy, attachments: ids, billingConfirmed, ...(note ? { routing: note } : {}) } });
      else await api(endpoint('messages'), { project: id, priority: 'urgent', body: { executionRevision: revision, text, attachments: ids, provider, mode, approvalPolicy, requestId: retry.current.id, model: model || undefined, effort: effort || null, routing: note, billingConfirmed } });
      setDraft(''); setFiles([]); retry.current = null;
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    } catch (failure: any) {
      Alert.alert('Not sent', notSentReason(failure?.message));
    } finally { setSending(false); refresh(); }
  }
  // Added to the run that's working instead of waiting for it to end.
  async function addToRun() {
    if (voice.listening) voice.stop();
    const text = draft.trim(); if (!text || sending || !c) return;
    setSending(true);
    try { const result = await api(endpoint('steer'), { project: id, priority: 'urgent', body: { text } }); setDraft(''); if (!result.added) Alert.alert('Queued', 'The run was finishing, so this went to the queue.'); }
    catch (failure: any) { Alert.alert('Not sent', failure?.message || 'Try again.'); }
    finally { setSending(false); refresh(); }
  }
  // Stop sits right above Send, and a slip would end the run, so it asks for a second tap.
  async function stop() {
    if (!stopArmed) { setStopArmed(true); Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {}); setTimeout(() => setStopArmed(false), 3000); return; }
    setStopArmed(false);
    await act(() => api(endpoint('stop'), { project: id, priority: 'urgent', body: {} })).catch(failure => Alert.alert('Not stopped', failure?.message || 'Try again.'));
  }

  // ---- How the next message runs: routing mode, agent, model, effort and access. Settings lock while a run is working.
  function changeSettings(patch: Partial<RunSettings>) {
    if (!c?.id) return;
    const next = { ...settings, ...patch };
    if (patch.provider && patch.provider !== settings.provider) { next.model = (c as any).models?.[patch.provider] || ''; next.effort = c.efforts?.[patch.provider]?.[next.model || 'default'] ?? null; }
    else if (patch.model !== undefined && patch.effort === undefined) next.effort = c.efforts?.[next.provider]?.[next.model || 'default'] ?? null;
    if (next.mode === 'read') next.approvalPolicy = 'ask';
    setSettings(next); saving.current++;
    api(endpoint('provider'), { project: id, priority: 'urgent', body: { provider: next.provider, mode: next.mode, approvalPolicy: next.approvalPolicy, model: next.model || null, effort: next.effort } })
      .catch(failure => Alert.alert('Could not save this', failure?.message || 'Try again.'))
      .finally(() => { saving.current--; if (!saving.current) refresh(); });
  }
  function changeRouting(mode: RoutingChoice) {
    if (!c?.id) return;
    const previous = c.routing;
    const nextRouting = mode ? { mode, allowApi: c.routing?.allowApi === true } : null;
    setC(current => (current ? { ...current, routing: nextRouting } : current));
    saving.current++;
    api(endpoint('routing'), { project: id, priority: 'urgent', body: { mode, executionRevision: executionRevision(c) } })
      .catch(failure => {
        setC(current => (current ? { ...current, routing: previous } : current));
        Alert.alert('Could not change routing', failure?.message || 'Try again.');
      })
      .finally(() => { saving.current--; if (!saving.current) refresh(); });
  }
  function choose(title: string, options: { label: string; run(): void }[]) {
    if (Platform.OS === 'ios') ActionSheetIOS.showActionSheetWithOptions({ title, options: [...options.map(option => option.label), 'Cancel'], cancelButtonIndex: options.length }, index => options[index]?.run());
    else Alert.alert(title, undefined, [...options.map(option => ({ text: option.label, onPress: option.run })), { text: 'Cancel', style: 'cancel' as const }]);
  }
  async function attach() {
    choose('Attach', [{ label: 'Photo Library', run: () => upload('library') }, { label: 'Take Photo', run: () => upload('camera') }]);
  }
  async function upload(source: 'library' | 'camera') {
    try {
      const photos = await choosePhotos(source);
      for (const photo of photos) {
        setUploading(count => count + 1);
        try { const meta = await api('/api/attachments', { project: id, priority: 'urgent', body: { name: photo.name, data: photo.data } }); setFiles(current => [...current, { id: meta.id, name: meta.name || photo.name, uri: photo.uri }]); }
        finally { setUploading(count => count - 1); }
      }
    } catch (failure: any) { Alert.alert('Not attached', failure?.message || 'Try again.'); }
  }
  const navigateTool = useCallback((pathname: string) => {
    router.push({ pathname: pathname as any, params: { id } });
  }, [id, router]);

  // ---- What the list shows. Hidden continuation prompts stay hidden, as on the computer.
  const list = useMemo(() => {
    const out: { message: Message; showAgent: boolean }[] = [];
    let before: string | undefined;
    for (const message of messages) {
      if (message.role === 'user' && (message.continuation || /^\s*Continue the unfinished task from this shared conversation/i.test(message.text || ''))) continue;
      const showAgent = message.role === 'assistant' && message.provider !== before;
      if (message.role === 'assistant') before = message.provider;
      out.push({ message, showAgent });
    }
    return out.reverse();
  }, [messages]);

  const item = asks[0], offer = !item && running ? c?.handoffOffer : null, retryOffer = !item && !running ? c?.retryOffer : null;
  const canContinue = Boolean(c?.id && !running && !c.resume && !c.limitSwitching && !['review', 'plan'].includes((c.lastRun as any)?.purpose || '') && (['incomplete', 'interrupted'].includes(c.status || '') || messages.at(-1)?.role === 'error'));
  const stopped = !item && !offer && !retryOffer && canContinue;
  const step = c?.step && (!c.activeRun?.id || c.step.runId === c.activeRun.id) ? L.describeStep(c.step.text) : '';
  const waiting = asks.length ? (asks.every(ask => ask.kind === 'question') ? 'Waiting for your answer' : 'Waiting for your approval') : '';
  const started = c?.activeRun?.startedAt ? L.duration(now - new Date(c.activeRun.startedAt).getTime()) : '';
  const title = thread ? c?.task?.title || 'Task' : project?.name || 'Workspace';
  const taskCount = c?.parallelTasks?.length || 0;
  const routingMode: RoutingChoice = (c?.routing?.mode === 'smart' || c?.routing?.mode === 'saver' || c?.routing?.mode === 'ultra') ? c.routing.mode : null;
  const runSummary = routingMode
    ? `Routing · ${Routing?.modeNames?.[routingMode] || routingMode}`
    : [agentName(settings.provider), settings.model ? modelName(settings.provider, settings.model) : '', accessLabel(settings)].filter(Boolean).join(' · ');

  return (
    <>
      <Stack.Screen options={{
        title,
        headerRight: () => (
          <View style={styles.headerButtons}>
            <Pressable accessibilityRole="button" accessibilityLabel="All workspace tools" onPress={() => setToolsOpen(true)} hitSlop={10} style={styles.headerButton}>
              <Icon name="square.grid.2x2" size={19} color={colors.accent} />
            </Pressable>
          </View>
        ),
      }} />
      <KeyboardAvoidingView style={[styles.flex, { backgroundColor: colors.bg }]} behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={headerHeight}>
        <WorkspaceToolsBar taskCount={taskCount} onSelect={navigateTool} onOpenAll={() => setToolsOpen(true)} />
        <FlatList
          style={styles.flex}
          inverted
          data={list}
          keyExtractor={row => row.message.id}
          contentContainerStyle={styles.feed}
          keyboardDismissMode="interactive"
          renderItem={({ item: row }) => <MessageRow message={row.message} showAgent={row.showAgent} writing={Boolean(running && row.message.runId && row.message.runId === c?.activeRun?.id)} projectId={id} folders={project?.folders || []} taskId={thread} />}
          ListFooterComponent={c?.earlier ? <Button title="Show earlier messages" kind="plain" compact onPress={() => setLimit(value => value + 40)} /> : undefined}
          ListEmptyComponent={loaded ? (
            <View><Empty icon="bubble.left.and.text.bubble.right" title={error ? 'Couldn’t load this chat' : 'Nothing here yet'} text={error || `Send a message and ${agentName(settings.provider)} works on it on your computer.`} /></View>
          ) : <View style={styles.loading}><ActivityIndicator color={colors.muted} /></View>}
          ListHeaderComponent={<ConnectionBanner />}
        />
        <View style={[styles.bottom, (item || offer || retryOffer) ? styles.bottomAsk : null, { paddingBottom: Math.max(insets.bottom, 10), borderTopColor: colors.border, backgroundColor: colors.bg }]}>
          {running ? (
            <View style={styles.now}>
              <Orb state={waiting ? 'need' : 'working'} />
              <Text style={[styles.nowText, { color: colors.text }]} numberOfLines={1}>{waiting || step || `${agentName(c?.activeRun?.provider)} is working…`}</Text>
              {started ? <Text style={[styles.nowTime, { color: colors.muted }]}>{started}</Text> : null}
              <Button title={stopArmed ? 'Tap to stop' : 'Stop'} kind={stopArmed ? 'danger' : 'secondary'} compact icon="stop.fill" onPress={stop} />
            </View>
          ) : null}
          {c?.queue?.length ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Up next: ${c.queue.length} queued. Tap to read or edit.`}
              onPress={() => {
                Haptics.selectionAsync().catch(() => {});
                ensureModels();
                setQueueSheetOpen(true);
              }}
              style={({ pressed }) => [
                styles.queueBar,
                {
                  backgroundColor: c.queuePaused ? colors.warningBg : colors.raised,
                  borderColor: c.queuePaused ? colors.warningBorder : colors.border,
                  opacity: pressed ? 0.78 : 1,
                },
              ]}
            >
              <Icon name="list.bullet" size={14} color={c.queuePaused ? colors.warning : colors.accent} weight="semibold" />
              <View style={styles.queueBarBody}>
                <View style={styles.queueBarTop}>
                  <Text style={[styles.queueBarTitle, { color: colors.textStrong }]}>
                    Up next · {c.queue.length}
                  </Text>
                  {c.queuePaused ? (
                    <Text style={[styles.queueBarStatus, { color: colors.warning }]}>Paused</Text>
                  ) : c.queueWaitsForSlot ? (
                    <Text style={[styles.queueBarStatus, { color: colors.muted }]}>Starts when a task finishes</Text>
                  ) : null}
                </View>
                <Text style={[styles.queueBarPreview, { color: colors.muted }]} numberOfLines={1}>
                  {c.queue[0].text}
                </Text>
              </View>
              <Icon name="chevron.right" size={12} color={colors.muted} weight="bold" />
            </Pressable>
          ) : null}
          {c?.resume ? (
            <View style={styles.now}>
              <Text style={[styles.nowText, { color: colors.text }]}>Waiting for a usage reset: {(c.resume.providers || []).map(agentName).join(', ')}</Text>
              <Button title="Cancel" compact onPress={() => act(() => api(endpoint('resume'), { project: id, priority: 'urgent', body: { cancel: true } }))} />
            </View>
          ) : null}
          {item ? (item.kind === 'question'
            ? <QuestionCard key={item.id} item={item as Question} answer={async result => {
                const response = await api(endpoint('answer'), { project: id, priority: 'urgent', body: { runId: item.runId, questionId: item.id, ...(result ? { answers: result } : { skip: true }) } });
                if (response.draft) { setDraft(current => [current.trim(), response.draft].filter(Boolean).join('\n\n')); Alert.alert('Added to your draft', 'Send it to continue.'); }
                await refresh();
              }} />
            : <ApprovalCard key={item.id} item={item as Approval} total={asks.length} answer={(allow, remember) => act(() => api(endpoint('approval'), { project: id, priority: 'urgent', body: { runId: item.runId, approvalId: item.id, allow, ...(remember ? { remember } : {}) } }))} />) : null}
          {offer ? <HandoffCard key={offer.id} offer={offer} modelName={modelName} respond={(accept, billing, queueBilling) => act(() => api(endpoint('handoff'), { project: id, priority: 'urgent', body: { offerId: offer.id, accept, billingConfirmed: billing, queueBillingConfirmed: queueBilling, queueDigest: offer.queue?.digest ?? null } }))} /> : null}
          {retryOffer ? <RetryCard key={retryOffer.id} offer={retryOffer} modelName={modelName} respond={accept => act(() => api(endpoint('retry'), { project: id, priority: 'urgent', body: { offerId: retryOffer.id, accept } }))} /> : null}
          {stopped ? (
            <View style={styles.now}>
              <Text style={[styles.nowText, { color: colors.text }]}>{STOPPED_BECAUSE[c?.lastRun?.errorCategory || ''] || 'The previous run did not finish.'}</Text>
              <Button title="Continue" compact onPress={async () => {
                if (!await billingAllowed(settings.provider)) return;
                act(() => api(endpoint('continue'), { project: id, priority: 'urgent', body: { provider: settings.provider, mode: settings.mode, approvalPolicy: settings.approvalPolicy, requestId: L.requestId(crypto), model: settings.model || undefined, effort: settings.effort, billingConfirmed: charged(settings.provider) } }))
                  .catch(failure => Alert.alert('Not continued', failure?.message || 'Try again.'));
              }} />
            </View>
          ) : null}
          {!item && c ? (
            <>
              {files.length || uploading ? (
                <View style={styles.files}>
                  {files.map(file => (
                    <View key={file.id} style={styles.fileChip}>
                      <Image source={{ uri: file.uri }} style={[styles.thumb, { borderColor: colors.border }]} contentFit="cover" accessibilityLabel={file.name} />
                      <Pressable accessibilityRole="button" accessibilityLabel={`Remove ${file.name}`} hitSlop={8} onPress={() => setFiles(current => current.filter(other => other.id !== file.id))} style={[styles.unattach, { backgroundColor: colors.textStrong }]}>
                        <Icon name="xmark" size={10} color={colors.bg} weight="bold" />
                      </Pressable>
                    </View>
                  ))}
                  {uploading ? <View style={[styles.thumb, styles.center, { borderColor: colors.border }]}><ActivityIndicator color={colors.muted} /></View> : null}
                </View>
              ) : null}
              <View style={[styles.composer, { backgroundColor: colors.input, borderColor: voice.listening ? colors.danger : colors.border }]}>
                <Pressable accessibilityRole="button" accessibilityLabel="Attach a photo" onPress={attach} hitSlop={6} style={styles.plus}>
                  <Icon name="plus" size={19} color={colors.muted} weight="semibold" />
                </Pressable>
                <TextInput value={draft} onChangeText={setDraft} multiline placeholder={voice.listening ? 'Listening…' : running ? 'Add a message for after this run' : 'Message'} placeholderTextColor={voice.listening ? colors.danger : colors.muted}
                  style={[styles.input, { color: colors.textStrong }]} maxLength={100000} accessibilityLabel="Message" />
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={voice.listening ? 'Stop voice input' : 'Voice input'}
                  onPress={voice.toggle}
                  hitSlop={6}
                  style={[
                    styles.mic,
                    voice.listening && { backgroundColor: colors.dangerBg },
                  ]}
                >
                  <Icon
                    name={voice.listening ? 'stop.fill' : 'mic.fill'}
                    size={voice.listening ? 14 : 17}
                    color={voice.listening ? colors.danger : colors.muted}
                    weight="semibold"
                  />
                </Pressable>
                <Pressable accessibilityRole="button" accessibilityLabel={running ? 'Queue message' : 'Send'} disabled={(!draft.trim() && !files.length) || sending || uploading > 0} onPress={send} hitSlop={6}
                  style={[styles.send, { backgroundColor: (draft.trim() || files.length) && !sending && !uploading ? colors.accent : colors.strong }]}>
                  {sending ? <ActivityIndicator size="small" color={colors.onAccent} /> : <Icon name="arrow.up" size={17} color={draft.trim() || files.length ? colors.onAccent : colors.muted} weight="bold" />}
                </Pressable>
              </View>
              <View style={styles.under}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Change how messages run: ${runSummary}`}
                  onPress={() => {
                    Haptics.selectionAsync().catch(() => {});
                    ensureModels();
                    setRunSheetOpen(true);
                  }}
                  style={({ pressed }) => [
                    styles.howPill,
                    {
                      backgroundColor: colors.raised,
                      borderColor: colors.border,
                      opacity: pressed ? 0.75 : 1,
                    },
                  ]}
                  hitSlop={6}
                >
                  {routingMode ? (
                    <Icon name={routingMode === 'saver' ? 'leaf.fill' : routingMode === 'ultra' ? 'bolt.fill' : 'sparkles'} size={12} color={colors.accent} weight="semibold" />
                  ) : (
                    <AgentMark provider={settings.provider} size={8} />
                  )}
                  <Text style={[styles.howText, { color: colors.text }]} numberOfLines={1}>
                    {runSummary}
                  </Text>
                  <Icon name="chevron.up.chevron.down" size={10} color={colors.muted} weight="semibold" />
                </Pressable>
                {voice.listening ? (
                  <Text style={[styles.listeningBadge, { color: colors.danger }]}>Listening…</Text>
                ) : running && draft.trim() ? (
                  <Button title="Add to this run" kind="plain" compact onPress={addToRun} disabled={sending} />
                ) : null}
              </View>
            </>
          ) : null}
        </View>
      </KeyboardAvoidingView>

      <WorkspaceToolsSheet
        visible={toolsOpen}
        workspaceName={project?.name || 'Workspace'}
        taskCount={taskCount}
        onClose={() => setToolsOpen(false)}
        onSelect={navigateTool}
      />
      <RunModeSheet
        visible={runSheetOpen}
        routingMode={routingMode}
        settings={settings}
        running={running}
        geminiFolderBlocked={geminiFolderBlocked}
        available={available}
        signedOut={signedOut}
        charged={charged}
        modelsFor={rows}
        onClose={() => setRunSheetOpen(false)}
        onSelectRouting={changeRouting}
        onChangeSettings={changeSettings}
      />
      <QueueSheet
        visible={queueSheetOpen}
        queue={c?.queue || []}
        queuePaused={c?.queuePaused}
        queueWaitsForSlot={c?.queueWaitsForSlot}
        geminiFolderBlocked={geminiFolderBlocked}
        available={available}
        signedOut={signedOut}
        charged={charged}
        modelsFor={rows}
        modelName={modelName}
        onEnsureModels={ensureModels}
        onClose={() => setQueueSheetOpen(false)}
        onQueueAction={runQueueAction}
      />
    </>
  );
}

const accessLabel = (settings: RunSettings) => settings.mode === 'read' ? 'Read only' : settings.approvalPolicy === 'auto' ? 'Full auto' : 'Asks first';

function MessageRow({ message, showAgent, writing, projectId, folders, taskId }: { message: Message; showAgent: boolean; writing: boolean; projectId: string; folders: Folder[]; taskId: string | null }) {
  const colors = useColors();
  if (message.role === 'user') return (
    <View style={styles.userWrap}>
      <AttachedImages files={message.attachments || []} projectId={projectId} />
      <View style={[styles.user, { backgroundColor: colors.dark ? colors.strong : colors.raised, borderColor: colors.border }]}>
        <Text selectable style={[styles.userText, { color: colors.textStrong }]}>{message.text}</Text>
        {(message.attachments || []).filter(file => !/\.(png|jpe?g|gif|webp)$/i.test(file.name)).map(file => <Text key={file.id || file.name} style={[styles.file, { color: colors.muted }]}>📎 {file.name}</Text>)}
      </View>
    </View>
  );
  if (message.role === 'assistant') return (
    <View style={styles.assistant}>
      {showAgent ? <View style={[styles.who, { backgroundColor: colors.raised, borderColor: colors.border }]}><AgentMark provider={message.provider} /><Text style={[styles.whoText, { color: colors.text }]}>{agentName(message.provider)}</Text></View> : null}
      {message.text ? <Markdown text={message.text} /> : null}
      {message.text ? <ReplyImages text={message.text} projectId={projectId} folders={folders} taskId={taskId} /> : null}
      {writing ? <Text style={[styles.meta, { color: colors.muted }]}>Writing…</Text> : null}
    </View>
  );
  if (message.role === 'error' && !/^Stopped\b/.test(message.text)) return (
    <View style={[styles.note, { backgroundColor: colors.dangerBg, borderColor: colors.dangerBorder }]}>
      <Icon name="exclamationmark.triangle" size={14} color={colors.danger} />
      <Text selectable style={[styles.noteText, { color: colors.text }]}>{message.text}</Text>
    </View>
  );
  return <Text selectable style={[styles.plain, { color: colors.muted }]}>{message.text}</Text>;
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  loading: { paddingVertical: 60 },
  feed: { paddingHorizontal: 16, paddingVertical: 14, gap: 18 },
  headerButtons: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  headerButton: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 4 },
  files: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  fileChip: { position: 'relative' },
  thumb: { width: 56, height: 56, borderRadius: 10, borderWidth: StyleSheet.hairlineWidth },
  center: { alignItems: 'center', justifyContent: 'center' },
  unattach: { position: 'absolute', top: -5, right: -5, width: 18, height: 18, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  plus: { width: 30, height: 34, alignItems: 'center', justifyContent: 'center', marginLeft: -6 },
  mic: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  userWrap: { alignSelf: 'flex-end', maxWidth: '86%', gap: 6 },
  user: { alignSelf: 'flex-end', borderRadius: 22, borderBottomRightRadius: 8, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 16, paddingVertical: 11, gap: 4 },
  userText: { fontSize: 16, lineHeight: 22 },
  file: { fontSize: 13 },
  assistant: { gap: 6 },
  who: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', borderRadius: 999, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 10, paddingVertical: 4, marginBottom: 2 },
  whoText: { fontSize: 12, fontWeight: '700', letterSpacing: 0.3 },
  note: { flexDirection: 'row', gap: 8, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, padding: 10 },
  noteText: { flex: 1, fontSize: 14, lineHeight: 20 },
  plain: { fontSize: 14, lineHeight: 20, fontFamily: undefined },
  // Allowed to shrink, so a tall question or approval fits between the header and the keyboard or home indicator: the
  // card's own text scrolls and its buttons stay on screen (components/asks.tsx). FlatList gets flex: 1 (flexBasis: 0)
  // so message history doesn't crush the ask card; maxHeight lets long questions use over half the screen and scroll.
  bottom: { paddingHorizontal: 12, paddingTop: 8, gap: 8, flexShrink: 1, borderTopWidth: StyleSheet.hairlineWidth },
  bottomAsk: { maxHeight: '74%' },
  now: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  nowText: { flex: 1, fontSize: 14 },
  nowTime: { fontSize: 13, fontVariant: ['tabular-nums'], fontFamily: mono },
  queueBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  queueBarBody: { flex: 1, gap: 2 },
  queueBarTop: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  queueBarTitle: { fontSize: 13, fontWeight: '700' },
  queueBarStatus: { fontSize: 12, fontWeight: '600' },
  queueBarPreview: { fontSize: 13 },
  meta: { fontSize: 13 },
  composer: { flexDirection: 'row', alignItems: 'flex-end', borderRadius: 26, borderWidth: StyleSheet.hairlineWidth, paddingLeft: 14, paddingRight: 6, paddingVertical: 6, gap: 6, shadowColor: '#000', shadowOpacity: 0.25, shadowRadius: 16, shadowOffset: { width: 0, height: 4 } },
  input: { flex: 1, fontSize: 16, lineHeight: 21, maxHeight: 132, paddingTop: 7, paddingBottom: 7 },
  send: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', shadowColor: '#ef4a2e', shadowOpacity: 0.5, shadowRadius: 10, shadowOffset: { width: 0, height: 2 } },
  under: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingHorizontal: 4, minHeight: 28 },
  howPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 1,
    maxWidth: '78%',
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  howText: { fontSize: 12, fontWeight: '600', flexShrink: 1 },
  listeningBadge: { fontSize: 12, fontWeight: '700' },
});
