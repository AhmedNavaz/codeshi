(() => {
  'use strict';
  const $ = id => document.getElementById(id), api = window.relayUI;
  const el = (tag, text, cls) => { const node = document.createElement(tag); if (text !== undefined) node.textContent = text; if (cls) node.className = cls; return node; };
  const name = provider => provider === 'gemini' ? 'Gemini' : provider === 'claude' ? 'Claude' : 'Codex';
  const title = value => value === 'xhigh' ? 'X-High' : value ? value[0].toUpperCase() + value.slice(1) : 'Provider default';
  const duration = ms => { const seconds = Math.max(0, Math.floor(ms / 1000)); return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`; };
  const date = value => !value || Number.isNaN(new Date(value).getTime()) ? 'Date unavailable' : new Date(value).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true });
  const action = (text, fn, cls) => { const button = el('button', text, cls); button.type = 'button'; button.addEventListener('click', fn); return button; };
  const external = async url => { if (window.relayDesktop) await window.relayDesktop.openExternal(url); else window.open(url, '_blank', 'noopener,noreferrer'); };
  const catalog = {}, loadingModels = {}, attemptedModels = {};
  let modelSignature = '', lastProject = null, inspectedRun = null;
  const dismissedSteps = new Set();
  const nextStepsKey = () => { const state = api.getState(); return state.projectId + ':' + state.conversation?.lastRun?.id; };
  // Untracked folders (git status entries ending in '/') stay collapsed as one row everywhere so they never inflate
  // tracked change counts or bury real edits under scratch/asset folders.
  const isUntrackedFolder = file => Boolean(file && file.code === '??' && String(file.path || '').endsWith('/'));
  const folderFileCount = file => file?.fileCount || file?.files?.length || 0;
  const trackedChanges = repo => (repo?.changes || []).filter(file => !isUntrackedFolder(file));
  const untrackedFolders = repo => (repo?.changes || []).filter(isUntrackedFolder);
  const filesIn = () => 1;
  // Tracked/file changes in a folder (excluding collapsed untracked folders so counts match the listed edits).
  // Entries past the first 100 count as one file each.
  const fileTotal = repo => trackedChanges(repo).length + Math.max(0, (repo?.totalChanges || 0) - (repo?.changes?.length || 0));
  const untrackedFolderTotal = repo => untrackedFolders(repo).length;
  const gitFileTotal = data => data?.repositories?.length ? data.repositories.filter(repo => repo.available).reduce((sum, repo) => sum + fileTotal(repo), 0) : data?.totalChanges || 0;
  const repoSummaryParts = repo => {
    const changed = fileTotal(repo), folders = untrackedFolderTotal(repo), more = repo?.changesClipped ? '+' : '';
    const parts = [];
    if (changed) parts.push(`${changed}${more} changed`);
    if (folders) parts.push(`${folders} untracked folder${folders === 1 ? '' : 's'}`);
    return { changed, folders, more, parts };
  };
  function nextSteps() {
    const state = api.getState(), run = state.conversation?.lastRun;
    const count = gitScope === state.projectId ? gitFileTotal(gitData) : 0;
    const clipped = gitScope === state.projectId && Boolean(gitData?.repositories?.some(repo => repo.available && repo.changesClipped));
    const blocked = ['incomplete','interrupted'].includes(run?.status);
    // A task's changes come back through its own review, so the usual next steps aren't offered there.
    $('next-actions').hidden = !state.projectId || Boolean(state.taskId) || api.isRunning() || (!blocked && (run?.status !== 'complete' || !count)) || run?.purpose === 'review' || !run || dismissedSteps.has(nextStepsKey());
    $('next-actions-text').textContent = blocked ? 'The run stopped' : `${count}${clipped ? '+' : ''} changed file${count === 1 && !clipped ? '' : 's'}`;
    $('next-review').hidden = !count;
  }
  $('next-review').addEventListener('click', () => window.relayReviews?.suggest());
  $('next-friend').addEventListener('click', () => $('ask-friend').click());
  $('dismiss-next-actions').addEventListener('click', () => { dismissedSteps.add(nextStepsKey()); nextSteps(); });

  function modelControls() {
    const state = api.getState(), provider = state.provider, rows = catalog[provider] || [];
    const signature = JSON.stringify([provider, state.model, state.effort, rows]);
    const selected = rows.find(row => [row.id, row.model, row.value, row.resolvedModel].includes(state.model)) || (!state.model && rows.find(row => row.isDefault || row.value === 'default'));
    if (signature !== modelSignature) {
      modelSignature = signature;
      $('model-select').replaceChildren();
      const base = el('option', 'Provider default'); base.value = ''; $('model-select').append(base);
      for (const row of rows.filter(row => row.value !== 'default')) { const option = el('option', row.displayName || row.name || row.id || row.value); option.value = row.id || row.model || row.value; $('model-select').append(option); }
      if (state.model && !rows.some(row => (row.id || row.model || row.value) === state.model)) { const option = el('option', state.model); option.value = state.model; $('model-select').append(option); }
      const custom = el('option', 'Enter a model ID…'); custom.value = '__custom__'; $('model-select').append(custom);
      $('model-select').value = state.model || '';
      const effortDefault = el('option', selected?.defaultReasoningEffort ? `Default (${selected.defaultReasoningEffort})` : 'Provider default'); effortDefault.value = '';
      $('effort-select').replaceChildren(effortDefault);
      const efforts = selected?.supportedEffortLevels || selected?.supportedReasoningEfforts?.map(row => row.reasoningEffort) || [];
      for (const effort of efforts) { const option = el('option', title(effort)); option.value = effort; $('effort-select').append(option); }
      if (state.effort && !efforts.includes(state.effort)) { const option = el('option', `${title(state.effort)} (saved)`); option.value = state.effort; $('effort-select').append(option); }
      $('effort-select').value = state.effort || '';
      $('effort-select').dataset.supported = String(efforts.length > 0);
    }
    const locked = !state.ready || state.pending || state.settingsPending;
    $('model-select').disabled = Boolean(locked || loadingModels[provider]);
    $('save-custom-model').disabled = Boolean(locked);
    $('custom-model-input').disabled = Boolean(locked);
    $('refresh-models').disabled = Boolean(locked || loadingModels[provider]);
    $('refresh-models').setAttribute('aria-busy', String(Boolean(loadingModels[provider])));
    $('effort-select').disabled = Boolean(locked || $('effort-select').dataset.supported !== 'true');
    $('model-description').textContent = loadingModels[provider] ? `Loading ${name(provider)} models…` : `${name(provider)} · ${selected?.displayName || state.model || 'Provider default'} · ${state.effort ? title(state.effort) + ' reasoning effort' : 'Default reasoning effort'}${!rows.length ? ' — refresh to load available models' : ''}`;
  }
  async function loadModels(force = false) {
    const state = api.getState(), provider = state.provider;
    if (loadingModels[provider] || (!force && catalog[provider]?.length) || !state.ready) return;
    loadingModels[provider] = true; attemptedModels[provider] = true; modelControls();
    try { const result = await api.api(`/api/providers/${provider}/models`, {}, state.projectId); catalog[provider] = result.models || []; }
    catch (error) { api.showNotice(`Could not load ${name(provider)} models. ${error.message}`); }
    finally { loadingModels[provider] = false; modelControls(); }
  }
  // After a failed save the pickers show the saved choice again, which is what the next run uses.
  const showSaved = () => { const state = api.getState(); $('model-select').value = state.model || ''; $('effort-select').value = state.effort || ''; };
  $('model-select').addEventListener('focus', () => loadModels());
  $('refresh-models').addEventListener('click', () => loadModels(true));
  $('model-select').addEventListener('change', async () => {
    const state = api.getState(), model = $('model-select').value;
    if (model === '__custom__') { $('custom-model-editor').hidden = false; $('custom-model-input').value = state.model || ''; $('custom-model-input').focus(); return; }
    $('custom-model-editor').hidden = true;
    const effort = state.conversation?.efforts?.[state.provider]?.[model || 'default'] ?? null;
    try { await api.setConfiguration({ model, effort }); } catch (error) { showSaved(); api.showNotice(error.message); } finally { modelControls(); }
  });
  $('cancel-custom-model').addEventListener('click', () => { $('custom-model-editor').hidden = true; $('model-select').value = api.getState().model || ''; });
  $('save-custom-model').addEventListener('click', async () => {
    const model = $('custom-model-input').value.trim();
    if (!model || model.length > 200) { api.showNotice('Enter a supported model ID of at most 200 characters.'); return; }
    try { await api.setConfiguration({ model, effort: null }); $('custom-model-editor').hidden = true; }
    catch (error) { api.showNotice(error.message); } finally { modelControls(); }
  });
  // The field is inside the composer form, where Enter would send the draft with the previous model.
  $('custom-model-input').addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault();
    if (!$('save-custom-model').disabled) $('save-custom-model').click();
  });
  $('effort-select').addEventListener('change', async () => { try { await api.setConfiguration({ effort: $('effort-select').value || null }); } catch (error) { showSaved(); api.showNotice(error.message); } finally { modelControls(); } });

  // A task that crossed agents ends on one line: its total working time and what each agent did (#94).
  function taskLine(result) {
    const files = count => count === null ? '' : count === 0 ? ' no files' : ` ${count} file${count === 1 ? '' : 's'}`;
    const agents = result.agents.map(agent => `${agent.local ? 'Local' : name(agent.provider)}${files(agent.files)}`).join(' · ');
    return `Completed in ${duration(result.workingMs)} · ${agents}, ${result.tests === 'passed' ? 'tests passed' : result.tests === 'failed' ? 'tests failed' : 'no tests recorded'}`;
  }
  function progress() {
    const state = api.getState(), c = state.conversation, running = c?.status === 'running', run = running ? c.activeRun : c?.lastRun;
    $('run-progress').hidden = !run;
    if (!run) return;
    const elapsed = running ? Date.now() - Date.parse(run.startedAt) : run.elapsedMs || Date.parse(run.endedAt) - Date.parse(run.startedAt);
    const silence = Date.now() - Date.parse(run.lastEventAt || run.startedAt);
    const phase = c.pendingApprovals?.length ? 'approval' : run.phase || 'starting';
    // An agent waiting only on its questions is waiting for your answer, not your approval.
    const asking = Boolean(c.pendingApprovals?.length) && c.pendingApprovals.every(item => item.kind === 'question');
    const quiet = running && !c.pendingApprovals?.length && silence > 30000;
    const phaseLabel = { routing: 'Assessing task', starting: 'Starting agent', working: 'Working', reasoning: 'Reasoning', responding: 'Writing response', tool: 'Running tools', compacting: 'Organizing context', approval: asking ? 'Waiting for your answer' : 'Waiting for approval' }[phase] || 'Working';
    // This runs every second; the spoken status changes only when its words do, so a screen reader doesn't repeat it (#26).
    const report = run.purpose === 'review' ? c.reviews?.find(review => review.id === run.reviewId) : null;
    const runText = running ? state.streamConnected === false ? 'Reconnecting to app' : quiet ? 'Waiting for provider' : phaseLabel : run.status === 'complete' ? 'Completed' : run.errorCategory === 'quota' ? 'Usage limit reached' : 'Run stopped';
    const phaseText = run.purpose !== 'review' ? runText : running ? 'Review · ' + runText : report?.status === 'complete' ? 'Review complete' : 'Review needs attention';
    if ($('run-phase').textContent !== phaseText) $('run-phase').textContent = phaseText;
    $('run-phase').className = `run-phase sr-only ${running ? quiet ? 'quiet' : phase === 'approval' ? 'approval' : 'active' : run.status === 'complete' ? 'complete' : 'quiet'}`;
    // A finished run states its duration in the action text.
    $('run-elapsed').textContent = running && Number.isFinite(elapsed) ? duration(elapsed) : '';
    $('run-progress').dataset.state = running ? state.streamConnected === false ? 'quiet' : phase === 'approval' ? 'approval' : quiet ? 'quiet' : 'active' : run.status === 'complete' ? 'complete' : 'quiet';
    // With several accounts for the agent, the run names the one it is on (#186).
    const agent = run.connection === 'local' ? 'Local · Ollama' : window.relayAccounts?.multiple(run.provider) ? window.relayAccounts.name(run.provider, run.accountId || run.account || 'existing') : name(run.provider);

    // One live line, the last step of the run's thread: what the agent is doing in a word, and for how long. The steps
    // above it say what it did, and the agent, model and effort head the thread, so this line repeats none of them.
    let actionText;
    if (running) {
      if (state.streamConnected === false) actionText = 'Reconnecting to the app';
      else if (c.pendingApprovals?.length) actionText = asking ? 'Waiting for your answer' : 'Waiting for your approval';
      else if (quiet) actionText = `Waiting for ${agent}`;
      else actionText = { routing: 'Assessing task', starting: `Starting ${agent}`, reasoning: 'Thinking', responding: 'Writing', compacting: 'Organizing context' }[phase] || 'Working';
    } else if (run.status === 'complete') actionText = c.taskResult ? taskLine(c.taskResult) : `Completed in ${Number.isFinite(elapsed) ? duration(elapsed) : 'recorded duration'}`;
    else actionText = run.errorCategory === 'quota' ? 'Usage limit reached' : 'Run stopped';
    // This runs every second; rewriting the same words would still repaint the line, so only a change is written (#152).
    if ($('run-action').textContent !== actionText) { $('run-action').textContent = actionText; $('run-action-shine').dataset.text = actionText; }
    // Opening the line explains a pause; otherwise it holds the token and context counts.
    $('run-detail').textContent = !running ? '' : state.streamConnected === false ? 'The app connection was interrupted. The agent may still be running; reconnecting to restore its live status.' : phase === 'approval' ? 'Review the permission request below to let the agent continue.' : quiet ? `No activity from ${agent} for ${duration(silence)}. This can happen during a long request; you can wait or stop the run.` : '';
    const metrics = [];
    if (run.routingQuota && window.relayRouting) metrics.push(`Allowance at dispatch: ${window.relayRouting.quotaText(run.routingQuota)}${run.routingQuota.observedAt ? ` · observed ${new Date(run.routingQuota.observedAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', hour12: true })}` : ''} · account-wide, including other clients`);
    if (run.budgetEnforcement) metrics.push(`API spend limit: $${run.budgetEnforcement.maxSpendUSD} · ${run.budgetEnforcement.spend === 'native' ? 'enforced by the native adapter' : 'checked as usage is reported; in-flight overshoot is possible'}`);
    if (run.connection === 'local') metrics.push('No cloud model charges');
    // Codex's inputTokens include its cached input; Claude reports the input it read from and wrote to its cache apart from input_tokens.
    const measured = run.usageMeasured;
    if (measured) {
      const fields = [[measured.input, 'fresh input'], [measured.cacheRead, 'cache read'], [measured.cacheWrite, 'cache write'], [measured.output, 'output']];
      metrics.push(`This run${measured.partial ? ' (partial)' : ''}: ${fields.map(([value, label]) => `${typeof value === 'number' ? value.toLocaleString() : 'unknown'} ${label}`).join(' · ')} tokens`);
      // Claude's own split of that total (#84): by model, and what its subagents reported. Neither is added to it.
      const fresh = usage => ['input', 'output', 'cacheWrite'].some(key => typeof usage?.[key] === 'number') ? (usage.input || 0) + (usage.output || 0) + (usage.cacheWrite || 0) : null;
      const modelText = id => { const match = /^claude-([a-z]+)-(\d+)-(\d+)/.exec(id); return match ? `${match[1][0].toUpperCase()}${match[1].slice(1)} ${match[2]}.${match[3]}` : id; };
      const models = Object.entries(measured.byModel || {}).map(([id, usage]) => [id, fresh(usage)]).sort((a, b) => (b[1] ?? -1) - (a[1] ?? -1));
      if (models.length > 1) metrics.push(`By model: ${models.map(([id, tokens]) => `${modelText(id)} ${tokens === null ? 'not reported' : tokens.toLocaleString()}`).join(' · ')} new tokens · a second model is usually Claude Code’s own helper calls, or a subagent`);
      const sub = measured.delegated, subTokens = fresh(sub);
      if (sub && subTokens !== null) metrics.push(`Subagents: at least ${subTokens.toLocaleString()} new tokens${sub.agents ? ` from ${sub.agents} subagent${sub.agents === 1 ? '' : 's'}` : ''} · ${sub.included ? 'included above' : 'not included above'}`);
    }
    const watch = !running && c.usageWatch?.runId === run.id ? c.usageWatch : null;
    if (typeof watch?.tokens === 'number') metrics.push(`Total: ${watch.tokens.toLocaleString()} tokens${watch.usual ? ` · usual for ${agent}: about ${watch.usual.toLocaleString()} a run, from your last ${watch.samples} runs` : ''}`);
    for (const move of watch?.moves || []) metrics.push(`${move.label} allowance: ${Math.round(move.from)}% → ${Math.round(move.to)}% while this ran · account-wide, including other clients`);
    const usage = run.usage?.total || run.usage, output = usage?.outputTokens ?? usage?.output_tokens;
    const input = usage?.inputTokens ?? (typeof usage?.input_tokens === 'number' ? usage.input_tokens + (usage.cache_read_input_tokens || 0) + (usage.cache_creation_input_tokens || 0) : undefined);
    const total = measured?.sessionTotal;
    if (total) metrics.push(`Session total: ${['input', 'cacheRead', 'cacheWrite', 'output'].map(key => `${typeof total[key] === 'number' ? total[key].toLocaleString() : 'unknown'} ${key === 'cacheRead' ? 'cache read' : key === 'cacheWrite' ? 'cache write' : key}`).join(' · ')} tokens`);
    else {
      if (typeof input === 'number') metrics.push(`${run.usage?.total ? 'Session total: ' : 'Main turn: '}${input.toLocaleString()} input tokens`);
      if (typeof output === 'number') metrics.push(`${output.toLocaleString()} output tokens`);
    }
    const native = run.contextUsage || (typeof usage?.used === 'number' ? { used: usage.used, capacity: usage.size } : null);
    if (typeof native?.used === 'number') metrics.push(`Native context${native.estimated ? ' (provider estimate)' : ''}: ${native.used.toLocaleString()}${typeof native.capacity === 'number' ? ' / ' + native.capacity.toLocaleString() : ''} context tokens${native.observedAt ? ' · observed ' + date(native.observedAt) : ''}`);
    else if (typeof native?.lastRequestInput !== 'number' && (native || run.context)) metrics.push(`Context reading unavailable${typeof native?.capacity === 'number' ? ` · capacity ${native.capacity.toLocaleString()} tokens` : ''}`);
    if (typeof native?.lastRequestInput === 'number') metrics.push(`Last request input: ${native.lastRequestInput.toLocaleString()} tokens (provider reported${run.provider === 'codex' ? '; lower bound for context' : ''})`);
    if (native?.windowKind === 'compaction-policy-or-model') metrics.push('The reported window may be a compaction-policy window');
    if (run.compactions > 0) metrics.push(`Native compactions: ${run.compactions} observed${run.compactionEvents?.length ? ' · last observed ' + date(run.compactionEvents.at(-1).observedAt) : ''}`);
    const handed = run.context;
    if (handed?.sessionMode) {
      metrics.push(handed.sessionMode === 'fresh' ? 'Fresh session · shared history' : 'Resumed native session');
      if (handed.sessionReason === 'cross-agent-handoff') metrics.push('Cross-agent handoff');
      if (handed.rollover) metrics.push(`Context refreshed by Codeshi · ${handed.rollover.reason === 'manual' ? 'requested manually' : handed.rollover.reason === 'legacy-session' ? 'older session refreshed automatically' : `threshold ${handed.rollover.thresholdTokens.toLocaleString()} tokens`} · full chat history preserved`);
      if (handed.restoredAfterCompaction) metrics.push('Task context restored after native compaction · same native session');
      if (typeof handed.size?.estimatedTokens === 'number') metrics.push(`Codeshi message: ≈${handed.size.estimatedTokens.toLocaleString()} tokens (byte estimate; excludes native history, tools and system instructions)`);
      if (Number.isSafeInteger(handed.includedMessages)) metrics.push(`${handed.includedMessages} history messages included · ${handed.omittedMessages || 0} omitted`);
      if (handed.shortenedMessages) metrics.push(`${handed.shortenedMessages} history excerpts`);
      if (handed.compactedActivityMessages) metrics.push(`${handed.compactedActivityMessages} tool logs excerpted by Codeshi`);
    }
    if (!running) {
      const checkLabel = { passed: 'Tests passed', failed: 'Tests failed', deferred: 'Tests wait for your review', running: 'Running tests…' }[run.check?.status];
      if (checkLabel) metrics.push(run.check.command ? `${checkLabel} (${run.check.command})` : checkLabel);
      const taskKey = run.taskId || run.id;
      const taskRuns = (c.runs || []).filter(item => (item.taskId || item.id) === taskKey && item.endedAt);
      if (taskRuns.length > 1) {
        const freshTokens = u => ['input', 'output', 'cacheWrite'].some(k => typeof u?.[k] === 'number') ? (u.input || 0) + (u.output || 0) + (u.cacheWrite || 0) : null;
        let totalMs = 0, timed = 0, tokens = 0, withTokens = 0;
        for (const item of taskRuns) {
          const ms = item.elapsedMs ?? (Date.parse(item.endedAt) - Date.parse(item.startedAt));
          if (Number.isFinite(ms) && ms >= 0) { totalMs += ms; timed++; }
          const n = freshTokens(item.usageMeasured);
          if (n !== null) { tokens += n; withTokens++; }
        }
        const lastTest = [...taskRuns].reverse().find(item => item.check?.status)?.check?.status;
        const taskCheck = c.taskResult?.tests || lastTest;
        const testText = taskCheck === 'passed' ? 'tests passed' : taskCheck === 'failed' ? 'tests failed' : taskCheck === 'deferred' ? 'tests wait for your review' : '';
        const tokenText = withTokens === 0 ? 'usage not reported' : withTokens < taskRuns.length ? `${tokens.toLocaleString()} new tokens (${withTokens} of ${taskRuns.length} runs reported)` : `${tokens.toLocaleString()} new tokens`;
        metrics.push(`Task (${taskRuns.length} runs): ${[timed ? duration(totalMs) : '', tokenText, testText].filter(Boolean).join(' · ')}`);
      }
    }
    $('run-metrics').replaceChildren(...metrics.map(value => el('span', value, 'run-metric-item')));
    if (run.purpose === 'review') {
      if (!running && report?.status !== 'complete') $('run-phase').className = 'run-phase sr-only quiet';
      $('run-detail').textContent = `${name(run.provider)} · Read-only review${report?.summary ? ' · ' + report.summary : ''}`;
    }
    // With nothing to open, the line is only a status.
    const empty = !$('run-detail').textContent && !metrics.length;
    $('run-details-disclosure').classList.toggle('empty', empty);
    if (empty) $('run-details-disclosure').open = false;
  }

  let gitData = null, gitScope = null, gitBusy = false, gitView = 'changes', gitRequest = 0, gitFolderId = null, gitMenuOpen = false;
  const glyph = name => { const node = el('span', undefined, `git-glyph git-glyph-${name}`); node.setAttribute('aria-hidden', 'true'); return node; };
  // A folder's state in a few characters, for the repository list: changed files, untracked folders, or clean.
  function repoState(row) {
    if (!row.available) return el('span', 'No Git', 'git-repo-state');
    const { changed, folders, more } = repoSummaryParts(row), state = el('span', undefined, 'git-repo-state');
    if (changed) state.append(el('span', `${changed}${more}`, 'git-repo-count'));
    if (folders) state.append(el('span', `${folders} untracked`, 'git-repo-untracked'));
    if (!changed && !folders) state.append(el('span', 'Clean', 'git-repo-clean'));
    return state;
  }
  function chooseRepo(folderId) {
    gitFolderId = folderId; $('git-repository').value = folderId; gitMenuOpen = false;
    api.selectFolder?.(folderId); renderGit();
    document.querySelector('.git-repo-switch')?.focus();
  }
  function setGitMenu(open) {
    gitMenuOpen = open; renderGit();
    if (open) (document.querySelector('.git-repo-option[aria-selected="true"]') || document.querySelector('.git-repo-option'))?.focus();
  }
  const sharedBarActive = () => Boolean(window.relaySidebar?.projectBar && !$('git-panel').closest?.('#flow-detail-body'));
  // One row that names the folder and its branch. When the shared sidebar project bar is active it owns folder
  // selection, so this row stays a quiet branch/status readout; in Flow or standalone views it keeps its folder menu.
  function renderRepoBar(repositories, repo) {
    const bar = $('git-summary'), menu = $('git-repo-menu'), shared = sharedBarActive(), multi = !shared && repositories.length > 1;
    bar.replaceChildren(); menu.replaceChildren();
    if (!repo) { menu.hidden = true; gitMenuOpen = false; return; }
    const switcher = el(multi ? 'button' : 'div', undefined, 'git-repo-switch' + (shared ? ' static' : ''));
    if (multi) {
      switcher.type = 'button'; switcher.setAttribute('aria-haspopup', 'listbox'); switcher.setAttribute('aria-expanded', String(gitMenuOpen));
      switcher.title = 'Switch folder'; switcher.addEventListener('click', () => setGitMenu(!gitMenuOpen));
    }
    if (shared) {
      if (repo.available) switcher.append(el('span', repo.branch, 'git-branch'));
      switcher.append(repoState(repo));
    } else {
      switcher.append(glyph('folder'), el('span', repo.name, 'git-repo-name'));
      if (repo.available) switcher.append(el('span', repo.branch, 'git-branch'));
      if (multi) switcher.append(glyph('chevron'));
    }
    bar.append(switcher);
    menu.hidden = !(multi && gitMenuOpen);
    if (!multi || !gitMenuOpen) return;
    for (const row of repositories) {
      const option = action('', () => chooseRepo(row.folderId), 'git-repo-option');
      option.setAttribute('role', 'option'); option.setAttribute('aria-selected', String(row.folderId === repo.folderId)); option.tabIndex = -1;
      option.append(glyph('folder'), el('span', row.name, 'git-repo-name'));
      if (row.available) option.append(el('span', row.branch, 'git-branch'));
      option.append(repoState(row));
      menu.append(option);
    }
  }
  function renderGit() {
    const repositories = gitData?.repositories || [], select = $('git-repository');
    const selectedId = select.value;
    select.replaceChildren(...repositories.map(row => {
      const summary = repositories.length > 1 && row.available ? repoSummaryParts(row).parts.join(' · ') : '';
      const option = el('option', summary ? `${row.name} (${summary})` : row.name);
      option.value = row.folderId;
      return option;
    }));
    const folderId = gitFolderId || api.selectedFolderId?.();
    if (repositories.some(row => row.folderId === folderId)) select.value = folderId; else if (repositories.some(row => row.folderId === selectedId)) select.value = selectedId;
    const repo = repositories.find(row => row.folderId === select.value) || repositories[0];
    renderRepoBar(repositories, repo);
    window.relaySidebar?.syncProjectBar?.();
    $('git-content').replaceChildren();
    for (const [view, id] of [['changes', 'git-changes-tab'], ['commits', 'git-commits-tab'], ['issues', 'git-issues-tab']]) $(id).setAttribute('aria-pressed', String(gitView === view));
    $('git-commit').hidden = true;
    $('git-open-github').hidden = !repo?.githubURL;
    const counted = repo?.available ? repoSummaryParts(repo) : null;
    $('git-changes-count').textContent = counted && (counted.changed || counted.folders) ? `${counted.changed + counted.folders}${counted.more}` : '';
    const issues = repo ? issueState(repo) : null;
    $('git-issues-count').textContent = issues?.status === 'ready' ? String(issues.data.issues.length) : '';
    $('git-updated').textContent = '';
    if (!repo) { $('git-content').append(el('p', 'Add a workspace folder to view Git activity.', 'inspector-empty')); return; }
    if (gitView === 'issues') { renderIssues(repo); return; }
    if (!repo.available) { $('git-content').append(el('p', repo.error || 'Git is not available for this folder.', 'inspector-empty')); return; }
    if (repo.error) $('git-content').append(el('p', repo.error, 'import-error'));
    $('git-commit').hidden = gitView !== 'changes';
    if (gitView === 'changes') {
      renderCommit(repo);
      if (!repo.totalChanges) $('git-content').append(el('div', '✓ Working tree is clean', 'inspector-empty'));
      // Staged changes are exactly what the next commit holds; tracked edits stay separate from untracked folders.
      const staged = stagedFiles(repo), unstaged = unstagedTrackedFiles(repo), folders = untrackedFolders(repo);
      if (staged.length) gitSection(repo, 'Staged changes', staged, 'unstage');
      if (unstaged.length) gitSection(repo, 'Changes', unstaged, 'stage', !staged.length ? fileTotal(repo) : null, { all: Boolean(!staged.length && repo.changesClipped && !folders.length) });
      if (folders.length) gitSection(repo, 'Untracked folders', folders, 'stage', folders.length, { untrackedFolders: true });
      if (repo.changesClipped) $('git-content').append(el('p', 'Showing the first 100 changed files.', 'muted'));
    } else {
      if (!repo.commits.length) $('git-content').append(el('p', 'No commits yet. Your commits will appear here.', 'inspector-empty'));
      for (const commit of repo.commits) {
        const row = el('article', undefined, 'commit-card'), subject = action(commit.subject || commit.shortHash, () => openCommit(repo, commit), 'git-commit-subject'); subject.title = 'Show this commit’s changes'; row.append(subject, el('p', `${commit.author} · ${ago(commit.date)}`));
        const hash = commit.url ? action(commit.shortHash, () => external(commit.url), 'commit-hash') : el('code', commit.shortHash, 'commit-hash');
        if (commit.url) hash.title = 'Open this commit on GitHub';
        row.append(hash); $('git-content').append(row);
      }
    }
    $('git-updated').textContent = (gitView === 'commits' ? 'Latest 15 local commits · refreshed ' : 'Local Git · refreshed ') + date(gitData.checkedAt);
  }
  // How long ago, in the fewest words: “now”, “5m”, “3h”, “2d”, then the date.
  const ago = value => {
    const at = Date.parse(value); if (Number.isNaN(at)) return 'Date unavailable';
    const minutes = Math.max(0, Math.round((Date.now() - at) / 60000));
    if (minutes < 1) return 'now'; if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.round(minutes / 60); if (hours < 24) return `${hours}h ago`;
    const days = Math.round(hours / 24); if (days < 30) return `${days}d ago`;
    return new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: new Date(at).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
  };

  // Issues: the open issues of the folder's GitHub repository, read through the person's own gh login with the same
  // read-only overview the phone uses. Read when the tab is opened, kept per folder, read again on Refresh.
  const issueCache = new Map();
  let issueFilter = '';
  const issueKey = repo => `${api.getState().projectId}:${repo.folderId}`;
  const issueState = repo => issueCache.get(issueKey(repo));
  async function loadIssues(repo, fresh = false) {
    const projectId = api.getState().projectId, key = issueKey(repo), previous = issueCache.get(key);
    if (!projectId || !repo.githubURL || previous?.status === 'loading') return;
    const token = Symbol('issues');
    issueCache.set(key, { status: 'loading', token, data: previous?.data });
    if (gitView === 'issues') renderGit();
    try {
      const data = await api.api(`/api/git/github?folderId=${encodeURIComponent(repo.folderId)}${fresh ? '&fresh=1' : ''}`, {}, projectId);
      if (issueCache.get(key)?.token !== token) return;
      // The overview falls back to another folder's repository when this one has none on GitHub; never show those.
      if (data.folderId && data.folderId !== repo.folderId) throw new Error('This folder has no GitHub repository Codeshi can read.');
      issueCache.set(key, { status: 'ready', data: { ...data, issues: Array.isArray(data.issues) ? data.issues : [] } });
    } catch (error) {
      if (issueCache.get(key)?.token !== token) return;
      issueCache.set(key, { status: 'error', error: error.message || 'GitHub could not be read.', data: previous?.data });
    }
    if (api.getState().projectId === projectId) renderGit();
  }
  function renderIssues(repo) {
    const content = $('git-content');
    if (!repo.githubURL) { content.append(el('p', 'This folder has no GitHub remote, so there are no issues to show.', 'inspector-empty')); return; }
    const state = issueState(repo);
    if (!state) { loadIssues(repo); content.append(el('p', 'Reading open issues from GitHub…', 'inspector-empty')); return; }
    if (state.status === 'error') {
      const box = el('div', undefined, 'git-issues-error');
      box.append(el('p', state.error), action('Try again', () => loadIssues(repo, true), 'secondary-button'));
      content.append(box);
      if (!state.data) return;
    }
    if (!state.data) { content.append(el('p', 'Reading open issues from GitHub…', 'inspector-empty')); return; }
    const issues = state.data.issues, section = el('section', undefined, 'git-section git-issues'), head = el('div', undefined, 'git-section-head');
    head.append(el('h3', 'Open issues'), el('span', String(issues.length), 'git-section-count'));
    const add = action('', () => external(`${repo.githubURL}/issues/new`), 'icon-button git-new-issue'); add.title = 'New issue on GitHub'; add.setAttribute('aria-label', add.title);
    head.append(add); section.append(head);
    const list = el('div', undefined, 'git-issue-list');
    if (issues.length > 6) {
      const filter = el('input', undefined, 'git-issue-filter'); filter.type = 'search'; filter.placeholder = 'Filter by title, number or label'; filter.setAttribute('aria-label', 'Filter issues'); filter.value = issueFilter;
      filter.addEventListener('input', () => { issueFilter = filter.value; issueRows(repo, issues, list); });
      section.append(filter);
    }
    section.append(list); content.append(section);
    issueRows(repo, issues, list);
    $('git-updated').textContent = `Open issues on GitHub · refreshed ${date(state.data.checkedAt)}`;
  }
  function issueRows(repo, issues, list) {
    const words = issueFilter.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const shown = issues.filter(issue => { const text = `#${issue.number} ${issue.title} ${(issue.labels || []).map(label => label.name).join(' ')} ${issue.author || ''}`.toLowerCase(); return words.every(word => text.includes(word)); });
    list.replaceChildren();
    if (!issues.length) { list.append(el('p', 'No open issues.', 'inspector-empty')); return; }
    if (!shown.length) { list.append(el('p', 'No open issues match.', 'inspector-empty')); return; }
    for (const issue of shown) {
      const row = el('div', undefined, 'git-issue'), open = action('', () => issue.url && external(issue.url), 'git-issue-main');
      open.title = issue.url ? 'Open on GitHub' : ''; open.disabled = !issue.url;
      const body = el('span', undefined, 'git-issue-body'), meta = el('span', undefined, 'git-issue-meta');
      meta.append(el('span', `#${issue.number}`, 'git-issue-number'), el('span', [issue.author, issue.updatedAt ? ago(issue.updatedAt) : ''].filter(Boolean).join(' · ')));
      if (issue.comments) { const comments = el('span', String(issue.comments), 'git-issue-comments'); comments.title = `${issue.comments} comment${issue.comments === 1 ? '' : 's'}`; meta.append(comments); }
      body.append(el('span', issue.title, 'git-issue-title'), meta);
      if (issue.labels?.length) {
        const labels = el('span', undefined, 'git-issue-labels');
        for (const label of issue.labels.slice(0, 3)) { const chip = el('span', label.name, 'git-issue-label'); if (label.color) chip.style.setProperty('--label', `#${label.color}`); labels.append(chip); }
        body.append(labels);
      }
      open.append(glyph('issue'), body);
      const ask = action('', async () => {
        if (!window.relayGitHubContext) return;
        ask.disabled = true;
        try { await window.relayGitHubContext.add(issue.url || String(issue.number), repo.folderId); }
        catch (error) { api.showNotice?.(error.message || 'GitHub could not be read.'); }
        finally { ask.disabled = false; }
      }, 'icon-button git-issue-add');
      ask.title = 'Add to message'; ask.setAttribute('aria-label', `Add issue #${issue.number} to the message`);
      row.append(open, ask); list.append(row);
    }
  }
  const codeNames = { M: 'Modified', A: 'Added', D: 'Deleted', R: 'Renamed', C: 'Copied', T: 'Type changed', U: 'Conflict', '?': 'New' };
  const statusOf = code => code === 'D' ? 'deleted' : code === '?' || code === 'A' ? 'added' : code === 'R' ? 'renamed' : 'modified';
  // One list of changes with a stage or unstage button on each file and for the whole list. Each row leads with the
  // file's name, then its folder in a fainter tone, and ends with the status letter, as in an editor's source control.
  function gitSection(repo, title, files, act, fullCount = null, { all: stageAll = false, untrackedFolders: isFolders = false } = {}) {
    const section = el('section', undefined, 'git-section'), head = el('div', undefined, 'git-section-head');
    const count = fullCount ?? files.length, clipped = Boolean(repo.changesClipped && !isFolders);
    head.append(el('h3', title), el('span', `${count}${clipped ? '+' : ''}`, 'git-section-count'));
    const allInput = act === 'unstage' || stageAll ? { all: true } : { paths: files.map(file => file.path) };
    const all = action('', () => gitWrite(act, repo, allInput), `icon-button git-stage-button ${act}`);
    all.title = act === 'unstage' ? 'Unstage all changes' : isFolders ? 'Stage all untracked folders' : 'Stage all changes';
    all.setAttribute('aria-label', all.title); all.disabled = gitWriting;
    head.append(all); section.append(head);
    for (const file of files) {
      const code = act === 'stage' ? file.code[1] : file.code[0], status = statusOf(code), row = el('div', undefined, 'git-file-row');
      const folder = isUntrackedFolder(file), inside = folder ? folderFileCount(file) : 0;
      const statusText = folder ? (inside ? `${inside} file${inside === 1 ? '' : 's'}` : 'New folder') : (codeNames[code] || 'Changed');
      const parts = String(file.path).replace(/\/$/, '').split('/'), base = parts.pop() + (folder ? '/' : ''), dir = parts.join('/');
      const open = action('', () => openDiff(repo, file), 'git-file'); open.dataset.status = status;
      open.title = `${file.originalPath ? `${file.originalPath} → ` : ''}${file.path} · ${statusText}\n${folder ? 'Show folder contents' : 'Show changes'}`;
      open.append(el('span', base, 'git-file-name'));
      if (dir) open.append(el('span', dir, 'git-file-dir'));
      if (folder) open.append(el('span', statusText, 'git-file-dir'));
      const letter = el('span', code === '?' ? 'U' : code, 'git-file-code'); letter.dataset.status = status; letter.title = folder ? 'Untracked' : statusText;
      const toggle = action('', () => gitWrite(act, repo, { paths: [file.path] }), `icon-button git-stage-button ${act}`); toggle.title = act === 'stage' ? 'Stage' : 'Unstage'; toggle.setAttribute('aria-label', `${toggle.title} ${file.path}`); toggle.disabled = gitWriting;
      row.append(open, toggle, letter); section.append(row);
    }
    $('git-content').append(section);
  }
  // The commit box: a message, and a button naming what the commit holds. With files staged it commits those; with
  // nothing staged it commits the changed files listed under Changes, leaving untracked folders out unless staged.
  const commitDrafts = new Map();
  let gitWriting = false, commitOutcome = null;
  const stagedFiles = repo => (repo?.changes || []).filter(file => !' ?'.includes(file.code[0]));
  const unstagedTrackedFiles = repo => (repo?.changes || []).filter(file => file.code[1] !== ' ' && !isUntrackedFolder(file));
  function renderCommit(repo) {
    const box = $('git-commit'), message = $('git-commit-message'), staged = stagedFiles(repo).length, tracked = fileTotal(repo), folders = untrackedFolderTotal(repo), all = !staged, count = staged || tracked, more = repo.changesClipped && count ? '+' : '';
    if (box.dataset.folder !== repo.folderId) { box.dataset.folder = repo.folderId; message.value = commitDrafts.get(repo.folderId) || ''; if (commitOutcome?.folderId !== repo.folderId) commitOutcome = null; }
    message.placeholder = `Message (${window.relayDesktop?.platform === 'darwin' || /Mac/.test(globalThis.navigator?.platform || '') ? '⌘' : 'Ctrl+'}↵ to commit${repo.branch && repo.branch !== 'Detached HEAD' ? ` on ${repo.branch}` : ''})`;
    message.disabled = Boolean(gitWriting);
    // Pushing is never automatic: this opens a preview of the remote, branch and commits first (#18).
    const pull = $('git-pull-request');
    pull.hidden = !(repo.githubURL && repo.branch !== 'Detached HEAD' && window.relayPullRequest);
    pull.disabled = Boolean(gitWriting);
    const button = $('git-commit-button');
    button.textContent = gitWriting === 'commit' || gitWriting === 'commit-all' ? 'Committing…' : count ? (all && folders ? `Commit ${count}${more} changed file${count === 1 && !more ? '' : 's'}` : `Commit ${all ? 'all ' : ''}${count}${more} file${count === 1 && !more ? '' : 's'}`) : 'Commit';
    button.disabled = Boolean(gitWriting) || !count || !message.value.trim();
    button.title = !count ? (folders ? 'Stage an untracked folder below to commit it' : 'There are no changes to commit') : !message.value.trim() ? 'Write a commit message' : all && folders ? 'Stages the changed files below, then commits them. Untracked folders stay unstaged unless you stage them.' : all ? 'Stages every change listed below, then commits them' : 'Commits the staged files';
    const who = repo.committer;
    $('git-committer').textContent = who?.name && who?.email ? `Committing as ${who.name}` : 'Set your Git name and email to commit';
    $('git-committer').title = who?.email ? `${who.name} <${who.email}>` : 'git config --global user.name and user.email';
    $('git-committer').classList.toggle('warning', !(who?.name && who?.email));
    const result = $('git-commit-result');
    result.hidden = !commitOutcome; result.replaceChildren();
    if (!commitOutcome) return;
    result.dataset.kind = commitOutcome.kind;
    if (commitOutcome.kind === 'done') {
      const { commit } = commitOutcome; result.append(el('span', `Committed ${commit.shortHash}${commit.branch ? ` on ${commit.branch}` : ''} · not pushed`));
      if (repo.githubURL && commit.branch && window.relayPullRequest) { const open = action('Open pull request', () => window.relayPullRequest.open(repo), 'secondary-button'); open.disabled = Boolean(gitWriting); result.append(open); }
      return;
    }
    result.append(el('span', commitOutcome.message));
    if (commitOutcome.output) result.append(el('pre', commitOutcome.output, 'git-commit-output'));
    if (commitOutcome.hooks) { const skip = action('Commit without hooks', () => commit(true), 'secondary-button'); skip.title = 'Runs git commit --no-verify'; skip.disabled = gitWriting; result.append(skip); }
  }
  // One Git action at a time. A commit of everything listed stages first and stays busy until its commit finishes.
  async function gitWrite(act, repo, input, { continuing = false, keepBusy = false } = {}) {
    const projectId = api.getState().projectId;
    if (!projectId || (gitWriting && !continuing)) return false;
    gitWriting ||= act; renderGit();
    let done = false;
    try {
      const result = await api.post(`/api/git/${act}`, { folderId: repo.folderId, ...input }, projectId);
      if (api.getState().projectId === projectId) { gitData = result.git; gitChanged(); }
      if (act === 'commit') { commitDrafts.delete(repo.folderId); $('git-commit-message').value = ''; commitOutcome = { kind: 'done', folderId: repo.folderId, commit: result.commit }; }
      else if (commitOutcome?.kind === 'done') commitOutcome = null;
      done = true;
    } catch (error) {
      if (act === 'commit') commitOutcome = { kind: 'error', folderId: repo.folderId, message: error.message, output: error.details?.output || '', hooks: Boolean(error.details?.hooks) };
      else api.showNotice(error.message);
      if (error.status === 409) loadGit();
    } finally {
      if (!(keepBusy && done)) { gitWriting = false; if (api.getState().projectId === projectId) renderGit(); }
    }
    return done;
  }
  const currentRepo = () => (gitData?.repositories || []).find(row => row.folderId === $('git-repository').value);
  async function commit(skipHooks = false) {
    let repo = currentRepo();
    const message = $('git-commit-message').value;
    if (!repo || !message.trim() || gitWriting) return;
    // Nothing staged: stage the changed files listed under Changes (leaving untracked folders unstaged), then commit them.
    if (!stagedFiles(repo).length) {
      const paths = unstagedTrackedFiles(repo).map(file => file.path);
      if (!paths.length) return;
      gitWriting = 'commit-all';
      const useAll = Boolean(repo.changesClipped && !untrackedFolders(repo).length);
      if (!await gitWrite('stage', repo, useAll ? { all: true } : { paths }, { continuing: true, keepBusy: true })) return;
      repo = currentRepo();
      if (!repo) { gitWriting = false; renderGit(); return; }
    }
    await gitWrite('commit', repo, { message, expected: repo.stagedPaths || [], skipHooks }, { continuing: true });
  }
  $('git-commit').addEventListener('submit', event => { event.preventDefault(); commit(); });
  $('git-commit-message').addEventListener('input', () => {
    const folderId = $('git-commit').dataset.folder; if (folderId) commitDrafts.set(folderId, $('git-commit-message').value);
    const repo = (gitData?.repositories || []).find(row => row.folderId === folderId); if (repo) renderCommit(repo);
  });
  $('git-commit-message').addEventListener('keydown', event => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.isComposing) { event.preventDefault(); if (!$('git-commit-button').disabled) commit(); } });
  // Flow's Changes card and the changes window read the same Git activity as the panel, and hear when it changes (#194).
  const gitChanged = () => { syncReview(); window.dispatchEvent(new CustomEvent('relay-git')); };
  let gitLoading = null;
  // Resolves true once the activity is read, false when it couldn't be. A second caller waits for the read in progress.
  function loadGit() {
    const projectId = api.getState().projectId; if (!projectId) return Promise.resolve(false);
    if (gitBusy) return gitLoading || Promise.resolve(false);
    const request = ++gitRequest; gitBusy = true; gitScope = projectId; $('refresh-git').disabled = true; $('refresh-git').setAttribute('aria-busy', 'true');
    if (!gitData) $('git-content').replaceChildren(el('p', 'Reading local Git activity…', 'inspector-empty'));
    return gitLoading = (async () => {
      try { const result = await api.api('/api/git', {}, projectId); if (request !== gitRequest || api.getState().projectId !== projectId) return false; gitData = result; renderGit(); nextSteps(); gitChanged(); return true; }
      catch (error) { if (request === gitRequest) $('git-content').replaceChildren(el('p', error.message, 'inspector-empty')); return false; }
      finally { if (request === gitRequest) { gitBusy = false; $('refresh-git').disabled = false; $('refresh-git').setAttribute('aria-busy', 'false'); } }
    })();
  }
  const sheetedGit = () => window.relayFlow?.view?.() === 'plan';
  function setGitPanel(open, remember = true) {
    if (window.relaySidebar && !sheetedGit()) {
      if (open) { window.relaySidebar.show('git'); loadGit(); }
      else if (remember && window.relaySidebar.active?.() === 'git') window.relaySidebar.hide?.();
      // Right-hand panels still call close() with remember = false. Git now belongs to the independent left sidebar.
      return;
    }
    $('git-panel').hidden = !open; $('open-git').setAttribute('aria-expanded', String(open));
    if (remember) try { localStorage.setItem('throughline:side-panel', open ? 'git' : 'none'); } catch { /* Panel state is a convenience. */ }
    if (open) { window.relayReviews?.closePanel(); window.relayAgents?.close(); window.relayBrief?.close(); loadGit(); }
    window.dispatchEvent(new CustomEvent('relay-side-panel'));
  }
  $('open-git').addEventListener('click', () => setGitPanel(window.relaySidebar && !sheetedGit() ? (window.relaySidebar.active?.() !== 'git' || Boolean($('app-shell')?.classList.contains('sidebar-collapsed'))) : $('git-panel').hidden));
  // One side panel shows at a time, and docked layouts reopen the one last chosen (Agents at first). Narrow layouts
  // overlay it, so it starts closed there. Flow and the Plan have no side panel and show an open one as a sheet, so a
  // workspace opened in either reopens nothing.
  function wantsGitPanel() { let preference = null; try { preference = localStorage.getItem('throughline:side-panel'); } catch { /* Defaults apply. */ } return preference === 'git' && window.relayFlow?.view?.() !== 'plan' && Boolean(window.matchMedia?.('(min-width: 1101px)').matches); }

  const diffDialog = $('diff-dialog'), statusNames = { added: 'Added', untracked: 'New file', deleted: 'Deleted', renamed: 'Renamed', copied: 'Copied', type: 'Type changed', modified: 'Modified' };
  let diffRequest = 0;
  const diffTabs = new Map();
  const diffKey = (projectId, id) => JSON.stringify([projectId, id]);
  const diffId = source => `diff:${encodeURIComponent(source.folderId)}:${source.type === 'commit' ? 'commit:' + source.hash : 'file:' + encodeURIComponent(source.path)}`;
  const diffTarget = () => ({ content: $('diff-content'), meta: $('diff-meta') });
  function updateDiffTab(entry, state = '') {
    if (entry.closed) return;
    window.relayTabs.upsert({
      id: entry.id, projectId: entry.projectId, kind: 'diff', title: entry.title,
      element: entry.element, state, restore: entry.source,
      onSelect: () => { if (!entry.loaded && !entry.loading) loadDiffTab(entry); },
      onClose: () => { entry.closed = true; entry.request++; diffTabs.delete(diffKey(entry.projectId, entry.id)); },
    });
  }
  function makeDiffTab(projectId, source) {
    const id = diffId(source), key = diffKey(projectId, id);
    if (diffTabs.has(key)) return diffTabs.get(key);
    const element = el('section', undefined, 'git-diff-view'), header = el('header', undefined, 'git-diff-head'), heading = el('div');
    const title = el('h2', source.type === 'commit' ? source.subject || source.shortHash || source.hash.slice(0, 7) : source.path);
    const meta = el('p', '', 'git-diff-meta'), content = el('div', undefined, 'diff-content');
    const entry = { id, projectId, source, element, meta, content, title: source.type === 'commit' ? source.shortHash || source.hash.slice(0, 7) : source.path.split('/').pop(), loaded: false, loading: false, closed: false, request: 0 };
    heading.append(title, meta); header.append(heading);
    const refresh = action('Refresh', () => loadDiffTab(entry), 'text-link'); refresh.title = 'Read these changes again'; header.append(refresh); element.append(header, content);
    element.setAttribute('aria-label', source.type === 'commit' ? `Commit ${source.shortHash || source.hash}` : `Changes to ${source.path}`);
    content.append(el('p', 'Loading changes…', 'inspector-empty'));
    diffTabs.set(key, entry); updateDiffTab(entry);
    return entry;
  }
  async function loadDiffTab(entry) {
    if (entry.closed) return;
    const request = ++entry.request, source = entry.source;
    entry.loading = true; entry.element.setAttribute('aria-busy', 'true'); updateDiffTab(entry, 'running');
    const query = source.type === 'commit'
      ? `/api/checkpoints/commit?folderId=${encodeURIComponent(source.folderId)}&hash=${encodeURIComponent(source.hash)}`
      : `/api/git/diff?folderId=${encodeURIComponent(source.folderId)}&path=${encodeURIComponent(source.path)}`;
    try {
      const result = await api.api(query, {}, entry.projectId);
      if (entry.closed || request !== entry.request) return;
      if (source.type === 'commit') renderCommitDiff(result, entry);
      else {
        const code = String(result.code || ''), kind = code === '??' ? 'untracked' : statusOf(code.trim()[0] || 'M');
        entry.meta.replaceChildren(`${source.folderName} · ${statusNames[kind] || 'Modified'}${code && !' ?'.includes(code[0]) ? ' · staged' : ''}`);
        renderDiff(result, entry);
      }
      entry.loaded = true; updateDiffTab(entry);
    } catch (error) {
      if (!entry.closed && request === entry.request) { entry.content.replaceChildren(el('p', error.message, 'inspector-empty')); entry.loaded = true; updateDiffTab(entry, 'failed'); }
    } finally {
      if (request === entry.request) { entry.loading = false; entry.element.removeAttribute('aria-busy'); }
    }
  }
  function renderCommitDiff(commit, entry) {
    const files = Array.isArray(commit.files) ? commit.files : [];
    entry.meta.replaceChildren(`${entry.source.folderName} · ${commit.shortHash || entry.source.shortHash || entry.source.hash.slice(0, 7)} · ${commit.totalFiles || 0} changed file${commit.totalFiles === 1 ? '' : 's'}${commit.merge ? ' · compared with first parent' : ''}`);
    const list = el('div', undefined, 'git-commit-diff');
    if (commit.body) list.append(el('p', commit.body, 'git-commit-body'));
    for (const file of files) {
      const section = el('details', undefined, 'git-commit-file'), summary = el('summary'), meta = el('span', statusNames[file.status] || 'Modified', 'git-diff-meta'), content = el('div', undefined, 'diff-content');
      summary.append(el('code', file.originalPath ? `${file.originalPath} → ${file.path}` : file.path), meta); section.append(summary, content); section.open = files.length === 1;
      if (file.binary) content.append(el('p', 'Binary file. Its contents are not shown.', 'inspector-empty'));
      else if (file.diff == null) content.append(el('p', 'These lines are not available in this preview.', 'inspector-empty'));
      else renderDiff(file, { content, meta });
      list.append(section);
    }
    if (!files.length) list.append(el('p', 'This commit changed no files in this folder.', 'inspector-empty'));
    if (files.length < commit.totalFiles || commit.linesUnavailable) list.append(el('p', 'Only part of this commit is shown.', 'diff-truncated'));
    entry.content.replaceChildren(list);
  }
  const useDiffTabs = () => Boolean(window.relayTabs && !sheetedGit());
  function openCommit(repo, commit) {
    if (!window.relayTabs) return;
    const projectId = api.getState().projectId;
    if (!projectId || !repo.folderId || !commit.hash) return;
    const entry = makeDiffTab(projectId, { type: 'commit', folderId: repo.folderId, folderName: repo.name, hash: commit.hash, shortHash: commit.shortHash, subject: commit.subject });
    window.relayTabs.select(entry.id); if (!entry.loading) loadDiffTab(entry);
  }
  function showDiff(folder, result, status) {
    const code = String(result.code || ''), kind = status || (code === '??' ? 'untracked' : statusOf(code.trim()[0] || 'M')), staged = Boolean(code && !' ?'.includes(code[0]));
    if (useDiffTabs()) {
      const projectId = api.getState().projectId, folderId = result.folderId || folder.id || folder.folderId;
      if (!projectId || !folderId) return;
      const entry = makeDiffTab(projectId, { type: 'file', folderId, folderName: folder.displayName || folder.name, path: result.path });
      entry.request++; entry.loading = false; entry.loaded = true; entry.element.removeAttribute('aria-busy');
      entry.meta.replaceChildren(`${entry.source.folderName} · ${statusNames[kind] || 'Modified'}${staged ? ' · staged' : ''}`);
      renderDiff(result, entry); updateDiffTab(entry); window.relayTabs.select(entry.id); return;
    }
    diffRequest++; reviewing = null; renderReviewList();
    $('diff-title').textContent = result.path;
    $('diff-meta').replaceChildren(`${folder.displayName || folder.name} · ${statusNames[kind] || 'Modified'}${staged ? ' · staged' : ''}`);
    rememberDiffOpener();
    if (!diffDialog.open) diffDialog.showModal();
    renderDiff(result);
  }
  async function openDiff(repo, file) {
    const projectId = api.getState().projectId;
    if (useDiffTabs()) {
      if (!projectId || !repo.folderId) return;
      const entry = makeDiffTab(projectId, { type: 'file', folderId: repo.folderId, folderName: repo.name, path: file.path });
      window.relayTabs.select(entry.id); if (!entry.loading) await loadDiffTab(entry); return;
    }
    return openReview({ folderId: repo.folderId, path: file.path });
  }
  // The changes window (#194): every changed file in one place. The list is on the left and the chosen file's lines are
  // on the right, so nothing is closed to see the next file, and Up and Down move through the list. Flow and the Plan,
  // which have no tabs, open a file's changes here.
  const diffFiles = $('diff-files');
  let reviewing = null, diffOpener = null;
  function rememberDiffOpener() {
    if (diffDialog?.open) return;
    const active = document.activeElement;
    diffOpener = active && active !== document.body ? {
      element: active,
      title: active.title || '',
      text: active.textContent || '',
    } : null;
  }
  const kindOf = file => file.code === '??' ? 'untracked' : statusOf(String(file.code || '').trim()[0] || 'M');
  // Tracked/file changes first, then collapsed untracked folders.
  const flatChanges = repo => [...trackedChanges(repo), ...untrackedFolders(repo)];
  const reviewEntries = () => {
    const repos = (gitData?.repositories || []).filter(repo => repo.available);
    const tracked = repos.flatMap(repo => trackedChanges(repo).map(file => ({ repo, file, untrackedFolder: false })));
    const folders = repos.flatMap(repo => untrackedFolders(repo).map(file => ({ repo, file, untrackedFolder: true })));
    return [...tracked, ...folders];
  };
  const sameFile = target => entry => entry.repo.folderId === target.folderId && entry.file.path === target.path;
  const lineTotals = files => files.reduce((sum, file) => isUntrackedFolder(file) ? sum : ({ added: sum.added + (file.added || 0), removed: sum.removed + (file.removed || 0) }), { added: 0, removed: 0 });
  // One changed file or collapsed untracked folder as a row.
  function changeRow(repo, file, onOpen, { showRepo = false } = {}) {
    const kind = kindOf(file), status = kind === 'untracked' ? 'added' : kind, isFolder = isUntrackedFolder(file);
    const trimmed = file.path.replace(/\/$/, ''), slash = trimmed.lastIndexOf('/');
    const row = action('', onOpen, 'change-row'), mark = el('span', undefined, 'change-mark'), counts = el('span', undefined, 'change-counts');
    row.dataset.status = status; if (isFolder) row.dataset.folder = 'true'; mark.setAttribute('aria-hidden', 'true');
    row.append(mark, el('span', file.path.slice(slash + 1), 'change-name'));
    const where = showRepo ? [repo?.name, slash > 0 ? trimmed.slice(0, slash) : ''].filter(Boolean).join(' · ') : slash > 0 ? trimmed.slice(0, slash) : '';
    if (where) row.append(el('span', where, 'change-where'));
    const inside = isFolder ? folderFileCount(file) : 0;
    if (inside) counts.append(el('span', `${inside} file${inside === 1 ? '' : 's'}`, 'change-many'));
    if (!isFolder && file.added) counts.append(el('span', `+${file.added}`, 'diff-added'));
    if (!isFolder && file.removed) counts.append(el('span', `−${file.removed}`, 'diff-removed'));
    row.append(counts);
    const lines = !isFolder ? [file.added ? `${file.added} added` : '', file.removed ? `${file.removed} removed` : ''].filter(Boolean).join(', ') : '';
    const detail = isFolder ? `Untracked folder${inside ? ` · ${inside} file${inside === 1 ? '' : 's'}` : ''}` : statusNames[kind] || 'Modified';
    row.title = `${showRepo && repo?.name ? `${repo.name} · ` : ''}${file.path} · ${detail}`;
    row.setAttribute('aria-label', `${file.path}, ${detail.toLowerCase()}${lines ? `, ${lines}` : ''}. Show its changes`);
    return row;
  }
  const currentReviewRow = () => diffFiles?.querySelector('[aria-current="true"]') || null;
  function renderReviewList() {
    if (!diffFiles) return;
    const entries = reviewing && diffDialog.open ? reviewing.entries : [];
    diffFiles.hidden = !entries.length;
    if (!entries.length) { diffFiles.replaceChildren(); return; }
    const focused = diffFiles.contains(document.activeElement);
    const availableRepos = (gitData?.repositories || []).filter(repo => repo.available);
    const several = availableRepos.length > 1 || new Set(entries.map(entry => entry.repo.folderId)).size > 1;
    const trackedEntries = entries.filter(entry => !entry.untrackedFolder), folderEntries = entries.filter(entry => entry.untrackedFolder);
    const trackedRepos = [];
    for (const entry of trackedEntries) if (!trackedRepos.some(repo => repo.folderId === entry.repo.folderId)) trackedRepos.push(entry.repo);
    const totalFiles = trackedRepos.reduce((sum, repo) => sum + fileTotal(repo), 0), folderTotal = folderEntries.length;
    const totals = lineTotals(trackedEntries.map(entry => entry.file)), head = el('p', undefined, 'diff-files-head'), rows = [], clipped = trackedRepos.some(repo => repo.changesClipped);
    const headParts = [];
    if (totalFiles) headParts.push(`${totalFiles}${clipped ? '+' : ''} changed file${totalFiles === 1 && !clipped ? '' : 's'}`);
    if (folderTotal) headParts.push(`${folderTotal} untracked folder${folderTotal === 1 ? '' : 's'}`);
    head.append(el('span', headParts.join(' · '), 'diff-files-count'));
    if (totals.added) head.append(el('span', `+${totals.added}`, 'diff-added'));
    if (totals.removed) head.append(el('span', `−${totals.removed}`, 'diff-removed'));
    let folder = null, shownUntrackedHead = false;
    entries.forEach((entry, index) => {
      if (!entry.untrackedFolder) {
        if (several && entry.repo.folderId !== folder) {
          folder = entry.repo.folderId;
          const heading = el('h3', undefined, 'diff-files-folder');
          heading.append(el('span', entry.repo.name), el('span', `${fileTotal(entry.repo)}${entry.repo.changesClipped ? '+' : ''}`, 'diff-files-folder-count'));
          rows.push(heading);
        }
      } else if (!shownUntrackedHead) {
        shownUntrackedHead = true;
        const heading = el('h3', undefined, trackedEntries.length ? 'diff-files-folder diff-files-untracked' : 'diff-files-folder');
        heading.append(el('span', 'Untracked folders'), el('span', String(folderTotal), 'diff-files-folder-count'));
        rows.push(heading);
      }
      const row = changeRow(entry.repo, entry.file, () => showReviewFile(index), { showRepo: entry.untrackedFolder && several });
      if (index === reviewing.index) row.setAttribute('aria-current', 'true');
      rows.push(row);
    });
    if (clipped) rows.push(el('p', 'Only the first 100 changes per folder are listed.', 'diff-truncated'));
    diffFiles.replaceChildren(head, ...rows);
    if (focused) currentReviewRow()?.focus();
  }
  async function showContainedFile(repo, folderFile, inner, projectId) {
    const request = ++diffRequest;
    $('diff-title').textContent = inner.path;
    const back = action(`← ${folderFile.path}`, () => { const idx = reviewing?.entries.findIndex(sameFile({ folderId: repo.folderId, path: folderFile.path })) ?? -1; if (idx >= 0) showReviewFile(idx); }, 'text-link diff-folder-back');
    $('diff-meta').replaceChildren(back, ` · ${repo.name} · New file`);
    $('diff-content').replaceChildren(el('p', 'Loading changes…', 'inspector-empty'));
    try { const result = await api.api(`/api/git/diff?folderId=${encodeURIComponent(repo.folderId)}&path=${encodeURIComponent(inner.path)}`, {}, projectId); if (request === diffRequest && projectId === api.getState().projectId) renderDiff(result); }
    catch (error) { if (request === diffRequest && projectId === api.getState().projectId) $('diff-content').replaceChildren(el('p', error.message, 'inspector-empty')); }
  }
  function renderUntrackedFolder(repo, file, projectId) {
    const inside = folderFileCount(file), wrap = el('div', undefined, 'diff-folder-view');
    wrap.append(el('p', `This is an untracked folder${inside ? ` with ${inside} file${inside === 1 ? '' : 's'}` : ''}. Stage it in Your changes to add it to Git, or add it to .gitignore if it shouldn’t be committed.`, 'diff-folder-note'));
    if (file.files?.length) {
      const list = el('div', undefined, 'diff-folder-list');
      for (const inner of file.files) list.append(changeRow(repo, { ...inner, code: '??', staged: false }, () => showContainedFile(repo, file, inner, projectId)));
      wrap.append(list);
    }
    $('diff-content').replaceChildren(wrap);
  }
  async function showReviewFile(index, { preserveScroll = false } = {}) {
    const entry = reviewing?.entries[index]; if (!entry) return;
    reviewing.index = index; reviewing.want = null; renderReviewList();
    if (!preserveScroll) currentReviewRow()?.scrollIntoView?.({ block: 'nearest' });
    const { repo, file } = entry, projectId = reviewing.projectId, request = ++diffRequest, kind = kindOf(file), scrollTop = preserveScroll ? $('diff-content').scrollTop : 0;
    if (isUntrackedFolder(file)) {
      const inside = folderFileCount(file);
      $('diff-title').textContent = file.path;
      $('diff-meta').replaceChildren(`${repo.name} · Untracked folder${inside ? ` · ${inside} file${inside === 1 ? '' : 's'}` : ''}`);
      renderUntrackedFolder(repo, file, projectId);
      return;
    }
    $('diff-title').textContent = file.path; $('diff-meta').replaceChildren(`${repo.name} · ${statusNames[kind] || 'Modified'}${file.staged ? ' · staged' : ''}`);
    if (!preserveScroll) $('diff-content').replaceChildren(el('p', 'Loading changes…', 'inspector-empty'));
    try { const result = await api.api(`/api/git/diff?folderId=${encodeURIComponent(repo.folderId)}&path=${encodeURIComponent(file.path)}`, {}, projectId); if (request === diffRequest && projectId === api.getState().projectId) { renderDiff(result); $('diff-content').scrollTop = scrollTop; } }
    catch (error) { if (request === diffRequest && projectId === api.getState().projectId) $('diff-content').replaceChildren(el('p', error.message, 'inspector-empty')); }
  }
  function reviewMessage(title, text) { diffRequest++; renderReviewList(); $('diff-title').textContent = title; $('diff-meta').replaceChildren(); $('diff-content').replaceChildren(el('p', text, 'inspector-empty')); }
  // The list follows Git activity as it is read again. The file being read stays if it's still changed.
  function syncReview() {
    if (!reviewing || !diffDialog?.open) return;
    const shown = reviewing.want ? null : reviewing.entries[reviewing.index], entries = reviewing.entries = reviewEntries();
    const wanted = reviewing.want ? entries.findIndex(sameFile(reviewing.want)) : -1;
    if (wanted >= 0) { showReviewFile(wanted); return; }
    const again = shown ? entries.findIndex(sameFile({ folderId: shown.repo.folderId, path: shown.file.path })) : -1;
    if (again >= 0) { showReviewFile(again, { preserveScroll: true }); return; }
    if (entries.length) showReviewFile(Math.min(reviewing.index, entries.length - 1));
    else reviewMessage('Changes', 'There are no uncommitted changes.');
  }
  async function openReview(target = {}) {
    const projectId = api.getState().projectId; if (!projectId || !diffDialog) return;
    const mine = reviewing = { projectId, entries: gitScope === projectId ? reviewEntries() : [], index: 0, want: target.path ? { folderId: target.folderId, path: target.path } : null };
    rememberDiffOpener();
    if (!diffDialog.open) diffDialog.showModal();
    const index = mine.want ? mine.entries.findIndex(sameFile(mine.want)) : mine.entries.length ? 0 : -1;
    if (index >= 0) showReviewFile(index); else reviewMessage(target.path || 'Changes', 'Reading changes…');
    (currentReviewRow() || $('close-diff'))?.focus();
    // Read again, so a file changed since the list was last read shows as it is now.
    const read = await loadGit();
    if (reviewing !== mine || !diffDialog.open) return;
    if (!read && !mine.entries.length) { reviewMessage(target.path || 'Changes', 'Could not read the changes. Close this and try again.'); return; }
    if (mine.want) { mine.want = null; syncReview(); }
    if (!diffFiles?.contains(document.activeElement)) currentReviewRow()?.focus();
  }
  diffFiles?.addEventListener('keydown', event => {
    if (!reviewing || event.altKey || event.metaKey || event.ctrlKey || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const last = reviewing.entries.length - 1, next = event.key === 'Home' ? 0 : event.key === 'End' ? last : Math.max(0, Math.min(last, reviewing.index + (event.key === 'ArrowDown' ? 1 : -1)));
    event.preventDefault();
    if (next !== reviewing.index) showReviewFile(next).catch(() => {});
    currentReviewRow()?.focus();
  });
  diffDialog?.addEventListener('close', () => {
    reviewing = null; diffRequest++; renderReviewList();
    const saved = diffOpener; diffOpener = null;
    if (!saved || document.querySelector?.('dialog[open]')) return;
    const target = saved.element?.isConnected && !saved.element.hidden && !saved.element.closest?.('[hidden]') ? saved.element : null;
    target?.focus?.({ preventScroll: true });
  });
  function restoreDiffTabs(projectId) {
    if (!projectId || !window.relayTabs) return;
    const folders = api.getState().projects?.find(project => project.id === projectId)?.folders || [];
    for (const saved of window.relayTabs.getSaved(projectId, 'diff') || []) {
      const source = saved.restore;
      if (!source || !folders.some(folder => folder.id === source.folderId)) continue;
      if (source.type === 'commit' ? typeof source.hash !== 'string' || !/^[a-f0-9]{7,64}$/i.test(source.hash) : source.type !== 'file' || typeof source.path !== 'string' || !source.path) continue;
      makeDiffTab(projectId, source);
    }
  }
  // The pull request dialog reads the folder shown here and hands back Git activity after it pushes.
  const updateGit = (data, projectId) => { if (data && api.getState().projectId === projectId) { gitData = data; if (commitOutcome?.kind === 'done') commitOutcome = null; renderGit(); nextSteps(); gitChanged(); } };
  // data() is the Git activity last read for this workspace; files() lists a folder's changed files one by one;
  // changeRow() draws one; review() opens the changes window at a file, or at the first one.
  window.relayGit = { open: () => setGitPanel(true), close: () => { if (!$('git-panel').hidden) setGitPanel(false, false); }, openDiff, showDiff, openCommit, update: updateGit, refresh: loadGit, data: () => gitScope === api.getState().projectId ? gitData : null, files: flatChanges, trackedChanges, untrackedFolders, isUntrackedFolder, folderFileCount, filesIn, fileTotal, untrackedFolderTotal, totals: lineTotals, changeRow, review: openReview };
  // A changed image shows as pictures: before and after side by side, or the one side an added or deleted image has.
  function renderImages(images, target = diffTarget()) {
    const view = el('div', undefined, 'diff-images'), size = bytes => bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
    for (const [key, label] of [['before', images.after ? 'Before' : 'Deleted'], ['after', images.before ? 'After' : 'Added']]) {
      const side = images[key];
      if (!side) continue;
      const figure = el('figure', undefined, 'diff-image'), frame = el('div', undefined, 'diff-image-frame'), caption = el('figcaption'), facts = el('span', size(side.bytes), 'diff-image-facts');
      if (side.src) {
        const image = el('img'); image.alt = `${label} version`; image.src = side.src;
        image.addEventListener('load', () => { facts.textContent = `${image.naturalWidth} × ${image.naturalHeight} · ${size(side.bytes)}`; });
        frame.append(image);
      } else frame.append(el('p', side.tooLarge ? 'Too large to preview.' : 'This file is not a readable image.', 'inspector-empty'));
      caption.append(el('span', label, 'diff-image-label'), facts); figure.append(frame, caption); view.append(figure);
    }
    target.content.replaceChildren(view);
  }
  function renderDiff(result, target = diffTarget()) {
    if (result.images) { renderImages(result.images, target); return; }
    const lines = el('div', undefined, 'diff-lines'), maxRows = 5000;
    let oldLine = 0, newLine = 0, added = 0, removed = 0, rows = 0, inHunk = false;
    const row = (kind, before, after, text) => { const line = el('div', undefined, 'diff-line ' + kind); line.append(el('span', String(before), 'diff-number'), el('span', String(after), 'diff-number'), el('span', kind === 'add' ? '+' : kind === 'del' ? '-' : '', 'diff-sign'), el('span', text, 'diff-text')); lines.append(line); rows++; };
    for (const line of String(result.diff || '').split('\n')) {
      if (line.startsWith('diff --git')) { inHunk = false; continue; }
      const hunk = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
      if (hunk) { inHunk = true; oldLine = Number(hunk[1]); newLine = Number(hunk[2]); if (rows < maxRows) row('hunk', '', '', line); continue; }
      if (!inHunk) { if (line.startsWith('Binary files')) row('note', '', '', 'Binary file changed. Its contents are not shown.'); continue; }
      if (line.startsWith('+')) { added++; if (rows < maxRows) row('add', '', newLine, line.slice(1)); newLine++; }
      else if (line.startsWith('-')) { removed++; if (rows < maxRows) row('del', oldLine, '', line.slice(1)); oldLine++; }
      else if (line.startsWith(' ')) { if (rows < maxRows) row('context', oldLine, newLine, line.slice(1)); oldLine++; newLine++; }
      else if (line.startsWith('\\') && rows < maxRows) row('note', '', '', line.slice(2));
    }
    if (added || removed) target.meta.append(el('span', ` +${added}`, 'diff-added'), el('span', ` -${removed}`, 'diff-removed'));
    if (!rows) target.content.replaceChildren(el('p', result.directory ? 'This is a new folder. Add its files to Git to review them individually.' : 'No line changes to show. Only file metadata changed.', 'inspector-empty'));
    else { target.content.replaceChildren(lines); if (result.truncated || rows >= maxRows) target.content.append(el('p', 'This change is large. Only the first part is shown.', 'diff-truncated')); }
  }
  $('close-diff').addEventListener('click', () => diffDialog.close());

  // Plan usage: a five-hour headline where reported, plus other applicable limits for the selected model.
  const usage = {}, usageLoading = {}, usageAttempted = {}, usageErrors = {}, usageRequests = {};
  let usageProvider = null, usageAnchor = null, usageAnchorRect = null;
  const usagePopover = $('usage-dialog');
  const usageIsOpen = () => usagePopover.matches(':popover-open');
  const remaining = row => Math.max(0, Math.min(100, Math.round(100 - row.usedPercent)));
  const usageLevel = percent => percent <= 10 ? 'critical' : percent <= 25 ? 'low' : 'ok';
  // Limits in plain words. A provider names a limit by its period, and by what it is for when it covers only some
  // models: "5-hour", "Weekly · Opus", "Weekly · Gemini Argon".
  const limitParts = label => { const [period, ...scope] = String(label || '').split(' · '); return { period, scope: scope.join(' · ') }; };
  function limitName(label) {
    const { period, scope } = limitParts(label), name = /^(?:\d+-hour|Weekly|Daily|Current)$/.test(period) ? `${period} limit` : period;
    return scope ? `${name} for ${scope}` : name;
  }
  function resetLabel(value) {
    const at = new Date(value || ''); if (Number.isNaN(at.getTime())) return '';
    return 'resets ' + at.toLocaleString(undefined, at.toDateString() === new Date().toDateString() ? { hour: 'numeric', minute: '2-digit', hour12: true } : { weekday: 'short', hour: 'numeric', minute: '2-digit', hour12: true });
  }
  const describeWindow = row => `${row.label}: ${remaining(row)}% left${resetLabel(row.resetsAt) ? ', ' + resetLabel(row.resetsAt) : ''}`;
  function usageWindows(provider) {
    const state = api.getState(), result = usage[provider]; if (!result?.available || state.accounts?.[provider]?.authenticated !== true) return [];
    let model = String((provider === state.provider ? state.model : state.conversation?.models?.[provider]) || '').toLowerCase();
    if (provider === 'gemini' && (!model || model === 'default')) model = String(result.defaultModel || '').toLowerCase();
    return (result.windows || []).filter(row => Number.isFinite(row.usedPercent) && !row.disabled && (Array.isArray(row.scopes) ? row.scopes.some(scope => model.includes(scope)) : !row.scope || (model && model.includes(row.scope))));
  }
  function usageSummary(provider) {
    const rows = usageWindows(provider), tightest = windows => windows.reduce((low, row) => !low || row.usedPercent > low.usedPercent ? row : low, null);
    const primary = tightest(rows.filter(row => limitParts(row.label).period === '5-hour')) || tightest(rows);
    const secondary = tightest(rows.filter(row => row !== primary));
    return { rows, primary, secondary, warning: secondary && remaining(secondary) <= 25 ? secondary : null };
  }
  function renderUsage() {
    const state = api.getState();
    // The agent that's really working, which can differ from the one selected for the next message (#98).
    const active = state.conversation?.status === 'running' ? state.conversation.activeRun : null, workingOn = active ? active.connection === 'local' ? 'local' : active.provider : null;
    if ($('ollama-working')) $('ollama-working').hidden = workingOn !== 'local';
    for (const provider of ['codex', 'claude', 'gemini']) {
      const meter = $(`${provider}-usage`), { rows, primary, secondary } = usageSummary(provider);
      if ($(`${provider}-working`)) $(`${provider}-working`).hidden = workingOn !== provider;
      meter.closest('.provider-status')?.classList.toggle('selected', state.provider === provider);
      // Redrawn only when what it says changes: this runs on every update while agents work.
      const reset = primary ? resetLabel(primary.resetsAt) : '';
      const drawn = JSON.stringify(primary ? [remaining(primary), primary.label, reset, secondary ? [secondary.label, remaining(secondary), resetLabel(secondary.resetsAt)] : null] : null);
      if (meter.hidden !== !primary) meter.hidden = !primary;
      const redraw = meter.dataset.drawn !== drawn;
      if (redraw) { meter.dataset.drawn = drawn; meter.replaceChildren(); }
      if (redraw && primary) {
        const bar = el('i', undefined, 'usage-bar'); bar.style.setProperty('--left', `${remaining(primary)}%`);
        meter.dataset.level = usageLevel(remaining(primary)); meter.append(el('span', `${remaining(primary)}% left`, 'usage-value'), bar, el('span', `${limitName(primary.label)}${reset ? ` · ${reset}` : ''}`, 'usage-caption'));
        if (secondary) {
          const other = el('span', `${secondary.label} · ${remaining(secondary)}% left${resetLabel(secondary.resetsAt) ? ` · ${resetLabel(secondary.resetsAt)}` : ''}`, 'usage-secondary');
          other.dataset.level = usageLevel(remaining(secondary)); meter.append(other);
        }
      }
      const row = $(`${provider}-status`), connected = api.getState().accounts?.[provider]?.authenticated === true;
      const title = rows.length ? `${name(provider)}: ${rows.map(describeWindow).join('. ')}. Select for all its limits.` : connected ? `${name(provider)}: select for its plan usage` : `Set up ${name(provider)} in Settings`;
      if (row.title !== title) row.title = title;
    }
  }
  async function loadUsage(provider, refresh = false) {
    if (usageLoading[provider] || api.getState().accounts?.[provider]?.authenticated !== true) return;
    const request = usageRequests[provider] = (usageRequests[provider] || 0) + 1;
    usageLoading[provider] = usageAttempted[provider] = true; usageErrors[provider] = null; renderUsageDetails();
    try { const result = await api.api(`/api/providers/${provider}/usage${refresh ? '?refresh=1' : ''}`, {}, null); if (request === usageRequests[provider] && api.getState().accounts?.[provider]?.authenticated === true) { usage[provider] = { ...result, fetchedAt: Date.now() }; api.getState().usage = { ...usage }; } }
    catch (error) { if (request === usageRequests[provider]) usageErrors[provider] = error.message; }
    finally { if (request === usageRequests[provider]) { usageLoading[provider] = false; renderUsage(); renderUsageDetails(); } }
  }
  function resetCountdown(value) {
    const at = new Date(value || ''); if (Number.isNaN(at.getTime())) return 'Reset time not reported';
    const minutes = Math.ceil((at.getTime() - Date.now()) / 60000);
    if (minutes <= 0) return 'Reset time passed · refresh for the current allowance';
    const days = Math.floor(minutes / 1440), hours = Math.floor(minutes % 1440 / 60), mins = minutes % 60;
    return 'Resets in ' + [days ? days + 'd' : '', hours ? hours + 'h' : '', mins ? mins + 'm' : ''].filter(Boolean).join(' ');
  }
  // The card shows only the agent whose row opened it.
  function renderUsageDetails() {
    if (!usageProvider || !usageIsOpen()) return;
    const state = api.getState(), provider = usageProvider, account = state.accounts?.[provider], result = usage[provider], plan = result?.plan || account?.planType || account?.subscriptionType;
    $('usage-title').textContent = 'Plan usage'; $('usage-plan').textContent = provider === 'gemini' ? 'Reported by Google Antigravity' : `From your own ${name(provider)} account`;
    const section = el('section', undefined, 'usage-provider'), heading = el('div', undefined, 'usage-provider-heading'), icon = el('i', undefined, 'agent-icon ' + provider);
    section.dataset.provider = provider; icon.setAttribute('aria-hidden', 'true');
    heading.append(icon, el('h3', name(provider))); if (plan) heading.append(el('span', String(plan).replace(/[_-]/g, ' '), 'usage-plan-badge'));
    section.append(heading);
    const rows = result?.available && account?.authenticated === true ? (result.windows || []).filter(row => Number.isFinite(row.usedPercent) || Number.isFinite(row.remainingAmount) || row.disabled || row.status) : [];
    for (const row of rows) {
      const percent = Number.isFinite(row.usedPercent) && !row.disabled, left = percent ? remaining(row) : null, item = el('div', undefined, 'usage-window-row'), top = el('div', undefined, 'usage-window-top'), bottom = el('div', undefined, 'usage-window-bottom');
      item.dataset.level = percent ? usageLevel(left) : 'unknown';
      const value = row.disabled ? 'Disabled' : percent ? `${left}% left` : Number.isFinite(row.remainingAmount) ? `${row.remainingAmount.toLocaleString()} units left` : row.status;
      top.append(el('span', row.label, 'usage-window-label'), el('strong', value)); bottom.append(el('span', row.disabled ? row.statusDescription || 'Quota limit disabled by the provider' : resetCountdown(row.resetsAt)));
      const at = new Date(row.resetsAt || '');
      if (!Number.isNaN(at.getTime())) { const time = el('time', at.toLocaleString(undefined, at.toDateString() === new Date().toDateString() ? { hour: 'numeric', minute: '2-digit', hour12: true } : { weekday: 'short', hour: 'numeric', minute: '2-digit', hour12: true })); time.setAttribute('datetime', at.toISOString()); time.title = at.toLocaleString(undefined, { dateStyle: 'full', timeStyle: 'short', hour12: true }); bottom.append(time); }
      item.append(top);
      if (percent) { const track = el('div', undefined, 'usage-track'), fill = el('i'); fill.style.width = left + '%'; track.append(fill); track.setAttribute('role', 'img'); track.setAttribute('aria-label', `${left}% of the ${row.label} allowance left`); item.append(track); }
      item.append(bottom); section.append(item);
    }
    if (!rows.length) section.append(el('p', usageLoading[provider] ? 'Reading the current allowance…' : account?.authenticated === false ? 'Not signed in' : result?.reason || 'Not reported for this account.', 'usage-empty'));
    if (usageErrors[provider]) section.append(el('p', 'Could not refresh. ' + usageErrors[provider] + (result?.fetchedAt ? ' The last successful reading is shown.' : ''), 'usage-error'));
    $('usage-details').replaceChildren(section);
    const checked = result?.fetchedAt || 0, busy = Boolean(usageLoading[provider]);
    $('usage-updated').textContent = checked ? 'Checked ' + new Date(checked).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', hour12: true }) + ' · reset times in your time zone' : 'Reported by each provider';
    $('refresh-usage').disabled = busy; $('refresh-usage').textContent = busy ? 'Refreshing…' : 'Refresh';
    positionUsage();
  }
  function positionUsage() {
    if (!usageIsOpen() || !usageAnchor) return;
    const viewportWidth = window.innerWidth, viewportHeight = window.innerHeight, gap = 10, edge = 12;
    const width = Math.min(340, viewportWidth - edge * 2);
    usagePopover.style.width = width + 'px'; usagePopover.style.maxHeight = (viewportHeight - edge * 2) + 'px';
    // A card that redraws (Flow's plans card does when a fresh reading arrives) replaces the row that opened this. A
    // detached row measures as zero, which put the window at the top; follow its replacement, or keep the last place.
    if (!usageAnchor.isConnected) {
      const again = usageAnchor.id ? $(usageAnchor.id) : usageAnchor.dataset?.provider && usageAnchor.classList[0] ? document.querySelector(`.${usageAnchor.classList[0]}[data-provider="${usageAnchor.dataset.provider}"]`) : null;
      if (again) { usageAnchor = again; usageAnchor.setAttribute('aria-expanded','true'); }
    }
    const anchor = usageAnchor.isConnected ? (usageAnchorRect = usageAnchor.getBoundingClientRect()) : usageAnchorRect, height = usagePopover.getBoundingClientRect().height;
    if (!anchor) return;
    const above = anchor.top - gap - height, below = anchor.bottom + gap;
    const top = above >= edge ? above : below + height <= viewportHeight - edge ? below : Math.max(edge, viewportHeight - edge - height);
    usagePopover.style.left = Math.max(edge, Math.min(anchor.left, viewportWidth - width - edge)) + 'px';
    usagePopover.style.top = top + 'px';
  }
  function closeUsage(restoreFocus = false) {
    if (usageIsOpen()) usagePopover.hidePopover();
    usageAnchor?.setAttribute('aria-expanded','false');
    if (restoreFocus) usageAnchor?.focus();
  }
  function openUsage(provider, anchor) {
    const row = $(`${provider}-status`), nextAnchor = anchor || (row && !row.closest?.('[hidden]') ? row : $('relay-settings'));
    if (usageIsOpen() && provider === usageProvider && nextAnchor === usageAnchor) { closeUsage(); return; }
    usageAnchor?.setAttribute('aria-expanded','false'); usageProvider = provider; usageAnchor = nextAnchor; usageAnchorRect = null;
    usageAnchor.setAttribute('aria-expanded','true');
    if (!usageIsOpen()) usagePopover.showPopover();
    renderUsageDetails(); positionUsage(); loadUsage(provider,true);
  }
  // The highest share of a plan limit used, for Auto (#12); null when the agent reports no usage.
  const usedPercent = provider => {
    const result = usage[provider]; if (!result?.available || api.getState().accounts?.[provider]?.authenticated !== true) return null;
    const rows = (result.windows || []).filter(row => Number.isFinite(row.usedPercent) && !row.disabled && !row.scope && !row.scopes);
    return rows.length ? Math.max(...rows.map(row => row.usedPercent)) : null;
  };
  window.relayUsage = { open: openUsage, usedPercent, summary: usageSummary, snapshot: provider => api.getState().accounts?.[provider]?.authenticated === true ? usage[provider] || null : null, load: provider => loadUsage(provider, true) };
  for (const trigger of [$('codex-status'), $('claude-status'), $('gemini-status')]) { trigger.setAttribute('aria-controls','usage-dialog'); trigger.setAttribute('aria-haspopup','dialog'); trigger.setAttribute('aria-expanded','false'); }
  usagePopover.addEventListener('toggle',() => { if (!usageIsOpen()) usageAnchor?.setAttribute('aria-expanded','false'); });
  $('close-usage').addEventListener('click',()=>closeUsage(true));
  document.addEventListener('keydown',event=>{if(event.key==='Escape' && usageIsOpen()){event.preventDefault();closeUsage(true);}});
  document.addEventListener('scroll',positionUsage,true); window.addEventListener('resize',positionUsage);
  $('refresh-usage').addEventListener('click',()=>{ if (usageProvider) loadUsage(usageProvider,true); });
  setInterval(renderUsageDetails,60000);
  window.addEventListener('relay-flow', renderUsage);
  $('refresh-git').addEventListener('click', () => { loadGit(); const repo = currentRepo(); if (gitView === 'issues' && repo) loadIssues(repo, true); });
  $('git-repository').addEventListener('change', () => { gitFolderId = $('git-repository').value; api.selectFolder?.(gitFolderId); renderGit(); });
  for (const [view, id] of [['changes', 'git-changes-tab'], ['commits', 'git-commits-tab'], ['issues', 'git-issues-tab']]) $(id).addEventListener('click', () => { gitView = view; renderGit(); });
  $('git-open-github').addEventListener('click', () => { const repo = currentRepo(); if (repo?.githubURL) external(repo.githubURL); });
  $('git-pull-request').addEventListener('click', () => { const repo = currentRepo(); if (repo && window.relayPullRequest) window.relayPullRequest.open(repo); });
  // The folder list moves like a menu: arrows, Home and End, Escape or Tab to close.
  $('git-repo-menu').addEventListener('keydown', event => {
    const options = [...$('git-repo-menu').querySelectorAll('.git-repo-option')], index = options.indexOf(document.activeElement);
    const go = next => { event.preventDefault(); options[(next + options.length) % options.length]?.focus(); };
    if (event.key === 'ArrowDown') go(index + 1); else if (event.key === 'ArrowUp') go(index - 1);
    else if (event.key === 'Home') go(0); else if (event.key === 'End') go(options.length - 1);
    else if (event.key === 'Escape') { event.preventDefault(); setGitMenu(false); document.querySelector('.git-repo-switch')?.focus(); }
    else if (event.key === 'Tab') { setGitMenu(false); document.querySelector('.git-repo-switch')?.focus(); }
  });
  document.addEventListener('pointerdown', event => { if (gitMenuOpen && !event.target.closest?.('.git-toolbar')) setGitMenu(false); });

  let runningProject = null, lastFolder = null;
  function render() {
    if (lastFolder !== api.selectedFolderId?.()) { lastFolder = api.selectedFolderId?.(); gitFolderId = lastFolder; if (gitData) renderGit(); }
    const state = api.getState(); modelControls(); progress();
    for (const provider of ['codex', 'claude', 'gemini']) {
      if (state.accounts?.[provider]?.authenticated === false && (usage[provider] || usageAttempted[provider] || usageLoading[provider])) { usageRequests[provider] = (usageRequests[provider] || 0) + 1; delete usage[provider]; delete usageAttempted[provider]; delete usageErrors[provider]; usageLoading[provider] = false; state.usage = { ...usage }; }
      if (state.accounts?.[provider]?.authenticated === true && !usageAttempted[provider]) loadUsage(provider);
    }
    // A finished run changes files and consumes usage.
    const running = state.conversation?.status === 'running' ? state.projectId : null;
    if (runningProject && runningProject === state.projectId && !running) { if (!$('git-panel').hidden) loadGit(); for (const provider of ['codex', 'claude', 'gemini']) loadUsage(provider, true); }
    runningProject = running;
    renderUsage(); renderUsageDetails();
    if (state.ready && (state.status?.providers?.[state.provider]?.available || state.accounts?.[state.provider]?.available || state.accounts?.[state.provider]?.installed) && state.accounts?.[state.provider]?.authenticated === true && !catalog[state.provider] && !attemptedModels[state.provider] && !loadingModels[state.provider]) loadModels();
    $('open-git').disabled = !state.projectId;
    if (lastProject !== state.projectId) {
      lastProject = state.projectId; $('custom-model-editor').hidden = true; gitData = null; gitFolderId = null; gitRequest++; gitBusy = false; gitLoading = null; gitChanged(); $('git-repository').replaceChildren(); $('git-repo-menu').replaceChildren(); $('git-repo-menu').hidden = true; gitMenuOpen = false; issueCache.clear(); issueFilter = ''; $('git-summary').replaceChildren(); $('git-changes-count').textContent = ''; $('git-issues-count').textContent = ''; $('git-open-github').hidden = true; $('git-updated').textContent = '';
      // There is nothing to inspect without a workspace.
      if (!state.projectId) { $('git-panel').hidden = true; $('open-git').setAttribute('aria-expanded', 'false'); }
      else if (!$('git-panel').hidden) loadGit();
      else if (wantsGitPanel()) setGitPanel(true, false);
      if (diffDialog?.open) { diffOpener = null; diffRequest++; diffDialog.close(); }
      restoreDiffTabs(state.projectId);
    }
    const completed = state.conversation?.lastRun;
    const key = completed?.status === 'complete' && completed.purpose !== 'review' ? nextStepsKey() : null;
    if (key && key !== inspectedRun) { inspectedRun = key; loadGit(); }
    nextSteps();
  }
  window.addEventListener('relay-state', render);
  window.addEventListener('relay-sidebar', event => { if (event.detail?.view === 'git' || event.detail?.tool === 'git') loadGit(); });
  window.addEventListener('relay-account', event => { const provider = event.detail?.provider || api.getState().provider; delete catalog[provider]; delete attemptedModels[provider]; modelSignature = ''; modelControls(); });
  setInterval(() => { if (!document.hidden) progress(); }, 1000);
  setInterval(() => { if (!document.hidden && !$('git-panel').hidden && !gitBusy && !gitWriting && gitScope === api.getState().projectId) loadGit(); }, 15000);
  setInterval(() => { if (!document.hidden) for (const provider of ['codex', 'claude', 'gemini']) if (Date.now() - (usage[provider]?.fetchedAt || 0) > 300000) loadUsage(provider); }, 60000);
  render();
})();
