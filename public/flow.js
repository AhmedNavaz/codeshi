(() => {
  'use strict';
  // Normal-mode status cards (Activity in Agents, Your app in Run), Plan / Deck shell transitions, and the detail
  // modal sheet (#107, #162, #194, #203).
  const $ = id => document.getElementById(id), api = window.relayUI, shell = $('app-shell');
  const t = text => window.codeshiText ? window.codeshiText.t(text) : text; // i18n-ignore
  if (!api || !shell) return;
  const read = key => { try { return localStorage.getItem(key); } catch { return null; } };
  const write = (key, value) => { try { localStorage.setItem(key, value); } catch { /* A convenience only. */ } };
  const node = (tag, cls, text) => { const value = document.createElement(tag); if (cls) value.className = cls; if (text !== undefined) value.textContent = text; return value; };
  const button = (cls, text, handler) => { const value = node('button', cls, text); value.type = 'button'; value.addEventListener('click', handler); return value; };
  const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
  const clip = (text, length) => { const value = String(text || '').replace(/\s+/g, ' ').trim(); return value.length > length ? value.slice(0, length - 1) + '…' : value; };
  const agentNames = { codex: 'Codex', claude: 'Claude', gemini: 'Gemini' };
  const agentName = (provider, local = false) => local ? 'The local model' : agentNames[provider] || 'The agent';

  // The window shows Normal, Plan (#162) or Workspace Deck (#203). Auto routing is its own setting, chosen in the
  // model picker.
  const VIEW_KEY = 'throughline:view';
  let view = 'normal', saved = null, scheduled = false, restored = false;
  const planButton = $('open-plan'), planLabel = $('open-plan-label');
  const deckButton = $('open-deck'), deckLabel = $('open-deck-label'), deckBadge = $('open-deck-state');
  const sidebarDeck = $('sidebar-open-deck'), sidebarDeckDot = $('sidebar-deck-dot');
  const mac = /Mac|iPhone|iPad/.test(navigator.platform || ''), deckShortcut = mac ? '⇧⌘D' : 'Ctrl+Shift+D';
  const availableProjects = () => (api.getState().projects || []).filter(project => project.available !== false);
  const routing = () => api.getState().conversation?.routing || null, routed = () => Boolean(routing());
  const modeChanged = () => window.dispatchEvent(new CustomEvent('relay-flow', { detail: { on: false, view, routed: routed() } }));

  // Legacy task automation saved without routing (from before Flow mode was removed) is handed back to manual control.
  let routingReleasing = false;
  const needsManualControl = () => {
    const execution = api.getState().conversation?.execution;
    return Boolean(!routing() && (execution?.defaults?.mode === 'flow' || execution?.active?.mode === 'flow'));
  };
  async function releaseRouting() {
    if (!needsManualControl() || routingReleasing) return;
    routingReleasing = true;
    try { await api.setRouting({ mode: null }); } catch { /* Tried again when the workspace is idle. */ }
    finally { routingReleasing = false; schedule(); }
  }

  const sidePanels = () => window.relaySidebar ? ['agents', 'brief', 'timeline'] : ['agents', 'git', 'brief', 'timeline'];
  const openSidePanel = () => sidePanels().find(name => $(`${name}-panel`) && !$(`${name}-panel`).hidden) || null;
  const detail = $('flow-detail'), detailBody = $('flow-detail-body');
  let detailPanel = null, detailFocus = null, detailScheduled = false, detailScope = null;
  const scope = () => `${api.getState().projectId || ''}:${api.getState().taskId || ''}`;
  const panelInfo = {
    agents: ['Your agents', 'What each agent has left, and how messages are routed. Handoff follows the routing mode.'],
    timeline: ['Your timeline', 'Explore saved checkpoints and preview a restore before changing files.'],
    git: ['Your changes', 'Review the workspace diff, stage files, and commit when ready.'],
    brief: ['Workspace context', 'The instructions and context your agents share.'],
    review: ['Code review', 'Feedback on a saved snapshot of your changes.'],
  };
  const panelAPI = name => { const key = { agents: 'relayAgents', timeline: 'relayTimeline', git: 'relayGit', brief: 'relayBrief', review: 'relayReviews' }[name]; return key ? window[key] : null; };

  // Plan and Deck have no docked side panels: any panel opened there, such as Agents from ⌘K, shows in this sheet instead.
  const sheeted = () => view !== 'normal';
  function releaseDetail() {
    if (!detailPanel) return;
    const panel = $(`${detailPanel}-panel`);
    if (panel) (detailPanel === 'git' ? document.querySelector('.sidebar') || shell : shell).append(panel);
    detailPanel = null;
  }
  function showSheet(name) {
    if (!panelInfo[name]) return;
    if (detailPanel && detailPanel !== name) { const old = detailPanel; releaseDetail(); if (old === 'review') panelAPI(old)?.closePanel?.(); else panelAPI(old)?.close?.(); }
    if (!detailPanel) detailFocus = document.activeElement;
    detailPanel = name;
    detailScope = scope();
    const [title, description] = panelInfo[name];
    const surface = view === 'deck' ? 'Deck' : 'Plan', eyebrow = detail?.querySelector('.flow-detail-eyebrow'), closeBtn = $('flow-detail-close');
    if (eyebrow) eyebrow.textContent = `${surface} / Details`;
    if (closeBtn) { const x = node('span', '', '×'); x.setAttribute('aria-hidden', 'true'); closeBtn.replaceChildren(`Back to ${surface} `, x); }
    $('flow-detail-title').textContent = title; $('flow-detail-description').textContent = description;
    detailBody.append($(`${name}-panel`));
    if (!detail.open) detail.showModal();
    $('flow-detail-close')?.focus();
  }
  function closeDetail() {
    const name = detailPanel;
    if (!name && !detail?.open) return;
    releaseDetail();
    if (name === 'review') panelAPI(name)?.closePanel?.(); else if (name) panelAPI(name)?.close?.();
    if (detail?.open) detail.close();
    if (detailFocus?.isConnected && !detailFocus.closest?.('[hidden]')) detailFocus.focus();
    detailFocus = null;
    detailScope = null;
  }
  // Reuse the working controls and data in Plan's modal sheet without cloning DOM state.
  function syncDetail() {
    detailScheduled = false;
    if (!sheeted() || !detail) return;
    const shown = ['agents', 'git', 'brief', 'timeline', 'review'].filter(name => $(`${name}-panel`)?.hidden === false);
    const name = shown.find(item => item !== detailPanel) || shown[0];
    if (!name) { if (detailPanel) closeDetail(); return; }
    if (name === detailPanel) return;
    showSheet(name);
  }
  function scheduleDetail() { if (!detailScheduled) { detailScheduled = true; Promise.resolve().then(syncDetail); } }

  // ---- Panels (#194) shown in Normal view: Activity at the top of Agents, and Your app at the top of Run.
  const cardOff = id => id === 'app' && window.relayExperimental?.enabled('review') === false;
  function makeCard(card, prefix = 'normal-card') {
    const element = node('section', 'flow-card flow-panel'), head = node('header', 'flow-panel-head'), icon = node('i', 'flow-panel-icon'), title = node('h3', 'flow-panel-title', card.title);
    const count = node('span', 'flow-panel-count'), state = node('span', 'flow-panel-state'), tools = node('span', 'flow-panel-tools'), body = node('div', 'flow-panel-body'), foot = node('div', 'flow-panel-foot');
    element.id = `${prefix}-${card.id}`; element.dataset.card = card.id; element.dataset.state = 'idle'; title.id = `${prefix}-${card.id}-title`; element.setAttribute('aria-labelledby', title.id);
    icon.setAttribute('aria-hidden', 'true'); count.hidden = true;
    head.append(icon, title, count, state, tools); element.append(head, body, foot);
    return { ...card, element, head, count, state, tools, body, foot, signature: null, shown: true, quiet: false, attention: false, live: false, label: card.title };
  }
  const normalCards = [
    { ...makeCard({ id: 'activity', title: 'Activity' }), host: 'agents-activity' },
    { ...makeCard({ id: 'app', title: 'Your app' }), host: 'run-app' },
  ];
  function headline(card, { shown = true, count = '', word = '', live = false, attention = false, quiet = false, label = '' } = {}) {
    card.shown = shown; card.live = shown && live; card.attention = shown && attention; card.quiet = quiet; card.label = label || card.title;
    card.element.hidden = !shown; card.element.dataset.state = card.attention ? 'attention' : card.live ? 'live' : 'idle';
    const total = count ? String(count) : '';
    card.count.hidden = !total; if (card.count.textContent !== total) card.count.textContent = total;
    if (typeof word === 'string' && card.state.textContent !== word) card.state.textContent = word;
  }
  const mark = (cls, icon) => { const value = node('i', cls); if (icon) value.dataset.icon = icon; value.setAttribute('aria-hidden', 'true'); return value; };
  const actionButton = (text, handler, { icon = '', hint = '', primary = false, disabled = false } = {}) => {
    const value = button(`flow-action${primary ? ' flow-action-primary' : ''}`, undefined, handler);
    if (icon) value.append(mark('flow-action-icon', icon));
    value.append(node('span', undefined, text)); if (hint) value.title = hint; value.disabled = Boolean(disabled);
    return value;
  };
  const buttonName = item => item?.dataset?.key || item?.getAttribute?.('aria-label') || item?.textContent || '';
  function redraw(card, draw) {
    const focused = card.element.contains(document.activeElement) ? document.activeElement : null, name = buttonName(focused);
    draw();
    if (!focused || focused.isConnected || !name) return;
    [...card.element.querySelectorAll('button')].find(item => buttonName(item) === name && !item.disabled)?.focus({ preventScroll: true });
  }

  function keepFocus(move) {
    const focused = document.activeElement;
    move();
    if (focused && focused !== document.body && focused !== document.activeElement && focused.isConnected && !focused.closest('[hidden]')) focused.focus({ preventScroll: true });
  }
  // In Plan and Deck views the header spans the whole window; returning to Normal puts it back in the main column.
  const header = $('conversation-header');
  let headerMarker = null;
  function liftHeader() {
    if (!header || headerMarker) return;
    headerMarker = node('span'); headerMarker.hidden = true;
    header.parentNode.insertBefore(headerMarker, header);
    if (shell.children[0]) shell.insertBefore(header, shell.children[0]); else shell.append(header);
  }
  function dropHeader() {
    if (!headerMarker) return;
    headerMarker.parentNode.insertBefore(header, headerMarker); headerMarker.remove(); headerMarker = null;
  }

  const resetWords = value => { const at = new Date(value || ''); if (Number.isNaN(at.getTime())) return ''; return 'resets ' + at.toLocaleString(undefined, at.toDateString() === new Date().toDateString() ? { hour: 'numeric', minute: '2-digit', hour12: true } : { weekday: 'short', hour: 'numeric', minute: '2-digit', hour12: true }); };
  const when = value => { const at = new Date(value || ''); if (Number.isNaN(at.getTime())) return ''; return at.toLocaleString(undefined, at.toDateString() === new Date().toDateString() ? { hour: 'numeric', minute: '2-digit', hour12: true } : { weekday: 'short', hour: 'numeric', minute: '2-digit', hour12: true }); };
  const cap = text => text ? text[0].toUpperCase() + text.slice(1) : '';

  // ---- Activity: what's happening in the open conversation, steps, and why the agent was chosen.
  function planFor() {
    const c = api.getState().conversation, last = c?.lastRun, running = api.isRunning();
    const held = !running && last && last.status !== 'complete' && last.plan?.steps?.some(step => step.status !== 'done');
    const run = running ? c?.activeRun : held ? last : null;
    return { steps: run?.plan?.steps || [], held: Boolean(held), running, run };
  }
  const currentStep = steps => steps.find(step => step.status === 'active') || steps.find(step => step.status === 'pending') || null;
  function waitingPlan() {
    const plan = window.relayOrchestration?.waiting?.();
    if (!plan) return null;
    const count = plan.steps?.length || 0;
    if (plan.status === 'planning') return { chip: 'Planning', text: `${agentName(plan.planner?.provider)} is drafting the plan. Its cards show on the Plan when they’re ready.` };
    if (plan.status === 'moved') return { chip: 'Drafts waiting', board: true, text: `${plural(plan.drafts, 'drafted card')} ${plan.drafts === 1 ? 'waits' : 'wait'} on the Plan. Nothing from ${plan.drafts === 1 ? 'it' : 'them'} runs until you accept ${plan.drafts === 1 ? 'it' : 'them'}.` };
    if (plan.status === 'draft') return { chip: 'Plan waiting', text: count ? `A plan of ${plural(count, 'step')} is waiting. Nothing from it runs until you approve it.` : 'An empty plan is waiting. Open the plan to add its steps.' };
    if (window.relayOrchestration?.notReady?.()) return { chip: 'Draft not used', board: true, text: plan.status === 'interrupted' ? 'Drafting cards stopped, so nothing was added to the Plan.' : `${agentName(plan.planner?.provider)}’s drafted cards couldn’t be used, so nothing was added to the Plan. Draft again or dismiss it there.` };
    return null;
  }
  const tierWords = { light: 'a small task', standard: 'a medium task', deep: 'a complex task' };
  function runAgent(run) {
    const model = run.model ? (window.relayModelPicker?.modelName?.(run.provider, run.model) || run.model) : '';
    return `${agentName(run.provider, run.local)}${model ? ` · ${model}` : ''}${run.effort ? ` (${run.effort})` : ''}`;
  }
  function decision(run) {
    const agent = runAgent(run), name = agentName(run.provider, run.local), why = run.routing?.reason || '';
    if (run.relation === 'review' || run.review) return { kind: 'review', title: `${name} reviewed the changes`, why: '' };
    if (run.retryOf) return { kind: 'retry', title: `Tests failed, so it tried again with ${agent}`, why: 'One step up from the run that failed, once only.' };
    if (run.fallback?.from) return { kind: 'handoff', title: `Switched from ${agentName(run.fallback.from)} to ${agent}`, why: run.fallback.reason || 'The first choice was near its usage limit.' };
    if (run.relation === 'continuation' && run.previousProvider) return { kind: 'handoff', title: `Handed the task from ${agentName(run.previousProvider)} to ${agent}`, why };
    if (run.relation === 'continuation') return { kind: 'refresh', title: `Continued with a fresh ${name} session`, why: why || 'Started over with the task’s brief so the agent’s context stays small.' };
    if (run.routing) return { kind: 'route', title: `Chose ${agent}${tierWords[run.routing.tier] ? ` for ${tierWords[run.routing.tier]}` : ''}`, why };
    return { kind: 'manual', title: `You chose ${agent}`, why: '' };
  }
  function outcome(run) {
    if (run.errorCategory === 'quota') return { text: 'Stopped at a usage limit', tone: 'bad' };
    if (run.status === 'interrupted') return { text: 'Stopped', tone: 'muted' };
    if (run.status === 'failed' || run.status === 'incomplete') return { text: 'Didn’t finish', tone: 'bad' };
    const check = run.check?.status;
    if (check === 'passed') return { text: 'Tests passed', tone: 'good' };
    if (check === 'failed') return { text: 'Tests failed', tone: 'bad' };
    if (check === 'deferred') return { text: 'Tests wait for your review', tone: 'muted' };
    if (check === 'running') return { text: 'Testing…', tone: 'muted' };
    return { text: 'Done', tone: 'muted' };
  }
  function happening() {
    const c = api.getState().conversation, runs = c?.runs || [], active = api.isRunning() ? c?.activeRun : null;
    if (active && !active.purpose && active.routing) return { run: active, ...decision(active) };
    const finished = runs.filter(run => run.endedAt && run.relation !== 'assessment');
    const last = finished[finished.length - 1];
    return last ? { run: last, ...decision(last) } : null;
  }
  const phaseWords = { starting: 'starting', probing: 'checking usage', reasoning: 'thinking', responding: 'writing', tool: 'running tools', compacting: 'organizing its context', approval: 'waiting for you' };
  const elapsedWords = since => { const seconds = Math.max(0, Math.round((Date.now() - Date.parse(since || '')) / 1000)); if (!Number.isFinite(seconds)) return ''; const minutes = Math.floor(seconds / 60); return minutes >= 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : minutes ? `${minutes}m ${seconds % 60}s` : `${seconds}s`; };
  const modelLabel = run => run?.model ? (window.relayModelPicker?.modelName?.(run.provider, run.model) || run.model) : '';
  const runIcon = run => run?.connection === 'local' || run?.local === true ? 'local' : run?.provider || '';
  const showLatest = () => { const jump = $('jump-latest'), scroller = $('messages-scroll'); if (jump && !jump.hidden) jump.click(); else if (scroller) scroller.scrollTop = scroller.scrollHeight; };
  function activityView(state) {
    const c = state.conversation, view = { tone: 'idle', word: '', lead: null, notices: [], steps: [], held: false, queue: 0, paused: false, label: '' };
    if (!c) return view;
    const approvals = c.pendingApprovals || [], running = api.isRunning() && c.activeRun ? c.activeRun : null, plan = waitingPlan(), { steps, held } = planFor();
    const split = (c.splitRuns || []).findLast?.(run => run.status === 'working'), last = running ? null : c.lastRun || null, done = steps.filter(step => step.status === 'done').length;
    const agent = run => agentName(run?.provider, run?.connection === 'local' || run?.local === true);
    view.queue = (c.queue || []).length; view.paused = Boolean(c.queuePaused); view.waitsForSlot = Boolean(c.queueWaitsForSlot);
    if (c.handoffOffer) {
      const offer = c.handoffOffer, same = offer.from.provider === offer.to.provider, name = (provider, model, fallback) => fallback || (model ? window.relayModelPicker?.modelName?.(provider, model) || model : agentName(provider));
      view.notices.push({ text: same
        ? `${name(offer.from.provider, offer.from.model, offer.from.modelName)} has used ${Math.round(offer.from.usedPercent)}% of its limit. Switch to ${name(offer.to.provider, offer.to.model, offer.to.modelName)}${offer.to?.billingSource !== 'subscription' ? ' and accept its charges' : ''} in the chat.`
        : `${agentName(offer.from.provider)} has used ${Math.round(offer.from.usedPercent)}% of its limit. Hand off to ${agentName(offer.to.provider)}${offer.to?.billingSource !== 'subscription' ? ' and accept its charges' : ''} in the chat.`, label: 'Show', run: showLatest });
    }
    if (plan?.chip === 'Plan waiting') view.notices.push({ text: plan.text, label: 'Open plan', run: () => window.relayPlanView?.open?.() });
    else if (plan?.board) view.notices.push({ text: plan.text, label: 'Open the Plan', run: () => window.relayBoard?.open?.() });
    if (approvals.length) {
      const asking = approvals.every(item => item.kind === 'question');
      view.tone = 'attention'; view.word = 'Needs you'; view.steps = steps;
      view.lead = { icon: runIcon(running), title: running ? agent(running) : 'The agent', model: modelLabel(running), detail: asking ? (approvals.length === 1 ? 'Has a question for you' : `Has ${approvals.length} questions for you`) : approvals.length === 1 ? 'Waiting for your approval' : `Waiting for ${approvals.length} approvals`, since: running?.startedAt || null, action: { label: asking ? 'Answer' : 'Review', run: showLatest, hint: 'Show it in the chat' } };
    } else if (running) {
      view.tone = 'live'; view.word = 'Working'; view.steps = steps;
      if (running.purpose === 'routing') view.lead = { icon: runIcon(running), title: 'Choosing an agent', detail: `${agent(running)} is ${running.phase === 'probing' ? 'checking usage' : 'rating the task'}`, since: running.startedAt };
      else if (running.purpose === 'review') view.lead = { icon: runIcon(running), title: agent(running), model: modelLabel(running), detail: 'Reviewing the changes', since: running.startedAt };
      else view.lead = { icon: runIcon(running), title: agent(running), model: modelLabel(running), detail: cap(phaseWords[running.phase] || 'working'), since: running.startedAt, progress: steps.length ? { done, total: steps.length } : null };
    } else if (c.resume || c.limitSwitching) {
      const waiting = c.resume?.providers?.[0], reset = c.resume?.resetsAt ? resetWords(c.resume.resetsAt) : '';
      view.tone = 'live'; view.word = 'Waiting';
      view.lead = { icon: waiting || '', title: `Waiting for ${agentName(waiting)}’s limit`, detail: reset ? cap(reset) : 'Continues when it resets' };
    } else if (plan) {
      view.tone = plan.chip === 'Planning' ? 'live' : plan.chip === 'Plan waiting' ? 'attention' : 'idle';
      view.word = plan.chip === 'Planning' ? 'Planning' : plan.chip === 'Plan waiting' ? 'Needs you' : '';
      if (plan.chip === 'Planning') view.lead = { icon: '', title: 'Drafting a plan', detail: 'Its cards show on the Plan when they’re ready' };
    } else if (split) {
      const model = window.relaySplitProgress?.describe?.(c), asking = model?.rows.find(row => row.task?.approvals);
      view.tone = asking ? 'attention' : 'live'; view.word = asking ? 'Needs you' : 'Working'; view.split = true;
      view.lead = { icon: '', title: model ? (model.layout === 'unknown' ? model.title : cap(model.shape)) : `Working in ${plural(split.cards?.length || 2, 'part')}`, detail: model ? (model.asking ? model.summary : [model.where, model.summary].filter(Boolean).join(' · ')) : 'Working', since: split.startedAt || null,
        ...(model ? { progress: { done: model.done, total: model.parts, word: 'part' } } : {}),
        ...(asking ? { action: { label: 'Answer', run: () => window.relaySplitProgress.watch(asking.task), hint: `Open “${asking.label}”` } } : {}) };
    } else if (last && !state.taskDraft) {
      const files = c.checkpoints?.[last.id]?.files, ended = outcome(last), stopped = last.status !== 'complete';
      const recap = last.plan?.steps || [];
      view.steps = held ? steps : !stopped && recap.every(step => step.status === 'done') ? recap : []; view.held = Boolean(held);
      view.tone = stopped && last.status !== 'interrupted' ? 'attention' : 'idle';
      view.word = last.status === 'interrupted' ? 'Stopped' : last.errorCategory === 'quota' ? 'At a limit' : stopped ? 'Didn’t finish' : 'Done';
      const detail = held && steps.length ? `Stopped at step ${Math.min(done + 1, steps.length)} of ${steps.length}` : [ended.text, files && !stopped ? `${plural(files, 'file')} changed` : ''].filter(Boolean).join(' · ');
      view.lead = { icon: runIcon(last), title: agent(last), model: modelLabel(last), detail, at: when(last.endedAt) };
    }
    if (!view.lead && !view.notices.length) view.word = view.queue ? (view.paused ? 'Queue paused' : 'Queued') : 'Idle';
    if (c.handoffOffer) { view.tone = 'attention'; view.word = 'Needs you'; }
    view.label = c.handoffOffer ? 'Handoff needs your approval' : view.lead ? [view.lead.title, view.lead.detail, view.lead.progress && !view.split ? `step ${Math.min(view.lead.progress.done + 1, view.lead.progress.total)} of ${view.lead.progress.total}` : ''].filter(Boolean).join(' · ') : view.notices[0]?.text || (view.queue ? `${plural(view.queue, 'message')} queued${view.paused ? ' · paused' : ''}` : '');
    return view;
  }
  function shortDecision(row) {
    const run = row.run;
    if (row.kind === 'route') return tierWords[run.routing?.tier] ? `Chosen for ${tierWords[run.routing.tier]}` : 'Chosen by routing';
    if (row.kind === 'retry') return 'A second try, after tests failed';
    if (row.kind === 'handoff') { const from = run.fallback?.from || run.previousProvider; return from ? `Took over from ${agentName(from)}` : 'Took over the task'; }
    if (row.kind === 'refresh') return 'Continued in a fresh session';
    return row.title;
  }
  const scopeId = () => scope();
  let activityScope = '';
  function tickClock(card) { const clock = card.clock; if (!clock?.element) return; const text = elapsedWords(clock.since); if (text && clock.element.textContent !== text) clock.element.textContent = text; }
  const STEPS_SHOWN = 7, STEPS_AROUND = 5;
  function stepList(steps, held) {
    const list = node('ol', 'flow-steps'), current = currentStep(steps), long = steps.length > STEPS_SHOWN;
    const at = current ? steps.indexOf(current) : steps.length - 1, from = long ? Math.max(0, Math.min(at - 1, steps.length - STEPS_AROUND)) : 0, to = long ? from + STEPS_AROUND : steps.length;
    const more = (cls, text) => { const item = node('li', `flow-step flow-step-more ${cls}`), tick = node('span', 'flow-step-mark'); tick.setAttribute('aria-hidden', 'true'); item.append(tick, node('span', 'flow-step-text', text)); return item; };
    if (from) list.append(more('done', `${plural(from, 'earlier step')} done`));
    for (const step of steps.slice(from, to)) {
      const item = node('li', `flow-step ${step.status}`), tick = node('span', 'flow-step-mark'); tick.setAttribute('aria-hidden', 'true');
      item.append(tick, node('span', 'flow-step-text', step.text));
      if (held && step.status === 'active') item.dataset.held = 'true';
      if (step === current && !held && step.status === 'active') item.setAttribute('aria-current', 'step');
      item.setAttribute('aria-label', `${step.status === 'done' ? 'Done' : step.status === 'active' ? (held ? 'Stopped at' : 'Now') : 'To do'}: ${step.text}`);
      list.append(item);
    }
    if (to < steps.length) list.append(more(steps.slice(to).every(step => step.status === 'done') ? 'done' : 'pending', `${plural(steps.length - to, 'more step')}`));
    return list;
  }
  function splitStepList(split) {
    const stepped = split.layout === 'mixed', numbered = split.layout === 'chain';
    const list = node('ol', `flow-split-steps${stepped ? ' flow-split-stepped' : ''}`);
    list.setAttribute('aria-label', `The steps of “${split.run.group || 'this message'}”`);
    const heading = (label, note) => { const li = node('li', 'flow-split-step'); li.setAttribute('role', 'presentation'); li.append(node('span', '', label)); if (note) li.append(node('span', 'flow-split-step-note', note)); return li; };
    const stepItem = row => {
      const li = node('li', 'flow-split-step-item');
      li.dataset.state = row.state;
      if (row.kind !== 'part') li.dataset.kind = row.kind;
      const tick = node('span', 'flow-step-mark'); tick.setAttribute('aria-hidden', 'true');
      const main = node('div', 'flow-split-step-main'), head = node('div', 'flow-split-step-head'), sub = node('div', 'flow-split-step-sub');
      if (numbered && row.step !== undefined) { const num = node('span', 'flow-split-num', `${row.step + 1}`); num.setAttribute('aria-hidden', 'true'); head.append(num); }
      const title = node('span', 'flow-split-step-title', row.label); title.title = row.label; head.append(title);
      if (row.size) { const size = node('span', 'flow-split-size', row.size); size.dataset.size = row.size; size.title = row.sizeWhy; head.append(size); }
      const words = row.kind === 'review' && row.state === 'waiting' ? 'After every part' : row.doing ? `${row.words} · ${clip(row.doing, 56)}` : row.words;
      const statusEl = node('span', 'flow-split-step-status', words); statusEl.title = row.doing ? `${row.words} · ${row.doing}` : words; sub.append(statusEl);
      if (row.agent) {
        const icon = node('i', `agent-icon ${row.provider}`), agent = node('span', 'flow-split-agent', row.agent);
        icon.setAttribute('aria-hidden', 'true'); agent.title = row.agent;
        sub.append(node('span', 'task-row-sub', '·'), icon, agent);
      }
      main.append(head, sub); li.append(tick, main);
      if (row.task?.approvals) {
        const act = button('flow-row-action', 'Answer', () => window.relaySplitProgress.watch(row.task));
        act.title = `Open “${row.label}” to answer`;
        li.append(act);
      }
      return li;
    };
    if (stepped) {
      for (const step of split.steps) {
        list.append(heading(`Step ${step.step + 1}`, step.rows.length > 1 ? `${step.rows.length} side by side` : ''));
        for (const row of step.rows) list.append(stepItem(row));
      }
    } else for (const row of split.rows.filter(row => row.kind === 'part')) list.append(stepItem(row));
    const extra = split.rows.filter(row => row.kind !== 'part');
    if (extra.length && stepped) list.append(heading('Then', 'checked together'));
    for (const row of extra) list.append(stepItem(row));
    return list;
  }
  function renderActivity(card) {
    const state = api.getState(), nextScope = scopeId();
    if (nextScope !== activityScope) { activityScope = nextScope; }
    const view = activityView(state), row = happening(), reason = row && row.kind !== 'manual' ? row : null;
    const splitModel = view.split ? window.relaySplitProgress?.describe?.(state.conversation) : null;
    const splitStopping = view.split ? Boolean(window.relaySplitProgress?.stopping?.()) : false;
    const splitSig = splitModel ? [splitModel.run.id, splitModel.shape, splitModel.where, splitModel.summary, splitModel.done, splitModel.parts, splitStopping, splitModel.rows.map(item => [item.key, item.label, item.state, item.words, item.doing, item.agent, item.size, item.step, item.task?.approvals || 0, Boolean(item.task?.conversationId)])] : null;
    headline(card, { word: view.word, live: view.tone === 'live', attention: view.tone === 'attention', quiet: !view.lead && !view.notices.length && !view.queue, label: view.label });
    const signature = JSON.stringify([state.projectId, state.taskId, view, splitSig, reason ? [reason.run.id, reason.kind, reason.title, reason.why] : null]);
    if (signature === card.signature) { tickClock(card); return; }
    card.signature = signature; card.clock = null;
    const body = card.body; body.replaceChildren(); card.foot.replaceChildren();
    if (view.lead) {
      const lead = node('div', 'flow-now'), line = node('div', 'flow-now-line'), who = node('span', 'flow-now-who'), sub = node('div', 'flow-now-sub');
      lead.dataset.tone = view.tone;
      who.append(node('strong', undefined, view.lead.title)); if (view.lead.model) who.append(node('span', 'flow-now-model', view.lead.model));
      line.append(mark(view.lead.icon ? `agent-icon ${view.lead.icon}` : 'flow-now-mark'), who);
      if (view.lead.since) { const time = node('span', 'flow-now-time', elapsedWords(view.lead.since)); card.clock = { element: time, since: view.lead.since }; line.append(time); }
      else if (view.lead.at) line.append(node('span', 'flow-now-time', view.lead.at));
      sub.append(node('span', 'flow-now-detail', view.lead.detail));
      if (view.lead.progress && !view.split) sub.append(node('span', 'flow-now-count', `${view.lead.progress.done} of ${view.lead.progress.total} done`));
      if (view.lead.action) { const act = button('flow-now-action', view.lead.action.label, () => view.lead.action.run()); if (view.lead.action.hint) act.title = view.lead.action.hint; sub.append(act); }
      lead.append(line, sub);
      if (view.split && splitModel && window.relaySplitProgress?.bar) {
        lead.append(window.relaySplitProgress.bar(splitModel, 'flow-split-bar flow-now-split-bar'));
      } else if (view.lead.progress) {
        const bar = node('div', 'flow-progress'), { done, total } = view.lead.progress;
        bar.style.setProperty('--done', `${Math.round(done / total * 100)}%`);
        bar.setAttribute('role', 'progressbar'); bar.setAttribute('aria-valuemin', '0'); bar.setAttribute('aria-valuemax', String(total)); bar.setAttribute('aria-valuenow', String(done)); bar.setAttribute('aria-label', `${done} of ${plural(total, view.lead.progress.word || 'step')} done`);
        lead.append(bar);
      }
      body.append(lead);
    }
    for (const notice of view.notices) {
      const item = node('div', 'flow-notice'); item.append(node('span', 'flow-notice-text', notice.text));
      if (notice.label) item.append(button('flow-now-action', notice.label, () => notice.run()));
      body.append(item);
    }
    if (view.split && splitModel?.rows?.length) body.append(splitStepList(splitModel));
    else if (view.steps.length) body.append(stepList(view.steps, view.held));
    if (view.queue) body.append(node('p', 'flow-queued', `${plural(view.queue, 'message')} queued after this${view.paused ? ' · paused' : view.waitsForSlot ? ' · starts when a task finishes' : ''}`));
    if (view.split && window.relaySplitProgress?.stop) {
      card.foot.append(actionButton(splitStopping ? 'Stopping…' : 'Stop', () => window.relaySplitProgress.stop(), { hint: 'Stop every part', disabled: splitStopping }));
    }
    if (reason && view.lead && !view.split) {
      const why = node('div', 'flow-why'), title = node('span', 'flow-why-title');
      why.dataset.kind = reason.kind; title.append(mark('flow-why-icon'), node('span', undefined, shortDecision(reason))); why.append(title);
      if (reason.why) { why.append(node('span', 'flow-why-reason', reason.why)); }
      body.append(why);
    }
  }

  // ---- Your app: the launch map's services and how they stand (project-review.js draws them into #run-app).
  function renderApp(card) {
    const review = window.relayProjectReview, app = !cardOff('app') && review?.glance ? review.glance() : null;
    if (!app) { headline(card, { shown: false }); return; }
    review.render(card);
    const word = app.approvals ? 'Needs you' : app.failed ? 'Didn’t start' : app.ready ? 'Running' : app.starting ? 'Starting' : app.preparing ? 'Preparing' : '';
    const label = app.approvals ? 'Preparing your app needs your approval' : app.preparing ? 'Preparing how to run your app' : app.failed ? 'Your app didn’t start' : app.ready ? (app.address ? `Running at ${app.address}` : 'Your app is running') : app.starting ? 'Starting your app' : app.profile ? 'Start your app' : 'Set up your app';
    headline(card, { word, live: Boolean(app.ready || app.starting || app.preparing), attention: Boolean(app.approvals || app.failed), label });
  }

  const renderers = { activity: renderActivity, app: renderApp };
  const VIEW_NOTES = { normal: 'Normal view.', plan: 'Plan view. The chat is on the right.', deck: 'Workspace Deck.' };
  function applyView(target, remember) {
    const from = view;
    if (from === target) return false;
    if (from === 'normal') {
      saved = { panel: openSidePanel(), bottom: window.relayPanel?.isOpen?.() ? window.relayPanel.active() : null };
      window.relayAgents?.close?.(); window.relayGit?.close?.(); window.relayBrief?.close?.(); window.relayTimeline?.close?.(); window.relayReviews?.closePanel?.();
      if (saved.bottom) window.relayPanel?.hide?.();
    } else closeDetail();
    if (from === 'plan') { shell.classList.remove('plan'); window.relayBoard?.hide?.(); }
    if (from === 'deck') { shell.classList.remove('deck'); window.relayDeck?.hide?.(); }
    view = target;
    if (target === 'normal') {
      window.relayPanel?.hide?.();
      const previous = saved; saved = null;
      keepFocus(dropHeader);
      if (previous?.panel) api.showSidePanel?.(previous.panel);
      if (previous?.bottom) window.relayPanel?.show?.(previous.bottom);
    } else if (target === 'plan') {
      keepFocus(liftHeader);
      shell.classList.add('plan');
      window.relayBoard?.show?.();
    } else if (target === 'deck') {
      keepFocus(liftHeader);
      shell.classList.add('deck');
      window.relayDeck?.show?.();
    }
    if (remember) write(VIEW_KEY, view === 'plan' ? 'plan' : view === 'deck' ? 'deck' : 'chat');
    render();
    modeChanged();
    api.announce?.(VIEW_NOTES[view]);
    return true;
  }
  function changeView(target, remember = true) {
    if (!['normal', 'plan', 'deck'].includes(target)) return false;
    if (target === view) return true;
    if (target === 'plan' && window.relayExperimental?.enabled('plan') === false) { api.showNotice?.('The Plan is turned off. Turn it on in Settings › Experimental.'); return false; }
    if (target === 'plan' && !api.getState().projectId) { api.showNotice?.('Open a workspace to use the Plan.'); return false; }
    if (target === 'deck' && availableProjects().length < 2) { api.showNotice?.('Add a second workspace to use Workspace Deck.'); return false; }
    // A card with unsaved edits asks before the Plan goes.
    if (view === 'plan' && window.relayBoard?.canLeave?.() === false) return false;
    return applyView(target, remember);
  }

  function brand() {
    const state = api.getState(), mark = $('flow-brand');
    if (mark) {
      mark.hidden = view === 'normal';
      mark.dataset.view = view;
      const word = mark.querySelector('.flow-brand-name');
      const titleWord = view === 'deck' ? 'Deck' : 'Plan';
      if (word && word.textContent !== titleWord) word.textContent = titleWord;
      const button = $('flow-brand-workspace');
      if (button && view === 'deck') {
        button.hidden = true;
      } else if (button) {
        // The workspace name opens the workspace menu, since Plan has no sidebar to switch from.
        const name = state.projects?.find(project => project.id === state.projectId)?.name || '';
        const others = (state.projects || []).filter(project => project.id !== state.projectId && project.available !== false);
        const waiting = others.reduce((sum, project) => sum + (project.pendingApprovals || 0), 0), working = others.filter(project => project.runningConversationId).length;
        const note = [waiting ? `${plural(waiting, 'approval')} waiting in other workspaces` : '', working ? `${working === 1 ? 'An agent is' : `${working} agents are`} working in ${working === 1 ? 'another workspace' : 'other workspaces'}` : ''].filter(Boolean).join('; ');
        const signature = JSON.stringify([name, waiting, working]);
        if (button.dataset.signature !== signature) {
          button.dataset.signature = signature;
          const parts = [node('span', '', name)];
          if (waiting) { const badge = node('span', 'flow-brand-badge waiting', String(waiting)); badge.setAttribute('aria-hidden', 'true'); parts.push(badge); }
          if (working) { const dot = node('span', 'flow-brand-badge working'); dot.setAttribute('aria-hidden', 'true'); parts.push(dot); }
          button.replaceChildren(...parts);
        }
        button.hidden = !name; button.title = `${name}: switch workspace${note ? `. ${note}` : ''}`; button.setAttribute('aria-label', `Workspace: ${name}.${note ? ` ${note}.` : ''} Switch workspace`);
      }
    }
  }
  function render() {
    const state = api.getState(), noWorkspace = !state.projectId, inPlan = view === 'plan', inDeck = view === 'deck';
    const others = availableProjects().filter(project => project.id !== state.projectId);
    const otherWaiting = others.reduce((sum, project) => sum + (project.pendingApprovals || 0), 0);
    const canDeck = availableProjects().length >= 2;
    if (deckButton) {
      deckButton.hidden = !canDeck && !inDeck;
      deckButton.setAttribute('aria-pressed', String(inDeck));
      const label = inDeck ? t('Exit Deck') : t('Deck');
      if (deckLabel && deckLabel.textContent !== label) deckLabel.textContent = label;
      const deckTitle = inDeck ? t('Exit Deck: return to your workspace') : `${t('Workspace Deck: steer 2–4 workspaces side by side')}${otherWaiting ? ` · ${plural(otherWaiting, 'approval')} waiting` : ''} (${deckShortcut})`;
      if (deckButton.title !== deckTitle) { deckButton.title = deckTitle; deckButton.setAttribute('aria-label', deckTitle); }
      if (deckBadge) {
        deckBadge.hidden = inDeck || !otherWaiting;
        if (otherWaiting) deckBadge.textContent = String(otherWaiting);
      }
    }
    if (sidebarDeck) {
      sidebarDeck.hidden = !canDeck;
      const sideTitle = `${t('Workspace Deck: steer 2–4 workspaces side by side')}${otherWaiting ? ` · ${plural(otherWaiting, 'approval')} waiting` : ''} (${deckShortcut})`;
      if (sidebarDeck.title !== sideTitle) { sidebarDeck.title = sideTitle; sidebarDeck.setAttribute('aria-label', sideTitle); }
      if (sidebarDeckDot) sidebarDeckDot.hidden = !otherWaiting;
    }
    if (planButton) {
      planButton.setAttribute('aria-pressed', String(inPlan));
      planButton.setAttribute('aria-disabled', 'false');
      planButton.disabled = noWorkspace;
      const label = inPlan ? t('Exit Plan') : t('Plan');
      if (planLabel && planLabel.textContent !== label) planLabel.textContent = label;
      if (inPlan) {
        const exitTitle = t('Exit Plan: return to chat and panels');
        if (planButton.title !== exitTitle) { planButton.title = exitTitle; planButton.setAttribute('aria-label', exitTitle); }
        const badge = $('open-plan-state');
        if (badge) badge.hidden = true;
      } else if (!window.relayBoard) {
        const planTitle = t('Plan: plan, run and review this workspace’s cards');
        if (planButton.title !== planTitle) { planButton.title = planTitle; planButton.setAttribute('aria-label', planTitle); }
      }
    }
    brand();
    // The Lounge opens in Normal view; Plan and Deck have their own full-window surfaces.
    const lounge = Boolean(state.projectId) && view === 'normal', loungeToggle = $('toggle-flow-lounge');
    if (loungeToggle) loungeToggle.hidden = !lounge;
    if (window.relayFlowLounge?.sync) window.relayFlowLounge.sync(lounge);
    renderNormal();
  }
  // Normal's Activity and Your app. Each is drawn only while its panel shows, and Activity's elapsed time moves each
  // second while an agent works.
  let normalTicker = null;
  function renderNormal() {
    clearTimeout(normalTicker); normalTicker = null;
    let ticking = false;
    for (const card of normalCards) {
      const host = $(card.host), visible = view === 'normal' && host && !host.parentElement?.closest('[hidden]');
      if (!host) continue;
      if (!visible) { host.hidden = true; continue; }
      if (card.element.parentNode !== host) host.replaceChildren(card.element);
      redraw(card, () => renderers[card.id](card));
      host.hidden = !card.shown || card.id === 'activity' && card.quiet;
      if (card.id === 'activity' && !host.hidden && (api.isRunning() || (api.getState().conversation?.splitRuns || []).some(run => run.status === 'working'))) ticking = true;
    }
    if (ticking && !document.hidden) normalTicker = setTimeout(renderNormal, 1000);
  }
  function schedule() { if (scheduled) return; scheduled = true; Promise.resolve().then(() => { scheduled = false; render(); }); }

  planButton?.addEventListener('click', () => changeView(view === 'plan' ? 'normal' : 'plan'));
  deckButton?.addEventListener('click', () => changeView(view === 'deck' ? 'normal' : 'deck'));
  sidebarDeck?.addEventListener('click', () => changeView('deck'));
  window.relayExperimental?.onChange(() => { if (view === 'plan' && window.relayExperimental.enabled('plan') === false) changeView('normal'); schedule(); });
  api.wireWorkspaceButton?.($('flow-brand-workspace'));
  $('flow-detail-close')?.addEventListener('click', closeDetail);
  detail?.addEventListener('cancel', event => { event.preventDefault(); closeDetail(); });
  detail?.addEventListener('close', () => { if (detailPanel && !detail.open) closeDetail(); });
  detail?.addEventListener('click', event => {
    if (event.target !== detail) return;
    const rect = detail.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) closeDetail();
  });
  window.addEventListener('relay-side-panel', scheduleDetail);
  window.addEventListener('relay-side-panel', schedule);
  window.addEventListener('relay-project-review', schedule);
  window.addEventListener('relay-git', schedule);
  if (typeof MutationObserver === 'function') {
    const observer = new MutationObserver(scheduleDetail);
    for (const name of ['agents', 'git', 'brief', 'timeline', 'review']) if ($(`${name}-panel`)) observer.observe($(`${name}-panel`), { attributes: true, attributeFilter: ['hidden'] });
    const shown = new MutationObserver(schedule);
    for (const id of ['agents-panel', 'project-commands']) if ($(id)) shown.observe($(id), { attributes: true, attributeFilter: ['hidden'] });
  }
  window.addEventListener('relay-state', () => {
    if (detailPanel && detailScope !== scope()) closeDetail();
    const has = Boolean(api.getState().projectId);
    if (has && api.getState().ready && !restored) {
      restored = true;
      const remembered = read(VIEW_KEY);
      if (remembered === 'plan' && view === 'normal' && window.relayExperimental?.enabled('plan') !== false) applyView('plan', false);
      else if (remembered === 'deck' && view === 'normal' && availableProjects().length >= 2) applyView('deck', false);
    }
    if (!has && view !== 'normal') applyView('normal', false);
    if (view === 'deck' && api.getState().projectsLoaded && availableProjects().length < 2) applyView('normal', false);
    const idle = has && api.getState().ready && !api.isRunning();
    if (idle && needsManualControl()) releaseRouting();
    schedule();
  });
  for (const type of ['relay-account', 'relay-billing']) window.addEventListener(type, schedule);

  window.relayFlow = {
    plan: () => changeView('plan'),
    deck: () => changeView('deck'),
    toggleDeck: () => changeView(view === 'deck' ? 'normal' : 'deck'),
    leave: () => changeView('normal'),
    setView: changeView,
    view: () => view,
    isPlan: () => view === 'plan',
    isDeck: () => view === 'deck',
    isRouted: routed,
    isOn: () => false,
    isLocked: () => false,
    lounge: () => window.relayFlowLounge,
  };
  render();
})();
