(() => {
  'use strict';
  // The Agents panel leads with Activity (drawn by flow.js), then holds two settings: Routing (Auto, #12, #128), which
  // chooses the agent, model and effort for each message, in any view; and Handoff (#17), which moves a running task to
  // another agent before a usage limit. Routing is also chosen as Auto in the message box's model picker. One side panel
  // shows at a time; the last one chosen is remembered, and Agents opens on first launch.
  const $ = id => document.getElementById(id), api = window.relayUI, panel = $('agents-panel'), button = $('open-agents');
  if (!panel || !api) return;
  const PANEL_KEY = 'throughline:side-panel';
  // Off is choosing the agent and model yourself.
  const options = [
    { mode: null, name: 'Off', hint: 'You choose the agent, model and effort in the message box.' },
    { mode: 'saver', name: 'Saver', hint: 'Uses lighter models and local rules to conserve allowance.' },
    { mode: 'smart', name: 'Smart', hint: 'Matches the model and effort to each message.' },
    { mode: 'ultra', name: 'Ultra', hint: 'The strongest models and effort each plan can sustain, so a smaller plan isn’t used up in a few runs.' },
  ];
  const node = (tag, cls, text) => { const value = document.createElement(tag); if (cls) value.className = cls; if (text !== undefined) value.textContent = text; return value; };
  const routing = () => api.getState().conversation?.routing || null;
  let busy = false, preferences = null, testCommand, testScope = null;

  function error(message) { $('agents-error').textContent = message || ''; $('agents-error').hidden = !message; }
  async function choose(choice) {
    if (busy) return;
    busy = true; render();
    try { await api.setRouting(choice); error(''); }
    catch (failure) { error(failure.message); api.showNotice?.(failure.message); }
    finally { busy = false; render(); }
  }

  const currentMode = () => { const current = routing(); return window.relayRouting?.normalizeMode?.(current?.mode) || current?.mode || null; };
  // The modes as one segmented switch, the same choice as Auto in the model picker; the chosen mode's line shows under it.
  function renderOptions(host) {
    const current = routing(), mode = currentMode(), locked = busy || !api.getState().projectId || api.isRunning();
    host.replaceChildren(...options.map(option => {
      const selected = mode === option.mode, row = node('button', 'routing-option');
      row.type = 'button'; row.disabled = locked;
      row.setAttribute('role', 'radio'); row.setAttribute('aria-checked', String(selected));
      row.setAttribute('aria-label', option.name); row.setAttribute('aria-description', option.hint);
      row.title = locked && api.isRunning() ? `${option.name}: changes when the current run finishes` : `${option.name}: ${option.hint}`;
      row.dataset.mode = option.mode || 'off';
      if (option.mode) { const icon = node('i', `agent-icon auto ${option.mode}`); icon.setAttribute('aria-hidden', 'true'); row.append(icon); }
      row.append(node('strong', '', option.name));
      row.addEventListener('click', () => { if (!selected) choose(option.mode ? { mode: option.mode, allowApi: current?.allowApi === true, check: current?.check === true } : { mode: null }); });
      return row;
    }));
    $('routing-mode-hint').textContent = (options.find(option => option.mode === mode) || options[0]).hint;
  }

  // What routing did (#107): its rules at a glance, where the chat's routed messages went, and the latest picks with the
  // reason recorded when each was chosen. Read from the saved runs, with no model call; a reason is shown as recorded.
  const agentNames = { codex: 'Codex', claude: 'Claude', gemini: 'Gemini' };
  const tierWords = { light: 'Small task', standard: 'Medium task', deep: 'Complex task' };
  const PICKS_COUNTED = 20;
  const isLocal = run => run?.connection === 'local' || run?.local === true;
  const agentKey = run => isLocal(run) ? 'local' : run?.provider || 'unknown';
  const agentLabel = key => key === 'local' ? 'Local model' : agentNames[key] || 'Agent';
  const modelLabel = run => run?.model ? (window.relayModelPicker?.modelName?.(run.provider, run.model) || run.model) : '';
  function ago(at) {
    const seconds = Math.round((Date.now() - Date.parse(at || '')) / 1000);
    if (!Number.isFinite(seconds)) return '';
    if (seconds < 60) return 'just now';
    const minutes = Math.floor(seconds / 60); if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.floor(minutes / 60); return hours < 24 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`;
  }
  function picks() {
    const c = api.getState().conversation; if (!c) return [];
    const list = (c.runs || []).filter(run => run?.routing && !run.purpose && !['assessment', 'review'].includes(run.relation));
    const active = api.isRunning() && c.activeRun?.routing && !c.activeRun.purpose ? c.activeRun : null;
    if (active && !list.some(run => run.id === active.id)) list.push(active);
    return list.slice(-PICKS_COUNTED).reverse().map(run => ({ run, live: Boolean(active && run.id === active.id && !run.endedAt) }));
  }
  // How the run ended; a plain finish says nothing, so only what's worth noticing shows.
  function outcome(run, live) {
    if (live) return { word: 'Working', tone: 'live' };
    if (run.errorCategory === 'quota') return { word: 'Hit a limit', tone: 'bad' };
    if (run.status === 'interrupted') return { word: 'Stopped', tone: 'muted' };
    if (['failed', 'incomplete'].includes(run.status)) return { word: 'Didn’t finish', tone: 'bad' };
    if (run.check?.status === 'passed') return { word: 'Tests passed', tone: 'good' };
    if (run.check?.status === 'failed') return { word: 'Tests failed', tone: 'bad' };
    return { word: '', tone: 'done' };
  }
  // The recorded reason without its opening size, which the pick already shows: "A complex task (refactoring) · …"
  // reads "refactoring · …".
  function reasonText(run) {
    const parts = String(run.routing?.reason || '').split(' · ').map(part => part.trim()).filter(Boolean);
    // A retry's own reason repeats what "Retry, one step up" already says.
    if (run.retryOf && /^the tests failed\b/i.test(parts[0] || '')) parts.shift();
    else if (parts.length && run.routing?.tier) {
      const sized = parts[0].match(/^an? (?:small|medium|complex|large|quick|focused)\b[^(]*?task\s*\((.+)\)$/i);
      if (sized) parts[0] = sized[1];
    }
    return parts.join(' · ');
  }
  // Why this run, in a few words beside the reason: a retry, a takeover or the size routing gave the task.
  function kind(run) {
    const from = run.fallback?.from || run.routing?.fallbackFrom;
    if (run.retryOf) return 'Retry, one step up';
    if (from && from !== run.provider) return `Took over from ${agentLabel(from)}`;
    return tierWords[run.routing?.tier] || 'Routed';
  }
  function pickRow({ run, live }) {
    const item = node('li', 'routing-pick'), key = agentKey(run), ended = outcome(run, live), model = modelLabel(run);
    item.dataset.agent = key; item.dataset.tone = ended.tone;
    const head = node('div', 'routing-pick-head'), icon = node('i', `agent-icon ${key === 'local' ? 'local' : key}`), who = node('span', 'routing-pick-who');
    icon.setAttribute('aria-hidden', 'true');
    who.append(node('strong', '', agentLabel(key)));
    if (model) who.append(node('span', 'routing-pick-model', model));
    if (run.effort) who.append(node('span', 'routing-pick-effort', run.effort));
    const state = node('span', 'routing-pick-state');
    if (live) { const dot = node('span', 'routing-pulse'); dot.setAttribute('aria-hidden', 'true'); state.append(dot, node('span', '', ended.word)); }
    else state.append(node('span', '', ago(run.endedAt || run.startedAt)));
    head.append(icon, who, state);
    const why = node('p', 'routing-pick-why'), reason = reasonText(run), full = String(run.routing?.reason || '').trim();
    if (ended.word && !live) why.append(node('span', 'routing-pick-outcome', ended.word));
    why.append(node('span', 'routing-pick-kind', kind(run)));
    if (reason) why.append(node('span', 'routing-pick-reason', reason));
    if (full) why.title = full;
    item.append(head, why);
    item.setAttribute('aria-label', [agentLabel(key), model, run.effort ? `${run.effort} effort` : '', kind(run), reason, ended.word].filter(Boolean).join(', '));
    return item;
  }
  // Where the counted picks went, as one bar split by agent with a legend.
  function mixBar(list) {
    const counts = new Map();
    for (const { run } of list) { const key = agentKey(run); counts.set(key, (counts.get(key) || 0) + 1); }
    const order = [...counts.entries()].sort((a, b) => b[1] - a[1]), total = list.length;
    const wrap = node('div', 'routing-mix'), bar = node('div', 'routing-mix-bar'), legend = node('div', 'routing-mix-legend');
    bar.setAttribute('role', 'img');
    bar.setAttribute('aria-label', `Last ${total} routed message${total === 1 ? '' : 's'}: ${order.map(([key, count]) => `${agentLabel(key)} ${count}`).join(', ')}`);
    for (const [key, count] of order) {
      const part = node('span', 'routing-mix-part'); part.dataset.agent = key; part.style.flexGrow = String(count); bar.append(part);
      const entry = node('span', 'routing-mix-entry'), swatch = node('i', 'routing-mix-swatch'); swatch.dataset.agent = key; swatch.setAttribute('aria-hidden', 'true');
      entry.append(swatch, node('span', '', agentLabel(key)), node('b', '', String(count))); legend.append(entry);
    }
    wrap.append(bar, legend);
    return wrap;
  }
  let statusSignature = '';
  function renderStatus(host) {
    const current = routing(), mode = currentMode(), c = api.getState().conversation, list = picks();
    const assessing = api.isRunning() && c?.activeRun?.purpose === 'routing' ? c.activeRun : null;
    const threshold = mode ? window.relayRouting?.handoffThresholds?.[mode] ?? null : null;
    const rules = mode ? [threshold ? `Hands off at ${threshold}%` : '', current?.allowApi ? 'API billing allowed' : 'Subscriptions only', current?.check ? 'Checks with tests' : ''].filter(Boolean) : [];
    const signature = JSON.stringify([mode, rules, assessing ? [assessing.provider, assessing.phase] : null, list.map(({ run, live }) => [run.id, run.provider, run.model, run.effort, run.status, run.check?.status, run.routing?.tier, run.routing?.reason, run.endedAt, live, ago(run.endedAt || run.startedAt)])]);
    if (signature === statusSignature && host.childElementCount) return;
    statusSignature = signature;
    host.hidden = !mode && !list.length;
    if (host.hidden) { host.replaceChildren(); return; }
    const parts = [];
    if (rules.length) { const chips = node('ul', 'routing-rules'); chips.setAttribute('aria-label', 'Routing rules'); for (const rule of rules) chips.append(node('li', 'routing-rule', rule)); parts.push(chips); }
    if (assessing) {
      const now = node('div', 'routing-now'), dot = node('span', 'routing-pulse'); dot.setAttribute('aria-hidden', 'true');
      now.append(dot, node('strong', '', 'Choosing an agent'), node('span', '', `${agentLabel(agentKey(assessing))} is ${assessing.phase === 'probing' ? 'checking usage' : 'rating the task'}`));
      parts.push(now);
    }
    if (list.length) {
      const history = node('div', 'routing-history');
      const head = node('div', 'routing-status-head');
      head.append(node('span', 'routing-status-title', 'Agent usage'), node('span', 'routing-status-count', `Last ${list.length} in this chat`));
      const rows = node('ol', 'routing-picks'); rows.setAttribute('aria-label', 'Latest routing choice'); rows.append(pickRow(list[0]));
      history.append(head, mixBar(list), node('div', 'routing-latest-label', 'Latest choice'), rows); parts.push(history);
    } else if (!assessing) parts.push(node('p', 'routing-empty', 'No routed messages in this chat yet.'));
    host.replaceChildren(...parts);
  }

  // Check with tests (#12) uses the command marked for it in Run, so the panel says which one, or that none is marked.
  // Each folder can mark its own (#89); a run is then tested with those of the folders it changed.
  const markedTest = commands => { const marked = (commands || []).filter(command => command.test); return marked.length > 1 ? 'the test command of each folder it changed' : marked[0]?.command || null; };
  async function loadTestCommand() {
    const projectId = api.getState().projectId;
    if (!projectId) { testCommand = undefined; testScope = null; return; }
    testScope = projectId;
    try { const value = await api.api('/api/commands', {}, projectId); if (testScope === projectId) testCommand = markedTest(value.commands); }
    catch { if (testScope === projectId) testCommand = undefined; }
    render();
  }
  // How checked runs went: passed first time, passed after a retry, or still failing, from the conversation's history.
  function checkStats() {
    const runs = api.getState().conversation?.runs || [], checked = runs.filter(run => run.check && !run.retryOf && ['passed', 'failed'].includes(run.check.status));
    if (!checked.length) return '';
    const retries = new Map(runs.filter(run => run.retryOf).map(run => [run.retryOf, run]));
    let first = 0, after = 0, failing = 0;
    for (const run of checked) { if (run.check.status === 'passed') first++; else if (retries.get(run.id)?.check?.status === 'passed') after++; else failing++; }
    return [`Last ${checked.length} checked run${checked.length === 1 ? '' : 's'}: ${first} passed first time`, after ? `${after} after a retry` : '', failing ? `${failing} still failing` : ''].filter(Boolean).join(', ') + '.';
  }

  async function loadPreferences() {
    try { preferences = await api.api('/api/handoff-preferences'); } catch { preferences = null; }
    render();
  }
  async function savePreferences(patch) {
    try { preferences = await api.post('/api/handoff-preferences', patch); error(''); }
    catch (failure) { error(failure.message); }
    render();
  }

  function render() {
    const current = routing();
    // With routing on, handoff follows the routing mode, so its settings step aside.
    $('agents-handoff').hidden = Boolean(current);
    if (panel.hidden) return;
    renderOptions($('routing-options'));
    renderStatus($('routing-status'));
    $('routing-api-row').hidden = !current;
    $('routing-allow-api').checked = current?.allowApi === true;
    $('routing-allow-api').disabled = busy || api.isRunning();
    $('routing-check-row').hidden = !current;
    $('routing-check').checked = current?.check === true;
    $('routing-check').disabled = busy || api.isRunning() || !testCommand && current?.check !== true;
    $('routing-check-hint').textContent = testCommand === undefined ? 'After a run that changes files, runs this workspace’s test command. If the tests fail, routing retries once, one step up.'
      : testCommand ? `After a run that changes files, runs ${testCommand}. If the tests fail, routing retries once, one step up.` : 'Needs a test command. Choose one in Run.';
    $('routing-check-set').hidden = testCommand !== null;
    const stats = current?.check ? checkStats() : '';
    $('routing-check-stats').hidden = !stats; $('routing-check-stats').textContent = stats;
    $('handoff-threshold').value = String(preferences?.threshold ?? 90);
    $('handoff-threshold').disabled = !preferences;
    $('handoff-automatic').checked = preferences?.automatic === true;
    $('handoff-automatic').disabled = !preferences || preferences.threshold === 0;
  }

  const remember = value => { try { localStorage.setItem(PANEL_KEY, value); } catch { /* The panel choice is a convenience. */ } };
  const preferred = () => { try { const value = localStorage.getItem(PANEL_KEY) || 'agents'; return value === 'tasks' ? 'agents' : value; } catch { return 'agents'; } };
  const flowing = () => ['plan', 'deck'].includes(window.relayFlow?.view?.()) || Boolean($('app-shell')?.classList.contains('plan') || $('app-shell')?.classList.contains('deck'));
  // Plan usage lists Ollama when it has models downloaded (#99). This only reads what's installed: nothing is downloaded and
  // no model runs. With no Ollama there's simply no row.
  let localRequest = 0;
  async function loadLocalRow() {
    const row = $('ollama-status'), projectId = api.getState().projectId, request = ++localRequest;
    if (!row) return;
    if (!projectId) { row.hidden = true; return; }
    try { const result = await api.api('/api/local-models', {}, projectId); if (request === localRequest) row.hidden = !(result.models?.length || result.excluded); }
    catch { if (request === localRequest) row.hidden = true; }
  }
  // Opening the panel; it shares the right-hand side with Git activity and reviews.
  function setOpen(open, section = null, keep = true) {
    panel.hidden = !open; button.setAttribute('aria-expanded', String(open));
    if (keep) remember(open ? 'agents' : 'none');
    window.dispatchEvent(new CustomEvent('relay-side-panel'));
    if (open) {
      window.relayGit?.close();
      window.relayReviews?.closePanel?.();
      window.relayBrief?.close();
      loadPreferences();
      loadLocalRow();
      loadTestCommand();
      render();
      if (section) {
        const target = $(`agents-${section}`);
        // In Plan view the panel opens inside the overlay dialog, so scroll cleanly without flashing a section box.
        if (flowing()) Promise.resolve().then(() => { if (!panel.hidden && target && !target.hidden) target.scrollIntoView?.({ block: 'nearest' }); });
        else { target?.scrollIntoView?.({ block: 'start' }); target?.classList.add('flash'); setTimeout(() => target?.classList.remove('flash'), 1200); }
      }
    }
  }
  button.addEventListener('click', () => setOpen(panel.hidden));
  $('routing-allow-api').addEventListener('change', () => { const current = routing(); if (current) choose({ mode: current.mode, allowApi: $('routing-allow-api').checked, check: current.check === true }); });
  $('routing-check').addEventListener('change', () => { const current = routing(); if (current) choose({ mode: current.mode, allowApi: current.allowApi === true, check: $('routing-check').checked }); });
  $('routing-check-set').addEventListener('click', () => window.relayCommands?.open({ test: true }));
  // A test command chosen in Run shows here at once.
  window.addEventListener('relay-commands', event => { if (event.detail?.projectId === api.getState().projectId) { testCommand = markedTest(event.detail.commands); render(); } });
  $('handoff-threshold').addEventListener('change', () => savePreferences({ threshold: Number($('handoff-threshold').value) }));
  $('handoff-automatic').addEventListener('change', () => savePreferences({ automatic: $('handoff-automatic').checked }));
  // Turned on from the offer at a usage limit.
  window.addEventListener('relay-handoff-preferences', () => { if (!panel.hidden) loadPreferences(); });
  window.addEventListener('relay-flow', render);
  // The overview in a new conversation links to the matching part of the panel.
  document.querySelectorAll('[data-agents]').forEach(link => link.addEventListener('click', () => setOpen(true, link.dataset.agents)));
  // On a docked layout, a workspace opens with the side panel last chosen, Agents at first. Plan view has no side
  // panel, and an open one shows there as a sheet, so switching or creating a workspace in Plan opens nothing.
  let lastProject = null;
  window.addEventListener('relay-state', () => {
    const projectId = api.getState().projectId;
    if (projectId !== lastProject) {
      lastProject = projectId;
      if (!panel.hidden) loadTestCommand();
      if (!projectId) setOpen(false, null, false);
      else if (panel.hidden && !flowing() && preferred() === 'agents' && window.matchMedia?.('(min-width: 1101px)').matches) setOpen(true, null, false);
    }
    render();
  });
  // Memory, skills and the brief live in the Brief panel, and task limits live in Settings; older links still work.
  const elsewhere = { memory: () => window.relayBrief?.open('memory'), skills: () => window.relayBrief?.open('skills'), brief: () => window.relayBrief?.open(), limits: () => window.relayLimits?.open?.() };
  window.relayAgents = { open: section => elsewhere[section] ? elsewhere[section]() : setOpen(true, section), close: () => { if (!panel.hidden) setOpen(false, null, false); }, isOpen: () => !panel.hidden };
  render();
})();
