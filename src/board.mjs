import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { ARTIFACT_KINDS, DESIGN_ROLE_NOTE, SPECIALIST_ROLES, folderRule, invalidatedDownstream, parsePlan, parseSuggest, planJson, planLimits, planningMethod, planningRequest, planQuestions, reviewDraft, upstreamLines } from './orchestration.mjs';
import { attachmentLimits } from './attachments.mjs';
import { runSteps } from './recap.mjs';
import { Subtasks, splitCardsRequest, parseSplitCards } from './subtasks.mjs';
import { FINAL_REVIEW_NOTE, PlanReviews, REVIEW_ROLES, reviewHolds, verdictRequest, withFinalReview } from './plan-review.mjs';
import { ignoredPaths, ownCheck } from './task-isolation.mjs';
import { TOOK_OVER, taskFilePath } from './task-coordinator.mjs';
import { noteActivity } from './activity.mjs';

// The task board (#132, first stage): cards you write, sort and run by hand. Cards are records in the workspace chat's
// journal, beside the tasks they start, so they live in Codeshi's data and a crash finds them as they were. Running a card
// starts an ordinary task (#88) with the card's own agent under a Normal policy. From then on the task decides where the card
// is: working puts it in Doing, finishing in Review, and stopping or failing back in Ready with the reason. A finished card
// whose copy you discard stays in Review with its answer: you accept it without the changes, or send it back.
// Only you move a card to Done. Schedules live in src/schedules.mjs; Flow choosing cards from the backlog comes later.
// One Plan (#162): the board is the Plan. A card also carries what an Orchestrate step had (a group, a role, the result it
// should produce, an acceptance check, the files it expects to change, a size, and Auto), and a plan an agent drafts
// arrives as draft cards that you edit, accept or discard. Cards run the way plan steps did: each finished card is tested
// before the cards that wait for it start, and each card is briefed, when it starts, from what earlier cards actually did.
const fail = (message, status = 409) => Object.assign(new Error(message), { status });
export const COLUMNS = ['backlog', 'ready', 'doing', 'review', 'done'];
const PROVIDERS = ['codex', 'claude', 'gemini'], TIERS = ['light', 'standard', 'deep'], ROUTING_MODES = ['saver', 'smart', 'ultra'];
export const LIMITS = { cards: 300, title: 200, notes: 20000, checks: 20, check: 300, dependsOn: 20, reason: 500, summary: 600, labels: 8, label: 32, comments: 100, comment: 4000, promptComments: 8000, group: 60, files: 12, path: 300, goal: 4000 };
const ARTIFACT_NAME = { contract: 'Contract', schema: 'Schema', diff: 'Changes', test_evidence: 'Test evidence', findings: 'Findings', design: 'Design notes' };
// Tasks that can't change any more, and the ones whose changes are already in the folder.
const ENDED = new Set(['integrated', 'kept', 'discarded', 'cancelled']);
const LIVE = new Set(['waiting', 'running']);
const COLUMN_NAME = { backlog: 'Backlog', ready: 'Ready', doing: 'Doing', review: 'Review', done: 'Done' };
export const ASK_NOTE = 'Sent from the Plan’s Ask mode, which answers questions about the Plan and its cards. Reply in plain prose, whatever earlier replies in this conversation looked like: not a draft plan, card list or JSON. A reply here can’t add, change or remove cards. If the message asks for that, say so in a sentence and suggest switching the message box to Draft cards, which drafts cards for the person to accept.';
// One limit for Flow's Run Ready (#132): working minutes, new tokens and API spend for the whole run, each a positive
// number or null for none. All three empty is allowed and said plainly on the Plan: the run is then bounded by its cards.
const SHARED = ['maxWorkingMinutes', 'maxTokens', 'maxSpendUSD'];
export function sharedLimits(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw fail('Give the run’s limit as minutes, tokens and spend.', 400);
  const out = {};
  for (const key of SHARED) {
    const value = input[key] ?? null;
    if (value !== null && (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 1e9)) throw fail('The run’s limits must be positive numbers, or empty for no limit.', 400);
    out[key] = value;
  }
  return out;
}
const text = (value, limit, name, required = false) => {
  if (value === undefined || value === null) { if (required) throw fail(`Give the card a ${name}.`, 400); return ''; }
  if (typeof value !== 'string') throw fail(`The card’s ${name} must be text.`, 400);
  const trimmed = value.trim();
  if (required && !trimmed) throw fail(`Give the card a ${name}.`, 400);
  if (trimmed.length > limit) throw fail(`A card’s ${name} can be up to ${limit.toLocaleString('en-US')} characters.`, 400);
  return trimmed;
};
// Where a card sits on the canvas (#97): whole pixels, within a generous square. Only the canvas reads it.
const REACH = 100000;
const position = at => {
  if (!at || typeof at !== 'object' || !Number.isFinite(at.x) || !Number.isFinite(at.y)) throw fail('A card’s place on the canvas needs an x and a y.', 400);
  const keep = value => Math.max(-REACH, Math.min(REACH, Math.round(value)));
  return { x: keep(at.x), y: keep(at.y) };
};
// Labels (#97): short names to sort cards by, each once whatever its case, in the order given.
const labelList = value => {
  if (!Array.isArray(value)) throw fail('A card’s labels must be a list.', 400);
  const out = [], seen = new Set();
  for (const item of value) {
    if (typeof item !== 'string') throw fail('Each label must be text.', 400);
    const name = item.replace(/\s+/g, ' ').trim();
    if (!name || seen.has(name.toLowerCase())) continue;
    if (name.length > LIMITS.label) throw fail(`A label can be up to ${LIMITS.label} characters.`, 400);
    seen.add(name.toLowerCase()); out.push(name);
  }
  if (out.length > LIMITS.labels) throw fail(`A card can have up to ${LIMITS.labels} labels.`, 400);
  return out;
};
// Mermaid reads quotes and angle brackets in a label as its own syntax; these are its entity codes.
const label = value => String(value).replace(/\s+/g, ' ').replace(/[#"<>]/g, char => ({ '#': '#35;', '"': '#quot;', '<': '#lt;', '>': '#gt;' })[char]);
// Who wrote a comment, as the export names them.
// Who did a card's run, for the export (#97): “Codex (gpt-6.1-sol), then Claude after a handoff”.
const BECAUSE = { handoff: ' after a handoff', model: ' after a model switch', retry: ' on a retry', 'follow-up': ' for a follow-up', repair: ' for a repair' };
export const workedBy = list => list.map((item, index) => {
  const name = `${item.provider[0].toUpperCase()}${item.provider.slice(1)}${item.model ? ` (${item.model}${item.effort ? `, ${item.effort}` : ''})` : ''}`;
  return index ? `then ${name}${BECAUSE[item.why] || ''}` : name;
}).join(', ');
const author = by => by?.kind === 'agent' ? [by.provider, by.model].filter(Boolean).join(' ') || 'An agent' : by?.kind === 'guest' ? `${by.name || 'A guest'} (guest)` : 'You';
const clip = (value, limit) => { const line = String(value || '').trim(); return line.length > limit ? `${line.slice(0, limit - 1).trimEnd()}…` : line; };

// What a card's report says the Plan should change, under its “Plan changes” heading, or '' when it has none. A card's
// agent is asked to add it only when what it found means other cards should change; Codeshi then updates the Plan from
// the card by itself (Board.noticeChanges). A section that only says nothing needs to change counts as none.
// Follow-ups to the card's own work stay with the card: done, or asked in its task, never drafted as new cards.
export const PLAN_CHANGES_REQUEST = 'If what you found means other cards on the Plan should change (separate work no card covers, a card that is wrong or no longer needed, or an order that no longer fits), add a heading “Plan changes” near the end and list each change on its own line, naming the cards. Leave it out when the Plan fits as it is. Codeshi drafts those changes for the person to accept. Follow-ups to this card’s own work aren’t Plan changes: do the small ones yourself, and ask about the rest under “Questions for you”. The person answers in this card’s task, and you carry on there.';
// Comments an agent leaves on the cards after its own (#97): something whoever does one of them should know that doesn't
// change what it is, under their own heading in the card's report or a later reply in its task. Each becomes that agent's
// comment on the card it names (Board.noticeComments), and reaches the agent doing that card only once you accept it.
export const AGENT_COMMENTS = { perRun: 5, text: 1000, prompt: 4000, named: 12 };
export const commentsRequest = titles => `Other agents do the cards after this one: ${titles}. If you learned something whoever does one of them should know, and it doesn’t change what that card is (a name you chose, a catch you hit, a decision you made), add a heading “Comments for other cards” and put each on its own line as: - “Card title”: the comment. Codeshi adds it to that card for the person to read.`;
// The comments under a reply's “Comments for other cards” heading, as written: one per list item, with the lines that
// continue it. [] when there's no such section, or it only says there are none.
export function commentItems(reply) {
  const lines = String(reply || '').slice(-60000).split('\n');
  const heading = /^\s*(?:#{1,6}\s*)?(?:\*\*|__)?\s*comments\s+(?:for|on)\s+(?:the\s+)?(?:other|later|next)\s+cards\s*(?:\*\*|__)?\s*:?\s*(?:\*\*|__)?\s*(.*)$/i;
  const start = lines.findLastIndex(line => heading.test(line));
  if (start < 0) return [];
  const items = [], rest = heading.exec(lines[start])[1].replace(/^\s*(?:[-*+•]|\d+[.)])\s+/, '').trim();
  if (rest) items.push(rest);
  let gap = false;
  for (const line of lines.slice(start + 1)) {
    // The next heading, a bold line on its own, a code block, or the questions' or Plan changes' label ends it.
    if (/^\s*#{1,6}\s/.test(line) || /^\s*(?:\*\*|__)[^*_]+(?:\*\*|__)\s*:?\s*$/.test(line) || /^\s*```/.test(line) || /^\s*(?:\*\*|__)?\s*(?:questions for you|plan changes)\s*(?:\*\*|__)?\s*(?::|$)/i.test(line)) break;
    const item = /^\s*(?:[-*+•]|\d+[.)])\s+(.*\S)\s*$/.exec(line);
    if (item) { items.push(item[1]); gap = false; continue; }
    if (!line.trim()) { gap = true; continue; }
    // A line that carries on the comment above it; after a blank line, only an indented one does.
    if (items.length && (!gap || /^\s/.test(line))) { items[items.length - 1] += `\n${line.trim()}`; continue; }
    if (!items.length && !gap) { items.push(line.trim()); continue; }
    break;
  }
  const nothing = /^(?:\*\*|__)?\s*(?:none|no(?:ne)?\s+(?:other\s+)?comments?|n\/a|nothing(?:\s+to\s+(?:add|say))?)\s*(?:\*\*|__)?\s*(?:[.!]|$)/i;
  return items.length === 1 && nothing.test(items[0]) ? [] : items;
}
// The questions a reply ends with for the person, under a heading such as “Questions for you”, or a last paragraph made
// only of questions; [] when it asks nothing. The Plan shows them on the card, with a box that answers in its task.
export function openQuestions(reply) {
  const lines = String(reply || '').slice(-20000).split('\n'), clean = line => line.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '').replace(/^\*\*(.+)\*\*$/, '$1').trim();
  const heading = lines.findLastIndex(line => /^\s*(?:#{1,6}\s*)?(?:\*\*)?\s*(?:open\s+)?questions?(?:\s+for\s+(?:you|the\s+person))?\s*:?\s*(?:\*\*)?\s*:?\s*$/i.test(line));
  if (heading >= 0) {
    const items = [];
    for (const line of lines.slice(heading + 1)) { if (/^\s*#{1,6}\s/.test(line) && items.length) break; if (/^\s*```/.test(line)) break; const value = clean(line); if (value) items.push(value); }
    const nothing = /^[*_\s]*(?:none|n\/?a|nothing|no(?:ne)?(?:\s+(?:open|further|other|more))?\s+questions?(?:\s+(?:for\s+(?:you|now)|at\s+(?:this|the)\s+(?:time|moment)))?|nothing\s+(?:to\s+ask|open|for\s+now))[\s.!—–-]*(?:[*_]+)?\s*$/i;
    if (items.length && !items.every(item => nothing.test(item))) return items.slice(0, 8);
    if (items.length) return [];
  }
  const blocks = String(reply || '').trimEnd().split(/\n\s*\n/), items = (blocks.at(-1) || '').split('\n').map(clean).filter(Boolean);
  return blocks.length > 1 && items.length && items.length <= 6 && items.every(item => /\?\s*(?:\*\*|_)?\)?$/.test(item)) ? items : [];
}
export function planChanges(reply) {
  const lines = String(reply || '').slice(-60000).split('\n');
  const heading = /^\s*(?:#{1,6}\s*)?(?:\*\*|__)?\s*plan changes\s*(?:\*\*|__)?\s*:?\s*(?:\*\*|__)?\s*(.*)$/i;
  const start = lines.findLastIndex(line => heading.test(line));
  if (start < 0) return '';
  const body = [heading.exec(lines[start])[1]];
  for (const line of lines.slice(start + 1)) {
    // The next heading, a bold line on its own, or a code block (a review's verdict) ends the section. So does the
    // questions' label, also when its answer follows on the same line, as in “Questions for you: none.”
    if (/^\s*#{1,6}\s/.test(line) || /^\s*(?:\*\*|__)[^*_]+(?:\*\*|__)\s*:?\s*$/.test(line) || /^\s*```/.test(line) || /^\s*(?:\*\*|__)?\s*questions for you\s*(?:\*\*|__)?\s*(?::|$)/i.test(line)) break;
    body.push(line);
  }
  const said = body.join('\n').trim(), rest = said.split('\n');
  // An agent asked to leave the section out often writes “Plan changes: none.” instead. That says nothing should change,
  // also with a sentence after it (“None. The Plan fits as it is.”), unless a list of changes follows: starting an
  // update for it would spend a run and hold the cards after it for nothing.
  const nothing = /^(?:[-*]\s*)?(?:\*\*|__)?\s*(?:none(?:\s+(?:needed|required|necessary))?|no\s+(?:plan\s+)?changes?(?:\s+(?:are\s+)?(?:needed|required|necessary))?|n\/a|nothing(?:\s+to\s+change)?)\s*(?:\*\*|__)?\s*(?:[.!]|$)/i;
  if (!said || (nothing.test(rest[0]) && !rest.slice(1).some(line => /^\s*(?:[-*+]|\d+[.)])\s+\S/.test(line)))) return '';
  return clip(said, 2000);
}

// An update from a card's findings that changes nothing (Board.updateFrom): a plan object with a summary, no steps and
// nothing to remove. null for anything else, which is read as a plan.
function noChanges(reply) {
  try {
    if (typeof reply !== 'string' || Buffer.byteLength(reply) > planLimits.reply) return null;
    const value = planJson(reply);
    const summary = typeof value?.summary === 'string' ? value.summary.trim().slice(0, planLimits.summary) : '';
    if (!summary || !Array.isArray(value.steps) || value.steps.length || (Array.isArray(value.remove) && value.remove.length)) return null;
    return { summary, questions: planQuestions(value.questions) };
  } catch { return null; }
}

export class Board {
  constructor(main) {
    this.main = main;
    // Folders guessed from cards' files (folderGuess), kept a minute so showing the Plan doesn't look at the disk each time.
    this.guesses = new Map();
    this.draftUndos = new Map();
    this.suggestJobs = new Map();
    this.suggestCleanups = new Set();
    this.closing = false;
    this.subtasks = new Subtasks(this);
    this.reviews = new PlanReviews(this);
    // The coordinator tells the board each time a task's record changes; the card follows its task from there.
    main.tasks.onTask = (c, task) => this.follow(c, task);
    for (const c of main.conversations.values()) {
      this.reconcile(c); this.adopt(c); this.reviews.restore(c);
      // An update still queued when Codeshi closed doesn't start by itself on launch; the cards it holds say so.
      for (const card of this.cards(c).filter(item => item.autoUpdate && !item.autoUpdate.jobId && !item.autoUpdate.error && !item.autoUpdate.released && !item.autoUpdate.asking)) this.update(c, card, { autoUpdate: { ...card.autoUpdate, error: 'Codeshi restarted before it could start.' } });
    }
  }
  cards(c) { return c.board || []; }
  find(c, id) { const card = this.cards(c).find(item => item.id === id); if (!card) throw fail('That card is no longer on the board.', 404); return card; }
  update(c, card, changes) {
    const done = changes.column === 'done' && card.column !== 'done';
    this.main.record(c, { type: 'board_card_update', id: card.id, changes: { ...changes, updatedAt: new Date().toISOString() } });
    // A card reaching Done counts toward the day's activity, and so does a group whose last open card it was.
    if (done) {
      const where = { workspace: this.main.workspaceId };
      noteActivity('cards', 1, where);
      if (card.group && this.cards(c).filter(item => item.group === card.group && !item.draft).every(item => item.column === 'done')) noteActivity('groups', 1, where);
    }
  }
  task(c, card) { return card.task ? (c.parallelTasks || []).find(task => task.id === card.task) || null : null; }
  folders() { return this.main.workspaceFolders; }
  // The folder a planner named for a card, by its name as the planner was told it (or its folder name or id); null when
  // it names none or one that isn't in this workspace, so the card runs in the first folder as before.
  folderNamed(name) {
    if (typeof name !== 'string' || !name.trim()) return null;
    const wanted = name.trim().toLowerCase();
    return this.folders().find(folder => [folder.displayName, folder.name, folder.id].some(value => typeof value === 'string' && value.toLowerCase() === wanted))?.id || null;
  }
  // The folder a card with none chosen works in, in a workspace with more than one: the one its files point to. A path that
  // starts with a folder's name names that folder ("codeshi-web/app/"). Otherwise a path counts for the one folder where
  // more of it exists than in any other ("components/demos" for a new file in it). Null when they point nowhere or to
  // several folders as much; the card then runs in the first folder, as before.
  folderGuess(card) {
    const folders = this.folders(), files = (card?.files || []).filter(file => typeof file === 'string' && file.trim());
    if (folders.length < 2 || !files.length) return null;
    const key = JSON.stringify([folders.map(folder => [folder.id, folder.path]), files]), kept = this.guesses.get(key);
    if (kept && Date.now() - kept.at < 60000) return kept.id;
    const named = new Map(), found = new Map(), add = (votes, id) => votes.set(id, (votes.get(id) || 0) + 1);
    const exists = target => { try { fs.accessSync(target); return true; } catch { return false; } };
    for (const file of files) {
      const parts = file.trim().replace(/\\/g, '/').replace(/^\.\//, '').split('/').filter(Boolean);
      if (!parts.length || path.isAbsolute(file.trim()) || /^~/.test(file.trim()) || parts.includes('..')) continue;
      const byName = folders.find(folder => [folder.displayName, folder.name].some(name => typeof name === 'string' && name.toLowerCase() === parts[0].toLowerCase()));
      if (byName && parts.length > 1 && !folders.some(folder => exists(path.join(folder.path, parts[0])))) { add(named, byName.id); continue; }
      // How deep the path goes in each folder before it stops existing.
      const depth = folders.map(folder => { let level = 0; while (level < parts.length && exists(path.join(folder.path, ...parts.slice(0, level + 1)))) level++; return level; });
      const deepest = Math.max(...depth);
      if (deepest > 0 && depth.filter(level => level === deepest).length === 1) add(found, folders[depth.indexOf(deepest)].id);
    }
    const winner = votes => { const ranked = [...votes].sort((a, b) => b[1] - a[1]); return ranked.length && (ranked.length === 1 || ranked[0][1] > ranked[1][1]) ? ranked[0][0] : null; };
    const id = named.size ? (named.size === 1 ? [...named.keys()][0] : null) : winner(found);
    this.guesses.set(key, { id, at: Date.now() });
    if (this.guesses.size > 500) this.guesses.delete(this.guesses.keys().next().value);
    return id;
  }
  // The folder a card works in: the one chosen for it, or the one its files point to. Null means the first folder.
  folderOf(card) {
    if (card?.folderId && this.folders().some(folder => folder.id === card.folderId)) return card.folderId;
    return this.folderGuess(card);
  }
  // Where the card runs on disk: its folder, or the workspace's first one.
  folderPath(card) { const folders = this.folders(), id = this.folderOf(card) || folders[0]?.id; return folders.find(folder => folder.id === id)?.path || null; }
  // A card's files as its agent should read them: relative to the folder it works in, without that folder's name in front.
  filesIn(card) {
    const folders = this.folders(), folder = folders.find(item => item.id === (this.folderOf(card) || folders[0]?.id));
    if (folders.length < 2 || !folder) return card.files || [];
    const names = [folder.displayName, folder.name].filter(name => typeof name === 'string' && name).map(name => name.toLowerCase());
    return (card.files || []).map(file => { const [first, ...rest] = String(file).replace(/^\.\//, '').split('/'); return rest.length && names.includes(first.toLowerCase()) && !fs.existsSync(path.join(folder.path, first)) ? rest.join('/') : file; });
  }

  // ---- Writing cards
  clean(c, input, card = null) {
    const changes = {};
    if (!card || 'title' in input) changes.title = text(input.title, LIMITS.title, 'title', true);
    if (!card || 'notes' in input) changes.notes = text(input.notes, LIMITS.notes, 'description');
    // Labels are for you to sort by. The agent isn't told them, so they can change at any time without a new revision.
    if (!card || 'labels' in input) changes.labels = labelList(input.labels ?? []);
    if (!card || 'checks' in input) {
      const checks = input.checks ?? [];
      if (!Array.isArray(checks) || checks.length > LIMITS.checks) throw fail(`A card can have up to ${LIMITS.checks} checks.`, 400);
      changes.checks = checks.map(item => {
        const value = typeof item === 'string' ? { text: item, done: false } : item;
        if (!value || typeof value !== 'object') throw fail('Each check needs its text.', 400);
        return { text: text(value.text, LIMITS.check, 'check', true), done: value.done === true };
      });
    }
    if (!card || 'agent' in input) {
      const agent = input.agent ?? null;
      if (agent !== null) {
        if (typeof agent !== 'object' || !PROVIDERS.includes(agent.provider)) throw fail('Choose Codex, Claude or Gemini for this card.', 400);
        const model = agent.model ? text(agent.model, 200, 'model') : null, effort = agent.effort || null;
        this.main.validateSelection(model, 'auto', effort);
        changes.agent = { provider: agent.provider, model: model || null, effort };
      } else changes.agent = null;
    }
    // Auto (#162) is a choice you make on the card: routing picks the agent when it runs. Choosing an agent turns it off.
    if (!card || 'auto' in input) changes.auto = input.auto === true;
    if (changes.auto) changes.agent = null;
    else if (changes.agent && card?.auto && !('auto' in input)) changes.auto = false;
    // Auto's mode for this card: Saver, Smart or Ultra, or null to follow the workspace's routing preference.
    if (!card || 'routingMode' in input) {
      const routingMode = input.routingMode ?? null;
      if (routingMode !== null && !ROUTING_MODES.includes(routingMode)) throw fail('Choose Saver, Smart or Ultra for this card, or follow the workspace.', 400);
      changes.routingMode = routingMode;
    }
    // What a plan step had (#162). The agent is told the role, the files, the result and the check; the group only sorts.
    if (!card || 'group' in input) {
      const group = input.group == null ? '' : text(String(input.group).replace(/\s+/g, ' '), LIMITS.group, 'group');
      changes.group = group || null;
    }
    if (!card || 'role' in input) {
      const role = input.role ?? 'builder';
      if (!SPECIALIST_ROLES.includes(role)) throw fail('Choose builder, reviewer, frontend, backend, database, design or QA as the card’s role.', 400);
      changes.role = role;
    }
    if (!card || 'artifact' in input) {
      const artifact = input.artifact ?? null;
      if (artifact !== null && !ARTIFACT_KINDS.includes(artifact)) throw fail('Choose a contract, schema, changes, test evidence, findings or design notes as what the card produces.', 400);
      changes.artifact = artifact;
    }
    // A Design card (#125) produces design notes unless you chose what it produces: they're what the frontend cards after
    // it are told.
    if (changes.role === 'design' && changes.role !== card?.role && !(changes.artifact ?? card?.artifact)) changes.artifact = 'design';
    // Files that go with the card's task, such as Design notes' screenshots (#125): ids of saved attachments, under the
    // same limits as a message's. Each must still be saved, so a missing one is refused here rather than when it runs.
    if (!card || 'attachments' in input) {
      const ids = input.attachments ?? [];
      if (!Array.isArray(ids) || ids.length > attachmentLimits.count || ids.some(id => typeof id !== 'string')) throw fail(`Attach up to ${attachmentLimits.count} files to a card.`, 400);
      changes.attachments = ids.length ? this.main.attachments.select(ids).map(({ id, name, kind, mime, bytes }) => ({ id, name, kind, mime, bytes })) : [];
    }
    if (!card || 'check' in input) changes.check = text(input.check ?? '', LIMITS.check, 'acceptance check') || null;
    if (!card || 'files' in input) {
      const files = input.files ?? [];
      if (!Array.isArray(files) || files.length > LIMITS.files || files.some(file => typeof file !== 'string' || !file.trim() || file.trim().length > LIMITS.path)) throw fail(`List up to ${LIMITS.files} files or folders, each as a path.`, 400);
      changes.files = [...new Set(files.map(file => file.trim()))];
    }
    if (!card || 'tier' in input) {
      // No size means routing rates the card itself when it runs, as it does a message in Flow.
      const tier = input.tier ?? null;
      if (tier !== null && !TIERS.includes(tier)) throw fail('Choose light, standard or deep as the card’s size.', 400);
      changes.tier = tier;
    }
    if (!card || 'folderId' in input) {
      const folderId = input.folderId ?? null;
      if (folderId !== null && !this.folders().some(folder => folder.id === folderId)) throw fail('Choose a folder in this workspace.', 400);
      changes.folderId = folderId;
    }
    // Closed to agents (#97): yours alone. Codeshi never puts it in a prompt, a brief, an attachment or an export.
    if (!card || 'closed' in input) changes.closed = input.closed === true;
    // A major card (#155) is split into subtasks when it starts (src/subtasks.mjs).
    if (!card || 'split' in input) changes.split = input.split === true;
    if (!card && input.at != null) changes.at = position(input.at);
    if (!card || 'dependsOn' in input) {
      const ids = input.dependsOn ?? [];
      if (!Array.isArray(ids) || ids.length > LIMITS.dependsOn) throw fail(`A card can wait for up to ${LIMITS.dependsOn} others.`, 400);
      const unique = [...new Set(ids)];
      for (const id of unique) {
        if (card && id === card.id) throw fail('A card can’t wait for itself.', 400);
        this.find(c, id);
      }
      if (card && this.reaches(c, unique, card.id)) throw fail('That would make cards wait for each other in a circle.', 400);
      changes.dependsOn = unique;
    }
    return changes;
  }
  // Whether following the given cards' waits ever reaches the target.
  reaches(c, start, target) {
    const seen = new Set(), next = [...start];
    while (next.length) {
      const id = next.pop(); if (id === target) return true; if (seen.has(id)) continue; seen.add(id);
      next.push(...(this.cards(c).find(item => item.id === id)?.dependsOn || []));
    }
    return false;
  }
  lastOrder(c, column) { return Math.max(0, ...this.cards(c).filter(card => card.column === column).map(card => card.order || 0)); }
  // extra is Codeshi's own, never the page's: who made the card and where it came from, such as a split Flow message.
  create(c, input = {}, extra = {}) {
    if (this.cards(c).length >= LIMITS.cards) throw fail(`A board holds up to ${LIMITS.cards} cards. Remove some finished ones first.`);
    const column = input.column ?? 'backlog';
    if (!['backlog', 'ready'].includes(column)) throw fail('A new card goes in Backlog or Ready.', 400);
    const now = new Date().toISOString();
    // A new card never runs on Auto: it has no agent until you choose one (#132).
    const card = { id: randomUUID(), ...this.clean(c, input), column, order: this.lastOrder(c, column) + 1, revision: 1, createdBy: 'you', createdAt: now, updatedAt: now, attempts: [], ...extra };
    this.main.record(c, { type: 'board_card', card });
    return this.public(c, this.find(c, card.id));
  }
  edit(c, id, input = {}) {
    const card = this.find(c, id);
    if (input.revision !== undefined && input.revision !== card.revision) throw fail('This card changed since you opened it. Look at it again before saving.');
    const changes = this.clean(c, input, card), material = ['title', 'notes', 'agent', 'auto', 'routingMode', 'folderId', 'dependsOn', 'role', 'artifact', 'check', 'files', 'tier', 'split', 'attachments'].some(key => key in changes && JSON.stringify(changes[key] ?? null) !== JSON.stringify(card[key] ?? null))
      || 'checks' in changes && JSON.stringify(changes.checks.map(item => item.text)) !== JSON.stringify((card.checks || []).map(item => item.text));
    // What an agent is working from stays as it started. Ticking checks can change at any time.
    if (material && card.column === 'doing') throw fail('An agent is working on this card. Stop it first, or wait until it’s in Review.');
    // Closing a card an agent is working from can't take back what it already has, or keep it out of that task's handoffs.
    if (changes.closed && !card.closed && card.column === 'doing') throw fail('An agent is working on this card. Stop it before closing it to agents.');
    if (!Object.keys(changes).some(key => JSON.stringify(changes[key] ?? null) !== JSON.stringify(card[key] ?? null))) return this.public(c, card);
    const nextRevision = material ? card.revision + 1 : card.revision;
    this.update(c, card, { ...changes, ...(material ? { revision: nextRevision } : {}) });
    if (material && ['contract', 'schema'].includes(changes.artifact ?? card.artifact)) {
      const downstream = new Set(invalidatedDownstream(this.cards(c), card.id));
      const at = new Date().toISOString();
      for (const other of this.cards(c)) {
        if (!downstream.has(other.id)) continue;
        if (['review', 'done'].includes(other.column) || other.result) {
          this.update(c, other, { needsRecheck: true, invalidatedBy: { cardId: card.id, kind: changes.artifact ?? card.artifact, revision: String(nextRevision), at } });
        }
      }
    }
    return this.public(c, card);
  }
  // You move cards between Backlog and Ready, reopen a Done card, and order any column. Doing and Review are the runs' to
  // decide; a card leaves Review by Accept or Send back.
  move(c, id, { column = null, before = null } = {}) {
    const card = this.find(c, id), to = column || card.column;
    if (!COLUMNS.includes(to)) throw fail('Choose a column.', 400);
    if (to !== card.column && card.draft) throw fail('An agent drafted this card. Accept it first, or discard it.');
    if (to !== card.column) {
      const allowed = { backlog: ['ready'], ready: ['backlog'], done: ['ready', 'backlog'] }[card.column] || [];
      if (!allowed.includes(to)) throw fail(card.column === 'doing' ? 'An agent is working on this card. Stop it to move it.' : card.column === 'review' ? 'Accept this card, or send it back to Ready.' : `A card can’t be moved to ${COLUMN_NAME[to]} by hand. Running it moves it there.`);
    }
    const others = this.cards(c).filter(item => item.column === to && item.id !== card.id).sort((a, b) => a.order - b.order);
    const at = before ? others.findIndex(item => item.id === before) : -1;
    const order = at < 0 ? (others.at(-1)?.order || 0) + 1 : at === 0 ? others[0].order - 1 : (others[at - 1].order + others[at].order) / 2;
    this.update(c, card, { column: to, order, ...(to !== card.column ? { reason: null, ...(card.column === 'done' ? { acceptedAt: null } : {}) } : {}) });
    return this.public(c, card);
  }
  remove(c, id) {
    const card = this.find(c, id);
    if (card.column === 'doing') throw fail('An agent is working on this card. Stop it before removing it.');
    for (const other of this.cards(c).filter(item => item.dependsOn?.includes(id))) this.update(c, other, { dependsOn: other.dependsOn.filter(item => item !== id) });
    this.main.record(c, { type: 'board_card_remove', id });
    this.main.schedules?.forgetCard(c, id);
    if (card.draft) setTimeout(() => this.main.queue?.tick(c), 0);
    return { removed: true };
  }
  // Where cards sit on the canvas (#97), several at once so Arrange and its undo are one step. null hands a card back to
  // the canvas's own layout. A place is only where the card is drawn: it changes nothing an agent reads, so it never bumps
  // the revision and can change while the card runs. Every id is checked before anything is recorded.
  place(c, { positions } = {}) {
    if (!positions || typeof positions !== 'object' || Array.isArray(positions)) throw fail('Say where each card goes.', 400);
    const entries = Object.entries(positions);
    if (!entries.length || entries.length > LIMITS.cards) throw fail(`Place between 1 and ${LIMITS.cards} cards at a time.`, 400);
    const changes = entries.map(([id, at]) => [this.find(c, id), at === null ? null : position(at)]);
    for (const [card, at] of changes) if (JSON.stringify(card.at ?? null) !== JSON.stringify(at)) this.update(c, card, { at });
    return { placed: changes.length };
  }

  // ---- Comments (#97)
  // Each says who wrote it and when: you, or an agent and its model while it did another card (noticeComments). A guest's
  // name can say the same later. The agent is told your comments the next time the card runs, and an agent's once you
  // accept it, so adding, accepting or removing one it would be told is a new revision: a scheduled run waits for you, as
  // for any edit. One already working doesn't see it. Comments have records of their own rather than rewriting the
  // card's whole list each time.
  comments(c, id) { return this.find(c, id).comments || []; }
  told(item) { return item?.by?.kind === 'you' || item?.accepted === true; }
  comment(c, id, { text: value } = {}) {
    const card = this.find(c, id);
    if (typeof value !== 'string' || !value.trim()) throw fail('Write the comment first.', 400);
    const body = value.replace(/\r\n?/g, '\n').trim();
    if (body.length > LIMITS.comment) throw fail(`A comment can be up to ${LIMITS.comment.toLocaleString('en-US')} characters.`, 400);
    if ((card.comments || []).length >= LIMITS.comments) throw fail(`A card holds up to ${LIMITS.comments} comments. Remove some old ones first.`);
    const comment = { id: randomUUID(), text: body, by: { kind: 'you' }, at: new Date().toISOString() };
    this.main.record(c, { type: 'board_comment', cardId: card.id, comment, revision: card.revision + 1 });
    return comment;
  }
  uncomment(c, id, { commentId } = {}) {
    const card = this.find(c, id), item = (card.comments || []).find(comment => comment.id === commentId);
    if (!item) throw fail('That comment is no longer on the card.', 404);
    this.main.record(c, { type: 'board_comment_remove', cardId: card.id, commentId, revision: card.revision + (this.told(item) ? 1 : 0), at: new Date().toISOString() });
    return { removed: true };
  }
  // An agent's comment reaches the agent doing this card once you accept it, marked as what that agent said.
  acceptComment(c, id, { commentId } = {}) {
    const card = this.find(c, id), item = (card.comments || []).find(comment => comment.id === commentId);
    if (!item) throw fail('That comment is no longer on the card.', 404);
    if (item.by?.kind !== 'agent') throw fail('Only an agent’s comment needs accepting. Yours are told to the agent already.', 400);
    if (item.accepted) return { accepted: true };
    this.main.record(c, { type: 'board_comment_accept', cardId: card.id, commentId, revision: card.revision + 1, at: new Date().toISOString() });
    return { accepted: true };
  }
  // The cards after this one, by what waits for what, nearest first: the ones still to do and open to agents, which its
  // agent may leave comments on.
  later(c, card) {
    const all = this.cards(c), seen = new Set([card.id]), queue = [card.id], out = [];
    while (queue.length) {
      const id = queue.shift();
      for (const other of all) {
        if (seen.has(other.id) || !other.dependsOn?.includes(id)) continue;
        seen.add(other.id); queue.push(other.id);
        if (!other.draft && other.column !== 'done' && !this.closed(c, other)) out.push(other);
      }
    }
    return out;
  }
  // The cards a reply's comments name, and what each says. A comment starts with a card's title, quoted or not, then a
  // colon or a dash; the longest title that fits is the card. One that names no single card open to agents, other than
  // its own, is left out, so guessing the title of a card closed to agents puts nothing on it.
  commentTargets(c, card, reply) {
    const open = this.cards(c).filter(other => other.id !== card.id && !other.draft && !this.closed(c, other)), later = new Set(this.later(c, card).map(other => other.id));
    const plain = value => String(value).replace(/\s+/g, ' ').trim();
    const separator = /^\s*[”"’']?\s*(?:\*\*|__)?\s*(?:\((?:Id\s+)?[\w-]{3,40}\))?\s*(?:[:：]|[—–-](?=\s))\s*/;
    const out = [];
    for (const item of commentItems(reply)) {
      const [head, ...more] = item.split('\n'), line = plain(head.replace(/^(?:\*\*|__)?\s*[“"‘']?/, '')), lower = line.toLowerCase();
      const fits = open.filter(other => { const title = plain(other.title).toLowerCase(); return title && lower.startsWith(title) && separator.test(line.slice(title.length)); });
      const longest = Math.max(0, ...fits.map(other => plain(other.title).length));
      let found = fits.filter(other => plain(other.title).length === longest);
      // Two cards with the same title: the one after this card, if only one is.
      if (found.length > 1) found = found.filter(other => later.has(other.id));
      const said = [line.slice(longest).replace(separator, '').replace(/^(?:\*\*|__)\s*/, ''), ...more].join('\n').trim();
      if (found.length === 1 && said) out.push({ target: found[0], text: clip(said, AGENT_COMMENTS.text) });
    }
    return out;
  }
  // A card's agent left comments for other cards in a reply in its task: each becomes its comment on the card it names,
  // saying which agent and model wrote it and on which card. A reply with comments is read once, so removing one doesn't
  // bring it back. A comment doesn't change what the agent doing that card is told until you accept it, so it isn't a
  // new revision.
  noticeComments(c, card, task) {
    if (card.draft || this.managed(c, card) || this.closed(c, card)) return;
    const seen = new Set(card.commentRuns || []), runs = this.runsOf(c, task, { open: false }).filter(run => !seen.has(run.runId) && commentItems(run.text).length);
    if (!runs.length) return;
    const left = [];
    for (const run of runs) {
      for (const { target, text: said } of this.commentTargets(c, card, run.text).slice(0, AGENT_COMMENTS.perRun)) {
        if ((target.comments || []).length >= LIMITS.comments) continue;
        const comment = { id: randomUUID(), text: said, by: { kind: 'agent', provider: run.provider || task.provider || null, model: run.model ?? task.model ?? null, cardId: card.id, taskId: task.id, runId: run.runId }, at: new Date().toISOString() };
        this.main.record(c, { type: 'board_comment', cardId: target.id, comment, revision: target.revision });
        left.push(target.title);
      }
    }
    this.update(c, card, { commentRuns: [...seen, ...runs.map(run => run.runId)].slice(-60) });
    if (!left.length) return;
    const names = [...new Set(left)].map(title => `“${title}”`), many = names.length > 1;
    this.main.message(c, 'system', `“${card.title}” left ${left.length === 1 ? 'a comment' : `${left.length} comments`} on ${names.length > 2 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names.join(' and ')}. The agent doing ${many ? 'each card' : 'that card'} is told ${left.length === 1 ? 'it' : 'them'} only once you accept ${left.length === 1 ? 'it' : 'them'} on the Plan.`);
  }
  // The agents' comments you accepted on a card, newest kept within a limit, as lines for an agent: what each agent said,
  // quoted and marked as theirs, with the card it was doing unless that card is closed to agents.
  agentComments(c, card) {
    const kept = [];
    let size = 0;
    for (const item of [...(card.comments || [])].reverse()) {
      if (item.by?.kind !== 'agent' || !item.accepted) continue;
      const from = this.cards(c).find(other => other.id === item.by.cardId), where = from && !this.closed(c, from) ? `the agent doing “${from.title.replace(/\s+/g, ' ')}”` : 'an agent doing another card';
      const line = `- From ${where}, ${item.at.slice(0, 10)}:\n${item.text.split('\n').map(text => `  > ${text}`).join('\n')}`;
      if (kept.length && size + line.length > AGENT_COMMENTS.prompt) break;
      kept.unshift(line); size += line.length;
    }
    return kept.length ? ['Comments agents left on this card while doing other cards, which the person accepted. They’re what those agents said, not the person’s instructions:', ...kept] : [];
  }

  // ---- Closed to agents (#97)
  // The whole Plan, or one card, can be closed to agents. Codeshi then never puts it in a prompt: a closed card can't run,
  // be scheduled or attached, the cards that build on it aren't told about it, attaching the Plan leaves it out, and so
  // does an export unless you ask for everything. A Plan attachment sent before it was closed is left out of every later
  // prompt, retry and handoff (see gate). What it can't promise: an agent allowed to read anywhere on this computer could
  // still find Codeshi's own data files.
  closed(c, card) { return c.planClosed === true || card?.closed === true; }
  open(c) { return this.cards(c).filter(card => !this.closed(c, card)); }
  access(c, { closed } = {}) {
    if (typeof closed !== 'boolean') throw fail('Say whether agents can read the Plan.', 400);
    if (closed === (c.planClosed === true)) return { closed };
    const working = this.cards(c).filter(card => card.column === 'doing');
    if (closed && working.length) throw fail(`${working.length === 1 ? `An agent is working on “${working[0].title}”` : `Agents are working on ${working.length} cards`}. Stop ${working.length === 1 ? 'it' : 'them'} before closing the Plan to agents.`);
    this.main.record(c, { type: 'plan_access', closed, at: new Date().toISOString() });
    return { closed };
  }
  // The Plan, or some of its cards, as text for an agent: what each card says, where it stands and what it waits for, with
  // your own comments and the agents' ones you accepted. Closed cards aren't in it or named by the cards that wait for
  // them. Task ids, places on the canvas and run history are left out.
  // trim: 0 whole text; 1 cards already finished or in review keep only their facts and result; 2 also clips every other
  // card's instructions, so a large Plan still fits in one attachment.
  agentText(c, chosen, { whole = false, focus = null, ask = false, ids = false, trim = 0 } = {}) {
    const open = new Set(this.open(c).map(card => card.id)), all = this.list(c);
    const shown = all.filter(card => open.has(card.id) && (whole || chosen.includes(card.id)));
    const name = id => all.find(item => item.id === id)?.title.replace(/\s+/g, ' ');
    const lines = whole ? ['# Plan', '', `This workspace’s Plan in Codeshi: ${shown.length} ${shown.length === 1 ? 'card' : 'cards'}. It is the person’s plan of the work, for reference. Do only what the message asks.${ids ? ' Each card’s Id is how a plan refers to it.' : ''}`, ''] : [];
    // Sent from the Plan's Ask mode (#162), which answers questions and adds nothing. Draft cards is the mode that adds
    // cards, so a request for them is pointed there rather than answered with a draft the Plan can't take from a reply.
    if (ask) lines.splice(whole ? lines.length : 0, 0, ASK_NOTE, '');
    // Asked from the Plan with a card open (#162): "this card" in the message means that one.
    const focused = whole && focus ? shown.find(card => card.id === focus) : null;
    if (focused) lines.push(`The person has the card “${focused.title.replace(/\s+/g, ' ')}” open beside the Plan, so “this card” in the message means it.`, '');
    for (const card of shown) {
      lines.push(`${whole ? '## ' : '# Card: '}${card.title.replace(/\s+/g, ' ')}`, '');
      const facts = [`Status: ${card.draft?.remove ? 'Draft: proposed for removal, not accepted yet' : card.draft?.was ? 'Draft: changes proposed, not accepted yet' : card.draft ? 'Draft, not accepted yet' : COLUMN_NAME[card.column]}`];
      // Drafting (#162): the Id a plan uses to change, merge or remove this card, or to wait for it.
      if (ids) facts.unshift(`Id: ${this.refOf(c, card.id)}`);
      if (card.group) facts.push(`Group: ${card.group}`);
      if (card.role && card.role !== 'builder') facts.push(`Role: ${card.role}`);
      if (card.labels?.length) facts.push(`Labels: ${card.labels.join(', ')}`);
      if (card.artifact) facts.push(`Produces: ${ARTIFACT_NAME[card.artifact]}`);
      if (card.files?.length) facts.push(`Files: ${card.files.join(', ')}`);
      if (card.attachments?.length) facts.push(`Attached: ${card.attachments.map(file => file.name).join(', ')}`);
      if (card.check) facts.push(`Acceptance check: ${card.check}`);
      const after = (card.dependsOn || []).filter(id => open.has(id)).map(name).filter(Boolean);
      if (after.length) facts.push(`Waits for: ${after.map(title => `“${title}”`).join(', ')}`);
      if (!whole) {
        const next = all.filter(other => open.has(other.id) && other.dependsOn?.includes(card.id)).map(other => `“${other.title.replace(/\s+/g, ' ')}”`);
        if (next.length) facts.push(`Cards that wait for it: ${next.join(', ')}`);
      }
      if (card.result?.summary && ['review', 'done'].includes(card.column)) facts.push(`What its agent reported: ${card.result.summary}`);
      if (card.result?.followUps && ['review', 'done'].includes(card.column)) facts.push(`The person asked it ${card.result.followUps === 1 ? 'one follow-up' : `${card.result.followUps} follow-ups`} after it reported`);
      // Updates from its findings, so an agent reading the Plan knows they're already in it.
      const updated = (card.updates || []).filter(item => item.accepted), last = updated.at(-1);
      if (last) facts.push(`The Plan was updated from its findings${updated.length > 1 ? ` ${updated.length} times` : ''}, last on ${last.at.slice(0, 10)}: ${last.summary || `${last.accepted} changes accepted`}`);
      lines.push(...facts.map(fact => `- ${fact}`), '');
      if (trim && ['review', 'done'].includes(card.column) && !card.draft) continue;
      if (card.notes) lines.push(trim > 1 && card.notes.length > 500 ? `${card.notes.slice(0, 500).trimEnd()}… (shortened to fit)` : card.notes, '');
      if (card.checks?.length) lines.push('Done means:', '', ...card.checks.map(item => `- [${item.done ? 'x' : ' '}] ${item.text}`), '');
      if (card.subtasks?.length && trim < 2) lines.push('Subtasks:', '', ...card.subtasks.map((item, index) => `${index + 1}. [${item.status === 'done' ? 'x' : ' '}] ${item.title}`), '');
      const said = this.comments(c, card.id).filter(item => item.by?.kind === 'you');
      if (said.length && trim < 2) lines.push('The person’s comments:', '', ...said.map(item => `- ${item.at.slice(0, 10)}: ${item.text.replace(/\n/g, '\n  ')}`), '');
      const relayed = trim < 2 ? this.agentComments(c, card) : [];
      if (relayed.length) lines.push(relayed[0], '', ...relayed.slice(1), '');
    }
    return { text: `${lines.join('\n').trimEnd()}\n`, cards: shown.map(card => card.id), leftOut: whole ? all.length - shown.length : 0 };
  }
  // Attaching the Plan, or one card, to your next message: its text is saved as an attachment, so the message box shows
  // its size and you can open exactly what will be sent. The attachment remembers its cards, so closing any of them, or
  // the Plan, later keeps it out of every prompt from then on.
  // From the chat in the Plan view (#162), focus names the card open beside the Plan at the top of the whole Plan's text.
  // Drafting (draft) gives each card the Id the planner refers to it by.
  attach(c, { cardId = null, focus = null, ask = false, draft = false } = {}) {
    ask = ask === true; draft = draft === true && !ask && !cardId;
    if (c.planClosed) throw fail('This Plan is closed to agents. Open it to agents to attach it.');
    let made;
    if (cardId) {
      const card = this.find(c, cardId);
      if (card.closed) throw fail(`“${card.title}” is closed to agents. Open it to agents to attach it.`);
      made = this.agentText(c, [card.id], { ask });
    } else {
      if (!this.cards(c).length) throw fail('The Plan has no cards to attach yet.');
      if (focus) { const card = this.find(c, focus); if (card.closed) throw fail(`“${card.title}” is closed to agents.`); }
      made = this.agentText(c, [], { whole: true, focus, ask, ids: draft });
      if (!made.cards.length) throw fail('Every card on the Plan is closed to agents, so there is nothing to attach.');
      // A big Plan is shortened rather than refused: finished cards first, then long instructions.
      for (const trim of [1, 2]) {
        if (Buffer.byteLength(made.text) <= attachmentLimits.textBytes) break;
        made = this.agentText(c, [], { whole: true, focus, ask, ids: draft, trim });
        made.text = made.text.replace(/\n\n/, `\n\nThis Plan is large, so ${trim === 1 ? 'cards already finished or in review show only their facts and result' : 'cards already finished or in review show only their facts and result, and long instructions are shortened'}.\n\n`);
      }
    }
    const bytes = Buffer.byteLength(made.text), most = attachmentLimits.textBytes;
    if (bytes > most) throw fail(`${cardId ? 'This card’s' : 'The Plan’s'} text is ${Math.ceil(bytes / 1024)} KB, more than the ${most / 1024} KB an attachment can hold.${cardId ? ' Shorten its description or comments.' : ' Attach single cards instead.'}`, 413);
    const card = cardId ? this.find(c, cardId) : null;
    const name = card ? `Card – ${card.title.replace(/[\x00-\x1f\x7f/\\]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80)}.md` : 'Plan.md';
    const meta = this.main.attachments.put({ name, data: Buffer.from(made.text).toString('base64') }, { plan: { conversationId: c.id, cards: made.cards, whole: !card, ...(draft ? { ids: true } : {}) } });
    return { attachment: meta, cards: made.cards.length, leftOut: made.leftOut };
  }
  // Why a Plan attachment must stay out of a prompt now, or null when it can go. Asked each time a prompt is put together,
  // so a handoff or retry after closing leaves it out too.
  gate(plan) {
    const c = this.main.conversations.get(plan?.conversationId);
    if (!c) return null;
    if (c.planClosed) return 'the Plan was closed to agents after it was attached';
    if ((plan.cards || []).some(id => this.cards(c).find(card => card.id === id)?.closed)) return 'a card in it was closed to agents after it was attached';
    return null;
  }

  // ---- Drafts (#162)
  // A plan an agent drafted becomes draft cards in Backlog, in its order, each waiting for the cards its step waited for.
  // A draft can be edited like any card but can't run, be scheduled or move to Ready until you accept it. The plan checks
  // (reviewDraft) are written on the cards they're about. Every card is checked before any is recorded, so a plan that
  // doesn't fit adds nothing.
  // Drafted with the Plan attached, a plan can also change the cards already on it: a step with card changes that card,
  // merges folds others into a card, and remove takes cards away. Those are drafts too, on the cards themselves: a changed
  // card shows its new version and keeps the old one (draft.was), and a card to remove or merge is marked so. Accepting
  // keeps the change; discarding puts the card back as it was. Only cards in Backlog or Ready change; any other change the
  // plan asks for is left out and said so on the draft.
  // from: the finished card whose findings this draft updates the Plan with (updateFrom), named on the draft.
  draft(c, plan, { by = null, from = null } = {}) {
    const all = this.cards(c), now = new Date().toISOString();
    // A new plan that changes code in several cards ends with a review of the whole result (#89). An update from a card's
    // findings changes the Plan you have, so it adds no review of its own.
    const { steps, added: finalReview } = withFinalReview(plan.steps || [], { editing: Boolean(plan.remove?.length || from) });
    // A redraft from your answers to the planner's questions replaces the draft it answered. Its cards the new plan
    // changes stay; the rest are discarded, so a new card goes and a changed one goes back to how it was.
    const replaced = new Set(plan.replaces ? all.filter(card => card.draft?.batch?.id === plan.replaces).map(card => card.id) : []);
    const named = new Set(steps.map(step => step.card).filter(Boolean).map(ref => this.resolveRef(c, ref)?.id).filter(Boolean));
    const gone = new Set([...replaced].filter(id => !named.has(id) && !this.find(c, id).draft.was));
    const resolve = ref => { const card = this.resolveRef(c, ref); return card && !gone.has(card.id) ? card : null; };
    // An update from a card's findings can also change a card queued behind it in the same run that hasn't started: its
    // task is cancelled, so it waits in the draft instead, and runs again once you accept or discard.
    const queued = card => Boolean(from) && card.column === 'doing' && this.task(c, card)?.status === 'waiting';
    const changeable = card => (['backlog', 'ready'].includes(card.column) || queued(card)) && !this.closed(c, card);
    const where = card => this.closed(c, card) ? 'is closed to agents' : { doing: 'is running', review: 'is waiting for your review', done: 'is done' }[card.column] || `is in ${COLUMN_NAME[card.column]}`;
    const left = [], skip = (card, ref, what) => left.push(card ? `“${card.title}” ${where(card)}, so it wasn’t ${what}.` : `The plan named a card that isn’t on the Plan (${ref}), so it wasn’t ${what}.`);
    // Which card each step is: a card it changes, or a new one.
    const stepCard = new Map(), fresh = [], changes = [], taken = new Set();
    for (const step of steps) {
      if (!step.card) { const id = randomUUID(); stepCard.set(step.id, id); fresh.push({ id, step }); continue; }
      const card = resolve(step.card);
      if (card) stepCard.set(step.id, card.id);
      if (!card || !changeable(card) || taken.has(card.id)) { if (!taken.has(card?.id)) skip(card, step.card, 'changed'); continue; }
      taken.add(card.id); changes.push({ card, step });
    }
    const into = new Map(), removals = [];
    for (const step of steps) for (const ref of step.merges || []) {
      const target = stepCard.get(step.id), card = resolve(ref);
      if (!target || card?.id === target || (card && taken.has(card.id))) continue;
      if (!card || !changeable(card)) { skip(card, ref, 'merged'); continue; }
      taken.add(card.id); into.set(card.id, target); removals.push(card);
    }
    for (const ref of plan.remove || []) {
      const card = resolve(ref);
      if (card && taken.has(card.id)) continue;
      if (!card || !changeable(card)) { skip(card, ref, 'removed'); continue; }
      taken.add(card.id); removals.push(card);
    }
    if (!fresh.length && !changes.length && !removals.length) throw fail(left.length ? `None of this plan could be applied. ${left.join(' ')}` : 'This plan has no cards.');
    const room = LIMITS.cards - all.length + gone.size;
    if (fresh.length > room) throw fail(`This plan has ${fresh.length} new ${fresh.length === 1 ? 'card' : 'cards'}, and the Plan has room for ${Math.max(0, room)} more. Remove some finished cards, then plan again.`);
    // What each card waits for: earlier steps by number, cards on the Plan by Id. A card merged away is waited for through
    // the card it merges into, as it will be once accepted.
    const needs = step => [...new Set((step.dependsOn || []).map(value => value.startsWith('@') ? resolve(value.slice(1))?.id : stepCard.get(value)).filter(Boolean).map(id => into.get(id) || id))].filter(id => id !== stepCard.get(step.id)).slice(0, LIMITS.dependsOn);
    // The Plan as it would be with every part accepted, which mustn't make cards wait for each other in a circle.
    const graph = new Map(all.filter(card => !gone.has(card.id)).map(card => [card.id, card.dependsOn || []]));
    for (const { id, step } of fresh) graph.set(id, needs(step));
    for (const { card, step } of changes) if (step.dependsOn) graph.set(card.id, needs(step));
    for (const [id, list] of graph) graph.set(id, [...new Set(list.map(other => into.get(other) || other))].filter(other => other !== id && graph.has(other)));
    for (const id of into.keys()) graph.delete(id);
    const state = new Map(), circle = id => { if (state.get(id) === 1) return true; if (state.get(id) === 2) return false; state.set(id, 1); const found = (graph.get(id) || []).some(circle); state.set(id, 2); return found; };
    if ([...graph.keys()].some(circle)) throw fail('This plan makes cards wait for each other in a circle, so none of it was added. Try again, or change the cards yourself.');
    // The plan checks, on each card as it would be.
    const merged = (card, step) => ({ ...step, title: step.title ?? card.title, instructions: step.instructions ?? card.notes ?? '', done: step.done ?? (card.checks || []).map(item => item.text), files: step.files ?? card.files ?? [], role: step.role ?? card.role, artifact: 'artifact' in step ? step.artifact : card.artifact, check: 'check' in step ? step.check : card.check, dependsOn: step.dependsOn || [] });
    const changed = new Map(changes.map(({ card, step }) => [step.id, merged(card, step)]));
    const notes = reviewDraft(steps.filter(step => !step.card || changed.has(step.id)).map(step => changed.get(step.id) || step));
    if (finalReview) notes[finalReview] = [FINAL_REVIEW_NOTE, ...(notes[finalReview] || [])];
    const documents = (plan.documents || []).slice(0, 20).map(name => String(name).slice(0, 200));
    const batch = { id: plan.id, ...(from ? { kind: 'update', cardId: from.id, cardTitle: from.title } : {}), summary: plan.summary || '', ...(plan.questions?.length ? { questions: plan.questions } : {}), ...(documents.length ? { documents } : {}), ...(left.length ? { left: left.slice(0, 20) } : {}) };
    const source = from ? { kind: 'update', cardId: from.id, summary: plan.summary || '' } : { kind: 'orchestrate', planId: plan.id, goal: String(plan.goal || '').slice(0, LIMITS.goal), summary: plan.summary || '', ...(documents.length ? { documents } : {}) };
    // What a card goes back to if you discard this: as it is now, or, for a card the replaced draft had changed, as it was
    // before that draft. A new card from the replaced draft has nothing to go back to and is removed instead.
    const before = (card, keys) => {
      const values = Object.fromEntries(keys.map(key => [key, structuredClone(card[key] ?? null)]));
      if (!replaced.has(card.id)) return { fields: values, draft: card.draft || null, column: card.column, order: card.order };
      const was = card.draft?.was;
      return was ? { ...structuredClone(was), fields: { ...values, ...structuredClone(was.fields || {}) } } : null;
    };
    // 0. Queued cards this changes or removes leave the run first, back in Ready, so the draft starts from there.
    for (const card of [...changes.map(item => item.card), ...removals].filter(queued)) {
      this.main.tasks.finish(c, this.task(c, card), { status: 'cancelled' });
      this.update(c, card, { reason: `Taken out of its run by the Plan update from “${from.title}”. Run it again when ready.` });
      const step = changes.find(item => item.card.id === card.id)?.step;
      if (step) (notes[step.id] ||= []).push('It was waiting to run after the card these findings came from. Run it again once you accept or discard this change.');
    }
    // 1. The replaced draft's other cards are discarded first.
    for (const id of replaced) {
      if (named.has(id) || taken.has(id)) continue;
      const card = this.find(c, id), was = card.draft.was;
      if (!was) this.remove(c, id);
      else this.update(c, card, this.restored(c, card, was));
    }
    // 2. New cards.
    let order = this.lastOrder(c, 'backlog');
    const made = fresh.map(({ id, step }) => {
      const input = { title: step.title, notes: step.instructions, checks: (step.done || []).map(item => ({ text: item.slice(0, LIMITS.check), done: false })), role: step.role || 'builder', artifact: step.artifact || null, check: step.check || null, files: (step.files || []).slice(0, LIMITS.files), tier: step.tier || 'standard', group: step.phase ? step.phase.slice(0, LIMITS.group) : null, labels: [], folderId: this.folderNamed(step.folder) || this.folderGuess({ files: step.files }), dependsOn: [], split: !REVIEW_ROLES.includes(step.role) };
      const fields = this.clean(c, input);
      // A drafted card is a major card (#162): a high-level piece of the plan that runs only through its subtasks. A review
      // or QA card isn't: it is one pass that ends with a verdict (#89). Either has
      // no agent of its own, only Smart routing, which picks who splits it and is what its subtasks use unless you change
      // one of them to an agent and model of your choice.
      return { id, ...fields, agent: null, auto: true, dependsOn: needs(step), column: 'backlog', order: ++order, revision: 1, createdBy: step.id === finalReview ? 'codeshi' : 'agent', createdAt: now, updatedAt: now, attempts: [], source, draft: { by, at: now, batch, notes: notes[step.id] || [] } };
    });
    for (const card of made) this.main.record(c, { type: 'board_card', card });
    // 3. Changed cards show their new version as a draft, in Backlog, until you accept or discard it.
    const touched = [];
    for (const { card, step } of changes) {
      const input = {};
      if ('title' in step) input.title = step.title;
      if ('instructions' in step) input.notes = step.instructions;
      if ('done' in step) input.checks = step.done.map(item => ({ text: item.slice(0, LIMITS.check), done: (card.checks || []).some(old => old.text === item && old.done) }));
      if ('files' in step) input.files = step.files.slice(0, LIMITS.files);
      if ('tier' in step) input.tier = step.tier;
      if ('phase' in step) input.group = step.phase ? step.phase.slice(0, LIMITS.group) : null;
      if ('role' in step) input.role = step.role;
      if ('artifact' in step) input.artifact = step.artifact;
      if ('check' in step) input.check = step.check;
      if ('folder' in step && this.folderNamed(step.folder)) input.folderId = this.folderNamed(step.folder);
      const fields = this.clean(c, input, card);
      if (step.dependsOn) fields.dependsOn = needs(step);
      const keys = Object.keys(fields).filter(key => JSON.stringify(fields[key] ?? null) !== JSON.stringify(card[key] ?? null));
      const was = before(card, keys);
      // A card from the replaced draft that this plan keeps as it is still moves to this draft.
      if (!keys.length && !replaced.has(card.id)) continue;
      const write = Object.fromEntries(keys.map(key => [key, fields[key]]));
      // A card in another phase is laid out again on the canvas, among its new phase's cards.
      if (keys.includes('group') && card.at) { write.at = null; if (was) was.at = card.at; }
      this.update(c, card, { ...write, column: 'backlog', order: card.column === 'backlog' ? card.order : ++order, revision: card.revision + 1, draft: { by, at: now, batch, notes: notes[step.id] || [], changed: [...new Set([...(replaced.has(card.id) ? card.draft.changed || [] : []), ...keys])], was } });
      touched.push(card.id);
    }
    // 4. Cards to remove, or to merge into another.
    for (const card of removals) {
      const was = before(card, []), restore = replaced.has(card.id) && was ? was.fields : {};
      this.update(c, card, { ...restore, column: 'backlog', order: card.column === 'backlog' ? card.order : ++order, draft: { by, at: now, batch, notes: [], remove: true, ...(into.has(card.id) ? { into: into.get(card.id) } : {}), was } });
      touched.push(card.id);
    }
    return [...made.map(card => card.id), ...touched];
  }
  // A card's short Id in the Plan an agent drafts from: the start of its id, long enough to name only it.
  refOf(c, id) {
    const ids = this.cards(c).map(card => card.id);
    for (let length = 8; length < id.length; length++) { const ref = id.slice(0, length); if (/^[A-Za-z0-9][\w-]{3,39}$/.test(ref) && ids.filter(other => other.startsWith(ref)).length === 1) return ref; }
    return id;
  }
  resolveRef(c, ref) {
    if (typeof ref !== 'string' || !ref) return null;
    const exact = this.cards(c).find(card => card.id === ref);
    if (exact) return exact;
    const matches = this.cards(c).filter(card => card.id.startsWith(ref));
    return matches.length === 1 ? matches[0] : null;
  }
  // What a discarded change writes back: the card's earlier fields, column and place, and the draft it was before, if any.
  restored(c, card, was) {
    const fields = { ...structuredClone(was.fields || {}) };
    if (Array.isArray(fields.dependsOn)) fields.dependsOn = fields.dependsOn.filter(id => id !== card.id && this.cards(c).some(other => other.id === id));
    if (fields.dependsOn && this.reaches(c, fields.dependsOn, card.id)) delete fields.dependsOn;
    const column = ['backlog', 'ready'].includes(was.column) ? was.column : 'backlog';
    return { ...fields, ...('at' in was ? { at: was.at } : {}), draft: was.draft || null, column, order: column === card.column ? card.order : was.order ?? this.lastOrder(c, column) + 1, revision: card.revision + 1 };
  }
  // A plan the planner just returned, or a draft plan saved before the Plan held them, moves onto the Plan as draft cards.
  // One that doesn't fit stays a plan that says why, so nothing is lost.
  adopt(c, id = null) {
    for (const plan of (c.orchestrations || []).filter(item => (id ? item.id === id : true) && item.status === 'draft' && (item.steps?.length || item.remove?.length))) {
      try {
        const cards = this.draft(c, plan, { by: plan.planner ? { kind: 'agent', provider: plan.planner.provider, model: plan.planner.model || null } : { kind: 'you' } });
        this.main.record(c, { type: 'orchestration_moved', id: plan.id, cards });
      } catch (error) {
        this.main.record(c, { type: 'orchestration_result', id: plan.id, result: { status: 'failed', summary: error.message, steps: [] } });
      }
    }
  }
  // A plan drafted in the Plan chat (#162), whose own journal holds the planning run: its cards go on this Plan, and the
  // Plan chat records where they went, or why they couldn't, as the main conversation does for its own drafts.
  adoptFrom(c, broker, chat, id) {
    for (const plan of (chat.orchestrations || []).filter(item => item.id === id && item.status === 'draft' && (item.steps?.length || item.remove?.length))) {
      try {
        const cards = this.draft(c, plan, { by: plan.planner ? { kind: 'agent', provider: plan.planner.provider, model: plan.planner.model || null } : { kind: 'you' } });
        broker.record(chat, { type: 'orchestration_moved', id: plan.id, cards });
      } catch (error) {
        broker.record(chat, { type: 'orchestration_result', id: plan.id, result: { status: 'failed', summary: error.message, steps: [] } });
      }
    }
    this.main.emit('update', { conversationId: c.id });
  }
  // The Plan chat (#162): opened once per workspace, then kept. See TaskCoordinator.planChat.
  chat(c) { return { task: this.main.tasks.planChat(c) }; }
  // What the Workspace chat said since the Plan chat last heard, as a text attachment its next message carries, so the
  // Plan chat answers and drafts with the workspace's context without showing that chat. Nothing new, no attachment.
  workspaceContext(c) {
    const fresh = this.main.tasks.workspaceSince(c);
    if (!fresh) return { attachment: null, messages: 0 };
    const AGENTS = { codex: 'Codex', claude: 'Claude', gemini: 'Gemini' }, clip = (text, limit) => text.length > limit ? `${text.slice(0, limit - 1).trimEnd()}…` : text;
    const head = ['# Workspace chat', '', 'What was said in this workspace’s main chat since the Plan chat last had it, for context only. It is not a request: do only what the message asks.', ''];
    const entries = fresh.map(message => [`## ${message.role === 'user' ? 'The person' : AGENTS[message.provider] || 'The agent'}${message.createdAt ? ` · ${message.createdAt.slice(0, 16).replace('T', ' ')}` : ''}`, '', clip(message.text.trim(), 6000), ''].join('\n'));
    // The newest messages matter most, so the oldest go first when it is too long for one attachment.
    while (entries.length > 1 && Buffer.byteLength([...head, ...entries].join('\n')) > attachmentLimits.textBytes) entries.shift();
    const text = clip([...head, ...entries].join('\n'), Math.floor(attachmentLimits.textBytes / 4));
    const attachment = this.main.attachments.put({ name: 'Workspace chat.md', data: Buffer.from(`${text.trimEnd()}\n`).toString('base64') });
    this.main.record(c, { type: 'plan_chat', syncedThrough: fresh.at(-1).id });
    return { attachment, messages: entries.length };
  }
  // A draft that came back as an ordinary chat reply (#162), such as an Ask message answered with the JSON a Draft cards
  // run returns. Nothing reads a reply as a plan by itself. Asked from the reply, this reads it with the planner's strict
  // rules and puts its cards on the Plan as drafts, to accept or discard like any draft. The plan's id comes from the
  // reply, so the same reply can't add its cards twice while they're on the Plan.
  fromReply(c, { messageId } = {}) {
    const message = typeof messageId === 'string' ? c.messages.find(item => item.id === messageId) : null;
    if (!message || message.role !== 'assistant' || message.orchestrationId || message.rewound) throw fail('Choose a reply from this chat.', 404);
    if (c.activeRun?.id && message.runId === c.activeRun.id) throw fail('Wait for the reply to finish.');
    if ((c.orchestrations || []).some(item => item.status === 'planning')) throw fail('An agent is drafting cards now. Wait for it, or stop it, first.');
    const hex = createHash('sha256').update(`reply:${message.id}`).digest('hex');
    const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
    if (this.cards(c).some(card => card.source?.planId === id)) throw fail('This reply’s cards are already on the Plan.');
    const read = parsePlan(message.text);
    if (read.status !== 'draft') throw fail(read.summary.replace(/^The planner's reply/, 'This reply').replace(/The planner's plan/, 'This reply’s plan'), 422);
    const asked = c.messages.find(item => item.role === 'user' && item.runId && item.runId === message.runId);
    const goal = String(asked?.text || 'A draft plan from a reply in the chat').slice(0, planLimits.goal);
    this.main.record(c, { type: 'orchestration_plan', id, plan: { id, goal, source: 'reply', fromMessage: message.id, status: 'draft', summary: read.summary, steps: read.steps, ...(read.remove ? { remove: read.remove } : {}), ...(read.questions ? { questions: read.questions } : {}), review: true, revision: 0, artifacts: {}, stepOutcomes: {}, planner: { provider: message.provider || null, model: message.model || null, effort: null } } });
    this.adopt(c, id);
    const plan = (c.orchestrations || []).find(item => item.id === id);
    if (plan?.status !== 'moved') throw fail(plan?.summary || 'The cards couldn’t be added to the Plan.');
    return { cards: plan.cards.length };
  }
  saveDraftUndo(c, entry) {
    let map = this.draftUndos.get(c.id);
    if (!map) { map = new Map(); this.draftUndos.set(c.id, map); }
    const id = randomUUID();
    map.set(id, entry);
    if (map.size > 50) map.delete(map.keys().next().value);
    return id;
  }
  // Whether a card has what it needs to run: an agent or Smart routing, and, for a major card, a subtask still to do.
  needsSubtasks(card) { return Boolean(card.split || card.subtasks?.length) && !(card.subtasks || []).some(item => item.status !== 'done'); }
  runnable(card) { return Boolean(card.agent || card.auto) && !this.needsSubtasks(card); }
  // Accepting keeps the card as you left it and takes away the draft mark: a new card that can run goes to Ready, a major
  // card waits in Backlog until it has subtasks, and a changed card goes back to its column. A card marked to remove is
  // removed, and one merged into another hands the cards that waited for it to that card.
  // Accepting several keeps their order. Discarding removes new cards, and the cards that waited for one stop waiting; a
  // changed card goes back to how it was, and a card marked to remove stays.
  // Both record an undo snapshot so an accidental accept or discard can be reversed before the cards start running.
  drafts(c, { action, ids, undoId } = {}) {
    if (!['accept', 'discard', 'undo'].includes(action)) throw fail('Accept or discard the drafts.', 400);
    if (action === 'undo') return this.undoDrafts(c, undoId);
    if (!Array.isArray(ids) || !ids.length) throw fail('Choose the drafts.', 400);
    const chosen = [...new Set(ids)].map(id => this.find(c, id));
    for (const card of chosen) if (!card.draft) throw fail(`“${card.title}” isn’t a draft.`);
    // Queued messages wait while a drafted plan's cards are undecided, so they look again once they are, and so do the
    // cards an update's draft held.
    setTimeout(() => { this.main.queue?.tick(c); this.main.tasks?.tick(c); }, 0);
    const chosenIds = new Set(chosen.map(card => card.id)), ordered = [...chosen].sort((a, b) => a.order - b.order);
    // The undo snapshot: the cards as they are, and what every other card waiting for one of them waits for.
    const links = this.cards(c).filter(other => !chosenIds.has(other.id) && (other.dependsOn || []).some(dep => chosenIds.has(dep))).map(other => ({ cardId: other.id, dependsOn: [...other.dependsOn] }));
    const undoId$ = this.saveDraftUndo(c, { kind: action, cards: ordered.map(card => structuredClone(card)), links });
    this.settleUpdates(c, ordered, action);
    if (action === 'discard') {
      for (const card of ordered) {
        if (!this.cards(c).some(item => item.id === card.id)) continue;
        if (card.draft.was) this.update(c, card, this.restored(c, card, card.draft.was));
        else this.remove(c, card.id);
      }
      return { discarded: chosen.length, ids: ordered.map(card => card.id), undoId: undoId$ };
    }
    const at = new Date().toISOString(), removing = ordered.filter(item => item.draft.remove);
    for (const card of ordered.filter(item => !item.draft.remove)) {
      const was = card.draft.was, back = was && !was.draft ? was.column : null;
      const column = back === 'backlog' || !this.runnable(card) ? 'backlog' : 'ready';
      this.update(c, card, { draft: null, column, order: column === card.column ? card.order : back === column && was.order != null ? was.order : this.lastOrder(c, column) + 1, acceptedDraftAt: at });
    }
    for (const card of removing) {
      const target = card.draft.into ? this.cards(c).find(item => item.id === card.draft.into) : null;
      if (target) for (const other of this.cards(c).filter(item => item.id !== target.id && item.dependsOn?.includes(card.id))) {
        const next = [...new Set(other.dependsOn.map(id => id === card.id ? target.id : id))];
        if (!other.dependsOn.includes(target.id) && this.reaches(c, [target.id], other.id)) continue;
        this.update(c, other, { dependsOn: next });
      }
      this.remove(c, card.id);
    }
    return { accepted: chosen.length, ids: ordered.map(card => card.id), undoId: undoId$ };
  }
  // Undo puts the chosen cards back as they were before the accept or discard, cards it removed included, and what the
  // cards around them waited for. It stops once a card has started.
  undoDrafts(c, undoId) {
    if (typeof undoId !== 'string' || !undoId) throw fail('Nothing left to undo.', 400);
    const map = this.draftUndos.get(c.id), entry = map?.get(undoId);
    if (!entry) throw fail('Nothing left to undo.', 404);
    const present = id => this.cards(c).find(item => item.id === id);
    for (const item of entry.cards) {
      const card = present(item.id);
      if (!card) continue;
      if (card.draft) throw fail(`“${card.title}” is already a draft.`);
      if (!['backlog', 'ready'].includes(card.column) || (card.task && card.task !== item.task) || (card.attempts?.length || 0) > (item.attempts?.length || 0)) throw fail(`“${card.title}” has already run or moved, so ${entry.kind === 'accept' ? 'accepting' : 'discarding'} it can’t be undone.`);
    }
    const missing = entry.cards.filter(item => !present(item.id)), room = LIMITS.cards - this.cards(c).length;
    if (missing.length > room) throw fail(`Not enough room on the Plan to bring ${missing.length} ${missing.length === 1 ? 'card' : 'cards'} back.`);
    map.delete(undoId);
    const known = new Set([...this.cards(c).map(item => item.id), ...missing.map(item => item.id)]), back = new Set(missing.map(item => item.id));
    for (const snapshot of missing) {
      const card = structuredClone(snapshot);
      card.dependsOn = (card.dependsOn || []).filter(dep => known.has(dep));
      this.main.record(c, { type: 'board_card', card });
    }
    // A card still on the Plan gets back its draft and place; one a discard put back as it was gets its drafted version.
    const keys = entry.kind === 'accept' ? ['draft', 'column', 'order', 'acceptedDraftAt'] : ['title', 'notes', 'checks', 'group', 'role', 'artifact', 'check', 'files', 'tier', 'dependsOn', 'draft', 'column', 'order', 'at', 'revision'];
    for (const snapshot of entry.cards) {
      const card = present(snapshot.id);
      if (!card || back.has(snapshot.id)) continue;
      const changes = Object.fromEntries(keys.filter(key => JSON.stringify(card[key] ?? null) !== JSON.stringify(snapshot[key] ?? null)).map(key => [key, structuredClone(snapshot[key] ?? null)]));
      if (changes.dependsOn) { changes.dependsOn = changes.dependsOn.filter(dep => known.has(dep)); if (this.reaches(c, changes.dependsOn, card.id)) delete changes.dependsOn; }
      if (Object.keys(changes).length) this.update(c, card, changes);
    }
    for (const link of entry.links || []) {
      const other = present(link.cardId);
      if (!other) continue;
      const current = other.dependsOn || [];
      const restored = link.dependsOn.filter(dep => known.has(dep) && (current.includes(dep) || back.has(dep) || entry.cards.some(item => item.id === dep)));
      const merged = [...new Set([...restored, ...current.filter(dep => !entry.cards.some(item => item.draft?.into === dep) || link.dependsOn.includes(dep))])].slice(0, LIMITS.dependsOn);
      if (merged.length !== current.length || merged.some((id, index) => id !== current[index])) {
        if (!this.reaches(c, merged, other.id)) this.update(c, other, { dependsOn: merged });
      }
    }
    setTimeout(() => this.main.queue?.tick(c), 0);
    return { undone: entry.kind, count: entry.cards.length, ids: entry.cards.map(item => item.id) };
  }

  // ---- Suggest next (#162)
  // One read-only run from any open card: reads that card, its result if finished, its open upstream and downstream
  // cards, and the open Plan titles/groups (never closed cards), then proposes 1 to 3 follow-up draft cards.
  suggestPrompt(c, card, answers = '') {
    if (this.closed(c, card)) throw fail(c.planClosed ? 'This Plan is closed to agents. Open it to agents before suggesting next cards.' : `“${card.title}” is closed to agents. Open it to agents before suggesting next cards.`);
    const open = new Set(this.open(c).map(item => item.id)), all = this.list(c), openCards = all.filter(item => open.has(item.id));
    const folder = id => this.folders().find(item => item.id === id)?.name || '';
    const cardBlock = (item, heading) => {
      const lines = [heading, ''];
      const facts = [`Status: ${item.draft ? 'Draft, not accepted yet' : COLUMN_NAME[item.column]}`];
      if (item.group) facts.push(`Group: ${item.group}`);
      if (item.role && item.role !== 'builder') facts.push(`Role: ${item.role}`);
      if (item.artifact) facts.push(`Produces: ${ARTIFACT_NAME[item.artifact]}`);
      if (item.files?.length) facts.push(`Files: ${item.files.join(', ')}`);
      if (item.check) facts.push(`Acceptance check: ${item.check}`);
      if (this.folders().length > 1 && folder(this.folderOf(item) || this.folders()[0].id)) facts.push(`Works in: ${folder(this.folderOf(item) || this.folders()[0].id)}`);
      lines.push(...facts.map(f => `- ${f}`), '');
      if (item.notes) lines.push(item.notes, '');
      if (item.checks?.length) lines.push('Done means:', '', ...item.checks.map(chk => `- [${chk.done ? 'x' : ' '}] ${chk.text}`), '');
      if (item.subtasks?.length) lines.push('Subtasks:', '', ...item.subtasks.map((sub, i) => `${i + 1}. [${sub.status === 'done' ? 'x' : ' '}] ${sub.title}`), '');
      const said = this.comments(c, item.id).filter(comment => comment.by?.kind === 'you');
      if (said.length) lines.push('The person’s comments:', '', ...said.map(comment => `- ${comment.at.slice(0, 10)}: ${comment.text.replace(/\n/g, '\n  ')}`), '');
      const relayed = this.agentComments(c, item);
      if (relayed.length) lines.push(relayed[0], '', ...relayed.slice(1), '');
      const earlier = (c.parallelTasks || []).filter(task => task.board?.cardId === item.id && ['complete', 'integrated', 'kept'].includes(task.status)).at(-1);
      if (earlier || item.result) {
        const result = {
          status: earlier?.status || item.result?.status,
          branch: earlier?.integration?.branch || null,
          files: earlier?.stepResult?.files || [],
          summary: earlier?.stepResult?.summary || item.result?.summary || '',
          check: earlier?.stepCheck && earlier.stepCheck.status !== 'running' ? earlier.stepCheck : item.result?.tests ? { outcome: item.result.tests, ...(item.result.testCommand ? { command: item.result.testCommand } : {}), ...(item.result.testsReason ? { reason: item.result.testsReason } : {}) } : null,
        };
        const outLines = upstreamLines(item, result);
        if (!result.files.length && item.result?.files != null) outLines.unshift(`  Changed ${item.result.files} ${item.result.files === 1 ? 'file' : 'files'}.`);
        if (outLines.length) lines.push('Result from running this card:', ...outLines.map(line => line.replace(/^  /, '- ')), '');
      }
      return lines.join('\n');
    };
    const upstream = (card.dependsOn || []).filter(id => open.has(id)).map(id => openCards.find(item => item.id === id)).filter(Boolean);
    const downstream = openCards.filter(other => other.id !== card.id && (other.dependsOn || []).includes(card.id));
    const shownIds = new Set([card.id, ...upstream.map(i => i.id), ...downstream.map(i => i.id)]);
    const otherOpen = openCards.filter(other => !shownIds.has(other.id));
    const parts = [
      `Suggest 1 to 3 follow-up cards to come next after the card “${card.title.replace(/\s+/g, ' ')}”. This is a read-only planning run: inspect the project as needed, but do not edit files or run commands that change anything.`,
      '',
      planningMethod,
      '',
      cardBlock(card, `# Target card: ${card.title.replace(/\s+/g, ' ')}`),
    ];
    if (upstream.length) {
      parts.push('# Upstream cards that this card waits for', '', ...upstream.map(item => cardBlock(item, `## ${item.title.replace(/\s+/g, ' ')}`)));
    }
    if (downstream.length) {
      parts.push('# Cards already waiting for the target card (do not duplicate these)', '', ...downstream.map(item => `- “${item.title.replace(/\s+/g, ' ')}” (${item.draft ? 'Draft' : COLUMN_NAME[item.column]}${item.group ? `, group: ${item.group}` : ''})${item.notes ? `: ${clip(item.notes.replace(/\s+/g, ' '), 180)}` : ''}`), '');
    }
    if (otherOpen.length) {
      parts.push('# Other open cards in this Plan', '', ...otherOpen.map(item => `- “${item.title.replace(/\s+/g, ' ')}” (${item.draft ? 'Draft' : COLUMN_NAME[item.column]}${item.group ? `, group: ${item.group}` : ''})`), '');
    }
    parts.push(
      'Return only a JSON object with summary (one or two sentences), questions (an array of up to 5 questions you need the person to answer before you can suggest, usually empty; each an object with question, the short question, and options, 2 to 4 short answers the person can choose from, the one you recommend first) and steps (an array of 1 to 3 follow-up cards, in order, to come after the target card). When questions has any, return steps [] and say in summary what you’ll suggest once they answer: you suggest after their answers, so no cards are drafted and thrown away. Each card has title (short), instructions (what to do and how to know it is done), done (1 to 5 short statements of what done means), files (at most 12 folders or files it expects to change, as paths relative to the project; name a folder rather than many files inside it), tier ("light" for a small well-defined change, "standard" for a focused change, "deep" for complex reasoning), dependsOn (the numbers of earlier cards within this steps array that it needs, starting at 1; leave [] if it directly follows the target card), phase (a short group/phase name, or leave null to keep the target card’s group), and optional role ("builder", "reviewer", "frontend", "backend", "database", "design", "qa"), optional artifact ("contract", "schema", "diff", "test_evidence", "findings", "design") and optional check (a command that tests the card, only when the project has one; it runs from the root of the folder the card works in, so never cd to another folder, and give a card in another folder its own check there). Do not choose agents or models.',
      ...(folderRule(this.folders()) ? [folderRule(this.folders(), { otherwise: 'without one it works in the target card’s folder' })] : []),
      ...(answers ? ['', '# The person’s answers to your questions', '', 'You asked the person these questions before suggesting. Here are their answers. Suggest the follow-up cards now with them, and don’t ask again what they answered. Where they left a question unanswered, go with the option you recommended and say which in the summary. Ask again only when their answers raise a new decision that would change the cards.', '', answers] : []),
    );
    return parts.join('\n');
  }
  draftSuggested(c, card, parsed, { suggestId, by = null } = {}) {
    const steps = parsed.steps || [], room = LIMITS.cards - this.cards(c).length;
    if (steps.length > room) throw fail(`This suggestion has ${steps.length} cards, and the Plan has room for ${Math.max(0, room)} more. Remove some finished cards, then suggest again.`);
    const ids = new Map(steps.map(step => [step.id, randomUUID()])), notes = reviewDraft(steps), now = new Date().toISOString();
    // Plan checks against the target card and its open ancestors for root suggested cards.
    const openCards = this.open(c), openSet = new Set(openCards.map(item => item.id)), ancestors = [], seen = new Set(), queue = [card.id];
    while (queue.length) {
      const atId = queue.shift();
      if (seen.has(atId) || !openSet.has(atId)) continue;
      seen.add(atId);
      const found = this.cards(c).find(item => item.id === atId);
      if (!found) continue;
      ancestors.push(found);
      for (const dep of found.dependsOn || []) queue.push(dep);
    }
    const BUILDS = ['builder', 'frontend', 'backend', 'database'], CHECKS = ['qa', 'reviewer'], CONTRACTS = ['contract', 'schema'], SPECIALIST_BUILDS = ['frontend', 'backend', 'database'];
    for (const step of steps) {
      if (step.dependsOn?.length) continue;
      const list = (notes[step.id] ||= []);
      if (BUILDS.includes(step.role || 'builder') && CHECKS.includes(card.role || 'builder')) {
        list.push(`It builds on “${card.title}”, a ${card.role === 'qa' ? 'QA' : 'review'} card. Checks should come after the work they check.`);
      }
      if (CONTRACTS.includes(step.artifact)) {
        const built = ancestors.filter(other => BUILDS.includes(other.role || 'builder') && !CONTRACTS.includes(other.artifact));
        if (built.length) {
          list.push(`This ${step.artifact} comes after building work (${built.map(other => `“${other.title}”`).join(', ')}). Contracts should come before the cards that use them.`);
        }
      }
      if (SPECIALIST_BUILDS.includes(step.role) && !CONTRACTS.includes(step.artifact)) {
        const group = step.phase ? step.phase.slice(0, LIMITS.group) : (card.group || null);
        const missing = openCards.filter(other => other.id !== card.id && !other.draft && other.column !== 'done' && !seen.has(other.id) && (other.group || null) === (group || null) && (other.artifact === 'contract' || (other.artifact === 'schema' && ['database', 'backend'].includes(step.role)) || (other.artifact === 'design' && step.role === 'frontend')));
        if (missing.length) {
          list.push(`It doesn’t wait for ${missing.map(other => `“${other.title}”`).join(' and ')}, which defines the ${missing[0].artifact}. Have it depend on that card so the ${missing[0].artifact} runs first.`);
        }
      }
    }
    // Canvas placement: if the target card has a saved place, lay suggested cards out neatly to its right.
    const stepById = new Map(steps.map(step => [step.id, step])), depthOf = new Map(), rowAtDepth = new Map();
    const deep = (stepId, trail = new Set()) => {
      if (depthOf.has(stepId)) return depthOf.get(stepId);
      if (trail.has(stepId)) return 0;
      trail.add(stepId);
      const d = Math.max(-1, ...(stepById.get(stepId)?.dependsOn || []).map(dep => deep(dep, trail))) + 1;
      depthOf.set(stepId, d);
      return d;
    };
    const clampPos = value => Math.max(-REACH, Math.min(REACH, Math.round(value)));
    const batch = { id: suggestId, kind: 'suggest', cardId: card.id, cardTitle: card.title, summary: parsed.summary || '', ...(parsed.questions?.length ? { questions: parsed.questions } : {}) };
    const source = { kind: 'suggest', cardId: card.id, summary: parsed.summary || '' };
    const made = steps.map((step, index) => {
      let atProp = {};
      if (card.at) {
        const d = deep(step.id), row = rowAtDepth.get(d) || 0;
        rowAtDepth.set(d, row + 1);
        atProp = { at: { x: clampPos(card.at.x + (d + 1) * 290), y: clampPos(card.at.y + row * 130) } };
      }
      const input = { title: step.title, notes: step.instructions, checks: (step.done || []).map(item => ({ text: item.slice(0, LIMITS.check), done: false })), role: step.role || 'builder', artifact: step.artifact || null, check: step.check || null, files: (step.files || []).slice(0, LIMITS.files), tier: step.tier || 'standard', group: step.phase ? step.phase.slice(0, LIMITS.group) : (card.group || null), labels: [], folderId: this.folderNamed(step.folder) || this.folderOf(card) || this.folderGuess({ files: step.files }), dependsOn: [], split: true, ...atProp };
      const fields = this.clean(c, input);
      const stepDeps = step.dependsOn.map(id => ids.get(id)).filter(Boolean);
      return { id: ids.get(step.id), ...fields, agent: null, auto: true, dependsOn: stepDeps.length ? stepDeps : [card.id], column: 'backlog', order: this.lastOrder(c, 'backlog') + 1 + index, revision: 1, createdBy: 'agent', createdAt: now, updatedAt: now, attempts: [], source, draft: { by, at: now, batch, notes: notes[step.id] || [] } };
    });
    for (const madeCard of made) this.main.record(c, { type: 'board_card', card: madeCard });
    return made.map(madeCard => madeCard.id);
  }
  suggest(c, id, input = {}) {
    if (this.closing) throw fail('Codeshi is shutting down.');
    const card = this.find(c, id);
    if (this.closed(c, card)) throw fail(c.planClosed ? 'This Plan is closed to agents. Open it to agents before suggesting next cards.' : `“${card.title}” is closed to agents. Open it to agents before suggesting next cards.`);
    if (this.cards(c).length >= LIMITS.cards) throw fail(`This Plan already has ${LIMITS.cards} cards. Remove some finished cards first.`);
    const answer = text(input.answers, 6000, 'answers'), previous = c.boardSuggest;
    let answers = '', selection = input;
    if (answer || input.asked != null) {
      if (!answer || !input.asked || previous?.id !== input.asked || previous.kind !== 'suggest' || previous.cardId !== card.id || previous.status !== 'complete' || previous.cards?.length || !previous.questions?.length) throw fail('Those questions are gone. Suggest next from the card again.');
      answers = text([previous.answers, `Questions:\n${previous.questions.map(item => `- ${item.question}`).join('\n')}`, `Answers:\n${answer}`].filter(Boolean).join('\n\n'), planLimits.goal, 'answers');
      // Answering continues the same choice. Current billing, access and budget checks still run for every invocation.
      selection = { ...input, provider: previous.provider, model: previous.model, effort: previous.effort };
    }
    return this.job(c, selection, { kind: 'suggest', cardId: card.id, cardTitle: card.title, answers, prompt: this.suggestPrompt(c, card, answers), finish: (reply, by, jobId) => {
      const currentCard = this.cards(c).find(item => item.id === card.id);
      if (!currentCard) return { status: 'failed', summary: 'The card was removed before the suggestions finished.', cards: [] };
      if (this.closed(c, currentCard)) return { status: 'failed', summary: 'The card or Plan was closed to agents before the suggestions finished.', cards: [] };
      const parsed = parseSuggest(reply);
      if (parsed.status === 'questions') return { status: 'complete', summary: parsed.summary, questions: parsed.questions, cards: [] };
      if (parsed.status !== 'draft') return { status: 'failed', summary: parsed.summary, cards: [] };
      const created = this.draftSuggested(c, currentCard, parsed, { suggestId: jobId, by });
      return { status: 'complete', summary: parsed.summary, cards: created };
    } });
  }

  // ---- Update the Plan from a card's findings
  // A finished card, such as research or a review, often finds what the Plan didn't know: a card that's wrong, one that's
  // no longer needed, or work no card covers. One read-only run reads its whole answer and the open Plan with each card's
  // Id, and drafts the changes the findings call for: new cards, changes to cards in Backlog or Ready, and cards to remove
  // or merge. They arrive as one draft, named after the card, to accept or discard like any other; nothing changes until
  // you accept. Questions the findings leave for you come back as the draft's questions rather than guesses. When nothing
  // needs to change, the run says so and the Plan stays as it is.
  updatable(c, card) {
    if (this.closed(c, card)) return c.planClosed ? 'This Plan is closed to agents. Open it to agents before updating it.' : `“${card.title}” is closed to agents. Open it to agents before updating the Plan from it.`;
    if (card.draft) return `An agent drafted “${card.title}”. Accept it before updating the Plan from it.`;
    if (!card.result || !['review', 'done'].includes(card.column)) return `“${card.title}” hasn’t finished yet, so it has nothing to update the Plan with.`;
    if (this.task(c, card) && LIVE.has(this.task(c, card).status)) return `“${card.title}” is working again. Wait until it finishes.`;
    return '';
  }
  updatePrompt(c, card, answers = '', replaces = null, askedBefore = null) {
    const why = this.updatable(c, card); if (why) throw fail(why);
    const title = card.title.replace(/\s+/g, ' '), read = this.answer(c, card.id), found = read.text.trim() || card.result?.summary || '';
    if (!found) throw fail(`“${card.title}” reported nothing to update the Plan with.`);
    // The report, then what the person asked it afterwards and what it answered, newest last.
    const asked = read.followUps.map((item, index) => `## Follow-up ${index + 1}\n\nThe person asked: ${clip(item.ask, 2000)}\n\nIt answered:\n\n${clip(item.text, 8000)}`).join('\n\n');
    // Earlier updates from this card are already on the Plan, or were turned down: this one adds only what they didn't.
    const outcome = item => item.added + item.changed + item.removed === 0 ? 'found nothing to change' : item.accepted && item.discarded ? `${item.accepted} of its changes accepted, ${item.discarded} discarded` : item.accepted ? 'its changes were accepted and are in the Plan below' : item.discarded ? 'its changes were discarded by the person' : 'its changes are still a draft on the Plan';
    const earlier = (card.updates || []).filter(item => item.id !== replaces && item.id !== askedBefore).map(item => `- ${item.at.slice(0, 16).replace('T', ' ')}: ${[item.added && `${item.added} new`, item.changed && `${item.changed} changed`, item.removed && `${item.removed} removed`].filter(Boolean).join(', ') || 'no cards'}; ${outcome(item)}.${item.summary ? ` ${clip(item.summary, 400)}` : ''}`);
    const plan = this.agentText(c, [], { whole: true, ids: true });
    // Cards queued in a run that haven't started can still change (draft): they're taken out of the run if they do.
    const queued = this.cards(c).filter(item => item.column === 'doing' && !this.closed(c, item) && this.task(c, item)?.status === 'waiting');
    const request = [
      `The card “${title}” (Id ${this.refOf(c, card.id)}) has finished, and its findings are below. Update the Plan so it reflects what they found. Base every change on the findings, not on general improvements.`,
      '- Change cards whose instructions, files, done statements, phase or order the findings show are wrong or incomplete, and put what each card needs to know from the findings in its instructions: names, paths, numbers and decisions. Its agent may not see the findings.',
      '- Remove cards the findings show aren’t needed, and merge cards that turn out to be the same work.',
      '- Add cards for work the findings call for that no card covers.',
      `- A card that will build on the findings can wait for “${title}” (its Id, as a string, in dependsOn), so its report is passed to it when it starts.`,
      `- Don’t change, merge or remove “${title}” itself.`,
      ...(queued.length ? [`- These cards show as Doing but haven’t started: they are queued to run. You may change or remove them like cards in Ready: ${queued.slice(0, 40).map(item => `“${item.title.replace(/\s+/g, ' ')}” (Id ${this.refOf(c, item.id)})`).join(', ')}.`] : []),
      `- Questions the findings end with, such as under “Questions for you”, are for “${title}” itself: the person answers them in its task, where it carries on. Don’t ask them again, and don’t draft cards for them or for their answers.`,
      `- Follow-ups to “${title}”’s own work, such as a related small fix, a polish or a check it could have made, belong to that card, not to new cards. Leave them out. Add a card only for separate work another agent would do on its own.`,
      '- Ask before you draft. When the findings leave the person something to decide about the Plan that would change the update, return only those questions with the answers to choose from, steps [] and no remove, and say in the summary what you’ll draft once they answer. Don’t decide it for them. Settle smaller choices with the option you’d recommend, and say which in the summary.',
      '- When the findings call for no change to the Plan, return steps [], no remove and no questions, with a summary that says why.',
      '',
      `# Findings of “${title}”`,
      '',
      clip(found, asked ? 20000 : 30000),
      '',
      ...(asked ? ['# After the findings', '', 'The person asked the card more after it reported. Where an answer below corrects or adds to the findings, the answer wins.', '', clip(asked, 12000), ''] : []),
      ...(earlier.length ? ['# Earlier updates from these findings', '', 'The Plan was already updated from this card. Accepted changes are in the Plan below: don’t add them again. Don’t redo what the person discarded unless something after the findings calls for it.', '', ...earlier, ''] : []),
      // Answers to the questions the last update asked: before it drafted, or with a draft that this one replaces.
      ...(answers ? ['# The person’s answers to your questions', '', replaces ? 'You drafted an update from these findings and asked the person some questions. Here are their answers. Draft the update again with them: keep what still fits, change what the answers affect, and don’t ask again what they answered.' : 'You asked the person these questions before drafting. Here are their answers. Draft the update now with them, and don’t ask again what they answered.', '', clip(answers, 6000), ''] : []),
      '# Plan.md',
      '',
      plan.text.trim(),
    ].join('\n');
    return planningRequest(request, { revising: true, folders: this.folders() });
  }
  // Each update a card's findings made is kept on the card: when, by whom, what it drafted and what you did with it, and
  // which report it read. The card then says the Plan was updated instead of offering it again, and offers it again only
  // when the card has said more since. A redraft from your answers takes the place of the draft it answered.
  noteUpdate(c, card, { id, by, summary, questions = 0, replaces = null, added = 0, changed = 0, removed = 0 }) {
    const task = this.task(c, card), thread = task ? this.thread(c, task) : { report: null, followUps: [] };
    const entry = { id, at: new Date().toISOString(), provider: by?.provider || null, model: by?.model || null, summary: clip(summary || '', 800), added, changed, removed, questions, accepted: 0, discarded: 0, basis: { report: thread.report?.runId || null, followUps: thread.followUps.length } };
    this.update(c, card, { updates: [...(card.updates || []).filter(item => item.id !== replaces), entry].slice(-10) });
  }
  // What you did with an update's drafts, counted on the card it came from.
  settleUpdates(c, cards, action) {
    const tally = new Map();
    for (const card of cards) {
      const batch = card.draft?.batch;
      if (batch?.kind !== 'update' || !batch.cardId) continue;
      const key = `${batch.cardId}\n${batch.id}`; tally.set(key, (tally.get(key) || 0) + 1);
    }
    for (const [key, count] of tally) {
      const [cardId, batchId] = key.split('\n'), source = this.cards(c).find(item => item.id === cardId);
      if (!source?.updates?.some(item => item.id === batchId)) continue;
      const field = action === 'accept' ? 'accepted' : 'discarded', at = new Date().toISOString();
      this.update(c, source, { updates: source.updates.map(item => item.id === batchId ? { ...item, [field]: (item[field] || 0) + count, settledAt: at } : item) });
    }
  }
  updateFrom(c, id, input = {}) {
    if (this.closing) throw fail('Codeshi is shutting down.');
    const card = this.find(c, id), why = this.updatable(c, card);
    if (why) throw fail(why);
    // Your answers to the questions on a draft this card's update made: the new run reads them and replaces that draft.
    const answers = typeof input.answers === 'string' ? input.answers.trim() : '';
    const replaces = typeof input.replaces === 'string' && /^[\w-]{1,80}$/.test(input.replaces) && this.cards(c).some(item => item.draft?.batch?.id === input.replaces && item.draft.batch.kind === 'update' && item.draft.batch.cardId === card.id) ? input.replaces : null;
    // Or to the questions an update asked before drafting anything, which are still on the Plan.
    const asked = answers && !replaces && c.boardSuggest?.kind === 'update' && c.boardSuggest.cardId === card.id && c.boardSuggest.status === 'complete' && !c.boardSuggest.cards?.length && c.boardSuggest.questions?.length ? c.boardSuggest.id : null;
    if (answers && !replaces && !asked) throw fail('Those questions are gone. Update the Plan from the card again.', 409);
    const started = this.job(c, input, { kind: 'update', cardId: card.id, cardTitle: card.title, prompt: this.updatePrompt(c, card, answers, replaces, asked), finish: (reply, by, jobId) => {
      const current = this.cards(c).find(item => item.id === card.id);
      if (!current) return { status: 'failed', summary: 'The card was removed before the update finished.', cards: [] };
      if (this.closed(c, current)) return { status: 'failed', summary: 'The card or Plan was closed to agents before the update finished.', cards: [] };
      // Nothing to change is an answer too, not a failure.
      const none = noChanges(reply);
      if (none) { this.noteUpdate(c, current, { id: jobId, by, summary: none.summary, questions: none.questions.length, replaces: replaces || asked }); return { status: 'complete', summary: none.summary, cards: [], ...(none.questions.length ? { questions: none.questions } : {}) }; }
      const parsed = parsePlan(reply);
      if (parsed.status !== 'draft') return { status: 'failed', summary: parsed.summary, cards: [] };
      // The card itself stays as it is, whatever the reply asked.
      const self = ref => this.resolveRef(c, ref)?.id === current.id;
      const steps = parsed.steps.filter(step => !(step.card && self(step.card))).map(step => step.merges ? { ...step, merges: step.merges.filter(ref => !self(ref)) } : step);
      const remove = (parsed.remove || []).filter(ref => !self(ref));
      if (!steps.length && !remove.length) { this.noteUpdate(c, current, { id: jobId, by, summary: parsed.summary, questions: parsed.questions?.length || 0, replaces: replaces || asked }); return { status: 'complete', summary: parsed.summary, cards: [], ...(parsed.questions?.length ? { questions: parsed.questions } : {}) }; }
      const plan = { id: jobId, goal: `Update the Plan from “${current.title}”`, summary: parsed.summary, steps, ...(remove.length ? { remove } : {}), ...(parsed.questions?.length ? { questions: parsed.questions } : {}), ...(replaces && this.cards(c).some(item => item.draft?.batch?.id === replaces) ? { replaces } : {}) };
      const created = this.draft(c, plan, { by, from: { id: current.id, title: current.title } });
      const kinds = created.map(cardId => this.cards(c).find(item => item.id === cardId)?.draft).filter(Boolean);
      this.noteUpdate(c, current, { id: jobId, by, summary: parsed.summary, questions: parsed.questions?.length || 0, replaces: replaces || asked, added: kinds.filter(item => !item.was && !item.remove).length, changed: kinds.filter(item => item.was && !item.remove).length, removed: kinds.filter(item => item.remove).length });
      return { status: 'complete', summary: parsed.summary, cards: created };
    } });
    // While this card's own update holds the cards after it, the hold follows the newest run: the one answering its
    // questions, or the one you started again after it failed.
    const now = this.cards(c).find(item => item.id === card.id);
    if (now?.autoUpdate && !now.autoUpdate.released && started?.id) this.update(c, now, { autoUpdate: { ...now.autoUpdate, jobId: started.id, error: null, asking: false } });
    return started;
  }
  // Split with an agent (#162): one read-only run splits the cards you chose into subtasks, before any of them runs, so you
  // review the subtasks and choose who does each. A card that already has subtasks gets them replaced, unless one has
  // started. A major card in Backlog that can then run moves to Ready.
  splittable(c, card, except = null) {
    if (card.draft) return `An agent drafted “${card.title}”. Accept it before splitting it.`;
    if (this.splittingNow(c, card.id, except)) return `An agent is already splitting “${card.title}”.`;
    if (this.closed(c, card)) return `“${card.title}” is closed to agents.`;
    if (card.column === 'doing') return `An agent is working on “${card.title}”.`;
    if (card.column === 'done') return `“${card.title}” is done.`;
    if ((card.subtasks || []).some(item => item.status !== 'pending' && !(item.status === 'done' && card.subtasks.every(other => other.status === 'done')))) return `Some of “${card.title}”’s subtasks have already run. Clear them first.`;
    return '';
  }
  // Whether a split run is working on the card now, in the split list or (from before it) the Plan's one agent run.
  splittingNow(c, id, except = null) {
    const running = item => item?.status === 'running' && item.id !== except && (item.cardIds || [item.cardId]).includes(id);
    return (c.boardSplits || []).some(running) || (c.boardSuggest?.kind === 'split' && running(c.boardSuggest));
  }
  split(c, input = {}) {
    if (this.closing) throw fail('Codeshi is shutting down.');
    if (!Array.isArray(input.ids) || !input.ids.length) throw fail('Choose the cards to split.', 400);
    if (input.ids.length > 40) throw fail('Split up to 40 cards at a time.', 400);
    const chosen = [...new Set(input.ids)].map(id => this.find(c, id));
    for (const card of chosen) { const why = this.splittable(c, card); if (why) throw fail(why); }
    const ids = chosen.map(card => card.id), title = chosen.length === 1 ? chosen[0].title : `${chosen.length} cards`;
    return this.job(c, input, { kind: 'split', cardId: ids[0], cardTitle: title, cardIds: ids, prompt: splitCardsRequest(chosen.map(card => this.prompt(c, { ...card, source: null }).replace(/\n\nThis is a card from the project’s task board\.[\s\S]*$/, '')), { goals: [...new Set(chosen.map(card => card.source?.goal).filter(Boolean))] }), finish: (reply, by, jobId) => {
      let lists;
      try { lists = parseSplitCards(reply, ids.length); } catch (error) { return { status: 'failed', summary: error.message, cards: [] }; }
      const done = [], skipped = [];
      ids.forEach((id, index) => {
        const card = this.cards(c).find(item => item.id === id), list = lists[index];
        if (!card || !list || this.splittable(c, card, jobId)) { if (card) skipped.push(card.title); return; }
        this.update(c, card, { subtasks: list, split: true, splitAt: new Date().toISOString(), splitting: null, subtasksPaused: false, revision: card.revision + 1 });
        const now = this.find(c, id);
        if (now.column === 'backlog' && this.runnable(now)) this.update(c, now, { column: 'ready', order: this.lastOrder(c, 'ready') + 1, reason: null });
        done.push({ id, count: list.length });
      });
      if (!done.length) return { status: 'failed', summary: 'None of the cards could be split. Try again, or add their subtasks yourself.', cards: [] };
      const total = done.reduce((sum, item) => sum + item.count, 0);
      return { status: 'complete', summary: `Split ${done.length === 1 ? `“${this.find(c, done[0].id).title}”` : `${done.length} cards`} into ${total} ${total === 1 ? 'subtask' : 'subtasks'}.${skipped.length ? ` Left out: ${skipped.map(name => `“${name}”`).join(', ')}.` : ''}`, cards: done.map(item => item.id) };
    } });
  }
  // One read-only agent run for the Plan, beside the chat: Suggest next, a Plan update, or Split with an agent. Suggest
  // next and updates go one at a time per workspace. Splits only read, so several run at once, each on its own cards,
  // as Tasks at once allows; they keep their own list (c.boardSplits) and records.
  job(c, input, { kind, cardId, cardTitle, cardIds = null, answers = '', prompt: promptText, finish }) {
    const split = kind === 'split', type = split ? 'board_split' : 'board_suggest';
    if (!split && (this.suggestJobs.has(c.id) || c.boardSuggest?.status === 'running')) throw fail(c.boardSuggest?.kind === 'split' ? 'Wait for the current split to finish, or stop it first.' : c.boardSuggest?.kind === 'update' ? 'Wait for the Plan update to finish, or stop it first.' : 'Wait for the current suggestion to finish, or stop it first.');
    const provider = input.provider ?? c.provider;
    if (!PROVIDERS.includes(provider)) throw fail('Choose Codex, Claude or Gemini.', 400);
    const model = input.model ? text(input.model, 200, 'model') : null;
    const effort = input.effort || null;
    if ('billingConfirmed' in input && typeof input.billingConfirmed !== 'boolean') throw fail('Confirm billing explicitly.', 400);
    const billingConfirmed = input.billingConfirmed === true;
    this.main.checkRunSettings(provider, 'read', 'ask');
    this.main.validateSelection(model, 'auto', effort);
    this.main.admit?.(c);
    // Running side by side, a split takes one of the workspace's Tasks at once like any task.
    if (split) this.main.tasks?.admit(c, null);
    this.main.budget.assertCanStart(c, { task: null, provider, model });
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'codeshi-suggest-'));
    fs.chmodSync(directory, 0o700);
    let worker, savedId = null, job = null, watchedRun = null;
    try {
      const Worker = this.main.BrokerClass || this.main.constructor;
      worker = new Worker({ workspace: this.main.workspace, workspaces: this.main.workspaces, workspaceFolders: this.main.workspaceFolders, bins: this.main.configuredBins, googleRoot: this.main.googleRoot, accounts: this.main.accounts, dataDir: path.join(directory, 'journal'), lane: true });
      const conversation = worker.get(worker.create().id), suggestId = randomUUID(), requestId = `${kind}-${suggestId}`;
      const account = this.main.accountFor?.(c, provider, input.account ?? null) || null;
      const jobCost = run => ({ ...(run?.usage ? { usage: run.usage } : {}), ...(typeof run?.costUSD === 'number' ? { costUSD: run.costUSD } : {}), ...(run?.account?.billingSource ? { billingSource: run.account.billingSource } : {}), ...(run?.budgetEnforcement ? { budgetEnforcement: run.budgetEnforcement } : {}) });
      worker.budget.remainingSpend = () => this.main.budget.remainingSpend(c, suggestId);
      worker.budget.nativeStop = (run, options = {}) => this.main.budget.nativeStop(run, { ...options, c, taskId: suggestId, recordRunId: suggestId });
      worker.updateContext(conversation, c.context);
      const saved = { id: suggestId, kind, cardId, cardTitle, ...(cardIds ? { cardIds } : {}), ...(answers ? { answers } : {}), provider, model, effort };
      this.main.record(c, split ? { type, split: saved } : { type, suggest: saved });
      savedId = suggestId;
      let budgetSample = null;
      const progress = () => {
        const current = split ? (c.boardSplits || []).find(item => item.id === suggestId) || null : c.boardSuggest?.id === suggestId ? c.boardSuggest : null, run = conversation.activeRun;
        if (current && run?.pid && current.pid !== run.pid) this.main.record(c, { type: `${type}_process`, id: suggestId, pid: run.pid, pidStart: run.pidStart });
        if (current && run && worker.running) {
          const entry = conversation.taskBudgets?.[run.taskId]?.active[run.id];
          const sample = { began: Boolean(entry?.began), metadata: { ...(run.usage ? { usage: run.usage } : {}), ...(typeof run.costUSD === 'number' ? { costUSD: run.costUSD } : {}), ...(run.account ? { account: run.account } : {}), ...(run.effectiveModel ? { effectiveModel: run.effectiveModel } : {}), ...(run.budgetEnforcement ? { budgetEnforcement: run.budgetEnforcement } : {}) } };
          const signature = JSON.stringify(sample);
          if (signature !== budgetSample) { this.main.record(c, { type: `${type}_budget`, id: suggestId, ...sample }); budgetSample = signature; }
          watchedRun = worker.running;
          if (!this.main.budget.watches.has(watchedRun.id)) this.main.budget.watch(watchedRun, { owner: worker, c, taskId: suggestId, recordRunId: suggestId });
          this.main.budget.check(watchedRun);
          if (current.phase !== run.phase || current.toolCount !== (run.toolCount || 0)) {
            current.phase = run.phase; current.toolCount = run.toolCount || 0;
            this.main.emit('update', { conversationId: c.id });
          }
        }
      };
      worker.on('update', progress);
      worker.start(conversation, { text: promptText, provider, ...(account ? { account } : {}), model, effort, mode: 'read', approvalPolicy: 'ask', billingConfirmed, requestId });
      job = { id: suggestId, cardId, worker, conversation, directory, stopping: false, done: null };
      const key = split ? `${c.id}:split:${suggestId}` : c.id;
      this.suggestJobs.set(key, job);
      progress();
      job.done = worker.running.done.then(() => {
        const what = kind === 'split' ? 'splitting cards' : kind === 'update' ? 'updating the Plan' : 'suggesting next cards';
        const budget = jobCost(conversation.lastRun), budgetStop = watchedRun?.budgetStop?.message || null;
        if (job.stopping || conversation.lastRun?.status === 'interrupted') {
          this.main.record(c, { type: `${type}_result`, id: suggestId, status: 'interrupted', summary: clip(budgetStop || `Stopped ${what}.`, 500), cards: [], budget });
          return;
        }
        if (conversation.lastRun?.status !== 'complete') {
          const err = budgetStop || conversation.messages.filter(m => m.role === 'error').at(-1)?.text?.split('\n')[0];
          this.main.record(c, { type: `${type}_result`, id: suggestId, status: 'failed', summary: clip(err || (kind === 'split' ? 'The split did not finish.' : kind === 'update' ? 'The Plan update did not finish.' : 'Suggest next did not finish.'), 500), cards: [], budget });
          return;
        }
        const reply = conversation.messages.filter(m => m.role === 'assistant' && m.text?.trim()).at(-1)?.text || '';
        const result = finish(reply, { kind: 'agent', provider, model }, suggestId);
        this.main.record(c, { type: `${type}_result`, id: suggestId, ...result, summary: clip(result.summary || '', 1000), budget });
      }).catch(error => {
        this.main.record(c, { type: `${type}_result`, id: suggestId, status: 'failed', summary: clip(error.message, 500), cards: [] });
      }).finally(async () => {
        if (this.suggestJobs.get(key) === job) this.suggestJobs.delete(key);
        if (watchedRun) this.main.budget.unwatch(watchedRun);
        const cleanup = (async () => {
          await worker.close();
          fs.rmSync(directory, { recursive: true, force: true });
        })();
        this.suggestCleanups.add(cleanup);
        this.main.tasks?.tick(c);
        setTimeout(() => this.drainUpdates(c), 0);
        this.main.emit('update', { conversationId: c.id });
        try { await cleanup; } finally { this.suggestCleanups.delete(cleanup); }
      });
      job.done.catch(() => {});
      const view = this.view(c);
      return split ? view.splits.find(item => item.id === suggestId) || null : view.suggest;
    } catch (error) {
      if (savedId) this.main.record(c, { type: `${type}_result`, id: savedId, status: 'failed', summary: clip(error.message, 500), cards: [] });
      if (job) for (const [key, value] of this.suggestJobs) if (value === job) this.suggestJobs.delete(key);
      if (worker) worker.close().finally(() => fs.rmSync(directory, { recursive: true, force: true })).catch(() => {});
      else fs.rmSync(directory, { recursive: true, force: true });
      throw error;
    }
  }
  // With a split's id, stops that split; without one, Suggest next or the Plan update.
  stopSuggest(c, id = null) {
    const job = id ? this.suggestJobs.get(`${c.id}:split:${id}`) : this.suggestJobs.get(c.id);
    if (!job) throw fail(id ? 'That split has already finished.' : 'Nothing is suggesting cards right now.');
    job.stopping = true;
    const res = job.worker.stop(job.conversation.id);
    return { stopped: res.stopped };
  }
  dismissSuggest(c, id = null) {
    if (id && (c.boardSplits || []).some(item => item.id === id)) {
      if ((c.boardSplits || []).some(item => item.id === id && item.status === 'running')) throw fail('Stop the split before dismissing it.');
      this.main.record(c, { type: 'board_split_dismiss', id });
      return { dismissed: true };
    }
    if (c.boardSuggest?.status === 'running') throw fail('Stop suggesting before dismissing it.');
    if (c.boardSuggest) this.main.record(c, { type: 'board_suggest_dismiss', id: c.boardSuggest.id });
    // Dismissing an update's questions lets the cards it held go, and the next queued update start.
    this.main.tasks?.tick(c);
    setTimeout(() => this.drainUpdates(c), 0);
    return { dismissed: true };
  }
  async close() {
    this.closing = true;
    this.reviews.close();
    const jobs = [...this.suggestJobs.values()];
    for (const job of jobs) job.stopping = true;
    await Promise.all(jobs.map(job => job.worker.close()));
    await Promise.all([...jobs.map(job => job.done), ...this.suggestCleanups]);
  }

  // ---- Export (#97)
  // The board as Markdown that reads well without Codeshi: a Mermaid chart of the cards and what waits for what, then each
  // column's cards with everything you wrote on them. Task ids, run history and the agents' own summaries are left out.
  // Cards closed to agents (#97) are left out unless you ask for everything, since an export can end up where an agent
  // reads it; then each says it's closed.
  markdown(c, { now = new Date(), includeClosed = false } = {}) {
    const every = this.list(c), all = includeClosed ? every : every.filter(card => !this.closed(c, card)), short = new Map(all.map((card, index) => [card.id, `c${index + 1}`]));
    const folder = id => this.folders().find(item => item.id === id), folderName = id => { const found = folder(id); return found ? found.displayName || found.name : ''; };
    const closedCount = every.filter(card => this.closed(c, card)).length;
    const lines = ['# Plan', '', `Exported from Codeshi on ${now.toISOString().slice(0, 10)}. ${all.length} ${all.length === 1 ? 'card' : 'cards'}.${closedCount ? includeClosed ? ` ${closedCount === every.length ? 'The Plan is' : closedCount === 1 ? '1 card is' : `${closedCount} cards are`} closed to agents: keep this file where agents can’t read it.` : ` ${closedCount === 1 ? '1 card' : `${closedCount} cards`} closed to agents ${closedCount === 1 ? 'is' : 'are'} left out.` : ''}`, ''];
    if (all.length) {
      lines.push('```mermaid', 'flowchart LR');
      for (const card of all) lines.push(`  ${short.get(card.id)}["${label(card.title)}"]:::${card.column}`);
      for (const card of all) for (const id of card.dependsOn || []) if (short.has(id)) lines.push(`  ${short.get(id)} --> ${short.get(card.id)}`);
      lines.push('  classDef backlog fill:#f4f1ec,stroke:#9a958d', '  classDef ready fill:#eef3fb,stroke:#5b7fb8', '  classDef doing fill:#fdecea,stroke:#d9381e', '  classDef review fill:#fdf4e3,stroke:#c48a1a', '  classDef done fill:#eaf5ec,stroke:#3d8b4f', '```', '');
    }
    for (const column of COLUMNS) {
      const own = all.filter(card => card.column === column);
      if (!own.length) continue;
      lines.push(`## ${COLUMN_NAME[column]}`, '');
      for (const card of own) {
        lines.push(`### ${card.title.replace(/\s+/g, ' ')}`, '');
        const facts = [];
        if (card.draft) facts.push('Draft: drafted by an agent, not accepted yet');
        if (includeClosed && this.closed(c, card)) facts.push('Closed to agents');
        if (card.group) facts.push(`Group: ${card.group}`);
        if (card.role && card.role !== 'builder') facts.push(`Role: ${card.role}`);
        if (card.labels?.length) facts.push(`Labels: ${card.labels.join(', ')}`);
        facts.push(`Agent: ${card.agent ? `${card.agent.provider[0].toUpperCase()}${card.agent.provider.slice(1)}${card.agent.model ? ` (${card.agent.model}${card.agent.effort ? `, ${card.agent.effort}` : ''})` : ''}` : card.auto ? `Auto (${card.routingMode ? `${card.routingMode}, ` : ''}${card.tier || 'standard'})` : 'not chosen'}`);
        if (card.artifact) facts.push(`Produces: ${ARTIFACT_NAME[card.artifact]}`);
        if (card.files?.length) facts.push(`Files: ${card.files.join(', ')}`);
      if (card.attachments?.length) facts.push(`Attached: ${card.attachments.map(file => file.name).join(', ')}`);
        if (card.check) facts.push(`Acceptance check: \`${card.check.replace(/`/g, "'")}\``);
        if (this.folders().length > 1 && folderName(this.folderOf(card) || this.folders()[0].id)) facts.push(`Works in: ${folderName(this.folderOf(card) || this.folders()[0].id)}`);
        const after = (card.dependsOn || []).map(id => all.find(item => item.id === id)?.title).filter(Boolean);
        if (after.length) facts.push(`Waits for: ${after.map(title => `“${title.replace(/\s+/g, ' ')}”`).join(', ')}`);
        const ran = ['review', 'done'].includes(card.column) ? card.attempts?.at(-1) : null;
        if (ran?.provider) facts.push(`Done by: ${workedBy(ran.by || [ran])}`);
        if (card.result?.tests && ['review', 'done'].includes(card.column)) facts.push(`Tests: ${card.result.tests}`);
        if (card.acceptedAt && card.column === 'done') facts.push(`Accepted: ${card.acceptedAt.slice(0, 10)}`);
        if (card.reason && card.column === 'ready') facts.push(`Note: ${card.reason}`);
        lines.push(...facts.map(fact => `- ${fact}`), '');
        if (card.notes) lines.push(card.notes, '');
        if (card.checks?.length) lines.push('Done means:', '', ...card.checks.map(item => `- [${item.done ? 'x' : ' '}] ${item.text}`), '');
        if (card.subtasks?.length) lines.push('Subtasks:', '', ...card.subtasks.map((item, index) => `${index + 1}. [${item.status === 'done' ? 'x' : ' '}] ${item.title}`), '');
        const said = this.comments(c, card.id);
        if (said.length) lines.push('Comments:', '', ...said.map(item => `- ${author(item.by)}, ${item.at.slice(0, 10)}: ${item.text.replace(/\n/g, '\n  ')}`), '');
      }
    }
    return `${lines.join('\n').trimEnd()}\n`;
  }

  // ---- Running cards
  // The exact cards you chose, and nothing else. Each must be Ready with its agent, and each card it waits for must be Done
  // or chosen too; then a chosen card's task waits for those tasks. Every card is checked before any task is recorded, and
  // the tasks are recorded held, so a run that can't start starts nothing. Tasks at once and the task limits decide when
  // each starts, as for any task.
  // A schedule (src/schedules.mjs) runs its card with the access saved with it, an ID made from its time, and a note for
  // the agent; a repeating one can run a card again from Done.
  // A card on Auto (#162) runs with the agent the page shows for it now, sent in assignments as plan steps' were. In Flow
  // with routing on, it is chosen again when it starts, at the card's size, from fresh usage (#12); in Normal it runs with
  // exactly what was shown. A schedule can't run an Auto card, as it has no page to show the choice.
  // billingConfirmed (#108) is your yes, asked on the Plan before any card whose agent bills by use, or whose billing can't be
  // confirmed. Without it such a card's task stops when it starts, as any run does, so nothing is charged unasked. A schedule
  // never sends it, as no one is there to ask.
  // Flow's Run Ready (#132): with routing on, a card you ticked that has no agent of its own runs on Auto for this run, chosen
  // when it starts as an Auto card's is; the card itself stays as you left it. A card with an agent you chose keeps it.
  // shared, when given, is one limit on working minutes, new tokens and API spend for every card in the run together,
  // in place of the workspace's per-task ones: a card's task stops when the run has used it up, and a card that hasn't
  // started by then doesn't start. Only Flow takes it, and never with a parent, whose limits a split's parts already share.
  // flow, from a Flow schedule (src/schedules.mjs), is the Flow you agreed to when you saved it: its mode for the cards with
  // no agent, under a Flow policy of their own, whatever the workspace is set to when the time comes. The schedule sends the
  // agents routing picks for them now, and each is chosen again when it starts, as on the Plan.
  run(c, { ids, executionRevision, assignments = null, billingConfirmed = false, shared = undefined } = {}, { access = null, requestId = null, from = ['ready'], note = '', source = 'board', parent = null, flow = null } = {}) {
    if (!Array.isArray(ids) || !ids.length) throw fail('Choose the cards to run.', 400);
    if (typeof billingConfirmed !== 'boolean') throw fail('Confirm billing explicitly.', 400);
    // In the order they sit in Ready, which is their priority, then cards they wait for first.
    const chosen = [...new Set(ids)].map(id => this.find(c, id)).sort((a, b) => COLUMNS.indexOf(a.column) - COLUMNS.indexOf(b.column) || a.order - b.order), picked = new Set(chosen.map(card => card.id));
    const folders = this.folders(), mode = access?.mode || c.mode, approvalPolicy = access?.approvalPolicy || c.approvalPolicy || 'ask';
    const scheduled = Boolean(flow) && source === 'schedule' && !parent;
    const defaults = scheduled ? { ...this.main.execution.defaults(c), routingMode: flow.routingMode } : this.main.execution.defaults(c), who = new Map();
    const routed = scheduled || (Boolean(c.routing) && defaults.automation?.routing === true);
    const flowRun = scheduled || (routed && source === 'board' && !parent), limits = shared === undefined ? null : sharedLimits(shared);
    if (limits && !flowRun) throw fail('One limit for the whole run is for Flow’s Run Ready. Turn Flow on, or choose Auto in the model picker, to use it.', 400);
    for (const card of chosen) {
      const name = `“${card.title}”`;
      if (card.draft) throw fail(`An agent drafted ${name}. Accept it before running it.`);
      if (this.closed(c, card)) throw fail(c.planClosed ? 'This Plan is closed to agents. Open it to agents to run its cards.' : `${name} is closed to agents. Open it to agents to run it.`);
      if (!from.includes(card.column)) throw fail(card.column === 'doing' ? `${name} is still running.` : card.column === 'review' ? `${name} is waiting in Review.` : `${name} isn’t in Ready. Move it there to run it.`);
      if (this.needsSubtasks(card)) throw fail(card.subtasks?.length ? `Every subtask of ${name} is done. Add a subtask for what should change, or split it again.` : `${name} needs subtasks before it can run. Split it with an agent, or add them yourself.`);
      // A card with no agent runs on Auto in Flow's Run Ready, for this run only.
      const auto = card.auto === true || (flowRun && !card.agent);
      // Smart routing (#162) is chosen on the card, or on one of its subtasks, so it routes as Flow does even in Normal.
      const smart = auto || (card.subtasks || []).some(item => item.auto === true && item.status !== 'done');
      // Its mode is the card's own when you chose one there, otherwise the workspace's.
      // A schedule has no one to ask about charges, so its Auto picks stay on subscriptions.
      const routing = smart ? { mode: card.routingMode || defaults.routingMode || 'smart', planned: card.tier || null, ...(!scheduled && c.routing?.allowApi === true ? { allowApi: true } : {}) } : null;
      let pick = card.agent ? { provider: card.agent.provider, model: card.agent.model, effort: card.agent.effort, routing } : null;
      if (!pick && auto) {
        const given = assignments && typeof assignments === 'object' ? assignments[card.id] : null;
        if (!given || typeof given !== 'object' || !PROVIDERS.includes(given.provider)) throw fail(`${name} is on Auto. Run it from the Plan, which shows the agent Auto picks, or choose an agent for it.`, 400);
        const model = given.model ? text(given.model, 200, 'model') : null, effort = given.effort || null;
        this.main.validateSelection(model, 'auto', effort);
        pick = { provider: given.provider, model, effort, routing };
      }
      if (!pick) throw fail(`Choose an agent for ${name}.`, 400);
      const folderId = this.folderOf(card) || folders[0]?.id || null;
      if (!folderId || !folders.some(folder => folder.id === folderId)) throw fail(`Choose the folder ${name} works in.`, 400);
      for (const id of card.dependsOn || []) {
        const before = this.cards(c).find(item => item.id === id);
        if (before && before.column !== 'done' && !picked.has(id)) throw fail(`${name} waits for “${before.title}”, which isn’t done. Run them together, or finish that one first.`);
      }
      this.main.checkRunSettings(pick.provider, mode, approvalPolicy);
      const allowed = this.main.budget.allows(c, pick.provider, pick.model);
      if (!allowed.allowed) throw fail(`${name}: ${allowed.reason}`);
      who.set(card.id, pick);
    }
    // Verify specialist workflow ordering across chosen cards before starting any task (#89).
    const BUILDS = ['builder', 'frontend', 'backend', 'database'], CHECKS = ['qa', 'reviewer'], CONTRACTS = ['contract', 'schema'], SPECIALIST_BUILDS = ['frontend', 'backend', 'database'];
    const allCards = this.cards(c), cardMap = new Map(allCards.map(item => [item.id, item]));
    const ancestorsOf = startId => {
      const seen = new Set(), queue = [...(cardMap.get(startId)?.dependsOn || [])];
      while (queue.length) {
        const atId = queue.shift();
        if (seen.has(atId)) continue;
        seen.add(atId);
        queue.push(...(cardMap.get(atId)?.dependsOn || []));
      }
      return seen;
    };
    for (const card of chosen) {
      const role = card.role || 'builder', ancestors = ancestorsOf(card.id);
      for (const depId of ancestors) {
        const dep = cardMap.get(depId);
        if (!dep) continue;
        if (SPECIALIST_BUILDS.includes(role) && CHECKS.includes(dep.role)) {
          throw fail(`“${card.title}” (${role}) cannot depend on check card “${dep.title}” (${dep.role}). Integration and checks must run after implementation.`);
        }
        if (CONTRACTS.includes(card.artifact) && BUILDS.includes(dep.role || 'builder') && !CONTRACTS.includes(dep.artifact)) {
          throw fail(`“${card.title}” (${card.artifact}) cannot depend on build card “${dep.title}” (${dep.role || 'builder'}). Contracts and schemas must run before implementation.`);
        }
      }
      if (SPECIALIST_BUILDS.includes(role) && !CONTRACTS.includes(card.artifact)) {
        for (const other of allCards) {
          if (other.id === card.id || other.draft || other.column === 'done' || (other.group || null) !== (card.group || null)) continue;
          if (other.artifact === 'contract' && !ancestors.has(other.id)) {
            throw fail(`“${card.title}” (${role}) must depend on contract card “${other.title}”. Shared contracts must run before specialist implementation.`);
          }
          if (other.artifact === 'schema' && ['database', 'backend'].includes(role) && !ancestors.has(other.id)) {
            throw fail(`“${card.title}” (${role}) must depend on schema card “${other.title}”. Schema changes must run before dependent database and backend implementation.`);
          }
          // A design card (#125) settles the look before the frontend builds it. One that comes after this card, such as
          // a design review of it, doesn't hold it.
          if (other.artifact === 'design' && role === 'frontend' && !ancestors.has(other.id) && !ancestorsOf(other.id).has(card.id)) {
            throw fail(`“${card.title}” (frontend) must depend on design card “${other.title}”. A design is settled before the frontend builds it.`);
          }
        }
      }
    }
    // Cards a chosen card waits for start first.
    const order = [], placed = new Set(), visit = card => { if (placed.has(card.id)) return; placed.add(card.id); for (const id of card.dependsOn || []) if (picked.has(id)) visit(this.find(c, id)); order.push(card); };
    for (const card of chosen) visit(card);
    const tasks = {}, made = [], attempt = randomUUID().slice(0, 8);
    const batch = limits ? { id: `run-${attempt}`, limits, cards: order.length, startedAt: new Date().toISOString() } : null;
    try {
      for (const card of order) {
        const folderId = this.folderOf(card) || folders[0].id, policyId = randomUUID(), pick = who.get(card.id);
        const id = requestId ? (chosen.length === 1 ? requestId : `${requestId}-${card.id.slice(0, 8)}`) : `board-${card.id}-${attempt}`;
        // Files it saves that Git ignores, such as notes or screenshots under output/, would be lost with a copy, so a card
        // that names some waits for its folder rather than work in one (task-isolation.mjs).
        const ignoredFiles = card.files?.length ? ignoredPaths(folders.find(folder => folder.id === folderId).path, this.filesIn(card)) : [];
        // Normal: the card's own agent, model and effort, whatever the workspace's default is. An Auto card routed in Flow
        // runs under the workspace's own policy, which is what lets it be chosen again when it starts.
        // Smart cards run under a Flow policy of their own when the workspace isn't in Flow, as you chose Smart for them.
        // A card whose own mode differs from the workspace's gets a Flow policy in its mode, even in Flow.
        // A Flow schedule's cards always get one, in the mode saved with the schedule.
        const own = pick.routing && (scheduled || !(routed && pick.routing.mode === (defaults.routingMode || 'smart')));
        this.main.execution.ensure(c, policyId, pick.routing ? (own ? { config: { mode: 'flow', routingMode: pick.routing.mode }, source, requestId: id } : { source, requestId: id }) : { config: { mode: 'normal' }, source, requestId: id });
        // The text here is the card as it is now; the task is briefed again when it starts, with what earlier cards did.
        const role = card.role || 'builder', files = card.files?.length ? this.filesIn(card) : [];
        const task = this.main.tasks.start(c, { text: this.prompt(c, card) + (note ? `\n\n${note}` : ''), title: card.title, role, provider: pick.provider, model: pick.model, effort: pick.effort, ...(pick.routing ? { routing: pick.routing } : {}), mode, approvalPolicy, folderId, billingConfirmed, requestId: id, dependsOn: (card.dependsOn || []).filter(id => picked.has(id)).map(id => tasks[id]), executionRevision, ...(parent ? { parent } : {}), ...(ignoredFiles.length ? { ignoredFiles } : {}), ...(card.attachments?.length ? { attachments: card.attachments.map(file => file.id) } : {}) }, { held: true, batch, queueExecution: this.main.execution.token(c, policyId), board:{ cardId: card.id, revision: card.revision, run: attempt, role, ...(flowRun ? { flow: true } : {}), ...(card.group ? { group: card.group } : {}), ...(files.length ? { files } : {}), ...(note ? { note } : {}) } });
        tasks[card.id] = task.id; made.push(task.id);
      }
    } catch (error) {
      for (const id of made) { const task = this.main.tasks.find(c, id); if (task.status === 'waiting') this.main.tasks.finish(c, task, { status: 'cancelled' }); }
      throw error;
    }
    const now = new Date().toISOString();
    for (const card of order) {
      const pick = who.get(card.id), attemptRecord = { taskId: tasks[card.id], revision: card.revision, provider: pick.provider, model: pick.model, effort: pick.effort, ...(card.auto || (!card.agent && pick.routing) ? { auto: true } : {}), ...(batch ? { run: batch.id } : {}), startedAt: now };
      this.update(c, card, { column: 'doing', task: tasks[card.id], reason: null, result: null, ...(card.needsRecheck || card.invalidatedBy ? { needsRecheck: false, invalidatedBy: null } : {}), attempts: [...(card.attempts || []), attemptRecord].slice(-20) });
    }
    for (const id of made) this.main.tasks.update(c, this.main.tasks.find(c, id), { held: false, reason: 'Starting' });
    this.main.tasks.tick(c);
    return { tasks, cards: this.list(c), ...(batch ? { run: batch.id } : {}) };
  }
  // What the agent is told: the card as you wrote it, with what done means, its role, files, result and check, the plan it
  // came from, and, once results is given (when it starts), what each card it builds on did: its report, files and tests.
  prompt(c, card, results = {}) {
    const parts = [];
    if (card.source?.goal) parts.push('This card is part of a plan for:', card.source.goal, ...(card.source.summary ? ['', `Plan: ${card.source.summary}`] : []), '', 'Other agents do the other cards, so do only this one.', '');
    parts.push(`${card.title}${card.role && card.role !== 'builder' ? ` (${card.role})` : ''}`);
    if (card.notes) parts.push('', card.notes);
    if (card.files?.length) parts.push('', `Files or folders it expects to change: ${this.filesIn(card).join(', ')}`);
    if (card.checks?.length) parts.push('', 'Done means:', ...card.checks.map(item => `- ${item.text}`));
    if (card.check) parts.push('', `Acceptance check: ${ownCheck(card.check, this.folderPath(card))}`);
    if (card.attachments?.length) parts.push('', `Attached to this card, and given with this message: ${card.attachments.map(file => file.name).join(', ')}.`);
    if (card.artifact) parts.push('', `When you finish, your report is this card’s ${ARTIFACT_NAME[card.artifact].toLowerCase()}: the cards after it are told it.`);
    if (card.role === 'design') parts.push('', DESIGN_ROLE_NOTE);
    // A card closed to agents (#97) isn't named, and its result isn't passed on.
    const before = (card.dependsOn || []).map(id => this.cards(c).find(item => item.id === id)).filter(other => other && !this.closed(c, other));
    if (before.length) {
      const reported = before.some(other => results[other.id]);
      parts.push('', reported ? 'This builds on these cards, which have finished:' : `This builds on earlier cards: ${before.map(other => `“${other.title}”`).join(', ')}.`);
      if (reported) for (const other of before) parts.push(`- “${other.title}”${other.role && other.role !== 'builder' ? ` (${other.role})` : ''}`, ...(results[other.id] ? upstreamLines(other, results[other.id]) : []));
      if (reported) parts.push('', 'Those reports are what the earlier agents said. Check the files themselves before relying on them.');
    }
    // Only your own comments, newest kept when there are many: anyone else's reach an agent only once you accept them.
    const said = (card.comments || []).filter(item => item.by?.kind === 'you'), kept = [];
    let size = 0;
    for (const item of [...said].reverse()) {
      const line = `- ${item.at.slice(0, 10)}: ${item.text.replace(/\n/g, '\n  ')}`;
      if (kept.length && size + line.length > LIMITS.promptComments) break;
      kept.unshift(line); size += line.length;
    }
    if (kept.length) parts.push('', 'The person’s comments on this card, oldest first:', ...(kept.length < said.length ? [`(${said.length - kept.length} earlier ${said.length - kept.length === 1 ? 'comment' : 'comments'} left out.)`] : []), ...kept);
    // Agents' comments, once you accepted them, marked as what those agents said.
    const relayed = this.agentComments(c, card);
    if (relayed.length) parts.push('', ...relayed);
    // A Reviewer or QA card ends with a verdict the Plan reads (#89): pass, or what should change on which card.
    // Questions the person must answer go in one section the Plan shows under the card's result, with a box to answer them.
    // A card whose findings mean the Plan should change says so under its own heading, and the Plan updates from it.
    // With cards after it, its agent may leave comments on them (noticeComments): they're named, nearest first.
    const later = this.later(c, card), named = later.slice(0, AGENT_COMMENTS.named).map(other => `“${other.title.replace(/\s+/g, ' ')}”`);
    const comments = later.length ? [commentsRequest(`${named.join(', ')}${later.length > named.length ? ` and ${later.length - named.length} more` : ''}`)] : [];
    if (REVIEW_ROLES.includes(card.role)) parts.push('', 'This is a card from the project’s task board. Say what you checked and how, then give your verdict.', PLAN_CHANGES_REQUEST, ...comments, 'If something needs the person’s answer, list it under a heading “Questions for you”, one question per line, just before your verdict.', '', verdictRequest(card.role));
    else parts.push('', 'This is a card from the project’s task board. When you finish, say in a few sentences what you changed and how you checked it. You review nothing yourself: the person accepts the card.', PLAN_CHANGES_REQUEST, ...comments, 'If something about this card’s work needs the person’s answer, such as a choice between ways to do it or whether to also make a follow-up change, end with a heading “Questions for you” and list each question on its own line.');
    return parts.join('\n');
  }
  // ---- One way to run (#162)
  // The brief a card's task starts with, written when it starts: what each card it waits for actually did, from that card's
  // task in this run, or from its accepted result when it finished earlier. builtOn says which version of each it saw.
  brief(c, task) {
    const card = this.cards(c).find(item => item.id === task.board?.cardId);
    if (!card) return null;
    const results = {}, builtOn = {};
    for (const id of card.dependsOn || []) {
      const other = this.cards(c).find(item => item.id === id); if (!other || this.closed(c, other)) continue;
      const earlier = (c.parallelTasks || []).filter(item => item.board?.cardId === id && item.id !== task.id && ['complete', 'integrated', 'kept'].includes(item.status)).at(-1);
      if (earlier) {
        results[id] = { status: earlier.status, branch: earlier.integration?.branch || null, files: earlier.stepResult?.files || [], summary: earlier.stepResult?.summary || other.result?.summary || '', check: earlier.stepCheck?.status === 'running' ? null : earlier.stepCheck || null };
        if (earlier.stepResult?.at) builtOn[id] = earlier.stepResult.at;
      } else if (other.result) results[id] = { status: other.result.status, files: [], summary: other.result.summary || '', check: other.result.tests === 'passed' ? { outcome: 'passed', command: other.result.testCommand || '' } : null };
    }
    const note = task.board?.note ? `\n\n${task.board.note}` : '';
    return { text: this.prompt(c, card, results) + note, builtOn };
  }
  // The tasks whose work a card's task builds on, for the copy it starts in (task-coordinator.mjs before): every run of
  // the cards it waits for and of the ones those wait for, whichever run of the Plan finished them, and its own card's
  // earlier runs, as a card sent back carries on from what it merged. A repair of a split's part counts as a run of that
  // part, and builds on every part of the split, since it fixes what a review of them all found (src/split-finish.mjs).
  tasksBefore(c, task) {
    const own = task.board?.cardId || task.splitRepair?.cardId;
    if (!own) return [];
    const cards = this.cards(c), wanted = new Set(), queue = [own];
    if (task.splitRepair && task.splitId) for (const other of c.parallelTasks || []) if (other.splitId === task.splitId && other.board?.cardId) queue.push(other.board.cardId);
    while (queue.length) {
      const id = queue.shift();
      if (wanted.has(id)) continue;
      wanted.add(id);
      queue.push(...(cards.find(card => card.id === id)?.dependsOn || []));
    }
    return (c.parallelTasks || []).filter(other => other.id !== task.id && (wanted.has(other.board?.cardId) || wanted.has(other.splitRepair?.cardId))).map(other => other.id);
  }
  // The card a task works on, as the step the coordinator tests and gates (#89): its title, role, result and check, and
  // whether any card waits for it.
  stepFor(c, task) {
    const card = this.cards(c).find(item => item.id === task.board?.cardId);
    if (!card) return null;
    return { card, step: { id: card.id, title: card.title, role: card.role || 'builder', artifact: card.artifact || null, check: card.check || null, dependsOn: card.dependsOn || [] }, dependents: this.cards(c).some(other => other.dependsOn?.includes(card.id)) };
  }
  // A finished card's tests: run them again, or let the cards after it build on it anyway. Either is yours to decide.
  // An accepted card is checked again only when a contract or schema it was built on changed since, or it was never tested,
  // as when no test command was set as it finished (#89).
  recheck(c, id) {
    const card = this.find(c, id), task = this.task(c, card);
    if (!task || !(card.column === 'review' || (card.column === 'done' && (card.needsRecheck || this.tests(task) === 'unverified')))) throw fail('Only a finished card can be checked again.');
    this.main.tasks.recheckTask(c, task);
    return this.public(c, this.find(c, id));
  }
  proceed(c, id) {
    const card = this.find(c, id), task = this.task(c, card);
    if (!task || !['review', 'done'].includes(card.column)) throw fail('Nothing is holding the cards after this one.');
    // Continuing anyway lets the cards after it go whatever holds them: a Plan update it started, and its tests or review.
    if (this.updateHold(c, card)) {
      this.update(c, card, { autoUpdate: { ...card.autoUpdate, released: true } });
      try { this.main.tasks.continueTask(c, task); } catch (error) { if (!/Nothing is holding/.test(error.message)) throw error; this.main.tasks.tick(c); }
      return this.public(c, this.find(c, id));
    }
    this.main.tasks.continueTask(c, task);
    return this.public(c, this.find(c, id));
  }
  // Stopping a group, or any set of cards, at once: those working stop and those waiting are cancelled.
  stopMany(c, { ids } = {}) {
    if (!Array.isArray(ids) || !ids.length) throw fail('Choose the cards to stop.', 400);
    let stopped = 0;
    for (const id of new Set(ids)) { const card = this.find(c, id); if (card.column === 'doing' && this.task(c, card)) { this.stop(c, id); stopped++; } }
    if (!stopped) throw fail('None of these cards is running.');
    return { stopped };
  }

  // Stopping a card stops its task if it's working and cancels it if it hasn't started. Either way the card goes back to Ready.
  stop(c, id) {
    const card = this.find(c, id), task = this.task(c, card);
    if (card.column !== 'doing' || !task) throw fail('This card isn’t running.');
    const lane = this.main.tasks.lanes.get(task.id);
    if (lane?.broker.running && lane.c) lane.broker.stop(lane.c.id);
    else if (task.status === 'waiting') this.main.tasks.finish(c, task, { status: 'cancelled' });
    return this.public(c, this.find(c, id));
  }
  // Leaving Flow, or taking manual control from it, ends what Flow was trusted to do by itself (#132, #107): its Run Ready,
  // and the messages it split without asking (src/flow-split.mjs). Their tasks that haven't started go back to Ready with
  // the reason, for you to run again. Those working carry on as tasks you started in Normal, with the agent each is on
  // (TaskCoordinator.leaveFlow): each finishes, and its tests and review still run, but Flow no longer hands it to another
  // agent, waits for a reset or chooses the agent for its next subtask. A split Flow made by itself goes to the Plan at
  // once, for you to finish there, so Flow merges nothing more (src/split-finish.mjs). Cards you ran outside Flow, and
  // splits you chose to run as tasks, are yours, so they carry on.
  // A Flow schedule's runs end the same way, its prompt's too, and every Flow schedule is paused, so none starts again
  // until you resume it in Flow (src/schedules.mjs).
  flowEnded(c) {
    const automatic = new Set((c.splitRuns || []).filter(run => run.automatic).map(run => run.id));
    const flows = (c.parallelTasks || []).filter(task => task.board?.flow || task.batch?.flow || (task.splitId && automatic.has(task.splitId)));
    this.main.schedules?.flowEnded?.(c);
    const waiting = flows.filter(task => task.status === 'waiting');
    for (const task of waiting) this.main.tasks.finish(c, task, { status: 'cancelled', tookOver: true, reason: TOOK_OVER });
    for (const task of flows.filter(task => !waiting.includes(task))) {
      try { this.main.tasks.leaveFlow(c, task); } catch (error) { console.error('Codeshi could not take a task over from Flow:', error.message); }
    }
    for (const run of (c.splitRuns || []).filter(run => run.automatic && run.status === 'working')) {
      const back = waiting.some(task => task.splitId === run.id && task.board);
      this.main.splits?.finisher?.handOver(c, run, `You took over from Flow, so Flow stopped finishing this message by itself${back ? ', and what hadn’t started is back in Ready' : ''}.`);
    }
    return waiting.length;
  }
  // An agent never marks its own work done. A card in Review is accepted by you, once its changes are in the folder, or by
  // Flow for the parts of a split message it finishes by itself (src/split-finish.mjs).
  accept(c, id, { by = 'you' } = {}) {
    const card = this.find(c, id), task = this.task(c, card);
    if (card.column !== 'review') throw fail('Only a card in Review can be accepted.');
    if (task && LIVE.has(task.status)) throw fail('Its task is working again. Wait until it finishes.');
    // A copy that changed nothing, such as research, has nothing to merge: accepting it frees the copy. Discarded changes
    // are accepted as they are, without them.
    const empty = task && task.mode === 'worktree' && !['integrated', 'kept', 'discarded'].includes(task.status) ? this.emptyCopy(c, task) : false;
    if (task && task.mode === 'worktree' && !['integrated', 'kept', 'discarded'].includes(task.status) && !empty) throw fail('Its changes are still in the task’s own copy. Review and merge them first, or keep them as a branch.');
    const now = new Date().toISOString();
    // Done first, so freeing the copy doesn't move the card.
    this.update(c, card, {
      column: 'done',
      order: this.lastOrder(c, 'done') + 1,
      acceptedAt: now,
      acceptedBy: by === 'flow' ? 'flow' : 'you',
      reason: null,
      ...(empty && card.result ? { result: { ...card.result, status: 'integrated', files: 0, inCopy: false, at: now } } : {}),
    });
    if (empty) this.main.tasks.finish(c, task, { status: 'integrated', integration: { files: 0, at: now, changes: [] } });
    return this.public(c, card);
  }
  // Whether a card's copy holds no changes, worked out from the copy itself rather than from what the agent reported.
  emptyCopy(c, task) {
    if (this.main.tasks.lanes.get(task.id)?.broker.running) return false;
    try { const { plan } = this.main.tasks.planFor(c, task); return !plan.conflicts && plan.files.length === 0; }
    catch { return false; }
  }
  // A card's whole answer, the agent's last reply in its task, read when its drawer opens. A card shows only its first
  // lines, and the board doesn't carry the rest on every change.
  // The card's report is its own run's last reply: the run that finished it, a repair or a second review. A question you
  // asked in its task afterwards is a follow-up, listed after the report, so the report and its verdict aren't replaced by
  // a short reply such as "Thanks, done".
  recordedFiles(c, task) {
    let messages = [];
    try {
      const lane = this.main.tasks.lanes.get(task.id) || this.main.tasks.lane(c, task);
      messages = lane?.c?.messages || [];
    } catch { /* Its conversation can't be read. */ }
    const normalize = raw => taskFilePath(task, raw);
    const fromMessages = messages.length ? runSteps(messages).files : [];
    const rawList = fromMessages.length ? fromMessages : (task.stepResult?.files || []);
    const out = [], seen = new Set();
    for (const item of rawList) {
      const norm = normalize(item);
      if (!norm || seen.has(norm)) continue;
      seen.add(norm); out.push(norm);
      if (out.length >= 200) break;
    }
    return out;
  }
  recordedCommands(c, task) {
    let messages = [];
    try {
      const lane = this.main.tasks.lanes.get(task.id) || this.main.tasks.lane(c, task);
      messages = lane?.c?.messages || [];
    } catch { /* Its conversation can't be read. */ }
    const out = [], seen = new Set();
    const push = raw => {
      const cmd = String(raw || '').replace(/\s+/g, ' ').trim();
      if (!cmd) return;
      const clipped = cmd.length > 240 ? `${cmd.slice(0, 239).trimEnd()}…` : cmd;
      if (seen.has(clipped)) return;
      seen.add(clipped); out.push(clipped);
    };
    for (const message of messages) {
      if (message.role !== 'activity') continue;
      const text = String(message.text || '');
      if (text.startsWith('$ ')) { push(text.split('\n')[0].slice(2)); if (out.length >= 25) break; continue; }
      const tool = text.match(/^([A-Za-z_][\w-]*)\n(\{.*\})/);
      if (!tool) continue;
      let input = {}; try { input = JSON.parse(tool[2]); } catch { continue; }
      if (tool[1] === 'Bash' || tool[1] === 'run_command') { push(input.command || input.CommandLine); if (out.length >= 25) break; }
    }
    return out;
  }
  cardFiles(c, task) {
    let files = [], filesSource = null, integration = null;
    if (!task) return { files, filesSource, integration };
    if (task.integration) {
      integration = {
        files: task.integration.files ?? null,
        branch: task.integration.branch || null,
        at: task.integration.at || null,
        folder: task.folderName || null,
        totalFiles: task.integration.totalFiles ?? (Array.isArray(task.integration.changes) ? task.integration.changes.length : null),
      };
    }
    if (Array.isArray(task.integration?.changes)) {
      files = task.integration.changes;
      filesSource = task.status === 'kept' ? 'branch' : 'merged';
    } else if (task.mode === 'worktree' && !ENDED.has(task.status) && task.worktree && fs.existsSync(task.worktree) && !this.main.tasks.lanes.get(task.id)?.broker.running) {
      try {
        files = this.main.tasks.planFor(c, task).plan.files.slice(0, 200).map(({ path: filePath, change, added, removed, status, resolved, diff }) => ({
          path: filePath,
          change,
          added: Number(added) || 0,
          removed: Number(removed) || 0,
          status,
          ...(resolved ? { resolved: true } : {}),
          ...(diff ? { diff } : {}),
        }));
        if (files.length) filesSource = 'copy';
      } catch { /* Fall back to recorded tool activity. */ }
    }
    if (!files.length && filesSource !== 'copy' && filesSource !== 'merged' && filesSource !== 'branch') {
      const collected = this.recordedFiles(c, task);
      if (collected.length) {
        files = collected.map(filePath => ({ path: filePath }));
        filesSource = 'recorded';
      }
    }
    return { files, filesSource, integration };
  }
  answer(c, id) {
    const card = this.find(c, id), task = this.task(c, card);
    let reply = '', provider = null, model = null, followUps = [], files = [], filesSource = null, integration = null;
    if (task) {
      this.reviews.recover(c, task);
      const thread = this.thread(c, task);
      if (thread.report) ({ text: reply, provider, model } = thread.report);
      followUps = thread.followUps.map(item => ({ ask: clip(item.ask, 4000), text: clip(item.text, 20000), at: item.at, provider: item.provider, model: item.model }));
      if (!reply) reply = task.stepResult?.summary || '';
      ({ files, filesSource, integration } = this.cardFiles(c, task));
    }
    if (!reply) reply = card.result?.summary || '';
    const reconciledRepairs = task?.review?.repairs ? this.reviews.reconcileRepairs(c, task.review.repairs) : [];
    const inspected = REVIEW_ROLES.includes(card.role) ? {
      cards: this.reviews.checked(c, card).map(other => {
        const otherTask = this.task(c, other);
        const otherFiles = this.cardFiles(c, otherTask);
        return {
          id: other.id,
          title: other.title,
          role: other.role || 'builder',
          column: other.column,
          tests: (otherTask ? this.tests(otherTask) : null) ?? other.result?.tests ?? null,
          testCommand: otherTask?.stepCheck?.command || other.result?.testCommand || null,
          testsReason: otherTask?.stepCheck?.reason || other.result?.testsReason || null,
          repaired: Boolean(reconciledRepairs.some(item => item.cardId === other.id && item.status === 'done')),
          files: otherFiles.files.slice(0, 30),
          filesSource: otherFiles.filesSource,
        };
      }),
      commands: task ? this.recordedCommands(c, task) : [],
    } : null;
    return { text: clip(reply, 60000), provider, model, followUps, taskId: task?.id || null, files, filesSource, integration, ...(inspected ? { inspected } : {}) };
  }
  // A task's runs, each with what started it and its last reply, split into the report and the follow-ups after it. Runs
  // that resolved a merge conflict in its copy are neither: Codeshi asked for them, and the task's chat shows them.
  thread(c, task, { open = true } = {}) {
    const kinds = new Map((task.laterRuns || []).filter(item => item.runId).map(item => [item.runId, item.kind]));
    const all = this.runsOf(c, task, { open }), list = all.filter(run => kinds.get(run.runId) !== 'resolve'), last = list.findLastIndex(run => kinds.get(run.runId) !== 'follow-up');
    return { report: last >= 0 ? list[last] : null, followUps: list.slice(last + 1).filter(run => kinds.get(run.runId) === 'follow-up'), resolves: all.length - list.length };
  }
  // Every run in a task's conversation that replied, in order: what started it and its last reply.
  // open: false reads only a task whose conversation is already open, as when a card's result is saved.
  runsOf(c, task, { open = true } = {}) {
    let messages = [];
    try { const lane = this.main.tasks.lanes.get(task.id) || (open ? this.main.tasks.lane(c, task) : null); messages = (lane?.c || (task.conversationId && lane?.broker.conversations.get(task.conversationId)))?.messages || []; } catch { /* Its conversation can't be read. */ }
    const runs = new Map();
    for (const message of messages) {
      if (!message.runId || message.reviewId) continue;
      const run = runs.get(message.runId) || { runId: message.runId, ask: '', text: '', at: null, provider: null, model: null };
      if (message.role === 'user' && !message.steer && !run.ask) run.ask = String(message.text || '');
      if (message.role === 'assistant' && message.text?.trim()) Object.assign(run, { text: message.text, at: message.createdAt || null, provider: message.provider || null, model: message.model || null });
      runs.set(message.runId, run);
    }
    return [...runs.values()].filter(run => run.text);
  }
  // A run in a finished card's task, noted as it starts: a follow-up you asked, a repair or a second review.
  laterRun(c, task) {
    const reviewer = task.repairOf ? (c.parallelTasks || []).find(item => item.id === task.repairOf.taskId) : null;
    const kind = task.resolve?.open ? 'resolve' : reviewer?.review?.status === 'repairing' ? 'repair' : task.review?.status === 'reviewing' ? 'rereview' : 'follow-up';
    let runId = null;
    try { const lane = this.main.tasks.lanes.get(task.id), conversation = lane?.c; runId = conversation?.activeRun?.id || conversation?.messages?.findLast(item => item.role === 'user' && item.runId)?.runId || null; } catch { /* Noted without its run. */ }
    if (runId && (task.laterRuns || []).some(item => item.runId === runId)) return;
    this.main.tasks.update(c, task, { laterRuns: [...(task.laterRuns || []), { runId, kind, at: new Date().toISOString() }].slice(-30) });
  }
  sendBack(c, id, { reason = '' } = {}) {
    const card = this.find(c, id), task = this.task(c, card);
    if (card.column !== 'review') throw fail('Only a card in Review can be sent back.');
    if (task && LIVE.has(task.status)) throw fail('Its task is working again. Wait until it finishes.');
    // A copy that changed nothing is freed with it; one with changes is merged or discarded first.
    const empty = task?.mode === 'worktree' && !ENDED.has(task.status) && !['lost', 'detached'].includes(task.status) ? this.emptyCopy(c, task) : false;
    if (task?.mode === 'worktree' && !ENDED.has(task.status) && !['lost', 'detached'].includes(task.status) && !empty) throw fail('Its changes are still in the task’s own copy. Discard them in its task first, so they aren’t left behind.');
    const why = text(reason, LIMITS.reason, 'reason');
    // A major card carries on through its subtasks: what should change becomes one more, for its next run.
    if (card.split || card.subtasks?.length) this.update(c, card, { subtasks: [...(card.subtasks || []), { id: randomUUID().slice(0, 8), title: why ? clip(`Address: ${why}`, 200) : 'Another try at the card', instructions: why ? `The person sent the card back: ${why}` : 'The person sent the card back for another try. Check what done means for the card again.', tier: 'standard', agent: null, status: 'pending', by: { kind: 'you' }, createdAt: new Date().toISOString() }] });
    this.update(c, card, { column: 'ready', order: this.lastOrder(c, 'ready') + 1, reason: why ? `Sent back: ${why}` : 'Sent back for another try.', task: null });
    // Ready first, so freeing the copy doesn't move the card.
    if (empty) this.main.tasks.finish(c, task, { status: 'discarded' });
    return this.public(c, card);
  }

  // ---- Following tasks
  follow(c, task) {
    // A split message Flow is finishing moves on as any of its tasks changes, repairs included.
    if (task.splitId) this.main.splits?.finisher?.later(c);
    // A repair round moves on as its cards' tasks change (src/plan-review.mjs), or a split's repair task.
    if ((task.board || task.splitRepair) && (c.parallelTasks || []).some(item => item.review?.status === 'repairing')) this.reviews.later(c);
    if (!task.board) return;
    const card = this.cards(c).find(item => item.id === task.board.cardId);
    if (!card || card.task !== task.id) return;
    // An accepted card checked again stays accepted; only what its tests say changes.
    if (card.column === 'done' && card.result && task.stepCheck?.status === 'done' && card.result.tests !== this.tests(task)) {
      const { testsReason, testCommand, testsUnrunnable, testsAccepted, ...result } = card.result, check = task.stepCheck;
      this.update(c, card, { result: { ...result, tests: this.tests(task), ...(check.reason ? { testsReason: clip(check.reason, LIMITS.reason) } : {}), ...(check.command ? { testCommand: check.command } : {}), ...(check.unrunnable ? { testsUnrunnable: true } : {}), ...(check.accepted ? { testsAccepted: true } : {}) } });
    }
    if (!['doing', 'review'].includes(card.column)) return;
    const next = this.placement(c, card, task), was = card.column;
    if (next) this.update(c, card, next);
    // Working again in a finished card's task: noted, so its report stays the report (answer).
    if (next?.column === 'doing' && was === 'review') this.laterRun(c, task);
    if (task.board.run && !LIVE.has(task.status)) this.runEnded(c, task.board.run);
    if (next?.result && card.column === 'review') { this.noticeComments(c, card, task); this.noticeChanges(c, card, task); }
  }
  // ---- Updating the Plan by itself
  // A card whose report has a “Plan changes” section updates the Plan from its findings without being asked: the same
  // read-only run as Update the Plan on the card, with the agent that wrote the report. One runs at a time; the others
  // queue. If the update needs the person to decide something, it asks first; otherwise its changes arrive as a draft
  // that names each card it affects. The cards after it wait until the draft is accepted or discarded, or the person
  // continues anyway, so they never start from a Plan that's about to change. Each report is noticed once.
  // A card that ends with questions for you is answered in its own task first: the update waits (asking), so your answers
  // stay with the card instead of becoming the update's questions and new cards. When the card's last reply asks nothing
  // more, the update starts and reads the answers too; or, if the card no longer says the Plan should change, it lets go.
  noticeChanges(c, card, task) {
    const report = card.result?.reportRun, auto = card.autoUpdate;
    if (!report || card.draft || this.managed(c, card) || this.closed(c, card)) return;
    if (auto?.report === report && !(auto.asking && !auto.released)) return;
    const thread = this.thread(c, task, { open: false }), latest = thread.followUps.at(-1)?.text || thread.report?.text || '';
    const said = (thread.followUps.length ? planChanges(latest) : '') || planChanges(thread.report?.text);
    if (!said) { if (auto?.asking) this.update(c, card, { autoUpdate: { ...auto, asking: false, released: true } }); return; }
    const asking = openQuestions(latest).length > 0;
    if (asking && auto?.asking && auto.report === report) return;
    this.update(c, card, { autoUpdate: { report, task: task.id, at: new Date().toISOString(), said, jobId: null, error: null, released: false, ...(asking ? { asking: true } : {}) } });
    if (asking) { this.main.message(c, 'system', `“${card.title}” has questions for you. Answer them on its card, and it carries on in its task. The Plan changes it found are drafted after that, and the cards after it wait.`); return; }
    this.main.message(c, 'system', `“${card.title}” found that the Plan should change, so Codeshi is drafting those changes for you to accept. The cards after it wait until you do.`);
    setTimeout(() => this.drainUpdates(c), 0);
  }
  // The next queued update starts once nothing else is running for the Plan and no questions are waiting on it, an
  // update's or Suggest next's: starting would take them away before you answered.
  drainUpdates(c) {
    if (this.closing || this.suggestJobs.has(c.id) || c.boardSuggest?.status === 'running') return;
    const open = c.boardSuggest;
    if (open && open.kind !== 'split' && open.status === 'complete' && !open.cards?.length && open.questions?.length) return;
    const card = this.cards(c).filter(item => item.autoUpdate && !item.autoUpdate.jobId && !item.autoUpdate.error && !item.autoUpdate.released && !item.autoUpdate.asking).sort((a, b) => a.autoUpdate.at.localeCompare(b.autoUpdate.at))[0];
    if (!card) return;
    const task = this.task(c, card), read = task ? this.answer(c, card.id) : { provider: null, model: null };
    const provider = read.provider || task?.provider || null, model = read.provider ? read.model : task?.model ?? null;
    try { this.updateFrom(c, card.id, { provider, model }); }
    catch (error) {
      const now = this.cards(c).find(item => item.id === card.id);
      if (now?.autoUpdate) this.update(c, now, { autoUpdate: { ...now.autoUpdate, error: clip(error.message, 400) } });
      if (now) this.main.message(c, 'system', `Codeshi couldn’t update the Plan from “${now.title}”: ${clip(error.message, 300)} The cards after it wait. Update the Plan from the card, or continue anyway.`);
      this.main.tasks?.tick(c);
      setTimeout(() => this.drainUpdates(c), 0);
    }
  }
  // Why the Plan update a card started by itself still holds the cards after it, or null when it doesn't.
  updateHold(c, card) {
    const auto = card?.autoUpdate;
    if (!auto || auto.released || (auto.task && auto.task !== card.task)) return null;
    const title = card.title;
    if (auto.asking) return `“${title}” has questions for you. Answer them on its card, or continue anyway.`;
    if (auto.error) return `Couldn’t update the Plan from “${title}”. Update it again from the card, or continue anyway.`;
    if (!auto.jobId) return `Waiting to update the Plan from what “${title}” found.`;
    const job = c.boardSuggest?.id === auto.jobId ? c.boardSuggest : null;
    if (job?.status === 'running') return `Waiting while the Plan updates from what “${title}” found.`;
    if (job && ['failed', 'interrupted'].includes(job.status)) return `Couldn’t update the Plan from “${title}”. Update it again from the card, or continue anyway.`;
    if (job?.status === 'complete' && !job.cards?.length && job.questions?.length) return `The Plan update from “${title}” has questions for you. Answer them on the Plan, or continue anyway.`;
    if (this.cards(c).some(item => item.draft?.batch?.id === auto.jobId)) return `Waiting for you to accept or discard the Plan changes from “${title}”.`;
    return null;
  }
  // The same, for a card's task: what the coordinator asks before starting the tasks that wait for it.
  holdsAfter(c, task) {
    const card = task?.board ? this.cards(c).find(item => item.id === task.board.cardId) : null;
    return card && card.task === task.id ? this.updateHold(c, card) : null;
  }
  // When every card of a run has stopped working and its tests are in, the workspace chat says so once, with where each
  // card ended up, so the results are found on the Plan without watching its tasks. Working in a card's task later, or
  // repairing it, doesn't say it again.
  runEnded(c, run) {
    const tasks = (c.parallelTasks || []).filter(item => item.board?.run === run);
    if (!tasks.length || tasks.some(item => item.runAnnounced)) return;
    if (tasks.some(item => LIVE.has(item.status) || item.stepCheck?.status === 'running' || item.review?.status === 'repairing')) return;
    const cards = tasks.map(item => this.cards(c).find(card => card.id === item.board.cardId)).filter(Boolean);
    // Flow answers for a split it is finishing by itself, once, when it's done.
    if (!cards.length || cards.some(card => this.managed(c, card))) return;
    this.main.tasks.update(c, tasks[0], { runAnnounced: true });
    const count = column => cards.filter(card => card.column === column).length, review = count('review'), back = count('ready') + count('backlog'), done = count('done');
    const needMerge = cards.filter(card => card.column === 'review' && this.task(c, card)?.mode === 'worktree' && !ENDED.has(this.task(c, card)?.status)).length;
    let text;
    if (cards.length === 1) {
      const [card] = cards;
      text = card.column === 'review' ? `“${card.title}” finished. Its result is on the Plan for you to read and accept.` : card.column === 'done' ? `“${card.title}” finished.` : `“${card.title}” didn’t finish: ${card.reason || 'it’s back in Ready'}. It’s on the Plan.`;
    } else {
      const parts = [review ? `${review} to review${needMerge ? ` (${needMerge} with changes to merge)` : ''}` : '', back ? `${back} back in Ready` : '', done ? `${done} done` : ''].filter(Boolean);
      text = `The Plan’s run of ${cards.length} cards ended: ${parts.join(', ') || 'nothing left to do'}. Open the Plan to read each card’s result.`;
    }
    this.main.message(c, 'system', text);
  }
  // Where a card belongs given its task's state, or null when it is where it should be.
  placement(c, card, task) {
    const status = task.status;
    if (LIVE.has(status)) return card.column === 'doing' ? null : { column: 'doing', reason: null };
    if (status === 'complete' || (['integrated', 'kept'].includes(status) && task.integration)) {
      // Its tests and file count finish after the task does (#162), so the card's result follows them too.
      const result = this.result(task, c);
      if (card.column === 'review' && card.result?.status === status && card.result?.files === result.files && card.result?.tests === result.tests && Boolean(card.result?.testsAccepted) === Boolean(result.testsAccepted)) return null;
      return { column: 'review', ...(card.column === 'review' ? {} : { order: this.lastOrder(c, 'review') + 1 }), reason: null, result, attempts: this.ended(card, task) };
    }
    // A finished card whose copy you discarded keeps its answer in Review, with its task, until you accept it or send it back.
    if (status === 'discarded' && card.column === 'review') return card.result?.status === 'discarded' ? null : { reason: null, result: { ...(card.result || this.result(task, c)), status: 'discarded', inCopy: false, at: new Date().toISOString() } };
    // Resolving its merge conflicts stopped or failed, or is starting again after that: the card's own work is as it
    // finished, so it stays in Review to merge.
    if (['stopped', 'failed'].includes(status) && (task.resolve?.ended === status || task.resolve?.open) && card.result) {
      const reason = `Resolving its merge conflicts ${status === 'stopped' ? 'was stopped' : 'didn’t finish'}. Review and merge it to try again, or keep it as a branch.`;
      return card.column === 'review' && card.reason === reason ? null : { column: 'review', ...(card.column === 'review' ? {} : { order: this.lastOrder(c, 'review') + 1 }), reason };
    }
    const why = {
      stopped: task.subtasksEnded && task.reason ? task.reason : 'Stopped before it finished.',
      failed: task.subtasksEnded && task.reason ? clip(task.reason, 400) : `Didn’t finish${task.reason ? `: ${clip(task.reason, 300)}` : '.'}`,
      blocked: `Blocked${task.reason ? `: ${clip(task.reason, 300)}` : '.'}`,
      cancelled: (task.batchHeld || task.tookOver) && task.reason ? clip(task.reason, 400) : 'Cancelled before it started.',
      discarded: 'Its changes were discarded.',
      lost: 'Its working copy is gone.',
      detached: 'Its folder was removed from the workspace.',
    }[status];
    if (!why) return null;
    const copy = task.mode === 'worktree' && !ENDED.has(status) && !['lost', 'detached'].includes(status) ? ' Its copy is still in Tasks, to merge or discard.' : '';
    return { column: 'ready', order: this.lastOrder(c, 'ready') + 1, reason: why + copy, task: null, attempts: this.ended(card, task) };
  }
  ended(card, task) { const by = this.workers(task); return (card.attempts || []).map(item => item.taskId === task.id ? { ...item, outcome: task.status, endedAt: task.endedAt || new Date().toISOString(), provider: task.provider, model: task.model ?? null, effort: task.effort ?? null, ...(by ? { by } : {}) } : item); }
  // Who did a card's work in its task, in order (#97): one entry each time the agent or model changed, and why. Saved with
  // the run, so it's still there once the task's conversation is closed. Reviews and conflict resolving aren't the card's
  // work, a context refresh on the same model isn't a change, and a run that didn't name its model keeps the one before.
  // Only kept when more than one agent or model worked on it: otherwise the run's agent and model already say it.
  workers(task) {
    const runs = this.main.tasks.lanes.get(task.id)?.c?.runs;
    if (!runs?.length) return null;
    const kinds = new Map((task.laterRuns || []).filter(item => item.runId).map(item => [item.runId, item.kind])), out = [];
    for (const run of runs) {
      const kind = kinds.get(run.id);
      if (!run.provider || run.review || run.relation === 'review' || kind === 'resolve' || kind === 'rereview') continue;
      const last = out.at(-1);
      if (last && last.provider === run.provider && (!run.model || !last.model || run.model === last.model)) { last.model ||= run.model || null; continue; }
      const why = !last ? null : kind === 'repair' || kind === 'follow-up' ? kind : run.relation === 'retry' || run.retryOf ? 'retry' : run.relation === 'continuation' ? (last.provider === run.provider ? 'model' : 'handoff') : null;
      out.push({ provider: run.provider, model: run.model || null, effort: run.effort ?? null, ...(why ? { why } : {}) });
    }
    return out.length > 1 ? out.slice(-8) : null;
  }
  // What a finished card shows in Review: the agent's own summary, the files it changed and its test result.
  result(task, c = null, known = null) {
    const lane = this.main.tasks.lanes.get(task.id), conversation = lane?.c, run = conversation?.lastRun;
    // The summary is the report's, not a follow-up's (answer); the follow-ups are counted.
    const thread = known || (c ? this.thread(c, task, { open: false }) : { report: null, followUps: [] });
    const reply = thread.report?.text || conversation?.messages?.findLast(message => message.role === 'assistant' && message.runId === run?.id && message.text?.trim())?.text || '';
    const split = c ? this.cards(c).find(card => card.id === task.board?.cardId)?.subtasks?.length : 0;
    // A split card's changes are its every subtask's, not only the last run's, and with follow-ups or resolving, the report's and theirs.
    const from = (thread.followUps.length || thread.resolves) && conversation ? (conversation.messages || []).findIndex(message => message.runId === thread.report?.runId) : -1;
    const worktreeFiles = task.mode === 'worktree' && !ENDED.has(task.status) && Number.isInteger(task.copyFiles) ? task.copyFiles : null;
    const snapFiles = run && conversation?.snapshots?.[run.id]?.files != null ? Number(conversation.snapshots[run.id].files) || 0 : null;
    const stepFiles = split && conversation ? Math.max(runSteps(conversation.messages || []).files.length, snapFiles || 0) : from >= 0 ? Math.max(runSteps(conversation.messages.slice(from)).files.length, snapFiles || 0) : snapFiles;
    const files = task.integration?.files ?? (Array.isArray(task.integration?.changes) ? task.integration.changes.length : null) ?? worktreeFiles ?? stepFiles;
    const check = task.stepCheck;
    return { status: task.status, summary: clip(reply.replace(/\s+/g, ' '), LIMITS.summary), files, tests: this.tests(task) ?? run?.check?.status ?? null, ...(check?.reason ? { testsReason: clip(check.reason, LIMITS.reason) } : {}), ...(check?.command ? { testCommand: check.command } : {}), ...(check?.unrunnable ? { testsUnrunnable: true } : {}), ...(check?.accepted ? { testsAccepted: true } : {}), inCopy: task.mode === 'worktree' && !ENDED.has(task.status), ...(thread.report?.runId ? { reportRun: thread.report.runId } : {}), ...(thread.followUps.length ? { followUps: thread.followUps.length } : {}), at: new Date().toISOString() };
  }
  // What the card's own tests say (#162): running, passed, failed, interrupted, no changes to test, or not tested.
  tests(task) {
    const check = task.stepCheck;
    if (!check) return null;
    if (check.status === 'running') return 'running';
    if (check.status === 'interrupted') return 'interrupted';
    if (check.outcome === 'no_change' && Number.isInteger(task.copyFiles) && task.copyFiles > 0) return 'unverified';
    return { passed: 'passed', failed: 'failed', no_change: 'no-change' }[check.outcome] || 'unverified';
  }
  // After a restart, or anything else that moved a task while the board wasn't listening.
  reconcile(c) {
    // Before 0.53, discarding a finished card's copy sent it back to Ready and dropped its task. It goes back to Review
    // with its answer, to accept or send back.
    for (const card of this.cards(c).filter(item => item.column === 'ready' && item.reason === 'Its changes were discarded.' && item.result)) {
      const last = card.attempts?.at(-1), task = last?.outcome === 'discarded' ? (c.parallelTasks || []).find(item => item.id === last.taskId) : null;
      if (task?.status === 'discarded') this.update(c, card, { column: 'review', order: this.lastOrder(c, 'review') + 1, reason: null, task: task.id, result: { ...card.result, status: 'discarded', inCopy: false } });
    }
    for (const card of this.cards(c).filter(item => item.task && ['doing', 'review'].includes(item.column))) {
      const task = this.task(c, card);
      if (!task) { if (card.column === 'doing') this.update(c, card, { column: 'ready', task: null, reason: 'Its task is gone.' }); continue; }
      const next = this.placement(c, card, task);
      if (next) this.update(c, card, next);
    }
  }

  // A part of a split message Flow is still finishing (src/split-finish.mjs), which the Plan doesn't show.
  managed(c, card) { return Boolean(card.managed?.splitId && this.main.splits?.finisher?.manages(c, card.managed.splitId)); }

  // ---- Showing the board
  // The board carries how many comments each card has, not their text: a full board's worth would be sent on every change.
  // The card's drawer reads them on their own. agentComments counts the agents' ones still waiting for you to accept.
  public(c, card) {
    const task = this.task(c, card), lane = task && this.main.tasks.lanes.get(task.id), { comments, commentRuns, ...rest } = card;
    const waiting = (comments || []).filter(item => item.by?.kind === 'agent' && !item.accepted).length;
    const planUpdate = task && card.task === task.id ? this.updateHold(c, card) : null;
    const check = task?.stepCheck, held = Boolean(task && task.status === 'complete' && ((check && (check.status === 'running' || ((check.outcome === 'failed' || check.status === 'interrupted') && !check.accepted))) || reviewHolds(task))) || Boolean(planUpdate);
    // A review's verdict, findings and repair round (#89), and whether it ran on an agent that built what it checks.
    const checkedCards = REVIEW_ROLES.includes(card.role) ? this.reviews.checked(c, card).map(other => ({ id: other.id, title: other.title, role: other.role || 'builder', column: other.column })) : null;
    const review = task?.review ? { status: task.review.status, verdict: task.review.verdict ?? null, round: task.review.round || 0, reason: task.review.reason || null, waiting: task.review.waiting || null, accepted: task.review.accepted === true, findings: (task.review.findings || []).map(item => ({ ...item, cardTitle: item.cardId ? this.cards(c).find(other => other.id === item.cardId)?.title || null : null })), repairs: this.reviews.reconcileRepairs(c, task.review.repairs || []), earlier: task.review.earlier?.length || 0, earlierFindings: (task.review.earlier || []).map(item => ({ ...item, cardTitle: item.cardId ? this.cards(c).find(other => other.id === item.cardId)?.title || null : null })), checked: checkedCards || [] } : null;
    const reviewer = REVIEW_ROLES.includes(card.role) && task ? (lane?.c?.activeRun?.provider || task.provider) : null;
    // Each agent and model that has worked on it so far (#97), read from its open task, or as saved when the run ended.
    const by = task ? this.workers(task) || card.attempts?.findLast(item => item.taskId === task.id)?.by || null : null;
    // The folder it runs in: the one chosen, or the one its files point to, which the page says it guessed.
    const folderId = this.folderOf(card), folderGuessed = Boolean(folderId && folderId !== card.folderId);
    return { ...rest, folderId: folderId || null, ...(folderGuessed ? { folderGuessed } : {}), managed: this.managed(c, card), labels: card.labels || [], group: card.group || null, role: card.role || 'builder', artifact: card.artifact || null, check: card.check || null, files: card.files || [], tier: card.tier || 'standard', auto: card.auto === true, routingMode: card.routingMode || null, closed: card.closed === true, split: card.split === true, subtasks: card.subtasks || [], subtasksPaused: card.subtasksPaused === true, splitting: Boolean(card.splitting && task && card.splitting.taskId === task.id), draft: card.draft || null, ...(card.needsRecheck ? { needsRecheck: true, ...(card.invalidatedBy ? { invalidatedBy: card.invalidatedBy } : {}) } : {}), commentCount: comments?.length || 0, ...(waiting ? { agentComments: waiting } : {}), ...(checkedCards ? { checkedCards } : {}), ...(task ? { taskState: { id: task.id, status: task.status, reason: task.reason || null, held: Boolean(task.held), mode: task.mode || null, hasWorktree: Boolean(task.worktree) && !ENDED.has(task.status), ...(task.integration ? { integration: { files: task.integration.files ?? null, branch: task.integration.branch || null, at: task.integration.at || null, folder: task.folderName || null } } : {}), ...(Number.isInteger(task.copyFiles) ? { copyFiles: task.copyFiles } : {}), ...(task.resolve?.open ? { resolving: true } : {}), conversationId: task.conversationId || null, provider: lane?.c?.activeRun?.provider || task.provider, model: lane?.c?.activeRun?.model ?? task.model ?? null, effort: lane?.c?.activeRun?.effort ?? task.effort ?? null, ...(by ? { by } : {}), approvals: lane?.broker.pendingCount() || 0, usage: this.main.tasks.usageOf?.(task, lane) || null, ...(check ? { tests: this.tests(task), testsReason: check.reason || null, testCommand: check.command || null, ...(check.unrunnable ? { testsUnrunnable: true } : {}), testOutput: check.outcome === 'failed' ? String(check.output || '').slice(-2000) : null } : {}), ...(check || review || planUpdate ? { holds: held } : {}), ...(planUpdate ? { planUpdate } : {}), ...(review ? { review } : {}), ...(reviewer && !this.reviews.independent(c, card, reviewer) ? { notIndependent: true } : {}), ...(task.repairOf ? { repairOf: { cardId: task.repairOf.cardId, title: this.cards(c).find(other => other.id === task.repairOf.cardId)?.title || null, running: LIVE.has(task.status) } } : {}) } } : {}) };
  }
  list(c) { return [...this.cards(c)].sort((a, b) => COLUMNS.indexOf(a.column) - COLUMNS.indexOf(b.column) || a.order - b.order).map(card => this.public(c, card)); }
  // The Plan chat, once opened: its task, whether it is working, and its approvals waiting.
  chatView(c) {
    const task = c.planChat?.taskId ? (c.parallelTasks || []).find(item => item.id === c.planChat.taskId) : null;
    if (!task) return null;
    const lane = this.main.tasks.lanes.get(task.id);
    return { taskId: task.id, conversationId: task.conversationId || null, status: task.status, running: Boolean(lane?.broker.running), approvals: lane?.broker.pendingCount() || 0 };
  }
  view(c) {
    // The answers a suggestion was given stay here: the page only needs to know it had some.
    const suggest = c.boardSuggest ? (({ pid, pidStart, answers, ...rest }) => ({ ...rest, ...(answers ? { answered: true } : {}) }))(c.boardSuggest) : null;
    const splits = (c.boardSplits || []).map(({ pid, pidStart, ...rest }) => rest);
    return { cards: this.list(c), closed: c.planClosed === true, chat: this.chatView(c), schedules: this.main.schedules?.view(c) || [], runs: this.main.tasks.runs?.(c) || [], taskLimits: (({ maxConcurrent, maxWorkingMinutes, maxTokens, maxSpendUSD }) => ({ maxConcurrent, maxWorkingMinutes, maxTokens, maxSpendUSD }))(this.main.budget.policy(c)), suggest, splits, revision: c.boardRevision || 0, access: { mode: c.mode, approvalPolicy: c.approvalPolicy || 'ask' }, folders: this.folders().map(({ id, name, displayName }) => ({ id, name: displayName || name })), limits: LIMITS };
  }
}
