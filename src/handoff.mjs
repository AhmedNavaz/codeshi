import { createHash, randomUUID } from 'node:crypto';
import { assessQuota } from './task-budget.mjs';
import { continuationRequest } from './context.mjs';
import { isAntigravityACP, antigravityProbeTimeout } from './antigravity.mjs';
import { accountStatus, listModels, providerUsage } from './providers.mjs';
import { usualWindowSpend } from './usage-watch.mjs';
import '../public/routing.js';
import { limitState, modelPhrase, windowApplies } from './resume.mjs';
import { AccountRegistry, EXISTING } from './account-registry.mjs';
// A broker without accounts of its own (one made for a test, say) has only the ones already signed in on this computer.
const NO_ACCOUNTS = new AccountRegistry();

// Budget-aware handoff (#17). While a cloud run works, its agent's plan usage is checked. Past the threshold, the
// person is offered a switch to another connected agent with room, showing the destination, its model, billing and
// the task it would continue. Switching is never silent: it is an offer unless automatic handoff was allowed in
// advance, and automatic handoff only goes to subscription-billed agents. A destination billed any other way needs
// its own explicit confirmation of charges, separate from accepting the switch.
//
// An offer is bound to the run, the workspace's folders, the saved project context and the destination's settings,
// and is checked again just before switching. A changed task, folder set, destination model, access or billing makes
// it stale: the switch is refused, nothing is started on the destination, and a fresh offer replaces it.
//
// Usage can also jump between checks, or an offer can be missed, so a run may reach its limit anyway (#91). With
// automatic handoff allowed, it then continues on a subscription-billed agent with room, working from what the journal
// saved before the failure. If no agent has room, the task waits for the first reset under the wait's own rules. With
// it off, the person keeps today's choices.
// Checked early, so an agent that is already nearly out is offered before it does much, and often enough that a jump in
// usage rarely reaches the limit between checks.
export const HANDOFF_FIRST_CHECK_MS = 10000;
export const HANDOFF_CHECK_MS = 60000;
// Where a Flow run hands off, by routing mode: the share of a limit used before the task moves to another agent (#107, #128).
export const FLOW_HANDOFF = globalThis.relayRouting.handoffThresholds;
const names = { codex: 'Codex', claude: 'Claude', gemini: 'Gemini' };
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
// The task as the offer names it: its first line, cut at a word so it stays short and reads as cut.
const TASK_LENGTH = 100;
export const taskLine = text => {
  const line = String(text || '').trim().split('\n')[0];
  return line.length <= TASK_LENGTH ? line : `${line.slice(0, TASK_LENGTH).replace(/\s+\S*$/, '').replace(/[\s,;:.!?-]+$/, '')}…`;
};
export const highest = (usage, model) => {
  const windows = (usage?.available && Array.isArray(usage.windows) ? usage.windows : []).filter(row => !row.disabled && Number.isFinite(row.usedPercent) && windowApplies(row, model));
  return windows.reduce((top, row) => !top || row.usedPercent > top.usedPercent ? row : top, null);
};
const modelOf = row => row?.id || row?.model || row?.value || null;
// Whether two names are one model: a catalog id and what the agent reported running (opus and claude-opus-5), or an
// id with its thinking level on the end (gemini-4-argon-high).
export const sameModel = (a, b) => {
  const x = String(a || '').toLowerCase(), y = String(b || '').toLowerCase();
  return Boolean(x && y) && (x === y || x.includes(y) || y.includes(x));
};
// Prefer subscription allowance, then the most room.
const rank = value => (value.billingSource === 'subscription' ? 0 : 2000) + (value.quota === 'ok' ? 1000 - value.spendability : 1000);
// A limit's reset time in words: the weekday and time within the week ahead, and the date as well when it's further off,
// so a monthly reset doesn't read as this week's weekday.
export function resetWords(at, now = Date.now()) {
  const time = at ? new Date(at) : null;
  if (!time || !Number.isFinite(time.getTime())) return null;
  const far = time.getTime() - now >= 6 * 24 * 3600000;
  return time.toLocaleString(undefined, { weekday: 'short', ...(far ? { month: 'short', day: 'numeric' } : {}), hour: 'numeric', minute: '2-digit', hour12: true });
}
const levelsOf = row => row?.supportedEffortLevels || row?.supportedReasoningEfforts?.map(level => level.reasoningEffort) || [];
// How a move names where it goes from and to: the agents, both accounts when it stays on one agent's model (#186), or both
// models when it stays on one account (#198).
const accountOf = side => side?.account?.id || EXISTING;
export const moveNames = (from, to) => from?.provider && from.provider === to?.provider
  ? accountOf(from) !== accountOf(to)
    ? { from: from.account?.name || names[from.provider], to: to.account?.name || names[to.provider] }
    : { from: modelPhrase(from.provider, from.modelName || from.model), to: modelPhrase(to.provider, to.modelName || to.model) }
  : { from: from?.account?.name || names[from?.provider] || from?.provider || 'The agent', to: to?.account?.name || names[to?.provider] || to?.provider || 'another agent' };
// An account as an offer and a move carry it: its ID and sign-in, and the name the conversation uses.
const accountSide = (registry, provider, account) => account ? { id: account.accountId, revision: account.revision, name: registry.displayName(provider, account.accountId) } : null;

export class HandoffMonitor {
  constructor(broker, { usage = providerUsage, account = accountStatus, models = listModels, localCatalog = null, preferences = () => ({ threshold: 90, automatic: false }), firstCheckMs = HANDOFF_FIRST_CHECK_MS, checkMs = HANDOFF_CHECK_MS } = {}) {
    Object.assign(this, { broker, usage, account, models, localCatalog, preferences, firstCheckMs, checkMs });
    this.timers = new Map(); this.closed = false;
    // Models an account's plan doesn't cover until a reset (Claude's credits_required, such as Fable on Pro), by account
    // and model. Routing, handoffs and resumes leave them out until then; a model you pick yourself still runs.
    this.creditBlocks = new Map();
  }
  // How long a model stays left out when Claude gives no reset: long enough not to try it on every turn.
  static CREDIT_BLOCK_MS = 6 * 3600000;
  needsCredits(provider, account, model, resetsAt = null, now = Date.now()) {
    if (!model) return;
    const until = Number.isFinite(resetsAt) && resetsAt > now ? resetsAt : now + HandoffMonitor.CREDIT_BLOCK_MS;
    this.creditBlocks.set(`${provider}|${(typeof account === 'string' ? account : account?.accountId) || EXISTING}|${String(model).toLowerCase()}`, until);
  }
  creditBlocked(provider, account, model, now = Date.now()) {
    const prefix = `${provider}|${(typeof account === 'string' ? account : account?.accountId) || EXISTING}|`;
    for (const [key, until] of this.creditBlocks) {
      if (until <= now) { this.creditBlocks.delete(key); continue; }
      if (key.startsWith(prefix) && sameModel(key.slice(prefix.length), model)) return true;
    }
    return false;
  }
  get accounts() { return this.broker.accounts || NO_ACCOUNTS; }
  // An account's current descriptor from a descriptor or an ID; the one new tasks use when none is given.
  descriptorFor(provider, account = null) {
    const id = typeof account === 'string' ? account : account?.accountId || null;
    return this.accounts.descriptor(provider, id && this.accounts.get(provider, id) ? id : this.accounts.defaultId(provider));
  }

  // Other parallel tasks actively running on the same agent across workspace lanes (#12). accountId: only those on that
  // account, since another account's allowance is its own (#186).
  activeTasksOn(provider, excludeRunId = null, accountId = null) {
    const root = this.broker.main || this.broker;
    let count = 0;
    for (const broker of [root, ...(root.tasks?.openLanes() || [])]) {
      const running = broker.running;
      if (running && running.id !== excludeRunId && running.provider === provider && !running.local && !running.stopped && (!accountId || (running.account?.accountId || EXISTING) === accountId)) count++;
    }
    return count;
  }
  // An agent's accounts that are on, the one new tasks use first, then the order they were added: the stable order a tie
  // between two accounts with the same room is broken by (#186).
  accountOrder(provider) {
    const registry = this.accounts, first = registry.defaultId(provider);
    return [registry.get(provider, first), ...registry.enabled(provider).filter(entry => entry.id !== first)].filter(entry => entry?.enabled);
  }
  // Whether an account check lets a task go there: installed, signed in, and kept apart from the agent's other accounts.
  signedIn(status, { positive = false } = {}) { return Boolean(status?.installed) && (positive ? status.authenticated === true : status.authenticated !== false) && status.isolation !== 'failed' && status.isolation !== 'unsupported'; }

  // The original user request for a task and the capabilities (images, context size, skills) any continuation must fit (#12).
  taskNeedsFor(c, run) {
    const routing = globalThis.relayRouting;
    const request = c.messages.find(message => message.role === 'user' && message.text !== continuationRequest &&
      (message.runId === run.taskId || c.taskOfRun?.[message.runId] === run.taskId)) || c.messages.find(message => message.role === 'user' && message.runId === run.id);
    const neededSkills = this.broker.skills?.neededForTask?.(c, { text: request?.text || '', relation: 'continuation' }) || [];
    const contextTokens = c.lastRun?.contextUsage?.used || c.lastRun?.contextUsage?.lastRequestInput || 0;
    const needs = routing.taskNeeds(request?.attachments, {
      ...(contextTokens >= 4000 ? { contextTokens } : {}),
      ...(neededSkills.length ? { skills: neededSkills } : {}),
    });
    return { request, needs };
  }

  async verifiedLocalFallback({ needs = null } = {}) {
    const query = this.localCatalog || this.broker.localCatalog;
    if (typeof query !== 'function') return null;
    try {
      const catalog = await query();
      if (catalog?.installed === false || catalog?.available === false) return null;
      const models = (catalog?.models || []).filter(m => {
        if (!m || !(m.id || m.name || m.model)) return false;
        if (needs?.images && m.vision !== true) return false;
        if (needs?.contextTokens && typeof m.contextWindow === 'number' && m.contextWindow > 0 && m.contextWindow < needs.contextTokens) return false;
        return true;
      });
      return models.length ? { endpoint: catalog.endpoint || 'http://127.0.0.1:11434', models } : null;
    } catch { return null; }
  }

  watch(run) {
    // Planning never hands off (#12): it is planned again, by whichever agent routing then picks.
    if (this.closed || run.review || run.local || run.orchestrate) return;
    const schedule = delay => { const timer = setTimeout(async () => { await this.check(run).catch(() => {}); if (this.broker.running === run) schedule(this.checkMs); }, delay); timer.unref(); this.timers.set(run.id, timer); };
    schedule(this.firstCheckMs);
  }
  unwatch(run) { clearTimeout(this.timers.get(run.id)); this.timers.delete(run.id); if (run.c.handoffOffer) { run.c.handoffOffer = null; } }

  // The scope an offer is bound to. Progress within the run does not change it; a new task, folders or project context does.
  scope(c, run) { return createHash('sha256').update(JSON.stringify([run.id, this.broker.workspaceSignature, c.context, this.broker.execution.current(c, run.taskId)?.revision])).digest('hex'); }

  // A reading that can't be saved must never get in the way of a handoff.
  observe(c, provider, usage, account = null) { try { this.broker.observeQuota(c, provider, usage, account); } catch (error) { console.error('Codeshi could not save a usage reading:', error.message); } }

  // In Flow a routed run hands off by its mode, with no separate setting (#107, #128): Saver moves the task on early,
  // Ultra holds the strongest model longest, and all three move without asking. Other runs use Settings.
  policy(run) {
    const allowed = this.broker.execution.allows(run.c, run.execution, { action: 'handoff' });
    const mode = allowed ? globalThis.relayRouting.normalizeMode(run?.routing?.mode) || run?.routing?.mode : null;
    if (!allowed) return { ...this.preferences(), automatic: false };
    return mode && FLOW_HANDOFF[mode] ? { threshold: FLOW_HANDOFF[mode], automatic: true, mode } : this.preferences();
  }
  async modelRows(provider, limitMs = 5000, account = null) {
    const options = this.broker.usageOptions(provider, account);
    const effectiveLimit = provider === 'gemini' && isAntigravityACP(options.bin) && limitMs >= 5000 ? Math.max(limitMs, antigravityProbeTimeout()) : limitMs;
    let timer;
    try {
      const result = await Promise.race([this.models(provider, options), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Model lookup timed out.')), effectiveLimit); timer.unref?.(); })]);
      const rows = result?.models || result?.data || result || [];
      return Array.isArray(rows) ? rows.filter(row => !this.creditBlocked(provider, account, modelOf(row))) : [];
    } finally { clearTimeout(timer); }
  }
  supportsWorkspace(provider, account, run) {
    if (provider !== 'gemini') return true;
    return account.source === 'antigravity-acp' || account.authMode === 'google-oauth'
      ? run.mode !== 'read' && (this.broker.workspaces.length <= 1 || account.capabilities?.additionalDirectories === true)
      : this.broker.workspaces.length <= 6;
  }
  // The model a run is using: what its agent reported, else what it was started with, else what its usage report says
  // is the default. Null when nothing says, and then no other model of the agent is offered, so a task can't be moved
  // back onto the model that stopped it.
  modelInUse(c, run, usage = null) {
    const record = c.activeRun?.id === run.id ? c.activeRun : c.lastRun?.id === run.id ? c.lastRun : null;
    return record?.effectiveModel || run.model || (c.provider === run.provider ? c.model : null) || usage?.defaultModel || null;
  }
  // What sibling() and otherAccount() need to know about a run. model is what it is running, for its limits; startModel is
  // what it was started with, which another account starts with too.
  onRun(c, run) {
    return { provider: run.provider, account: run.account || null, model: this.modelInUse(c, run), startModel: run.model ?? null, effort: run.effort ?? null, execution: run.execution, taskId: run.taskId, runId: run.id || null, mode: run.mode, approvalPolicy: run.approvalPolicy, local: Boolean(run.local) };
  }
  // Models that reached a limit during this task, which aren't tried again on the same account: those it ran on, and the
  // one it is on now. Another account's allowance for the same model is its own (#186).
  usedUpModels(c, run, { includeCurrent = true } = {}) {
    const current = includeCurrent ? this.modelInUse(c, run) : null;
    return [...(run.limitModels || []), ...(current ? [{ provider: run.provider, model: current, account: run.account?.accountId || EXISTING }] : [])];
  }
  // The accounts that reached a limit during this task: those it ran on, and the one it is on now.
  usedUpAccounts(run) { return [...(run.limitAccounts || []), ...(run.account ? [{ provider: run.provider, id: run.account.accountId }] : [])]; }

  // Another account of the agent a task is on, keeping its model, effort, access and approvals (#186). Only an account that
  // is on, signed in, kept apart from the others, and has room for the model by its own fresh reading; never one that
  // reached a limit during this task, nor one the agent reports as the same person as one that did. The one with the most
  // room goes first, and a tie goes to the account new tasks use, then the order they were added. automatic: a move
  // without asking, which needs a subscription. fit: Flow's test of room for a usual continuation, before a limit.
  async otherAccount(c, on, { threshold = 90, action = 'manual', automatic = false, exhausted = [], fit = null } = {}) {
    const registry = this.accounts, provider = on.provider;
    if (on.local || !registry.multiple(provider) || !this.broker.availableProviders().includes(provider)) return null;
    const current = on.account?.accountId || EXISTING, model = on.startModel ?? null, routing = globalThis.relayRouting;
    const spent = new Set([current, ...exhausted.filter(entry => entry.provider === provider).map(entry => entry.id)]);
    const sameAs = new Set([...spent].map(id => registry.get(provider, id)?.identity).filter(Boolean));
    if (!this.broker.execution.allows(c, on.execution, { action, provider, model, effort: on.effort }) || this.broker.budget.refusal(c, { task: { id: on.taskId, relation: 'continuation' }, provider, model, previousProvider: provider, runId: on.runId || null })) return null;
    let best = null;
    for (const entry of this.accountOrder(provider)) {
      if (spent.has(entry.id) || entry.identity && sameAs.has(entry.identity)) continue;
      const account = registry.descriptor(provider, entry.id), options = this.broker.usageOptions(provider, account);
      let status = null, usage = null;
      try { status = await this.account(provider, { ...options, workspace: this.broker.workspace }); } catch { continue; }
      if (!this.signedIn(status, { positive: true }) || !this.supportsWorkspace(provider, status, on) || automatic && status.billingSource !== 'subscription') continue;
      if (status.identity && sameAs.has(status.identity)) continue;
      try { usage = await this.usage(provider, options); } catch { continue; }
      this.observe(c, provider, usage, account);
      const quota = routing.assessQuota(usage, on.model || model, { threshold });
      if (quota.state !== 'ok' || fit && !fit(usage, account)) continue;
      const room = routing.bindingWindow(quota)?.spendability ?? Math.max(0, 100 - (quota.usedPercent ?? 100));
      if (!best || room > best.room) best = { account, status, quota, room };
    }
    if (!best) return null;
    return { provider, account: accountSide(registry, provider, best.account), model, ...(on.model ? { modelName: on.model } : {}), ...(on.effort ? { effort: on.effort } : {}), mode: on.mode, approvalPolicy: on.approvalPolicy,
      billingSource: best.status.billingSource || 'unknown', usedPercent: best.quota.usedPercent, quota: best.quota.state, quotaEvidence: best.quota };
  }

  // Another model of the agent a task is on, with room in every limit that applies to it (#198): its own weekly window
  // and the windows the agent's models share, read separately. Only rated models are offered, the one nearest the
  // current model's size first, a smaller one before a bigger one, and never past the task's allowed models, pin or
  // limits. Normal offers it before any other agent, since it keeps the agent, account and billing you chose.
  // on: { provider, model, effort, execution, taskId, mode, approvalPolicy }; action is the policy action it runs under.
  async sibling(c, on, { threshold = 90, usedUp = [], action = 'manual' } = {}) {
    const provider = on.provider;
    if (!on.model || on.local || !this.broker.availableProviders().includes(provider)) return null;
    const options = this.broker.usageOptions(provider, on.account), routing = globalThis.relayRouting, sizes = ['light', 'standard', 'deep'], accountId = on.account?.accountId || EXISTING;
    let usage = null, rows = [];
    try { [usage, rows] = await Promise.all([this.usage(provider, options), this.modelRows(provider, 5000, on.account)]); } catch { return null; }
    this.observe(c, provider, usage, on.account);
    const current = rows.find(row => sameModel(modelOf(row), on.model)), size = routing.modelTier(current || { id: on.model });
    const tierOf = row => sizes.indexOf(routing.modelTier(row));
    const picks = rows.flatMap(row => {
      const model = modelOf(row);
      if (!model || model === 'default' || row.hidden || !routing.modelTier(row) || sameModel(model, on.model) || usedUp.some(entry => entry.provider === provider && (entry.account || EXISTING) === accountId && sameModel(model, entry.model))) return [];
      const saved = c.efforts?.[provider]?.[model], effort = saved ?? (on.effort && levelsOf(row).includes(on.effort) ? on.effort : null);
      if (!this.broker.execution.allows(c, on.execution, { action, provider, model, effort }) || this.broker.budget.refusal(c, { task: { id: on.taskId, relation: 'continuation' }, provider, model, previousProvider: provider, runId: on.runId || null })) return [];
      const quota = routing.assessQuota(usage, model, { threshold });
      return quota.state === 'ok' ? [{ row, model, effort, quota }] : [];
    });
    if (!picks.length) return null;
    const base = size ? sizes.indexOf(size) : null;
    const rank = pick => [base === null ? 0 : Math.abs(tierOf(pick.row) - base), base !== null && tierOf(pick.row) > base ? 1 : 0, routing.modelRating(pick.row)?.ultra ? 1 : 0, routing.firstChoice(pick.row, rows) ? 0 : 1, -(routing.bindingWindow(pick.quota)?.spendability ?? 0)];
    const order = (a, b) => { const at = a.findIndex((value, index) => value !== b[index]); return at < 0 ? 0 : a[at] - b[at]; };
    const best = picks.map(pick => [rank(pick), pick]).sort(([a], [b]) => order(a, b))[0][1];
    let account = null;
    try { account = await this.account(provider, { ...options, workspace: this.broker.workspace }); } catch { return null; }
    if (!this.signedIn(account)) return null;
    return { provider, ...(on.account ? { account: accountSide(this.accounts, provider, this.descriptorFor(provider, on.account)) } : {}), model: best.model, modelName: best.row.displayName || best.row.name || best.model, ...(best.effort ? { effort: best.effort } : {}),
      mode: on.mode, approvalPolicy: on.approvalPolicy, billingSource: account.billingSource || 'unknown', usedPercent: best.quota.usedPercent, quota: best.quota.state, quotaEvidence: best.quota };
  }
  // A model's name as its agent lists it, for what the conversation says about a move.
  async modelName(provider, model, account = null) {
    if (!model) return null;
    try { const row = (await this.modelRows(provider, 1500, account)).find(item => sameModel(modelOf(item), model)); return row?.displayName || row?.name || model; } catch { return model; }
  }
  // atLimit: the run already stopped at its limit, so moving costs no more than waiting and the destination needs only
  // to be under the line. Before the limit, it also needs room under the line for a usual run (#12).
  // usedUp: models that reached a limit during this task. The agent the task is on is a candidate too, with only its
  // other models (#198), so routing weighs them against other agents by its usual rules.
  // exhausted: accounts that reached a limit during this task (#186). Another account of the agent the task is on, with
  // the same model, comes before any of that: it changes nothing but whose allowance is used.
  async routedDestination(c, run, exclude, { atLimit = false, usedUp = this.usedUpModels(c, run), exhausted = this.usedUpAccounts(run) } = {}) {
    const candidates = [], { mode, threshold } = this.policy(run), routing = globalThis.relayRouting;
    if (!exclude.includes(run.provider)) {
      const on = this.onRun(c, run), tier = run.routing?.tier || null;
      const fit = atLimit ? null : (usage, account) => routing.handoffFit(usage, on.model, { mode, current: false, tier, usual: usualWindowSpend(c, run.provider, account), activeTasks: this.activeTasksOn(run.provider, run.id, account.accountId) }).fits;
      const other = await this.otherAccount(c, on, { threshold, automatic: true, exhausted, fit });
      if (other) {
        const reason = String(run.routing?.reason || '').split(' · ').filter(part => part && !/^Moved to another account/.test(part)).concat(`Moved to another account at its limit`).join(' · ').slice(0, 300);
        return { ...other, billingSource: 'subscription', ...(run.routing ? { routing: { ...run.routing, reason } } : {}) };
      }
    }
    // Continue the original task, rather than classifying the synthetic "continue" prompt as a new request.
    const { request, needs } = this.taskNeedsFor(c, run);
    const outcomes = routing.measuredOutcomes?.(c?.runs) || null;
    // One row for each agent, bound to one account (#186): the task's own for its agent, whose other models it can move
    // to, and for any other agent the account new tasks use while it has confirmed room, else the one with the most room.
    const read = async (provider, account) => {
      const options = this.broker.usageOptions(provider, account), own = provider === run.provider;
      let status, usage, models;
      try {
        status = await this.account(provider, { ...options, workspace: this.broker.workspace });
        // Automatic moves need subscription billing and a runtime that can see this workspace's folders.
        if (!this.signedIn(status) || status.billingSource !== 'subscription' || !this.supportsWorkspace(provider, status, run)) return null;
        usage = await this.usage(provider, options);
        this.observe(c, provider, usage, account);
        models = await this.modelRows(provider, 5000, account);
      } catch { return null; }
      const allowed = model => this.broker.execution.allows(c, run.execution, { action: 'manual', provider, model }) && !this.broker.budget.refusal(c, { task: { id: run.taskId, relation: 'continuation' }, provider, model, previousProvider: run.provider, runId: run.id });
      // On the task's own agent, only a model that hasn't reached a limit during the task, and only once it's known which
      // model the task is on.
      const using = own ? this.modelInUse(c, run, usage) : null;
      if (own && (!using || !models.length)) return null;
      const fresh = id => !own || !sameModel(id, using) && !usedUp.some(entry => entry.provider === provider && (entry.account || EXISTING) === account.accountId && sameModel(id, entry.model));
      const allowedModels = models.map(row => row.id || row.model || row.value).filter(id => id && allowed(id) && fresh(id));
      if (models.length ? !allowedModels.length : !allowed(null)) return null;
      const usualSpend = usualWindowSpend(c, provider, account);
      const activeTasks = this.activeTasksOn(provider, run.id, account.accountId);
      const nativeSkills = this.broker.nativeSkillsFor?.(c, provider) ?? false;
      const unsupportedSkills = this.broker.skills?.unsupportedFor?.(c, provider, { native: nativeSkills }) || [];
      const quota = routing.assessQuota(usage, null, { threshold });
      return { provider, account, ...(status.planType ? { plan: status.planType } : {}), models, billingSource: status.billingSource, usage, eligible: true, images: this.broker.imageConnection?.(c, provider, status), ...(models.length ? { allowedModels } : {}), ...(usualSpend ? { usualSpend } : {}), ...(activeTasks ? { activeTasks } : {}), ...(outcomes ? { outcomes } : {}), ...(unsupportedSkills.length ? { unsupportedSkills } : {}), room: quota.state === 'ok' ? routing.bindingWindow(quota)?.spendability ?? Math.max(0, 100 - (quota.usedPercent ?? 100)) : -1 };
    };
    for (const provider of this.broker.availableProviders().filter(value => !exclude.includes(value) && (value !== run.provider || !run.local))) {
      if (provider === run.provider) { const row = await read(provider, this.descriptorFor(provider, run.account)); if (row) candidates.push(row); continue; }
      const rows = [];
      for (const entry of this.accountOrder(provider)) {
        const row = await read(provider, this.accounts.descriptor(provider, entry.id));
        if (row) rows.push(row);
      }
      const defaultId = this.accounts.defaultId(provider);
      const pick = rows.find(row => row.room >= 0 && row.account.accountId === defaultId)
        || rows.reduce((best, row) => !best || row.room > best.room ? row : best, null);
      if (pick) {
        const accounts = rows.length > 1 ? rows.map(item => ({ accountId: item.account.accountId, usage: item.usage, billingSource: item.billingSource, eligible: true })) : null;
        candidates.push(accounts ? { ...pick, accounts } : pick);
      }
    }
    const savedAssessment = run.routing?.assessment?.tier ? run.routing.assessment : null;
    const tier = savedAssessment?.tier || run.routing?.tier;
    const baseReason = savedAssessment?.reason || String(run.routing?.reason || '').split(' · ').find(part => part && !/^(Moved at a handoff|Moved to another account|Lower model Tier|Best available|Low remaining|Room under|Fits before)/.test(part)) || '';
    const assessment = savedAssessment || (['light', 'standard', 'deep'].includes(tier) ? { tier, ...(run.effort ? { effort: run.effort } : {}), ...(baseReason ? { reason: baseReason } : {}) } : null);
    const choice = routing.route({ text: request?.text || '', attachments: request?.attachments?.length || 0, needs, assessment, mode, candidates: candidates.map(({ account, room, ...row }) => row), quotaThreshold: threshold, habits: this.broker.usageHabits?.() || null });
    if (choice.error || choice.quota.state !== 'ok' || !atLimit && !choice.handoffLine?.fits) return null;
    const { quota, bindingWindow, handoffLine, alternatives, assessment: _choiceAssessment, ...chosen } = choice;
    if (savedAssessment?.id && savedAssessment?.source) chosen.assessment = savedAssessment;
    const account = candidates.find(row => row.provider === choice.provider)?.account || null;
    return { provider: choice.provider, ...(account ? { account: accountSide(this.accounts, choice.provider, account) } : {}), model: choice.model, ...(choice.modelName ? { modelName: choice.modelName } : {}), effort: choice.effort, routing: chosen, mode: run.mode, approvalPolicy: run.approvalPolicy,
      billingSource: 'subscription', usedPercent: quota.usedPercent, quota: quota.state, quotaEvidence: quota };
  }
  async destination(c, run, exclude = [], { atLimit = false, usedUp = this.usedUpModels(c, run), exhausted = this.usedUpAccounts(run) } = {}) {
    if (this.policy(run).mode) return this.routedDestination(c, run, exclude, { atLimit, usedUp, exhausted });
    const threshold = this.policy(run).threshold, registry = this.accounts;
    if (!exclude.includes(run.provider)) {
      // Another account of the same agent, with the same model, comes first (#186): nothing changes but whose allowance
      // is used. Then another model of the same account (#198): the agent, account and billing you chose stay the same.
      const other = await this.otherAccount(c, this.onRun(c, run), { threshold, exhausted });
      if (other) return other;
      const sibling = await this.sibling(c, this.onRun(c, run), { threshold, usedUp });
      if (sibling) return sibling;
    }
    let best = null;
    for (const provider of this.broker.availableProviders().filter(value => value !== run.provider && !exclude.includes(value))) {
      const model = c.models[provider] || null, effort = c.efforts?.[provider]?.[model || 'default'] ?? null;
      // Never offer a move the task's limits would refuse: the old agent is stopped before the new one starts (#87).
      if (!this.broker.execution.allows(c, run.execution, { action: 'manual', provider, model, effort }) || this.broker.budget.refusal(c, { task: { id: run.taskId, relation: 'continuation' }, provider, model, previousProvider: run.provider, runId: run.id })) continue;
      // Each of the agent's accounts is judged by its own reading (#186). The one new tasks use goes while it has room;
      // otherwise the one with the most.
      let pick = null;
      for (const entry of this.accountOrder(provider)) {
        const account = registry.descriptor(provider, entry.id), options = this.broker.usageOptions(provider, account);
        let usage = null; try { usage = await this.usage(provider, options); } catch {}
        this.observe(c, provider, usage, account);
        const assessment = assessQuota(usage, model, { threshold });
        if (assessment.state === 'exhausted' || assessment.state === 'near') continue;
        let status = null; try { status = await this.account(provider, { ...options, workspace: this.broker.workspace }); } catch {}
        if (!this.signedIn(status) || !this.supportsWorkspace(provider, status, run)) continue;
        const binding = globalThis.relayRouting.bindingWindow(assessment);
        const spendability = binding ? binding.spendability : Math.max(0, 100 - (assessment.usedPercent ?? 100));
        const candidate = { provider, ...(registry.multiple(provider) || entry.id !== EXISTING ? { account: accountSide(registry, provider, account) } : {}), model, ...(effort ? { effort } : {}), mode: run.mode, approvalPolicy: run.approvalPolicy, billingSource: status.billingSource || 'unknown', usedPercent: assessment.usedPercent, quota: assessment.state, quotaEvidence: assessment, spendability };
        if (assessment.state === 'ok' && entry.id === registry.defaultId(provider)) { pick = candidate; break; }
        if (!pick || rank(candidate) < rank(pick)) pick = candidate;
      }
      // Prefer subscription allowance, then the agent with the highest spendability.
      if (pick && (!best || rank(pick) < rank(best))) best = pick;
    }
    if (best) delete best.spendability;
    return best;
  }

  async prepareOffer(c, run, usedWindow) {
    const to = await this.destination(c, run);
    if (!to || this.broker.running !== run || !this.broker.execution.allows(c, run.execution, { action: 'manual' })) return null;
    const request = c.messages.find(message => message.runId === run.id && message.role === 'user');
    // A move to another model of the same agent names both models, and leaves queued prompts as you wrote them (#198). A
    // move to another account of the agent names both accounts, and takes the prompts queued for this one (#186).
    const sameAgent = to.provider === run.provider, sameAccount = (to.account?.id || EXISTING) === (run.account?.accountId || EXISTING), model = this.modelInUse(c, run);
    const named = sameAgent && sameAccount ? { model, modelName: await this.modelName(run.provider, model, run.account) } : {};
    if (sameAgent && sameAccount && !to.modelName) to.modelName = await this.modelName(to.provider, to.model, run.account);
    const from = run.account && (this.accounts.multiple(run.provider) || run.account.accountId !== EXISTING) ? accountSide(this.accounts, run.provider, run.account) : null;
    return {
      id: randomUUID(), createdAt: new Date().toISOString(), runId: run.id, execution: run.execution, scope: this.scope(c, run),
      from: { provider: run.provider, ...(from ? { account: from } : {}), ...named, usedPercent: usedWindow.usedPercent, window: usedWindow.label || null, resetsAt: usedWindow.resetsAt || null },
      to, task: taskLine(request?.text), queue: !sameAgent ? this.broker.queue.cover(c, run.provider, to) : sameAccount ? null : this.broker.queue.coverAccount(c, run.provider, run.account?.accountId || EXISTING, to),
    };
  }

  async offer(c, run, usedWindow) {
    const offer = await this.prepareOffer(c, run, usedWindow);
    if (!offer) return null;
    c.handoffOffer = offer;
    this.broker.emit('update', { conversationId: c.id });
    return c.handoffOffer;
  }

  async check(run) {
    const { c } = run, preferences = this.policy(run);
    if (this.closed || this.broker.running !== run || run.handoffDismissed || run.handoff || c.handoffOffer || !(preferences.threshold > 0)) return;
    let usage = null; try { usage = await this.usage(run.provider, this.broker.usageOptions(run.provider, run.account)); } catch {}
    this.observe(c, run.provider, usage, run.account);
    // The model the run is really using, which is known once it starts even when the agent's default was left selected.
    const model = c.activeRun?.effectiveModel || run.model || c.model || usage?.defaultModel;
    const top = highest(usage, model);
    if (preferences.mode) {
      // A routed run moves by the same test that chose it (#12): kept while it fits under its mode's line, so a task
      // started past the line because no other agent fitted isn't moved at its first check.
      const fit = globalThis.relayRouting.handoffFit(usage, model, { mode: preferences.mode, current: true, tier: run.routing?.tier || null, usual: usualWindowSpend(c, run.provider, run.account), activeTasks: this.activeTasksOn(run.provider, run.id, run.account?.accountId || null) });
      if (!top || fit.fits || !['near', 'exhausted'].includes(fit.quota.state)) return;
    } else {
      const assessment = assessQuota(usage, model, { threshold: preferences.threshold, now: Date.now(), tier: run.routing?.tier || null });
      if (!top || !['near', 'exhausted'].includes(assessment.state)) return;
    }
    const offer = await this.prepareOffer(c, run, top);
    if (!offer) return;
    let failure = null;
    if (preferences.automatic && !run.automaticReview && offer.to.billingSource === 'subscription' && offer.to.quota === 'ok') {
      try {
        await this.executeOffer(c, run, offer, { automatic: true });
        return;
      } catch (err) { failure = err; }
    }
    // Flow moves a routed task on its own and shows no offer to accept, so a move that failed its last check leaves none
    // behind: a hidden offer would hold off every later check of the run. It is tried again at the next check, and a
    // second miss is explained in the conversation, once a run, so a task never nears its limit unexplained (#12).
    if (preferences.automatic && preferences.mode && offer.to.billingSource === 'subscription') {
      if (c.handoffOffer && c.handoffOffer.to?.billingSource === 'subscription') { c.handoffOffer = null; this.broker.emit('update', { conversationId: c.id }); }
      if (failure && this.broker.running === run) this.missed(c, run, offer, top, failure);
      return;
    }
    c.handoffOffer = offer;
    this.broker.emit('update', { conversationId: c.id });
    const { from: leaving, to: going } = moveNames(offer.from, offer.to);
    this.broker.emit('notify', { conversationId: c.id, kind: 'handoff', title: 'Usage limit is close', body: `${leaving} has used ${Math.round(top.usedPercent)}% of its limit. ${offer.to.provider === offer.from.provider ? 'Switch' : 'Hand off'} to ${going}?` });
  }
  // The same account and sign-in an offer was made for: still here, on, and not signed in or out since (#186).
  sameAccount(provider, side) { return !side || this.accounts.current({ provider, accountId: side.id, revision: side.revision });
  }

  missed(c, run, offer, top, failure) {
    run.handoffMisses = (run.handoffMisses || 0) + 1;
    if (run.handoffMisses < 2 || run.handoffMissNoted) return;
    run.handoffMissNoted = true;
    const { from, to } = moveNames(offer.from, offer.to);
    const why = failure.why || String(failure.message || 'the move could not be confirmed').replace(/[.\s]+$/, '').replace(/^\w/, letter => letter.toLowerCase());
    this.broker.message(c, 'system', `${from} has used ${Math.round(top.usedPercent)}% of its ${top.label ? `${top.label} ` : ''}limit. Codeshi tried to hand the task to ${to}, but ${why}. ${from} keeps working, and Codeshi tries again at each usage check.`);
  }

  async executeOffer(c, run, offer, { billingConfirmed = false, queueBillingConfirmed = false, queueDigest, automatic = false } = {}) {
    // why: the same reason as a clause, for the note an automatic move that keeps failing leaves in the conversation (#12).
    const stale = async (reason, why) => {
      if (c.handoffOffer === offer) c.handoffOffer = null;
      const top = run && this.broker.running === run ? { usedPercent: offer.from.usedPercent, label: offer.from.window, resetsAt: offer.from.resetsAt } : null;
      // A routed Flow move that failed is tried again at the next check rather than turned into an offer (#12).
      const fresh = top && !(automatic && this.policy(run).mode) ? await this.offer(c, run, top) : null;
      throw Object.assign(new Error(`${reason} Review the updated offer before switching.`), { status: 409, offer: fresh, why });
    };
    const sameAgent = offer.to.provider === offer.from.provider, sameAccount = (offer.to.account?.id || EXISTING) === (offer.from.account?.id || EXISTING), to = moveNames(offer.from, offer.to).to;
    if (!run || run.id !== offer.runId || run.c !== c) await stale('The task changed since this offer was made.', 'the task changed while the move was checked');
    if (automatic && run.automaticReview) throw Object.assign(new Error('This build has an approved reviewer. Choose a handoff explicitly to cancel that review sequence.'), { status: 409 });
    if (this.scope(c, run) !== offer.scope) await stale('The task, its folders or the saved project context changed since this offer was made.', 'the task, its folders or the saved project context changed while the move was checked');
    // The person agreed to the prompts they were shown.
    if (queueDigest !== undefined && queueDigest !== (offer.queue?.digest ?? null)) await stale('The queued prompts changed since this offer was made.');
    const current = await this.destination(c, run);
    if (!current || current.provider !== offer.to.provider || (current.account?.id ?? null) !== (offer.to.account?.id ?? null) || (current.account?.revision ?? null) !== (offer.to.account?.revision ?? null) || !this.sameAccount(offer.to.provider, offer.to.account) || current.model !== offer.to.model || (current.effort ?? null) !== (offer.to.effort ?? null) || current.mode !== offer.to.mode || current.approvalPolicy !== offer.to.approvalPolicy || current.billingSource !== offer.to.billingSource) await stale(`${to} is no longer available with the same settings.`, `${to} no longer had room, or the same model and access, when it was about to start`);
    if (automatic && current.quota !== 'ok') await stale(`${to}'s current allowance could not be confirmed.`, `${to}'s allowance could not be confirmed when it was about to start`);
    if (current.quota !== offer.to.quota) await stale(`${to}'s allowance reading changed.`, `${to}'s allowance reading changed when it was about to start`);
    if (offer.to.billingSource !== 'subscription' && (automatic || billingConfirmed !== true)) throw Object.assign(new Error(`${to} is not billed to a subscription. Confirm its charges separately to hand off.`), { status: 409, offer, billingRequired: true });

    this.broker.execution.assert(c, offer.execution, { action: automatic ? 'handoff' : 'manual', provider: offer.to.provider, model: offer.to.model, effort: offer.to.effort });
    run.handoff = offer;
    if (c.handoffOffer === offer) c.handoffOffer = null;
    const switching = c.limitSwitching = { provider: run.provider };
    try {
      this.broker.stop(c.id);
      await run.done;
      this.broker.execution.assert(c, offer.execution, { action: automatic ? 'handoff' : 'manual' });
      // Checked again before the destination starts: an account signed out, turned off or removed meanwhile gets nothing.
      if (!this.sameAccount(offer.to.provider, offer.to.account)) throw Object.assign(new Error(`${to} was signed in or out, turned off or removed while the task stopped, so nothing was started on it. Send again to continue.`), { status: 409 });
      const verifyExecution = () => this.broker.execution.assert(c, offer.execution, { action: automatic ? 'handoff' : 'manual' });
      // Queued prompts stay as they are on a move to another model: routed ones are routed again when they run. A move
      // to another account takes the ones queued for the account it left (#186).
      const queue = !sameAgent ? await this.moveQueue(c, offer.from.provider, offer.to, { covered: offer.queue?.items || [], billingConfirmed: queueBillingConfirmed === true, verifyExecution })
        : sameAccount ? { moved: 0, changed: 0, stayed: 0 } : await this.moveQueueAccount(c, offer.from.provider, offer.from.account?.id || EXISTING, offer.to, { covered: offer.queue?.items || [], billingConfirmed: queueBillingConfirmed === true, verifyExecution });
      const moved = moveNames(offer.from, offer.to);
      this.broker.message(c, 'system', sameAgent
        ? `${moved.from} was close to its usage limit, so ${automatic ? 'Codeshi moved' : 'you moved'} the task to ${moved.to}, which still has room.${sameAccount ? '' : this.queueNote(queue, moved.from, moved.to, { named: true })}`
        : `${moved.from} was close to its usage limit, so ${automatic ? 'Codeshi handed' : 'you handed'} the task to ${moved.to}.${this.queueNote(queue, offer.from.provider, offer.to.provider)}`);
      const result = this.broker.start(c, { provider: offer.to.provider, ...(offer.to.account ? { account: offer.to.account.id } : {}), model: offer.to.model, ...(offer.to.effort ? { effort: offer.to.effort } : {}), ...(offer.to.routing ? { routing: offer.to.routing } : {}), mode: offer.to.mode, approvalPolicy: offer.to.approvalPolicy, fresh: true, text: continuationRequest, billingConfirmed: offer.to.billingSource !== 'subscription' && billingConfirmed === true, requestId: `handoff-${offer.id}` }, { execution: offer.execution, executionAction: automatic ? 'handoff' : 'manual', ...(sameAgent && !sameAccount ? { limitAccounts: this.usedUpAccounts(run) } : {}) });
      if (automatic) { const named = moveNames(offer.from, offer.to); this.broker.emit('notify', { conversationId: c.id, kind: 'started', title: `${sameAgent ? 'Moved' : 'Handed off'} to ${named.to}`, body: `${named.from} was close to its usage limit, so the task continues with ${named.to}.` }); }
      return result;
    } finally {
      if (c.limitSwitching === switching) c.limitSwitching = null;
      this.broker.emit('update', { conversationId: c.id });
    }
  }

  // Revalidates the offer immediately before switching, then stops the run and continues on the destination.
  async accept(c, { offerId, billingConfirmed = false, queueBillingConfirmed = false, queueDigest, automatic = false } = {}) {
    const offer = c.handoffOffer;
    if (!offer || offer.id !== offerId) throw Object.assign(new Error('This handoff offer is no longer current.'), { status: 409, offer: c.handoffOffer || null });
    return this.executeOffer(c, this.broker.running, offer, { billingConfirmed, queueBillingConfirmed, queueDigest, automatic });
  }

  // Moves queued prompts to the agent that took over. A failure here leaves each prompt where it was and the handoff goes on.
  async moveQueue(c, from, to, options = {}) {
    const choose = async item => {
      const fallback = { model: to.model ?? null, effort: c.efforts[to.provider]?.[to.model || 'default'] ?? null };
      try {
        const result = await Promise.race([this.models(to.provider, this.broker.usageOptions(to.provider)), new Promise((_, reject) => { const timer = setTimeout(() => reject(new Error('Timed out')), 5000); timer.unref?.(); })]);
        // The size the prompt was queued with, not a fresh guess from its words (#12). It is still rated and routed with
        // fresh usage when it runs; this only places it with the agent that took over.
        const tier = item.routing?.assessment?.tier || item.routing?.tier, assessment = ['light', 'standard', 'deep'].includes(tier) ? { tier, ...(item.routing?.assessment?.effort ? { effort: item.routing.assessment.effort } : {}), reason: item.routing.assessment?.reason || String(item.routing.reason || '').split(' · ').find(part => part && part !== 'Moved at a handoff') || 'as queued' } : null;
        return globalThis.relayRouting.routeTo(to.provider, result?.models || result?.data || result || [], { text: item.text, attachments: item.attachments?.length || 0, mode: item.routing?.mode, assessment }) || fallback;
      } catch { return fallback; }
    };
    try { return await this.broker.queue.move(c, { from, to, choose, ...options }); }
    catch (error) { console.error('Codeshi could not move the queued prompts:', error.message); return { moved: 0, changed: 0, stayed: 0 }; }
  }
  // Moves the prompts queued for one account to another account of the same agent (#186). A failure leaves each prompt where
  // it was and the move goes on.
  async moveQueueAccount(c, provider, from, to, options = {}) {
    try { return await this.broker.queue.moveAccount(c, { provider, from, to, ...options }); }
    catch (error) { console.error('Codeshi could not move the queued prompts:', error.message); return { moved: 0, changed: 0, stayed: 0 }; }
  }
  // What the conversation says about the move, so nothing about the queue changes silently. named: from and to are already
  // names (two accounts), not agents.
  queueNote({ moved, changed, stayed }, from, to, { named = false } = {}) {
    const name = value => named ? value : names[value];
    const parts = [];
    if (moved) parts.push(`${plural(moved, 'queued prompt')} moved to ${name(to)}.`);
    if (changed) parts.push(`${plural(changed, 'queued prompt')} changed after the offer, so ${changed === 1 ? 'it stays' : 'they stay'} with ${name(from)}.`);
    if (stayed) parts.push(`${plural(stayed, 'queued prompt')} ${stayed === 1 ? 'stays' : 'stay'} with ${name(from)}, because ${name(to)}'s charges weren't accepted for ${stayed === 1 ? 'it' : 'them'}.`);
    return parts.length ? ` ${parts.join(' ')}` : '';
  }
  // Continue with another agent after a limit. Without a separate yes to charges, only a subscription agent takes the prompts.
  async followContinue(c, from, run) {
    if (!c.queue.some(item => item.provider === from)) return;
    const account = await this.account(run.provider, { ...this.broker.usageOptions(run.provider, run.account), workspace: this.broker.workspace }).catch(() => null);
    const to = { provider: run.provider, ...(run.account ? { account: accountSide(this.accounts, run.provider, run.account) } : {}), model: c.models[run.provider] || null, billingSource: account?.billingSource || 'unknown' };
    const queue = await this.moveQueue(c, from, to);
    const note = this.queueNote(queue, from, run.provider).trim();
    if (note) this.broker.message(c, 'system', note);
    this.broker.emit('update', { conversationId: c.id });
  }

  // Continue on another account of the same agent after a limit (#186): your own move, so the prompts queued for the account
  // that ran out follow it, except one you chose that account for.
  async followContinueAccount(c, from, run) {
    if (!c.queue.some(item => item.provider === run.provider && (item.account || EXISTING) === from && !item.accountPinned && !item.routing)) return;
    const status = await this.account(run.provider, { ...this.broker.usageOptions(run.provider, run.account), workspace: this.broker.workspace }).catch(() => null);
    const to = { provider: run.provider, account: accountSide(this.accounts, run.provider, run.account), billingSource: status?.billingSource || 'unknown' };
    const queue = await this.moveQueueAccount(c, run.provider, from, to);
    const note = this.queueNote(queue, this.accounts.displayName(run.provider, from), to.account.name, { named: true }).trim();
    if (note) this.broker.message(c, 'system', note);
    this.broker.emit('update', { conversationId: c.id });
  }

  // Whether a run that reaches a limit continues by itself: only if allowed in advance, and not for a run the person
  // stopped, a review, a planning run, a local model, a build-then-review sequence, or a run that continued after a
  // reset, which waits again under its own rules.
  atLimit(run) {
    const { threshold, automatic } = this.policy(run);
    return automatic === true && threshold > 0 && !this.closed && !run.stopped && !run.handoff && !run.review && !run.orchestrate && !run.local && !run.automaticReview && !run.resume;
  }

  // Connected accounts billed to a subscription, the only ones a task goes to without asking: each agent's that are on and
  // signed in (#186), as { provider, id, revision }.
  async subscriptionAccounts() {
    const rows = await Promise.all(this.broker.availableProviders().flatMap(provider => this.accountOrder(provider).map(async entry => {
      const account = this.accounts.descriptor(provider, entry.id);
      const status = await this.account(provider, { ...this.broker.usageOptions(provider, account), workspace: this.broker.workspace }).catch(() => null);
      return this.signedIn(status) && status.billingSource === 'subscription' ? { provider, id: account.accountId, revision: account.revision } : null;
    })));
    return rows.filter(Boolean);
  }
  async subscriptionAgents() { return [...new Set((await this.subscriptionAccounts()).map(row => row.provider))]; }

  // When the limit resets, in words for the conversation: from the stop itself, or else from the agent's plan usage.
  async resetsAt(c, run) {
    let at = run.limitResetsAt || null;
    if (!at) { try { at = limitState(await this.usage(run.provider, this.broker.usageOptions(run.provider, run.account)), this.modelInUse(c, run) || c.lastRun?.effectiveModel || c.model).resetsAt; } catch {} }
    return resetWords(at);
  }

  // After a run stops on a limit: continue on an agent with room, or wait for the first reset. Returns false if neither
  // is possible, so the run ends as any limit does. An agent that already reached its limit during this task is not
  // tried again, so a task can't bounce between two agents whose usage isn't reported.
  async continueAfterLimit(c, run) {
    const done = result => { c.limitSwitching = null; this.broker.emit('update', { conversationId: c.id }); return result; };
    // The agent the task is on stays a candidate for its other models (#198) once it's known which model stopped: that
    // model joins the ones that reached a limit during the task, and none of them is tried again.
    // Another account of the agent comes first, with the same model (#186): the accounts that reached a limit during the
    // task aren't tried again, so a task can't go round between two accounts at their limits.
    const using = this.modelInUse(c, run), usedUp = this.usedUpModels(c, run), exhausted = this.usedUpAccounts(run);
    const tried = [...new Set([...(run.limitChain || []), ...(using || this.accounts.multiple(run.provider) ? [] : [run.provider])])];
    const leaving = run.account && (this.accounts.multiple(run.provider) || run.account.accountId !== EXISTING) ? accountSide(this.accounts, run.provider, run.account) : null;
    try {
      const [to, resets] = await Promise.all([this.destination(c, run, tried, { atLimit: true, usedUp, exhausted }), this.resetsAt(c, run)]);
      const sameAgent = to?.provider === run.provider, sameAccount = sameAgent && (to.account?.id || EXISTING) === (run.account?.accountId || EXISTING);
      const named = sameAgent ? moveNames({ provider: run.provider, ...(leaving ? { account: leaving } : {}), model: using, modelName: sameAccount ? await this.modelName(run.provider, using, run.account) : using }, { ...to, modelName: to.modelName || (sameAccount ? await this.modelName(to.provider, to.model, run.account) : to.model) }) : null;
      const from = named?.from || leaving?.name || names[run.provider];
      const limit = `${from} reached its usage limit${resets ? `, which resets ${resets}` : ''}`;
      // The person may have sent something while this was being worked out; theirs goes ahead.
      if (this.closed || this.broker.running || c.lastRun?.id !== run.id || !this.broker.execution.allows(c, run.execution, { action: 'handoff' })) return done(true);
      if (to?.billingSource === 'subscription' && to.quota === 'ok') {
        // Queued prompts wait for the run that takes over, as after any handoff.
        run.handoff = { atLimit: true };
        // Queued prompts stay as they are on a move to another model; routed ones are routed again when they run. A move to
        // another account takes the ones queued for the account that ran out (#186).
        const verifyExecution = () => this.broker.execution.assert(c, run.execution, { action: 'handoff' });
        const queue = !sameAgent ? await this.moveQueue(c, run.provider, to, { verifyExecution }) : sameAccount ? { moved: 0, changed: 0, stayed: 0 } : await this.moveQueueAccount(c, run.provider, run.account?.accountId || EXISTING, to, { verifyExecution });
        // The person may have sent something while the prompts moved; theirs still goes ahead.
        if (this.closed || this.broker.running || c.lastRun?.id !== run.id || !this.broker.execution.allows(c, run.execution, { action: 'handoff' })) return done(true);
        const going = named?.to || to.account?.name || names[to.provider];
        this.broker.message(c, 'system', sameAgent ? `${limit}, so Codeshi moved the task to ${going}, which still has room.${sameAccount ? '' : this.queueNote(queue, from, going, { named: true })}` : `${limit}, so Codeshi handed the task to ${going}.${this.queueNote(queue, run.provider, to.provider)}`);
        // An agent left for another isn't tried again during the task; one whose other model or account took over still can be.
        const limitChain = sameAgent ? tried : [...new Set([...tried, run.provider])];
        this.broker.start(c, { provider: to.provider, ...(to.account ? { account: to.account.id } : {}), model: to.model, ...(to.effort ? { effort: to.effort } : {}), ...(to.routing ? { routing: to.routing } : {}), mode: to.mode, approvalPolicy: to.approvalPolicy, fresh: true, text: continuationRequest, requestId: `limit-${run.id}` }, { limitChain, limitModels: usedUp, limitAccounts: exhausted, execution: run.execution, executionAction: 'handoff' });
        this.broker.emit('notify', { conversationId: c.id, kind: 'started', title: `${sameAgent ? 'Moved' : 'Handed off'} to ${going}`, body: `${from} reached its usage limit, so the task continues with ${going}.` });
        return done(true);
      }
      const { needs } = this.taskNeedsFor(c, run);
      const [accounts, localFallback] = await Promise.all([this.subscriptionAccounts(), this.verifiedLocalFallback({ needs })]);
      const providers = [...new Set(accounts.map(row => row.provider))];
      if (this.closed || this.broker.running || c.lastRun?.id !== run.id || !this.broker.execution.allows(c, run.execution, { action: 'handoff' })) return done(true);
      if (localFallback) c.localFallback = { ...localFallback, runId: run.id };
      if (!providers.length) {
        if (localFallback) {
          const modelName = localFallback.models[0].name || localFallback.models[0].id || localFallback.models[0].model;
          this.broker.message(c, 'system', `${limit}, and no other cloud agent is connected. A verified local model (${modelName}) is ready to continue the task if you choose.`);
          return done(true);
        }
        return done(false);
      }
      this.broker.resume.schedule(c, { providers, accounts, execution: run.execution, mode: run.mode, approvalPolicy: run.approvalPolicy, limited: providers, requireQuota: true, routing: run.routing || null, usedUp });
      const localNote = localFallback ? ` A verified local model (${localFallback.models[0].name || localFallback.models[0].id || localFallback.models[0].model}) is also ready in Continue locally.` : '';
      const others = [this.accounts.multiple(run.provider) ? 'account' : null, using ? 'model' : null].filter(Boolean);
      this.broker.message(c, 'system', `${limit}, and no other agent${others.length ? ` or ${others.join(' or ')}` : ''} has confirmed room, so the task waits for a fresh allowance reading after a reset.${localNote}`);
      this.broker.emit('notify', { conversationId: c.id, kind: 'waiting', title: 'Waiting for a reset', body: `${from} reached its usage limit and no other agent has room. Codeshi will continue when one does.` });
      return done(true);
    } catch (error) {
      run.handoff = null;
      console.error('Codeshi could not continue after a usage limit:', error.message);
      return done(false);
    }
  }

  // After a limit stops a run that doesn't move on by itself, as in Normal, Continue suggests another model of the same
  // agent with room (#198). It's for that run only, and nothing starts until you choose it.
  // Another account of the agent, with the same model, is suggested first (#186).
  async suggestAfterLimit(c, run) {
    if (this.closed || run.review || run.local || run.orchestrate) return null;
    const using = this.modelInUse(c, run), on = this.onRun(c, run);
    const to = await this.otherAccount(c, on, { threshold: 95, exhausted: this.usedUpAccounts(run) }).catch(() => null)
      || (using ? await this.sibling(c, on, { threshold: 95, usedUp: this.usedUpModels(c, run) }).catch(() => null) : null);
    if (this.closed || c.lastRun?.id !== run.id || this.broker.running?.c === c) return null;
    const moving = to && (to.account?.id || EXISTING) !== (run.account?.accountId || EXISTING);
    c.limitSuggestion = to ? { runId: run.id, provider: to.provider, ...(moving ? { account: to.account } : {}), model: to.model, modelName: moving ? null : to.modelName, effort: to.effort ?? null, billingSource: to.billingSource, from: { model: using, modelName: await this.modelName(run.provider, using, run.account), ...(moving && run.account ? { account: accountSide(this.accounts, run.provider, run.account) } : {}) } } : null;
    this.broker.emit('update', { conversationId: c.id });
    return c.limitSuggestion;
  }

  dismiss(c, offerId) {
    const run = this.broker.running;
    if (c.handoffOffer?.id === offerId) { c.handoffOffer = null; if (run?.c === c) run.handoffDismissed = true; this.broker.emit('update', { conversationId: c.id }); }
  }

  close() { this.closed = true; for (const timer of this.timers.values()) clearTimeout(timer); this.timers.clear(); }
}
