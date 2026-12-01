// The Codeshi app's direct way to this computer when both are on the same network (Remote access, Away from home).
// Through Firebase, each request waits for two database writes and two streams, about half a second to a second; on
// Wi-Fi it's a few milliseconds. Nothing about what's allowed changes:
// - A request is the same sealed box the app puts in Firebase, opened with the connection's own key, and answered by the
//   same code (phone-remote.mjs) with the same allowlist, Face ID signatures, request IDs and 30-second window. The reply
//   is sealed with that key too. Without the key a request can't be made or read, so plain HTTP carries nothing readable.
// - Only an approved connection is answered, and only for reading and acting (api) and for checking in (session).
//   Pairing, moving to another browser, notifications and logging out stay on Firebase.
// - It listens only while remote access is on, and answers only on and from private addresses (home and office
//   networks, Tailscale). Anything else gets no answer at all, and an unknown connection gets the same 404 as a wrong path.
// The app learns the port and addresses inside a sealed reply through Firebase, tries them, and goes back to Firebase
// whenever this doesn't answer, with the same request ID, so nothing runs twice.
import http from 'node:http';
import os from 'node:os';
import { lanAddresses, privateAddress } from './lan-preview.mjs';

const ROUTE = /^\/codeshi\/([a-f0-9]{64})$/;
// A sealed request of up to MAX_PACKET (1 MB), base64 and JSON around it.
export const DIRECT_BODY = 1_600_000;
// Both ends of a connection on a private network: this computer's address it came in on, and the phone's.
export const directPeer = (localAddress, remoteAddress) => privateAddress(localAddress) && privateAddress(remoteAddress);

// answer(room, box): the sealed reply for a sealed request, or null when it isn't one this connection answers.
// known(room): whether room is an approved connection that may use this.
export function createDirectListener({ answer, known, interfaces = () => os.networkInterfaces(), host = '0.0.0.0' } = {}) {
  let server = null, port = null, starting = null;
  const sockets = new Set();

  function handle(req, res) {
    const quiet = status => { res.writeHead(status, { 'cache-control': 'no-store', 'content-length': '0' }); res.end(); };
    if (!directPeer(req.socket.localAddress, req.socket.remoteAddress)) { req.socket.destroy(); return; }
    const room = new URL(req.url || '/', 'http://direct.local').pathname.match(ROUTE)?.[1];
    if (!room || !known(room)) return quiet(404);
    // A check that this way works, before the app sends anything through it.
    if (req.method === 'GET') return quiet(204);
    if (req.method !== 'POST') return quiet(405);
    if (!/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) return quiet(415);
    const chunks = []; let size = 0, over = false;
    req.on('data', chunk => { size += chunk.length; if (size > DIRECT_BODY) { over = true; req.destroy(); } else chunks.push(chunk); });
    req.on('error', () => {});
    req.on('end', async () => {
      if (over) return;
      let box;
      try { box = JSON.parse(Buffer.concat(chunks).toString()).box; } catch { return quiet(400); }
      if (!box || typeof box !== 'object') return quiet(400);
      // Headers go at once, so the app knows within moments that it reached this computer, however long the answer takes.
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.flushHeaders();
      let reply = null;
      try { reply = await answer(room, box); } catch { reply = null; }
      res.end(JSON.stringify({ box: reply }));
    });
  }

  async function start() {
    if (server) return info();
    starting ||= (async () => {
      const next = http.createServer(handle);
      next.headersTimeout = 10_000; next.requestTimeout = 60_000; next.keepAliveTimeout = 5_000; next.maxConnections = 32;
      next.on('clientError', (error, socket) => socket.destroy());
      next.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
      await new Promise((resolve, reject) => { next.once('error', reject); next.listen(0, host, () => { next.off('error', reject); resolve(); }); });
      next.unref();
      server = next; port = next.address().port;
    })().finally(() => { starting = null; });
    await starting;
    return info();
  }
  async function stop() {
    await starting?.catch(() => {});
    const previous = server; server = null; port = null;
    if (!previous) return;
    for (const socket of sockets) socket.destroy();
    sockets.clear();
    await new Promise(resolve => previous.close(() => resolve()));
  }
  // Where the app may find this computer now. Addresses change with the network, so it's read each time.
  function info() {
    if (!server || !port) return null;
    const addresses = lanAddresses(interfaces());
    return addresses.length ? { port, addresses } : null;
  }
  return { start, stop, info };
}
