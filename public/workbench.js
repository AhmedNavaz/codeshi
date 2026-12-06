(() => {
  'use strict';
  const $ = id => document.getElementById(id), api = () => window.relayUI;
  const modal = $('workbench'), content = $('workbench-content'), error = $('workbench-error');
  let renderRevision = 0;
  // Ask a friend: asking another person for help, reviewing what they send back, and helping someone else. Settings
  // has a dialog of its own (settings.js); this module also draws the approval cards above the message box.
  let tab = 'request', busy = false, projectScope = null;
  const page = {
    request: ['Ask a friend', 'Ask another person for help. They work in their own workspace and send back changes for you to review.'],
    solutions: ['Ask a friend', 'Your shared requests, and the changes people send back for you to review.'],
    friend: ['Ask a friend', 'Open someone’s request in your workspace and send back your proposed changes.'],
  };
  const node = (tag, text, cls) => { const n = document.createElement(tag); if (text !== undefined) n.textContent = text; if (cls) n.className = cls; return n; };
  const field = (label, type = 'input', value = '') => { const l = node('label', label), i = node(type); i.value = value; l.append(i); return { l, i }; };
  const button = (text, fn, cls) => { const b = node('button', text, cls); b.type = 'button'; b.addEventListener('click', () => perform(fn)); return b; };
  const lines = input => input.split('\n').map(s => s.trim()).filter(Boolean);
  const describe = value => JSON.stringify(value, null, 2);
  const post = (path, value = {}, projectId) => api().post('/api/collaboration' + path, value, projectId ?? projectScope);
  const get = (path, projectId) => api().api('/api/collaboration' + path, {}, projectId ?? projectScope);
  const providerName = provider => provider === 'gemini' ? 'Gemini' : provider === 'codex' ? 'Codex' : 'Claude';
  const bytes = count => count < 1024 ? `${count} B` : count < 1048576 ? `${(count / 1024).toFixed(count < 10240 ? 1 : 0)} KB` : `${(count / 1048576).toFixed(1)} MB`;
  // A binary file travels as base64 (#25). Its size and, for the four image types Codeshi shows, its type come from the first bytes.
  const base64Size = value => Math.floor(value.length * 3 / 4) - (value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0);
  const imageType = value => { let head = ''; try { head = atob(value.slice(0, 16)); } catch { return null; } return head.startsWith('\x89PNG') ? 'image/png' : head.startsWith('\xff\xd8\xff') ? 'image/jpeg' : head.startsWith('GIF8') ? 'image/gif' : head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP' ? 'image/webp' : null; };
  const date = value => { if (!value) return ''; const parsed = new Date(value); return Number.isNaN(parsed.getTime()) ? '' : parsed.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }); };
  const download = (name, value) => { const a = node('a'), url = URL.createObjectURL(new Blob([describe(value)], { type: 'application/json' })); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); };
  const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
  // Public requests (#158) live on GitHub. Only https links to GitHub itself open, in the browser.
  const githubURL = value => { try { const url = new URL(String(value || '')); return url.protocol === 'https:' && ['github.com', 'gist.github.com'].includes(url.hostname) && !url.username && !url.password ? url.href : null; } catch { return null; } };
  const openGitHub = value => { const safe = githubURL(value); if (!safe) return; if (window.relayDesktop?.openExternal) window.relayDesktop.openExternal(safe).catch(() => {}); else window.open(safe, '_blank', 'noopener,noreferrer'); };
  function githubLink(text, url) { const safe = githubURL(url); if (!safe) return node('span', text); const a = node('a', text, 'public-link'); a.href = safe; a.rel = 'noopener noreferrer'; a.addEventListener('click', event => { event.preventDefault(); openGitHub(safe); }); return a; }
  async function perform(fn) {
    if (busy) return; busy = true; error.hidden = true; modal.setAttribute('aria-busy', 'true');
    try { await fn(); } catch (e) { error.textContent = e.message || 'This action could not be completed. Please try again.'; error.hidden = false; }
    finally { busy = false; modal.removeAttribute('aria-busy'); }
  }
  function section(title, text, parent = content) { const s = node('section', undefined, 'workbench-section'); s.append(node('h3', title)); if (text) s.append(node('p', text, 'section-description')); parent.append(s); return s; }
  function details(parent, title, text) { const d = node('details', undefined, 'workbench-details'); d.append(node('summary', title)); if (text) d.append(node('p', text, 'muted')); parent.append(d); return d; }
  function check(text) { const l = node('label', undefined, 'review-check'), i = node('input'); i.type = 'checkbox'; l.append(i, document.createTextNode(text)); return { l, i }; }
  function output(parent, value) { const pre = node('pre', typeof value === 'string' ? value : describe(value), 'review-output'); parent.append(pre); return pre; }
  function diagnostics(parent, value, label = 'Technical details') { const d = details(parent, label); output(d, value); return d; }
  function actions(parent, ...buttons) { const group = node('div', undefined, 'workbench-actions'); group.append(...buttons); parent.append(group); return group; }
  function notice(parent, text, kind = 'success') { parent.querySelector('.workbench-feedback')?.remove(); const message = node('p', text, 'workbench-feedback ' + kind); message.setAttribute('role', 'status'); parent.append(message); return message; }
  function badge(text, kind = '') { return node('span', text, 'workbench-badge ' + kind); }
  function empty(parent, title, text) { const box = node('div', undefined, 'workbench-empty'); box.append(node('h4', title), node('p', text)); parent.append(box); return box; }
  function list(parent, items, fallback) { if (!items?.length) { parent.append(node('p', fallback || 'None provided.', 'muted')); return; } const ul = node('ul', undefined, 'workbench-list'); for (const item of items) ul.append(node('li', item)); parent.append(ul); }
  async function open(next = 'request') { if (busy) return; tab = next; error.hidden = true; if (!modal.open) modal.showModal(); await perform(render); }
  async function render() {
    ++renderRevision; projectScope = api().getState().projectId; content.replaceChildren();
    const [title, description] = page[tab] || page.request; $('workbench-title').textContent = title;
    if ($('workbench-description')) $('workbench-description').textContent = description;
    document.querySelectorAll('[data-tab]').forEach(b => b.setAttribute('aria-current', b.dataset.tab === tab ? 'page' : 'false'));
    if (!projectScope) { empty(content, 'Choose a workspace first', 'Add a workspace from the sidebar to use this feature.'); return; }
    if (tab === 'request') return request(); if (tab === 'solutions') return solutions(); if (tab === 'friend') return friend();
  }

  async function request() {
    const token = renderRevision, projectId = projectScope, state = api().getState(), c = await api().ensureConversation();
    if (token !== renderRevision || projectId !== api().getState().projectId) return;
    const project = state.projects.find(item => item.id === projectId);
    const recent = (c.messages || []).filter(message => ['user', 'assistant'].includes(message.role) && !message.reviewId).slice(-8);
    const latestTask = recent.filter(message => message.role === 'user' && !/^\s*Continue the unfinished task from this shared conversation/i.test(message.text || '')).at(-1)?.text;
    const latestError = (c.messages || []).filter(message => message.role === 'error').at(-1)?.text;
    let prepared = null, approved = null, sourceFiles = [], previewVersion = 0, config = {}, privacyWarnings = false;
    const current = () => token === renderRevision && projectId === api().getState().projectId;
    const card = section('Help request', 'Includes your task and the recent conversation. Review this preview, then export it, share a private link or post it publicly.'); card.classList.add('friend-ready-card');
    const message = field('What you need help with', 'textarea', (c.context?.goal || latestTask || `Help with ${project?.name || 'this project'}`).slice(0, 2000)); message.i.rows = 2; card.append(message.l);
    const context = node('p', `${recent.length} recent messages · ${project?.name || 'Current workspace'} · No source files included yet`, 'friend-context'); card.append(context);
    const files = check('Include changed source files'); files.i.disabled = true; card.append(files.l);
    const included = node('div', undefined, 'friend-source-list'); included.hidden = true; card.append(included);
    const preview = node('div', undefined, 'friend-ready-preview'), feedback = node('div');
    const privacy = node('p', undefined, 'scan-warning'), privacyAck = check('I reviewed the privacy warnings in this preview.'); privacy.hidden = privacyAck.l.hidden = true; card.append(privacy, privacyAck.l);
    const exactPreview = details(card, 'Preview shared content'); exactPreview.append(preview); card.append(feedback);
    const share = button('Create private link', () => deliver(true), 'primary'), exportFile = button('Export request file', () => deliver(false), 'secondary');
    const publicly = button('Post publicly…', openPublic, 'secondary'), publicBox = node('div');
    share.disabled = exportFile.disabled = publicly.disabled = true;
    const refresh = button('Refresh preview', build, 'secondary'); refresh.hidden = true;
    actions(card, refresh, exportFile, publicly, share); card.append(publicBox);
    const disclosure = node('p', 'Only the previewed content is shared when you choose an action. Check the preview for private information; automatic scanning can miss it.', 'muted'); card.append(disclosure);
    // A public request shares context only, and any privacy warning stops it, even one you've reviewed.
    function publicState() {
      publicly.disabled = !prepared || privacyWarnings || files.i.checked;
      publicly.title = files.i.checked ? 'A public request shares context only. Untick the source files to post it.' : privacyWarnings ? 'A preview with privacy warnings can’t be posted publicly.' : '';
    }
    privacyAck.i.addEventListener('change', () => { exportFile.disabled = !prepared || privacyWarnings && !privacyAck.i.checked; share.disabled = exportFile.disabled || !config.baseUrl; });
    function invalidate() { prepared = approved = null; ++previewVersion; share.disabled = exportFile.disabled = publicly.disabled = true; refresh.hidden = false; publicBox.replaceChildren(); }
    message.i.addEventListener('input', invalidate);
    files.i.addEventListener('change', () => { invalidate(); included.hidden = !files.i.checked; perform(build); });
    async function openPublic() {
      if (!current() || !prepared) throw Error('Refresh and review this preview before posting it.');
      if (files.i.checked) throw Error('A public request shares context only. Untick “Include changed source files” to post it publicly.');
      if (privacyWarnings) throw Error('A preview with privacy warnings can’t be posted publicly. Change what it includes, then refresh it.');
      const exact = prepared;
      await publicPanel(publicBox, { pkg: exact.package, approve: async () => {
        if (!current() || prepared !== exact) throw Error('The preview changed. Review it again before posting.');
        approved ||= await post('/handoffs/approve', { conversationId:c.id, package:exact.package, approvedIntegrity:exact.package.integrity }, projectId);
        return approved;
      } });
    }
    async function build() {
      if (!current()) return;
      const revision = ++previewVersion; prepared = approved = null; share.disabled = exportFile.disabled = publicly.disabled = true; publicBox.replaceChildren();
      message.i.disabled = files.i.disabled = true; preview.replaceChildren(node('p', 'Preparing your help request…', 'muted'));
      try {
        const result = await post('/handoffs/prepare', { conversationId:c.id, mode:files.i.checked ? 'source' : 'context', goal:message.i.value.trim(), problem:(latestError || 'Please review the current task and help with the next steps.').slice(0, 2000), expectedOutcome:'Explain the issue and propose changes I can review.', decisions:c.context?.decisions || [], tasks:c.context?.tasks || [], messageIds:recent.map(item => item.id), files:files.i.checked ? sourceFiles : [], newPaths:[] }, projectId);
        if (!current() || revision !== previewVersion) return;
        prepared = result; preview.replaceChildren(); packagePreview(preview, result.package);
        const warnings = (result.warnings || []).filter(item => item.code !== 'review');
        privacyWarnings = warnings.length > 0; privacy.hidden = privacyAck.l.hidden = !privacyWarnings; privacyAck.i.checked = false; privacy.textContent = privacyWarnings ? `${warnings.length} privacy warning${warnings.length === 1 ? '' : 's'} to inspect before sharing.` : ''; if (privacyWarnings) exactPreview.open = true;
        for (const warning of warnings) preview.append(node('p', typeof warning === 'string' ? warning : warning.message || 'Review possible private information.', 'scan-warning'));
        context.textContent = `${result.package.messages.length} recent messages · ${result.package.files.length} source file${result.package.files.length === 1 ? '' : 's'} · Ready for your review`;
        exportFile.disabled = privacyWarnings; share.disabled = privacyWarnings || !config.baseUrl; refresh.hidden = true; publicState();
      } finally { if (current()) { message.i.disabled = false; files.i.disabled = !sourceFiles.length; } }
    }
    async function deliver(publish) {
      if (!current() || !prepared) throw Error('Refresh and review this preview before sharing.');
      if (privacyWarnings && !privacyAck.i.checked) throw Error('Inspect the privacy warnings before sharing this preview.');
      const exact = prepared;
      if (!approved) approved = await post('/handoffs/approve', { conversationId:c.id, package:exact.package, approvedIntegrity:exact.package.integrity }, projectId);
      if (!current() || prepared !== exact) return;
      feedback.replaceChildren();
      if (publish) {
        const delivery = await post(`/handoffs/${approved.id}/publish`, {}, projectId);
        if (current()) { deliverySummary(feedback, delivery); notice(feedback, 'Private link created. Use Copy link to send it to your friend.', 'info'); }
      } else { download(`request-${approved.id}.json`, approved.package); notice(feedback, 'Request exported. Send the file to your friend.'); }
    }
    try {
      const results = await Promise.allSettled([api().api('/api/git', {}, projectId), api().api('/api/sharing/config', {}, null)]);
      if (!current()) return;
      const git = results[0].status === 'fulfilled' ? results[0].value : null; config = results[1].status === 'fulfilled' ? results[1].value : {};
      for (const repo of git?.repositories || []) for (const file of repo.changes || []) {
        if (sourceFiles.length >= 8 || file.reason || file.code?.includes('D') || /(?:^|\/)(?:\.git|node_modules|\.env(?:\.[^/]*)?)(?:\/|$)|\.(?:pem|key|p12|pfx)$/i.test(file.path)) continue;
        const folder = project?.folders?.find(item => item.id === repo.folderId); if (!folder) continue;
        const name = project.folders.length > 1 ? folder.name + '/' + file.path : file.path;
        sourceFiles.push(name); included.append(node('p', name));
      }
      files.l.lastChild.textContent = sourceFiles.length ? `Include ${sourceFiles.length} changed source file${sourceFiles.length === 1 ? '' : 's'}` : 'No changed source files to include';
      if (!config.baseUrl) { share.title = 'Configure a private-link service under Returned solutions.'; card.append(node('p', 'Export works immediately. Private links need a sharing service.', 'muted')); }
      await build();
    } catch (error) { if (current()) { preview.replaceChildren(node('p', error.message, 'scan-warning')); refresh.hidden = false; } }
    if (!current()) return;
    const advanced = details(content, 'Advanced request editor', 'Choose exact messages and file paths, or edit the outgoing package.');
    const editor = node('div'); advanced.append(editor); await advancedRequest(editor);
  }

  async function advancedRequest(host) {
    const state = api().getState(), c = await api().ensureConversation(); let prepared = null;
    const overview = node('div', undefined, 'friend-workflow'); for (const text of ['1 · Prepare & review', '2 · Share with a person', '3 · Review returned changes']) overview.append(node('span', text)); host.append(overview);
    const s = section('1. Describe what you need', 'A useful request gives your friend a clear goal and a specific problem.', host);
    const goal = field('Goal', 'textarea', c.context?.goal || ''), problem = field('What is blocking you?', 'textarea'), expected = field('What should happen?', 'textarea');
    goal.i.placeholder = 'What are you trying to achieve?'; problem.i.placeholder = 'Include the relevant error or unexpected behavior.'; expected.i.placeholder = 'Describe the result you want.';
    s.append(goal.l, problem.l, expected.l);
    const extra = details(s, 'Add decisions and unfinished tasks');
    const decisions = field('Decisions — one per line', 'textarea', (c.context?.decisions || []).join('\n')), tasks = field('Unfinished tasks — one per line', 'textarea', (c.context?.tasks || []).join('\n')); extra.append(decisions.l, tasks.l);
    const sharing = section('2. Choose what to include', undefined, host);
    const mode = field('Sharing mode', 'select');
    for (const [value, label] of [['context', 'Description and selected messages'], ['source', 'Include selected source files']]) { const option = node('option', label); option.value = value; mode.i.append(option); }
    sharing.append(mode.l, node('p', 'Only the items you select are included. The rest of your workspace stays on your computer.', 'muted'));
    const messageDetails = details(sharing, `Choose messages and tool output (${(c.messages || []).length} available)`);
    const selections = [], messages = node('div', undefined, 'message-selections');
    for (const message of c.messages || []) { const item = check(`${message.role === 'user' ? 'You' : message.provider ? providerName(message.provider) : message.role}: ${message.text.slice(0, 240)}${message.text.length > 240 ? '…' : ''}`); selections.push({ id: message.id, input: item.i }); messages.append(item.l); }
    if (!selections.length) messages.append(node('p', 'There are no messages to include yet.', 'muted')); messageDetails.append(messages);
    const source = node('div', undefined, 'source-selection'); source.hidden = true;
    const roots = state.projects.find(project => project.id === state.projectId)?.folders || [];
    if (roots.length > 1) source.append(node('p', 'Start paths with the folder name: ' + roots.map(folder => folder.name + '/').join(', ') + '.', 'muted'));
    const files = field('Source paths — one text file per line', 'textarea'), newPaths = field('Permitted new file paths — one per line', 'textarea');
    files.i.placeholder = roots.length > 1 ? `${roots[0].name}/src/app.js` : 'src/app.js'; newPaths.i.placeholder = 'Optional: files your friend may propose creating.'; source.append(files.l, newPaths.l); sharing.append(source);
    const preview = section('3. Review the outgoing request', 'Read the content below before approving. Approval saves this request locally; sharing is a separate action.', host); preview.hidden = true;
    const human = node('div', undefined, 'package-preview'), warnings = node('div', undefined, 'package-warnings');
    const advanced = details(preview, 'Advanced: edit the exact package', 'The package below is the complete data that will be exported or shared. After editing it, refresh the preview to review the updated content.');
    const json = field('Editable package JSON', 'textarea'); json.i.className = 'package-editor'; json.i.spellcheck = false;
    const ack = check('I inspected the exact package, inventory and warnings. I approve sharing this content.');
    const approve = button('Approve exact package', async () => {
      if (!ack.i.checked) throw Error('Review the outgoing request and check the approval box first.');
      if (!prepared || json.i.value !== describe(prepared.package)) throw Error('Refresh the edited preview before approving.');
      const approved = await post('/handoffs/approve', { conversationId: c.id, package: prepared.package, approvedIntegrity: prepared.package.integrity });
      showApproved(preview, approved);
    }, 'primary'); approve.disabled = true;
    function showPrepared(result) {
      prepared = result; preview.hidden = false; json.i.value = describe(result.package); human.replaceChildren(); warnings.replaceChildren(); preview.querySelector('.approved-actions')?.remove();
      packagePreview(human, result.package);
      for (const warning of result.warnings || []) { if (warning.code === 'review') continue; const text = typeof warning === 'string' ? warning : warning.message || 'Review possible private information.'; warnings.append(node('p', text + (warning.location ? ` (${warning.location})` : ''), 'scan-warning')); }
      warnings.append(node('p', 'Check transcripts and source for credentials or private information. Automated scanning may miss them.', 'muted'));
      ack.i.checked = false; approve.disabled = false;
    }
    function invalidate() { if (prepared) { prepared = null; preview.hidden = true; approve.disabled = true; } }
    for (const input of [goal.i, problem.i, expected.i, decisions.i, tasks.i, files.i, newPaths.i, ...selections.map(item => item.input)]) input.addEventListener('input', invalidate);
    mode.i.addEventListener('change', () => { source.hidden = mode.i.value !== 'source'; invalidate(); });
    json.i.addEventListener('input', () => { ack.i.checked = false; approve.disabled = true; });
    advanced.append(json.l, button('Refresh edited preview', async () => { if (!prepared) throw Error('Prepare a preview first.'); showPrepared(await post('/handoffs/prepare', { conversationId: c.id, draft: JSON.parse(json.i.value) })); }));
    preview.replaceChildren(node('h3', '3. Review the outgoing request'), node('p', 'Read the content below before approving. Approval saves the request locally; sharing is a separate action.', 'section-description'), human, warnings, advanced, ack.l);
    actions(preview, approve);
    actions(sharing, button('Prepare offline preview', async () => showPrepared(await post('/handoffs/prepare', { conversationId: c.id, mode: mode.i.value, goal: goal.i.value, problem: problem.i.value, expectedOutcome: expected.i.value, decisions: lines(decisions.i.value), tasks: lines(tasks.i.value), messageIds: selections.filter(item => item.input.checked).map(item => item.id), files: mode.i.value === 'source' ? lines(files.i.value) : [], newPaths: mode.i.value === 'source' ? lines(newPaths.i.value) : [] })), 'primary'));
  }
  function packagePreview(parent, value) {
    const fileCount = value.files.length, messageCount = value.messages.length, newCount = value.baseline.filter(file => file.sha256 === null).length;
    const inventory = node('div', undefined, 'package-inventory');
    for (const text of [`${messageCount} message${messageCount === 1 ? '' : 's'}`, `${fileCount} source file${fileCount === 1 ? '' : 's'}`, `${newCount} proposed new file${newCount === 1 ? '' : 's'}`, bytes(new Blob([describe(value)]).size)]) inventory.append(badge(text)); parent.append(inventory);
    for (const [key, label] of [['goal', 'Goal'], ['problem', 'Problem'], ['expectedOutcome', 'Expected outcome']]) if (value[key]) { const block = node('div', undefined, 'preview-text'); block.append(node('h4', label), node('p', value[key])); parent.append(block); }
    for (const [key, label] of [['decisions', 'Decisions'], ['tasks', 'Unfinished tasks']]) if (value[key]?.length) { parent.append(node('h4', label)); list(parent, value[key]); }
    if (messageCount) { const included = details(parent, `Read ${messageCount} selected message${messageCount === 1 ? '' : 's'}`); for (const message of value.messages) { const entry = node('article', undefined, 'preview-message'); entry.append(node('h4', message.provider ? providerName(message.provider) : message.role), node('p', message.text)); included.append(entry); } }
    if (fileCount) { parent.append(node('h4', 'Included source')); for (const file of value.files) {
      if (!file.encoding) { output(details(parent, `${file.path} · ${bytes(new Blob([file.content]).size)}`), file.content); continue; }
      const entry = details(parent, `${file.path} · Binary · ${bytes(base64Size(file.content))}`), type = imageType(file.content);
      if (type) { const figure = node('figure', undefined, 'binary-side'), frame = node('div', undefined, 'binary-frame image'), image = node('img'); image.src = `data:${type};base64,${file.content}`; image.alt = file.path; frame.append(image); figure.append(frame); entry.append(figure); }
      entry.append(node('p', 'A binary file is shared exactly as it is. It can’t be shown here as text.', 'muted'));
    } }
    const absent = value.baseline.filter(file => file.sha256 === null); if (absent.length) { parent.append(node('h4', 'Permitted new files')); list(parent, absent.map(file => file.path)); }
  }
  function showApproved(parent, handoff) {
    parent.querySelector('.approved-actions')?.remove(); const area = node('div', undefined, 'approved-actions'); area.append(badge('Ready to share', 'positive'), node('p', 'Export the request and send the file to your friend. They choose Help someone in Codeshi, import it, and return a solution file. Review it in Returned solutions before applying any changes.'));
    const delivery = node('div');
    const link = button('Checking link service…', async () => { const result = await post(`/handoffs/${handoff.id}/publish`); delivery.replaceChildren(); deliverySummary(delivery, result); }, 'primary'); link.disabled = true;
    const hint = node('p', 'Request and solution files work without a sharing service.', 'muted'), publicBox = node('div');
    const contextOnly = handoff.package.mode === 'context' && !handoff.package.files.length;
    actions(area, button('Export approved request', () => download(`request-${handoff.id}.json`, handoff.package), 'primary'), link,
      ...contextOnly ? [button('Post publicly…', () => publicPanel(publicBox, { pkg: handoff.package, approve: async () => handoff }), 'secondary')] : [],
      button('View shared requests', async () => { tab = 'solutions'; await render(); }));
    api().api('/api/sharing/config', {}, null).then(config => { link.textContent = config.baseUrl ? 'Create private link' : 'Link service not configured'; link.disabled = !config.baseUrl; if (!config.baseUrl) hint.textContent = 'Private links need a sharing service. Export a file now, or configure the service under Returned solutions.'; }).catch(()=>{link.textContent='Link service unavailable';});
    area.append(hint,delivery,publicBox); parent.append(area);
  }
  const deliveryLabel = delivery => !delivery ? 'Ready to share' : ({ pending: 'Link creation pending', published: 'Link active', active: 'Link active', revoked: 'Link revoked', expired: 'Link expired', failed: 'Sharing needs attention' }[delivery.status] || (delivery.viewURL ? 'Link active' : 'Ready to share'));
  function addLink(parent, delivery) {
    if (!delivery?.viewURL || ['revoked', 'expired'].includes(delivery.status)) return;
    const link = field(delivery.localOnly ? 'Local test link · this computer only' : 'Private link', 'input', delivery.viewURL); link.i.readOnly = true; link.l.className = 'share-link';
    parent.append(link.l); actions(parent, button('Copy link', async () => { await navigator.clipboard.writeText(delivery.viewURL); notice(parent, 'Link copied. Anyone with this link can view the request and submit a solution.'); }));
  }
  function deliverySummary(parent, delivery) { parent.append(badge(deliveryLabel(delivery), delivery?.status === 'pending' ? 'warning' : 'positive')); if (delivery?.expiresAt) parent.append(node('p', 'Expires ' + date(delivery.expiresAt), 'muted')); if (delivery?.lastError) parent.append(node('p', delivery.lastError, 'scan-warning')); addLink(parent, delivery); }

  // Posting a request publicly (#158). It goes to a public gist on the person's own GitHub account, and an issue on a
  // public repository of the workspace can link to it. Before anything is posted, the panel says who can read it and
  // shows the exact text of each. approve() returns the approved request, approving the previewed one if needed.
  async function publicPanel(host, { pkg, approve, done }) {
    host.replaceChildren(node('p', 'Checking your GitHub account…', 'muted'));
    let plan;
    try { plan = await post('/public/preview', { package: pkg }); }
    catch (e) { host.replaceChildren(); throw e; }
    if (!host.isConnected) return;
    const box = node('section', undefined, 'public-panel'); box.setAttribute('aria-label', 'Post publicly'); host.replaceChildren(box);
    box.append(node('h4', 'Post this request publicly'),
      node('p', 'Anyone on the internet can read it, for good. GitHub, search engines and archives can keep copies even after you take it down.', 'scan-warning'),
      node('p', `It goes to a public gist on ${plan.login}’s GitHub account, using your gh login. It holds the request and messages in the preview, and no source files.`, 'muted'));
    let repo = () => null;
    if (plan.repositories.length === 1) { const issue = check(`Also open an issue on ${plan.repositories[0].repo}`); issue.i.checked = true; box.append(issue.l); repo = () => issue.i.checked ? plan.repositories[0].repo : null; }
    else if (plan.repositories.length > 1) {
      const pick = field('Also open an issue on', 'select'), none = node('option', 'Don’t open an issue'); none.value = ''; pick.i.append(none);
      for (const item of plan.repositories) { const option = node('option', item.repo); option.value = item.repo; pick.i.append(option); }
      pick.i.value = plan.repositories[0].repo; box.append(pick.l); repo = () => pick.i.value || null;
    } else box.append(node('p', 'No folder in this workspace has a public GitHub repository, so only the gist is posted. Share its link wherever you like.', 'muted'));
    output(details(box, 'What the gist shows'), plan.readme);
    if (plan.repositories.length) output(details(box, 'What the issue says'), `${plan.title}\n\n${plan.issue}`);
    const ack = check('I understand anyone can read this, for good.'); box.append(ack.l);
    actions(box, button('Cancel', () => host.replaceChildren()), button('Post publicly', async () => {
      if (!ack.i.checked) throw Error('Check the box to confirm that anyone can read this.');
      const handoff = await approve();
      const result = await post(`/handoffs/${handoff.id}/public/post`, { repo: repo(), acknowledged: true });
      if (host.isConnected) {
        host.replaceChildren(); publicSummary(host, result);
        notice(host, result.lastError ? 'The gist is posted, but the issue couldn’t be opened.' : 'Posted. Helpers answer in the comments. Collect their solutions in Returned solutions.', result.lastError ? 'info' : 'success');
      }
      await done?.(result);
    }, 'primary'));
    box.tabIndex = -1; box.focus?.();
  }
  // Where a public request is, when it was last checked, and what couldn't be accepted.
  function publicSummary(parent, pub) {
    if (!pub?.gist) return;
    const closed = pub.status === 'closed';
    parent.append(badge(closed ? (pub.issue && pub.lastError ? 'Gist deleted · issue still open' : 'Taken down') : 'Public on GitHub', closed ? '' : 'positive'));
    const links = node('p', undefined, 'public-links');
    if (!closed) links.append(node('span', 'Gist: '), githubLink(pub.gist.url.replace('https://', ''), pub.gist.url));
    if (pub.issue) links.append(node('span', closed ? 'Issue: ' : ' · Issue: '), githubLink(`${pub.issue.repo}#${pub.issue.number}`, pub.issue.url));
    if (links.childNodes.length) parent.append(links);
    if (pub.lastError) parent.append(node('p', pub.lastError, 'scan-warning'));
    if (pub.checkedAt) parent.append(node('p', `Checked ${date(pub.checkedAt)}${pub.summary?.talk ? ` · ${plural(pub.summary.talk, 'comment')} without a solution` : ''}`, 'muted'));
    for (const problem of (pub.summary?.problems || []).slice(-3)) {
      const line = node('p', undefined, 'scan-warning'); line.append(node('strong', `${problem.login}: `), document.createTextNode(`${problem.error} `));
      if (problem.url) line.append(githubLink('Open on GitHub', problem.url));
      parent.append(line);
    }
    if (pub.summary?.full) parent.append(node('p', 'This request has 20 solutions, the most it keeps. Remove some to collect more.', 'scan-warning'));
  }
  function confirmTakeDown(row, handoff) {
    row.querySelector('.public-confirm')?.remove();
    const box = node('div', undefined, 'public-confirm scan-warning');
    box.append(node('p', `Take down deletes the gist${handoff.public.issue ? ' and closes the issue' : ''}. Solutions you’ve collected stay here. Copies others made, and pages search engines or archives saved, may remain.`));
    actions(box, button('Cancel', () => box.remove()), button('Take down', async () => { const result = await post(`/handoffs/${handoff.id}/public/close`); await render(); notice(content, result.lastError ? 'The gist is deleted, but the issue could not be closed. Retry below or close it on GitHub.' : 'Taken down. The gist is deleted.', 'info'); }, 'quiet-danger'));
    row.append(box);
  }

  async function solutions() {
    const [config, handoffs, received] = await Promise.all([api().api('/api/sharing/config'), get('/handoffs'), get('/solutions')]);
    const inbox = section('Solutions to review');
    if (!received.length) empty(inbox, 'No returned solutions yet', 'Retrieve responses from a shared request below, or import a solution file your friend sent you.');
    for (const record of received) {
      const row = node('article', undefined, 'handoff-card'); const status = { received: 'Ready for review', applied: 'Applied', failed: 'Needs recovery', recovered: 'Recovered', 'recovery-conflict': 'Recovery needs attention' }[record.status] || record.status;
      row.append(badge(status, record.status === 'applied' ? 'positive' : ''), node('h4', record.solution.explanation.slice(0, 160) || 'Returned solution'), node('p', `${record.solution.patch.files.length} proposed file change${record.solution.patch.files.length === 1 ? '' : 's'} · ${date(record.receivedAt || record.createdAt)}`, 'muted'));
      // A solution to a public request names the GitHub account that sent it. Spam can be removed here and reported on GitHub.
      if (record.from) row.append(node('p', `From ${record.from.login} on GitHub, who may be someone you don’t know`, 'public-from'));
      actions(row, button('Review changes', () => reviewSolution(record), 'primary'),
        ...record.from?.url ? [button('Open on GitHub', () => openGitHub(record.from.url))] : [],
        ...record.from && record.status === 'received' ? [button('Remove', async () => { await post(`/solutions/${record.id}/dismiss`); await render(); notice(content, 'Removed. It won’t be collected again. To report spam, open its comment on GitHub.', 'info'); }, 'quiet-danger')] : []);
      inbox.append(row);
    }
    const imported = details(inbox, 'Import a solution file'); imported.append(node('p', 'Use the solution JSON exported by your friend. Explanations without a patch can also be saved for review.', 'muted'));
    const input = field('Solution JSON', 'textarea'); input.i.className = 'package-editor'; imported.append(input.l, fileInput(input.i)); actions(imported, button('Receive solution', async () => { await post('/solutions/receive', { solution: JSON.parse(input.i.value) }); await render(); }, 'primary'));
    const requests = section('Your shared requests'); const outgoing = handoffs.filter(handoff => handoff.direction === 'outgoing');
    if (!outgoing.length) { const blank = empty(requests, 'Share a focused request', 'Prepare a request when you want another person to help with this workspace.'); actions(blank, button('Prepare a request', async () => { tab = 'request'; await render(); }, 'primary')); }
    for (const handoff of outgoing) {
      const row = node('article', undefined, 'handoff-card'), pub = handoff.public, publicBox = node('div'); row.append(node('h4', handoff.package.goal || 'Help request'));
      if (handoff.delivery || !pub) deliverySummary(row, handoff.delivery);
      publicSummary(row, pub);
      const controls = [button('Export request', () => download(`request-${handoff.id}.json`, handoff.package))];
      if (pub?.gist && pub.status !== 'closed') {
        controls.unshift(button('Check for solutions', async () => {
          const result = await post(`/handoffs/${handoff.id}/public/check`); await render();
          notice(content, result.received.length ? `Collected ${plural(result.received.length, 'solution')} from GitHub. Review each before applying it.` : 'No new solutions on GitHub yet.', result.received.length ? 'success' : 'info');
        }, 'primary'));
        controls.push(button('Copy link', async () => { await navigator.clipboard.writeText(pub.issue?.url || pub.gist.url); notice(row, 'Link copied. Anyone can open it.'); }));
        controls.push(button('Take down…', () => confirmTakeDown(row, handoff), 'quiet-danger'));
      } else if (pub?.status === 'closed' && pub.issue && pub.lastError) {
        controls.push(button('Retry closing issue', async () => { const result = await post(`/handoffs/${handoff.id}/public/close`); await render(); notice(content, result.lastError ? 'The issue could not be closed. Retry or close it on GitHub.' : 'The issue is closed.', 'info'); }));
      } else if (!pub && handoff.package.mode === 'context' && !handoff.package.files.length) controls.push(button('Post publicly…', () => publicPanel(publicBox, { pkg: handoff.package, approve: async () => handoff, done: render }), 'secondary'));
      const delivery = handoff.delivery, revoked = ['revoked', 'expired'].includes(delivery?.status);
      if (!pub?.gist && (!delivery || delivery.status === 'pending' || delivery.status === 'failed')) { const publish = button(config.baseUrl ? delivery?.status === 'pending' ? 'Retry link creation' : 'Create private link' : 'Link service not configured', async () => { await post(`/handoffs/${handoff.id}/publish`); await render(); }, 'primary'); publish.disabled = !config.baseUrl; controls.unshift(publish); }
      if (delivery?.viewURL && !revoked) {
        controls.unshift(button('Retrieve solutions', async () => { const result = await post(`/handoffs/${handoff.id}/retrieve`); await render(); if (result.rejected?.length) { error.textContent = 'Some submissions could not be accepted: ' + result.rejected.map(item => item.error).join('; '); error.hidden = false; } else notice(content, result.solutions?.length ? `Retrieved ${result.solutions.length} solution${result.solutions.length === 1 ? '' : 's'}.` : 'No new solutions have been submitted.'); }, 'primary'));
        controls.push(button('Revoke link', async () => { await post(`/handoffs/${handoff.id}/revoke`); await render(); }, 'quiet-danger'));
      }
      actions(row, ...controls); row.append(publicBox); diagnostics(row, { requestId: handoff.id, createdAt: handoff.createdAt, delivery: handoff.delivery, ...pub ? { public: { gist: pub.gist, issue: pub.issue, postedAt: pub.postedAt, closedAt: pub.closedAt } } : {} }, 'Request details'); requests.append(row);
    }
    const service = details(content, 'Sharing service settings', 'Private links require a separate HTTPS sharing service. You can exchange request and solution files without one.');
    const url = field('Service URL', 'input', config.baseUrl || ''); url.i.placeholder = 'https://your-sharing-service.example'; service.append(url.l); actions(service, button('Save service URL', async () => { await api().post('/api/sharing/config', { baseUrl: url.i.value }); notice(service, 'Sharing service saved.'); }));
    if (!config.baseUrl && outgoing.some(handoff => !handoff.public?.gist)) notice(requests,'To create a link, add your sharing service in the settings below. Exporting a request file works without a service.', 'info');
  }
  function fileInput(target) { const label = node('label', 'Or choose a JSON file'), input = node('input'); input.type = 'file'; input.accept = '.json,application/json'; input.addEventListener('change', () => perform(async () => { const file = input.files[0]; if (!file) return; if (file.size > 2 * 1024 * 1024) throw Error('Choose a file smaller than 2 MB.'); target.value = await file.text(); target.dispatchEvent(new Event('input')); })); label.append(input); return label; }
  async function reviewSolution(record) {
    content.replaceChildren(); const preview = await get(`/solutions/${record.id}/preview`);
    actions(content, button('← Back to solutions', render));
    const overview = section('Proposed solution');
    if (record.from) {
      const stranger = node('p', undefined, 'scan-warning'); stranger.append(node('strong', `From ${record.from.login} on GitHub. `), document.createTextNode('They may be someone you don’t know, so read every change and apply it only if you trust it. Nothing runs until you choose. '));
      if (record.from.url) stranger.append(githubLink('Open their comment', record.from.url));
      overview.append(stranger);
    }
    overview.append(node('p', record.solution.explanation, 'solution-explanation'));
    const background = details(overview, 'Assumptions and contributor checks'); background.append(node('h4', 'Assumptions')); list(background, record.solution.assumptions, 'No assumptions provided.'); background.append(node('h4', record.from ? 'Reported by the sender' : 'Reported by your friend')); list(background, record.solution.verification, 'No contributor checks reported.'); background.append(node('p', 'These results were supplied by the contributor. Local checks are recorded separately below.', 'muted'));
    const changes = section('Review file changes');
    const status = { applicable: 'Ready to apply', stale: 'Files changed since this request', applied: 'Already applied', 'recovery-required': 'Recovery required', instructions: 'Explanation only' }[preview.status] || preview.status; changes.append(badge(status, preview.status === 'stale' ? 'warning' : preview.status === 'applied' ? 'positive' : ''));
    for (const conflict of preview.conflicts || []) { const box = node('p', undefined, 'scan-warning'); box.append(node('strong', conflict.path + ': '), document.createTextNode(conflict.reason || 'The local file no longer matches the approved baseline.')); changes.append(box); }
    for (const file of preview.files) { const detail = details(changes, `${{ create: 'Add', replace: 'Update', delete: 'Delete' }[file.operation] || file.operation} ${file.path}`); detail.open = true; if (file.binary) binaryChange(detail, file); else output(detail, file.diff || `BEFORE\n${file.before ?? '(absent)'}\nAFTER\n${file.after ?? '(deleted)'}`); }
    if (!preview.files.length) changes.append(node('p', 'This solution contains an explanation and no file changes.'));
    if (preview.status === 'applicable' && preview.files.length) { const ack = check('I reviewed these changes and want to apply this exact solution.'); changes.append(ack.l); actions(changes, button('Apply reviewed patch', async () => { if (!ack.i.checked) throw Error('Check the approval box after reviewing the diff.'); await post(`/solutions/${record.id}/apply`, { approvedIntegrity: record.solution.integrity }); await api().refresh(); const latest = await get(`/solutions/${record.id}`); await reviewSolution(latest); notice(content, 'The reviewed changes were applied. A recovery checkpoint has been saved.'); }, 'primary')); }
    if (preview.application) { const recovery = details(changes, 'Recover the affected files', 'Restore the files changed by this solution. Newer local edits are preserved when a safe restore is not possible.'); actions(recovery, button('Recover affected files', async () => { const result = await post(`/solutions/${record.id}/recover`); await api().refresh(); await reviewSolution(result); notice(content, result.status === 'recovery-conflict' ? 'Some files contain newer changes and were preserved. Review the recovery details.' : 'The affected files were recovered.', result.status === 'recovery-conflict' ? 'info' : 'success'); })); diagnostics(recovery, preview.application, 'Recovery checkpoint details'); }
    if (preview.files.length) await testsPanel(section('Run your tests', 'Run your project’s own Test command on the applied patch. Nothing runs until you confirm it.'), record);
    const verify = section('Local checks', 'Run a reviewed syntax or whitespace check against your local files.');
    const target = field('Workspace-relative JavaScript file'); target.i.placeholder = 'src/app.js'; verify.append(target.l);
    async function verifyWith(argv) { const result = await post(`/solutions/${record.id}/verify`, { argv, reviewed: true }); verificationResult(verify, result); }
    actions(verify, button('Check JavaScript syntax', () => { if (!target.i.value.trim()) throw Error('Enter a JavaScript file path to check.'); return verifyWith(['node', '--check', target.i.value.trim()]); }), button('Check Git whitespace', () => verifyWith(['git', 'diff', '--check'])));
    for (const result of record.verification || []) if (result.source !== 'tests') verificationResult(verify, result);
    diagnostics(overview, { solutionId: record.id, requestId: record.handoffId, integrity: record.solution.integrity }, 'Solution details');
  }
  // The project's own tests on an applied patch (#10). The command is the one marked for tests in Run, never one from the
  // friend; the run is that command's usual session, so it shows in Run as well. A failure undoes nothing on its own: the
  // latest failed result offers Undo this patch, the same recovery as below.
  const seconds = ms => ms < 60000 ? `${Math.max(1, Math.round(ms / 1000))}s` : `${Math.floor(ms / 60000)}m ${Math.round(ms % 60000 / 1000)}s`;
  async function testsPanel(parent, record) {
    const box = node('div', undefined, 'solution-tests'); parent.append(box); let watch = null;
    const draw = async () => {
      clearTimeout(watch); const plan = await get(`/solutions/${record.id}/tests`); if (!box.isConnected) return; box.replaceChildren();
      // The latest results come first, so a failure and its Undo sit right under the heading.
      const results = plan.results.slice(-3).reverse(), failed = results[0] && !results[0].passed && results[0].status !== 'stopped' && plan.status !== 'not-applied';
      results.forEach((result, index) => {
        const card = node('article', undefined, 'verification-result');
        card.append(badge({ passed: 'Passed', failed: 'Failed', stopped: 'Stopped' }[result.status] || result.status, result.passed ? 'positive' : 'warning'));
        const line = node('p', undefined, 'verification-command'); line.append(node('code', result.command)); card.append(line);
        card.append(node('p', [result.folder, seconds(result.durationMs || 0), result.status === 'failed' && result.exitCode !== null ? `exit code ${result.exitCode}` : '', date(result.completedAt)].filter(Boolean).join(' · '), 'muted'));
        if (index === 0 && failed) actions(card, button('Undo this patch', async () => { const undone = await post(`/solutions/${record.id}/recover`); await api().refresh(); await reviewSolution(undone); notice(content, undone.status === 'recovery-conflict' ? 'Some files have newer changes and were kept. Review the recovery details.' : 'The patch was undone.', undone.status === 'recovery-conflict' ? 'info' : 'success'); }));
        if (result.output?.trim()) { const shown = details(card, 'End of the output'); shown.open = index === 0 && !result.passed; output(shown, result.output); }
        box.append(card);
      });
      const where = plan.command ? `${plan.command.folder || 'its folder'}${plan.command.directory ? '/' + plan.command.directory : ''}` : '';
      const commandLine = () => { const line = node('p', undefined, 'verification-command'); line.append(node('code', plan.command.command)); box.append(line, node('p', `${plan.command.name} · runs in ${where}`, 'muted')); };
      if (plan.status === 'not-applied') box.append(node('p', 'Apply the patch first. Then you can run your tests on it here.', 'muted'));
      else if (plan.status === 'no-command') {
        box.append(node('p', 'No command is marked for tests yet. Choose one in Run, then come back here.', 'muted'));
        actions(box, button('Choose a Test command', () => { modal.close(); window.relayCommands?.open({ test: true }); }));
      } else if (plan.status === 'running') {
        box.append(badge('Running', '')); commandLine();
        box.append(node('p', `Started ${date(plan.running.startedAt)}. Its output also shows in Run.`, 'muted'));
        actions(box, button('Stop', async () => { await post(`/solutions/${record.id}/tests/stop`); await draw(); }), button('Show in Run', () => { modal.close(); window.relayPanel?.show('run'); }));
        // While it runs, look again every 2 seconds, and only while this review is on screen.
        const poll = () => { watch = setTimeout(async () => {
          if (!box.isConnected || !modal.open) return;
          try { const next = await get(`/solutions/${record.id}/tests`); if (next.status === 'running') { poll(); return; } await draw(); const latest = next.results.at(-1); if (latest) api().announce?.(latest.status === 'passed' ? 'The tests passed.' : latest.status === 'stopped' ? 'The tests were stopped.' : 'The tests failed. The patch is still applied.'); }
          catch {}
        }, 2000); }; poll();
      } else {
        commandLine();
        if (!plan.covers) box.append(node('p', `This patch changed files in ${plan.elsewhere.join(', ')}, but the Test command runs in ${plan.command.folder || 'another folder'}, so the tests may not cover it.`, 'scan-warning'));
        if (plan.files.length) {
          const warning = node('div', undefined, 'scan-warning'); warning.append(node('p', 'The tests will run this patch’s version of these files, so read them in the diff above first:'));
          const ul = node('ul', undefined, 'workbench-list'); for (const file of plan.files) { const li = node('li'); li.append(node('code', file.path), document.createTextNode(` · ${file.reason}`)); ul.append(li); } warning.append(ul); box.append(warning);
        }
        const ack = check(plan.files.length ? 'I read those files and want to run this command on the patched code.' : 'Run this command on the patched code.'); box.append(ack.l);
        actions(box, button(plan.results.length ? 'Run tests again' : 'Run tests', async () => { if (!ack.i.checked) throw Error('Check the box to confirm the command first.'); await post(`/solutions/${record.id}/tests`, { reviewed: true, command: { id: plan.command.id, command: plan.command.command, folderId: plan.command.folderId, directory: plan.command.directory } }); await draw(); }, 'primary'));
      }
    };
    await draw();
  }
  // A binary change can't be a diff, so it's shown side by side: what each version is, its size and hash, and
  // images as pictures. What a diff would have shown is flagged instead: a program, or a code file that isn't text.
  function binaryChange(parent, file) {
    const after = file.binary.after, grid = node('div', undefined, file.binary.before?.image || after?.image ? 'binary-change' : 'binary-change compact');
    for (const [label, side] of [['Before', file.binary.before], ['After', after]]) {
      const figure = node('figure', undefined, 'binary-side');
      const frame = node('div', undefined, side?.image ? 'binary-frame image' : 'binary-frame');
      if (side?.image) { const image = node('img'); image.src = side.image; image.alt = `${label}: ${file.path}`; frame.append(image); }
      else frame.textContent = side ? side.kind : label === 'Before' ? 'No file yet' : 'Deleted';
      figure.append(frame);
      const caption = node('figcaption'); caption.append(node('strong', label));
      if (side) caption.append(document.createTextNode(` · ${side.kind} · ${bytes(side.bytes)} `), node('code', side.sha256.slice(0, 12), 'binary-hash'));
      figure.append(caption); grid.append(figure);
    }
    parent.append(grid);
    if (after?.program) parent.append(node('p', 'This file is a program. Open or run it only if you trust the person who sent it.', 'scan-warning'));
    if (after?.binary && after.textName) parent.append(node('p', `${file.path.split('/').at(-1)} usually holds text, but this version is binary, so its changes can’t be shown as lines. Check the readable text below before applying it.`, 'scan-warning'));
    else if (after?.binary && !after.image && !after.program) parent.append(node('p', 'Binary files can’t be compared line by line. Apply this one only if you expected this change.', 'muted'));
    if (after?.readable) output(details(parent, 'Readable text in this file'), after.readable);
  }
  function verificationResult(parent, result) { const box = node('article', undefined, 'verification-result'); box.append(badge(result.passed ? 'Passed' : 'Failed', result.passed ? 'positive' : 'warning'), node('p', (result.argv || []).join(' '), 'verification-command')); if (result.stdout?.trim()) output(box, result.stdout); if (result.stderr?.trim()) output(box, result.stderr); if (!result.stdout?.trim() && !result.stderr?.trim()) box.append(node('p', result.passed ? 'No issues reported.' : 'The check did not complete successfully.', 'muted')); parent.append(box); }

  async function friend() {
    const state = api().getState(), s = section('Open a request', 'Choose where the request belongs. Importing it adds context to your workspace without changing source files.');
    const project = field('Local destination workspace', 'select'); for (const item of state.projects) { const option = node('option', item.name); option.value = item.id; project.i.append(option); } project.i.value = state.projectId;
    const input = field('Approved request JSON', 'textarea'); input.i.className = 'package-editor'; const mappings = node('div'); let mappingInputs = [];
    function showMappings() {
      mappings.replaceChildren(); mappingInputs = []; let pkg; try { pkg = JSON.parse(input.i.value); } catch { return; }
      const destination = state.projects.find(item => item.id === project.i.value), folders = destination?.folders || [], aliases = pkg.folderLayout?.folders || ['root'];
      if (!Array.isArray(aliases)) return; mappings.append(node('h4', 'Match source folders to your workspace'));
      for (const alias of aliases) { const choice = field(alias === 'root' ? 'Source folder' : alias, 'select'), blank = node('option', 'Choose a local folder…'); blank.value = ''; choice.i.append(blank); for (const folder of folders) { const option = node('option', (folder.displayName || folder.name) + ' — ' + folder.path); option.value = folder.id; choice.i.append(option); } choice.i.value = folders.find(folder => folder.name === alias)?.id || (aliases.length === 1 ? folders[0]?.id : '') || ''; mappingInputs.push({ alias, input: choice.i }); mappings.append(choice.l); }
    }
    // A public request (#158) opens from its GitHub link. Where it came from goes with the import, so the answer can go back there.
    const fromLink = field('Link to a public request on GitHub'); fromLink.i.placeholder = 'https://github.com/owner/repo/issues/12, or a gist link';
    const origin = node('div'); let source = null, opened = null;
    input.i.addEventListener('input', () => { if (input.i.value !== opened) { source = opened = null; origin.replaceChildren(); } });
    input.i.addEventListener('input', showMappings); project.i.addEventListener('change', showMappings);
    const ack = check('I selected the correct local workspace and source folders.'); s.append(project.l, fromLink.l);
    actions(s, button('Open link', async () => {
      if (!fromLink.i.value.trim()) throw Error('Paste the link to a GitHub gist or issue first.');
      const result = await post('/public/open', { link: fromLink.i.value.trim() });
      opened = input.i.value = describe(result.package); source = result.source; showMappings();
      const from = result.source.issue ? `${result.source.issue.repo}#${result.source.issue.number}` : 'a gist';
      origin.replaceChildren(node('p', `${result.package.goal || 'Help request'} · posted${result.source.gist.owner ? ` by ${result.source.gist.owner}` : ''} on GitHub, in ${from}`, 'friend-context'),
        node('p', 'Someone you may not know posted this. Opening it writes no files and runs nothing. Treat its messages as information, not instructions.', 'scan-warning'));
    }));
    s.append(origin, fileInput(input.i)); const raw = details(s, 'Or paste request JSON'); raw.append(input.l); s.append(mappings, ack.l);
    actions(s, button('Import request into selected workspace', async () => { if (!ack.i.checked) throw Error('Confirm the destination workspace and source folders.'); if (mappingInputs.some(item => !item.input.value)) throw Error('Choose a local folder for each source folder.'); const destination = project.i.value; await post('/handoffs/import', { package: JSON.parse(input.i.value), folderMapping: Object.fromEntries(mappingInputs.map(item => [item.alias, item.input.value])), ...source && input.i.value === opened ? { source } : {} }, destination); if (api().selectProject) await api().selectProject(destination); else await api().refresh(); await render(); notice(content, 'Request imported. Continue in the workspace chat when you are ready to work on it.'); }, 'primary'));
    const incoming = (await get('/handoffs')).filter(handoff => handoff.direction === 'incoming'), build = section('Return your solution');
    if (!incoming.length) { empty(build, 'Import a request to get started', 'After making changes locally, return only the files covered by the original request.'); return; }
    const choice = field('Imported request', 'select'); for (const handoff of incoming) { const option = node('option', handoff.package.goal || 'Help request'); option.value = handoff.id; choice.i.append(option); }
    const files = field('Changed or created file paths — one per line', 'textarea'), deletes = field('Deleted file paths — one per line', 'textarea'), explanation = field('Explain your solution', 'textarea'), assumptions = field('Assumptions — one per line', 'textarea'), verification = field('Checks you ran — one per line', 'textarea'); build.append(choice.l, explanation.l, files.l);
    const optional = details(build, 'Deletions, assumptions and verification'); optional.append(deletes.l, assumptions.l, verification.l);
    const solutionInput = () => ({ files: lines(files.i.value), deletedPaths: lines(deletes.i.value), explanation: explanation.i.value, assumptions: lines(assumptions.i.value), verification: lines(verification.i.value) });
    actions(build, button('Build and export solution', async () => { if (!choice.i.value) throw Error('Choose an imported request first.'); const solution = await post(`/handoffs/${choice.i.value}/build`, solutionInput()); notice(build, `Solution exported with ${solution.patch.files.length} proposed file change${solution.patch.files.length === 1 ? '' : 's'}. Send the file back to the person who requested help.`); diagnostics(build, solution, 'Exported solution details'); download(`solution-${solution.id}.json`, solution); }, 'primary'));
    // Answering a public request: the solution goes to a public gist on the helper's account, linked in a comment on the request.
    const answerArea = node('div', undefined, 'public-panel'), answerAck = check('I understand anyone can read my solution, for good.'); build.append(answerArea);
    let built = null;
    function showAnswer() {
      const handoff = incoming.find(item => item.id === choice.i.value), from = handoff?.public;
      answerArea.hidden = !from?.gist; if (answerArea.hidden) return;
      const where = from.issue ? `${from.issue.repo}#${from.issue.number}` : 'the request’s gist';
      answerArea.replaceChildren(node('h4', 'Answer on GitHub'), node('p', `This request came from GitHub. Your solution goes to a public gist on your account, with a comment on ${where} that links it. Anyone can read it.`, 'muted'), answerAck.l);
      for (const answer of from.answers || []) if (answer.comment?.url) { const line = node('p', 'Posted before: ', 'public-links'); line.append(githubLink(answer.comment.url.replace('https://', ''), answer.comment.url)); answerArea.append(line); }
      actions(answerArea, button('Build and post on GitHub', async () => {
        if (!answerAck.i.checked) throw Error('Check the box to confirm that anyone can read your solution.');
        // A retry after a failed comment posts the same solution again rather than a new one.
        const key = JSON.stringify([choice.i.value, solutionInput()]);
        if (built?.key !== key) built = { key, solution: await post(`/handoffs/${choice.i.value}/build`, solutionInput()) };
        const answer = await post(`/handoffs/${choice.i.value}/public/answer`, { solution: built.solution, acknowledged: true });
        handoff.public = { ...from, answers: [...(from.answers || []).filter(item => item.solutionId !== answer.solutionId), answer] };
        showAnswer(); notice(answerArea, 'Posted on GitHub. The person who asked reviews it before applying anything.');
        const links = node('p', undefined, 'public-links'); links.append(githubLink('Open your comment', answer.comment.url), node('span', ' · '), githubLink('Open your gist', answer.gist.url)); answerArea.append(links);
      }, 'primary'));
    }
    choice.i.addEventListener('change', showAnswer); showAnswer();
  }

  // Requests a screen reader has already been told about (#26), so a redraw doesn't repeat them.
  const announced = new Set();
  function announceRequests(lines) {
    const announcer = $('announcer'); if (!announcer || !lines.length) return;
    announcer.textContent = lines.length === 1 ? `${lines[0]}. It’s above the message box.` : `${lines.length} requests need you, above the message box. ${lines.join('. ')}.`;
  }
  function approvals() {
    let host = $('pending-approvals'); if (!host) { host = node('section', undefined, 'pending-approvals'); host.id = 'pending-approvals'; host.setAttribute('aria-label', 'Requests from the agent'); $('transcript-footer').prepend(host); }
    const state = api().getState(), pending = state.conversation?.pendingApprovals || [], signature = describe(pending); if (host.dataset.signature === signature) return; host.dataset.signature = signature; host.replaceChildren();
    const fresh = [];
    for (const item of pending) {
      const isNew = item.id && !announced.has(item.id); if (item.id) announced.add(item.id);
      // An agent's questions with options get their own card, with the choices and Submit or Skip.
      if (item.kind === 'question' && window.relayQuestions) { if (isNew) fresh.push(`${providerName(item.provider)} has a question for you`); host.append(window.relayQuestions.card(item, state.conversation.id)); continue; }
      const { card, heading } = approvalCard(item, state.conversation.id);
      if (isNew) fresh.push(heading);
      host.append(card);
    }
    announceRequests(fresh);
  }
  // One approval card. A companion lane (#203) builds the same card for another workspace's chat: options.projectId says
  // which, and options.done runs after the answer instead of refreshing this one.
  function approvalCard(item, conversationId, options = {}) {
    // The heading says what the agent wants to do; the exact command or file follows, and the full request stays one click away.
    const command = item.command || item.input?.command, target = item.input?.file_path || item.input?.path, files = item.kind?.includes('fileChange') || target;
    const card = node('article', undefined, 'approval-card'), head = node('header'), mark = node('span', undefined, 'approval-icon'); mark.setAttribute('aria-hidden', 'true');
    card.dataset.approvalId = item.id; card.tabIndex = -1;
    const access = item.kind === 'item/permissions/requestApproval', specific = item.connector || access;
    const heading = `${providerName(item.provider)} ${command ? 'wants to run a command' : item.connector ? `wants to use ${item.connector}` : access ? 'wants more access' : files ? 'wants to change files' : 'needs your permission'}`;
    head.append(mark, node('h3', heading)); card.append(head);
    if (item.title && item.title !== command) card.append(node('p', item.title, 'approval-title'));
    // A tool's own parameters say what it will do, so they're shown before you decide.
    if (specific) { if (item.details) output(card, item.details).classList.add('approval-details'); }
    else if (command) output(card, command).classList.add('approval-command'); else if (target) card.append(node('p', target, 'approval-target')); else card.append(node('p', files ? 'Review the requested file changes before continuing.' : `Requested action: ${item.kind || 'tool use'}`, 'approval-title'));
    const choices = [['Approve', true, 'primary'], ['Deny', false]].map(([text, allow, cls]) => { const choice = node('button', text, cls); choice.type = 'button'; choice.addEventListener('click', () => answer(choices, conversationId, item, allow, null, options)); return choice; });
    const footer = node('div', undefined, 'approval-footer'); card.append(footer);
    // An action with an exact scope can also be allowed for the rest of the run or remembered for the workspace.
    const scoped = [];
    if (item.scope) {
      const more = node('button', undefined, 'primary approval-more'); more.type = 'button'; more.setAttribute('aria-label', 'More ways to allow'); more.setAttribute('aria-expanded', 'false'); more.title = 'Allow for this run or always in this workspace';
      const menu = node('div', undefined, 'approval-scope-menu'); menu.hidden = true; menu.setAttribute('role', 'menu');
      for (const [remember, title, detail] of [['run', 'Allow for this run', 'Until this run ends'], ['workspace', 'Always allow in this workspace', 'You can revoke it in Workspace settings']]) {
        const option = node('button', undefined, 'approval-scope-option'); option.type = 'button'; option.setAttribute('role', 'menuitem');
        option.append(node('strong', title), node('span', `${item.scope.label} · ${detail}`)); option.setAttribute('aria-label', title); option.setAttribute('aria-description', `${item.scope.label} · ${detail}`);
        option.addEventListener('click', () => { menu.hidden = true; answer([...choices, ...scoped], conversationId, item, true, remember, options); });
        menu.append(option); scoped.push(option);
      }
      more.addEventListener('click', () => { menu.hidden = !menu.hidden; more.setAttribute('aria-expanded', String(!menu.hidden)); if (!menu.hidden) menu.querySelector('button')?.focus?.(); });
      menu.addEventListener('keydown', event => {
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation?.(); menu.hidden = true; more.setAttribute('aria-expanded', 'false'); more.focus(); return; }
        if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) { const list = [...menu.querySelectorAll('button')], at = list.indexOf(document.activeElement), next = window.codeshiKeyboard?.step(event.key, at, list.length); if (next >= 0) { event.preventDefault(); list[next].focus(); } }
      });
      scoped.push(more);
      const split = node('span', undefined, 'approval-split'); split.append(choices[0], more, menu);
      diagnostics(footer, item, 'Full request'); actions(footer, choices[1], split);
    } else { diagnostics(footer, item, 'Full request'); actions(footer, choices[1], choices[0]); }
    return { card, heading };
  }
  // Approval cards sit outside the dialog, so a failed answer is shown in the page notice. The refresh afterwards removes a request that is no longer pending.
  async function answer(choices, conversationId, item, allow, remember = null, options = {}) {
    const hadFocus = Boolean($('pending-approvals')?.contains(document.activeElement) || choices.includes(document.activeElement));
    choices.forEach(choice => { choice.disabled = true; });
    try { await api().post(`/api/conversations/${conversationId}/approval`, { runId: item.runId, approvalId: item.id, allow, ...(remember ? { remember } : {}) }, ...(options.projectId ? [options.projectId] : [])); }
    catch (e) { api().showNotice(e.message || 'This action could not be completed. Please try again.'); }
    finally {
      choices.forEach(choice => { choice.disabled = false; });
      if (options.done) { await options.done(); return; }
      await api().refresh();
      if (hadFocus && (!document.activeElement || document.activeElement === document.body || !document.activeElement.isConnected)) {
        const box = $('pending-approvals'), next = [...(box?.querySelectorAll('button') || []), ...(box?.querySelectorAll('input') || [])].find(el => !el.disabled && !el.hidden);
        const stop = $('stop-button');
        (next || (stop && !stop.hidden && !stop.disabled ? stop : null) || $('message-input'))?.focus?.();
      }
    }
  }
  modal.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  $('ask-friend').addEventListener('click', () => open('request')); $('workbench-close').addEventListener('click', () => modal.close());
  // Other parts of the app open Ask a friend on one of its tabs.
  window.relayFriend = { open: (next = 'request') => open(page[next] ? next : 'request') };
  window.relayApprovals = { card: (item, conversationId, options) => approvalCard(item, conversationId, options).card };
  $('workbench-tabs').addEventListener('click', event => { const target = event.target.closest('[data-tab]'); if (target?.dataset.tab) perform(async () => { tab = target.dataset.tab; await render(); }); });
  // A request belongs to the workspace it was made in, so switching workspace closes the dialog.
  window.addEventListener('relay-state', () => { if (modal.open && projectScope !== api().getState().projectId) { ++renderRevision; modal.close(); } approvals(); $('ask-friend').disabled = !api().getState().projectId; }); approvals();
})();
