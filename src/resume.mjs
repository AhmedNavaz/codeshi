import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { continuationRequest } from './context.mjs';
import '../public/routing.js';
import { listModels, providerUsage } from './providers.mjs';
import { quotaKey, usualWindowSpend } from './usage-watch.mjs';
import { AccountRegistry, EXISTING } from './account-registry.mjs';
// A broker without accounts of its own (one made for a test, say) has only the ones already signed in on this computer.
const NO_ACCOUNTS = new AccountRegistry();

// Resuming after a usage limit (#32). When a run stops on a limit, the conversation can wait for an agent to have room
// again and then continue the unfinished task on whichever agent is ready first, from the shared conversation.
//
// - Reset times come from each agent's plan usage. An agent that reports no reset time is checked again every ten
//   minutes; reading usage does not use the allowance.
// - The resumed run uses the access and permission setting chosen when it was scheduled. It is never raised: with
//   "Ask for permission" the run pauses at its first approval and the person is notified.
// - A wait ends after a day, and a resumed run that stops on a limit again waits again, at most three times.
export const RESUME_CHECK_MS = 10 * 60 * 1000;
export const RESUME_EXPIRES_MS = 24 * 60 * 60 * 1000;
export const RESUME_ATTEMPTS = 3;
const names = { codex: 'Codex', claude: 'Claude', gemini: 'Gemini' };
// A model as the conversation names it: its own name when that says the agent (Gemini 4 Argon), else after the agent's
// (Claude Opus).
export const modelPhrase = (provider, name) => {
  const agent = names[provider] || provider, text = String(name || '').trim();
  return !text ? agent : text.toLowerCase().includes(String(agent).toLowerCase()) ? text : `${agent} ${text}`;
};

// Whether plan usage shows the agent limited for this model, and when every full window resets.
// `limited` is null when the agent reports no usage, so its state is unknown.
// Whether a usage window limits this model. A window can name one model (scope) or several (scopes, where an empty list
// matches none); with neither it covers the whole account. An exhausted window for another model says nothing about this one.
export function windowApplies(row, model) {
  const name = String(model || '').toLowerCase();
  return Array.isArray(row.scopes) ? row.scopes.some(scope => name.includes(String(scope).toLowerCase())) : !row.scope || name.includes(String(row.scope).toLowerCase());
}

export function limitState(usage, model = null) {
  const windows = (usage?.available && Array.isArray(usage.windows) ? usage.windows : []).filter(row => !row.disabled && windowApplies(row, model));
  if (!windows.length) return { limited: null, resetsAt: null };
  const full = windows.filter(row => typeof row.usedPercent === 'number' && row.usedPercent >= 100);
  if (!full.length) return { limited: false, resetsAt: null };
  const times = full.map(row => Date.parse(row.resetsAt)).filter(Number.isFinite);
  return { limited: true, resetsAt: times.length === full.length ? new Date(Math.max(...times)).toISOString() : null };
}

export class ResumeScheduler {
  constructor(broker, { usage = providerUsage, models = null, now = () => Date.now(), checkMs = RESUME_CHECK_MS, tickMs = 30000 } = {}) {
    Object.assign(this, { broker, usage, models, now, checkMs, tickMs });
    this.status = new Map(); this.timer = null; this.checking = null; this.closed = false;
    this.marker = path.join(broker.dataDir, 'resume-pending');
  }

  get accounts() { return this.broker.accounts || NO_ACCOUNTS; }
  accountFor(c, provider) { return this.broker.accountFor?.(c, provider) ?? this.accounts.defaultId(provider); }
  pending() { return [...this.broker.conversations.values()].filter(c => c.resume); }
  get waiting() { return this.pending().length; }

  // The marker lets the app reopen this workspace at startup, so a wait survives a restart.
  arm() {
    if (this.closed) return;
    const waiting = this.pending().length > 0;
    try { if (waiting) fs.writeFileSync(this.marker, ''); else fs.rmSync(this.marker, { force: true }); } catch {}
    if (waiting && !this.timer) { this.timer = setInterval(() => this.tick(), this.tickMs); this.timer.unref(); }
    if (!waiting && this.timer) { clearInterval(this.timer); this.timer = null; }
  }

  // limited: agents that also reached a limit during this task, which aren't taken as ready just for reporting no usage.
  // routing: the routed task's mode and size, so the agent it resumes on is judged by that mode's handoff line (#12).
  // usedUp: the models that reached a limit during the task, which a delegated wait doesn't continue on (#198).
  // accounts: the accounts it may continue on, as { provider, id } (#186). Without them, a delegated wait takes every
  // account that is on for each agent, and any other only the account the task was on.
  schedule(c, { providers, accounts = null, mode = c.mode, approvalPolicy = c.approvalPolicy || 'ask', billingConfirmed = false, limited = [], requireQuota = false, execution = null, routing = null, usedUp = [] } = {}) {
    if (c.lastRun?.errorCategory !== 'quota' || this.broker.running?.c.id === c.id) throw Object.assign(new Error('Waiting for a reset is available after a run stops on a usage limit.'), { status: 409 });
    const chosen = [...new Set(Array.isArray(providers) ? providers : [])].filter(provider => this.broker.availableProviders().includes(provider));
    execution ||= this.broker.execution.token(c, c.lastRun?.taskId || c.lastRun?.id);
    this.broker.execution.assert(c, execution, { action: 'manual' });
    const delegated = this.broker.execution.allows(c, execution, { action: 'wait' });
    if (!delegated && (chosen.length !== 1 || chosen[0] !== c.lastRun.provider)) throw Object.assign(new Error('Normal can wait only for the explicitly selected agent. Choose Flow to delegate reset selection.'), { status: 409 });
    if (!chosen.length) throw Object.assign(new Error('Choose at least one connected agent to continue with.'), { status: 400 });
    for (const provider of chosen) this.broker.checkRunSettings(provider, mode, approvalPolicy);
    const registry = this.accounts, stoppedOn = c.lastRun.accountId || EXISTING;
    const wanted = Array.isArray(accounts) && accounts.length ? accounts : chosen.flatMap(provider => delegated ? registry.enabled(provider).map(entry => ({ provider, id: entry.id })) : [{ provider, id: provider === c.lastRun.provider ? stoppedOn : this.accountFor(c, provider) }]);
    const eligible = wanted.filter(row => chosen.includes(row.provider) && (delegated || row.provider !== c.lastRun.provider || row.id === stoppedOn) && registry.get(row.provider, row.id)?.enabled)
      .filter((row, index, list) => list.findIndex(item => item.provider === row.provider && item.id === row.id) === index)
      .map(row => ({ provider: row.provider, id: row.id, revision: registry.get(row.provider, row.id).revision }));
    if (!eligible.length) throw Object.assign(new Error('None of the chosen accounts is on. Turn one on in Settings, then wait again.'), { status: 409 });
    if (c.resume) this.end(c, 'replaced');
    const at = this.now();
    const normalizedMode = globalThis.relayRouting.normalizeMode(routing?.mode);
    const savedRouting = normalizedMode ? {
      mode: normalizedMode,
      ...(['light', 'standard', 'deep'].includes(routing.tier) ? { tier: routing.tier } : {}),
      ...(typeof routing.reason === 'string' && routing.reason ? { reason: routing.reason } : {}),
      ...(routing.assessment ? { assessment: routing.assessment } : {}),
      ...(routing.escalation ? { escalation: routing.escalation } : {}),
    } : null;
    const resume = { id: randomUUID(), createdAt: new Date(at).toISOString(), expiresAt: new Date(at + RESUME_EXPIRES_MS).toISOString(), providers: chosen, execution, selection: { provider: c.lastRun.provider, account: stoppedOn, model: c.lastRun.model, effort: c.lastRun.effort ?? null }, accounts: eligible, delegated, mode, approvalPolicy, billingConfirmed: billingConfirmed === true, attempts: c.resumeAttempts || 0, ...(limited.length ? { limited } : {}), ...(requireQuota ? { requireQuota: true } : {}), ...(savedRouting ? { routing: savedRouting } : {}), ...(usedUp.length ? { usedUp: usedUp.slice(0, 20).map(({ provider, model }) => ({ provider, model })) } : {}) };
    this.broker.record(c, { type: 'resume', resume });
    this.status.delete(c.id);
    this.arm(); this.tick();
    return this.broker.view(c);
  }

  cancel(c) { if (c.resume) this.end(c, 'cancelled'); return this.broker.view(c); }

  end(c, outcome, details = {}) {
    if (!c.resume) return;
    this.broker.record(c, { type: 'resume_end', id: c.resume.id, outcome, ...details });
    this.status.delete(c.id);
    this.broker.emit('update', { conversationId: c.id });
    this.arm();
  }

  // What the person sees while waiting: each agent's state, each account's when an agent has several (#186), and the next
  // check. An agent reads as ready when any of its accounts is.
  view(c) {
    const status = this.status.get(c.id);
    if (!status) return { agents: {}, accountStates: [], nextCheckAt: null };
    const agents = {};
    for (const state of status.agents.values()) {
      const known = agents[state.provider];
      if (!known || state.limited === false && known.limited !== false || known.limited !== false && state.resetsAt && (!known.resetsAt || Date.parse(state.resetsAt) < Date.parse(known.resetsAt))) agents[state.provider] = state;
    }
    return { agents, accountStates: [...status.agents.values()].map(({ provider, account, name, limited, resetsAt, quota }) => ({ provider, account, name, limited, resetsAt: resetsAt || null, ...(quota ? { quota } : {}) })), nextCheckAt: status.nextCheckAt ? new Date(status.nextCheckAt).toISOString() : null };
  }
  // The accounts a wait may continue on, as they are now: one removed, turned off or signed in or out since isn't (#186).
  // A wait saved before accounts were kept continues on the account each agent's next message would use.
  waitAccounts(c, resume) {
    const registry = this.accounts;
    if (!Array.isArray(resume.accounts)) return resume.providers.map(provider => ({ provider, id: provider === resume.selection?.provider ? resume.selection.account || c.lastRun?.accountId || EXISTING : this.accountFor(c, provider), current: true }));
    return resume.accounts.map(row => ({ ...row, current: registry.current({ provider: row.provider, accountId: row.id, revision: row.revision }) }));
  }

  tick() {
    if (this.closed) return Promise.resolve();
    this.checking ||= this.check().finally(() => { this.checking = null; this.arm(); });
    return this.checking;
  }

  async check() {
    for (const c of this.pending()) {
      if (this.closed) return;
      if (this.now() >= Date.parse(c.resume.expiresAt)) {
        this.broker.message(c, 'error', 'Codeshi stopped waiting for a usage limit to reset after a day. Continue when you are ready.');
        this.notify(c, 'expired', 'Stopped waiting for a reset', 'No agent had room within a day. Continue when you are ready.');
        this.end(c, 'expired'); continue;
      }
      if (this.broker.running) continue;
      // Every account it could continue on was removed, turned off or signed in again: it can't continue by itself.
      if (!this.waitAccounts(c, c.resume).some(row => row.current)) {
        this.broker.message(c, 'error', 'The accounts this task was waiting for were removed, turned off, or signed in or out, so Codeshi stopped waiting. Choose an account and continue when you’re ready.');
        this.notify(c, 'failed', 'Stopped waiting for a reset', 'The accounts the task was waiting for changed. Open the workspace to continue.');
        this.end(c, 'failed', { reason: 'accounts changed' }); continue;
      }
      const waitingId = c.resume.id, key = await this.firstReady(c);
      if (key && c.resume?.id === waitingId && !this.broker.running) this.launch(c, key);
    }
  }

  // Model, effort and routing for the agent that resumes the task (#12): a routed task resumed on another agent selects
  // a model and effort matching the task's routed mode and tier instead of falling back to an unrelated manual setting.
  selectionFor(c, resume, provider, modelRows = null) {
    // Another account of the same agent keeps the model, as any other move to another account does (#186).
    const sameProvider = resume.selection?.provider === provider;
    let model = sameProvider ? resume.selection.model : provider === c.provider ? c.model : c.models[provider] || null;
    let effort = sameProvider ? resume.selection.effort : c.efforts[provider]?.[model || 'default'] ?? null;
    let routing = resume.routing ? { ...resume.routing } : null;
    if (resume.routing?.mode) {
      const tier = resume.routing.assessment?.tier || resume.routing.tier || null;
      const baseReason = resume.routing.assessment?.reason || String(resume.routing.reason || '').split(' · ').find(part => part && part !== 'Moved at a handoff') || 'Resumed after limit reset';
      const assessment = ['light', 'standard', 'deep'].includes(tier)
        ? { tier, ...(resume.routing.assessment?.effort ? { effort: resume.routing.assessment.effort } : resume.selection?.effort ? { effort: resume.selection.effort } : {}), reason: baseReason }
        : null;
      const rows = Array.isArray(modelRows) ? modelRows : this.broker.router?.readings?.get(provider)?.models || [];
      if (!sameProvider || !model) {
        const taskId = resume.execution?.taskId || c.lastRun?.taskId || c.lastRun?.id;
        const request = c.messages?.find(m => m.role === 'user' && m.text !== continuationRequest && (m.runId === taskId || c.taskOfRun?.[m.runId] === taskId)) || c.messages?.findLast(m => m.role === 'user' && m.text !== continuationRequest);
        const choice = globalThis.relayRouting.routeTo(provider, rows, {
          text: request?.text || '',
          attachments: request?.attachments?.length || 0,
          needs: globalThis.relayRouting.taskNeeds(request?.attachments),
          mode: resume.routing.mode,
          assessment,
          ...(resume.selection?.effort ? { effort: resume.selection.effort } : {}),
        });
        if (choice) {
          if (choice.model) model = choice.model;
          if (choice.effort) effort = choice.effort;
          routing = {
            mode: choice.mode || resume.routing.mode,
            tier: choice.tier || tier,
            reason: choice.reason || resume.routing.reason || baseReason,
            ...(resume.routing.assessment ? { assessment: resume.routing.assessment } : {}),
            ...(choice.escalation ? { escalation: choice.escalation } : {}),
          };
        }
      }
      if (!effort && tier) {
        effort = resume.routing.mode === 'saver' ? 'low' : resume.routing.mode === 'ultra' ? (tier === 'light' ? 'medium' : 'high') : ({ light: 'low', standard: 'medium', deep: 'high' }[tier] || null);
      }
    }
    return { model, effort, routing };
  }

  async firstReady(c) {
    const resume = c.resume, status = this.status.get(c.id) || { agents: new Map(), checks: new Map(), nextCheckAt: null };
    this.status.set(c.id, status);
    const now = this.now(), registry = this.accounts;
    let ready = null;
    for (const { provider, id: accountId, current } of this.waitAccounts(c, resume)) {
      const key = quotaKey(provider, accountId);
      if (!current) { status.agents.delete(key); status.checks.delete(key); continue; }
      const known = status.agents.get(key), due = status.checks.get(key) ?? 0;
      const stoppedHere = provider === resume.selection?.provider && accountId === (resume.selection?.account || c.lastRun?.accountId || EXISTING);
      let state = known;
      if (!known || now >= due) {
        let modelRows = this.broker.router?.readings?.get(key)?.models || null;
        if (!modelRows?.length && resume.routing?.mode && provider !== resume.selection?.provider) {
          const query = this.models || (this.broker.handoff?.models && this.broker.handoff.models !== listModels ? () => this.broker.handoff.modelRows(provider, 1500, accountId) : null);
          if (query) { try { const res = await query(provider, this.broker.usageOptions(provider, accountId)); modelRows = res?.models || res?.data || res || []; } catch {} }
        }
        const { model, effort, routing } = this.selectionFor(c, resume, provider, modelRows);
        if (!this.broker.execution.allows(c, resume.execution, { action: resume.delegated ? 'wait' : 'manual', provider, model, effort }) || !this.broker.budget.allows(c, provider, model).allowed) continue;
        let usage = null;
        try { usage = await this.usage(provider, this.broker.usageOptions(provider, accountId)); } catch {}
        state = { ...limitState(usage, model), provider, account: accountId, name: registry.displayName(provider, accountId), model, effort, routing, checkedAt: new Date(now).toISOString() };
        if (resume.requireQuota) {
          const quota = globalThis.relayRouting.assessQuota(usage, model, { now, threshold: 95 });
          state.quota = quota.state;
          if (quota.state !== 'ok') state.limited = true;
          // A routed task resumes as any routed task is placed (#12): an agent under its mode's handoff line comes
          // first, judged for continuing the task on the agent that ran it and for a move on any other.
          else if (resume.routing?.mode) state.fits = globalThis.relayRouting.handoffFit(usage, model, { mode: resume.routing.mode, current: stoppedHere, tier: resume.routing.tier || null, usual: usualWindowSpend(c, provider, accountId), activeTasks: this.broker.handoff?.activeTasksOn?.(provider, null, accountId) || 0, now }).fits;
        }
        // A delegated wait on the account that stopped can go on with another of its models once that one has room in
        // every limit that applies to it, before the stopped model's own limit resets (#198): Gemini 4 Argon's weekly
        // limit, say, while the agent's shared five-hour limit has reset.
        if (state.limited === true && resume.delegated && stoppedHere && model) {
          const other = await this.broker.handoff?.sibling?.(c, { provider, account: this.accounts.descriptor(provider, accountId), model, effort, execution: resume.execution, taskId: resume.execution?.taskId || c.lastRun?.taskId || c.lastRun?.id, mode: resume.mode, approvalPolicy: resume.approvalPolicy }, { threshold: 95, usedUp: resume.usedUp || [], action: 'wait' }).catch(() => null);
          if (other && other.quota === 'ok' && (other.billingSource === 'subscription' || resume.billingConfirmed)) {
            const reason = `${other.modelName || other.model} has room while ${model} waits for its limit to reset`;
            const fromName = (await this.broker.handoff?.modelName?.(provider, model, accountId)) || model;
            state = { ...state, limited: false, resetsAt: null, quota: 'ok', model: other.model, effort: other.effort ?? null, sibling: { from: model, fromName, modelName: other.modelName || other.model },
              routing: routing ? { ...routing, reason: [routing.reason, reason].filter(Boolean).join(' · ').slice(0, 300) } : null,
              ...(resume.routing?.mode ? { fits: globalThis.relayRouting.handoffFit(usage, other.model, { mode: resume.routing.mode, current: false, tier: resume.routing.tier || null, usual: usualWindowSpend(c, provider, accountId), activeTasks: this.broker.handoff?.activeTasksOn?.(provider, null, accountId) || 0, now }).fits } : {}) };
          }
        }
        // An account that reports no usage is judged by the limit that stopped it, if it reported one.
        if (state.limited === null && (stoppedHere || resume.limited?.includes(provider))) {
          const reset = stoppedHere && c.lastRun?.provider === provider ? Number(c.lastRun.rateLimit?.resetsAt) * 1000 : NaN;
          state = Number.isFinite(reset) && reset > 0 ? { ...state, limited: now < reset, resetsAt: new Date(reset).toISOString() } : { ...state, limited: now < Date.parse(resume.createdAt) + this.checkMs };
        }
        status.agents.set(key, state);
        const reset = Date.parse(state.resetsAt);
        status.checks.set(key, state.limited && Number.isFinite(reset) && reset > now ? Math.min(reset + 15000, now + this.checkMs) : now + this.checkMs);
      }
      // Past the line still counts when no agent is under it: allowance short of the limit is not unusable.
      if (state.limited !== true && (!ready || state.fits !== false && status.agents.get(ready)?.fits === false)) ready = key;
    }
    status.nextCheckAt = status.checks.size ? Math.min(...status.checks.values()) : now + this.checkMs;
    this.broker.emit('update', { conversationId: c.id });
    return ready;
  }

  launch(c, key) {
    const resume = c.resume, known = this.status.get(c.id)?.agents?.get(key);
    const provider = known?.provider || key.split('@')[0], accountId = known?.account || (key.includes('@') ? key.split('@')[1] : null);
    const { model, effort, routing } = known && 'model' in known ? known : this.selectionFor(c, resume, provider);
    const name = accountId ? this.accounts.displayName(provider, accountId) : names[provider];
    // A yes to charges was for the account that stopped; it doesn't carry to another account or agent (#186).
    const stoppedHere = provider === resume.selection?.provider && (accountId || EXISTING) === (resume.selection?.account || c.lastRun?.accountId || EXISTING);
    try {
      this.broker.execution.assert(c, resume.execution, { action: resume.delegated ? 'wait' : 'manual', provider, model, effort });
      // Another model of the same agent is named, so the move isn't a surprise (#198), and so is another account (#186).
      const sibling = known?.sibling ? { from: modelPhrase(provider, known.sibling.fromName || known.sibling.from), to: modelPhrase(provider, known.sibling.modelName) } : null;
      this.broker.message(c, 'system', sibling ? `${sibling.to} has room, so Codeshi is continuing the task on it while ${sibling.from} waits for its limit to reset.` : `${name} has room again, so Codeshi is continuing the task.`);
      const { runId } = this.broker.start(c, { provider, ...(accountId ? { account: accountId } : {}), mode: resume.mode, approvalPolicy: resume.approvalPolicy, fresh: true, text: continuationRequest, model, effort, ...(routing ? { routing } : {}), billingConfirmed: resume.billingConfirmed && (stoppedHere || !resume.accounts), requestId: `resume-${resume.id}` }, { resume, execution: resume.execution, executionAction: resume.delegated ? 'wait' : 'manual' });
      this.end(c, 'started', { provider, ...(accountId && accountId !== EXISTING ? { account: accountId } : {}), runId });
      this.notify(c, 'started', `Continuing with ${name}`, `${name} has room again, so the unfinished task is continuing.`);
    } catch (error) {
      if (error.status === 409 && this.broker.running) return;
      this.broker.message(c, 'error', `Codeshi could not continue with ${name}: ${error.message}`);
      this.notify(c, 'failed', 'Could not continue the task', error.message);
      this.end(c, 'failed', { provider, reason: String(error.message).slice(0, 500) });
    }
  }

  // A resumed run that reaches another limit waits again while attempts remain. Returns whether it is waiting,
  // so the broker does not also report the run as stopped.
  runEnded(c, run) {
    if (!this.broker.execution.allows(c, run.execution, { action: run.resume?.delegated ? 'wait' : 'manual' }) || !run.resume || run.errorCategory !== 'quota' || (run.resume.attempts || 0) + 1 >= RESUME_ATTEMPTS || Date.parse(run.resume.expiresAt) <= this.now()) return false;
    const provider = names[run.provider] || run.provider;
    const resume = { ...run.resume, id: randomUUID(), attempts: (run.resume.attempts || 0) + 1 };
    this.broker.record(c, { type: 'resume', resume });
    this.notify(c, 'waiting', 'Waiting for another reset', `${provider} reached a limit again. Codeshi will continue when an agent has room.`);
    this.arm();
    return true;
  }

  notify(c, kind, title, body) { this.broker.emit('notify', { conversationId: c.id, kind, title, body }); }

  close() { this.closed = true; if (this.timer) clearInterval(this.timer); this.timer = null; }
}
