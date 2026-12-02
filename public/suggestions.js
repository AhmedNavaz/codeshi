(() => {
  'use strict';
  // Suggestions (#106): at a pause after a run, one line above the message box pointing to a feature that fits what just
  // happened. The server works it out from this conversation with local rules. The line shares its place with the usage
  // notice and never shows over a run, an approval, a question or a task draft. Trying one opens the step that shows what
  // will change; nothing is changed from the line itself.
  const $ = id => document.getElementById(id), api = window.relayUI, line = $('tip-line');
  if (!api || !line) return;
  let on = true, tip = null, scope = null, request = 0, usageShown = false, marked = null;

  const paused = () => {
    const state = api.getState(), c = state.conversation;
    return Boolean(c) && !state.taskDraft && !api.isRunning() && !c.resume && !c.handoffOffer && !c.pendingApprovals?.length && c.lastRun?.status === 'complete';
  };
  const scopeOf = () => { const state = api.getState(), c = state.conversation; return c ? `${state.projectId}:${c.id}:${c.lastRun?.id || ''}:${c.status}` : null; };

  async function load(force = false) {
    const next = scopeOf();
    if (!next || (!force && next === scope)) { render(); return; }
    scope = next;
    const mine = ++request;
    try { const result = await api.api('/api/suggestion'); if (mine !== request) return; on = result.on !== false; tip = result.tip || null; }
    catch { if (mine === request) tip = null; }
    render(); api.renderControls?.();
  }
  async function post(input) {
    const mine = ++request;
    const result = await api.post('/api/suggestion', input);
    if (mine === request) { on = result.on !== false; tip = result.tip || null; }
  }

  function render() {
    const visible = on && Boolean(tip) && paused() && !usageShown;
    line.hidden = !visible;
    if (!visible) return;
    // Counted once it is actually on screen, for the daily limit.
    const id = `${tip.key}:${tip.runId}`;
    if (marked !== id) { marked = id; api.post('/api/suggestion', { action: 'shown', key: tip.key, runId: tip.runId }).catch(() => {}); }
    const action = $('tip-action'), cancel = $('tip-cancel');
    $('tip-text').textContent = tip.text;
    action.textContent = tip.action; delete action.dataset.confirm; cancel.hidden = true;
    action.disabled = !api.getState().ready || Boolean(api.getState().pending);
  }

  // Each way of trying one opens the dialog showing what will change.
  const afterDialog = dialog => dialog?.addEventListener('close', () => load(true), { once: true });
  $('tip-action').addEventListener('click', () => {
    if (!tip) return;
    if (tip.kind === 'memory' && window.relayMemory) { window.relayMemory.open(null, { text: tip.memory.text, kind: tip.memory.kind, messageId: tip.memory.messageId }); afterDialog($('memory-dialog')); return; }
    if (tip.kind === 'skill' && window.relaySkills) { window.relaySkills.fromSteps(tip.skill); afterDialog($('skill-dialog')); return; }
  });
  $('tip-dismiss').addEventListener('click', async () => {
    if (!tip) return;
    const key = tip.key;
    tip = null; render();
    try { await post({ action: 'dismiss', key }); render(); api.announce?.('Codeshi won’t suggest that again.'); }
    catch (error) { api.showNotice(error.message); }
  });

  window.addEventListener('relay-state', () => load());
  window.relaySuggestions = {
    enabled: () => on,
    // The usage notice goes first: while it shows, the suggestion waits.
    usage(shown) { if (usageShown === shown) return; usageShown = shown; render(); },
    async setEnabled(value) { const result = await api.post('/api/preferences', { suggestions: value }); on = result.suggestions !== false; await load(true); api.renderControls?.(); return on; },
  };
})();
