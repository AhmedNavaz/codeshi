import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { alertMenu, currentAction, dropPill, overlayBounds, pillBounds, pillHome, pillLine, progressLine, progressTrack, readPlaces, statusClickTarget, statusMenu, statusSnapshot, statusTitle, statusTooltip, taskbarIsLight } from '../desktop/status.mjs';
import { alertPreferences } from '../src/alerts.mjs';
import { createOverlay } from '../desktop/overlay.mjs';
import { appDetails, appOrder, giveFrontBack } from '../desktop/front.mjs';

// A registry stand-in: workspaces with their main conversation and, when an agent works, its run.
function registry(workspaces) {
  return {
    list: () => workspaces.map(({ id, name }) => ({ id, name })),
    brokers: new Map(workspaces.map(({ id, c, running = null }) => [id, { broker: { mainConversationId: c.id, conversations: new Map([[c.id, c]]), running: running && { c, ...running } } }])),
  };
}
const conversation = (id, extra = {}) => ({ id, messages: [], runs: [], queue: [], queuePaused: null, activeRun: null, lastRun: null, resume: null, retryOffer: null, handoffOffer: null, ...extra });
const step = text => ({ role: 'activity', runId: 'r', text });
const working = (messages, extra = {}) => conversation('c', { activeRun: { id: 'r', provider: 'codex', phase: 'tool' }, messages, ...extra });

test('a run’s current action is said in general words with a count, never a command, file path or the agent’s text', () => {
  const edits = step('File changes: [{"path":"src/checkout.js","kind":"modify"},{"path":"src/promo.js","kind":"add"}]');
  assert.equal(currentAction(working([edits])), 'Editing · 2 files changed');
  assert.equal(currentAction(working([step('Edit\n{"file_path":"/w/src/cart.js","old_string":"a","new_string":"b"}')])), 'Editing · 1 file changed');
  assert.equal(currentAction(working([step('$ npm test\n24 passing')])), 'Running tests');
  assert.equal(currentAction(working([step('$ curl -H "Authorization: Bearer secret" https://api.example.com')])), 'Running a command');
  assert.equal(currentAction(working([step('Bash\n{"command":"git push --force","description":"Push the secret branch"}')])), 'Running a command', 'The agent’s description is its own text and stays in the app.');
  assert.equal(currentAction(working([edits, step('Read\n{"file_path":"/w/src/cart.js"}')])), 'Reading files');
  assert.equal(currentAction(working([step('Grep\n{"pattern":"promo"}')])), 'Searching the project');
  assert.equal(currentAction(working([edits, step('mcp_tool_call: something')])), 'Working · 2 files changed');
  assert.equal(currentAction(working([{ ...step('$ npm test'), runId: 'earlier' }])), 'Working', 'Only the running run’s steps count.');
  assert.equal(currentAction(working([], { activeRun: { id: 'r', provider: 'codex', phase: 'starting' } })), 'Starting');
  assert.equal(currentAction(conversation('idle')), '');
});

test('the status lists busy workspaces, most urgent first, and leaves quiet ones out', () => {
  const approval = { id: 'ap1', title: 'Install the rate limiter', command: 'npm install express-rate-limit' };
  const snapshot = statusSnapshot(registry([
    { id: 'shop', name: 'acme-shop', c: working([step('$ npm test')]), running: { provider: 'codex', approvals: new Map() } },
    { id: 'api', name: 'payments-api', c: working([]), running: { provider: 'claude', approvals: new Map([['ap1', approval]]) } },
    { id: 'docs', name: 'docs', c: conversation('d', { resume: { providers: ['claude'] } }) },
    { id: 'web', name: 'web', c: conversation('w', { lastRun: { id: 'x', check: { status: 'failed' } } }) },
    { id: 'cli', name: 'cli', c: conversation('q', { queue: [{ id: 'q1' }, { id: 'q2' }], queuePaused: { reason: 'You stopped the run.' } }) },
    { id: 'idle', name: 'idle', c: conversation('i') },
  ]));
  assert.deepEqual(snapshot.rows.map(row => [row.name, row.kind, row.text]), [
    ['payments-api', 'approval', 'Approval needed · Claude'],
    ['web', 'failed', 'Tests failed'],
    ['acme-shop', 'running', 'Codex · Running tests'],
    ['docs', 'waiting', 'Waiting for a usage limit to reset'],
    ['cli', 'paused', 'Queue paused · 2 waiting'],
  ]);
  assert.deepEqual([snapshot.attention, snapshot.running], [2, 1]);
  assert.equal(snapshot.rows[0].approvalId, 'ap1');
  const offer = statusSnapshot(registry([{ id: 'shop', name: 'acme-shop', c: conversation('o', { retryOffer: { provider: 'claude' } }) }]));
  assert.deepEqual(offer.rows.map(row => [row.kind, row.text]), [['offer', 'Tests failed · retry with Claude?']]);
});

test('a scheduled run’s approval says it is scheduled and opens its task, and a schedule waiting for a reset is listed (#132)', () => {
  const c = conversation('m'), lanes = new Map();
  const lane = (id, requestId, approval) => lanes.set(id, { broker: { running: { provider: 'claude', approvals: new Map([[approval.id, approval]]) } }, c: { activeRun: { id: `run-${id}` }, messages: [] }, task: { id, requestId, folderName: 'api', status: 'running' } });
  lane('t1', 'schedule-abc-xyz-card', { id: 'ap1', title: 'Run the migration' });
  lane('t2', 'plan-1', { id: 'ap2', kind: 'question', questions: [] });
  const snapshot = statusSnapshot({ list: () => [{ id: 'p', name: 'payments' }], brokers: new Map([['p', { broker: { mainConversationId: 'm', conversations: new Map([['m', c]]), running: null, tasks: { lanes }, schedules: { resets: [{ id: 's1', title: 'Nightly tidy', provider: 'codex', resetsAt: null }] } } }]]) });
  assert.deepEqual(snapshot.rows.map(row => [row.kind, row.text, row.approvalId || null, row.taskId || null]), [
    ['approval', 'api: scheduled run needs approval', 'ap1', 't1'],
    ['approval', 'api: has a question', 'ap2', 't2'],
    ['waiting', 'Scheduled run waiting for Codex to reset', null, null],
  ]);
  assert.doesNotMatch(JSON.stringify(snapshot.rows), /Nightly tidy|Run the migration/, 'A card’s title and the request stay in the app.');
  const opened = []; statusMenu(snapshot, { open: target => opened.push(target) })[2].click();
  assert.deepEqual(opened, [{ projectId: 'p', approvalId: 'ap1', taskId: 't1' }], 'It opens the task, where the approval is answered.');
  assert.equal(statusClickTarget({ rows: [snapshot.rows[0]] }).taskId, 't1');
});

test('the words beside the icon say what needs you, or what the one running agent is doing, or how many are working', () => {
  const rows = (...kinds) => ({ rows: kinds.map((kind, index) => ({ kind, attention: ['approval', 'failed', 'offer'].includes(kind), agent: 'Codex', action: index ? 'Reading files' : 'Editing checkout.js and 2 more files today' })), attention: kinds.filter(kind => ['approval', 'failed', 'offer'].includes(kind)).length, running: kinds.filter(kind => kind === 'running').length });
  assert.equal(statusTitle(rows()), '');
  assert.equal(statusTitle(rows('running')), 'Codex · Editing checkout.js and…', 'A long action is shortened.');
  assert.equal(statusTitle(rows('running', 'running')), '2 working');
  assert.equal(statusTitle(rows('approval', 'running')), 'Approval needed');
  assert.equal(statusTitle(rows('failed')), 'Tests failed');
  assert.equal(statusTitle(rows('approval', 'offer', 'running')), '2 need you');
  for (const kinds of [['running'], ['approval', 'running'], ['failed']]) assert.equal(statusTitle(rows(...kinds), undefined, { focused: true }), '', 'With a Codeshi window in front, the menu bar has no words.');
  assert.equal(statusTooltip(rows('approval')), 'Codeshi — Approval needed', 'The Windows tooltip only shows on hover, so it keeps its words.');
});

test('an agent’s question waits like an approval, says it is a question, and keeps its words in the app', () => {
  const question = { id: 'ask-1', kind: 'question', questions: [{ id: 'q1', header: 'Storage', question: 'Where should the secret sessions be kept?', options: [], multiple: false, other: true, secret: false }] };
  const snapshot = statusSnapshot(registry([{ id: 'api', name: 'payments-api', c: working([]), running: { provider: 'claude', approvals: new Map([['ask-1', question]]) } }]));
  assert.deepEqual(snapshot.rows.map(row => [row.name, row.kind, row.text, row.approvalId]), [['payments-api', 'approval', 'Claude has a question', 'ask-1']]);
  assert.equal(snapshot.attention, 1);
  assert.equal(statusTitle(snapshot), 'Question for you');
  assert.doesNotMatch(JSON.stringify(snapshot.rows), /secret sessions/, 'The question itself is the agent’s text and stays in the app.');
});

test('the status menu opens the right workspace or request and only changes Keep Awake when it is clicked', () => {
  const calls = [];
  const snapshot = { rows: [{ projectId: 'api', name: 'payments-api', kind: 'approval', text: 'Approval needed: npm install', approvalId: 'ap1', attention: true }, { projectId: 'shop', name: 'acme-shop', kind: 'running', text: 'Codex · Reading files' }], attention: 1, running: 1 };
  const alerts = alertPreferences({ sound: { on: true } });
  const template = statusMenu(snapshot, { keepAwake: { enabled: true, active: true }, alerts, setAlerts: patch => calls.push(['alerts', patch]), alertSettings: () => calls.push(['alert-settings']), open: target => calls.push(['open', target]), show: () => calls.push(['show']), setKeepAwake: value => calls.push(['keep-awake', value]), hide: () => calls.push(['hide']), quit: () => calls.push(['quit']) });
  const labels = items => items.map(item => item.type === 'separator' ? '-' : item.label);
  assert.deepEqual(labels(template), ['1 needs you · 1 working', '-', 'payments-api — Approval needed: npm install', 'acme-shop — Codex · Reading files', '-', 'Open Codeshi', 'Keep Awake', 'Keeping your Mac awake while agents work', 'Alerts', 'Hide from Menu Bar', '-', 'Quit Codeshi']);
  assert.equal(calls.length, 0, 'Building the menu changes nothing.');
  const item = label => template.find(entry => entry.label === label);
  // The status item's own Alerts menu turns each way on or off; hiding the status item has its own item.
  const submenu = item('Alerts').submenu, way = label => submenu.find(entry => entry.label === label);
  assert.deepEqual(labels(submenu), ['Banners', 'Sounds', 'Bounce the Dock Icon', 'Badge on the Dock Icon', '-', 'Status Pill', 'Pill Over Full-Screen Apps', '-', 'Alert Settings…']);
  assert.deepEqual(['Banners', 'Sounds', 'Bounce the Dock Icon', 'Badge on the Dock Icon'].map(label => [way(label).type, way(label).checked]), [['checkbox', true], ['checkbox', true], ['checkbox', true], ['checkbox', true]]);
  item('payments-api — Approval needed: npm install').click(); item('acme-shop — Codex · Reading files').click();
  item('Keep Awake').click(); way('Sounds').click(); way('Badge on the Dock Icon').click(); way('Alert Settings…').click(); item('Hide from Menu Bar').click();
  assert.deepEqual(calls, [['open', { projectId: 'api', approvalId: 'ap1' }], ['open', { projectId: 'shop' }], ['keep-awake', false], ['alerts', { sound: { on: false } }], ['alerts', { badge: { on: false } }], ['alert-settings'], ['hide']]);
  assert.equal(item('Keep Awake').checked, true);
  assert.equal(statusMenu({ rows: [], attention: 0, running: 0 })[0].label, 'Nothing running');
});

test('the Alerts menu lists the ways each system has: the taskbar flashes elsewhere, and Windows has its notification area', () => {
  const changes = [], labels = items => items.map(item => item.type === 'separator' ? '-' : item.label);
  const mac = alertMenu(alertPreferences({ statusItem: false }), { set: patch => changes.push(patch) });
  assert.deepEqual(labels(mac), ['Banners', 'Sounds', 'Bounce the Dock Icon', 'Badge on the Dock Icon', '-', 'Status in the Menu Bar', 'Status Pill', 'Pill Over Full-Screen Apps', '-', 'Alert Settings…']);
  assert.equal(mac.find(entry => entry.label === 'Pill Over Full-Screen Apps').enabled, false, 'A choice for a pill that is on (#156).');
  mac.find(entry => entry.label === 'Status in the Menu Bar').click(); mac.find(entry => entry.label === 'Banners').click();
  assert.deepEqual(changes, [{ statusItem: true }, { banner: { on: false } }]);
  const windows = alertMenu(alertPreferences(), { platform: 'win32', set: patch => changes.push(patch) });
  assert.deepEqual(labels(windows), ['Banners', 'Sounds', 'Flash the Taskbar Button', '-', 'Status in the Notification Area', 'Status Pill', '-', 'Alert Settings…']);
  windows.find(entry => entry.label === 'Status in the Notification Area').click();
  assert.deepEqual(changes.at(-1), { statusItem: false });
  // Windows keeps the pill over full-screen windows, so its one item turns both on, and a pill on for the Mac isn't on here.
  const macPill = alertMenu(alertPreferences({ progressPill: true }), { platform: 'win32', set: patch => changes.push(patch) }).find(entry => entry.label === 'Status Pill');
  assert.equal(macPill.checked, false); macPill.click();
  assert.deepEqual(changes.at(-1), { progressPill: true, pillOverFullScreen: true });
  const windowsPill = alertMenu(alertPreferences({ progressPill: true, pillOverFullScreen: true }), { platform: 'win32', set: patch => changes.push(patch) }).find(entry => entry.label === 'Status Pill');
  assert.equal(windowsPill.checked, true); windowsPill.click();
  assert.deepEqual(changes.at(-1), { progressPill: false, pillOverFullScreen: false });
  assert.deepEqual(labels(alertMenu(alertPreferences(), { platform: 'linux' })), ['Banners', 'Sounds', 'Flash the Taskbar Button', '-', 'Alert Settings…']);
  // A way is ticked only while it tells you about some moment, as Settings shows it; ticked with none, it gets all three.
  const none = alertMenu(alertPreferences({ sound: { on: true, attention: false, finished: false, stopped: false }, progressPill: true }), { set: patch => changes.push(patch) });
  assert.deepEqual(['Sounds', 'Status Pill', 'Pill Over Full-Screen Apps'].map(label => none.find(entry => entry.label === label).checked), [false, true, false]);
  none.find(entry => entry.label === 'Sounds').click(); none.find(entry => entry.label === 'Status Pill').click(); none.find(entry => entry.label === 'Pill Over Full-Screen Apps').click();
  assert.deepEqual(changes.slice(-3), [{ sound: { on: true, attention: true, finished: true, stopped: true } }, { progressPill: false }, { pillOverFullScreen: true }]);
  const status = statusMenu({ rows: [], attention: 0, running: 0 }).find(item => item.label === 'Alerts').submenu.map(item => item.label).filter(Boolean);
  assert.deepEqual(status, ['Banners', 'Sounds', 'Bounce the Dock Icon', 'Badge on the Dock Icon', 'Status Pill', 'Pill Over Full-Screen Apps', 'Alert Settings…'], 'The status item’s own menu has the pill but leaves its status to Hide from Menu Bar.');
});

test('in the Windows notification area the state is in the tooltip, a click opens what needs you, and the menu uses Windows words (#74)', () => {
  const row = (kind, extra = {}) => ({ projectId: 'api', name: 'payments-api', kind, text: 'x', attention: ['approval', 'failed', 'offer'].includes(kind), ...extra });
  const snapshot = (...rows) => ({ rows, attention: rows.filter(item => item.attention).length, running: rows.filter(item => item.kind === 'running').length });
  assert.equal(statusTooltip(snapshot()), 'Codeshi');
  assert.equal(statusTooltip(snapshot(row('approval', { approvalId: 'ap1' }))), 'Codeshi — Approval needed');
  assert.equal(statusTooltip(snapshot(row('running', { agent: 'Codex', action: 'Reading files' }))), 'Codeshi — Codex · Reading files');
  assert.equal(statusTooltip(snapshot(row('approval'), row('failed'), row('running'))), 'Codeshi — 2 need you');
  assert(statusTooltip(snapshot(row('running', { agent: 'Codex', action: 'Working · '.repeat(40) }))).length < 128, 'Windows cuts a tooltip off at 127 characters.');
  // One thing waiting: the click goes to it. An approval opens its request card and is never answered on the way.
  assert.deepEqual(statusClickTarget(snapshot(row('approval', { approvalId: 'ap1' }), row('running'))), { projectId: 'api', approvalId: 'ap1' });
  assert.deepEqual(statusClickTarget(snapshot(row('failed'))), { projectId: 'api' });
  assert.deepEqual(statusClickTarget(snapshot(row('approval'))), { projectId: 'api' }, 'A task beside the main conversation asks in the window.');
  assert.equal(statusClickTarget(snapshot(row('approval', { approvalId: 'ap1' }), row('failed'))), null, 'With several waiting the window just comes forward.');
  assert.equal(statusClickTarget(snapshot(row('running'))), null);
  assert.equal(statusClickTarget(snapshot()), null);
  const labels = statusMenu(snapshot(), { platform: 'win32', keepAwake: { enabled: true, active: true } }).map(item => item.type === 'separator' ? '-' : item.label);
  assert.deepEqual(labels, ['Nothing running', '-', 'Open Codeshi', 'Keep Awake', 'Keeping your PC awake while agents work', 'Alerts', 'Hide from Notification Area', '-', 'Quit Codeshi']);
  assert.deepEqual(statusMenu(snapshot(), { platform: 'win32' }).find(item => item.label === 'Alerts').submenu.map(item => item.label).filter(Boolean), ['Banners', 'Sounds', 'Flash the Taskbar Button', 'Status Pill', 'Alert Settings…']);
  // The taskbar's colour, from `reg query`. Anything unreadable means dark, as Windows starts out.
  const reg = value => `\r\nHKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize\r\n    SystemUsesLightTheme    REG_DWORD    ${value}\r\n\r\n`;
  assert.deepEqual([reg('0x1'), reg('0x0'), reg('0x00000001'), '', undefined, 'ERROR: The system was unable to find the specified registry key or value.'].map(taskbarIsLight), [true, false, true, false, false, false]);
});

test('the overlay sits centred under the menu bar of its display, and its page runs only its own script', () => {
  assert.deepEqual(overlayBounds({ workArea: { x: 0, y: 38, width: 1512, height: 944 } }), { x: 546, y: 46, width: 420, height: 88 }, 'Below the menu bar, which is taller on a Mac with a notch.');
  assert.deepEqual(overlayBounds({ workArea: { x: 1512, y: 25, width: 2560, height: 1415 } }), { x: 2582, y: 33, width: 420, height: 88 }, 'On a second display, centred on that one.');
  const page = fs.readFileSync(new URL('../desktop/overlay.html', import.meta.url), 'utf8');
  const script = page.match(/<script>([\s\S]*?)<\/script>/)[1];
  assert(page.includes(`script-src 'sha256-${createHash('sha256').update(script).digest('base64')}'`), 'The policy allows exactly the page’s script; update its hash when the script changes.');
  assert.match(page, /default-src 'none'/);
});

test('an alert taken away while the panel’s page loads never shows, and of several waiting only the latest does', () => {
  // The panel loads its page on the first alert. One that goes in the meantime must not leave an empty panel on top.
  function overlay() {
    const panel = { loaded: [], sent: [], shown: 0 };
    class Panel {
      constructor() { this.webContents = { isLoading: () => true, once: (_name, callback) => panel.loaded.push(callback), send: (_channel, alert) => panel.sent.push(alert.title), setWindowOpenHandler() {}, on() {} }; }
      setAlwaysOnTop() {} setVisibleOnAllWorkspaces() {} loadFile() {} setBounds() {} hide() {} destroy() {} isDestroyed() { return false; } showInactive() { panel.shown++; }
    }
    const screen = { getCursorScreenPoint: () => ({ x: 0, y: 0 }), getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 25, width: 1440, height: 875 } }) };
    return { panel, overlay: createOverlay({ BrowserWindow: Panel, screen, ipcMain: { on() {}, off() {} }, root: '/app', open() {}, mac: true }) };
  }
  const first = overlay();
  first.overlay.show({ kind: 'approval', title: 'Approval needed', projectName: 'Shop' }); first.overlay.hide();
  for (const callback of first.panel.loaded) callback();
  assert.deepEqual([first.panel.sent, first.panel.shown], [[], 0]);
  first.overlay.dispose();
  const second = overlay();
  second.overlay.show({ kind: 'finished', title: 'Task finished' }); second.overlay.show({ kind: 'failed', title: 'Task failed' });
  for (const callback of second.panel.loaded) callback();
  assert.deepEqual([second.panel.sent, second.panel.shown], [['Task failed'], 1]);
  second.overlay.dispose();
});

// Two workspaces whose runs have their own ids, as real runs do.
const busy = (shopSteps, apiSteps = null) => statusSnapshot(registry([
  { id: 'shop', name: 'acme-shop', c: conversation('s', { activeRun: { id: 'r1', provider: 'codex', phase: 'tool' }, messages: shopSteps.map(text => ({ role: 'activity', runId: 'r1', text })) }), running: { provider: 'codex', approvals: new Map() } },
  ...(apiSteps ? [{ id: 'api', name: 'payments-api', c: conversation('a', { activeRun: { id: 'r2', provider: 'claude', phase: 'tool' }, messages: apiSteps.map(text => ({ role: 'activity', runId: 'r2', text })) }), running: { provider: 'claude', approvals: new Map() } }] : []),
]));

test('the progress pill reads like the menu bar for one run, and gives the count and the latest step for several (#75)', () => {
  const one = busy(['$ npm test']);
  assert.deepEqual(one.rows.map(row => row.key), ['run:r1'], 'Each running row names its run.');
  let track = progressTrack(undefined, one);
  assert.deepEqual(progressLine(one, track.latest), { title: 'Codex · Running tests', detail: 'acme-shop', projectId: 'shop' });
  // Payments starts; it is the latest to change.
  const two = busy(['$ npm test'], ['Read\n{"file_path":"/w/a.js"}']);
  track = progressTrack(track, two);
  assert.deepEqual(progressLine(two, track.latest), { title: '2 working', detail: 'payments-api: Claude · Reading files', projectId: 'api' });
  // Then the shop's step changes, and the pill names it.
  const edited = busy(['$ npm test', 'Edit\n{"file_path":"/w/cart.js","old_string":"a","new_string":"b"}'], ['Read\n{"file_path":"/w/a.js"}']);
  track = progressTrack(track, edited);
  assert.equal(progressLine(edited, track.latest).detail, 'acme-shop: Codex · Editing · 1 file changed');
  // Nothing running says nothing.
  const quiet = statusSnapshot(registry([{ id: 'idle', name: 'idle', c: conversation('i') }]));
  assert.equal(progressLine(quiet, progressTrack(track, quiet).latest), null);
  assert.equal(progressTrack(track, quiet).latest, null, 'A run that ended is forgotten.');
});

// A stand-in for Electron's windows, screen and IPC, and a clock with timers, for the alert panel and the pill.
// Two displays side by side: a laptop with a notch and a larger one to its right.
const LAPTOP = { id: 1, workArea: { x: 0, y: 25, width: 1440, height: 875 } }, MONITOR = { id: 2, workArea: { x: 1440, y: 0, width: 1920, height: 1080 } };
function harness({ mac = true, places = {}, displays = [LAPTOP, MONITOR] } = {}) {
  const windows = [], handlers = {}, opened = [], saved = [], timers = [];
  const state = { focused: false, clock: 0, yielded: 0, cursor: { x: 100, y: 100 } };
  class Window {
    constructor(options) { this.options = options; this.sent = []; this.bounds = null; this.placed = 0; this.visible = false; this.shown = 0; this.spaces = []; windows.push(this);
      this.webContents = { isLoading: () => false, once() {}, send: (_channel, content) => this.sent.push(content), setWindowOpenHandler() {}, on() {} }; }
    setAlwaysOnTop(_flag, level) { this.level = level; } setVisibleOnAllWorkspaces(_on, options) { this.spaces.push(options); } loadFile() {}
    setBounds(bounds) { this.bounds = { ...bounds }; this.placed++; } getBounds() { return { ...this.bounds }; } setPosition(x, y) { this.bounds = { ...this.bounds, x, y }; }
    hide() { this.visible = false; } showInactive() { this.visible = true; this.shown++; } destroy() {} isDestroyed() { return false; }
  }
  // As Electron does, the display a point or a window is on, or else the nearest one.
  const away = (x, display) => Math.max(display.workArea.x - x, 0, x - (display.workArea.x + display.workArea.width - 1));
  const nearest = x => [...displays].sort((a, b) => away(x, a) - away(x, b))[0];
  const screen = { getCursorScreenPoint: () => state.cursor, getDisplayNearestPoint: point => nearest(point.x), getDisplayMatching: rect => nearest(rect.x + rect.width / 2) };
  const overlay = createOverlay({ BrowserWindow: Window, screen, ipcMain: { on: (name, callback) => { handlers[name] = callback; }, off() {} }, root: '/app', open: target => opened.push(target), mac, platform: mac ? 'darwin' : 'win32',
    isFocused: () => state.focused, yieldFront: () => { state.yielded++; }, now: () => state.clock, places, savePlaces: value => saved.push(value),
    timer: (callback, ms) => { const entry = { callback, at: state.clock + ms }; timers.push(entry); return entry; }, cancel: entry => { if (entry) entry.cancelled = true; } });
  const pill = () => windows.find(win => win.options.width === 400), alert = () => windows.find(win => win.options.width === 420);
  const words = win => win?.sent.at(-1) && `${win.sent.at(-1).kind}: ${win.sent.at(-1).title}${win.sent.at(-1).body ? ` | ${win.sent.at(-1).body}` : ''}`;
  return { overlay, state, opened, saved, windows, pill, alert, words,
    send: (win, name, ...args) => handlers[name]({ sender: win.webContents }, ...args),
    // Moves the clock on, running each timer that comes due.
    run(ms) { const until = state.clock + ms; for (;;) { const due = timers.filter(entry => !entry.cancelled && !entry.done && entry.at <= until).sort((a, b) => a.at - b.at)[0]; if (!due) break; state.clock = Math.max(state.clock, due.at); due.done = true; due.callback(); } state.clock = until; } };
}
const waiting = (approvals = [['ap1', { id: 'ap1', title: 'Install the rate limiter' }]], extra = []) => statusSnapshot(registry([
  { id: 'api', name: 'payments-api', c: conversation('a', { activeRun: { id: 'r2', provider: 'claude', phase: 'tool' } }), running: { provider: 'claude', approvals: new Map(approvals) } }, ...extra]));

test('the pill says what needs you first, in the menu bar’s words, and what a click opens, then what agents are doing (#156)', () => {
  const shop = { id: 'shop', name: 'acme-shop', c: conversation('s', { activeRun: { id: 'r1', provider: 'codex', phase: 'tool' }, messages: [{ role: 'activity', runId: 'r1', text: '$ npm test' }] }), running: { provider: 'codex', approvals: new Map() } };
  const one = waiting(undefined, [shop]);
  assert.deepEqual(pillLine(one, null), { kind: 'attention', title: 'Approval needed · Claude', detail: 'payments-api', projectId: 'api', target: { projectId: 'api', approvalId: 'ap1' }, keys: ['ap1'] });
  assert.doesNotMatch(JSON.stringify(pillLine(one, null)), /rate limiter/, 'The request itself stays in the app.');
  const failed = { id: 'web', name: 'web', c: conversation('w', { lastRun: { id: 'x', check: { status: 'failed' } } }) };
  const two = waiting(undefined, [shop, failed]);
  assert.deepEqual([pillLine(two, null).title, pillLine(two, null).detail, pillLine(two, null).target], ['2 need you', 'payments-api: Approval needed · Claude', { projectId: 'api', approvalId: 'ap1' }], 'With several, the first, which a click opens.');
  assert.deepEqual(pillLine(two, null).keys, ['ap1', 'failed:web:Tests failed']);
  // A dismissed approval's alert isn't repeated; failed tests open the workspace.
  assert.deepEqual([pillLine(two, null, undefined, { skip: new Set(['ap1']) }).title, pillLine(two, null, undefined, { skip: new Set(['ap1']) }).target], ['Tests failed', { projectId: 'web' }]);
  assert.deepEqual(pillLine(statusSnapshot(registry([shop])), null), { kind: 'progress', title: 'Codex · Running tests', detail: 'acme-shop', projectId: 'shop', target: { projectId: 'shop' }, keys: [] });
  // A task's approval opens that task.
  const lanes = new Map([['t1', { broker: { running: { provider: 'codex', approvals: new Map([['ap9', { id: 'ap9' }]]) } }, c: { activeRun: { id: 'run-t1' }, messages: [] }, task: { id: 't1', requestId: 'r', folderName: 'api', status: 'running' } }]]);
  const task = statusSnapshot({ list: () => [{ id: 'p', name: 'payments' }], brokers: new Map([['p', { broker: { mainConversationId: 'm', conversations: new Map([['m', conversation('m')]]), running: null, tasks: { lanes } } }]]) });
  assert.deepEqual(pillLine(task, null).target, { projectId: 'p', approvalId: 'ap9', taskId: 't1' });
  // A handoff offer's percentage creeping up isn't something new.
  const offer = percent => pillLine(statusSnapshot(registry([{ id: 'shop', name: 'acme-shop', c: conversation('s', { activeRun: { id: 'r1' }, handoffOffer: { from: { provider: 'codex', usedPercent: percent } } }), running: { provider: 'codex', approvals: new Map() } }])), null).keys;
  assert.deepEqual(offer(91), offer(93));
  assert.equal(pillLine(statusSnapshot(registry([{ id: 'idle', name: 'idle', c: conversation('i') }])), null), null);
});

test('the pill’s place: its own under the menu bar on a Mac and above the taskbar on Windows, or where it was dropped on that display, kept inside it (#156)', () => {
  const size = { width: 400, height: 46 };
  assert.deepEqual(pillHome(LAPTOP, size, 'darwin'), { x: 520, y: 33, width: 400, height: 46 });
  assert.deepEqual(pillHome(LAPTOP, size, 'win32'), { x: 520, y: 846, width: 400, height: 46 });
  assert.deepEqual(pillBounds(MONITOR, { 2: { x: 100, y: 900 } }, size, 'darwin'), { x: 1540, y: 900, width: 400, height: 46 });
  assert.deepEqual(pillBounds(MONITOR, { 2: { x: 1800, y: 2000 } }, size, 'darwin'), { x: 2960, y: 1034, width: 400, height: 46 }, 'A place off a display that got smaller comes back inside it.');
  assert.deepEqual(pillBounds(LAPTOP, { 2: { x: 100, y: 900 } }, size, 'darwin'), pillHome(LAPTOP, size, 'darwin'), 'Each display has its own place.');
  const dropped = dropPill(MONITOR, { x: 3300, y: -40, width: 400, height: 46 }, { 1: { x: 5, y: 5 } }, size, 'darwin');
  assert.deepEqual(dropped, { bounds: { x: 2960, y: 0, width: 400, height: 46 }, places: { 1: { x: 5, y: 5 }, 2: { x: 1520, y: 0 } }, home: false });
  assert.deepEqual(dropPill(MONITOR, { x: 2200 + 20, y: 8 - 15, width: 400, height: 46 }, dropped.places, size, 'darwin'), { bounds: { x: 2200, y: 8, width: 400, height: 46 }, places: { 1: { x: 5, y: 5 } }, home: true }, 'Dropped near its own place, it goes back there and forgets the other.');
  assert.deepEqual(readPlaces({ 1: { x: 5, y: 6 }, 2: { x: 1.5, y: 0 }, abc: { x: 1, y: 1 }, 3: null, 4: { x: 1e9, y: 0 } }), { 1: { x: 5, y: 6 } });
  for (const broken of [null, 'x', [], 7]) assert.deepEqual(readPlaces(broken), {});
  assert.equal(Object.keys(readPlaces(Object.fromEntries(Array.from({ length: 40 }, (_, index) => [String(index), { x: 0, y: 0 }])))).length, 16);
});

test('the status pill shows only away from Codeshi, stays put as its words change, gives way to an alert under the menu bar and hides with its × until Codeshi has been in front again (#75)', () => {
  const h = harness(), { overlay, state } = h;
  const one = busy(['$ npm test']);
  overlay.progress(one, { enabled: false });
  assert.equal(h.pill(), undefined, 'Off until turned on.');
  state.focused = true; overlay.progress(one, { enabled: true });
  assert.equal(h.pill(), undefined, 'Not while Codeshi is in front.');
  state.focused = false; overlay.refresh();
  assert.deepEqual([h.words(h.pill()), h.pill().shown, h.pill().bounds], ['progress: Codex · Running tests | acme-shop', 1, { x: 520, y: 33, width: 400, height: 46 }]);
  assert.equal(h.pill().sent.at(-1).pill, true, 'Its page knows it is the pill.');
  overlay.progress(one, { enabled: true });
  assert.equal(h.pill().sent.length, 1, 'The same words are not sent again.');
  overlay.progress(busy(['$ npm test'], ['Grep\n{"pattern":"x"}']), { enabled: true });
  assert.deepEqual([h.words(h.pill()), h.pill().shown, h.pill().placed], ['progress: 2 working | payments-api: Claude · Searching the project', 1, 1], 'Changed in place, without moving or showing again.');
  // An alert takes its place under the menu bar, and the pill comes back when it goes.
  overlay.show({ kind: 'finished', title: 'Task finished', projectName: 'docs' });
  assert.deepEqual([h.words(h.alert()), h.alert().visible, h.pill().visible, overlay.pill], ['finished: Task finished', true, false, null]);
  overlay.progress(busy(['$ npm test'], ['Read\n{"file_path":"/w/a.js"}']), { enabled: true });
  assert.equal(h.pill().visible, false, 'It waits while the alert shows.');
  h.run(8000);
  assert.deepEqual([h.alert().visible, h.pill().visible, h.words(h.pill())], [false, true, 'progress: 2 working | payments-api: Claude · Reading files'], 'The alert went by itself after a few seconds.');
  // Pressed and let go in place, it opens the workspace it names.
  h.send(h.pill(), 'overlay:press'); h.send(h.pill(), 'overlay:open');
  assert.deepEqual([h.opened, h.pill().visible], [[{ projectId: 'api' }], false]);
  state.focused = true; overlay.refresh(); state.focused = false; overlay.refresh();
  assert.equal(h.pill().visible, true, 'Back after a visit to Codeshi.');
  // × hides it for this time away, whatever runs go on or start, and asks for the front back: over a full-screen app
  // Codeshi can come forward with no window in front, so giveFrontBack checks which app is in front itself.
  state.clock = 10000; h.send(h.pill(), 'overlay:dismiss');
  assert.deepEqual([overlay.pill, h.pill().visible, state.yielded], [null, false, 0]);
  h.run(200); assert.equal(state.yielded, 1);
  overlay.progress(busy(['$ npm test', 'Grep\n{"pattern":"y"}'], ['Read\n{"file_path":"/w/a.js"}']), { enabled: true });
  const next = statusSnapshot(registry([{ id: 'shop', name: 'acme-shop', c: conversation('s', { activeRun: { id: 'r3', provider: 'codex', phase: 'starting' } }), running: { provider: 'codex', approvals: new Map() } }]));
  overlay.progress(next, { enabled: true });
  assert.equal(overlay.pill, null, 'It stays hidden as steps change and as another run starts.');
  // Something new needing you brings it back, in the attention words (#156).
  overlay.progress(waiting(), { enabled: true });
  assert.equal(h.words(h.pill()), 'attention: Approval needed · Claude | payments-api');
  h.send(h.pill(), 'overlay:dismiss');
  overlay.progress(waiting(), { enabled: true });
  assert.equal(overlay.pill, null, 'The same approval doesn’t bring it back.');
  // Back in Codeshi, it shows again the next time you leave.
  state.clock = 20000; state.focused = true; overlay.refresh(); state.focused = false; overlay.refresh();
  assert.equal(h.words(h.pill()), 'attention: Approval needed · Claude | payments-api');
  // When the work ends, the pill goes.
  overlay.progress(statusSnapshot(registry([{ id: 'idle', name: 'idle', c: conversation('i') }])), { enabled: true });
  assert.deepEqual([overlay.pill, h.pill().visible], [null, false]);
  overlay.dispose();
});

test('a press on the pill holds it while focus comes, a drag moves it, and it stays where it is dropped on each display (#156)', () => {
  const h = harness(), { overlay, state } = h, one = busy(['$ npm test']);
  overlay.progress(one, { enabled: true });
  const win = h.pill();
  // macOS brings Codeshi forward on the press, before the press itself is heard. The pill waits a moment for it.
  state.clock = 1000; state.focused = true; overlay.refresh();
  assert.equal(win.visible, true, 'Kept while the focus settles.');
  state.clock = 1100; h.send(win, 'overlay:press');
  h.run(2000); overlay.refresh();
  assert.equal(win.visible, true, 'Held while pressed.');
  h.send(win, 'overlay:move', 150, 300); h.send(win, 'overlay:move', 200, 300.4);
  assert.deepEqual(win.bounds, { x: 720, y: 333, width: 400, height: 46 });
  h.send(win, 'overlay:place', 200, 300);
  assert.deepEqual([win.bounds, h.saved.at(-1), state.yielded], [{ x: 720, y: 333, width: 400, height: 46 }, { 1: { x: 720, y: 308 } }, 1], 'Kept, and the front goes back to the app you were in.');
  assert.equal(h.opened.length, 0, 'A drag opens nothing.');
  state.focused = false; overlay.refresh();
  assert.equal(win.visible, true);
  // It comes back where it was dropped, and on another display in that display's own place until dropped there too.
  overlay.progress(statusSnapshot(registry([{ id: 'idle', name: 'idle', c: conversation('i') }])), { enabled: true });
  overlay.progress(one, { enabled: true });
  assert.deepEqual(win.bounds, { x: 720, y: 333, width: 400, height: 46 });
  overlay.progress(statusSnapshot(registry([{ id: 'idle', name: 'idle', c: conversation('i') }])), { enabled: true });
  state.cursor = { x: 2000, y: 500 }; overlay.progress(one, { enabled: true });
  assert.deepEqual(win.bounds, { x: 2200, y: 8, width: 400, height: 46 });
  // Dropped half off the display, it is kept inside; dropped near its own place, it goes back and forgets the other.
  h.send(win, 'overlay:press'); h.send(win, 'overlay:place', 1000, -100);
  assert.deepEqual([win.bounds, h.saved.at(-1)], [{ x: 2960, y: 0, width: 400, height: 46 }, { 1: { x: 720, y: 308 }, 2: { x: 1520, y: 0 } }]);
  h.send(win, 'overlay:press'); h.send(win, 'overlay:place', -750, 10);
  assert.deepEqual([win.bounds, h.saved.at(-1)], [{ x: 2200, y: 8, width: 400, height: 46 }, { 1: { x: 720, y: 308 } }]);
  // A press the system took over lets it go; Codeshi coming forward without a press takes it away once settled.
  h.send(win, 'overlay:press'); h.send(win, 'overlay:release');
  state.clock = 60000; state.focused = true; overlay.refresh();
  assert.equal(win.visible, true);
  h.run(300);
  assert.deepEqual([win.visible, overlay.pill], [false, null]);
  // Only its own window's messages count, and a move by too much or by nothing is ignored.
  state.focused = false; overlay.refresh();
  const before = { ...win.bounds };
  h.send({ webContents: {} }, 'overlay:press'); h.send({ webContents: {} }, 'overlay:move', 50, 50);
  h.send(win, 'overlay:press'); h.send(win, 'overlay:move', Infinity, 0); h.send(win, 'overlay:move', 1e7, 0); h.send(win, 'overlay:move', 'x', 0);
  assert.deepEqual(win.bounds, before);
  overlay.dispose();
  // Places kept from before are used from the start.
  const again = harness({ places: { 1: { x: 40, y: 700 } } });
  again.overlay.progress(one, { enabled: true });
  assert.deepEqual(again.pill().bounds, { x: 40, y: 725, width: 400, height: 46 });
  again.overlay.dispose();
});

test('over full-screen apps the pill joins them without hiding the Dock icon, stays while an alert shows, and the alert goes just under it (#156)', () => {
  const h = harness(), { overlay } = h, one = busy(['$ npm test']);
  overlay.progress(one, { enabled: true, fullScreen: true });
  assert.deepEqual(h.pill().spaces, [{ visibleOnFullScreen: true, skipTransformProcessType: true }]);
  assert.deepEqual([h.pill().options.type, h.pill().options.focusable, h.pill().level], ['panel', false, 'status']);
  overlay.show({ kind: 'approval', title: 'Approval needed', projectId: 'api', projectName: 'payments-api', approvalId: 'ap1' });
  assert.deepEqual([h.pill().visible, h.alert().visible, h.alert().bounds.y], [true, true, 75], 'Both show, the alert under the pill.');
  assert.deepEqual(h.alert().spaces, [{ visibleOnFullScreen: false }], 'Alerts still stay off full-screen apps.');
  overlay.progress(waiting(undefined, [{ id: 'shop', name: 'acme-shop', c: conversation('s', { activeRun: { id: 'r1', provider: 'codex', phase: 'tool' } }), running: { provider: 'codex', approvals: new Map() } }]), { enabled: true, fullScreen: true });
  assert.equal(h.words(h.pill()), 'attention: Approval needed · Claude | payments-api');
  // Its × puts the approval away in the pill too, which goes back to what's running.
  h.send(h.alert(), 'overlay:dismiss');
  assert.deepEqual([h.alert().visible, h.words(h.pill())], [false, 'progress: Codex · Working | acme-shop']);
  // Turned off, it leaves full-screen apps, and an alert takes its place again.
  overlay.progress(one, { enabled: true, fullScreen: false });
  assert.deepEqual(h.pill().spaces.at(-1), { visibleOnFullScreen: false, skipTransformProcessType: true });
  overlay.show({ kind: 'finished', title: 'Task finished' });
  assert.deepEqual([h.pill().visible, h.alert().bounds.y], [false, 33]);
  overlay.hide();
  // Dragged elsewhere, it's in nobody's way.
  h.send(h.pill(), 'overlay:press'); h.send(h.pill(), 'overlay:place', 0, 400);
  overlay.show({ kind: 'finished', title: 'Task finished' });
  assert.deepEqual([h.pill().visible, h.alert().visible, h.alert().bounds.y], [true, true, 33]);
  overlay.dispose();
  // With an alert already there, a pill over full-screen apps that starts showing moves the alert under it.
  const later = harness();
  later.overlay.show({ kind: 'approval', title: 'Approval needed', projectId: 'api', approvalId: 'ap1' });
  later.overlay.progress(waiting(), { enabled: true, fullScreen: true });
  assert.deepEqual([later.pill().visible, later.alert().bounds.y], [true, 75]);
  later.overlay.dispose();
});

test('on Windows the pill has no alert panel beside it, sits above the taskbar, and Show the pill shows it there for a few seconds (#156)', () => {
  const h = harness({ mac: false }), { overlay, state } = h;
  assert.equal(overlay.alerts, false);
  overlay.show({ kind: 'approval', title: 'Approval needed', projectId: 'api', approvalId: 'ap1' });
  assert.equal(h.alert(), undefined, 'Banners are notifications there.');
  state.focused = true; overlay.show({ kind: 'progress', title: 'Codex · Editing · 2 files changed', body: 'Example' });
  assert.deepEqual([h.words(h.pill()), h.pill().bounds, h.pill().visible, h.pill().level, h.pill().options.type, h.pill().spaces], ['progress: Codex · Editing · 2 files changed | Example', { x: 520, y: 846, width: 400, height: 46 }, true, 'screen-saver', undefined, []]);
  // It can be dragged into place from Settings, and stays while it's dragged.
  h.send(h.pill(), 'overlay:press'); h.run(9000);
  assert.equal(h.pill().visible, true);
  h.send(h.pill(), 'overlay:place', 0, -400);
  assert.deepEqual(h.saved.at(-1), { 1: { x: 520, y: 421 } });
  h.run(8000);
  assert.deepEqual([h.pill().visible, overlay.pill], [false, null], 'Gone a few seconds after it was let go.');
  // Its × hides a sample without hiding the real pill later.
  overlay.show({ kind: 'progress', title: 'Example', body: '' }); h.send(h.pill(), 'overlay:dismiss');
  state.focused = false; overlay.progress(busy(['$ npm test']), { enabled: true, fullScreen: true });
  assert.deepEqual([h.pill().visible, h.pill().bounds], [true, { x: 520, y: 446, width: 400, height: 46 }]);
  overlay.dispose();
});

test('a press that brought Codeshi forward still opens what the panel named', () => {
  const handlers = {}, opened = []; let window = null, focused = false, clock = 0;
  class Panel {
    constructor() { window = this; this.webContents = { isLoading: () => false, once() {}, send() {}, setWindowOpenHandler() {}, on() {} }; }
    setAlwaysOnTop() {} setVisibleOnAllWorkspaces() {} loadFile() {} setBounds() {} hide() {} destroy() {} isDestroyed() { return false; } showInactive() {}
  }
  const screen = { getCursorScreenPoint: () => ({ x: 0, y: 0 }), getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 25, width: 1440, height: 875 } }) };
  let yielded = 0;
  const overlay = createOverlay({ BrowserWindow: Panel, screen, ipcMain: { on: (name, callback) => { handlers[name] = callback; }, off() {} }, root: '/app', open: target => opened.push(target.approvalId), mac: true, isFocused: () => focused, yieldFront: () => { yielded++; }, now: () => clock });
  overlay.show({ kind: 'approval', title: 'Approval needed', projectId: 'shop', approvalId: 'a1' });
  // The window's focus takes the alert away first, then the press arrives.
  focused = true; overlay.hide(); clock = 50; handlers['overlay:open']({ sender: window.webContents });
  assert.deepEqual([opened, yielded], [['a1'], 0]);
  handlers['overlay:open']({ sender: window.webContents });
  assert.equal(opened.length, 1, 'Once.');
  // An alert's × gives the front back too.
  focused = false; overlay.show({ kind: 'approval', title: 'Approval needed', projectId: 'shop', approvalId: 'a2' });
  focused = true; overlay.hide(); clock = 100; handlers['overlay:dismiss']({ sender: window.webContents });
  assert.deepEqual([opened.length, yielded], [1, 1]);
  overlay.dispose();
});

test('the front goes back to the app behind Codeshi, and only when Codeshi is in front', async () => {
  assert.deepEqual(appOrder('ASN:0x0-0x2f3af38-"Codeshi": ASN:0x0-0x27af7ad-"ChatGPT": ASN:0x0-0x2b02b-"Finder":'), ['ASN:0x0-0x2f3af38', 'ASN:0x0-0x27af7ad', 'ASN:0x0-0x2b02b']);
  assert.deepEqual(appDetails('[ NULL ]  ASN:0x0-0x27af7ad: \n    bundle path="/Applications/ChatGPT.app"\n    pid = 81069 !cgsConnection'), { pid: 81069, path: '/Applications/ChatGPT.app' });
  assert.deepEqual(appDetails('    bundle path=[ NULL ] \n'), { pid: null, path: null });
  const info = { 'ASN:0x0-0x1': 'bundle path="/Applications/Codeshi.app"\n pid = 7 !', 'ASN:0x0-0x2': 'bundle path=[ NULL ]\n pid = 8 !', 'ASN:0x0-0x3': 'bundle path="/Applications/Notes.app"\n pid = 9 !' };
  const machine = front => { const calls = []; return { calls, execFile: (file, args, _options, done) => { calls.push([file.split('/').pop(), ...args].join(' ')); done(null, file.endsWith('open') ? '' : args[0] === 'front' ? `${front}:\n` : args[0] === 'visibleProcessList' ? 'ASN:0x0-0x1-"Codeshi": ASN:0x0-0x2-"Helper": ASN:0x0-0x3-"Notes":' : info[args[3]]); } }; };
  const ours = machine('ASN:0x0-0x1');
  assert.equal(await giveFrontBack({ pid: 7, execFile: ours.execFile, platform: 'darwin' }), true);
  assert.equal(ours.calls.at(-1), 'open /Applications/Notes.app', 'The first app behind it that can be opened.');
  const theirs = machine('ASN:0x0-0x3');
  assert.equal(await giveFrontBack({ pid: 7, execFile: theirs.execFile, platform: 'darwin' }), false);
  assert(!theirs.calls.some(call => call.startsWith('open')), 'Another app is in front already, so nothing is brought forward.');
  assert.equal(await giveFrontBack({ pid: 7, execFile: ours.execFile, platform: 'win32' }), false);
});

test('the panel announces alerts, but the pill is quiet: no announcement and no drop animation', () => {
  const page = fs.readFileSync(new URL('../desktop/overlay.html', import.meta.url), 'utf8');
  assert.match(page, /if \(pill\) alert\.removeAttribute\('role'\)/);
  assert.match(page, /#alert:not\(\[hidden\]\):not\(\[data-pill\]\) \{ animation: drop/);
  assert.match(page, /\[data-pill\]#alert \{[^}]*backdrop-filter: none/, 'Nothing to redraw while it stays on screen.');
});

// The panel's own script, run against a few stand-in elements, with what it tells the main process recorded.
function overlayPage() {
  const page = fs.readFileSync(new URL('../desktop/overlay.html', import.meta.url), 'utf8'), script = page.match(/<script>([\s\S]*?)<\/script>/)[1];
  const element = () => { const listeners = {}; return { listeners, hidden: true, dataset: {}, textContent: '', attributes: {}, classList: { items: new Set(), add(name) { this.items.add(name); }, remove(name) { this.items.delete(name); } },
    addEventListener: (name, callback) => { listeners[name] = callback; }, setAttribute(name, value) { this.attributes[name] = value; }, removeAttribute(name) { delete this.attributes[name]; }, setPointerCapture() {}, fire(name, event = {}) { listeners[name]?.({ button: 0, pointerId: 1, screenX: 0, screenY: 0, ...event }); } }; };
  const elements = { alert: element(), open: element(), dismiss: element(), title: element(), body: element() }, sent = [], frames = [];
  let onAlert = null, clock = 0;
  const relayOverlay = { onAlert: callback => { onAlert = callback; }, ...Object.fromEntries(['open', 'dismiss', 'press', 'move', 'place', 'release'].map(name => [name, (...args) => sent.push([name, ...args])])) };
  vm.runInNewContext(script, { window: { relayOverlay }, document: { getElementById: id => elements[id] }, Date: { now: () => clock }, Math, requestAnimationFrame: callback => { frames.push(callback); return frames.length; }, cancelAnimationFrame: () => { frames.length = 0; } });
  return { elements, sent, show: value => onAlert(value), frame: () => frames.splice(0).forEach(callback => callback()), tick: ms => { clock += ms; } };
}

test('the panel’s page: an alert acts on the press, and the pill opens when let go in place and is dragged when moved (#156)', () => {
  const page = overlayPage(), { open, dismiss, alert } = page.elements;
  page.show({ kind: 'approval', title: 'Approval needed', projectName: 'Shop' });
  assert.deepEqual([alert.attributes.role, 'pill' in alert.dataset], ['alert', false]);
  open.fire('pointerdown'); open.fire('click');
  assert.deepEqual(page.sent, [['open']], 'An alert acts on the press, once.');
  page.sent.length = 0; page.tick(5000);
  page.show({ kind: 'attention', title: 'Approval needed · Claude', body: 'payments-api', pill: true });
  assert.deepEqual([alert.attributes.role, alert.dataset.pill, alert.dataset.kind, open.attributes['aria-label']], [undefined, '', 'attention', 'Approval needed · Claude, payments-api. Open in Codeshi.']);
  // Let go in place: it opens, and the click after it does nothing more.
  open.fire('pointerdown', { screenX: 100, screenY: 50 }); open.fire('pointermove', { screenX: 102, screenY: 51 }); page.frame(); open.fire('pointerup'); open.fire('click');
  assert.deepEqual(page.sent, [['press'], ['open']]);
  // Moved: it follows, once a frame, and is placed where it's let go.
  page.sent.length = 0; page.tick(5000);
  open.fire('pointerdown', { screenX: 100, screenY: 50 }); open.fire('pointermove', { screenX: 130, screenY: 60 }); open.fire('pointermove', { screenX: 160, screenY: 90 });
  assert(alert.classList.items.has('dragging'));
  page.frame(); open.fire('pointerup', { screenX: 170, screenY: 95 }); open.fire('lostpointercapture'); open.fire('click');
  assert.deepEqual(page.sent, [['press'], ['move', 60, 40], ['place', 60, 40]]);
  assert(!alert.classList.items.has('dragging'));
  // A press the system took over lets go without opening; a click with no press, as from a screen reader, opens.
  page.sent.length = 0; page.tick(5000);
  open.fire('pointerdown'); open.fire('pointercancel'); page.tick(2000); open.fire('click'); dismiss.fire('pointerdown'); dismiss.fire('click');
  assert.deepEqual(page.sent, [['press'], ['release'], ['open'], ['dismiss']]);
  page.sent.length = 0; open.fire('pointerdown', { button: 2 });
  assert.deepEqual(page.sent, [], 'Only the main button.');
});
