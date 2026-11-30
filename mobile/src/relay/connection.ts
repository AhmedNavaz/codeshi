// The app's connection to Codeshi on your computer, through the encrypted relay. It speaks exactly what the phone page
// speaks (public/phone-remote.mjs): the same pairing, the same sealed mailbox and the same request IDs, so the computer
// treats the app as one more paired browser and keeps all of its checks. The protocol itself is imported from the phone
// page's own files, never copied.
import * as SecureStore from 'expo-secure-store';
import { AppState, Platform } from 'react-native';

import remoteSettings from '../../../remote/firebase-public.json';
import {
  changeMessage, FirebasePhoneClient, firebaseConfig, handoverKeys, handoverMeeting, handoverShared, normalizeHandoverCode, open, REMOTE_BUSY,
  roomKey, seal, token,
} from '../../../public/phone-firebase.mjs';
import { conversationRoute, decodeConversation, TRANSFER_ENCODING } from '../../../public/phone-transfer.mjs';

export type Phase = 'loading' | 'unpaired' | 'connecting' | 'approve' | 'active';
// known: this app has a saved, approved connection, so a reconnect keeps the app open instead of showing pairing.
// faceId: this app paired with a Face ID key, so it can merge, commit, undo and change settings (#207).
export type RelayState = { phase: Phase; code: string; message: string; online: boolean; known: boolean; faceId: boolean };
export type RelayEvent = 'update' | 'projects' | 'ready' | 'error';
type Session = { room: string; secret: string };
type Reply = { id?: string; status?: number; body?: any; state?: string; code?: string; transfer?: { encoding: string; base: string }; [key: string]: any };
type Entry = { id: string; resolve(value: Reply): void; reject(error: unknown): void; resend(): void; pause(): void; resume(): void };

export class RelayError extends Error {
  status?: number; details?: any;
  constructor(message: string, status?: number, details?: any) { super(message); this.status = status; this.details = details; }
}

// How long a request waits for its reply while the app is in front, how often it asks again, and the least it gets back
// after the app was away. The computer accepts a new request for 30 seconds after it was made.
const WAIT_MS = 25000, ASK_AGAIN_MS = 4000, RETURN_MS = 8000, RECONNECT_MS = 5000;
export const UNREACHABLE = 'Can’t reach your computer. Check that it’s awake, online and running Codeshi.';
const EXPIRED = 'This connection expired or was removed. On your computer, choose Remote access → Away from home and scan the new QR code.';
const CODE_FAILED = 'That code didn’t work. A code works once, for 5 minutes. Choose Move to another browser again for a new one.';

const config = firebaseConfig(remoteSettings);
const KEYS = { session: `codeshi.session.${config.projectId}`, auth: `codeshi.auth.${config.projectId}`, device: `codeshi.device.${config.projectId}`, faceId: `codeshi.faceid.${config.projectId}`, faceIdOn: `codeshi.faceid-on.${config.projectId}` };
// Kept in the Keychain, never backed up or moved to another device: the room key is the whole connection.
const STORE = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };
async function read<T>(key: string): Promise<T | null> {
  try { const value = await SecureStore.getItemAsync(key, STORE); return value ? JSON.parse(value) as T : null; } catch { return null; }
}
function write(key: string, value: unknown) {
  (value === null ? SecureStore.deleteItemAsync(key, STORE) : SecureStore.setItemAsync(key, JSON.stringify(value), STORE)).catch(() => { /* Works for this session. */ });
}

// The Face ID key (#207). Made at pairing, its private half is kept in the Keychain where only Face ID on this phone can
// read it, and never leaves the phone or goes in a backup; its public half goes with the pairing request you allow on the
// computer. A merge, commit, push, undo or settings change is signed with it, and the computer checks the signature.
const FACE_ID = { requireAuthentication: true, keychainAccessible: SecureStore.WHEN_PASSCODE_SET_THIS_DEVICE_ONLY };
const base64 = (bytes: Uint8Array) => { let text = ''; for (const byte of bytes) text += String.fromCharCode(byte); return btoa(text); };
const unbase64 = (text: string) => Uint8Array.from(atob(text), char => char.charCodeAt(0));
async function makeFaceIdKey(): Promise<string | null> {
  try {
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair;
    await SecureStore.setItemAsync(KEYS.faceId, base64(new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey))), FACE_ID);
    return base64(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)));
  } catch { return null; } // No Face ID or passcode on this phone: it can look and act, but not change.
}
async function signChange(prompt: string, room: string, request: object) {
  let stored: string | null = null;
  try { stored = await SecureStore.getItemAsync(KEYS.faceId, { ...FACE_ID, authenticationPrompt: prompt }); }
  catch { throw new RelayError('Face ID didn’t confirm this, so nothing changed.'); }
  if (!stored) throw new RelayError('This app has no Face ID key. Disconnect it in Settings and pair it again to merge, commit or change settings from here.');
  const key = await crypto.subtle.importKey('pkcs8', unbase64(stored), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  return base64(rawSignature(new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, await changeMessage(room, request)))));
}
// WebCrypto signs as r and s, 32 bytes each, which is what the computer checks. A native library that answers in DER is
// converted to that, so the signature means the same either way.
export function rawSignature(signature: Uint8Array) {
  if (signature.length === 64) return signature;
  if (signature[0] !== 0x30) throw new RelayError('Face ID signed this in a form Codeshi can’t read.');
  let at = 2;
  if (signature[1] & 0x80) at = 2 + (signature[1] & 0x7f);
  const part = () => {
    if (signature[at] !== 0x02) throw new RelayError('Face ID signed this in a form Codeshi can’t read.');
    const length = signature[at + 1], bytes = signature.slice(at + 2, at + 2 + length); at += 2 + length;
    const trimmed = bytes.slice(Math.max(0, bytes.length - 32));
    const out = new Uint8Array(32); out.set(trimmed, 32 - trimmed.length); return out;
  };
  const r = part(), s = part(), out = new Uint8Array(64); out.set(r, 0); out.set(s, 32); return out;
}

// What the QR code, the link from Move to another browser or its typed code carry.
export function parseConnection(text: string): { session?: Session; code?: string } | null {
  const link = String(text || '').match(/#remote=([a-f0-9]{64})\.([a-f0-9]{64})(?![a-f0-9])/);
  if (link) return { session: { room: link[1], secret: link[2] } };
  const code = normalizeHandoverCode(text);
  return code ? { code } : null;
}

const deviceName = () => `Codeshi app · ${Platform.OS === 'ios' ? (Platform.isPad ? 'iPad' : 'iPhone') : Platform.OS === 'android' ? 'Android' : 'phone'}`;

class Relay {
  state: RelayState = { phase: 'loading', code: '', message: '', online: true, known: false, faceId: false };
  private listeners = new Set<(state: RelayState) => void>();
  private events = new Set<(type: RelayEvent) => void>();
  private client: any = null;
  private key: CryptoKey | null = null;
  private room: string | null = null;
  private stopWatching: (() => void) | null = null;
  private canWatch = false;
  private chain: Promise<unknown> = Promise.resolve();
  private awaiting: Entry | null = null;
  private conversation: any = null;
  private heard = 0;
  private hidden = AppState.currentState === 'background';
  private auth: unknown = null;
  private device: string | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private started = false;
  private saved: Session | null = null;

  constructor() {
    AppState.addEventListener('change', next => {
      const hidden = next === 'background';
      if (hidden === this.hidden) return;
      this.hidden = hidden;
      if (!hidden && this.state.phase === 'connecting' && this.saved) { this.reconnect(this.saved); return; }
      if (!this.client) return;
      if (hidden) {
        this.awaiting?.pause(); this.stopWatching?.(); this.stopWatching = null;
        // The computer holds an alert back while the app is open, and sends it to the lock screen once it says it left.
        if (this.state.phase === 'active') this.tell({ kind: 'session', active: false });
      } else {
        this.watch(); this.awaiting?.resume(); this.emit('ready');
        if (this.state.phase === 'active') this.request({ kind: 'session' }).catch(() => { /* The next request says. */ });
      }
    });
  }

  subscribe(listener: (state: RelayState) => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  onEvent(listener: (type: RelayEvent) => void) { this.events.add(listener); return () => { this.events.delete(listener); }; }
  private set(patch: Partial<RelayState>) {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener(this.state);
  }
  private emit(type: RelayEvent) { for (const listener of this.events) listener(type); }

  private useClient() {
    // Typed from the shared JavaScript, whose defaults are narrower than what the app passes.
    const options: any = {
      fetchImpl: (...args: Parameters<typeof fetch>) => fetch(...args),
      load: () => this.auth,
      save: (value: unknown) => { this.auth = value; write(KEYS.auth, value); },
    };
    this.client ||= new FirebasePhoneClient(config, options);
    return this.client;
  }
  private deviceId() {
    if (!this.device || !/^[a-f0-9]{32}$/.test(this.device)) { this.device = token(16); write(KEYS.device, this.device); }
    return this.device;
  }
  private unpair(message = EXPIRED) {
    write(KEYS.session, null); write(KEYS.faceIdOn, null); SecureStore.deleteItemAsync(KEYS.faceId).catch(() => {}); this.saved = null; clearTimeout(this.retry as any);
    this.stopWatching?.(); this.stopWatching = null; this.canWatch = false; this.room = null; this.key = null;
    this.awaiting?.reject(new RelayError(message, 401)); this.awaiting = null; this.conversation = null;
    this.set({ phase: 'unpaired', code: '', message, known: false, faceId: false });
  }

  async start() {
    if (this.started) return;
    this.started = true;
    this.auth = await read(KEYS.auth);
    this.device = await read<string>(KEYS.device);
    this.set({ faceId: (await read<boolean>(KEYS.faceIdOn)) === true });
    const saved = await read<Session>(KEYS.session);
    if (!saved) { this.set({ phase: 'unpaired' }); return; }
    this.set({ known: true });
    this.reconnect(saved);
  }
  // A saved connection that can't be reached yet, with the phone offline or the computer asleep, is tried again.
  private reconnect(session: Session) {
    clearTimeout(this.retry as any);
    this.saved = session;
    this.set({ phase: this.state.phase === 'active' ? 'active' : 'connecting', message: '' });
    this.connect(session).catch(error => {
      if (this.state.phase === 'unpaired' || this.state.phase === 'active') return;
      this.set({ phase: 'connecting', message: error?.message || UNREACHABLE, online: false });
      this.retry = setTimeout(() => { if (!this.hidden) this.reconnect(session); }, RECONNECT_MS);
    });
  }

  // Whatever was scanned or pasted: the QR link, the link from Move to another browser, or its 8-character code.
  async pair(text: string) {
    const found = parseConnection(text);
    if (!found) throw new RelayError('That isn’t a Codeshi QR code or code. On your computer, choose Remote access → Away from home.');
    this.set({ phase: 'connecting', message: '' });
    try {
      if (found.session) await this.connect(found.session);
      else await this.redeem(found.code!);
    } catch (error: any) {
      if (this.state.phase !== 'active') this.set({ phase: 'unpaired', message: error?.message || UNREACHABLE });
      throw error;
    }
  }

  private async connect(session: Session) {
    if (!/^[a-f0-9]{64}$/.test(session.room || '')) throw new RelayError('Scan a new QR code on your computer.');
    this.room = session.room; this.key = await roomKey(session.secret);
    const client = this.useClient();
    const identity = await client.identity(), meta = await client.request(`rooms/${this.room}/meta`);
    if (!meta || meta.expiresAt <= Date.now() || (meta.peer && meta.peer !== identity.uid)) { this.unpair(); throw new RelayError(EXPIRED, 401); }
    write(KEYS.session, session);
    this.canWatch = meta.peer === identity.uid;
    if (meta.state === 'waiting') {
      const code = String(100000 + crypto.getRandomValues(new Uint32Array(1))[0] % 900000);
      this.set({ phase: 'approve', code, message: '' });
      const signKey = await makeFaceIdKey();
      write(KEYS.faceIdOn, Boolean(signKey)); this.set({ faceId: Boolean(signKey) });
      const result = await this.request({ kind: 'pair', name: deviceName(), code, deviceId: this.deviceId(), ...(signKey ? { signKey } : {}) });
      if (result?.state === 'active') this.activate();
    } else {
      this.watch();
      const result = await this.request({ kind: 'session' });
      if (result.state === 'active') this.activate();
      else this.set({ phase: 'approve', code: result.code || '' });
    }
  }
  // The typed code only opens a meeting point. The connection's own key arrives sealed with a fresh key exchange.
  private async redeem(code: string) {
    let target: Session;
    try {
      const meeting = await handoverMeeting(code);
      this.room = meeting.room; this.key = await roomKey(meeting.secret);
      const meta = await this.useClient().request(`rooms/${this.room}/meta`);
      if (!meta || meta.state !== 'waiting' || meta.expiresAt <= Date.now()) throw new RelayError(CODE_FAILED);
      const mine = await handoverKeys(), result = await this.request({ kind: 'meet', pub: mine.pub });
      target = await open(await handoverShared(mine.privateKey, result.pub, this.room), this.room, 'handover', result.box);
    } catch (error: any) {
      this.stopWatching?.(); this.stopWatching = null; this.canWatch = false; this.room = null;
      const reach = error?.message === REMOTE_BUSY || /^Can’t reach/.test(error?.message || '');
      throw new RelayError(reach ? error.message : CODE_FAILED);
    }
    this.stopWatching?.(); this.stopWatching = null; this.canWatch = false;
    await this.connect(target);
  }
  private activate() {
    if (this.state.phase === 'active') return;
    this.set({ phase: 'active', code: '', message: '', online: true, known: true });
    this.emit('ready');
  }

  // Firebase permits reading replies only after the computer has claimed this phone, so wait for its metadata.
  private async watchAfterClaim(uid: string, requestId: string) {
    while (this.awaiting?.id === requestId) {
      const meta = await this.client.request(`rooms/${this.room}/meta`);
      if (this.awaiting?.id !== requestId) return;
      if (!meta || meta.expiresAt <= Date.now() || (meta.peer && meta.peer !== uid)) { this.unpair(); throw new RelayError(EXPIRED, 401); }
      if (meta.peer === uid) { this.canWatch = true; this.watch(); return; }
      await new Promise(resolve => setTimeout(resolve, 250));
    }
  }
  // Seals a fresh copy each time, so Firebase passes even a repeat on to the computer.
  private async put(request: object) {
    const identity = await this.client.identity();
    await this.client.request(`rooms/${this.room}/request`, 'PUT', { uid: identity.uid, box: await seal(this.key, this.room, 'request', request) });
    return identity;
  }
  // A reply can go missing: written while the app was away or its stream reconnecting, or replaced by a progress update
  // before the app read it. So an unanswered request is asked again with the same ID. The computer acts on an ID once and
  // answers a repeat from the reply it kept, so Send, Stop and approvals still run only once.
  private packet(value: Record<string, unknown>, sign?: (request: Record<string, unknown>) => Promise<string>): Promise<Reply> {
    const client = this.useClient();
    const request: Record<string, any> = { ...value, id: token(16), at: Date.now(), ...(this.hidden ? { hidden: true } : {}) };
    return client.identity().then(async () => { if (sign) request.proof = await sign(request); }).then(() => new Promise<Reply>((resolve, reject) => {
      let left = WAIT_MS, since = 0, timer: any = null, again: any = null, sent = false, sentAt = 0;
      const finish = (settle: (value: any) => void, result: unknown) => { clearTimeout(timer); clearTimeout(again); if (this.awaiting === entry) this.awaiting = null; settle(result); };
      const send = () => this.put(request).then(identity => { sent = true; sentAt ||= Date.now(); return identity; }, error => {
        // Firebase refused it, so it isn't there. Anything else is uncertain: the next copy settles it either way.
        if (error?.status) entry.reject(error);
        else if (this.awaiting === entry && !this.hidden) { clearTimeout(again); again = setTimeout(entry.resend, 1000); }
      });
      const entry: Entry = {
        id: request.id,
        resolve: value => finish(resolve, value),
        reject: error => finish(reject, error),
        resend: () => {
          clearTimeout(again);
          if (this.awaiting !== entry || this.hidden || (!this.canWatch && sent)) return;
          again = setTimeout(entry.resend, ASK_AGAIN_MS);
          // A stream that went quiet without failing, as after a network change, is reopened and asks again as it opens.
          if (this.canWatch && sent && this.heard < sentAt && Date.now() - sentAt > 3 * ASK_AGAIN_MS) { this.watch(); return; }
          send();
        },
        pause: () => { if (!timer) return; clearTimeout(timer); clearTimeout(again); timer = null; left = Math.max(0, left - (Date.now() - since)); },
        resume: () => { if (timer) return; left = Math.max(left, RETURN_MS); arm(); if (this.canWatch) again = setTimeout(entry.resend, ASK_AGAIN_MS); else entry.resend(); },
      };
      const arm = () => { since = Date.now(); timer = setTimeout(() => entry.reject(new RelayError(UNREACHABLE)), left); };
      this.awaiting = entry;
      if (this.hidden) since = Date.now(); else arm();
      send().then(async identity => {
        if (!identity || this.awaiting !== entry) return;
        again = setTimeout(entry.resend, ASK_AGAIN_MS);
        if (value.kind === 'pair' || value.kind === 'meet') await this.watchAfterClaim(identity.uid, request.id);
      }).catch(error => { if (this.awaiting === entry) entry.reject(error); });
    }));
  }
  // One mailbox per phone, so requests go one at a time.
  private request(value: Record<string, unknown>, sign?: (request: Record<string, unknown>) => Promise<string>): Promise<Reply> {
    const next = this.chain.then(() => this.packet(value, sign));
    this.chain = next.catch(() => {});
    return next;
  }
  // Said once, without waiting for a reply or holding up the requests behind it.
  private tell(value: Record<string, unknown>) {
    this.put({ ...value, id: token(16), at: Date.now(), quiet: true }).catch(() => {});
  }
  private watch() {
    if (!this.canWatch || this.hidden || !this.client) return;
    this.stopWatching?.();
    // Every stream, and every reconnect of one, opens with the mailbox as it is now: a reply written meanwhile may
    // already be replaced, so the request still waiting is asked again.
    let opening = true;
    const room = this.room, key = this.key;
    this.stopWatching = this.client.watch(`rooms/${room}/out`, async (box: unknown) => {
      this.heard = Date.now();
      if (!this.state.online) this.set({ online: true });
      const fresh = opening; opening = false;
      let message: Reply | null = null;
      if (box) { try { message = await open(key, room, 'out', box); } catch { /* Not for this connection. */ } }
      if (message && Math.abs(Date.now() - message.at) > 60000) message = null;
      if (message) {
        if (this.state.phase !== 'active' && message.state === 'pending') this.set({ phase: 'approve', code: message.code || this.state.code });
        if (this.awaiting && this.awaiting.id === message.id) this.awaiting.resolve(message);
        if (message.state === 'active') this.activate();
        if (message.event) this.emit('update');
        if (message.projectsChanged) this.emit('projects');
      }
      // A progress update names the last reply the computer wrote. If that's the one being waited for, it was missed.
      if (this.awaiting && (fresh || (message?.reply && message.reply === this.awaiting.id))) this.awaiting.resend();
    }, (error: any) => {
      opening = true;
      if (this.state.phase === 'active') { this.set({ online: false }); this.emit('error'); }
      else this.set({ message: error?.message || UNREACHABLE });
    });
  }

  // A request to Codeshi's API on the computer, through the same allowlist the phone page uses.
  // confirm: what Face ID asks you to confirm, for a change (merge, commit, push, undo, settings). Its request is signed.
  async call(method: 'GET' | 'POST', path: string, body?: unknown, confirm?: string): Promise<any> {
    if (this.state.phase !== 'active') throw new RelayError('Connect to your computer first.');
    if (confirm && !this.state.faceId) throw new RelayError('This app paired without Face ID, so do this on the computer. To use Face ID here, turn it on for this phone, then disconnect the app in Settings and pair it again.');
    const room = this.room!, sign = confirm ? (request: Record<string, unknown>) => signChange(confirm, room, request) : undefined;
    const view = method === 'GET' && conversationRoute(path);
    const send = async (target: string, base: string | null) => {
      const result = await this.request({ kind: 'api', method, path: target, ...(body !== undefined ? { body } : {}), ...(view ? { transfer: { encoding: TRANSFER_ENCODING, base } } : {}) }, sign);
      if (view && result.transfer?.encoding === TRANSFER_ENCODING && result.status === 200 && Array.isArray(result.body?.messages)) {
        const decoded = decodeConversation(result.body, view, base, this.conversation, result.transfer.base);
        result.body = decoded.body; this.conversation = decoded.state;
      } else if (view) this.conversation = null;
      return result;
    };
    let result: Reply;
    try {
      result = await send(path, this.conversation?.view === view ? this.conversation.base : null);
    } catch (error: any) {
      if ([401, 403].includes(error?.status)) { this.unpair(); throw new RelayError(EXPIRED, 401); }
      if (error instanceof RelayError) { if (error.message === UNREACHABLE) this.set({ online: false }); throw error; }
      if (!view || error?.code !== 'PHONE_TEXT_BASE') { this.set({ online: false }); throw new RelayError(error?.message || UNREACHABLE); }
      // Only a conversation read may be asked again. Never repeat prompts, approvals or any other change.
      this.conversation = null;
      const fresh = new URL(path, 'https://phone.local'); fresh.searchParams.delete('since');
      result = await send(fresh.pathname + fresh.search, null);
    }
    this.set({ online: true });
    const status = result.status || 503;
    if (status === 401) { this.unpair(); throw new RelayError('Pair this app again.', 401); }
    if (status < 200 || status >= 300) throw new RelayError(typeof result.body?.error === 'string' ? result.body.error : `The request could not be completed (${status}).`, status, result.body?.details);
    return result.body || {};
  }

  async logout() {
    try { if (this.client && this.room && this.key) await this.client.request(`rooms/${this.room}/request`, 'PUT', { uid: (await this.client.identity()).uid, box: await seal(this.key, this.room, 'request', { id: token(16), at: Date.now(), kind: 'logout' }) }); }
    catch { /* Removing the device on the computer ends it too. */ }
    finally { this.unpair('Disconnected. Scan a QR code on your computer to connect again.'); }
  }
}

export const relay = new Relay();

// The API on the computer, scoped to a workspace when one is given, as the phone page does.
export function api(path: string, { body, project, confirm }: { body?: unknown; project?: string | null; confirm?: string } = {}) {
  let url = path;
  if (project) url += `${url.includes('?') ? '&' : '?'}projectId=${encodeURIComponent(project)}`;
  return relay.call(body === undefined ? 'GET' : 'POST', url, body, confirm);
}
