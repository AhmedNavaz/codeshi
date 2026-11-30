import path from 'node:path';
import { overlayBounds, pillBounds, pillHome, dropPill, pillLine, progressTrack } from './status.mjs';
import { english } from '../src/i18n.mjs';

// Alerts near the top of the screen (#13), when turned on, on a Mac. A small panel under the menu bar of the display
// the pointer is on, which never takes keyboard focus, is not shown over full-screen apps and follows the app's
// appearance. Clicking it opens the workspace, or an approval's own request card; it never answers anything. An
// approval stays until it is answered or dismissed, anything else goes after a few seconds.
//
// The status pill (#75, #156), when turned on, is a window of its own, on a Mac and on Windows. While Codeshi isn't in
// front it says what needs you, or else what agents are doing, with the menu bar status's words. It is quiet: it
// changes only when the words do, has no animation or sound and makes no screen-reader announcement. It sits in its
// own place (pillHome), or wherever it was last dropped on that display, and doesn't move while it shows unless dragged.
// On a Mac it stays off full-screen apps unless chosen; Windows can't tell them apart, so it is over them there (see
// pillPlacement). Clicking it opens what it names, like the alert. Its × hides it until Codeshi has been in front
// again, or until something new needs you.
//
// The pill and an alert share the place under the menu bar: an alert takes the pill's place there and the pill comes
// back when it goes. A pill set to stay over full-screen apps doesn't give way, as there it is all that shows: the
// alert goes just under it instead. A pill dragged elsewhere is in nobody's way.
//
// macOS brings Codeshi forward on any press in a panel: Electron's panel only reports the non-activating style, and
// the window server never hears of it. Coming forward takes an alert away before the click completes, so its page
// reports the press itself, a press is still honoured just after the alert went, and × gives the front back to the app
// the person was in (`yieldFront`). The pill is kept while it is pressed, so it can be dragged: the focus a press
// causes is let settle before the pill goes, it acts when the press ends, and a drag gives the front back too.
export const OVERLAY_SECONDS = 8;
// How long after a press the focus it caused still counts as the press's own, not as the person coming back; how long
// a focus is let settle before the pill goes, in case it came from a press on the pill; and the longest a press holds
// the pill, should its page never say it ended.
const PRESS_GRACE_MS = 1500, SETTLE_MS = 250, HOLD_MS = 15000;
const NOTHING = Object.freeze({ target: null, line: null, away: false, at: -Infinity });
export const ALERT_SIZE = Object.freeze({ width: 420, height: 88 }), PILL_SIZE = Object.freeze({ width: 400, height: 46 });
const same = (a, b) => Boolean(a && b) && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

export function createOverlay({ BrowserWindow, screen, ipcMain, root, open, mac = process.platform === 'darwin', alerts = mac, platform = mac ? 'darwin' : process.platform,
  isFocused = () => false, yieldFront = () => {}, now = Date.now, places: saved = {}, savePlaces = () => {}, timer: later = (callback, ms) => setTimeout(callback, ms).unref?.(), cancel = clearTimeout }) {
  // Each window and what it holds: `delivery` stands for the latest content sent, so content replaced while the page
  // loads is never shown.
  const surfaces = { alert: { win: null, delivery: null, visible: false }, pill: { win: null, delivery: null, visible: false } };
  let current = null, alertTimer = null, alertAway = false, alertDisplay = null, disposed = false;
  let pill = null, pillAt = null, places = { ...saved }, sampling = null, sampleTimer = null;
  let progress = { enabled: false, fullScreen: false, snapshot: null, text: english }, track = progressTrack();
  // `quiet`: the pill's × was pressed, and Codeshi hasn't been in front since; `quietKeys` is what needed the person
  // then. `skip`: approvals whose alert was dismissed. `held`: the pill is being pressed or dragged. `gone`: what each
  // window held when it was last taken away.
  let quiet = false, quietKeys = null, skip = new Set(), held = null, pressedAt = -Infinity, focusSince = null, settle = null;
  const gone = { alert: NOTHING, pill: NOTHING };
  const pointerDisplay = () => screen.getDisplayNearestPoint(screen.getCursorScreenPoint());

  function surface(kind) {
    const own = surfaces[kind];
    if (own.win && !own.win.isDestroyed()) return own.win;
    const win = new BrowserWindow({ ...(kind === 'pill' ? PILL_SIZE : ALERT_SIZE), show: false, frame: false, transparent: true, resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false, focusable: false, skipTaskbar: true, hasShadow: false, alwaysOnTop: true, acceptFirstMouse: true, ...(mac ? { type: 'panel' } : {}),
      webPreferences: { preload: path.join(root, 'desktop', 'overlay-preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false } });
    // On Windows the pill stays above the taskbar too.
    win.setAlwaysOnTop(true, kind === 'pill' && !mac ? 'screen-saver' : 'status');
    if (kind === 'pill') spaces(win); else win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: false });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', event => event.preventDefault());
    win.loadFile(path.join(root, 'desktop', 'overlay.html'));
    own.win = win;
    return win;
  }
  // On a Mac the pill is on every desktop, and on full-screen apps' when chosen. Without skipping the process type
  // change, Electron would hide Codeshi's Dock icon to put it there.
  function spaces(win) { if (mac) win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: progress.fullScreen, skipTransformProcessType: true }); }
  // Sends content to a window, and places it first when `bounds` is given.
  function deliver(kind, content, bounds) {
    const own = surfaces[kind], win = surface(kind), sent = own.delivery = { content };
    if (bounds) win.setBounds(bounds);
    const send = () => { if (win.isDestroyed() || own.delivery !== sent) return; win.webContents.send('overlay:alert', content); if (!own.visible) { own.visible = true; win.showInactive(); } };
    if (win.webContents.isLoading()) win.webContents.once('did-finish-load', send); else send();
  }
  function conceal(kind) { const own = surfaces[kind]; own.delivery = null; own.visible = false; if (own.win && !own.win.isDestroyed()) own.win.hide(); }
  const content = line => ({ kind: line.kind, title: line.title, body: line.detail, pill: true });
  // The pill sits in its own place under the menu bar of the alert's display, where the alert goes.
  const inAlertsWay = () => Boolean(current && pillAt && alertDisplay && same(pillAt, pillHome(alertDisplay, PILL_SIZE, platform)));
  const below = display => { const place = overlayBounds(display, ALERT_SIZE); return { ...place, y: place.y + PILL_SIZE.height - 4 }; };

  function leave(kind) {
    if (kind === 'alert' && current) gone.alert = { target: current, line: null, away: alertAway, at: now() };
    if (kind === 'pill' && pill) gone.pill = { target: pill.target, line: pill, away: pill.sample ? sampling?.away ?? false : true, at: now() };
  }
  function dropPillNow() { leave('pill'); pill = null; conceal('pill'); }
  // What a press is about: what shows in that window, or what its activation has just taken away.
  function pressed(kind) {
    const shown = kind === 'alert' ? current && { target: current, away: alertAway } : pill && { target: pill.target, line: pill, away: pill.sample ? sampling?.away ?? false : true };
    const item = shown || (now() - gone[kind].at < PRESS_GRACE_MS ? gone[kind] : null);
    gone[kind] = NOTHING;
    return item;
  }
  // The press brought Codeshi forward, at once or a moment later. It goes back behind the app the person was in.
  // Over a full-screen app Codeshi can come forward without a window in front, so `yieldFront` checks for itself.
  function giveBack(away) {
    if (!away) return;
    if (isFocused()) yieldFront(); else later(() => { if (!disposed && now() - pressedAt < PRESS_GRACE_MS) yieldFront(); }, 150);
  }

  const kindOf = event => ['alert', 'pill'].find(kind => { const win = surfaces[kind].win; return win && !win.isDestroyed() && event.sender === win.webContents; });
  const onOpen = event => {
    const kind = kindOf(event); if (!kind) return;
    const item = pressed(kind); held = null; if (!item) return;
    if (kind === 'alert') { if (current) hide(); }
    else { endSample(); if (pill) { pill = null; conceal('pill'); } }
    gone[kind] = NOTHING; open(item.target);
  };
  const onDismiss = event => {
    const kind = kindOf(event); if (!kind) return;
    const item = pressed(kind); held = null; if (!item) return;
    pressedAt = now();
    if (kind === 'alert') { if (item.target?.approvalId) skip.add(item.target.approvalId); if (current) hide(); }
    else {
      // A sample from Settings goes; a real pill stays hidden for this time away.
      if (!item.line?.sample) { quiet = true; quietKeys = new Set(item.line?.keys || []); }
      endSample(); if (pill) { pill = null; conceal('pill'); }
    }
    gone[kind] = NOTHING;
    giveBack(item.away);
  };
  // A press on the pill holds it as it is, so a drag can follow; it acts when the press ends. One whose pill was just
  // taken away by the focus it caused brings it back.
  const onPress = event => {
    if (kindOf(event) !== 'pill') return;
    const item = pressed('pill'); if (!item) return;
    if (!pill && item.line) { pill = item.line; deliver('pill', content(pill), pillAt); }
    if (!pill) return;
    pressedAt = now(); held = { from: pillAt, away: item.away, at: now() };
    if (sampling) { cancel(sampleTimer); sampleTimer = null; }
  };
  const offset = (dx, dy) => Number.isFinite(dx) && Number.isFinite(dy) && Math.abs(dx) <= 100000 && Math.abs(dy) <= 100000;
  const onMove = (event, dx, dy) => {
    if (kindOf(event) !== 'pill' || !held?.from || !offset(dx, dy)) return;
    held.at = now(); held.moved = true;
    surfaces.pill.win.setPosition(Math.round(held.from.x + dx), Math.round(held.from.y + dy));
  };
  // A drag ends: the pill is kept on the display it was dropped on, back in its own place when dropped near it.
  const onPlace = (event, dx, dy) => {
    if (kindOf(event) !== 'pill' || !held?.from) return;
    const { from, away } = held; held = null; pressedAt = now();
    const win = surfaces.pill.win, moved = offset(dx, dy) ? { ...from, x: Math.round(from.x + dx), y: Math.round(from.y + dy) } : win.getBounds();
    const dropped = dropPill(screen.getDisplayMatching(moved), moved, places, PILL_SIZE, platform);
    win.setBounds(dropped.bounds); pillAt = dropped.bounds; places = dropped.places;
    try { savePlaces(places); } catch { /* It stays where it is for now. */ }
    // An alert that showed moves out of the pill's way, or back up once the pill has gone elsewhere.
    if (current && alertDisplay) surfaces.alert.win?.setBounds(inAlertsWay() ? below(alertDisplay) : overlayBounds(alertDisplay, ALERT_SIZE));
    if (sampling) sampleTimer = later(endSampleAndRefresh, OVERLAY_SECONDS * 1000);
    giveBack(away);
    refresh();
  };
  // A press that ended without a click or a drag, such as one the system took over.
  const onRelease = event => {
    if (kindOf(event) !== 'pill' || !held) return;
    const { away } = held; held = null; pressedAt = now();
    if (sampling) sampleTimer = later(endSampleAndRefresh, OVERLAY_SECONDS * 1000);
    giveBack(away);
    refresh();
  };
  const handlers = { 'overlay:open': onOpen, 'overlay:dismiss': onDismiss, 'overlay:press': onPress, 'overlay:move': onMove, 'overlay:place': onPlace, 'overlay:release': onRelease };
  for (const [name, handler] of Object.entries(handlers)) ipcMain.on(name, handler);

  function show(alert) {
    if (disposed) return;
    // Show the pill in Settings › Alerts sends the pill's own words.
    if (alert.kind === 'progress') { sample(alert); return; }
    if (!alerts) return;
    current = { kind: alert.kind, title: String(alert.title || ''), body: String(alert.body || '').slice(0, 240), projectName: alert.projectName ? String(alert.projectName) : '', projectId: alert.projectId || null, approvalId: alert.approvalId || null, taskId: alert.taskId || null };
    alertAway = !isFocused(); alertDisplay = pointerDisplay();
    surfaces.alert.visible = false;
    let bounds = overlayBounds(alertDisplay, ALERT_SIZE);
    if (pill && inAlertsWay()) { if (progress.fullScreen) bounds = below(alertDisplay); else if (!held) dropPillNow(); }
    deliver('alert', current, bounds);
    cancel(alertTimer); alertTimer = null;
    if (current.kind !== 'approval') alertTimer = later(hide, OVERLAY_SECONDS * 1000);
  }
  // Takes the alert away. The pill comes back in its place when it has something to say.
  function hide() { leave('alert'); cancel(alertTimer); alertTimer = null; current = null; alertDisplay = null; conceal('alert'); refresh(); }
  // An approval answered in the window, or a run that ended, takes its alert away.
  function reconcile(snapshot) {
    if (current?.kind === 'approval' && !snapshot?.rows.some(row => row.approvalId === current.approvalId)) hide();
  }

  // The pill as it reads while an agent works, from Settings › Alerts, where it is and for a few seconds. It can be
  // dragged into place from there.
  function sample(alert) {
    cancel(sampleTimer);
    const line = { kind: 'progress', title: String(alert.title || ''), detail: String(alert.body || ''), target: null, keys: [], sample: true };
    if (!pill) pillAt = pillBounds(pointerDisplay(), places, PILL_SIZE, platform);
    sampling = { away: !isFocused() };
    const placed = !pill; pill = line;
    deliver('pill', content(line), placed ? pillAt : null);
    sampleTimer = later(endSampleAndRefresh, OVERLAY_SECONDS * 1000);
  }
  function endSample() { if (!sampling) return; sampling = null; cancel(sampleTimer); sampleTimer = null; if (pill?.sample) { pill = null; conceal('pill'); } }
  function endSampleAndRefresh() { if (disposed || held) return; endSample(); refresh(); }

  // Every change in what is running, from the status the menu bar shows. `enabled` and `fullScreen` come from
  // pillPlacement.
  function update(snapshot, { enabled = false, fullScreen = false, text = english } = {}) {
    const spacesChanged = Boolean(fullScreen) !== progress.fullScreen;
    progress = { enabled: Boolean(enabled), fullScreen: Boolean(fullScreen), snapshot, text };
    track = progressTrack(track, snapshot);
    // A dismissed approval is forgotten once it has been answered.
    const asking = new Set((snapshot?.rows || []).map(row => row.approvalId).filter(Boolean));
    skip = new Set([...skip].filter(id => asking.has(id)));
    if (spacesChanged && surfaces.pill.win && !surfaces.pill.win.isDestroyed()) spaces(surfaces.pill.win);
    refresh();
  }
  function wait(ms) { if (settle) return; settle = later(() => { settle = null; refresh(); }, Math.max(ms, 10)); }
  // Shows, changes or takes away the pill, and says whether it shows. Nothing is sent when its words are the same.
  function refresh() {
    if (disposed) return false;
    const focused = isFocused(), at = now();
    if (held && at - held.at > HOLD_MS) held = null;
    if (!focused) focusSince = null; else if (focusSince === null) focusSince = at;
    const pressing = Boolean(held) || at - pressedAt < PRESS_GRACE_MS;
    // Back in Codeshi, the × has done its work; the focus its own press caused doesn't count.
    if (focused && !pressing) { quiet = false; quietKeys = null; }
    // Codeshi in front after a press: once the press is over, it's the person coming back.
    if (focused && pressing && !held) wait(PRESS_GRACE_MS - (at - pressedAt));
    if (sampling || held) return Boolean(pill);
    // A pill that shows stays a moment as focus settles, in case a press on it is on its way.
    const settling = Boolean(focused && !pressing && pill && at - focusSince < SETTLE_MS);
    if (settling) wait(SETTLE_MS - (at - focusSince));
    const front = focused && !pressing && !settling;
    const line = progress.enabled && !front ? pillLine(progress.snapshot, track.latest, progress.text, { skip }) : null;
    // Something new needing the person brings back a pill hidden with its ×.
    if (line && quiet && line.kind === 'attention' && line.keys.some(key => !quietKeys?.has(key))) { quiet = false; quietKeys = null; }
    const shown = quiet || (focused && !pill) ? null : line;
    if (!shown) { if (pill) dropPillNow(); return false; }
    if (!pill) {
      pillAt = pillBounds(pointerDisplay(), places, PILL_SIZE, platform);
      if (inAlertsWay()) {
        if (!progress.fullScreen) return false;
        surfaces.alert.win?.setBounds(below(alertDisplay));
      }
      pill = shown;
      deliver('pill', content(shown), pillAt);
      return true;
    }
    const changed = pill.kind !== shown.kind || pill.title !== shown.title || pill.detail !== shown.detail;
    pill = shown;
    if (changed) deliver('pill', content(shown));
    return true;
  }
  function dispose() {
    disposed = true; cancel(alertTimer); cancel(sampleTimer); cancel(settle); current = null; pill = null; sampling = null;
    for (const [name, handler] of Object.entries(handlers)) ipcMain.off(name, handler);
    for (const kind of ['alert', 'pill']) { conceal(kind); const win = surfaces[kind].win; if (win && !win.isDestroyed()) win.destroy(); surfaces[kind].win = null; }
  }
  return { show, hide, reconcile, progress: update, refresh, dispose, alerts, get current() { return current; }, get pill() { return pill; }, get places() { return places; } };
}
