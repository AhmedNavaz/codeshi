(() => {
  'use strict';
  // Independent tasks in one workspace (#88, #192). The sidebar lists them under the workspace: all of them and the main
  // conversation when the workspace is selected, and only its own when a folder is. Tasks sort by what they need — Needs you
  // first, then Working, then Finished (folded after the latest few) — with a second line for state, agent and time while
  // active or waiting on you, and one line once finished.
  const $ = id => document.getElementById(id), api = window.relayUI, section = $('task-section'), list = $('task-list'), banner = $('task-banner');
  if (!api || !section || !list || !banner) return;
  const node = (tag, cls, text) => { const value = document.createElement(tag); if (cls) value.className = cls; if (text !== undefined) value.textContent = text; return value; };
  const button = (text, handler, cls = 'text-link') => { const value = node('button', cls, text); value.type = 'button'; value.addEventListener('click', handler); return value; };
  // A split's parts that Flow is finishing by itself show above the message box instead (split-progress.js).
  // The Plan chat (#162) belongs to the Plan view, so it isn't one of these.
  const tasks = () => (api.getState().conversation?.parallelTasks || []).filter(task => task.purpose !== 'plan-chat' && ((task.purpose !== 'project-review' && !task.managed) || task.id === api.getState().taskId || (task.purpose === 'project-review' && task.approvals)));
  // A Plan's work stays in the Plan (#191): the list leaves out each card's task, and one line, planRow, says how the
  // Plan's cards stand and opens its Run view. A card's task is still found by the banner and Review & merge.
  const planTask = task => Boolean(task && !task.managed && (task.board || task.purpose === 'plan-chat'));
  // A race's two agents are one chat with two columns (#16), so the list shows the race once and not its two tasks.
  const listed = () => tasks().filter(task => !planTask(task) && !task.race);
  const LABEL = { waiting: 'Waiting', running: 'Working', complete: 'Finished', stopped: 'Stopped', failed: 'Did not finish', integrated: 'Merged', kept: 'Kept as a branch', discarded: 'Discarded', cancelled: 'Cancelled', blocked: 'Blocked', lost: 'Copy gone', detached: 'Folder removed' };
  const AGENT = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini' };
  const DONE = new Set(['complete', 'integrated', 'kept']), LIVE = new Set(['waiting', 'running']), UNFINISHED = new Set(['failed', 'blocked', 'lost', 'detached']), FAILED = new Set(['failed', 'blocked', 'lost']);
  const FINISHED_VISIBLE = 3;
  // What the copy has that a fresh checkout wouldn't, and the secrets it doesn't have.
  const copyNote = setup => {
    if (!setup) return '';
    const parts = [], deps = setup.dependencies || [], linked = deps.filter(item => item.how === 'link');
    if (deps.length && !linked.length) parts.push(`It has its own copy of the installed ${deps.length === 1 ? 'node_modules' : `node_modules folders (${deps.length})`}.`);
    else if (linked.length) parts.push(`${linked.length === 1 ? 'Its node_modules is' : 'Its node_modules folders are'} shared with ${linked.length === deps.length ? 'the folder' : 'the folder where they couldn’t be copied'}, so installing packages in the task changes the folder’s too.`);
    const missing = setup.missing || [];
    if (missing.length) parts.push(`It has no ${missing.length > 3 ? `${missing.slice(0, 3).join(', ')} and ${missing.length - 3} more` : missing.join(', ')}, as secrets aren’t copied.`);
    return parts.length ? ` ${parts.join(' ')}` : '';
  };
  // What a copy was made from: the last commit, with the files the work before it merged into the folder since (which
  // aren't in that commit), and without the folder's other uncommitted changes.
  const copyFrom = task => {
    const carried = task.carried?.files || 0, left = task.uncommitted || 0;
    const has = carried ? `, with the ${carried === 1 ? 'file' : `${carried} files`} merged by the work before it` : '';
    const lacks = left ? `${carried ? ' and' : ','} without ${left} ${carried ? 'other ' : ''}uncommitted change${left === 1 ? '' : 's'} in the folder` : '';
    return `Works in its own copy from the last commit${has}${lacks}.`;
  };
  const canMerge = task => Boolean(task.hasWorktree && ['complete', 'stopped', 'failed'].includes(task.status));
  const taskNeedsYou = task => Boolean(task.approvals > 0 || canMerge(task) || (task.status === 'waiting' && task.held));
  const act = async (task, action, input = {}) => { const result = await api.post(`/api/tasks/${task.id}/${action}`, input); await api.refresh(); return result; };
  const attempt = work => work().catch(error => api.showNotice(error.message));
  // Closing a task only takes it off the list, but nothing in Codeshi lists it again, so the button says that and asks first.
  const REMOVE = 'Remove from list';
  const stays = task => {
    const folder = task.folderName || 'the folder';
    if (task.status === 'integrated') return `Its merged changes stay in ${folder}.`;
    if (task.status === 'kept') return task.integration?.branch ? `The branch ${task.integration.branch} stays.` : 'Its branch stays.';
    if (task.mode !== 'worktree' && !['discarded', 'cancelled', 'detached'].includes(task.status)) return `What it changed in ${folder} stays.`;
    return 'Nothing in your folders changes.';
  };
  const confirmRemove = task => window.confirm(`Remove “${task.title || 'this task'}” from the task list?\n\n${stays(task)} You won’t be able to open its chat again.`);
  const removeTask = (task, after) => { if (confirmRemove(task)) return attempt(async () => { await act(task, 'close'); api.announce('Task removed from the list.'); await after?.(); }); };
  let focused = null, raceOpen = null, signature = null, planRequest = 0, review = null, reviewing = null, reviewSeq = 0, mergeAction = null, bannerAction = null, showAllFinished = false, finishedProject = null, liveTicker = null;

  const folders = () => { const state = api.getState(); return state.projects?.find(project => project.id === state.projectId)?.folders || []; };
  const isMultiFolder = level => level === 'workspace' && folders().length > 1;
  const elapsedWord = ms => {
    if (!Number.isFinite(ms) || ms < 0) return '';
    const mins = Math.floor(ms / 60000);
    if (mins < 1) return '<1m';
    if (mins < 60) return `${mins}m`;
    const hours = Math.floor(mins / 60), rem = mins % 60;
    return rem ? `${hours}h ${rem}m` : `${hours}h`;
  };
  const agoWord = value => {
    const stamp = value ? Date.parse(value) : NaN;
    if (!Number.isFinite(stamp)) return '';
    const diff = Math.max(0, Date.now() - stamp), mins = Math.floor(diff / 60000);
    if (mins < 1) return 'just now';
    if (mins < 60) return `${mins}m ago`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    if (days === 1) return 'yesterday';
    if (days < 7) return `${days}d ago`;
    return new Date(stamp).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  };
  function taskBucket(task) {
    if (task.approvals > 0) return { bucket: 0, subRank: 0 };
    if (canMerge(task)) return { bucket: 0, subRank: 1 };
    if (task.status === 'waiting' && task.held) return { bucket: 0, subRank: 2 };
    if (task.status === 'running' || task.testing) return { bucket: 1, subRank: 0 };
    if (task.status === 'waiting') return { bucket: 1, subRank: 1 };
    return { bucket: 2, subRank: 0 };
  }
  function taskVisualState(task) {
    if (task.approvals > 0) return task.questions > 0 && task.questions === task.approvals ? 'question' : 'approval';
    if (canMerge(task)) return 'review';
    if (task.status === 'waiting' && task.held) return 'paused';
    if (task.status === 'running' || task.testing) return 'working';
    if (task.status === 'waiting') return 'waiting';
    if (DONE.has(task.status)) return 'finished';
    if (FAILED.has(task.status)) return 'failed';
    return 'stopped';
  }
  function taskStateWord(task) {
    if (task.approvals > 0) {
      if (task.questions > 0 && task.questions === task.approvals) return task.questions === 1 ? 'Needs your answer' : `${task.questions} questions`;
      if (task.questions > 0) return `${task.approvals} waiting for you`;
      return task.approvals === 1 ? 'Needs approval' : `${task.approvals} approvals`;
    }
    if (canMerge(task)) {
      if (task.testing) return 'Checking combined result';
      if (task.status === 'failed') return 'Did not finish · review copy';
      if (task.status === 'stopped') return 'Stopped · review copy';
      return 'Ready to review';
    }
    if (task.status === 'waiting' && task.held) return 'Paused · ready to start';
    if (task.testing) return 'Running tests';
    if (task.status === 'running') return task.resolving?.open ? 'Resolving conflicts' : 'Working';
    if (task.status === 'waiting') return 'Waiting to start';
    return LABEL[task.status] || task.status;
  }
  function taskTimeWord(task) {
    if (task.status === 'running' || task.testing) {
      if (task.usage && (task.usage.workedMs > 0 || task.usage.activeSince)) {
        const activeMs = task.usage.activeSince ? Math.max(0, Date.now() - Date.parse(task.usage.activeSince)) : 0;
        return elapsedWord((task.usage.workedMs || 0) + activeMs);
      }
      const stamp = Date.parse(task.runningStartedAt || task.createdAt || '');
      return Number.isFinite(stamp) ? elapsedWord(Math.max(0, Date.now() - stamp)) : '';
    }
    if (canMerge(task)) {
      if (task.endedAt) return agoWord(task.endedAt);
      if (task.usage?.workedMs > 0) return elapsedWord(task.usage.workedMs);
      return agoWord(task.createdAt);
    }
    if (task.status === 'waiting' || task.approvals > 0) return agoWord(task.endedAt || task.createdAt);
    return '';
  }

  async function selectThread(task) {
    if (task?.race) return openRaceChat(task.race.id);
    raceOpen = null;
    focused = task?.id || null;
    // A task that hasn't started has no conversation yet, so its details show without leaving this one.
    if (!task || task.conversationId) await api.setTask(task?.id || null);
    else if (api.getState().taskDraft) await api.setTask(null);
    render(true);
  }
  // A task's own view carries the steps but not their plan, so the plan's name and the workspace chat's details are kept
  // from the last time the workspace chat was shown.
  const plans = new Map(); let mainId = null, mainProject = null, mainProvider = null, mainStartedAt = null, totals = new Map(), totalsKey = null, totalsRequest = 0;
  function remember(state) {
    if (mainProject !== state.projectId) { plans.clear(); totals = new Map(); totalsKey = null; mainId = null; mainProvider = null; mainStartedAt = null; mainProject = state.projectId; }
    if (state.taskId || state.taskDraft || !state.conversation?.id) return;
    mainId = state.conversation.id;
    mainProvider = state.conversation.activeRun?.provider || state.conversation.provider || null;
    mainStartedAt = state.conversation.activeRun?.startedAt || null;
    for (const plan of state.conversation.orchestrations || []) plans.set(plan.id, plan);
  }
  // The conversation that belongs to the whole workspace, set apart from the tasks under it: one quiet line when idle, and
  // a second line with state, agent and time when working or waiting on you.
  // The Plan's cards in one line (#191): what needs you, then what's working, waiting or to review. Shown only while one
  // of them is, and it opens the Plan's Run view, on the card that needs you when one does. The Plan chat asking for
  // an approval counts too, and opens in Draft, where that chat is.
  function planSummary(state) {
    const all = (state.conversation?.parallelTasks || []).filter(planTask), cardsOf = all.filter(task => task.board), chat = all.find(task => task.purpose === 'plan-chat') || null;
    const asking = cardsOf.filter(task => task.approvals > 0), working = cardsOf.filter(task => task.status === 'running' && !(task.approvals > 0)).length;
    const waiting = cardsOf.filter(task => task.status === 'waiting' && !(task.approvals > 0)).length, review = cardsOf.filter(task => task.cardColumn === 'review' && !LIVE.has(task.status)).length;
    const needs = asking.reduce((sum, task) => sum + task.approvals, 0) + (chat?.approvals || 0);
    if (!needs && !working && !waiting && !review) return null;
    const target = asking[0]?.id || (chat?.approvals ? chat.id : null);
    return { needs, working, waiting, review, target, chat: Boolean(target && target === chat?.id) };
  }
  function planRow(state) {
    const plan = planSummary(state); if (!plan) return null;
    const row = node('li', 'task-row-holder'), item = node('button', 'task-row task-row-plan task-row-detailed'); item.type = 'button';
    const visual = plan.needs ? 'approval' : plan.working ? 'working' : plan.review ? 'review' : 'waiting';
    item.dataset.state = visual; item.dataset.status = plan.working ? 'running' : 'idle';
    const mark = node('span', 'task-row-icon task-row-plan-icon'); mark.setAttribute('aria-hidden', 'true');
    const head = node('span', 'task-row-head'), meta = node('span', 'task-row-meta'), body = node('span', 'task-row-body');
    head.append(node('span', 'task-row-title', 'Plan'));
    if (plan.needs) head.append(node('span', 'task-row-badge', String(plan.needs)));
    const words = [plan.needs ? (plan.needs === 1 ? '1 needs you' : `${plan.needs} need you`) : '', plan.working ? `${plan.working} working` : '', plan.review ? `${plan.review} to review` : '', plan.waiting ? `${plan.waiting} waiting` : ''].filter(Boolean);
    meta.append(node('span', 'task-row-state', words[0]));
    if (words.length > 1) meta.append(node('span', 'task-row-sub', ` · ${words.slice(1).join(' · ')}`));
    body.append(head, meta); item.append(mark, body);
    item.title = `Plan: ${words.join(', ')}. Open it in Run.`;
    item.setAttribute('aria-label', item.title);
    item.addEventListener('click', () => attempt(() => plan.chat ? window.relayBoard.openTask(plan.target) : window.relayBoard?.openRun?.(plan.target) ?? window.relayBoard?.open?.()));
    row.append(item);
    return row;
  }
  function mainRow(state) {
    const selected = !state.taskDraft && !state.taskId && !focused && !raceOpen, row = node('li', 'task-row-holder'), item = node('button', `task-row task-row-main${selected ? ' active' : ''}`); item.type = 'button';
    if (selected) item.setAttribute('aria-current', 'true');
    item.title = 'Workspace chat, across every folder in this workspace';
    const elsewhere = Boolean(state.taskId || state.taskDraft), running = elsewhere ? Boolean(state.status?.runningConversationId) : api.isRunning();
    const pending = elsewhere ? (state.status?.pendingApprovals || []) : (state.conversation?.pendingApprovals || []);
    const waiting = pending.length, allQuestions = waiting > 0 && pending.every(entry => entry.kind === 'question');
    const visual = waiting ? (allQuestions ? 'question' : 'approval') : running ? 'working' : 'idle';
    const mark = node('span', 'task-row-main-icon'); mark.setAttribute('aria-hidden', 'true');
    item.dataset.status = running ? 'running' : 'idle';
    item.dataset.state = visual;
    if (waiting || running) {
      item.classList.add('task-row-detailed');
      const head = node('span', 'task-row-head');
      head.append(node('span', 'task-row-title', 'Workspace chat'));
      if (waiting) head.append(node('span', 'task-row-badge', String(waiting)));
      const stateWord = waiting ? (allQuestions ? (waiting === 1 ? 'Needs your answer' : `${waiting} questions`) : pending.some(entry => entry.kind === 'question') ? `${waiting} waiting for you` : (waiting === 1 ? 'Needs approval' : `${waiting} approvals`)) : 'Working';
      const provider = elsewhere ? (state.status?.runningProvider || mainProvider) : (state.conversation?.activeRun?.provider || state.conversation?.provider);
      const startedAt = elsewhere ? (state.status?.runningStartedAt || mainStartedAt) : state.conversation?.activeRun?.startedAt;
      const stamp = startedAt ? Date.parse(startedAt) : NaN, timeWord = Number.isFinite(stamp) ? elapsedWord(Math.max(0, Date.now() - stamp)) : '';
      const meta = node('span', 'task-row-meta');
      meta.append(node('span', 'task-row-state', stateWord));
      const rest = [AGENT[provider] || '', timeWord].filter(Boolean).join(' · ');
      if (rest) meta.append(node('span', 'task-row-sub', ` · ${rest}`));
      const body = node('span', 'task-row-body'); body.append(head, meta);
      item.append(mark, body);
    } else {
      item.append(mark, node('span', 'task-row-title', 'Workspace chat'));
    }
    item.addEventListener('click', () => attempt(() => selectThread(null)));
    row.append(item);
    return row;
  }
  // Race mode (#16): the same task done by two agents at once is one chat with a column for each, and one row here.
  const raceUndecided = task => Boolean(task.race && task.race.kept == null && !['discarded', 'cancelled', 'integrated', 'kept', 'lost', 'detached'].includes(task.status));
  const raceTasks = id => tasks().filter(task => task.race?.id === id).sort((a, b) => a.race.slot.localeCompare(b.race.slot));
  const racesIn = list => { const groups = new Map(); for (const task of list) if (task.race) groups.set(task.race.id, [...(groups.get(task.race.id) || []), task]); return [...groups].map(([id, items]) => ({ id, tasks: items.sort((a, b) => a.race.slot.localeCompare(b.race.slot)) })); };
  const agentOf = task => `${AGENT[task.runningProvider || task.provider] || task.provider}${task.model ? ` · ${task.model}` : ''}`;
  // Where the two stand together: what needs you first, then the one you kept, then the work still going, then the choice.
  function raceSummary(items) {
    const kept = items.find(task => task.race.kept === true), asked = items.reduce((sum, task) => sum + (task.approvals || 0), 0), live = items.filter(task => LIVE.has(task.status) || task.testing).length;
    if (asked) return { visual: items.every(task => !task.approvals || task.questions === task.approvals) ? 'question' : 'approval', word: asked === 1 ? 'Needs you' : `${asked} need you`, bucket: 0, subRank: 0 };
    if (kept) return canMerge(kept) ? { visual: 'review', word: 'Kept one · ready to review', bucket: 0, subRank: 1 } : { visual: taskVisualState(kept), word: `Kept ${AGENT[kept.provider] || kept.provider} · ${LABEL[kept.status] || kept.status}`, bucket: 2, subRank: 0 };
    if (live) return { visual: 'working', word: live === 2 ? 'Both working' : 'One working', bucket: 1, subRank: 0 };
    if (items.every(task => !raceUndecided(task))) return { visual: 'finished', word: 'Finished', bucket: 2, subRank: 0 };
    return { visual: 'review', word: items.some(task => canMerge(task)) ? 'Compare and keep one' : 'Did not finish', bucket: items.some(task => canMerge(task)) ? 0 : 2, subRank: 1 };
  }
  function raceRow(race, state) {
    const summary = raceSummary(race.tasks), selected = !state.taskDraft && raceOpen === race.id, first = race.tasks[0], detailed = summary.bucket < 2;
    const row = node('li', 'task-row-holder'), item = node('button', `task-row task-row-race-row${detailed ? ' task-row-detailed' : ''}${selected ? ' active' : ''}`); item.type = 'button';
    item.dataset.status = race.tasks.some(task => task.status === 'running') ? 'running' : 'idle'; item.dataset.state = summary.visual; item.dataset.priority = summary.bucket === 0 ? 'needs-you' : summary.bucket === 1 ? 'working' : 'finished';
    if (selected) item.setAttribute('aria-current', 'true');
    const agents = race.tasks.map(task => AGENT[task.provider] || task.provider).join(' vs ');
    item.title = [first.title, 'Race', agents, summary.word].join(' · ');
    const icon = node('span', 'task-row-icon'); icon.setAttribute('aria-hidden', 'true');
    const tag = node('span', 'task-row-race', 'Race'); tag.title = 'Two agents do this same task, each in its own copy, side by side in one chat. You keep one result.';
    const asked = race.tasks.reduce((sum, task) => sum + (task.approvals || 0), 0);
    if (detailed) {
      const head = node('span', 'task-row-head'); head.append(node('span', 'task-row-title', first.title), tag);
      if (asked) head.append(node('span', 'task-row-badge', String(asked))); else if (summary.visual === 'review') head.append(node('span', 'task-row-review', 'Review'));
      const meta = node('span', 'task-row-meta'); meta.append(node('span', 'task-row-state', summary.word), node('span', 'task-row-sub', ` · ${agents}`));
      const body = node('span', 'task-row-body'); body.append(head, meta); item.append(icon, body);
    } else item.append(icon, node('span', 'task-row-title', first.title), tag);
    item.addEventListener('click', () => attempt(() => openRaceChat(race.id)));
    row.append(item);
    return row;
  }
  function taskRow(task, state, level) {
    const selected = !state.taskDraft && (focused || state.taskId) === task.id, { bucket } = taskBucket(task), visual = taskVisualState(task), detailed = bucket < 2;
    const showFolder = isMultiFolder(level) && Boolean(task.folderName);
    const row = node('li', 'task-row-holder'), item = node('button', `task-row${detailed ? ' task-row-detailed' : ''}${selected ? ' active' : ''}`); item.type = 'button';
    item.dataset.status = task.status;
    item.dataset.state = visual;
    item.dataset.priority = bucket === 0 ? 'needs-you' : bucket === 1 ? 'working' : 'finished';
    if (selected) item.setAttribute('aria-current', 'true');
    const stateWord = taskStateWord(task);
    item.title = [task.title, showFolder ? task.folderName : '', stateWord].filter(Boolean).join(' · ');
    const icon = node('span', 'task-row-icon'); icon.setAttribute('aria-hidden', 'true');
    if (detailed) {
      const head = node('span', 'task-row-head');
      head.append(node('span', 'task-row-title', task.title));
      if (showFolder) head.append(node('span', 'task-row-folder', task.folderName));
      if (task.approvals) head.append(node('span', 'task-row-badge', String(task.approvals)));
      else if (canMerge(task)) head.append(node('span', 'task-row-review', 'Review'));
      const meta = node('span', 'task-row-meta');
      meta.append(node('span', 'task-row-state', stateWord));
      const provider = (task.status === 'running' && task.runningProvider) || task.provider;
      const rest = [AGENT[provider] || '', taskTimeWord(task)].filter(Boolean).join(' · ');
      if (rest) meta.append(node('span', 'task-row-sub', ` · ${rest}`));
      const body = node('span', 'task-row-body'); body.append(head, meta);
      item.append(icon, body);
    } else {
      item.append(icon, node('span', 'task-row-title', task.title));
      if (showFolder) item.append(node('span', 'task-row-folder', task.folderName));
    }
    item.addEventListener('click', () => attempt(() => selectThread(task)));
    row.append(item);
    return row;
  }

  // A plan's group (#108): where the plan stands, what it used once it has ended, and one action to close it. An ended
  // group that needs nothing from you folds into its one row, and opens again on a click.
  const plural = (count, word) => `${count.toLocaleString()} ${word}${count === 1 ? '' : 's'}`;
  const duration = ms => { const seconds = Math.max(1, Math.round(ms / 1000)); if (seconds < 3600) return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`; const minutes = Math.round(seconds / 60); return `${Math.floor(minutes / 60)}h ${minutes % 60}m`; };
  const compact = value => value >= 1e6 ? `${(value / 1e6).toFixed(1)}M` : value >= 1e4 || (value >= 1e3 && value % 1000 === 0) ? `${Math.round(value / 1e3)}k` : value >= 1e3 ? `${(value / 1e3).toFixed(1)}k` : String(value);
  const FOLDS = 'codeshi:plan-groups';
  // What you chose for each plan's group, open or folded. Without a choice, an ended group that needs nothing folds.
  let folds = {}; try { folds = JSON.parse(localStorage.getItem(FOLDS) || '{}') || {}; } catch { /* A convenience only. */ }
  const needsYou = steps => steps.reduce((count, task) => count + (taskNeedsYou(task) ? 1 : 0), 0);
  function groupResult(steps) {
    const done = steps.filter(task => DONE.has(task.status)).length, live = steps.some(task => LIVE.has(task.status)), unfinished = steps.filter(task => UNFINISHED.has(task.status)).length;
    if (live) return { state: 'running', ended: false, text: `${done} of ${steps.length} done` };
    if (unfinished) return { state: 'failed', ended: true, text: `${unfinished} didn’t finish` };
    if (done === steps.length) return { state: 'done', ended: true, text: 'Finished' };
    return { state: 'stopped', ended: true, text: `Stopped, ${done} of ${steps.length} done` };
  }
  function folded(id, steps, result, state) {
    if (steps.some(task => task.id === (focused || state.taskId))) return false;
    return folds[id] ?? (result.ended && !needsYou(steps));
  }
  function toggle(id, closed) {
    folds[id] = closed;
    const keys = Object.keys(folds); for (const key of keys.slice(0, Math.max(0, keys.length - 50))) delete folds[key];
    try { localStorage.setItem(FOLDS, JSON.stringify(folds)); } catch { /* A convenience only. */ }
    render(true);
  }
  // The whole plan's usage, from the same ledger as the Tasks panel: its planning run and every step, with their retries,
  // handoffs and reviews. Asked for only when a group has ended, and again only when a step's state changes.
  function totalText(total) {
    if (!total) return '';
    const usage = total.usage, tokens = usage?.runsWithTokens ? (usage.input || 0) + (usage.output || 0) + (usage.cacheWrite || 0) : null;
    const partial = usage && (usage.runsWithTokens < usage.runs || usage.partialRuns);
    return [plural(total.steps, 'step'), duration(total.workingMs || 0), tokens === null ? 'tokens not reported' : `${partial ? 'at least ' : ''}${compact(tokens)} new tokens`].join(' · ');
  }
  async function loadTotals() {
    const state = api.getState(), ended = [];
    const groups = new Map(); for (const task of listed()) if (task.plan) groups.set(task.plan.id, [...(groups.get(task.plan.id) || []), task]);
    for (const [id, steps] of groups) if (groupResult(steps).ended) ended.push([id, steps.map(task => task.status)]);
    const key = ended.length ? JSON.stringify([state.projectId, ended]) : null;
    if (key === totalsKey) return;
    totalsKey = key;
    if (!key) return;
    const request = ++totalsRequest;
    try {
      const ledger = await api.api('/api/ledger');
      if (request !== totalsRequest) return;
      totals = new Map((ledger?.plans || []).map(plan => [plan.id, plan]));
      render(true);
    } catch { if (request === totalsRequest) totalsKey = null; }
  }
  async function closePlan(id, steps, name) {
    const merged = steps.some(task => task.status === 'integrated' || (task.mode !== 'worktree' && !['discarded', 'cancelled', 'detached'].includes(task.status)));
    if (!window.confirm(`Remove the plan “${name}” and its ${plural(steps.length, 'step')} from the task list?\n\n${merged ? 'What its steps changed in your folders stays.' : 'Nothing in your folders changes.'} You won’t be able to open their chats again.`)) return;
    const state = api.getState(), inside = steps.some(task => task.id === (focused || state.taskId));
    await api.post(`/api/conversations/${encodeURIComponent(mainId)}/orchestration`, { action: 'close', id });
    if (inside) await selectThread(null);
    await api.refresh(); api.announce('Plan removed from the list.');
  }
  function groupRow(id, steps, result, state) {
    const plan = plans.get(id), name = plan?.summary || plan?.goal || 'Steps', closed = folded(id, steps, result, state), waiting = needsYou(steps);
    const row = node('li', 'task-group-holder'), head = node('button', 'task-group'); head.type = 'button';
    row.dataset.status = result.state;
    head.setAttribute('aria-expanded', String(!closed));
    const chevron = node('span', 'task-group-chevron'); chevron.setAttribute('aria-hidden', 'true');
    const mark = node('span', 'task-group-icon'); mark.setAttribute('aria-hidden', 'true');
    head.append(chevron, mark, node('span', 'task-group-title', `Plan · ${name}`));
    if (closed && waiting) head.append(node('span', 'task-row-badge', String(waiting)));
    else head.append(node('span', 'task-group-side', result.text));
    const total = result.ended ? totalText(totals.get(id)) : '';
    head.title = [`Plan · ${name}`, result.text, total, closed && waiting ? `${plural(waiting, 'step')} need${waiting === 1 ? 's' : ''} you` : ''].filter(Boolean).join(' · ');
    head.addEventListener('click', () => toggle(id, !closed));
    row.append(head);
    // Takes the whole plan off the list, which the plan allows once nothing works, waits or is left to merge. It asks first.
    if (result.ended && mainId && !steps.some(task => task.hasWorktree) && plan?.status !== 'closed') {
      const close = node('button', 'icon-button task-group-close'); close.type = 'button'; close.title = 'Remove plan from list'; close.setAttribute('aria-label', `Remove plan ${name} from the list`);
      close.addEventListener('click', () => attempt(() => closePlan(id, steps, name)));
      row.append(close);
    }
    if (total) row.append(node('span', 'task-group-total', total));
    return row;
  }
  const stampOf = task => { const value = Date.parse(task.endedAt || task.createdAt || ''); return Number.isFinite(value) ? value : null; };
  function syncTicker(hasLive) {
    if (hasLive && !liveTicker && typeof setInterval === 'function') {
      liveTicker = setInterval(() => { if (!document.hidden) render(true); }, 30000);
    } else if (!hasLive && liveTicker) {
      clearInterval(liveTicker);
      liveTicker = null;
    }
  }
  function renderList() {
    const state = api.getState(), level = api.sidebarLevel?.() || 'single', chosen = api.selectedFolderId?.();
    if (finishedProject !== state.projectId) { finishedProject = state.projectId; showAllFinished = false; }
    section.hidden = !state.projectId || window.relayExperimental?.enabled('tasks') === false;
    const unavailable = $('tasks-unavailable');
    if (unavailable) {
      unavailable.hidden = !section.hidden;
      unavailable.textContent = !state.projectId ? 'Choose a workspace to see its tasks.' : 'Enable Tasks in experimental settings to use this panel.';
    }
    // A folder shows its own tasks. The main conversation spans every folder, so it shows with the workspace.
    const shown = level === 'folder' ? listed().filter(task => task.folderId === chosen) : listed();
    const shownRaces = racesIn(level === 'folder' ? tasks().filter(task => task.folderId === chosen) : tasks());
    const blank = state.taskDraft ? (() => { const row = node('li', 'task-row-holder'), item = node('div', 'task-row task-row-draft active'), mark = node('span', 'task-row-draft-icon'); mark.setAttribute('aria-hidden', 'true'); item.setAttribute('aria-current', 'true'); item.append(mark, node('span', 'task-row-title task-row-draft-title', draftTitle())); row.append(item); return [row]; })() : [];
    // Build sortable entries: standalone tasks and plan groups (#108, #192).
    const entries = [], seen = new Set();
    shown.forEach((task, index) => {
      if (!task.plan) {
        const { bucket, subRank } = taskBucket(task);
        entries.push({ kind: 'task', task, bucket, subRank, stamp: stampOf(task), index });
        return;
      }
      if (seen.has(task.plan.id)) return;
      seen.add(task.plan.id);
      const steps = shown.filter(item => item.plan?.id === task.plan.id).sort((a, b) => a.plan.number - b.plan.number), result = groupResult(steps);
      const stepBuckets = steps.map(taskBucket), bucket = Math.min(...stepBuckets.map(item => item.bucket));
      const subRank = Math.min(...stepBuckets.filter(item => item.bucket === bucket).map(item => item.subRank));
      const stamps = steps.map(stampOf).filter(value => value !== null);
      entries.push({ kind: 'group', id: task.plan.id, steps, result, bucket, subRank, stamp: stamps.length ? Math.max(...stamps) : null, index });
    });
    shownRaces.forEach((race, offset) => {
      const { bucket, subRank } = raceSummary(race.tasks), stamps = race.tasks.map(stampOf).filter(value => value !== null);
      entries.push({ kind: 'race', race, bucket, subRank, stamp: stamps.length ? Math.max(...stamps) : null, index: shown.length + offset });
    });
    entries.sort((a, b) => {
      if (a.bucket !== b.bucket) return a.bucket - b.bucket;
      if (a.bucket < 2) return a.subRank - b.subRank || a.index - b.index;
      if (a.stamp !== null && b.stamp !== null && a.stamp !== b.stamp) return b.stamp - a.stamp;
      return b.index - a.index;
    });
    const activeEntries = entries.filter(entry => entry.bucket < 2), finishedEntries = entries.filter(entry => entry.bucket === 2);
    const currentId = !state.taskDraft ? (focused || state.taskId) : null;
    const isCurrent = entry => entry.kind === 'race' ? entry.race.id === raceOpen : entry.kind === 'task' ? entry.task.id === currentId : entry.steps.some(step => step.id === currentId);
    const hiddenFinished = finishedEntries.slice(FINISHED_VISIBLE).filter(entry => !isCurrent(entry));
    const visibleFinished = showAllFinished || !hiddenFinished.length ? finishedEntries : [...finishedEntries.slice(0, FINISHED_VISIBLE), ...finishedEntries.slice(FINISHED_VISIBLE).filter(isCurrent)];
    const renderEntry = entry => {
      if (entry.kind === 'task') return [taskRow(entry.task, state, level)];
      if (entry.kind === 'race') return [raceRow(entry.race, state)];
      const rows = [groupRow(entry.id, entry.steps, entry.result, state)];
      if (!folded(entry.id, entry.steps, entry.result, state)) rows.push(...entry.steps.map(item => { const row = taskRow(item, state, level); row.classList.add('task-row-step'); return row; }));
      return rows;
    };
    const sortedRows = [...activeEntries.flatMap(renderEntry), ...visibleFinished.flatMap(renderEntry)];
    if (hiddenFinished.length) {
      const holder = node('li', 'task-earlier-holder'), toggleBtn = node('button', 'task-earlier'); toggleBtn.type = 'button';
      toggleBtn.setAttribute('aria-expanded', String(showAllFinished));
      const chevron = node('span', 'task-earlier-chevron'); chevron.setAttribute('aria-hidden', 'true');
      toggleBtn.append(chevron, node('span', 'task-earlier-label', showAllFinished ? 'Show fewer' : `${hiddenFinished.length} earlier`));
      toggleBtn.addEventListener('click', () => { showAllFinished = !showAllFinished; render(true); });
      holder.append(toggleBtn);
      sortedRows.push(holder);
    }
    const rows = [...(level === 'folder' ? [] : [mainRow(state), planRow(state)].filter(Boolean)), ...blank, ...sortedRows];
    // The + is for a folder: at the workspace level, nothing says where a task would go.
    $('new-task').hidden = level === 'workspace';
    if (!rows.length) { const folder = folders().find(item => item.id === chosen); rows.push(node('li', 'task-list-empty', `No tasks in ${folder?.displayName || folder?.name || 'this folder'} yet.`)); }
    list.replaceChildren(...rows);
    const allTasks = listed(), allRaces = racesIn(tasks()).map(race => raceSummary(race.tasks));
    const running = allTasks.filter(task => task.status === 'running').length + allRaces.filter(item => item.visual === 'working').length, needing = allTasks.filter(taskNeedsYou).length + allRaces.filter(item => item.bucket === 0).length;
    $('task-count').hidden = !(shown.length + shownRaces.length);
    $('task-count').textContent = String(shown.length + shownRaces.length);
    $('task-count').title = [needing ? `${needing} needing you` : '', running ? `${running} working` : ''].filter(Boolean).join(' · ');
    const mainLive = level !== 'folder' && Boolean(state.taskId || state.taskDraft ? (state.status?.runningConversationId || state.status?.pendingApprovals?.length) : (api.isRunning() || state.conversation?.pendingApprovals?.length));
    syncTicker(!section.hidden && (activeEntries.length > 0 || mainLive));
  }
  function renderBanner() {
    const state = api.getState(), task = tasks().find(item => item.id === (focused || state.taskId));
    // In the Plan view (#162) the Plan chat needs no banner: the Plan's thread bar names it. A card's task says it's a card's,
    // and goes back to the Plan chat rather than the Workspace chat, which the Plan view doesn't show.
    const plan = window.relayBoard?.isOpen?.() === true;
    banner.hidden = !task || Boolean(state.taskDraft) || task.purpose === 'plan-chat';
    if (!task || task.purpose === 'plan-chat') return;
    const text = node('div', 'task-banner-text');
    // Says which conversation this is by name, so a task's chat can't be mistaken for the workspace chat.
    // In the Plan view the card's tab in the thread bar already shows its state, so the banner leaves it to the tooltip.
    const status = LABEL[task.status] || task.status;
    const title = node('strong', 'task-banner-title'), name = node('span', 'task-banner-name', task.title || 'Task'); name.title = plan ? `${task.title || 'Task'} · ${status}` : task.title || '';
    title.append(node('span', 'task-banner-kind', task.board ? 'Card' : 'Task'), name);
    if (!plan) title.append(node('span', 'task-banner-state', `${task.folderName} · ${status}`));
    text.append(title);
    const how = task.reason || (task.resolving?.open ? (task.status === 'running' ? 'Resolving its merge conflicts in its own copy. You review the combined result before it’s merged.' : 'Resolving its merge conflicts isn’t finished. Answer the agent here, or review and merge it to resolve again.') : task.mode === 'worktree' ? `${copyFrom(task)} You review its changes before they’re merged.${copyNote(task.setup)}` : task.mode === 'direct' ? 'Works directly in this folder.' : '');
    if (task.status === 'integrated') {
      const detail = node('span', 'task-banner-detail', `${task.integration?.files || 0} file${task.integration?.files === 1 ? '' : 's'} merged into ${task.folderName}.`);
      const changed = (task.integration?.changes || []).map(item => item.path).filter(Boolean);
      if (changed.length) detail.title = changed.join('\n');
      text.append(detail);
    }
    else if (task.status === 'kept') text.append(node('span', 'task-banner-detail', `Saved as the branch ${task.integration?.branch}. Nothing was merged.`));
    // One line: the first sentence says how it runs, and the rest is in the tooltip and read out in full.
    else if (how && !(plan && task.mode === 'direct' && !task.reason)) { const detail = node('span', 'task-banner-detail', how); detail.title = how; text.append(detail); }
    const actions = node('div', 'task-banner-actions');
    const bannerBusy = bannerAction?.id === task.id ? bannerAction.kind : null;
    const runBanner = (kind, work) => attempt(async () => {
      if (bannerAction) return;
      bannerAction = { id: task.id, kind }; renderBanner();
      try { await work(); }
      finally { if (bannerAction?.id === task.id && bannerAction.kind === kind) { bannerAction = null; renderBanner(); } }
    });
    const busyMark = (btn, kind, label) => {
      if (!bannerBusy) return btn;
      btn.disabled = true;
      if (bannerBusy === kind) { btn.textContent = label; btn.classList.add('is-busy'); btn.setAttribute('aria-busy', 'true'); }
      return btn;
    };
    if (task.race && raceUndecided(task)) actions.append(button('Compare both', () => attempt(() => openRaceChat(task.race.id)), canMerge(task) ? 'primary-button' : 'secondary-button'));
    if (canMerge(task) && !raceUndecided(task)) actions.append(
      busyMark(button('Review and merge', () => attempt(() => openReview(task)), 'primary-button'), 'review', 'Opening…'),
      busyMark(button('Discard', () => runBanner('discard', () => act(task, 'discard').then(() => api.announce('The task’s copy was discarded.'))), 'text-link'), 'discard', 'Discarding…')
    );
    if (task.status === 'waiting') {
      if (task.held) actions.append(busyMark(button('Start', () => runBanner('start', () => act(task, 'start')), 'secondary-button'), 'start', 'Starting…'));
      actions.append(busyMark(button('Cancel', () => runBanner('cancel', () => act(task, 'discard'))), 'cancel', 'Cancelling…'));
    }
    if (!['running', 'waiting'].includes(task.status) && !canMerge(task)) { const remove = button(REMOVE, () => removeTask(task, () => plan ? window.relayBoard.openChat() : selectThread(null))); remove.title = `Take this task off the list. ${stays(task)}`; actions.append(remove); }
    if (!plan && !focused) actions.append(button('Workspace chat', () => attempt(() => selectThread(null)), 'secondary-button task-banner-back'));
    banner.dataset.status = task.status;
    banner.replaceChildren(text, actions);
  }
  function render(force = false) {
    const state = api.getState();
    // A blank task belongs to its folder, so going to the workspace or another folder puts it away. What was typed is kept.
    if (state.taskDraft && (api.sidebarLevel?.() === 'workspace' || (api.sidebarLevel?.() === 'folder' && api.selectedFolderId?.() !== state.taskDraft.folderId))) { attempt(() => selectThread(null)); return; }
    remember(state);
    // The race chat is only open while nothing else is: another task, a new task or another workspace closes it.
    if (raceOpen && (state.taskId || state.taskDraft || !raceTasks(raceOpen).length)) raceOpen = null;
    syncRacePane();
    const key = JSON.stringify([raceOpen, state.projectId, state.taskId, state.taskDraft, state.provider, state.mode, state.approvalPolicy, Boolean(state.conversation?.routing), focused, showAllFinished, folders().map(folder => [folder.id, folder.displayName || folder.name, folder.available !== false]), window.relayExperimental?.enabled('tasks') !== false, api.sidebarLevel?.(), api.selectedFolderId?.(), state.conversation?.status, state.conversation?.activeRun?.provider, state.conversation?.activeRun?.startedAt, state.conversation?.pendingApprovals?.map(entry => entry.kind || 'approval'), state.status?.runningConversationId, state.status?.runningProvider, state.status?.runningStartedAt, state.status?.pendingApprovals?.map(entry => entry.kind || 'approval'), tasks().map(task => [task.id, task.status, task.approvals, task.questions, task.testing, task.provider, task.runningProvider, task.runningStartedAt, task.createdAt, task.endedAt, task.usage?.workedMs, task.usage?.activeSince, task.reason, task.hasWorktree, task.held, task.title, task.folderId, task.folderName, task.resolving?.open, task.carried?.files, task.uncommitted, task.race?.kept]), [...plans.values()].map(plan => [plan.id, plan.status, plan.summary || plan.goal])]);
    if (focused && !tasks().some(task => task.id === focused)) focused = null;
    if (!force && key === signature) return;
    signature = key; renderList(); renderBanner(); renderDraft(); loadTotals();
  }

  // Starting a task. The folder is the one selected (and changeable in the draft when a workspace has several): + opens a
  // blank task in the middle, with the real composer. The page says how it would run, what else is running and what it will know.
  const draftFolder = () => folders().find(folder => folder.id === api.getState().taskDraft?.folderId);
  const folderName = folder => folder?.displayName || folder?.name || 'this folder';
  let planKey = null, knownKey = null;
  async function openDraft(folderId) {
    if (window.relayExperimental?.enabled('tasks') === false) { api.showNotice?.('Tasks side by side is turned off. Turn it on in Settings › Experimental.'); return; }
    if (window.relayFlow?.isPlan?.() || window.relayFlow?.isDeck?.()) { api.showNotice?.(`Exit ${window.relayFlow?.isDeck?.() ? 'Deck' : 'Plan'} to start a standalone task.`); return; }
    const state = api.getState();
    if (!state.projectId) return;
    if (api.sidebarLevel?.() === 'workspace') api.showFolderLevel?.();
    const available = folders().filter(folder => folder.available !== false);
    const pool = available.length ? available : folders();
    const chosen = pool.some(folder => folder.id === folderId) ? folderId : (pool.some(folder => folder.id === api.selectedFolderId?.()) ? api.selectedFolderId?.() : pool[0]?.id);
    if (!chosen) return;
    if (folderId && api.selectedFolderId?.() !== chosen) api.selectFolder?.(chosen);
    if (state.taskDraft?.folderId === chosen) { $('message-input').focus?.(); return; }
    focused = null; raceOpen = null; planKey = knownKey = null;
    $('task-draft-history').checked = false; $('task-draft-after').value = ''; if ($('task-draft-race')) $('task-draft-race').value = '';
    await api.openTaskDraft(chosen);
  }
  $('new-task').addEventListener('click', () => attempt(openDraft));
  $('task-draft-cancel').addEventListener('click', () => attempt(() => selectThread(null)));
  // How it would run depends on the agent and access chosen and on what's running, so it's worked out again when those change.
  async function refreshPlan() {
    const state = api.getState(), folderId = state.taskDraft?.folderId;
    if (!folderId) return;
    const running = tasks().filter(task => task.status === 'running').map(task => task.id), key = JSON.stringify([folderId, state.provider, state.mode, state.approvalPolicy, running, state.status?.runningConversationId]);
    if (key === planKey) return;
    planKey = key;
    const host = $('task-draft-plan'), request = ++planRequest;
    try {
      const result = await api.post('/api/tasks/plan', { folderId, provider: state.provider, accessMode: state.mode, approvalPolicy: state.approvalPolicy || 'ask' });
      if (request !== planRequest) return;
      host.dataset.mode = result.full ? 'wait' : result.mode;
      raceable = result.mode !== 'direct'; renderRace();
      const parts = [result.reason];
      if (result.uncommitted) parts.push(`${result.uncommitted} uncommitted change${result.uncommitted === 1 ? ' isn’t' : 's aren’t'} included.`);
      if (result.full) parts.push(`All ${result.limit} task slots are in use, so it starts when one frees up. **Tasks at once** in the task limits changes that.`.replace(/\*\*/g, ''));
      host.textContent = parts.join(' ');
    } catch (error) { if (request === planRequest) { host.textContent = error.message; host.dataset.mode = 'error'; } }
  }
  $('task-draft-folder')?.addEventListener('change', event => attempt(() => openDraft(event.target.value)));
  function renderDraft() {
    const state = api.getState(), draft = state.taskDraft, card = $('task-draft');
    card.hidden = !draft;
    if (!draft) return;
    const name = folderName(draftFolder());
    $('task-draft-title').textContent = `New task in ${name}`;
    const lead = $('task-draft-lead');
    if (lead) lead.textContent = state.conversation?.routing
      ? 'Say what you need below. Codeshi chooses the agent and model, and it runs beside your other work with its own output, approvals and Stop.'
      : 'Say what you need below, and choose any agent and model. It runs beside your other work, with its own output, approvals and Stop.';
    const folderRow = $('task-draft-folder-row'), folderSelect = $('task-draft-folder');
    if (folderRow && folderSelect) {
      const available = folders().filter(folder => folder.available !== false);
      const pool = available.length ? available : folders();
      folderRow.hidden = pool.length <= 1;
      if (pool.length > 1) {
        folderSelect.replaceChildren(...pool.map(folder => { const option = node('option', '', folderName(folder)); option.value = folder.id; return option; }));
        folderSelect.value = pool.some(folder => folder.id === draft.folderId) ? draft.folderId : pool[0].id;
      }
    }
    const list = tasks(), beside = list.filter(task => task.status === 'running').map(task => `${task.folderName}: ${task.title}`);
    if (state.status?.runningConversationId) beside.unshift('Workspace chat');
    $('task-draft-beside').textContent = beside.length ? beside.join(' · ') : 'Nothing else is running.';
    const waitable = list.filter(task => !['discarded', 'cancelled', 'lost', 'detached'].includes(task.status)), chosen = $('task-draft-after').value;
    $('task-draft-after-row').hidden = !waitable.length;
    $('task-draft-after').replaceChildren(node('option', '', 'Nothing, start when it can'), ...waitable.map(task => { const option = node('option', '', `${task.folderName}: ${task.title}`); option.value = task.id; return option; }));
    $('task-draft-after').firstChild.value = ''; $('task-draft-after').value = waitable.some(task => task.id === chosen) ? chosen : '';
    renderRace();
    refreshPlan();
    refreshKnown(draft.folderId);
  }
  // Racing a second agent (#16): only agents that are connected, and only where each can have its own copy.
  let raceable = true;
  function renderRace() {
    const select = $('task-draft-race'), note = $('task-draft-race-note');
    if (!select) return;
    const state = api.getState(), chosen = select.value;
    const agents = ['claude', 'codex', 'gemini'].filter(provider => state.status?.providers?.[provider]?.available);
    select.replaceChildren(node('option', '', 'No, one agent'), ...agents.map(provider => { const option = node('option', '', provider === state.provider ? `Also ${AGENT[provider]}, its default model` : `Also ${AGENT[provider]}`); option.value = provider; return option; }));
    select.firstChild.value = '';
    select.value = raceable && agents.includes(chosen) ? chosen : '';
    select.disabled = !raceable;
    const policy = state.conversation?.taskPolicy, limited = Boolean(policy && ['maxWorkingMinutes', 'maxTokens', 'maxSpendUSD'].some(key => policy[key] != null));
    note.hidden = !select.value && raceable;
    note.textContent = !raceable ? 'Race mode needs a Git repository with at least one commit, so each agent can have its own copy.'
      : `Both agents do the same work, each in its own copy from the last commit, so it uses about twice what one task would${limited ? ', within one shared task limit' : ''}. They answer side by side in this one chat, and you keep one result; the other copy is discarded.`;
  }
  $('task-draft-race')?.addEventListener('change', renderRace);
  // What goes with it: only what the person chose to keep, and what applies to this folder.
  async function refreshKnown(folderId) {
    if (knownKey === folderId) return;
    knownKey = folderId;
    const [memory, skills] = await Promise.all([api.api('/api/memory').catch(() => null), api.api('/api/skills').catch(() => null)]);
    if (api.getState().taskDraft?.folderId !== folderId) return;
    const remembered = (memory?.entries || []).filter(entry => entry.status === 'active' && (!entry.folderId || entry.folderId === folderId)).length, enabled = (skills?.enabled || []).filter(skill => skill.enabled).length;
    const plural = (count, word, many = word + 's') => `${count} ${count === 1 ? word : many}`;
    $('task-draft-knows').textContent = ['Your project brief', ...(remembered ? [plural(remembered, 'memory', 'memories')] : []), ...(enabled ? [plural(enabled, 'skill')] : [])].join(', ') + '.';
  }
  async function startTask(input) {
    const state = api.getState(), second = $('task-draft-race')?.value || '';
    if (second) {
      // Both agents are named, so neither is chosen for you; Flow's routing doesn't apply to a race.
      const { routing, ...rest } = input;
      const race = await api.post('/api/tasks/race', { ...rest, folderId: state.taskDraft.folderId, includeHistory: $('task-draft-history').checked, entrants: [{ provider: input.provider, model: input.model || null, effort: input.effort || null }, { provider: second }] });
      $('task-draft-race').value = '';
      return race.entrants[0].task;
    }
    return api.post('/api/tasks', { ...input, folderId: state.taskDraft.folderId, includeHistory: $('task-draft-history').checked, dependsOn: $('task-draft-after').value || null });
  }
  // Moves to what just started. One that has to wait has no conversation yet, so its details show instead.
  async function started(task) {
    if (task.race) { await api.refresh(); await openRaceChat(task.race.id); return; }
    if (task.conversationId) { focused = task.id; await api.setTask(task.id); }
    else { await api.setTask(null); focused = task.id; }
    await api.refresh(); render(true);
  }
  // The row for a blank task titles itself as you type.
  const draftTitle = () => { const text = $('message-input').value.trim().split('\n')[0]; return text.length > 60 ? `${text.slice(0, 59)}…` : text || 'New task'; };
  $('message-input').addEventListener('input', () => { if (!api.getState().taskDraft) return; const title = draftTitle(); for (const row of document.querySelectorAll?.('.task-row-draft-title') || []) row.textContent = title; });
  document.addEventListener?.('keydown', event => { if (event.key === 'Escape' && api.getState().taskDraft && !document.querySelector('dialog[open]') && !$('message-input').value.trim()) attempt(() => selectThread(null)); });
  const COLLAPSED = 'ai-relay:tasks-collapsed', collapse = closed => { list.hidden = closed; section.classList.toggle('collapsed', closed); $('toggle-tasks').setAttribute('aria-expanded', String(!closed)); };
  let collapsed = false; try { collapsed = localStorage.getItem(COLLAPSED) === '1'; } catch { /* A convenience only. */ }
  collapse(collapsed);
  $('toggle-tasks').addEventListener('click', () => { collapsed = !collapsed; collapse(collapsed); try { localStorage.setItem(COLLAPSED, collapsed ? '1' : '0'); } catch { /* A convenience only. */ } });

  // Reviewing a task's changes against the folder as it is now.
  const WORDS = { clean: 'Ready', merged: 'Merges with changes here', same: 'Already here', conflict: 'Conflict' }, CHANGE = { add: 'New', delete: 'Deleted', update: 'Changed' };
  // The task whose conflicts an agent is resolving in its copy, so the review opens again once that's finished.
  let watching = null, refreshing = false;
  function setMergeBusy(action) {
    mergeAction = action;
    const dialog = $('task-merge-dialog');
    if (action) dialog.setAttribute('aria-busy', 'true'); else dialog.removeAttribute('aria-busy');
    const apply = $('task-merge-apply'), keep = $('task-merge-keep'), resolveBtn = $('task-merge-resolve'), testBtn = $('task-merge-test'), closeBtn = $('task-merge-close'), acceptBox = $('task-merge-accept');
    const paint = (btn, active, busyLabel, idleLabel) => {
      if (!btn) return;
      btn.classList.toggle('is-busy', active);
      btn.textContent = active ? busyLabel : idleLabel;
      btn.setAttribute('aria-busy', String(active));
    };
    paint(apply, action === 'merge', 'Merging…', 'Merge');
    paint(keep, action === 'keep', 'Keeping as a branch…', 'Keep as a branch');
    paint(resolveBtn, action === 'resolve', 'Starting agent…', review?.resolve?.unresolved ? 'Resolve again' : 'Resolve with an agent');
    paint(testBtn, action === 'test', 'Running tests…', review?.check ? 'Run the tests again' : 'Run the tests');
    const conflicts = Boolean(review?.conflicts), total = review?.files?.length || 0, failed = Boolean(review?.check && review.check.status !== 'passed');
    apply.disabled = Boolean(action) || !review || conflicts || !total || (failed && !acceptBox.checked);
    keep.disabled = Boolean(action) || !review;
    resolveBtn.disabled = Boolean(action);
    testBtn.disabled = Boolean(action);
    acceptBox.disabled = Boolean(action && action !== 'test');
    closeBtn.disabled = action === 'merge' || action === 'keep';
  }
  async function openReview(task) {
    const seq = ++reviewSeq;
    reviewing = task; review = null;
    const folder = task.folderName || 'the folder';
    $('task-merge-title').textContent = `Merge “${task.title}”${task.folderName ? ` into ${task.folderName}` : ''}`;
    $('task-merge-summary').textContent = `Checking changes against ${folder}…`;
    $('task-merge-files').replaceChildren(node('li', 'task-merge-loading', 'Preparing review…'));
    $('task-merge-check').textContent = ''; $('task-merge-check').dataset.status = '';
    $('task-merge-output').hidden = true; $('task-merge-output').textContent = '';
    $('task-merge-test').hidden = true; $('task-merge-resolve').hidden = true;
    $('task-merge-accept-row').hidden = true; $('task-merge-accept').checked = false;
    $('task-merge-error').hidden = true;
    setMergeBusy('loading');
    if (!$('task-merge-dialog').open) $('task-merge-dialog').showModal();
    try {
      const next = await api.post(`/api/tasks/${task.id}/review`);
      if (seq !== reviewSeq || !$('task-merge-dialog').open) return;
      review = next;
      setMergeBusy(null);
      renderReview();
    } catch (error) {
      if (seq !== reviewSeq || !$('task-merge-dialog').open) return;
      $('task-merge-files').replaceChildren();
      $('task-merge-summary').textContent = 'Couldn’t prepare the review.';
      setMergeBusy(null);
      mergeError(error);
    }
  }
  function renderReview() {
    const { files, conflicts, check, canCheck, testCommand, folder, resolve = null, testing = false } = review, total = files.length;
    const can = Boolean(conflicts && resolve?.can), unresolved = resolve?.unresolved || 0, combined = resolve?.combined || 0, agent = AGENT[resolve?.provider] || 'The agent', kind = reviewing.board ? 'card' : 'task';
    $('task-merge-title').textContent = `Merge “${reviewing.title}” into ${folder}`;
    $('task-merge-summary').textContent = !total ? 'This task changed nothing.'
      : conflicts && unresolved === conflicts ? `${unresolved} file${unresolved === 1 ? ' still has' : 's still have'} conflict markers, so nothing can be merged yet. Both versions are safe.`
      : conflicts ? `${conflicts} of ${total} file${total === 1 ? '' : 's'} conflict${conflicts === 1 ? 's' : ''}. Nothing can be merged until that’s settled, and both versions are safe.${can ? '' : ' Keep it as a branch to merge by hand.'}`
      : `${total} file${total === 1 ? '' : 's'} would change, shown against ${folder} as it is now. ${combined ? `${agent} combined ${combined === 1 ? 'one of them' : `${combined} of them`} with the changes there.` : 'Your other work there stays as it is.'}`;
    $('task-merge-files').replaceChildren(...files.map(file => {
      // A file the agent combined shows the change it makes to the folder's own version.
      const done = file.resolved && file.status !== 'conflict', item = node('li', 'task-merge-file'); item.dataset.status = done ? 'combined' : file.status;
      const head = node(file.diff ? 'summary' : 'div', 'task-merge-head');
      head.append(node('span', 'task-merge-path', file.path), node('span', 'task-merge-change', CHANGE[file.change]), ...(file.added ? [node('span', 'line-count added', `+${file.added}`)] : []), ...(file.removed ? [node('span', 'line-count removed', `−${file.removed}`)] : []), node('span', 'task-merge-status', done ? 'Combined' : WORDS[file.status]));
      if (file.diff) { const details = node('details'); details.append(head, node('pre', 'task-merge-diff', file.diff)); item.append(details); } else item.append(head);
      if (file.reason) item.append(node('p', 'task-merge-reason', file.reason));
      return item;
    }));
    const failed = Boolean(check && check.status !== 'passed');
    $('task-merge-check').textContent = conflicts ? (can ? (unresolved ? `If ${agent} asked you something, answer it in this ${kind}’s chat. Or resolve again from where it began.` : `${agent} can combine both versions in this ${kind}’s copy, and asks you where they really disagree. ${folder} isn’t touched, and you still merge.`) : resolve?.why || '')
      : testing ? 'Running the tests on the combined result…'
      : !canCheck ? `No test command is marked for ${folder} in Run, so the combined result can’t be checked.` : check ? (check.status === 'passed' ? `Tests passed on the combined result: ${check.command}` : `Tests ${check.status === 'timed-out' ? 'didn’t finish' : 'failed'} on the combined result: ${check.command}`) : `Run ${testCommand} on the combined result, in a temporary copy.`;
    $('task-merge-check').dataset.status = conflicts || testing ? '' : check?.status || '';
    $('task-merge-output').hidden = !failed || !check.output; $('task-merge-output').textContent = failed ? check.output : '';
    $('task-merge-test').hidden = !canCheck || Boolean(conflicts) || testing;
    $('task-merge-resolve').hidden = !can;
    $('task-merge-accept-row').hidden = !failed || Boolean(conflicts); if (!failed) $('task-merge-accept').checked = false;
    $('task-merge-error').hidden = true;
    setMergeBusy(mergeAction);
  }
  // The agent works in the task's own conversation, so that's where you watch it and answer what it asks.
  $('task-merge-resolve').addEventListener('click', async () => {
    if (mergeAction || !reviewing || !review) return;
    const task = reviewing, agent = AGENT[review.resolve?.provider] || 'The agent';
    $('task-merge-error').hidden = true;
    setMergeBusy('resolve');
    try {
      const result = await act(task, 'resolve', { digest: review.digest });
      // Git combined everything by itself, so there is nothing to ask.
      if (!result.started) { review = await api.post(`/api/tasks/${task.id}/review`); setMergeBusy(null); renderReview(); return; }
      watching = task.id; setMergeBusy(null); $('task-merge-dialog').close();
      if ((focused || api.getState().taskId) !== task.id) await selectThread(tasks().find(item => item.id === task.id) || task);
      api.announce(`${agent} is resolving ${result.files === 1 ? 'one file' : `${result.files} files`} in the ${task.board ? 'card' : 'task'}’s copy.`);
    } catch (error) {
      mergeError(error);
      if (/moved since/.test(error.message)) {
        setMergeBusy('loading');
        try { review = await api.post(`/api/tasks/${task.id}/review`); setMergeBusy(null); renderReview(); mergeError(error); }
        catch { /* The error shown already says what to do. */ }
      }
    } finally { setMergeBusy(null); }
  });
  // Once nothing it was given is marked any more, the review opens again with the combined result, if you're still on
  // its task, and otherwise a notice offers it. A run that ends with markers left asked you something, or stopped.
  function followResolve() {
    if (!watching) return;
    const task = tasks().find(item => item.id === watching);
    if (!task?.hasWorktree) { watching = null; return; }
    if (['running', 'waiting'].includes(task.status) || task.resolving?.open !== false) return;
    watching = null;
    const here = !api.getState().taskDraft && (focused || api.getState().taskId) === task.id;
    if (here && !$('task-merge-dialog').open) attempt(() => openReview(task));
    else if (!here) api.showNotice(`“${task.title}” is resolved. Review the combined result to merge it.`, null, 'Retry', [{ label: 'Review and merge', run: () => attempt(() => openReview(task)) }]);
  }
  // Tests already running on the combined result, such as a card's own: the review shows their result when they end.
  function followTests() {
    if (refreshing || !review?.testing || !reviewing || !$('task-merge-dialog').open) return;
    const task = tasks().find(item => item.id === reviewing.id);
    if (!task || task.testing) return;
    refreshing = true;
    api.post(`/api/tasks/${task.id}/review`).then(next => { if (reviewing?.id === task.id) { review = next; renderReview(); } }).catch(() => { /* Reviewing again shows it. */ }).finally(() => { refreshing = false; });
  }
  const mergeError = error => { $('task-merge-error').textContent = error.message; $('task-merge-error').hidden = false; };
  $('task-merge-accept').addEventListener('change', () => { $('task-merge-apply').disabled = Boolean(mergeAction) || !review || Boolean(review.conflicts) || !$('task-merge-accept').checked; });
  $('task-merge-test').addEventListener('click', async () => {
    if (mergeAction || !reviewing || !review) return;
    $('task-merge-error').hidden = true;
    setMergeBusy('test'); $('task-merge-check').textContent = 'Running the tests…';
    try { review.check = await act(reviewing, 'check', { digest: review.digest }); setMergeBusy(null); renderReview(); }
    catch (error) { mergeError(error); }
    finally { setMergeBusy(null); }
  });
  $('task-merge-apply').addEventListener('click', async () => {
    if (mergeAction || !reviewing || !review) return;
    const task = reviewing;
    $('task-merge-error').hidden = true;
    setMergeBusy('merge');
    try {
      const result = await act(task, 'merge', { digest: review.digest, acceptFailedCheck: $('task-merge-accept').checked });
      if (task.board && window.relayBoard?.isOpen?.()) await window.relayBoard.reload?.();
      setMergeBusy(null); $('task-merge-dialog').close();
      api.announce(`Merged ${result.merged} file${result.merged === 1 ? '' : 's'}.`);
    } catch (error) {
      mergeError(error);
      if (/moved since/.test(error.message)) {
        setMergeBusy('loading');
        try { review = await api.post(`/api/tasks/${task.id}/review`); setMergeBusy(null); renderReview(); mergeError(error); }
        catch { /* The error shown already says what to do. */ }
      }
    } finally { setMergeBusy(null); }
  });
  $('task-merge-keep').addEventListener('click', async () => {
    if (mergeAction || !reviewing || !review) return;
    const task = reviewing;
    $('task-merge-error').hidden = true;
    setMergeBusy('keep');
    try {
      const result = await act(task, 'keep');
      if (task.board && window.relayBoard?.isOpen?.()) await window.relayBoard.reload?.();
      setMergeBusy(null); $('task-merge-dialog').close();
      api.announce(`Kept as the branch ${result.branch}.`);
    } catch (error) { mergeError(error); }
    finally { setMergeBusy(null); }
  });
  $('task-merge-close').addEventListener('click', () => { if (mergeAction !== 'merge' && mergeAction !== 'keep') $('task-merge-dialog').close(); });
  $('task-merge-dialog').addEventListener('close', () => { ++reviewSeq; if (mergeAction) { mergeAction = null; $('task-merge-dialog').removeAttribute('aria-busy'); } });
  // The race chat (#16): the prompt once, then a column for each agent that follows it live, with the agent's own answers,
  // its approvals and questions, what it changed and its tests. Keep this one discards the other's copy, then opens Review
  // and merge for the one you kept, where you can still run the tests, merge it or keep it as a branch.
  const pane = $('race-pane'), panel = pane?.closest('.main-panel'), TAIL = 16, ENDED_LABEL = new Set(['discarded', 'cancelled', 'integrated', 'kept', 'lost', 'detached']);
  let racePane = null, raceConv = new Map(), raceCompare = null, raceCompareKey = null, raceLoading = false, raceAgain = false, raceBusy = false, raceTimer = null, raceSeq = 0;
  const usageLine = usage => {
    if (!usage) return 'No usage reported yet';
    const ms = (usage.workedMs || 0) + (usage.activeSince ? Math.max(0, Date.now() - Date.parse(usage.activeSince)) : 0);
    return [ms ? duration(ms) : '', usage.tokens ? `${compact(usage.tokens)} tokens` : 'tokens not reported', usage.spendUSD ? `$${usage.spendUSD.toFixed(2)}` : ''].filter(Boolean).join(' · ');
  };
  const raceNotice = text => { const box = $('race-error'); if (!box) return; box.textContent = text || ''; box.hidden = !text; };
  const markdown = text => window.relayLanes?.markdown ? window.relayLanes.markdown(text) : node('p', 'race-plain', text);
  function stopRaceTimer() { if (raceTimer) { clearInterval(raceTimer); raceTimer = null; } }
  async function openRaceChat(id) {
    if (!raceTasks(id).length) return;
    focused = null;
    await api.setTask(null);
    raceOpen = id; render(true);
  }
  function syncRacePane() {
    if (!pane) return;
    const open = Boolean(raceOpen);
    pane.hidden = !open; panel?.classList.toggle('race-open', open);
    if (!open) { if (racePane) { racePane = null; raceConv = new Map(); raceCompare = null; raceCompareKey = null; ++raceSeq; } stopRaceTimer(); return; }
    if (!racePane || racePane.id !== raceOpen) buildRacePane(raceOpen);
    followRace();
  }
  function makeRaceColumn(slot) {
    const root = node('section', 'race-col'); root.dataset.slot = slot;
    const head = node('header', 'race-col-head'), mark = node('span', 'race-col-slot', slot), agent = node('strong', 'race-col-agent'), state = node('span', 'race-col-state'), stop = button('Stop', () => {}, 'text-link race-col-stop');
    stop.hidden = true; head.append(mark, agent, state, stop);
    const usage = node('p', 'race-col-usage');
    const body = node('div', 'race-col-body'), feed = node('div', 'race-feed'), step = node('p', 'race-step'), result = node('div', 'race-result');
    step.hidden = true; body.append(feed, step, result);
    const requests = node('div', 'pending-approvals race-requests'); requests.hidden = true;
    const foot = node('footer', 'race-col-foot');
    root.append(head, usage, body, requests, foot);
    return { root, mark, agent, state, stop, usage, body, feed, step, result, requests, foot, sig: {} };
  }
  function buildRacePane(id) {
    ++raceSeq; raceConv = new Map(); raceCompare = null; raceCompareKey = null; raceLoading = false; raceAgain = false;
    const cols = { A: makeRaceColumn('A'), B: makeRaceColumn('B') };
    $('race-columns').replaceChildren(cols.A.root, cols.B.root);
    racePane = { id, cols, sig: {} };
    raceNotice('');
  }
  // Fetches again only when one of the two changes state; while one works or asks, their conversations are read every
  // couple of seconds so the columns follow what each agent says.
  function followRace() {
    const items = raceTasks(raceOpen), key = JSON.stringify(items.map(task => [task.id, task.status, task.race.kept, task.testing, task.approvals]));
    if (key !== raceCompareKey) { raceCompareKey = key; loadCompare(); loadRace(); }
    const live = items.some(task => LIVE.has(task.status) || task.testing || task.approvals);
    if (live && !raceTimer) raceTimer = setInterval(() => { if (!document.hidden) loadRace(); }, 2000);
    else if (!live) stopRaceTimer();
    renderRacePane();
  }
  async function loadRace() {
    const id = raceOpen; if (!id) return;
    if (raceLoading) { raceAgain = true; return; }
    raceLoading = true;
    const seq = raceSeq, projectId = api.getState().projectId;
    try {
      const items = raceTasks(id).filter(task => task.conversationId);
      const results = await Promise.all(items.map(task => api.api(`/api/conversation?task=${encodeURIComponent(task.id)}&tail=${TAIL}`, {}, projectId).then(conversation => [task.id, conversation]).catch(() => [task.id, null])));
      if (seq === raceSeq && raceOpen === id) { for (const [taskId, conversation] of results) if (conversation) raceConv.set(taskId, conversation); renderRacePane(); }
    } finally { raceLoading = false; if (raceAgain) { raceAgain = false; loadRace(); } }
  }
  async function loadCompare() {
    const id = raceOpen, seq = raceSeq; if (!id) return;
    try { const view = await api.post(`/api/tasks/race/${id}/compare`); if (seq === raceSeq && raceOpen === id) { raceCompare = view; renderRacePane(); } }
    catch (error) { if (seq === raceSeq && raceOpen === id) raceNotice(error.message); }
  }
  async function keepRace(id, task) {
    if (raceBusy) return;
    const other = raceTasks(id).find(item => item.id !== task.id);
    if (!window.confirm(`Keep ${AGENT[task.provider] || task.provider}’s result?\n\nThe other agent’s copy${other ? ` (${AGENT[other.provider] || other.provider})` : ''} is discarded. Nothing reaches ${task.folderName} until you merge.`)) return;
    raceBusy = true; raceNotice(''); renderRacePane();
    try {
      await api.post(`/api/tasks/race/${id}/keep`, { taskId: task.id });
      await api.refresh();
      api.announce('Kept one result. Review it before merging.');
      const kept = tasks().find(item => item.id === task.id);
      if (kept && canMerge(kept)) await openReview(kept);
    } catch (error) { raceNotice(error.message); }
    finally { raceBusy = false; raceCompareKey = null; renderRacePane(); followRace(); }
  }
  // One agent's column: its state and use, what it said, what it's doing now, its requests, what it changed, and its choice.
  function renderRaceColumn(col, task, entry, items) {
    const conversation = raceConv.get(task.id), kept = task.race.kept;
    col.root.dataset.kept = kept === true ? 'yes' : kept === false ? 'no' : '';
    col.root.dataset.state = taskVisualState(task);
    col.agent.textContent = `${agentOf(task)}${task.effort ? ` · ${task.effort}` : ''}`;
    col.state.textContent = taskStateWord(task);
    col.usage.textContent = usageLine(task.usage);
    const running = LIVE.has(task.status) && Boolean(conversation?.activeRun || conversation?.status === 'running' || task.status === 'running');
    col.stop.hidden = !running || !conversation?.id;
    col.stop.onclick = () => attempt(async () => { await api.post(`/api/conversations/${encodeURIComponent(conversation.id)}/stop`, {}, api.getState().projectId); await api.refresh(); });
    // What it said: the replies in order, as plain elements. The one still being written grows in place.
    const replies = (conversation?.messages || []).filter(message => ['assistant', 'error'].includes(message.role) && (message.text || '').trim());
    const feedSig = JSON.stringify([replies.map(message => [message.id, message.text.length, message.status]), conversation ? 1 : 0, task.status]);
    if (col.sig.feed !== feedSig) {
      col.sig.feed = feedSig;
      const atEnd = col.body.scrollHeight - col.body.scrollTop - col.body.clientHeight < 40;
      if (!conversation) col.feed.replaceChildren(node('p', 'race-empty', task.status === 'waiting' ? 'Hasn’t started yet.' : 'Loading…'));
      else if (!replies.length) col.feed.replaceChildren(node('p', 'race-empty', LIVE.has(task.status) ? 'Working on it…' : 'It said nothing.'));
      else col.feed.replaceChildren(...replies.map(message => { const reply = node('article', `race-reply${message.role === 'error' ? ' error' : ''}`); reply.append(markdown(message.text)); return reply; }));
      if (atEnd || !col.sig.scrolled) { col.body.scrollTop = col.body.scrollHeight; col.sig.scrolled = true; }
    }
    const stepText = running && conversation?.step?.text ? window.relayPhoneLogic?.describeStep?.(conversation.step.text) || '' : '';
    col.step.hidden = !stepText; col.step.textContent = stepText;
    // Its approvals and questions are answered here, with the same cards as anywhere.
    const pending = conversation?.pendingApprovals || [], requestSig = JSON.stringify(pending.map(item => [item.id, item.runId, item.kind]));
    if (col.sig.requests !== requestSig) {
      col.sig.requests = requestSig; col.requests.replaceChildren();
      const options = { projectId: api.getState().projectId, done: async () => { await api.refresh(); await loadRace(); } };
      for (const item of pending) { const card = item.kind === 'question' ? window.relayQuestions?.card(item, conversation.id, options) : window.relayApprovals?.card(item, conversation.id, options); if (card) col.requests.append(card); }
      col.requests.hidden = !col.requests.children.length;
    }
    // What it changed, against the folder as it is now, and its tests, once it has ended.
    const resultSig = JSON.stringify([entry ? [entry.files?.map(file => [file.path, file.added, file.removed, file.status]), entry.why, entry.conflicts, entry.check] : null, task.status]);
    if (col.sig.result !== resultSig) {
      col.sig.result = resultSig;
      const files = entry?.files, added = (files || []).reduce((sum, file) => sum + file.added, 0), removed = (files || []).reduce((sum, file) => sum + file.removed, 0), nodes = [];
      if (entry && !LIVE.has(task.status)) {
        nodes.push(node('h3', 'race-result-title', 'What it changed'));
        nodes.push(node('p', 'race-files-sum', files ? (files.length ? `${files.length} file${files.length === 1 ? '' : 's'} · +${added} −${removed}${entry.conflicts ? ` · ${entry.conflicts} conflict${entry.conflicts === 1 ? '' : 's'}` : ''}` : 'Changed nothing.') : entry.why || ''));
        if (entry.check) { const check = node('p', 'race-check', entry.check.status === 'passed' ? `Tests passed: ${entry.check.command}` : `Tests ${entry.check.status === 'timed-out' ? 'didn’t finish' : 'failed'}: ${entry.check.command}`); check.dataset.status = entry.check.status; nodes.push(check); }
        else if (files?.length) nodes.push(node('p', 'race-check', 'Not tested. Review and merge can run the tests on it.'));
        if (files?.length) {
          const list = node('ul', 'task-merge-files race-file-list');
          list.append(...files.map(file => {
            const item = node('li', 'task-merge-file'); item.dataset.status = file.status;
            const fileHead = node(file.diff ? 'summary' : 'div', 'task-merge-head');
            fileHead.append(node('span', 'task-merge-path', file.path), ...(file.added ? [node('span', 'line-count added', `+${file.added}`)] : []), ...(file.removed ? [node('span', 'line-count removed', `−${file.removed}`)] : []), node('span', 'task-merge-status', WORDS[file.status] || ''));
            if (file.diff) { const details = node('details'); details.append(fileHead, node('pre', 'task-merge-diff', file.diff)); item.append(details); } else item.append(fileHead);
            return item;
          }));
          nodes.push(list);
        }
      }
      col.result.replaceChildren(...nodes);
    }
    // Its choice: only once both have ended, and one choice discards the other.
    const anyLive = items.some(other => LIVE.has(other.status) || other.testing), choosable = Boolean(entry?.files) && !anyLive && kept == null && !ENDED_LABEL.has(task.status);
    const footSig = JSON.stringify([kept, task.status, choosable, anyLive, raceBusy, canMerge(task)]);
    if (col.sig.foot !== footSig) {
      col.sig.foot = footSig; col.foot.replaceChildren();
      if (kept === true) {
        col.foot.append(node('span', 'race-kept', 'You kept this one.'));
        if (canMerge(task)) col.foot.append(button('Review and merge', () => attempt(() => openReview(task)), 'primary-button'));
      } else if (kept === false) col.foot.append(node('span', 'race-kept', 'Discarded.'));
      else if (choosable) col.foot.append(button(raceBusy ? 'Keeping…' : 'Keep this one', () => keepRace(racePane.id, task), 'primary-button'));
      else if (anyLive) col.foot.append(node('span', 'race-kept', LIVE.has(task.status) ? 'Working…' : 'Waiting for the other agent.'));
      col.foot.querySelectorAll('button').forEach(item => { if (raceBusy) item.disabled = true; });
    }
  }
  function renderRacePane() {
    if (!racePane || !raceOpen) return;
    const items = raceTasks(raceOpen); if (items.length !== 2) return;
    const first = items[0], summary = raceSummary(items), entries = new Map((raceCompare?.entrants || []).map(entry => [entry.task.id, entry]));
    const live = items.filter(task => LIVE.has(task.status) || task.testing).length, decided = items.some(task => task.race.kept === true);
    $('race-title').textContent = first.title || 'Race';
    $('race-summary').textContent = decided ? 'You chose a result. The other copy was discarded.'
      : live ? `${live === 2 ? 'Both agents are' : 'One agent is'} working on the same task, each in its own copy. You can choose once both have finished.`
      : summary.visual === 'review' ? `Both finished in ${first.folderName}. Nothing has reached the folder yet. Keep one, then review and merge it.`
      : 'Neither result can be kept.';
    const stopBoth = $('race-stop-both');
    if (stopBoth) { stopBoth.hidden = live === 0; stopBoth.onclick = () => attempt(async () => { for (const task of items) { const conversation = raceConv.get(task.id); if (conversation?.id && (conversation.activeRun || conversation.status === 'running')) await api.post(`/api/conversations/${encodeURIComponent(conversation.id)}/stop`, {}, api.getState().projectId); } await api.refresh(); }); }
    const prompt = $('race-prompt'), text = raceConv.get(first.id)?.messages?.find(message => message.role === 'user' && !message.steer)?.text || first.title || '';
    if (racePane.sig.prompt !== text) { racePane.sig.prompt = text; prompt.textContent = text; prompt.title = text; }
    for (const task of items) renderRaceColumn(racePane.cols[task.race.slot], task, entries.get(task.id), items);
  }
  window.addEventListener('relay-state', () => { render(); followResolve(); followTests(); });
  window.relayExperimental?.onChange(() => { if (window.relayExperimental.enabled('tasks') === false) { const state = api.getState(), current = state.taskId ? tasks().find(item => item.id === state.taskId) : null; if (state.taskDraft || (current && !current.board && current.purpose !== 'plan-chat' && current.purpose !== 'project-review')) attempt(() => selectThread(null)); } render(true); });
  // describe() gives another list of these tasks, such as Flow's, the same state, words and order as the sidebar's.
  window.relayTaskThreads = { describe: task => ({ state: taskVisualState(task), word: taskStateWord(task), time: taskTimeWord(task), bucket: taskBucket(task).bucket, rank: taskBucket(task).subRank, mergeable: canMerge(task) }), refresh: () => render(true), open: folderId => attempt(() => openDraft(folderId)), start: startTask, started, select: id => { const all = api.getState().conversation?.parallelTasks || []; const task = all.find(item => item.id === id) || null; if (task && !task.managed && (task.board || task.purpose === 'plan-chat') && window.relayBoard?.openTask) return window.relayBoard.openTask(task.id); return selectThread(tasks().find(item => item.id === id) || (task?.managed ? task : null)); }, review: id => { const all = api.getState().conversation?.parallelTasks || []; const task = all.find(item => item.id === id) || tasks().find(item => item.id === id); if (task) return attempt(() => openReview(task)); }, resume: id => { const task = tasks().find(item => item.id === id); if (task) return attempt(() => act(task, 'start')); }, discard: id => { const task = tasks().find(item => item.id === id); if (task) return attempt(() => act(task, 'discard')); }, close: id => { const task = tasks().find(item => item.id === id); if (task) return removeTask(task, () => (focused || api.getState().taskId) === task.id ? selectThread(null) : null); }, removeLabel: REMOVE, removeHint: id => { const task = tasks().find(item => item.id === id); return task ? `Take this task off the list. ${stays(task)}` : ''; } };
  render(true);
})();
