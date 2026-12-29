(() => {
  'use strict';
  // Newer versions of Claude Code and Codex, for Settings and the model menu. An old agent lists only old models.
  // The server asks the registry at most once a day, so asking the server again here costs little.
  const names = { codex: 'Codex', claude: 'Claude Code' };
  let state = { enabled: true, agents: {} }, timer = null;
  const changed = () => window.dispatchEvent(new CustomEvent('relay-agent-updates'));

  function take(next) {
    const finished = Object.keys(next.agents || {}).filter(provider => state.agents[provider]?.job?.status === 'running' && next.agents[provider].job?.status === 'done');
    state = { enabled: next.enabled !== false, agents: next.agents || {} };
    clearTimeout(timer);
    // Often while an update runs, so its end shows at once; otherwise every few hours.
    const running = Object.values(state.agents).some(agent => agent.job?.status === 'running');
    timer = setTimeout(load, running ? 3000 : 6 * 60 * 60 * 1000);
    timer.unref?.();
    changed();
    // The updated agent reports its new models and version.
    if (finished.length) { window.dispatchEvent(new CustomEvent('relay-agent-updated', { detail: finished })); window.relayUI.refreshAccounts?.({ force: true })?.catch(() => {}); }
  }
  async function load() {
    try { take(await window.relayUI.api('/api/agent-updates')); }
    catch { clearTimeout(timer); timer = setTimeout(load, 60 * 60 * 1000); timer.unref?.(); }
  }

  window.relayAgentUpdates = {
    name: provider => names[provider],
    get: provider => state.agents[provider] || null,
    enabled: () => state.enabled,
    snapshot: () => JSON.stringify(state),
    load,
    async update(provider) { take(await window.relayUI.post(`/api/agent-updates/${provider}`, {})); },
    async setEnabled(enabled) { take(await window.relayUI.post('/api/agent-updates', { enabled })); },
  };
  if (window.relayUI) load();
})();
