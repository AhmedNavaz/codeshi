import { randomUUID } from 'node:crypto';
import { REVIEW_CARD, SplitFinish, applySplitRunRecord } from './split-finish.mjs';

// Flow splitting is disabled: Flow always runs each message as a single turn and never creates Plan cards automatically.
// Plans are created only when the user opens Plan mode and explicitly asks for one. Journal replay helpers and SplitFinish
// remain so older saved conversations still load cleanly.
const fail = (message, status = 409) => Object.assign(new Error(message), { status });
const TIERS = ['light', 'standard', 'deep'];
export const SPLIT_LIMITS = { parts: 4, title: 120, instructions: 4000, group: 60 };
const clip = (value, limit) => { const flat = String(value || '').trim(); return flat.length > limit ? `${flat.slice(0, limit - 1).trimEnd()}…` : flat; };

// What the rater may add to its answer. Every property is required, as structured output asks: no split is an empty list.
export const partsSchema = { type: 'array', items: { type: 'object', additionalProperties: false,
  properties: { title: { type: 'string' }, instructions: { type: 'string' }, tier: { type: 'string', enum: TIERS }, dependsOn: { type: 'array', items: { type: 'integer' } } },
  required: ['title', 'instructions', 'tier', 'dependsOn'] } };
// Guidance kept for schema/parser compatibility; Flow does not ask the rater for parts.
export const splitGuidance = `parts: [] unless the request is standard or deep work with pieces that different agents can take. Then list 2 to ${SPLIT_LIMITS.parts} parts, such as: unrelated fixes or features; layers built in turn (for example a server change, then the screen that uses it); or a hard core plus mechanical pieces (tests, docs, copy, config, wiring) a small model can do. Rate each part on its own so light pieces go to small models and only the hard part to a strong one, and use dependsOn when a part needs another's result. Keep [] for light work, a single bug, a question, a review, a plan request, a follow-up about the last answer, or a change to one file or one function, where a handoff costs more than it saves. Each part has title (short), instructions (self-contained: everything from the request that part needs, as its agent sees nothing else; at most ${SPLIT_LIMITS.instructions} characters), tier (light, standard or deep, as above) and dependsOn (the numbers of earlier parts it needs finished first, starting at 1; empty when it can start at once).`;

// The parts as the rater gave them, or none. A rating is still used when its parts aren't: a list that breaks a rule means
// the request runs as one message, never a split repaired by guessing.
export function readParts(value) {
  if (!Array.isArray(value) || value.length < 2 || value.length > SPLIT_LIMITS.parts) return [];
  const parts = [];
  for (const [index, raw] of value.entries()) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
    const title = typeof raw.title === 'string' ? raw.title.trim() : '', instructions = typeof raw.instructions === 'string' ? raw.instructions.trim() : '';
    if (!title || title.length > SPLIT_LIMITS.title || !instructions || instructions.length > SPLIT_LIMITS.instructions || !TIERS.includes(raw.tier)) return [];
    const dependsOn = Array.isArray(raw.dependsOn) ? raw.dependsOn : [];
    if (dependsOn.some(number => !Number.isSafeInteger(number) || number < 1 || number > index) || new Set(dependsOn).size !== dependsOn.length) return [];
    parts.push({ title, instructions, tier: raw.tier, dependsOn: [...dependsOn] });
  }
  // Parts that all wait for one another in a line, at one size, are one change in steps, which one agent does better in
  // order. A line of different sizes is kept: each step goes to a model of its size.
  if (parts.every((part, index) => index === 0 || part.dependsOn.includes(index)) && new Set(parts.map(part => part.tier)).size === 1) return [];
  return parts;
}

// How the parts run, in words: side by side, one after another, or in steps where some run side by side. A part's step is
// one after the latest step of the parts it waits for. split-progress.js says the same on the page.
export function splitShape(parts) {
  const steps = [];
  for (const part of parts) steps.push(Math.max(0, ...(part.dependsOn || []).map(number => (steps[number - 1] ?? -1) + 1)));
  const sizes = []; for (const step of steps) sizes[step] = (sizes[step] || 0) + 1;
  if (sizes.length === 1) return `${parts.length} parts that run side by side`;
  if (sizes.every(size => size === 1)) return `${parts.length} steps that run one after another`;
  const piece = size => size === 1 ? 'one' : `${size} side by side`;
  return `${parts.length} parts in ${sizes.length} steps: ${sizes.map((size, index) => `${index ? 'then ' : 'first '}${piece(size)}`).join(', ')}`;
}

// The group the parts share on the Plan: the message's first line, made unique among the Plan's open groups.
export function groupName(text, taken = new Set()) {
  const first = String(text || '').trim().split('\n')[0].replace(/\s+/g, ' ');
  const base = clip(first || 'Split request', SPLIT_LIMITS.group - 4);
  if (!taken.has(base)) return base;
  for (let n = 2; n < 100; n++) { const name = `${base} (${n})`; if (!taken.has(name)) return name; }
  return `${base} (${randomUUID().slice(0, 4)})`;
}

// Applying the journal: one proposal is open at a time, and a new message replaces it.
export function applySplitRecord(c, record) {
  if (record.type === 'split_proposal') c.splitProposal = { ...record.proposal, createdAt: record.at };
  if (record.type === 'split_proposal_end' && c.splitProposal?.id === record.id) {
    c.splitHistory = [...(c.splitHistory || []), { id: record.id, outcome: record.outcome, cards: record.cards || [], group: record.group || null, at: record.at }].slice(-20);
    c.splitProposal = null;
  }
  if (record.type === 'split_preference') c.splitPreference = { auto: record.auto === true, at: record.at };
  applySplitRunRecord(c, record);
}

export class FlowSplits {
  constructor(broker) { this.broker = broker; this.acting = new Set(); this.finisher = new SplitFinish(broker); this.finisher.restore(); }

  // Flow never splits messages into parts or creates Plan cards automatically; Plans are created only from Plan mode.
  allowed() {
    return false;
  }

  // What routing would pick for each part now, from the same readings as the message. Each part is chosen again when it
  // starts, as any Auto card is, so this is what you're shown, not a promise.
  preview(c, input, parts, candidates, routingMode) {
    const allowApi = c.routing?.allowApi === true || input.routing?.allowApi === true;
    return parts.map(part => {
      const choice = globalThis.relayRouting.route({ text: part.instructions, assessment: { tier: part.tier, effort: { light: 'low', standard: 'medium', deep: 'high' }[part.tier], reason: 'a part of a split request' }, mode: routingMode, candidates, allowApi, habits: this.broker.usageHabits?.() || null });
      if (choice.error) return { error: clip(choice.error, 300) };
      const row = candidates.find(item => item.provider === choice.provider);
      return { provider: choice.provider, model: choice.model || null, modelName: choice.modelName || null, effort: choice.effort || null, billing: row?.billingSource || 'unknown', quota: choice.quota?.state || 'unknown' };
    });
  }

  // Saves the proposal. Nothing is started, so a restart finds it waiting for you.
  propose(c, input, { taskId, execution, assessment, parts, picks, routingMode }) {
    const { parts: _, ...rating } = assessment;
    const id = randomUUID();
    const request = { text: input.text, provider: input.provider || null, mode: input.mode, approvalPolicy: input.approvalPolicy, billingConfirmed: input.billingConfirmed === true, routing: { mode: routingMode, ...(input.routing?.allowApi === true ? { allowApi: true } : {}) } };
    const proposal = { id, requestId: input.requestId, taskId, execution, assessment: rating, routingMode, request, parts: parts.map((part, index) => ({ ...part, pick: picks[index] })) };
    this.broker.record(c, { type: 'split_proposal', proposal });
    return proposal;
  }

  // Automatic splitting from Flow is disabled.
  automatic() {
    return false;
  }

  prefer(c, { auto } = {}) {
    if (typeof auto !== 'boolean') throw fail('Choose whether Flow splits without asking.', 400);
    this.broker.record(c, { type: 'split_preference', auto });
    this.broker.emit('update', { conversationId: c.id });
    return this.broker.view(c);
  }

  // Legacy proposals saved before Flow splitting was turned off can still be dismissed or run as one message,
  // but never turned into Plan cards.
  async act(c, { id, action } = {}) {
    const proposal = c.splitProposal;
    if (!proposal || proposal.id !== id) throw fail('This suggestion is no longer open. Send the message again.');
    if (!['tasks', 'one', 'dismiss'].includes(action)) throw fail('Run the parts as tasks, do it as one, or dismiss it.', 400);
    if (action === 'tasks') throw fail('Flow does not split messages into Plan cards. Open the Plan view to create a plan.', 409);
    if (this.acting.has(c.id)) throw fail('Wait for the last answer to finish.');
    this.acting.add(c.id);
    try {
      if (action === 'dismiss') { this.broker.record(c, { type: 'split_proposal_end', id, outcome: 'dismissed' }); this.broker.emit('update', { conversationId: c.id }); return { view: this.broker.view(c), text: proposal.request.text }; }
      return await this.asOne(c, proposal);
    } finally { this.acting.delete(c.id); }
  }

  // The message runs as it would have, with the rating it already has, so nothing is rated twice.
  async asOne(c, proposal) {
    const broker = this.broker;
    if (broker.running) throw fail('An assistant is already working in this workspace. Wait for it, or stop it, then try again.');
    broker.record(c, { type: 'split_proposal_end', id: proposal.id, outcome: 'one' });
    const input = { ...proposal.request, requestId: `split-${proposal.id}`, executionRevision: broker.execution.defaults(c).revision, splitOf: proposal.id };
    const accepted = await broker.dispatch(c, input, { splitRating: proposal.assessment, ...(broker.execution.current(c, proposal.taskId) ? { execution: broker.execution.token(c, proposal.taskId) } : {}) });
    return { view: broker.view(c), accepted };
  }

  // Kept inert so no code path creates Plan cards from a Flow split.
  asTasks() {
    throw fail('Flow does not split messages into Plan cards. Open the Plan view to create a plan.', 409);
  }
}
