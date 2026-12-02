import fs from 'node:fs';
import { Readable, Writable } from 'node:stream';
import { atomicJSON } from './patches.mjs';
import { FirebasePhoneClient, firebaseConfig, token, roomKey, seal, open, MAX_PACKET, handoverCode, handoverMeeting, handoverKeys, handoverShared, validSignKey, verifyChange } from '../public/phone-firebase.mjs';
import { TRANSFER_ENCODING, conversationRoute, encodeConversation } from '../public/phone-transfer.mjs';
import { pushSubscription } from './web-push.mjs';
import { createDirectListener } from './phone-direct.mjs';

// A page in front asks for something at least every 15 seconds, so a phone that has been quiet for longer than
// ACTIVE_WINDOW left without saying so. A repeated request may come back for KEEP_REPLY after the phone paused the
// page on the way, and an alert held back because the page was open goes to the lock screen if it leaves within HOLD.
const FIVE_MINUTES = 300_000, SESSION = 7 * 24 * 60 * 60_000, ACTIVE_WINDOW = 25_000, KEEP_REPLY = FIVE_MINUTES, HOLD = 30_000;
// Request IDs remembered per connection for their 30 seconds, and direct requests allowed a minute (phone-direct.mjs).
const SEEN_LIMIT = 512, DIRECT_PER_MINUTE = 600;
// The app's Wi-Fi-only connection (Remote access → Same Wi-Fi). It lasts as long as a Same Wi-Fi browser does: up to 12
// hours, until Same Wi-Fi access is turned off or Codeshi quits. LOCAL_PAIR names the sealed pairing exchange.
const LOCAL_SESSION = 12 * 60 * 60_000, LOCAL_PAIR = 'local-pair', LOCAL_KINDS = new Set(['api', 'session', 'push', 'logout']);
// iOS keeps a Live Activity for up to 8 hours. The app gets a minute after it leaves to send its own card's update key.
const LIVE_ACTIVITY_MAX = 8 * 60 * 60_000, LIVE_ACTIVITY_HANDOVER = 60_000;
const TOO_LATE = 'This was sent too long ago, so Codeshi didn’t run it. Check the conversation, then try again.';
const RESTARTED = 'Codeshi restarted before it could answer. Check the conversation before trying again.';
const fail = (message, status = 400) => { throw Object.assign(Error(message), { status }); };
// What a paired phone may ask the computer for (#207), at three levels:
// - look: reading, by any paired device.
// - act: everyday work, by any paired device, with the same checks as on the computer.
// - change: merging, keeping or discarding a task's work, committing, pushing, undoing, raising limits, giving an agent
//   full auto-approval and changing Settings. Only the Codeshi app can ask, signed with the key Face ID unlocks.
// - terminal: typing in a terminal or the CLI tab. Allowed only in a session this phone opened or unlocked with Face ID,
//   for as long as it keeps typing, up to TERMINAL_IDLE apart.
// Anything else, such as remote access itself, signing in, typing in a terminal the phone hasn't unlocked, saving files,
// adding folders or reading the computer's files outside a workspace, stays on the computer.
const ID = '[\\da-f-]{36}', CONVERSATION = '[a-zA-Z0-9-]+';
const ROUTES = [
  ['GET', `^/api/(projects|status|conversation|conversation/brief|conversation/search|needs-you|recap|tasks|board|git|git/diff|files|files/preview|attachments/preview|commands|checkpoints|checkpoints/commit|memory|skills|budget|activity|preferences|notifications|handoff-preferences|permissions|accounts|computer|keep-awake|terminal|terminal/output|git/github|preview|preview/simulators|preview/simulator)$`, 'look'],
  ['GET', '^/api/providers/(codex|claude|gemini)/(account|usage|models)$', 'look'],
  ['GET', `^/api/board/cards/${ID}/(comments|answer)$`, 'look'],
  ['POST', '^/api/(tasks|tasks/plan|attachments|permissions|keep-awake|terminal/stop)$', 'act'],
  ['POST', '^/api/terminal/(start|unlock)$', 'change'],
  ['POST', '^/api/terminal/(input|resize)$', 'terminal'],
  ['POST', `^/api/conversations/${CONVERSATION}/(messages|approval|answer|stop|provider|queue|steer|handoff|retry|continue|resume|routing|execution-policy|memory)$`, 'act'],
  ['POST', `^/api/conversations/${CONVERSATION}/budget$`, 'change'],
  ['POST', `^/api/tasks/${ID}/(review|check|resolve|start|close)$`, 'act'],
  ['POST', `^/api/tasks/${ID}/(merge|keep|discard)$`, 'change'],
  ['POST', '^/api/board/(cards|run|drafts|stop|schedules)$', 'act'],
  ['POST', `^/api/board/cards/${ID}/(edit|move|remove|stop|accept|send-back|comment|uncomment|accept-comment|recheck|continue)$`, 'act'],
  ['POST', `^/api/board/schedules/${ID}/(edit|pause|resume|run|dismiss|remove)$`, 'act'],
  ['POST', '^/api/git/(stage|unstage|pull-request/preview|github-context)$', 'act'],
  ['POST', '^/api/git/(commit|pull-request)$', 'change'],
  ['POST', '^/api/commands/(start|stop|restart)$', 'act'],
  // Preview: pictures of the workspace's page or a simulator, with taps and typing, and live video. Sharing the dev
  // server on the Wi-Fi opens a port on the network, so it's a change.
  ['POST', '^/api/preview/(page/(open|input|shot|pick|close)|simulator/(input|pick)|video/(start|answer|stop)|lan/(start|stop)|tunnel/(start|stop))$', 'act'],
  ['POST', '^/api/checkpoints/preview$', 'act'],
  ['POST', '^/api/checkpoints/apply$', 'change'],
  ['POST', '^/api/(preferences|notifications|handoff-preferences)$', 'change'],
].map(([method, pattern, level]) => ({ method, pattern: new RegExp(pattern), level }));
// Settings a phone may change. Turning remote access off, setup and the computer's language stay on the computer.
const PHONE_PREFERENCES = new Set(['defaults', 'verificationCadence', 'contextLimit', 'suggestions', 'experimental']);
export function phoneRemoteRoute(method, path, body) {
  if (typeof path !== 'string' || path.length > 2000 || !path.startsWith('/') || path.startsWith('//') || /[#\\]/.test(path)) return null;
  const url = new URL(path, 'http://phone.local');
  const route = ROUTES.find(item => item.method === method && item.pattern.test(url.pathname));
  if (!route) return null;
  if (url.pathname === '/api/conversation') url.searchParams.set('tail', String(Math.min(Math.max(Number(url.searchParams.get('tail')) || 40, 1), 100)));
  if (url.pathname === '/api/preferences' && body !== undefined && (!body || typeof body !== 'object' || Object.keys(body).some(key => !PHONE_PREFERENCES.has(key)) || (body.experimental && 'remote' in body.experimental))) return null;
  // Full auto-approval is more access, so choosing it is a change. Everything else about how an agent runs is act.
  // Copying memory to AGENTS.md writes a file in your folder, so it's a change too.
  const level = route.level === 'act' && ((/\/provider$/.test(url.pathname) && body?.approvalPolicy === 'auto') || (/\/memory$/.test(url.pathname) && body?.action === 'instructions-write')) ? 'change' : route.level;
  return { path: url.pathname + url.search, level };
}
export function phoneRemotePath(method, path, body) { return phoneRemoteRoute(method, path, body)?.path || null; }
const NEEDS_APP = 'Do this on the computer, or in the Codeshi app, which asks for Face ID.';
// A terminal a phone opened or unlocked takes its typing until it has been quiet this long.
const TERMINAL_IDLE = 15 * 60_000;

// Invoke only the routes above, through the same handler as the local desktop. No new socket, localhost proxy,
// caller-supplied headers, terminal, microphone, file saving or remote access settings are exposed.
export function phoneRemoteRequest({ handle, local }, input) {
  const path = phoneRemotePath(input.method, input.path, input.method === 'POST' ? input.body ?? {} : undefined);
  if (!path) return Promise.resolve({ status: 403, body: { error: 'This action is available only on the computer.' } });
  return new Promise((resolve, reject) => {
    const body = input.method === 'POST' ? Buffer.from(JSON.stringify(input.body ?? {})) : Buffer.alloc(0);
    if (body.length > MAX_PACKET) return resolve({ status: 413, body: { error: 'This request is too large for remote access.' } });
    const target = local(), host = `127.0.0.1:${target.port}`;
    const req = Readable.from(body.length ? [body] : []);
    Object.assign(req, { method: input.method, url: path, phoneClient: true, headers: { host, origin: `http://${host}`, 'content-type': 'application/json', 'x-ai-relay': '1', ...(target.accessToken ? { 'x-ai-relay-token': target.accessToken } : {}) }, socket: { remoteAddress: '127.0.0.1' } });
    let length = 0; const chunks = [], headers = new Map();
    const res = new Writable({ write(chunk, encoding, done) { length += chunk.length; if (length > MAX_PACKET - 2048) return done(Error('The computer’s answer is too large to send to the phone. Try again on the computer.')); chunks.push(Buffer.from(chunk)); done(); } });
    res.statusCode = 200; res.headersSent = false;
    res.setHeader = (key, value) => { headers.set(key.toLowerCase(), value); return res; };
    res.getHeader = key => headers.get(key.toLowerCase());
    res.writeHead = (status, values = {}) => { res.statusCode = status; res.headersSent = true; for (const [key, value] of Object.entries(values)) res.setHeader(key, value); return res; };
    const timeout = setTimeout(() => { req.destroy(); res.destroy(Error('The computer took too long to respond.')); }, 25000); timeout.unref();
    res.once('error', error => { clearTimeout(timeout); reject(error); });
    res.once('finish', () => {
      clearTimeout(timeout); req.destroy();
      try { resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString() || '{}') }); }
      catch { reject(Error('The phone endpoint did not return JSON.')); }
    });
    try { Promise.resolve(handle(req, res)).catch(error => res.destroy(error)); } catch (error) { res.destroy(error); }
  });
}

// directOptions: for tests, where the direct listener listens and which network interfaces it reports.
export function createRemotePhoneAccess({ config, storeFile, handle, local, clientFactory, push = null, nativePush = null, now = Date.now, directOptions = null } = {}) {
  let settings = null, setupError = null;
  if (config) { try { settings = firebaseConfig(config); } catch (error) { setupError = error.message; } }
  let client = null, enabled = false, invite = null, error = null, generation = 0, transition = Promise.resolve(), lastTraffic = null;
  const rooms = new Map();
  const readStore = () => { try { return storeFile ? JSON.parse(fs.readFileSync(storeFile, 'utf8')) : null; } catch { return null; } };
  let storedAuth = readStore();
  const isActiveNow = room => room.state === 'active' && room.activeNow !== false && Boolean(room.lastSeenAt && now() - room.lastSeenAt < ACTIVE_WINDOW);
  // A Wi-Fi-only connection answers while it exists: Same Wi-Fi access removes them all when it turns off. The others
  // answer while remote access is on.
  const live = room => (room.local ? true : enabled);
  // What changed since the app last asked, for a Wi-Fi-only connection, which has no Firebase stream to be told on.
  const changes = { update: 0, projects: 0 };
  const serializedRooms = () => [...rooms.values()]
    .filter(room => room.state === 'active' && !room.local && !room.handoverFrom && room.secret && now() < room.expiresAt)
    .map(({ id, secret, owner, peer, name, code, expiresAt, lastSeenAt, approvedAt, deviceId, push, nativePush, liveActivity, liveActivityStartedAt, seen, signKey }) => ({
      id, secret, owner: owner || null, peer, name, code, state: 'active', expiresAt,
      lastSeenAt: lastSeenAt || null, approvedAt: approvedAt || null, deviceId: deviceId || null,
      ...(push ? { push } : {}),
      ...(nativePush ? { nativePush } : {}),
      ...(liveActivity ? { liveActivity } : {}),
      ...(liveActivityStartedAt ? { liveActivityStartedAt } : {}),
      ...(signKey ? { signKey } : {}),
      // IDs still inside their 30 seconds, so a request the phone sends again after a restart isn't run twice.
      seen: [...(seen || new Map())].filter(([, entry]) => entry.expiresAt > now()).map(([id, entry]) => [id, entry.expiresAt]),
    }));
  function persist(authPatch = null) {
    if (!storeFile) return;
    const current = readStore() || storedAuth || {};
    if (authPatch) storedAuth = { ...current, ...authPatch };
    else storedAuth = current;
    const activeRooms = enabled ? serializedRooms() : [];
    atomicJSON(storeFile, {
      ...(storedAuth?.uid && storedAuth?.refreshToken ? { uid: storedAuth.uid, refreshToken: storedAuth.refreshToken } : {}),
      enabled: Boolean(enabled && activeRooms.length > 0),
      rooms: activeRooms,
    });
  }
  const load = () => {
    const data = readStore() || storedAuth;
    return data?.uid && data?.refreshToken ? { uid: data.uid, refreshToken: data.refreshToken } : null;
  };
  const save = value => persist(value);
  function status() {
    for (const room of [...rooms.values()]) if (now() >= room.expiresAt) {
      rooms.delete(room.id); room.stop?.(); clearTimeout(room.timer);
      if (invite?.id === room.id) invite = null;
    }
    return { configured: Boolean(settings), enabled, error: setupError || error, url: settings?.phoneURL || null, direct: directInfo(),
      traffic: client?.traffic ? { ...client.traffic } : lastTraffic,
      invite: invite && now() < invite.expiresAt ? { url: invite.url, qr: invite.qr, expiresAt: invite.expiresAt } : null,
      devices: [...rooms.values()].filter(room => room.state !== 'waiting' && !room.meetingFor && !room.local).map(describe) };
  }
  function describe(room) {
    return {
      id: room.id, name: room.name, code: room.code, state: room.state, expiresAt: room.expiresAt,
      lastSeenAt: room.lastSeenAt || null, activeNow: isActiveNow(room), notifications: Boolean(room.push || room.nativePush), liveActivity: Boolean(room.liveActivity?.enabled), faceId: Boolean(room.signKey),
    };
  }
  // The page counts as open from what it sends while in front. Anything it sends while away or made before it said
  // it was leaving (both by the phone's own clock) doesn't count.
  function opened(room, request) {
    if (request.hidden === true || (room.leftAt && request.at < room.leftAt)) return false;
    room.lastSeenAt = now(); room.activeNow = true; return true;
  }
  async function publish(room, value) {
    if (!enabled || room.local || !rooms.has(room.id)) return;
    await client.request(`rooms/${room.id}/out`, 'PUT', await seal(room.key, room.id, 'out', { ...value, at: now() }));
  }
  async function metadata(room) {
    if (room.local) return;
    await client.request(`rooms/${room.id}/meta`, 'PUT', { owner: room.owner, state: room.state, peer: room.peer || '', expiresAt: room.expiresAt });
  }
  async function endRoomLiveActivity(room, { clearUpdate = true } = {}) {
    const la = room.liveActivity;
    if (!nativePush || !la?.endpoint || !la?.updateGrant) return;
    const ts = Math.max(Math.floor(now() / 1000), (room.liveActivityState?.lastTimestamp || 0) + 1);
    room.liveActivityState = { active: false, working: 0, needs: 0, lastTimestamp: ts, sentAt: now() };
    const grant = la.updateGrant;
    if (clearUpdate) { la.updateGrant = null; la.activityId = null; }
    await nativePush.sendLiveActivity(la.endpoint, grant, { event: 'end', working: 0, needs: 0, timestamp: ts, dismissalDate: ts }).catch(() => {});
  }
  async function remove(room, { persistStore = true } = {}) {
    await endRoomLiveActivity(room);
    room.nativePush = null; room.liveActivity = null; room.liveActivityState = null;
    rooms.delete(room.id); room.stop?.(); clearTimeout(room.timer); clearTimeout(room.heldTimer); room.held = null;
    if (invite?.id === room.id) invite = null;
    for (const field of ['handoverId', 'meetingId']) if (room[field] && rooms.has(room[field])) {
      const linked = rooms.get(room[field]);
      room[field] = null;
      await remove(linked, { persistStore: false });
    }
    if (persistStore && room.state === 'active') persist();
    // Expiry and rules still deny access if deletion cannot reach Firebase.
    try {
      if (room.owner) {
        await client?.request(`rooms/${room.id}`, 'DELETE');
        await client?.request(`owners/${room.owner}/${room.id}`, 'DELETE');
      }
    } catch { error = 'Disconnected locally. Firebase cleanup will be retried when remote access is enabled again.'; }
  }
  function watchRoom(room) {
    room.stop?.();
    room.stop = client.watch(`rooms/${room.id}/request`, value => receive(room, value), failure => { error = failure?.busy ? failure.message : 'Remote connection interrupted. Retrying…'; });
    clearTimeout(room.timer);
    room.timer = setTimeout(() => remove(room), Math.max(1, room.expiresAt - now()));
    room.timer.unref?.();
  }
  async function receive(room, envelope) {
    if (!enabled || !rooms.has(room.id) || !envelope?.box || typeof envelope.uid !== 'string') return;
    if (now() >= room.expiresAt) return remove(room);
    let request;
    try { request = await open(room.key, room.id, 'request', envelope.box); } catch { return; }
    if (room.peer && room.peer !== envelope.uid) return;
    const reply = await respond(room, request, { uid: envelope.uid });
    if (reply) { await publish(room, reply); error = null; }
  }
  // The app's direct way on the same network (phone-direct.mjs): the same sealed request, answered by respond() below
  // with every check, and the reply sealed back in the HTTP answer instead of written to Firebase. Only an approved
  // connection, and only reading, acting and checking in. Null: not answered here, so the app asks through Firebase.
  const directRoom = id => { const room = rooms.get(id); return Boolean(enabled && room && !room.local && room.state === 'active' && room.key && !room.handoverFrom && !room.meetingFor && now() < room.expiresAt); };
  async function answerDirect(id, box) {
    if (!directRoom(id)) return null;
    const room = rooms.get(id);
    let request;
    try { request = await open(room.key, room.id, 'request', box); } catch { return null; }
    if (!['api', 'session'].includes(request?.kind) || request.quiet === true) return null;
    const reply = await respond(room, request, { direct: true });
    if (!reply || !directRoom(id)) return null;
    return seal(room.key, room.id, 'direct', { ...reply, at: now() });
  }
  const direct = createDirectListener({ answer: answerDirect, known: directRoom, ...(directOptions || {}) });
  const directInfo = () => (enabled ? direct.info() : null);
  // Optional: if this computer can't listen on its network, the app keeps using Firebase.
  const openDirect = () => { direct.start().catch(failure => console.warn('Codeshi could not open the app’s direct connection:', failure.message)); };
  // What a request gets back: null when nothing is to be said, as for a request that isn't for this connection.
  async function respond(room, request, { uid = null, direct: viaDirect = false } = {}) {
    if (typeof request?.id !== 'string' || !/^[a-f0-9]{32}$/.test(request.id) || !Number.isFinite(request.at)) return null;
    // A meeting point answers one key exchange and nothing else: it can never become a phone awaiting approval.
    if (room.meetingFor && request.kind !== 'meet') return null;
    for (const [id, entry] of room.seen) if (now() > entry.expiresAt) room.seen.delete(id);
    room.kept ||= new Map();
    for (const [id, entry] of room.kept) if (now() > entry.expiresAt) room.kept.delete(id);
    // A request asked again, because its reply went missing on the way, gets the same reply and is never run again,
    // whichever way it came: the app sends a request through Firebase with the same ID when the direct way fails.
    const known = room.seen.get(request.id) || room.kept.get(request.id);
    if (known) {
      const reply = known.restarted ? { id: request.id, status: 409, body: { error: RESTARTED } } : known.reply;
      return reply && request.quiet !== true ? reply : null;
    }
    if (Math.abs(now() - request.at) > 30_000) {
      // Too old to run. A connected phone is told so instead of waiting for a reply that won't come.
      if (room.state !== 'active' || (!viaDirect && room.peer !== uid) || request.quiet === true) return null;
      return request.kind === 'session' ? { id: request.id, state: room.state, code: room.code, expiresAt: room.expiresAt, ...(!room.local && directInfo() ? { direct: directInfo() } : {}), ...(room.local ? { changes: { ...changes } } : {}) }
        : { id: request.id, status: 408, body: { error: TOO_LATE } };
    }
    // Firebase carries at most 90 requests a minute from a connection. The direct way costs Firebase nothing and answers
    // in milliseconds, so it allows more, still bounded.
    const minute = Math.floor(now() / 60000);
    if (room.minute !== minute) { room.minute = minute; room.requests = 0; room.directRequests = 0; }
    const counted = viaDirect ? (room.directRequests = (room.directRequests || 0) + 1) > DIRECT_PER_MINUTE : ++room.requests > 90;
    if (counted || room.seen.size >= SEEN_LIMIT) return { id: request.id, status: 429, body: { error: 'Remote access is busy. Try again shortly.' } };
    // Never evict a live request ID to make room: an older encrypted mutation must remain non-replayable for its
    // entire acceptance window, even if the phone floods the mailbox with session checks.
    const entry = { expiresAt: request.at + 30000, reply: null }; room.seen.set(request.id, entry);
    let reply;
    if (request.kind === 'meet' && room.meetingFor) {
      const target = rooms.get(room.meetingFor), source = target && rooms.get(target.handoverFrom);
      if (room.state !== 'waiting') return null;
      // Removing the meeting point is the answer the phone sees: its metadata disappears and it says the code didn't work.
      if (!target || target.state !== 'waiting' || !source || source.state !== 'active' || now() >= target.expiresAt) { await remove(room, { persistStore: false }); return null; }
      room.peer = uid; room.state = 'pending';
      await metadata(room);
      let mine, shared;
      try { mine = await handoverKeys(); shared = await handoverShared(mine.privateKey, request.pub, room.id); }
      catch { await remove(room, { persistStore: false }); return null; }
      reply = { id: request.id, pub: mine.pub, box: await seal(shared, room.id, 'handover', { room: target.id, secret: target.secret }) };
    } else if (request.kind === 'pair' && room.state === 'waiting') {
      if (room.handoverFrom) {
        const source = rooms.get(room.handoverFrom);
        if (!source || source.state !== 'active' || now() >= source.expiresAt) { await remove(room); return null; }
        room.peer = uid;
        room.code = source.code || (typeof request.code === 'string' ? request.code : '');
        room.name = typeof request.name === 'string' && request.name.trim() ? request.name.trim().slice(0, 60) : source.name;
        room.deviceId = typeof request.deviceId === 'string' && /^[A-Za-z0-9_.:-]{8,128}$/.test(request.deviceId) ? request.deviceId : source.deviceId || null;
        room.state = 'active';
        room.expiresAt = source.expiresAt;
        room.approvedAt = source.approvedAt || now();
        room.lastSeenAt = now();
        room.activeNow = true;
        delete room.handoverFrom;
        source.handoverId = null;
        if (room.meetingId && rooms.has(room.meetingId)) await remove(rooms.get(room.meetingId), { persistStore: false });
        room.meetingId = null;
        await remove(source, { persistStore: false });
        await metadata(room);
        clearTimeout(room.timer); room.timer = setTimeout(() => remove(room), Math.max(1, room.expiresAt - now())); room.timer.unref?.();
        persist();
        reply = { id: request.id, state: 'active', code: room.code, expiresAt: room.expiresAt };
      } else {
        if (!/^[0-9]{6}$/.test(request.code || '')) return null;
        room.peer = uid; room.code = request.code;
        room.name = typeof request.name === 'string' && request.name.trim() ? request.name.trim().slice(0, 60) : 'Remote phone';
        room.deviceId = typeof request.deviceId === 'string' && /^[A-Za-z0-9_.:-]{8,128}$/.test(request.deviceId) ? request.deviceId : null;
        // The app's Face ID key comes with the request you allow, so a change it signs later is from what you allowed.
        room.signKey = validSignKey(request.signKey) ? request.signKey : null;
        for (const other of [...rooms.values()]) {
          if (other.id !== room.id && other.state === 'pending' && ((room.peer && other.peer === room.peer) || (room.deviceId && other.deviceId === room.deviceId))) await remove(other);
        }
        room.state = 'pending';
        if (!room.local) invite = null;
        await metadata(room);
        reply = { id: request.id, state: 'pending', code: room.code };
      }
    } else if (request.kind === 'session') {
      if (room.state === 'active') {
        // The page left: it was open until now. An alert held back while it was open goes to the lock screen.
        if (request.active === false) { room.activeNow = false; room.lastSeenAt = now(); room.leftAt = Math.max(room.leftAt || 0, request.at); release(room); }
        else opened(room, request);
        persist();
      }
      // Said on the way out, with nobody left to read a reply.
      if (request.quiet === true) return null;
      // An approved app learns where it can reach this computer directly, inside this sealed reply. One connected only on
      // Wi-Fi already does, and learns instead what changed, since nothing tells it otherwise.
      reply = { id: request.id, state: room.state, code: room.code, expiresAt: room.expiresAt, ...(room.state === 'active' && !room.local && directInfo() ? { direct: directInfo() } : {}), ...(room.local && room.state === 'active' ? { changes: { ...changes } } : {}) };
    } else if (room.state !== 'active') reply = { id: request.id, status: 401, body: { error: 'Approve this phone on the computer first.' } };
    else if (request.kind === 'logout') { await remove(room); return null; }
    else if (request.kind === 'handover') {
      if (room.handoverId && rooms.has(room.handoverId)) await remove(rooms.get(room.handoverId), { persistStore: false });
      const id = token(), secret = token(), expiresAt = Math.min(room.expiresAt, now() + FIVE_MINUTES);
      const next = { id, secret, key: await roomKey(secret), owner: room.owner, state: 'waiting', peer: '', name: room.name, code: room.code, expiresAt, handoverFrom: room.id, seen: new Map(), requests: 0 };
      rooms.set(id, next); room.handoverId = id;
      try {
        await client.request(`owners/${next.owner}/${id}`, 'PUT', true);
        await metadata(next);
        watchRoom(next);
        // The typed code leads to a separate meeting point, so the link's own secret is never derived from it.
        const code = handoverCode(), meeting = await handoverMeeting(code);
        if (!rooms.has(meeting.room)) {
          const slot = { id: meeting.room, secret: meeting.secret, key: await roomKey(meeting.secret), owner: room.owner, state: 'waiting', peer: '', name: room.name, expiresAt, meetingFor: id, seen: new Map(), requests: 0 };
          rooms.set(slot.id, slot); next.meetingId = slot.id;
          await client.request(`owners/${slot.owner}/${slot.id}`, 'PUT', true);
          await metadata(slot);
          watchRoom(slot);
        }
        reply = { id: request.id, status: 200, body: { url: `${settings.phoneURL}/#remote=${id}.${secret}`, ...(next.meetingId ? { code } : {}), expiresAt } };
      } catch (failure) { await remove(next, { persistStore: false }); reply = { id: request.id, status: 503, body: { error: failure.message } }; }
    } else if (request.kind === 'push') {
      // Lock-screen notifications (#23, #207). Browser Web Push uses subscribe/unsubscribe; the native app uses
      // native-subscribe/native-unsubscribe and live-activity-register/live-activity-unregister over this sealed room.
      opened(room, request);
      if (!push && !nativePush) reply = { id: request.id, status: 409, body: { error: 'This version of Codeshi can’t send notifications.' } };
      else if (request.action === 'subscribe') {
        if (!push) reply = { id: request.id, status: 409, body: { error: 'This version of Codeshi can’t send notifications.' } };
        else {
          const subscription = pushSubscription(request.subscription);
          if (!subscription) reply = { id: request.id, status: 400, body: { error: 'This browser’s notification service isn’t supported.' } };
          else { room.push = subscription; persist(); reply = { id: request.id, status: 200, body: { subscribed: true } }; }
        }
      } else if (request.action === 'unsubscribe') { room.push = null; persist(); reply = { id: request.id, status: 200, body: { subscribed: false } }; }
      else if (request.action === 'native-subscribe') {
        if (!nativePush) reply = { id: request.id, status: 409, body: { error: 'This version of Codeshi can’t send native notifications.' } };
        else {
          const subscription = nativePush.validateSubscription(request.subscription);
          if (!subscription) reply = { id: request.id, status: 400, body: { error: 'This app’s notification registration isn’t valid.' } };
          else { room.nativePush = subscription; persist(); reply = { id: request.id, status: 200, body: { subscribed: true, nativeSubscribed: true } }; }
        }
      } else if (request.action === 'native-unsubscribe') {
        room.nativePush = null; persist();
        reply = { id: request.id, status: 200, body: { subscribed: Boolean(room.push), nativeSubscribed: false } };
      } else if (request.action === 'live-activity-register') {
        if (!nativePush) reply = { id: request.id, status: 409, body: { error: 'This version of Codeshi can’t update Live Activities remotely.' } };
        else {
          const incoming = request.liveActivity && typeof request.liveActivity === 'object' ? request.liveActivity : null;
          const prev = room.liveActivity || {};
          const merged = incoming ? {
            enabled: incoming.enabled !== undefined ? incoming.enabled : Boolean(prev.enabled),
            endpoint: incoming.endpoint !== undefined ? incoming.endpoint : (prev.endpoint || null),
            pushToStartGrant: incoming.pushToStartGrant !== undefined ? incoming.pushToStartGrant : (prev.pushToStartGrant || null),
            updateGrant: incoming.updateGrant !== undefined ? incoming.updateGrant : (prev.updateGrant || null),
            activityId: incoming.activityId !== undefined ? incoming.activityId : (prev.activityId || null),
            environment: incoming.environment !== undefined ? incoming.environment : (prev.environment || 'production'),
          } : null;
          const validated = merged ? nativePush.validateLiveActivity(merged) : null;
          if (!validated) reply = { id: request.id, status: 400, body: { error: 'Live Activity registration isn’t valid.' } };
          else if (!validated.enabled) {
            await endRoomLiveActivity(room);
            room.liveActivity = null; room.liveActivityState = null; room.liveActivityStartedAt = null; persist();
            reply = { id: request.id, status: 200, body: { liveActivity: { enabled: false, remote: false } } };
          } else {
            room.liveActivity = validated;
            // The card on the phone now has its update key here, so it can be changed and ended.
            if (validated.updateGrant) { room.liveActivityState = { ...(room.liveActivityState || {}), active: true }; room.liveActivityStartedAt = null; }
            persist();
            reply = { id: request.id, status: 200, body: { liveActivity: { enabled: true, remote: Boolean(validated.pushToStartGrant || validated.updateGrant) } } };
          }
        }
      } else if (request.action === 'live-activity-unregister') {
        await endRoomLiveActivity(room);
        room.liveActivity = null; room.liveActivityState = null; room.liveActivityStartedAt = null; persist();
        reply = { id: request.id, status: 200, body: { liveActivity: { enabled: false, remote: false } } };
      } else {
        let key = null; try { key = push ? push.publicKey() : nativePush?.senderKey() || null; } catch { /* Reported below. */ }
        reply = key ? { id: request.id, status: 200, body: {
          key, subscribed: Boolean(room.push), endpoint: room.push?.endpoint || null,
          nativeSubscribed: Boolean(room.nativePush), serviceURL: nativePush?.serviceURL() || null,
          liveActivity: { enabled: Boolean(room.liveActivity?.enabled), remote: Boolean(room.liveActivity?.pushToStartGrant || room.liveActivity?.updateGrant) },
        } }
          : { id: request.id, status: 503, body: { error: 'Codeshi couldn’t make its notification key on the computer.' } };
      }
    } else if (request.kind === 'api') {
      // Acting from the open page answers anything held back for it.
      if (opened(room, request) && request.method === 'POST') room.held = null;
      try {
        const route = phoneRemoteRoute(request.method, request.path, request.method === 'POST' ? request.body ?? {} : undefined);
        const terminal = route?.level === 'terminal' ? (room.terminals ||= new Map()).get(String(request.body?.id || '')) : null;
        if (route?.level === 'change' && !(room.signKey && await verifyChange(room.signKey, room.id, request))) reply = { id: request.id, status: 403, body: { error: room.signKey ? 'Face ID didn’t confirm this, so nothing changed. Try again.' : NEEDS_APP, faceId: Boolean(room.signKey) } };
        else if (route?.level === 'terminal' && !(terminal && terminal.until > now())) reply = { id: request.id, status: 403, body: { error: 'Unlock this terminal with Face ID in the Codeshi app to type in it.', terminalLocked: true } };
        else {
          if (terminal) terminal.until = now() + TERMINAL_IDLE;
          reply = { id: request.id, ...await phoneRemoteRequest({ handle, local }, request) };
          // A terminal opened or unlocked with Face ID takes this phone's typing from now on.
          const session = route && reply.status >= 200 && reply.status < 300 && /^\/api\/terminal\/(start|unlock)$/.test(new URL(route.path, 'http://phone.local').pathname) ? reply.body?.session?.id || reply.body?.id : null;
          if (typeof session === 'string') (room.terminals ||= new Map()).set(session, { until: now() + TERMINAL_IDLE });
        }
        const view = request.method === 'GET' && conversationRoute(request.path);
        if (view && request.transfer?.encoding === TRANSFER_ENCODING && reply.status === 200 && Array.isArray(reply.body?.messages)) {
          const base = token(16), encoded = encodeConversation(reply.body, view, request.transfer.base, room.conversation, base);
          reply.body = encoded.body; reply.transfer = { encoding: TRANSFER_ENCODING, base }; room.conversation = encoded.state;
        }
      }
      catch (failure) { reply = { id: request.id, status: 503, body: { error: failure.message } }; }
      persist();
    } else reply = { id: request.id, status: 400, body: { error: 'Unknown phone request.' } };
    // Removal or expiry while the local handler was running cannot restore the device or publish another reply.
    if (!live(room) || !rooms.has(room.id) || now() >= room.expiresAt) return null;
    entry.reply = reply;
    // An action's reply is kept a little longer than its ID, for a page that paused while it was on its way.
    if (request.kind !== 'session' && request.method !== 'GET') {
      room.kept.set(request.id, { reply, expiresAt: now() + KEEP_REPLY });
      for (const id of [...room.kept.keys()].slice(0, -16)) room.kept.delete(id);
    }
    // Updates through Firebase name the last reply written there, for a phone that missed it. A direct reply isn't.
    if (!viaDirect) room.lastReply = request.id;
    let cached = 0;
    for (const previous of [...room.seen.values()].reverse()) if (previous.reply) {
      cached += Buffer.byteLength(JSON.stringify(previous.reply));
      if (cached > 2 * MAX_PACKET) previous.reply = null;
    }
    return reply;
  }
  const countedRooms = () => [...rooms.values()].filter(room => !room.handoverFrom && !room.meetingFor && !room.local);
  async function evictStaleIfNeeded(preferredName = null) {
    for (const room of [...rooms.values()]) if (now() >= room.expiresAt) await remove(room);
    if (countedRooms().length < 5) return;
    const candidate = countedRooms().find(room => room.state === 'pending')
      || (preferredName && countedRooms().find(room => room.state === 'active' && room.name === preferredName && !isActiveNow(room)))
      || countedRooms().filter(room => room.state === 'active' && !isActiveNow(room) && (room.activeNow === false || room.lastSeenAt)).sort((a, b) => (a.lastSeenAt || 0) - (b.lastSeenAt || 0))[0];
    if (candidate) await remove(candidate);
  }
  async function newInvite() {
    if (invite) await remove(invite, { persistStore: false });
    await evictStaleIfNeeded();
    if (countedRooms().length >= 5) fail('Remove a remote phone before pairing another.', 409);
    const id = token(), secret = token(), identity = await client.identity();
    const room = { id, secret, key: await roomKey(secret), owner: identity.uid, state: 'waiting', peer: '', expiresAt: now() + FIVE_MINUTES, seen: new Map(), requests: 0 };
    rooms.set(id, room);
    try {
      await client.request(`owners/${room.owner}/${id}`, 'PUT', true);
      await metadata(room);
      room.url = `${settings.phoneURL}/#remote=${id}.${secret}`;
      const { default: QRCode } = await import('qrcode');
      room.qr = await QRCode.toDataURL(room.url, { errorCorrectionLevel: 'M', margin: 4, scale: 6 });
      watchRoom(room);
      invite = room;
    } catch (failure) { await remove(room, { persistStore: false }); throw failure; }
    return status();
  }
  async function stop() {
    enabled = false; generation++; invite = null;
    persist();
    await direct.stop();
    // Wi-Fi-only connections belong to Same Wi-Fi access, which has its own switch.
    const cleanup = Promise.allSettled([...rooms.values()].filter(room => !room.local).map(room => remove(room, { persistStore: false })));
    let timeout;
    // Local authorization ends immediately, even without internet. Do not hold application shutdown open for
    // cloud cleanup; any remaining owner-index entries are retried on the next enable.
    await Promise.race([cleanup, new Promise(resolve => { timeout = setTimeout(resolve, 2000); })]);
    clearTimeout(timeout);
    if (client?.traffic) lastTraffic = { ...client.traffic };
    client?.close(); client = null;
    return status();
  }
  async function shutdown() {
    if (!storeFile) return stop();
    generation++; invite = null;
    await direct.stop();
    const unapproved = [...rooms.values()].filter(room => room.state !== 'active' || room.handoverFrom || now() >= room.expiresAt);
    for (const room of rooms.values()) { room.stop?.(); clearTimeout(room.timer); }
    const activeRooms = [...rooms.values()].filter(room => room.state === 'active' && room.liveActivity?.updateGrant);
    const cleanup = Promise.allSettled([
      ...unapproved.map(room => remove(room, { persistStore: false })),
      ...activeRooms.map(room => endRoomLiveActivity(room)),
    ]);
    let timeout;
    await Promise.race([cleanup, new Promise(resolve => { timeout = setTimeout(resolve, 2000); })]);
    clearTimeout(timeout);
    persist();
    if (client?.traffic) lastTraffic = { ...client.traffic };
    client?.close(); client = null;
    return status();
  }
  async function action(input) {
    if (input.action === 'stop') return stop();
    if (!settings) fail(setupError || 'Remote access is not configured in this build.', 409);
    if (input.action === 'start') {
      if (enabled) return status();
      client = clientFactory ? clientFactory(settings) : new FirebasePhoneClient(settings, { load, save });
      enabled = true; error = null;
      openDirect();
      try {
        const identity = await client.identity();
        const previous = await client.request(`owners/${identity.uid}`) || {};
        for (const id of Object.keys(previous)) if (/^[a-f0-9]{64}$/.test(id) && !rooms.has(id)) {
          await client.request(`rooms/${id}`, 'DELETE'); await client.request(`owners/${identity.uid}/${id}`, 'DELETE');
        }
        return await newInvite();
      } catch (failure) { await stop(); fail(failure.message, 503); }
    }
    if (!enabled) fail('Enable remote access first.', 409);
    if (input.action === 'invite') return newInvite();
    const room = rooms.get(input.id);
    if (!room || room.meetingFor || room.local || now() >= room.expiresAt) fail('This remote phone request expired or was removed.', 404);
    if (['deny', 'revoke'].includes(input.action)) { await remove(room); return status(); }
    if (input.action !== 'allow' || room.state !== 'pending') fail('Choose a pending phone or remove a connected one.');
    for (const other of [...rooms.values()]) {
      if (other.id === room.id || other.handoverFrom || other.meetingFor) continue;
      const sameDevice = Boolean(room.deviceId && other.deviceId === room.deviceId);
      const staleSameName = other.name === room.name && (other.state === 'pending' || (other.state === 'active' && !isActiveNow(other) && (other.activeNow === false || other.lastSeenAt)));
      if (sameDevice || staleSameName) await remove(other, { persistStore: false });
    }
    room.state = 'active'; room.approvedAt = now(); room.expiresAt = now() + SESSION; room.lastSeenAt = now(); room.activeNow = true;
    try { await metadata(room); await publish(room, { state: 'active', code: room.code, expiresAt: room.expiresAt }); }
    catch (failure) { await remove(room); fail(failure.message, 503); }
    clearTimeout(room.timer); room.timer = setTimeout(() => remove(room), SESSION); room.timer.unref?.();
    persist();
    return status();
  }
  if (settings && storeFile) {
    const initial = readStore();
    const restored = Array.isArray(initial?.rooms) ? initial.rooms.filter(entry =>
      entry?.state === 'active' && /^[a-f0-9]{64}$/.test(entry.id || '') && /^[a-f0-9]{64}$/.test(entry.secret || '') &&
      typeof entry.peer === 'string' && entry.peer && Number.isFinite(entry.expiresAt) && entry.expiresAt > now()) : [];
    if (initial?.enabled && restored.length) {
      enabled = true;
      for (const entry of restored.slice(0, 5)) {
        rooms.set(entry.id, {
          id: entry.id, secret: entry.secret, owner: entry.owner || '', peer: entry.peer,
          name: typeof entry.name === 'string' && entry.name ? entry.name : 'Remote phone',
          code: typeof entry.code === 'string' ? entry.code : '',
          state: 'active', expiresAt: entry.expiresAt, lastSeenAt: entry.lastSeenAt || null,
          approvedAt: entry.approvedAt || null, deviceId: entry.deviceId || null,
          push: pushSubscription(entry.push), nativePush: nativePush ? nativePush.validateSubscription(entry.nativePush) : null, liveActivity: nativePush ? nativePush.validateLiveActivity(entry.liveActivity) : null,
          liveActivityStartedAt: Number.isFinite(entry.liveActivityStartedAt) ? entry.liveActivityStartedAt : null, signKey: validSignKey(entry.signKey) ? entry.signKey : null, activeNow: false, requests: 0,
          seen: new Map((Array.isArray(entry.seen) ? entry.seen : []).filter(row => Array.isArray(row) && /^[a-f0-9]{32}$/.test(row[0]) && Number.isFinite(row[1]) && row[1] > now()).slice(0, SEEN_LIMIT)
            .map(([id, expiresAt]) => [id, { expiresAt, reply: null, restarted: true }])),
        });
      }
      transition = transition.then(async () => {
        if (!enabled) return;
        openDirect();
        client = clientFactory ? clientFactory(settings) : new FirebasePhoneClient(settings, { load, save });
        const identity = await client.identity();
        for (const room of [...rooms.values()]) {
          if (room.state !== 'active') continue;
          if (now() >= room.expiresAt) { await remove(room, { persistStore: false }); continue; }
          room.owner = room.owner || identity.uid;
          room.key = await roomKey(room.secret);
          await client.request(`owners/${room.owner}/${room.id}`, 'PUT', true);
          await metadata(room);
          watchRoom(room);
        }
        const previous = await client.request(`owners/${identity.uid}`) || {};
        for (const id of Object.keys(previous)) if (/^[a-f0-9]{64}$/.test(id) && !rooms.has(id)) {
          await client.request(`rooms/${id}`, 'DELETE'); await client.request(`owners/${identity.uid}/${id}`, 'DELETE');
        }
        if (!rooms.size) { enabled = false; await direct.stop(); }
        persist();
      }).catch(failure => { error = failure?.busy ? failure.message : 'Remote connection interrupted. Retrying…'; });
    } else if (Array.isArray(initial?.rooms) && initial.rooms.length) {
      persist();
    }
  }
  let eventTimer = null;
  let projectsChanged = false;
  function notify(kind = 'update') {
    if (kind === 'projects') { projectsChanged = true; changes.projects++; }
    changes.update++;
    if (!enabled || eventTimer) return;
    // One small invalidation every two seconds; the visible phone asks for a delta. Full transcripts and individual token
    // events never go into Firebase. A hidden page closes its listener and stops requesting updates.
    const current = generation;
    eventTimer = setTimeout(() => {
      eventTimer = null;
      if (current !== generation) return;
      const changed = projectsChanged; projectsChanged = false;
      // Each update names the last reply, so a page that missed it behind this update asks again at once.
      // It also says where the app can reach this computer directly, so an app keeps up after Codeshi restarts on a new port.
      const where = directInfo();
      for (const room of rooms.values()) if (room.state === 'active') publish(room, { event: 'update', ...(changed ? { projectsChanged: true } : {}), ...(room.lastReply ? { reply: room.lastReply } : {}), ...(where ? { direct: where } : {}) }).catch(() => { error = 'Remote connection interrupted. Retrying…'; });
    }, 2000); eventTimer.unref();
  }
  async function deliver(room, plan) {
    if (!live(room) || !rooms.has(room.id) || now() >= room.expiresAt) return false;
    let sent = false;
    if (push && room.push) {
      const subscription = room.push, result = await push.send(subscription, plan.message, { urgency: plan.urgency, ttl: plan.ttl });
      if (result === 'gone' && room.push === subscription) { room.push = null; persist(); }
      if (result === 'sent') sent = true;
    }
    if (nativePush && room.nativePush) {
      const subscription = room.nativePush, result = await nativePush.sendAlert(subscription, plan.message, { urgency: plan.urgency, ttl: plan.ttl });
      if (result === 'gone' && room.nativePush === subscription) { room.nativePush = null; persist(); }
      if (result === 'sent') sent = true;
    }
    return sent;
  }
  // An alert for a phone with Codeshi open waits up to HOLD: if the page leaves in that time, unanswered, the alert
  // goes to the lock screen after all. A page that leaves without saying so stops counting as open on its own.
  function hold(room, plan) {
    const held = { plan, until: now() + HOLD }; room.held = held;
    clearTimeout(room.heldTimer);
    const check = () => {
      if (room.held !== held) return;
      if (!isActiveNow(room)) { release(room); return; }
      if (now() >= held.until) { room.held = null; return; }
      room.heldTimer = setTimeout(check, 5000); room.heldTimer.unref?.();
    };
    room.heldTimer = setTimeout(check, 5000); room.heldTimer.unref?.();
  }
  function release(room) {
    const held = room.held; room.held = null; clearTimeout(room.heldTimer);
    if (held && now() < held.until) deliver(room, held.plan).catch(failure => console.error('Codeshi could not notify a phone:', failure.message));
  }
  // One alert, chosen by alertPush, to each approved phone that turned notifications on and isn't looking at Codeshi
  // right now: an open page already shows it and plays its sound. A phone that unsubscribed is forgotten.
  async function alert(plan) {
    if ((!push && !nativePush) || !plan?.message) return 0;
    const targets = [...rooms.values()].filter(room => live(room) && room.state === 'active' && ((push && room.push) || (nativePush && room.nativePush)) && now() < room.expiresAt);
    for (const room of targets) if (isActiveNow(room)) hold(room, plan);
    const results = await Promise.all(targets.filter(room => !isActiveNow(room)).map(room => deliver(room, plan)));
    return results.filter(Boolean).length;
  }
  // Remote iOS Live Activity updates (#23, #207): counts only, monotonic timestamps, and push-to-start when idle.
  // One card per phone. A card is started by push only when the app can't show its own: not while the app is open or
  // just left (its own card's update key may still be on its way), and not while a card started by push earlier may
  // still be on the lock screen without its update key, since that one can't be changed or ended from here. The app
  // sends that key when it next opens; iOS ends a card on its own after LIVE_ACTIVITY_MAX.
  async function syncLiveActivityForRoom(room, working, needs) {
    const la = room.liveActivity;
    if (!live(room) || !nativePush || !la?.enabled || !la?.endpoint || !rooms.has(room.id) || now() >= room.expiresAt) return false;
    const state = (room.liveActivityState ||= { active: Boolean(la.updateGrant), working: 0, needs: 0, lastTimestamp: 0, sentAt: 0 });
    const shouldBeActive = working > 0 || needs > 0;
    const nowMs = now();
    const refreshDue = shouldBeActive && state.sentAt > 0 && nowMs - state.sentAt >= 240_000;
    if (state.active === shouldBeActive && state.working === working && state.needs === needs && !refreshDue) return false;
    const ts = Math.max(Math.floor(nowMs / 1000), (state.lastTimestamp || 0) + 1);
    if (!shouldBeActive) {
      if (la.updateGrant && (state.active || state.working > 0 || state.needs > 0)) {
        const grant = la.updateGrant;
        const result = await nativePush.sendLiveActivity(la.endpoint, grant, { event: 'end', working: 0, needs: 0, timestamp: ts, dismissalDate: ts });
        if (result === 'gone' || result === 'sent') {
          if (la.updateGrant === grant) { la.updateGrant = null; la.activityId = null; persist(); }
        }
        state.active = false; state.working = 0; state.needs = 0; state.lastTimestamp = ts; state.sentAt = nowMs;
        return result === 'sent';
      }
      state.active = false; state.working = 0; state.needs = 0;
      return false;
    }
    if (la.updateGrant) {
      const grant = la.updateGrant;
      const result = await nativePush.sendLiveActivity(la.endpoint, grant, { event: 'update', working, needs, timestamp: ts, staleDate: ts + 300 });
      if (result === 'sent') {
        state.active = true; state.working = working; state.needs = needs; state.lastTimestamp = ts; state.sentAt = nowMs;
        return true;
      }
      if (result === 'gone' && la.updateGrant === grant) {
        la.updateGrant = null; la.activityId = null; state.active = false; persist();
      } else {
        return false;
      }
    }
    const appShowsIt = isActiveNow(room) || Boolean(room.leftAt && nowMs - room.leftAt < LIVE_ACTIVITY_HANDOVER);
    const unconfirmed = Boolean(room.liveActivityStartedAt && nowMs - room.liveActivityStartedAt < LIVE_ACTIVITY_MAX);
    if (la.pushToStartGrant && !state.active && !appShowsIt && !unconfirmed) {
      const grant = la.pushToStartGrant;
      const result = await nativePush.sendLiveActivity(la.endpoint, grant, { event: 'start', working, needs, timestamp: ts, staleDate: ts + 300 });
      if (result === 'sent') {
        state.active = true; state.working = working; state.needs = needs; state.lastTimestamp = ts; state.sentAt = nowMs;
        room.liveActivityStartedAt = nowMs; persist();
        return true;
      }
      if (result === 'gone' && la.pushToStartGrant === grant) { la.pushToStartGrant = null; persist(); }
    }
    return false;
  }
  async function syncLiveActivity(summary) {
    if (!enabled || !nativePush || !summary) return 0;
    const working = Math.max(0, Math.min(999, Math.floor(Number(summary.working) || 0)));
    const needs = Math.max(0, Math.min(999, Math.floor(Number(summary.needs) || 0)));
    const targets = [...rooms.values()].filter(room => live(room) && room.state === 'active' && room.liveActivity?.enabled && room.liveActivity?.endpoint && now() < room.expiresAt);
    // A phone paired more than once, such as on Same Wi-Fi and Away from home, still gets one card: the newest pairing's.
    const newest = new Map();
    for (const room of targets) {
      const phone = room.deviceId || room.id, other = newest.get(phone);
      if (!other || (room.approvedAt || 0) > (other.approvedAt || 0)) newest.set(phone, room);
    }
    const results = await Promise.all([...newest.values()].map(room => syncLiveActivityForRoom(room, working, needs)));
    return results.filter(Boolean).length;
  }
  // The Codeshi app connected only on Wi-Fi (Remote access → Same Wi-Fi), with no Firebase and no internet. The app scans
  // the Same Wi-Fi QR code and seals its pairing request with that code's one-use secret. It brings a fresh ECDH key, so
  // the connection's own secret comes back sealed for this app alone, then it waits for you to allow it here, as on Away
  // from home. Every request after that is answered by respond() above: the same allowlist, Face ID signatures, request
  // IDs, terminals and notifications. phone-access.mjs carries the sealed boxes on its own listener, on this network only.
  const localRooms = () => [...rooms.values()].filter(room => room.local);
  const localRoom = id => { const room = rooms.get(id); return room?.local && now() < room.expiresAt ? room : null; };
  async function localPair(inviteSecret, box) {
    let request;
    try { request = await open(await roomKey(inviteSecret), LOCAL_PAIR, 'request', box); } catch { return null; }
    if (request?.kind !== 'pair' || typeof request.id !== 'string' || !/^[a-f0-9]{32}$/.test(request.id) || !Number.isFinite(request.at) || Math.abs(now() - request.at) > 30_000 || !/^[0-9]{6}$/.test(request.code || '')) return null;
    for (const room of localRooms()) if (now() >= room.expiresAt) await remove(room, { persistStore: false });
    if (localRooms().length >= 5) {
      const stale = localRooms().find(room => room.state === 'pending') || localRooms().filter(room => !isActiveNow(room)).sort((a, b) => (a.lastSeenAt || 0) - (b.lastSeenAt || 0))[0];
      if (!stale) fail('Remove a phone on the computer before pairing another.', 409);
      await remove(stale, { persistStore: false });
    }
    let mine, shared;
    try { mine = await handoverKeys(); shared = await handoverShared(mine.privateKey, request.pub, `${LOCAL_PAIR}:${request.id}`); } catch { return null; }
    const id = token(), secret = token();
    const room = { id, secret, key: await roomKey(secret), local: true, owner: null, state: 'waiting', peer: '', expiresAt: now() + FIVE_MINUTES, seen: new Map(), requests: 0 };
    rooms.set(id, room);
    const reply = await respond(room, request, { direct: true });
    if (reply?.state !== 'pending') { await remove(room, { persistStore: false }); return null; }
    room.timer = setTimeout(() => { if (room.state !== 'active') remove(room, { persistStore: false }); }, FIVE_MINUTES); room.timer.unref?.();
    return { id: request.id, pub: mine.pub, box: await seal(shared, LOCAL_PAIR, 'handover', { room: id, secret, state: reply.state, code: room.code }) };
  }
  async function localAnswer(id, box) {
    const room = localRoom(id);
    if (!room) return null;
    let request;
    try { request = await open(room.key, room.id, 'request', box); } catch { return null; }
    if (!LOCAL_KINDS.has(request?.kind)) return null;
    const reply = await respond(room, request, { direct: true });
    if (!reply || !localRoom(id)) return null;
    return seal(room.key, room.id, 'direct', { ...reply, at: now() });
  }
  async function localManage(input) {
    const room = localRoom(input.id);
    if (!room) fail('This phone request expired or was removed.', 404);
    if (['deny', 'revoke'].includes(input.action)) { await remove(room, { persistStore: false }); return; }
    if (input.action !== 'allow' || room.state !== 'pending') fail('Choose a pending phone or remove a connected one.');
    // The same app paired another way stops there, so it gets one set of notifications and one Live Activity.
    for (const other of [...rooms.values()]) {
      if (other.id === room.id || other.handoverFrom || other.meetingFor) continue;
      if (room.deviceId && other.deviceId === room.deviceId) await remove(other, { persistStore: false });
    }
    room.state = 'active'; room.approvedAt = now(); room.expiresAt = now() + LOCAL_SESSION; room.lastSeenAt = now(); room.activeNow = true;
    clearTimeout(room.timer); room.timer = setTimeout(() => remove(room, { persistStore: false }), LOCAL_SESSION); room.timer.unref?.();
    persist();
  }
  async function localClear() { await Promise.allSettled(localRooms().map(room => remove(room, { persistStore: false }))); }
  const wifi = {
    pair: localPair, answer: localAnswer, manage: localManage, clear: localClear,
    known: id => Boolean(localRoom(id)?.state === 'active'),
    has: id => Boolean(localRoom(id)),
    devices: () => localRooms().filter(room => room.state !== 'waiting' && now() < room.expiresAt).map(room => ({ ...describe(room), app: true })),
  };

  const manage = input => { const next = transition.then(() => action(input)); transition = next.catch(() => {}); return next; };
  return { status, manage, notify, alert, syncLiveActivity, local: wifi, close: async () => { clearTimeout(eventTimer); const next = transition.then(() => shutdown()); transition = next.catch(() => {}); await next; } };
}
