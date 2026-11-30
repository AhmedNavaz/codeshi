import { alertDefaults } from '../src/alerts.mjs';
import { latestEdit } from '../src/activity-format.mjs';
import { runSteps, TESTS } from '../src/recap.mjs';
import { english } from '../src/i18n.mjs';

// Live status outside the window: a status item in the macOS menu bar (#13) or an icon in the Windows notification
// area (#74) and, on macOS when turned on, alerts near the top of the screen. They read the same run state as the
// page and the Dock badge, from the workspaces Codeshi has open; nothing here starts, answers or changes work, except Keep Awake when it is clicked. Like notifications,
// they never show commands, chat text or file paths, which anyone looking at the screen could read: an action is
// said in general words with a count. The state and the menu are built without Electron so they can be tested;
// desktop/main.mjs shows them. Their words come from `text`, the interface language (#27); English when not given.
const agents = { codex: 'Codex', claude: 'Claude', gemini: 'Gemini' };
const clip = (text, max) => { const value = String(text || '').replace(/\s+/g, ' ').trim(); return value.length > max ? `${value.slice(0, max - 1).trimEnd()}…` : value; };

// The latest edit in a workspace's running task, for the preview's toolbar (#102). Null when nothing is running there.
export function runningEdit(registry, projectId) {
  let entry = null; try { entry = registry.brokers.get(projectId); } catch { return null; }
  const broker = entry?.broker, c = broker?.running?.c, run = c?.activeRun;
  if (!run) return null;
  return latestEdit(c.messages.filter(message => message.runId === run.id).slice(-200), (broker.workspaces || []).map(String));
}

// What a run is doing, from its latest step, in general words: "Editing · 3 files changed", "Running tests".
export function currentAction(c, { t, tn } = english) {
  const run = c.activeRun;
  if (!run) return '';
  if (c.runs?.some(item => item.check?.status === 'running')) return t('Running the tests');
  const steps = c.messages?.filter(message => message.runId === run.id && message.role === 'activity') || [];
  const text = String(steps.at(-1)?.text || ''), changed = runSteps(steps).files.length;
  const tool = text.match(/^([A-Za-z_][\w-]*)\n(\{.*\})/);
  let input = {}; if (tool) try { input = JSON.parse(tool[2]); } catch { /* Only the tool's name is known. */ }
  if (text.startsWith('File changes:') || ['Edit', 'MultiEdit', 'Write', 'edit_file', 'write_file', 'NotebookEdit'].includes(tool?.[1])) return changed ? tn(changed, 'Editing · 1 file changed', 'Editing · {count} files changed') : t('Editing');
  if (text.startsWith('$ ') || tool?.[1] === 'Bash') return TESTS.test(text.startsWith('$ ') ? text.split('\n')[0] : String(input.command || '')) ? t('Running tests') : t('Running a command');
  if (['Read', 'read_file'].includes(tool?.[1])) return t('Reading files');
  if (['Grep', 'Glob', 'search_files'].includes(tool?.[1])) return t('Searching the project');
  if (['WebFetch', 'WebSearch', 'search_web'].includes(tool?.[1])) return t('Searching the web');
  return run.phase === 'starting' ? t('Starting') : changed ? tn(changed, 'Working · 1 file changed', 'Working · {count} files changed') : t('Working');
}

// One row for each workspace that is busy or needs the person, most urgent first: an approval, then failed tests, a
// retry or handoff to answer, then work in progress, a wait for a limit to reset and a paused queue. Quiet
// workspaces are left out.
export function statusSnapshot(registry, text = english) {
  const { t } = text;
  const names = new Map(registry.list().map(project => [project.id, project.name]));
  const rows = [];
  for (const [projectId, { broker }] of registry.brokers) {
    const c = broker.conversations.get(broker.mainConversationId) || [...broker.conversations.values()][0];
    if (!c) continue;
    const name = names.get(projectId) || t('Workspace'), running = broker.running?.c === c ? broker.running : null;
    const add = (kind, text, extra = {}) => rows.push({ projectId, name, kind, text, attention: ['approval', 'failed', 'offer'].includes(kind), ...extra });
    const approval = running && [...running.approvals.values()][0];
    // An agent's question waits like an approval, and says it is a question.
    if (approval) add('approval', approval.kind === 'question' ? agents[running.provider] ? t('{agent} has a question', { agent: agents[running.provider] }) : t('The agent has a question') : t('Approval needed · {agent}', { agent: agents[running.provider] || t('Agent') }), { approvalId: approval.id, agent: agents[running.provider], ...(approval.kind === 'question' ? { question: true } : {}) });
    else if (c.retryOffer && !running) add('offer', t('Tests failed · retry with {agent}?', { agent: agents[c.retryOffer.provider] }));
    else if (c.handoffOffer && running) add('offer', t('{agent} is at {percent}% · hand off?', { agent: agents[c.handoffOffer.from.provider], percent: Math.round(c.handoffOffer.from.usedPercent) }));
    else if (!running && c.lastRun?.check?.status === 'failed' && !c.resume) add('failed', t('Tests failed'));
    // A running row's key names its run, so the panel near the top of the screen can tell runs apart (#75).
    else if (running && c.activeRun) { const action = currentAction(c, text); add('running', `${agents[running.provider] || t('Agent')} · ${action}`, { agent: agents[running.provider], action, key: `run:${c.activeRun.id}` }); }
    else if (c.runs?.some(run => run.check?.status === 'running')) add('running', t('Running the tests'), { action: t('Running the tests'), key: `tests:${projectId}` });
    else if (c.resume) add('waiting', t('Waiting for a usage limit to reset'));
    else if (c.queue?.length && c.queuePaused) add('paused', text.tn(c.queue.length, 'Queue paused · 1 waiting', 'Queue paused · {count} waiting'));
    // A scheduled time waiting for its agent's usage limit to reset (#132).
    for (const wait of broker.schedules?.resets || []) add('waiting', t('Scheduled run waiting for {agent} to reset', { agent: agents[wait.provider] || t('Agent') }), { key: `schedule:${wait.id}` });
    // Tasks beside the main conversation (#88). Their approvals are answered in the window, where the task says what it's
    // asking: a row opens that task. A scheduled run says so, as it may have started while nobody was watching (#132).
    for (const { broker: lane, c: own, task } of broker.tasks?.lanes.values() || []) {
      const run = lane.running, asking = run && [...run.approvals.values()][0], scheduled = String(task.requestId || '').startsWith('schedule-');
      if (asking) add('approval', asking.kind === 'question'
        ? scheduled ? t('{folder}: scheduled run has a question', { folder: task.folderName }) : t('{folder}: has a question', { folder: task.folderName })
        : scheduled ? t('{folder}: scheduled run needs approval', { folder: task.folderName }) : t('{folder}: approval needed', { folder: task.folderName }), { approvalId: asking.id, taskId: task.id, ...(asking.kind === 'question' ? { question: true } : {}), ...(scheduled ? { scheduled: true } : {}) });
      else if (run && own?.activeRun) { const action = currentAction(own, text); add('running', `${task.folderName} · ${agents[run.provider] || t('Agent')} · ${action}`, { agent: agents[run.provider], action, key: `run:${own.activeRun.id}` }); }
      else if (task.worktree && task.status === 'complete') add('offer', t('{folder}: ready to merge', { folder: task.folderName }));
    }
  }
  const order = ['approval', 'failed', 'offer', 'running', 'waiting', 'paused'];
  rows.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || a.name.localeCompare(b.name));
  return { rows, attention: rows.filter(row => row.attention).length, running: rows.filter(row => row.kind === 'running').length };
}

// The words beside the icon: what needs the person, or what the one running agent is doing, or how many are working.
// While a Codeshi window is in front there are none: the window already shows it. The icon and its menu stay.
export function statusTitle({ rows, attention, running }, { t, tn } = english, { focused = false } = {}) {
  if (focused) return '';
  if (attention === 1) { const row = rows.find(item => item.attention); return row.kind === 'approval' ? row.question ? t('Question for you') : t('Approval needed') : row.kind === 'failed' ? t('Tests failed') : t('Needs you'); }
  if (attention > 1) return tn(attention, '1 needs you', '{count} need you');
  if (running === 1) { const row = rows.find(item => item.kind === 'running'); return clip(row.agent ? `${row.agent} · ${row.action}` : row.action, 32); }
  if (running > 1) return tn(running, '1 working', '{count} working');
  return '';
}

// Live progress in the panel near the top of the screen (#75). `track` remembers each run's words, so the pill can
// name the run whose step changed last; it starts from `progressTrack()` and is replaced by each new result.
export function progressTrack(previous = { texts: new Map(), latest: null }, snapshot) {
  const texts = new Map(); let latest = previous.latest;
  for (const row of snapshot?.rows || []) if (row.kind === 'running' && row.key) { texts.set(row.key, row.text); if (previous.texts.get(row.key) !== row.text) latest = row.key; }
  return { texts, latest: texts.has(latest) ? latest : null };
}

// The pill's one line, or null when nothing is running. One
// run reads like the menu bar ("Codex · Editing · 3 files changed") with its workspace; several give the count and
// the run whose step changed last ("2 working", "Shop: Codex · Editing").
export function progressLine(snapshot, latest, { t, tn } = english) {
  const running = (snapshot?.rows || []).filter(row => row.kind === 'running' && row.key);
  if (!running.length) return null;
  const row = running.find(item => item.key === latest) || running[0];
  if (running.length === 1) return { title: clip(row.text, 60), detail: clip(row.name, 40), projectId: row.projectId };
  return { title: tn(running.length, '1 working', '{count} working'), detail: clip(`${row.name}: ${row.text}`, 70), projectId: row.projectId };
}

// The pill's line (#156): what needs the person first, in the menu bar's words ("Approval needed · Codex" and the
// workspace, or "2 need you" and the first of them), then live progress as above. `skip` holds approvals whose alert
// was dismissed, so the pill doesn't bring back what was just put away. `target` is what a click opens: an
// approval's own request card, which is never answered from the pill, or else the workspace. `keys` name what needs
// the person, so a new one can bring back a pill hidden with its ×; a handoff offer's changing percentage isn't new.
const rowTarget = row => row.kind === 'approval' && row.approvalId ? { projectId: row.projectId, approvalId: row.approvalId, ...(row.taskId ? { taskId: row.taskId } : {}) } : { projectId: row.projectId };
const attentionKey = row => row.approvalId || `${row.kind}:${row.projectId}:${String(row.text).replace(/\d+/g, '#')}`;
export function pillLine(snapshot, latest, text = english, { skip = null } = {}) {
  const waiting = (snapshot?.rows || []).filter(row => row.attention && !(row.approvalId && skip?.has(row.approvalId)));
  if (waiting.length) {
    const [row] = waiting;
    const words = waiting.length === 1 ? { title: clip(row.text, 60), detail: clip(row.name, 40) } : { title: text.tn(waiting.length, '1 needs you', '{count} need you'), detail: clip(`${row.name}: ${row.text}`, 70) };
    return { kind: 'attention', ...words, projectId: row.projectId, target: rowTarget(row), keys: waiting.map(attentionKey) };
  }
  const line = progressLine(snapshot, latest, text);
  return line && { kind: 'progress', ...line, target: { projectId: line.projectId }, keys: [] };
}

// Where the pill goes on a display (#156). Its own place is centred under the menu bar on a Mac, as #75 had it, and
// on Windows centred just above the taskbar, clear of title bars, tabs and the notifications in the corner. Dragged
// elsewhere, it goes where it was last dropped on that display, kept inside it. `places` maps a display's id to the
// pill's offset from the top left of the display's work area, so it stays on that display if they're rearranged.
export const PILL_SNAP = 24;
export function pillHome(display, size, platform = process.platform) {
  if (platform !== 'win32') return overlayBounds(display, size);
  const area = display.workArea;
  return { x: Math.round(area.x + (area.width - size.width) / 2), y: Math.round(area.y + area.height - size.height - 8), width: size.width, height: size.height };
}
export function keepInside(bounds, area) {
  const x = Math.min(Math.max(bounds.x, area.x), area.x + area.width - bounds.width), y = Math.min(Math.max(bounds.y, area.y), area.y + area.height - bounds.height);
  return { x: Math.round(x), y: Math.round(y), width: bounds.width, height: bounds.height };
}
export function pillBounds(display, places, size, platform = process.platform) {
  const place = places?.[String(display.id)];
  return place ? keepInside({ x: display.workArea.x + place.x, y: display.workArea.y + place.y, ...size }, display.workArea) : pillHome(display, size, platform);
}
// A dragged pill dropped on a display: kept inside it, and back in its own place, forgetting the other, when dropped
// near there. Returns where it goes and the places to keep.
export function dropPill(display, bounds, places, size, platform = process.platform) {
  const area = display.workArea, home = pillHome(display, size, platform), inside = keepInside({ ...bounds, ...size }, area), next = { ...places }, id = String(display.id);
  if (Math.abs(inside.x - home.x) <= PILL_SNAP && Math.abs(inside.y - home.y) <= PILL_SNAP) { delete next[id]; return { bounds: home, places: next, home: true }; }
  next[id] = { x: inside.x - area.x, y: inside.y - area.y };
  return { bounds: inside, places: next, home: false };
}
// Places as read back from the file: whole-number offsets, for at most 16 displays. Anything else is left out.
export function readPlaces(value) {
  const places = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return places;
  for (const [id, place] of Object.entries(value)) {
    if (Object.keys(places).length >= 16) break;
    if (/^\d{1,12}$/.test(id) && place && Number.isInteger(place.x) && Number.isInteger(place.y) && Math.abs(place.x) <= 100000 && Math.abs(place.y) <= 100000) places[id] = { x: place.x, y: place.y };
  }
  return places;
}

// Windows shows no words beside a notification area icon (#74), so they go in its tooltip, after the app's name.
export function statusTooltip(snapshot, text = english) {
  const title = statusTitle(snapshot, text);
  return title ? `Codeshi — ${title}` : 'Codeshi';
}

// A left click on the Windows icon brings Codeshi forward. When exactly one thing needs the person it opens that
// workspace, or that approval's request card, which is never answered on the way; otherwise the window as it is.
export function statusClickTarget(snapshot) {
  const waiting = snapshot.rows.filter(row => row.attention);
  if (waiting.length !== 1) return null;
  const [row] = waiting;
  return row.kind === 'approval' && row.approvalId ? { projectId: row.projectId, approvalId: row.approvalId, ...(row.taskId ? { taskId: row.taskId } : {}) } : { projectId: row.projectId };
}

// Windows colours its taskbar apart from its apps, so the icon follows the taskbar's own setting, read from the
// output of `reg query …\Themes\Personalize /v SystemUsesLightTheme`. Unknown means dark, as Windows starts out.
export function taskbarIsLight(output) {
  return /SystemUsesLightTheme\s+REG_DWORD\s+0x0*1\b/i.test(String(output || ''));
}

export function statusMenu(snapshot, { platform = 'darwin', text = english, keepAwake = { enabled: false, active: false }, alerts = alertDefaults, setAlerts = () => {}, alertSettings = () => {}, open = () => {}, show = () => {}, setKeepAwake = () => {}, hide = () => {}, quit = () => {} } = {}) {
  const separator = { type: 'separator' }, mac = platform === 'darwin', { t, tn } = text;
  const summary = snapshot.rows.length ? [snapshot.attention ? tn(snapshot.attention, '1 needs you', '{count} need you') : '', snapshot.running ? tn(snapshot.running, '1 working', '{count} working') : ''].filter(Boolean).join(' · ') || t('Waiting') : t('Nothing running');
  // An approval opens its own request card; it is never answered from here.
  const rows = snapshot.rows.map(row => ({ label: `${row.name} — ${row.text}`, click: () => open(row.kind === 'approval' ? { projectId: row.projectId, approvalId: row.approvalId, ...(row.taskId ? { taskId: row.taskId } : {}) } : { projectId: row.projectId }) }));
  return [
    { label: summary, enabled: false },
    ...rows.length ? [separator, ...rows] : [],
    separator,
    { label: t('Open Codeshi'), click: show },
    { label: t('Keep Awake'), type: 'checkbox', checked: keepAwake.enabled, click: () => setKeepAwake(!keepAwake.enabled) },
    ...keepAwake.active ? [{ label: mac ? t('Keeping your Mac awake while agents work') : t('Keeping your PC awake while agents work'), enabled: false }] : [],
    // This menu belongs to the status item, so hiding it has its own item rather than a switch under Alerts.
    { label: t('Alerts'), submenu: alertMenu(alerts, { platform, text, statusItem: false, set: setAlerts, settings: alertSettings }) },
    { label: mac ? t('Hide from Menu Bar') : t('Hide from Notification Area'), click: hide },
    separator,
    { label: t('Quit Codeshi'), click: quit },
  ];
}

// The ways Codeshi alerts you while you are in another app, each on or off, for the Agent menu and the status
// item's menu. Alert Settings… chooses each way for each moment, and how banners show. Other systems have no Dock:
// the taskbar button flashes instead of the icon bouncing. Windows has its status in the notification area (#74).
export function alertMenu(preferences, { platform = 'darwin', text = english, statusItem = true, set = () => {}, settings = () => {} } = {}) {
  // A way is ticked when it tells you about at least one moment, as Settings shows it. Ticking a way that has no
  // moment left turns it on for all three.
  const { t } = text, mac = platform === 'darwin', windows = platform === 'win32', moments = ['attention', 'finished', 'stopped'];
  const way = (label, channel) => {
    const value = preferences[channel], some = moments.some(moment => value[moment]), checked = Boolean(value.on && some);
    return { label, type: 'checkbox', checked, click: () => set({ [channel]: checked ? { on: false } : { on: true, ...some ? {} : Object.fromEntries(moments.map(moment => [moment, true])) } }) };
  };
  // Live status after the alerts, as in Settings: the menu bar status and the status pill (#75, #156) both say what
  // agents are doing, quietly. The status item's own menu leaves its status out, as it has Hide from Menu Bar. On
  // Windows the pill is always over full-screen apps, so its one item turns both on or off (see pillPlacement).
  const pill = typeof preferences.progressPill === 'boolean', windowsPill = windows && pill && preferences.progressPill === true && preferences.pillOverFullScreen === true;
  const live = [
    ...(mac || windows) && statusItem ? [{ label: mac ? t('Status in the Menu Bar') : t('Status in the Notification Area'), type: 'checkbox', checked: preferences.statusItem, click: () => set({ statusItem: !preferences.statusItem }) }] : [],
    ...mac && pill ? [{ label: t('Status Pill'), type: 'checkbox', checked: preferences.progressPill, click: () => set({ progressPill: !preferences.progressPill }) }] : [],
    ...mac && pill && typeof preferences.pillOverFullScreen === 'boolean' ? [{ label: t('Pill Over Full-Screen Apps'), type: 'checkbox', checked: preferences.progressPill && preferences.pillOverFullScreen, enabled: preferences.progressPill, click: () => set({ pillOverFullScreen: !preferences.pillOverFullScreen }) }] : [],
    ...windows && pill && typeof preferences.pillOverFullScreen === 'boolean' ? [{ label: t('Status Pill'), type: 'checkbox', checked: windowsPill, click: () => set({ progressPill: !windowsPill, pillOverFullScreen: !windowsPill }) }] : [],
  ];
  return [
    way(t('Banners'), 'banner'),
    way(t('Sounds'), 'sound'),
    way(mac ? t('Bounce the Dock Icon') : t('Flash the Taskbar Button'), 'bounce'),
    ...mac ? [way(t('Badge on the Dock Icon'), 'badge')] : [],
    ...live.length ? [{ type: 'separator' }, ...live] : [],
    { type: 'separator' },
    { label: t('Alert Settings…'), click: settings },
  ];
}

// The overlay sits centred under the menu bar of the display the pointer is on, clear of the notch.
export function overlayBounds(display, { width = 420, height = 88 } = {}) {
  const area = display.workArea;
  return { x: Math.round(area.x + (area.width - width) / 2), y: Math.round(area.y + 8), width, height };
}
