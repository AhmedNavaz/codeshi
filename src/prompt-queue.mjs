import { createHash, randomUUID } from 'node:crypto';
import { routingNote } from './broker.mjs';
import { openPlan } from './orchestration.mjs';
import { isAntigravityACP } from './antigravity.mjs';
import { resolveBinary } from './resolve-binary.mjs';
import { EXISTING } from './account-registry.mjs';

// Prompts queued for a workspace (#32). They run one after another: each with the agent, model, effort, access and
// permission setting chosen when it was queued, never more. A run that reaches a usage limit waits for a reset and
// the queue carries on; any other stop pauses the queue, as does a restart, so queued work never continues blindly.
// The queue lives in the conversation journal, so it survives restarts and runs while the window is closed.
//
// A handoff moves the prompts queued for the agent that ran out to the agent that took over (#93). A moved prompt keeps
// its access and permission setting and takes the new agent's model and effort. Only what the person was shown moves: each
// prompt is matched by a digest of what it was when the offer was made, so one that changed since stays where it is.
//
// A prompt also keeps the account it was accepted for (#186). One you chose an account for stays on it; any other follows
// a move to another account of the same agent when that move covers it, and otherwise runs on the account it was queued for.
export const QUEUE_LIMIT = 20;
const queueDigest = item => createHash('sha256').update(JSON.stringify([item.id, item.text, item.provider, item.model, item.effort, item.mode, item.approvalPolicy, item.attachments, item.billingConfirmed, item.routing || null, item.execution || null, ...(item.account ? [item.account, item.accountPinned === true] : [])])).digest('hex').slice(0, 24);
const accountOf = item => item.account || EXISTING;

export class PromptQueue {
  constructor(broker) { this.broker = broker; this.closed = false; this.held = new Set(); }

  // Work queued when the app last closed waits for the person to resume it.
  restore() {
    for (const c of this.broker.conversations.values()) {
      // A prompt whose run was saved before the restart may have reached its agent, and nobody can say. It is never sent
      // again by itself, and saying so leaves the choice with the person (#93).
      for (const item of [...c.queue]) {
        const sent = c.requests[`queue-${item.id}`];
        if (!sent) continue;
        this.broker.record(c, { type: 'queue_started', id: item.id, runId: sent.runId, uncertain: true });
        this.broker.message(c, 'system', `A queued prompt was being sent when Codeshi stopped, so it wasn't sent again: “${item.text.slice(0, 80)}”. Check its run before sending it yourself.`, item.provider);
      }
      if (c.queue.length && !c.queuePaused) this.pause(c, 'Codeshi restarted while prompts were queued.');
    }
  }

  // proceedTried: the queue already had your go-ahead to spend remaining allowance, so offering it again can't help.
  pause(c, reason, { proceedTried = false } = {}) {
    this.broker.record(c, { type: 'queue_pause', reason: String(reason).slice(0, 300), ...(proceedTried ? { proceedTried: true } : {}) });
    this.broker.emit('update', { conversationId: c.id });
  }

  // Resuming is the person's go-ahead for the queue as it stands now. A prompt whose task changed while it waited (a
  // take over, say) takes the task's current revision instead of failing forever on the old one, and one whose task no
  // longer allows routing runs with the agent and model its row shows, as a manual prompt.
  reauthorize(c) {
    const execution = this.broker.execution;
    for (const item of c.queue) {
      const policy = item.execution && execution.current(c, item.execution.taskId);
      if (!policy || policy.revision === item.execution.revision) continue;
      this.broker.record(c, { type: 'queue_execution', id: item.id, execution: execution.token(c, policy.taskId) });
      if (item.routing && !policy.automation.routing) this.broker.record(c, { type: 'queue_update', id: item.id, clearRouting: true });
    }
  }

  item(c, id) {
    const item = c.queue.find(entry => entry.id === id);
    if (!item) throw Object.assign(new Error('This queued prompt has already started or been removed.'), { status: 409 });
    return item;
  }

  // author: a teammate's message from Share live (#24), set only by Codeshi itself, never taken from a request body.
  act(c, input = {}, { author = null } = {}) {
    const broker = this.broker, action = input.action;
    if (action === 'add') {
      if (c.queue.length >= QUEUE_LIMIT) throw Object.assign(new Error(`A workspace can queue up to ${QUEUE_LIMIT} prompts.`), { status: 409 });
      const text = typeof input.text === 'string' ? input.text.trim() : '';
      if (!text || text.length > 100000) throw Object.assign(new Error('Enter a message between 1 and 100,000 characters.'), { status: 400 });
      const provider = input.provider || c.provider, mode = input.mode || c.mode, approvalPolicy = input.approvalPolicy || c.approvalPolicy || 'ask';
      const model = input.model || null, effort = input.effort || null, attachments = Array.isArray(input.attachments) ? input.attachments : [];
      broker.checkRunSettings(provider, mode, approvalPolicy);
      broker.validateSelection(model, 'auto', effort);
      broker.attachments.select(attachments);
      const routing = routingNote(input.routing);
      // A routed prompt has no agent yet, so routing chooses its account when it runs.
      const chosen = typeof input.account === 'string' && input.account ? input.account : null, account = routing ? null : broker.accountFor(c, provider, chosen);
      broker.execution.expect(broker.execution.defaults(c).revision, input.executionRevision);
      const taskId = randomUUID(); broker.execution.ensure(c, taskId, { requestId: input.requestId });
      const execution = broker.execution.token(c, taskId);
      // A routed item has no agent or model yet; they are checked against the task's limits once routing chooses them.
      broker.execution.assert(c, execution, routing ? { action: 'routing' } : { action: 'manual', provider, model, effort });
      const requestId = typeof input.requestId === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(input.requestId) ? input.requestId : null;
      broker.record(c, { type: 'queue_add', item: { id: randomUUID(), ...(requestId ? { requestId } : {}), execution, text, provider, ...(account ? { account, ...(chosen ? { accountPinned: true } : {}) } : {}), model, effort, mode, approvalPolicy, attachments, billingConfirmed: input.billingConfirmed === true, ...(routing ? { routing } : {}), ...(author ? { author } : {}), createdAt: new Date().toISOString() } });
    } else if (action === 'update') {
      const item = this.item(c, input.id);
      const text = typeof input.text === 'string' ? input.text.trim() : item.text;
      if (!text || text.length > 100000) throw Object.assign(new Error('Enter a message between 1 and 100,000 characters.'), { status: 400 });
      const provider = input.provider && broker.availableProviders().includes(input.provider) ? input.provider : item.provider;
      const model = input.model !== undefined ? (input.model || null) : (provider !== item.provider ? null : item.model);
      const effort = input.effort !== undefined ? (input.effort || null) : (provider !== item.provider ? null : item.effort);
      broker.checkRunSettings(provider, item.mode, item.approvalPolicy);
      broker.validateSelection(model, 'auto', effort);
      const clearRouting = Boolean(item.routing && (input.clearRouting || (input.model !== undefined && input.model !== item.model) || provider !== item.provider));
      if (clearRouting && item.execution) {
        const previous = broker.execution.current(c, item.execution.taskId);
        if (previous) broker.record(c, { type: 'execution_policy', policy: { ...previous, mode: 'normal', automation: Object.fromEntries(Object.keys(previous.automation).map(action => [action, false])), revision: previous.revision + 1, authorization: { source: 'explicit-queue-selection', at: new Date().toISOString() } } });
        broker.record(c, { type: 'queue_execution', id: item.id, execution: broker.execution.token(c, item.execution.taskId) });
      }
      broker.record(c, { type: 'queue_update', id: input.id, text, ...(input.provider !== undefined && input.provider !== item.provider ? { provider, account: broker.accountFor(c, provider) } : {}), ...(input.model !== undefined || provider !== item.provider ? { model } : {}), ...(input.effort !== undefined || provider !== item.provider ? { effort } : {}), ...(clearRouting ? { clearRouting: true } : {}) });
    } else if (action === 'switch_provider') {
      const item = this.item(c, input.id);
      const targetProvider = input.provider;
      if (!broker.availableProviders().includes(targetProvider)) throw Object.assign(new Error(`Provider ${targetProvider} is not available.`), { status: 400 });
      broker.checkRunSettings(targetProvider, item.mode, item.approvalPolicy);
      if (item.execution) {
        const previous = broker.execution.current(c, item.execution.taskId);
        if (previous) broker.record(c, { type: 'execution_policy', policy: { ...previous, mode: 'normal', automation: Object.fromEntries(Object.keys(previous.automation).map(action => [action, false])), revision: previous.revision + 1, authorization: { source: 'explicit-queue-selection', at: new Date().toISOString() } } });
        broker.record(c, { type: 'queue_execution', id: item.id, execution: broker.execution.token(c, item.execution.taskId) });
      }
      broker.record(c, { type: 'queue_update', id: item.id, provider: targetProvider, account: broker.accountFor(c, targetProvider), model: null, effort: null, clearRouting: true });
      if (c.queuePaused) broker.record(c, { type: 'queue_resume' });
    } else if (action === 'move') {
      this.item(c, input.id);
      const index = Number(input.index);
      if (!Number.isInteger(index) || index < 0 || index >= c.queue.length) throw Object.assign(new Error('Choose a position in the queue.'), { status: 400 });
      broker.record(c, { type: 'queue_move', id: input.id, index });
    } else if (action === 'remove') {
      this.item(c, input.id);
      broker.record(c, { type: 'queue_remove', id: input.id });
    } else if (action === 'pause') {
      if (!c.queuePaused) this.pause(c, 'You paused the queue.');
    } else if (action === 'resume') {
      if (c.queuePaused) { this.reauthorize(c); broker.record(c, { type: 'queue_resume', ...(input.proceedWithNearQuota ? { proceedWithNearQuota: true } : {}) }); }
    } else throw Object.assign(new Error('Choose add, update, move, remove, pause, resume or switch_provider.'), { status: 400 });
    // An open handoff offer keeps saying what would really move: to another agent, to another account of the agent, or
    // nothing for another model.
    const offer = c.handoffOffer;
    if (offer) offer.queue = offer.to.provider !== offer.from.provider ? this.cover(c, offer.from.provider, offer.to) : (offer.to.account?.id || EXISTING) !== (offer.from.account?.id || EXISTING) ? this.coverAccount(c, offer.from.provider, offer.from.account?.id || EXISTING, offer.to) : null;
    broker.emit('update', { conversationId: c.id });
    this.tick(c);
    return broker.view(c);
  }

  // Starts the next prompt when the workspace is free: nothing running, no wait for a reset, and the queue not paused.
  async tick(c) {
    const broker = this.broker;
    // An open plan holds the queue until it is approved or put away (#12); a message sent by hand still goes ahead.
    // Every task slot taken (by a split's parts, say) holds the queue too; src/task-coordinator.mjs ticks it when one frees.
    if (this.closed || !c.queue.length || c.queuePaused || broker.running || broker.tasks?.full?.(c) || c.resume || this.held.has(c.id) || openPlan(c) || c.runs.some(run => ['building', 'reviewing'].includes(run.automaticReview?.status))) return;
    const item = c.queue[0];
    const digest = queueDigest(item);
    this.held.add(c.id);
    const proceedWithNearQuota = Boolean(c.queueResumeProceed || item.proceedWithNearQuota);
    try {
      // The account it was accepted for. One you chose stays chosen, so the prompt waits if it is off or gone; any other
      // falls back to the conversation's account for the agent.
      const account = item.routing ? null : item.accountPinned ? item.account : item.account && broker.accounts.get(item.provider, item.account)?.enabled ? item.account : null;
      const input = { text: item.text, provider: item.provider, ...(account ? { account } : {}), model: item.model, effort: item.effort, mode: item.mode, approvalPolicy: item.approvalPolicy, attachments: item.attachments, billingConfirmed: item.billingConfirmed, routing: item.routing || null, proceedWithNearQuota, requestId: `queue-${item.id}` };
      const options = { execution: item.execution, queued: item.id, proceedWithNearQuota, ...(item.author ? { author: item.author } : {}), verifyExecution: () => { const current = c.queue.find(row => row.id === item.id); if (c.queuePaused || current && queueDigest(current) !== digest || !current && !c.requests[`queue-${item.id}`]) throw Object.assign(new Error('The queue changed or was paused before the provider started.'), { status: 409 }); }, verifyRouting: () => { const current = c.queue.find(row => row.id === item.id); if (c.queuePaused || !current || queueDigest(current) !== digest) throw Object.assign(new Error('The queued prompt changed or the queue was paused during assessment.'), { status: 409 }); } };
      const { runId } = item.routing ? await broker.dispatch(c, input, options) : broker.start(c, input, options);
      broker.record(c, { type: 'queue_started', id: item.id, runId });
      broker.emit('update', { conversationId: c.id });
    } catch (error) {
      if (error.status === 409 && broker.running) return;
      this.pause(c, `The next prompt could not start: ${error.message}`, { proceedTried: proceedWithNearQuota });
      broker.emit('notify', { conversationId: c.id, kind: 'stopped', title: 'Queue paused', body: 'The next queued prompt could not start. Open the workspace to see why.' });
    } finally { this.held.delete(c.id); }
  }

  // After a run: carry on when it finished, wait for a reset when it reached a limit, and pause otherwise.
  runEnded(c, run, status) {
    // A handoff stops a run on purpose and continues the task, so the queue waits for that run instead of pausing.
    // A planning run carries on like any other once its plan has landed, and never waits for a reset with planning's
    // read-only access: continuing it after a reset would no longer be planning.
    if (run.review || run.handoff || !c.queue.length || c.queuePaused) return;
    if (status === 'complete') { setTimeout(() => this.tick(c), 0); return; }
    if (run.errorCategory === 'quota' && !run.orchestrate) {
      if (!c.resume) {
        try { this.broker.resume.schedule(c, { providers: this.broker.execution.allows(c, run.execution, { action: 'wait' }) ? this.broker.availableProviders() : [run.provider], execution: run.execution, mode: run.mode, approvalPolicy: run.approvalPolicy, billingConfirmed: run.billingConfirmed === true }); }
        catch (error) { this.pause(c, `Waiting for a reset could not start: ${error.message}`); }
      }
      return;
    }
    this.pause(c, run.budgetStop ? run.budgetStop.message : run.stopped ? 'You stopped the run.' : run.orchestrate && run.errorCategory === 'quota' ? 'Planning reached the agent’s usage limit.' : 'The last run did not finish.');
  }

  // Which prompts a handoff from one agent to another would move, for the offer to name. Prompts for other agents aren't
  // part of it, and neither is one the destination can't run with its access unchanged, which stays and is counted.
  cover(c, from, to) {
    const items = [];
    let stays = 0;
    for (const item of c.queue) {
      if (item.provider !== from) continue;
      if (this.canRun(to.provider, item)) items.push({ id: item.id, digest: queueDigest(item) });
      else stays++;
    }
    if (!items.length && !stays) return null;
    return { count: items.length, stays, items, billingRequired: to.billingSource !== 'subscription' && items.length > 0, digest: createHash('sha256').update(JSON.stringify(items)).digest('hex').slice(0, 24) };
  }
  canRun(provider, item) {
    try { this.broker.checkRunSettings(provider, item.mode, item.approvalPolicy); } catch { return false; }
    if (provider !== 'gemini' || item.mode !== 'read') return true;
    return !isAntigravityACP(resolveBinary('gemini', { override: this.broker.configuredBins.gemini, googleRoot: this.broker.googleRoot }));
  }

  // Moves prompts to the agent that took over, in one record. `covered` is what the person accepted; without it (a handoff
  // already allowed in advance) it is everything queued for that agent right now. An earlier confirmation of charges was
  // for the old agent, so it never carries over: a destination billed per use needs the person's own yes for these prompts.
  // `choose` picks a routed prompt's model again for the new agent.
  async move(c, { from, to, covered = null, billingConfirmed = false, choose = null, verifyExecution = () => {} }) {
    const charged = to.billingSource !== 'subscription';
    this.held.add(c.id);
    try {
      verifyExecution();
      const wanted = (covered || this.cover(c, from, to)?.items || []);
      const routed = new Map();
      if (choose && !(charged && !billingConfirmed)) for (const entry of wanted) {
        const item = c.queue.find(row => row.id === entry.id);
        if (item?.routing && this.broker.execution.allows(c, item.execution, { action: 'routing' })) routed.set(item.id, await choose(item));
      }
      verifyExecution();
      // Nothing is awaited from here until the move is saved, so what's checked is what moves.
      const moves = [], changed = [], stayed = [];
      for (const entry of wanted) {
        const item = c.queue.find(row => row.id === entry.id);
        if (!item) continue;
        if (!this.broker.execution.allows(c, item.execution, { action: covered ? 'manual' : 'handoff', provider: to.provider, model: routed.get(item.id)?.model ?? to.model, effort: routed.get(item.id)?.effort ?? c.efforts[to.provider]?.[to.model || 'default'] ?? null })) { changed.push(item.id); continue; }
        if (item.provider !== from || queueDigest(item) !== entry.digest || !this.canRun(to.provider, item)) { changed.push(item.id); continue; }
        if (charged && !billingConfirmed) { stayed.push(item.id); continue; }
        const choice = routed.get(item.id);
        moves.push({ id: item.id, provider: to.provider, account: to.account?.id || null, accountPinned: false, model: choice ? choice.model : to.model ?? null, effort: choice ? choice.effort : c.efforts[to.provider]?.[to.model || 'default'] ?? null, billingConfirmed: charged, movedFrom: from,
          ...(item.routing ? { routing: (({ escalation, ...note }) => ({ ...note, ...(choice ? { tier: choice.tier || note.tier, reason: `Moved at a handoff · ${choice.reason || note.reason}`.slice(0, 300), ...(choice.escalation ? { escalation: choice.escalation } : {}) } : { reason: 'Moved at a handoff' }) }))(item.routing) } : {}) });
      }
      if (moves.length) this.broker.record(c, { type: 'queue_moved', from, to: to.provider, moves });
      return { moved: moves.length, changed: changed.length, stayed: stayed.length };
    } finally { this.held.delete(c.id); }
  }

  // Which prompts a move to another account of the same agent would take (#186): the ones queued for the account it leaves.
  // A prompt you chose that account for stays on it and is counted; a routed one is routed again when it runs.
  coverAccount(c, provider, from, to) {
    const items = [];
    let stays = 0;
    for (const item of c.queue) {
      if (item.provider !== provider || item.routing || accountOf(item) !== from) continue;
      if (item.accountPinned) { stays++; continue; }
      items.push({ id: item.id, digest: queueDigest(item) });
    }
    if (!items.length && !stays) return null;
    return { count: items.length, stays, items, billingRequired: to.billingSource !== 'subscription' && items.length > 0, digest: createHash('sha256').update(JSON.stringify(items)).digest('hex').slice(0, 24) };
  }
  // Moves them, in one record, each once and in order. A yes to charges for the old account never carries over.
  async moveAccount(c, { provider, from, to, covered = null, billingConfirmed = false, verifyExecution = () => {} }) {
    const charged = to.billingSource !== 'subscription';
    this.held.add(c.id);
    try {
      verifyExecution();
      const wanted = covered || this.coverAccount(c, provider, from, to)?.items || [];
      const moves = [], changed = [], stayed = [];
      for (const entry of wanted) {
        const item = c.queue.find(row => row.id === entry.id);
        if (!item) continue;
        if (item.provider !== provider || accountOf(item) !== from || item.accountPinned || queueDigest(item) !== entry.digest || !this.broker.execution.allows(c, item.execution, { action: covered ? 'manual' : 'handoff', provider, model: item.model, effort: item.effort })) { changed.push(item.id); continue; }
        if (charged && !billingConfirmed) { stayed.push(item.id); continue; }
        moves.push({ id: item.id, account: to.account.id, billingConfirmed: charged, movedFromAccount: from });
      }
      if (moves.length) this.broker.record(c, { type: 'queue_moved', from: provider, to: provider, moves });
      return { moved: moves.length, changed: changed.length, stayed: stayed.length };
    } finally { this.held.delete(c.id); }
  }

  close() { this.closed = true; }
}
