// Pictures: the workspace's page, or a simulator, as a picture from the computer, from anywhere. Tap it and the tap
// happens there; swipe to scroll; type into what you tapped; go back or reload. A new picture comes back after each,
// and every few seconds while you're using it, so hot reload shows up too. Point and tell: mark a part of it and say
// what should change, and the element, its code and a picture of it go into the message box. Live video streams the
// same page or simulator instead, when the network allows it.
//
// Pictures pass through the relay, so each page or simulator has a number of them, shown at the bottom, and a picture
// that hasn't changed isn't sent again.
import { Image } from 'expo-image';
import { Stack, useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActionSheetIOS, ActivityIndicator, Alert, AppState, KeyboardAvoidingView, Modal, PanResponder, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import LiveVideo from '@/components/live-video';
import { Button, Empty, Icon } from '@/components/ui';
import { api } from '@/relay/connection';
import { handToChat } from '@/state/compose';
import { useColors } from '@/theme';

type Reply = {
  id: string; hash: string; same?: boolean; image?: string; mime?: string; width?: number; height?: number;
  url?: string; title?: string; canGoBack?: boolean; device?: string; used: number; limit: number; today: number; dayLimit: number;
};
type Box = { fx: number; fy: number; fw: number; fh: number };
type Device = 'phone' | 'tablet' | 'laptop';
const DEVICE_NAMES: Record<Device, string> = { phone: 'Phone size', tablet: 'Tablet size', laptop: 'Laptop size' };
// Pictures refresh on their own for this long after you last did something, then wait for you.
const WATCH = 90_000, EVERY = 5_000;

export default function Pictures() {
  const { id, kind, target, name, video: startVideo, taps } = useLocalSearchParams<{ id: string; kind: 'page' | 'simulator'; target: string; name?: string; video?: string; taps?: string }>();
  const router = useRouter();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const page = kind === 'page', ios = !page && target.startsWith('ios:'), canTap = page || taps === '1';

  const [session, setSession] = useState<string | null>(null);
  const [shot, setShot] = useState<{ uri: string; width: number; height: number; hash: string } | null>(null);
  const [info, setInfo] = useState<Omit<Reply, 'id' | 'hash' | 'image'> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [device, setDevice] = useState<Device>('phone');
  const [mode, setMode] = useState<'touch' | 'mark'>('touch');
  const [box, setBox] = useState<Box | null>(null);
  const [marked, setMarked] = useState<Box | null>(null);
  const [note, setNote] = useState('');
  const [typing, setTyping] = useState(false);
  const [text, setText] = useState('');
  const [video, setVideo] = useState<{ id: string; offer: string; iceServers: { urls: string[] }[] } | null>(null);
  const [videoState, setVideoState] = useState('');
  const [area, setArea] = useState({ width: 0, height: 0 });
  const [touched, setTouched] = useState(Date.now());
  const [tick, setTick] = useState(0);
  const queue = useRef(Promise.resolve()), sessionRef = useRef<string | null>(null), hashRef = useRef(''), modeRef = useRef(mode), videoRef = useRef(video);
  modeRef.current = mode; videoRef.current = video;

  const apply = useCallback((reply: Reply) => {
    const { image, hash, mime, ...rest } = reply;
    setInfo(rest); setError('');
    // The size the computer actually opened the page at, so the size button matches the picture.
    if (reply.device && reply.device in DEVICE_NAMES) setDevice(reply.device as Device);
    if (!reply.same && image) { hashRef.current = hash; setShot({ uri: `data:${mime || 'image/jpeg'};base64,${image}`, width: reply.width || 390, height: reply.height || 844, hash }); }
  }, []);
  // One thing at a time, in the order you did them.
  const later = useCallback((work: () => Promise<unknown>) => {
    queue.current = queue.current.then(async () => {
      setBusy(true);
      try { await work(); }
      catch (failure: any) { if (failure?.status === 404 || failure?.status === 429) setError(failure.message); else Alert.alert('Not done', failure?.message || 'Try again.'); }
      finally { setBusy(false); }
    });
  }, []);

  const open = useCallback((size: Device) => later(async () => {
    setShot(null); setError('');
    if (page) {
      const reply: Reply = await api('/api/preview/page/open', { project: id, body: { url: target, device: size } });
      sessionRef.current = reply.id; setSession(reply.id); apply(reply);
    } else {
      const reply: Reply = await api(`/api/preview/simulator?${new URLSearchParams({ id: target })}`, { project: id });
      sessionRef.current = target; setSession(target); apply(reply);
    }
    setTouched(Date.now());
  }), [later, page, id, target, apply]);
  useEffect(() => {
    open('phone');
    return () => {
      if (videoRef.current) api('/api/preview/video/stop', { project: id, body: { id: videoRef.current.id } }).catch(() => {});
      if (page && sessionRef.current) api('/api/preview/page/close', { project: id, body: { id: sessionRef.current } }).catch(() => {});
    };
    // Opened once; changing size opens it again below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Something done on the page or simulator; a new picture comes back with it, unless video is showing it.
  const act = useCallback((action: Record<string, unknown>) => later(async () => {
    const current = sessionRef.current; if (!current) return;
    setTouched(Date.now());
    const body = { id: current, since: hashRef.current, ...action, ...(videoRef.current ? { picture: false } : {}) };
    const reply = await api(page ? '/api/preview/page/input' : '/api/preview/simulator/input', { project: id, body });
    if (!videoRef.current) apply(reply);
  }), [later, page, id, apply]);
  const refresh = useCallback((quiet = false) => {
    if (!sessionRef.current || videoRef.current) return;
    if (!quiet) setTouched(Date.now());
    later(async () => {
      const current = sessionRef.current!;
      const reply = page ? await api('/api/preview/page/shot', { project: id, body: { id: current, since: hashRef.current } })
        : await api(`/api/preview/simulator?${new URLSearchParams({ id: current, since: hashRef.current })}`, { project: id });
      apply(reply);
    });
  }, [later, page, id, apply]);

  // While you're using it, a new picture every few seconds, sent only if something changed.
  useFocusEffect(useCallback(() => {
    const timer = setInterval(() => setTick(value => value + 1), EVERY);
    return () => clearInterval(timer);
  }, []));
  const watching = Date.now() - touched < WATCH;
  useEffect(() => {
    if (!tick || busy || !watching || video || marked || error || AppState.currentState !== 'active') return;
    refresh(true);
    // Only the tick starts a refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick]);

  // Where the picture is drawn: as large as fits, centred.
  const drawn = useMemo(() => {
    if (!shot || !area.width || !area.height) return null;
    const scale = Math.min(area.width / shot.width, area.height / shot.height);
    const width = shot.width * scale, height = shot.height * scale;
    return { left: (area.width - width) / 2, top: (area.height - height) / 2, width, height };
  }, [shot, area]);
  const drawnRef = useRef(drawn); drawnRef.current = drawn;

  // Taps, swipes and, while marking, a box. Positions go to the computer as fractions of the picture.
  const start = useRef({ x: 0, y: 0 });
  const responder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderGrant: event => { start.current = { x: event.nativeEvent.locationX, y: event.nativeEvent.locationY }; },
    onPanResponderMove: (_event, gesture) => {
      const size = drawnRef.current; if (!size || modeRef.current !== 'mark') return;
      setBox(boxOf(start.current, gesture.dx, gesture.dy, size));
    },
    onPanResponderRelease: (_event, gesture) => {
      const size = drawnRef.current; if (!size) return;
      const fx = clamp(start.current.x / size.width), fy = clamp(start.current.y / size.height);
      const moved = Math.hypot(gesture.dx, gesture.dy) > 10;
      if (modeRef.current === 'mark') { setBox(null); setMarked(moved ? boxOf(start.current, gesture.dx, gesture.dy, size) : { fx, fy, fw: 0, fh: 0 }); return; }
      if (!moved) act({ action: 'tap', fx, fy });
      else act({ action: 'swipe', fx, fy, tx: clamp((start.current.x + gesture.dx) / size.width), ty: clamp((start.current.y + gesture.dy) / size.height) });
    },
  }), [act]);

  const pick = () => {
    if (!marked || !sessionRef.current) return;
    const chosen = marked, words = note.trim();
    later(async () => {
      const body = { id: sessionRef.current, ...chosen, note: words, ...(page ? {} : { name: name || 'the simulator' }) };
      const result = await api(page ? '/api/preview/page/pick' : '/api/preview/simulator/pick', { project: id, body });
      handToChat(id, { text: result.text, files: [{ id: result.attachment.id, name: result.attachment.name, uri: result.thumbnail || shot?.uri || '' }] });
      setMarked(null); setNote(''); setMode('touch');
      router.dismissTo({ pathname: '/workspace/[id]', params: { id } });
    });
  };
  const toggleVideo = () => later(async () => {
    if (video) { await api('/api/preview/video/stop', { project: id, body: { id: video.id } }).catch(() => {}); setVideo(null); setVideoState(''); setTouched(Date.now()); return; }
    if (!sessionRef.current) return;
    setVideoState('starting');
    try {
      const stream = await api('/api/preview/video/start', { project: id, body: { kind: page ? 'page' : 'simulator', id: sessionRef.current } });
      setVideo({ id: stream.id, offer: stream.offer, iceServers: stream.iceServers || [] });
    } catch (failure) { setVideoState(''); throw failure; }
  });
  useEffect(() => { if (startVideo === '1' && session && !video && !videoState) toggleVideo(); /* Once, when asked to open with video. */ // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session]);
  // A video that doesn't connect within a while falls back to pictures.
  useEffect(() => {
    if (!video || videoState === 'connected') return;
    const timer = setTimeout(() => { if (videoRef.current?.id === video.id) { Alert.alert('Video didn’t connect', 'This network doesn’t let the phone and the computer connect directly. Pictures still work.'); toggleVideo(); } }, 15_000);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [video, videoState]);
  const answer = useCallback(async (sdp: string) => { const current = videoRef.current; if (current) await api('/api/preview/video/answer', { project: id, body: { id: current.id, answer: sdp } }); }, [id]);
  const onVideoState = useCallback(async (state: string) => { setVideoState(state); }, []);

  const chooseSize = () => {
    const sizes: Device[] = ['phone', 'tablet', 'laptop'];
    const choose = (index: number) => { const next = sizes[index]; if (next && next !== device) { setDevice(next); if (video) toggleVideo(); open(next); } };
    if (Platform.OS === 'ios') ActionSheetIOS.showActionSheetWithOptions({ title: 'Show the page at', options: [...sizes.map(size => `${DEVICE_NAMES[size]}${size === device ? ' ✓' : ''}`), 'Cancel'], cancelButtonIndex: sizes.length }, choose);
    else Alert.alert('Show the page at', undefined, [...sizes.map((size, index) => ({ text: DEVICE_NAMES[size], onPress: () => choose(index) })), { text: 'Cancel', style: 'cancel' as const }]);
  };
  const simulatorMenu = () => {
    const items: { label: string; run(): void }[] = [
      { label: 'Open a link…', run: () => Alert.prompt?.('Open a link in the simulator', 'Such as https://… or your app’s own link, myapp://…', value => value && act({ action: 'open', url: value })) },
      ...(ios ? [{ label: 'Light appearance', run: () => act({ action: 'appearance', dark: false }) }, { label: 'Dark appearance', run: () => act({ action: 'appearance', dark: true }) }] : []),
    ];
    if (Platform.OS === 'ios') ActionSheetIOS.showActionSheetWithOptions({ options: [...items.map(item => item.label), 'Cancel'], cancelButtonIndex: items.length }, index => items[index]?.run());
  };
  const sendText = () => { const value = text; if (!value) return; setText(''); act({ action: 'type', text: value }); };

  const title = info?.title || name || (page ? 'Pictures' : 'Simulator');
  return (
    <>
      <Stack.Screen options={{
        title,
        headerRight: () => (
          <View style={styles.headerButtons}>
            {page ? <Pressable accessibilityRole="button" accessibilityLabel="Page size" hitSlop={8} onPress={chooseSize}><Icon name={device === 'phone' ? 'iphone' : device === 'tablet' ? 'ipad' : 'laptopcomputer'} size={20} color={colors.accent} /></Pressable> : null}
            {!page ? <Pressable accessibilityRole="button" accessibilityLabel="Simulator actions" hitSlop={8} onPress={simulatorMenu}><Icon name="ellipsis.circle" size={20} color={colors.accent} /></Pressable> : null}
          </View>
        ),
      }} />
      <KeyboardAvoidingView style={[styles.page, { backgroundColor: colors.bg }]} behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={insets.top + 44}>
        <View style={styles.area} onLayout={event => setArea({ width: event.nativeEvent.layout.width, height: event.nativeEvent.layout.height })}>
          {error && !shot ? (
            <Empty icon="exclamationmark.triangle" title="Couldn’t show this" text={error}><Button title="Try again" compact onPress={() => open(device)} /></Empty>
          ) : !shot || !drawn ? (
            <View style={styles.center}><ActivityIndicator color={colors.muted} /><Text style={[styles.status, { color: colors.muted }]}>{page ? 'Opening the page on your computer…' : 'Taking a picture of the simulator…'}</Text></View>
          ) : (
            <View style={[styles.frame, { left: drawn.left, top: drawn.top, width: drawn.width, height: drawn.height, borderColor: colors.border }]}>
              <Image source={{ uri: shot.uri }} style={StyleSheet.absoluteFill} contentFit="fill" transition={0} accessibilityLabel={`Picture of ${title}`} />
              {video ? (
                <View style={StyleSheet.absoluteFill} pointerEvents="none">
                  <LiveVideo offer={video.offer} iceServers={video.iceServers} onAnswer={answer} onState={onVideoState}
                    dom={{ style: { flex: 1, backgroundColor: 'transparent' }, scrollEnabled: false, bounces: false, mediaPlaybackRequiresUserAction: false, allowsInlineMediaPlayback: true, containerStyle: { flex: 1, backgroundColor: 'transparent' } } as any} />
                </View>
              ) : null}
              <View style={StyleSheet.absoluteFill} {...responder.panHandlers} accessibilityHint={mode === 'mark' ? 'Tap or drag to mark part of the page' : 'Tap to tap here, drag to scroll'}>
                {box ? <View pointerEvents="none" style={[styles.box, { borderColor: colors.accent, backgroundColor: colors.accentBg, left: box.fx * drawn.width, top: box.fy * drawn.height, width: box.fw * drawn.width, height: box.fh * drawn.height }]} /> : null}
                {marked ? <View pointerEvents="none" style={[styles.box, { borderColor: colors.accent, backgroundColor: colors.accentBg, ...(marked.fw ? { left: marked.fx * drawn.width, top: marked.fy * drawn.height, width: marked.fw * drawn.width, height: marked.fh * drawn.height } : { left: marked.fx * drawn.width - 14, top: marked.fy * drawn.height - 14, width: 28, height: 28, borderRadius: 14 }) }]} /> : null}
              </View>
              {busy ? <View pointerEvents="none" style={[styles.spinner, { backgroundColor: colors.panel }]}><ActivityIndicator size="small" color={colors.muted} /></View> : null}
            </View>
          )}
        </View>

        {mode === 'mark' ? <Text style={[styles.hint, { color: colors.accent }]}>Point and tell: tap an element, or drag a box around part of it.</Text> : null}
        {!canTap && !video ? <Text style={[styles.hint, { color: colors.muted }]}>Taps in an iOS simulator need idb on the computer. Pictures, links and appearance work without it.</Text> : null}
        {typing ? (
          <View style={[styles.typeBar, { borderColor: colors.border, backgroundColor: colors.input }]}>
            <TextInput value={text} onChangeText={setText} placeholder="Type into what you tapped" placeholderTextColor={colors.muted} style={[styles.typeInput, { color: colors.textStrong }]}
              autoFocus autoCapitalize="none" autoCorrect={false} onSubmitEditing={sendText} returnKeyType="send" blurOnSubmit={false} accessibilityLabel="Text to type" />
            <Pressable accessibilityRole="button" accessibilityLabel="Press Enter" hitSlop={6} onPress={() => act(page ? { action: 'key', key: 'enter' } : ios ? { action: 'type', text: '\n' } : { action: 'key', key: 'enter' })} style={styles.typeKey}><Icon name="return" size={17} color={colors.muted} /></Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel="Delete" hitSlop={6} onPress={() => act(page ? { action: 'key', key: 'backspace' } : { action: 'key', key: 'delete' })} style={styles.typeKey}><Icon name="delete.left" size={17} color={colors.muted} /></Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel="Type it" disabled={!text} onPress={sendText} style={[styles.send, { backgroundColor: text ? colors.accent : colors.strong }]}><Icon name="arrow.up" size={15} color={text ? colors.onAccent : colors.muted} weight="bold" /></Pressable>
          </View>
        ) : null}
        <View style={[styles.bar, { paddingBottom: typing ? 8 : Math.max(insets.bottom, 10), borderTopColor: colors.border }]}>
          {page ? <Tool icon="chevron.left" label="Back" disabled={!info?.canGoBack} onPress={() => act({ action: 'back' })} />
            : !ios ? <Tool icon="chevron.left" label="Back" onPress={() => act({ action: 'key', key: 'back' })} /> : null}
          {page ? <Tool icon="arrow.clockwise" label="Reload the page" onPress={() => act({ action: 'reload' })} />
            : canTap ? <Tool icon="house" label="Home" onPress={() => act(ios ? { action: 'home' } : { action: 'key', key: 'home' })} /> : null}
          {canTap ? <Tool icon="keyboard" label="Type" on={typing} onPress={() => setTyping(value => !value)} /> : null}
          <Tool icon="hand.point.up.left" label="Point and tell" on={mode === 'mark'} onPress={() => { setMode(value => (value === 'mark' ? 'touch' : 'mark')); setTouched(Date.now()); }} />
          <Tool icon={video ? 'video.fill' : 'video'} label={video ? 'Stop live video' : 'Live video'} on={Boolean(video)} onPress={toggleVideo} />
          <View style={styles.count}>
            <Text style={[styles.countText, { color: colors.muted }]} numberOfLines={1}>
              {video ? (videoState === 'connected' ? 'Live video' : videoState === 'failed' || videoState === 'unsupported' ? 'Video didn’t connect' : 'Connecting video…')
                : info ? `${info.used} of ${info.limit} pictures` : ''}
            </Text>
            {!video && info ? <Text style={[styles.countText, { color: colors.faint }]} numberOfLines={1}>{watching ? 'Updating' : 'Paused · tap ↻'}</Text> : null}
          </View>
          <Tool icon="arrow.triangle.2.circlepath" label="New picture" disabled={Boolean(video)} onPress={() => refresh()} />
        </View>
      </KeyboardAvoidingView>

      <Modal visible={Boolean(marked)} transparent animationType="slide" onRequestClose={() => setMarked(null)}>
        <KeyboardAvoidingView style={styles.sheetWrap} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <Pressable style={styles.flex} accessibilityLabel="Cancel" onPress={() => setMarked(null)} />
          <View style={[styles.sheet, { backgroundColor: colors.panel, borderColor: colors.border, paddingBottom: Math.max(insets.bottom, 16) }]}>
            <Text style={[styles.sheetTitle, { color: colors.textStrong }]}>What should change here?</Text>
            <Text style={[styles.sheetText, { color: colors.muted }]}>{page ? 'Codeshi adds the element, where its code is and a picture of it to your message.' : 'Codeshi adds a picture of this part of the screen to your message.'}</Text>
            <TextInput value={note} onChangeText={setNote} placeholder="Say what you want (optional)" placeholderTextColor={colors.muted} multiline autoFocus
              style={[styles.note, { color: colors.textStrong, backgroundColor: colors.input, borderColor: colors.border }]} accessibilityLabel="What should change" />
            <View style={styles.sheetButtons}>
              <Button title="Cancel" compact onPress={() => setMarked(null)} style={styles.flex} />
              <Button title="Add to message" kind="primary" compact icon="text.bubble" busy={busy} onPress={pick} style={styles.flex} />
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </>
  );
}

const clamp = (value: number) => Math.min(1, Math.max(0, value));
function boxOf(start: { x: number; y: number }, dx: number, dy: number, size: { width: number; height: number }): Box {
  const x1 = clamp(Math.min(start.x, start.x + dx) / size.width), y1 = clamp(Math.min(start.y, start.y + dy) / size.height);
  const x2 = clamp(Math.max(start.x, start.x + dx) / size.width), y2 = clamp(Math.max(start.y, start.y + dy) / size.height);
  return { fx: x1, fy: y1, fw: x2 - x1, fh: y2 - y1 };
}

function Tool({ icon, label, onPress, disabled, on }: { icon: any; label: string; onPress(): void; disabled?: boolean; on?: boolean }) {
  const colors = useColors();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled, selected: on }} disabled={disabled} hitSlop={6} onPress={onPress}
      style={[styles.tool, on && { backgroundColor: colors.accentBg }, disabled && { opacity: 0.35 }]}>
      <Icon name={icon} size={19} color={on ? colors.accent : colors.text} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  page: { flex: 1 },
  area: { flex: 1, margin: 12 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24 },
  status: { fontSize: 15, textAlign: 'center' },
  frame: { position: 'absolute', borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden', backgroundColor: '#fff' },
  box: { position: 'absolute', borderWidth: 2, borderRadius: 4 },
  spinner: { position: 'absolute', top: 8, right: 8, borderRadius: 14, padding: 6 },
  hint: { fontSize: 13, textAlign: 'center', marginHorizontal: 20, marginBottom: 6 },
  headerButtons: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 2, paddingHorizontal: 8, paddingTop: 8, borderTopWidth: StyleSheet.hairlineWidth },
  tool: { width: 40, height: 36, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  count: { flex: 1, alignItems: 'center' },
  countText: { fontSize: 11, fontVariant: ['tabular-nums'] },
  typeBar: { flexDirection: 'row', alignItems: 'center', marginHorizontal: 12, marginBottom: 8, borderRadius: 22, borderWidth: StyleSheet.hairlineWidth, paddingLeft: 14, paddingRight: 5, paddingVertical: 4, gap: 4 },
  typeInput: { flex: 1, fontSize: 16, paddingVertical: 7 },
  typeKey: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },
  send: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  sheetWrap: { flex: 1, backgroundColor: 'rgba(0,0,0,0.35)' },
  sheet: { borderTopLeftRadius: 22, borderTopRightRadius: 22, borderWidth: StyleSheet.hairlineWidth, padding: 18, gap: 10 },
  sheetTitle: { fontSize: 18, fontWeight: '700' },
  sheetText: { fontSize: 14, lineHeight: 19 },
  note: { minHeight: 80, maxHeight: 160, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, padding: 12, fontSize: 16, textAlignVertical: 'top' },
  sheetButtons: { flexDirection: 'row', gap: 10 },
});
