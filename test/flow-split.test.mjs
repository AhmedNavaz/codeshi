import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Broker } from '../src/broker.mjs';
import { assessmentPrompt, parseAssessment } from '../src/routing-assessment.mjs';
import { groupName, readParts, splitShape } from '../src/flow-split.mjs';
import { TaskBudgets } from '../src/task-budget.mjs';
import { scriptCLIs } from './platform.mjs';

const usage = (used = 10) => ({ available: true, checkedAt: new Date().toISOString(), windows: [{ label: '5-hour', usedPercent: used, resetsAt: new Date(Date.now() + 3600000).toISOString() }] });
const models = [{ id: 'gpt-6.1-sol', displayName: 'Codex', isDefault: true, supportedReasoningEfforts: ['low', 'medium', 'high'].map(reasoningEffort => ({ reasoningEffort })) }, { id: 'gpt-6-luna', displayName: 'Mini', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'medium' }] }];
const parts = [
  { title: 'Fix the login redirect', instructions: 'After signing in, users land on /home instead of the page they asked for. Send them back to the page they came from.', tier: 'standard', dependsOn: [] },
  { title: 'Add CSV export to reports', instructions: 'Add an Export CSV button to the reports page that downloads the visible rows.', tier: 'standard', dependsOn: [] },
  { title: 'Document the export', instructions: 'Describe the CSV export in the README.', tier: 'light', dependsOn: [2] },
];
const rating = { tier: 'standard', effort: 'medium', reason: 'Two unrelated changes and a note.' };
const request = 'Fix the login redirect so people land where they were going, add a CSV export to the reports page, and document the export in the README.';

function setup(t, { billing = 'subscription' } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codeshi-split-test-')), workspace = path.join(root, 'project');
  fs.mkdirSync(workspace); fs.writeFileSync(path.join(workspace, '.mock-scenarios.json'), '{}');
  const bin = path.join(root, 'codex.mjs'); fs.writeFileSync(bin, `#!${process.execPath}\nimport ${JSON.stringify(new URL('./mock-cli.mjs', import.meta.url).href)};\n`, { mode: 0o700 });
  const broker = new Broker({ workspace, dataDir: path.join(root, 'data'), bins: { codex: bin, claude: path.join(root, 'missing'), gemini: path.join(root, 'missing') } });
  broker.availableProviders = () => ['codex'];
  broker.handoff.account = async () => ({ installed: true, authenticated: true, billingSource: billing });
  broker.handoff.models = async () => ({ data: models });
  broker.checks.usage = async () => usage();
  broker.tasks.tick = () => {};
  const c = broker.get(broker.create().id);
  broker.setRouting(c, { mode: 'smart', executionRevision: broker.execution.defaults(c).revision });
  const input = { text: request, provider: 'codex', mode: 'edit', approvalPolicy: 'ask', requestId: 'send-split', executionRevision: broker.execution.defaults(c).revision, allowSplit: true, routing: { mode: 'smart', tier: 'standard', reason: 'Draft estimate' } };
  t.after(async () => { await broker.close(); fs.rmSync(root, { recursive: true, force: true }); });
  return { broker, c, input };
}

test('the split says how its parts run: side by side, one after another, or in steps', () => {
  const part = dependsOn => ({ dependsOn });
  assert.equal(splitShape([part([]), part([])]), '2 parts that run side by side');
  assert.equal(splitShape([part([]), part([1]), part([2])]), '3 steps that run one after another');
  assert.equal(splitShape([part([]), part([]), part([1, 2])]), '3 parts in 2 steps: first 2 side by side, then one');
  assert.equal(splitShape([part([]), part([1]), part([1]), part([2, 3])]), '4 parts in 3 steps: first one, then 2 side by side, then one');
});

test('the rater names parts only when asked, and parts that break a rule leave the rating as it is', () => {
  const brief = { workspaceFolders: [], attachments: { select: () => [] } }, c = { messages: [] };
  assert.doesNotMatch(assessmentPrompt(c, { text: request, attachments: [] }, brief), /parts:/);
  assert.match(assessmentPrompt(c, { text: request, attachments: [] }, brief, [], { split: true }), /parts: \[\] unless the request is standard or deep work/);
  assert.deepEqual(parseAssessment(JSON.stringify({ ...rating, parts }), { split: true }).parts, parts);
  assert.deepEqual(parseAssessment(JSON.stringify({ ...rating, parts: [] }), { split: true }), { ...rating, source: 'agent' });
  assert.throws(() => parseAssessment(JSON.stringify({ ...rating, parts })), /assessment/, 'Parts are refused when they weren’t asked for.');
  for (const bad of [parts.slice(0, 1), [...parts, ...parts], [{ ...parts[0], dependsOn: [2] }, parts[1]], [parts[0], { ...parts[1], dependsOn: [1] }], [{ ...parts[0], tier: 'huge' }, parts[1]]]) {
    assert.equal(readParts(bad).length, 0);
    assert.equal(parseAssessment(JSON.stringify({ ...rating, parts: bad }), { split: true }).tier, 'standard');
  }
  const steps = [{ ...parts[0], tier: 'deep' }, { ...parts[1], dependsOn: [1] }, { ...parts[2], dependsOn: [2] }];
  assert.equal(readParts(steps).length, 3);
  assert.equal(parseAssessment(JSON.stringify({ ...rating, tier: 'light', effort: 'low', parts }), { split: true }).parts, undefined);
  assert.equal(groupName('Fix the redirect\nand more', new Set(['Fix the redirect'])), 'Fix the redirect (2)');
});

test('Flow never splits messages into parts or creates Plan cards automatically, even when allowSplit is passed', { skip: scriptCLIs }, async t => {
  const { broker, c, input } = setup(t);
  broker.splits.prefer(c, { auto: true });
  const prompts = [];
  broker.router.worker = async (_broker, _run, config) => { prompts.push(config.prompt); return JSON.stringify(rating); };
  const answer = await broker.dispatch(c, input);
  assert.equal(answer.split, undefined, 'No split is proposed or started.');
  assert(answer.runId, 'The message runs directly as one turn.');
  await broker.running?.done;
  assert.equal(prompts.length, 1);
  assert.doesNotMatch(prompts[0], /parts:/, 'The rater is never asked to split Flow messages.');
  assert.equal(c.splitProposal ?? null, null);
  assert.equal((c.splitRuns || []).length, 0);
  assert.equal(broker.board.cards(c).length, 0, 'Flow creates zero Plan cards.');
  assert.equal(c.messages.filter(message => message.role === 'user' && message.text === request).length, 1);
});

test('legacy saved split proposals cannot create Plan cards, can still be dismissed or run as one, and clear on new messages', { skip: scriptCLIs }, async t => {
  const { broker, c, input } = setup(t);
  const taskId = 'legacy-task-id';
  broker.execution.ensure(c, taskId, { requestId: 'legacy-req' });
  const execution = broker.execution.token(c, taskId);
  const picks = parts.map(() => ({ provider: 'codex', model: 'gpt-6.1-sol', effort: 'medium', billing: 'subscription', quota: 'ok' }));
  const first = broker.splits.propose(c, input, { taskId, execution, assessment: rating, parts, picks, routingMode: 'smart' });
  await assert.rejects(broker.splits.act(c, { id: first.id, action: 'tasks' }), /Plan view/i);
  assert.throws(() => broker.splits.asTasks(c, first, { billingConfirmed: true, by: 'you' }), /Plan view/i);
  assert.equal(broker.board.cards(c).length, 0);

  const dismissed = await broker.splits.act(c, { id: first.id, action: 'dismiss' });
  assert.equal(dismissed.text, request);
  assert.equal(c.splitProposal, null);

  const second = broker.splits.propose(c, input, { taskId, execution, assessment: rating, parts, picks, routingMode: 'smart' });
  let calls = 0;
  broker.router.worker = async () => { calls++; return JSON.stringify(rating); };
  const one = await broker.splits.act(c, { id: second.id, action: 'one' });
  assert(one.accepted.runId);
  await broker.running?.done;
  assert.equal(calls, 0, 'Running a legacy proposal as one reuses its saved rating.');
  assert.equal(c.splitProposal, null);
  assert.equal(broker.board.cards(c).length, 0);

  const third = broker.splits.propose(c, input, { taskId, execution, assessment: rating, parts, picks, routingMode: 'smart' });
  assert.equal(c.splitProposal.id, third.id);
  const fresh = await broker.dispatch(c, { ...input, requestId: 'send-after-legacy', allowSplit: false });
  assert(fresh.runId);
  await broker.running?.done;
  assert.equal(c.splitProposal, null, 'A new Flow message supersedes any stale saved proposal.');
  assert.equal(broker.board.cards(c).length, 0);
});

test('restoring an interrupted legacy split removes its hidden cards instead of putting them on the Plan', { skip: scriptCLIs }, async t => {
  const { broker, c } = setup(t);
  const splitId = 'legacy-split-run';
  const card1 = broker.board.create(c, { title: 'Merged part', notes: 'Done', column: 'ready' }, { createdBy: 'agent', managed: { splitId } });
  const card2 = broker.board.create(c, { title: 'Unmerged part', notes: 'In progress', column: 'ready' }, { createdBy: 'agent', managed: { splitId } });
  broker.board.update(c, card1, { column: 'done' });
  broker.board.update(c, card2, { column: 'doing' });
  const card3 = broker.board.create(c, { title: 'Part that never started', notes: 'Later', column: 'ready' }, { createdBy: 'agent', managed: { splitId } });
  const review = broker.board.create(c, { title: 'Review the combined result', notes: 'Check', role: 'reviewer', column: 'ready' }, { createdBy: 'agent', managed: { splitId } });
  c.parallelTasks = [
    { id: 't-1', title: 'Merged part', splitId, board: { boardId: 'b1', cardId: card1.id }, mode: 'worktree', status: 'integrated' },
    { id: 't-2', title: 'Unmerged part', splitId, board: { boardId: 'b1', cardId: card2.id }, mode: 'worktree', status: 'complete' },
    { id: 't-3', title: 'Review the combined result', splitId, board: { boardId: 'b1', cardId: review.id }, mode: 'direct', status: 'cancelled' },
    { id: 't-4', title: 'Part that never started', splitId, board: { boardId: 'b1', cardId: card3.id }, mode: 'direct', status: 'waiting', held: true, reason: 'Codeshi restarted. Start it when you’re ready.' },
  ];
  broker.record(c, { type: 'split_run', run: { id: splitId, group: 'Legacy split', cards: [card1.id, card2.id, card3.id], reviewCardId: review.id, folderId: broker.workspaceFolders[0].id, status: 'working', automatic: true } });

  broker.splits.finisher.restore();

  assert.equal(broker.board.cards(c).length, 0, 'No hidden split cards are exposed onto the Plan.');
  assert.equal(c.splitRuns.at(-1).status, 'handed');
  assert.equal(c.parallelTasks.find(task => task.id === 't-2').board, null, 'Unmerged copy stays in Tasks, not as a Plan card.');
  assert.equal(c.parallelTasks.find(task => task.id === 't-2').closed, undefined);
  assert.equal(c.parallelTasks.find(task => task.id === 't-1').closed, true);
  assert.equal(c.parallelTasks.find(task => task.id === 't-3').closed, true);
  const unstarted = c.parallelTasks.find(task => task.id === 't-4');
  assert.deepEqual([unstarted.status, unstarted.closed], ['cancelled', true], 'A part that never started is cancelled, not left in Tasks without its card to be started by hand.');
  const note = c.messages.at(-1).text;
  assert.doesNotMatch(note, /on the Plan/, 'The chat never sends the user to the Plan.');
  assert.match(note, /1 of 3 parts.*stay in your folder.*One part still has unmerged changes in Tasks/);
});

test('a part’s limits count what its message and the other parts used', () => {
  const budgets = new TaskBudgets({ record() {}, emit() {} });
  const c = { taskPolicy: { maxTokens: 1000, maxRetries: 3 }, taskBudgets: {} };
  const state = { taskId: 'part', runs: 1, retries: 1, reviews: 0, handoffs: 0, workingMs: 0, tokens: { input: 300, output: 0, cacheWrite: 0, cacheRead: 0 }, spendUSD: 0, runsWithoutUsage: 0, runsWithPartialUsage: 0, runsWithoutCost: 0, spendCaps: {}, active: {}, failures: {}, extra: {} };
  c.taskBudgets.part = state;
  assert.equal(budgets.exceeded(c, state), null);
  budgets.shared = (_c, taskId) => taskId === 'part' ? { tokens: 800, retries: 2 } : null;
  assert.equal(budgets.exceeded(c, state).limit, 'maxTokens');
  assert.equal(budgets.used(state).tokens, 300, 'Without the conversation, a part’s own usage alone, as the other parts read it.');
  const refused = budgets.refusal({ taskPolicy: { maxRetries: 3 }, taskBudgets: { part: { ...state, tokens: { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 } } } }, { task: { id: 'part', relation: 'retry' }, provider: 'codex' });
  assert.equal(refused.limit, 'maxRetries'); assert.match(refused.message, /other parts of its split/);
});
