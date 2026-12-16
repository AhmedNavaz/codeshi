(() => {
  'use strict';
  // The Devices tab: iOS simulators, Android emulators and phones connected with USB debugging, in a tab of the
  // workspace. It lists them, starts and shuts them down, shows a running one's screen in the tab (pictures taken a few
  // times a second, src/device-routes.mjs), passes taps, swipes, typing and the device's buttons to it, and puts a
  // picture of it in the message box. Run app works out the command that builds this folder's app and opens it on the
  // device (Flutter, Expo, React Native, Capacitor, Xcode or Gradle), lets the person change it, and types it into a new
  // terminal of the workspace, so it runs as their own command. iOS taps need Meta's idb on the Mac; pictures don't.
  const $ = id => document.getElementById(id), api = window.relayUI, button = $('status-devices');
  if (!api || !window.relayTabs || !button) return;
  const TAB = 'devices', FRAME_GAP = 250, LIST_EVERY = 5000, BOOT_WAIT = 180_000;
  const el = (tag, className, text) => { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; };
  const press = (label, action, className = 'secondary-button') => { const node = el('button', className, label); node.type = 'button'; node.addEventListener('click', action); return node; };
  const currentProject = () => api.getState().projectId;
  const store = { get: key => { try { return localStorage.getItem(key); } catch { return null; } }, set: (key, value) => { try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch { /* Kept for this window only. */ } } };

  // A view for each workspace, as each workspace has its own tabs; the devices are the computer's.
  const panels = new Map();
  function createPanel(pid) {
  const projectId = () => pid;
  const project = () => api.getState().projects?.find(item => item.id === pid) || null;
  const view = el('section', 'devices-view'); view.setAttribute('aria-label', 'Devices');
  const side = el('aside', 'devices-side'), sideHead = el('header', 'devices-side-head'), listNode = el('div', 'devices-list'), tools = el('div', 'devices-tools');
  const refresh = press('', () => load(true), 'icon-button devices-refresh'); refresh.setAttribute('aria-label', 'Refresh devices'); refresh.title = 'Refresh devices';
  refresh.innerHTML = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7"/></svg>';
  sideHead.append(el('span', 'devices-title', 'Devices'), refresh); listNode.setAttribute('role', 'listbox'); listNode.setAttribute('aria-label', 'Simulators and emulators');
  side.append(sideHead, listNode, tools);
  const main = el('div', 'devices-main');
  const bar = el('header', 'devices-bar'), heading = el('div', 'devices-heading'), nameNode = el('span', 'devices-name'), metaNode = el('span', 'devices-meta'), actions = el('div', 'devices-actions');
  heading.append(nameNode, metaNode); bar.append(heading, actions);
  const runRow = el('div', 'devices-run'), folderSelect = el('select', 'field devices-folder'), commandInput = el('input', 'field devices-command'), runButton = press('Run app', () => runApp(), 'primary-button devices-run-button'), resetCommand = press('Reset', () => { store.set(commandKey(), null); loadCommand(); }, 'text-link devices-reset');
  folderSelect.setAttribute('aria-label', 'Folder to run'); commandInput.setAttribute('aria-label', 'Command that runs your app on this device'); commandInput.spellcheck = false; commandInput.autocomplete = 'off';
  const runNote = el('p', 'devices-note'); runNote.setAttribute('role', 'status');
  runRow.append(folderSelect, commandInput, resetCommand, runButton);
  const stage = el('div', 'devices-stage'), screen = el('img', 'devices-screen'), empty = el('p', 'devices-empty');
  screen.alt = ''; screen.draggable = false; screen.tabIndex = 0; screen.hidden = true; stage.append(screen, empty);
  const controls = el('div', 'devices-controls'), typeInput = el('input', 'field devices-type'), linkInput = el('input', 'field devices-link');
  typeInput.placeholder = 'Type into the device…'; typeInput.setAttribute('aria-label', 'Text to type into the device');
  linkInput.placeholder = 'https://… or myapp://…'; linkInput.setAttribute('aria-label', 'Link to open on the device');
  const message = el('p', 'devices-message'); message.setAttribute('role', 'status'); message.hidden = true;
  main.append(bar, runRow, runNote, message, stage, controls);
  view.append(side, main);

  let devices = [], toolState = {}, selected = store.get('codeshi:devices:selected') || '', listTimer = null, frameTimer = null, frameHash = '', frameData = null, frameFor = '', loading = false, framing = false, busy = new Set(), open = false, waiting = null;
  const device = () => devices.find(item => item.id === selected) || null;
  const visible = () => open && window.relayTabs.isVisible(TAB, pid) && document.visibilityState !== 'hidden';
  const say = (text, kind = '') => { message.textContent = text || ''; message.hidden = !text; message.dataset.kind = kind; };
  const commandKey = (id = projectId(), folderId = folderSelect.value, deviceId = selected) => `codeshi:devices:command:${id}:${folderId}:${deviceId}`;

  function stateLabel(item) { return { booted: item.kind === 'device' ? 'Connected' : 'Running', booting: 'Starting…', stopping: 'Shutting down…', shutdown: 'Off' }[item.state] || item.state; }
  function renderList() {
    const groups = [['ios', 'simulator', 'iOS simulators'], ['android', 'emulator', 'Android emulators'], ['android', 'device', 'Connected phones']];
    const nodes = [];
    for (const [platform, kind, title] of groups) {
      const items = devices.filter(item => item.platform === platform && item.kind === kind);
      if (!items.length) continue;
      nodes.push(el('h3', 'devices-group', title));
      for (const item of items) {
        const row = el('button', 'devices-row'); row.type = 'button'; row.setAttribute('role', 'option'); row.setAttribute('aria-selected', String(item.id === selected)); row.dataset.state = item.state; row.dataset.id = item.id;
        const dot = el('span', 'devices-dot'); dot.setAttribute('aria-hidden', 'true');
        const text = el('span', 'devices-row-text'); text.append(el('span', 'devices-row-name', item.name), el('span', 'devices-row-meta', [item.os, stateLabel(item)].filter(Boolean).join(' · ')));
        row.append(dot, text); row.addEventListener('click', () => choose(item.id));
        row.addEventListener('dblclick', () => { if (item.state === 'shutdown') boot(item); });
        nodes.push(row);
      }
    }
    if (!nodes.length && !loading) nodes.push(el('p', 'devices-none', 'No simulators or emulators found.'));
    listNode.replaceChildren(...nodes);
    const notes = [];
    if (toolState.platform === 'darwin' && !toolState.xcode) notes.push('Install Xcode for iOS simulators.');
    if (!toolState.emulator && !toolState.adb) notes.push('Install Android Studio for Android emulators.');
    else if (!toolState.emulator) notes.push('Android Studio’s emulator wasn’t found, so AVDs can’t be started here. Running ones still show.');
    if (toolState.xcode && !toolState.idb) notes.push('iOS taps and typing need idb: brew install idb-companion, then pip install fb-idb.');
    tools.replaceChildren(...notes.map(text => el('p', 'devices-tool-note', text)));
  }
  function renderDetail() {
    const item = device(), on = Boolean(item), running = item?.state === 'booted';
    nameNode.textContent = item ? item.name : 'Choose a device';
    metaNode.textContent = item ? [item.os, stateLabel(item)].filter(Boolean).join(' · ') : '';
    actions.replaceChildren();
    if (item) {
      if (item.state === 'shutdown') actions.append(press('Start', () => boot(item)));
      if (running && item.kind !== 'device') actions.append(press('Shut down', () => shutdown(item)));
      if (running && item.platform === 'ios') actions.append(press('Show window', () => post('/api/devices/window', { id: item.id }).catch(error => say(error.message, 'error'))));
      for (const node of actions.children) node.disabled = busy.has(item.id);
    }
    runRow.hidden = !on; runNote.hidden = !on || !runNote.textContent;
    runButton.disabled = !on || busy.has(item?.id) || !commandInput.value.trim();
    resetCommand.hidden = !store.get(commandKey());
    controls.hidden = !running; controls.replaceChildren();
    if (running) {
      const can = item.taps;
      if (item.platform === 'android') controls.append(press('Back', () => input({ action: 'key', key: 'back' })));
      if (item.platform === 'android' || can) controls.append(press('Home', () => input(item.platform === 'android' ? { action: 'key', key: 'home' } : { action: 'home' })));
      const dark = press('Dark', () => { const next = dark.getAttribute('aria-pressed') !== 'true'; dark.setAttribute('aria-pressed', String(next)); input({ action: 'appearance', dark: next }); });
      dark.setAttribute('aria-pressed', 'false'); dark.title = 'Switch the device between light and dark appearance';
      controls.append(dark);
      if (item.platform === 'android' || can) controls.append(typeInput);
      controls.append(linkInput, press('Add to message', () => toMessage(), 'secondary-button devices-capture'));
    }
    screen.classList.toggle('devices-screen-taps', Boolean(running && item.taps));
    screen.setAttribute('aria-label', running ? `${item.name} screen${item.taps ? '. Click to tap, drag to swipe.' : ''}` : '');
    if (!running) { screen.hidden = true; frameData = null; frameHash = ''; }
    empty.hidden = running && !screen.hidden;
    empty.textContent = !item ? (devices.length ? 'Choose a simulator or emulator.' : loading ? 'Looking for devices…' : 'No simulators or emulators found.')
      : item.state === 'shutdown' ? 'This device is off. Start it, or choose Run app to start it and run your app.'
      : item.state === 'booting' ? 'Starting… An emulator can take a minute.' : item.state === 'stopping' ? 'Shutting down…' : 'Loading the screen…';
  }
  function renderFolders() {
    const folders = project()?.folders || [], current = folderSelect.value || store.get(`codeshi:devices:folder:${projectId()}`) || '';
    folderSelect.replaceChildren(...folders.map(folder => { const option = el('option', '', folder.name || folder.path); option.value = folder.id; return option; }));
    folderSelect.value = folders.some(folder => folder.id === current) ? current : folders[0]?.id || '';
    folderSelect.hidden = folders.length < 2;
  }
  function render() { renderList(); renderDetail(); }

  async function post(path, body) { return api.api(path, { method: 'POST', body: JSON.stringify(body) }, null); }
  async function load(manual = false) {
    if (loading) return;
    loading = true; if (manual) refresh.disabled = true;
    try {
      const result = await api.api('/api/devices', {}, null);
      devices = Array.isArray(result.devices) ? result.devices : []; toolState = { ...(result.tools || {}), platform: result.platform };
      if (selected && !devices.some(item => item.id === selected)) {
        // A started emulator comes back under its running id; follow it.
        const avd = selected.startsWith('avd:') ? selected.slice(4) : null, now = avd && devices.find(item => item.avd === avd);
        selected = now ? now.id : '';
      }
      if (!selected) selected = (devices.find(item => item.state === 'booted') || devices[0])?.id || '';
      store.set('codeshi:devices:selected', selected || null);
    } catch (error) { say(error.message, 'error'); }
    finally { loading = false; refresh.disabled = false; }
    render(); schedule(); frames();
    if (selected && !commandInput.value && !commandInput.matches(':focus')) loadCommand();
  }
  function schedule() {
    clearTimeout(listTimer);
    if (!open) return;
    listTimer = setTimeout(() => { if (visible()) load(); else schedule(); }, devices.some(item => ['booting', 'stopping'].includes(item.state)) ? 2000 : LIST_EVERY);
  }
  function choose(id) {
    if (id === selected) return;
    selected = id; store.set('codeshi:devices:selected', id); frameHash = ''; frameData = null; screen.hidden = true; say('');
    commandInput.value = ''; runNote.textContent = ''; render(); loadCommand(); frames();
  }

  // The screen: a new picture as soon as the last one has arrived, and only while the tab is in front.
  function frames() {
    clearTimeout(frameTimer);
    const item = device();
    if (!visible() || item?.state !== 'booted' || framing) return;
    frameTimer = setTimeout(frame, frameFor === item.id && frameData ? FRAME_GAP : 0);
  }
  async function frame() {
    const item = device();
    if (!visible() || item?.state !== 'booted' || framing) return;
    framing = true;
    try {
      const result = await api.api(`/api/devices/screen?id=${encodeURIComponent(item.id)}${frameFor === item.id && frameHash ? `&since=${frameHash}` : ''}`, {}, null);
      if (item.id !== selected) return;
      if (!result.same) { frameData = result.image; frameHash = result.hash; frameFor = item.id; screen.src = `data:${result.mime || 'image/jpeg'};base64,${result.image}`; }
      if (screen.hidden) { screen.hidden = false; renderDetail(); }
      if (message.dataset.kind === 'screen') say('');
    } catch (error) { if (item.id === selected) say(error.message, 'screen'); await new Promise(resolve => setTimeout(resolve, 1500)); }
    finally { framing = false; frames(); }
  }
  async function input(action) {
    const item = device(); if (!item) return;
    try { await post('/api/devices/input', { id: item.id, ...action }); frameHash = ''; frames(); }
    catch (error) { say(error.message, 'error'); }
  }
  // Click to tap and drag to swipe, as fractions of the picture, which the server turns into the device's own points.
  let downAt = null;
  screen.addEventListener('pointerdown', event => { if (event.button !== 0 || !device()?.taps) return; event.preventDefault(); screen.focus(); downAt = place(event); screen.setPointerCapture?.(event.pointerId); });
  screen.addEventListener('pointerup', event => {
    if (!downAt) return;
    const from = downAt, to = place(event); downAt = null;
    const moved = Math.hypot((to.fx - from.fx) * screen.clientWidth, (to.fy - from.fy) * screen.clientHeight) > 10;
    input(moved ? { action: 'swipe', fx: from.fx, fy: from.fy, tx: to.fx, ty: to.fy } : { action: 'tap', fx: from.fx, fy: from.fy });
  });
  screen.addEventListener('pointercancel', () => { downAt = null; });
  function place(event) { const box = screen.getBoundingClientRect(); return { fx: Math.min(1, Math.max(0, (event.clientX - box.left) / (box.width || 1))), fy: Math.min(1, Math.max(0, (event.clientY - box.top) / (box.height || 1))) }; }
  typeInput.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault(); const text = typeInput.value; if (!text) return;
    typeInput.value = ''; input({ action: 'type', text }).then(() => { if (device()?.platform === 'android') input({ action: 'key', key: 'enter' }); });
  });
  linkInput.addEventListener('keydown', event => { if (event.key !== 'Enter' || event.isComposing) return; event.preventDefault(); const url = linkInput.value.trim(); if (url) input({ action: 'open', url }).then(() => { if (!message.textContent) linkInput.value = ''; }); });

  async function toMessage() {
    const item = device();
    if (!frameData || !item) { say('The screen hasn’t loaded yet.', 'error'); return; }
    const name = `${item.name.replace(/[^\w.-]+/g, '-')}-${new Date().toISOString().slice(11, 19).replace(/:/g, '')}.jpg`;
    await window.relayFiles?.addSnapshots?.([{ name, data: frameData }], projectId());
    api.announce?.(`A picture of ${item.name} is attached to your message.`);
  }

  async function boot(item) {
    if (busy.has(item.id)) return false;
    busy.add(item.id); say(''); renderDetail();
    try { await post('/api/devices/boot', { id: item.id }); await load(); return true; }
    catch (error) { say(error.message, 'error'); return false; }
    finally { busy.delete(item.id); renderDetail(); }
  }
  async function shutdown(item) {
    busy.add(item.id); renderDetail();
    try { await post('/api/devices/shutdown', { id: item.id }); await load(); }
    catch (error) { say(error.message, 'error'); }
    finally { busy.delete(item.id); renderDetail(); }
  }
  // Waits for the chosen device to be running, following an emulator to its running id.
  async function untilRunning() {
    const started = Date.now();
    while (Date.now() - started < BOOT_WAIT) {
      if (waiting?.cancelled) return null;
      await load();
      if (device()?.state === 'booted') return device();
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
    return null;
  }

  async function loadCommand() {
    const item = device(), id = projectId(), folderId = folderSelect.value;
    if (!item || !id) return;
    const saved = store.get(commandKey(id, folderId, item.id));
    if (saved) { commandInput.value = saved; runNote.textContent = 'Your own command for this device.'; renderDetail(); return; }
    try {
      const result = await api.api(`/api/devices/run?projectId=${encodeURIComponent(id)}&folderId=${encodeURIComponent(folderId)}&id=${encodeURIComponent(item.id)}`, {}, null);
      if (item.id !== selected || id !== projectId()) return;
      commandInput.value = result.command || '';
      runNote.textContent = [result.label ? `${result.label} project${result.folder ? ` in ${result.folder}/` : ''}.` : '', result.note || ''].filter(Boolean).join(' ');
    } catch (error) { runNote.textContent = error.message; }
    renderDetail();
  }
  commandInput.addEventListener('input', () => { store.set(commandKey(), commandInput.value.trim() || null); runButton.disabled = !commandInput.value.trim(); resetCommand.hidden = !commandInput.value.trim(); });
  commandInput.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); runApp(); } });
  folderSelect.addEventListener('change', () => { store.set(`codeshi:devices:folder:${projectId()}`, folderSelect.value); commandInput.value = ''; loadCommand(); });

  async function runApp() {
    let item = device();
    const id = projectId(), folderId = folderSelect.value;
    if (!item || !id || !folderId || busy.has(item.id)) return;
    const custom = Boolean(store.get(commandKey(id, folderId, item.id)));
    if (item.state !== 'booted') {
      if (item.state === 'shutdown' && !await boot(item)) return;
      say(`Starting ${item.name}…`); waiting = { cancelled: false };
      item = await untilRunning(); waiting = null;
      if (!item) { say('The device didn’t start in time. Start it, then choose Run app again.', 'error'); return; }
      // The command can name the running emulator only now.
      if (!custom) await loadCommand();
    }
    const command = commandInput.value.trim();
    if (!command) { say(runNote.textContent || 'Type the command that runs your app.', 'error'); commandInput.focus(); return; }
    if (!window.relayTerminal?.run) { say('The terminal isn’t available.', 'error'); return; }
    say('');
    const started = await window.relayTerminal.run(folderId, command);
    if (!started) return;
    // The build's output is in its own terminal tab; the device stays in front to show the app.
    window.relayTabs.select(TAB, { projectId: pid, focus: false });
    say('Running in a terminal tab. Its output shows there; the app appears here when it’s built.');
  }

  const spec = () => ({ id: TAB, projectId: pid, kind: 'devices', title: 'Devices', element: view, renamable: false, state: 'stopped', restore: {},
    onSelect: () => { renderFolders(); load(); },
    onClose: () => { if (waiting) waiting.cancelled = true; open = false; clearTimeout(listTimer); clearTimeout(frameTimer); panels.delete(pid); return true; } });
  function register() { open = true; renderFolders(); window.relayTabs.upsert(spec()); }
  return { register, wake: () => { if (visible()) { frames(); schedule(); } else clearTimeout(frameTimer); }, visible };
  }

  const panelFor = id => { if (!panels.has(id)) panels.set(id, createPanel(id)); return panels.get(id); };
  function show() {
    const id = currentProject();
    if (!id) return;
    panelFor(id).register();
    window.relayTabs.select(TAB);
  }
  const pressed = () => button.setAttribute('aria-pressed', String(Boolean(currentProject()) && window.relayTabs.isVisible(TAB)));
  button.addEventListener('click', () => { if (window.relayTabs.isVisible(TAB)) window.relayTabs.showChat(); else show(); });
  // The tab comes back with the workspace, as other tabs do.
  function restore() {
    const id = currentProject();
    button.disabled = !id; pressed();
    if (id && !panels.has(id) && window.relayTabs.getSaved(id, 'devices').length) panelFor(id).register();
  }
  window.addEventListener('relay-state', restore);
  window.addEventListener('relay-tabs', () => { pressed(); for (const panel of panels.values()) panel.wake(); });
  document.addEventListener('visibilitychange', () => { for (const panel of panels.values()) panel.wake(); });
  restore();
  window.relayDevices = { show };
})();
