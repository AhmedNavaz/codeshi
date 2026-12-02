// Terminals and the agent CLI tab from the phone (#207). Watching needs nothing more; typing needs Face ID once for each
// session, opened or unlocked from here, and then lasts until it has been quiet for 15 minutes (src/phone-remote.mjs).
// Output is read from the computer by offset about once a second, so a slow network or a locked phone loses nothing.
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { Stack } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActionSheetIOS, Alert, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useHeaderHeight } from 'expo-router/react-navigation';

import { Page } from '@/components/screen';
import TerminalView from '@/components/terminal-view';
import { Button, Empty, Group, Icon, Orb, Pill, Row } from '@/components/ui';
import { api, RelayError } from '@/relay/connection';
import { useCodeshi, useRelay } from '@/state/codeshi';
import { act, useLoad } from '@/state/load';
import { mono, useColors } from '@/theme';

type Session = { id: string; kind: string; folderId?: string; folderName?: string; cwd?: string; shell?: string; status: string; cols?: number; rows?: number; startedAt?: string };
const KEYS: [string, string][] = [['esc', '\x1b'], ['tab', '\t'], ['^C', '\x03'], ['^D', '\x04'], ['↑', '\x1b[A'], ['↓', '\x1b[B'], ['←', '\x1b[D'], ['→', '\x1b[C'], ['⏎', '\r']];
const CHAR = 0.6; // A monospace character's width, as a share of the font size.
const WAITING = { seq: 0, data: '', reset: true };

function SessionView({ projectId, session, unlocked, setUnlocked }: { projectId: string; session: Session; unlocked: boolean; setUnlocked(value: boolean): void }) {
  const colors = useColors(), insets = useSafeAreaInsets(), headerHeight = useHeaderHeight(), { width } = useWindowDimensions();
  const [feed, setFeed] = useState({ seq: 0, data: '', reset: true });
  const [status, setStatus] = useState(session.status);
  const [line, setLine] = useState('');
  // The web view takes a moment to mount; output that arrives before then waits, since the terminal keeps it all anyway.
  const [ready, setReady] = useState(false);
  useEffect(() => { const timer = setTimeout(() => setReady(true), 450); return () => clearTimeout(timer); }, []);
  // Nothing is drawn after the screen has gone, so a read that comes back late changes nothing.
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  const offset = useRef<number | null>(null), busy = useRef(false), lastActive = useRef(Date.now()), pending = useRef(''), flushing = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cols = session.cols || 80, rows = session.rows || 30;
  const fontSize = Math.max(7.5, Math.min(13, (width - 14) / (cols * CHAR)));
  const read = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      const query = new URLSearchParams({ id: session.id, ...(offset.current !== null ? { since: String(offset.current) } : {}) });
      const out = await api(`/api/terminal/output?${query}`, { project: projectId });
      if (!alive.current) return;
      if (out.data || out.reset) { setFeed(current => ({ seq: current.seq + 1, data: out.data, reset: out.reset })); if (out.data) lastActive.current = Date.now(); }
      offset.current = out.offset; setStatus(out.session?.status || 'running');
    } catch { /* The connection line says why; the next read carries on. */ }
    finally { busy.current = false; }
  }, [projectId, session.id]);
  // About once a second while something is happening, every three seconds when it's quiet; never while away.
  useFocusEffect(useCallback(() => {
    let timer: ReturnType<typeof setTimeout>, stopped = false;
    const loop = async () => { await read(); if (!stopped) timer = setTimeout(loop, Date.now() - lastActive.current < 8000 ? 1000 : 3000); };
    loop();
    return () => { stopped = true; clearTimeout(timer); };
  }, [read]));
  const send = useCallback((data: string) => {
    if (!unlocked) return;
    pending.current += data; lastActive.current = Date.now();
    if (flushing.current) return;
    flushing.current = setTimeout(async () => {
      flushing.current = null;
      const chunk = pending.current; pending.current = '';
      try { await api('/api/terminal/input', { project: projectId, body: { id: session.id, data: chunk } }); setTimeout(read, 250); }
      catch (failure) { if (failure instanceof RelayError && failure.status === 403) { setUnlocked(false); Alert.alert('Locked again', failure.message); } }
    }, 60);
  }, [unlocked, projectId, session.id, read, setUnlocked]);
  const unlock = () => act(async () => { await api('/api/terminal/unlock', { project: projectId, body: { id: session.id }, confirm: 'Type in this terminal from your phone' }); setUnlocked(true); }, undefined, 'Still locked');
  const ended = !['running', 'stopping', 'starting'].includes(status);
  const theme = { background: colors.dark ? '#0b0b0d' : '#fffdf9', foreground: colors.textStrong, cursor: colors.accent, selection: colors.dark ? 'rgba(239,74,46,0.35)' : 'rgba(217,56,30,0.2)', accent: colors.accent };
  return (
    <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={headerHeight}>
      <View style={[styles.bar, { borderBottomColor: colors.border }]}>
        <Orb state={ended ? 'stopped' : unlocked ? 'working' : 'idle'} size={8} />
        <Text style={[styles.barText, { color: colors.muted }]} numberOfLines={1}>{ended ? 'Ended' : unlocked ? 'You can type · locks after 15 quiet minutes' : 'Watching'}{session.cwd ? ` · ${session.cwd.replace(/^\/Users\/[^/]+/, '~')}` : ''}</Text>
        {!unlocked && !ended ? <Button title="Unlock to type" compact kind="primary" icon="faceid" onPress={unlock} /> : null}
      </View>
      <View style={[styles.flex, { backgroundColor: theme.background }]}>
        <TerminalView feed={ready ? feed : WAITING} cols={cols} rows={rows} fontSize={fontSize} theme={theme} typing={unlocked && !ended} onInput={async data => send(data)}
          dom={{ style: { flex: 1, backgroundColor: theme.background }, scrollEnabled: true, keyboardDisplayRequiresUserAction: false } as any} />
      </View>
      {unlocked && !ended ? (
        <View style={[styles.input, { borderTopColor: colors.border, backgroundColor: colors.bg, paddingBottom: Math.max(insets.bottom, 8) }]}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="always" contentContainerStyle={styles.keys}>
            {KEYS.map(([label, data]) => (
              <Pressable key={label} accessibilityRole="button" accessibilityLabel={label} onPress={() => send(data)} style={({ pressed }) => [styles.key, { backgroundColor: pressed ? colors.accentBg : colors.strong, borderColor: colors.border }]}>
                <Text style={[styles.keyText, { color: colors.textStrong }]}>{label}</Text>
              </Pressable>
            ))}
          </ScrollView>
          <View style={[styles.lineBox, { backgroundColor: colors.input, borderColor: colors.border }]}>
            <Text style={[styles.prompt, { color: colors.accent }]}>›</Text>
            <TextInput value={line} onChangeText={setLine} placeholder="Type a command" placeholderTextColor={colors.muted} autoCapitalize="none" autoCorrect={false} spellCheck={false}
              returnKeyType="send" onSubmitEditing={() => { send(`${line}\r`); setLine(''); }} blurOnSubmit={false} style={[styles.lineInput, { color: colors.textStrong }]} accessibilityLabel="Command" />
            <Pressable accessibilityRole="button" accessibilityLabel="Send" onPress={() => { send(`${line}\r`); setLine(''); }} hitSlop={8}>
              <Icon name="return" size={18} color={colors.accent} weight="semibold" />
            </Pressable>
          </View>
        </View>
      ) : <View style={{ height: insets.bottom }} />}
    </KeyboardAvoidingView>
  );
}

export default function TerminalScreen() {
  const { id, session: open } = useLocalSearchParams<{ id: string; session?: string }>();
  const router = useRouter();
  const colors = useColors();
  const relay = useRelay();
  const { width } = useWindowDimensions();
  const { projects } = useCodeshi();
  const folders = projects?.find(item => item.id === id)?.folders || [];
  const { data, error, loading, refresh } = useLoad(() => api('/api/terminal', { project: id }), `terminals:${id}`);
  // Sessions this phone opened or unlocked here can take typing.
  const [unlocked, setUnlocked] = useState<Record<string, boolean>>({});
  const sessions: Session[] = data?.sessions || [];
  const cli: Session | null = data?.cli || null;
  const current = open ? [...sessions, ...(cli ? [cli] : [])].find(item => item.id === open) || null : null;
  useEffect(() => { if (open && data && !current) router.setParams({ session: undefined }); }, [open, data, current, router]);
  const size = { cols: Math.max(40, Math.floor((width - 14) / (12 * CHAR))), rows: 34 };
  async function start(kind: 'shell' | 'cli', folderId?: string) {
    const label = kind === 'cli' ? 'Open the agent CLI on your computer' : `Open a terminal in ${folders.find(item => item.id === folderId)?.name || 'this workspace'}`;
    const value = await act(() => api('/api/terminal/start', { project: id, body: { kind, ...(folderId ? { folderId } : {}), ...size }, confirm: label }), refresh, 'Not opened');
    const made = value?.session?.id || value?.id;
    if (made) { setUnlocked(current => ({ ...current, [made]: true })); router.setParams({ session: made }); }
  }
  function newTerminal() {
    if (folders.length <= 1) { start('shell', folders[0]?.id); return; }
    const options = folders.map(folder => folder.name || folder.path.split('/').pop() || 'Folder');
    if (Platform.OS === 'ios') ActionSheetIOS.showActionSheetWithOptions({ title: 'Open a terminal in', options: [...options, 'Cancel'], cancelButtonIndex: options.length }, index => { if (folders[index]) start('shell', folders[index].id); });
    else Alert.alert('Open a terminal in', undefined, [...folders.map((folder, index) => ({ text: options[index], onPress: () => start('shell', folder.id) })), { text: 'Cancel', style: 'cancel' as const }]);
  }
  const stop = (session: Session) => Alert.alert('End this terminal?', 'Its shell and anything running in it stop on the computer.', [
    { text: 'Cancel', style: 'cancel' }, { text: 'End', style: 'destructive', onPress: () => act(() => api('/api/terminal/stop', { project: id, body: { id: session.id } }), () => { router.setParams({ session: undefined }); return refresh(); }) },
  ]);
  if (current) return (
    <>
      <Stack.Screen options={{
        title: current.kind === 'cli' ? 'Agent CLI' : current.folderName || 'Terminal',
        headerRight: () => <Pressable accessibilityRole="button" accessibilityLabel="End terminal" hitSlop={10} onPress={() => stop(current)}><Icon name="xmark.circle" size={20} color={colors.accent} /></Pressable>,
      }} />
      <SessionView projectId={id} session={current} unlocked={Boolean(unlocked[current.id])} setUnlocked={value => setUnlocked(state => ({ ...state, [current.id]: value }))} />
    </>
  );
  return (
    <>
      <Stack.Screen options={{ title: 'Terminal' }} />
      <Page loading={loading && !data} error={!data ? error : ''} refresh={refresh}>
        {!relay.faceId ? <Text style={[styles.note, { color: colors.warning }]}>Codeshi on your computer has no Face ID key for this app, so it can watch terminals but not type in them. Disconnect and pair again in Settings to type here.</Text> : null}
        {data?.cliAvailable || cli ? (
          <Group title="Agent CLI" footer="The codeshi command, as in the computer’s CLI tab: talk to your agents from a terminal.">
            {cli ? <Row title="Agent CLI" icon="sparkles.rectangle.stack" tint="accent" detail={cli.status === 'running' ? 'Running' : 'Ended'} side={<Pill text={cli.status === 'running' ? 'Live' : 'Ended'} tint={cli.status === 'running' ? 'success' : 'muted'} />} last onPress={() => router.setParams({ session: cli.id })} />
              : <Row title="Open the agent CLI" icon="sparkles.rectangle.stack" tint="accent" detail="Asks for Face ID" last onPress={() => start('cli')} />}
          </Group>
        ) : null}
        <Group title="Terminals">
          {sessions.map(session => (
            <Row key={session.id} title={session.folderName || 'Terminal'} icon="terminal" tint={session.status === 'running' ? 'success' : 'muted'} detail={`${session.shell || 'shell'} · ${(session.cwd || '').replace(/^\/Users\/[^/]+/, '~')}`}
              side={<Orb state={session.status === 'running' ? 'online' : 'idle'} size={8} />} onPress={() => router.setParams({ session: session.id })} />
          ))}
          <Row title="New terminal" icon="plus" tint="accent" detail="Asks for Face ID, then you can type until it’s been quiet for 15 minutes" last onPress={newTerminal} />
        </Group>
        {!sessions.length && !cli ? <Empty icon="terminal" title="No terminals open" text="Terminals you open here or on the computer show up here, live." /> : null}
      </Page>
    </>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  note: { fontSize: 14, lineHeight: 19, marginHorizontal: 24, marginBottom: 16 },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  barText: { flex: 1, fontSize: 12 },
  input: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 8, gap: 8 },
  keys: { paddingHorizontal: 10, gap: 6 },
  key: { minWidth: 42, height: 34, borderRadius: 9, borderWidth: StyleSheet.hairlineWidth, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 10 },
  keyText: { fontFamily: mono, fontSize: 14, fontWeight: '600' },
  lineBox: { flexDirection: 'row', alignItems: 'center', gap: 8, marginHorizontal: 10, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 12, minHeight: 42 },
  prompt: { fontFamily: mono, fontSize: 16, fontWeight: '700' },
  lineInput: { flex: 1, fontFamily: mono, fontSize: 15, paddingVertical: 9 },
});
