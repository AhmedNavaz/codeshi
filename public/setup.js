(() => {
  'use strict';
  const $ = id => document.getElementById(id), api = window.relayUI, dialog = $('setup-dialog'), desktop = window.relayDesktop;
  // First run: a welcome, five short steps and a summary, then the app. The workspace comes first, so everything after
  // it is about a real project: then the way you want to work (Normal or Flow), the agents, your defaults, and how
  // Codeshi tells you that an agent needs you or is done.
  // Existing profiles open normally after updates. The step number is saved so setup can resume.
  const steps = ['Workspace', 'Working style', 'Agents', 'Defaults', 'Alerts'], titles = ['Start with your workspace', 'Choose your working style', 'Connect your agents', 'Make it yours', 'Know when an agent needs you'], last = steps.length - 1;
  const STEP = { workspace: 0, style: 1, agents: 2, defaults: 3, alerts: 4 };
  const installGuides = { claude: 'https://code.claude.com/docs/en/overview', codex: 'https://github.com/openai/codex', gemini: 'https://antigravity.google/docs/install' };
  const node = (tag, text, cls) => { const el = document.createElement(tag); if (text !== undefined) el.textContent = text; if (cls) el.className = cls; return el; };
  const button = (text, fn, cls = 'secondary-button') => { const el = node('button', text, cls); el.type = 'button'; el.addEventListener('click', () => perform(fn)); return el; };
  const field = (label, tag, value = '') => { const wrap = node('label',label), input = node(tag); input.value = value; wrap.append(input); return {wrap,input}; };
  const option = (select, text, value) => { const el = node('option',text); el.value = value; select.append(el); };
  const providerName = p => p === 'gemini' ? 'Gemini' : p === 'claude' ? 'Claude Code' : 'Codex';
  const titleCase = text => String(text).replace(/[_-]/g,' ').replace(/\b\w/g, letter => letter.toUpperCase());
  const computer = desktop?.platform === 'darwin' ? 'this Mac' : 'this computer';
  let connectionSignature = '';
  const connectionState = () => { const state = api.getState(); return JSON.stringify([state.accounts, state.accountsChecking, state.accountChecks]); };
  let preferences, screen = 'welcome', reviewing = false, shownStep = -1, advancedOpen = false, alertState = null, alertError = '';
  let step = 0, busy = false, revision = 0, catalog = {}, draft = {provider:'codex',model:null,effort:null,mode:'edit',billing:'subscription',view:'normal'}, projectName = '', projectPaths = '', created = '', createdId = '', readiness = null;
  function progress() {
    const completed = preferences?.onboarding?.completedAt;
    // The sidebar launcher is for unfinished setup only; Settings › Setup guide reopens it later.
    $('open-setup').hidden = Boolean(completed || preferences?.onboarding?.dismissed);
    $('setup-progress').textContent = completed ? 'Review' : `${step + 1} of ${steps.length}`;
    $('open-setup').setAttribute('aria-label', completed ? 'Review setup and app defaults' : `Getting started, step ${step + 1} of ${steps.length}`);
  }
  // Said to a screen reader without moving focus: results that arrive after the step was read.
  function say(message) { const region = $('setup-announce'); if (region) region.textContent = message; }
  // A step is rebuilt whenever a choice changes, which would drop keyboard focus. Each control has a key that survives
  // the rebuild, so focus returns to the same control.
  function focusKey(el) {
    if (!el || !['BUTTON','SUMMARY'].includes(el.tagName) || !(el.closest('#setup-content') || el.closest('#setup-steps'))) return '';
    const data = el.dataset || {}, provider = el.closest('.setup-agent')?.dataset.provider || '', choice = data.view || data.mode || data.appearance || data.channel || '';
    return [el.className,choice,provider,choice || el.className === 'setup-agent-select' ? '' : el.textContent].join('|');
  }
  function refocus(key, host) {
    if (!key) return;
    const match = [...$('setup-steps').querySelectorAll('button'),...host.querySelectorAll('button'),...host.querySelectorAll('summary')].find(el => focusKey(el) === key && !el.disabled);
    (match || host.querySelector('.setup-ready') || host.querySelector('.onboarding-step-title'))?.focus();
  }
  function error(message = '') { $('setup-error').textContent = message; $('setup-error').hidden = !message; }
  async function perform(fn) {
    if (busy) return; busy = true; error(); controls();
    try { await fn(); } catch (e) { error(e.message || 'Could not save setup. Try again.'); }
    finally { busy = false; controls(); }
  }
  function controls() { $('setup-next').disabled = busy; $('setup-back').disabled = busy || (reviewing && step === 0); $('close-setup').disabled = busy; dialog.setAttribute('aria-busy',String(busy)); }
  async function save({completed = false, dismissed = false} = {}) {
    preferences = await api.post('/api/preferences',{defaults:draft,onboarding:{step,completed,dismissed}},null);
    progress();
  }
  async function move(next) { const before=step; step = next; try { await save(); } catch(e) { step=before; throw e; } render(); }
  function hideLaunch() { const splash = $('launch-screen'); if (!splash || splash.classList.contains('done')) return; splash.classList.add('done'); setTimeout(() => { splash.hidden = true; }, 400); }
  function reveal() { const shell = document.querySelector('.app-shell'); shell?.classList.remove('app-reveal'); shell?.classList.add('app-reveal'); }
  function leave() { dialog.close(); reveal(); }
  async function dismiss() { await save({dismissed:true}); leave(); }
  // The working style chosen in setup is the view Codeshi opens in. Flow needs a workspace, so without one it is
  // remembered and Flow opens with the first workspace.
  function applyView() {
    try { localStorage.setItem('throughline:flow', draft.view === 'flow' ? 'on' : 'off'); } catch { /* A convenience only. */ }
    const flow = window.relayFlow;
    if (!flow || !api.getState().projectId) return;
    if (draft.view === 'flow' && !flow.isOn?.()) flow.enter?.(); else if (draft.view !== 'flow' && flow.isOn?.()) flow.leave?.();
  }
  async function complete() { await save({completed:true}); leave(); if (!reviewing) applyView(); }
  async function openLink(url) { if (desktop) await desktop.openExternal(url); else window.open(url,'_blank','noopener,noreferrer'); }
  function show(name) {
    screen = name; dialog.dataset.screen = name; shownStep = -1;
    $('setup-hero').hidden = name === 'flow'; $('setup-flow').hidden = name !== 'flow';
    if (!dialog.open) dialog.showModal();
    render();
  }
  function render() { progress(); controls(); if (screen === 'flow') renderStep(); else renderHero(); }
  function renderHero() {
    const host = $('setup-hero-content'); host.replaceChildren();
    if (screen === 'welcome') {
      $('setup-title').textContent = 'Codeshi';
      const points = node('ul',undefined,'onboarding-points');
      for (const text of ['Shared project context','Your own agent accounts','One conversation per project']) points.append(node('li',text));
      const start = button('Get started',()=>{ reviewing = false; show('flow'); },'primary-button onboarding-cta');
      host.append(node('p','Your workspace for AI coding agents. Work with Claude Code, Codex and Gemini using your own accounts.','onboarding-tagline'),points,start,node('p','Takes about a minute.','onboarding-note'));
      start.focus();
    }
    if (screen === 'done') {
      $('setup-title').textContent = 'You’re all set';
      const state = api.getState(), connected = state.accounts?.[draft.provider]?.authenticated === true, count = state.projects.length;
      const summary = node('ul',undefined,'onboarding-summary');
      const item = (done, title, text) => { const row = node('li',undefined,done ? 'done' : 'todo'); row.append(node('strong',title),node('span',text)); summary.append(row); };
      item(count > 0,count ? (created ? `${created} is ready` : `${count} workspace${count === 1 ? ' is' : 's are'} ready`) : 'No workspace yet',count ? 'Your conversation is waiting.' : 'Choose your project folders from the sidebar.');
      item(true,draft.view === 'flow' ? 'You start in Flow' : 'You start in Normal',draft.view === 'flow' ? 'Codeshi chooses the agent and model for each message.' : 'You choose the agent, model and effort for each message.');
      item(connected,draft.view === 'flow' ? `${providerName(draft.provider)} is connected` : `${providerName(draft.provider)} starts the conversation`,connected ? 'Connected with your own account.' : 'Connect it in Settings before your first message.');
      const heard = alertNames();
      if (heard) item(heard.length > 0,heard.length ? `When an agent needs you: ${heard.join(', ')}` : 'No alerts when an agent needs you',heard.length ? 'While you’re in another app. More in Settings › Alerts.' : 'Turn them on in Settings › Alerts.');
      item(true,{light:'Light theme',dark:'Dark theme',graphite:'Graphite theme'}[window.relayTheme?.preference()] || 'System theme',draft.mode === 'read' ? 'New workspaces start read only.' : 'Agents can edit files in your workspaces.');
      const open = button('Open Codeshi',()=>complete(),'primary-button onboarding-cta');
      host.append(node('p','You can change any of this later in Settings, and switch between Normal and Flow at any time.','onboarding-tagline'),summary,open); open.focus();
    }
  }
  function renderStep() {
    const version = ++revision, host = $('setup-content'), entering = shownStep !== step, held = entering ? '' : focusKey(document.activeElement); shownStep = step;
    host.replaceChildren(); host.classList.toggle('entering',entering); host.dataset.step = String(step); $('setup-steps').replaceChildren();
    steps.forEach((title,index) => { const entry = button('',()=>move(index),'setup-step'); entry.append(node('span',undefined,'setup-step-bar'),node('span',title,'setup-step-label')); entry.setAttribute('aria-current',index === step ? 'step' : 'false'); entry.dataset.complete = String(index < step); if (index < step) entry.setAttribute('aria-label',title + ', done'); $('setup-steps').append(entry); });
    $('setup-next').textContent = step < last ? 'Continue' : reviewing ? 'Done' : 'Finish';
    $('setup-step-status').textContent = `Step ${step + 1} of ${steps.length}`;
    $('close-setup').textContent = reviewing ? 'Close' : 'Skip for now';
    const heading = node('h2',titles[step],'onboarding-step-title'); heading.tabIndex = -1; host.append(heading);
    if (step === STEP.workspace) workspace(host,version);
    if (step === STEP.style) workingStyle(host);
    if (step === STEP.agents) agents(host);
    if (step === STEP.defaults) preferencesStep(host,version);
    if (step === STEP.alerts) alertsStep(host,version);
    if (entering) heading.focus(); else refocus(held,host);
  }
  function agents(host) {
    connectionSignature = connectionState();
    host.append(node('p',draft.view === 'flow'
      ? `Codeshi works with Claude Code, Codex and Gemini on ${computer}, signed in with your own accounts. In Flow, Codeshi chooses the agent for each message from the ones you connect, so connect every account you have.`
      : `Codeshi works with Claude Code, Codex and Gemini on ${computer}, signed in with your own accounts. Choose which one starts the conversation; you can switch at any time without losing the thread.`,'setup-description'));
    const cards = node('div',undefined,'setup-agent-grid'); host.append(cards);
    for (const provider of ['claude','codex','gemini']) {
      const account = api.getState().accounts?.[provider], check = api.getState().accountChecks?.[provider], selected = draft.provider === provider, plan = account?.planType || account?.subscriptionType;
      const card = node('section',undefined,'setup-agent'); card.dataset.provider = provider; card.dataset.selected = String(selected);
      const select = button('',()=>{draft.provider=provider;draft.model=null;draft.effort=null;render();},'setup-agent-select'); select.setAttribute('aria-pressed',String(selected));
      select.append(node('i',undefined,'agent-icon '+provider),node('strong',providerName(provider)),node('span',selected ? 'Starts the conversation' : 'Start with this agent','setup-selection'));
      const [state,label] = api.getState().accountsChecking?.[provider] || !account && !check ? ['checking','Checking…'] : !account ? ['unknown',check.failure === 'timeout' ? 'Check timed out' : 'Not verified'] : !account.installed ? ['missing','Not installed'] : account.authenticated === true ? ['ready','Connected' + (plan ? ' · ' + titleCase(plan) : '')] : account.authenticated === false ? ['signin','Sign-in needed'] : ['unknown','Not verified'];
      const status = node('span',label,'setup-account-state'); status.dataset.state = state; status.dataset.connected = String(account?.authenticated === true); status.id = 'setup-account-' + provider; select.setAttribute('aria-describedby',status.id);
      const billingNote = account?.installed === false
        ? (provider === 'gemini' ? `Connect Gemini through Google Antigravity` : `Install ${providerName(provider)} on ${computer}`)
        : account?.billingSource === 'subscription' ? (account.authMode === 'google-oauth' ? 'Uses your Google account allowance' : 'Uses your subscription') : account?.billingSource === 'api' ? 'Detected API billing' : 'Billing not reported yet';
      card.append(select,status,node('p',billingNote,'setup-billing'));
      if (account?.installed && account.authenticated !== true) card.append(button('Connect ' + providerName(provider),async()=>{
        const result = await api.post(`/api/providers/${provider}/connect`,{},null), url = result.authUrl || result.url;
        const message = result.message || 'Finish signing in with the provider, then refresh.'; card.append(node('p',message,'setup-billing')); say(message);
        if (url) card.append(button('Open sign-in page',()=>openLink(url)));
      }));
      if (provider === 'gemini' && account?.source !== 'antigravity-acp') card.append(button('Install Google connection',async()=>{ card.append(node('p','Downloading the official Google connection…','setup-billing')); say('Downloading the official Google connection…'); await api.post('/api/providers/gemini/install',{},null); await api.refreshAccounts({force:true}); render(); }));
      if (account?.installed === false) card.append(button(`How to install ${providerName(provider)}`,()=>openLink(installGuides[provider])));
      cards.append(card);
    }
    const tools = node('div',undefined,'setup-connection-tools'); host.append(tools);
    tools.append(button('Refresh',async()=>{const checking=api.refreshAccounts({force:true});render();await checking;render();}),node('span','You can also connect later in Settings.','setup-footnote'));
    const billing = field('Preferred billing connection','select',draft.billing); option(billing.input,'My existing subscription','subscription'); option(billing.input,'My existing API connection','api'); billing.input.value = draft.billing; billing.input.addEventListener('change',()=>{draft.billing=billing.input.value;});
    const advanced = node('details',undefined,'setup-advanced'); advanced.append(node('summary','Billing preference'),billing.wrap,node('p','Uses the accounts already on this computer. This does not purchase or change a plan. API billing requires review before a run.','setup-footnote')); host.append(advanced);
  }
  function preferencesStep(host,version) {
    host.append(node('p','Choose how Codeshi looks and what agents can do by default. You can change both at any time.','setup-description'),node('h3','Appearance','setup-section-title'));
    const themes = node('div',undefined,'setup-theme-grid');
    // System shows both palettes, as it follows the computer.
    const sample = value => {
      if (value === 'system') { const pair = node('span',undefined,'theme-preview-pair'); pair.append(sample('dark'),sample('light')); return pair; }
      const preview = node('span',undefined,`theme-preview ${value}`), rail = node('i'), canvas = node('span',undefined,'theme-preview-canvas'); rail.append(node('b'),node('b'),node('b'));
      canvas.append(node('b','acme-shop'),node('em','✓ Tests pass'),node('i'),node('i'),node('small','Ask anything about your project…')); preview.append(rail,canvas); return preview;
    };
    // Choosing saves at once, as in the status bar and Settings, and all three show the same preference.
    for (const [value,label,text] of [['system','System','Follows your computer'],['light','Light','Cream paper surfaces'],['dark','Dark','Near-black surfaces'],['graphite','Graphite','Warm black surfaces']]) {
      const choice = button('',()=>window.relayTheme?.choose(value),'setup-theme'); choice.setAttribute('data-appearance',value); choice.setAttribute('aria-pressed',String(window.relayTheme?.preference() === value));
      choice.append(sample(value),node('strong',label),node('span',text,'muted')); themes.append(choice);
    }
    host.append(themes,node('h3','What agents can do','setup-section-title'));
    const access = node('div',undefined,'setup-access');
    for (const [value,label,text] of [['edit','Can edit files','Agents make changes in your workspace folders.'],['read','Read only','Agents read and answer without changing files.']]) {
      const choice = button('',()=>{draft.mode=value;render();},'setup-access-option'); choice.dataset.mode = value; choice.setAttribute('aria-pressed',String(draft.mode === value));
      choice.append(node('strong',label),node('span',text)); access.append(choice);
    }
    host.append(access);
    const advanced = node('details',undefined,'setup-advanced'); advanced.open = advancedOpen; advanced.addEventListener('toggle',()=>{advancedOpen=advanced.open;}); advanced.append(node('summary','Default model and effort'));
    const model = field('Default model','select'), effort = field('Reasoning effort','select'), note = node('p','Provider default follows the agent’s recommended model and reasoning effort.','setup-footnote');
    const pair = node('div',undefined,'setup-field-pair'); pair.append(model.wrap,effort.wrap); advanced.append(pair,note); host.append(advanced);
    function populate() {
      const rows=catalog[draft.provider] || [], selected=rows.find(row=>[row.id,row.model,row.value].includes(draft.model)) || (!draft.model && rows.find(row=>row.isDefault || row.value==='default'));
      model.input.replaceChildren(); option(model.input,'Provider default' + (selected && !draft.model ? ' · ' + (selected.displayName || selected.id || selected.value) : ''),'');
      for (const row of rows.filter(row=>row.value !== 'default')) option(model.input,row.displayName || row.name || row.id || row.value,row.id || row.model || row.value);
      if (draft.model && !rows.some(row=>[row.id,row.model,row.value].includes(draft.model))) option(model.input,draft.model + ' (saved)',draft.model);
      model.input.value=draft.model || ''; effort.input.replaceChildren(); option(effort.input,'Provider default','');
      const levels=selected?.supportedEffortLevels || selected?.supportedReasoningEfforts?.map(row=>row.reasoningEffort) || [];
      for(const value of levels) option(effort.input,value[0].toUpperCase()+value.slice(1),value);
      if(draft.effort && !levels.includes(draft.effort)) option(effort.input,draft.effort+' (saved)',draft.effort);
      effort.input.value=draft.effort || ''; effort.input.disabled=!levels.length;
    }
    model.input.addEventListener('change',()=>{draft.model=model.input.value || null;draft.effort=null;populate();}); effort.input.addEventListener('change',()=>{draft.effort=effort.input.value || null;}); populate();
    if(!catalog[draft.provider]) { const requested=draft.provider; model.input.disabled=true; note.textContent='Loading models reported by '+providerName(requested)+'…';
      api.api(`/api/providers/${requested}/models`,{},null).then(result=>{catalog[requested]=result.models || [];if(revision===version){populate();note.textContent='Provider default follows the agent’s recommended model. You can change models for each message.';}}).catch(()=>{if(revision===version) note.textContent='Models could not be loaded. Provider default remains available; refresh this step after connecting.';}).finally(()=>{if(revision===version)model.input.disabled=false;});
    }
  }
  // How Codeshi tells you that an agent needs you (Settings › Alerts), kept short: the Needs you card with Try it, and
  // on a Mac the pill under the menu bar. Choosing saves at once, as with the theme. Finished, Stopped, the volume, the
  // banner style and a phone's lock screen are left to Settings.
  const SETUP_WAYS = ['banner','sound','bounce','badge'];
  const alertNames = () => {
    const kit = window.relayAlerts; if (!alertState || !kit) return null;
    const mac = kit.ways(alertState).mac, short = { banner: alertState.banner?.panel && mac ? 'panel' : 'banner', sound: 'sound', bounce: mac ? 'Dock bounce' : 'taskbar flash', badge: 'Dock badge' };
    return kit.ways(alertState).rows.filter(([channel]) => SETUP_WAYS.includes(channel) && kit.active(alertState,channel,'attention')).map(([channel]) => short[channel]);
  };
  async function saveAlerts(patch) { alertState = await api.post('/api/notifications',patch,null); }
  function alertsStep(host,version) {
    const kit = window.relayAlerts;
    host.append(node('p','When an agent asks for an approval or has a question while you’re in another app, Codeshi lets you know. Choose how, then use Try it to see and hear exactly what you’ll get.','setup-description'));
    if (!kit) { host.append(node('p','Alerts aren’t available here. You can choose them later in Settings › Alerts.','setup-footnote')); return; }
    if (!alertState) {
      host.append(node('p',alertError || 'Loading your alert settings…','setup-footnote'));
      if (!alertError) api.api('/api/notifications',{},null).then(value=>{alertState=value;}).catch(e=>{alertError=(e.message || 'Alert settings could not be loaded.') + ' You can choose them later in Settings › Alerts.';}).finally(()=>{if(revision===version)render();});
      return;
    }
    const { mac, desktop: app } = kit.ways(alertState), box = node('div',undefined,'setup-alert-card');
    box.append(kit.momentCard('attention',alertState,{only:SETUP_WAYS,save:async patch=>{let saved=alertState;await perform(async()=>{await saveAlerts(patch);saved=alertState;});if(revision===version)render();return saved;}}));
    host.append(box);
    // The pill says what agents are doing while you're elsewhere; it's quiet, so it's offered beside the alerts.
    if (mac && typeof alertState.progressPill === 'boolean') {
      host.append(node('h3','While agents work','setup-section-title'));
      const row = node('div',undefined,'setup-alert-live'), words = node('span',undefined,'setup-alert-live-text');
      words.append(node('strong','Status pill'),node('span','While you’re in another app, a small pill under the menu bar says what needs you or what agents are doing, such as “Codex · Editing”. It makes no sound, and you can drag it anywhere.'));
      const show = button('Show the pill',()=>kit.showPill(),'secondary-button setup-alert-show');
      const toggle = node('input',undefined,'settings-switch'); toggle.type = 'checkbox'; toggle.setAttribute('role','switch'); toggle.checked = alertState.progressPill; toggle.setAttribute('aria-label','Status pill');
      toggle.addEventListener('change',()=>perform(async()=>{await saveAlerts({progressPill:toggle.checked});if(revision===version)render();}));
      row.append(words,show,toggle); host.append(row);
    }
    host.append(node('p',app ? 'Finished and Stopped, the volume, the banner style and phone notifications are in Settings › Alerts.' : 'Banners and the Dock icon are part of the desktop app. Finished, Stopped and the volume are in Settings › Alerts.','setup-footnote'));
  }
  // The folders typed under Enter folder paths instead, one per line.
  const typedFolders = () => [...new Set(projectPaths.split('\n').map(text => text.trim()).filter(Boolean))];
  async function createWorkspace(folders, name) {
    const project = await api.post('/api/projects',{folders,...(name ? {name} : {})},null);
    await api.refreshProjects(); await api.selectProject(project.id);
    created = project.name || 'Your workspace'; createdId = project.id; readiness = null; projectPaths = ''; projectName = ''; render();
  }
  async function addFolders(folders) {
    await api.post('/api/projects/' + encodeURIComponent(createdId) + '/folders',folders.length === 1 ? {path:folders[0]} : {folders},null);
    await api.refreshProjects(); readiness = null; render();
  }
  // What each folder is, from what is already on disk: whether Git tracks it, on which branch and with how many
  // changes, and the kind of project its top-level files suggest. Nothing is installed or run.
  const KINDS = [['package.json','JavaScript or TypeScript'],['Cargo.toml','Rust'],['go.mod','Go'],['pyproject.toml','Python'],['requirements.txt','Python'],['Gemfile','Ruby'],['pom.xml','Java'],['build.gradle','Java or Kotlin'],['build.gradle.kts','Kotlin'],['Package.swift','Swift'],['pubspec.yaml','Dart or Flutter'],['composer.json','PHP'],['mix.exs','Elixir'],['deno.json','Deno'],['CMakeLists.txt','C or C++']];
  async function inspect(projectId, version) {
    const project = api.getState().projects.find(entry => entry.id === projectId), folders = project?.folders || [];
    const git = await api.api('/api/git',{},projectId).catch(() => null);
    const rows = await Promise.all(folders.map(async folder => {
      const repo = git?.repositories?.find(entry => entry.folderId === folder.id);
      const listing = await api.api('/api/files?folderId=' + encodeURIComponent(folder.id),{},projectId).catch(() => null);
      const names = new Set((listing?.entries || []).map(entry => entry.name)), extra = (listing?.entries || []).some(entry => /\.(csproj|sln)$/.test(entry.name)) ? ['.NET'] : [];
      const kinds = [...new Set([...KINDS.filter(([file]) => names.has(file)).map(([,kind]) => kind), ...extra])];
      const isFolder = file => file?.code === '??' && String(file.path || '').endsWith('/');
      const count = repo?.available ? (window.relayGit?.fileTotal ? window.relayGit.fileTotal(repo) : (repo.changes || []).filter(file => !isFolder(file)).length + Math.max(0, (repo.totalChanges || 0) - (repo.changes?.length || 0))) : 0;
      const folders = repo?.available ? (window.relayGit?.untrackedFolderTotal ? window.relayGit.untrackedFolderTotal(repo) : (repo.changes || []).filter(isFolder).length) : 0;
      const status = [count ? `${count}${repo.changesClipped ? '+' : ''} change${count === 1 && !repo.changesClipped ? '' : 's'}` : '', folders ? `${folders} untracked folder${folders === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ');
      return { name: folder.displayName || folder.name, path: folder.path, available: folder.available !== false && Boolean(listing), git: repo?.available ? `Git · ${repo.branch} · ${status || 'no changes'}` : 'Not a Git repository', tracked: Boolean(repo?.available), kinds };
    }));
    if (createdId === projectId && revision === version) { readiness = rows; render(); say(rows.map(row => [row.name,row.available ? row.git : 'Folder not found',...row.kinds].join(', ')).join('. ')); }
  }
  function workspace(host, version) {
    const count = api.getState().projects.length;
    host.append(node('p','A workspace is one project: one or more folders, such as a frontend and a backend, with one conversation for all of them. Agents work only inside its folders.','setup-description'));
    if (createdId) {
      const done = node('p',`${created} is ready.`,'setup-ready'); done.tabIndex = -1; host.append(done);
      const list = node('ul',undefined,'setup-readiness'); list.setAttribute('aria-label','Folders in ' + created);
      if (!readiness) { list.append(node('li','Checking the folders…','setup-footnote')); inspect(createdId,version); }
      else for (const row of readiness) {
        const item = node('li',undefined,'setup-readiness-row'); item.dataset.ready = String(row.available);
        const text = node('div',undefined,'setup-readiness-text'); text.append(node('strong',row.name),node('span',row.path,'setup-readiness-path'));
        const facts = node('div',undefined,'setup-readiness-facts');
        facts.append(node('span',row.available ? row.git : 'Folder not found',`setup-chip${row.available && row.tracked ? ' positive' : row.available ? '' : ' warning'}`));
        for (const kind of row.kinds) facts.append(node('span',kind,'setup-chip'));
        item.append(text,facts); list.append(item);
      }
      host.append(list);
      if (desktop) host.append(button('Add more folders',async()=>{const picked=await desktop.pickFolder();if(picked)await addFolders(Array.isArray(picked)?picked:[picked]);}));
      return;
    }
    if (count) host.append(node('p',`${count} workspace${count === 1 ? ' is' : 's are'} ready. Your saved chats stay as they are. Continue to keep using ${count === 1 ? 'it' : 'them'}, or create another below.`,'setup-ready'));
    const name = field('Workspace name (optional)','input',projectName); name.input.maxLength = 120; name.input.placeholder = 'Named after the first folder if you leave it empty';
    name.input.addEventListener('input',()=>{projectName=name.input.value;}); host.append(name.wrap);
    const create = folders => createWorkspace(folders,projectName.trim());
    if (desktop) {
      // Choose folders, or drop them here from Finder or Explorer.
      const zone = button('',async()=>{const picked=await desktop.pickFolder();if(picked)await create(Array.isArray(picked)?picked:[picked]);},'setup-drop');
      zone.append(node('i',undefined,'setup-start-icon'),node('strong','Choose project folders'),node('span',`Pick one or more folders on ${computer}, or drop them here.`));
      zone.addEventListener('dragover',event=>{event.preventDefault();zone.classList.add('dragging');});
      zone.addEventListener('dragleave',()=>zone.classList.remove('dragging'));
      zone.addEventListener('drop',event=>{
        event.preventDefault(); zone.classList.remove('dragging');
        const paths = [...new Set([...(event.dataTransfer?.files || [])].map(file => desktop.pathForFile?.(file) || '').filter(Boolean))];
        if (!paths.length) { error('Drop folders from Finder or Explorer, or choose them with the button.'); return; }
        perform(()=>create(paths));
      });
      host.append(zone);
    }
    const paths = field('Folder paths, one per line','textarea',projectPaths); paths.input.rows = 2; paths.input.placeholder = '~/projects/frontend\n~/projects/backend';
    paths.input.addEventListener('input',()=>{projectPaths=paths.input.value;});
    const manual = node('details',undefined,'setup-advanced setup-paths'); manual.open = !desktop || Boolean(projectPaths);
    manual.append(node('summary','Enter folder paths instead'),paths.wrap,button('Create workspace',async()=>{const folders=typedFolders();if(!folders.length)throw Error('Enter at least one project folder.');await save();await create(folders);}));
    host.append(manual);
    if (!count) host.append(node('p','You can also skip this and add folders later from the sidebar.','setup-footnote'));
    // Moving from another computer (#160): a Codeshi backup brings its workspaces, conversations and settings.
    if (!count && window.relayBackup) { const line = node('p',undefined,'setup-footnote'), link = node('button','Import a Codeshi backup','text-link'); link.type='button'; link.addEventListener('click',()=>window.relayBackup.open('import')); line.append('Moving from another computer? ',link,'.'); host.append(line); }
  }
  // Normal and Flow side by side: a small picture of each layout and three short lines, so the choice reads at a glance.
  const STYLES = [
    ['normal','Normal','Full control',['You choose the agent and model','Every panel: Git, terminal, tasks','Asks before switching agents']],
    ['flow','Flow','Outcome first',['Codeshi chooses the agent and model','Just the chat, with simple cards','Switches agents itself near a limit']],
  ];
  // The layout in miniature: Normal has the sidebar, the chat over a terminal, and a side panel; Flow has the chat between two columns of cards.
  function styleArt(value) {
    const art = node('span',undefined,'setup-style-art ' + value), part = (cls,bars) => { const el = node('i',undefined,cls); for (let n = 0; n < bars; n++) el.append(node('b')); return el; };
    art.setAttribute('aria-hidden','true');
    const chat = part('art-chat',3); chat.append(node('em'));
    if (value === 'flow') art.append(part('art-cards',2),chat,part('art-cards',2));
    else { const main = node('span',undefined,'art-main'); main.append(chat,part('art-terminal',2)); art.append(part('art-rail',4),main,part('art-panel',3)); }
    return art;
  }
  function workingStyle(host) {
    host.append(node('p','Two ways to work with the same agents and the same conversation. Pick the one to start with.','setup-description'));
    const grid = node('div',undefined,'setup-style-grid'); grid.setAttribute('role','radiogroup'); grid.setAttribute('aria-label','Working style');
    for (const [value,label,tagline,points] of STYLES) {
      const card = button('',()=>{draft.view=value;render();},'setup-style'); card.dataset.view = value;
      card.setAttribute('role','radio'); card.setAttribute('aria-checked',String(draft.view === value)); card.tabIndex = draft.view === value ? 0 : -1;
      const head = node('span',undefined,'setup-style-head'), names = node('span',undefined,'setup-style-names'), check = node('i',undefined,'setup-style-check'); check.setAttribute('aria-hidden','true');
      names.append(node('strong',label),node('span',tagline,'setup-style-tagline')); head.append(names,check);
      const list = node('span',undefined,'setup-style-points');
      for (const text of points) list.append(node('span',text));
      card.append(styleArt(value),head,list); grid.append(card);
    }
    // Arrow keys move between the two, as in any radio group.
    grid.addEventListener('keydown',event=>{
      if (!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key)) return;
      event.preventDefault(); draft.view = draft.view === 'flow' ? 'normal' : 'flow'; render();
      document.querySelector(`.setup-style[data-view="${draft.view}"]`)?.focus();
    });
    host.append(grid,node('p','You can switch at any time with the Flow button in the header, or in Settings › General.','setup-footnote'));
  }
  async function open({review = false} = {}) {
    await ready; draft = {view:'normal',...preferences.defaults}; alertState = null; alertError = ''; error();
    reviewing = review; step = review ? 0 : Math.min(preferences.onboarding?.step || 0, last); hideLaunch(); show('flow');
  }
  $('open-setup').addEventListener('click',()=>perform(()=>open()));
  $('open-setup-guide')?.addEventListener('click',()=>{$('settings')?.close();perform(()=>open({review:Boolean(preferences?.onboarding?.completedAt)}));});
  $('close-setup').addEventListener('click',()=>perform(dismiss));
  dialog.addEventListener('cancel',event=>{event.preventDefault();if(screen === 'flow')perform(dismiss);});
  // Enter continues, except where Enter already means something.
  dialog.addEventListener('keydown',event=>{
    if (event.key !== 'Enter' || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey || busy || screen !== 'flow') return;
    if (event.target?.closest?.('button, a, input, select, textarea, summary')) return;
    event.preventDefault(); $('setup-next').click();
  });
  $('setup-back').addEventListener('click',()=>perform(()=>step === 0 && !reviewing ? show('welcome') : move(Math.max(0,step-1))));
  $('setup-next').addEventListener('click',()=>perform(async()=>{
    // Typed folder paths are not dropped: Continue creates the workspace from them, as Create workspace does, and stays here if that fails.
    if(step===STEP.workspace&&!createdId&&typedFolders().length)await createWorkspace(typedFolders(),projectName.trim());
    if(step<last)return move(step+1);if(reviewing)return complete();await save();show('done');}));
  window.addEventListener('relay-state',()=>{if(dialog.open && screen === 'flow' && step===STEP.agents && !busy && connectionSignature!==connectionState())render();});
  window.addEventListener('relay-account',()=>{if(dialog.open && screen === 'flow' && step===STEP.agents && !busy)render();});
  const ready = api.api('/api/preferences',{},null).then(value=>{
    preferences = value; step = Math.min(value.onboarding?.step || 0, last); draft = {view:'normal',...value.defaults}; progress();
    if (value.firstRun) show('welcome');
    return value;
  }).catch(e=>{preferences={defaults:draft,onboarding:{step:0}};api.showNotice('Setup preferences could not be loaded. '+e.message);}).finally(()=>{hideLaunch();window.dispatchEvent(new CustomEvent('relay-setup-ready'));});
  // A backup imported while setup is open counts as the workspace step done, and its settings become setup's defaults.
  window.addEventListener('relay-backup-imported', async event => {
    if (!dialog.open || screen !== 'flow') return;
    const first = event.detail?.workspaces?.[0];
    try { const value = await api.api('/api/preferences'); preferences = value; draft = {view:'normal',...value.defaults}; } catch { /* Setup keeps what it had. */ }
    if (first) { created = first.name; createdId = first.id; readiness = null; try { await api.selectProject(first.id); } catch { /* Selected from the sidebar instead. */ } }
    render();
  });
  window.relaySetup = {open,ready};
})();
