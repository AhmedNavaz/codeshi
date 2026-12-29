(() => {
  'use strict';
  // Devices: iOS simulators, Android emulators and phones connected with USB debugging. One list and one target device
  // are shared by the three places that show them, so there is one way to run an app on a device:
  // - Run in the sidebar (#run-device), as in an editor's Run view: a Run button beside the target device. It works out
  //   the command that builds the workspace's app and opens it on the target (Flutter, Expo, React Native, Capacitor,
  //   Xcode or Gradle), lets the person change it, starts the device if it's off, types the command into a new terminal
  //   of the workspace, so it runs as their own command, and then shows the device's screen.
  // - The Devices tab: the device itself. It lists the devices, starts and shuts them down, shows a running one's screen
  //   (pictures a few times a second, src/device-routes.mjs), passes taps, swipes, typing and the device's buttons to it,
  //   and puts a picture of it in the message box. Choosing a device there makes it Run's target.
  // - The status bar names the target device when the workspace has an app to run on it.
  // iOS taps need Meta's idb on the Mac; pictures don't.
  const $ = id => document.getElementById(id), api = window.relayUI, button = $('status-devices'), buttonLabel = $('status-devices-label');
  if (!api || !window.relayTabs || !button) return;
  const TAB = 'devices', FRAME_GAP = 250, LIST_EVERY = 5000, BOOT_WAIT = 180_000;
  const el = (tag, className, text) => { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; };
  const press = (label, action, className = 'secondary-button') => { const node = el('button', className, label); node.type = 'button'; node.addEventListener('click', action); return node; };
  const currentProject = () => api.getState().projectId;
  const store = { get: key => { try { return localStorage.getItem(key); } catch { return null; } }, set: (key, value) => { try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch { /* Kept for this window only. */ } } };
  const post = (path, body) => api.api(path, { method: 'POST', body: JSON.stringify(body) }, null);
  const stateLabel = item => ({ booted: item.kind === 'device' ? 'Connected' : 'Running', booting: 'Starting…', stopping: 'Shutting down…', shutdown: 'Off' }[item.state] || item.state);
  const GROUPS = [['ios', 'simulator', 'iOS simulators'], ['android', 'emulator', 'Android emulators'], ['android', 'device', 'Connected phones']];
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

  // ---- The computer's devices and the target, for every workspace and both views.
  const hub = (() => {
    let devices = [], tools = {}, target = store.get('codeshi:devices:selected') || '', targetAvd = null, loading = null, loaded = false, timer = null, error = '';
    const busy = new Set(), listeners = new Set(), watchers = new Set();
    const find = id => devices.find(item => item.id === id) || null;
    const emit = () => { for (const listener of listeners) listener(); };
    const remember = () => { const item = find(target); store.set('codeshi:devices:selected', target || null); if (item) { targetAvd = item.avd || null; store.set('codeshi:devices:selected-name', item.name); } };
    function load() {
      if (loading) return loading;
      loading = (async () => {
        try {
          const result = await api.api('/api/devices', {}, null);
          devices = Array.isArray(result.devices) ? result.devices : []; tools = { ...(result.tools || {}), platform: result.platform }; error = ''; loaded = true;
          if (target && !find(target)) {
            // A started emulator comes back under its running id, and a stopped one under its name; follow it.
            const avd = target.startsWith('avd:') ? target.slice(4) : targetAvd, now = avd && devices.find(item => item.avd === avd);
            target = now ? now.id : '';
          }
          if (!target) target = (devices.find(item => item.state === 'booted') || devices[0])?.id || '';
          remember();
        } catch (failure) { error = failure.message; }
        finally { loading = null; }
        emit(); schedule();
      })();
      return loading;
    }
    // The list stays fresh only while Run or a Devices tab shows it.
    function schedule() {
      clearTimeout(timer);
      timer = setTimeout(() => { if (document.visibilityState !== 'hidden' && [...watchers].some(wanted => wanted())) load(); else schedule(); }, devices.some(item => ['booting', 'stopping'].includes(item.state)) ? 2000 : LIST_EVERY);
    }
    function setTarget(id) { if (id === target) return; target = id; remember(); emit(); }
    async function act(item, path) {
      if (busy.has(item.id)) return false;
      busy.add(item.id); emit();
      try { await post(path, { id: item.id }); await load(); return true; }
      finally { busy.delete(item.id); emit(); }
    }
    // Waits for the target to be running, following an emulator to its running id.
    async function untilRunning(token) {
      const started = Date.now();
      while (Date.now() - started < BOOT_WAIT) {
        if (token?.cancelled) return null;
        await load();
        if (find(target)?.state === 'booted') return find(target);
        await wait(2000);
      }
      return null;
    }
    schedule();
    return { list: () => devices, tools: () => tools, error: () => error, loaded: () => loaded, loading: () => Boolean(loading), target: () => find(target), targetId: () => target,
      setTarget, load, untilRunning, boot: item => act(item, '/api/devices/boot'), shutdown: item => act(item, '/api/devices/shutdown'), busy: id => busy.has(id),
      on: listener => listeners.add(listener), watch: wanted => watchers.add(wanted) };
  })();
  const toolNotes = () => {
    const state = hub.tools(), notes = [];
    if (state.platform === 'darwin' && !state.xcode) notes.push('Install Xcode for iOS simulators.');
    if (!state.emulator && !state.adb) notes.push('Install Android Studio for Android emulators.');
    else if (!state.emulator) notes.push('Android Studio’s emulator wasn’t found, so AVDs can’t be started here. Running ones still show.');
    if (state.xcode && !state.idb) notes.push('iOS taps and typing need idb: brew install idb-companion, then pip install fb-idb.');
    return notes;
  };

  // ---- Which folder of the workspace holds an app to run on a device, and the command for the target.
  const apps = new Map(), commands = new Map();
  const appScope = (pid = currentProject()) => `${pid}:${api.sidebarLevel?.() === 'folder' ? api.selectedFolderId?.() || '' : ''}`;
  const pinKey = pid => `codeshi:devices:pin:${pid}`;
  const commandKey = (pid, folderId, deviceId) => `codeshi:devices:command:${pid}:${folderId}:${deviceId}`;
  function appFor(pid = currentProject()) {
    if (!pid) return null;
    const scope = appScope(pid), known = apps.get(scope);
    if (known !== undefined) return known instanceof Promise ? null : known;
    const folderId = scope.slice(pid.length + 1);
    apps.set(scope, api.api(`/api/devices/app?projectId=${encodeURIComponent(pid)}&folderId=${encodeURIComponent(folderId)}`, {}, null)
      .then(result => { apps.set(scope, result.app || null); }, () => { apps.set(scope, null); })
      .finally(() => { renderCard(); renderStatus(); }));
    return null;
  }
  // The folder Run on device builds in: the app's, or, for a command the person typed, the folder Run shows.
  function runFolder(pid, app) {
    if (app) return app.folderId;
    const folders = api.getState().projects?.find(item => item.id === pid)?.folders || [];
    return (api.sidebarLevel?.() === 'folder' && folders.find(folder => folder.id === api.selectedFolderId?.())?.id) || folders[0]?.id || '';
  }
  async function commandFor(pid, folderId, item, fresh = false) {
    const saved = store.get(commandKey(pid, folderId, item.id));
    if (saved) return { command: saved, custom: true };
    const key = `${pid}:${folderId}:${item.id}:${item.state}`;
    if (!fresh && commands.has(key)) return commands.get(key);
    const result = await api.api(`/api/devices/run?projectId=${encodeURIComponent(pid)}&folderId=${encodeURIComponent(folderId)}&id=${encodeURIComponent(item.id)}`, {}, null);
    const value = { command: result.command || '', note: result.note || '', custom: false };
    commands.set(key, value);
    return value;
  }

  // ---- Run in the sidebar: Run beside the target device, and the command it types.
  const host = $('run-device');
  const card = el('section', 'flow-card flow-panel run-device-card'), cardHead = el('header', 'flow-panel-head'), cardIcon = el('i', 'flow-panel-icon'), cardTitle = el('h3', 'flow-panel-title', 'Run on device');
  const cardState = el('span', 'flow-panel-state'), cardTools = el('span', 'flow-panel-tools'), cardBody = el('div', 'flow-panel-body');
  card.dataset.card = 'device'; cardTitle.id = 'run-device-title'; card.setAttribute('aria-labelledby', cardTitle.id); cardIcon.setAttribute('aria-hidden', 'true');
  cardHead.append(cardIcon, cardTitle, cardState, cardTools); card.append(cardHead, cardBody);
  const screenButton = press('Screen', () => showScreen(true), 'project-review-map-btn'); screenButton.title = 'Show the device’s screen in a tab, where you can tap and type';
  const hideButton = press('Hide', () => { store.set(pinKey(currentProject()), null); renderCard(); }, 'project-review-map-btn'); hideButton.title = 'Hide Run on device for this workspace';
  cardTools.append(screenButton, hideButton);
  const launch = el('div', 'project-review-launch');
  const runButton = press('', () => runOnDevice(), 'flow-action flow-action-primary'); runButton.dataset.action = 'start';
  const stopWaiting = press('Cancel', () => { if (waiting) waiting.cancelled = true; }, 'flow-action project-review-stop-btn'); stopWaiting.dataset.action = 'stop';
  const pickLabel = el('label', 'project-review-profile'), pick = el('select');
  pick.setAttribute('aria-label', 'Device to run on');
  pickLabel.append(pick); launch.append(runButton, stopWaiting, pickLabel);
  const line = el('div', 'run-device-command'), code = el('code', 'run-device-code'), commandInput = el('input', 'run-device-input');
  const editButton = press('', () => editCommand(), 'icon-button run-device-icon'); editButton.dataset.icon = 'edit'; editButton.setAttribute('aria-label', 'Edit the command'); editButton.title = 'Edit the command';
  const resetButton = press('Reset', () => resetCommand(), 'text-link run-device-reset'); resetButton.title = 'Go back to the command Codeshi works out';
  commandInput.spellcheck = false; commandInput.autocomplete = 'off'; commandInput.setAttribute('aria-label', 'Command that runs your app on the device'); commandInput.placeholder = 'Command that runs your app';
  line.append(code, commandInput, resetButton, editButton);
  const note = el('p', 'project-review-hint run-device-note'), cardMessage = el('p', 'run-device-message'); cardMessage.setAttribute('role', 'status');
  cardBody.append(launch, line, note, cardMessage);
  if (host) host.append(card);

  let waiting = null, editing = false, shownCommand = { command: '', note: '', custom: false }, commandFetch = '', pickSignature = '', cardSay = { text: '', kind: '' };
  const cardShown = () => Boolean(host && !host.hidden && host.offsetParent);
  const sayCard = (text, kind = '') => { cardSay = { text: text || '', kind }; cardMessage.textContent = cardSay.text; cardMessage.hidden = !cardSay.text; cardMessage.dataset.kind = kind; };
  sayCard('');

  function renderPick() {
    const list = hub.list(), selected = hub.targetId();
    const signature = JSON.stringify([selected, list.map(item => [item.id, item.name, item.state]), hub.loaded()]);
    if (signature === pickSignature) return; pickSignature = signature;
    const nodes = [];
    for (const [platform, kind, title] of GROUPS) {
      const items = list.filter(item => item.platform === platform && item.kind === kind);
      if (!items.length) continue;
      const group = el('optgroup'); group.label = title;
      for (const item of items) {
        const option = el('option', '', item.state === 'booted' ? item.name : `${item.name} (${stateLabel(item)})`);
        option.value = item.id; option.title = [item.os, stateLabel(item)].filter(Boolean).join(' · ');
        group.append(option);
      }
      nodes.push(group);
    }
    if (!nodes.length) { const option = el('option', '', hub.loaded() ? 'No devices found' : 'Looking for devices…'); option.value = ''; nodes.push(option); }
    pick.replaceChildren(...nodes);
    pick.value = list.some(item => item.id === selected) ? selected : '';
  }
  async function refreshCommand() {
    const pid = currentProject(), app = appFor(pid), item = hub.target();
    if (!pid || !item) { shownCommand = { command: '', note: '', custom: false }; return; }
    const folderId = runFolder(pid, app), key = `${pid}:${folderId}:${item.id}:${item.state}:${Boolean(app)}`;
    if (commandFetch === key) return; commandFetch = key;
    if (!app) { shownCommand = { command: store.get(commandKey(pid, folderId, item.id)) || '', note: '', custom: true }; renderCard(); return; }
    try { shownCommand = await commandFor(pid, folderId, item); }
    catch (failure) { shownCommand = { command: '', note: failure.message, custom: false }; }
    if (commandFetch === key) renderCard();
  }
  function renderCard() {
    if (!host) return;
    const pid = currentProject(), app = appFor(pid), pinned = Boolean(pid && store.get(pinKey(pid)));
    host.hidden = !pid || (!app && !pinned);
    if (host.hidden) return;
    const item = hub.target(), starting = Boolean(waiting), busy = item && hub.busy(item.id);
    renderPick();
    pick.disabled = starting || !hub.list().length;
    runButton.textContent = 'Run';
    runButton.hidden = starting; stopWaiting.hidden = !starting;
    runButton.title = item ? `Build your app and open it on ${item.name}${item.state === 'booted' ? '' : ', starting it first'}` : 'Choose a device to run on';
    // A detected app's command is worked out again once the device runs; a typed one has to be there.
    runButton.disabled = !item || busy || (!app && !shownCommand.command && !editing);
    card.dataset.tone = cardSay.kind === 'error' ? 'danger' : starting ? 'active' : item?.state === 'booted' ? 'ready' : 'configured';
    cardState.textContent = starting ? 'Starting device' : app?.label || '';
    hideButton.hidden = Boolean(app);
    screenButton.disabled = !item;
    // The command: shown as it will run, and editable in place.
    code.hidden = editing; commandInput.hidden = !editing; editButton.hidden = editing || !item;
    code.textContent = shownCommand.command || (item ? 'No command yet' : 'Choose a device');
    code.title = shownCommand.command || ''; code.classList.toggle('run-device-code-empty', !shownCommand.command);
    resetButton.hidden = !app || !item || !store.get(commandKey(pid, runFolder(pid, app), item.id));
    line.hidden = !item;
    const where = app ? `${app.label} app${app.folder || app.sub ? ` in ${[app.folder, app.sub].filter(Boolean).join('/')}` : ''}` : '';
    const notes = [where, shownCommand.custom && shownCommand.command && app ? 'your command' : '', shownCommand.note].filter(Boolean).join(' · ');
    const tools = hub.list().length ? [] : toolNotes();
    note.textContent = [notes, ...tools].filter(Boolean).join(' ');
    note.hidden = !note.textContent;
    if (!hub.loaded() && !hub.loading()) hub.load();
    refreshCommand();
  }
  function editCommand() {
    editing = true; commandInput.value = shownCommand.command; renderCard();
    commandInput.focus(); commandInput.select();
  }
  function saveCommand() {
    const pid = currentProject(), item = hub.target();
    if (!editing) return;
    editing = false;
    if (pid && item) {
      const folderId = runFolder(pid, appFor(pid)), value = commandInput.value.trim();
      if (value && value !== shownCommand.command) { store.set(commandKey(pid, folderId, item.id), value); shownCommand = { command: value, note: '', custom: true }; }
      else if (!value) store.set(commandKey(pid, folderId, item.id), null);
      commandFetch = '';
    }
    renderCard();
  }
  function resetCommand() {
    const pid = currentProject(), item = hub.target();
    if (pid && item) store.set(commandKey(pid, runFolder(pid, appFor(pid)), item.id), null);
    editing = false; commandFetch = ''; shownCommand = { command: '', note: '', custom: false }; renderCard();
  }
  commandInput.addEventListener('keydown', event => {
    if (event.isComposing) return;
    if (event.key === 'Enter') { event.preventDefault(); saveCommand(); }
    if (event.key === 'Escape') { event.preventDefault(); editing = false; renderCard(); editButton.focus(); }
  });
  commandInput.addEventListener('blur', () => { if (editing) saveCommand(); });
  pick.addEventListener('change', () => { if (pick.value) { editing = false; sayCard(''); hub.setTarget(pick.value); } });

  async function runOnDevice() {
    if (editing) saveCommand();
    const pid = currentProject(), app = appFor(pid);
    let item = hub.target();
    if (!pid || !item || waiting) return;
    const folderId = runFolder(pid, app);
    sayCard('');
    try {
      if (item.state !== 'booted') {
        waiting = { cancelled: false }; renderCard();
        if (item.state === 'shutdown') await hub.boot(item);
        item = await hub.untilRunning(waiting);
        if (!item) { if (!waiting?.cancelled) sayCard('The device didn’t start in time. Start it in Devices, then choose Run again.', 'error'); return; }
      }
      waiting = null;
      // The command can name a running emulator only now.
      const { command, note: why } = app ? await commandFor(pid, folderId, item, true) : { command: store.get(commandKey(pid, folderId, item.id)) || '' };
      if (!command) { sayCard(why || 'Type the command that runs your app.', 'error'); editCommand(); return; }
      if (!window.relayTerminal?.run) { sayCard('The terminal isn’t available.', 'error'); return; }
      const started = await window.relayTerminal.run(folderId, command);
      if (!started) return;
      // The build's output is in its own terminal tab; the device's screen comes to the front to show the app.
      showScreen(false);
      sayCard(`Building in a terminal tab. Your app opens on ${item.name}.`);
    } catch (failure) { sayCard(failure.message, 'error'); }
    finally { waiting = null; renderCard(); }
  }

  // ---- The Devices tab: a view for each workspace, as each workspace has its own tabs; the devices are the computer's.
  const panels = new Map();
  function createPanel(pid) {
    const view = el('section', 'devices-view'); view.setAttribute('aria-label', 'Devices');
    const side = el('aside', 'devices-side'), sideHead = el('header', 'devices-side-head'), listNode = el('div', 'devices-list'), tools = el('div', 'devices-tools');
    const refresh = press('', () => { refresh.disabled = true; hub.load().finally(() => { refresh.disabled = false; }); }, 'icon-button devices-refresh'); refresh.setAttribute('aria-label', 'Refresh devices'); refresh.title = 'Refresh devices';
    refresh.innerHTML = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7"/></svg>';
    sideHead.append(el('span', 'devices-title', 'Devices'), refresh); listNode.setAttribute('role', 'listbox'); listNode.setAttribute('aria-label', 'Simulators and emulators');
    side.append(sideHead, listNode, tools);
    const main = el('div', 'devices-main');
    const bar = el('header', 'devices-bar'), heading = el('div', 'devices-heading'), nameNode = el('span', 'devices-name'), metaNode = el('span', 'devices-meta'), actions = el('div', 'devices-actions');
    heading.append(nameNode, metaNode); bar.append(heading, actions);
    const stage = el('div', 'devices-stage'), screen = el('img', 'devices-screen'), empty = el('p', 'devices-empty');
    screen.alt = ''; screen.draggable = false; screen.tabIndex = 0; screen.hidden = true; stage.append(screen, empty);
    const controls = el('div', 'devices-controls'), typeInput = el('input', 'field devices-type'), linkInput = el('input', 'field devices-link');
    typeInput.placeholder = 'Type into the device…'; typeInput.setAttribute('aria-label', 'Text to type into the device');
    linkInput.placeholder = 'https://… or myapp://…'; linkInput.setAttribute('aria-label', 'Link to open on the device');
    const message = el('p', 'devices-message'); message.setAttribute('role', 'status'); message.hidden = true;
    main.append(bar, message, stage, controls);
    view.append(side, main);

    let frameTimer = null, frameHash = '', frameData = null, frameFor = '', shownFor = hub.targetId(), framing = false, open = false;
    const device = () => hub.target();
    const visible = () => open && window.relayTabs.isVisible(TAB, pid) && document.visibilityState !== 'hidden';
    const say = (text, kind = '') => { message.textContent = text || ''; message.hidden = !text; message.dataset.kind = kind; };
    hub.watch(visible);

    function renderList() {
      const list = hub.list(), selected = hub.targetId(), nodes = [];
      for (const [platform, kind, title] of GROUPS) {
        const items = list.filter(item => item.platform === platform && item.kind === kind);
        if (!items.length) continue;
        nodes.push(el('h3', 'devices-group', title));
        for (const item of items) {
          const row = el('button', 'devices-row'); row.type = 'button'; row.setAttribute('role', 'option'); row.setAttribute('aria-selected', String(item.id === selected)); row.dataset.state = item.state; row.dataset.id = item.id;
          const dot = el('span', 'devices-dot'); dot.setAttribute('aria-hidden', 'true');
          const text = el('span', 'devices-row-text'); text.append(el('span', 'devices-row-name', item.name), el('span', 'devices-row-meta', [item.os, stateLabel(item)].filter(Boolean).join(' · ')));
          row.append(dot, text); row.addEventListener('click', () => hub.setTarget(item.id));
          row.addEventListener('dblclick', () => { if (item.state === 'shutdown') boot(item); });
          nodes.push(row);
        }
      }
      if (!nodes.length && hub.loaded()) nodes.push(el('p', 'devices-none', 'No simulators or emulators found.'));
      listNode.replaceChildren(...nodes);
      tools.replaceChildren(...toolNotes().map(text => el('p', 'devices-tool-note', text)));
    }
    function renderDetail() {
      const item = device(), running = item?.state === 'booted';
      if (shownFor !== hub.targetId()) { shownFor = hub.targetId(); frameHash = ''; frameData = null; screen.hidden = true; say(''); }
      nameNode.textContent = item ? item.name : 'Choose a device';
      metaNode.textContent = item ? [item.os, stateLabel(item)].filter(Boolean).join(' · ') : '';
      actions.replaceChildren();
      if (item) {
        if (item.state === 'shutdown') actions.append(press('Start', () => boot(item)));
        if (running && item.kind !== 'device') actions.append(press('Shut down', () => shutdown(item)));
        if (running && item.platform === 'ios') actions.append(press('Show window', () => post('/api/devices/window', { id: item.id }).catch(error => say(error.message, 'error'))));
        for (const node of actions.children) node.disabled = hub.busy(item.id);
        // Running the app is Run's job. A workspace whose app Codeshi doesn't recognise can add it there.
        if (!appFor(pid) && !store.get(pinKey(pid))) {
          const add = press('Set a run command…', () => { store.set(pinKey(pid), '1'); openRun(true); }, 'text-link devices-to-run');
          add.title = 'Add Run on device to Run in the sidebar, with the command that runs your app'; actions.append(add);
        }
      }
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
      empty.textContent = !item ? (hub.list().length ? 'Choose a simulator or emulator.' : !hub.loaded() ? 'Looking for devices…' : 'No simulators or emulators found.')
        : item.state === 'shutdown' ? 'This device is off. Start it here, or press Run in the sidebar to start it and open your app.'
        : item.state === 'booting' ? 'Starting… An emulator can take a minute.' : item.state === 'stopping' ? 'Shutting down…' : 'Loading the screen…';
    }
    function render() { if (!open) return; renderList(); renderDetail(); frames(); }
    hub.on(render);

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
        if (item.id !== hub.targetId()) return;
        if (!result.same) { frameData = result.image; frameHash = result.hash; frameFor = item.id; screen.src = `data:${result.mime || 'image/jpeg'};base64,${result.image}`; }
        if (screen.hidden) { screen.hidden = false; renderDetail(); }
        if (message.dataset.kind === 'screen') say('');
      } catch (error) { if (item.id === hub.targetId()) say(error.message, 'screen'); await wait(1500); }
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
      await window.relayFiles?.addSnapshots?.([{ name, data: frameData }], pid);
      api.announce?.(`A picture of ${item.name} is attached to your message.`);
    }
    async function boot(item) { say(''); try { await hub.boot(item); } catch (error) { say(error.message, 'error'); } }
    async function shutdown(item) { try { await hub.shutdown(item); } catch (error) { say(error.message, 'error'); } }

    const spec = () => ({ id: TAB, projectId: pid, kind: 'devices', title: 'Devices', element: view, renamable: false, state: 'stopped', restore: {},
      onSelect: () => { render(); hub.load(); },
      onClose: () => { open = false; clearTimeout(frameTimer); panels.delete(pid); return true; } });
    function register() { open = true; window.relayTabs.upsert(spec()); render(); }
    return { register, wake: () => { if (visible()) frames(); else clearTimeout(frameTimer); }, visible };
  }

  const panelFor = id => { if (!panels.has(id)) panels.set(id, createPanel(id)); return panels.get(id); };
  function show() {
    const id = currentProject();
    if (!id) return;
    panelFor(id).register();
    window.relayTabs.select(TAB);
  }
  function showScreen(focus) {
    const id = currentProject();
    if (!id) return;
    panelFor(id).register();
    window.relayTabs.select(TAB, { projectId: id, focus });
  }
  // From the Devices tab to Run, where the app is run.
  function openRun(edit = false) {
    window.relaySidebar?.show?.('run');
    renderCard();
    if (edit && hub.target() && !shownCommand.command) editCommand();
    else if (!runButton.disabled) runButton.focus();
  }

  // The status bar: the target device, when this workspace has an app to run on it.
  function renderStatus() {
    const pid = currentProject(), item = hub.target(), name = item?.name || store.get('codeshi:devices:selected-name');
    const named = Boolean(pid && name && (appFor(pid) || store.get(pinKey(pid))));
    if (buttonLabel) buttonLabel.textContent = named ? name : 'Devices';
    button.title = named ? `${name}${item ? ` · ${stateLabel(item)}` : ''}: Run opens your app on it. Click to show its screen.` : 'Devices: iOS simulators, Android emulators and connected phones. Start them and use their screens here.';
    button.classList.toggle('status-device-named', named);
  }
  const pressed = () => button.setAttribute('aria-pressed', String(Boolean(currentProject()) && window.relayTabs.isVisible(TAB)));
  button.addEventListener('click', () => { if (window.relayTabs.isVisible(TAB)) window.relayTabs.showChat(); else show(); });

  hub.on(() => { if (cardShown()) renderCard(); renderStatus(); });
  hub.watch(cardShown);
  // The tab comes back with the workspace, as other tabs do.
  let lastScope = '';
  function restore() {
    const id = currentProject();
    button.disabled = !id; pressed();
    if (id && !panels.has(id) && window.relayTabs.getSaved(id, 'devices').length) panelFor(id).register();
    const scope = id ? appScope(id) : '';
    if (scope !== lastScope) { lastScope = scope; editing = false; commandFetch = ''; sayCard(''); renderCard(); renderStatus(); if (cardShown() && !hub.loaded()) hub.load(); }
  }
  window.addEventListener('relay-state', restore);
  // Opening Run looks again: the project's files or the devices may have changed since.
  window.addEventListener('relay-sidebar', event => {
    if (event.detail?.view !== 'run' || !currentProject()) return;
    apps.delete(appScope()); commands.clear(); commandFetch = '';
    renderCard(); hub.load();
  });
  window.addEventListener('relay-tabs', () => { pressed(); for (const panel of panels.values()) panel.wake(); });
  document.addEventListener('visibilitychange', () => { for (const panel of panels.values()) panel.wake(); });
  restore();
  window.relayDevices = { show, target: () => hub.target(), run: runOnDevice };
})();
