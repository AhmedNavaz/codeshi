(() => {
  'use strict';
  // Several accounts for one agent (#186). The app's own account state (state.accounts) stays the account already signed in
  // on this computer; this keeps the rest: every agent's accounts as the server lists them, each added account's sign-in and
  // usage, and the account you chose for the next message in a conversation. Choosing one here only says which account a
  // message uses; the server checks it again before anything runs, and nothing here grants a run more access or billing.
  const api = () => window.relayUI;
  const PROVIDERS = ['codex', 'claude', 'gemini'], NAMES = { codex: 'Codex', claude: 'Claude', gemini: 'Gemini' };
  let list = null, refreshing = null;
  const statuses = {}, usage = {}, checking = {}, checks = {};
  // The account chosen for the next message, by conversation and agent. It lasts until the page reloads; once a message
  // runs on it, the conversation itself keeps it.
  const choices = {};
  const key = (provider, id) => `${provider}:${id}`;
  const changed = () => window.dispatchEvent(new CustomEvent('relay-state'));

  function set(view) { if (view && typeof view === 'object' && PROVIDERS.some(provider => Array.isArray(view[provider]?.accounts))) list = view; }
  const entries = provider => list?.[provider]?.accounts || [{ id: 'existing', provider, label: null, managed: false, enabled: true, default: true, name: NAMES[provider] }];
  const get = (provider, id) => entries(provider).find(entry => entry.id === id) || null;
  const multiple = provider => entries(provider).length > 1;
  const name = (provider, id) => get(provider, id)?.name || NAMES[provider] || provider;
  const defaultId = provider => list?.[provider]?.default || 'existing';
  const conversation = () => api()?.getState?.().conversation || null;
  // The account the next message to an agent uses, as the server works it out: the one chosen for this conversation, else
  // the one the conversation is on, else the one new tasks use. One that is off or gone is passed over.
  function effective(provider, chat = conversation()) {
    const on = id => id && get(provider, id)?.enabled;
    const chosen = chat?.id ? choices[chat.id]?.[provider] : null;
    if (on(chosen)) return chosen;
    if (on(chat?.accounts?.[provider])) return chat.accounts[provider];
    return defaultId(provider);
  }
  // The one you chose for this conversation, sent with the message; null leaves it to the server.
  function choice(provider, chat = conversation()) { const chosen = chat?.id ? choices[chat.id]?.[provider] : null; return chosen && get(provider, chosen)?.enabled ? chosen : null; }
  function choose(provider, id, chat = conversation()) {
    if (!chat?.id || !get(provider, id)) return;
    choices[chat.id] = { ...choices[chat.id], [provider]: id };
    changed();
  }
  // An account's sign-in check: the app's own for the existing account, this module's for an added one.
  function status(provider, id = effective(provider)) { return id === 'existing' ? api()?.getState?.().accounts?.[provider] || null : statuses[key(provider, id)] || null; }
  const usageFor = (provider, id) => id === 'existing' ? api()?.getState?.().usage?.[provider] || null : usage[key(provider, id)] || null;
  const isChecking = (provider, id) => Boolean(checking[key(provider, id)]);
  const lastCheck = (provider, id) => checks[key(provider, id)] || {};

  // Reads the accounts, then each added account's sign-in and, once signed in, its usage. The existing accounts are
  // checked by the app as before.
  async function refresh({ force = false } = {}) {
    if (refreshing && !force) return refreshing;
    const run = refreshing = (async () => {
      try { set((await api().api('/api/accounts', {}, null)).providers); } catch { return; }
      await Promise.all(PROVIDERS.flatMap(provider => entries(provider).filter(entry => entry.managed).map(entry => check(provider, entry.id, { force }))));
    })();
    try { await run; } finally { if (refreshing === run) refreshing = null; changed(); }
  }
  async function check(provider, id, { force = false } = {}) {
    const at = key(provider, id);
    if (!force && statuses[at] && Date.now() - (checks[at]?.checkedAt || 0) < 60000) return;
    checking[at] = true; changed();
    try {
      const found = await api().api(`/api/providers/${provider}/account?account=${encodeURIComponent(id)}${force ? '&refresh=1' : ''}`, {}, null);
      statuses[at] = found; checks[at] = { checkedAt: Date.now() };
      if (found?.authenticated === true) { try { usage[at] = await api().api(`/api/providers/${provider}/usage?account=${encodeURIComponent(id)}${force ? '&refresh=1' : ''}`, {}, null); } catch { delete usage[at]; } }
      else delete usage[at];
    } catch (error) { checks[at] = { checkedAt: checks[at]?.checkedAt || null, failedAt: Date.now(), failure: error.message }; }
    finally { delete checking[at]; changed(); }
  }
  // Changes from Settings: each answer carries the accounts as they are now.
  async function post(path, body = {}) { const result = await api().post(path, body, null); if (result?.providers) set(result.providers); changed(); return result; }
  const add = (provider, label) => post(`/api/accounts/${provider}`, { label: label || null });
  const update = (provider, id, changes) => post(`/api/accounts/${provider}/${id}`, changes);
  async function remove(provider, id) { const result = await post(`/api/accounts/${provider}/${id}/remove`); delete statuses[key(provider, id)]; delete usage[key(provider, id)]; for (const chat of Object.values(choices)) if (chat[provider] === id) delete chat[provider]; changed(); return result; }
  const signIn = (provider, id) => post(`/api/providers/${provider}/connect?account=${encodeURIComponent(id)}`);
  async function signOut(provider, id) { const result = await post(`/api/providers/${provider}/disconnect?account=${encodeURIComponent(id)}`); await check(provider, id, { force: true }); return result; }
  const cancelSignIn = (provider, id) => post(`/api/providers/${provider}/cancel?account=${encodeURIComponent(id)}`);

  // The status the app polls carries the accounts too, so a change made elsewhere shows without a refresh.
  window.addEventListener('relay-state', () => { const next = api()?.getState?.().status?.accounts; if (next && JSON.stringify(next) !== JSON.stringify(list)) { set(next); for (const provider of PROVIDERS) for (const entry of entries(provider)) if (entry.managed && !statuses[key(provider, entry.id)] && !checking[key(provider, entry.id)]) check(provider, entry.id).catch(() => {}); } });

  window.relayAccounts = { set, entries, get, multiple, name, defaultId, effective, choice, choose, status, usage: usageFor, checking: isChecking, lastCheck, refresh, check, add, update, remove, signIn, signOut, cancelSignIn };
})();
