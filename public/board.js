// The task board (#132, first stage), full window, opened by Board beside Plan. A workspace's cards in five columns:
// Backlog and Ready are yours to fill and order (drag a card, or use the buttons in its drawer); Doing and Review follow the
// task a card started; Done is what you accepted. Selecting a card opens it in a drawer to edit and act on. Run Ready opens
// the same drawer with the Ready cards to choose from, and runs exactly the ones ticked.
// The Canvas view (#97) shows the same cards placed freely, with arrows for what waits for what: drag a card to place it,
// drag from the dot on its right edge to another card to make that one wait, and undo either. Columns stays the list for
// the keyboard and screen readers. Export saves the board as Markdown with a Mermaid chart, as a picture of the Canvas,
// or as a PDF of both (plan-export.js).
// Schedules (#132) run a Ready card, or a prompt, once at a set time or every day, weekday or week, from the same drawer.
// One Plan (#162): this is the Plan, opened by the Plan button. Cards also carry a group, a role, what they produce, an
// acceptance check, their files, a size and Auto. The Outline lists the cards by group, with Run and Stop for a group.
// An agent's drafted plan arrives as draft cards, with a banner to accept or discard them, and a finished card is tested
// before the cards that wait for it start, with Check again and Continue anyway when its tests fail.
// Closed to agents (#97): the whole Plan, or one card, can be kept from agents: it can't run, be scheduled or attached, and
// Export leaves it out unless you choose everything. Attach to message puts the Plan, or a card, in your next message.
// Asking about the Plan (#162): in the Plan view the chat's message box sends the Plan and the open card with a message,
// and its Draft cards switch has an agent draft cards from what you write and a brief or spec you attach. It replaced
// Orchestrate's switch in the message box.
// Subtasks (#155): a major card is split into subtasks when it starts. Its drawer lists them as they run, with the ones
// not started yet to edit, remove or add to, and Pause after the subtask it is on.
(() => {
  'use strict';
  const { t } = window.codeshiText;
  const $ = id => document.getElementById(id);
  // The Plan is a view of the window (#162), beside Normal and Flow. flow.js changes view and calls show() and hide();
  // open() asks for the Plan view. The Plan chat is on the right, not the Workspace chat, with each card's task beside it
  // (see "The Plan's chats" below), and the button at the end of the toolbar hides it. In the Plan chat the message box
  // knows the Plan (see "Asking the chat about the Plan" below).
  const dialog = $('board-view'), api = window.relayUI;
  if (!dialog || !api) return;
  let showing = false;
  const shell = $('app-shell'), CHAT_KEY = 'throughline:plan-chat';
  const chatHidden = () => Boolean(shell?.classList.contains('plan-chat-hidden'));
  function setChat(open, remember = true) {
    shell?.classList.toggle('plan-chat-hidden', !open);
    const toggle = $('board-chat');
    if (toggle) { toggle.setAttribute('aria-pressed', String(open)); toggle.title = 'Show the chat'; toggle.hidden = open; }
    if (remember) { try { localStorage.setItem(CHAT_KEY, open ? 'shown' : 'hidden'); } catch { /* A convenience only. */ } }
    chatAttention();
  }
  // While the chat is hidden, a dot on its button says an agent there waits for an approval or an answer.
  function chatAttention() {
    const dot = $('board-chat-attention'), waiting = api.getState().conversation?.pendingApprovals?.length || 0, toggle = $('board-chat');
    // Written only when they change: this runs on every update while a Plan works (#162).
    const show = chatHidden() && waiting > 0, label = show ? `Chat: ${plural(waiting, 'approval')} waiting` : 'Chat';
    if (dot && dot.hidden === show) dot.hidden = !show;
    if (toggle && toggle.getAttribute('aria-label') !== label) toggle.setAttribute('aria-label', label);
  }
  // Something that happens in the chat, such as an attached card or a card's task, shows the chat.
  const showChat = () => { if (chatHidden()) setChat(true); };
  // A model's name: as its agent reports it, or a readable form of its id (claude-opus-5-5 is Opus 5.5).
  const modelLabel = (provider, id) => { if (!id) return ''; const named = window.relayModelPicker?.modelName?.(provider, id); if (named && named !== id) return named; const short = String(id).replace(/^claude-/, '').replace(/-(\d+)-(\d+)(?=$|-)/, ' $1.$2').replace(/-/g, ' '); return /^claude-/.test(id) ? short.replace(/\b\w/g, char => char.toUpperCase()) : id; };
  const node = (tag, cls, text) => { const value = document.createElement(tag); if (cls) value.className = cls; if (text !== undefined) value.textContent = text; return value; };
  const button = (text, handler, cls = 'secondary-button') => { const value = node('button', cls, text); value.type = 'button'; value.addEventListener('click', handler); return value; };
  async function copyResult(button, text) {
    try { await navigator.clipboard.writeText(text); }
    catch {
      const buffer = node('textarea', 'clipboard-buffer'); buffer.value = text; document.body.append(buffer); buffer.select();
      const copied = document.execCommand('copy'); buffer.remove(); if (!copied) { api.announce('Copy failed.'); return; }
    }
    button.classList.add('copied'); api.announce('Copied to clipboard.');
    setTimeout(() => button.classList.remove('copied'), 1500);
  }
  function copyResultButton(text) {
    const copy = node('button', 'board-result-copy'); copy.type = 'button'; copy.title = t('Copy result'); copy.setAttribute('aria-label', t('Copy result'));
    copy.addEventListener('click', () => copyResult(copy, text)); return copy;
  }
  // The modifier that moves a card on the canvas, named as the keyboard labels it.
  const altKey = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '') ? 'Option' : 'Alt';
  const plural = (count, word, many = `${word}s`) => `${count} ${count === 1 ? word : many}`;
  const listNames = names => names.length < 3 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
  const listed = items => items.length < 3 ? items.join(' and ') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
  const COLUMNS = [
    ['backlog', 'Backlog', 'Work for later. Move a card to Ready when it’s clear enough to run.'],
    ['ready', 'Ready', 'Cards with an agent, ready to run.'],
    ['doing', 'Doing', 'An agent is working on these, each as its own task.'],
    ['review', 'Review', 'Finished, waiting for you to accept or send back.'],
    ['done', 'Done', 'Work you accepted.'],
  ];
  const AGENTS = [['codex', 'Codex'], ['claude', 'Claude'], ['gemini', 'Gemini']], AGENT = Object.fromEntries(AGENTS);
  const ROLES = [['builder', 'Builder'], ['frontend', 'Frontend'], ['backend', 'Backend'], ['database', 'Database'], ['design', 'Design'], ['qa', 'QA'], ['reviewer', 'Reviewer']], ROLE = Object.fromEntries(ROLES);
  const PRODUCES = [['', 'Nothing in particular'], ['contract', 'A contract'], ['schema', 'A schema'], ['diff', 'Changes'], ['test_evidence', 'Test evidence'], ['findings', 'Findings'], ['design', 'Design notes']];
  const SIZES = [['light', 'Light'], ['standard', 'Standard'], ['deep', 'Deep']];
  // A card's own tests (#162), as its result and its task report them.
  const TESTS = { running: 'Testing…', passed: 'Tests passed', failed: 'Tests failed', interrupted: 'Tests interrupted', 'no-change': 'No changes to test', unverified: 'Not tested' };
  // A check that stopped at a missing folder or tool never reached the tests, so it isn't called a test failure.
  const testsWord = (tests, result) => tests === 'failed' && result?.testsUnrunnable ? 'Check couldn’t run' : TESTS[tests];
  const NO_GROUP = 'Not in a group';
  const OUTCOME = { complete: 'Finished', integrated: 'Merged', kept: 'Kept as a branch', stopped: 'Stopped', failed: 'Didn’t finish', cancelled: 'Cancelled', discarded: 'Discarded', blocked: 'Blocked', lost: 'Copy gone', detached: 'Folder removed' };
  const when = iso => { try { return new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }); } catch { return ''; } };
  const lockIcon = () => { const icon = svg('svg'); icon.setAttribute('class', 'icon'); icon.setAttribute('viewBox', '0 0 24 24'); icon.setAttribute('aria-hidden', 'true'); const body = svg('rect'); for (const [name, value] of [['x', '5'], ['y', '11'], ['width', '14'], ['height', '9'], ['rx', '1.5']]) body.setAttribute(name, value); const loop = svg('path'); loop.setAttribute('d', 'M8 11V8a4 4 0 0 1 8 0v3'); icon.append(body, loop); return icon; };
  const commentIcon = () => { const icon = svg('svg'); icon.setAttribute('class', 'icon'); icon.setAttribute('viewBox', '0 0 24 24'); icon.setAttribute('aria-hidden', 'true'); const path = svg('path'); path.setAttribute('d', 'M5 5h14a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-8l-5 4v-4H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z'); icon.append(path); return icon; };

  // board: the last answer from the server. selected: the card in the drawer, 'new' for a new one, 'run' for Run Ready.
  // draft: what the drawer edits, kept apart so a refresh never overwrites typing. picked: the cards ticked in Run Ready.
  // seen: what the board was last loaded for; cleared when a load fails, so the next update tries again.
  // sdraft: the schedule being written, when selected is 'schedule'; 'schedules' lists them all.
  // filter: the label whose cards are shown, lower case, or '' for all. threads: each card's comments once read, and
  // asked: the comment count they were read for, so a card is asked again only when that changes. said: a comment being
  // written, per card, kept when the drawer is drawn again.
  // A split's parts Flow is finishing by itself aren't the Plan's until they need you: they show above the message box.
  const own = view => view && Array.isArray(view.cards) && view.cards.some(card => card.managed) ? { ...view, cards: view.cards.filter(card => !card.managed) } : view;
  let seen = null, board = null, selected = null, draft = null, sdraft = null, picked = new Set(), failure = '', busy = false, busyAction = null, loading = 0, drawn = null, dragging = null;
  // Flow's Run Ready (#132): the limit the cards you run together share, as typed. Filled from the task limits when it opens.
  let shared = null;
  let filter = '', threads = new Map(), asked = new Map(), said = new Map(), replies = new Map(), replying = new Map();
  // subEdit: a subtask being written or edited in a card's drawer, kept when the drawer is drawn again.
  // draftNotice: inline undo banner for the last draft accept/discard; suggestConfirm: card ID confirming Suggest next.
  let subEdit = null, draftNotice = null, suggestConfirm = null;
  // The answers you last sent to a planner's questions, shown while it drafts with them (#162).
  let sent = null;
  // Draft or Run (#191), as you last left it. runCard: the card chosen in Run, whose chat is beside it; runWant: the task
  // asked for before the Plan has its cards, matched to its card once they load. runAll: every finished card shown.
  const MODE_KEY = 'throughline:board-mode';
  let mode = (() => { try { return localStorage.getItem(MODE_KEY) === 'run' ? 'run' : 'draft'; } catch { return 'draft'; } })();
  let runCard = null, runWant = null, runAll = false, runDrawn = null;
  const cards = () => board?.cards || [];
  const shown = card => !filter || (card.labels || []).some(name => name.toLowerCase() === filter);
  // Every label on the board, in the case first used, with how many cards have it.
  function allLabels() {
    const out = new Map();
    for (const card of cards()) for (const name of card.labels || []) { const key = name.toLowerCase(), had = out.get(key); out.set(key, had ? { ...had, count: had.count + 1 } : { name, count: 1 }); }
    return [...out.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  }
  const cardBy = id => cards().find(card => card.id === id);
  const folderName = id => board?.folders.find(folder => folder.id === id)?.name || '';
  const VIEW_KEY = 'throughline:board-view', VIEWS = ['columns', 'canvas', 'outline'];
  let view = (() => { try { const saved = localStorage.getItem(VIEW_KEY); return VIEWS.includes(saved) ? saved : 'columns'; } catch { return 'columns'; } })();
  // The agent Auto would pick for a card now, as Orchestrate's steps showed it (#12): routing's choice at the card's size, or
  // the conversation's own agent when routing is off. In Flow it is chosen again when the card starts.
  // Smart routing is chosen on the card, so it routes in Normal too, with the workspace's routing preference.
  const LEGACY_MODES = { saving: 'saver', balanced: 'smart', quality: 'ultra' };
  const smartMode = () => { const mode = api.getState().conversation?.routing?.mode || api.getState().conversation?.execution?.defaults?.routingMode || 'smart'; return LEGACY_MODES[mode] || mode; };
  // Auto's three modes. A card can choose one; until it does, it follows the workspace's routing preference.
  const MODES = [['saver', 'Saver'], ['smart', 'Smart'], ['ultra', 'Ultra']], MODE = Object.fromEntries(MODES);
  const modeOf = card => card?.routingMode || smartMode();
  const modeName = card => MODE[modeOf(card)] || 'Smart';
  function autoPick(card) {
    const state = api.getState(), routed = api.routeFor?.(card.notes || card.title || 'Plan card', 0, modeOf(card), card.tier ? { tier: card.tier } : undefined);
    if (!routed) { const provider = state.provider || 'codex', model = state.model || null; return { provider, model, effort: state.effort || null, text: `${AGENT[provider] || provider} · ${model || 'default model'}` }; }
    if (routed.error) return { error: routed.error, text: routed.error };
    const effort = routed.effort ? `${routed.effort[0].toUpperCase()}${routed.effort.slice(1)} effort` : '';
    return { provider: routed.provider, model: routed.model || null, effort: routed.effort || null, auto: true, text: [`${modeName(card)}:`, [AGENT[routed.provider] || routed.provider, routed.modelName || 'default model', effort].filter(Boolean).join(' · ')].join(' ') };
  }
  const shut = card => board?.closed === true || card?.closed === true;
  // A major card (#162) runs only through its subtasks: it needs one still to do before it can run.
  const needsSubtasks = card => Boolean(card.split || card.subtasks?.length) && !(card.subtasks || []).some(item => item.status !== 'done') && card.column !== 'done';
  // In Flow (#132) a card with no agent of its own runs on Auto, chosen when it starts; the card itself stays as it is.
  const inFlow = () => window.relayFlow?.isRouted?.() === true;
  const onAuto = card => !card.agent && (card.auto === true || inFlow());
  const notRunnable = card => needsSubtasks(card) ? 'It needs subtasks first. Split it with an agent, or add them yourself.' : 'Choose Auto or an agent first.';
  const runnable = card => !card.draft && !shut(card) && (Boolean(card.agent) || onAuto(card)) && !needsSubtasks(card);
  // What a Run sends for the cards on Auto: the pick shown, or the reason none can be made.
  function assignments(list) {
    const out = {};
    for (const card of list.filter(onAuto)) { const pick = autoPick(card); if (pick.error) return { error: `“${card.title}”: ${pick.error}` }; out[card.id] = { provider: pick.provider, model: pick.model, effort: pick.effort, ...(pick.auto ? { auto: true } : {}) }; }
    return { assignments: out };
  }
  // What a card's agent bills (#108): 'api' for an API account, 'unknown' when its billing couldn't be confirmed, null for a
  // subscription. Said only once the account has been checked, as the message box does; until then a run that turns out to
  // bill by use stops when it starts, without charging.
  function bills(provider) {
    const account = provider ? api.getState().accounts?.[provider] : null;
    if (!account || account.installed === false || account.authenticated === false || ['subscription', 'local'].includes(account.billingSource)) return null;
    return account.billingSource === 'api' ? 'api' : 'unknown';
  }
  const billsLabel = provider => bills(provider) === 'api' ? 'Bills by use' : 'Billing not confirmed';
  const billsSentence = provider => bills(provider) === 'api' ? `${AGENT[provider]} bills your API account.` : `${AGENT[provider]}’s billing couldn’t be confirmed.`;
  // Before a run: one question for every card in it whose agent bills by use, unless Settings already allows it for this
  // session. Returns what the run sends, or null when you said no.
  function billingFor(list, picks = {}) {
    const allowed = window.relayBillingConfirmed === true;
    const charged = list.map(card => ({ card, provider: card.agent?.provider || picks[card.id]?.provider })).filter(item => bills(item.provider));
    if (!charged.length || allowed) return { billingConfirmed: allowed };
    const agents = [...new Set(charged.map(item => item.provider))], which = charged.length === 1 ? `“${charged[0].card.title}”` : plural(charged.length, 'card');
    const ok = window.confirm(`Run ${which} with charges?\n\n${agents.map(billsSentence).join(' ')} Running ${charged.length === 1 ? 'it' : 'them'} may cost money.\n\nTo stop this question for this session, turn on Allow API and unconfirmed billing in Settings.`);
    return ok ? { billingConfirmed: true } : null;
  }
  // Canvas changes in flight: a load that answers meanwhile would draw cards back where they were, so it waits.
  // era goes up when the workspace changes, so a reply that comes back for the workspace you left is dropped.
  let writes = 0, written = 0, era = 0;

  async function load() {
    if (!api.getState().projectId) return;
    const request = ++loading;
    try { const result = await api.api('/api/board'); if (request === loading) { if (writes) { seen = null; return; } board = own(result); render(); } }
    catch (error) { if (request === loading) { seen = null; failure = error.message; render(); } }
  }
  // Split runs (#162) have their own list and can run side by side; an older Plan may still show one as its agent run.
  const splitRuns = () => [...(board?.splits || []), ...(board?.suggest?.kind === 'split' ? [board.suggest] : [])];
  const splitOf = id => splitRuns().find(item => item.status === 'running' && (item.cardIds || [item.cardId]).includes(id)) || null;
  // Suggest next asked before suggesting (#162): its questions wait on the Plan, and no card is drafted until you answer.
  function suggestAsks(job = board?.suggest) { return job && !['update', 'split'].includes(job.kind) && job.status === 'complete' && !job.cards?.length && job.questions?.length ? job : null; }
  function busyButton(control, key, label) {
    if (busy) control.disabled = true;
    if (busy && key && busyAction === key) {
      const text = control.querySelector?.('.board-action-label');
      if (text) text.textContent = label; else control.textContent = label;
      control.classList.add('is-busy');
      control.setAttribute('aria-busy', 'true');
    }
    return control;
  }
  async function act(path, input = {}, done, pending = null) {
    if (busy) return null; busy = true; busyAction = pending; failure = ''; render();
    const from = era;
    try { const result = await api.post(path, input); if (from !== era) return null; board = own(result.board) || board; done?.(result); return result; }
    catch (error) { if (from === era) failure = error.message; return null; }
    finally { busy = false; busyAction = null; render(); }
  }

  // ---- The columns
  // A major card's subtasks in a few words for its face, and in a sentence.
  function subtaskLine(card) {
    const list = card.subtasks || [];
    if (list.length) { const done = list.filter(item => item.status === 'done').length; return { short: `${done}/${list.length} subtasks`, long: `${done} of ${plural(list.length, 'subtask')} done` }; }
    return card.split ? { short: 'Needs subtasks', long: 'Runs through its subtasks, and has none yet' } : null;
  }
  // What a drafted change names for each field it changed.
  const CHANGED = { title: 'title', notes: 'description', checks: 'what done means', group: 'phase', role: 'role', artifact: 'what it produces', check: 'test command', files: 'files', tier: 'size', dependsOn: 'what it waits for' };
  // A drafted card (#162): a new card, a change to a card already on the Plan, or a card to remove or to merge into another.
  // The preview line of a card's notes: Markdown markers go where they format (headings, quotes, emphasis, backticks) and stay where they are text, as in `a * b` or snake_case_name.
  const cardGist = notes => {
    // Heading and quote markers count only at the start of a line; text that follows an inline code span on the same line keeps them, as in `old` > `new`.
    const plain = (text, lineStart) => text.replace(/(^|\n)[ \t]*(?:#{1,6}[ \t]+|>+[ \t]?)/g, (marker, newline) => newline || lineStart ? newline : marker)
      .replace(/(\*{1,3})(?=\S)([^*\n]*?\S)\1/g, '$2').replace(/(?<![\w*])(_{1,3})(?=\S)([^_\n]*?\S)\1(?![\w*])/g, '$2');
    const parts = String(notes || '').split(/(```[\s\S]*?(?:```|$)|`[^`\n]+`)/);
    return parts.map((part, index) => index % 2 === 0 ? plain(part, index === 0 || parts[index - 1].endsWith('\n'))
      : part.startsWith('```') ? part.replace(/^```[^\n]*\n?/, '').replace(/```$/, '') : part.slice(1, -1)).join('').replace(/\s+/g, ' ').trim();
  };
  const draftKind = card => !card.draft ? null : card.draft.remove ? 'remove' : card.draft.was ? 'change' : 'new';
  const draftWord = card => ({ new: 'Draft', change: 'Changed', remove: card.draft?.into ? 'To merge' : 'To remove' })[draftKind(card)] || '';
  // A finished card built on a contract or schema that changed since (#89): the card that changed it, and how to clear it.
  // Check again tests the folder, so it needs the card's changes there: finished in place, or merged from its own copy. One
  // whose changes are still in its copy is merged first, and one kept as a branch is run again instead.
  const canRecheck = card => {
    const task = card.taskState;
    return card.needsRecheck === true && ['review', 'done'].includes(card.column) && task?.tests !== 'running' && (task?.status === 'integrated' || (task?.status === 'complete' && !task.hasWorktree));
  };
  // An accepted card that was never tested can be tested now that there is a command for it (#89).
  const canTest = card => {
    const task = card.taskState;
    return card.column === 'done' && !card.needsRecheck && task?.tests === 'unverified' && (task.status === 'integrated' || (task.status === 'complete' && !task.hasWorktree)) && Boolean(card.check?.trim() || window.relayCommands?.testFor?.(card.folderId));
  };
  function recheckOf(card) {
    if (!card.needsRecheck || card.draft || !['review', 'done'].includes(card.column)) return null;
    const by = card.invalidatedBy || {}, kind = by.kind === 'schema' ? 'schema' : 'contract', source = by.cardId ? cardBy(by.cardId) : null;
    const lead = source ? `“${source.title}” changed its ${kind} after this card was built on it.` : `The ${kind} this card was built on changed.`;
    const rerun = card.column === 'done' ? 'reopen it and run it again' : 'send it back to run it again', task = card.taskState;
    const next = task?.tests === 'running' ? 'Checking it again now.'
      : canRecheck(card) ? `Check it again: its tests passing clears this. Or ${rerun}.`
      : task?.status === 'complete' && task.hasWorktree ? 'Review and merge it first, then check it again.'
      : `${rerun[0].toUpperCase()}${rerun.slice(1)} on the new ${kind}.`;
    return { text: 'Needs another check', tone: 'attention', detail: `${lead} ${next}` };
  }
  // What a card says about itself in one short line, from its task while it has one.
  function stateOf(card) {
    const task = card.taskState;
    if (card.draft) return { text: draftWord(card), tone: 'draft', detail: (card.draft.notes || []).join(' ') };
    if (splitOf(card.id)) return { text: 'Splitting…', tone: 'running', detail: 'An agent is splitting it into subtasks, reading only.' };
    if (card.column === 'doing') {
      if (task?.approvals) return { text: 'Needs you', tone: 'attention' };
      // A review round (#89): the card being repaired, and the review checking the repairs.
      if (task?.status === 'running' && task.repairOf?.running) return { text: 'Repairing', tone: 'running', detail: task.repairOf.title ? `Fixing what “${task.repairOf.title}” found.` : 'Fixing what a review found.' };
      if (task?.status === 'running' && task.review?.status === 'reviewing') return { text: 'Reviewing again', tone: 'running', detail: 'Checking the repairs. This is the last review round.' };
      if (task?.status === 'running' && card.splitting) return { text: 'Splitting', tone: 'running', detail: 'Splitting it into subtasks, reading only.' };
      const at = (card.subtasks || []).findIndex(item => item.status === 'running');
      // The running subtask's name sits on the progress line, so this line only adds what that line can't say.
      if (task?.status === 'running' && task.resolving) return { text: 'Resolving', tone: 'running', detail: 'Combining its changes with the folder’s, in its own copy.' };
      if (task?.status === 'running' && at >= 0) return { text: 'Working', tone: 'running', detail: card.subtasksPaused ? 'Pauses after it.' : '' };
      if (task?.status === 'running') return { text: 'Working', tone: 'running' };
      return { text: task?.held ? 'Held' : 'Waiting', tone: 'waiting', detail: task?.reason || '' };
    }
    if (card.column === 'review') {
      if (card.result?.status === 'discarded') return { text: 'Changes discarded', tone: 'waiting', detail: 'Its answer stays. Accept it to finish without the changes, or send it back to run again.' };
      // A copy that changed nothing (research, a question) has nothing to merge, so it's accepted like any other card.
      if (task?.hasWorktree && task.resolving) return { text: 'Merge first', tone: 'attention', detail: 'Resolving its merge conflicts isn’t finished. Answer its agent in its task, or review and merge it to try again.' };
      if (task?.hasWorktree && task.copyFiles !== 0) return { text: 'Merge first', tone: 'attention', detail: 'Its changes are in the task’s own copy. Review and merge them in its task.' };
      const tests = card.result?.tests;
      if (tests === 'running') return { text: TESTS.running, tone: 'running', detail: 'Running the project’s tests on this card’s result. The cards after it wait for them.' };
      if (!['repairing', 'reviewing'].includes(task?.review?.status)) { const stale = recheckOf(card); if (stale) return stale; }
      if (tests === 'failed' || tests === 'interrupted') return { text: card.result.testsAccepted ? `${testsWord(tests, card.result)} · continued` : testsWord(tests, card.result), tone: 'trouble', detail: card.result.testsAccepted ? 'You chose to let the cards after it build on it anyway.' : `${card.result.testsReason || ''}${task?.holds ? ' The cards after it wait until you check it again or continue anyway.' : ''}`.trim() };
      const review = task?.review;
      if (review?.status === 'repairing') return { text: 'Repairing', tone: 'running', detail: review.waiting || review.reason || '' };
      if (review?.status === 'held') return { text: review.accepted ? `${review.verdict ? 'Changes needed' : 'No verdict'} · continued` : review.verdict ? 'Changes needed' : 'No verdict', tone: 'trouble', detail: review.accepted ? 'You chose to let the cards after it build on it anyway.' : review.reason || '' };
      if (review?.status === 'passed') return { text: review.round ? 'Passed after repair' : 'Passed review', tone: 'done', detail: review.reason || '' };
      return { text: tests === 'passed' ? TESTS.passed : 'Finished', tone: 'done' };
    }
    if (card.column === 'done') return card.taskState?.tests === 'running' ? { text: TESTS.running, tone: 'running', detail: 'Checking it again on the folder as it is now.' } : recheckOf(card);
    if (card.column === 'ready' && /already running/i.test(card.reason || '')) return { text: 'Waiting', tone: 'waiting', detail: 'Waiting for a free slot' };
    if (card.column === 'ready' && card.reason) return { text: 'Back', tone: 'trouble', detail: card.reason };
    return null;
  }
  // Small stroke icons for the card's footer, drawn like the rest of the app's icons.
  const glyph = d => { const icon = svg('svg'); icon.setAttribute('class', 'icon'); icon.setAttribute('viewBox', '0 0 24 24'); icon.setAttribute('aria-hidden', 'true'); for (const part of d.split('|')) { const path = svg('path'); path.setAttribute('d', part); icon.append(path); } return icon; };
  const ICONS = { retry: 'M20 12a8 8 0 1 1-2.6-5.9|M20 4v5h-5', handoff: 'M16 4l4 4-4 4|M20 8H5|M8 20l-4-4 4-4|M4 16h15', checks: 'M4 12.5l3 3 6-7|M14 9h6M14 15h6', waits: 'M4 6h7a4 4 0 0 1 4 4v8|M11 14l4 4 4-4', smart: 'M12 3.5l1.9 5.1 5.1 1.9-5.1 1.9L12 17.5l-1.9-5.1L5 10.5l5.1-1.9z', subtasks: 'M5 6h4M5 12h4M5 18h4|M13 6h6M13 12h6M13 18h6', files: 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z|M14 3v5h5', attach: 'm8 13 6-6a3 3 0 0 1 4 4l-8 8a5 5 0 0 1-7-7l9-9' };
  // Who worked on a card's run when more than one agent or model did (#97): in full, with each model and why it took over,
  // and in short, the agents alone, for the card's face. A move to another model of the same agent (#198) shows in full.
  const BECAUSE = { handoff: 'after a handoff', model: 'after a model switch', retry: 'on a retry', 'follow-up': 'for a follow-up', repair: 'for a repair' };
  const workerName = item => [AGENT[item.provider] || item.provider, modelLabel(item.provider, item.model)].filter(Boolean).join(' · ');
  function workedBy(list) {
    const text = list.map((item, index) => index ? `then ${workerName(item)}${BECAUSE[item.why] ? ` ${BECAUSE[item.why]}` : ''}` : workerName(item)).join(', ');
    const agents = list.map(item => AGENT[item.provider] || item.provider).filter((name, index, all) => name !== all[index - 1]);
    return { text, short: agents.join(', then ') };
  }
  // The run a card in Review or Done came from, once its task isn't listed with it.
  const ranOf = card => ['review', 'done'].includes(card.column) && !card.taskState ? card.attempts?.at(-1) || null : null;
  // Who does a card, in a few words: its task's agent while it runs, who did it once it has run, otherwise Smart routing or
  // the agent chosen.
  function whoOf(card) {
    const provider = card.taskState?.provider || card.agent?.provider || null, by = card.taskState?.by || ranOf(card)?.by;
    // A running card names the agent, model and effort its run is on now, which can change from one subtask to the next.
    // One handed on to it says who had it before, in its tooltip.
    const live = liveOf(card);
    if (live?.provider) return { provider: live.provider, short: AGENT[live.provider] || live.provider, text: [AGENT[live.provider] || live.provider, live.model ? modelLabel(live.provider, live.model) : '', effortWord(live.effort)].filter(Boolean).join(' · '), ...(by ? { title: workedBy(by).text } : {}) };
    if (by) { const worked = workedBy(by); return { provider: by.at(-1).provider, short: worked.short, text: worked.text, title: worked.text }; }
    if (card.taskState?.provider) return { provider, text: [AGENT[provider] || provider, modelLabel(provider, card.taskState.model)].filter(Boolean).join(' · '), short: AGENT[provider] || provider };
    const ran = ranOf(card);
    if (ran?.provider) return { provider: ran.provider, text: workerName(ran), short: AGENT[ran.provider] || ran.provider };
    if (card.agent) return { provider, text: [AGENT[provider] || provider, card.agent.model ? modelLabel(provider, card.agent.model) : ''].filter(Boolean).join(' · ') };
    if (card.auto) return { provider: 'auto', text: modeName(card), smart: true };
    // In Flow a card with no agent runs on Auto when it runs (#132), so it says so rather than asking for one.
    if (inFlow() && !card.draft) return { provider: 'auto', text: 'Auto picks', smart: true, title: 'No agent chosen: Auto picks one when this card runs. Choose one to keep it.' };
    return { provider: null, text: 'No agent yet' };
  }
  // ---- Watching the Plan run (#162 stage 5)
  // A running card reads its task as the workspace chat last reported it, so what it's doing now shows without reading the
  // whole Plan again. Only the few lines that changed are rewritten (patchLive), and the minutes are counted here, once a
  // minute, so a long run that's quiet doesn't redraw anything.
  const PHASE = { starting: 'Starting', probing: 'Checking usage', reasoning: 'Thinking', responding: 'Writing', tool: 'Running tools', working: 'Working', compacting: 'Organizing its context', approval: 'Waiting for you' };
  const effortWord = effort => effort ? `${String(effort).charAt(0).toUpperCase()}${String(effort).slice(1)} effort` : '';
  const liveTask = card => { const id = card.taskState?.id; return id ? (api.getState().conversation?.parallelTasks || []).find(task => task.id === id) || null : null; };
  function minutes(ms) { const total = Math.floor(Math.max(0, ms) / 60000); return total < 1 ? 'under a minute' : total < 60 ? `${total} min` : `${Math.floor(total / 60)} h${total % 60 ? ` ${total % 60} min` : ''}`; }
  function tokenWord(count) { const value = Number(count) || 0; return value >= 1e6 ? `${(value / 1e6).toFixed(value >= 1e7 ? 0 : 1)}M tokens` : value >= 1000 ? `${(value / 1000).toFixed(value >= 1e4 ? 0 : 1)}k tokens` : `${value} tokens`; }
  // Time, tokens, spend, retries and handoffs so far, in a few words, from what the task's limits count.
  function usageWords(usage) {
    if (!usage) return [];
    const worked = (usage.workedMs || 0) + (usage.activeSince ? Math.max(0, Date.now() - Date.parse(usage.activeSince)) : 0);
    const times = count => count === 1 ? 'once' : `${count} times`;
    return [worked ? minutes(worked) : '', usage.tokens ? tokenWord(usage.tokens) : '', usage.spendUSD >= 0.005 ? `$${usage.spendUSD.toFixed(2)}` : '', usage.retries ? `retried ${times(usage.retries)}` : '', usage.handoffs ? `handed off ${times(usage.handoffs)}` : '', usage.reviews ? `reviewed ${times(usage.reviews)}` : ''].filter(Boolean);
  }
  // A card's retries and handoffs so far, from what its task counts: as numbers for the Canvas, which marks the arrow beside
  // the card they happened on, and in the words usageWords uses for the List, the card's label and the arrow's tooltip.
  function runEvents(card) {
    if (!card || card.draft) return null;
    const usage = liveTask(card)?.usage || card.taskState?.usage;
    const count = value => Math.max(0, Math.floor(Number(value) || 0)), retries = count(usage?.retries), handoffs = count(usage?.handoffs);
    if (!retries && !handoffs) return null;
    const times = number => number === 1 ? 'once' : `${number} times`, words = [retries ? `retried ${times(retries)}` : '', handoffs ? `handed off ${times(handoffs)}` : ''].filter(Boolean);
    return { retries, handoffs, words, say: `${card.title} ${words.join(' and ')}.` };
  }
  function liveOf(card) {
    if (card.column !== 'doing' || !card.taskState || card.draft) return null;
    const task = liveTask(card), base = card.taskState, status = task?.status || base.status, running = status === 'running';
    const provider = (running && task?.runningProvider) || base.provider || null, model = (running && task?.runningModel) || base.model || null, effort = (running && task?.runningEffort) || base.effort || null;
    const needs = task ? task.approvals : base.approvals, sub = (card.subtasks || []).findIndex(item => item.status === 'running');
    const now = needs ? `Needs you: ${needs === 1 ? 'an approval or a question' : `${needs} approvals or questions`}` : task?.testing ? 'Running its tests' : !running ? '' : card.splitting ? 'Splitting it into subtasks' : task?.runningStep ? `On “${task.runningStep}”` : PHASE[task?.runningPhase] || 'Working';
    return { provider, model, effort, running, needs, now, sub, usage: usageWords(task?.usage || base.usage), brief: usageBrief(task?.usage || base.usage) };
  }
  // The same numbers as usageWords, short enough to share a card's row: "2m · 2.5k · $0.04".
  function usageBrief(usage) {
    if (!usage) return '';
    const worked = (usage.workedMs || 0) + (usage.activeSince ? Math.max(0, Date.now() - Date.parse(usage.activeSince)) : 0), mins = Math.floor(worked / 60000);
    const count = Number(usage.tokens) || 0;
    return [worked ? (mins < 1 ? '<1m' : mins < 60 ? `${mins}m` : `${Math.floor(mins / 60)}h ${mins % 60}m`) : '', count >= 1e6 ? `${(count / 1e6).toFixed(1)}M` : count >= 1000 ? `${(count / 1000).toFixed(count >= 1e4 ? 0 : 1)}k` : count ? String(count) : '', usage.spendUSD >= 0.005 ? `$${usage.spendUSD.toFixed(2)}` : ''].filter(Boolean).join(' · ');
  }
  // The live lines inside a card's face: what it's doing now, and what it has used. Their own elements, so they can be
  // rewritten in place.
  function liveLines(card, live, { withWho = false, agent = null } = {}) {
    const box = node('span', 'board-card-live'); box.dataset.live = card.id;
    const who = withWho ? node('span', 'board-card-who') : null, now = node('span', `board-card-now${live.needs ? ' attention' : ''}`), used = node('span', 'board-card-used');
    box.liveParts = { who, now, used, agent };
    if (who) box.append(who);
    box.append(now, used); paintLive(box, card, live);
    return box;
  }
  function paintLive(box, card, live = liveOf(card)) {
    if (!live) return;
    const who = whoOf(card), now = live.now || (live.running ? 'Working' : stateOf(card)?.text || ''), used = live.usage.join(' · ');
    const key = JSON.stringify([who.text, now, used, live.brief, live.needs]);
    if (box.dataset.liveKey === key) return;
    box.dataset.liveKey = key;
    const { who: whoLine, now: nowLine, used: usedLine, agent } = box.liveParts;
    // Both lines keep their height when empty, so a card on the Canvas doesn't grow under its arrows as usage arrives.
    nowLine.textContent = now; nowLine.classList.toggle('attention', Boolean(live.needs));
    // On a card the numbers share the status row, so they're short; the drawer and the tooltip say them in full.
    usedLine.textContent = whoLine ? used : live.brief; usedLine.title = used ? `Used so far: ${used}` : '';
    if (whoLine) whoLine.textContent = who.text;
    // The agent named on the card's face follows the run too: a subtask can be on another model.
    const face = who.short || who.text; if (agent && agent.textContent !== face) agent.textContent = face; if (agent?.parentElement) agent.parentElement.title = who.text;
    box.title = [who.text, now, used].filter(Boolean).join('. ');
  }
  // Called on every update from the chat: a card whose run changed what it's doing gets its lines rewritten; the rest are
  // left alone. A card that needs you, or stopped needing you, is said aloud once.
  let heard = new Map();
  function patchLive() {
    if (!showing || !board) return;
    for (const box of document.querySelectorAll('.board-card-live')) { const card = box.liveParts && cardBy(box.dataset.live); if (card) paintLive(box, card); }
    // A working card's label follows its lines. The other cards' words only change when the Plan is read again.
    for (const face of document.querySelectorAll('.board-card')) if (face.dataset.column === 'doing') face.refreshLiveLabel?.();
    for (const row of document.querySelectorAll('.board-outline-live')) { const card = cardBy(row.dataset.outlineLive); const live = card && liveOf(card); if (live) { const text = [whoOf(card).text, live.now, ...live.usage].filter(Boolean).join(' · '); if (row.textContent !== text) row.textContent = text; } }
    for (const card of cards().filter(item => item.column === 'doing')) {
      const live = liveOf(card), needs = live?.needs || 0, before = heard.get(card.id);
      if (before !== undefined && needs && !before) api.announce(`“${card.title}” needs you. Open it in Run.`);
      heard.set(card.id, needs);
    }
    paintTotals();
    if (view === 'canvas') paintLinkEvents();
  }
  // The whole Plan's working time, tokens and spend so far, beside its progress, from the cards' current tasks.
  function paintTotals() {
    const line = $('board-progress'), slot = line?.querySelector('.board-progress-used'); if (!slot) return;
    let worked = 0, tokens = 0, spend = 0, any = false;
    for (const card of cards().filter(item => item.taskState && !item.draft)) {
      const usage = liveTask(card)?.usage || card.taskState.usage; if (!usage) continue;
      any = true; worked += (usage.workedMs || 0) + (usage.activeSince ? Math.max(0, Date.now() - Date.parse(usage.activeSince)) : 0); tokens += usage.tokens || 0; spend += usage.spendUSD || 0;
    }
    const text = any ? [worked ? minutes(worked) : '', tokens ? tokenWord(tokens) : '', spend >= 0.005 ? `$${spend.toFixed(2)}` : ''].filter(Boolean).join(' · ') : '';
    if (slot.textContent !== text) { slot.textContent = text; slot.hidden = !text; slot.title = text ? `Used so far by the cards’ current tasks: ${text}` : ''; }
  }
  // Minutes move on by themselves: once every 20 seconds while a card works, and only lines whose words changed are written.
  let ticker = null;
  function tick() {
    const working = showing && cards().some(card => card.column === 'doing');
    if (working && !ticker) ticker = setInterval(patchLive, 20000);
    if (!working && ticker) { clearInterval(ticker); ticker = null; }
  }
  // A card's status in one word, for the Canvas, where no column says it.
  const STATUS = { backlog: 'Backlog', ready: 'Ready', doing: 'Working', review: 'Review', done: 'Done' };
  function cardButton(card, onCanvas = false) {
    const item = node('button', 'board-card'); item.type = 'button';
    item.dataset.card = card.id; item.dataset.column = card.draft ? 'draft' : card.column;
    if (card.draft) item.dataset.draft = draftKind(card);
    item.setAttribute('aria-pressed', String(selected === card.id));
    const state = stateOf(card), needs = !card.draft && needsSubtasks(card), top = node('span', 'board-card-top');
    // The status: on the Canvas always, in Columns only what the column doesn't say.
    const badge = state ? { text: state.text, tone: state.tone } : needs ? { text: 'Needs subtasks', tone: 'needs' } : onCanvas ? { text: STATUS[card.column], tone: card.column } : null;
    if (badge) { const pill = node('span', 'board-card-state'); pill.dataset.tone = badge.tone; pill.append(node('span', 'board-card-dot'), document.createTextNode(badge.text)); top.append(pill); }
    // The role: when it isn't the usual Builder, and always on a working card, so you can see who it is working as.
    const showRole = card.role && (card.role !== 'builder' || card.column === 'doing');
    if (showRole) { const role = node('span', 'orchestration-step-role', ROLE[card.role] || card.role); role.dataset.role = card.role; role.title = `Working as ${ROLE[card.role] || card.role}${card.taskState?.notIndependent ? '. Not independent: it ran on an agent that built what it checks' : ''}`; if (card.taskState?.notIndependent) role.dataset.shared = 'true'; top.append(role); }
    const title = node('span', 'board-card-title', card.title);
    const parts = [top, title];
    // The first lines of what it says, so a card can be read without opening it.
    const gist = cardGist(card.notes);
    if (gist) parts.push(node('span', 'board-card-notes', gist));
    // Up to three labels, then how many more; the one being filtered by is marked.
    const names = card.labels || [];
    if (names.length) {
      const tags = node('span', 'board-card-labels');
      for (const name of names.slice(0, names.length > 3 ? 2 : 3)) { const tag = node('span', 'board-label', name); if (filter && name.toLowerCase() === filter) tag.classList.add('current'); tags.append(tag); }
      if (names.length > 3) { const more = node('span', 'board-label more', `+${names.length - 2}`); more.title = names.slice(2).join(', '); tags.append(more); }
      parts.push(tags);
    }
    // A major card's subtasks: how far they've got, as a bar and a count.
    const list = card.subtasks || [];
    if (list.length) {
      const done = list.filter(sub => sub.status === 'done').length, row = node('span', 'board-card-progress'), bar = node('span', 'board-card-bar'), fill = node('span', 'board-card-fill');
      fill.style.width = `${Math.round(done / list.length * 100)}%`; bar.append(fill);
      // The subtask running now (or "Subtasks") and the count on one line, the bar full width under them.
      const running = card.column === 'doing' ? list.find(sub => sub.status === 'running') : null, head = node('span', 'board-card-progress-head');
      head.append(node('span', 'board-card-progress-now', running ? running.title : 'Subtasks'), node('span', 'board-card-progress-text', `${done}/${list.length}`));
      row.append(head, bar);
      row.title = [subtaskLine(card)?.long, running ? `Running now: ${running.title}` : ''].filter(Boolean).join('. ');
      parts.push(row);
    }
    const meta = node('span', 'board-card-meta'), who = whoOf(card);
    const agent = node('span', `board-card-agent${who.provider ? '' : ' missing'}`);
    if (who.smart) agent.append(glyph(ICONS.smart)); else { const icon = node('i', `agent-icon ${who.provider || 'auto'}`); icon.setAttribute('aria-hidden', 'true'); agent.append(icon); }
    const agentName = node('span', '', who.short || who.text); agent.append(agentName);
    agent.title = who.title ? who.title : who.smart ? `Auto, in ${who.text}${card.routingMode ? '' : ', as the workspace'}: ${card.split || list.length ? 'routing picks who splits it and who does each subtask, unless you choose one.' : 'routing picks the agent, model and effort when it runs.'}` : who.text;
    // Who does it sits in the top row, at the right of the status, so it never takes a row of its own.
    top.append(agent);
    const fact = (cls, icon, text, tip) => { const value = node('span', `board-card-fact ${cls}`); if (icon) value.append(glyph(icon)); value.append(node('span', '', text)); if (tip) value.title = tip; meta.append(value); return value; };
    // Before a card runs, including a draft, it says when its agent bills by use (#108).
    const charged = (card.draft || ['backlog', 'ready'].includes(card.column)) && card.agent && bills(card.agent.provider) ? billsLabel(card.agent.provider) : '';
    if (charged) fact('board-card-billing', '', charged, `${billsSentence(card.agent.provider)} You’re asked before it runs.`);
    if (card.attachments?.length) fact('board-card-attached', ICONS.attach, String(card.attachments.length), `${plural(card.attachments.length, 'file')} attached, given to its agent: ${card.attachments.map(file => file.name).join(', ')}`);
    if (card.checks?.length && !['doing', 'done'].includes(card.column)) fact('board-card-checks', ICONS.checks, `${card.checks.filter(check => check.done).length}/${card.checks.length}`, `Done means: ${plural(card.checks.length, 'check')}`);
    if (card.result && ['review', 'done'].includes(card.column)) {
      const copyCount = card.taskState?.hasWorktree && Number.isInteger(card.taskState.copyFiles) ? card.taskState.copyFiles : null;
      const changed = copyCount ?? card.result.files;
      const folder = card.taskState?.integration?.folder || folderName(card.folderId);
      const branch = card.taskState?.integration?.branch;
      if (changed != null) {
        const fileText = card.result.status === 'integrated' ? (changed ? `${plural(changed, 'file')} merged` : 'Nothing merged') : (changed ? `${plural(changed, 'file')} changed` : 'No changes');
        fact('board-card-files', ICONS.files, fileText, card.result.status === 'integrated' && folder ? `${fileText} into ${folder}` : fileText);
      }
      if (card.result.status === 'kept' && branch) fact('board-card-branch', '', branch, `Saved as branch ${branch}`);
      if (card.column === 'done' && card.result.tests && card.result.tests !== 'no-change') {
        const testLabel = testsWord(card.result.tests, card.result) || `Tests ${card.result.tests}`;
        fact(`board-card-tests${['failed', 'interrupted'].includes(card.result.tests) ? ' trouble' : ''}`, '', testLabel, card.result.testCommand ? `${testLabel} (${card.result.testCommand})` : testLabel);
      }
    }
    const after = (card.dependsOn || []).map(cardBy).filter(other => other && other.column !== 'done');
    if (after.length && (card.draft || ['backlog', 'ready'].includes(card.column))) fact('board-card-after', ICONS.waits, after.length === 1 ? after[0].title : `Waits for ${after.length}`, `Waits for ${after.map(other => `“${other.title}”`).join(', ')}`);
    // A card closed to agents says so; when the whole Plan is closed, the banner above says it once instead.
    if (card.closed && !board?.closed) { const lock = node('span', 'board-card-fact board-card-closed'); lock.append(lockIcon(), node('span', '', 'Closed')); lock.title = 'Closed to agents'; meta.append(lock); }
    // An agent's comment waiting for you to accept it (#97) shows in the accent.
    if (card.commentCount) { const count = node('span', `board-card-fact board-card-comments${card.agentComments ? ' waiting' : ''}`); count.append(commentIcon(), node('span', '', String(card.commentCount))); count.title = commentsWord(card); meta.append(count); }
    const timed = schedulesOf(card), soon = timed.filter(sched => !sched.paused && sched.nextAt).sort((a, b) => a.nextAt.localeCompare(b.nextAt))[0];
    if (timed.some(sched => sched.missed)) fact('board-card-schedule missed', '', 'Scheduled run missed');
    else if (timed.some(sched => sched.waiting && !sched.paused)) fact('board-card-schedule', '', 'Waiting for a usage reset');
    else if (soon) fact('board-card-schedule', '', `Runs ${when(soon.nextAt)}`);
    if (meta.children.length) parts.push(meta);
    if (state?.detail && ['ready', 'doing'].includes(card.column)) parts.push(node('span', `board-card-reason${state.tone === 'trouble' ? ' trouble' : ''}`, state.detail));
    const live = liveOf(card);
    if (live && (live.running || live.needs)) { parts.push(liveLines(card, live, { agent: agentName })); item.classList.add('watching'); if (live.running) item.classList.add('live'); }
    item.append(...parts);
    item.title = state?.detail || card.title;
    // The label says what the card's lines say: who is on it, what it's doing now and what it has used. Those lines are
    // rewritten in place while it runs (patchLive), so the label is written again with them, on the same button, and only
    // when its words change: focus and a screen reader's place stay where they are. A card that isn't running says its
    // retries and handoffs here, which a running card has in what it has used.
    // Its status is said once: “Needs you: an approval or a question” already says “Needs you”.
    item.refreshLiveLabel = () => {
      const now = cardBy(card.id) || card, who = whoOf(now), live = liveOf(now);
      const label = [card.draft ? '' : onCanvas ? STATUS[card.column] : '', card.title, card.group ? `group ${card.group}` : '', showRole ? `${ROLE[card.role]} role` : '', names.length ? `${names.length === 1 ? 'label' : 'labels'} ${listed(names)}` : '', who.smart ? `Auto routing, ${who.text}` : who.provider ? who.text : 'no agent yet', needs ? 'needs subtasks before it can run' : '', charged, subtaskLine(now)?.long || '', after.length ? `waits for ${listed(after.map(other => other.title))}` : '', card.commentCount ? commentsWord(card) : '', card.closed ? 'closed to agents' : '', state?.text && !(live?.now || '').startsWith(state.text) ? state.text : '', state?.detail || '', live?.now || '', live?.usage.length ? `so far ${live.usage.join(', ')}` : !live ? runEvents(now)?.words.join(' and ') || '' : '', timed.some(sched => sched.missed) ? 'a scheduled run was missed' : soon ? `scheduled to run ${when(soon.nextAt)}` : ''].filter(Boolean).join('. ');
      if (item.getAttribute('aria-label') !== label) item.setAttribute('aria-label', label);
    };
    item.refreshLiveLabel();
    item.addEventListener('click', event => {
      if (moved === card.id) { moved = null; return; }
      // Open on the first click, including keyboard activation. Ignore extra clicks in a double-click.
      if (onCanvas) { if (event.detail > 1) return; unlight(); }
      select(card.id);
    });
    // Backlog, Ready and Done cards can be dragged: between Backlog and Ready, back from Done, and into a new order.
    if (!onCanvas && view === 'columns' && ['backlog', 'ready', 'done'].includes(card.column) && !card.draft) {
      item.draggable = true;
      item.addEventListener('dragstart', event => { dragging = card.id; event.dataTransfer?.setData('text/plain', card.id); item.classList.add('dragging'); });
      item.addEventListener('dragend', () => { dragging = null; item.classList.remove('dragging'); for (const zone of dialog.querySelectorAll('.board-column.drop')) zone.classList.remove('drop'); });
    }
    return item;
  }
  function dropTarget(column, zone, list) {
    const accepts = id => { const card = cardBy(id); return card && (card.column === column || ({ backlog: ['ready', 'done'], ready: ['backlog', 'done'] }[column] || []).includes(card.column)); };
    zone.addEventListener('dragover', event => { if (!dragging || !accepts(dragging)) return; event.preventDefault(); zone.classList.add('drop'); });
    zone.addEventListener('dragleave', event => { if (!zone.contains(event.relatedTarget)) zone.classList.remove('drop'); });
    zone.addEventListener('drop', event => {
      const id = dragging; zone.classList.remove('drop');
      if (!id || !accepts(id)) return; event.preventDefault();
      const under = [...list.querySelectorAll('.board-card')].find(element => element.dataset.card !== id && event.clientY < element.getBoundingClientRect().top + element.offsetHeight / 2);
      act(`/api/board/cards/${id}/move`, { column, before: under?.dataset.card || null });
    });
  }
  function drawColumns() {
    $('board-columns').replaceChildren(...COLUMNS.map(([id, name, hint]) => {
      const column = node('section', 'board-column'), head = node('header', 'board-column-head'), list = node('div', 'board-column-cards'), all = cards().filter(card => card.column === id), own = all.filter(shown);
      // With a label chosen, a column shows only its cards with that label, and says how many of its cards that is.
      const count = filter ? `${own.length} of ${all.length}` : String(all.length);
      column.dataset.column = id; column.setAttribute('aria-label', `${name}, ${filter ? `${own.length} of ${plural(all.length, 'card')} shown` : plural(all.length, 'card')}`);
      head.append(node('span', 'board-column-name', name), node('span', 'board-column-count', count));
      if (id === 'backlog' || id === 'ready') { const add = button('+', () => openNew(id), 'icon-button board-column-add'); add.setAttribute('aria-label', `New card in ${name}`); add.title = `New card in ${name}`; head.append(add); }
      list.append(...own.map(card => cardButton(card)));
      if (!own.length) list.append(node('p', 'board-column-empty', all.length ? 'No cards here with this label.' : hint));
      column.append(head, list);
      if (id === 'backlog' || id === 'ready') dropTarget(id, column, list);
      return column;
    }));
  }

  // ---- The drawer
  const blank = (column, at = null, prefill = {}) => ({ title: '', notes: '', labels: filter ? [allLabels().find(item => item.name.toLowerCase() === filter)?.name].filter(Boolean) : [], agent: null, auto: false, routingMode: null, folderId: null, dependsOn: [], checks: [], group: '', role: 'builder', artifact: null, check: '', files: '', tier: null, closed: false, split: false, attachments: [], column, revision: null, at, ...prefill });
  const editable = card => ({ title: card.title, notes: card.notes || '', labels: [...(card.labels || [])], agent: card.agent ? { ...card.agent } : null, auto: card.auto === true, routingMode: card.routingMode || null, folderId: card.folderId || null, dependsOn: [...(card.dependsOn || [])], checks: (card.checks || []).map(item => ({ ...item })), group: card.group || '', role: card.role || 'builder', artifact: card.artifact || null, check: card.check || '', files: (card.files || []).join(', '), tier: card.tier || null, closed: card.closed === true, split: card.split === true, column: card.column, revision: card.revision, attachments: (card.attachments || []).map(file => ({ ...file })) });
  const fileList = text => [...new Set(String(text || '').split(',').map(item => item.trim()).filter(Boolean))];
  const fields = value => JSON.stringify([value.title.trim(), value.notes.trim(), value.labels, value.agent?.provider || null, value.auto, value.routingMode || null, value.folderId, [...value.dependsOn].sort(), value.checks.map(item => [item.text.trim(), item.done]), value.group.trim(), value.role, value.artifact, value.check.trim(), fileList(value.files), value.tier, value.closed === true, value.split === true, (value.attachments || []).map(file => file.id)]);
  // Every group on the Plan, in the order first used.
  const allGroups = () => [...new Set(cards().map(card => card.group).filter(Boolean))];
  const dirty = () => { if (!draft) return false; if (selected === 'new') return Boolean(draft.title.trim() || draft.notes.trim()); const card = cardBy(selected); return card ? fields(draft) !== fields(editable(card)) : false; };
  // The controls Tab can reach inside an element: enabled and showing, in page order.
  const reachable = root => {
    const found = [], walk = element => {
      for (const child of element.children) {
        if (child.hidden) continue;
        const control = ['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes(child.tagName) && !child.disabled && child.type !== 'hidden' || child.tagName === 'A' && child.getAttribute('href') !== null;
        if (control && (!child.checkVisibility || child.checkVisibility())) found.push(child);
        walk(child);
      }
    };
    walk(root); return found;
  };
  // Focus goes to the first enabled control in the drawer; a card that's working has disabled fields, and focus on one of those goes nowhere.
  const focusDrawer = () => { const first = reachable($('board-drawer-body'))[0]; if (first) first.focus(); else { const aside = $('board-drawer'); aside.tabIndex = -1; aside.focus(); } };
  // What had focus when New card, Run Ready cards or Schedules opened, so closing the drawer gives it back.
  let opener = null;
  const rememberOpener = () => { const active = document.activeElement; if (active && active !== document.body && !$('board-drawer').contains(active)) opener = active; };
  function select(id) {
    if (selected && selected !== id && dirty() && !window.confirm('Leave this card without saving your changes?')) return;
    selected = selected === id ? null : id; failure = ''; suggestConfirm = null;
    draft = selected && cardBy(selected) ? editable(cardBy(selected)) : null; drawn = null;
    render();
    // A card that's working is followed in Run (#191): in Draft it opens locked, with Follow it in Run, and the Plan chat stays.
    if (selected) focusDrawer();
  }
  function openNew(column = 'backlog', at = null, prefill = {}) {
    if (selected && dirty() && !window.confirm('Leave this card without saving your changes?')) return;
    rememberOpener();
    selected = 'new'; draft = blank(column, at, prefill); failure = ''; suggestConfirm = null; drawn = null; render();
    $('board-drawer-body').querySelector('.board-field-title')?.focus();
  }
  // Run Ready, or one group's Ready cards when a group is given.
  function openRun(group = null) {
    if (selected && selected !== 'run' && dirty() && !window.confirm('Leave this card without saving your changes?')) return;
    rememberOpener();
    selected = 'run'; draft = null; failure = ''; suggestConfirm = null; drawn = null;
    picked = new Set(cards().filter(card => card.column === 'ready' && runnable(card) && (group === null || (card.group || NO_GROUP) === group)).map(card => card.id));
    const policy = board?.taskLimits || {}, typed = value => value === null || value === undefined ? '' : String(value);
    shared = { maxWorkingMinutes: typed(policy.maxWorkingMinutes), maxTokens: typed(policy.maxTokens), maxSpendUSD: typed(policy.maxSpendUSD) };
    render(); focusDrawer();
  }
  function closeDrawer() { if (dirty() && !window.confirm('Leave this card without saving your changes?')) return; typedTest = null; const was = selected, back = opener; opener = null; selected = null; draft = null; failure = ''; suggestConfirm = null; render(); if (!was) return; const face = [...(shownCards()?.querySelectorAll(view === 'outline' ? '.board-outline-card' : '.board-card') || [])].find(item => item.dataset.card === was); if (face) face.focus(); else if (back?.isConnected && !back.hidden && !back.disabled && (!back.checkVisibility || back.checkVisibility())) back.focus(); }
  // Where the cards are drawn in the view now showing, so focus goes back to the card whose drawer closed in any view.
  const shownCards = () => view === 'canvas' ? $('board-space') : view === 'outline' ? $('board-outline') : $('board-columns');

  function segment(label, options, current, choose, disabled) {
    const group = node('div', 'board-segment'); group.setAttribute('role', 'group'); group.setAttribute('aria-label', label);
    for (const [value, text, iconClass] of options) {
      const choice = node('button', 'board-choice'); choice.type = 'button'; choice.disabled = disabled;
      if (iconClass) { const icon = node('i', iconClass); icon.setAttribute('aria-hidden', 'true'); choice.append(icon); }
      choice.append(document.createTextNode(text)); choice.setAttribute('aria-pressed', String(value === current));
      choice.addEventListener('click', () => { choose(value); for (const other of group.children) other.setAttribute('aria-pressed', String(other === choice)); changed(); });
      group.append(choice);
    }
    return group;
  }
  const labelled = (text, control, note) => { const row = node('div', 'board-field'); row.append(node('span', 'board-field-label', text), control); if (note) row.append(node('span', 'board-field-note', note)); return row; };
  // Typing changes only the draft and the Save button; the drawer itself is rebuilt only when the card or the mode changes.
  // A Run that can't go ahead says why where you clicked it, instead of doing nothing.
  function refuse(why) { failure = why; showError(); api.announce?.(why); }
  // A button that can't act now looks unavailable but still takes the click, so the click can say why; the reason is
  // also its tooltip. A busy Plan still disables it outright.
  function blockedLook(value, why, title = '') {
    if (why) { value.setAttribute('aria-disabled', 'true'); value.classList.add('board-blocked'); } else { value.removeAttribute('aria-disabled'); value.classList.remove('board-blocked'); }
    value.title = why || title;
  }
  // An edit clears the last error; drawing the drawer again keeps it, so the reason a Run or Save failed stays in view.
  function changed() { failure = ''; refreshSave(); }
  function refreshSave() { const save = $('board-drawer-body').querySelector('.board-save'); if (save) save.disabled = busy || !dirty() || !draft.title.trim(); const revert = $('board-drawer-body').querySelector('.board-revert'); if (revert) revert.hidden = selected === 'new' || !dirty(); showError(); }

  // The card opens as a dialog over the Plan: what the card says, its subtasks and what done means in the wide column,
  // and who does it, what it waits for and how it's sorted in the narrow one. Each part says which column it goes in.
  const slot = (element, name) => { element.dataset.slot = name; return element; };
  // Attached (#125): files that go to the card's agent with it, such as Design notes' screenshots or a sketch. Images show
  // as thumbnails, which open larger in place; each file is saved once and only its id is on the card.
  const thumbs = new Map(), MAX_ATTACHED = 6;
  function attachedField(draft, locked) {
    const box = node('div', 'board-attached'), list = node('ul', 'board-attached-list');
    const input = node('input'); input.type = 'file'; input.multiple = true; input.hidden = true; input.accept = 'image/png,image/jpeg,image/gif,image/webp,.txt,.md,.json,.csv,.html,.css,.js,.ts,.tsx,.jsx';
    const add = button('Attach files…', () => input.click(), 'text-link board-attach-add');
    const draw = () => {
      list.replaceChildren(...draft.attachments.map(file => {
        const row = node('li', `board-attached-item${file.kind === 'image' ? ' image' : ''}`);
        const open = node('button', 'board-attached-open'); open.type = 'button'; open.title = file.kind === 'image' ? `${file.name}: select to see it larger` : file.name;
        if (file.kind === 'image') {
          const img = node('img'); img.alt = file.name; open.append(img);
          const show = data => { img.src = data; };
          if (thumbs.has(file.id)) show(thumbs.get(file.id));
          else api.api(`/api/attachments/preview?id=${encodeURIComponent(file.id)}`).then(saved => { const data = `data:${saved.mime};base64,${saved.data}`; thumbs.set(file.id, data); show(data); }).catch(() => { open.replaceChildren(node('span', 'board-attached-name', `${file.name} · no longer saved`)); });
          open.addEventListener('click', () => row.classList.toggle('large'));
        } else open.append(glyph(ICONS.files));
        open.append(node('span', 'board-attached-name', file.name));
        const remove = button('×', () => { draft.attachments = draft.attachments.filter(item => item.id !== file.id); draw(); changed(); }, 'icon-button board-check-remove');
        remove.setAttribute('aria-label', `Remove ${file.name}`); remove.disabled = locked;
        row.append(open, remove); return row;
      }));
      list.hidden = !draft.attachments.length;
      add.disabled = locked || draft.attachments.length >= MAX_ATTACHED;
    };
    input.addEventListener('change', async () => {
      const chosen = [...input.files]; input.value = '';
      for (const file of chosen) {
        if (draft.attachments.length >= MAX_ATTACHED) { refuse(`A card holds up to ${MAX_ATTACHED} files.`); break; }
        try {
          if (file.size > 5 * 1024 * 1024) throw Error(`${file.name}: files must be 5 MB or smaller.`);
          const data = await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onerror = () => reject(Error(`Could not read ${file.name}.`)); reader.onload = () => resolve(String(reader.result).split(',')[1]); reader.readAsDataURL(file); });
          const meta = await api.post('/api/attachments', { name: file.name, data });
          if (!draft.attachments.some(item => item.id === meta.id)) draft.attachments.push({ id: meta.id, name: meta.name, kind: meta.kind, mime: meta.mime, bytes: meta.bytes });
          if (meta.kind === 'image') thumbs.set(meta.id, `data:${meta.mime};base64,${data}`);
        } catch (error) { refuse(error.message); break; }
      }
      draw(); changed();
    });
    draw();
    const field = labelled('Attached', list, 'Given to its agent with the card, like files attached to a message.');
    field.classList.add('board-attached-field');
    field.insertBefore(add, field.querySelector('.board-field-note')); box.append(input);
    field.append(box);
    return field;
  }
  function editor(card) {
    const locked = card?.column === 'doing', parts = [];
    const title = node('input', 'board-input board-field-title'); title.value = draft.title; title.maxLength = board?.limits?.title || 200; title.placeholder = 'What needs doing'; title.setAttribute('aria-label', 'Card title'); title.disabled = locked;
    title.addEventListener('input', () => { draft.title = title.value; changed(); });
    const notes = node('textarea', 'board-input board-field-notes'); notes.value = draft.notes; notes.rows = 5; notes.maxLength = board?.limits?.notes || 20000; notes.placeholder = 'Details the agent needs: where, what, and anything to avoid'; notes.setAttribute('aria-label', 'Card description'); notes.disabled = locked;
    notes.addEventListener('input', () => { draft.notes = notes.value; changed(); });
    parts.push(slot(title, 'main'), slot(notes, 'main'));
    parts.push(slot(attachedField(draft, locked), 'main'));
    if (locked) parts.push(slot(node('p', 'board-note', 'An agent is working from this card, so it’s locked here. Follow it, answer it or stop it in Run; stop it to change what it says.'), 'main'));
    // Labels are yours to sort by: the agent isn't told them, so they can change while it works.
    const tags = node('div', 'board-labels-edit'), entry$ = node('input', 'board-label-input'), options = node('datalist');
    options.id = 'board-label-options'; entry$.setAttribute('list', options.id);
    entry$.maxLength = board?.limits?.label || 32; entry$.placeholder = draft.labels.length ? 'Add another' : 'Add a label'; entry$.setAttribute('aria-label', 'Add a label');
    const most = board?.limits?.labels || 8;
    const addLabel = () => {
      const name = entry$.value.replace(/\s+/g, ' ').replace(/,/g, '').trim(); entry$.value = '';
      if (!name || draft.labels.some(item => item.toLowerCase() === name.toLowerCase())) return;
      if (draft.labels.length >= most) { failure = `A card can have up to ${most} labels.`; showError(); return; }
      // A label already on the board keeps the case it was first written in, so the filter finds one label, not two.
      draft.labels = [...draft.labels, allLabels().find(item => item.name.toLowerCase() === name.toLowerCase())?.name || name]; drawTags(); changed();
    };
    const drawTags = () => {
      const chips = draft.labels.map((name, index) => {
        const chip = node('span', 'board-label editable'), remove = button('×', () => { draft.labels = draft.labels.filter((_, at) => at !== index); drawTags(); changed(); entry$.focus(); }, 'board-label-remove');
        remove.setAttribute('aria-label', `Remove the label “${name}”`); remove.title = 'Remove';
        chip.append(node('span', '', name), remove); return chip;
      });
      options.replaceChildren(...allLabels().filter(item => !draft.labels.some(name => name.toLowerCase() === item.name.toLowerCase())).map(item => { const option = node('option'); option.value = item.name; return option; }));
      entry$.hidden = draft.labels.length >= most; entry$.placeholder = draft.labels.length ? 'Add another' : 'Add a label';
      tags.replaceChildren(...chips, entry$, options);
    };
    entry$.addEventListener('keydown', event => {
      if (event.isComposing) return;
      if (event.key === 'Enter' || event.key === ',') { event.preventDefault(); addLabel(); }
      else if (event.key === 'Backspace' && !entry$.value && draft.labels.length) { draft.labels = draft.labels.slice(0, -1); drawTags(); changed(); }
    });
    // Choosing a suggestion, or leaving the field with a name typed, adds it too.
    entry$.addEventListener('input', event => { if (event.inputType === 'insertReplacementText' || (!event.inputType && allLabels().some(item => item.name === entry$.value))) addLabel(); });
    entry$.addEventListener('blur', () => { if (entry$.value.trim()) addLabel(); });
    tags.addEventListener('click', event => { if (event.target === tags) entry$.focus(); });
    drawTags();
    const labelsField = labelled('Labels', tags);
    // Closed to agents (#97): yours alone. Like labels it's not something the agent reads, so it saves with the card.
    const privacy = node('label', 'board-closed-edit'), shutBox = node('input'); shutBox.type = 'checkbox';
    shutBox.checked = board?.closed === true || draft.closed === true; shutBox.disabled = board?.closed === true || (locked && !draft.closed);
    shutBox.addEventListener('change', () => { draft.closed = shutBox.checked; changed(); });
    privacy.append(shutBox, lockIcon(), node('span', '', 'Closed to agents'));
    const privacyField = slot(labelled('Privacy', privacy, board?.closed ? 'The whole Plan is closed to agents. Open it to agents from the top of the Plan.' : locked ? 'An agent is working on this card. Stop it before closing it to agents.' : 'Keeps it out of every prompt, run, attachment and export.'), 'side');
    privacy.title = 'A closed card can’t run, be scheduled or attached, isn’t named to the cards after it, and is left out of exports. An agent allowed to read anywhere on this computer could still find Codeshi’s own files.';
    // Smart (#162) is chosen here like an agent: routing picks the agent, model and effort when the card runs, and for a
    // major card who splits it and who does each subtask that follows the card. Or choose an agent, and its model.
    // What the agent bills is said either way (#108): a subscription, or by use, which asks before the card runs.
    const billedNote = provider => { if (!provider) return ''; const account = api.getState().accounts?.[provider]; return bills(provider) ? ` ${billsSentence(provider)} You’re asked before it runs, as it may cost money.` : account?.billingSource === 'subscription' ? ` Uses your ${AGENT[provider]} subscription.` : ''; };
    const major = Boolean(draft.split || card?.subtasks?.length);
    const agentNote = () => { if (draft.auto) { const pick = autoPick(draft); return `${major ? 'Routing picks who splits this card and who does each subtask, unless you choose one on the subtask.' : 'Routing picks the agent, model and effort when the card runs.'} Now that would be ${pick.text.replace(/^\w+: /, '')}.${pick.error ? '' : billedNote(pick.provider)} ${draft.routingMode ? `${MODE[draft.routingMode]} for this card and its subtasks, whatever the workspace uses.` : `Mode follows the workspace, now ${MODE[smartMode()] || 'Smart'}, until you choose one.`}`; } return draft.agent ? `${major ? 'Splits this card into subtasks and does them, unless you choose another agent on a subtask.' : 'Does this card’s work.'}${billedNote(draft.agent.provider)}` : 'Choose Auto or an agent before the card can run.'; };
    const modelRow = node('div', 'board-model-row');
    const cell = (text, control) => { const box = node('div', 'board-agent-cell'); box.append(node('span', 'board-field-label', text), control); return box; };
    const drawModel = () => {
      modelRow.replaceChildren();
      if (!draft.agent) { modelRow.hidden = true; return; }
      modelRow.hidden = false;
      const models = window.relayModelPicker?.models?.(draft.agent.provider) || [], ids = models.map(row => row.id || row.model || row.value).filter(Boolean);
      if (draft.agent.model && !ids.includes(draft.agent.model)) ids.unshift(draft.agent.model);
      const model = node('select', 'board-input board-mini-select'); model.setAttribute('aria-label', 'Model'); model.disabled = locked;
      model.append(...[['', 'Default model'], ...ids.map(id => [id, modelLabel(draft.agent.provider, id)])].map(([value, text]) => { const option = node('option', '', text); option.value = value; return option; }));
      model.value = draft.agent.model || ''; model.addEventListener('change', () => { draft.agent = { ...draft.agent, model: model.value || null }; changed(); });
      const effort = node('select', 'board-input board-mini-select'); effort.setAttribute('aria-label', 'Effort'); effort.disabled = locked;
      effort.append(...EFFORTS.map(([value, text]) => { const option = node('option', '', text); option.value = value; return option; }));
      effort.value = draft.agent.effort || ''; effort.addEventListener('change', () => { draft.agent = { ...draft.agent, effort: effort.value || null }; changed(); });
      modelRow.append(cell('Model', model), cell('Effort', effort));
    };
    const agentPick = node('select', 'board-input'); agentPick.setAttribute('aria-label', 'Agent'); agentPick.disabled = locked;
    agentPick.append(...[['auto', 'Auto (routing picks)'], ...AGENTS].map(([value, text]) => { const option = node('option', '', text); option.value = value; return option; }));
    agentPick.value = draft.auto ? 'auto' : draft.agent?.provider || '';
    if (!agentPick.value) { const none = node('option', '', 'Choose…'); none.value = ''; agentPick.prepend(none); agentPick.value = ''; }
    agentPick.addEventListener('change', () => { const value = agentPick.value; if (value === 'auto') { draft.auto = true; draft.agent = null; } else { draft.auto = false; draft.agent = { provider: value, model: null, effort: null }; } drawModel(); modeField.hidden = !draft.auto; agentField.querySelector('.board-field-note').textContent = agentNote(); changed(); });
    const agentField = node('div', 'board-field'), agentRow = node('div', 'board-agent-row');
    agentRow.append(cell('Agent', agentPick), modelRow); agentField.append(agentRow, node('span', 'board-field-note', agentNote()));
    drawModel();
    parts.push(slot(agentField, 'side'));
    // Auto's mode: the workspace's until you choose one for this card, which then stays with it. Its subtasks on Auto
    // use it too, as a card's task runs in one mode.
    const modeNote = () => draft.routingMode ? `${MODE[draft.routingMode]} for this card and its subtasks, whatever the workspace uses.` : `Follows the workspace, now ${MODE[smartMode()] || 'Smart'}, until you choose one here.`;
    // Mode and Size sit with the agent, under one heading: Mode picks how Auto chooses, Size how big the card is.
    const modeControls = node('div', 'board-mode');
    const drawMode = () => {
      const follow = button('Follow the workspace', () => { draft.routingMode = null; drawMode(); refreshNotes(); changed(); }, 'text-link board-mode-follow');
      follow.hidden = !draft.routingMode; follow.disabled = locked;
      modeControls.replaceChildren(node('span', 'board-field-label', 'Mode'), segment('Mode', MODES.map(([value, text]) => [value, text, `board-mode-icon ${value}`]), modeOf(draft), value => { draft.routingMode = value; drawMode(); refreshNotes(); changed(); }, locked), follow);
    };
    const refreshNotes = () => { agentField.querySelector('.board-field-note').textContent = agentNote(); };
    const modeField = modeControls;
    drawMode(); modeField.hidden = !draft.auto; agentField.insertBefore(modeControls, agentField.querySelector('.board-field-note'));
    if ((board?.folders || []).length > 1) {
      const folder = node('select', 'board-input'); folder.setAttribute('aria-label', 'Folder the card works in'); folder.disabled = locked;
      folder.append(...board.folders.map(item => [item.id, item.name]).map(([value, text]) => { const option = node('option', '', text); option.value = value; return option; }));
      folder.value = draft.folderId || board.folders[0].id; folder.addEventListener('change', () => { draft.folderId = folder.value === board.folders[0].id && !draft.folderId ? null : folder.value; changed(); });
      // A card with no folder chosen runs in the one its files are in (board.mjs folderGuess), and says so.
      const guessed = card?.folderGuessed && draft.folderId === card.folderId;
      parts.push(slot(labelled('Folder', folder, guessed ? 'Taken from its files, as no folder was chosen. The agent works only in this folder; choose another to change it.' : 'The one folder the agent works in: the one you choose, otherwise the one its files are in, otherwise the first.'), 'side'));
    }
    // Waits for: the cards chosen, each with a way to take it off, and a menu of the other cards not yet done.
    const others = cards().filter(other => other.id !== card?.id && other.column !== 'done');
    if (others.length || draft.dependsOn.length) {
      const waits = node('div', 'board-waits');
      const drawWaits = () => {
        const chosen = draft.dependsOn.map(id => cardBy(id)).filter(Boolean), list = node('ul', 'board-wait-list');
        list.append(...chosen.map(other => {
          const row = node('li', 'board-wait'), name = node('span', 'board-wait-title', other.title); name.title = other.title;
          const remove = button('×', () => { draft.dependsOn = draft.dependsOn.filter(id => id !== other.id); drawWaits(); changed(); }, 'icon-button board-check-remove');
          remove.setAttribute('aria-label', `Stop waiting for “${other.title}”`); remove.disabled = locked;
          row.append(name, node('span', 'board-wait-column', COLUMNS.find(([id]) => id === other.column)[1]), remove); return row;
        }));
        const add = node('select', 'board-input'); add.setAttribute('aria-label', 'Add a card this one waits for'); add.disabled = locked;
        const left = others.filter(other => !draft.dependsOn.includes(other.id));
        add.append(...[['', left.length ? 'Add a card it waits for…' : 'No other cards to wait for'], ...left.map(other => [other.id, other.title])].map(([value, text]) => { const option = node('option', '', text); option.value = value; return option; }));
        add.disabled = locked || !left.length;
        add.addEventListener('change', () => { if (!add.value) return; draft.dependsOn = [...draft.dependsOn, add.value]; drawWaits(); changed(); waits.querySelector('select')?.focus(); });
        waits.replaceChildren(...(chosen.length ? [list] : []), add);
      };
      drawWaits();
      parts.push(slot(labelled('Waits for', waits, 'It starts after these finish and pass their tests.'), 'side'));
    }
    // What a plan step had (#162): its group, what it produces and its check, each shown. The role sits above the title.
    const group = node('input', 'board-input'); group.value = draft.group; group.maxLength = board?.limits?.group || 60; group.placeholder = 'A phase, such as Build or QA'; group.setAttribute('aria-label', 'Group');
    const groups = node('datalist'); groups.id = 'board-group-options'; group.setAttribute('list', groups.id);
    groups.append(...allGroups().map(name => { const option = node('option'); option.value = name; return option; }));
    group.addEventListener('input', () => { draft.group = group.value; changed(); });
    const groupRow = node('div', 'board-group-edit'); groupRow.append(group, groups);
    const choose = (label, options, current, set) => { const pick = node('select', 'board-input'); pick.setAttribute('aria-label', label); pick.disabled = locked; pick.append(...options.map(([value, text]) => { const option = node('option', '', text); option.value = value; return option; })); pick.value = current; pick.addEventListener('change', () => { set(pick.value); changed(); }); return pick; };
    const check = node('input', 'board-input'); check.value = draft.check; check.maxLength = 300; check.placeholder = 'For example, make test or pytest'; check.setAttribute('aria-label', 'Test command'); check.disabled = locked;
    check.addEventListener('input', () => { draft.check = check.value; changed(); });
    // The role, in the colour it has on the card in Columns and Canvas, above the title: who the agent works as.
    let producesPick = null;
    const roleWarn = slot(node('div', 'board-role-warning'), 'lead');
    const drawRoleWarn = () => {
      const files = fileList(draft.files), wantsWrite = draft.role === 'reviewer' && (files.length > 0 || draft.artifact === 'diff');
      roleWarn.hidden = !wantsWrite;
      if (!wantsWrite) { roleWarn.replaceChildren(); return; }
      const note = node('p', 'board-role-warning-text', `Reviewer cards are read-only and cannot create or edit files${files.length ? ` (${files.join(', ')})` : ''}. Change role to Builder?`);
      const row = node('div', 'board-role-warning-actions');
      const canSendBack = Boolean(card && !card.draft && card.column === 'review' && (card.result?.files || 0) === 0);
      if (canSendBack) {
        const fixAndRetry = button('Change to Builder & send back', async () => {
          const nextArtifact = draft.artifact === 'findings' || card.artifact === 'findings' ? 'diff' : (draft.artifact || card.artifact);
          const edited = await act(`/api/board/cards/${card.id}/edit`, { role: 'builder', artifact: nextArtifact, revision: card.revision });
          if (!edited) return;
          await act(`/api/board/cards/${card.id}/send-back`, { reason: 'Changed role from Reviewer to Builder so it can write its files.' }, () => {
            if (selected === card.id && cardBy(card.id)) draft = editable(cardBy(card.id));
            drawn = null;
            api.announce(`“${card.title}” is now a Builder card in Ready.`);
          });
        }, 'primary-button');
        fixAndRetry.disabled = busy || locked;
        row.append(fixAndRetry);
      }
      const switchRole = button('Change role to Builder', () => {
        draft.role = 'builder';
        if (draft.artifact === 'findings') draft.artifact = 'diff';
        rolePick.value = 'builder'; rolePick.dataset.role = 'builder';
        if (producesPick) producesPick.value = draft.artifact || '';
        drawRoleWarn();
        if (card && selected !== 'new' && draft.title.trim()) save$();
        else changed();
      }, canSendBack ? 'secondary-button' : 'primary-button');
      switchRole.disabled = busy || locked;
      row.append(switchRole);
      roleWarn.replaceChildren(note, row);
    };
    // A Design card produces design notes unless you chose otherwise (#125), as the Plan saves it.
    const rolePick = choose('Role', ROLES, draft.role, value => { draft.role = value; rolePick.dataset.role = value; if (value === 'design' && !draft.artifact) { draft.artifact = 'design'; if (producesPick) producesPick.value = 'design'; } drawRoleWarn(); });
    rolePick.className = 'orchestration-step-role board-role-pick'; rolePick.dataset.role = draft.role;
    rolePick.title = 'Role: told to the agent, so it works as that specialist. QA and Reviewer cards check the work before them.';
    const roleRow = slot(node('div', 'board-role-row'), 'lead'); roleRow.append(rolePick);
    producesPick = choose('What it produces', PRODUCES, draft.artifact || '', value => { draft.artifact = value || null; drawRoleWarn(); });
    drawRoleWarn();
    parts.push(roleRow, roleWarn);
    parts.push(slot(labelled('Test command', check, 'Runs when the agent finishes. If it passes, the cards after this one can start; if it fails, they wait for you. Empty uses the one marked for its folder in Run.'), 'side'), slot(labelled('Produces', producesPick, 'Its report is passed to the cards after it as this.'), 'side'), slot(labelled('Group', groupRow, 'A phase. The List runs and stops a group together.'), 'side'));
    // Labels are only for you to sort by: the agent isn't told them.
    labelsField.dataset.slot = 'side'; labelsField.append(node('span', 'board-field-note', 'Only for you to sort by. The agent isn’t told them.'));
    parts.push(labelsField, privacyField);
    // Done means: what you'll check before accepting it. The agent is told these; ticking one isn't a change to the card.
    const checks = node('ul', 'board-checks');
    const drawChecks = () => checks.replaceChildren(...draft.checks.map((item, index) => {
      const row = node('li', 'board-check'), tick = node('input'); tick.type = 'checkbox'; tick.checked = item.done; tick.setAttribute('aria-label', `Done: ${item.text || 'check'}`);
      tick.addEventListener('change', () => { item.done = tick.checked; changed(); });
      const text = node('input', 'board-input'); text.value = item.text; text.maxLength = board?.limits?.check || 300; text.placeholder = 'Something you’ll check'; text.setAttribute('aria-label', `Check ${index + 1}`); text.disabled = locked;
      text.addEventListener('input', () => { item.text = text.value; changed(); });
      const remove = button('×', () => { draft.checks.splice(index, 1); drawChecks(); changed(); }, 'icon-button board-check-remove'); remove.setAttribute('aria-label', `Remove check ${index + 1}`); remove.disabled = locked;
      row.append(tick, text, remove); return row;
    }));
    drawChecks();
    const addCheck = button('Add a check', () => { draft.checks.push({ text: '', done: false }); drawChecks(); checks.lastElementChild?.querySelector('.board-input')?.focus(); changed(); }, 'text-link board-add-check'); addCheck.disabled = locked || draft.checks.length >= (board?.limits?.checks || 20);
    const checksField = labelled('Done means', checks, 'The agent is told these. You tick them when you review it.'); checksField.insertBefore(addCheck, checksField.querySelector('.board-field-note')); checksField.classList.add('board-done-means');
    parts.push(slot(checksField, 'main'));
    const save = button(selected === 'new' ? 'Add card' : 'Save', save$ , 'primary-button board-save');
    const revert = button('Revert', () => { draft = editable(cardBy(selected)); drawn = null; render(); }, 'text-link board-revert');
    const saving = slot(node('div', 'board-save-row'), 'foot'); saving.append(revert, save);
    parts.push(saving);
    return parts;
  }
  function save$() {
    if (!draft?.title.trim()) return;
    const input = { title: draft.title, notes: draft.notes, labels: draft.labels, agent: draft.auto ? null : draft.agent, auto: draft.auto, routingMode: draft.auto ? draft.routingMode || null : null, folderId: draft.folderId, dependsOn: draft.dependsOn, checks: draft.checks.filter(item => item.text.trim()), group: draft.group.trim() || null, role: draft.role, artifact: draft.artifact, check: draft.check.trim() || null, files: fileList(draft.files), tier: draft.tier, closed: draft.closed === true, split: draft.split === true };
    // Attachments go only when they changed, so a saved file that's gone doesn't stop other edits to the card.
    const ids = draft.attachments.map(file => file.id), had = (cardBy(selected)?.attachments || []).map(file => file.id);
    if (selected === 'new' ? ids.length : JSON.stringify(ids) !== JSON.stringify(had)) input.attachments = ids;
    if (selected === 'new') act('/api/board/cards', { ...input, column: draft.column, ...(draft.at ? { at: draft.at } : {}) }, result => { selected = result.card.id; draft = editable(result.card); drawn = null; api.announce(`Added “${result.card.title}” to ${COLUMNS.find(([id]) => id === result.card.column)[1]}.`); });
    else act(`/api/board/cards/${selected}/edit`, { ...input, revision: draft.revision }, result => { draft = editable(result.card); drawn = null; api.announce('Card saved.'); });
  }
  // A card's task opens in the chat beside the Plan.
  const openTask = card => { showChat(); return window.relayTaskThreads?.select(card.taskState.id); };
  async function askFollowUp(card) {
    try { await openTask(card); } catch (error) { failure = error.message; showError(); return; }
    const input = document.getElementById('message-input');
    if (input) { input.focus(); api.announce(`Ask “${card.title}” a follow-up in the message box.`); }
  }
  // Accept or discard drafted cards (#162), recording a server-backed Undo/Redo step when an undoId is returned.
  async function draftAction(action, ids, announcement, onDone, pending = null) {
    return act('/api/board/drafts', { action, ids }, result => {
      onDone?.(result);
      if (result?.undoId) {
        let currentUndoId = result.undoId;
        const past = action === 'accept' ? 'Accepted' : 'Discarded';
        const label = `${past} ${plural(ids.length, 'draft')}`;
        const entry = {
          label,
          anyView: true,
          async undo() {
            const undoRes = await act('/api/board/drafts', { action: 'undo', undoId: currentUndoId }, () => { draftNotice = null; }, 'draft-undo');
            return Boolean(undoRes);
          },
          async redo() {
            const redoRes = await act('/api/board/drafts', { action, ids }, nextRes => {
              if (nextRes?.undoId) currentUndoId = nextRes.undoId;
              if (action === 'discard' && ids.includes(selected)) { selected = null; draft = null; }
              draftNotice = { text: `${label}.`, entry };
            });
            return Boolean(redoRes);
          },
        };
        undos.push(entry);
        if (undos.length > 100) undos.shift();
        redos = [];
        draftNotice = { text: `${label}.`, entry };
        refreshTools();
      }
      api.announce(announcement);
    }, pending);
  }
  // Exact agent, model and effort that Suggest next (#162) will use when confirmed.
  function suggestPick(card, mode = smartMode(), about = null) {
    const state = api.getState();
    const routed = api.routeFor?.(about || card?.notes || card?.title || 'Suggest follow-up cards', 0, mode, { plan: true });
    if (routed?.error) return { error: routed.error };
    const provider = routed ? routed.provider : (state.provider || 'codex');
    const model = routed ? (routed.model || null) : (state.model || null);
    const effort = routed ? (routed.effort || null) : (state.effort || null);
    const modelLabel = routed?.modelName || (model ? (window.relayModelPicker?.modelName?.(provider, model) || model) : 'default model');
    const effortText = effort ? `${effort[0].toUpperCase()}${effort.slice(1)} effort` : '';
    const who = [AGENT[provider] || provider, modelLabel, effortText].filter(Boolean).join(' · ');
    const billed = bills(provider);
    const account = provider ? state.accounts?.[provider] : null;
    const usageNote = billed ? `${billsSentence(provider)} Suggesting may cost money.` : account?.billingSource === 'subscription' ? `Uses your ${AGENT[provider] || provider} subscription.` : '';
    return { provider, model, effort, who, usageNote, billed, mode };
  }
  function addNext(card) {
    const nextAt = card.at ? { x: Math.min(100000, card.at.x + STEP_X), y: card.at.y } : null;
    openNew('backlog', nextAt, { dependsOn: [card.id], group: card.group || '', folderId: card.folderId || null });
  }
  function addNextButton(card) {
    const limit = board?.limits?.cards || 300, full = cards().length >= limit;
    const value = button('Add next', () => addNext(card));
    value.disabled = busy || full;
    value.title = full ? `This Plan already has ${limit} cards. Remove some finished cards first.` : 'Write a new card that waits for this one, without an agent.';
    return value;
  }
  function suggestNextButton(card) {
    const limit = board?.limits?.cards || 300, full = cards().length >= limit, running = board?.suggest?.status === 'running';
    const why = shut(card) ? 'Closed to agents. Open it to agents before suggesting next cards.' : full ? `This Plan already has ${limit} cards. Remove some finished cards first.` : running ? 'Wait for the current suggestion to finish, or stop it first.' : dirty() ? 'Save your changes first.' : '';
    const value = button('Suggest next', () => { suggestConfirm = suggestConfirm === card.id ? null : card.id; drawn = null; renderDrawer(); });
    value.disabled = busy || Boolean(why);
    value.setAttribute('aria-expanded', String(suggestConfirm === card.id));
    value.title = why || 'Have an agent suggest 1 to 3 follow-up cards as drafts, reading only.';
    return value;
  }
  function suggestPanel(card) {
    if (suggestConfirm !== card.id) return [];
    const box = node('div', 'board-suggest-confirm'), pick = suggestPick(card), limit = board?.limits?.cards || 300;
    const lead = node('p', 'board-suggest-lead', pick.error ? pick.error : `Suggest follow-up cards with ${pick.who}.`);
    const note = node('p', 'board-suggest-note', pick.error ? 'Choose an agent or connect one in the message box before suggesting.' : `One read-only run. Counts toward your usage.${pick.usageNote ? ` ${pick.usageNote}` : ''} Suggested cards arrive as drafts for you to accept or discard.`);
    const row = node('div', 'board-suggest-actions');
    const cancel = button('Cancel', () => { suggestConfirm = null; drawn = null; renderDrawer(); }, 'secondary-button');
    const go = button('Suggest cards', () => {
      if (pick.error) { failure = pick.error; showError(); return; }
      if (pick.billed && window.relayBillingConfirmed !== true && !window.confirm(`Run Suggest next with charges?\n\n${billsSentence(pick.provider)} This read-only run may cost money.\n\nTo stop this question for this session, turn on Allow API and unconfirmed billing in Settings.`)) return;
      suggestConfirm = null;
      act(`/api/board/cards/${card.id}/suggest`, { provider: pick.provider, model: pick.model, effort: pick.effort, billingConfirmed: pick.billed ? true : window.relayBillingConfirmed === true }, result => {
        if (result?.suggest && board) board.suggest = result.suggest;
        api.announce(`Suggesting next cards after “${card.title}”.`);
      });
    }, 'primary-button');
    go.disabled = busy || Boolean(pick.error) || shut(card) || board?.suggest?.status === 'running' || cards().length >= limit;
    row.append(cancel, go);
    box.append(lead, note, row);
    return [box];
  }
  // ---- Update the Plan from what a card found
  // A finished card, research above all, can find what the Plan didn't know. Under its result, one read-only run reads
  // the whole answer and the open Plan, and drafts the changes the findings call for: new cards, changes to cards that
  // haven't started, and cards to remove or merge. They arrive on the Plan as one draft named after this card; nothing
  // changes until you accept. While it runs, and once it's done, the same place says how it went.
  const updateKey = card => `update:${card.id}`;
  const updateHasNewResult = (card, update) => Boolean(update?.basis && (
    (card.result?.reportRun || null) !== (update.basis.report || null) ||
    (card.result?.followUps || 0) > (update.basis.followUps || 0)
  ));
  function updateBox(card, { questions = false } = {}) {
    if (card.draft || !['review', 'done'].includes(card.column)) return null;
    const job = board?.suggest, mine = job?.kind === 'update' && job.cardId === card.id ? job : null;
    const box = node('section', 'board-update'); box.setAttribute('aria-label', 'Update the Plan from what it found');
    const head = node('div', 'board-update-head'), text = node('div', 'board-update-text'), actions$ = node('div', 'board-update-actions');
    const lead = node('p', 'board-update-lead'); lead.append(glyph(ICONS.smart));
    const dismiss = () => { const value = button('Dismiss', () => act('/api/board/suggest/dismiss', {}, () => api.announce('Dismissed.')), 'secondary-button'); value.disabled = busy; return value; };
    head.append(text, actions$); box.append(head);
    // Its report said the Plan should change, under its “Plan changes” heading, so the update started by itself
    // (src/board.mjs noticeChanges). The cards after it wait until the update is settled or you continue anyway.
    const auto = card.autoUpdate && !card.autoUpdate.released ? card.autoUpdate : null, holding = card.taskState?.planUpdate || '';
    const waits = () => holding ? node('p', 'board-update-hold', 'The cards after it wait until you accept or discard these changes, or continue anyway.') : null;
    if (auto && !auto.jobId && !auto.error && mine?.status !== 'running') {
      box.classList.add('running');
      lead.append(node('span', '', 'It found the Plan should change'));
      text.append(lead, node('p', 'board-update-note', auto.asking ? 'Codeshi drafts the changes after you answer its questions, here or in its task, so your answers stay with this card.' : job?.status === 'running' ? 'Codeshi drafts the changes as soon as the Plan’s current update finishes.' : 'Codeshi drafts the changes once the questions waiting on the Plan are answered or dismissed.'));
      text.append(...[auto.asking ? (holding ? node('p', 'board-update-hold', 'The cards after it wait until you answer, or continue anyway.') : null) : waits()].filter(Boolean));
      return box;
    }
    if (mine?.status === 'running') {
      box.classList.add('running');
      lead.append(node('span', '', auto ? 'It found the Plan should change. Drafting the changes…' : 'Updating the Plan from what it found…'));
      text.append(lead, node('p', 'board-update-note', [[AGENT[mine.provider] || mine.provider, mine.model].filter(Boolean).join(' · '), mine.phase && mine.phase !== 'starting' ? mine.phase : 'reading the findings and the Plan', mine.toolCount ? plural(mine.toolCount, 'tool call') : ''].filter(Boolean).join(' · ')), ...[holding && node('p', 'board-update-hold', 'The cards after it wait until you accept or discard what it drafts, or continue anyway.')].filter(Boolean));
      const stop = button('Stop', () => act('/api/board/suggest/stop', {}, () => api.announce('Stopping the Plan update.')), 'secondary-button'); stop.disabled = busy;
      actions$.append(stop);
      return box;
    }
    if (mine && ['failed', 'interrupted'].includes(mine.status)) {
      box.classList.add('trouble');
      lead.append(node('span', '', mine.status === 'interrupted' ? 'Stopped updating the Plan.' : 'Couldn’t update the Plan.'));
      text.append(lead, node('p', 'board-update-note', mine.summary || 'Try again when ready.'));
      if (holding) text.append(node('p', 'board-update-hold', 'The cards after it wait until you continue anyway, or dismiss this to update the Plan again.'));
      actions$.append(dismiss());
      return box;
    }
    // Updated before: what it drafted, what you did with it, and whether the card has said more since. It isn't offered
    // again as if it never ran. Offer another update only when there's more to read.
    const last = card.updates?.at(-1) || null;
    let waiting = 0, newer = false;
    if (last) {
      waiting = cards().filter(item => item.draft?.batch?.id === last.id).length;
      const drafted = (last.added || 0) + (last.changed || 0) + (last.removed || 0);
      newer = updateHasNewResult(card, last);
      box.classList.add('done');
      // It asked before drafting, and the questions wait on the Plan: nothing was drafted yet.
      const asking = mine?.id === last.id && mine.status === 'complete' && !drafted && mine.questions?.length ? mine.questions.length : 0;
      if (asking) {
        lead.append(node('span', '', `It asked ${plural(asking, 'question')} before drafting`));
        const who = last.provider ? [AGENT[last.provider] || last.provider, modelLabel(last.provider, last.model)].filter(Boolean).join(' · ') : '';
        text.append(lead, node('p', 'board-update-meta', [who, when(last.at)].filter(Boolean).join(' · ')), node('p', 'board-update-note', 'Answer them on the Plan, and it drafts the update with your answers.'));
        if (holding) text.append(node('p', 'board-update-hold', 'The cards after it wait until you answer, or continue anyway.'));
        actions$.append(button('Answer on the Plan', () => closeDrawer(), 'primary-button'));
        return box;
      }
      const title = waiting ? `Drafted ${plural(waiting, 'change')} to the Plan`
        : !drafted ? 'The Plan needed no changes'
        : last.accepted && last.discarded ? `Plan updated: ${last.accepted} accepted, ${last.discarded} discarded`
        : last.accepted ? `Plan updated: ${plural(last.accepted, 'change')} accepted`
        : last.discarded ? 'Plan update discarded'
        : 'Plan update closed';
      lead.append(node('span', '', title));
      const counts = [last.added && `${last.added} new`, last.changed && `${last.changed} changed`, last.removed && `${last.removed} to remove`].filter(Boolean).join(', ');
      const who = last.provider ? [AGENT[last.provider] || last.provider, modelLabel(last.provider, last.model)].filter(Boolean).join(' · ') : '';
      text.append(lead, node('p', 'board-update-meta', [counts ? `Drafted ${counts}` : '', who, when(last.settledAt || last.at), card.updates.length > 1 ? `update ${card.updates.length} from this card` : ''].filter(Boolean).join(' · ')));
      if (last.summary) text.append(node('p', 'board-update-note', last.summary));
      if (waiting) text.append(holding ? waits() : node('p', 'board-update-note', 'They wait on the Plan for you to accept or discard.'));
      else if (newer) text.append(node('p', 'board-update-ask', 'It has said more since this update. Update again to bring that into the Plan.'));
      if (waiting) { actions$.append(button('Show on the Plan', () => closeDrawer(), 'primary-button')); return box; }
      if (!newer && !auto?.error) return box;
    }
    if (!last && mine?.status === 'complete') {
      const waiting = (mine.cards || []).filter(id => cardBy(id)?.draft?.batch?.id === mine.id).length;
      if (waiting) {
        box.classList.add('done');
        lead.append(node('span', '', `Drafted ${plural(waiting, 'change')} to the Plan`));
        text.append(lead, node('p', 'board-update-note', `${mine.summary ? `${mine.summary} ` : ''}They wait on the Plan for you to accept or discard.`), ...[holding && waits()].filter(Boolean));
        actions$.append(button('Show on the Plan', () => closeDrawer(), 'primary-button'));
        return box;
      }
      if (!(mine.cards || []).length) {
        lead.append(node('span', '', 'The Plan needs no changes'));
        text.append(lead, node('p', 'board-update-note', mine.summary || 'What it found fits the Plan as it is.'));
        if (mine.questions?.length) { const list = node('ol', 'board-update-questions'); list.setAttribute('aria-label', 'Left for you to decide'); list.append(...mine.questions.map(item => { const row = node('li'); row.append(...inline(questionOf(item).question)); return row; })); text.append(list); }
        actions$.append(dismiss());
        return box;
      }
    }
    // Not run yet, or its drafts were accepted or discarded: offer it.
    const limit = board?.limits?.cards || 300, other = job?.status === 'running';
    const why = shut(card) ? 'Closed to agents. Open it to agents before updating the Plan from it.' : other ? 'Wait for the agent working on the Plan to finish, or stop it first.' : cards().length >= limit ? `This Plan already has ${limit} cards. Remove some finished cards first.` : dirty() ? 'Save your changes first.' : '';
    const open = suggestConfirm === updateKey(card);
    if (auto?.error) {
      box.classList.add('trouble');
      lead.append(node('span', '', 'It found the Plan should change, but Codeshi couldn’t update it'));
      text.append(lead, node('p', 'board-update-note', auto.error), ...[holding && node('p', 'board-update-hold', 'The cards after it wait until you update the Plan from here, or continue anyway.')].filter(Boolean));
    } else if (!last) {
      lead.append(node('span', '', 'Does what it found change the Plan?'));
      text.append(lead, node('p', 'board-update-note', 'No changes were flagged in its report, so nothing started by itself. To update the Plan anyway, an agent reads this result and the Plan, then drafts the changes it calls for: new cards, changes to cards that haven’t started, and cards to remove. If it needs you to decide something first, it asks before drafting. Nothing changes until you accept.'));
    }
    const findings = card.artifact === 'findings' || ['reviewer', 'qa'].includes(card.role) || card.result?.files === 0;
    const start = button(last ? 'Update again' : 'Update the Plan', () => { suggestConfirm = open ? null : updateKey(card); drawn = null; renderDrawer(); }, (auto?.error || (last ? newer : findings)) && !open ? 'primary-button' : 'secondary-button');
    start.disabled = busy || Boolean(why); start.title = why || 'One read-only run that drafts changes to the Plan from this result.';
    start.setAttribute('aria-expanded', String(open));
    // Open, the confirm box below has the button; Cancel there closes it.
    if (!open) { actions$.append(start); return box; }
    const pick = suggestPick(card, smartMode(), card.result?.summary || card.title);
    const confirm = node('div', 'board-update-confirm');
    confirm.append(node('p', 'board-suggest-lead', pick.error ? pick.error : `Update the Plan with ${pick.who}.`));
    confirm.append(node('p', 'board-suggest-note', pick.error ? 'Choose an agent or connect one in the message box first.' : `One read-only run. Counts toward your usage.${pick.usageNote ? ` ${pick.usageNote}` : ''}`));
    // Its questions are answered in its own task; the update reads the answer that follows.
    if (questions) confirm.append(node('p', 'board-update-ask', 'It asked you something above. Answer first so the update uses your answers, or update now and anything it needs from you is asked before it drafts.'));
    const row = node('div', 'board-suggest-actions');
    const cancel = button('Cancel', () => { suggestConfirm = null; drawn = null; renderDrawer(); }, 'secondary-button');
    const go = button('Update the Plan', () => {
      if (pick.error) { failure = pick.error; showError(); return; }
      if (pick.billed && window.relayBillingConfirmed !== true && !window.confirm(`Update the Plan with charges?\n\n${billsSentence(pick.provider)} This read-only run may cost money.\n\nTo stop this question for this session, turn on Allow API and unconfirmed billing in Settings.`)) return;
      suggestConfirm = null;
      act(`/api/board/cards/${card.id}/update-plan`, { provider: pick.provider, model: pick.model, effort: pick.effort, billingConfirmed: pick.billed ? true : window.relayBillingConfirmed === true }, result => {
        if (result?.suggest && board) board.suggest = result.suggest;
        api.announce(`Updating the Plan from what “${card.title}” found.`);
      });
    }, 'primary-button');
    go.disabled = busy || Boolean(pick.error) || Boolean(why);
    row.append(cancel, go); confirm.append(row); box.append(confirm);
    return box;
  }
  // What can be done with a card where it is now: the one or two things that move it on as full buttons, then the rest as
  // a short list of rows with icons, like a menu, and Remove on its own at the end. Each row keeps its label as its text.
  const ACTION_ICONS = {
    'Move to Backlog': 'M4 8h16v11H4z|M6 5h12l2 3H4z|M10 12h4',
    'Suggest next': ICONS.smart,
    'Add next': 'M12 5v14|M5 12h14',
    'Attach to message': 'M20 11.5l-8 8a5 5 0 0 1-7-7l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7l-8.5 8.5a1.7 1.7 0 0 1-2.4-2.4l7.8-7.8',
    'Open its task': 'M14 4h6v6|M20 4l-9 9|M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5',
    Remove: 'M4 7h16|M9 7V4h6v3|M6 7l1 13h10l1-13'
  };
  function actionRow(value) {
    const label = value.textContent;
    value.classList.remove('secondary-button', 'text-link'); value.classList.add('board-action-row');
    const text = node('span', 'board-action-label', label);
    value.replaceChildren(...(ACTION_ICONS[label] ? [glyph(ACTION_ICONS[label])] : []), text);
    return value;
  }
  function actions(card) {
    const box = node('div', 'board-actions'), row = node('div', 'board-actions-main'), quiet = node('div', 'board-actions-more'), next = node('div', 'board-actions-next'), state = stateOf(card);
    const link = actionRow;
    const move = (text, column, cls, busyText = 'Moving…') => busyButton(button(text, () => act(`/api/board/cards/${card.id}/move`, { column }, undefined, `move:${card.id}:${column}`), cls), `move:${card.id}:${column}`, busyText);
    const remove = busyButton(actionRow(button('Remove', () => { if (window.confirm(`Remove “${card.title}” from the board?`)) act(`/api/board/cards/${card.id}/remove`, {}, () => { selected = null; draft = null; api.announce('Card removed.'); }, `remove:${card.id}`); }, 'board-remove')), `remove:${card.id}`, 'Removing…');
    quiet.setAttribute('role', 'group'); quiet.setAttribute('aria-label', 'More for this card');
    box.append(row, quiet, next);
    // A draft (#162) is accepted or discarded; nothing else runs it.
    if (card.draft) {
      row.append(
        busyButton(button('Accept', () => draftAction('accept', [card.id], `“${card.title}” accepted.`, undefined, `draft-accept:${card.id}`), 'primary-button'), `draft-accept:${card.id}`, 'Accepting…'),
        busyButton(button('Discard', () => draftAction('discard', [card.id], 'Draft discarded.', () => { selected = null; draft = null; }, `draft-discard:${card.id}`), 'secondary-button'), `draft-discard:${card.id}`, 'Discarding…')
      );
      next.append(suggestNextButton(card), addNextButton(card));
      return box;
    }
    if (card.column === 'backlog') { row.append(move('Move to Ready', 'ready', needsSubtasks(card) ? 'secondary-button' : 'primary-button')); }
    if (card.column === 'ready') {
      const pick = card.auto && !card.agent && !shut(card) ? autoPick(card) : null;
      // Why it can't run now, asked again on the click: an edit since it was drawn can change the answer.
      const whyNot = () => shut(card) ? 'Closed to agents. Open it to agents to run it.' : !runnable(card) ? notRunnable(card) : pick?.error ? pick.error : dirty() ? 'Save your changes first.' : '';
      const run = busyButton(button('Run', () => { const why = whyNot(); if (why) { refuse(`“${card.title}” can’t run yet. ${why}`); return; } const chosen = assignments([card]); if (chosen.error) { refuse(chosen.error); return; } const billing = billingFor([card], chosen.assignments); if (!billing) return; act('/api/board/run', { ids: [card.id], assignments: chosen.assignments, ...billing }, () => { api.announce(`“${card.title}” is running as a task.`); followRun([card.id]); }, `run:${card.id}`); }, 'primary-button'), `run:${card.id}`, 'Starting…');
      blockedLook(run, whyNot(), pick ? `Run this card as its own task. ${pick.text}.` : 'Run this card as its own task.');
      row.append(run, ...(card.agent || inFlow() ? [scheduleButton(card)] : []));
      const toBacklog = link(move('Move to Backlog', 'backlog')); toBacklog.dataset.foot = '1'; quiet.append(toBacklog);
    }
    if (card.column === 'doing') {
      const stopping = card.taskState?.status === 'running';
      // In Draft a working card is locked (#191): it is followed, answered and stopped in Run.
      if (mode === 'draft') row.append(button('Follow it in Run', () => setMode('run', { card: card.id }), 'primary-button'));
      else row.append(button('Open its task', () => openTask(card), 'primary-button'), busyButton(button(stopping ? 'Stop' : 'Cancel', () => act(`/api/board/cards/${card.id}/stop`, {}, undefined, `stop:${card.id}`)), `stop:${card.id}`, stopping ? 'Stopping…' : 'Cancelling…'));
    }
    if (card.column === 'review') {
      const accept = busyButton(button('Accept', () => act(`/api/board/cards/${card.id}/accept`, {}, () => api.announce(`“${card.title}” is done.`), `accept:${card.id}`), 'primary-button'), `accept:${card.id}`, 'Accepting…');
      const merge = card.taskState?.hasWorktree && card.taskState.copyFiles !== 0;
      if (merge) { row.append(busyButton(button('Review and merge', () => { if (window.relayTaskThreads?.review && card.taskState?.id) return window.relayTaskThreads.review(card.taskState.id); return openTask(card); }, 'primary-button'))); accept.className = 'secondary-button'; accept.disabled = true; accept.title = state?.detail || ''; }
      row.append(accept);
      // Its tests hold the cards after it (#162): check it again, or let them build on it anyway.
      // A contract or schema it was built on that changed since asks for the same check, even when its tests had passed.
      const tests = card.taskState?.tests;
      if ((card.taskState?.status === 'complete' && tests && tests !== 'running' && tests !== 'passed') || canRecheck(card)) row.append(checkAgain(card));
      if (card.taskState?.holds && tests !== 'running' && card.taskState.review?.status !== 'repairing') row.append(continueAnyway(card));
      if (!merge) row.append(busyButton(button('Send back…', () => sendBack(card)), `send-back:${card.id}`, 'Sending back…'));
      // Asking more opens the card's own conversation with the message box ready; it comes back here when it finishes.
      if (card.taskState?.status === 'complete') quiet.append(link(button('Ask a follow-up', () => askFollowUp(card))));
      else if (card.taskState) quiet.append(link(button('Show the conversation', () => openTask(card))));
    }
    if (card.column === 'done' && card.taskState) quiet.append(link(button('Show the conversation', () => openTask(card))));
    if (card.column === 'done') {
      // An accepted card built on a contract or schema that changed (#89) is checked again where it is, without reopening it.
      if (canRecheck(card) || canTest(card)) row.append(checkAgain(card));
      if (card.taskState?.holds && card.taskState.tests !== 'running') row.append(continueAnyway(card));
      row.append(move('Reopen', 'ready', undefined, 'Reopening…'), ...(card.agent || inFlow() ? [scheduleButton(card)] : []));
    }
    next.append(suggestNextButton(card), addNextButton(card));
    quiet.append(link(attachButton(card)));
    if (['backlog', 'ready', 'done'].includes(card.column)) quiet.append(remove);
    // The action that moves the card on is the last one, at the far right of the bar.
    row.append(...[...row.children].sort((a, b) => a.classList.contains('primary-button') - b.classList.contains('primary-button')));
    if (!row.children.length) row.remove();
    if (!quiet.children.length) quiet.remove();
    return box;
  }
  const checkAgain = card => busyButton(button('Check again', () => act(`/api/board/cards/${card.id}/recheck`, {}, () => api.announce('Checking the card again.'), `recheck:${card.id}`)), `recheck:${card.id}`, 'Checking…');
  const continueAnyway = card => busyButton(button('Continue anyway', () => act(`/api/board/cards/${card.id}/continue`, {}, () => api.announce('The cards after it can start.'), `continue:${card.id}`)), `continue:${card.id}`, 'Continuing…');
  function sendBack(card) {
    const reason = window.prompt('What should change? It goes back to Ready with this note. (Optional)', '');
    if (reason === null) return;
    act(`/api/board/cards/${card.id}/send-back`, { reason }, () => api.announce(`“${card.title}” is back in Ready.`), `send-back:${card.id}`);
  }
  // Where a card stands: why it's waiting or back, and what its last run did.
  function status(card) {
    const parts = [], state = stateOf(card);
    if (card.draft) {
      const by = card.draft.by?.kind === 'agent' ? [AGENT[card.draft.by.provider] || card.draft.by.provider, card.draft.by.model].filter(Boolean).join(' · ') : 'You';
      const origin = card.draft.batch?.kind === 'suggest' && card.draft.batch.cardTitle ? ` as a follow-up to “${card.draft.batch.cardTitle}”` : card.draft.batch?.kind === 'update' && card.draft.batch.cardTitle ? ` from what “${card.draft.batch.cardTitle}” found` : card.source?.goal ? ' from your message' : '';
      const kind = draftKind(card), target = card.draft.into ? cardBy(card.draft.into) : null;
      if (kind === 'change') {
        // A change to a card already on the Plan: what changed, and the short fields as they were.
        const what = (card.draft.changed || []).map(key => CHANGED[key]).filter(Boolean), was = card.draft.was?.fields || {};
        parts.push(node('p', 'board-status', `${by} changed this card${card.draft.batch?.kind === 'update' && card.draft.batch.cardTitle ? ` from what “${card.draft.batch.cardTitle}” found` : ''}${what.length ? `: ${listed(what)}` : ''}. Accept to keep the change, or discard to put it back as it was.`));
        const before = ['title', 'group', 'role', 'tier'].filter(key => key in was);
        if (before.length) { const list = node('ul', 'board-draft-was'); list.setAttribute('aria-label', 'Before the change'); list.append(...before.map(key => node('li', '', `Was ${CHANGED[key]}: ${was[key] == null || was[key] === '' ? 'none' : key === 'role' ? ROLE[was[key]] || was[key] : String(was[key])}`))); parts.push(list); }
      } else if (kind === 'remove') parts.push(node('p', 'board-status', target ? `${by} would merge this card into “${target.title}”. Accept to remove it, and the cards that wait for it wait for “${target.title}” instead. Discard to keep it.` : `${by} would remove this card${card.draft.batch?.kind === 'update' && card.draft.batch.cardTitle ? `, from what “${card.draft.batch.cardTitle}” found` : ''}. Accept to remove it, or discard to keep it.`));
      else parts.push(node('p', 'board-status', `${by} drafted this card${origin}. Edit it, then accept or discard it. Nothing runs until you accept it.`));
      if (card.draft.notes?.length) { const list = node('ul', 'board-draft-notes'); list.setAttribute('aria-label', 'What the plan checks found'); list.append(...card.draft.notes.map(text => node('li', '', text))); parts.push(list); }
    }
    const suggest = board?.suggest;
    if (suggest?.cardId === card.id && suggest.kind !== 'update' && ['running', 'failed', 'interrupted'].includes(suggest.status)) {
      const box = node('div', `board-suggest-status${suggest.status === 'running' ? ' running' : ' trouble'}`), detail = [AGENT[suggest.provider] || suggest.provider, suggest.model, suggest.phase && suggest.phase !== 'starting' ? suggest.phase : 'reading the project', suggest.toolCount ? plural(suggest.toolCount, 'tool call') : ''].filter(Boolean).join(' · ');
      if (suggest.status === 'running') {
        box.append(node('p', 'board-suggest-lead', suggest.answered ? 'Suggesting next cards with your answers…' : 'Suggesting next cards…'), node('p', 'board-suggest-note', detail));
        const stop = button('Stop', () => act('/api/board/suggest/stop', {}, () => api.announce('Stopping suggestions.')), 'secondary-button');
        stop.disabled = busy; box.append(stop);
      } else {
        box.append(node('p', 'board-suggest-lead', suggest.status === 'interrupted' ? 'Stopped suggesting next cards.' : 'Couldn’t suggest next cards.'), node('p', 'board-suggest-note', suggest.summary || 'Try again when ready.'));
        const dismiss = button('Dismiss', () => act('/api/board/suggest/dismiss', {}, () => api.announce('Dismissed.')), 'secondary-button');
        dismiss.disabled = busy; box.append(dismiss);
      }
      parts.push(box);
    } else if (suggestAsks(suggest)?.cardId === card.id) {
      // It asked before suggesting, and the questions wait on the Plan: nothing was drafted yet.
      const box = node('div', 'board-suggest-status asking'), who = [AGENT[suggest.provider] || suggest.provider, modelLabel(suggest.provider, suggest.model)].filter(Boolean).join(' · ');
      box.append(node('p', 'board-suggest-lead', `It asked ${plural(suggest.questions.length, 'question')} before suggesting next cards`), node('p', 'board-suggest-note', `${who ? `${who}. ` : ''}Answer them on the Plan, and it suggests the cards with your answers.`));
      const row = node('div', 'board-suggest-actions'); row.append(button('Answer on the Plan', () => closeDrawer(), 'primary-button')); box.append(row);
      parts.push(box);
    }
    // While it runs: who's on it now, what it's doing and what it has used, kept up to date in place (#162 stage 5).
    // One box says all of it, so a running card doesn't also get a separate "Working" line above it.
    const watching = liveOf(card);
    if (card.column === 'doing' && state && !(watching && (watching.running || watching.needs))) parts.push(node('p', 'board-status', state.detail ? `${state.text}: ${state.detail}` : state.text));
    else if (state?.detail && watching) parts.push(node('p', 'board-status', state.detail));
    if (watching) { const lines = liveLines(card, watching, { withWho: true }); lines.classList.add('board-watch'); lines.setAttribute('aria-label', 'This card’s run'); parts.push(lines); }
    if (card.column === 'ready' && card.reason) parts.push(node('p', 'board-status trouble', card.reason));
    const stale = recheckOf(card);
    if (stale && !(watching && state?.detail === stale.detail)) { const note = node('p', 'board-status attention board-recheck', stale.detail); note.setAttribute('role', 'note'); parts.push(note); }
    const findings = reviewBox(card); if (findings) parts.push(findings);
    if (card.result && ['review', 'done'].includes(card.column)) parts.push(resultBox(card));
    if (card.column === 'done' && card.acceptedAt) parts.push(node('p', 'board-status done', `Accepted by you, ${when(card.acceptedAt)}.`));
    return parts;
  }
  // A review card's verdict (#89): what it found, on which card, and how the one repair round went.
  const REPAIR = { pending: 'Waiting to repair', running: 'Repairing', done: 'Repaired', failed: 'Repair didn’t finish', skipped: 'Not repaired' };
  function reviewFindingRow(item) {
    const row = node('li');
    row.append(node('span', 'board-review-problem', item.problem));
    const meta = [item.cardTitle ? `On “${item.cardTitle}”` : item.card ? `Names “${item.card}”, which it didn’t check` : 'No card named', item.file, item.fix ? `Fix: ${item.fix}` : ''].filter(Boolean).join(' · ');
    if (meta) row.append(node('span', 'board-review-meta', meta));
    return row;
  }
  function reviewBox(card) {
    const review = card.taskState?.review, independent = card.taskState?.notIndependent ? node('p', 'board-result-facts', 'Not independent: it ran on an agent that built what it checks, as no other agent could take it.') : null;
    if (!review) return independent;
    const box = node('section', 'board-review'); box.setAttribute('aria-label', 'Review');
    const [badgeText, badgeTone] = review.status === 'passed' ? [review.round ? 'Passed after repair' : 'Passed', 'done']
      : review.status === 'repairing' ? ['Repairing', 'running']
      : review.status === 'reviewing' ? ['Reviewing again', 'running']
      : review.verdict === 'changes' ? [review.accepted ? 'Changes needed · continued' : 'Changes needed', 'trouble']
      : [review.accepted ? 'No verdict · continued' : 'No verdict', 'trouble'];
    box.dataset.status = review.status || '';
    const head = node('div', 'board-review-head'), badge = node('span', 'board-review-badge', badgeText);
    badge.dataset.tone = badgeTone;
    const lead = review.status === 'passed' ? (review.round ? `Passed after one repair round. ${plural(review.earlier, 'problem')} found the first time.` : 'Passed: nothing must change before the cards after it build on it.')
      : review.status === 'repairing' ? `Found ${plural(review.findings.length, 'problem')}. One repair round, then a second review.`
      : review.status === 'reviewing' ? 'Reviewing the repairs. This is the last review round.'
      : review.verdict ? `${review.round ? 'Still found' : 'Found'} ${plural(review.findings.length, 'problem')}.` : 'It didn’t end with a verdict.';
    head.append(badge, node('p', 'board-review-lead', lead));
    box.append(head);
    const checked = (review.checked?.length ? review.checked : card.checkedCards) || [];
    if (checked.length) {
      const checkedRow = node('div', 'board-review-checked');
      checkedRow.append(node('span', 'board-review-checked-label', 'Cards audited:'));
      for (const item of checked) {
        const exists = cardBy(item.id);
        if (exists) {
          const link = button(`“${item.title}”`, () => select(item.id), 'text-link board-review-card-link');
          link.title = `Open “${item.title}”`;
          checkedRow.append(link);
        } else checkedRow.append(node('span', 'board-review-card-name', `“${item.title}”`));
      }
      box.append(checkedRow);
    }
    if (review.reason && review.status !== 'passed') box.append(node('p', 'board-result-facts', review.waiting || review.reason));
    if (review.findings.length) {
      const list = node('ol', 'board-review-findings'); list.setAttribute('aria-label', 'Findings');
      list.append(...review.findings.map(reviewFindingRow));
      box.append(list);
    }
    if (review.repairs.length) {
      const list = node('ul', 'board-review-repairs'); list.setAttribute('aria-label', 'Repairs');
      list.append(...review.repairs.map(item => node('li', `board-review-repair ${item.status}`, `${REPAIR[item.status] || item.status}: “${item.title}”${item.tests ? ` · ${TESTS[item.tests]?.toLowerCase() || `tests ${item.tests}`}` : ''}${item.reason ? ` · ${item.reason}` : ''}`)));
      box.append(list);
    }
    if (review.round > 0 && review.earlierFindings?.length) {
      const earlierBox = node('details', 'board-review-earlier');
      earlierBox.append(node('summary', '', `Fixed in repair round (${review.earlierFindings.length})`));
      const list = node('ol', 'board-review-findings');
      list.append(...review.earlierFindings.map(reviewFindingRow));
      earlierBox.append(list);
      box.append(earlierBox);
    }
    if (independent) box.append(independent);
    if (card.column === 'review' && !['repairing', 'reviewing'].includes(review.status)) {
      const quick = node('div', 'board-review-actions');
      const byTarget = new Map();
      for (const item of review.findings || []) {
        const target = item.cardId && cardBy(item.cardId);
        if (target && ['review', 'done'].includes(target.column)) {
          if (!byTarget.has(target.id)) byTarget.set(target.id, { target, list: [] });
          byTarget.get(target.id).list.push(item);
        }
      }
      for (const { target, list } of byTarget.values()) {
        const sendTarget = button(`Send back “${target.title}” with findings`, () => {
          const reason = `From “${card.title}”:\n` + list.map(f => `- ${f.problem}${f.file ? ` (${f.file})` : ''}${f.fix ? ` — Fix: ${f.fix}` : ''}`).join('\n');
          act(`/api/board/cards/${target.id}/send-back`, { reason }, () => api.announce(`“${target.title}” is back in Ready with the findings.`));
        }, 'secondary-button');
        sendTarget.disabled = busy;
        quick.append(sendTarget);
      }
      if (quick.children.length) box.append(quick);
    }
    return box;
  }
  function history(card) {
    if (!card.attempts?.length) return [];
    const list = node('ol', 'board-history');
    // Each run names who did it, with the model, and everyone who took over during it (#97).
    list.append(...[...card.attempts].reverse().map(item => node('li', '', `${item.by ? workedBy(item.by).text : item.provider ? workerName(item) : 'Auto'} · ${item.outcome ? OUTCOME[item.outcome] || item.outcome : 'Running'} · ${when(item.endedAt || item.startedAt)}`)));
    const box = node('details', 'board-history-box'); box.append(node('summary', '', `Runs (${card.attempts.length})`), list);
    return [box];
  }

  // ---- Subtasks (#155)
  // A major card's subtasks, in order, as they run: the agent and what it reported for each done, the one working now, and
  // the ones to come, which are yours to edit, remove, add to or pin to an agent. Pause stops the card after the subtask
  // it's on; Run then carries on from the next one. Split again clears them, so the next run splits the card afresh.
  const SUB_STATE = { pending: 'To do', running: 'Working', done: 'Done' };
  const EFFORTS = [['', 'Default effort'], ['low', 'Low'], ['medium', 'Medium'], ['high', 'High']];
  // Who does a subtask: what its card says (Smart, or the card's agent), Smart routing, or an agent and model you choose.
  // A change saves at once: it's a choice about who works, not what the card says.
  function whoPicker(card, sub, index) {
    const wrap = node('span', 'board-subtask-who'), mode = sub.agent ? sub.agent.provider : sub.auto ? 'smart' : '';
    const cardChoice = card.auto ? `Auto · ${modeName(card)}` : card.agent ? AGENT[card.agent.provider] : 'the card’s agent';
    const pick = node('select', 'board-input board-mini-select'); pick.setAttribute('aria-label', `Who does subtask ${index + 1}`);
    pick.append(...[['', `Card: ${cardChoice}`], ['smart', `Auto · ${modeName(card)}`], ...AGENTS].map(([value, text]) => { const option = node('option', '', text); option.value = value; return option; }));
    pick.value = mode; pick.disabled = busy;
    const save = changes => act(`/api/board/cards/${card.id}/subtasks`, { action: 'edit', subtaskId: sub.id, ...changes }, () => api.announce(`Subtask ${index + 1} saved.`));
    pick.addEventListener('change', () => save(pick.value === '' ? { agent: null, auto: false } : pick.value === 'smart' ? { auto: true } : { agent: { provider: pick.value, model: null, effort: null } }));
    wrap.append(pick);
    if (sub.agent) {
      const models = window.relayModelPicker?.models?.(sub.agent.provider) || [], model = node('select', 'board-input board-mini-select');
      model.setAttribute('aria-label', `Model for subtask ${index + 1}`);
      const ids = models.map(row => row.id || row.model || row.value).filter(Boolean);
      if (sub.agent.model && !ids.includes(sub.agent.model)) ids.unshift(sub.agent.model);
      model.append(...[['', 'Default model'], ...ids.map(id => [id, modelLabel(sub.agent.provider, id)])].map(([value, text]) => { const option = node('option', '', text); option.value = value; return option; }));
      model.value = sub.agent.model || ''; model.disabled = busy;
      model.addEventListener('change', () => save({ agent: { ...sub.agent, model: model.value || null } }));
      const effort = node('select', 'board-input board-mini-select'); effort.setAttribute('aria-label', `Effort for subtask ${index + 1}`);
      effort.append(...EFFORTS.map(([value, text]) => { const option = node('option', '', text); option.value = value; return option; }));
      effort.value = sub.agent.effort || ''; effort.disabled = busy;
      effort.addEventListener('change', () => save({ agent: { ...sub.agent, effort: effort.value || null } }));
      wrap.append(model, effort);
    }
    return wrap;
  }
  const subWho = (card, sub) => sub.provider ? [AGENT[sub.provider] || sub.provider, sub.model].filter(Boolean).join(' · ') : sub.agent ? [AGENT[sub.agent.provider], modelLabel(sub.agent.provider, sub.agent.model)].filter(Boolean).join(' · ') : sub.auto || (!sub.agent && card.auto) ? modeName(card) : card.agent ? AGENT[card.agent.provider] : '';
  let splitOne = null;
  function subtasksPanel(card) {
    const list = card.subtasks || [];
    if (!list.length && !card.split && card.column === 'done') return [];
    if (subEdit && subEdit.cardId !== card.id) subEdit = null;
    const box = node('section', 'board-subtasks'), live = card.column === 'doing' && card.taskState?.status === 'running';
    box.setAttribute('aria-label', 'Subtasks');
    const done = list.filter(item => item.status === 'done').length, head = node('div', 'board-subtasks-head');
    head.append(node('h4', 'board-field-label', list.length ? `Subtasks · ${done} of ${list.length} done` : 'Subtasks'));
    const splitting = Boolean(splitOf(card.id));
    const canSplit = !card.draft && !shut(card) && !['doing', 'done'].includes(card.column) && !list.some(item => item.status !== 'pending') && !splitting;
    const tools$ = node('div', 'board-subtasks-tools');
    if (canSplit) { const split = button(list.length ? 'Split again…' : 'Split with an agent…', () => { splitOne = splitOne === card.id ? null : card.id; drawn = null; renderDrawer(); }, 'secondary-button'); split.disabled = busy; split.setAttribute('aria-expanded', String(splitOne === card.id)); tools$.append(split); }
    if (!card.draft && !(card.splitting && live) && !splitting && subEdit?.id !== 'new' && card.column !== 'done') { const add = button('Add', () => { subEdit = { cardId: card.id, id: 'new', title: '', instructions: '', tier: 'standard', agent: '' }; drawn = null; renderDrawer(); $('board-drawer-body').querySelector('.board-subtask-form .board-input')?.focus(); }, 'secondary-button'); add.disabled = busy; add.title = 'Write a subtask yourself'; tools$.append(add); }
    head.append(tools$); box.append(head);
    if (splitOne === card.id && canSplit) box.append(splitPanel([card.id], () => { splitOne = null; drawn = null; renderDrawer(); }));
    if (!list.length) box.append(node('p', `board-subtasks-empty${needsSubtasks(card) && !card.draft ? ' needs' : ''}`, splitting ? 'An agent is splitting it into subtasks now, reading only.' : card.draft ? 'This card runs through its subtasks. Accept it, then split it with an agent or write them yourself.' : card.split ? 'This card runs through its subtasks, so it needs at least one before it can run. Split it with an agent, or add them yourself.' : 'Optional. Split the card into subtasks to run it in smaller steps, each with its own agent if you like.'));
    const rows = node('ol', 'board-subtask-list');
    list.forEach((sub, index) => {
      const row = node('li', 'board-subtask'), top = node('div', 'board-subtask-head');
      // A subtask left running by a task that ended was stopped there; Run starts it again.
      const stateText = sub.status === 'running' && !live ? 'Stopped' : SUB_STATE[sub.status], state = node('span', 'board-subtask-state', stateText);
      state.dataset.tone = sub.status === 'done' ? 'done' : sub.status === 'running' ? (live ? 'running' : 'trouble') : '';
      top.append(node('span', 'board-subtask-number', `${index + 1}`), node('span', 'board-subtask-title', sub.title));
      const editable$ = sub.status === 'pending' && !card.draft && subEdit?.id !== sub.id;
      if (editable$) {
        const edit = button('Edit', () => { subEdit = { cardId: card.id, id: sub.id, title: sub.title, instructions: sub.instructions || '', tier: sub.tier, agent: sub.agent?.provider || '' }; drawn = null; renderDrawer(); $('board-drawer-body').querySelector('.board-subtask-form .board-input')?.focus(); }, 'text-link');
        const remove = button('Remove', () => act(`/api/board/cards/${card.id}/subtasks`, { action: 'remove', subtaskId: sub.id }, () => api.announce('Subtask removed.')), 'text-link board-remove');
        edit.setAttribute('aria-label', `Edit subtask ${index + 1}`); remove.setAttribute('aria-label', `Remove subtask ${index + 1}`); edit.disabled = remove.disabled = busy;
        const links = node('span', 'board-subtask-links'); links.append(edit, remove); top.append(links);
      } else top.append(state);
      row.dataset.status = sub.status;
      row.append(top);
      if (sub.instructions && subEdit?.id !== sub.id) row.append(node('p', 'board-subtask-notes', sub.instructions));
      if (sub.status === 'done' && sub.summary) row.append(node('p', 'board-subtask-summary', sub.summary));
      if (subEdit?.id === sub.id) row.append(subtaskForm(card));
      else {
        // Its size only steers Smart routing, so it shows only where Smart picks who does it.
        const foot = node('div', 'board-subtask-foot'), smart = !sub.agent && (sub.auto || card.auto);
                if (sub.status === 'pending' && !card.draft) foot.append(whoPicker(card, sub, index));
        else { const who = subWho(card, sub); if (who) foot.append(node('span', 'board-subtask-agent', who)); if (sub.by?.kind === 'you') foot.append(node('span', 'board-subtask-agent', 'Added by you')); }
        row.append(foot);
      }
      rows.append(row);
    });
    if (list.length) box.append(rows);
    if (subEdit?.id === 'new') box.append(subtaskForm(card));
    const foot = node('div', 'board-subtask-foot board-subtasks-foot');
    if (card.column === 'doing' && list.some(item => item.status === 'pending')) {
      const pause = button(card.subtasksPaused ? 'Don’t pause' : 'Pause after this subtask', () => act(`/api/board/cards/${card.id}/subtasks`, { action: card.subtasksPaused ? 'resume' : 'pause' }, () => api.announce(card.subtasksPaused ? 'It carries on after this subtask.' : 'It pauses after this subtask.')));
      pause.disabled = busy; foot.append(pause);
    }
    if (!['doing'].includes(card.column) && list.length && !card.draft) { const clear = button('Clear subtasks', () => { if (window.confirm('Clear these subtasks? The card then needs new ones before it can run.')) act(`/api/board/cards/${card.id}/subtasks`, { action: 'clear' }, () => api.announce('Subtasks cleared.')); }, 'text-link board-remove'); clear.disabled = busy; foot.append(clear); }
    if (foot.children.length) box.append(foot);
    return [box];
  }
  function subtaskForm(card) {
    const form = node('div', 'board-subtask-form'), adding = subEdit.id === 'new';
    const title = node('input', 'board-input'); title.value = subEdit.title; title.maxLength = 200; title.placeholder = 'What this subtask does'; title.setAttribute('aria-label', 'Subtask title');
    const notes = node('textarea', 'board-input'); notes.value = subEdit.instructions; notes.rows = 3; notes.maxLength = 4000; notes.placeholder = 'Instructions, and how to know it’s done'; notes.setAttribute('aria-label', 'Subtask instructions');
    title.addEventListener('input', () => { subEdit.title = title.value; save.disabled = busy || !title.value.trim(); });
    notes.addEventListener('input', () => { subEdit.instructions = notes.value; });
    // A subtask follows what the card has: its own agent, or Auto, where routing decides when the subtask runs.
    const cancel = button('Cancel', () => { subEdit = null; drawn = null; renderDrawer(); }, 'text-link');
    const save = button(adding ? 'Add' : 'Save', () => {
      const input = { title: subEdit.title, instructions: subEdit.instructions, tier: subEdit.tier };
      act(`/api/board/cards/${card.id}/subtasks`, adding ? { action: 'add', ...input } : { action: 'edit', subtaskId: subEdit.id, ...input }, () => { subEdit = null; drawn = null; api.announce(adding ? 'Subtask added.' : 'Subtask saved.'); });
    }, 'secondary-button');
    save.disabled = busy || !subEdit.title.trim();
    const buttons = node('div', 'board-subtask-tools'); buttons.append(cancel, save);
    form.append(title, notes, buttons);
    form.addEventListener('keydown', event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); subEdit = null; drawn = null; renderDrawer(); } });
    return form;
  }

  // ---- A card's result
  // Under the card's title, a section headed Result says who finished it and when, what it changed and how it was tested,
  // then the agent's whole answer. The verdict a Reviewer or QA card ends with is for the Plan, which shows it as the
  // review below, so it's left out of the answer. Questions the agent asks at the end show on their own, with a box to
  // answer them: the answer goes to the card's task, which carries on from where it stopped.
  const FILE_CHANGE = { add: 'New', delete: 'Deleted', update: 'Changed' };
  const FILE_STATUS = { clean: 'Merged', merged: 'Merged with folder', same: 'Already here', conflict: 'Conflict' };
  function changedFilesBox(card, currentReply, fileCount, integration) {
    const list = currentReply?.files || [], source = currentReply?.filesSource || null;
    if (list.length) {
      const box = node('details', 'board-result-files-box');
      box.open = true;
      const summary = node('summary');
      const totalFiles = integration?.totalFiles && integration.totalFiles > list.length ? integration.totalFiles : list.length;
      const heading = totalFiles > list.length ? `Changed files (${list.length} of ${totalFiles})` : `Changed files (${list.length})`;
      summary.append(node('span', '', heading));
      const added = list.reduce((sum, item) => sum + (Number(item.added) || 0), 0);
      const removed = list.reduce((sum, item) => sum + (Number(item.removed) || 0), 0);
      if (added || removed) {
        const stats = node('span', 'board-result-files-stats');
        if (added) stats.append(node('span', 'line-count added', `+${added}`));
        if (removed) stats.append(node('span', 'line-count removed', `−${removed}`));
        summary.append(stats);
      }
      const ul = node('ul', 'board-result-files');
      ul.append(...list.map(file => {
        const item = node('li', 'task-merge-file');
        if (file.resolved && file.status !== 'conflict') item.dataset.status = 'combined';
        else if (file.status) item.dataset.status = file.status;
        const head = node(file.diff ? 'summary' : 'div', 'task-merge-head');
        const pathEl = node('span', 'task-merge-path', file.path);
        pathEl.title = file.path;
        head.append(pathEl);
        if (file.change && FILE_CHANGE[file.change]) head.append(node('span', 'task-merge-change', FILE_CHANGE[file.change]));
        if (file.added) head.append(node('span', 'line-count added', `+${file.added}`));
        if (file.removed) head.append(node('span', 'line-count removed', `−${file.removed}`));
        const statusWord = file.resolved && file.status !== 'conflict' ? 'Combined' : source === 'copy' && file.status === 'clean' ? 'Ready' : source === 'branch' && file.status === 'clean' ? 'In branch' : FILE_STATUS[file.status];
        if (statusWord) head.append(node('span', 'task-merge-status', statusWord));
        if (file.diff) { const details = node('details'); details.append(head, node('pre', 'task-merge-diff', file.diff)); item.append(details); }
        else item.append(head);
        return item;
      }));
      box.append(summary, ul);
      if (source === 'recorded') box.append(node('p', 'board-result-files-note', 'Paths recorded from agent edits (no saved diff).'));
      return [box];
    }
    if (!currentReply && card.taskState && fileCount > 0) return [node('p', 'board-result-files-note', 'Loading changed files…')];
    if (currentReply && fileCount > 0) return [node('p', 'board-result-files-note', 'Detailed file list wasn’t saved for this earlier run.')];
    return [];
  }
  function evidenceBox(card, currentReply) {
    if (!['reviewer', 'qa'].includes(card.role) || !currentReply?.inspected) return [];
    const audited = Array.isArray(currentReply.inspected.cards) ? currentReply.inspected.cards : [];
    const commands = Array.isArray(currentReply.inspected.commands) ? currentReply.inspected.commands : [];
    const withEvidence = audited.filter(item => item.files?.length || item.tests || item.testCommand);
    if (!withEvidence.length && !commands.length) return [];
    const box = node('details', 'board-result-files-box board-review-evidence');
    const totalFiles = audited.reduce((sum, item) => sum + (item.files?.length || 0), 0);
    const summaryParts = [totalFiles ? plural(totalFiles, 'audited file') : '', commands.length ? plural(commands.length, 'check command') : ''].filter(Boolean);
    const summary = node('summary');
    summary.append(node('span', '', summaryParts.length ? `Audited diffs & evidence (${summaryParts.join(' · ')})` : 'Audited diffs & evidence'));
    box.append(summary);
    for (const entry of withEvidence) {
      const group = node('div', 'board-evidence-card'), head = node('div', 'board-evidence-card-head');
      const target = cardBy(entry.id);
      if (target) {
        const openBtn = button(`“${entry.title}”`, () => select(entry.id), 'text-link board-review-card-link');
        openBtn.title = `Open “${entry.title}”`;
        head.append(openBtn);
      } else head.append(node('strong', '', `“${entry.title}”`));
      if (entry.tests) {
        const testText = (TESTS[entry.tests] || `Tests ${entry.tests}`) + (entry.testCommand ? ` (${entry.testCommand})` : '');
        head.append(node('span', 'board-evidence-card-meta', testText));
      }
      group.append(head);
      if (entry.files?.length) {
        const ul = node('ul', 'board-result-files');
        ul.append(...entry.files.map(file => {
          const item = node('li', 'task-merge-file');
          const fileHead = node(file.diff ? 'summary' : 'div', 'task-merge-head');
          const pathEl = node('span', 'task-merge-path', file.path); pathEl.title = file.path;
          fileHead.append(pathEl);
          if (file.change && FILE_CHANGE[file.change]) fileHead.append(node('span', 'task-merge-change', FILE_CHANGE[file.change]));
          if (file.added) fileHead.append(node('span', 'line-count added', `+${file.added}`));
          if (file.removed) fileHead.append(node('span', 'line-count removed', `−${file.removed}`));
          if (file.diff) { const details = node('details'); details.append(fileHead, node('pre', 'task-merge-diff', file.diff)); item.append(details); }
          else item.append(fileHead);
          return item;
        }));
        group.append(ul);
      }
      box.append(group);
    }
    if (commands.length) {
      const cmdBox = node('div', 'board-evidence-commands');
      cmdBox.append(node('span', 'board-field-label', `Commands run by this review (${commands.length})`), node('pre', 'plan-drawer-output', commands.join('\n')));
      box.append(cmdBox);
    }
    return [box];
  }
  function resultBox(card) {
    const result = card.result, empty = card.taskState?.hasWorktree && card.taskState.copyFiles === 0, copyCount = card.taskState?.hasWorktree && Number.isInteger(card.taskState.copyFiles) ? card.taskState.copyFiles : null, files = empty ? 0 : (copyCount ?? result.files), tests = result.tests === 'no-change' && files > 0 ? 'unverified' : result.tests;
    const ok = ['complete', 'integrated', 'kept'].includes(result.status);
    const box = node('section', `board-result${ok ? '' : ' trouble'}`); box.setAttribute('aria-label', `Result of “${card.title}”`);
    const head = node('div', 'board-result-head'), mark = node('span', 'board-result-mark'); mark.setAttribute('aria-hidden', 'true');
    mark.append(glyph(ok ? 'M5 12.5l4.5 4.5L19 7.5' : 'M12 7v6|M12 16.5v.5'));
    const provider = card.taskState?.provider || card.attempts?.at(-1)?.provider, model = card.taskState?.model || card.attempts?.at(-1)?.model, by = card.taskState?.by || card.attempts?.at(-1)?.by;
    const who = [by ? workedBy(by).text : provider ? workerName({ provider, model }) : '', result.at ? when(result.at) : ''].filter(Boolean).join(' · ');
    head.append(mark, node('h3', 'board-result-title', result.status === 'complete' ? 'Result' : `Result · ${OUTCOME[result.status] || result.status}`), ...(who ? [node('span', 'board-result-who', who)] : []));
    const atKey = result.at ?? '__none__', reply = replies.get(card.id), currentReply = reply && reply.at === atKey ? reply : null;
    if (!currentReply && (card.taskState || result.summary)) readReply(card);
    const integration = currentReply?.integration || card.taskState?.integration || null;
    const folder = integration?.folder || folderName(card.folderId);
    const fileFact = files != null ? (result.status === 'integrated' ? (files ? `${plural(files, 'file')} merged${folder ? ` into ${folder}` : ''}` : `Nothing merged${folder ? ` into ${folder}` : ''}`) : (files ? plural(files, 'file') + ' changed' : 'No files changed')) : '';
    const testFact = tests ? (testsWord(tests, result) || `Tests ${tests}`) + (result.testsAccepted ? ', continued anyway' : '') : 'No tests recorded';
    const stateFact = result.status === 'discarded' ? 'Changes discarded' : result.status === 'kept' && integration?.branch ? `Branch: ${integration.branch}` : empty ? 'Nothing to merge' : result.inCopy && result.status === 'complete' ? 'In its own copy, not merged yet' : '';
    const testCmd = result.testCommand || card.taskState?.testCommand || '';
    const chipItems = [fileFact && { text: fileFact }, testFact && { text: testFact, title: testCmd ? `Command: ${testCmd}` : '' }, stateFact && { text: stateFact }].filter(Boolean);
    const chips = node('ul', 'board-result-facts'); chips.setAttribute('aria-label', 'What it changed and how it was tested');
    chips.append(...chipItems.map(({ text, title }) => { const li = node('li', '', text); if (title) li.title = title; return li; }));
    box.append(head, chips, ...(tests === 'unverified' && ok ? testOffer([card], { finished: true }) : []));
    const usage = usageWords(card.taskState?.usage);
    if (usage.length) box.append(node('p', 'board-result-usage', `Used: ${usage.join(' · ')}`));
    box.append(...changedFilesBox(card, currentReply, files, integration), ...evidenceBox(card, currentReply));
    // The whole answer, read when the card opens; the short summary stands in until then.
    // The report stays the report: questions you asked in its task afterwards are listed after it, and only the newest reply
    // offers to answer what it asks.
    const text = currentReply?.text ? stripVerdict(currentReply.text) : null, later = currentReply ? currentReply.followUps || [] : [];
    let asked = [];
    // Copy sits right under the newest answer and copies it as the card shows it: no verdict block, and none of the
    // questions listed in their own box below.
    const withCopy = (block, shown) => { if (!shown.trim()) return [block]; const row = node('div', 'board-result-copy-row'); row.append(copyResultButton(shown)); return [block, row]; };
    if (text) { const split = questionsIn(text), shown = later.length ? text : split.answer; if (!later.length) asked = split.questions; box.append(...(later.length ? [answerBlock(shown)] : withCopy(answerBlock(shown), shown))); }
    else if (result.summary) { const shown = stripVerdict(result.summary); box.append(...withCopy(node('p', 'board-result-summary', shown), shown)); if (result.followUps) box.append(node('p', 'board-result-note', `Then ${result.followUps === 1 ? 'one follow-up' : `${result.followUps} follow-ups`}…`)); }
    if (later.length) {
      const list = node('section', 'board-followups'); list.setAttribute('aria-label', 'Follow-ups');
      list.append(node('h4', 'board-followups-title', later.length === 1 ? 'Follow-up' : `Follow-ups (${later.length})`));
      later.forEach((item, index) => {
        const entry = node('div', 'board-followup'), ask = String(item.ask || '').replace(/\s+/g, ' ').trim();
        entry.append(node('p', 'board-followup-ask', `You asked${item.at ? `, ${when(item.at)}` : ''}: ${ask.length > 280 ? `${ask.slice(0, 279).trimEnd()}…` : ask || '(no text)'}`));
        const body = stripVerdict(item.text || ''), split = index === later.length - 1 ? questionsIn(body) : { answer: body, questions: [] };
        if (index === later.length - 1) asked = split.questions;
        entry.append(...(index === later.length - 1 ? withCopy(answerBlock(split.answer), split.answer) : [answerBlock(split.answer)]));
        list.append(entry);
      });
      box.append(list);
    }
    const testOutput = card.taskState?.testOutput && card.column === 'review' ? card.taskState.testOutput : '';
    if (testOutput) {
      box.append(node('p', 'board-result-note', /(?:^|\n).*\bcd:.*(?:No such file or directory|can't cd)/i.test(testOutput) ? 'The test check couldn’t start because its folder was not found.' : 'The test check failed. See details for the command and output.'));
      const details = node('details', 'board-result-test-details');
      details.append(node('summary', '', 'Test failure details'));
      if (result.testCommand || card.taskState?.testCommand) details.append(node('pre', 'plan-drawer-output', result.testCommand || card.taskState.testCommand));
      if (result.testsReason) details.append(node('p', 'board-result-note', result.testsReason));
      const output = node('pre', 'plan-drawer-output', testOutput.trim().split('\n').slice(-20).join('\n')); output.setAttribute('aria-label', 'The end of the test output'); details.append(output); box.append(details);
    } else if (result.testsReason && tests !== 'passed' && !(files === 0 && /^No files were changed\.?$/i.test(result.testsReason.trim()))) box.append(node('p', 'board-result-note', result.testsReason));
    // The update planner settles the report's decisions before drafting. Once those changes are accepted, the
    // original report must not offer the same questions again. A later report or follow-up can ask fresh questions.
    const updated = card.updates?.at(-1);
    if (asked.length && updated?.accepted && !updated.questions && updated.basis && !updateHasNewResult(card, updated)) {
      asked = [];
      box.append(node('p', 'board-result-note', 'These questions were resolved in the accepted Plan update.'));
    }
    if (asked.length) box.append(questionsBox(card, asked, provider));
    const update = updateBox(card, { questions: asked.length > 0 && card.column === 'review' }); if (update) box.append(update);
    return box;
  }
  // The verdict block a review ends with (src/plan-review.mjs), fenced or bare, wherever it is in the answer.
  function stripVerdict(text) {
    const verdict = body => { try { const value = JSON.parse(body); return Boolean(value && typeof value === 'object' && 'verdict' in value); } catch { return false; } };
    return String(text)
      .replace(/```[\w-]*[ \t]*\n(\{[\s\S]*?\})\s*\n?```/g, (whole, body) => verdict(body) ? '' : whole)
      .replace(/(^|\n)[ \t]*(\{"verdict"[^\n]*\})[ \t]*(?=\n|$)/g, (whole, start, body) => verdict(body) ? start : whole)
      .replace(/\n{3,}/g, '\n\n').trimEnd();
  }
  // The questions an answer ends with: the list under a heading such as "Questions for you", or, without one, a last
  // paragraph or list made only of questions. The rest is the answer. Questions asked along the way stay where they are.
  function questionsIn(text) {
    const lines = text.split('\n'), clean = line => line.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '').replace(/^\*\*(.+)\*\*$/, '$1').trim();
    const heading = lines.findLastIndex(line => /^\s*(?:#{1,6}\s*)?(?:\*\*)?\s*(?:open\s+)?questions?(?:\s+for\s+(?:you|the\s+person))?\s*:?\s*(?:\*\*)?\s*:?\s*$/i.test(line));
    if (heading >= 0) {
      const rest = lines.slice(heading + 1), items = [];
      for (const line of rest) { if (/^\s*#{1,6}\s/.test(line) && items.length) break; const value = clean(line); if (value) items.push(value); }
      // "None.", "N/A" or "No open questions" under the heading means there's nothing to ask: the heading goes, no box.
      const nothing = /^[*_\s]*(?:none|n\/?a|nothing|no(?:ne)?(?:\s+(?:open|further|other|more))?\s+questions?(?:\s+(?:for\s+(?:you|now)|at\s+(?:this|the)\s+(?:time|moment)))?|nothing\s+(?:to\s+ask|open|for\s+now))[\s.!—–-]*(?:[*_]+)?\s*$/i;
      if (items.length && items.every(item => nothing.test(item))) return { answer: lines.slice(0, heading).join('\n').trimEnd(), questions: [] };
      if (items.length && items.length <= 8) return { answer: lines.slice(0, heading).join('\n').trimEnd(), questions: items };
    }
    // No heading: the last block, if every line of it asks something.
    const blocks = text.trimEnd().split(/\n\s*\n/), last = blocks.at(-1) || '', items = last.split('\n').map(clean).filter(Boolean);
    if (blocks.length > 1 && items.length && items.length <= 6 && items.every(item => /\?\s*(?:\*\*|_)?\)?$/.test(item))) return { answer: blocks.slice(0, -1).join('\n\n'), questions: items };
    return { answer: text, questions: [] };
  }
  // The questions, and a box to answer them that goes on in the card's task. A card whose task can't carry on, such as
  // one already accepted, shows the questions only.
  function questionsBox(card, questions, provider) {
    const box = node('section', 'board-questions'); box.setAttribute('aria-label', 'Questions for you');
    box.append(node('h4', 'board-questions-title', `${AGENT[provider] || 'The agent'} asks`));
    const list = node('ol', 'board-questions-list'); list.append(...questions.map(item => { const row = node('li'); row.append(...inline(item)); return row; })); box.append(list);
    const task = card.taskState, open = card.column === 'review' && task?.conversationId && ['complete', 'stopped', 'failed'].includes(task.status);
    if (!open) return box;
    const input = node('textarea', 'board-input board-questions-input'); input.rows = 3; input.placeholder = questions.length === 1 ? 'Your answer…' : 'Your answers, in any order…';
    input.setAttribute('aria-label', 'Your answer, sent to this card’s task');
    const send = button('Answer and continue', async () => {
      const text = input.value.trim(); if (!text) { input.focus(); return; }
      send.disabled = true;
      try { await answerCard(card, questions, text); } finally { send.disabled = false; }
    }, 'primary-button board-questions-send');
    const note = node('p', 'board-field-note', 'Goes to this card’s task with the questions, so its agent carries on. The card comes back here when it finishes.');
    input.addEventListener('keydown', event => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); send.click(); } });
    const row = node('div', 'board-questions-actions'); row.append(note, send);
    box.append(input, row);
    return box;
  }
  // Inline Markdown in a question: code, bold, italic and links.
  function inline(text) {
    const md = window.relayPhoneLogic;
    if (!md?.spans) return [text];
    return md.spans(text).map(span => span.type === 'text' ? document.createTextNode(span.text) : span.type === 'code' ? node('code', '', span.text) : span.type === 'bold' ? node('strong', '', span.text) : span.type === 'italic' ? node('em', '', span.text) : (() => { const link = node('a', '', span.text); link.href = span.href; link.target = '_blank'; link.rel = 'noopener noreferrer'; return link; })());
  }
  // The answer goes on in the card's task, in the chat beside the Plan, with the questions quoted so the agent knows what
  // it answers. The card's dialog closes, so the chat shows the task carrying on.
  async function answerCard(card, questions, text) {
    const message = `Answers to your questions:\n\n${questions.map((item, index) => `${index + 1}. ${item}`).join('\n')}\n\n${text}`;
    try {
      showChat();
      await api.setTask(card.taskState.id);
      const sent = await api.sendMessage?.(message);
      if (sent === 'drafted') { closeDrawer(); api.announce('Your answer is in the message box of the card’s task. Send it when ready.'); return; }
      if (!sent) { failure = 'The answer couldn’t be sent now. It’s in the message box of the card’s task.'; showError(); return; }
      closeDrawer(); api.announce(`Answer sent. “${card.title}” carries on in its task.`);
    } catch (error) { failure = error.message; showError(); }
  }

  // ---- A card's answer
  // The card carries the first lines of its agent's last reply. Its drawer reads the whole reply once per result and shows
  // it as the chat would, so the result is read here rather than in the card's task.
  async function readReply(card) {
    const at = card.result?.at ?? '__none__', id = card.id;
    if (replying.get(id) === at) return; replying.set(id, at);
    try {
      const result = await api.api(`/api/board/cards/${id}/answer`);
      replies.set(id, {
        at,
        text: result.text || '',
        followUps: Array.isArray(result.followUps) ? result.followUps : [],
        files: Array.isArray(result.files) ? result.files : [],
        filesSource: result.filesSource || null,
        integration: result.integration || null,
        inspected: result.inspected || null,
      });
    }
    catch { replying.delete(id); return; }
    if (selected === id) { drawn = null; renderDrawer(); }
    if (mode === 'run' && runCard === id && showing) { runDrawn = null; drawRunView(); }
  }
  function answerBlock(text) {
    const md = window.relayPhoneLogic, host = node('div', 'board-result-answer markdown');
    if (!md?.blocks) { host.append(node('p', 'board-result-summary', text)); return host; }
    const spans = (into, value) => {
      for (const span of md.spans(value)) {
        if (span.type === 'text') into.append(span.text);
        else if (span.type === 'code') into.append(node('code', '', span.text));
        else if (span.type === 'bold') into.append(node('strong', '', span.text));
        else if (span.type === 'italic') into.append(node('em', '', span.text));
        else { const link = node('a', '', span.text); link.href = span.href; link.target = '_blank'; link.rel = 'noopener noreferrer'; into.append(link); }
      }
      return into;
    };
    for (const block of md.blocks(text)) {
      if (block.type === 'paragraph') host.append(spans(node('p'), block.text));
      else if (block.type === 'heading') host.append(spans(node(block.level === 1 ? 'h3' : 'h4'), block.text));
      else if (block.type === 'code') { const pre = node('pre'); pre.append(node('code', '', block.text)); host.append(pre); }
      else if (block.type === 'quote') host.append(spans(node('blockquote'), block.text));
      else if (block.type === 'rule') host.append(node('hr'));
      else if (block.type === 'list') { const list = node(block.ordered ? 'ol' : 'ul'); for (const item of block.items) list.append(spans(node('li'), item)); host.append(list); }
      else if (block.type === 'table') {
        const table = node('table'), head = node('tr'), body = node('tbody'), thead = node('thead');
        for (const cell of block.head) head.append(spans(node('th'), cell));
        thead.append(head); table.append(thead);
        for (const row of block.rows) { const line = node('tr'); for (const cell of row) line.append(spans(node('td'), cell)); body.append(line); }
        table.append(body); const wrap = node('div', 'board-result-table'); wrap.append(table); host.append(wrap);
      }
    }
    return host;
  }
  // ---- Comments (#97)
  // Read when a card opens, and again only when its count changes. Each says who wrote it and when; the agent is told
  // yours the next time the card runs. An agent's comment, left while it did another card, names that card and is told
  // to the agent doing this one only once you accept it.
  const authorOf = by => by?.kind === 'agent' ? [AGENT[by.provider] || by.provider, by.model].filter(Boolean).join(' · ') || 'Agent' : by?.kind === 'guest' ? `${by.name || 'Guest'} (guest)` : 'You';
  function commentsWord(card) { return card.agentComments ? `${plural(card.commentCount, 'comment')}, ${card.agentComments === 1 ? 'one from an agent' : `${card.agentComments} from agents`} waiting for you to accept` : plural(card.commentCount, 'comment'); }
  async function readComments(id) {
    // Accepting an agent's comment keeps the count, so what's waiting is part of it.
    const count = cardBy(id)?.commentCount || 0, key = `${count}:${cardBy(id)?.agentComments || 0}`;
    if (asked.get(id) === key) return; asked.set(id, key);
    if (!count) { threads.set(id, []); return; }
    try { const result = await api.api(`/api/board/cards/${id}/comments`); threads.set(id, result.comments || []); }
    catch (error) { asked.delete(id); failure = error.message; showError(); return; }
    if (selected === id) { drawn = null; renderDrawer(); }
  }
  function commentsPanel(card) {
    const box = node('section', 'board-comments'), list = node('ol', 'board-comment-list'), thread = threads.get(card.id);
    box.setAttribute('aria-label', 'Comments');
    box.append(node('h4', 'board-field-label', card.commentCount ? `Comments (${card.commentCount})` : 'Comments'));
    if (!thread && card.commentCount) list.append(node('li', 'board-comment-empty', 'Loading comments…'));
    for (const item of thread || []) {
      const agent = item.by?.kind === 'agent', waiting = agent && !item.accepted, told = item.by?.kind === 'you' || item.accepted;
      const row = node('li', `board-comment${waiting ? ' waiting' : ''}`), head = node('div', 'board-comment-head'), stamp = node('time', 'board-comment-when', when(item.at));
      stamp.setAttribute('datetime', item.at);
      head.append(node('span', 'board-comment-author', authorOf(item.by)));
      // The card the agent was doing, which opens it.
      const from = agent && item.by.cardId ? cardBy(item.by.cardId) : null;
      if (from) { const link = button(`from “${from.title}”`, () => select(from.id), 'text-link board-comment-from'); link.title = `Open “${from.title}”`; link.disabled = busy; head.append(link); }
      head.append(stamp);
      const whose = agent ? `${authorOf(item.by)}’s comment` : 'your comment';
      if (waiting) {
        const accept = busyButton(button('Accept', () => act(`/api/board/cards/${card.id}/accept-comment`, { commentId: item.id }, result => took(card.id, result, 'Comment accepted. The agent doing this card is told it when it runs.'), `accept-comment:${card.id}:${item.id}`), 'text-link board-comment-accept'), `accept-comment:${card.id}:${item.id}`, 'Accepting…');
        accept.setAttribute('aria-label', `Accept ${whose} from ${when(item.at)}, so the agent doing this card is told it`); head.append(accept);
      }
      if (item.by?.kind === 'you' || agent) {
        const remove = button('Remove', () => { if (window.confirm(told ? 'Remove this comment? The agent won’t be told it any more.' : 'Remove this comment?')) act(`/api/board/cards/${card.id}/uncomment`, { commentId: item.id }, result => took(card.id, result, 'Comment removed.')); }, 'text-link board-comment-remove');
        remove.setAttribute('aria-label', `Remove ${whose} from ${when(item.at)}`); remove.disabled = busy; head.append(remove);
      }
      row.append(head, node('p', 'board-comment-text', item.text));
      if (agent) row.append(node('p', 'board-comment-status', waiting ? 'The agent doing this card isn’t told it until you accept it.' : 'Accepted. The agent doing this card is told it.'));
      list.append(row);
    }
    if (list.children.length) box.append(list);
    const write = node('textarea', 'board-input board-comment-input'); write.rows = 2; write.maxLength = board?.limits?.comment || 4000;
    write.placeholder = 'Leave a comment'; write.setAttribute('aria-label', 'New comment'); write.value = said.get(card.id) || '';
    const send = button('Comment', () => postComment(card), 'secondary-button board-comment-send'); send.disabled = busy || !write.value.trim();
    write.addEventListener('input', () => { said.set(card.id, write.value); send.disabled = busy || !write.value.trim(); });
    write.addEventListener('keydown', event => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.isComposing) { event.preventDefault(); postComment(card); } });
    const foot = node('div', 'board-comment-foot');
    foot.append(node('span', 'board-field-note', card.column === 'doing' ? 'The agent working now started without it. It’s told your comments the next time this card runs.' : 'The agent is told your comments when this card runs.'), send);
    box.append(write, foot);
    return [box];
  }
  // A comment the agent is told (yours, or an agent's you accept) changes what it's told, so it's a new revision of the
  // card. A card you're editing keeps your changes: its draft moves on to the new revision when that comment was the only
  // difference.
  function took(id, result, said$) {
    const list = result.comments || [];
    threads.set(id, list); asked.set(id, `${result.card?.commentCount ?? list.length}:${result.card ? result.card.agentComments || 0 : list.filter(item => item.by?.kind === 'agent' && !item.accepted).length}`);
    if (draft && selected === id && result.card && draft.revision === result.card.revision - 1) draft.revision = result.card.revision;
    drawn = null; api.announce(said$);
  }
  function postComment(card) {
    const text = (said.get(card.id) || '').trim();
    if (!text || busy) return;
    act(`/api/board/cards/${card.id}/comment`, { text }, result => { said.delete(card.id); took(card.id, result, 'Comment added.'); });
  }

  // Run Ready: the Ready cards with a box each. A card that waits for one that isn't done must run with it.
  // ---- A test command for the cards (#89)
  // A card without its own test command uses the one marked for its folder in Run. With neither, it finishes as Not tested
  // and the cards after it start anyway, so the Plan offers the folder's own test script, once for every card there.
  // Nothing is saved until you choose it, and nothing runs then either.
  const suggestedTests = new Map(); let testsSeen = 0, testsMarked = '', typedTest = null;
  const testsItself = card => Boolean(card.folderId) && !card.check?.trim() && !['reviewer', 'design'].includes(card.role);
  function untestedFolders(list) {
    const run = window.relayCommands;
    if (!run?.loaded?.() || board?.access?.mode === 'read') return [];
    return [...new Set(list.filter(testsItself).map(card => card.folderId))].filter(id => folderName(id) && !run.testFor(id));
  }
  function suggestedTest(folderId) {
    const key = `${project}:${folderId}`, from = era;
    if (!suggestedTests.has(key)) {
      suggestedTests.set(key, undefined);
      window.relayCommands.suggestTest(folderId).catch(() => null).then(found => { suggestedTests.set(key, found); if (from === era) { testsSeen++; if (showing) render(); } });
    }
    return suggestedTests.get(key);
  }
  // chosen: [folderId, suggestion] for each folder to save one for.
  async function useTests(chosen, said$, pending) {
    if (busy) return;
    const from = era; busy = true; busyAction = pending; failure = ''; render();
    try { for (const [folderId, suggestion] of chosen) { if (from !== era) return; await window.relayCommands.useTest(folderId, suggestion); } if (from === era) { typedTest = null; testsSeen++; api.announce(said$); } }
    catch (error) { if (from === era) failure = error.message; }
    finally { busy = false; busyAction = null; render(); }
  }
  // One box for every folder without a command, so a Plan across several is settled in one go.
  function testOffer(list, { finished = false } = {}) {
    const folders = untestedFolders(list).map(id => ({ id, name: folderName(id), suggestion: suggestedTest(id) }));
    if (!folders.length) return [];
    const several = folders.length > 1, names = listed(folders.map(item => item.name)), box = node('section', 'board-tests'), found = folders.filter(item => item.suggestion);
    box.setAttribute('aria-label', `Tests for ${names}`);
    box.append(node('p', 'board-tests-title', `No test command for ${names}`), node('p', 'board-tests-note', finished
      ? 'That’s why this card wasn’t tested. Choose one, then check the card again.'
      : 'Cards there will finish as Not tested. With a command, each finished card is tested on a temporary copy, and if it fails, the cards after it wait for you.'));
    for (const { id, name, suggestion } of folders) {
      const row = node('div', 'board-tests-row');
      if (several) { const label = node('span', 'board-tests-folder', name); label.title = name; row.append(label); }
      if (suggestion) {
        const use = busyButton(button(`Use ${suggestion.command}`, () => useTests([[id, suggestion]], finished ? 'Test command saved. Choose Check again to test this card.' : `Cards in ${name} will be tested with ${suggestion.command}.`, `tests:${id}`), 'secondary-button'), `tests:${id}`, 'Saving…');
        use.title = `Found in ${name}. Saved in Run and used for every card there. Nothing runs now.`; use.disabled = busy;
        if (several) use.setAttribute('aria-label', `Use ${suggestion.command} for ${name}`);
        row.append(use);
      }
      if (typedTest?.folderId === id) {
        const field = node('input', 'board-input board-tests-input'), save = () => { const command = typedTest?.command.trim(); if (!command) { field.focus(); return; } useTests([[id, { name: 'test', command }]], `Cards in ${name} will be tested with ${command}.`, `tests:${id}`); };
        field.value = typedTest.command; field.maxLength = 300; field.placeholder = 'For example, make test'; field.setAttribute('aria-label', `Test command for ${name}`); field.disabled = busy;
        field.addEventListener('input', () => { typedTest.command = field.value; });
        field.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); save(); } else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); typedTest = null; testsSeen++; render(); } });
        const keep = busyButton(button('Save', save, 'secondary-button'), `tests:${id}`, 'Saving…'); keep.disabled = busy;
        row.replaceChildren(...(several ? [row.firstChild] : []), field, keep);
      } else {
        const other = button(suggestion ? 'Another…' : 'Enter a command…', () => { typedTest = { folderId: id, command: '' }; testsSeen++; render(); $('board-drawer-body').querySelector('.board-tests-input')?.focus(); }, suggestion ? 'text-link' : 'secondary-button');
        other.setAttribute('aria-label', `${suggestion ? 'Enter another test command' : 'Enter a test command'} for ${name}`);
        other.disabled = busy; row.append(other);
      }
      box.append(row);
    }
    if (found.length > 1 && !typedTest) {
      const all = busyButton(button(found.length === 2 ? 'Use both' : `Use all ${found.length}`, () => useTests(found.map(item => [item.id, item.suggestion]), `Cards in ${listed(found.map(item => item.name))} will be tested.`, 'tests:all'), 'secondary-button'), 'tests:all', 'Saving…');
      all.title = 'Saves each folder’s test command in Run. Nothing runs now.'; all.disabled = busy;
      const row = node('div', 'board-tests-row board-tests-all'); row.append(all); box.append(row);
    }
    return [box];
  }
  window.addEventListener('relay-commands', event => {
    if (event.detail?.projectId !== project) return;
    const marked = JSON.stringify([project, (event.detail.commands || []).filter(command => command.test).map(command => [command.folderId, command.command])]);
    if (marked === testsMarked) return;
    testsMarked = marked; testsSeen++; if (showing && board) render();
  });

  function runPanel() {
    const ready = cards().filter(card => card.column === 'ready'), parts = [];
    if (!ready.length) { parts.push(node('p', 'board-note', 'Nothing is in Ready. Move cards there, with Auto or an agent each, to run them.')); return parts; }
    const flow = inFlow();
    const blocked = card => !runnable(card) ? notRunnable(card) : (onAuto(card) && autoPick(card).error) || (card.dependsOn || []).map(cardBy).filter(item => item && item.column !== 'done' && !picked.has(item.id)).map(item => `Waits for “${item.title}”`)[0] || '';
    const list = node('ul', 'board-run-list');
    for (const card of ready) {
      const row = node('li', 'board-run-row'), label = node('label', 'board-run-label'), tick = node('input'); tick.type = 'checkbox';
      tick.checked = picked.has(card.id); tick.disabled = !runnable(card) || busy;
      tick.addEventListener('change', () => { if (tick.checked) picked.add(card.id); else picked.delete(card.id); drawn = null; render(); });
      const icon = node('i', `agent-icon ${card.agent?.provider || 'auto'}`); icon.setAttribute('aria-hidden', 'true');
      const pick = onAuto(card) ? autoPick(card) : null;
      if (pick && !pick.error) icon.className = `agent-icon ${pick.provider}`;
      const agent = node('span', 'board-run-agent', card.agent ? AGENT[card.agent.provider] : pick ? (pick.error ? 'Auto' : pick.text) : 'No agent');
      agent.title = card.agent ? `${AGENT[card.agent.provider]}, the agent you chose for this card.` : pick && !card.auto ? 'The card has no agent, so Auto picks one when it starts, from fresh usage. This is the pick now.' : pick ? 'Auto picks again when the card starts, from fresh usage. This is the pick now.' : '';
      const title = node('span', 'board-run-title', card.title); title.title = card.title;
      label.append(tick, title);
      // Who runs it, on its own line, so a long Auto pick never cuts the title short.
      const who = node('span', 'board-run-who'); who.append(icon, agent);
      const runsWith = card.agent?.provider || (pick && !pick.error ? pick.provider : null);
      if (bills(runsWith)) { const tag = node('span', 'board-card-billing', billsLabel(runsWith)); tag.title = billsSentence(runsWith); who.append(tag); }
      row.append(label, who);
      const why = picked.has(card.id) || !runnable(card) ? blocked(card) : '';
      if (why) { const note = node('span', 'board-run-why', why); row.append(note); row.dataset.blocked = 'true'; }
      list.append(row);
    }
    parts.push(list);
    const access = board.access, how = access.mode === 'read' ? 'read only' : access.approvalPolicy === 'auto' ? 'can edit files, and approves its own requests' : 'can edit files, and asks before anything that needs approval';
    const chosen = ready.filter(card => picked.has(card.id)), at = board.taskLimits?.maxConcurrent || 2;
    if (flow) parts.push(sharedPanel(() => paintRun()));
    parts.push(...testOffer(chosen));
    const tested = [...new Set(chosen.filter(testsItself).map(card => card.folderId))].map(id => ({ name: folderName(id), command: window.relayCommands?.testFor?.(id)?.command })).filter(item => item.command);
    if (tested.length) parts.push(node('p', 'board-note', `Finished cards are tested with ${listed(tested.map(item => `${item.command} in ${item.name}`))}.`));
    parts.push(node('p', 'board-note', flow
      ? `Only the ticked cards run, in Ready order, each after the cards it waits for pass their tests. Auto picks an agent for a card without one as it starts. Up to ${at} at once; each ${access.mode === 'read' ? 'only reads files' : how}. Nothing is pushed or published.`
      : `Each card runs as its own task with its agent, using this workspace’s access: ${how}. A card that waits for another starts after it, once that one’s tests pass, and is told what it did. Tasks at once in the task limits decides how many run together. Nothing is pushed or published.`));
    // The first ticked card that can't run, named, with why: its row says the same.
    const cardProblem = chosen.map(card => { const why = blocked(card); return why ? `“${card.title}” can’t run yet. ${why.startsWith('Waits for') ? `It ${why.replace('Waits', 'waits')}, which isn’t done. Tick that one too, or finish it first.` : why}` : ''; }).find(Boolean);
    const problemNow = () => !chosen.length ? 'Tick the cards to run first.' : cardProblem || (flow ? readShared().wrong : '');
    const run = button(chosen.length ? `Run ${plural(chosen.length, 'card')}` : 'Run', () => {
      const problem = problemNow(); if (problem) { refuse(problem); return; }
      const { limit } = flow ? readShared() : { limit: null };
      const auto = assignments(chosen); if (auto.error) { refuse(auto.error); return; }
      const billing = billingFor(chosen, auto.assignments); if (!billing) return;
      act('/api/board/run', { ids: chosen.map(card => card.id), assignments: auto.assignments, ...billing, ...(limit ? { shared: limit } : {}) }, () => { api.announce(`${plural(chosen.length, 'card')} running as tasks.`); selected = null; followRun(chosen.map(card => card.id)); }, 'run-many');
    }, 'primary-button');
    busyButton(run, 'run-many', 'Starting…');
    // The button follows the limit as you type, without drawing the panel again.
    const paintRun = () => { run.disabled = busy; blockedLook(run, problemNow()); };
    paintRun();
    const row = node('div', 'board-save-row');
    // In Flow the same ticked cards and limit can run later, or on repeat, as a Flow schedule (#132).
    if (flow) {
      const later = button('Schedule…', () => {
        const problem = !chosen.length ? 'Tick the cards to schedule first.' : chosen.map(card => runnable(card) ? '' : `“${card.title}” can’t be scheduled yet. ${notRunnable(card)}`).find(Boolean);
        if (problem) { refuse(problem); return; }
        newSchedule({ type: 'cards', cardIds: chosen.map(card => card.id) }, 'run', { shared: { ...shared } });
      }, 'secondary-button');
      later.disabled = busy; later.title = 'Run these cards at a set time, once or on repeat, with Flow picking agents then.';
      row.append(later);
    }
    row.append(run); parts.push(row);
    return parts;
  }

  // The limit Flow's run shares: minutes, tokens and API spend for every card together. An empty box is no limit.
  const SHARED = [['maxWorkingMinutes', 'Minutes', 'working minutes', 1], ['maxTokens', 'New tokens', 'new tokens', 1000], ['maxSpendUSD', 'API spend, $', 'API spend in US dollars', 0.5]];
  // The limit as typed, read into numbers, with what is wrong with it, if anything.
  // values is Run Ready's limit unless given, as the Flow schedule form gives its own (#132).
  function readShared(values = shared) {
    const limit = {}; let wrong = '';
    for (const [key, label] of SHARED) {
      const typed = String(values?.[key] ?? '').trim(), value = typed === '' ? null : Number(typed);
      if (value !== null && !(Number.isFinite(value) && value > 0)) wrong ||= `${label} must be a positive number, or empty for no limit.`;
      limit[key] = value !== null && Number.isFinite(value) && value > 0 ? value : null;
    }
    return { limit, wrong, none: Object.values(limit).every(value => value === null) };
  }
  const sharedSays = ({ wrong, none }) => wrong || (none
    ? 'No limit: the cards run until each is done. Fill in a box to cap the run.'
    : 'Counted across every card in the run, in place of each card’s own task limits. When it runs out, working cards stop and the rest don’t start.');
  // Typing changes only the note and the Run button, so the drawer isn't drawn again under your cursor.
  // get and set are Run Ready's limit unless given; says words the note, as a schedule's limit is needed, not optional.
  function sharedPanel(changed, { get = () => shared, set = value => { shared = value; }, says = sharedSays, title = 'One limit for the whole run' } = {}) {
    const box = node('fieldset', 'board-run-limit'), grid = node('div', 'board-run-limit-fields');
    const note = node('p', 'board-run-limit-note'); note.id = 'board-run-limit-note';
    for (const [key, label, unit, step] of SHARED) {
      const field = node('label', 'board-run-limit-field'), input = node('input', 'board-run-limit-input');
      input.type = 'number'; input.min = String(step); input.step = 'any'; input.inputMode = key === 'maxSpendUSD' ? 'decimal' : 'numeric'; input.placeholder = 'No limit'; input.value = get()?.[key] ?? '';
      input.disabled = busy; input.setAttribute('aria-describedby', note.id); input.setAttribute('aria-label', `${unit[0].toUpperCase()}${unit.slice(1)} for the whole run`);
      input.addEventListener('input', () => { set({ ...get(), [key]: input.value }); const read = readShared(get()); note.textContent = says(read); note.dataset.wrong = read.wrong ? 'true' : ''; changed(); });
      field.append(node('span', 'board-run-limit-label', label), input);
      grid.append(field);
    }
    const read = readShared(get()); note.textContent = says(read); note.dataset.wrong = read.wrong ? 'true' : '';
    box.append(node('legend', 'board-run-limit-title', title), grid, note);
    return box;
  }
  // The Flow runs still going, each with what its cards have used of their shared limit, and Stop for all of them.
  function drawRuns() {
    const host = $('board-runs'); if (!host) return;
    const runs = board?.runs || [];
    host.hidden = !runs.length; if (!runs.length) { host.replaceChildren(); return; }
    host.replaceChildren(...runs.map(item => {
      const row = node('div', 'board-run-strip'), { limits, used } = item, parts = [];
      // "11 of 30 min", "184k of 250k tokens", or the amount alone when that limit is off.
      const of = (value, cap, say, unit) => cap === null ? `${say(value)}${unit}` : `${say(value)} of ${say(cap)}${unit}`;
      const k = value => value >= 1000 ? `${Math.round(value / 100) / 10}k` : String(value);
      parts.push(of(Math.round(used.workingMs / 60000), limits.maxWorkingMinutes, String, ' min'));
      parts.push(of(used.tokens, limits.maxTokens, k, ' tokens'));
      if (limits.maxSpendUSD !== null || used.spendUSD) parts.push(of(used.spendUSD, limits.maxSpendUSD, value => `$${value.toFixed(2)}`, ''));
      const state = [item.running ? `${item.running} working` : '', item.waiting ? `${item.waiting} waiting` : ''].filter(Boolean).join(', ');
      const meter = node('span', 'board-run-strip-bar'), worst = Math.max(...[[used.workingMs / 60000, limits.maxWorkingMinutes], [used.tokens, limits.maxTokens], [used.spendUSD, limits.maxSpendUSD]].filter(([, cap]) => cap).map(([value, cap]) => value / cap), 0);
      const fill = node('span', 'board-run-strip-fill'); fill.style.width = `${Math.min(100, Math.round(worst * 100))}%`; meter.append(fill); meter.setAttribute('aria-hidden', 'true'); meter.hidden = !Object.values(limits).some(value => value !== null);
      row.dataset.state = worst >= 0.9 ? 'near' : '';
      // A Flow schedule's prompt is a run with no cards, named by the schedule (#132).
      const title = node('span', 'board-run-strip-title', item.title && !item.cards.length ? `Scheduled: ${item.title}` : `Run of ${plural(item.cards.length, 'card')}`);
      const live = item.cards.map(cardBy).filter(card => card && card.column === 'doing');
      const stop = button('Stop run', () => { if (window.confirm(`Stop the ${plural(live.length, 'card')} still in this run?`)) act('/api/board/stop', { ids: live.map(card => card.id) }, () => api.announce('Stopped the run.')); }, 'text-link board-run-strip-stop');
      stop.disabled = busy || !live.length;
      row.append(title, node('span', 'board-run-strip-state', state), meter, node('span', 'board-run-strip-used', parts.join(' · ')), stop);
      row.title = Object.values(limits).some(value => value !== null) ? 'What the cards in this run have used together, of the limit they share.' : 'What the cards in this run have used together. It has no limit.';
      return row;
    }));
  }

  // ---- Schedules (#132)
  // A card or a prompt run at a set time, in the computer's local time, with the agent and the workspace's access saved
  // with it. The server keeps the time and starts the run; this only writes and shows them.
  const REPEAT = [['once', 'Once'], ['daily', 'Every day'], ['weekdays', 'Weekdays'], ['weekly', 'Every week']];
  const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const schedules = () => board?.schedules || [];
  const schedulesOf = card => schedules().filter(item => item.target.type === 'card' ? item.target.cardId === card.id : item.target.type === 'cards' && item.target.cards.some(one => one.cardId === card.id));
  const pad = value => String(value).padStart(2, '0');
  const localDate = date => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const clock = time => { const [hour, minute] = time.split(':').map(Number); return new Date(2000, 0, 1, hour, minute).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }); };
  function describe(time) {
    const at = clock(time.time);
    if (time.repeat === 'daily') return `Every day at ${at}`;
    if (time.repeat === 'weekdays') return `Weekdays at ${at}`;
    if (time.repeat === 'weekly') return `Every ${DAYS[time.weekday]} at ${at}`;
    const [year, month, day] = time.date.split('-').map(Number);
    return `Once, ${new Date(year, month - 1, day).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })} at ${at}`;
  }
  const how = access => access.mode === 'read' ? 'read only' : access.approvalPolicy === 'auto' ? 'can edit files, and approves its own requests' : 'can edit files, and asks before anything that needs approval';
  const LAST = { running: 'Working', waiting: 'Waiting to start' };
  function scheduleButton(card) {
    // In Flow a card with no agent can be scheduled too: Flow picks one at its time (#132).
    const value = button('Schedule…', () => newSchedule({ type: 'card', cardId: card.id }, card.id));
    value.disabled = shut(card) || !(card.agent || inFlow()) || dirty(); value.title = shut(card) ? 'Closed to agents. Open it to agents to schedule it.' : !(card.agent || inFlow()) ? 'Choose an agent first.' : dirty() ? 'Save your changes first.' : 'Run this card at a set time, once or on repeat.';
    return value;
  }
  // ---- Attaching (#97)
  // The Plan, or one card, goes into your next message as a text attachment: the message box shows its size, and opening
  // it shows exactly what the agent will read. Cards closed to agents are left out.
  function attachButton(card) {
    const value = button('Attach to message', () => attach(card.id), 'text-link board-attach');
    value.disabled = busy || shut(card) || dirty(); value.title = shut(card) ? 'Closed to agents.' : dirty() ? 'Save your changes first.' : 'Put this card in your next message, for the agent to read.';
    return value;
  }
  async function attach(cardId = null) {
    if (busy) return; busy = true; failure = ''; render();
    try {
      const result = await api.post('/api/board/attach', cardId ? { cardId } : {}), added = window.relayFiles?.attachSaved(result.attachment);
      const what = cardId ? `“${cardBy(cardId)?.title || 'The card'}”` : `The Plan (${plural(result.cards, 'card')})`;
      const said = `${what} is attached to your next message: ${added || 'a few KB'} of text.${result.leftOut ? ` ${plural(result.leftOut, 'card')} closed to agents ${result.leftOut === 1 ? 'is' : 'are'} left out.` : ''}`;
      busy = false; selected = null; draft = null; showChat(); render();
      api.showNotice(said); api.announce(said);
      document.getElementById('message-input')?.focus();
    } catch (error) { failure = error.message; }
    finally { busy = false; if (showing) render(); }
  }
  // ---- Closed to agents (#97), for the whole Plan
  function drawClosed() {
    const toggle = $('board-agents'), note = $('board-closed-note'), closed = board?.closed === true;
    if (toggle) { toggle.setAttribute('aria-pressed', String(closed)); toggle.disabled = busy || !board; $('board-agents-label').textContent = closed ? 'Closed to agents' : 'Open to agents'; toggle.title = closed ? 'Agents can’t read this Plan. Select to open it to agents.' : 'Agents can read this Plan when its cards run, when you ask about it in the chat, or when a card is attached. Select to close it to agents.'; }
    if (note) note.hidden = !closed;
  }
  function setClosed(closed) {
    if (closed && !window.confirm('Close this Plan to agents?\n\nIts cards then can’t run, be scheduled or attached, and Export leaves them out unless you choose everything. A Plan attachment you already sent is left out of later prompts and handoffs.\n\nAn agent allowed to read anywhere on this computer could still find Codeshi’s own files.')) return;
    act('/api/board/access', { closed }, () => api.announce(closed ? 'The Plan is closed to agents.' : 'The Plan is open to agents.'));
  }
  // A schedule made in Flow is a Flow schedule (#132): Flow picks the agents at its time, within the limit saved with it.
  // Its limit starts from what Run Ready had, or the workspace's task limits.
  function newSchedule(target, back, { shared: limit = null } = {}) {
    if (selected && dirty() && !window.confirm('Leave this card without saving your changes?')) return;
    const soon = new Date(Date.now() + 3600000); soon.setMinutes(0, 0, 0);
    const policy = board?.taskLimits || {}, typed = value => value === null || value === undefined ? '' : String(value);
    const flow = inFlow(), startLimit = limit || { maxWorkingMinutes: typed(policy.maxWorkingMinutes), maxTokens: typed(policy.maxTokens), maxSpendUSD: typed(policy.maxSpendUSD) };
    sdraft = { id: null, back, target, flow, shared: flow ? startLimit : null, title: '', text: '', agent: null, folderId: null, when: { repeat: 'once', time: `${pad(soon.getHours())}:00`, date: localDate(soon), weekday: soon.getDay() }, runLate: false };
    selected = 'schedule'; draft = null; failure = ''; drawn = null; render();
    $('board-drawer-body').querySelector('input, textarea, button')?.focus();
  }
  function editSchedule(item, back) {
    const today = new Date(), prompt = item.target.type === 'prompt';
    const typed = value => value === null || value === undefined ? '' : String(value), limit = item.flow?.shared || {};
    const target = prompt ? { type: 'prompt' } : item.target.type === 'cards' ? { type: 'cards', cardIds: item.target.cards.map(one => one.cardId).filter(cardBy) } : { type: 'card', cardId: item.target.cardId };
    sdraft = { id: item.id, back, target, flow: Boolean(item.flow), shared: item.flow ? { maxWorkingMinutes: typed(limit.maxWorkingMinutes), maxTokens: typed(limit.maxTokens), maxSpendUSD: typed(limit.maxSpendUSD) } : null, title: prompt || item.target.type === 'cards' ? item.title || '' : '', text: item.target.text || '', agent: item.target.agent ? { ...item.target.agent } : null, folderId: item.target.folderId || null, when: { date: localDate(today), weekday: today.getDay(), ...item.when }, runLate: item.runLate === true };
    selected = 'schedule'; draft = null; failure = ''; drawn = null; render();
    $('board-drawer-body').querySelector('input, textarea, button')?.focus();
  }
  function leaveSchedule() { const back = sdraft?.back; sdraft = null; selected = back && (back === 'schedules' || back === 'run' || cardBy(back)) ? back : 'schedules'; draft = cardBy(selected) ? editable(cardBy(selected)) : null; failure = ''; drawn = null; render(); }
  function scheduleRow(item, back) {
    const row = node('li', 'board-schedule'); row.dataset.state = item.missed ? 'missed' : item.paused ? 'paused' : item.waiting ? 'reset' : 'waiting';
    const head = node('div', 'board-schedule-head'), icon = node('i', `agent-icon ${item.agent?.provider || 'auto'}`); icon.setAttribute('aria-hidden', 'true');
    const flow = Boolean(item.flow), several = item.target.type === 'cards' && item.target.cards.length > 1;
    const kind = flow ? (item.target.type === 'prompt' ? 'Auto · prompt' : `Auto · ${plural(item.target.cards.length, 'card')}`) : item.target.type === 'card' ? 'Card' : 'Prompt';
    head.append(icon, node('span', 'board-schedule-title', item.title), node('span', 'board-schedule-kind', kind));
    row.append(head, node('p', 'board-schedule-when', `${describe(item.when)} · ${item.paused ? 'Paused' : item.nextAt ? `next ${when(item.nextAt)}` : 'nothing left to run'}`));
    // A Flow schedule names the cards it runs, and the limit each run shares.
    if (flow) {
      const limits = item.flow.shared, said = [limits.maxWorkingMinutes !== null ? `${limits.maxWorkingMinutes} min` : '', limits.maxTokens !== null ? `${limits.maxTokens.toLocaleString()} tokens` : '', limits.maxSpendUSD !== null ? `$${limits.maxSpendUSD} API spend` : ''].filter(Boolean).join(', ');
      if (several) row.append(node('p', 'board-schedule-cards', item.cards.map(one => one.gone ? 'a card no longer on the Plan' : `“${one.title}”${one.changed ? ' (changed)' : ''}`).join(', ')));
      const mode = MODE[item.flow.routingMode] || 'Smart', prompt = item.target.type === 'prompt';
      const who = prompt ? (item.target.agent ? `Runs with ${AGENT[item.target.agent.provider]}` : `${mode} picks its agent`) : several ? `${mode} picks agents for cards with none` : `${mode} picks its agent if it has none`;
      row.append(node('p', 'board-schedule-last', `${who} · each run up to ${said}`));
    }
    if (item.missed) row.append(node('p', 'board-status trouble', `The run for ${when(item.missed.dueAt)} didn’t start. ${item.missed.reason}`));
    else if (item.waiting) {
      if (item.waiting.provider) { const agent = { codex: 'Codex', claude: 'Claude', gemini: 'Gemini' }[item.waiting.provider] || 'Its agent'; row.append(node('p', 'board-status', `The run for ${when(item.waiting.dueAt)} is waiting: ${agent} is at its usage limit${item.waiting.resetsAt ? ` until ${when(item.waiting.resetsAt)}` : ''}. It starts on ${agent} once there’s room${item.runLate ? '' : ', if that’s within ten minutes of its time'}.`)); }
      else row.append(node('p', 'board-status', `The run for ${when(item.waiting.dueAt)} is waiting: ${item.waiting.reason ? `Auto found no agent for it yet. ${item.waiting.reason}` : `every agent Auto may use is at its usage limit${item.waiting.resetsAt ? ` until ${when(item.waiting.resetsAt)}` : ''}`}. It starts once one has room${item.runLate ? '' : ', if that’s within ten minutes of its time'}.`));
    }
    else if (item.pausedBy === 'flow') row.append(node('p', 'board-status', 'Paused when Auto was turned off. Turn Auto on in the model picker and resume it to run it again.'));
    else if (item.changed) row.append(node('p', 'board-status', several ? 'A card it runs changed or left the Plan, so it won’t run on its own. Run it now, or save the schedule again.' : 'The card changed after it was scheduled, so it won’t run on its own. Run it now, or save the schedule again.'));
    if (item.last) row.append(node('p', 'board-schedule-last', `Last run ${when(item.last.at)}${item.last.manual ? ', started by you' : ''}${item.last.status ? ` · ${LAST[item.last.status] || OUTCOME[item.last.status] || item.last.status}` : ''}`));
    const actions = node('div', 'board-schedule-actions');
    // A Flow schedule is run, changed and resumed by you only in Flow; outside it those say why instead.
    const outside = flow && !inFlow() ? 'Turn Auto on in the model picker to do this. An Auto schedule runs only while Auto is on.' : '';
    const guarded = (label, action, kind) => { const value = button(label, () => { if (outside) { refuse(outside); return; } action(); }, kind); blockedLook(value, outside); return value; };
    actions.append(guarded('Run now', () => act(`/api/board/schedules/${item.id}/run`, {}, () => { api.announce(`“${item.title}” is running as ${several ? 'tasks' : 'a task'}.`); if (item.target.type !== 'prompt') followRun(item.target.type === 'cards' ? item.target.cards.map(one => one.cardId) : [item.target.cardId]); }), item.missed ? 'primary-button' : 'secondary-button'));
    if (item.missed) actions.append(button('Dismiss', () => act(`/api/board/schedules/${item.id}/dismiss`)));
    actions.append(guarded('Edit', () => editSchedule(item, back)));
    if (item.nextAt || item.waiting || item.paused) actions.append(item.paused ? guarded('Resume', () => act(`/api/board/schedules/${item.id}/resume`, {}, () => api.announce('Schedule resumed.'))) : button('Pause', () => act(`/api/board/schedules/${item.id}/pause`, {}, () => api.announce('Schedule paused.'))));
    actions.append(button('Remove', () => { if (window.confirm(`Remove the schedule for “${item.title}”?`)) act(`/api/board/schedules/${item.id}/remove`, {}, () => api.announce('Schedule removed.')); }, 'text-link board-remove'));
    row.append(actions);
    return row;
  }
  function cardSchedules(card) {
    const own = schedulesOf(card);
    if (!own.length) return [];
    const list = node('ul', 'board-schedules'); list.setAttribute('aria-label', 'Schedules for this card'); list.append(...own.map(item => scheduleRow(item, card.id)));
    return [list];
  }
  function schedulesPanel() {
    const parts = [node('p', 'board-note', inFlow()
      ? 'Run cards or a prompt at a set time, once or on repeat. Made with Auto, a schedule lets Auto pick agents at its time, within a limit saved with it. Schedules run while Codeshi is open and the computer is awake; while one is waiting, closing the window leaves Codeshi in the menu bar.'
      : 'Run a card or a prompt at a set time, once or on repeat, with its agent and this workspace’s access saved with it. Schedules run while Codeshi is open and the computer is awake; while one is waiting, closing the window leaves Codeshi in the menu bar.')];
    if (schedules().length) { const list = node('ul', 'board-schedules'); list.append(...schedules().map(item => scheduleRow(item, 'schedules'))); parts.push(list); }
    else parts.push(node('p', 'board-note', inFlow() ? 'Nothing is scheduled. Tick cards in Run Ready and choose Schedule…, or schedule a prompt.' : 'Nothing is scheduled. Open a Ready card and choose Schedule…, or schedule a prompt.'));
    const row = node('div', 'board-save-row'); row.append(button('Schedule a prompt…', () => newSchedule({ type: 'prompt' }, 'schedules'), 'primary-button')); parts.push(row);
    return parts;
  }
  function scheduleForm() {
    const plan = sdraft, parts = [], flow = plan.flow === true;
    // In Flow one card is scheduled the way several are: the exact cards, with Flow picking for those with no agent.
    const list = plan.target.type === 'cards' ? plan.target.cardIds.map(cardBy).filter(Boolean) : plan.target.type === 'card' ? [cardBy(plan.target.cardId)].filter(Boolean) : null;
    const card = list?.length === 1 ? list[0] : null;
    if (list && !list.length) { parts.push(node('p', 'board-note', plan.target.type === 'cards' ? 'None of those cards is on the board any more.' : 'That card is no longer on the board.')); return parts; }
    // A schedule runs with no one there to ask about charges (#108), so an agent that bills by use won't start from one.
    const unasked = provider => bills(provider) ? `${billsSentence(provider)} A schedule can’t ask you before it runs, so its runs won’t start with ${AGENT[provider]}. Choose an agent on a subscription.` : '';
    if (list && flow) {
      const auto = list.filter(item => !item.agent).length;
      const picks = auto ? `${MODE[smartMode()] || 'Smart'} picks ${auto === list.length ? (list.length === 1 ? 'its agent' : 'their agents') : `agents for the ${auto} with none`} at its time, from fresh usage.` : `${list.length === 1 ? 'It keeps its agent' : 'Each keeps its agent'}.`;
      parts.push(node('p', 'board-status', `${list.length === 1 ? `Runs “${list[0].title}”` : `Runs these ${list.length} cards and no others`}, as ${list.length === 1 ? 'it is' : 'they are'} when you save. ${picks} A card still in Doing or Review skips that time.`));
      if (list.length > 1) parts.push(node('p', 'board-schedule-cards', list.map(item => `“${item.title}”`).join(', ')));
      if (list.length > 1) { const title = node('input', 'board-input'); title.value = plan.title; title.maxLength = 200; title.placeholder = 'Name (optional)'; title.setAttribute('aria-label', 'Schedule name'); title.addEventListener('input', () => { plan.title = title.value; }); parts.push(title); }
      const warn = [...new Set(list.map(item => item.agent?.provider).filter(bills))].map(unasked).join(' ');
      if (warn) parts.push(node('p', 'board-note board-billing-note', warn));
    } else if (card) { parts.push(node('p', 'board-status', `Runs “${card.title}” with ${card.agent ? AGENT[card.agent.provider] : 'its agent'}, as the card says when you save. A card that repeats runs again from Ready or Done; if it’s still in Doing or Review, that time is skipped and shown here.`)); const warn = unasked(card.agent?.provider); if (warn) parts.push(node('p', 'board-note board-billing-note', warn)); }
    else {
      const title = node('input', 'board-input'); title.value = plan.title; title.maxLength = 200; title.placeholder = 'Name (optional)'; title.setAttribute('aria-label', 'Schedule name');
      title.addEventListener('input', () => { plan.title = title.value; });
      const text = node('textarea', 'board-input board-field-notes'); text.value = plan.text; text.rows = 5; text.maxLength = 20000; text.placeholder = 'What the agent should do each time'; text.setAttribute('aria-label', 'Prompt');
      text.addEventListener('input', () => { plan.text = text.value; });
      parts.push(title, text);
      // In Flow the prompt can be left to Flow, which picks its agent at its time.
      const agentNote = () => flow && !plan.agent ? `${MODE[smartMode()] || 'Smart'} picks the agent at its time, from fresh usage, and never one that bills by use.` : ['Runs with this agent’s default model and effort.', unasked(plan.agent?.provider)].filter(Boolean).join(' ');
      const choices = [...(flow ? [['auto', 'Auto', 'agent-icon auto']] : []), ...AGENTS.map(([value, name]) => [value, name, `agent-icon ${value}`])];
      const agentField = labelled('Agent', segment('Agent', choices, plan.agent?.provider || (flow ? 'auto' : null), value => { plan.agent = value === 'auto' ? null : { provider: value, model: null, effort: null }; agentField.querySelector('.board-field-note').textContent = agentNote(); }, false), agentNote());
      parts.push(agentField);
      if ((board?.folders || []).length > 1) {
        const folder = node('select', 'board-input'); folder.setAttribute('aria-label', 'Folder it works in');
        folder.append(...[['', 'Choose a folder'], ...board.folders.map(item => [item.id, item.name])].map(([value, name]) => { const option = node('option', '', name); option.value = value; return option; }));
        folder.value = plan.folderId || ''; folder.addEventListener('change', () => { plan.folderId = folder.value || null; });
        parts.push(labelled('Works in', folder));
      }
    }
    parts.push(labelled('Repeat', segment('Repeat', REPEAT, plan.when.repeat, value => { plan.when.repeat = value; drawn = null; render(); $('board-drawer-body').querySelector('.board-segment[aria-label="Repeat"] [aria-pressed="true"]')?.focus(); }, false)));
    const at = node('div', 'board-schedule-at');
    if (plan.when.repeat === 'once') { const date = node('input', 'board-input'); date.type = 'date'; date.value = plan.when.date; date.min = localDate(new Date()); date.setAttribute('aria-label', 'Date'); date.addEventListener('input', () => { plan.when.date = date.value; }); at.append(date); }
    if (plan.when.repeat === 'weekly') {
      const day = node('select', 'board-input'); day.setAttribute('aria-label', 'Day of the week');
      day.append(...DAYS.map((name, index) => { const option = node('option', '', name); option.value = String(index); return option; }));
      day.value = String(plan.when.weekday); day.addEventListener('change', () => { plan.when.weekday = Number(day.value); }); at.append(day);
    }
    const time = node('input', 'board-input'); time.type = 'time'; time.value = plan.when.time; time.setAttribute('aria-label', 'Time'); time.addEventListener('input', () => { plan.when.time = time.value; }); at.append(time);
    parts.push(labelled(plan.when.repeat === 'once' ? 'On' : 'At', at, 'In this computer’s time.'));
    const late = node('label', 'board-schedule-late'), box = node('input'); box.type = 'checkbox'; box.checked = plan.runLate;
    box.addEventListener('change', () => { plan.runLate = box.checked; });
    late.append(box, node('span', '', 'Run late if Codeshi was closed, the computer was asleep or the agent was at its usage limit at that time. Otherwise a missed time waits for you.'));
    parts.push(late);
    // A Flow schedule's runs need a limit: no one may be watching them.
    const flowSays = ({ wrong, none }) => wrong || (none ? 'Fill in at least one box. No one may be watching, so each run needs a limit.' : 'Counted across everything in each run. When it runs out, working cards stop and the rest don’t start.');
    if (flow) parts.push(sharedPanel(() => paintSave(), { get: () => plan.shared, set: value => { plan.shared = value; }, says: flowSays, title: 'A limit for each run' }));
    parts.push(node('p', 'board-note', flow
      ? `Each run is Auto’s, with this workspace’s access as it is now: ${how(board.access)}. ${list ? `If a card is edited or leaves the Plan, that time waits for you instead of running.` : ''} Turning Auto off pauses it until you turn it on and resume it. Agents are told not to push, deploy or publish anything.`
      : `It runs as its own task with this workspace’s access as it is now: ${how(board.access)}. Changing the workspace later doesn’t change it; saving the schedule again does.${card ? ' If the card is edited, it waits for you instead of running.' : ''} The agent is told not to push, deploy or publish anything.`));
    const save = button(plan.id ? 'Save schedule' : 'Schedule', saveSchedule, 'primary-button board-schedule-save');
    const problem = () => { if (!flow) return ''; const read = readShared(plan.shared); return read.wrong || (read.none ? 'Give each run a limit first.' : ''); };
    const paintSave = () => { save.disabled = busy; blockedLook(save, problem()); };
    paintSave();
    const row = node('div', 'board-save-row'); row.append(button('Cancel', leaveSchedule, 'text-link'), save); parts.push(row);
    return parts;
  }
  function saveSchedule() {
    const plan = sdraft; if (!plan) return;
    let flow = null;
    if (plan.flow) { const read = readShared(plan.shared); if (read.wrong || read.none) { refuse(read.wrong || 'Give each run a limit first. No one may be watching it.'); return; } flow = { shared: read.limit }; }
    const time = { repeat: plan.when.repeat, time: plan.when.time, ...(plan.when.repeat === 'once' ? { date: plan.when.date } : {}), ...(plan.when.repeat === 'weekly' ? { weekday: Number(plan.when.weekday) } : {}) };
    const target = plan.target.type === 'prompt' ? { type: 'prompt', text: plan.text, agent: plan.agent, folderId: plan.folderId } : plan.target;
    const named = target.type === 'prompt' || target.type === 'cards';
    act(plan.id ? `/api/board/schedules/${plan.id}/edit` : '/api/board/schedules', { target, when: time, runLate: plan.runLate, ...(named ? { title: plan.title } : {}), ...(flow ? { flow } : {}) }, result => { api.announce(`Scheduled: ${describe(result.schedule.when)}.`); leaveSchedule(); });
  }

  // ---- The Plan's chats (#162)
  // The Plan view shows the Plan chat, never the Workspace chat. The Plan chat is the Plan's own conversation, a task that
  // reads the workspace: asking about the Plan and drafting cards happen there, with what the Workspace chat said carried
  // along (asking().attach). Each card's task is a chat of its own, and the bar above the chat lists them all, so a card's
  // work is one click away. Leaving the Plan view goes back to the chat you were on before.
  let chatTask = null, before = null, chatFailed = false, opening = null;
  const planChatId = () => board?.chat?.taskId || chatTask;
  const onPlanChat = () => { const state = api.getState(); return Boolean(state.taskId && !state.taskDraft && state.taskId === planChatId()); };
  const planThreads = () => new Set([planChatId(), ...cards().map(card => card.taskState?.id)].filter(Boolean));
  const onPlanThread = () => { const state = api.getState(); return Boolean(state.taskId && !state.taskDraft && planThreads().has(state.taskId)); };
  // When the Plan chat can't open, the Plan view keeps the Workspace chat, which then asks and drafts for the Plan as
  // before, and says why. Choosing the Plan chat in the bar tries again.
  const fallback = () => { const state = api.getState(); return Boolean(chatFailed && !state.taskId && !state.taskDraft); };
  const chatHere = () => onPlanChat() || fallback();
  function openChat({ focus = false } = {}) {
    if (!api.getState().projectId) return Promise.resolve();
    opening ||= (async () => {
      const from = era;
      try {
        const result = await api.post('/api/board/chat', {});
        if (from !== era) return;
        if (!result?.task?.id) throw new Error('This version of Codeshi’s server has no Plan chat.');
        chatFailed = false; chatTask = result.task.id; board = own(result.board) || board;
        if (showing && api.getState().taskId !== chatTask) await api.setTask(chatTask);
        drawThreads();
        if (focus) $('message-input')?.focus();
      } catch (error) { if (from === era) { chatFailed = error.message || 'It didn’t answer.'; drawThreads(); drawContext(); } }
      finally { opening = null; }
    })();
    return opening;
  }
  const THREAD_STATE = { running: 'Working', waiting: 'Waiting to start', complete: 'Finished', stopped: 'Stopped', failed: 'Didn’t finish', integrated: 'Merged', kept: 'Kept as a branch', discarded: 'Changes discarded', cancelled: 'Cancelled', blocked: 'Blocked', lost: 'Copy gone', detached: 'Folder removed' };
  function drawThreads() {
    const bar = $('plan-threads'); if (!bar) return;
    const state = api.getState(), current = state.taskDraft ? null : state.taskId, chat = board?.chat;
    // Draft (#191) has the Plan chat. Run lists its cards on the left, so the bar only names the card whose chat this is.
    const shownCard = mode === 'run' && current && current !== planChatId() ? cardOfTask(current) : null;
    const rows = shownCard ? [{ id: current, title: shownCard.title, kind: 'card', status: shownCard.taskState?.id === current ? shownCard.taskState.status : (api.getState().conversation?.parallelTasks || []).find(task => task.id === current)?.status || 'complete', approvals: shownCard.taskState?.id === current ? shownCard.taskState.approvals || 0 : 0, review: shownCard.column === 'review' }]
      : [{ id: planChatId(), title: fallback() ? 'Workspace chat' : 'Plan chat', kind: 'chat', status: chat?.running ? 'running' : 'idle', approvals: chat?.approvals || 0 }];
    const onChat = (!current && fallback()) || (current && current === planChatId());
    emptyState(showing && chatHere());
    const key = JSON.stringify([rows, current, showing, chatFailed, mode]);
    if (bar.dataset.drawn === key) return;
    bar.dataset.drawn = key; bar.hidden = !showing;
    bar.replaceChildren(...rows.map(row => {
      const selected = row.kind === 'chat' ? onChat : row.id === current, item = node('button', `plan-thread ${row.kind}`);
      item.type = 'button'; item.setAttribute('role', 'tab'); item.setAttribute('aria-selected', String(selected)); item.tabIndex = selected ? 0 : -1;
      item.dataset.status = row.status; item.dataset.id = row.id || '';
      const mark = node('span', row.kind === 'chat' ? 'plan-thread-icon' : 'plan-thread-dot'); mark.setAttribute('aria-hidden', 'true');
      if (row.kind === 'chat') mark.append(glyph('M12 3.5l1.9 5.1 5.1 1.9-5.1 1.9L12 17.5l-1.9-5.1L5 10.5l5.1-1.9z'));
      const name = node('span', 'plan-thread-name', row.title);
      item.append(mark, name);
      const said = row.kind === 'chat' ? (fallback() ? `The Plan chat couldn’t open, so this is the Workspace chat. Choose it to try again. ${chatFailed}` : row.status === 'running' ? 'Working' : 'Asks and drafts cards for the Plan') : `${THREAD_STATE[row.status] || row.status}${row.review ? ', waiting for your review' : ''}`;
      if (row.approvals) item.append(node('span', 'plan-thread-badge', String(row.approvals)));
      else if (row.review) item.append(node('span', 'plan-thread-review', 'Needs review'));
      item.title = `${row.title}: ${said}${row.approvals ? `. ${plural(row.approvals, 'approval')} waiting` : ''}`;
      item.setAttribute('aria-label', item.title);
      item.addEventListener('click', () => row.kind === 'chat' ? (chatFailed = false, openChat({ focus: true })) : api.setTask(row.id).then(() => $('message-input')?.focus()).catch(error => api.showNotice(error.message)));
      return item;
    }));
    bar.querySelector('[aria-selected=true]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }
  // An empty Plan chat says what it's for, instead of the Workspace chat's starters. Its words come back on leaving.
  let emptyWords = null;
  function emptyState(plan) {
    const box = $('empty-state'), heading = box?.querySelector('h2'), text = box?.querySelector('p'), starters = box?.querySelector('.starter-prompts');
    if (!heading || !text) return;
    emptyWords ||= { heading: heading.textContent, text: text.textContent };
    heading.textContent = plan ? 'Plan chat' : emptyWords.heading;
    text.textContent = plan ? 'Ask about the Plan and its cards, or describe cards to add or change. It reads the project and what the Workspace chat said, and changes no files.' : emptyWords.text;
    if (starters) starters.hidden = plan;
  }
  // Left and Right move along the bar, as tabs do.
  $('plan-threads')?.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const all = [...$('plan-threads').querySelectorAll('.plan-thread')], at = all.indexOf(document.activeElement);
    if (at < 0) return;
    const next = { ArrowLeft: all[at - 1], ArrowRight: all[at + 1], Home: all[0], End: all.at(-1) }[event.key];
    if (next) { event.preventDefault(); next.focus(); }
  });

  // ---- Asking the chat about the Plan (#162)
  // Every Plan message carries the current Plan and card IDs implicitly. Only the selected card has a visible
  // context chip. One read-only run answers questions or drafts changes for the person to accept.
  let drafting = false, leftOut = { card: null }, replaces = null;
  function setDrafting(value, { focus = true } = {}) {
    if (drafting !== value) { drafting = value; if (!value) replaces = null; contextDrawn = null; drawContext(); }
    if (focus) $('message-input')?.focus();
  }
  const planningPlan = () => { const plan = api.getState().conversation?.orchestrations?.[0]; return plan?.status === 'planning' ? plan : null; };
  // A draft that ended without cards: its reply couldn't be used, the planner didn't finish, or it was stopped. It shows
  // here, where the cards would have been, until you draft again or dismiss it.
  const failedPlan = () => { const plan = api.getState().conversation?.orchestrations?.[0]; return ['unstructured', 'failed', 'interrupted'].includes(plan?.status) && chatHere() ? plan : null; };
  // Questions the planner asked before drafting anything (#162): answered here, then it drafts with the answers.
  const questionsPlan = () => { const plan = api.getState().conversation?.orchestrations?.[0]; return plan?.status === 'questions' && plan.questions?.length && chatHere() ? plan : null; };
  const cannotDraft = () => planningPlan() ? 'An agent is drafting cards now. Wait for it, or stop it, before drafting more.' : window.relayOrchestration?.cannotDraft?.() || '';
  // What the next message takes from the Plan: the Plan's open cards and the card open beside it.
  function asked$() {
    if (!showing || !board || !chatHere()) return null;
    const open = cards().filter(card => !shut(card)).length, card = selected ? cardBy(selected) : null;
    return {
      plan: { count: open, closed: board.closed === true, on: board.closed !== true && open > 0 },
      card: card && !shut(card) ? { id: card.id, title: card.title, on: leftOut.card !== card.id } : null,
    };
  }
  const planIcon = (kind = 'plan') => { const icon = node('span', `plan-context-icon${kind === 'card' ? ' card' : ''}`); icon.setAttribute('aria-hidden', 'true'); return icon; };
  function chip(text, title, on, toggle, what, kind = 'plan') {
    const value = node('span', `plan-context-chip${on ? '' : ' off'}`); value.title = title;
    const name = node('span', 'plan-context-name'); name.append(...(Array.isArray(text) ? text : [text])); value.append(planIcon(kind), name);
    const flip = button(on ? '×' : '+', toggle, 'plan-context-flip'); flip.setAttribute('aria-label', on ? `Don’t send ${what} with this message` : `Send ${what} with this message`);
    value.append(flip); return value;
  }
  let contextDrawn = null;
  function drawContext() {
    const box = $('plan-context'); if (!box) return;
    const now = asked$(), blocked = now ? cannotDraft() : '';
    const key = JSON.stringify([now, drafting, blocked, replaces]);
    if (key === contextDrawn) return;
    contextDrawn = key; box.hidden = !now;
    $('composer')?.classList.toggle('plan-asking', Boolean(now));
    $('composer')?.classList.toggle('plan-drafting', Boolean(now));
    api.renderControls?.();
    if (!now) { box.replaceChildren(); return; }
    const parts = [];
    if (now.plan.closed) { const shutChip = node('span', 'plan-context-chip off'); shutChip.append(planIcon(), node('span', 'plan-context-name', 'Plan closed to agents')); shutChip.title = 'Agents can’t read this Plan, so nothing from it goes with your message. Open it to agents from ⋯ at the top of the Plan.'; parts.push(shutChip); }
    if (now.card) parts.push(chip(now.card.title, now.card.on ? `${now.card.title} — goes with your message, so “this card” means it.` : `${now.card.title} — won’t go with this message.`, now.card.on, () => { leftOut.card = leftOut.card === now.card.id ? null : now.card.id; drawContext(); }, `“${now.card.title}”`, 'card'));
    // Drafting with your answers to the planner's questions replaces that draft once the new one arrives.
    if (drafting && replaces) { const redo = node('span', 'plan-context-chip plan-context-redraft'); redo.append(planIcon(), node('span', 'plan-context-name', 'Redrafts the plan with your answers')); const undo = button('×', () => { replaces = null; contextDrawn = null; drawContext(); }, 'plan-context-flip'); undo.setAttribute('aria-label', 'Draft new cards instead of redrafting'); redo.append(undo); parts.push(redo); }
    const chips = node('div', 'plan-context-chips'); chips.append(...parts);
    const row = node('div', 'plan-context-row'); row.append(chips);
    box.replaceChildren(...(parts.length ? [row] : []));
    // Why drafting can't start now.
    if (blocked) { const why = node('p', 'plan-context-note plan-context-blocked', blocked); why.setAttribute('role', 'status'); box.append(why); }
    box.hidden = !box.children.length;
  }
  // At Send: null outside the Plan view; otherwise whether Send drafts cards, why it can't, and attach() for the Plan's text.
  function asking() {
    const now = asked$(); if (!now) return null;
    return {
      draft: true, blocked: cannotDraft(), replaces,
      // The Plan and the card as attachments; the open card is named at the top of the Plan's text rather than sent twice.
      async attach() {
        const ids = [];
        // Card IDs let the agent propose precise revisions instead of recreating existing cards.
        const ask = { draft: true };
        if (now.plan.on) ids.push((await api.post('/api/board/attach', now.card?.on ? { focus: now.card.id, ...ask } : ask)).attachment);
        else if (now.card?.on) ids.push((await api.post('/api/board/attach', { cardId: now.card.id, ...ask })).attachment);
        // What the Workspace chat said since the Plan chat last heard goes too, so it answers with the workspace's context.
        // It helps but isn't needed, so the message still goes without it.
        if (onPlanChat()) { try { const context = await api.post('/api/board/workspace-context', {}); if (context?.attachment?.id) ids.unshift(context.attachment); } catch { /* Sent without it. */ } }
        return ids.map(meta => meta.id);
      },
      // Once sent, the next message takes the current Plan and selected card again.
      sent() { leftOut = { card: null }; if (drafting) { drafting = false; replaces = null; api.announce('Drafting cards. They’ll appear on the Plan for you to accept or discard.'); } contextDrawn = null; drawContext(); },
    };
  }

  // The title bar's own spot for the card's actions, made once beside the Close button.
  function headActions() {
    let bar = $('board-drawer-actions');
    if (!bar) { bar = node('div', 'board-head-actions'); bar.id = 'board-drawer-actions'; { const close = $('board-drawer-close'); close.parentNode.insertBefore(bar, close); } }
    return bar;
  }
  // After this card: the cards that wait for it, each opens on a click, and the two ways to add one, Suggest next with an
  // agent or Add next by hand. Suggest's confirmation opens here, under its button.
  function afterPanel(card, followUps) {
    const box = node('section', 'board-after'), head = node('div', 'board-subtasks-head'), after = cards().filter(other => other.dependsOn?.includes(card.id));
    box.setAttribute('aria-label', 'After this card');
    head.append(node('h4', 'board-field-label', after.length ? `After this card · ${after.length}` : 'After this card'));
    if (followUps?.children.length) { followUps.className = 'board-subtasks-tools'; for (const item of followUps.children) { const label = item.textContent; item.classList.add('board-head-button'); item.replaceChildren(glyph(ACTION_ICONS[label]), node('span', '', label)); } head.append(followUps); }
    box.append(head);
    if (after.length) {
      const list = node('ul', 'board-wait-list board-after-list');
      list.append(...after.map(other => {
        const row = node('li'), open = button('', () => select(other.id), 'board-wait board-after-card');
        if (other.role && other.role !== 'builder') { const role = node('span', 'orchestration-step-role', ROLE[other.role] || other.role); role.dataset.role = other.role; open.append(role); }
        const name = node('span', 'board-wait-title', other.title); name.title = other.title;
        open.append(name, node('span', 'board-wait-column', other.draft ? 'Draft' : COLUMNS.find(([id]) => id === other.column)[1]));
        open.setAttribute('aria-label', `Open “${other.title}”`);
        row.append(open); return row;
      }));
      box.append(list);
    } else box.append(node('p', 'board-field-note', 'No card waits for this one yet. Suggest next has an agent draft follow-ups; Add next writes one yourself.'));
    box.append(...suggestPanel(card));
    return [box];
  }
  function renderDrawer() {
    const aside = $('board-drawer'), body = $('board-drawer-body');
    // A card opens as a dialog over the Plan, with a backdrop that closes it; Run and Schedules stay beside the board.
    const shade = $('board-card-shade') || { hidden: true };
    if (!selected || (!['new', 'run', 'schedules', 'schedule'].includes(selected) && !cardBy(selected))) { aside.hidden = true; shade.hidden = true; aside.classList.remove('board-card-dialog'); headActions().replaceChildren(); body.replaceChildren(); drawn = null; if (selected && !cardBy(selected)) { selected = null; draft = null; } return; }
    aside.hidden = false;
    const asCard = !['run', 'schedules', 'schedule'].includes(selected);
    if (!asCard) headActions().replaceChildren();
    aside.classList.toggle('board-card-dialog', asCard); shade.hidden = !asCard;
    if (asCard) { aside.setAttribute('role', 'dialog'); aside.setAttribute('aria-modal', 'true'); } else { aside.removeAttribute('role'); aside.removeAttribute('aria-modal'); }
    const card = cardBy(selected);
    // An untouched draft follows the card when it changes elsewhere; one you're editing waits for Save.
    if (card && draft && !dirty() && draft.revision !== card.revision) draft = editable(card);
    // A schedule being written is drawn again only when its kind of time changes, so typing keeps its place.
    if (card) readComments(card.id);
    if (busy) aside.setAttribute('aria-busy', 'true'); else aside.removeAttribute('aria-busy');
    const key = JSON.stringify([selected, testsSeen, card && [card.column, card.revision, card.reason, card.taskState, card.result, card.updates, card.acceptedAt, card.attempts?.length, card.labels, card.checks, card.commentCount, card.agentComments, card.draft, card.auto, card.routingMode, card.group, card.split, card.subtasks, card.splitting, card.subtasksPaused, card.closed, cards().filter(other => other.dependsOn?.includes(card.id)).map(other => [other.id, other.title, other.column, other.role]), subEdit?.cardId === card.id ? [subEdit.id, subEdit.tier, subEdit.agent] : null, threads.get(card.id)?.length ?? null, schedulesOf(card)], suggestConfirm, board?.suggest, board?.closed, cards().length >= (board?.limits?.cards || 300), selected === 'run' ? [...picked] : null, selected === 'run' ? cards().map(item => [item.id, item.column, item.agent?.provider, item.dependsOn]) : null, selected === 'schedules' ? schedules() : null, selected === 'schedule' ? [sdraft?.id, sdraft?.when.repeat, sdraft?.target] : null, busy, busyAction]);
    if (key === drawn) { refreshSave(); return; }
    drawn = key;
    if (selected === 'run') { $('board-drawer-title').textContent = 'Run Ready cards'; body.replaceChildren(...runPanel()); return; }
    if (selected === 'schedules') { $('board-drawer-title').textContent = 'Schedules'; body.replaceChildren(...schedulesPanel()); return; }
    if (selected === 'schedule') { if (!sdraft) { selected = 'schedules'; drawn = null; renderDrawer(); return; } $('board-drawer-title').textContent = sdraft.id ? 'Edit schedule' : 'New schedule'; body.replaceChildren(...scheduleForm()); return; }
    // A card that has run names who is on it or did it, which a handoff can make another agent than the one chosen (#97).
    const did = selected !== 'new' && !card.draft && ['doing', 'review', 'done'].includes(card.column) ? whoOf(card) : null;
    $('board-drawer-title').textContent = selected === 'new' ? `New card · ${COLUMNS.find(([id]) => id === draft.column)[1]}` : `${card.draft ? draftWord(card) : COLUMNS.find(([id]) => id === card.column)[1]}${did?.provider && did.provider !== 'auto' ? ` · ${did.short || did.text}` : card.agent ? ` · ${AGENT[card.agent.provider]}` : card.auto ? ` · ${modeName(card)}` : ''}`;
    // Someone writing a comment keeps their place when the drawer is drawn again.
    const writing = ['board-comment-input', 'board-comment-send'].some(name => document.activeElement?.classList?.contains(name)) && body.contains(document.activeElement);
    const fields$ = editor(card), part = name => fields$.filter(item => item.dataset.slot === name);
    const main = node('div', 'board-card-main'), side = node('div', 'board-card-side');
    // Wide: where it stands, what it says, its subtasks, what done means, then the talk about it. Narrow: what to do
    // with it now, who does it and what it waits for, then the sorting that's only for you.
    // Like a desktop editor: what to do with the card sits in the title bar, the action that moves it on at the far right
    // beside Close, and the column on the right holds its settings. Remove, Move to Backlog and Save sit in the bar under it.
    const bar = headActions(); bar.replaceChildren();
    const footActions = [];
    let followUps = null;
    if (card) {
      const box = actions(card), primary = box.querySelector('.board-actions-main'), more = box.querySelector('.board-actions-more');
      followUps = box.querySelector('.board-actions-next');
      for (const item of [...(more?.children || [])]) {
        item.classList.remove('board-action-row');
        if (item.classList.contains('board-remove') || item.textContent === 'Move to Backlog' || item.dataset.foot === '1') { item.classList.add('text-link', 'board-foot-action'); if (item.classList.contains('board-remove')) item.classList.add('board-foot-remove'); footActions.push(item); continue; }
        item.classList.add('secondary-button', 'board-head-button');
        bar.append(item);
      }
      if (primary) bar.append(...primary.children);
    }
    // A finished card reads as its title, then its result, then what it was asked, folded away: the result is what you came
    // for, and it can't be taken for another card's.
    const head = part('main').slice(0, locked$(card) ? 3 : 2), finished = Boolean(card?.result && ['review', 'done'].includes(card.column));
    if (finished) {
      const [title, notes, ...others] = head, asked = node('details', 'board-asked');
      asked.append(node('summary', '', 'What it was asked'), ...(notes ? [notes] : []));
      main.append(...part('lead'), ...(title ? [title] : []), ...status(card), asked, ...others);
    } else main.append(...(card ? status(card) : []), ...(card?.column === 'ready' && !card.draft ? testOffer([card]) : []), ...part('lead'), ...head);
    main.append(...(card ? subtasksPanel(card) : []), ...part('main').slice(locked$(card) ? 3 : 2), ...(card ? afterPanel(card, followUps) : []), ...(card ? [...commentsPanel(card), ...history(card)] : []));
    side.append(...part('side'), ...(card ? cardSchedules(card) : []));
    const columns = node('div', 'board-card-columns'); columns.append(main, side);
    body.replaceChildren(columns, ...part('foot'));
    if (footActions.length) body.querySelector('.board-save-row')?.prepend(...footActions.sort((a, b) => b.classList.contains('board-remove') - a.classList.contains('board-remove')), node('span', 'board-save-spacer'));
    if (writing) { const box = body.querySelector('.board-comment-input'); box?.focus(); box?.setSelectionRange?.(box.value.length, box.value.length); }
    refreshSave();
  }
  const locked$ = card => card?.column === 'doing';
  // While a card or a panel is open, why something didn't happen shows in it, under its buttons, rather than above the Plan
  // where the open card hides it from view.
  function showError() {
    const aside = $('board-drawer'), open = Boolean(aside && !aside.hidden);
    let inner = $('board-drawer-error');
    if (!inner && aside) { inner = node('p', 'board-error board-drawer-error'); inner.id = 'board-drawer-error'; inner.setAttribute('role', 'alert'); inner.hidden = true; aside.insertBefore(inner, $('board-drawer-body')); }
    if (inner) { inner.textContent = open ? failure : ''; inner.hidden = !open || !failure; }
    $('board-error').textContent = open ? '' : failure; $('board-error').hidden = open || !failure;
  }

  // ---- Drafts (#162)
  // A banner for each plan an agent drafted: who drafted it, its summary, the questions it couldn't answer, and Accept all
  // or Discard all. Each card can also be opened, edited and accepted on its own.
  function undoNoticeRow() {
    if (!draftNotice) return null;
    const { text: msg, entry } = draftNotice;
    const row = node('section', 'board-draft-batch board-draft-undo'), text = node('div', 'board-draft-text'), actions$ = node('div', 'board-draft-actions');
    row.setAttribute('aria-label', 'Draft change');
    text.append(node('p', 'board-draft-lead', msg), node('p', 'board-draft-note', 'Undo to restore it, or press ⌘Z.'));
    const dismiss = button('Dismiss', () => { draftNotice = null; render(); }, 'text-link');
    const undo = busyButton(button('Undo', async () => {
      if (undos.at(-1) === entry) { await step(undos, redos); return; }
      if (await entry.undo()) { const idx = undos.lastIndexOf(entry); if (idx >= 0) undos.splice(idx, 1); redos.push(entry); api.announce(`Undone: ${entry.label}.`); refreshTools(); }
    }, 'secondary-button'), 'draft-undo', 'Undoing…');
    dismiss.disabled = busy;
    actions$.append(dismiss, undo);
    row.append(text, actions$);
    return row;
  }
  function drawDrafts() {
    const box = $('board-drafts'); if (!box) return;
    const batches = new Map();
    for (const card of cards().filter(item => item.draft)) { const id = card.draft.batch?.id || 'own'; if (!batches.has(id)) batches.set(id, []); batches.get(id).push(card); }
    // An update or Suggest next that asked before drafting shows its questions here, to answer.
    const planning = planningPlan(), suggest = board?.suggest, nextAsks = suggestAsks(suggest), suggestShown = suggest && (['running', 'failed', 'interrupted'].includes(suggest.status) || (suggest.kind === 'update' && suggest.status === 'complete' && !suggest.cards?.length) || nextAsks) ? suggest : null;
    const failed = failedPlan(), asking = questionsPlan();
    const updateAsks = suggest?.kind === 'update' && suggest.status === 'complete' && !suggest.cards?.length && suggest.questions?.length ? suggest : null;
    if (sent && !draftingNow() && Date.now() - sent.at > 4000) sent = null;
    const splits = needingSplit().map(card => card.id);
    const splitsShown = (board?.splits || []).filter(item => ['running', 'failed', 'interrupted'].includes(item.status));
    const key = JSON.stringify([...batches].map(([id, list]) => [id, list.map(card => [card.id, card.draft.notes?.length || 0])]).concat([busy, busyAction, planning?.id || null, failed ? [failed.id, failed.status, failed.summary] : null, suggestShown, asking ? [asking.id, asking.questions] : null, sent ? [sent.id, draftingNow()] : null, draftNotice?.text || null, splits, splitsShown, splitAsk ? [splitAsk.ids, splitAsk.who] : null, cannotDraft()]));
    const none = !batches.size && !planning && !failed && !suggestShown && !asking && !draftNotice && !splits.length && !splitsShown.length;
    if (box.hidden !== none) box.hidden = none;
    if (box.dataset.drawn === key) return;
    box.dataset.drawn = key;
    // While the planner or Suggest next works, a line says so, with Stop; failed/interrupted offers Dismiss.
    const working = [];
    if (planning) {
      const row = node('section', 'board-draft-batch board-draft-planning'), text = node('div', 'board-draft-text'), actions$ = node('div', 'board-draft-actions');
      row.setAttribute('aria-label', 'Drafting cards');
      const withAnswers = sent && sent.kind !== 'update';
      text.append(node('p', 'board-draft-lead', `Drafting cards${planning.documents?.length ? ` from ${listNames(planning.documents)}` : ''}${withAnswers ? ' with your answers' : ''}…`), node('p', 'board-draft-note', 'They’ll appear here to accept or discard. The planner’s progress shows in the Plan chat.'));
      if (withAnswers) text.append(sentList(sent));
      const stop = button('Stop', () => api.stopRun?.(), 'secondary-button'); stop.setAttribute('aria-label', 'Stop drafting cards');
      actions$.append(stop); row.append(text, actions$); working.push(row);
    }
    if (failed) {
      const row = node('section', 'board-draft-batch board-suggest-trouble'), text = node('div', 'board-draft-text'), actions$ = node('div', 'board-draft-actions');
      const who = AGENT[failed.planner?.provider] || 'The agent', stopped = failed.status === 'interrupted';
      row.setAttribute('aria-label', stopped ? 'Drafting stopped' : 'Drafting cards didn’t work');
      const goal = (failed.goal || '').trim().split('\n')[0], lead = stopped ? 'Drafting stopped. No cards were added.' : `${who}’s draft couldn’t be used. No cards were added.`;
      text.append(node('p', 'board-draft-lead', lead), node('p', 'board-draft-note', [goal ? `For “${goal.length > 120 ? `${goal.slice(0, 119).trimEnd()}…` : goal}”.` : '', failed.summary || ''].filter(Boolean).join(' ')));
      const dismiss = button('Dismiss', () => window.relayOrchestration?.dismiss?.(), 'secondary-button');
      const again = button('Draft again', () => window.relayOrchestration?.again?.(), 'primary-button');
      dismiss.disabled = busy; again.disabled = busy || Boolean(cannotDraft());
      if (again.disabled && cannotDraft()) again.title = cannotDraft();
      actions$.append(dismiss, again); row.append(text, actions$); working.push(row);
    }
    if (suggestShown) {
      const isRun = suggestShown.status === 'running';
      const row = node('section', `board-draft-batch ${isRun ? 'board-draft-planning board-suggest-running' : 'board-suggest-trouble'}`), text = node('div', 'board-draft-text'), actions$ = node('div', 'board-draft-actions');
      row.setAttribute('aria-label', isRun ? 'Suggesting next cards' : 'Suggestions did not finish');
      const who = [AGENT[suggestShown.provider] || suggestShown.provider, suggestShown.model, suggestShown.phase && suggestShown.phase !== 'starting' ? suggestShown.phase : 'reading the project', suggestShown.toolCount ? plural(suggestShown.toolCount, 'tool call') : ''].filter(Boolean).join(' · ');
      const splitting = suggestShown.kind === 'split', updating = suggestShown.kind === 'update';
      if ((updating && suggestShown.status === 'complete' && updateAsks) || nextAsks) {
        row.className = 'board-draft-batch board-draft-plan board-draft-asking'; row.setAttribute('aria-label', updating ? 'Questions before updating the Plan' : 'Questions before suggesting cards');
        const lead = node('p', 'board-draft-lead'), who = AGENT[suggestShown.provider] || 'The agent';
        lead.append(glyph(ICONS.smart), node('span', '', `${who} has ${plural(suggestShown.questions.length, 'question')} before it ${updating ? 'updates the Plan from' : 'suggests cards after'} “${suggestShown.cardTitle}”`));
        if (suggestShown.model) lead.append(node('span', 'board-draft-by', modelLabel(suggestShown.provider, suggestShown.model)));
        text.append(lead);
        if (suggestShown.summary) text.append(node('p', 'board-draft-summary', suggestShown.summary));
        text.append(node('p', 'board-draft-note', updating ? 'No changes drafted yet. It drafts once you answer, so nothing is drafted twice.' : 'No cards suggested yet. It suggests them once you answer, so nothing is drafted twice.'));
        const dismiss = button('Dismiss', () => act('/api/board/suggest/dismiss', {}, () => api.announce('Dismissed.')), 'secondary-button'); dismiss.disabled = busy;
        actions$.append(dismiss);
        const head = node('div', 'board-draft-head'); head.append(text, actions$); row.append(head);
        row.append(questionsPanel({ id: suggestShown.id, kind: updating ? 'update-ask' : 'suggest-ask', cardId: suggestShown.cardId, cardTitle: suggestShown.cardTitle, provider: suggestShown.provider, questions: suggestShown.questions }, who));
        working.push(row);
      } else if (updating && suggestShown.status === 'complete') {
        row.className = 'board-draft-batch board-update-none'; row.setAttribute('aria-label', 'The Plan needs no changes');
        text.append(node('p', 'board-draft-lead', `“${suggestShown.cardTitle}” found nothing that changes the Plan.`), node('p', 'board-draft-note', `${suggestShown.summary || ''}${suggestShown.questions?.length ? ` ${plural(suggestShown.questions.length, 'question')} left for you on the card.` : ''}`.trim()));
        const dismiss = button('Dismiss', () => act('/api/board/suggest/dismiss', {}, () => api.announce('Dismissed.')), 'secondary-button'); dismiss.disabled = busy;
        actions$.append(dismiss);
      } else if (isRun) {
        // Your answers show while it works with them. A suggestion says it has them even after a reload; this window lists them.
        const listing = !splitting && sent?.kind === (updating ? 'update' : 'suggest'), withAnswers = updating ? listing : !splitting && Boolean(suggestShown.answered);
        text.append(node('p', 'board-draft-lead', splitting ? `Splitting ${suggestShown.cardIds?.length > 1 ? plural(suggestShown.cardIds.length, 'card') : `“${suggestShown.cardTitle}”`} into subtasks…` : updating ? `Updating the Plan from what “${suggestShown.cardTitle}” found${withAnswers ? ', with your answers' : ''}…` : `Suggesting next cards after “${suggestShown.cardTitle}”${withAnswers ? ', with your answers' : ''}…`), node('p', 'board-draft-note', `${who}. ${splitting ? 'The subtasks appear on each card for you to review.' : updating ? 'The changes will appear here as a draft to accept or discard.' : 'Suggested cards will appear here as drafts.'}`));
        if (listing && withAnswers) text.append(sentList(sent));
        const stop = button('Stop', () => act('/api/board/suggest/stop', {}, () => api.announce('Stopping suggestions.')), 'secondary-button'); stop.setAttribute('aria-label', 'Stop suggesting cards'); stop.disabled = busy;
        actions$.append(stop);
      } else {
        text.append(node('p', 'board-draft-lead', splitting ? (suggestShown.status === 'interrupted' ? 'Stopped splitting.' : 'Couldn’t split the cards.') : updating ? (suggestShown.status === 'interrupted' ? `Stopped updating the Plan from “${suggestShown.cardTitle}”.` : `Couldn’t update the Plan from “${suggestShown.cardTitle}”.`) : suggestShown.status === 'interrupted' ? `Stopped suggesting after “${suggestShown.cardTitle}”.` : `Couldn’t suggest cards after “${suggestShown.cardTitle}”.`), node('p', 'board-draft-note', suggestShown.summary || 'Try again when ready.'));
        const dismiss = button('Dismiss', () => act('/api/board/suggest/dismiss', {}, () => api.announce('Dismissed.')), 'secondary-button'); dismiss.disabled = busy;
        actions$.append(dismiss);
      }
      if (!working.includes(row)) { row.append(text, actions$); working.push(row); }
    }
    // Each split run has its own line, with its own Stop, or Dismiss once it has failed or been stopped.
    for (const split of splitsShown) {
      const isRun = split.status === 'running', row = node('section', `board-draft-batch ${isRun ? 'board-draft-planning board-suggest-running' : 'board-suggest-trouble'}`), text = node('div', 'board-draft-text'), actions$ = node('div', 'board-draft-actions');
      const what = split.cardIds?.length > 1 ? plural(split.cardIds.length, 'card') : `“${split.cardTitle}”`;
      row.setAttribute('aria-label', isRun ? `Splitting ${what}` : 'A split did not finish');
      if (isRun) {
        const who = [AGENT[split.provider] || split.provider, split.model ? modelLabel(split.provider, split.model) : '', split.phase && split.phase !== 'starting' ? split.phase : 'reading the project', split.toolCount ? plural(split.toolCount, 'tool call') : ''].filter(Boolean).join(' · ');
        text.append(node('p', 'board-draft-lead', `Splitting ${what} into subtasks…`), node('p', 'board-draft-note', `${who}. The subtasks appear on each card for you to review.`));
        const stop = button('Stop', () => act('/api/board/suggest/stop', { id: split.id }, () => api.announce('Stopping the split.')), 'secondary-button'); stop.setAttribute('aria-label', `Stop splitting ${what}`); stop.disabled = busy;
        actions$.append(stop);
      } else {
        text.append(node('p', 'board-draft-lead', split.status === 'interrupted' ? `Stopped splitting ${what}.` : `Couldn’t split ${what}.`), node('p', 'board-draft-note', split.summary || 'Try again when ready.'));
        const dismiss = button('Dismiss', () => act('/api/board/suggest/dismiss', { id: split.id }, () => api.announce('Dismissed.')), 'secondary-button'); dismiss.disabled = busy;
        actions$.append(dismiss);
      }
      row.append(text, actions$); working.push(row);
    }
    // The planner asked before drafting: its questions, answered here, and nothing on the Plan yet.
    if (asking) {
      const row = node('section', 'board-draft-batch board-draft-plan board-draft-asking'), text = node('div', 'board-draft-text'), actions$ = node('div', 'board-draft-actions');
      const who = AGENT[asking.planner?.provider] || 'The agent';
      row.setAttribute('aria-label', 'Questions before drafting');
      const lead = node('p', 'board-draft-lead'); lead.append(glyph(ICONS.smart), node('span', '', `${who} has ${plural(asking.questions.length, 'question')} before it drafts`));
      if (asking.planner?.model) lead.append(node('span', 'board-draft-by', modelLabel(asking.planner.provider, asking.planner.model)));
      text.append(lead);
      if (asking.summary) text.append(node('p', 'board-draft-summary', asking.summary));
      text.append(node('p', 'board-draft-note', 'No cards yet. It drafts once you answer, so nothing is drafted twice.'));
      const dismiss = button('Dismiss', () => window.relayOrchestration?.dismissQuestions?.(), 'secondary-button'); dismiss.disabled = busy;
      actions$.append(dismiss);
      const head = node('div', 'board-draft-head'); head.append(text, actions$); row.append(head);
      row.append(questionsPanel({ id: asking.id, kind: 'ask', goal: asking.goal, documents: asking.documents, questions: asking.questions }, who));
      working.push(row);
    }
    const noticeRow = undoNoticeRow();
    if (noticeRow) working.push(noticeRow);
    box.replaceChildren(...working, ...[...batches].map(([, list]) => {
      const first = list[0], batch = first.draft.batch || {}, by = first.draft.by?.kind === 'agent' ? AGENT[first.draft.by.provider] || first.draft.by.provider : 'You';
      const model = first.draft.by?.model ? modelLabel(first.draft.by.provider, first.draft.by.model) : '';
      const row = node('section', 'board-draft-batch board-draft-plan'), text = node('div', 'board-draft-text');
      row.setAttribute('aria-label', `Drafted cards from ${by}`);
      // A draft can change the Plan as well as add to it: new cards, changed cards and cards to remove or merge.
      const fresh = list.filter(card => draftKind(card) === 'new').length, changing = list.filter(card => draftKind(card) === 'change').length, removing = list.length - fresh - changing;
      const verb = batch.kind === 'suggest' && batch.cardTitle ? `suggested ${plural(list.length, 'card')} after “${batch.cardTitle}”`
        : batch.kind === 'update' && batch.cardTitle ? `updated the Plan from what “${batch.cardTitle}” found: ${listed([fresh ? plural(fresh, 'new card') : '', changing ? `${plural(changing, 'card')} changed` : '', removing ? `${plural(removing, 'card')} to remove` : ''].filter(Boolean))}`
        : changing || removing ? listed([fresh ? `drafted ${plural(fresh, 'new card')}` : '', changing ? `changed ${plural(changing, 'card')}` : '', removing ? `would remove ${plural(removing, 'card')}` : ''].filter(Boolean))
        : `drafted ${plural(list.filter(card => card.createdBy !== 'codeshi').length, 'card')}${list.some(card => card.createdBy === 'codeshi') ? ', and Codeshi added a review of the whole result' : ''}`;
      const lead = node('p', 'board-draft-lead'); lead.append(glyph(ICONS.smart), node('span', '', `${by} ${verb}`));
      if (model) lead.append(node('span', 'board-draft-by', model));
      text.append(lead);
      if (batch.summary) {
        const summary = node('p', `board-draft-summary${openSummaries.has(batch.id) ? ' open' : ''}`, batch.summary);
        text.append(summary);
        if (batch.summary.length > 220) { const more = button(openSummaries.has(batch.id) ? 'Less' : 'More', () => { if (openSummaries.has(batch.id)) openSummaries.delete(batch.id); else openSummaries.add(batch.id); box.dataset.drawn = ''; drawDrafts(); }, 'text-link board-draft-more'); text.append(more); }
      }
      // Changes the plan asked for that weren't made, such as to a card that's already running.
      if (batch.left?.length) text.append(node('p', 'board-draft-left', `Left out: ${batch.left.join(' ')}`));
      const noted = list.filter(card => card.draft.notes?.length).length, facts = [];
      if (batch.documents?.length) facts.push(`Planned from ${listNames(batch.documents)}`);
      facts.push('Nothing runs until you accept');
      if (noted) facts.push(`Plan checks noted something on ${plural(noted, 'card')}`);
      text.append(node('p', 'board-draft-note', `${facts.join(' · ')}.`));
      const ids = list.map(card => card.id), actions$ = node('div', 'board-draft-actions');
      const revises = Boolean(changing || removing);
      const batchKey = batch.id || ids.join(',');
      const accept = busyButton(button(revises ? (list.length === 1 ? 'Accept the change' : 'Accept all changes') : `Accept ${list.length === 1 ? '' : 'all '}${plural(list.length, 'card')}`, () => draftAction('accept', ids, revises ? 'Changes accepted.' : `${plural(list.length, 'card')} accepted.`, undefined, `draft-accept-batch:${batchKey}`), 'primary-button'), `draft-accept-batch:${batchKey}`, 'Accepting…');
      const ask = revises ? `Discard this draft? ${listed([fresh ? `${plural(fresh, 'new card')} ${fresh === 1 ? 'is' : 'are'} removed` : '', changing ? `${plural(changing, 'changed card')} ${changing === 1 ? 'goes' : 'go'} back to how ${changing === 1 ? 'it was' : 'they were'}` : '', removing ? `${plural(removing, 'card')} marked to remove ${removing === 1 ? 'stays' : 'stay'}` : ''].filter(Boolean))}.` : `Discard ${plural(list.length, 'drafted card')}?`;
      const discard = busyButton(button('Discard', () => { if (window.confirm(ask)) draftAction('discard', ids, 'Drafts discarded.', () => { if (ids.includes(selected) && list.find(card => card.id === selected && draftKind(card) === 'new')) { selected = null; draft = null; } }, `draft-discard-batch:${batchKey}`); }, 'secondary-button'), `draft-discard-batch:${batchKey}`, 'Discarding…');
      if (redrafting(batch.id)) accept.disabled = discard.disabled = true;
      if (redrafting(batch.id)) accept.title = discard.title = 'It’s redrafting this with your answers. Wait for it, or stop it.';
      actions$.append(discard, accept);
      // The banner folds to one line, to give the cards the room; the questions stay a click away.
      const folded = foldedBatches.has(batch.id), fold = button(folded ? (batch.questions?.length ? `Show ${plural(batch.questions.length, 'question')}` : 'Show details') : 'Hide', () => { if (foldedBatches.has(batch.id)) foldedBatches.delete(batch.id); else foldedBatches.add(batch.id); box.dataset.drawn = ''; drawDrafts(); }, 'text-link board-draft-fold');
      fold.setAttribute('aria-expanded', String(!folded));
      actions$.prepend(fold);
      if (folded) { row.classList.add('folded'); for (const extra of text.querySelectorAll(':scope > :not(.board-draft-lead)')) extra.remove(); }
      const head = node('div', 'board-draft-head'); head.append(text, actions$);
      row.append(head);
      if (batch.questions?.length && !folded) row.append(questionsPanel(batch, by));
      return row;
    }), ...splitRows());
  }
  // The planner's questions (#162), each with the answers it offers and your own. Asked before drafting (kind ask,
  // update-ask or suggest-ask), answering drafts the plan; asked with a draft, it redrafts and the new draft replaces this
  // one. Your answers stay chosen while it works, and the draft they answer can't be accepted or discarded until it's done.
  let answers = new Map(), openSummaries = new Set(), foldedBatches = new Set();
  const draftingNow = () => Boolean(planningPlan() || board?.suggest?.status === 'running');
  const redrafting = id => Boolean(sent?.id === id && draftingNow());
  function sentList(entry) {
    const list = node('ol', 'board-questions-sent'); list.setAttribute('aria-label', 'Your answers');
    list.append(...entry.pairs.map(pair => { const row = node('li'); row.append(node('span', 'board-questions-sent-q', pair.question), node('span', 'board-questions-sent-a', pair.answer)); return row; }));
    return list;
  }
  const questionOf = item => typeof item === 'string' ? { question: item, options: [] } : { question: item?.question || '', options: item?.options || [] };
  function questionsPanel(batch, by) {
    const list = batch.questions.map(questionOf), mine = answers.get(batch.id) || list.map(() => ({ pick: null, own: '' }));
    answers.set(batch.id, mine);
    const next = batch.kind === 'suggest-ask', before = batch.kind === 'ask' || batch.kind === 'update-ask' || next, locked = redrafting(batch.id);
    const panel = node('div', 'board-questions'); panel.setAttribute('role', 'group'); panel.setAttribute('aria-label', `${by}’s questions`);
    const head = node('div', 'board-questions-head');
    if (!before) { head.append(node('span', 'board-questions-title', `${by} has ${plural(list.length, 'question')}`), node('span', 'board-questions-note', 'Answer them to redraft the plan, or accept it as it is.')); panel.append(head); }
    const verb = batch.kind === 'ask' ? 'Draft the plan' : batch.kind === 'update-ask' ? 'Update the Plan' : next ? 'Suggest cards' : 'Update the plan';
    const send = button(verb, () => redraft(batch, list, send), 'primary-button board-questions-send');
    const answered = () => mine.filter(item => item.pick !== null || item.own.trim()).length;
    const why = node('span', 'board-questions-note'); why.setAttribute('role', 'status');
    // A draft from a card's Update the Plan goes back to that update, beside the chat, and Suggest next's questions go
    // back to that suggestion; any other goes through the chat.
    const update = batch.kind === 'update' || batch.kind === 'update-ask';
    const blocked = () => {
      if (!update && !next) return cannotDraft();
      if (board?.suggest?.status === 'running') return 'Wait for the agent working on the Plan to finish, or stop it first.';
      const card = cardBy(batch.cardId);
      if (!card) return `“${batch.cardTitle || 'The card'}” is no longer on the Plan.`;
      if (next && shut(card)) return 'Closed to agents. Open it to agents before suggesting next cards.';
      return '';
    };
    const sync = () => {
      if (locked) { why.textContent = ''; send.disabled = true; send.textContent = before ? 'Drafting with your answers…' : 'Redrafting with your answers…'; send.title = 'It’s working with your answers. Its progress shows above.'; return; }
      const count = answered(), no = blocked(); why.textContent = count ? (no || (busy ? 'Another change is saving. One moment.' : '')) : ''; send.disabled = busy || !count || Boolean(no); send.textContent = count && count < list.length ? `${verb} with ${count} of ${list.length}` : verb;
      send.title = no || (!count ? 'Answer at least one question first.' : batch.kind === 'ask' ? 'Send your answers through the Plan chat. The agent drafts the plan with them.' : batch.kind === 'update-ask' ? `One read-only run drafts the update from what “${batch.cardTitle}” found, with your answers.` : next ? `One read-only run, with the same agent, suggests the cards after “${batch.cardTitle}” with your answers.` : update ? `One read-only run updates the Plan again from what “${batch.cardTitle}” found, with your answers, replacing this draft.` : 'Send your answers through the chat. The agent redrafts the plan, replacing this draft.');
    };
    list.forEach((item, index) => {
      const field = node('fieldset', 'board-question'), legend = node('legend', 'board-question-text');
      legend.append(node('span', 'board-question-number', `${index + 1}`), node('span', '', item.question));
      field.append(legend);
      const choices = node('div', 'board-question-choices'), name = `board-q-${batch.id}-${index}`;
      const own = node('input', 'board-input board-question-own'); own.type = 'text'; own.maxLength = 300; own.value = mine[index].own; own.placeholder = 'Your answer'; own.readOnly = locked; own.setAttribute('aria-label', `Your own answer to question ${index + 1}`);
      item.options.forEach((option, at) => {
        const label = node('label', 'board-question-choice'), radio = node('input'); radio.type = 'radio'; radio.name = name; radio.checked = mine[index].pick === at; radio.disabled = locked;
        radio.addEventListener('change', () => { mine[index].pick = at; mine[index].own = ''; own.value = ''; own.hidden = item.options.length > 0; sync(); });
        label.append(radio, node('span', '', option));
        if (at === 0) label.append(node('span', 'board-question-recommended', 'Recommended'));
        choices.append(label);
      });
      own.addEventListener('input', () => { mine[index].own = own.value; sync(); });
      own.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.isComposing && !send.disabled) { event.preventDefault(); send.click(); } });
      if (item.options.length) {
        // Your own answer is one more choice, which opens a box to write it.
        const other = node('label', 'board-question-choice'), radio = node('input'); radio.type = 'radio'; radio.name = name; radio.checked = Boolean(mine[index].own); radio.disabled = locked;
        own.hidden = !mine[index].own;
        radio.addEventListener('change', () => { mine[index].pick = null; own.hidden = false; own.focus(); sync(); });
        other.append(radio, node('span', '', 'Other…')); choices.append(other);
        field.append(choices);
      }
      field.append(own);
      panel.append(field);
    });
    // Why the button is off is said beside it, not only in its tooltip.
    const foot = node('div', 'board-questions-foot'); foot.append(why, send); panel.append(foot);
    sync();
    return panel;
  }
  function redraft(batch, list, from = null) {
    const mine = answers.get(batch.id) || [];
    const pairs = list.map((item, index) => { const pick = mine[index]?.pick, own = mine[index]?.own?.trim(); return { number: index + 1, question: item.question, answer: own || (pick !== null && pick !== undefined ? item.options[pick] : '') }; }).filter(pair => pair.answer);
    const lines = pairs.map(pair => `${pair.number}. ${pair.question}\n   ${pair.answer}`);
    if (!lines.length) return;
    const mark = kind => { sent = { id: batch.id, kind, pairs, at: Date.now() }; const box = $('board-drafts'); if (box) box.dataset.drawn = ''; drawDrafts(); };
    // The button that sent the answers goes when the line above the cards is drawn again. The keyboard carries on from
    // Stop, in the line that says it's working, instead of from the top of the page.
    const carryOn = result => { const at = document.activeElement; if (result && (!at || at === document.body || at === from)) $('board-drafts')?.querySelector('.board-suggest-running')?.querySelector('button')?.focus?.(); };
    // Suggest next's questions go back to that suggestion: the same agent, model and effort that asked, told what it
    // asked and what you answered. It keeps earlier answers, so a second round of questions doesn't lose the first.
    if (batch.kind === 'suggest-ask') {
      const card = cardBy(batch.cardId); if (!card) { failure = `“${batch.cardTitle || 'The card'}” is no longer on the Plan.`; showError(); return; }
      const billed = bills(batch.provider);
      if (billed && window.relayBillingConfirmed !== true && !window.confirm(`Run Suggest next with charges?\n\n${billsSentence(batch.provider)} This read-only run may cost money.\n\nTo stop this question for this session, turn on Allow API and unconfirmed billing in Settings.`)) return;
      act(`/api/board/cards/${card.id}/suggest`, { asked: batch.id, answers: lines.join('\n'), billingConfirmed: billed ? true : window.relayBillingConfirmed === true }, result => {
        if (result?.suggest && board) board.suggest = result.suggest;
        mark('suggest');
        api.announce(`Suggesting next cards after “${card.title}” with your answers.`);
      }).then(carryOn);
      return;
    }
    // A draft from a card's Update the Plan is redrafted by that update, which has the card's findings; the chat hasn't.
    if (batch.kind === 'update' || batch.kind === 'update-ask') {
      const card = cardBy(batch.cardId); if (!card) { failure = `“${batch.cardTitle || 'The card'}” is no longer on the Plan.`; showError(); return; }
      const pick = suggestPick(card, smartMode(), card.result?.summary || card.title);
      if (pick.error) { failure = pick.error; showError(); return; }
      if (pick.billed && window.relayBillingConfirmed !== true && !window.confirm(`Update the Plan with charges?\n\n${billsSentence(pick.provider)} This read-only run may cost money.\n\nTo stop this question for this session, turn on Allow API and unconfirmed billing in Settings.`)) return;
      act(`/api/board/cards/${card.id}/update-plan`, { provider: pick.provider, model: pick.model, effort: pick.effort, billingConfirmed: pick.billed ? true : window.relayBillingConfirmed === true, answers: lines.join('\n'), ...(batch.kind === 'update' ? { replaces: batch.id } : {}) }, result => {
        if (result?.suggest && board) board.suggest = result.suggest;
        mark('update');
        api.announce(batch.kind === 'update' ? `Updating the Plan again with your answers. It replaces this draft when it's done.` : 'Drafting the update with your answers.');
      }).then(carryOn);
      return;
    }
    const input = $('message-input'); if (!input) return;
    // Asked before drafting: the request again, with the answers, so the plan is drafted once, from both.
    input.value = batch.kind === 'ask'
      ? [String(batch.goal || '').trim(), '', 'My answers to your questions:', '', ...lines].join('\n').trim()
      : ['Redraft the plan with my answers to your questions. Keep what still fits, and change only what the answers affect.', '', ...lines].join('\n');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    setChat(true); drafting = true; replaces = batch.kind === 'ask' ? null : batch.id; contextDrawn = null; drawContext();
    mark('chat');
    // One click: the answers go now, through the same chat, as a drafting message.
    $('composer')?.requestSubmit?.();
  }
  // Major cards (#162) run only through their subtasks. Once accepted, the ones without any say so here, with one
  // read-only run to split them all, or the card's own drawer to split one or write its subtasks yourself.
  let splitAsk = null;
  const needingSplit = () => cards().filter(card => !card.draft && needsSubtasks(card) && !shut(card) && ['backlog', 'ready'].includes(card.column) && !splitOf(card.id));
  function splitRows() {
    const list = needingSplit();
    if (!list.length) return [];
    const row = node('section', 'board-draft-batch board-split-row'), text = node('div', 'board-draft-text'), actions$ = node('div', 'board-draft-actions');
    row.setAttribute('aria-label', 'Cards that need subtasks');
    const lead = node('p', 'board-draft-lead'); lead.append(glyph(ICONS.subtasks), node('span', '', `${plural(list.length, 'card needs', 'cards need')} subtasks before ${list.length === 1 ? 'it' : 'they'} can run`));
    text.append(lead, node('p', 'board-draft-note', 'An agent splits them in one read-only run, and you review the subtasks and who does each before anything runs. Or open a card to write its subtasks yourself.'));
    const head = node('div', 'board-draft-head'); head.append(text, actions$); row.append(head);
    if (!splitAsk) {
      const go = button(list.length === 1 ? 'Split it…' : `Split all ${list.length}…`, () => { splitAsk = { ids: list.map(card => card.id) }; box$().dataset.drawn = ''; drawDrafts(); }, 'primary-button');
      go.disabled = busy;
      actions$.append(go);
    } else row.append(splitPanel(splitAsk.ids, () => { splitAsk = null; box$().dataset.drawn = ''; drawDrafts(); }));
    return [row];
  }
  const box$ = () => $('board-drafts');
  // Every card splits with its own choice: its agent, model and effort, or Auto in its own mode (the workspace's when the
  // card follows it). Cards that land on the same choice are split in one read-only run, and the runs start together.
  function cardSplitPick(card) {
    if (card.agent?.provider) {
      const provider = card.agent.provider, model = card.agent.model || null, effort = card.agent.effort || null, billed = bills(provider), account = api.getState().accounts?.[provider];
      return { provider, model, effort, mode: null, billed, who: [AGENT[provider] || provider, model ? modelLabel(provider, model) : 'default model', effortWord(effort)].filter(Boolean).join(' · '), usageNote: billed ? `${billsSentence(provider)} Splitting may cost money.` : account?.billingSource === 'subscription' ? `Uses your ${AGENT[provider] || provider} subscription.` : '' };
    }
    return suggestPick({ title: card.title, notes: `${card.title}\n${card.notes || ''}`.slice(0, 4000) }, modeOf(card));
  }
  function splitPlan(ids) {
    const groups = new Map();
    for (const card of ids.map(cardBy).filter(Boolean)) {
      const pick = cardSplitPick(card);
      if (pick.error) return { error: `“${card.title}”: ${pick.error}`, groups: [] };
      const key = [pick.provider, pick.model, pick.effort].join('|');
      if (!groups.has(key)) groups.set(key, { pick, ids: [], modes: new Set() });
      const group = groups.get(key); group.ids.push(card.id); if (pick.mode) group.modes.add(pick.mode);
    }
    return { groups: [...groups.values()] };
  }
  const splitGroup = group => act('/api/board/split', { ids: group.ids, provider: group.pick.provider, model: group.pick.model, effort: group.pick.effort, billingConfirmed: group.pick.billed ? true : window.relayBillingConfirmed === true }, () => api.announce(`Splitting ${plural(group.ids.length, 'card')} into subtasks.`));
  function splitPanel(ids, cancel) {
    const box = node('div', 'board-split-confirm'), plan = splitPlan(ids), many = plan.groups.length > 1;
    const cardsText = plural(ids.length, 'card');
    if (plan.error) box.append(node('p', 'board-suggest-note', plan.error));
    else {
      box.append(node('p', 'board-suggest-note', `Each card is split with its own agent, model or Auto mode. ${many ? `${plural(plan.groups.length, 'read-only run')} at the same time, as many as Tasks at once allows` : 'One read-only run'}, counted toward your usage. You can change any subtask before it runs.`));
      const lines = node('ul', 'board-split-runs');
      for (const group of plan.groups) { const mode = group.modes.size === 1 ? `Auto (${MODE[[...group.modes][0]] || 'Smart'}) · ` : group.modes.size > 1 ? 'Auto · ' : ''; lines.append(node('li', '', `${mode}${group.pick.who}: ${plural(group.ids.length, 'card')}${group.pick.usageNote ? `. ${group.pick.usageNote}` : ''}`)); }
      box.append(lines);
    }
    const row = node('div', 'board-suggest-actions');
    const go = button(ids.length === 1 ? 'Split the card' : `Split ${cardsText}`, async () => {
      if (plan.error) { failure = plan.error; showError(); return; }
      const billed = plan.groups.find(group => group.pick.billed);
      if (billed && window.relayBillingConfirmed !== true && !window.confirm(`Split with charges?\n\n${billsSentence(billed.pick.provider)} This read-only run may cost money.\n\nTo stop this question for this session, turn on Allow API and unconfirmed billing in Settings.`)) return;
      // Each run starts as soon as the one before it is accepted; one that can't start says why and the rest stop there.
      // The confirmation closes once you confirm, in a card's drawer as on the board; the card then shows that it's splitting.
      splitAsk = null;
      if (ids.includes(splitOne)) { splitOne = null; drawn = null; }
      for (const group of plan.groups) if (!await splitGroup(group)) break;
    }, 'primary-button');
    go.disabled = busy || Boolean(plan.error);
    row.append(button('Cancel', cancel, 'secondary-button'), go);
    box.append(row);
    return box;
  }
  // An Orchestrate plan from before the Plan held its cards, still running or stopped, stays where it was (plan-view.js).
  function drawEarlier() {
    const note = $('board-earlier'); if (!note) return;
    const plan = api.getState().conversation?.orchestrations?.[0], open = plan && ['running', 'stopped'].includes(plan.status);
    if (note.hidden === Boolean(open)) note.hidden = !open;
  }

  // ---- Draft and Run (#191)
  // One Plan, two views. Draft is for planning: the cards, their groups and what waits for what, with the Plan chat beside
  // them. Run shows only what has started, as one list: the cards that need you, are working, wait, didn't finish or
  // finished, each with its agent, where it stands and what to do with it, and the chat of the one chosen beside it.
  // Starting cards switches to Run. Going back to Draft stops nothing, and a working card is locked there.
  const RUN_GROUPS = [['needs', 'Needs you'], ['working', 'Working'], ['waiting', 'Waiting'], ['stopped', 'Didn’t finish'], ['finished', 'Finished']];
  const FINISHED_SHOWN = 5;
  // Where a card sits in Run, or null when it hasn't started (or was sent back to be planned again).
  function runKind(card) {
    if (card.draft) return null;
    const task = liveTask(card), base = card.taskState, status = task?.status || base?.status, asks = task ? task.approvals : base?.approvals;
    if (card.column === 'doing') return asks > 0 ? 'needs' : status === 'running' || card.splitting ? 'working' : 'waiting';
    // Finished and waiting for you, unless its tests or a review round are still going.
    if (card.column === 'review') return stateOf(card)?.tone === 'running' ? 'working' : 'needs';
    if (card.column === 'ready' && /already running/i.test(card.reason || '')) return 'waiting';
    if (['ready', 'backlog'].includes(card.column) && card.reason && card.attempts?.length && !/^Sent back/.test(card.reason)) return 'stopped';
    if (card.column === 'done' && (card.taskState || card.result || card.attempts?.length)) return 'finished';
    return null;
  }
  function runCards() {
    const out = new Map(RUN_GROUPS.map(([key]) => [key, []]));
    for (const card of ordered(cards())) { const kind = runKind(card); if (kind) out.get(kind).push(card); }
    // An agent waiting on an approval or an answer comes before a card waiting for your review; the latest finished first.
    out.get('needs').sort((a, b) => (a.column === 'doing' ? 0 : 1) - (b.column === 'doing' ? 0 : 1));
    out.get('finished').sort((a, b) => String(b.acceptedAt || b.result?.at || '').localeCompare(String(a.acceptedAt || a.result?.at || '')));
    return out;
  }
  const runList = () => RUN_GROUPS.flatMap(([key]) => runCards().get(key));
  // The chat a card in Run opens: its task's, or its last run's while that task is still listed.
  function chatOf(card) {
    if (!card) return null;
    if (card.taskState?.conversationId) return card.taskState.id;
    const last = card.attempts?.at(-1)?.taskId, task = last ? (api.getState().conversation?.parallelTasks || []).find(item => item.id === last) : null;
    return task?.conversationId ? task.id : null;
  }
  const cardOfTask = id => id ? cards().find(card => card.taskState?.id === id || (card.attempts || []).some(item => item.taskId === id)) || null : null;
  // What a finished card did, in a few words: the files and its tests.
  function resultWords(card, { tests = true } = {}) {
    if (!card.result) return '';
    const copy = card.taskState?.hasWorktree && Number.isInteger(card.taskState.copyFiles) ? card.taskState.copyFiles : null, count = copy ?? card.result.files;
    const files = count == null ? '' : card.result.status === 'integrated' ? (count ? `${plural(count, 'file')} merged` : 'Nothing merged') : count ? `${plural(count, 'file')} changed` : 'No changes';
    const tested = tests && card.result.tests && !['no-change', 'running'].includes(card.result.tests) ? testsWord(card.result.tests, card.result) : '';
    return [files, tested].filter(Boolean).join(' · ');
  }
  // Switches between Draft and Run. A card with unsaved edits asks first. Run opens the chosen card's chat (card names
  // which), Draft the Plan chat, unless chat is false because the caller opens one itself.
  function setMode(next, { card = null, chat = true, announce = true } = {}) {
    if (!['draft', 'run'].includes(next)) return false;
    if (selected && dirty() && !window.confirm('Leave this card without saving your changes?')) return false;
    const changed = mode !== next;
    mode = next; try { localStorage.setItem(MODE_KEY, next); } catch { /* A convenience only. */ }
    if (card) { runCard = card; runWant = null; }
    if (next === 'run') { selected = null; draft = null; sdraft = null; picked$ = null; drawn = null; }
    runDrawn = null; render();
    if (chat && showing) {
      if (next === 'run') { const pick = (runCard && cardBy(runCard)) || firstRun(); if (pick) pickRun(pick.id); }
      else if (!onPlanChat()) openChat();
    }
    if (changed && announce) api.announce(next === 'run' ? 'Run: the cards that started.' : 'Draft: plan the cards with the Plan chat.');
    return true;
  }
  // The card Run opens on: the first that needs you, then working, and so on, preferring one with a chat to show.
  const firstRun = () => { const list = runList(); return list.find(chatOf) || list[0] || null; };
  async function pickRun(id, { focus = false } = {}) {
    runCard = id; runWant = null; runDrawn = null; drawRunView();
    const taskId = chatOf(cardBy(id));
    if (taskId && api.getState().taskId !== taskId) { showChat(); try { await api.setTask(taskId); } catch (error) { api.showNotice(error.message); } }
    drawThreads();
    if (focus) $('message-input')?.focus();
  }
  // Starting cards from Draft, or a schedule's Run now, follows them in Run.
  const followRun = ids => { if (showing) setMode('run', { card: ids?.[0] || null }); };
  // Draft and Run, with how many cards need you on Run, or a dot while cards only work.
  function paintMode() {
    dialog.dataset.mode = mode;
    $('board-mode-draft')?.setAttribute('aria-pressed', String(mode === 'draft'));
    $('board-mode-run')?.setAttribute('aria-pressed', String(mode === 'run'));
    const groups = runCards(), needs = groups.get('needs').length, working = groups.get('working').length + groups.get('waiting').length, count = $('board-mode-run-count');
    if (count) {
      const text = needs ? String(needs) : '', state = needs ? 'needs' : working ? 'working' : '';
      if (count.textContent !== text) count.textContent = text;
      if (count.dataset.state !== state) count.dataset.state = state;
      count.hidden = !state;
    }
    const label = `Run${needs ? `: ${plural(needs, 'card')} need${needs === 1 ? 's' : ''} you` : working ? `: ${plural(working, 'card')} working or waiting` : ''}`;
    const run = $('board-mode-run'); if (run && run.getAttribute('aria-label') !== label) run.setAttribute('aria-label', label);
    const live = cards().filter(card => card.column === 'doing'), stop = $('board-stop-all');
    if (stop) { stop.hidden = mode !== 'run' || !live.length; stop.disabled = busy; }
  }
  function drawRunView() {
    const host = $('board-run-view'); if (!host) return;
    host.hidden = mode !== 'run';
    if (mode !== 'run') { runDrawn = null; return; }
    if (!board) { host.replaceChildren(node('p', 'plan-view-empty', failure ? `The Plan couldn’t be loaded. ${failure}` : 'Loading the Plan…')); runDrawn = null; return; }
    if (runWant) { const wanted = cardOfTask(runWant); if (wanted) { runCard = wanted.id; runWant = null; } }
    const groups = runCards(), all = RUN_GROUPS.flatMap(([key]) => groups.get(key));
    if (runCard && !all.some(card => card.id === runCard)) runCard = null;
    // Drawn again only when what a row says changes. What a running card is doing now, and what it has used, is rewritten
    // in place (patchLive), so a long run doesn't rebuild the list.
    const key = JSON.stringify([runCard, runAll, busy, busyAction, all.map(card => { const task = card.taskState; return [card.id, runKind(card), card.title, card.column, card.revision, card.reason, card.acceptedAt, card.splitting, (card.subtasks || []).map(item => item.status), card.result && [card.result.status, card.result.files, card.result.tests, card.result.at, card.result.testsAccepted], task && [task.id, task.status, task.approvals, task.hasWorktree, task.copyFiles, task.tests, task.holds, task.resolving, task.review?.status, task.conversationId], card.id === runCard ? replies.get(card.id)?.at ?? null : null]; })]);
    if (key === runDrawn) return;
    runDrawn = key;
    const keep = document.activeElement?.closest?.('#board-run-view') ? document.activeElement.dataset?.runCard || null : null;
    if (!all.length) {
      const empty = node('div', 'plan-run-empty'), back = button('Back to Draft', () => setMode('draft'), 'secondary-button');
      empty.append(node('h2', 'plan-run-empty-title', 'Nothing has run yet'), node('p', 'plan-run-empty-text', 'Cards show here once they start: what each agent is doing, what needs you, and what each card did. Plan the cards in Draft, then choose Run Ready… to start them.'), back);
      host.replaceChildren(empty);
      return;
    }
    const lists = [];
    for (const [kind, name] of RUN_GROUPS) {
      const own = groups.get(kind); if (!own.length) continue;
      const section = node('section', 'plan-run-group'), head = node('h2', 'plan-run-group-name'), list = node('ul', 'plan-run-list');
      section.dataset.kind = kind; head.id = `plan-run-group-${kind}`; list.setAttribute('aria-labelledby', head.id);
      head.append(node('span', '', name), node('span', 'plan-run-group-count', String(own.length)));
      const shownCards = kind === 'finished' && !runAll ? own.filter((card, index) => index < FINISHED_SHOWN || card.id === runCard) : own;
      list.append(...shownCards.map(card => runRow(card, kind)));
      section.append(head, list);
      if (kind === 'finished' && own.length > FINISHED_SHOWN) {
        const more = button(runAll ? 'Show fewer' : `${own.length - shownCards.length} earlier`, () => { runAll = !runAll; runDrawn = null; drawRunView(); }, 'text-link plan-run-more');
        more.setAttribute('aria-expanded', String(runAll)); section.append(more);
      }
      lists.push(section);
    }
    host.replaceChildren(...lists);
    if (keep) host.querySelector(`[data-run-card="${keep}"]`)?.focus();
  }
  // One card in Run: a row that opens its chat, the actions it has now, and, for the card chosen, where it stands in full.
  function runRow(card, kind) {
    const item = node('li', 'plan-run-item'), line = node('div', 'plan-run-line'), face = node('button', 'plan-run-face'), chosen = card.id === runCard;
    item.dataset.kind = kind; face.type = 'button'; face.dataset.runCard = card.id; face.setAttribute('aria-pressed', String(chosen));
    if (chosen) item.classList.add('chosen');
    const state = stateOf(card), who = whoOf(card), last = card.attempts?.at(-1);
    const dot = node('span', 'plan-run-dot'); dot.dataset.kind = kind; dot.setAttribute('aria-hidden', 'true');
    const text = node('span', 'plan-run-text'), top = node('span', 'plan-run-top'), meta = node('span', 'plan-run-meta');
    top.append(node('span', 'plan-run-name', card.title));
    if (card.role && card.role !== 'builder') { const role = node('span', 'orchestration-step-role', ROLE[card.role] || card.role); role.dataset.role = card.role; top.append(role); }
    const sub = subtaskLine(card);
    const agent = kind === 'stopped' && last?.provider ? (last.by ? workedBy(last.by).text : workerName(last)) : who.text;
    const live = liveOf(card), words = [];
    if (kind === 'needs' && card.column === 'doing') words.push(live?.now || 'Needs you');
    else if (kind === 'needs' || kind === 'working' && card.column === 'review') words.push(state?.text || 'Finished', resultWords(card, { tests: false }));
    // A card waiting says for what: the cards it waits for that aren't done, or why it was held.
    else if (kind === 'waiting') { const before = (card.dependsOn || []).map(cardBy).filter(other => other && other.column !== 'done').map(other => `“${other.title}”`); words.push(before.length ? `Waits for ${listed(before)}` : state?.text || 'Waiting', before.length ? '' : state?.detail || ''); }
    else if (kind === 'stopped') words.push(card.reason || 'Stopped');
    else if (kind === 'finished') words.push(state?.text || '', resultWords(card, { tests: !state }) || 'Finished', card.acceptedAt ? `accepted ${when(card.acceptedAt)}` : '');
    const said = node('span', `plan-run-state${state?.tone ? ` ${state.tone}` : ''}`, words.filter(Boolean).join(' · '));
    meta.append(node('span', 'plan-run-who', agent));
    if (sub && card.column === 'doing') meta.append(node('span', 'plan-run-sub', sub.short));
    // A working card's line is the one the card on the Plan has, kept up to date in place.
    if (card.column === 'doing' && live && kind === 'working') meta.append(liveLines(card, live));
    else if (words.some(Boolean)) meta.append(said);
    text.append(top, meta); face.append(dot, text);
    const chat = chatOf(card);
    face.title = chat ? `Show “${card.title}” and its chat` : `Show “${card.title}”`;
    face.addEventListener('click', () => pickRun(card.id, { focus: Boolean(chat) && kind === 'needs' }));
    line.append(face);
    // What to do with it now, as its drawer offers it: Stop, Review and merge, Accept, Check again, Continue anyway. Its
    // chat is the row itself, so the buttons that only open it are left out.
    const acts = node('div', 'plan-run-acts'), offered = actions(card).querySelector('.board-actions-main');
    for (const control of [...(offered?.children || [])]) {
      const label = control.querySelector?.('.board-action-label')?.textContent || control.textContent;
      if (['Open its task', 'Reopen', 'Set a schedule…', 'Schedule…'].includes(label) || control.classList.contains('board-schedule-button')) continue;
      if (kind === 'stopped' && label !== 'Run') continue;
      if (kind === 'stopped') { const text$ = control.querySelector?.('.board-action-label'); if (text$) text$.textContent = 'Run again'; else control.textContent = 'Run again'; }
      control.classList.add('plan-run-action');
      acts.append(control);
    }
    if (acts.children.length) line.append(acts);
    item.append(line);
    // The chosen card says where it stands in full: why it's waiting or back, its review and its result.
    if (chosen) {
      const more = node('div', 'plan-run-detail');
      if (card.column === 'doing') { if (state?.detail) more.append(node('p', 'board-status', state.detail)); if (sub) more.append(node('p', 'board-status', sub.long)); }
      else more.append(...status(card));
      const edit = button(card.column === 'doing' ? 'Show it on the Plan' : 'Open in Draft', () => { if (setMode('draft', { announce: false })) select(card.id); }, 'text-link plan-run-draft');
      edit.title = card.column === 'doing' ? 'Its card is locked while it works.' : 'Edit it, reopen it or plan what comes next.';
      if (!chat) more.append(node('p', 'board-note', kind === 'stopped' ? 'Its last run’s chat is no longer listed.' : 'It has no chat yet: its task hasn’t started.'));
      more.append(edit);
      if (more.children.length) item.append(more);
    }
    return item;
  }

  // ---- The outline (#162)
  // The same cards as a list, by group in the order groups were first used, each group's cards in the order they can run.
  // A group heading says how far it has got, and runs or stops the group. It's the view for the keyboard, screen readers
  // and narrow windows.
  function ordered(list) {
    const own = new Map(list.map(card => [card.id, card])), depth = new Map();
    const deep = (id, trail = new Set()) => { if (depth.has(id)) return depth.get(id); if (trail.has(id)) return 0; trail.add(id); const value = Math.max(-1, ...(own.get(id).dependsOn || []).filter(other => own.has(other)).map(other => deep(other, trail))) + 1; depth.set(id, value); return value; };
    return [...list].sort((a, b) => deep(a.id) - deep(b.id) || String(a.createdAt).localeCompare(String(b.createdAt)) || a.order - b.order);
  }
  function groupsOf(list) {
    const out = new Map();
    for (const card of ordered(list)) { const name = card.group || NO_GROUP; if (!out.has(name)) out.set(name, []); out.get(name).push(card); }
    // Cards in no group come last, after the groups.
    if (out.has(NO_GROUP) && out.size > 1) { const loose = out.get(NO_GROUP); out.delete(NO_GROUP); out.set(NO_GROUP, loose); }
    return out;
  }
  function drawOutline() {
    const list = $('board-outline'), all = cards();
    if (!all.length) { list.replaceChildren(node('li', 'board-column-empty', 'No cards yet. Add one with New card, or use Draft with an agent to have an agent draft them.')); return; }
    list.replaceChildren(...[...groupsOf(all)].map(([name, own], at) => {
      const item = node('li', 'board-outline-group'), head = node('div', 'board-outline-head'), rows = node('ol', 'board-outline-cards');
      const done = own.filter(card => card.column === 'done').length, doing = own.filter(card => card.column === 'doing'), ready = own.filter(card => card.column === 'ready' && runnable(card));
      // Groups are the List's top headings (the Plan view has no other), and each group's cards are a list named by it.
      const title = node('h2', 'board-outline-name', name); title.id = `board-outline-group-${at}`; rows.setAttribute('aria-labelledby', title.id);
      head.append(title, node('span', 'board-outline-progress', `${done} of ${plural(own.length, 'card')} done`));
      if (ready.length) { const run = button(`Run ${plural(ready.length, 'Ready card')}…`, () => openRun(name), 'secondary-button'); run.setAttribute('aria-label', `Run the Ready cards in ${name}`); head.append(run); }
      if (doing.length) { const stop = button('Stop', () => { if (window.confirm(`Stop ${plural(doing.length, 'running card')} in ${name}?`)) act('/api/board/stop', { ids: doing.map(card => card.id) }, () => api.announce(`Stopped ${name}.`)); }, 'secondary-button'); stop.setAttribute('aria-label', `Stop the running cards in ${name}`); head.append(stop); }
      rows.append(...own.filter(shown).map(card => {
        const row = node('li'), face = node('button', 'board-outline-card'), state = stateOf(card); face.type = 'button';
        face.dataset.card = card.id; face.dataset.column = card.column; face.setAttribute('aria-pressed', String(selected === card.id));
        const after = (card.dependsOn || []).map(cardBy).filter(Boolean).map(other => `“${other.title}”`);
        const agent = card.taskState?.provider ? AGENT[card.taskState.provider] : card.agent ? AGENT[card.agent.provider] : card.auto ? modeName(card) : inFlow() && !card.draft ? 'Auto picks' : 'No agent yet';
        const copyCount = card.taskState?.hasWorktree && Number.isInteger(card.taskState.copyFiles) ? card.taskState.copyFiles : null, fileCount = copyCount ?? card.result?.files;
        const doneFiles = ['review', 'done'].includes(card.column) && card.result && fileCount != null ? (() => { const count = fileCount; return card.result.status === 'integrated' ? (count ? `${plural(count, 'file')} merged` : 'Nothing merged') : (count ? `${plural(count, 'file')} changed` : 'No changes'); })() : '';
        face.append(node('span', 'board-outline-title', card.title), node('span', 'board-outline-meta', [card.draft ? draftWord(card) : COLUMNS.find(([id]) => id === card.column)[1], card.role !== 'builder' ? ROLE[card.role] : '', agent, card.closed && !board?.closed ? 'Closed to agents' : '', card.taskState?.notIndependent ? 'Not independent' : '', state && !card.draft ? state.text : !card.draft && needsSubtasks(card) ? 'Needs subtasks' : '', doneFiles, ...(liveOf(card) ? [] : runEvents(card)?.words || []), after.length ? `after ${listed(after)}` : ''].filter(Boolean).join(' · ')));
        if (state?.tone) face.dataset.tone = state.tone;
        // A running card's agent, what it's doing now and what it has used, rewritten in place as it changes (patchLive).
        // Its retries and handoffs are among them; a card that isn't running says them in its line above.
        const live = liveOf(card);
        if (live) { const line = node('span', 'board-outline-live', [whoOf(card).text, live.now, ...live.usage].filter(Boolean).join(' · ')); line.dataset.outlineLive = card.id; face.append(line); }
        face.addEventListener('click', () => select(card.id));
        row.append(face); return row;
      }));
      item.append(head, rows); return item;
    }));
  }

  // ---- The canvas (#97)
  // A world of cards at their saved places, moved and scaled as one by the camera: screen = world × zoom + offset. A card
  // nobody has placed yet is laid out by what it waits for, below the placed ones, and stays there until it's dragged.
  const SVG = 'http://www.w3.org/2000/svg', WIDTH = 248, FALLBACK = 120, STEP_X = 300, GAP_Y = 18, ROW_GAP = 64, ZOOM = [0.25, 2];
  const frame = fn => (window.requestAnimationFrame ? window.requestAnimationFrame(fn) : fn());
  // camera: { x, y, z }, null until the canvas is first shown, when it fits the cards. heights: each card's last measured
  // height. gesture: a drag, a pan or a new arrow in progress. picked: the arrow chosen, as [from, to]. moved: the card
  // just dragged, whose click that ends the drag isn't a selection. undos and redos: what Undo and Redo do, newest last.
  const FLOW_KEY = 'codeshi.planFlow';
  let flow = (() => { try { return localStorage.getItem(FLOW_KEY) === 'down' ? 'down' : 'across'; } catch { return 'across'; } })();
  let lit = null, fitted = false, camera = null, heights = new Map(), gesture = null, picked$ = null, moved = null, stale = false, undos = [], redos = [];
  const space = $('board-space');
  const svg = tag => document.createElementNS ? document.createElementNS(SVG, tag) : document.createElement(tag);
  const height = id => heights.get(id) || FALLBACK;
  const title = id => `“${cardBy(id)?.title || 'a card'}”`;

  // Where cards go when nobody has placed them: a tree running down. A card sits one row under the latest card it waits
  // for, so work reads top to bottom like a waterfall; cards in a row sit side by side, each under the middle of the cards
  // it waits for, and the rows are centred on one another. Cards that wait on nothing form the top row.
  // With phases, each phase is laid out as its own tree in its own area, so its frame holds only its cards. A phase comes
  // after the phases its cards wait for, along the way the tree runs; phases at the same step sit side by side across it.
  const PHASE_GAP = 96;
  function layout(list, top, left) {
    const groups = groupsOf(list);
    if (groups.size <= 1) return tree(list, top, left);
    const groupOf = new Map(list.map(card => [card.id, card.group || NO_GROUP])), level = new Map();
    const deep = (name, trail) => {
      if (level.has(name)) return level.get(name);
      if (trail.has(name)) return 0; trail.add(name);
      const before = new Set(groups.get(name).flatMap(card => (card.dependsOn || []).map(id => groupOf.get(id)).filter(other => other && other !== name)));
      const value = Math.max(-1, ...[...before].map(other => deep(other, trail))) + 1;
      level.set(name, value); return value;
    };
    const steps = [];
    for (const name of groups.keys()) (steps[deep(name, new Set())] ||= []).push(name);
    const out = new Map(), across = flow === 'across';
    let along = across ? left : top;
    for (const names of steps) {
      if (!names) continue;
      let side = across ? top : left, extent = 0;
      for (const name of names) {
        const placed = across ? tree(groups.get(name), side, along) : tree(groups.get(name), along, side);
        const xs = [...placed.values()].map(at => at.x), ys = [...placed].map(([id, at]) => [at.y, at.y + height(id)]);
        const width = Math.max(...xs) + WIDTH - Math.min(...xs), tall = Math.max(...ys.map(pair => pair[1])) - Math.min(...ys.map(pair => pair[0]));
        for (const [id, at] of placed) out.set(id, at);
        side += (across ? tall : width) + PHASE_GAP; extent = Math.max(extent, across ? width : tall);
      }
      along += extent + PHASE_GAP;
    }
    return out;
  }
  function tree(list, top, left) {
    const own = new Map(list.map(card => [card.id, card])), depth = new Map(), order = new Map(ordered(list).map((card, index) => [card.id, index]));
    const parents = id => (own.get(id).dependsOn || []).filter(other => own.has(other));
    const deep = (id, trail) => {
      if (depth.has(id)) return depth.get(id);
      if (trail.has(id)) return 0; trail.add(id);
      const value = Math.max(-1, ...parents(id).map(other => deep(other, trail))) + 1;
      depth.set(id, value); return value;
    };
    for (const card of list) deep(card.id, new Set());
    const rows = [];
    for (const card of ordered(list)) (rows[depth.get(card.id)] ||= []).push(card);
    const out = new Map(), mid = new Map(), SPAN = WIDTH + 36;
    if (flow === 'across') {
      // Across: a column per level, left to right; cards in a column stack, each level with its parents' middle.
      const centre = new Map(); let x = left;
      rows.forEach(row => {
        if (!row) return;
        const want = card => { const ys = parents(card.id).map(id => centre.get(id)).filter(v => v !== undefined); return ys.length ? ys.reduce((a, b) => a + b, 0) / ys.length : null; };
        row.sort((a, b) => ((want(a) ?? Infinity) - (want(b) ?? Infinity)) || order.get(a.id) - order.get(b.id));
        let edge = -Infinity; const ys = [];
        row.forEach((card, index) => { const h = height(card.id), ideal = (want(card) ?? (index ? edge : 0)) - h / 2; ys[index] = Math.max(ideal, edge === -Infinity ? ideal : edge + GAP_Y); edge = ys[index] + h; });
        row.forEach((card, index) => { centre.set(card.id, ys[index] + height(card.id) / 2); out.set(card.id, { x, y: ys[index] }); });
        x += WIDTH + 76;
      });
      const least = Math.min(...[...out.values()].map(at => at.y));
      for (const [id, at] of out) out.set(id, { x: Math.round(at.x), y: Math.round(at.y - least + top) });
      return out;
    }
    let y = top;
    rows.forEach((row, level) => {
      if (!row) return;
      // Order a row by where its parents sit, so arrows cross as little as they can.
      const want = card => { const xs = parents(card.id).map(id => mid.get(id)).filter(x => x !== undefined); return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null; };
      row.sort((a, b) => { const x = want(a), z = want(b); return (x ?? Infinity) - (z ?? Infinity) || order.get(a.id) - order.get(b.id); });
      // Each card as near its parents as the row allows: left to right, never closer than a card and its gap.
      const xs = []; let edge = -Infinity;
      row.forEach((card, index) => { const x = want(card) ?? (index ? edge + SPAN : 0); xs[index] = Math.max(x, edge + SPAN); edge = xs[index]; });
      // A level with parents slides back toward them as one block when the packing pushed it right.
      const pull = row.map((card, index) => (want(card) ?? xs[index]) - xs[index]).reduce((a, b) => a + b, 0) / row.length;
      row.forEach((card, index) => { const x = xs[index] + Math.min(0, pull); mid.set(card.id, x); });
      row.forEach(card => out.set(card.id, { x: mid.get(card.id), y }));
      y += Math.max(...row.map(card => height(card.id))) + ROW_GAP;
    });
    // Everything starts at the left edge asked for.
    const least = Math.min(...[...out.values()].map(at => at.x));
    for (const [id, at] of out) out.set(id, { x: Math.round(at.x - least + left), y: Math.round(at.y) });
    return out;
  }
  function places() {
    const all = cards(), placed = all.filter(card => card.at), out = new Map(placed.map(card => [card.id, { x: card.at.x, y: card.at.y }]));
    const loose = all.filter(card => !card.at);
    if (loose.length) {
      const top = placed.length ? Math.max(...placed.map(card => card.at.y + height(card.id))) + 80 : 0, left = placed.length ? Math.min(...placed.map(card => card.at.x)) : 0;
      for (const [id, at] of layout(loose, top, left)) out.set(id, at);
    }
    if (gesture?.kind === 'move') out.set(gesture.id, gesture.at);
    return out;
  }
  const toWorld = (event, rect = space.getBoundingClientRect()) => ({ x: (event.clientX - rect.left - camera.x) / camera.z, y: (event.clientY - rect.top - camera.y) / camera.z });
  const cardAt = (point, at, skip) => [...cards()].reverse().find(card => { const p = at.get(card.id); return card.id !== skip && p && point.x >= p.x && point.x <= p.x + WIDTH && point.y >= p.y && point.y <= p.y + height(card.id); });

  function aim() {
    const world = space.querySelector('.board-world'); if (!world || !camera) return;
    world.style.transform = `translate(${camera.x}px, ${camera.y}px) scale(${camera.z})`;
    const zoom = space.querySelector('.board-zoom-level'); if (zoom) zoom.textContent = `${Math.round(camera.z * 100)}%`;
    space.style.backgroundSize = `${18 * camera.z}px ${18 * camera.z}px`; space.style.backgroundPosition = `${camera.x}px ${camera.y}px`;
  }
  // Fit puts every card in view. The first look at a large Plan starts readable at its top left instead, at no less than
  // 60%, and Fit is one click away.
  function fit(first = false) {
    const rect = space.getBoundingClientRect(), at = places(), all = cards();
    if (!rect.width || !rect.height) { camera = null; return; }
    if (!all.length) { camera = { x: 40, y: 40, z: 1 }; aim(); return; }
    const xs = all.map(card => at.get(card.id).x), ys = all.map(card => at.get(card.id).y);
    const left = Math.min(...xs), top = Math.min(...ys), right = Math.max(...xs) + WIDTH, bottom = Math.max(...all.map(card => at.get(card.id).y + height(card.id)));
    const z = Math.max(ZOOM[0], Math.min(1, (rect.width - 80) / (right - left), (rect.height - 120) / (bottom - top)));
    if (first && z < 0.6) { camera = { x: 40 - left * 0.6, y: 56 - top * 0.6, z: 0.6 }; aim(); return; }
    camera = { x: (rect.width - (right - left) * z) / 2 - left * z, y: Math.max(56, (rect.height - 60 - (bottom - top) * z) / 2) - top * z, z };
    aim();
  }
  function zoom(factor, around = null) {
    const rect = space.getBoundingClientRect(), point = around || { clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 };
    const z = Math.max(ZOOM[0], Math.min(ZOOM[1], camera.z * factor)), sx = point.clientX - rect.left, sy = point.clientY - rect.top;
    camera = { x: sx - (sx - camera.x) * z / camera.z, y: sy - (sy - camera.y) * z / camera.z, z };
    aim();
    if (picked$) drawLinks();
  }

  // An arrow from the card waited for to the card that waits, leaving one's right edge and entering the other's left.
  function curve(from, to, fromHeight, toHeight) {
    // Under its card, an arrow leaves the bottom and enters the top; beside or above, it leaves the right and enters the left.
    const beside = to.x >= from.x + WIDTH + 8;
    if (to.y >= from.y + fromHeight + 8 && !(flow === 'across' && beside)) {
      const x0 = from.x + WIDTH / 2, y0 = from.y + fromHeight, x3 = to.x + WIDTH / 2, y3 = to.y, bend = Math.max(30, (y3 - y0) / 2);
      return { d: `M${x0} ${y0} C${x0} ${y0 + bend} ${x3} ${y3 - bend} ${x3} ${y3}`, mid: { x: (x0 + x3) / 2, y: (y0 + y3) / 2 }, start: { x: x0, y: y0 }, end: { x: x3, y: y3 }, down: true };
    }
    const x0 = from.x + WIDTH, y0 = from.y + fromHeight / 2, x3 = to.x, y3 = to.y + toHeight / 2, bend = Math.max(40, Math.abs(x3 - x0) / 2);
    return { d: `M${x0} ${y0} C${x0 + bend} ${y0} ${x3 - bend} ${y3} ${x3} ${y3}`, mid: { x: (x0 + x3) / 2, y: (y0 + y3) / 2 }, start: { x: x0, y: y0 }, end: { x: x3, y: y3 }, down: false };
  }
  // What's moving along an arrow while the Plan runs (#162 stage 5): work arriving at a card that's running, a card waiting
  // on one that's still working, or a finished card's test gate, testing or failed and holding the card after it. Nothing
  // moves on screen: the arrow changes how it's drawn, so a long run doesn't redraw it every frame.
  function flowOf(from, to) {
    if (!from || !to || from.draft || to.draft) return null;
    // A Plan update the finished card started holds the cards after it until it's settled.
    if (from.taskState?.planUpdate && ['review', 'done'].includes(from.column) && !['review', 'done'].includes(to.column)) return { kind: 'held', label: 'Updating the Plan', say: `${from.title} found the Plan should change, so ${to.title} waits until that update is accepted or discarded.` };
    if (to.column === 'doing' && from.column === 'done') return { kind: 'feeding', say: `${to.title} is working with what ${from.title} did.` };
    if (from.column === 'doing') return { kind: 'working', say: `${from.title} is still working.` };
    if (from.column === 'review') {
      const tests = from.result?.tests, held = from.taskState?.holds;
      if (tests === 'running') return { kind: 'testing', label: 'Testing', say: `${from.title}’s tests are running. ${to.title} starts when they pass.` };
      if ((tests === 'failed' || tests === 'interrupted') && !from.result?.testsAccepted && held) return { kind: 'held', label: tests === 'failed' ? testsWord(tests, from.result) : 'Tests stopped', say: `${from.title}${from.result?.testsUnrunnable ? '’s check command couldn’t run' : '’s tests didn’t pass'}, so ${to.title} waits until you check it again or continue anyway.` };
      if (to.column === 'doing') return { kind: 'feeding', say: `${to.title} is working with what ${from.title} did.` };
      return { kind: 'review', say: `${from.title} is finished and waits for your review.` };
    }
    return null;
  }
  // Hovering or focusing a canvas card shows its direct branches without moving anything under the pointer.
  // Only the card's Fit branches button moves the camera to bring those branches into view.
  const ease = () => { space.classList.add('easing'); clearTimeout(ease.timer); ease.timer = setTimeout(() => space.classList.remove('easing'), 320); };
  function light(id) {
    if (!cardBy(id) || lit === id) return;
    lit = id; applyFocus(); drawLinks();
  }
  function frameBranch(id) {
    if (!cardBy(id)) return;
    if (camera) {
      const rect = space.getBoundingClientRect(), at = places();
      const related = new Set([id, ...(cardBy(id).dependsOn || []), ...cards().filter(other => other.dependsOn?.includes(id)).map(other => other.id)].filter(other => cardBy(other) && at.get(other)));
      const boxes = [...related].map(other => ({ x0: at.get(other).x, y0: at.get(other).y, x1: at.get(other).x + WIDTH, y1: at.get(other).y + height(other) }));
      const left = Math.min(...boxes.map(b => b.x0)), right = Math.max(...boxes.map(b => b.x1)), top = Math.min(...boxes.map(b => b.y0)), bottom = Math.max(...boxes.map(b => b.y1));
      const seen = left * camera.z + camera.x >= 16 && right * camera.z + camera.x <= rect.width - 16 && top * camera.z + camera.y >= 60 && bottom * camera.z + camera.y <= rect.height - 16;
      if (!seen && rect.width && rect.height) {
        const z = Math.max(ZOOM[0], Math.min(1, camera.z, (rect.width - 96) / (right - left), (rect.height - 150) / (bottom - top)));
        ease(); camera = { x: rect.width / 2 - (left + right) / 2 * z, y: rect.height / 2 - (top + bottom) / 2 * z, z }; aim();
      }
    }
    drawLinks();
  }
  function unlight() { if (!lit) return; lit = null; applyFocus(); drawLinks(); }
  function applyFocus() {
    const id = view === 'canvas' && lit && cardBy(lit) ? lit : null;
    const before = new Set(id ? cardBy(id).dependsOn || [] : []), after = new Set(id ? cards().filter(other => other.dependsOn?.includes(id)).map(other => other.id) : []);
    for (const [cardId, { item }] of built) {
      const state = !id ? '' : cardId === id ? 'self' : before.has(cardId) ? 'before' : after.has(cardId) ? 'after' : 'far';
      if (state) item.dataset.focus = state; else delete item.dataset.focus;
    }
    space.classList.toggle('focusing', Boolean(id));
  }
  function links() {
    const out = [];
    for (const card of cards()) for (const from of card.dependsOn || []) if (cardBy(from)) out.push([from, card.id]);
    return out;
  }
  // Where a retry or a handoff happened while the Plan runs (#162): a small mark with its count on an arrow, beside the
  // card it happened on. A card's mark sits where its first arrow leaves it, or, when no card waits for it, where its
  // first arrow arrives. Marks are still, like the gates, and are drawn again only when a count or an arrow changes, so
  // a long run's updates don't repaint them. The List, the card's label and the arrow's tooltip say the same in words.
  let linkEventsKey = null;
  function paintLinkEvents(at = null, force = false) {
    const world = space.querySelector('.board-world'); if (!world) return;
    const leaves = new Map(), arrives = new Map(), marks = [];
    for (const [from, to] of links()) { if (!leaves.has(from)) leaves.set(from, to); if (!arrives.has(to)) arrives.set(to, from); }
    for (const card of cards()) {
      if (!leaves.has(card.id) && !arrives.has(card.id)) continue;
      const event = runEvents(card); if (!event) continue;
      const away = leaves.has(card.id);
      marks.push({ id: card.id, from: away ? card.id : arrives.get(card.id), to: away ? leaves.get(card.id) : card.id, away, retries: event.retries, handoffs: event.handoffs, say: event.say, faded: Boolean(filter && !shown(card)) });
    }
    const key = JSON.stringify(marks);
    if (!force && key === linkEventsKey) return;
    linkEventsKey = key;
    for (const old of space.querySelectorAll('.board-link-events')) old.remove();
    if (!marks.length) return;
    const where = at || places();
    for (const mark of marks) {
      const line = curve(where.get(mark.from), where.get(mark.to), height(mark.from), height(mark.to)), point = mark.away ? line.start : line.end;
      const chip = node('span', `board-link-events${mark.faded ? ' faded' : ''}`); chip.dataset.card = mark.id; chip.dataset.side = mark.away ? 'leaves' : 'arrives'; chip.dataset.way = line.down ? 'down' : 'across'; chip.title = mark.say; chip.setAttribute('aria-hidden', 'true');
      for (const [kind, count] of [['retry', mark.retries], ['handoff', mark.handoffs]]) {
        if (!count) continue;
        const part = node('span', 'board-link-event'); part.dataset.kind = kind; part.append(glyph(ICONS[kind]), node('span', '', String(count))); chip.append(part);
      }
      // A tab on the edge of its card, so whose it is can be seen even between cards that are close: over the arrow where
      // it leaves a card and under it where it arrives, so two on one short arrow don't meet, and clear of a gate's label
      // at the arrow's middle. Beside an arrow that runs down, it hangs right of it or stands left of it.
      chip.style.transform = line.down
        ? (mark.away ? `translate(${point.x + 8}px, ${point.y}px)` : `translate(${point.x - 8}px, ${point.y}px) translate(-100%, -100%)`)
        : (mark.away ? `translate(${point.x}px, ${point.y - 11}px) translate(0, -100%)` : `translate(${point.x}px, ${point.y + 11}px) translate(-100%, 0)`);
      world.append(chip);
    }
  }
  function drawLinks(at = places()) {
    const layer = space.querySelector('.board-links'); if (!layer) return;
    const head = svg('marker'); head.setAttribute('id', 'board-link-head'); head.setAttribute('viewBox', '0 0 8 8'); head.setAttribute('refX', '7'); head.setAttribute('refY', '4');
    head.setAttribute('markerWidth', '8'); head.setAttribute('markerHeight', '8'); head.setAttribute('orient', 'auto-start-reverse');
    const tip = svg('path'); tip.setAttribute('d', 'M0 0L8 4L0 8z'); head.append(tip);
    const defs = svg('defs'); defs.append(head);
    const drawn$ = [defs], gates = [];
    for (const [from, to] of links()) {
      const line = curve(at.get(from), at.get(to), height(from), height(to)), done = cardBy(from).column === 'done';
      const chosen = picked$ && picked$[0] === from && picked$[1] === to, related = lit === from || lit === to, focused = view === 'canvas' && Boolean(lit && cardBy(lit));
      const moving = flowOf(cardBy(from), cardBy(to));
      const path = svg('path'); path.setAttribute('d', line.d); path.setAttribute('marker-end', 'url(#board-link-head)'); path.dataset.from = from; path.dataset.to = to;
      if (moving) path.dataset.flow = moving.kind;
      path.setAttribute('class', `board-link${done ? ' done' : ''}${related ? ' related' : ''}${focused && !related ? ' dim' : ''}${chosen ? ' picked' : ''}${filter && !(shown(cardBy(from)) && shown(cardBy(to))) ? ' faded' : ''}`);
      // A test gate on the way says so at the arrow's middle: testing, or failed and holding the card after it.
      if (moving?.label) gates.push({ ...moving, mid: line.mid, from, to });
      // A wider, invisible line over it is what the pointer catches.
      const hit = svg('path'); hit.setAttribute('d', line.d); hit.setAttribute('class', 'board-link-hit'); hit.dataset.from = from; hit.dataset.to = to;
      // The arrow's tooltip says what moves along it, and the retries and handoffs of the card it leaves.
      const events = runEvents(cardBy(from)), tooltip = svg('title'); tooltip.textContent = `${title(to)} waits for ${title(from)}${moving ? `. ${moving.say}` : ''}${events ? `${moving ? ' ' : '. '}${events.say}` : ''}`; hit.append(tooltip);
      hit.addEventListener('pointerdown', event => { event.stopPropagation?.(); });
      hit.addEventListener('click', event => { event.stopPropagation?.(); picked$ = chosen ? null : [from, to]; drawLinks(); });
      drawn$.push(path, hit);
    }
    // An arrow being drawn is its own line (startLink), kept across a redraw.
    const drafting = gesture?.kind === 'link' ? [...layer.children].filter(line => line.getAttribute?.('class')?.includes('drafting')) : [];
    layer.replaceChildren(...drawn$, ...drafting);
    // The gates' labels sit over the arrows' middles and zoom with the cards, so they stay in proportion to them.
    for (const old of space.querySelectorAll('.board-link-gate')) old.remove();
    for (const gate of gates) {
      const chip = node('span', 'board-link-gate', gate.label); chip.dataset.flow = gate.kind; chip.title = gate.say; chip.setAttribute('aria-hidden', 'true');
      chip.style.transform = `translate(${gate.mid.x}px, ${gate.mid.y}px) translate(-50%, -50%)`;
      space.querySelector('.board-world')?.append(chip);
    }
    paintLinkEvents(at, true);
    // The chosen arrow gets a button at its middle to take it away.
    space.querySelector('.board-link-remove')?.remove();
    if (picked$ && cardBy(picked$[0]) && cardBy(picked$[1])?.dependsOn?.includes(picked$[0])) {
      const [from, to] = picked$, mid = curve(at.get(from), at.get(to), height(from), height(to)).mid;
      const remove = button('×', () => disconnect(from, to), 'icon-button board-link-remove');
      remove.setAttribute('aria-label', `Stop ${title(to)} waiting for ${title(from)}`); remove.title = `Stop ${title(to)} waiting for ${title(from)} (Delete)`;
      // Kept the same size at any zoom, so it's always easy to hit.
      remove.style.transform = `translate(${mid.x}px, ${mid.y}px) scale(${1 / (camera?.z || 1)}) translate(-50%, -50%)`;
      space.querySelector('.board-world').append(remove);
    } else picked$ = null;
  }

  // Each group's area: around its cards, with its name above them. Drawn again when cards move or change size.
  // A frame never takes in another group's card. Where a group's cards are spread among other groups' (cards placed by
  // hand, or before the Plan had phases), it gets a frame for each run of its cards that can be boxed alone, so every
  // group still shows. Arrange lays each group out in one area, with one frame.
  function drawGroups(at = places()) {
    const layer = space.querySelector('.board-groups'); if (!layer) return;
    const areas = groupBoxes(at).map(box => {
      const area = node('div', 'board-group-area'); area.style.transform = `translate(${box.left}px, ${box.top}px)`; area.style.width = `${box.right - box.left}px`; area.style.height = `${box.bottom - box.top}px`;
      area.append(node('span', 'board-group-name', box.name)); return area;
    });
    layer.replaceChildren(...areas);
  }
  // Each group's frames, as { name, left, top, right, bottom }, for the given cards: the Canvas's, or an export's.
  function groupBoxes(at, list = cards()) {
    const rects = list.map(card => { const p = at.get(card.id); return p && { group: card.group || NO_GROUP, left: p.x, top: p.y, right: p.x + WIDTH, bottom: p.y + height(card.id) }; }).filter(Boolean);
    const frame = rect => ({ left: rect.left - 16, top: rect.top - 34, right: rect.right + 16, bottom: rect.bottom + 16 });
    const join = (a, b) => ({ left: Math.min(a.left, b.left), top: Math.min(a.top, b.top), right: Math.max(a.right, b.right), bottom: Math.max(a.bottom, b.bottom) });
    const foreign = (box, name) => rects.some(rect => rect.group !== name && rect.left < box.right && rect.right > box.left && rect.top < box.bottom && rect.bottom > box.top);
    const areas = [];
    for (const name of groupsOf(list).keys()) {
      if (name === NO_GROUP) continue;
      const own = rects.filter(rect => rect.group === name).map(frame);
      if (!own.length) continue;
      let boxes = [own.reduce(join)];
      if (foreign(boxes[0], name)) {
        // Along the way the tree runs, each card joins the frame before it when that takes in no other group's card.
        own.sort((a, b) => flow === 'across' ? a.left - b.left || a.top - b.top : a.top - b.top || a.left - b.left);
        boxes = [];
        for (const box of own) { const last = boxes.at(-1), both = last && join(last, box); if (both && !foreign(both, name)) boxes[boxes.length - 1] = both; else boxes.push(box); }
        // Then any two frames that can be one are.
        for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) { const both = join(boxes[i], boxes[j]); if (!foreign(both, name)) { boxes[i] = both; boxes.splice(j, 1); j = i; } }
      }
      for (const box of boxes) areas.push({ name, ...box });
    }
    return areas;
  }
  function tools() {
    const bar = node('div', 'board-canvas-tools'); bar.setAttribute('role', 'toolbar'); bar.setAttribute('aria-label', 'Canvas');
    const tool = (text, label, handler, cls = '') => { const value = button(text, handler, `board-tool ${cls}`.trim()); value.setAttribute('aria-label', label); value.title = label; return value; };
    const undo = tool('Undo', `Undo${undos.length ? `: ${undos.at(-1).label}` : ''} (⌘Z)`, () => step(undos, redos)), redo = tool('Redo', `Redo${redos.length ? `: ${redos.at(-1).label}` : ''} (⇧⌘Z)`, () => step(redos, undos));
    undo.disabled = !undos.length; redo.disabled = !redos.length;
    const level = tool('100%', 'Zoom to 100%', () => { zoom(1 / camera.z); }, 'board-zoom-level');
    bar.append(undo, redo, node('span', 'board-tool-gap'), tool('−', 'Zoom out', () => zoom(1 / 1.2)), level, tool('+', 'Zoom in', () => zoom(1.2)), tool('Fit', 'Fit the cards in view', () => fit()), node('span', 'board-tool-gap'), tool('Arrange', 'Lay every card out by what it waits for', arrange), tool(flow === 'across' ? 'Across' : 'Down', flow === 'across' ? 'Arranged left to right. Switch to top to bottom' : 'Arranged top to bottom. Switch to left to right', turn));
    return bar;
  }
  // A card on the canvas is built again only when something it shows changes; the rest keep their elements, so a board of
  // a few hundred cards redraws in a few milliseconds when one changes (#97). Its place isn't part of this: it's only where
  // the element is moved to.
  let world$ = null, built = new Map();
  const nodeKey = card => JSON.stringify([{ ...card, at: undefined }, selected === card.id, filter, schedulesOf(card), (card.dependsOn || []).map(id => { const other = cardBy(id); return other ? [other.title, other.column] : null; })]);
  function canvasNode(card) {
    // A card without the chosen label stays in its place, faded, so the arrows around it still make sense.
    const item = node('div', `board-node${shown(card) ? '' : ' faded'}`); item.dataset.card = card.id;
    const face = cardButton(card, true);
    item.addEventListener('pointerenter', event => { if (event.pointerType !== 'touch' && !gesture) light(card.id); });
    item.addEventListener('pointerleave', () => { if (lit === card.id) unlight(); });
    item.addEventListener('focusin', () => light(card.id));
    item.addEventListener('focusout', event => { if (!item.contains(event.relatedTarget) && lit === card.id) unlight(); });
    face.addEventListener('pointerdown', event => startMove(event, card.id));
    face.addEventListener('keydown', event => nudge(event, card.id));
    face.setAttribute('aria-describedby', 'board-canvas-keys');
    // The dot on the right edge starts an arrow to a card that will wait for this one.
    const port = node('span', 'board-port'); port.setAttribute('aria-hidden', 'true'); port.title = 'Drag to a card that should wait for this one';
    port.addEventListener('pointerdown', event => startLink(event, card.id));
    const fitBranch = button('Fit branches', () => { light(card.id); frameBranch(card.id); }, 'board-branch-fit');
    fitBranch.title = `Fit “${card.title}” and its directly connected cards in view`;
    fitBranch.setAttribute('aria-label', fitBranch.title);
    item.append(face, port, fitBranch);
    return item;
  }
  function drawSpace() {
    // A drag keeps its cards under the pointer: anything that arrives meanwhile is drawn when it ends.
    if (gesture) { stale = true; return; }
    stale = false;
    // The frame is made once, and again only if something else took the canvas's place (a loading or error message).
    if (!world$ || world$.parentNode !== space) {
      world$ = node('div', 'board-world'); built = new Map();
      // Groups (#162) are labelled areas behind their cards.
      world$.append(node('div', 'board-groups'));
      const layer = svg('svg'); layer.setAttribute('class', 'board-links'); layer.setAttribute('aria-hidden', 'true'); layer.setAttribute('width', '1'); layer.setAttribute('height', '1');
      world$.append(layer);
      // The keyboard way to do what dragging does, read with each card (#26).
      const keys = node('p', 'sr-only', `${altKey} and the arrow keys move this card. Open it to choose which cards it waits for.`); keys.id = 'board-canvas-keys';
      space.replaceChildren(world$, tools(), node('p', 'board-canvas-hint', `Hover a card to see its branches. Click to open it, or choose Fit branches to bring its connections into view. Drag a card to place it, or use ${altKey} and the arrow keys. Drag its dot onto another card to make that card wait. Double-click empty space to add a card.`), keys);
    } else space.querySelector('.board-canvas-tools')?.replaceWith(tools());
    const world = world$, fresh = [], present = new Set();
    for (const card of cards()) {
      const key = nodeKey(card), had = built.get(card.id);
      present.add(card.id);
      if (had?.key === key) continue;
      const item = canvasNode(card);
      if (had) had.item.replaceWith(item); else world.append(item);
      built.set(card.id, { key, item }); fresh.push(item);
    }
    for (const [id, had] of built) if (!present.has(id)) { had.item.remove(); built.delete(id); }
    applyFocus();
    const at = places();
    for (const [id, { item }] of built) { const place = at.get(id); item.style.transform = `translate(${place.x}px, ${place.y}px)`; }
    drawGroups(at);
    space.querySelector('.board-canvas-empty')?.remove();
    if (!cards().length) space.append(node('p', 'board-canvas-empty', 'No cards yet. Double-click anywhere to add one, use New card, or use Draft with an agent.'));
    frame(() => {
      // Only cards just built can have changed height.
      let changed = false;
      for (const item of fresh) { if (!item.parentNode) continue; const measured = item.offsetHeight; if (measured && measured !== heights.get(item.dataset.card)) { heights.set(item.dataset.card, measured); changed = true; } }
      if (!camera) fit(true); else aim();
      // Cards not placed yet sit by their heights: once those are known, they're drawn again where they belong.
      const firstLook = !fitted && camera; if (camera) fitted = true;
      if (changed && cards().some(card => !card.at)) { const again = places(); for (const item of world.querySelectorAll('.board-node')) { const p = again.get(item.dataset.card); if (p) item.style.transform = `translate(${p.x}px, ${p.y}px)`; } drawLinks(again); drawGroups(again); if (firstLook) fit(true); }
      else { drawLinks(at); if (changed) drawGroups(at); }
    });
  }

  // ---- Gestures
  function follow(onMove, onEnd) {
    const move = event => onMove(event), end = event => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', end); window.removeEventListener('pointercancel', end); onEnd(event); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', end); window.addEventListener('pointercancel', end);
  }
  function startMove(event, id) {
    if (event.button !== 0 || gesture) return;
    const at = places(), start = at.get(id), origin = toWorld(event);
    // Only this card moves, so only its own arrows are drawn again on each move, from the places when the drag began.
    const item = built.get(id)?.item || space.querySelector(`.board-node[data-card="${id}"]`);
    const own = [...(space.querySelector('.board-links')?.children || [])].filter(line => line.dataset?.from === id || line.dataset?.to === id);
    gesture = { kind: 'move', id, at: { ...start }, start, moved: false };
    follow(next => {
      const point = toWorld(next), x = Math.round(start.x + point.x - origin.x), y = Math.round(start.y + point.y - origin.y);
      if (!gesture.moved && Math.hypot(x - start.x, y - start.y) < 4) return;
      gesture.moved = true; gesture.at = { x, y }; at.set(id, gesture.at);
      if (item) { item.style.transform = `translate(${x}px, ${y}px)`; item.classList.add('moving'); }
      for (const line of own) line.setAttribute('d', curve(at.get(line.dataset.from), at.get(line.dataset.to), height(line.dataset.from), height(line.dataset.to)).d);
      if (picked$?.includes(id)) space.querySelector('.board-link-remove')?.remove();
    }, () => {
      const done = gesture; gesture = null;
      space.querySelector('.board-node.moving')?.classList.remove('moving');
      if (!done.moved) { if (stale) drawSpace(); return; }
      moved = id; setTimeout(() => { if (moved === id) moved = null; }, 0);
      const before = cardBy(id)?.at || null;
      record(`Move ${title(id)}`, { [id]: before }, { [id]: done.at });
      place({ [id]: done.at });
    });
  }
  function startLink(event, from) {
    if (event.button !== 0 || gesture) return;
    event.preventDefault(); event.stopPropagation?.();
    gesture = { kind: 'link', from, to: null, over: null };
    // The new arrow is one line that follows the pointer; the others stay as they are until it's dropped.
    const at = places(), layer = space.querySelector('.board-links'), line = svg('path');
    line.setAttribute('class', 'board-link drafting'); line.setAttribute('marker-end', 'url(#board-link-head)');
    follow(next => {
      gesture.to = toWorld(next);
      const over = cardAt(gesture.to, at, from)?.id || null;
      if (over !== gesture.over) { space.querySelector('.board-node.link-target')?.classList.remove('link-target'); if (over) space.querySelector(`.board-node[data-card="${over}"]`)?.classList.add('link-target'); gesture.over = over; }
      const start = at.get(from), end = gesture.to, x0 = start.x + WIDTH, y0 = start.y + height(from) / 2, bend = Math.max(40, Math.abs(end.x - x0) / 2);
      line.setAttribute('d', `M${x0} ${y0} C${x0 + bend} ${y0} ${end.x - bend} ${end.y} ${end.x} ${end.y}`);
      if (!line.parentNode) layer?.append(line);
    }, () => {
      line.remove();
      const target = gesture.over; gesture = null;
      space.querySelector('.board-node.link-target')?.classList.remove('link-target');
      if (target) connect(from, target); else if (stale) drawSpace(); else drawLinks();
    });
  }
  function startPan(event) {
    if (event.button !== 0 || gesture || event.target.closest?.('.board-node, .board-canvas-tools, .board-link-remove')) return;
    const origin = { x: event.clientX, y: event.clientY, cx: camera.x, cy: camera.y };
    gesture = { kind: 'pan', dragged: false }; space.classList.add('panning');
    if (picked$) { picked$ = null; drawLinks(); }
    follow(next => { if (Math.hypot(next.clientX - origin.x, next.clientY - origin.y) > 3) gesture.dragged = true; camera = { ...camera, x: origin.cx + next.clientX - origin.x, y: origin.cy + next.clientY - origin.y }; aim(); }, () => { const clicked = !gesture.dragged; gesture = null; space.classList.remove('panning'); if (stale) drawSpace(); if (clicked) unlight(); });
  }
  // Alt and an arrow key move the focused card, for those who'd rather not drag.
  function nudge(event, id) {
    const by = { ArrowLeft: [-20, 0], ArrowRight: [20, 0], ArrowUp: [0, -20], ArrowDown: [0, 20] }[event.key];
    if (!by || !event.altKey) return;
    event.preventDefault();
    const from = places().get(id), to = { x: from.x + by[0], y: from.y + by[1] };
    record(`Move ${title(id)}`, { [id]: cardBy(id)?.at || null }, { [id]: to });
    place({ [id]: to });
  }

  // ---- Changes, and undoing them
  // Canvas changes show at once and are saved behind; one that fails reloads the board as it is.
  async function quietly(path, input) {
    const request = ++written, from = era; writes++; failure = '';
    try { const result = await api.post(path, input); if (from !== era) return true; writes--; if (request === written && result.board) { board = own(result.board); render(); } return true; }
    catch (error) { if (from !== era) return false; writes--; failure = error.message; showError(); await load(); return false; }
  }
  function place(positions) {
    for (const [id, at] of Object.entries(positions)) { const card = cardBy(id); if (card) card.at = at; }
    render();
    return quietly('/api/board/place', { positions });
  }
  // Waits are part of what an agent is told, so they change through the card's own edit, which checks for circles.
  function setWaits(id, change) {
    const card = cardBy(id); if (!card) return Promise.resolve(false);
    const dependsOn = change(card.dependsOn || []);
    card.dependsOn = dependsOn; render();
    return quietly(`/api/board/cards/${id}/edit`, { dependsOn, revision: card.revision });
  }
  async function connect(from, to) {
    const card = cardBy(to);
    if (!card || card.dependsOn?.includes(from)) { drawSpace(); return; }
    if (card.column === 'doing') { failure = `An agent is working on ${title(to)}. Stop it before changing what it waits for.`; showError(); drawSpace(); return; }
    if (await setWaits(to, waits => [...waits, from])) { record(`${title(to)} waits for ${title(from)}`, null, null, { undo: () => setWaits(to, waits => waits.filter(id => id !== from)), redo: () => setWaits(to, waits => [...new Set([...waits, from])]) }); api.announce(`${title(to)} now waits for ${title(from)}.`); }
  }
  async function disconnect(from, to) {
    picked$ = null;
    if (cardBy(to)?.column === 'doing') { failure = `An agent is working on ${title(to)}. Stop it before changing what it waits for.`; showError(); drawSpace(); return; }
    if (await setWaits(to, waits => waits.filter(id => id !== from))) { record(`${title(to)} stops waiting for ${title(from)}`, null, null, { undo: () => setWaits(to, waits => [...new Set([...waits, from])]), redo: () => setWaits(to, waits => waits.filter(id => id !== from)) }); api.announce(`${title(to)} no longer waits for ${title(from)}.`); }
  }
  // Down or across: the way the tree runs. Choosing one lays every card out again, as one step to undo.
  function turn() {
    flow = flow === 'across' ? 'down' : 'across'; try { localStorage.setItem(FLOW_KEY, flow); } catch { /* A convenience only. */ }
    api.announce(flow === 'across' ? 'The tree now runs left to right.' : 'The tree now runs top to bottom.');
    arrange(); drawSpace();
  }
  function arrange() {
    const all = cards(); if (!all.length) return;
    const before = Object.fromEntries(all.map(card => [card.id, card.at || null])), after = Object.fromEntries([...layout(all, 0, 0)].map(([id, at]) => [id, at]));
    record('Arrange', before, after);
    place(after).then(() => fit(true));
  }
  // A move undoes to the places before it; an arrow undoes with its own pair of changes.
  function record(label, before, after, own = null) {
    undos.push(own ? { label, ...own } : { label, undo: () => place(before), redo: () => place(after) });
    if (undos.length > 100) undos.shift();
    redos = []; refreshTools();
  }
  async function step(from, to) {
    const entry = from.pop(); if (!entry) return;
    const ok = await (from === undos ? entry.undo() : entry.redo());
    if (ok !== false) { to.push(entry); api.announce(`${from === undos ? 'Undone' : 'Redone'}: ${entry.label}.`); }
    refreshTools();
  }
  function refreshTools() {
    const bar = space.querySelector('.board-canvas-tools');
    if (!bar || view !== 'canvas') return;
    bar.replaceWith(tools()); aim();
  }

  function showView(next) {
    view = next; try { localStorage.setItem(VIEW_KEY, next); } catch {}
    for (const [id, mode] of [['board-columns-mode', 'columns'], ['board-canvas-mode', 'canvas'], ['board-outline-mode', 'outline']]) $(id)?.setAttribute('aria-pressed', String(view === mode));
    picked$ = null; render();
  }
  // Export (#97) asks which format: Markdown, a picture of the Canvas, or a PDF of both. With cards closed to agents it also
  // offers to include them, off by default.
  function exportChoice() {
    const menu = $('board-export-menu'), closed = cards().filter(shut).length;
    if (!menu) { exportBoard('md', false); return; }
    if (!menu.hidden) { menu.hidden = true; $('board-export').setAttribute('aria-expanded', 'false'); return; }
    const include = $('board-export-include');
    if (include) include.checked = false;
    if ($('board-export-include-row')) $('board-export-include-row').hidden = !closed;
    if ($('board-export-closed')) $('board-export-closed').textContent = `Include ${board?.closed ? 'the closed Plan' : plural(closed, 'closed card')}`;
    menu.hidden = false; $('board-export').setAttribute('aria-expanded', 'true'); menu.querySelector('button')?.focus();
  }
  function saveBlob(blob, name) {
    const url = URL.createObjectURL(blob), link = document.createElement('a');
    link.href = url; link.download = name; document.body?.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const workspaceName = () => { const state = api.getState(), project = (state.projects || []).find(item => item.id === state.projectId); return project?.displayName || project?.name || ''; };
  // What the picture shows: the cards exported, where the Canvas has them, with the arrows and phase frames between them.
  function chartOf(includeClosed) {
    const list = cards().filter(card => includeClosed || !shut(card)), keep = new Set(list.map(card => card.id)), at = places(), left = cards().length - list.length;
    const day = new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
    return {
      width: WIDTH, heading: workspaceName() ? `Plan · ${workspaceName()}` : 'Plan',
      subheading: `Exported from Codeshi on ${day} · ${plural(list.length, 'card')}`,
      note: left ? `${plural(left, 'card')} closed to agents ${left === 1 ? 'is' : 'are'} left out.` : includeClosed && list.some(shut) ? 'Includes cards closed to agents: keep this where agents can’t read it.' : '',
      cards: list.map(card => { const who = whoOf(card), place = at.get(card.id); return { x: place.x, y: place.y, h: height(card.id), title: card.title, status: card.draft ? draftWord(card) : STATUS[card.column], tone: card.draft ? 'draft' : card.column, who: who.smart ? `Auto · ${who.text}` : who.text, gist: cardGist(card.notes), labels: card.labels || [], draft: Boolean(card.draft), closed: shut(card) }; }),
      links: links().filter(([from, to]) => keep.has(from) && keep.has(to)).map(([from, to]) => ({ ...curve(at.get(from), at.get(to), height(from), height(to)), done: cardBy(from).column === 'done' })),
      frames: groupBoxes(at, list),
    };
  }
  async function exportBoard(format = 'md', includeClosed = false) {
    const menu = $('board-export-menu'); if (menu) { menu.hidden = true; $('board-export').setAttribute('aria-expanded', 'false'); }
    const draw = window.codeshiPlanExport;
    try {
      if (format === 'png') {
        if (!draw) throw new Error('Images can’t be made in this window.');
        const chart = chartOf(includeClosed);
        if (!chart.cards.length) throw new Error('There are no cards to put in a picture.');
        saveBlob(await draw.png(draw.draw(chart)), 'codeshi-plan.png');
        api.announce('Plan saved as an image.'); return;
      }
      const result = await api.api(`/api/board/export${includeClosed ? '?closed=include' : ''}`);
      if (format === 'pdf') {
        if (!draw) throw new Error('PDFs can’t be made in this window.');
        const chart = chartOf(includeClosed), picture = chart.cards.length ? draw.draw(chart).toDataURL('image/png') : '';
        const html = draw.page({ title: chart.heading, subtitle: workspaceName() ? `Workspace: ${workspaceName()}` : '', markdown: result.markdown, picture });
        const save = window.relayDesktop?.savePlanPdf;
        if (save) { const saved = await save({ html, name: `${chart.heading.replace(/[\\/:*?"<>|]/g, '-')}.pdf` }); if (saved) api.announce(`Plan saved as ${saved.name || 'a PDF'}.`); return; }
        printPage(html); return;
      }
      saveBlob(new Blob([result.markdown], { type: 'text/markdown' }), result.filename || 'codeshi-board.md');
      api.announce('Board saved as Markdown.');
    } catch (error) { failure = error.message; showError(); }
  }
  // In a browser, with no app to print the PDF, the system's print dialog does it: Save as PDF is one of its choices. The
  // page is in a frame that can't run scripts.
  function printPage(html) {
    const frame$ = document.createElement('iframe');
    frame$.setAttribute('sandbox', 'allow-same-origin allow-modals'); frame$.setAttribute('aria-hidden', 'true'); frame$.tabIndex = -1;
    frame$.style.cssText = 'position:fixed;width:0;height:0;border:0;opacity:0;pointer-events:none';
    frame$.addEventListener('load', () => { try { frame$.contentWindow.print(); } finally { setTimeout(() => frame$.remove(), 60000); } }, { once: true });
    frame$.srcdoc = html; document.body.append(frame$);
  }

  function render() {
    if (!showing) { entry(); const bar = $('plan-threads'); if (bar) bar.hidden = true; emptyState(false); return; }
    paintMode(); drawThreads();
    // Run (#191) is one list of the cards that started; the views, filters and drafts are Draft's.
    if (mode === 'run') { drawRunView(); if (board) { drawClosed(); drawProgress(); drawRuns(); } renderDrawer(); drawContext(); showError(); entry(); return; }
    drawRunView();
    const onCanvas = view === 'canvas', outline = view === 'outline';
    $('board-canvas').classList.toggle('canvas-mode', onCanvas); $('board-columns').hidden = view !== 'columns'; space.hidden = !onCanvas; $('board-outline').hidden = !outline;
    for (const [id, mode] of [['board-columns-mode', 'columns'], ['board-canvas-mode', 'canvas'], ['board-outline-mode', 'outline']]) $(id)?.setAttribute('aria-pressed', String(view === mode));
    drawEarlier();
    if (!board) { const message = node('p', 'plan-view-empty', failure ? `The Plan couldn’t be loaded. ${failure}` : 'Loading the Plan…'); (onCanvas ? space : outline ? $('board-outline') : $('board-columns')).replaceChildren(message); drawContext(); return; }
    drawFilter(); drawDrafts(); drawClosed(); drawProgress(); drawRuns();
    // With no cards and nothing being drafted, the Plan starts here: an agent drafts it, or you write the first card.
    const starting = !cards().length && !planningPlan();
    $('board-start').hidden = !starting;
    $('board-canvas').classList.toggle('starting', starting);
    if (starting) { $('board-columns').hidden = true; space.hidden = true; $('board-outline').hidden = true; }
    const ready = cards().filter(card => card.column === 'ready');
    $('board-run-ready').disabled = busy || !ready.some(runnable);
    $('board-run-ready').title = ready.length ? 'Choose Ready cards to run' : 'Nothing is in Ready';
    const timed = $('board-schedules'), waitingFor = schedules().filter(item => item.missed).length, active = schedules().filter(item => !item.paused && (item.nextAt || item.waiting)).length;
    if (timed) { const count = $('board-schedules-count'); count.textContent = String(waitingFor || active || ''); count.hidden = !(waitingFor || active); timed.dataset.state = waitingFor ? 'missed' : ''; timed.title = waitingFor ? `${plural(waitingFor, 'scheduled run')} didn’t start` : active ? `${plural(active, 'schedule')} waiting` : 'Run a card or a prompt at a set time'; }
    // Typing keeps its place: the columns are drawn again only when the cards change.
    const where = onCanvas ? space : outline ? $('board-outline') : $('board-columns'), focused = document.activeElement?.closest?.(onCanvas ? '#board-space' : outline ? '#board-outline' : '#board-columns') ? document.activeElement.dataset?.card : null;
    if (starting) { /* The start step stands in for the cards. */ } else if (onCanvas) drawSpace(); else if (outline) drawOutline(); else drawColumns();
    if (focused) where.querySelector(`${outline ? '.board-outline-card' : '.board-card'}[data-card="${focused}"]`)?.focus();
    renderDrawer(); drawContext(); showError(); entry();
  }
  // Where the Plan stands, in one line beside the views: done of all, then what's working, waiting for you, or blocked.
  function drawProgress() {
    const line = $('board-progress'); if (!line) return;
    const all = cards(), live = all.filter(card => !card.draft), count = column => live.filter(card => card.column === column).length;
    const needs = live.filter(needsSubtasks).length, drafts = all.length - live.length;
    const parts = live.length ? [`${count('done')} of ${plural(live.length, 'card')} done`, count('doing') ? `${count('doing')} working` : '', count('review') ? `${count('review')} to review` : '', needs ? `${needs} need subtasks` : '', count('ready') - live.filter(card => card.column === 'ready' && needsSubtasks(card)).length > 0 ? `${count('ready') - live.filter(card => card.column === 'ready' && needsSubtasks(card)).length} ready` : ''].filter(Boolean) : [];
    if (drafts) parts.push(plural(drafts, 'draft'));
    // A status line is read out when it's rebuilt, so it's rebuilt only when what it says changes, not on every update of
    // a long run. The time and tokens after it are kept up to date by paintTotals, and aren't read out.
    const drawn = JSON.stringify([parts, live.length ? Math.round(count('done') / live.length * 100) : null]);
    if (line.dataset.drawn === drawn && line.querySelector('.board-progress-used')) { paintTotals(); tick(); return; }
    line.dataset.drawn = drawn;
    line.replaceChildren();
    if (live.length) { const bar = node('span', 'board-progress-bar'), fill = node('span', 'board-progress-fill'); fill.style.width = `${Math.round(count('done') / live.length * 100)}%`; bar.append(fill); bar.setAttribute('aria-hidden', 'true'); line.append(bar); }
    // What the cards' tasks have used so far follows, kept up to date by paintTotals.
    const used = node('span', 'board-progress-used'); used.hidden = true; used.setAttribute('aria-hidden', 'true');
    line.append(node('span', '', parts.join(' · ')), used);
    line.hidden = !parts.length;
    paintTotals(); tick();
  }
  // The label filter appears once a card has a label. A label no card has any more stops being the filter.
  function drawFilter() {
    const pick = $('board-label-filter'); if (!pick) return;
    const labels = allLabels();
    if (filter && !labels.some(item => item.name.toLowerCase() === filter)) filter = '';
    pick.hidden = !labels.length && !filter;
    pick.classList.toggle('active', Boolean(filter));
    const want = JSON.stringify([labels, filter]);
    if (pick.dataset.drawn === want) return;
    const option = (value, text) => { const item = node('option', '', text); item.value = value; return item; };
    pick.replaceChildren(option('', 'All labels'), ...labels.map(item => option(item.name.toLowerCase(), `${item.name} (${item.count})`)));
    pick.value = filter; pick.dataset.drawn = want;
  }
  $('board-label-filter')?.addEventListener('change', () => {
    filter = $('board-label-filter').value; render();
    const name = allLabels().find(item => item.name.toLowerCase() === filter)?.name, count = cards().filter(shown).length;
    api.announce(filter ? `Showing ${plural(count, 'card')} labelled ${name}.` : 'Showing every card.');
  });

  // The Plan button (#162) says what waits for you: drafted cards first, then cards to review, then how many are working.
  function entry() {
    const button = $('open-plan'); if (!button) return;
    button.disabled = !api.getState().projectId;
    const drafts = cards().filter(card => card.draft).length, waiting = cards().filter(card => card.column === 'review').length, working = cards().filter(card => card.column === 'doing').length;
    const planning = api.getState().conversation?.orchestrations?.[0]?.status === 'planning';
    const suggesting = board?.suggest?.status === 'running' || api.getState().conversation?.boardSuggest?.status === 'running';
    const splitting = (board?.splits || []).some(item => item.status === 'running');
    const [state, short, long] = planning ? ['planning', 'Planning…', 'Plan: an agent is drafting cards.'] : splitting && !suggesting ? ['planning', 'Splitting…', 'Plan: an agent is splitting cards into subtasks.'] : suggesting ? ['planning', 'Suggesting…', 'Plan: an agent is suggesting next cards.'] : drafts ? ['ready', String(drafts), `Plan: ${plural(drafts, 'drafted card')} waiting for you to accept or discard.`] : waiting ? ['ready', String(waiting), `Plan: ${plural(waiting, 'card')} to review.`] : working ? ['running', String(working), `Plan: ${plural(working, 'card')} working.`] : ['none', '', 'Plan: plan, run and review this workspace’s cards.'];
    // This runs on every update from the chat, so it writes only what changed: writing the same words again would lay
    // the top bar out and paint it again each time, all through a long run.
    if (button.dataset.state !== state) button.dataset.state = state;
    const label = showing ? t('Exit Plan: return to chat and panels') : long;
    if (button.title !== label) { button.title = label; button.setAttribute('aria-label', label); }
    const badge = $('open-plan-state');
    if (badge) { const text = showing ? '' : short; if (badge.textContent !== text) badge.textContent = text; if (badge.hidden !== !text) badge.hidden = !text; }
  }

  // What to do once the Plan shows: a new card written from a prefill, or a Plan thread (the Plan chat or a card's task).
  let then = null, readyThread = null;
  const isPlanTaskId = id => Boolean(id && (planThreads().has(id) || (api.getState().conversation?.parallelTasks || []).some(task => task.id === id && !task.managed && (task.board || task.purpose === 'plan-chat'))));
  function open(prefill = null) {
    if (!api.getState().projectId) return false;
    // A new card is written in Draft.
    if (showing) { if (prefill && (mode === 'draft' || setMode('draft', { announce: false }))) openNew('backlog', null, prefill); return true; }
    then?.done?.();
    then = prefill ? { prefill } : null;
    return window.relayFlow?.plan?.() !== false;
  }
  async function openThread(taskId = null) {
    if (!api.getState().projectId) return false;
    const target = taskId || null;
    const isChat = !target || target === planChatId() || (api.getState().conversation?.parallelTasks || []).some(task => task.id === target && task.purpose === 'plan-chat');
    // A card's task opens in Run, with its card chosen; the Plan chat opens in Draft (#191).
    if (showing) {
      showChat();
      if (isChat) { if (mode !== 'draft' && !setMode('draft', { chat: false })) return false; chatFailed = false; await openChat({ focus: true }); }
      else {
        runWant = target; runCard = cardOfTask(target)?.id || null; if (runCard) runWant = null;
        if (mode !== 'run') { if (!setMode('run', { chat: false })) return false; } else { runDrawn = null; render(); }
        if (api.getState().taskId !== target) await api.setTask(target);
        drawThreads();
        $('message-input')?.focus();
      }
      return true;
    }
    then?.done?.();
    let resolveReady;
    const waitReady = new Promise(resolve => { resolveReady = resolve; });
    then = { taskId: target, isChat, showChat: true, done: resolveReady };
    const moved = window.relayFlow?.plan?.() !== false;
    if (!moved) { then = null; resolveReady(); return false; }
    await waitReady;
    if (readyThread) await readyThread;
    return true;
  }
  async function openRunView(taskId = null) {
    if (taskId) return openThread(taskId);
    if (!api.getState().projectId) return false;
    if (showing) return setMode('run');
    then?.done?.();
    then = { run: true };
    return window.relayFlow?.plan?.() !== false;
  }
  function show() {
    if (showing) return;
    showing = true; dialog.hidden = false;
    selected = null; draft = null; failure = ''; drawn = null; runDrawn = null;
    const next = then; then = null; readyThread = null;
    // Opening on a card's task, or from the line in Normal and Flow, is Run; opening on the Plan chat is Draft. Otherwise
    // the Plan opens as you left it.
    if (next?.run || (next?.taskId && !next.isChat)) { mode = 'run'; if (next.taskId) { runWant = next.taskId; runCard = null; } }
    else if (next?.isChat || next?.prefill) mode = 'draft';
    try { localStorage.setItem(MODE_KEY, mode); } catch { /* A convenience only. */ }
    if (next?.showChat) showChat();
    render(); chatAttention();
    // The chat you were on comes back when you leave; a card's task you were on stays open beside the Plan.
    before = api.getState().taskDraft ? null : api.getState().taskId || null; chatFailed = false;
    if (next?.taskId && !next.isChat) {
      readyThread = (api.getState().taskId === next.taskId ? Promise.resolve() : api.setTask(next.taskId)).then(() => { if (!showing) return; drawThreads(); $('message-input')?.focus(); }).catch(error => api.showNotice(error.message));
    } else if (next?.showChat) {
      readyThread = !onPlanThread() || next.isChat ? openChat({ focus: true }) : Promise.resolve().then(() => { if (!showing) return; drawThreads(); $('message-input')?.focus(); });
    } else if (mode === 'run') {
      drawThreads();
    } else {
      if (!onPlanThread()) openChat(); else drawThreads();
    }
    next?.done?.();
    load().then(() => {
      if (!showing) return;
      // Run shows the chat of the card it opens on: the one asked for, or the first that needs you.
      if (mode === 'run' && !next?.taskId) { const pick = (runCard && cardBy(runCard)) || firstRun(); if (pick) pickRun(pick.id); else if (!onPlanThread()) openChat(); }
      if (next?.prefill) openNew('backlog', null, next.prefill);
      // Focus lands on the first card so the keys work at once, but without the ring: opening the Plan isn't choosing a card.
      else if (!next?.showChat && !next?.taskId) (view === 'canvas' ? space : view === 'outline' ? $('board-outline') : $('board-columns')).querySelector('[data-card]')?.focus({ focusVisible: false });
    });
  }
  function hide() {
    if (!showing) return;
    showing = false; dialog.hidden = true; then?.done?.(); then = null; readyThread = null; tick();
    selected = null; draft = null; sdraft = null; drawn = null; picked$ = null; suggestConfirm = null;
    const menu = $('board-export-menu'); if (menu) menu.hidden = true;
    drafting = false; replaces = null; leftOut = { card: null }; drawContext(); entry();
    const back = before; before = null; chatFailed = false;
    if (onPlanThread() || isPlanTaskId(api.getState().taskId)) api.setTask(back && !isPlanTaskId(back) ? back : null).catch(error => api.showNotice(error.message));
    window.relayTaskThreads?.refresh?.();
  }
  // Esc lets go of a chosen arrow, then closes the card beside the board. It never leaves the Plan: Exit Plan does.
  const onEscape = event => {
    if (!showing || event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return;
    if (document.querySelector('dialog[open]') || !$('board-export-menu')?.hidden || [...document.querySelectorAll('.approval-scope-menu')].some(menu => !menu.hidden)) return;
    if ((window.relayFiles?.shown ? window.relayFiles.shown() : !$('file-preview')?.hidden) || !$('conversation-search')?.hidden) return;
    if (picked$) { event.preventDefault(); picked$ = null; drawLinks(); }
    else if (selected) { event.preventDefault(); closeDrawer(); }
  };
  dialog.addEventListener('keydown', onEscape);
  document.addEventListener('keydown', onEscape);
  $('board-mode-draft')?.addEventListener('click', () => setMode('draft'));
  $('board-mode-run')?.addEventListener('click', () => setMode('run'));
  $('board-stop-all')?.addEventListener('click', () => { const live = cards().filter(card => card.column === 'doing'); if (live.length && window.confirm(`Stop ${plural(live.length, 'card')} working or waiting to start?`)) act('/api/board/stop', { ids: live.map(card => card.id) }, () => api.announce('Stopped the Plan’s cards.')); });
  $('board-columns-mode')?.addEventListener('click', () => showView('columns'));
  $('board-canvas-mode')?.addEventListener('click', () => showView('canvas'));
  $('board-outline-mode')?.addEventListener('click', () => showView('outline'));
  // In the List, Up and Down step from card to card across groups, and Home and End go to the first and last card. Tab still
  // stops at every card and group button.
  $('board-outline')?.addEventListener('keydown', event => {
    const keys = ['ArrowUp', 'ArrowDown', 'Home', 'End'];
    if (!keys.includes(event.key) || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || !event.target.closest?.('.board-outline-card')) return;
    const all = [...$('board-outline').querySelectorAll('.board-outline-card')], at = all.indexOf(event.target.closest('.board-outline-card'));
    const next = { ArrowUp: all[at - 1], ArrowDown: all[at + 1], Home: all[0], End: all[all.length - 1] }[event.key];
    event.preventDefault(); next?.focus();
  });
  $('board-earlier-open')?.addEventListener('click', () => window.relayPlanView?.open());
  $('board-export')?.addEventListener('click', exportChoice);
  for (const format of ['md', 'png', 'pdf']) $(`board-export-${format}`)?.addEventListener('click', () => exportBoard(format, Boolean($('board-export-include')?.checked && $('board-export-include-row')?.hidden === false)));
  $('board-export-menu')?.addEventListener('keydown', event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); $('board-export-menu').hidden = true; $('board-export').setAttribute('aria-expanded', 'false'); $('board-export').focus(); } });
  dialog.addEventListener('click', event => { const menu = $('board-export-menu'); if (menu && !menu.hidden && !event.target?.closest?.('#board-export-menu, #board-export')) { menu.hidden = true; $('board-export').setAttribute('aria-expanded', 'false'); } });
  $('board-agents')?.addEventListener('click', () => setClosed(board?.closed !== true));
  // The canvas: drag empty space to pan, scroll to pan, pinch or ⌘-scroll to zoom, double-click for a new card there.
  const onCard = event => event.target?.closest?.('.board-node') || event.target?.closest?.('.board-canvas-tools') || event.target?.closest?.('.board-link-remove') || event.target?.closest?.('.board-link-events');
  space.addEventListener('pointerdown', startPan);
  space.addEventListener('wheel', event => {
    if (!camera) return;
    event.preventDefault();
    if (event.ctrlKey || event.metaKey) zoom(Math.exp(-event.deltaY * 0.01), event);
    else { camera = { ...camera, x: camera.x - event.deltaX, y: camera.y - event.deltaY }; aim(); }
  }, { passive: false });
  space.addEventListener('dblclick', event => {
    if (!camera || onCard(event)) return;
    const point = toWorld(event);
    openNew('backlog', { x: Math.round(point.x - WIDTH / 2), y: Math.round(point.y - 20) });
  });
  // ⌘Z and ⇧⌘Z undo and redo canvas changes (and draft accept/discard in any view); Delete takes away the chosen arrow. Typing in a field keeps its own undo.
  dialog.addEventListener('keydown', event => {
    if (!board) return;
    const target = event.target, typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(target?.tagName) || target?.isContentEditable || target?.closest?.('#board-drawer');
    if (typing) return;
    const key = String(event.key || '').toLowerCase(), command = event.metaKey || event.ctrlKey;
    if (command && key === 'z') {
      const stack = event.shiftKey ? redos : undos, top = stack.at(-1);
      if (view === 'canvas' || top?.anyView) { event.preventDefault(); step(stack, event.shiftKey ? undos : redos); }
    } else if (command && key === 'y') {
      const top = redos.at(-1);
      if (view === 'canvas' || top?.anyView) { event.preventDefault(); step(redos, undos); }
    } else if (view === 'canvas' && (key === 'delete' || key === 'backspace') && picked$) { event.preventDefault(); disconnect(...picked$); }
  });
  $('board-chat')?.addEventListener('click', () => { setChat(true); $('message-input')?.focus(); });
  $('plan-chat-hide')?.addEventListener('click', () => { setChat(false); $('board-chat')?.focus(); });
  // With no cards yet, the Plan starts with an agent drafting it from the chat, a brief or spec, or a card you write.
  const startDrafting = () => { setChat(true); setDrafting(true); };
  $('board-start-draft')?.addEventListener('click', startDrafting);
  $('board-start-brief')?.addEventListener('click', () => { startDrafting(); $('attachment-input')?.click(); });
  $('board-start-card')?.addEventListener('click', () => openNew('backlog'));
  // The More menu closes once a choice is made; Export stays open while it asks which format, and what to include.
  $('board-more-menu')?.addEventListener('click', event => {
    const item = event.target?.closest?.('button'), menu = $('board-more-menu');
    if (!item || item.id === 'board-export' && !$('board-export-menu')?.hidden) return;
    menu?.hidePopover?.();
  });
  $('board-more-menu')?.addEventListener('toggle', event => { if (event.newState === 'closed' && $('board-export-menu')) { $('board-export-menu').hidden = true; $('board-export')?.setAttribute('aria-expanded', 'false'); } });
  // A card open as a dialog keeps Tab inside it, wrapping from its last control to its first and back.
  $('board-drawer').addEventListener('keydown', event => {
    const aside = $('board-drawer');
    if (event.key !== 'Tab' || event.isComposing || aside.getAttribute('aria-modal') !== 'true') return;
    const list = reachable(aside);
    if (!list.length) { event.preventDefault(); return; }
    const first = list[0], last = list.at(-1), active = document.activeElement;
    if (event.shiftKey && (active === first || active === aside)) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && active === last) { event.preventDefault(); first.focus(); }
  });
  $('board-drawer-close').addEventListener('click', closeDrawer);
  $('board-card-shade')?.addEventListener('click', closeDrawer);
  $('board-new').addEventListener('click', () => openNew('backlog'));
  $('board-run-ready').addEventListener('click', () => openRun());
  $('board-schedules')?.addEventListener('click', () => { if (selected === 'schedules') { closeDrawer(); return; } if (selected && dirty() && !window.confirm('Leave this card without saving your changes?')) return; rememberOpener(); selected = 'schedules'; draft = null; sdraft = null; failure = ''; drawn = null; render(); focusDrawer(); });
  // Leaving the Plan, or its workspace, asks first when a card has unsaved edits.
  const canLeave = () => !dirty() || window.confirm('Leave this card without saving your changes?');
  { let chat = null; try { chat = localStorage.getItem(CHAT_KEY); } catch { /* A convenience only. */ } setChat(chat !== 'hidden', false); }
  // The board is read again when its cards or their tasks change: the workspace chat says when, and so do the tasks. A task
  // starting or ending a run is part of that, so a major card's subtasks move on even while the chat shows another task;
  // what a run is doing within it is drawn in place instead (patchLive).
  let project = null;
  window.addEventListener('relay-state', () => {
    const state = api.getState();
    // Another workspace: the Plan stays and shows that workspace's cards, as Flow stays on.
    if (state.projectId !== project) {
      project = state.projectId; era++; writes = 0; loading++; drafting = false; replaces = null; answers = new Map(); leftOut = { card: null }; board = null; seen = null; camera = null; fitted = false; heights = new Map(); undos = []; redos = []; draftNotice = null; suggestConfirm = null; picked$ = null; filter = ''; threads = new Map(); asked = new Map(); said = new Map(); replies = new Map(); replying = new Map(); heard = new Map();
      selected = null; draft = null; sdraft = null; drawn = null; failure = ''; picked = new Set(); chatTask = null; before = null; chatFailed = false; runCard = null; runWant = null; runAll = false; runDrawn = null;
      if (showing) { renderDrawer(); render(); }
    }
    chatAttention();
    // The Plan view never shows the Workspace chat: going to it, by a shortcut or a notice, opens the Plan chat instead.
    if (showing && state.projectId && state.ready && !state.taskId && !state.taskDraft && !chatFailed && !(mode === 'run' && board && chatOf(firstRun()))) openChat();
    if (showing) drawThreads();
    const key = JSON.stringify([state.projectId, state.conversation?.boardRevision, state.conversation?.boardSuggest ? [state.conversation.boardSuggest.id, state.conversation.boardSuggest.status, state.conversation.boardSuggest.phase, state.conversation.boardSuggest.toolCount] : null, (state.conversation?.parallelTasks || []).map(task => [task.id, task.status, task.approvals, task.hasWorktree, task.testing, Boolean(task.runningProvider), task.runningModel])]);
    if (key === seen) { entry(); if (showing) { drawEarlier(); if (board) drawDrafts(); drawContext(); patchLive(); } return; }
    seen = key;
    if (state.projectId) load(); else entry();
  });
  // open({ title, notes }) opens the Plan with a new card written from them, as Write it yourself does.
  // close() goes back to Normal, or to Flow when routing was on. showChat() opens the chat beside the Plan.
  // openRun() opens the Plan in Run (#191), as the line in Normal and Flow does; openTask(id) opens a card's task there.
  window.relayBoard = { open, openTask: openThread, openRun: openRunView, mode: () => mode, show, hide, canLeave, showChat, asking, openChat: () => openChat({ focus: true }), chatTaskId: () => planChatId(), onPlanChat: () => showing && onPlanChat(), close: () => showing ? window.relayFlow?.setView?.('normal') !== false : true, isOpen: () => showing, reload: load, drafts: () => cards().filter(card => card.draft) };
})();
