import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { PREVIEW_PARTITION, captureRect, cleanElement, isPreviewURL, pickText, sourceLocation, sourceScript } from './preview.mjs';
import { imageSize } from '../src/simulators.mjs';

// Preview on the phone, the desktop app's part (src/phone-preview.mjs has the rest).
//
// Pages: a workspace's page opened in a hidden window at the phone's chosen size, phone, tablet or laptop, with the
// phone's touch and screen. It's driven through Chromium's DevTools protocol on that window only: pictures, taps, swipes,
// typing and keys. It shares the preview window's storage, so a sign-in in either is kept in both, and follows its rules:
// local addresses only, no new windows, no downloads and no permissions. Point and tell reads the element under the
// phone's finger in an isolated world, which the page's own scripts can't see, as the preview window's picker does.
//
// Video: a hidden window streams a page, or a simulator's window, to the phone over WebRTC. The page or window is
// captured with Chromium's own tab and window capture; the phone and the computer agree on the connection through the
// relay, and the video then goes straight between them, encrypted by WebRTC. A public STUN server tells each side its
// public address; no video passes through it.
const WORLD = 2207;
export const ICE_SERVERS = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }];
const AGENTS = {
  phone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  tablet: 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
};
const KEYS = {
  enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' }, backspace: { key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 },
  tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 }, escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
};
const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const within = (promise, ms, fallback) => Promise.race([promise, wait(ms).then(() => fallback)]);
const fraction = value => Math.min(1, Math.max(0, Number(value) || 0));

// What's under the phone's finger, read in the isolated world: the same description the preview window's picker gives.
// fw and fh, when given, are a box the person drew, as fractions; the element is the one at its middle.
export function pickScript({ fx, fy, fw = 0, fh = 0, nonce }) {
  return `(() => {
    const W = innerWidth, H = innerHeight, box = ${fw > 0 && fh > 0 ? `{ x: ${fx} * W, y: ${fy} * H, width: ${fw} * W, height: ${fh} * H }` : 'null'};
    const x = box ? box.x + box.width / 2 : ${fx} * W, y = box ? box.y + box.height / 2 : ${fy} * H;
    const element = document.elementFromPoint(Math.round(x), Math.round(y));
    if (!element) return null;
    const clip = (value, max) => { const text = String(value || '').replace(/\\s+/g, ' ').trim(); return text.length > max ? text.slice(0, max - 1) + '…' : text; };
    const escape = value => (globalThis.CSS && CSS.escape) ? CSS.escape(value) : String(value).replace(/[^\\w-]/g, c => '\\\\' + c);
    const unique = selector => { try { return document.querySelectorAll(selector).length === 1; } catch { return false; } };
    function selectorFor(element) {
      if (element.id && unique('#' + escape(element.id))) return '#' + escape(element.id);
      const name = element.tagName.toLowerCase();
      for (const attribute of ['data-testid', 'data-test', 'data-cy', 'aria-label', 'name']) {
        const value = element.getAttribute(attribute);
        if (value && value.length <= 80) { const selector = name + '[' + attribute + '="' + value.replace(/"/g, '\\\\"') + '"]'; if (unique(selector)) return selector; }
      }
      const parts = [];
      for (let node = element, depth = 0; node && node.nodeType === 1 && node !== document.documentElement && depth < 5; node = node.parentElement, depth++) {
        let part = node.tagName.toLowerCase();
        if (node.id && unique('#' + escape(node.id))) { parts.unshift('#' + escape(node.id)); break; }
        const classes = [...node.classList].filter(c => /^[A-Za-z][\\w-]{0,40}$/.test(c)).slice(0, 2);
        if (classes.length) part += '.' + classes.map(escape).join('.');
        const siblings = node.parentElement ? [...node.parentElement.children].filter(child => child.tagName === node.tagName) : [];
        if (siblings.length > 1) part += ':nth-of-type(' + (siblings.indexOf(node) + 1) + ')';
        parts.unshift(part);
        if (unique(parts.join(' > '))) break;
      }
      return parts.join(' > ');
    }
    function attributeSource(element) {
      const marked = element.closest('[data-insp-path],[data-v-inspector],[data-inspector-relative-path],[data-source-file]');
      if (!marked) return null;
      const relative = marked.getAttribute('data-inspector-relative-path');
      if (relative) return { file: relative, line: Number(marked.getAttribute('data-inspector-line')) || undefined };
      const file = marked.getAttribute('data-source-file');
      if (file) return { file, line: Number(marked.getAttribute('data-source-line')) || undefined };
      const match = /^(.+?):(\\d+)(?::\\d+)?(?::[\\w-]+)?$/.exec(marked.getAttribute('data-insp-path') || marked.getAttribute('data-v-inspector') || '');
      return match ? { file: match[1], line: Number(match[2]) } : null;
    }
    const CONTAINER = 'section, article, aside, header, footer, nav, main, form, div, ul, ol, table, dialog, fieldset';
    const heading = element.matches('input, textarea, select') ? null : element.matches(CONTAINER) ? element.querySelector('h1, h2, h3, h4, h5, h6, legend, caption') : null;
    const text = element.matches('input, textarea, select') ? '' : clip((heading || element).innerText || (heading || element).textContent, 120);
    const label = element.getAttribute('aria-label') || element.getAttribute('alt') || element.getAttribute('title') || element.getAttribute('placeholder') || element.getAttribute('name') || '';
    element.setAttribute('data-codeshi-pick', ${JSON.stringify(nonce)});
    const r = box || element.getBoundingClientRect();
    return { element: { tag: element.tagName.toLowerCase(), text, label: clip(label, 120), selector: clip(selectorFor(element), 300), attributeSource: attributeSource(element) },
      rect: { x: r.x, y: r.y, width: r.width, height: r.height }, viewport: { width: W, height: H } };
  })()`;
}

export function createPhonePages({ BrowserWindow, session, ipcMain, desktopCapturer, nativeImage, systemPreferences, root, platform = process.platform }) {
  const pages = new Map();
  const previewSession = session.fromPartition(PREVIEW_PARTITION);
  previewSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  previewSession.setPermissionCheckHandler(() => false);
  previewSession.on('will-download', event => event.preventDefault());
  const get = id => { const page = pages.get(id); if (!page || page.win.isDestroyed()) fail('That page was closed. Open it again.', 404); return page; };
  const send = (page, method, params = {}) => page.contents.debugger.sendCommand(method, params);

  async function open({ url, device, allowed = () => true }) {
    const id = randomUUID();
    const win = new BrowserWindow({ show: false, width: device.width, height: device.height, useContentSize: true, paintWhenInitiallyHidden: true,
      webPreferences: { partition: PREVIEW_PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false, backgroundThrottling: false } });
    const contents = win.webContents, page = { id, win, contents, device, kind: device.mobile ? (device.width >= 700 ? 'tablet' : 'phone') : 'laptop' };
    pages.set(id, page);
    // Local addresses stay in this page; the phone opens nothing else, and no window opens.
    contents.setWindowOpenHandler(({ url: next }) => { if (isPreviewURL(next) && allowed(next)) contents.loadURL(next).catch(() => {}); return { action: 'deny' }; });
    const guard = (event, next) => { if (!isPreviewURL(next)) event.preventDefault(); };
    contents.on('will-navigate', guard); contents.on('will-redirect', guard);
    contents.on('render-process-gone', () => { page.gone = true; });
    win.on('closed', () => pages.delete(id));
    // Electron crashes if the debugger attaches before the window has loaded anything, so a blank page comes first;
    // the phone's size and touch are then set before the real page loads, so it lays out at that size from the start.
    await contents.loadURL('about:blank');
    contents.debugger.attach('1.3');
    await send(page, 'Emulation.setDeviceMetricsOverride', { width: device.width, height: device.height, deviceScaleFactor: device.scale, mobile: device.mobile });
    if (device.mobile) {
      await send(page, 'Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
      await send(page, 'Emulation.setUserAgentOverride', { userAgent: AGENTS[page.kind] || AGENTS.phone, platform: 'iPhone' });
    }
    await within(contents.loadURL(url).catch(() => {}), 20_000);
    await settle(page);
    return id;
  }
  // After an action: a moment for the page to answer, and the end of any load it started.
  async function settle(page, ms = 280) {
    await wait(ms);
    if (page.contents.isLoading()) await within(new Promise(resolve => page.contents.once('did-stop-loading', resolve)), 5000);
    await wait(120);
  }
  // The visible part of the page as a JPEG of at most maxBytes, lowering quality, then size, until it fits.
  async function shot(id, { maxBytes = 320 * 1024 } = {}) {
    const page = get(id);
    if (page.gone) { page.gone = false; page.contents.reload(); await settle(page, 600); }
    const { width, height, scale } = page.device;
    let data = null;
    for (const [quality, size] of [[62, 1], [48, 1], [38, 1], [40, 0.75], [35, 0.55]]) {
      const result = await within(send(page, 'Page.captureScreenshot', { format: 'jpeg', quality, optimizeForSpeed: true, captureBeyondViewport: false, ...(size < 1 ? { clip: { x: 0, y: 0, width, height, scale: size } } : {}) }), 8000, null);
      if (!result) fail('The page didn’t draw in time. Try again.', 503);
      data = Buffer.from(result.data, 'base64');
      if (data.length <= maxBytes) break;
    }
    const dimensions = imageSize(data) || { width: width * scale, height: height * scale };
    return { data, ...dimensions, viewport: { width, height }, url: page.contents.getURL(), title: page.contents.getTitle().slice(0, 120), canGoBack: page.contents.navigationHistory.canGoBack() };
  }
  // fx, fy (and tx, ty for a swipe) are fractions of the picture, so the phone never needs the page's size.
  async function input(id, action = {}) {
    const page = get(id), { width, height, mobile } = page.device, x = fraction(action.fx) * width, y = fraction(action.fy) * height;
    const kind = String(action.action || '');
    if (kind === 'tap') {
      if (mobile) {
        await send(page, 'Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
        await send(page, 'Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      } else {
        await send(page, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
        await send(page, 'Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
        await send(page, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
      }
    } else if (kind === 'swipe') {
      const tx = fraction(action.tx) * width, ty = fraction(action.ty) * height;
      await within(send(page, 'Input.synthesizeScrollGesture', { x, y, xDistance: tx - x, yDistance: ty - y, speed: 3000, gestureSourceType: mobile ? 'touch' : 'mouse' }).catch(() => {}), 4000);
    } else if (kind === 'scroll') {
      const by = Math.max(-3, Math.min(3, Number(action.pages) || 0)) * height * 0.8;
      await within(send(page, 'Input.synthesizeScrollGesture', { x: width / 2, y: height / 2, yDistance: -by, speed: 4000, gestureSourceType: mobile ? 'touch' : 'mouse' }).catch(() => {}), 4000);
    } else if (kind === 'type') {
      const text = String(action.text ?? '');
      if (!text || text.length > 2000) fail('Type up to 2,000 characters at a time.');
      await send(page, 'Input.insertText', { text });
    } else if (kind === 'key') {
      const key = KEYS[action.key];
      if (!key) fail('Choose Enter, Delete, Tab or Escape.');
      await send(page, 'Input.dispatchKeyEvent', { type: key.text ? 'keyDown' : 'rawKeyDown', ...key });
      await send(page, 'Input.dispatchKeyEvent', { type: 'keyUp', ...key, text: undefined });
    } else if (kind === 'back') { if (page.contents.navigationHistory.canGoBack()) page.contents.navigationHistory.goBack(); }
    else if (kind === 'forward') { if (page.contents.navigationHistory.canGoForward()) page.contents.navigationHistory.goForward(); }
    else if (kind === 'reload') page.contents.reload();
    else if (kind === 'navigate') { if (!isPreviewURL(action.url)) fail('Enter a local address, such as http://localhost:5173.'); page.contents.loadURL(String(action.url)).catch(() => {}); }
    else fail('That isn’t something Codeshi can do on the page.');
    await settle(page, kind === 'type' ? 120 : 300);
  }
  // Point and tell: what's under the finger, or in the drawn box; where its code is, as far as the page's framework
  // says; and a picture of it.
  async function pick(id, { fx, fy, fw, fh, folders = [] }) {
    const page = get(id), nonce = randomUUID().replace(/-/g, '').slice(0, 24);
    const picked = await page.contents.executeJavaScriptInIsolatedWorld(WORLD, [{ code: pickScript({ fx: fraction(fx), fy: fraction(fy), fw: fraction(fw), fh: fraction(fh), nonce }) }]);
    if (!picked) fail('Nothing is there. Tap on part of the page.', 404);
    let hint = null;
    try { hint = await within(page.contents.executeJavaScript(sourceScript(nonce)), 2000, null); } catch { hint = null; }
    const element = cleanElement(picked.element), url = page.contents.getURL();
    const source = sourceLocation(hint, { folders }) || sourceLocation(element.attributeSource, { folders });
    const rect = captureRect(picked.rect, picked.viewport) || { x: 0, y: 0, width: page.device.width, height: page.device.height };
    const result = await within(send(page, 'Page.captureScreenshot', { format: 'png', clip: { ...rect, scale: 1 }, captureBeyondViewport: false }), 8000, null);
    if (!result) fail('The page didn’t draw in time. Try again.', 503);
    let data = Buffer.from(result.data, 'base64'), thumbnail = null;
    if (nativeImage) {
      let image = nativeImage.createFromBuffer(data);
      if (image.getSize().width > 1600) { image = image.resize({ width: 1600 }); data = image.toPNG(); }
      thumbnail = image.resize({ width: Math.min(240, image.getSize().width) }).toJPEG(70);
    }
    return { name: `preview-${element.tag}.png`, data, thumbnail, element, text: pickText({ element, url, source }).replace(/^In the preview of/, `In the ${page.kind}-size preview of`) };
  }
  function close(id) {
    const page = pages.get(id);
    if (!page) return;
    pages.delete(id);
    video.stopFor(id);
    try { page.contents.debugger.detach(); } catch { /* Already detached. */ }
    if (!page.win.isDestroyed()) page.win.destroy();
  }

  // Images for simulators: smaller JPEGs, and the part of a picture someone marked.
  async function resize(buffer, { height = 1400, quality = 62 } = {}) {
    let image = nativeImage.createFromBuffer(buffer);
    if (image.isEmpty()) throw Error('Not an image.');
    if (image.getSize().height > height) image = image.resize({ height, quality: 'good' });
    return { data: image.toJPEG(quality), ...image.getSize() };
  }
  async function crop(buffer, { fx, fy, fw, fh }) {
    const image = nativeImage.createFromBuffer(buffer), { width, height } = image.getSize();
    const w = fw > 0 ? fraction(fw) * width : width * 0.4, h = fh > 0 ? fraction(fh) * height : height * 0.25;
    const x = Math.max(0, Math.min(width - w, fw > 0 ? fraction(fx) * width : fraction(fx) * width - w / 2));
    const y = Math.max(0, Math.min(height - h, fh > 0 ? fraction(fy) * height : fraction(fy) * height - h / 2));
    const part = image.crop({ x: Math.round(x), y: Math.round(y), width: Math.max(1, Math.round(w)), height: Math.max(1, Math.round(h)) });
    return { data: part.toPNG(), png: true, thumbnail: part.resize({ width: Math.min(240, part.getSize().width) }).toJPEG(70) };
  }

  const video = createVideo({ BrowserWindow, session, ipcMain, desktopCapturer, systemPreferences, root, platform, pageContents: id => pages.get(id)?.contents || null });
  return {
    pages: { open, shot, input, pick, close, has: id => pages.has(id) && !pages.get(id).win.isDestroyed() },
    video, resize, crop,
    dispose() { for (const id of [...pages.keys()]) close(id); video.dispose(); },
  };
}

// The video streamer: one hidden window holding a WebRTC connection for each stream. Main asks it to start, answer and
// stop; it answers with the result.
function createVideo({ BrowserWindow, session, ipcMain, desktopCapturer, systemPreferences, root, platform, pageContents }) {
  let win = null, ready = null, nextSource = null, counter = 0;
  const waiting = new Map(), streams = new Map();
  const videoSession = session.fromPartition('codeshi-phone-video');
  videoSession.setDisplayMediaRequestHandler((_request, callback) => { const source = nextSource; nextSource = null; callback(source ? { video: source } : {}); });
  videoSession.setPermissionRequestHandler((_contents, permission, callback) => callback(permission === 'display-capture' || permission === 'media'));
  const fromStreamer = event => win && !win.isDestroyed() && event.sender === win.webContents;
  ipcMain.on('phone-video:reply', (event, reply) => {
    if (!fromStreamer(event)) return;
    const pending = waiting.get(reply?.request);
    if (pending) { waiting.delete(reply.request); if (reply.ok) pending.resolve(reply.value); else pending.reject(Object.assign(Error(String(reply.error || 'The video didn’t start.')), { status: 409 })); }
  });
  ipcMain.on('phone-video:state', (event, state) => {
    if (!fromStreamer(event)) return;
    const stream = streams.get(state?.id);
    if (stream && ['failed', 'closed'].includes(state.state)) stop(state.id).catch(() => {});
  });
  function streamer() {
    if (win && !win.isDestroyed()) return ready;
    win = new BrowserWindow({ show: false, width: 200, height: 200, webPreferences: { session: videoSession, preload: path.join(root, 'desktop', 'phone-video-preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', event => event.preventDefault());
    win.on('closed', () => { win = null; for (const pending of waiting.values()) pending.reject(Error('The video stopped.')); waiting.clear(); streams.clear(); });
    ready = win.loadFile(path.join(root, 'desktop', 'phone-video.html'));
    return ready;
  }
  async function ask(type, value, timeout = 15_000) {
    await streamer();
    const request = ++counter;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { waiting.delete(request); reject(Object.assign(Error('The video took too long to start. Try again.'), { status: 504 })); }, timeout);
      waiting.set(request, { resolve: result => { clearTimeout(timer); resolve(result); }, reject: error => { clearTimeout(timer); reject(error); } });
      win.webContents.send('phone-video:command', { request, type, ...value });
    });
  }
  // A simulator is found by its window's title, which names its device.
  async function windowOf(source) {
    if (platform === 'darwin' && systemPreferences?.getMediaAccessStatus?.('screen') === 'denied') fail('To stream a simulator, allow Codeshi under System Settings › Privacy & Security › Screen & System Audio Recording, then try again.', 409);
    const windows = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 0, height: 0 }, fetchWindowIcons: false });
    const name = String(source.name || '').toLowerCase();
    const found = windows.find(item => item.name.toLowerCase().includes(name)) || (source.platform === 'android' ? windows.find(item => /android emulator/i.test(item.name)) : null);
    if (!found) fail('Codeshi can’t find that simulator’s window. Show it on the computer (it can be behind other windows), then try again.', 409);
    return found;
  }
  async function start(source) {
    if (streams.size >= 2) await stop([...streams.keys()][0]);
    let capture;
    if (source.kind === 'page') { const contents = pageContents(source.id); if (!contents) fail('That page was closed. Open it again.', 404); capture = contents.mainFrame; }
    else capture = await windowOf(source);
    const id = randomUUID();
    nextSource = capture;
    try {
      const offer = await ask('start', { id, iceServers: ICE_SERVERS });
      streams.set(id, { id, source, timer: setTimeout(() => stop(id).catch(() => {}), 30 * 60_000) });
      return { id, offer, iceServers: ICE_SERVERS, minutes: 30 };
    } finally { nextSource = null; }
  }
  async function answer(id, sdp) {
    if (!streams.has(id)) fail('That video ended. Start it again.', 404);
    return ask('answer', { id, answer: sdp });
  }
  async function stop(id) {
    const stream = streams.get(id);
    if (!stream) return { stopped: true };
    streams.delete(id); clearTimeout(stream.timer);
    if (win && !win.isDestroyed()) await ask('stop', { id }, 5000).catch(() => {});
    if (!streams.size && win && !win.isDestroyed()) win.destroy();
    return { stopped: true };
  }
  function stopFor(pageId) { for (const stream of [...streams.values()]) if (stream.source.kind === 'page' && stream.source.id === pageId) stop(stream.id).catch(() => {}); }
  function dispose() { for (const stream of streams.values()) clearTimeout(stream.timer); streams.clear(); if (win && !win.isDestroyed()) win.destroy(); }
  return { start, answer, stop, stopFor, dispose };
}
