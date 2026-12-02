// The app's connection to Codeshi on your computer, through the encrypted relay. It speaks exactly what the phone page
// speaks (public/phone-remote.mjs): the same pairing, the same sealed mailbox and the same request IDs, so the computer
// treats the app as one more paired browser and keeps all of its checks. The protocol itself is imported from the phone
// page's own files, never copied.
import * as SecureStore from 'expo-secure-store';
import { AppState, Platform } from 'react-native';

import { createDemo } from '@/demo/server';
import remoteSettings from '../../../remote/firebase-public.json';
import {
  changeMessage, FirebasePhoneClient, firebaseConfig, handoverKeys, handoverShared, open, roomKey, seal, token,
} from '../../../public/phone-firebase.mjs';
import { conversationRoute, decodeConversation, TRANSFER_ENCODING } from '../../../public/phone-transfer.mjs';

export type Phase = 'loading' | 'unpaired' | 'connecting' | 'approve' | 'active';
// known: this app has a saved, approved connection, so a reconnect keeps the app open instead of showing pairing.
// faceId: this app paired with a Face ID key, so it can merge, commit, undo and change settings (#207).
// demo: the app shows sample workspaces from src/demo instead of a computer, and nothing goes through the relay.
// direct: requests go straight to the computer on this network instead of through Firebase (src/phone-direct.mjs).
// wifiOnly: paired with the Same Wi-Fi QR code, so it works only on that network and never uses Firebase.
export type RelayState = { phase: Phase; code: string; message: string; online: boolean; known: boolean; faceId: boolean; demo: boolean; direct: boolean; wifiOnly: boolean };
export type RelayEvent = 'update' | 'projects' | 'ready' | 'error';
// local: for a connection made with the Same Wi-Fi QR code, where Codeshi listens on this network (http://address:port).
type Session = { room: string; secret: string; local?: string };
type Reply = { id?: string; status?: number; body?: any; state?: string; code?: string; transfer?: { encoding: string; base: string }; [key: string]: any };
type Entry = { id: string; resolve(value: Reply): void; reject(error: unknown): void; resend(): void; pause(): void; resume(): void };
export type RequestPriority = 'urgent' | 'screen' | 'background';
const PRIORITY_RANK: Record<RequestPriority, number> = { urgent: 0, screen: 1, background: 2 };
type Job = { value: Record<string, unknown>; sign?: (request: Record<string, unknown>) => Promise<string>; resolve(value: Reply): void; reject(error: unknown): void; priority: RequestPriority; started?: () => void };

export class RelayError extends Error {
  status?: number; details?: any;
  constructor(message: string, status?: number, details?: any) { super(message); this.status = status; this.details = details; }
}

// How long a request waits for its reply while the app is in front, how often it asks again, and the least it gets back
// after the app was away. The computer accepts a new request for 30 seconds after it was made.
const WAIT_MS = 25000, ASK_AGAIN_MS = 4000, RETURN_MS = 8000, RECONNECT_MS = 5000;
// The direct way (src/phone-direct.mjs). The computer answers a check in milliseconds on the same network. A request still
// unanswered after ANSWER_MS, such as an account check that runs the agent's command, is checked on: if the computer
// answers a check, the request keeps waiting; if not, it isn't reachable from here, and Firebase is used for a while.
const PROBE_MS = 1500, ANSWER_MS = 2500, LOOK_AGAIN_MS = 30000;
const DIRECT_KINDS = new Set(['api', 'session']);
type DirectRoute = { port: number; addresses: string[] };
const PRIVATE_V4 = /^(10\.\d+|192\.168|172\.(1[6-9]|2\d|3[01])|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.\d+\.\d+$/;
function directRoute(value: any): DirectRoute | null {
  const port = Number(value?.port), addresses = Array.isArray(value?.addresses) ? value.addresses.filter((item: unknown) => typeof item === 'string' && PRIVATE_V4.test(item)).slice(0, 6) : [];
  return Number.isInteger(port) && port > 0 && port < 65536 && addresses.length ? { port, addresses } : null;
}
// Whether this connection answers at that address.
async function pingDirect(url: string, ms: number) {
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), ms);
  try { return (await fetch(url, { signal: stop.signal, cache: 'no-store' } as RequestInit)).status === 204; }
  catch { return false; }
  finally { clearTimeout(timer); }
}
// A request the direct way. reached on a failure: the computer was there, so it may have run it. iOS may hold back the
// headers the computer sends at once, so a separate check says whether it's there.
function postDirect(url: string, body: string, answerMs: number, totalMs: number): Promise<any> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    let reached = false, done = false;
    const end = (error: Error | null, value?: unknown) => {
      if (done) return;
      done = true; clearTimeout(first); clearTimeout(all);
      if (error) { try { xhr.abort(); } catch { /* Already closed. */ } reject(Object.assign(error, { reached })); } else resolve(value);
    };
    const first = setTimeout(() => {
      if (reached || done) return;
      pingDirect(url, PROBE_MS).then(there => { if (there) reached = true; else end(new Error('No answer on this network.')); });
    }, answerMs);
    const all = setTimeout(() => end(new Error('The computer took too long to answer.')), totalMs);
    xhr.onreadystatechange = () => {
      if (xhr.readyState >= 2 && xhr.status) reached = true;
      if (xhr.readyState !== 4) return;
      if (xhr.status !== 200) { end(Object.assign(new Error(`No direct answer (${xhr.status}).`), { status: xhr.status })); return; }
      try { end(null, JSON.parse(xhr.responseText)); } catch { end(new Error('The direct answer couldn’t be read.')); }
    };
    xhr.onerror = () => end(new Error('No answer on this network.'));
    xhr.open('POST', url);
    xhr.setRequestHeader('Content-Type', 'application/json');
    xhr.send(body);
  });
}
export const UNREACHABLE = 'Can’t reach your computer. Check that it’s awake, online and running Codeshi.';
const EXPIRED = 'This connection expired or was removed. On your computer, open Remote access and scan a new QR code.';
const NOT_A_CODE = 'That isn’t a Codeshi QR code. On your computer, open Remote access and scan the QR code under Same Wi-Fi or Away from home.';
// A connection made with the Same Wi-Fi QR code works only on that network, while Same Wi-Fi access is on.
const LOCAL_UNREACHABLE = 'Can’t reach Codeshi on this Wi-Fi. Check that this phone is on the same network as your computer and that Same Wi-Fi access is still on.';
const LOCAL_USED = 'That QR code expired or was already used. On your computer, choose Show QR code under Same Wi-Fi and scan the new one.';
// How often a connection on Wi-Fi only checks in for changes while the app is open; nothing else tells it.
const LOCAL_POLL_MS = 2500, LOCAL_PAIR = 'local-pair';
const NO_COMPUTER_KEY = 'Codeshi on your computer has no Face ID key for this app, so do this on the computer for now. To use Face ID here, check that this phone has a passcode and Codeshi on your computer is up to date, then in this app go to Settings, disconnect, and pair again.';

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

// What the QR code carries: Away from home's connection link, or Same Wi-Fi's one-use pairing link to this network.
export function parseConnection(text: string): { session?: Session; local?: { base: string; secret: string } } | null {
  const value = String(text || '').trim();
  const link = value.match(/#remote=([a-f0-9]{64})\.([a-f0-9]{64})(?![a-f0-9])/);
  if (link) return { session: { room: link[1], secret: link[2] } };
  const wifi = value.match(/^http:\/\/((?:\d{1,3}\.){3}\d{1,3}):(\d{1,5})\/?#pair=([a-f0-9]{64})$/);
  const port = Number(wifi?.[2]);
  if (wifi && PRIVATE_V4.test(wifi[1]) && port > 0 && port < 65536) return { local: { base: `http://${wifi[1]}:${port}`, secret: wifi[3] } };
  return null;
}
// A pairing request on this network, with whatever the computer answered, readable or not.
async function postLocal(url: string, body: string, ms = 10000): Promise<{ status: number; body: any }> {
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), ms);
  try {
    const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal: stop.signal, cache: 'no-store' } as RequestInit);
    return { status: response.status, body: await response.json().catch(() => null) };
  } finally { clearTimeout(timer); }
}
const sixDigits = () => String(100000 + crypto.getRandomValues(new Uint32Array(1))[0] % 900000);

const deviceName = () => `Codeshi app · ${Platform.OS === 'ios' ? (Platform.isPad ? 'iPad' : 'iPhone') : Platform.OS === 'android' ? 'Android' : 'phone'}`;

class Relay {
  state: RelayState = { phase: 'loading', code: '', message: '', online: true, known: false, faceId: false, demo: false, direct: false, wifiOnly: false };
  private demo: ReturnType<typeof createDemo> | null = null;
  private listeners = new Set<(state: RelayState) => void>();
  private events = new Set<(type: RelayEvent) => void>();
  private client: any = null;
  private key: CryptoKey | null = null;
  private room: string | null = null;
  private stopWatching: (() => void) | null = null;
  private canWatch = false;
  private jobs: Job[] = [];
  private pumping = false;
  // Direct Wi-Fi allows parallel non-conversation GETs (phone-direct.mjs handles up to 32 connections).
  private directActive = 0;
  private directWaiters: (() => void)[] = [];
  // Reads waiting in the queue, by path: asking for the same thing again shares the one that hasn't gone yet.
  private reads = new Map<string, Promise<any>>();
  private awaiting: Entry | null = null;
  private conversation: any = null;
  private heard = 0;
  private hidden = AppState.currentState === 'background';
  private auth: unknown = null;
  private device: string | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private started = false;
  private saved: Session | null = null;
  // The direct way on the same network: where the computer said it listens, the address that answered last, and
  // until when not to look again after it didn't.
  private route: DirectRoute | null = null;
  private via: string | null = null;
  private quietUntil = 0;
  private probing: Promise<void> | null = null;
  // A connection on Wi-Fi only (the Same Wi-Fi QR code): where Codeshi listens, the check-in timer, and the change
  // counts the computer last gave, so a new one means something to refresh.
  private localBase: string | null = null;
  private polling: ReturnType<typeof setInterval> | null = null;
  private checking = false;
  private changes: { update: number; projects: number } | null = null;

  constructor() {
    AppState.addEventListener('change', next => {
      const hidden = next === 'background';
      if (hidden === this.hidden) return;
      this.hidden = hidden;
      if (!hidden && this.state.phase === 'connecting' && this.saved) { this.reconnect(this.saved); return; }
      if (this.localBase) {
        if (hidden) { this.stopPolling(); if (this.state.phase === 'active') this.tell({ kind: 'session', active: false }); }
        else { this.startPolling(); this.emit('ready'); }
        return;
      }
      if (!this.client) return;
      if (hidden) {
        this.awaiting?.pause(); this.stopWatching?.(); this.stopWatching = null;
        // The computer holds an alert back while the app is open, and sends it to the lock screen once it says it left.
        if (this.state.phase === 'active') this.tell({ kind: 'session', active: false });
      } else {
        // The phone may be on another network now: look again, while requests keep the way that worked until it doesn't.
        this.quietUntil = 0; this.probe();
        this.watch(); this.awaiting?.resume(); this.emit('ready');
        if (this.state.phase === 'active') this.request({ kind: 'session' }, undefined, { priority: 'urgent' }).then(result => this.learn(result?.direct), () => { /* The next request says. */ });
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
    for (const job of this.jobs.splice(0)) job.reject(new RelayError(message, 401));
    this.reads.clear(); this.route = null; this.via = null; this.localBase = null; this.changes = null; this.stopPolling();
    this.set({ phase: 'unpaired', code: '', message, known: false, faceId: false, direct: false, wifiOnly: false });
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

  // The demo: sample workspaces answered on this phone, for trying the app without Codeshi on a computer. It's never saved,
  // so the app opens at pairing again next time. Nothing in it reaches the relay or a computer.
  startDemo() {
    if (this.state.phase === 'active' || this.demo) return;
    clearTimeout(this.retry as any);
    this.demo = createDemo(() => this.emit('update'));
    this.set({ phase: 'active', code: '', message: '', online: true, known: false, faceId: true, demo: true });
    this.emit('ready');
  }
  private leaveDemo() {
    if (!this.demo) return;
    this.demo.stop(); this.demo = null;
    this.set({ phase: 'unpaired', code: '', message: '', online: true, known: false, faceId: false, demo: false, direct: false, wifiOnly: false });
  }

  // The QR code scanned on the computer: Away from home's or Same Wi-Fi's.
  async pair(text: string) {
    this.leaveDemo();
    const found = parseConnection(text);
    if (!found) throw new RelayError(NOT_A_CODE);
    this.set({ phase: 'connecting', message: '' });
    try {
      if (found.local) await this.pairLocal(found.local);
      else await this.connect(found.session!);
    } catch (error: any) {
      if (this.state.phase !== 'active') {
        if (found.local) this.unpair(error?.message || LOCAL_UNREACHABLE);
        else this.set({ phase: 'unpaired', message: error?.message || UNREACHABLE });
      }
      throw error;
    }
  }

  // Pairing with the Same Wi-Fi QR code, on this network only. The request is sealed with the code's one-use secret and
  // brings a fresh key, so the connection's own secret comes back sealed for this app alone. Then, as on Away from home,
  // this app shows a number, and you allow it on the computer when Codeshi shows the same one.
  private async pairLocal({ base, secret }: { base: string; secret: string }) {
    const code = sixDigits();
    this.set({ phase: 'approve', code, message: '' });
    const signKey = await makeFaceIdKey();
    write(KEYS.faceIdOn, Boolean(signKey)); this.set({ faceId: Boolean(signKey) });
    const mine = await handoverKeys();
    const request = { kind: 'pair', id: token(16), at: Date.now(), pub: mine.pub, code, name: deviceName(), deviceId: this.deviceId(), ...(signKey ? { signKey } : {}) };
    const body = JSON.stringify({ box: await seal(await roomKey(secret), LOCAL_PAIR, 'request', request) });
    // The first time, iOS asks whether Codeshi may use the local network, and nothing gets through until you answer, so
    // the request is tried again for a little while. The computer accepts it for 30 seconds after it was made.
    let answer: { status: number; body: any } | null = null;
    for (const began = Date.now(); !answer;) {
      try { answer = await postLocal(`${base}/codeshi/pair`, body, 6000); }
      catch { if (Date.now() - began > 20000) throw new RelayError(LOCAL_UNREACHABLE); await new Promise(resolve => setTimeout(resolve, 1500)); }
    }
    // Codeshi from before the app could pair on Same Wi-Fi answers as it does to a phone browser.
    if (answer.status === 404 || answer.body?.error === 'Send from the paired Codeshi page.') throw new RelayError('Codeshi on your computer needs an update to connect on Same Wi-Fi. Update it, or use Away from home.');
    if (answer.status !== 200 || !answer.body?.box) throw new RelayError(answer.status === 429 && answer.body?.error ? answer.body.error : LOCAL_USED);
    let connection: any;
    try { connection = await open(await handoverShared(mine.privateKey, answer.body.pub, `${LOCAL_PAIR}:${request.id}`), LOCAL_PAIR, 'handover', answer.body.box); }
    catch { throw new RelayError('That answer wasn’t from Codeshi on your computer. Scan the QR code again.'); }
    if (!/^[a-f0-9]{64}$/.test(connection?.room || '') || !/^[a-f0-9]{64}$/.test(connection?.secret || '')) throw new RelayError(LOCAL_USED);
    await this.connect({ room: connection.room, secret: connection.secret, local: base });
  }

  private async connect(session: Session) {
    if (!/^[a-f0-9]{64}$/.test(session.room || '')) throw new RelayError('Scan a new QR code on your computer.');
    if (session.local) return this.connectLocal(session);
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
      this.learn(result?.direct);
      if (result.state === 'active') this.activate();
      else this.set({ phase: 'approve', code: result.code || '' });
    }
  }
  // A connection on Wi-Fi only: every request goes to Codeshi on this network, and the app checks in for changes.
  private async connectLocal(session: Session) {
    this.room = session.room; this.key = await roomKey(session.secret);
    this.localBase = session.local!; this.via = null; this.route = null; this.changes = null;
    this.saved = session; write(KEYS.session, session);
    this.set({ wifiOnly: true });
    const result = await this.request({ kind: 'session' }, undefined, { priority: 'urgent' });
    this.checkedIn(result);
    this.startPolling();
  }
  private startPolling() {
    if (!this.localBase || this.hidden || this.polling) return;
    this.polling = setInterval(() => this.checkIn(), LOCAL_POLL_MS);
    this.checkIn();
  }
  private stopPolling() { if (this.polling) clearInterval(this.polling); this.polling = null; }
  private async checkIn() {
    if (!this.localBase || this.hidden || this.checking || !['approve', 'active'].includes(this.state.phase)) return;
    this.checking = true;
    try { this.checkedIn(await this.request({ kind: 'session' }, undefined, { priority: 'background' })); }
    catch { /* localFailure() said what happened. */ }
    finally { this.checking = false; }
  }
  // What a check-in on Wi-Fi says: approved, still waiting, and whether anything changed since the last one.
  private checkedIn(result: Reply) {
    if (!this.localBase) return;
    if (result?.state === 'pending' && this.state.phase !== 'active') this.set({ phase: 'approve', code: result.code || this.state.code });
    if (result?.state !== 'active') return;
    const back = !this.state.online;
    if (back) this.set({ online: true });
    this.activate();
    const next = result.changes && Number.isFinite(result.changes.update) ? { update: result.changes.update, projects: Number(result.changes.projects) || 0 } : null;
    if (next && this.changes) {
      if (next.projects !== this.changes.projects) this.emit('projects');
      if (next.update !== this.changes.update || back) this.emit('update');
    } else if (back) this.emit('update');
    if (next) this.changes = next;
  }
  // Why a request on Wi-Fi only failed. A connection Codeshi no longer knows, after Same Wi-Fi access was turned off or
  // you removed it, ends here too.
  private localFailure(error: any) {
    if (error?.status === 404) { this.unpair(EXPIRED); return new RelayError(EXPIRED, 401); }
    if (error instanceof RelayError && error.status) return error;
    if (this.state.phase === 'active' && this.state.online) { this.set({ online: false }); this.emit('error'); }
    return new RelayError(LOCAL_UNREACHABLE);
  }
  private activate() {
    if (this.state.phase === 'active') return;
    this.set({ phase: 'active', code: '', message: '', online: true, known: true });
    this.emit('ready');
    // Just allowed on the computer: the first check-in says where the computer can be reached directly.
    if (!this.route && !this.localBase) this.request({ kind: 'session' }).then(result => this.learn(result?.direct), () => {});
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
  private packet(request: Record<string, any>): Promise<Reply> {
    const client = this.useClient();
    return client.identity().then(() => new Promise<Reply>((resolve, reject) => {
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
        if (request.kind === 'pair' || request.kind === 'meet') await this.watchAfterClaim(identity.uid, request.id);
      }).catch(error => { if (this.awaiting === entry) entry.reject(error); });
    }));
  }
  // Firebase uses one mailbox per phone, so requests queue by priority: urgent actions > active screen loads > background
  // agent/usage polls. On Direct Wi-Fi, independent non-conversation GETs run in parallel without blocking each other.
  private request(value: Record<string, unknown>, sign?: (request: Record<string, unknown>) => Promise<string>, { priority = 'screen', started, parallel = false }: { priority?: RequestPriority; started?: () => void; parallel?: boolean } = {}): Promise<Reply> {
    if (parallel && (this.via || this.localBase) && !this.hidden && DIRECT_KINDS.has(String(value.kind)) && this.room && this.key && !sign) {
      return this.deliverParallelDirect(value, priority, started);
    }
    return new Promise<Reply>((resolve, reject) => {
      const job: Job = { value, sign, resolve, reject, priority, started };
      const rank = PRIORITY_RANK[priority];
      const at = this.jobs.findIndex(other => PRIORITY_RANK[other.priority] > rank);
      if (at >= 0) this.jobs.splice(at, 0, job); else this.jobs.push(job);
      this.pump();
    });
  }
  private async deliverParallelDirect(value: Record<string, unknown>, priority: RequestPriority, started?: () => void): Promise<Reply> {
    if (this.directActive >= 4) await new Promise<void>(resolve => this.directWaiters.push(resolve));
    this.directActive++;
    const via = this.via;
    try {
      if (this.localBase && this.room && this.key) {
        started?.();
        try { return await this.direct(this.localBase, { ...value, id: token(16), at: Date.now() }); }
        catch (error) { throw this.localFailure(error); }
      }
      if (via && !this.hidden && this.room && this.key) {
        started?.();
        const request: Record<string, any> = { ...value, id: token(16), at: Date.now() };
        try { return await this.direct(via, request); }
        catch (error: any) {
          if (!error?.reached && this.via === via) {
            this.via = null; this.quietUntil = Date.now() + LOOK_AGAIN_MS; this.set({ direct: false });
            if (request.kind !== 'session') this.request({ kind: 'session' }, undefined, { priority: 'background' }).then(result => this.learn(result?.direct), () => {});
          }
          return await this.request(value, undefined, { priority, parallel: false });
        }
      }
      return await this.request(value, undefined, { priority, started, parallel: false });
    } finally {
      this.directActive--;
      this.directWaiters.shift()?.();
    }
  }
  private async pump() {
    if (this.pumping) return;
    this.pumping = true;
    try {
      for (let job = this.jobs.shift(); job; job = this.jobs.shift()) {
        job.started?.();
        try { job.resolve(await this.deliver(job)); } catch (error) { job.reject(error); }
      }
    } finally { this.pumping = false; }
  }
  // A request is made once, with its ID, time and Face ID signature, and goes the direct way when there is one. If that
  // doesn't answer, the same request goes through Firebase: the computer runs an ID once, whichever way it arrives.
  private async deliver(job: Job): Promise<Reply> {
    const request: Record<string, any> = { ...job.value, id: token(16), at: Date.now(), ...(this.hidden ? { hidden: true } : {}) };
    if (job.sign) request.proof = await job.sign(request);
    // On Wi-Fi only there's no other way: what doesn't reach Codeshi here fails, and says why.
    if (this.localBase) {
      try { return await this.direct(this.localBase, request); }
      catch (error) { throw this.localFailure(error); }
    }
    if (DIRECT_KINDS.has(String(request.kind)) && this.room && this.key) {
      const via = this.via;
      if (via && !this.hidden) {
        try { return await this.direct(via, request); }
        catch (error: any) {
          // Nothing came back from that address: it's another network now, or the computer went away. Firebase until
          // the next look. An answer that came back incomplete just goes through Firebase this once.
          if (!error?.reached && this.via === via) {
            this.via = null; this.quietUntil = Date.now() + LOOK_AGAIN_MS; this.set({ direct: false });
            // Codeshi may have restarted on another port: a check-in through Firebase says where it listens now.
            if (request.kind !== 'session') this.request({ kind: 'session' }).then(result => this.learn(result?.direct), () => {});
          }
        }
      } else if (!via) this.probe();
    }
    return this.packet(request);
  }
  private async direct(via: string, request: Record<string, any>): Promise<Reply> {
    const room = this.room!, key = this.key!;
    const body = JSON.stringify({ box: await seal(key, room, 'request', request) });
    const answer = await postDirect(`${via}/codeshi/${room}`, body, ANSWER_MS + Math.round(body.length / 100), WAIT_MS);
    if (!answer?.box) throw Object.assign(new RelayError('The computer asked for this through the relay.'), { reached: true });
    let reply: Reply;
    try { reply = await open(key, room, 'direct', answer.box); } catch { throw Object.assign(new RelayError('That answer wasn’t from your computer.'), { reached: true }); }
    if (reply?.id !== request.id) throw Object.assign(new RelayError('That answer was for another request.'), { reached: true });
    if (request.kind === 'session') this.learn(reply.direct);
    if (!this.state.direct) this.set({ direct: true });
    return reply;
  }
  // Where the computer said it can be reached. It's sealed with this connection's key, and still only a private address
  // on this network is ever tried.
  private learn(route: unknown) {
    const next = directRoute(route);
    if (!next) { if (route === undefined) return; this.route = null; this.via = null; if (this.state.direct) this.set({ direct: false }); return; }
    const same = this.route && this.route.port === next.port && this.route.addresses.join() === next.addresses.join();
    this.route = next;
    if (!same) { this.via = null; this.quietUntil = 0; this.probe(); }
  }
  // Each address the computer gave is asked at once; the first to answer is used.
  private probe() {
    const route = this.route, room = this.room;
    // Android lets an app use plain HTTP only if it opts in for every address, which this app doesn't.
    if (Platform.OS === 'android' || !route || !room || this.hidden || this.demo || this.probing || Date.now() < this.quietUntil) return;
    this.probing = (async () => {
      const found = await Promise.any(route.addresses.map(async address => {
        const base = `http://${address}:${route.port}`;
        if (!await pingDirect(`${base}/codeshi/${room}`, PROBE_MS)) throw new Error('No answer.');
        return base;
      })).catch(() => null);
      if (this.route !== route || this.room !== room) return;
      this.via = found;
      if (!found) this.quietUntil = Date.now() + LOOK_AGAIN_MS;
      if (!found && this.state.direct) this.set({ direct: false });
    })().finally(() => { this.probing = null; });
  }
  // Said once, without waiting for a reply or holding up the requests behind it.
  private tell(value: Record<string, unknown>) {
    if (this.localBase) { this.direct(this.localBase, { ...value, id: token(16), at: Date.now(), quiet: true }).catch(() => {}); return; }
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
        if (message.event) { if (message.direct !== undefined) this.learn(message.direct); this.emit('update'); }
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
  async call(method: 'GET' | 'POST', path: string, body?: unknown, confirm?: string, priority?: RequestPriority): Promise<any> {
    // The demo answers on this phone. Changes there don't ask for Face ID, since nothing reaches a computer.
    if (this.demo) {
      try { return await this.demo.call(method, path, body); }
      catch (error: any) { throw new RelayError(error?.message || 'That didn’t work in the demo.', error?.status); }
    }
    if (this.state.phase !== 'active') throw new RelayError('Connect to your computer first.');
    if (confirm && !this.state.faceId) throw new RelayError(NO_COMPUTER_KEY);
    const level: RequestPriority = priority ?? (method !== 'GET' ? 'urgent' : 'screen');
    if (method !== 'GET' || confirm) return this.exchange(method, path, body, confirm, undefined, level);
    const waiting = this.reads.get(path);
    if (waiting) return waiting;
    // Shared only until it goes: a read that has left may have missed a change, such as a message just sent. With nothing
    // ahead of it, it goes at once, before it could be shared.
    let read: Promise<any> | null = null, gone = false;
    read = this.exchange(method, path, body, confirm, () => { gone = true; if (read && this.reads.get(path) === read) this.reads.delete(path); }, level);
    if (!gone) this.reads.set(path, read);
    read.catch(() => {}).finally(() => { if (this.reads.get(path) === read) this.reads.delete(path); });
    return read;
  }
  private async exchange(method: 'GET' | 'POST', path: string, body?: unknown, confirm?: string, started?: () => void, priority: RequestPriority = 'screen'): Promise<any> {
    const room = this.room!, sign = confirm ? (request: Record<string, unknown>) => signChange(confirm, room, request) : undefined;
    const view = method === 'GET' && conversationRoute(path);
    let first = true;
    const send = async (target: string, base: string | null) => {
      const onStart = first ? started : undefined; first = false;
      const result = await this.request({ kind: 'api', method, path: target, ...(body !== undefined ? { body } : {}), ...(view ? { transfer: { encoding: TRANSFER_ENCODING, base } } : {}) }, sign,
        { priority, started: onStart, parallel: method === 'GET' && !view && !confirm });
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
      if ([401, 403].includes(error?.status)) { if (this.state.phase !== 'unpaired') this.unpair(); throw new RelayError(EXPIRED, 401); }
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
    // The computer has no Face ID key for this app, such as one paired while it ran a Codeshi from before the app's Face
    // ID (1.1 and earlier dropped the key). Stop asking for Face ID it can't check, and say how to get it back.
    if (status === 403 && confirm && result.body?.faceId === false) {
      write(KEYS.faceIdOn, false); this.set({ faceId: false });
      throw new RelayError(NO_COMPUTER_KEY, status);
    }
    if (status < 200 || status >= 300) throw new RelayError(typeof result.body?.error === 'string' ? result.body.error : `The request could not be completed (${status}).`, status, result.body?.details);
    return result.body || {};
  }

  // Native push and Live Activity registration over the existing sealed pairing (#23, #207).
  async push(payload: Record<string, unknown> = {}): Promise<any> {
    if (this.demo) return { key: null, subscribed: false, nativeSubscribed: false, serviceURL: null, liveActivity: { enabled: false, remote: false } };
    if (this.state.phase !== 'active') throw new RelayError('Connect to your computer first.');
    const result = await this.request({ kind: 'push', ...payload }, undefined, { priority: 'urgent' });
    const status = result.status || 503;
    if (status === 401) { this.unpair(); throw new RelayError('Pair this app again.', 401); }
    if (status < 200 || status >= 300) throw new RelayError(typeof result.body?.error === 'string' ? result.body.error : `Push registration failed (${status}).`, status, result.body?.details);
    return result.body || {};
  }

  async logout() {
    if (this.demo) { this.leaveDemo(); return; }
    if (this.localBase) {
      await this.direct(this.localBase, { kind: 'logout', id: token(16), at: Date.now() }).catch(() => { /* Removing the device on the computer ends it too. */ });
      this.unpair('Disconnected. Scan a QR code on your computer to connect again.');
      return;
    }
    try { if (this.client && this.room && this.key) await this.client.request(`rooms/${this.room}/request`, 'PUT', { uid: (await this.client.identity()).uid, box: await seal(this.key, this.room, 'request', { id: token(16), at: Date.now(), kind: 'logout' }) }); }
    catch { /* Removing the device on the computer ends it too. */ }
    finally { this.unpair('Disconnected. Scan a QR code on your computer to connect again.'); }
  }
}

export const relay = new Relay();

// The API on the computer, scoped to a workspace when one is given, as the phone page does.
export function api(path: string, { body, project, confirm, priority }: { body?: unknown; project?: string | null; confirm?: string; priority?: RequestPriority } = {}) {
  let url = path;
  if (project) url += `${url.includes('?') ? '&' : '?'}projectId=${encodeURIComponent(project)}`;
  return relay.call(body === undefined ? 'GET' : 'POST', url, body, confirm, priority);
}
