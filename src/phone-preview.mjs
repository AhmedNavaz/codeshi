import { createHash } from 'node:crypto';
import { createLanShares, shareTarget } from './lan-preview.mjs';
import { createSimulators } from './simulators.mjs';
import { createTunnelShares } from './tunnel-preview.mjs';

// Preview on the phone: seeing the workspace's app from the Codeshi app, the way the computer shows it.
// - Live on this Wi-Fi (lan-preview.mjs): the dev server itself, in the app's web view or Safari, on the same network.
// - Live tunnel (tunnel-preview.mjs): automatic free Cloudflare Quick Tunnel when away from home.
// - Pictures: the page, opened by the desktop app in a hidden window at phone, tablet or laptop size, sent as a picture.
//   A tap, typing or a scroll on the picture is done on the page, and a new picture comes back. Point and tell marks
//   part of it, and the element, its code and a cropped picture go into the message box.
// - Simulators (simulators.mjs): pictures of the iOS simulators and Android emulators running on this computer.
// - Live video: the page or a simulator streamed straight to the phone over WebRTC; the relay only carries the setup.
//
// Pictures pass through the relay, whose free allowance is shared by everyone who uses Codeshi, so each picture is at
// most PICTURE_BYTES and their number is capped: SESSION_PICTURES for each page or simulator opened, and DAY_PICTURES a
// day for the computer. A picture the phone already has is never sent again.
//
// Only addresses the workspace's own commands printed in Run can be opened, so a phone can't reach other local services.
// Pictures, video and the page's input need the desktop app, which hands over its part when it starts.
export const SESSION_PICTURES = 150, DAY_PICTURES = 600, PICTURE_BYTES = 320 * 1024;
const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
const DEVICES = { phone: { width: 390, height: 844, scale: 2, mobile: true }, tablet: { width: 820, height: 1180, scale: 2, mobile: true }, laptop: { width: 1280, height: 800, scale: 1, mobile: false } };
const NEEDS_DESKTOP = 'Pictures and video of pages work when Codeshi runs as the desktop app on the computer.';

// The workspace's addresses: each running command's local addresses, and the app links Expo printed.
export function previewTargets(state) {
  const web = [], apps = [], seen = new Set();
  for (const command of state?.commands || []) {
    const session = state.sessions?.[command.id];
    if (!session || !['starting', 'running'].includes(session.status)) continue;
    for (const url of session.urls || []) {
      const target = shareTarget(url);
      if (!target || seen.has(target.href)) continue;
      seen.add(target.href);
      web.push({ url: target.href, name: command.name, commandId: command.id });
    }
    for (const url of session.apps || []) apps.push({ url, name: command.name, commandId: command.id, expoGo: url.startsWith('exp://') });
  }
  return { web, apps };
}
// A page may be opened, or navigated to, at an address whose server the workspace runs: the same scheme and port as
// one of its targets, under any of the computer's three local names.
const endpoint = url => { const target = shareTarget(url); return target ? `${target.protocol}//${target.port || (target.protocol === 'https:' ? '443' : '80')}` : null; };
export function allowedAddress(url, targets) {
  const here = endpoint(url);
  return Boolean(here && targets.some(target => endpoint(target.url) === here));
}

export function createPictureBudget({ session = SESSION_PICTURES, day = DAY_PICTURES, now = Date.now } = {}) {
  let date = '', today = 0;
  const counts = new Map();
  const stamp = () => new Date(now()).toDateString();
  function view(id) { if (stamp() !== date) { date = stamp(); today = 0; } return { used: counts.get(id) || 0, limit: session, today, dayLimit: day }; }
  function take(id) {
    const current = view(id);
    if (current.today >= day) fail(`Codeshi has sent ${day} pictures today, the most for one day, which keeps the shared relay free for everyone. Pictures start again tomorrow; Live on this Wi-Fi and Live video don’t use the relay.`, 429);
    if (current.used >= session) fail(`This has used its ${session} pictures. Close it and open it again to keep going.`, 429);
    counts.set(id, current.used + 1); today++;
    return view(id);
  }
  return { view, take, forget: id => counts.delete(id) };
}

export function createPreviewRoutes({ registry, commands, body, json, simulators: given = null, shares = createLanShares(), tunnels = createTunnelShares({ dataRoot: registry?.dataRoot }), now = Date.now, settle = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  let desktop = null;
  // The desktop app makes simulator pictures smaller itself; Codeshi run as a plain server uses macOS's sips.
  const simulators = given || createSimulators({ resize: (buffer, options) => (desktop?.resize ? desktop.resize(buffer, options) : Promise.reject(Error('No desktop app.'))) });
  const budget = createPictureBudget({ now });
  const pages = new Map(), streams = new Map(), lastSent = new Map();
  const targetsOf = projectId => previewTargets(commands.state(projectId, { output: 'none' }));
  const pageOf = (projectId, id) => { const page = pages.get(String(id || '')); if (!page || page.projectId !== projectId || !desktop?.pages.has(page.id)) fail('That page was closed. Open it again.', 404); return page; };

  // One picture for the phone, unless it's the one the phone has, which is answered with `same`.
  function picture(id, image, extra, since) {
    const hash = createHash('sha256').update(image.data).digest('hex').slice(0, 24);
    if (since && since === hash) return { same: true, hash, ...extra, ...budget.view(id) };
    const counts = budget.take(id);
    lastSent.set(id, hash);
    return { hash, image: image.data.toString('base64'), mime: 'image/jpeg', width: image.width, height: image.height, ...extra, ...counts };
  }
  async function pageShot(page, since) {
    const shot = await desktop.pages.shot(page.id, { maxBytes: PICTURE_BYTES });
    return picture(page.id, shot, { id: page.id, url: shot.url, title: shot.title, viewport: shot.viewport, device: page.device, canGoBack: shot.canGoBack }, since);
  }

  async function route({ req, res, url }) {
    if (!url.pathname.startsWith('/api/preview')) return false;
    const path = url.pathname, method = req.method;
    // Simulators are the computer's, not a workspace's.
    if (path === '/api/preview/simulators' && method === 'GET') { json(res, 200, await simulators.list()); return true; }
    if (path === '/api/preview/simulator' && method === 'GET') {
      const id = String(url.searchParams.get('id') || '');
      const shot = await simulators.shot(id);
      json(res, 200, picture(id, { data: Buffer.from(shot.image, 'base64'), width: shot.width, height: shot.height }, { id, full: shot.full }, url.searchParams.get('since')));
      return true;
    }
    if (path === '/api/preview/simulator/input' && method === 'POST') {
      const input = await body(req, 8 * 1024), id = String(input.id || '');
      await simulators.input(id, input);
      if (input.picture === false) { json(res, 200, { done: true }); return true; }
      await settle(input.action === 'type' ? 250 : 600);
      const shot = await simulators.shot(id);
      json(res, 200, picture(id, { data: Buffer.from(shot.image, 'base64'), width: shot.width, height: shot.height }, { id, full: shot.full }, input.since));
      return true;
    }
    const projectId = url.searchParams.get('projectId');
    if (!projectId) fail('Select a workspace first.');
    const project = registry.get(projectId);

    if (path === '/api/preview' && method === 'GET') {
      const { web, apps } = targetsOf(projectId);
      json(res, 200, {
        web, apps, desktop: Boolean(desktop), lanAddresses: shares.addresses().length,
        cloudflared: tunnels.available(),
        pages: [...pages.values()].filter(page => page.projectId === projectId && desktop?.pages.has(page.id)).map(page => ({ id: page.id, url: page.url, device: page.device })),
        shares: shares.list(projectId),
        tunnels: tunnels.list(projectId),
        budget: budget.view(''),
      });
      return true;
    }
    if (method !== 'POST') fail('Use POST for this preview action.', 405);
    const input = await body(req, 16 * 1024);

    if (path === '/api/preview/lan/start') {
      const { web } = targetsOf(projectId);
      if (!allowedAddress(input.url, web)) fail('Start the dev server in Run first. The phone can open the addresses your workspace’s commands print.', 403);
      json(res, 200, await shares.start({ projectId, url: input.url })); return true;
    }
    if (path === '/api/preview/lan/stop') {
      if (!shares.list(projectId).some(share => share.id === input.id)) fail('That share already closed.', 404);
      shares.stop(input.id); json(res, 200, { stopped: true }); return true;
    }
    if (path === '/api/preview/tunnel/start') {
      const { web } = targetsOf(projectId);
      if (!allowedAddress(input.url, web)) fail('Start the dev server in Run first. The phone can open the addresses your workspace’s commands print.', 403);
      json(res, 200, await tunnels.start({ projectId, url: input.url })); return true;
    }
    if (path === '/api/preview/tunnel/stop') {
      if (!tunnels.list(projectId).some(tunnel => tunnel.id === input.id)) fail('That tunnel already closed.', 404);
      tunnels.stop(input.id); json(res, 200, { stopped: true }); return true;
    }
    if (path === '/api/preview/simulator/pick') {
      const id = String(input.id || ''), shot = await simulators.shot(id);
      const image = desktop?.crop ? await desktop.crop(Buffer.from(shot.image, 'base64'), input) : { data: Buffer.from(shot.image, 'base64'), thumbnail: null };
      const name = String(input.name || 'the simulator').slice(0, 60);
      json(res, 200, attach(projectId, { name: `simulator-${Date.now()}.${image.png ? 'png' : 'jpg'}`, data: image.data, thumbnail: image.thumbnail, text: `In ${name}, the part of the screen in the attached picture: ${noteOf(input)}` }));
      return true;
    }

    if (!desktop) fail(NEEDS_DESKTOP, 409);
    if (path === '/api/preview/page/open') {
      const { web } = targetsOf(projectId);
      if (!allowedAddress(input.url, web)) fail('Start the dev server in Run first. The phone can open the addresses your workspace’s commands print.', 403);
      const device = DEVICES[input.device] ? input.device : 'phone';
      // A workspace keeps one page open; another computer-wide limit keeps hidden windows few.
      for (const page of [...pages.values()]) if (page.projectId === projectId) close(page.id);
      if (pages.size >= 3) close([...pages.values()].sort((a, b) => a.usedAt - b.usedAt)[0].id);
      const id = await desktop.pages.open({ url: shareTarget(input.url).href, device: DEVICES[device], allowed: next => allowedAddress(next, targetsOf(projectId).web) });
      const page = { id, projectId, url: input.url, device, usedAt: now() };
      pages.set(id, page);
      json(res, 200, await pageShot(page)); return true;
    }
    if (path === '/api/preview/page/input') {
      const page = pageOf(projectId, input.id);
      page.usedAt = now();
      if (input.action === 'navigate' && !allowedAddress(input.url, targetsOf(projectId).web)) fail('The phone can open the addresses your workspace’s commands print.', 403);
      await desktop.pages.input(page.id, input);
      json(res, 200, input.picture === false ? { done: true } : await pageShot(page, input.since)); return true;
    }
    if (path === '/api/preview/page/shot') { const page = pageOf(projectId, input.id); page.usedAt = now(); json(res, 200, await pageShot(page, input.since)); return true; }
    if (path === '/api/preview/page/pick') {
      const page = pageOf(projectId, input.id);
      const folders = project.folders.map(folder => ({ name: folder.displayName || folder.name, path: folder.path }));
      const picked = await desktop.pages.pick(page.id, { fx: input.fx, fy: input.fy, fw: input.fw, fh: input.fh, folders });
      json(res, 200, attach(projectId, { name: picked.name, data: picked.data, thumbnail: picked.thumbnail, text: `${picked.text}${noteOf(input)}`, element: picked.element })); return true;
    }
    if (path === '/api/preview/page/close') { const page = pages.get(String(input.id || '')); if (page?.projectId === projectId) close(page.id); json(res, 200, { closed: true }); return true; }

    if (path === '/api/preview/video/start') {
      if (!desktop.video) fail(NEEDS_DESKTOP, 409);
      let source;
      if (input.kind === 'page') source = { kind: 'page', id: pageOf(projectId, input.id).id };
      else if (input.kind === 'simulator') { const device = (await simulators.list()).devices.find(item => item.id === input.id); if (!device) fail('That simulator isn’t running anymore.', 404); source = { kind: 'simulator', name: device.name, platform: device.platform }; }
      else fail('Choose a page or a simulator to watch.');
      const stream = await desktop.video.start(source);
      streams.set(stream.id, { id: stream.id, projectId, source });
      json(res, 200, stream); return true;
    }
    if (path === '/api/preview/video/answer') {
      const stream = streams.get(String(input.id || ''));
      if (!stream || stream.projectId !== projectId) fail('That video ended. Start it again.', 404);
      if (typeof input.answer !== 'string' || input.answer.length > 64 * 1024) fail('The phone’s answer isn’t valid.');
      json(res, 200, await desktop.video.answer(stream.id, input.answer)); return true;
    }
    if (path === '/api/preview/video/stop') {
      const stream = streams.get(String(input.id || ''));
      if (stream?.projectId === projectId) { streams.delete(stream.id); await desktop.video.stop(stream.id); }
      json(res, 200, { stopped: true }); return true;
    }
    fail('Not found.', 404);
  }
  const noteOf = input => (typeof input.note === 'string' ? input.note.trim().slice(0, 4000) : '');
  // Point and tell: the cropped picture becomes an attachment of the workspace, and the phone gets its ID, a small
  // thumbnail to show in the message box, and the sentence that says what was picked.
  function attach(projectId, { name, data, thumbnail, text, element = null }) {
    const attachment = registry.broker(projectId).attachments.put({ name, data: Buffer.isBuffer(data) ? data.toString('base64') : data });
    return { attachment: { id: attachment.id, name: attachment.name || name }, thumbnail: thumbnail ? `data:image/jpeg;base64,${Buffer.isBuffer(thumbnail) ? thumbnail.toString('base64') : thumbnail}` : null, text, element };
  }
  function close(id) {
    pages.delete(id); budget.forget(id); lastSent.delete(id);
    for (const stream of [...streams.values()]) if (stream.source.kind === 'page' && stream.source.id === id) { streams.delete(stream.id); desktop?.video?.stop(stream.id).catch?.(() => {}); }
    desktop?.pages.close(id);
  }
  // Pages nobody has looked at for ten minutes close.
  const sweep = setInterval(() => { for (const page of [...pages.values()]) if (now() - page.usedAt > 10 * 60_000) close(page.id); }, 60_000);
  sweep.unref?.();
  return {
    route, simulators,
    setDesktop(control) { desktop = control; },
    close() { clearInterval(sweep); shares.close(); tunnels.close(); for (const id of [...pages.keys()]) close(id); for (const id of [...streams.keys()]) desktop?.video?.stop(id).catch?.(() => {}); streams.clear(); },
  };
}
