(() => {
  'use strict';
  const api = window.relayUI;
  if (!api) return;
  const node = (tag, cls, text) => { const value = document.createElement(tag); if (cls) value.className = cls; if (text !== undefined) value.textContent = text; return value; };
  const button = (text, handler, cls = 'flow-button') => { const value = node('button', cls, text); value.type = 'button'; value.addEventListener('click', handler); return value; };
  const active = run => run && (['starting', 'stopping'].includes(run.status) || run.steps.some(step => ['starting', 'running', 'stopping'].includes(step.session?.status)));
  const states = new Map(), choices = new Map();
  let projectId = null, request = null, pending = false, error = '', timer = null, focusBefore = null;
  const current = () => states.get(projectId) || {};
  const profile = () => current().plan?.profiles.find(profile => profile.id === (choices.get(projectId) || current().run?.profileId)) || current().plan?.profiles[0];
  const changed = () => window.dispatchEvent(new CustomEvent('relay-project-review'));
  const dialog = node('dialog', 'project-review-dialog'); dialog.id = 'project-review-dialog';
  dialog.setAttribute('aria-labelledby', 'project-review-title');
  // The head every dialog shares: the title and a line under it on the left, the close button on the right.
  const head = node('header', 'panel-dialog-head'), heading = node('div'), title = node('h2', null, 'Run and review your project'); title.id = 'project-review-title';
  const intro = node('p', null, 'Your agent maps how to run your project, whether it is a website, backend, tool or a set of services. Choose a profile to run it and review the result.');
  const closeButton = button('', close, 'icon-button project-review-close'); closeButton.setAttribute('aria-label', 'Close'); closeButton.title = 'Close';
  heading.append(title, intro); head.append(heading, closeButton);
  const content = node('div', 'project-review-content');
  const edit = node('div', 'project-review-edit'), label = node('label', null, 'What should change in this launch flow?');
  label.setAttribute('for', 'project-review-request');
  const input = node('textarea'); input.id = 'project-review-request'; input.rows = 2; input.placeholder = 'For example: use the staging API, or MongoDB is already running locally'; input.maxLength = 2000;
  const ask = button('Ask agent to update', () => configure(input.value));
  edit.append(label, input, ask, node('p', 'project-review-hint', 'Your agent prepares the changes in the background. You can keep working in chat.'));
  dialog.append(head, content, edit); document.body.append(dialog);
  let dialogSignature = '';

  function close() { dialog.close(); if (focusBefore?.isConnected) focusBefore.focus(); }
  function open() { focusBefore = document.activeElement; dialogSignature = ''; renderDialog(); if (!dialog.open) dialog.showModal(); closeButton.focus(); refresh(); }
  dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });

  async function refresh() {
    const scope = projectId;
    if (!scope || request) return;
    request = scope;
    try {
      const value = await api.api('/api/commands/review', {}, scope);
      if (scope !== projectId) return;
      states.set(scope, value); error = '';
    } catch (failure) { if (scope === projectId) error = failure.message; }
    finally { request = null; changed(); if (dialog.open) renderDialog(); if (scope !== projectId) refresh(); }
  }
  // The addresses of a review's own services. Their preview windows close when the person stops the review (#142); a
  // service left blocked by another app on its port was never part of it.
  const reviewAddresses = run => [...new Set([
    ...[...(run?.previews || []), run?.preview].map(item => item?.url),
    ...(run?.steps || []).filter(step => step.status !== 'blocked' && step.ready).map(step => step.ready.url || (step.ready.port ? `http://127.0.0.1:${step.ready.port}/` : null)),
  ].filter(Boolean))];
  async function perform(action) {
    const scope = projectId, value = current(), chosen = profile();
    if (pending || !scope) return;
    const addresses = action === 'stop' ? reviewAddresses(value.run) : [];
    pending = true; error = ''; changed(); renderDialog();
    try {
      const run = action === 'start'
        ? await api.post('/api/commands/review/start', { revision: value.plan?.revision, profileId: chosen?.id }, scope)
        : await api.post('/api/commands/review/stop', { runId: value.run?.id }, scope);
      if (scope === projectId) states.set(scope, { ...current(), run });
      if (addresses.length) window.relayPreview?.close?.(addresses, scope);
    } catch (failure) { if (scope === projectId) error = failure.message; }
    finally { pending = false; changed(); if (dialog.open) renderDialog(); refresh(); }
  }
  async function attach(services) {
    const scope = projectId, value = current(), chosen = profile();
    if (pending || !scope || !chosen || !services.length) return;
    pending = true; error = ''; changed(); renderDialog();
    try {
      // Stop whatever partially launched, then relaunch attaching to the services already running on their ports.
      if (active(value.run)) await api.post('/api/commands/review/stop', { runId: value.run?.id }, scope);
      const run = await api.post('/api/commands/review/start', { revision: value.plan?.revision, profileId: chosen.id, adopt: services }, scope);
      if (scope === projectId) states.set(scope, { ...current(), run });
    } catch (failure) { if (scope === projectId) error = failure.message; }
    finally { pending = false; changed(); if (dialog.open) renderDialog(); refresh(); }
  }
  const reassignPrompt = 'One or more services could not start because their ports are already in use on this computer. Update the launch map so each affected service uses an available port, or, if a service is already running locally (for example a database or daemon), list it under prerequisites instead of starting it.';
  const preparing = () => preparationRequests.has(projectId) || ['waiting', 'running'].includes(current().preparation?.status);
  const preparationRequests = new Set(), preparationErrors = new Map();
  async function configure(change = '') {
    const scope = projectId, state = api.getState();
    if (!scope || preparing()) return;
    preparationRequests.add(scope); preparationErrors.delete(scope); changed(); renderDialog();
    try {
      const value = await api.post('/api/commands/review/prepare', {
        change: change.trim(), requestId: crypto.randomUUID(),
        executionRevision: (state.taskId || state.taskDraft ? current().executionRevision : state.conversation?.execution?.defaults?.revision) ?? current().executionRevision ?? 0,
        billingConfirmed: window.relayBillingConfirmed === true,
      }, scope);
      states.set(scope, value);
      if (scope === projectId) { input.value = ''; if (dialog.open) close(); }
    } catch (failure) { preparationErrors.set(scope, failure.message); }
    finally { preparationRequests.delete(scope); changed(); if (dialog.open) renderDialog(); refresh(); }
  }
  async function stopPreparation() {
    const scope = projectId, taskId = current().preparation?.id;
    if (!taskId) return;
    try { const value = await api.post('/api/commands/review/prepare-stop', { taskId }, scope); states.set(scope, value); }
    catch (failure) { if (scope === projectId) error = failure.message; }
    finally { changed(); if (dialog.open) renderDialog(); refresh(); }
  }
  function preparationStatus(host, cls = 'flow-button') {
    const value = current().preparation;
    if (preparationErrors.get(projectId)) host.append(node('p', 'project-review-error', preparationErrors.get(projectId)));
    if (preparing()) {
      const indicator = node('p', 'project-review-preparing', value?.status === 'waiting' ? 'Waiting to prepare how to run your app…' : 'Preparing how to run your app…');
      indicator.setAttribute('role', 'status'); indicator.setAttribute('aria-live', 'polite'); host.append(indicator);
      if (value?.id) host.append(button('Stop preparing', stopPreparation, cls));
    } else if (value && ['failed', 'stopped', 'blocked', 'detached', 'lost'].includes(value.status)) {
      host.append(node('p', 'project-review-error', value.error || 'Preparation stopped. Try preparing again.'));
    }
    if (value?.approvals) host.append(button('Preparation needs your approval', async () => { if (dialog.open) close(); await api.setTask(value.id); }, cls));
  }
  const words = { waiting: 'Waiting', starting: 'Starting', ready: 'Ready', adopted: 'Attached', done: 'Completed', stopped: 'Stopped', blocked: 'Blocked', failed: 'Failed', stopping: 'Stopping' };
  function serviceMap(chosen, run, detailed = false) {
    const list = node('ol', 'project-review-map');
    for (const id of chosen.order) {
      const service = chosen.services.find(service => service.id === id), step = run?.profileId === chosen.id ? run.steps.find(step => step.id === id) : null;
      const item = node('li', 'project-review-step'); item.dataset.status = step?.status || 'waiting';
      const heading = node('div', 'project-review-step-head');
      heading.append(node('strong', null, service.name), node('span', 'project-review-state', step ? words[step.status] || step.status : service.kind === 'task' ? 'Setup step' : 'Service'));
      item.append(heading, node('span', 'project-review-folder', `${service.folderName}${service.directory ? ' / ' + service.directory : ''}`));
      if (detailed) {
        item.append(node('p', null, service.description));
        if (service.dependsOn.length) item.append(node('p', 'project-review-hint', 'After ' + service.dependsOn.map(id => chosen.services.find(service => service.id === id)?.name || id).join(', ')));
        item.append(node('code', 'project-review-command', service.command));
        if (service.ready) item.append(node('p', 'project-review-hint', `Ready when ${service.ready.url || 'local port ' + service.ready.port} responds`));
        if (step?.session) {
          const log = node('details', 'project-review-log'); log.dataset.service = id;
          log.append(node('summary', null, `Output${step.session.exitCode !== null ? ' · exit ' + step.session.exitCode : ''}`));
          log.append(node('pre', null, (step.session.truncated ? '[Earlier output omitted]\n' : '') + (step.session.output || step.session.error || 'Waiting for output…'))); item.append(log);
        }
      }
      list.append(item);
    }
    return list;
  }
  async function preview(url = current().run?.preview?.url) {
    if (!url) return;
    if (window.relayPreview?.available) await window.relayPreview.open(url);
    else if (window.relayDesktop?.openExternal) window.relayDesktop.openExternal(url);
    else window.open(url, '_blank', 'noopener,noreferrer');
  }
  function actions(host, detailed = false) {
    const value = current(), run = value.run, chosen = profile(), running = active(run);
    const start = button('Start review', () => perform('start'), 'flow-button flow-primary');
    start.disabled = pending || !chosen || Boolean(value.error || error) || Boolean(running);
    const destinations = run?.previews?.length ? run.previews : run?.preview ? [run.preview] : [];
    for (const destination of destinations) {
      const name = run.steps.find(step => step.id === destination.service)?.name || 'project';
      const text = destinations.length > 1 ? `Open ${name}` : window.relayPreview?.available ? 'Open preview & point' : 'Open preview';
      const launch = button(text, () => preview(destination.url), 'flow-button flow-primary');
      launch.title = !window.relayPreview?.available ? destination.url : destinations.length > 1 ? `Open ${name} in its own preview window, beside the others, and point at changes` : `Review ${name} and point at changes`;
      host.append(launch);
    }
    host.append(start);
    if (running) { const stop = button('Stop review', () => perform('stop')); stop.disabled = pending || run.status === 'stopping'; host.append(stop); }
    if (run?.conflicts?.length) {
      const box = node('div', 'project-review-conflict'), many = run.conflicts.length > 1;
      box.append(node('strong', null, many ? 'Ports already in use' : 'Port already in use'));
      box.append(node('span', null, `${run.conflicts.map(item => `${item.name} (port ${item.port})`).join(', ')} ${many ? 'are' : 'is'} already serving on this computer, so ${many ? 'those services were' : 'that service was'} not started. Attach to the running server, or choose another port.`));
      const row = node('div', 'project-review-conflict-actions');
      const adoptable = run.conflicts.filter(item => item.adoptable).map(item => item.service);
      if (adoptable.length) { const attachButton = button(adoptable.length > 1 ? 'Attach to running services' : 'Attach to the running service', () => attach(adoptable), 'flow-button flow-primary'); attachButton.disabled = pending; row.append(attachButton); }
      const reassign = button('Use another port', () => configure(reassignPrompt)); reassign.disabled = preparing(); row.append(reassign);
      box.append(row); host.append(box);
    }
    if (run?.error) host.append(button('Ask agent to fix startup', () => configure('Investigate the failed launch using the observations below and correct the map or explain missing prerequisites.')));
    if (!detailed) { const prepare = button(chosen ? 'Launch map' : preparing() ? 'Preparing…' : 'Prepare with agent', chosen ? open : () => configure()); prepare.disabled = !chosen && preparing(); host.append(prepare); }
  }
  function profileChooser(compact = false) {
    const value = current(), chosen = profile();
    if (value.plan.profiles.length === 1) {
      if (!compact) return node('p', 'project-review-name', chosen.name);
      const single = node('span', 'project-review-single-profile', chosen.name);
      single.title = `Profile: ${chosen.name}`;
      return single;
    }
    const label = node('label', 'project-review-profile');
    label.append(node('span', compact ? 'sr-only' : null, 'Setup'));
    const select = node('select'); select.setAttribute('aria-label', 'Launch profile');
    for (const item of value.plan.profiles) { const option = node('option', null, item.name); option.value = item.id; select.append(option); }
    select.value = chosen.id; select.disabled = pending || Boolean(active(value.run));
    select.addEventListener('change', () => { choices.set(projectId, select.value); changed(); renderDialog(); });
    label.append(select); return label;
  }
  // Your app (#194), at the top of Run: the launch map's profile & inspect bar, services list, contextual failure recovery,
  // and primary Start / Stop / Preview controls.
  function render(card) {
    const value = current(), chosen = profile();
    const signature = JSON.stringify([projectId, chosen, value.run && { ...value.run, steps: value.run.steps.map(({ session, ...step }) => ({ ...step, session: session && { status: session.status, exitCode: session.exitCode } })) }, value.error, error, pending, value.preparation, preparing(), preparationErrors.get(projectId), Boolean(window.relayPreview?.available)]);
    if (card.signature === signature) return; card.signature = signature;
    card.body.replaceChildren(); card.foot.replaceChildren(); card.tools.replaceChildren();
    const run = value.run, matches = Boolean(chosen && run && run.profileId === chosen.id && run.revision === value.plan?.revision), running = active(run);
    const problem = error || value.error || (matches ? run.error : null);
    const hasFailed = Boolean(problem || (matches && ['failed', 'blocked'].includes(run?.status)));
    card.element.dataset.tone = hasFailed ? 'danger' : value.preparation?.approvals ? 'warning' : matches && run?.status === 'ready' ? 'ready' : running || preparing() ? 'active' : chosen ? 'configured' : 'empty';

    if (chosen) {
      // The launch map is one click from the section's heading: what starts, in what order, and asking an agent to change it.
      const map = button('Launch map', open, 'project-review-map-btn');
      map.dataset.action = 'map';
      map.title = 'See what starts, in what order, and ask an agent to change it';
      card.tools.append(map);

      // The launch bar, as in an editor's Run view: Start or Stop beside the setup it runs.
      const launch = node('div', 'project-review-launch');
      if (running) {
        const stop = button('Stop', () => perform('stop'), 'flow-action project-review-stop-btn');
        stop.dataset.action = 'stop';
        stop.disabled = pending || run.status === 'stopping'; stop.title = 'Stop the services and close their preview windows';
        launch.append(stop);
      } else {
        const start = button(matches && ['stopped', 'failed', 'blocked'].includes(run.status) ? 'Start again' : 'Start', () => perform('start'), 'flow-action flow-action-primary');
        start.dataset.action = 'start';
        start.disabled = pending || Boolean(value.error || error); start.title = 'Run the launch map’s commands on this computer';
        launch.append(start);
      }
      launch.append(profileChooser(true));
      card.body.append(launch);

      const serviceList = node('ul', 'project-review-services');
      for (const service of chosen.services) {
        const step = matches ? run.steps.find(item => item.id === service.id) : null, item = node('li', 'project-review-service');
        item.dataset.status = step ? step.status : 'waiting';
        const dot = node('span', 'project-review-service-dot'); dot.setAttribute('aria-hidden', 'true');
        const name = node('span', 'project-review-service-name', service.name);
        name.title = service.name;
        const endpoint = service.ready?.url || (service.ready?.port ? ':' + service.ready.port : null);
        item.append(dot, name);
        if (endpoint) item.append(node('span', 'project-review-service-endpoint', endpoint.replace(/^https?:\/\/(?:127\.0\.0\.1|localhost)/, '').replace(/\/$/, '')));
        const isPreview = (chosen.previews || []).some(preview => preview.service === service.id) || chosen.preview?.service === service.id;
        item.append(node('span', 'project-review-service-tag', step ? (words[step.status] || step.status) : isPreview ? 'Preview' : service.kind === 'task' ? 'Setup step' : ''));
        item.title = `${service.name}${service.folderName ? ` · runs in ${service.folderName}${service.directory ? '/' + service.directory : ''}` : ''}\n${service.command}`;
        serviceList.append(item);
      }
      card.body.append(serviceList);
      if (run && run.revision !== value.plan?.revision) card.body.append(node('p', 'project-review-hint', 'The launch map changed. Stop to use the new one.'));
    } else if (running) {
      const launch = node('div', 'project-review-launch');
      const stop = button('Stop', () => perform('stop'), 'flow-action project-review-stop-btn');
      stop.dataset.action = 'stop';
      stop.disabled = pending || run.status === 'stopping'; stop.title = 'Stop the services and close their preview windows';
      launch.append(stop);
      card.body.append(launch);
    } else if (!preparing() && !problem) {
      card.body.append(node('p', 'project-review-empty-copy', 'Start your whole app, with its servers in the right order, and preview it here. An agent reads the project and sets this up.'));
    }

    if (matches && run.conflicts?.length) {
      const box = node('div', 'project-review-conflict'), many = run.conflicts.length > 1, row = node('div', 'project-review-conflict-actions');
      box.append(node('strong', null, many ? 'Ports already in use' : 'Port already in use'));
      box.append(node('span', null, `${run.conflicts.map(item => `${item.name} (port ${item.port})`).join(', ')} ${many ? 'are' : 'is'} already serving on this computer.`));
      const adoptable = run.conflicts.filter(item => item.adoptable).map(item => item.service);
      if (adoptable.length) { const attachButton = button(adoptable.length > 1 ? 'Attach to running services' : 'Attach to the running service', () => attach(adoptable), 'flow-action flow-action-primary'); attachButton.disabled = pending; row.append(attachButton); }
      const reassign = button('Use another port', () => configure(reassignPrompt), 'flow-action'); reassign.disabled = preparing(); row.append(reassign);
      box.append(row); card.body.append(box);
    }

    // A failure sits directly under the services, with the one thing to do about it.
    if (problem) {
      const alertBox = node('div', 'project-review-alert');
      alertBox.setAttribute('role', 'alert');
      alertBox.append(node('p', 'project-review-error', problem));
      if (matches && run.error) {
        const fix = button('Ask an agent to fix it', () => configure('Investigate the failed launch using the observations below and correct the map or explain missing prerequisites.'), 'flow-action project-review-fix-btn');
        fix.dataset.action = 'fix';
        fix.disabled = preparing();
        alertBox.append(fix);
      }
      card.body.append(alertBox);
    }

    preparationStatus(card.body, 'flow-action');

    // A running app opens in the preview, full width under its services.
    const destinations = matches && run.previews?.length ? run.previews : matches && run.preview ? [run.preview] : [];
    if (destinations.length) {
      const row = node('div', 'project-review-open');
      for (const destination of destinations) {
        const name = run.steps.find(step => step.id === destination.service)?.name || 'project';
        const launch = button(destinations.length > 1 ? `Open ${name}` : 'Open preview', () => preview(destination.url), 'flow-action flow-action-primary');
        launch.dataset.action = 'preview';
        launch.title = !window.relayPreview?.available ? destination.url : `Open ${name} in a preview window and point at what to change`;
        row.append(launch);
      }
      card.body.append(row);
    }
    if (!chosen && projectId && !preparing() && !running) {
      const prepare = button('Set up with an agent', () => configure(), 'flow-action flow-action-primary');
      prepare.dataset.action = 'setup';
      prepare.title = 'An agent reads this project and works out how to run it, in the background';
      card.body.append(prepare);
    }
  }
  function renderDialog() {
    if (!dialog.open && dialogSignature) return;
    const value = current(), chosen = profile(), state = api.getState();
    const last = state.conversation?.messages?.filter(message => message.role === 'assistant' && message.text?.trim()).at(-1);
    const signature = JSON.stringify([projectId, value, error, pending, preparing(), preparationErrors.get(projectId), chosen?.id, api.isRunning(), last?.id]);
    if (dialogSignature === signature) return; dialogSignature = signature;
    const focused = document.activeElement, hadFocus = focused?.closest?.('.project-review-content') === content;
    const focusText = hadFocus && focused.tagName === 'BUTTON' ? focused.textContent : null;
    const focusSelect = hadFocus && focused.tagName === 'SELECT';
    const expanded = new Set([...content.querySelectorAll('details')].filter(detail => detail.open).map(detail => detail.dataset.service));
    const scroll = content.scrollTop;
    content.replaceChildren();
    const runError = (value.run && value.plan && value.run.revision === value.plan.revision) ? value.run.error : null;
    if (error || value.error || runError) content.append(node('p', 'project-review-error', error || value.error || runError));
    if (api.isRunning()) content.append(node('p', 'project-review-hint', 'The agent is still working. This review shows the current project; further edits may appear as it runs.'));
    if (last) { const update = node('div', 'project-review-update'); update.append(node('strong', null, 'Latest agent update'), node('p', null, last.text.slice(0, 500)), button('Read in chat', () => { close(); api.jumpToMessage?.(last.id); })); content.append(update); }
    if (value.run && (!chosen || value.run.revision !== value.plan?.revision)) {
      const snapshot = { id: value.run.profileId, services: value.run.steps, order: value.run.steps.map(step => step.id) };
      content.append(node('h3', null, `Current review · ${value.run.profileName || value.run.profileId}`), serviceMap(snapshot, value.run, true));
    }
    if (!chosen) content.append(node('p', null, 'No saved launch map yet. Ask your agent to prepare one from this project’s files.'));
    else {
      content.append(profileChooser());
      if (chosen.prerequisites?.length) { const requirements = node('ul', 'project-review-hint'); requirements.append(...chosen.prerequisites.map(item => node('li', null, item))); content.append(node('strong', null, 'Prerequisites'), requirements); }
      content.append(serviceMap(chosen, value.run?.revision === value.plan.revision ? value.run : null, true));
      if (chosen.preview) content.append(node('p', 'project-review-hint', 'Review opens ' + chosen.preview.url));
      if (value.run && value.run.revision !== value.plan.revision) content.append(node('p', 'project-review-hint', 'The saved map changed. Stop the current review before starting the new map.'));
    }
    const controls = node('div', 'project-review-actions'); actions(controls, true); content.append(controls);
    content.append(node('p', 'project-review-hint', 'Start review runs the displayed commands on your computer. Each interface opens in a preview window of its own, where you can select an element and attach it to chat; Stop review closes them. Running the project does not mark tests as passed.'));
    preparationStatus(content);
    ask.disabled = preparing();
    ask.textContent = preparing() ? 'Preparing…' : chosen ? 'Ask agent to update' : 'Ask agent to prepare';
    for (const detail of content.querySelectorAll('details')) if (expanded.has(detail.dataset.service)) detail.open = true;
    if (focusSelect) content.querySelector('select')?.focus({ preventScroll: true });
    else if (focusText) ([...content.querySelectorAll('button')].find(button => button.textContent === focusText && !button.disabled) || closeButton).focus({ preventScroll: true });
    content.scrollTop = scroll;
  }
  function sync() {
    const next = api.getState().projectId;
    if (next !== projectId) { if (dialog.open) close(); input.value = ''; projectId = next; error = ''; dialogSignature = ''; changed(); refresh(); }
    if (dialog.open) renderDialog();
  }
  window.addEventListener('relay-state', sync);
  window.addEventListener('relay-flow', () => { if ((window.relayFlow?.isPlan?.() || window.relayFlow?.isDeck?.()) && dialog.open) close(); refresh(); });
  // Read every two seconds while Your app shows at the top of Run, or the launch map is open or running.
  const shownInRun = () => { const host = document.getElementById('run-app'); return Boolean(host && !host.hidden && !host.parentElement?.closest('[hidden]')); };
  function poll() { clearTimeout(timer); if (!document.hidden && projectId && (shownInRun() || dialog.open || active(current().run))) refresh(); timer = setTimeout(poll, 2000); }
  // Flow's Your app card (#194) reads one line from here: whether a launch map exists, how its run stands, and the one
  // thing to do next. The card's details are render() above.
  function glance() {
    if (!projectId) return null;
    const value = current(), chosen = profile(), run = value.run, matches = Boolean(chosen && run && run.profileId === chosen.id && run.revision === value.plan?.revision);
    const preparation = value.preparation, destinations = run?.previews?.length ? run.previews : run?.preview ? [run.preview] : [];
    const failed = Boolean(error || value.error || preparationErrors.get(projectId) || (matches && (run.error || ['failed', 'blocked'].includes(run.status))) || (['failed', 'stopped', 'blocked', 'detached', 'lost'].includes(preparation?.status) && !chosen));
    const url = destinations[0]?.url || null;
    return {
      profile: Boolean(chosen), preparing: preparing(), approvals: preparation?.approvals || 0, failed, busy: pending,
      starting: matches && ['starting'].includes(run.status), ready: matches && run.status === 'ready',
      address: url ? url.replace(/^https?:\/\//, '').replace(/\/$/, '') : null,
      preview: url ? () => preview(url) : null, start: () => perform('start'), prepare: () => configure(),
      openPreparation: async () => { if (preparation?.id) await api.setTask(preparation.id); },
    };
  }
  window.relayProjectReview = { render, open, refresh, glance, label:() => preparing() ? 'Preparing project review…' : current().run?.status === 'ready' ? 'Project ready to review' : 'Run and review your project' };
  sync(); poll();
})();
