import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import os from 'node:os';
import { randomBytes, timingSafeEqual } from 'node:crypto';

// Live on this Wi-Fi: the workspace's dev server, opened in the Codeshi app on a phone on the same network.
//
// Many dev servers only listen on the computer itself, and those that listen on the network take anyone who finds them.
// So Codeshi doesn't open the dev server: it opens a share in front of it, on a new port, for one address the workspace's
// own commands printed. A share lets in only someone who has its key. The key is made here and given only to the paired
// phone that asked, through the end-to-end encrypted relay; the phone's web view keeps it as a cookie for that port. A
// request from outside a private network is refused, the page's own cookies and headers pass unchanged except for the
// address they name, and live updates (WebSockets) work. The share closes when the phone closes it, after IDLE without a
// request, or when Codeshi quits. It travels over the Wi-Fi as plain HTTP, as the dev server's own network address would.
export const LAN_IDLE = 15 * 60_000;
export const LAN_LIMIT = 4;
const PARAMETER = 'codeshi-preview', PING = '/.well-known/codeshi-preview';
const LOOPBACK = ['localhost', '127.0.0.1', '[::1]'];

// Addresses a phone on the same network, or on the person's Tailscale network, can come from or reach.
export function privateAddress(value) {
  let address = String(value || '').toLowerCase();
  if (address.startsWith('::ffff:')) address = address.slice(7);
  if (net.isIPv4(address)) {
    const [a, b] = address.split('.').map(Number);
    return a === 10 || a === 127 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254);
  }
  if (net.isIPv6(address)) return address === '::1' || /^fe[89ab]/.test(address) || /^f[cd]/.test(address);
  return false;
}

// This computer's addresses on its private networks, Wi-Fi and Ethernet first and Tailscale last. IPv4 only, which
// every phone can type and reach.
export function lanAddresses(interfaces = os.networkInterfaces()) {
  const found = [];
  for (const [name, entries] of Object.entries(interfaces || {})) for (const entry of entries || []) {
    if (entry.internal || (entry.family !== 'IPv4' && entry.family !== 4) || !privateAddress(entry.address) || entry.address.startsWith('127.') || entry.address.startsWith('169.254.')) continue;
    found.push({ name, address: entry.address });
  }
  const rank = item => (/^(en|eth|wlan|wl|Wi-?Fi|Ethernet)/i.test(item.name) ? 0 : item.address.startsWith('100.') ? 2 : 1);
  return found.sort((a, b) => rank(a) - rank(b)).map(item => item.address).filter((address, index, all) => all.indexOf(address) === index).slice(0, 6);
}

// A local address a share may stand in front of: http(s) on this computer, with no sign-in in it.
export function shareTarget(input) {
  let url;
  try { url = new URL(String(input ?? '').trim()); } catch { return null; }
  if (!['http:', 'https:'].includes(url.protocol) || !LOOPBACK.includes(url.hostname) || url.username || url.password) return null;
  return url;
}

const cookieName = id => `codeshi-preview-${id}`;
function readCookie(header, name) {
  for (const part of String(header || '').split(';')) {
    const index = part.indexOf('=');
    if (index > 0 && part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return '';
}
// The share's own cookie stays here; the dev server gets the page's cookies only.
export function withoutShareCookie(header, name) {
  const kept = String(header || '').split(';').map(part => part.trim()).filter(part => part && !part.startsWith(`${name}=`));
  return kept.length ? kept.join('; ') : null;
}
const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && timingSafeEqual(x, y); };

// What the dev server is told: its own address, as if the page were opened on the computer, so its host and origin
// checks (Vite's allowed hosts, Next's dev origins) pass.
export function upstreamHeaders(headers, target, name) {
  const out = {};
  for (const [key, value] of Object.entries(headers)) {
    const lower = key.toLowerCase();
    if (lower === 'host') out[lower] = target.host;
    else if (lower === 'origin') out[lower] = target.origin;
    else if (lower === 'referer') { try { const referer = new URL(value); out[lower] = target.origin + referer.pathname + referer.search; } catch { /* Dropped. */ } }
    else if (lower === 'cookie') { const kept = withoutShareCookie(value, name); if (kept) out[lower] = kept; }
    else if (!['x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'forwarded'].includes(lower)) out[key] = value;
  }
  if (!out.host) out.host = target.host;
  return out;
}
// What the phone is told: a redirect to the dev server's own address stays on the share, and cookies the dev server
// sets for localhost or only over HTTPS are kept by the phone too.
export function downstreamHeaders(headers, target) {
  const out = { ...headers };
  if (typeof out.location === 'string') {
    try { const location = new URL(out.location, target); if (location.origin === target.origin || LOOPBACK.includes(location.hostname)) out.location = location.pathname + location.search + location.hash; } catch { /* Kept. */ }
  }
  if (Array.isArray(out['set-cookie'])) out['set-cookie'] = out['set-cookie'].map(cookie => cookie.replace(/;\s*domain=[^;]*/gi, '').replace(/;\s*secure(?=;|$)/gi, '').replace(/;\s*samesite=none/gi, '; SameSite=Lax'));
  return out;
}

export function createLanShares({ now = Date.now, interfaces = () => os.networkInterfaces(), host = '0.0.0.0', idle = LAN_IDLE, limit = LAN_LIMIT } = {}) {
  const shares = new Map();
  const sweep = setInterval(() => { for (const share of [...shares.values()]) if (now() - share.usedAt > idle) stop(share.id); }, 60_000);
  sweep.unref?.();

  // Only someone with the key, from a private network. The first visit carries the key in the address; it becomes a
  // cookie and the address is cleaned.
  function admitted(share, req) {
    if (!privateAddress(req.socket?.remoteAddress)) return false;
    return same(readCookie(req.headers.cookie, cookieName(share.id)), share.token);
  }
  const plain = (res, status, text) => { res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }); res.end(text); };

  function handle(share, req, res) {
    if (!privateAddress(req.socket?.remoteAddress)) return plain(res, 403, 'Codeshi shares this page with your own phone on your network only.');
    let url;
    try { url = new URL(req.url, 'http://share.local'); } catch { return plain(res, 400, 'That address isn’t valid.'); }
    const key = url.searchParams.get(PARAMETER);
    if (url.pathname === PING) {
      if (!key || !same(key, share.token)) return plain(res, 403, 'Open this from the Codeshi app.');
      share.usedAt = now(); res.writeHead(204, { 'cache-control': 'no-store' }); return res.end();
    }
    if (key) {
      if (!same(key, share.token)) return plain(res, 403, 'This link has expired. Open the page again from the Codeshi app.');
      url.searchParams.delete(PARAMETER);
      share.usedAt = now();
      res.writeHead(302, { location: url.pathname + url.search, 'set-cookie': `${cookieName(share.id)}=${share.token}; Path=/; HttpOnly; SameSite=Lax`, 'cache-control': 'no-store' });
      return res.end();
    }
    if (!admitted(share, req)) return plain(res, 403, 'Open this page from the Codeshi app on your phone.');
    share.usedAt = now();
    const { target } = share, client = target.protocol === 'https:' ? https : http;
    const upstream = client.request({
      hostname: target.hostname.replace(/^\[|\]$/g, ''), port: target.port || (target.protocol === 'https:' ? 443 : 80), method: req.method, path: req.url,
      headers: upstreamHeaders(req.headers, target, cookieName(share.id)), ...(target.protocol === 'https:' ? { rejectUnauthorized: false, servername: target.hostname === 'localhost' ? 'localhost' : undefined } : {}),
    }, response => {
      res.writeHead(response.statusCode || 502, downstreamHeaders(response.headers, target));
      response.pipe(res);
    });
    upstream.on('error', () => { if (!res.headersSent) plain(res, 502, 'Codeshi can’t reach the dev server on the computer. Check that it’s still running in Run.'); else res.destroy(); });
    req.pipe(upstream);
    res.on('close', () => upstream.destroy());
  }

  // Live updates: the WebSocket the dev server uses for hot reload, with the same check and the same address rewrite.
  function upgrade(share, req, socket, head) {
    socket.on('error', () => socket.destroy());
    if (!admitted(share, req)) { socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); return; }
    share.usedAt = now();
    const { target } = share, port = Number(target.port || (target.protocol === 'https:' ? 443 : 80)), hostname = target.hostname.replace(/^\[|\]$/g, '');
    const upstream = target.protocol === 'https:' ? tls.connect({ host: hostname, port, rejectUnauthorized: false, servername: hostname === 'localhost' ? 'localhost' : undefined }) : net.connect({ host: hostname, port });
    upstream.once(target.protocol === 'https:' ? 'secureConnect' : 'connect', () => {
      const headers = upstreamHeaders(Object.fromEntries(pairs(req.rawHeaders)), target, cookieName(share.id));
      const lines = [`${req.method} ${req.url} HTTP/1.1`, ...Object.entries(headers).flatMap(([key, value]) => (Array.isArray(value) ? value : [value]).map(item => `${key}: ${item}`))];
      upstream.write(`${lines.join('\r\n')}\r\n\r\n`);
      if (head?.length) upstream.write(head);
      upstream.pipe(socket); socket.pipe(upstream);
    });
    upstream.on('error', () => socket.destroy());
    socket.on('close', () => upstream.destroy());
    upstream.on('close', () => socket.destroy());
    share.sockets.add(socket); socket.on('close', () => share.sockets.delete(socket));
  }
  // Raw headers as [name, value] pairs, with repeated names kept together.
  function pairs(raw) {
    const out = new Map();
    for (let i = 0; i + 1 < raw.length; i += 2) { const key = raw[i]; out.set(key, out.has(key) ? [].concat(out.get(key), raw[i + 1]) : raw[i + 1]); }
    return out;
  }

  // One share per address and workspace, made again only after it closed. The links are this computer's addresses on
  // each private network it's on, for the phone to try.
  async function start({ projectId, url }) {
    const target = shareTarget(url);
    if (!target) throw Object.assign(new Error('Live on this Wi-Fi opens your dev server’s local address only, such as http://localhost:5173.'), { status: 400 });
    const addresses = lanAddresses(interfaces());
    if (!addresses.length) throw Object.assign(new Error('This computer isn’t on a Wi-Fi or local network right now. Use Pictures instead, which work from anywhere.'), { status: 409 });
    let share = [...shares.values()].find(item => item.projectId === projectId && item.target.origin === target.origin);
    if (!share) {
      if (shares.size >= limit) stop([...shares.values()].sort((a, b) => a.usedAt - b.usedAt)[0].id);
      share = { id: randomBytes(6).toString('hex'), token: randomBytes(24).toString('hex'), projectId, target, usedAt: now(), sockets: new Set() };
      const server = http.createServer((req, res) => handle(share, req, res));
      server.on('upgrade', (req, socket, head) => upgrade(share, req, socket, head));
      server.on('clientError', (error, socket) => socket.destroy());
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, host, () => { server.off('error', reject); resolve(); }); });
      share.server = server; share.port = server.address().port;
      shares.set(share.id, share);
    }
    share.usedAt = now();
    const path = target.pathname + target.search;
    return view(share, addresses, path);
  }
  function view(share, addresses = lanAddresses(interfaces()), path = '/') {
    const query = `${PARAMETER}=${share.token}`;
    return {
      id: share.id, target: share.target.href, port: share.port, idleMinutes: Math.round(idle / 60_000),
      links: addresses.map(address => ({ address, url: `http://${address}:${share.port}${path}${path.includes('?') ? '&' : '?'}${query}`, ping: `http://${address}:${share.port}${PING}?${query}` })),
    };
  }
  function stop(id) {
    const share = shares.get(id);
    if (!share) return false;
    shares.delete(id);
    for (const socket of share.sockets) socket.destroy();
    share.server?.close(); share.server?.closeAllConnections?.();
    return true;
  }
  function list(projectId) { return [...shares.values()].filter(share => share.projectId === projectId).map(share => ({ id: share.id, target: share.target.href, port: share.port })); }
  function close() { clearInterval(sweep); for (const id of [...shares.keys()]) stop(id); }
  return { start, stop, list, close, addresses: () => lanAddresses(interfaces()) };
}
