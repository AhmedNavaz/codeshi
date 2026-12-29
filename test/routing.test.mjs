import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { scriptCLIs } from './platform.mjs';
import '../public/routing.js';
import { Broker } from '../src/broker.mjs';

const { classify, modelTier, route, escalate, triage, replay, plannedStep, planner } = globalThis.relayRouting;
const levels = (...values) => values.map(reasoningEffort => ({ reasoningEffort }));
const models = {
  codex: [{ id: 'gpt-6.1-sol', displayName: 'GPT Codex', isDefault: true, supportedReasoningEfforts: levels('low', 'medium', 'high', 'xhigh') }, { id: 'gpt-6-luna', displayName: 'GPT Codex Mini', supportedReasoningEfforts: levels('low', 'medium') }],
  claude: [{ value: 'default', id: 'default', displayName: 'Default' }, { id: 'haiku', displayName: 'Haiku' }, { id: 'sonnet', displayName: 'Sonnet', supportedEffortLevels: ['low', 'medium', 'high'] }, { id: 'opus', displayName: 'Opus', supportedEffortLevels: ['low', 'medium', 'high', 'max'] }],
};
const agents = (overrides = {}) => ['codex', 'claude'].map(provider => ({ provider, eligible: true, billingSource: 'subscription', usedPercent: 20, models: models[provider], ...overrides[provider], usage: overrides[provider]?.usage || { available: true, checkedAt: new Date().toISOString(), windows: [{ label: '5-hour', usedPercent: overrides[provider]?.usedPercent ?? 20 }] } }));

test('requests are classified by simple local rules: small edits and quick questions are light, complex work is deep', () => {
  assert.equal(classify('Fix the typo in the README').tier, 'light');
  assert.equal(classify('Where is the login form defined?').tier, 'light');
  assert.equal(classify('Why does the build fail with a missing module error?').tier, 'standard', 'A question about a failure is not a quick one.');
  assert.equal(classify('Add a loading spinner to the checkout button').tier, 'standard');
  assert.deepEqual(classify('Refactor the payment module into separate services'), { tier: 'deep', reason: 'a complex task (refactoring)' });
  assert.equal(classify('Track down the race condition in the job queue').tier, 'deep');
  assert.equal(classify('Update src/a.js, src/b.js, src/c.js, src/d.js and src/e.js to use the new logger').tier, 'deep', 'Many files make a large task.');
  assert.equal(classify('Rename the variable', { attachments: 1 }).tier, 'standard', 'Attachments mean there is more to read.');
});

test('Send settles only a bare go-ahead on its own: anything that needs judging goes to an agent', () => {
  const deep = { tier: 'deep', effort: 'high' }, standard = { tier: 'standard', effort: 'medium' };
  for (const text of ['yes', 'Yes, do it', 'okay do it then', 'Do it', 'continue', 'go ahead please', 'OK, proceed.', 'fix it']) assert.deepEqual(triage(text, { previous: deep }), { tier: 'deep', effort: 'high', reason: 'Continuing the same task', source: 'local' }, text);
  assert.equal(triage('continue', { previous: standard }).tier, 'standard');
  // Words that merely sound like a go-ahead, and a go-ahead with more in it.
  for (const text of ['ok', 'thanks', 'great', 'yes but also add a test', 'continue with the migration', 'now do #92, #93, #94', 'okay then go ahead with firebase approach now', 'fix the login bug', 'why?', '']) assert.equal(triage(text, { previous: deep }), null, text);
  assert.equal(triage('do it', {}), null, 'There is nothing to carry on.');
  assert.equal(triage('do it', { previous: { tier: 'light', effort: 'low' } }), null, 'What it approves may be bigger than the light work before it.');
  assert.equal(triage('do it', { previous: deep, attachments: 1 }), null, 'An attachment may change the task.');
});

// The catalogs Codex and Claude reported on Nov 12, 2026, and Antigravity on Nov 16, in their own order (#12).
const efforts = ['low', 'medium', 'high', 'xhigh', 'max'];
const catalogs = {
  codex: [
    { id: 'gpt-6.1-sol', displayName: 'GPT-6.1-Sol', description: 'Latest workhorse model for coding and everyday work.', isDefault: true, supportedReasoningEfforts: levels(...efforts, 'ultra') },
    { id: 'gpt-6-astra', displayName: 'GPT-6-Astra', description: 'Frontier intelligence for the most demanding work.', supportedReasoningEfforts: levels(...efforts, 'ultra') },
    { id: 'gpt-6.1-terra', displayName: 'GPT-6.1 Terra', description: 'GPT-6.1 Terra Codex model.', supportedReasoningEfforts: levels(...efforts, 'ultra') },
    { id: 'gpt-6-luna', displayName: 'GPT-6-Luna', description: 'Fast and affordable model for easier tasks.', supportedReasoningEfforts: levels(...efforts) },
  ],
  claude: [
    { id: 'default', value: 'default', displayName: 'Default (recommended)', description: 'Opus 5.5 · Best for everyday, complex tasks', supportedEffortLevels: efforts },
    { id: 'opus', displayName: 'Opus 5.5', description: 'For complex work and everyday tasks', supportedEffortLevels: efforts },
    { id: 'claude-fable-5-2', displayName: 'Fable 5.2', description: 'For your toughest challenges', supportedEffortLevels: efforts },
    { id: 'sonnet', displayName: 'Sonnet 5.5', description: 'Most efficient for simpler tasks', supportedEffortLevels: efforts },
    { id: 'haiku', displayName: 'Haiku 5.5', description: 'Fastest for quick answers', supportedEffortLevels: efforts },
    { id: 'fable', displayName: 'Fable 5.1', description: 'Most capable for your hardest and longest-running tasks', supportedEffortLevels: efforts },
  ],
  gemini: [
    { id: 'gemini-4-argon', displayName: 'Gemini 4 Argon', supportedReasoningEfforts: levels('low', 'medium', 'high') },
    { id: 'gemini-4-hydrogen', displayName: 'Gemini 4 Hydrogen', supportedReasoningEfforts: levels('low', 'medium', 'high') },
    { id: 'gemini-3.8-flash', displayName: 'Gemini 3.8 Flash', isDefault: true, supportedReasoningEfforts: levels('low', 'medium', 'high') },
  ],
};
const fresh = () => ({ available: true, checkedAt: new Date().toISOString(), windows: [{ label: '5-hour', usedPercent: 10 }] });
const one = (provider, models = catalogs[provider]) => ({ provider, eligible: true, billingSource: 'subscription', models, usage: fresh() });

test('Sol stays first over Terra in every mode when Codex makes Terra its default (Codex 0.165.0, Dec 27, 2026)', () => {
  // The catalog Codex 0.165.0 reported, in its order: Terra first and the default, Sol "previous generation".
  const codex = [
    { id: 'gpt-6.1-terra', displayName: 'GPT-6.1 Terra', description: 'Efficient model that excels at visual understanding and computer use.', isDefault: true, supportedReasoningEfforts: levels(...efforts, 'ultra') },
    { id: 'gpt-6.1-sol', displayName: 'GPT-6.1-Sol', description: 'Previous generation model for coding and everyday work.', supportedReasoningEfforts: levels(...efforts, 'ultra') },
    { id: 'gpt-6-astra', displayName: 'GPT-6-Astra', description: 'Previous generation model for complex coding and professional work.', supportedReasoningEfforts: levels(...efforts, 'ultra') },
    { id: 'gpt-6-sol', displayName: 'GPT-6-Sol', description: 'Legacy model for coding and everyday work.', supportedReasoningEfforts: levels(...efforts, 'ultra') },
    { id: 'gpt-6-luna', displayName: 'GPT-6-Luna', description: 'Fast and affordable model for easier tasks.', supportedReasoningEfforts: levels(...efforts) },
  ];
  const pick = (mode, tier) => route({ text: 'x', assessment: { tier, effort: 'medium', reason: 'rated' }, mode, current: 'codex', candidates: [one('codex', codex)] }).model;
  for (const mode of ['saver', 'smart', 'ultra']) assert.equal(pick(mode, 'standard'), 'gpt-6.1-sol', `${mode} standard work`);
  assert.equal(pick('ultra', 'light'), 'gpt-6.1-sol', 'Ultra sends small work to Sol, not Terra.');
  assert.equal(pick('ultra', 'deep'), 'gpt-6-astra', 'Deep work in Ultra still goes to Astra.');
  const { firstChoice, listOrder } = globalThis.relayRouting;
  assert.equal(firstChoice(codex[0], codex), false, 'Codex marking Terra default doesn\'t make it the first choice next to Sol.');
  assert.equal(firstChoice(codex[0], codex.filter(row => !/sol/.test(row.id))), true, 'Without Sol, Codex\'s default is the first choice again.');
  assert.deepEqual(listOrder(codex).map(row => row.id), ['gpt-6.1-sol', 'gpt-6.1-terra', 'gpt-6-astra', 'gpt-6-sol', 'gpt-6-luna'], 'The model list shows Sol above Terra.');
  // Terra is still the fallback when Sol is near its own limit.
  const tight = { ...one('codex', codex), usage: { available: true, checkedAt: new Date().toISOString(), windows: [{ label: '5-hour', usedPercent: 10 }, { label: 'GPT-6.1-Sol weekly', model: 'gpt-6.1-sol', usedPercent: 99 }] } };
  const fallback = route({ text: 'x', assessment: { tier: 'standard', effort: 'medium', reason: 'rated' }, mode: 'smart', current: 'codex', candidates: [tight] });
  assert.notEqual(fallback.model, 'gpt-6.1-sol');
});

test('Codex 0.180.0: the newest Astra and Sol come first, the older ones after them (Dec 27, 2026)', () => {
  const row = (id, description, extra = {}) => ({ id, displayName: id, description, supportedReasoningEfforts: levels(...efforts, 'ultra'), ...extra });
  // The catalog Codex 0.180.0 reported, in its order.
  const codex = [
    row('gpt-6.3-astra', 'Our most capable and intuitive model.', { isDefault: true }),
    row('gpt-6.2-astra', 'Previous generation model for complex coding and professional work.'),
    row('gpt-6.2-sol', 'Fast, go-to model for coding and everyday work.'),
    row('gpt-6.1-terra', 'Efficient model that excels at visual understanding and computer use.'),
    row('gpt-6.1-sol', 'Previous generation model for coding and everyday work.'),
    row('gpt-6-astra', 'Previous generation model for complex coding and professional work.'),
    row('gpt-6-sol', 'Legacy model for coding and everyday work.'),
    row('gpt-6-luna', 'Fast and affordable model for easier tasks.'),
  ];
  const pick = (mode, tier, models = codex) => route({ text: 'x', assessment: { tier, effort: 'medium', reason: 'rated' }, mode, current: 'codex', candidates: [one('codex', models)] }).model;
  for (const mode of ['saver', 'smart', 'ultra']) assert.equal(pick(mode, 'standard'), 'gpt-6.2-sol', `${mode} standard work`);
  assert.equal(pick('ultra', 'light'), 'gpt-6.2-sol');
  assert.equal(pick('ultra', 'deep'), 'gpt-6.3-astra');
  assert.equal(pick('smart', 'deep'), 'gpt-6.2-sol', 'Smart keeps Astra for when weekly room is plentiful.');
  // Not following Codex's default: with 6.2 Astra marked default, 6.3 Astra is still first.
  assert.equal(pick('ultra', 'deep', codex.map(item => ({ ...item, isDefault: item.id === 'gpt-6.2-astra' }))), 'gpt-6.3-astra');
  assert.equal(pick('ultra', 'deep', codex.filter(item => item.id !== 'gpt-6.3-astra')), 'gpt-6.2-astra', 'Without 6.3, 6.2 Astra is next.');
  assert.equal(pick('smart', 'standard', codex.filter(item => item.id !== 'gpt-6.2-sol')), 'gpt-6.1-sol', 'Without 6.2, 6.1 Sol is next, still ahead of Terra.');
  assert.deepEqual(globalThis.relayRouting.listOrder(codex).map(item => item.id), codex.map(item => item.id), 'Codex already lists the newest Astra and Sol first in their tiers.');
  assert.equal(modelTier({ id: 'gemini-4-neon-xhigh' }), 'deep', 'Every Gemini thinking level shares its model\'s rating, XHigh too.');

  // Claude Code 2.1.358, in its order: the short names are Opus 5.6, Sonnet 5.6 and Fable 5.2, ahead of the pinned earlier versions.
  const claude = ['opus', 'claude-opus-5-5', 'sonnet', 'claude-sonnet-5-5', 'fable', 'haiku', 'claude-fable-5-1'].map(id => ({ id, displayName: id, supportedEffortLevels: efforts }));
  const claudePick = (mode, tier) => route({ text: 'x', assessment: { tier, effort: 'medium', reason: 'rated' }, mode, current: 'claude', candidates: [one('claude', claude)] }).model;
  assert.equal(claudePick('smart', 'standard'), 'sonnet');
  assert.equal(claudePick('smart', 'deep'), 'opus');
  assert.equal(claudePick('ultra', 'standard'), 'opus');
  assert.equal(claudePick('ultra', 'deep'), 'fable');
});

test('Gemini 4 Carbon and Neon, and the older Flash models, are rated from Google\'s model page (#12)', () => {
  const rated = id => globalThis.relayRouting.modelRating({ id });
  assert.deepEqual(['gemini-4-carbon', 'gemini-4-neon', 'gemini-4-argon', 'gemini-4-hydrogen', 'gemini-3.6-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite-medium'].map(id => modelTier({ id })), ['deep', 'deep', 'deep', 'standard', 'light', 'light', 'light']);
  assert.equal(rated('gemini-4-carbon').ultra, true, 'Carbon, Google\'s strongest, is chosen on its own only for deep work in Ultra.');
  assert.equal(rated('gemini-4-neon').ultra, undefined);
  assert.equal(globalThis.relayRouting.contextWindowOf({ id: 'gemini-4-neon' }), 1000000);
  for (const id of ['gemini-3.8-live', 'gemini-3.8-flash-tts', 'gemini-nano-banana-2.1', 'gemini-embedding-2', 'gemini-2.5-flash', 'gemini-4']) assert.equal(modelTier({ id }), null, `${id} isn't a coding model Flow may choose.`);

  const catalog = ['gemini-4-neon', 'gemini-4-carbon', 'gemini-4-hydrogen', 'gemini-3.6-flash'].map(id => ({ id, supportedReasoningEfforts: levels('low', 'medium', 'high') }));
  const pick = (mode, tier) => route({ text: 'x', assessment: { tier, effort: 'medium', reason: 'rated' }, mode, current: 'gemini', candidates: [one('gemini', catalog)] }).model;
  assert.equal(pick('ultra', 'deep'), 'gemini-4-carbon', 'Ultra sends deep work to Carbon.');
  assert.equal(pick('smart', 'deep'), 'gemini-4-neon', 'Smart never chooses Carbon.');
  assert.equal(pick('saver', 'light'), 'gemini-3.6-flash');
});

test('routing picks only models on the rated list, by exact id: nothing is worked out from a name (#12)', () => {
  assert.deepEqual(catalogs.codex.map(modelTier), ['standard', 'deep', 'standard', 'light']);
  assert.deepEqual(catalogs.claude.map(modelTier), [null, 'deep', 'deep', 'standard', 'light', 'deep']);
  assert.deepEqual(catalogs.gemini.map(modelTier), ['deep', 'standard', 'light']);
  assert.deepEqual(['gemini-4-argon-medium', 'gemini-4-hydrogen-high', 'gemini-3.8-flash-low'].map(id => modelTier({ id })), ['deep', 'standard', 'light'], 'The older listing, with the thinking level in the id, shares the rating.');
  for (const row of [{ id: 'claude-opus-6', displayName: 'Opus 6' }, { id: 'gpt-7-mini', displayName: 'GPT-7 Mini', description: 'Fast and affordable' }, { displayName: 'Gemini Pro' }, { id: 'qwen3-coder:30b' }]) {
    assert.equal(modelTier(row), null, `${row.displayName || row.id} isn't rated, whatever its name says.`);
  }
  assert.equal(globalThis.relayRouting.modelRating({ id: 'fable' }).ultra, true, 'Fable is rated, and chosen on its own only for deep work in Ultra.');
  assert.equal(globalThis.relayRouting.modelRating({ id: 'GPT-6-Astra' }).ultra, true, 'Ids are matched without regard to case.');

  const pick = (provider, mode, tier) => route({ text: 'x', assessment: { tier, effort: 'medium', reason: 'rated' }, mode, current: provider, candidates: [one(provider)] }).model;
  const table = provider => Object.fromEntries(['saver', 'smart', 'ultra'].map(mode => [mode, ['light', 'standard', 'deep'].map(tier => pick(provider, mode, tier))]));
  assert.deepEqual(table('claude'), { saver: ['haiku', 'sonnet', 'sonnet'], smart: ['haiku', 'sonnet', 'opus'], ultra: ['opus', 'opus', 'claude-fable-5-2'] }, 'Fable 5.2 is listed before Sonnet, and a name guess sent everyday work to it. Only deep work in Ultra goes to Fable.');
  assert.deepEqual(table('codex'), { saver: ['gpt-6-luna', 'gpt-6.1-sol', 'gpt-6.1-sol'], smart: ['gpt-6-luna', 'gpt-6.1-sol', 'gpt-6.1-sol'], ultra: ['gpt-6.1-sol', 'gpt-6.1-sol', 'gpt-6-astra'] }, 'Astra takes only deep work in Ultra.');
  assert.deepEqual(table('gemini'), { saver: ['gemini-3.8-flash', 'gemini-4-hydrogen', 'gemini-4-hydrogen'], smart: ['gemini-3.8-flash', 'gemini-4-hydrogen', 'gemini-4-argon'], ultra: ['gemini-4-argon', 'gemini-4-argon', 'gemini-4-argon'] });

  // With Opus's own weekly window used up, Ultra steps down to Sonnet, never across to Fable.
  const opusOut = { ...one('claude'), usage: { available: true, checkedAt: new Date().toISOString(), windows: [{ label: '5-hour', usedPercent: 10 }, { id: 'opus', label: 'Weekly · Opus', scope: 'opus', usedPercent: 100 }] } };
  const stepped = route({ text: 'x', assessment: { tier: 'standard', effort: 'high', reason: 'rated' }, mode: 'ultra', current: 'claude', candidates: [opusOut] });
  assert.equal(stepped.model, 'sonnet'); assert.equal(stepped.steppedDown, true);
});

test('an agent with no rated model is left out with its reason, and a model you chose yourself is never stepped up from (#12)', () => {
  const unknown = one('codex', [{ id: 'gpt-7-sol', displayName: 'GPT-7-Sol', isDefault: true, supportedReasoningEfforts: levels('low', 'medium', 'high') }]);
  const routed = route({ text: 'x', assessment: { tier: 'standard', effort: 'medium', reason: 'rated' }, mode: 'smart', current: 'codex', candidates: [unknown, one('claude')] });
  assert.deepEqual([routed.provider, routed.model], ['claude', 'sonnet']);
  const alone = route({ text: 'x', assessment: { tier: 'standard', effort: 'medium', reason: 'rated' }, mode: 'smart', current: 'codex', candidates: [unknown] });
  assert.match(alone.error, /Codex has no model on Codeshi’s rated list/);
  const limited = route({ text: 'x', assessment: { tier: 'deep', effort: 'high', reason: 'rated' }, mode: 'smart', current: 'claude', candidates: [{ ...one('claude'), allowedModels: ['fable', 'claude-fable-5-2'] }] });
  assert.match(limited.error, /Claude has no model allowed by task limits that is on Codeshi’s rated list/, 'Task limits that allow only Fable leave Smart nothing to choose.');
  assert.equal(route({ text: 'x', assessment: { tier: 'deep', effort: 'high', reason: 'rated' }, mode: 'ultra', current: 'claude', candidates: [{ ...one('claude'), allowedModels: ['fable', 'claude-fable-5-2'] }] }).model, 'claude-fable-5-2', 'Deep work in Ultra may use them.');
  assert.equal(route({ text: 'x', mode: 'smart', current: 'codex', candidates: [one('codex', [])] }).model, null, 'A list that could not be read still leaves the choice to the agent.');
  assert.equal(escalate('claude', catalogs.claude, { model: 'claude-fable-5-2', effort: 'high' }), null);
  assert.equal(escalate('codex', unknown.models, { model: 'gpt-7-sol', effort: 'low' }), null);
  assert.deepEqual([escalate('claude', catalogs.claude, { model: 'sonnet', effort: 'medium' }).model], ['opus'], 'A rated model still steps up its own ladder.');
});

test('Ultra sends deep work to Fable and Astra while they have room, and deep work goes below deep only when no deep model has room', () => {
  const at = (provider, windows) => ({ ...one(provider), usage: { available: true, checkedAt: new Date().toISOString(), windows } });
  const deep = { text: 'x', assessment: { tier: 'deep', effort: 'high', reason: 'rated' } };
  const fable = route({ ...deep, mode: 'ultra', current: 'claude', candidates: [one('claude')] });
  assert.deepEqual([fable.model, fable.effort, fable.escalation], ['claude-fable-5-2', 'max', null]);
  // Fable has its own weekly window. Near it, or unconfirmed, Claude uses Opus and says why.
  const tight = route({ ...deep, mode: 'ultra', current: 'claude', candidates: [at('claude', [{ label: '5-hour', usedPercent: 10 }, { label: 'Weekly · Fable', scope: 'fable', usedPercent: 97 }])] });
  assert.deepEqual([tight.model, tight.steppedDown], ['opus', undefined]);
  assert.match(tight.reason, /Fable 5\.2 is near its limit \(5-hour: 10% used; Weekly · Fable: 97% used\), so Opus 5\.5/);
  const out = route({ ...deep, mode: 'ultra', current: 'claude', candidates: [at('claude', [{ label: '5-hour', usedPercent: 10 }, { label: 'Weekly · Fable', scope: 'fable', usedPercent: 100 }])] });
  assert.match(out.reason, /Fable 5\.2 has reached its limit .*, so Opus 5\.5/);
  // Smart never uses them under ordinary mid-week headroom, whatever the room.
  assert.equal(route({ ...deep, mode: 'smart', current: 'claude', candidates: [one('claude')] }).model, 'opus');
  // When Fable's own weekly window is about to reset (within 6 hours), Smart and Ultra spend its expiring allowance on deep work.
  const now = Date.parse('2026-11-16T16:30:00Z'), checkedAt = new Date(now).toISOString(), soon = new Date(now + 1.5 * 3600000).toISOString();
  const expiringFable = { ...one('claude'), usage: { available: true, checkedAt, windows: [{ label: '5-hour', usedPercent: 1 }, { label: 'Weekly', usedPercent: 83, resetsAt: soon }, { label: 'Weekly · Fable', scope: 'fable', usedPercent: 56, resetsAt: soon }] } };
  assert.equal(route({ ...deep, mode: 'smart', current: 'gemini', now, candidates: [expiringFable, one('gemini')] }).model, 'claude-fable-5-2');

  // Across agents: Sol is a middle model, so a Codex with far more room loses deep work to a deep model with less.
  const roomy = at('codex', [{ label: '5-hour', usedPercent: 0 }]), busy = at('claude', [{ label: '5-hour', usedPercent: 70 }]);
  const solOnly = { ...roomy, models: catalogs.codex.filter(row => row.id !== 'gpt-6-astra') };
  assert.equal(route({ ...deep, mode: 'smart', current: 'codex', candidates: [solOnly, busy] }).model, 'opus');
  assert.equal(route({ ...deep, mode: 'ultra', current: 'codex', candidates: [roomy, busy] }).model, 'gpt-6-astra', 'With Astra, Codex has a deep model of its own.');
  assert.deepEqual([route({ text: 'x', assessment: { tier: 'standard', effort: 'medium', reason: 'rated' }, mode: 'smart', current: 'codex', candidates: [solOnly, busy] }).provider], ['codex'], 'Smaller work is not owed a deep model.');
  const alone = route({ ...deep, mode: 'smart', current: 'codex', candidates: [solOnly] });
  assert.equal(alone.model, 'gpt-6.1-sol'); assert.equal(alone.reason, 'Rated', 'With no deep model connected, there is nothing to explain.');
  const opusFull = at('claude', [{ label: '5-hour', usedPercent: 10 }, { label: 'Weekly', usedPercent: 99 }]);
  assert.match(route({ ...deep, mode: 'smart', current: 'codex', candidates: [solOnly, opusFull] }).reason, /No deep model had usable allowance, so GPT-6\.1-Sol/);
});

test('Smart, Saver and Ultra match the model and effort to the task, within the levels each model supports', () => {
  const pick = (text, mode, current = 'claude') => { const { provider, model, effort } = route({ text, mode, candidates: agents(), current }); return [provider, model, effort]; };
  assert.deepEqual(pick('Fix the typo in the README', 'smart'), ['claude', 'haiku', null], 'Haiku reports no effort levels, so the agent decides.');
  assert.deepEqual(pick('Add a loading spinner to the checkout button', 'smart'), ['claude', 'sonnet', 'medium']);
  assert.deepEqual(pick('Refactor the payment module', 'smart'), ['claude', 'opus', 'high']);
  assert.deepEqual(pick('Fix the typo in the README', 'ultra'), ['claude', 'opus', 'high'], 'Ultra starts with the strongest models first.');
  assert.deepEqual(pick('Add a loading spinner to the checkout button', 'ultra'), ['claude', 'opus', 'high']);
  assert.deepEqual(pick('Refactor the payment module', 'ultra'), ['claude', 'opus', 'max'], 'Ultra takes the highest level for complex work.');
  assert.deepEqual(pick('Refactor the payment module', 'saver'), ['claude', 'sonnet', 'low'], 'Saver uses light and standard models at low effort.');
  assert.deepEqual(pick('Add a loading spinner to the checkout button', 'saver'), ['claude', 'sonnet', 'low']);
  assert.deepEqual(pick('Add a loading spinner to the checkout button', 'ultra', 'codex'), ['codex', 'gpt-6.1-sol', 'high'], 'Without a deeper Codex model, the default with more effort.');
  assert.deepEqual(pick('Fix the typo in the README', 'saver', 'codex'), ['codex', 'gpt-6-luna', 'low']);
  // Saved conversations with legacy mode IDs map cleanly to Saver, Smart and Ultra.
  assert.equal(route({ text: 'Refactor the payment module', mode: 'saving', candidates: agents(), current: 'claude' }).mode, 'saver');
  assert.equal(route({ text: 'Refactor the payment module', mode: 'balanced', candidates: agents(), current: 'claude' }).mode, 'smart');
  assert.equal(route({ text: 'Refactor the payment module', mode: 'quality', candidates: agents(), current: 'claude' }).mode, 'ultra');
  const routed = route({ text: 'Refactor the payment module', mode: 'smart', candidates: agents(), current: 'claude' });
  assert.equal(routed.reason, 'A complex task (refactoring)'); assert.equal(routed.modelName, 'Opus');
  assert.deepEqual(route({ text: 'Add a test', mode: 'smart', candidates: agents({ claude: { models: [] } }), current: 'claude' }).model, null, 'Without a model list, the agent’s default.');
});

test('short follow-ups inherit task difficulty for the estimate, and assessed meaning overrides keyword guesses', () => {
  assert.equal(classify('Do it', { context: 'Refactor the worker pool to avoid deadlocks.' }).tier, 'deep');
  assert.equal(classify('Fix a typo', { context: 'Refactor the worker pool to avoid deadlocks.' }).tier, 'light', 'A separate small edit stays small.');
  const choice = route({ text: 'Rename the variable', assessment: { tier: 'deep', effort: 'high', reason: 'The name is part of a public serialization contract.' }, candidates: agents(), current: 'claude' });
  assert.equal(choice.model, 'opus'); assert.equal(choice.effort, 'high'); assert.match(choice.reason, /serialization contract/);
});

test('allowance is spent where it resets soonest, without masking weekly exhaustion or assuming a reset happened', () => {
  const now = Date.parse('2026-11-08T12:00:00Z'); // Sunday noon UTC -> Monday is +18h, Friday is +114h
  const reading = (hours, weeklyUsed = 30, shortHours = hours) => ({ available: true, checkedAt: new Date(now).toISOString(), windows: [{ label: '5-hour', usedPercent: 10, resetsAt: new Date(now + shortHours * 3600000).toISOString() }, { label: 'Weekly', usedPercent: weeklyUsed, resetsAt: new Date(now + hours * 3600000).toISOString() }] });
  const candidates = agents({ codex: { usage: reading(150) }, claude: { usage: reading(0.1) } });
  const chosen = route({ text: 'Add a button', candidates, current: 'codex', now });
  assert.equal(chosen.provider, 'claude'); assert.match(chosen.reason, /resets sooner/);
  // Claude with 19% of its week left resetting Monday is chosen before Codex with 23% left that must last until Friday.
  const weekChoice = route({
    text: 'Add a button',
    now,
    current: 'codex',
    candidates: agents({
      codex: { usage: { available: true, checkedAt: new Date(now).toISOString(), windows: [{ label: 'Weekly', usedPercent: 77, resetsAt: new Date(now + 114 * 3600000).toISOString() }] } },
      claude: { usage: { available: true, checkedAt: new Date(now).toISOString(), windows: [{ label: 'Weekly', usedPercent: 81, resetsAt: new Date(now + 18 * 3600000).toISOString() }] } },
    }),
  });
  assert.equal(weekChoice.provider, 'claude');
  assert.match(weekChoice.reason, /Claude has 19% of its week left and resets Monday; Codex is kept for later in the week/);
  // When a weekly limit is within burndown hours (e.g. 17% left resetting in 1.5h, 5-hour at 1%), it beats another agent
  // that is current and has 84-87% of its week left with days to go, across Saver, Smart and Ultra.
  const expiringWeek = {
    claude: { models: catalogs.claude, usage: { available: true, checkedAt: new Date(now).toISOString(), windows: [{ label: '5-hour', usedPercent: 1, resetsAt: new Date(now + 4.3 * 3600000).toISOString() }, { label: 'Weekly', usedPercent: 83, resetsAt: new Date(now + 1.5 * 3600000).toISOString() }, { label: 'Weekly · Fable', scope: 'fable', usedPercent: 56, resetsAt: new Date(now + 1.5 * 3600000).toISOString() }] } },
    codex: { models: catalogs.codex, usage: { available: true, checkedAt: new Date(now).toISOString(), windows: [{ label: '5-hour', usedPercent: 5, resetsAt: new Date(now + 4.9 * 3600000).toISOString() }, { label: 'Weekly', usedPercent: 16, resetsAt: new Date(now + 162 * 3600000).toISOString() }] } },
  };
  const geminiCandidate = { provider: 'gemini', eligible: true, billingSource: 'subscription', models: catalogs.gemini, usage: { available: true, checkedAt: new Date(now).toISOString(), windows: [{ label: 'Weekly · Gemini Models', scopes: ['gemini'], usedPercent: 13, resetsAt: new Date(now + 103 * 3600000).toISOString() }, { label: '5-hour · Gemini Models', scopes: ['gemini'], usedPercent: 45, resetsAt: new Date(now + 1.7 * 3600000).toISOString() }, { label: 'Gemini 4 Argon Weekly Limit', scopes: ['argon'], usedPercent: 63, resetsAt: new Date(now + 163 * 3600000).toISOString() }] } };
  for (const mode of ['saver', 'smart', 'ultra']) {
    const picked = route({ text: 'Add a button', mode, now, current: 'gemini', candidates: [...agents(expiringWeek), geminiCandidate] });
    assert.equal(picked.provider, 'claude', `${mode} spends Claude's expiring 17% weekly allowance instead of keeping Gemini or Codex`);
  }
  candidates[1].usage = reading(150, 30, 0.1);
  assert.equal(route({ text: 'Add a button', candidates, current: 'codex', now }).provider, 'codex', 'An early five-hour reset cannot outweigh the tighter weekly window.');
  candidates[1].usage = reading(0.1, 100);
  assert.equal(route({ text: 'Add a button', candidates, current: 'codex', now }).provider, 'codex', 'Even an imminent reset does not make exhausted usage available.');
  candidates[1].usage = reading(-0.1, 30);
  assert.equal(route({ text: 'Add a button', candidates, current: 'codex', now }).provider, 'codex', 'A passed reset requires a fresh observation.');
});

test('a plan step is routed by the tier it was planned with, and the planner gets the deepest work each mode allows', () => {
  const step = (tier, mode = 'smart') => { const { model, effort, tier: given } = route({ text: 'Fix the typo in the README', assessment: plannedStep(tier), mode, candidates: agents(), current: 'claude' }); return [model, effort, given]; };
  assert.deepEqual(step('deep'), ['opus', 'high', 'deep'], 'The planned tier wins over how the text reads.');
  assert.deepEqual(step('standard'), ['sonnet', 'medium', 'standard']);
  assert.deepEqual(step('light', 'ultra'), ['opus', 'high', 'light']);
  assert.equal(plannedStep('huge'), null);
  assert.deepEqual(step('huge'), ['haiku', null, 'light'], 'An unknown tier is read from the text, as before.');
  assert.equal(route({ text: 'Fix the typo', assessment: plannedStep('deep'), mode: 'smart', candidates: agents(), current: 'claude' }).reason, 'A complex step, as planned');

  const plans = mode => { const { provider, model, effort, reason, escalation, assessment } = planner({ text: 'Fix the typo in the README', mode, candidates: agents(), current: 'claude' }); return [provider, model, effort, reason, escalation, assessment]; };
  assert.deepEqual(plans('smart'), ['claude', 'opus', 'high', 'Plans the steps', null, undefined]);
  assert.deepEqual(plans('ultra'), ['claude', 'opus', 'max', 'Plans the steps', null, undefined]);
  assert.deepEqual(plans('saver'), ['claude', 'sonnet', 'low', 'Plans the steps', null, undefined], 'Saver plans as it does deep work: a standard model at low effort.');
  assert.deepEqual(plans('balanced'), plans('smart'), 'A conversation saved with a legacy mode plans as its new mode.');
  // The planner follows the same allowance rules as any message.
  assert.equal(planner({ text: 'Plan it', mode: 'smart', candidates: agents({ claude: { usedPercent: 96 } }), current: 'claude' }).provider, 'codex');
  // With no agent allowed, the planner gets the same answer as any message.
  const none = { text: 'Plan it', mode: 'smart', candidates: agents({ claude: { eligible: false }, codex: { eligible: false } }) };
  assert.match(planner(none).error, /no connected agent/);
  assert.deepEqual(planner(none), route({ ...none, assessment: { tier: 'deep', reason: 'plans the steps' } }));
});

test('Auto keeps the agent that did the last run while continuity is worth its price, moves away when tight, and only uses API billing when allowed', () => {
  const text = 'Add a loading spinner to the checkout button';
  assert.equal(route({ text, mode: 'smart', candidates: agents(), current: 'codex' }).provider, 'codex', 'The conversation keeps its agent.');
  assert.equal(route({ text, mode: 'smart', candidates: agents({ codex: { usedPercent: 30 } }), current: 'codex' }).provider, 'codex', 'Continuity keeps the current agent across small differences.');
  const busy = route({ text, mode: 'smart', candidates: agents({ codex: { usedPercent: 85 } }), current: 'codex' });
  assert.equal(busy.provider, 'claude'); assert.match(busy.reason, /Codex is at 85% of its limit/);
  assert.equal(route({ text, mode: 'saver', candidates: agents({ codex: { usedPercent: 60 } }), current: 'codex' }).provider, 'claude', 'Continuity has a price at Send when another agent has much more allowance left.');
  assert.equal(route({ text, mode: 'ultra', candidates: agents({ codex: { usedPercent: 96 } }), current: 'codex' }).provider, 'claude', 'An agent at 95% is never chosen.');

  const api = agents({ claude: { billingSource: 'api' }, codex: { eligible: false } });
  const refused = route({ text, mode: 'smart', candidates: api, current: 'claude' });
  assert.match(refused.error, /no connected agent within your rules \(Claude isn’t billed to a subscription\)/);
  assert.equal(route({ text, mode: 'smart', candidates: api, current: 'claude', allowApi: true }).provider, 'claude');
  assert.match(route({ text, mode: 'smart', candidates: agents({ claude: { billingSource: 'unknown' } }), current: 'claude' }).reason, /Claude isn’t available under your rules/, 'Unknown billing is not treated as free.');
});

test('new work and handoffs share each mode’s line: a task never starts on an agent it would leave at its first check (#12)', () => {
  const { handoffFit } = globalThis.relayRouting;
  const text = 'Add a loading spinner to the checkout button';
  const reading = usedPercent => ({ available: true, checkedAt: new Date().toISOString(), windows: [{ label: '5-hour', usedPercent }] });
  for (const [mode, line] of [['saver', 80], ['smart', 90], ['ultra', 95]]) {
    const name = `${mode} at ${line}%`;
    // The boundary is the line itself, for the agent on the task and in the choice alike.
    assert.equal(handoffFit(reading(line - 0.5), 'gpt-6.1-sol', { mode, current: true }).fits, true, name);
    assert.equal(handoffFit(reading(line), 'gpt-6.1-sol', { mode, current: true }).fits, false, name);
    assert.equal(handoffFit(reading(line + 1), 'gpt-6.1-sol', { mode, current: true }).fits, false, name);

    // Past the line with another agent under it: the other agent gets the work, rather than a start and a move.
    const past = route({ text, mode, candidates: agents({ claude: { usedPercent: line + 1 }, codex: { usedPercent: line - 10 } }), current: 'claude', allowNear: true });
    assert.equal(past.provider, 'codex', name); assert.equal(past.handoffLine.fits, true, name);
    if (line + 1 < 95) assert.match(past.reason, new RegExp(`Claude is at ${line + 1}% of a limit, past \\w+’s ${line}% handoff line`), name);

    // With no agent under the line, allowance short of the limit is still used, and the reason says why. The same
    // reading then gives the running task nowhere to move, so it stays.
    const alone = route({ text, mode, candidates: agents({ claude: { usedPercent: line + 1 }, codex: { eligible: false } }), current: 'claude', allowNear: true });
    assert.equal(alone.provider, 'claude', name); assert.equal(alone.handoffLine.fits, false, name);
    if (line + 1 < 95) assert.match(alone.reason, /Claude is past \w+’s \d+% handoff line, and no other agent has room under it/, name);
    const destination = route({ text, mode, candidates: agents({ claude: { eligible: false }, codex: { usedPercent: line + 2 } }), quotaThreshold: line });
    assert(destination.error || destination.quota.state !== 'ok' || !destination.handoffLine.fits, `${name}: nowhere to move.`);

    // Moving costs a re-read: an agent just under the line has no room for a usual run there, so the task keeps its agent
    // rather than moving now and again at the next check.
    const close = route({ text, mode, candidates: agents({ claude: { usedPercent: line - 1 }, codex: { usedPercent: line - 2 } }), current: 'claude' });
    assert.equal(close.provider, 'claude', name);
    assert.equal(handoffFit(reading(line - 2), 'gpt-6.1-sol', { mode, tier: 'standard' }).reason, 'room', name);
    assert.equal(handoffFit(reading(line - 6), 'gpt-6.1-sol', { mode, tier: 'standard' }).fits, true, `${name}: room for a usual run.`);
    // Measured spend counts: an agent that usually spends a point a run fits two points under the line.
    assert.equal(handoffFit(reading(line - 2), 'gpt-6.1-sol', { mode, tier: 'standard', usual: 1 }).fits, true, name);
  }
  // The reported case: Claude at 91% of a week that resets tomorrow has the most allowance to spend, but a Smart run there
  // would hand off at its first check. Codex has a week to go and room under the line, so it takes the task.
  const week = (usedPercent, days) => ({ available: true, checkedAt: new Date().toISOString(), windows: [{ label: 'Weekly', usedPercent, resetsAt: new Date(Date.now() + days * 86400000).toISOString() }] });
  const reported = agents({ claude: { usage: week(91, 1), usualSpend: { weekly: 8 } }, codex: { usage: week(80, 6), usualSpend: { weekly: 8 } } });
  const chosen = route({ text, mode: 'smart', candidates: reported, current: 'claude' });
  assert.equal(chosen.provider, 'codex'); assert.match(chosen.reason, /Claude is at 91% of a limit, past Smart’s 90% handoff line/);
  assert.equal(handoffFit(week(91, 1), 'opus', { mode: 'smart', current: true, tier: 'standard', usual: { weekly: 8 } }).fits, false, 'The check that would move it agrees.');
  // The line rises near a reset, as the safety margin does, so a weekly window about to reset still fits.
  const weekly = { available: true, checkedAt: new Date().toISOString(), windows: [{ label: 'Weekly', usedPercent: 92, resetsAt: new Date(Date.now() + 3600000).toISOString() }] };
  assert.equal(handoffFit(weekly, 'gpt-6.1-sol', { mode: 'smart', current: true }).fits, true);
});

test('before a standard or deep task starts, usual run spend is compared with the binding window', () => {
  const now = Date.parse('2026-11-08T12:00:00Z');
  const text = 'Refactor the payment module';
  // Codex has 12% left (with 4h to reset) and usually spends 20% on a deep run -> selects Claude instead.
  const switched = route({
    text,
    mode: 'smart',
    now,
    current: 'codex',
    candidates: agents({
      codex: { usualSpend: { short: 20 }, usage: { available: true, checkedAt: new Date(now).toISOString(), windows: [{ label: '5-hour', usedPercent: 88, resetsAt: new Date(now + 4 * 3600000).toISOString() }] } },
      claude: { usualSpend: { short: 15 }, usage: { available: true, checkedAt: new Date(now).toISOString(), windows: [{ label: '5-hour', usedPercent: 30, resetsAt: new Date(now + 4 * 3600000).toISOString() }] } },
    }),
  });
  assert.equal(switched.provider, 'claude');
  assert.match(switched.reason, /Codex has 12% left and usually spends ~20% on a deep run/);

  // When the current agent's window resets soon (within the hour), it can start with a handoff planned.
  const planned = route({
    text,
    mode: 'smart',
    now,
    current: 'codex',
    candidates: agents({
      codex: { usualSpend: { short: 20 }, usage: { available: true, checkedAt: new Date(now).toISOString(), windows: [{ label: '5-hour', usedPercent: 88, resetsAt: new Date(now + 1800000).toISOString() }] } },
      claude: { eligible: false },
    }),
  });
  assert.equal(planned.provider, 'codex');
  assert.equal(planned.plannedHandoff, true);
  assert.match(planned.reason, /handoff is planned/);
});

test('a retry after failed tests goes one step up with the same agent: a stronger model, or more effort on the strongest', () => {
  const step = (provider, model, effort) => { const next = escalate(provider, models[provider], { model, effort }); return next && [next.provider, next.model, next.effort, next.tier]; };
  assert.deepEqual(step('claude', 'sonnet', 'medium'), ['claude', 'opus', 'high', 'deep']);
  assert.deepEqual(step('claude', 'haiku', null), ['claude', 'sonnet', 'medium', 'standard'], 'A light model steps up to the standard one.');
  assert.deepEqual(step('claude', 'opus', 'high'), ['claude', 'opus', 'max', 'deep'], 'The strongest model gets more effort.');
  assert.equal(step('claude', 'opus', 'max'), null, 'Nothing is stronger than the strongest model at its highest effort.');
  assert.deepEqual(step('codex', 'gpt-6-luna', 'low'), ['codex', 'gpt-6.1-sol', 'medium', 'standard']);
  assert.deepEqual(step('codex', 'gpt-6.1-sol', 'high'), ['codex', 'gpt-6.1-sol', 'xhigh', 'standard'], 'Without a deeper Codex model, more effort.');
  assert.equal(escalate('claude', [], { model: null, effort: null }), null, 'Without a model list there is nothing to step up to.');
  assert.deepEqual(route({ text: 'Add a loading spinner to the checkout button', mode: 'smart', candidates: agents(), current: 'claude' }).escalation, { provider: 'claude', model: 'opus', modelName: 'Opus', effort: 'high', tier: 'deep' }, 'Each choice carries its step up.');
});

test('weekly and model-specific windows count separately: an exhausted Opus window steps down to Sonnet when needed, never Haiku for deep work', () => {
  const usage = windows => ({ available: true, checkedAt: new Date().toISOString(), windows });
  const candidates = agents({ claude: { usage: usage([{ label: '5-hour', usedPercent: 5 }, { label: 'Opus weekly', scopes: ['opus'], usedPercent: 100 }]) } });
  const deep = route({ text: 'Refactor the payment module', current: 'claude', candidates });
  assert.deepEqual([deep.provider, deep.model], ['claude', 'sonnet'], 'Sol is no deeper than Sonnet, so allowance decides between them.');
  const argon = route({ text: 'Refactor the payment module', current: 'claude', candidates: [...candidates, one('gemini')] });
  assert.deepEqual([argon.provider, argon.model], ['gemini', 'gemini-4-argon'], 'When another agent has deep-tier room, it is chosen over stepping down.');
  const light = route({ text: 'Fix the typo', current: 'claude', candidates });
  assert.equal(light.model, 'haiku', 'Opus exhaustion does not block Haiku.');
  const onlyClaude = route({ text: 'Refactor the payment module', mode: 'ultra', current: 'claude', candidates: candidates.filter(row => row.provider === 'claude') });
  assert.equal(onlyClaude.model, 'sonnet', 'An exhausted Opus weekly window leaves Claude usable at the next tier down.');
  assert.equal(onlyClaude.steppedDown, true);
  assert.match(onlyClaude.reason, /Opus has no usable allowance.*stepping down one tier to Sonnet/);
  const haikuOnlyClaude = route({ text: 'Refactor the payment module', current: 'claude', candidates: [{ ...candidates[1], models: models.claude.filter(row => row.id !== 'sonnet') }] });
  assert(haikuOnlyClaude.error, 'Do not pick Haiku for deep work merely to escape Opus’s limit.');
  const allowed = route({ text: 'Fix the typo', current: 'claude', candidates: agents({ claude: { allowedModels: ['sonnet'] } }) });
  assert.equal(allowed.model, 'sonnet', 'Model restrictions are applied before selection, not only when starting.');
});

test('allowance about to expire is spent, while mid-week the safety margin still holds (#153)', () => {
  const now = Date.parse('2026-11-09T12:00:00Z'), checkedAt = new Date(now).toISOString(), at = hours => new Date(now + hours * 3600000).toISOString();
  const usage = (weekly, resetsIn, short = 13) => ({ available: true, checkedAt, windows: [{ label: '5-hour', usedPercent: short }, { label: 'Weekly', usedPercent: weekly, resetsAt: at(resetsIn) }] });
  // The reported case: both weekly windows at 97%, Claude's resetting in 4 hours with its 5-hour window nearly unused.
  const options = { text: 'Refactor the payment module', mode: 'ultra', current: 'codex', now };
  const reported = route({ ...options, candidates: agents({ codex: { usage: usage(97, 72, 0) }, claude: { usage: usage(97, 4) } }) });
  assert.equal(reported.provider, 'claude', 'Claude spends what would expire in 4 hours instead of the queue pausing.');
  assert.equal(reported.quota.state, 'near');
  assert.equal(reported.remainder, 'expiring');
  assert.equal(reported.model, 'opus', 'Ultra keeps the strongest model.');
  assert.equal(reported.effort, 'high', 'The top effort level is not used on the last of an allowance.');
  assert.match(reported.reason, /Spending Claude's remaining Weekly allowance \(3% left\) before it resets in 4h/);
  assert.equal(globalThis.relayRouting.assessQuota(usage(97, 4), 'opus', { threshold: 95, now, tier: 'deep' }).burndown.label, 'Weekly');

  // Mid-week, 97% still pauses to protect the days to come; past 6 hours to the reset is mid-week.
  const midWeek = agents({ codex: { usage: usage(98.5, 72, 0) }, claude: { usage: usage(97, 7) } });
  assert.match(route({ ...options, candidates: midWeek }).error, /found no connected agent/);
  // Proceed with remaining allowance overrides that, spending the agent with the most left first.
  const asked = route({ ...options, candidates: midWeek, allowNear: true });
  assert.equal(asked.provider, 'claude', 'Among agents near their limit, the one with the most allowance left goes first, whoever ran last.');
  assert.equal(asked.remainder, 'asked');
  assert.match(asked.reason, /Spending Claude's remaining allowance as you asked \(Weekly: 3% left, resets Monday\)/);

  // An expiring window doesn't override a tight window elsewhere on the same agent.
  assert.equal(globalThis.relayRouting.assessQuota(usage(97, 4, 96), 'opus', { threshold: 95, now, tier: 'deep' }).burndown, undefined);
  assert(route({ ...options, candidates: agents({ codex: { usage: usage(97, 72) }, claude: { usage: usage(97, 4, 96) } }) }).error);
  // Ordinary headroom still comes first, and nothing at its limit is ever chosen.
  assert.equal(route({ ...options, candidates: agents({ codex: { usage: usage(40, 72) }, claude: { usage: usage(97, 4) } }) }).provider, 'codex');
  assert(route({ ...options, allowNear: true, candidates: agents({ codex: { usage: usage(100, 2) }, claude: { usage: usage(100, 2) } }) }).error);
});

test('a model-specific window that is near and not expiring steps down a tier before the queue pauses (#153)', () => {
  const now = Date.parse('2026-11-09T12:00:00Z'), checkedAt = new Date(now).toISOString(), at = hours => new Date(now + hours * 3600000).toISOString();
  // Opus's own weekly window is near mid-week; the account-wide weekly window is near too but resets in 3 hours.
  const usage = { available: true, checkedAt, windows: [{ label: '5-hour', usedPercent: 10 }, { label: 'Weekly', usedPercent: 97, resetsAt: at(3) }, { label: 'Opus weekly', scopes: ['opus'], usedPercent: 97, resetsAt: at(80) }] };
  const choice = route({ text: 'Refactor the payment module', mode: 'ultra', current: 'claude', now, candidates: agents({ claude: { usage } }).filter(row => row.provider === 'claude') });
  assert.equal(choice.model, 'sonnet', 'Opus is kept for the rest of its week; Sonnet spends the expiring account allowance.');
  assert.equal(choice.steppedDown, true);
  assert.equal(choice.remainder, 'expiring');
});

test('replay compares Smart, Saver and Ultra across a prompt sequence with recorded usage readings', () => {
  const now = Date.parse('2026-11-08T12:00:00Z');
  const candidates = agents({
    codex: { usage: { available: true, checkedAt: new Date(now).toISOString(), windows: [{ label: '5-hour', usedPercent: 20, resetsAt: new Date(now + 2 * 3600000).toISOString() }, { label: 'Weekly', usedPercent: 40, resetsAt: new Date(now + 96 * 3600000).toISOString() }] } },
    claude: { usage: { available: true, checkedAt: new Date(now).toISOString(), windows: [{ label: '5-hour', usedPercent: 15, resetsAt: new Date(now + 4 * 3600000).toISOString() }, { label: 'Weekly', usedPercent: 25, resetsAt: new Date(now + 24 * 3600000).toISOString() }] } },
  });
  const prompts = [
    'Fix the typo in the README',
    'Add a loading spinner to the checkout button',
    'Yes, do it',
    'Refactor the payment module into separate services',
  ];
  const compared = replay(prompts, { candidates, current: 'claude', now });
  assert.equal(compared.saver.assessmentCalls, 0, 'Saver makes no agent assessment calls on Send.');
  assert.equal(compared.smart.assessmentCalls, 3, 'Bare go-ahead after standard work is settled locally.');
  assert.equal(compared.ultra.assessmentCalls, 3);
  assert.equal(compared.saver.choices[0].model, 'haiku');
  assert.equal(compared.ultra.choices[0].model, 'opus');
  assert(compared.saver.remaining.claude['Weekly'] > compared.ultra.remaining.claude['Weekly'], 'Saver leaves more weekly allowance at the end of the sequence.');
});

test('unknown and stale readings are not capacity, and matching model groups and observation times are preserved', () => {
  const now = Date.now(), fresh = { available: true, checkedAt: new Date(now).toISOString(), windows: [{ id: 'week', label: 'Weekly', scopes: ['opus', 'sonnet'], usedPercent: 100 }, { label: '5-hour', usedPercent: 5 }] };
  const assess = globalThis.relayRouting.assessQuota;
  assert.equal(assess(fresh, 'opus', { now }).state, 'exhausted');
  assert.equal(assess(fresh, 'haiku', { now }).state, 'ok');
  assert.deepEqual(assess(fresh, 'opus', { now }).windows[0].scopes, ['opus', 'sonnet']);
  assert.equal(assess({ ...fresh, windows: [{ usedPercent: 0 }] }, 'opus', { now: now + 3600000 }).state, 'stale');
  assert.equal(assess({ ...fresh, checkedAt: new Date(now - 3600000).toISOString(), fetchedAt: now, windows: [{ usedPercent: 0 }] }, 'opus', { now }).state, 'stale', 'Loading an old server result into the UI cache does not make its observation fresh.');
  assert.equal(assess({ available: true, windows: [{ usedPercent: 0 }] }, 'opus', { now }).state, 'unknown');
  assert.equal(assess({ ...fresh, windows: [{ usedPercent: 100, disabled: true }, { usedPercent: 10 }] }, 'opus', { now }).state, 'ok');
  assert.equal(assess(fresh, null, { now }).state, 'unknown', 'An unresolved default cannot claim a model-scoped allowance.');
  const choice = route({ text: 'Add a test', current: 'codex', candidates: agents({ codex: { usage: { available: false } } }) });
  assert.equal(choice.provider, 'claude', 'Known allowance is preferred to an unknown current account.');
  const unknown = route({ text: 'Add a test', current: 'codex', candidates: agents({ codex: { usage: { available: false } }, claude: { usage: { available: false } } }) });
  assert.equal(unknown.provider, 'codex');
  assert.match(globalThis.relayRouting.quotaText(unknown.quota), /Plan usage unknown/);
  assert.equal(unknown.quota.usedPercent, null);
});

test('a fresh backend reading can stop a routed dispatch before any agent starts, and its evidence survives replay', { skip: scriptCLIs }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codeshi-routing-quota-')), workspace = path.join(root, 'workspace'), dataDir = path.join(root, 'data');
  fs.mkdirSync(workspace); fs.writeFileSync(path.join(workspace, '.mock-scenarios.json'), '{}');
  const bin = path.join(root, 'codex.mjs'); fs.writeFileSync(bin, `#!${process.execPath}\nimport ${JSON.stringify(new URL('./mock-cli.mjs', import.meta.url).href)};\n`, { mode: 0o700 });
  const broker = new Broker({ workspace, dataDir, bins: { codex: bin } });
  t.after(async () => { await broker.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const c = broker.get(broker.create().id); let reads = 0;
  broker.checks.usage = async (_provider, options) => { reads++; assert.equal(options.refresh, true); return { available: true, checkedAt: new Date().toISOString(), windows: [{ label: '5-hour', usedPercent: 5 }, { label: 'Weekly', scopes: ['gpt-6.1-sol'], usedPercent: 100 }] }; };
  broker.execution.setDefault(c, { mode: 'flow' });
  broker.start(c, { text: 'Add a test', provider: 'codex', model: 'gpt-6.1-sol', routing: { mode: 'smart', reason: 'A focused change' } });
  await broker.running.done;
  assert.equal(reads, 1);
  assert.equal(fs.existsSync(path.join(workspace, '.mock-captures.jsonl')), false);
  assert.equal(c.lastRun.routingQuota.state, 'exhausted');
  assert.equal(c.lastRun.routingQuota.windows[1].label, 'Weekly');
  assert.match(c.messages.at(-1).text, /Routing paused before starting/);
  const replayBroker = new Broker({ workspace, dataDir, bins: { codex: bin } });
  try { assert.deepEqual(replayBroker.get(c.id).lastRun.routingQuota, c.lastRun.routingQuota); }
  finally { await replayBroker.close(); }
});

test('quota observations keep model groups, real observation times and refreshes without assigning unknown times', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codeshi-routing-observation-')), workspace = path.join(root, 'workspace');
  fs.mkdirSync(workspace);
  const broker = new Broker({ workspace, dataDir: path.join(root, 'data'), bins: { codex: path.join(root, 'missing') } });
  t.after(async () => { await broker.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const c = broker.get(broker.create().id), began = Date.now() - 120000, windows = [{ label: 'Weekly models', scopes: ['opus', 'sonnet'], usedPercent: 20 }];
  const usage = { available: true, checkedAt: new Date(began).toISOString(), windows };
  broker.observeQuota(c, 'claude', usage);
  broker.observeQuota(c, 'claude', usage);
  assert.equal((await broker.ledger(c)).quotaObservations.length, 1);
  broker.observeQuota(c, 'claude', { ...usage, checkedAt: new Date(began + 61000).toISOString() });
  const saved = (await broker.ledger(c)).quotaObservations;
  assert.equal(saved.length, 2, 'A new observation updates freshness even when the percentage did not change.');
  assert.deepEqual(saved[1].windows[0].scopes, ['opus', 'sonnet']);
  assert.equal(saved[1].observedAt, new Date(began + 61000).toISOString());
  broker.observeQuota(c, 'codex', { available: true, windows: [{ label: '5-hour', usedPercent: 10 }] });
  assert.equal((await broker.ledger(c)).quotaObservations.at(-1).observedAt, null);
});

test('the broker saves the Auto mode with the workspace and records what Auto chose with the run and its prompt', { skip: scriptCLIs }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'throughline-routing-')), workspace = path.join(root, 'workspace');
  fs.mkdirSync(workspace);
  const bin = path.join(root, 'codex.mjs'); fs.writeFileSync(bin, `#!${process.execPath}\nimport ${JSON.stringify(new URL('./mock-cli.mjs', import.meta.url).href)};\n`, { mode: 0o700 });
  let broker = new Broker({ workspace, dataDir: path.join(root, 'data'), bins: { codex: bin } });
  broker.checks.usage = async () => ({ available: false });
  t.after(async () => { await broker.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const c = broker.get(broker.create().id);
  assert.throws(() => broker.setRouting(c, { mode: 'fastest' }), /Choose Smart, Saver or Ultra/);
  broker.setRouting(c, { mode: 'saving', allowApi: true });
  assert.equal(c.routing.mode, 'saver', 'Legacy mode IDs normalize to Saver, Smart and Ultra.');
  await assert.rejects(async () => broker.start(c, { text: 'Hello', provider: 'codex', routing: { mode: 'cheap' } }), /Invalid automatic agent choice/);
  broker.start(c, { text: 'Fix the typo in the README', provider: 'codex', model: 'gpt-6-luna', effort: 'low', routing: { mode: 'saver', reason: 'A small, well-defined change', tier: 'light', extra: 'ignored' } });
  await broker.running.done;
  const prompt = c.messages.find(message => message.role === 'user');
  assert.deepEqual(prompt.routing, { mode: 'saver', reason: 'A small, well-defined change', policy: globalThis.relayRouting.POLICY_VERSION, tier: 'light', model: 'gpt-6-luna', effort: 'low' });
  assert.deepEqual(c.lastRun.routing, { mode: 'saver', reason: 'A small, well-defined change', tier: 'light' });
  broker.queueAction(c, { action: 'pause' });
  broker.queueAction(c, { action: 'add', text: 'Then update the changelog', provider: 'codex', mode: 'edit', approvalPolicy: 'ask', routing: { mode: 'saver', reason: 'A small, well-defined change', tier: 'light' } });
  assert.equal(c.queue[0].routing.mode, 'saver', 'A queued prompt keeps the choice shown when it was queued.');
  await broker.close();
  broker = new Broker({ workspace, dataDir: path.join(root, 'data'), bins: { codex: bin } });
  broker.checks.usage = async () => ({ available: false });
  assert.deepEqual(broker.get(c.id).routing, { mode: 'saver', allowApi: true, check: false }, 'The mode survives a restart.');
  broker.setRouting(broker.get(c.id), { mode: null });
  assert.equal(broker.get(c.id).routing, null);
});

test('adaptive quota thresholds: weekly windows expand headroom up to 97-98% based on remaining allowance and reset cadence (#135)', () => {
  const { adaptiveThreshold, assessQuota } = globalThis.relayRouting;
  const now = Date.parse('2026-11-08T12:00:00Z');
  // 5-hour window with 4 hours left: does not arbitrarily bump above baseThreshold (90%)
  const fiveHourRow = { label: '5-hour', period: '5-hour', usedPercent: 92, resetsAt: new Date(now + 4 * 3600000).toISOString() };
  assert.equal(adaptiveThreshold(fiveHourRow, 90, { now, tier: 'standard' }), 90);

  // 5-hour window with imminent reset (< 30 min): expands threshold to allow finishing
  const imminentFiveHour = { label: '5-hour', period: '5-hour', usedPercent: 92, resetsAt: new Date(now + 15 * 60000).toISOString() };
  assert(adaptiveThreshold(imminentFiveHour, 90, { now, tier: 'standard' }) > 90);

  // Weekly window (periodHours >= 168) with 91% used (9% left) and 18h left out of 168h:
  // Favorable reset cadence expands effective threshold to >= 95%
  const weeklyRow = { label: 'Weekly', period: 'Weekly', usedPercent: 91, resetsAt: new Date(now + 18 * 3600000).toISOString() };
  const adapted = adaptiveThreshold(weeklyRow, 90, { now, tier: 'standard' });
  assert(adapted >= 95, `Expected adapted threshold >= 95, got ${adapted}`);

  // assessQuota uses adaptive threshold for weekly window: 91% used is ok when threshold adapted to >= 95%
  const quota = assessQuota({ available: true, checkedAt: new Date(now).toISOString(), windows: [weeklyRow] }, null, { threshold: 90, now, tier: 'standard' });
  assert.equal(quota.state, 'ok', 'Weekly capacity remains spendable rather than hard-failing at static 90%');
});
test("pre-flight quota check falls back to alternative provider when selected provider is near limit (#144)", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "throughline-fallback-"));
  const workspace = path.join(root, "workspace");
  fs.mkdirSync(workspace);
  const bins = {
    codex: path.join(root, "codex.mjs"),
    claude: path.join(root, "claude.mjs"),
  };
  fs.writeFileSync(bins.codex, `#!${process.execPath}\nimport ${JSON.stringify(new URL("./mock-cli.mjs", import.meta.url).href)};\n`, { mode: 0o700 });
  fs.writeFileSync(bins.claude, `#!${process.execPath}\nimport ${JSON.stringify(new URL("./mock-cli.mjs", import.meta.url).href)};\n`, { mode: 0o700 });
  const broker = new Broker({ workspace, dataDir: path.join(root, "data"), bins });
  t.after(async () => { await broker.close(); fs.rmSync(root, { recursive: true, force: true }); });

  const codexUsage = { available: true, checkedAt: new Date().toISOString(), windows: [{ id: "primary", label: "5-hour", usedPercent: 62 }, { id: "secondary", label: "Weekly", usedPercent: 97 }] };
  const claudeUsage = { available: true, checkedAt: new Date().toISOString(), windows: [{ id: "five_hour", label: "5-hour", usedPercent: 10 }, { id: "seven_day", label: "Weekly", usedPercent: 20 }] };

  broker.checks.usage = async provider => provider === "codex" ? codexUsage : claudeUsage;
  broker.handoff.account = async () => ({ installed: true, authenticated: true, billingSource: "subscription" });
  broker.handoff.modelRows = async provider => provider === "codex" ? [{ id: "gpt-6-luna", displayName: "gpt-6-luna" }] : [{ id: "sonnet", displayName: "Sonnet" }];

  const c = broker.get(broker.create().id);
  const run = { id: "test-run", taskId: "test-task", routing: { mode: "smart", reason: "A focused change", tier: "standard" }, message: { text: "Fix a bug" }, billingConfirmed: false };

  const fallback = await broker.findRoutingFallback(c, run, { failedProvider: "codex", failedModel: "gpt-6-luna", failedQuota: { state: "near" }, usage: codexUsage });
  assert(fallback, "Fallback candidate was found");
  assert.equal(fallback.provider, "claude");
  assert.equal(fallback.model, "sonnet");
  assert.equal(fallback.quota.state, "ok");
});

// Task needs (#12): a message with images goes only to a model and a connection known to take them.
test('a message with images goes only to a model and connection known to take images, and says why', () => {
  const { taskNeeds, takesImages } = globalThis.relayRouting;
  assert.deepEqual(taskNeeds([{ kind: 'image' }, { kind: 'text' }, { kind: 'image' }]), { images: 2 });
  assert.deepEqual(taskNeeds([{ kind: 'text' }]), {});
  assert.deepEqual(taskNeeds(3), {}, 'A bare count says nothing about images.');
  // Codex's catalog reports input types; Claude's models take images by the rated list; an unrated name proves nothing.
  assert.equal(takesImages({ id: 'gpt-6-luna', inputModalities: ['text'] }), false);
  assert.equal(takesImages({ id: 'gpt-6-luna', inputModalities: ['text', 'image'] }), true);
  assert.equal(takesImages({ id: 'sonnet' }), true);
  assert.equal(takesImages({ id: 'gpt-6-luna' }), null);
  assert.equal(takesImages({ id: 'claude-sonnet-9' }), null);

  const codexRows = [
    { id: 'gpt-6.1-sol', displayName: 'GPT Sol', isDefault: true, inputModalities: ['text', 'image'], supportedReasoningEfforts: levels('low', 'medium', 'high') },
    { id: 'gpt-6-luna', displayName: 'GPT Luna', inputModalities: ['text'], supportedReasoningEfforts: levels('low', 'medium') },
  ];
  const light = { tier: 'light', reason: 'a quick question' };
  const both = agents({ codex: { models: codexRows, images: true, usedPercent: 5 }, claude: { images: true, usedPercent: 60 } });
  // Without images, light work takes Codex's light model as before.
  assert.equal(route({ text: 'What does this do?', assessment: light, mode: 'smart', candidates: both }).model, 'gpt-6-luna');
  // With an image, Luna can't take it, so Codex's lightest model that can comes instead.
  const pictured = route({ text: 'What does this do?', assessment: light, mode: 'smart', candidates: both, needs: { images: 1 } });
  assert.equal(pictured.provider, 'codex');
  assert.equal(pictured.model, 'gpt-6.1-sol');
  assert.deepEqual(pictured.needs, { images: 1 });

  // A connection that can't send images, or isn't known to, leaves its agent out, and the reason names it.
  const cli = route({ text: 'What does this do?', assessment: light, mode: 'smart', candidates: agents({ codex: { models: codexRows, images: false, usedPercent: 5 }, claude: { images: true, usedPercent: 60 } }), needs: { images: 1 } });
  assert.equal(cli.provider, 'claude');
  assert.match(cli.reason, /The message has images, which Codex can’t take here/);
  const unknown = route({ text: 'What does this do?', assessment: light, mode: 'smart', candidates: agents({ codex: { models: codexRows, usedPercent: 5 }, claude: { images: true, usedPercent: 60 } }), needs: { images: 1 } });
  assert.equal(unknown.provider, 'claude', 'A connection not known to take images is not chosen for them.');

  // Every model unable to take images: the agent is left out rather than run on one that can't.
  const textOnly = codexRows.map(row => ({ ...row, inputModalities: ['text'] }));
  const none = route({ text: 'What does this do?', assessment: light, mode: 'smart', candidates: agents({ codex: { models: textOnly, images: true }, claude: { images: false } }), needs: { images: 1 } });
  assert.match(none.error, /Codex has no rated model known to take images/);
  assert.match(none.error, /Claude’s connection can’t send images/);
  // An agent whose model list couldn't be read runs its default, which nobody knows takes images.
  const unread = route({ text: 'What does this do?', assessment: light, mode: 'smart', candidates: agents({ codex: { models: [], images: true }, claude: { images: false } }), needs: { images: 1 } });
  assert.match(unread.error, /Codex’s models couldn’t be read, so none is known to take images/);
});

test('a retry after failed tests steps up only to a model that takes the images the request carries', () => {
  const rows = [
    { id: 'gpt-6-luna', displayName: 'GPT Luna', isDefault: true, inputModalities: ['text', 'image'], supportedReasoningEfforts: levels('low', 'medium') },
    { id: 'gpt-6.1-sol', displayName: 'GPT Sol', inputModalities: ['text'], supportedReasoningEfforts: levels('low', 'medium', 'high') },
  ];
  const choice = { provider: 'codex', model: 'gpt-6-luna', effort: 'low' };
  assert.equal(escalate('codex', rows, choice).model, 'gpt-6.1-sol', 'Without images, the stronger model comes next.');
  const step = escalate('codex', rows, choice, { images: 1 });
  assert.deepEqual([step.model, step.effort], ['gpt-6-luna', 'medium'], 'With an image, only more effort on a model that takes it.');
});

test('the broker knows which connections send images: never the CLI, and Gemini only when it says so', () => {
  const broker = Object.create(Broker.prototype);
  broker.configuredBins = {};
  const c = { provider: 'codex', transport: 'auto', transports: { claude: 'cli' } };
  assert.equal(broker.imageConnection(c, 'codex', {}), true);
  assert.equal(broker.imageConnection(c, 'claude', {}), false, 'The CLI transport sends no images.');
  assert.equal(broker.imageConnection(c, 'gemini', { capabilities: { images: true } }), true);
  assert.equal(broker.imageConnection(c, 'gemini', { capabilities: { images: false } }), false);
  assert.equal(broker.imageConnection(c, 'gemini', { capabilities: {} }), null, 'Not reported is not known.');
});

test("routing checks context window size, skill/tool capability, active tasks, measured outcomes, alternatives and reset-resume effort (#12)", () => {
  const { taskNeeds, contextWindowOf, measuredOutcomes, handoffFit } = globalThis.relayRouting;
  assert.deepEqual(taskNeeds([], { contextTokens: 120000, skills: ["native-only"], tools: ["web_search"] }), {
    contextTokens: 120000,
    skills: ["native-only"],
    tools: ["web_search"],
  });
  assert.equal(contextWindowOf({ id: "gpt-6-luna", contextWindow: 64000 }), 64000);
  assert.equal(contextWindowOf({ id: "sonnet", maxInputTokens: 200000 }), 200000);

  // Context window filtering picks a model whose reported context window fits the task, and explains when an agent is skipped.
  const codexSmallCtx = [
    { id: "gpt-6-luna", displayName: "GPT Luna", contextWindow: 32000, supportedReasoningEfforts: levels("low", "medium") },
    { id: "gpt-6.1-sol", displayName: "GPT Sol", isDefault: true, contextWindow: 64000, supportedReasoningEfforts: levels("low", "medium", "high") },
  ];
  const claudeLargeCtx = [
    { id: "sonnet", displayName: "Sonnet", isDefault: true, contextWindow: 200000, supportedEffortLevels: ["low", "medium", "high"] },
  ];
  const ctxChoice = route({
    text: "Refactor the module",
    assessment: { tier: "standard", reason: "a large-context change" },
    mode: "smart",
    candidates: agents({ codex: { models: codexSmallCtx, usedPercent: 10 }, claude: { models: claudeLargeCtx, usedPercent: 30 } }),
    needs: { contextTokens: 120000 },
  });
  assert.equal(ctxChoice.provider, "claude");
  assert.equal(ctxChoice.model, "sonnet");
  assert.match(ctxChoice.reason, /needs ~120K context tokens, which Codex can’t fit/);

  // Skill/tool capability filtering skips candidates that cannot run a required skill or tool.
  const skillChoice = route({
    text: "Run /native-only",
    assessment: { tier: "standard", reason: "uses a native skill" },
    mode: "smart",
    candidates: agents({ codex: { usedPercent: 10, unsupportedSkills: ["native-only"] }, claude: { usedPercent: 30 } }),
    needs: { skills: ["native-only"] },
  });
  assert.equal(skillChoice.provider, "claude");
  assert.match(skillChoice.reason, /uses skills or tools that Codex can’t run here/);

  // Active parallel tasks discount remaining headroom under the handoff line and rank alternatives.
  const usageAt80 = { available: true, checkedAt: new Date().toISOString(), windows: [{ id: "five_hour", label: "5h limit", usedPercent: 80, resetsAt: new Date(Date.now() + 3 * 3600000).toISOString() }] };
  assert.equal(handoffFit(usageAt80, "sonnet", { mode: "smart", current: true, tier: "standard", usual: 6, activeTasks: 0 }).fits, true);
  assert.equal(handoffFit(usageAt80, "sonnet", { mode: "smart", current: true, tier: "standard", usual: 6, activeTasks: 1 }).fits, false);

  const crowded = route({
    text: "Implement feature",
    assessment: { tier: "standard", reason: "a focused change" },
    mode: "smart",
    current: "claude",
    candidates: agents({
      claude: { usedPercent: 80, usualSpend: 6, activeTasks: 1 },
      codex: { usedPercent: 25, usualSpend: 6, activeTasks: 0 },
    }),
  });
  assert.equal(crowded.provider, "codex");
  assert.match(crowded.reason, /Claude is already running another task/);
  assert(Array.isArray(crowded.alternatives) && crowded.alternatives.length === 1);
  assert.equal(crowded.alternatives[0].provider, "claude");
  assert.equal(crowded.alternatives[0].activeTasks, 1);

  // Measured completed-task outcomes inform choice within the same tier once at least 3 checked runs exist.
  const outcomes = measuredOutcomes([
    { status: "complete", model: "gpt-6.1-sol", check: { status: "failed" } },
    { status: "complete", model: "gpt-6.1-sol", check: { status: "failed" } },
    { status: "complete", model: "gpt-6.1-sol", check: { status: "failed" } },
    { status: "complete", model: "gpt-6.1-terra", check: { status: "passed" } },
    { status: "complete", model: "gpt-6.1-terra", check: { status: "passed" } },
    { status: "complete", model: "gpt-6.1-terra", check: { status: "passed" } },
  ]);
  assert.equal(outcomes["gpt-6.1-sol"].passRate, 0);
  assert.equal(outcomes["gpt-6.1-terra"].passRate, 1);
  const codexOutcomeRows = [
    { id: "gpt-6.1-sol", displayName: "GPT Sol", isDefault: true, supportedReasoningEfforts: levels("low", "medium", "high") },
    { id: "gpt-6.1-terra", displayName: "GPT Terra", supportedReasoningEfforts: levels("low", "medium", "high") },
  ];
  const withOutcomes = route({
    text: "Build endpoint",
    assessment: { tier: "standard", reason: "a focused change" },
    mode: "smart",
    candidates: agents({ codex: { models: codexOutcomeRows, usedPercent: 10, outcomes } }),
  });
  assert.equal(withOutcomes.model, "gpt-6.1-terra");

  // Reset resumption on another agent routes the destination model and effort for the task's mode and tier.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codeshi-resume-sel-"));
  const broker = new Broker({ workspace: dir, dataDir: path.join(dir, "data") });
  try {
    const c = broker.get(broker.create().id);
    c.models = { codex: "gpt-6-luna", claude: "haiku" };
    c.efforts = { codex: { "gpt-6-luna": "low" }, claude: { haiku: "low" } };
    const resume = {
      selection: { provider: "codex", model: "gpt-6.1-sol", effort: "high" },
      routing: { mode: "smart", tier: "deep", reason: "a complex task (refactoring)", assessment: { id: "a1", tier: "deep", effort: "high", source: "agent", reason: "a complex task (refactoring)" } },
    };
    const otherSel = broker.resume.selectionFor(c, resume, "claude", models.claude);
    assert.equal(otherSel.model, "opus");
    assert.equal(otherSel.effort, "high");
    assert.equal(otherSel.routing.tier, "deep");
    assert.equal(otherSel.routing.mode, "smart");
  } finally {
    broker.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a message rejecting the last result is never light or low effort', () => {
  const { dissatisfiedFloor, dissatisfied } = globalThis.relayRouting;
  const light = { tier: 'light', effort: 'low', reason: 'a quick question', source: 'agent' };
  for (const text of ['So the screenshot it shows is product facing? Are you dumb?', "that's wrong, still broken", 'This is not what I asked', 'try again']) {
    assert.ok(dissatisfied(text), text);
    assert.deepEqual([dissatisfiedFloor(light, text).tier, dissatisfiedFloor(light, text).effort], ['standard', 'high']);
  }
  assert.equal(dissatisfiedFloor({ tier: 'deep', effort: 'medium', reason: 'x' }, 'this is wrong').tier, 'deep');
  for (const text of ['rename the helper to loadFiles', 'what does this function do?', 'Add a stupid-simple retry']) assert.equal(dissatisfiedFloor(light, text), light, text);
});

test('Smart weekly pacing pools all connected subscriptions and accounts, adapts to usage habits, protects short windows, and promotes Ultra models only when abundant and scoped-healthy (#214)', () => {
  const { weeklyPacing, dissatisfiedFloor } = globalThis.relayRouting;
  const now = Date.parse('2026-12-03T12:00:00Z');
  const inHours = h => new Date(now + h * 3600000).toISOString();
  const makeUsage = ({ weekly, weeklyHours, short = 15, shortHours = 3, extra = [] }) => ({
    available: true,
    checkedAt: new Date(now).toISOString(),
    windows: [
      { id: 'five_hour', label: '5-hour', usedPercent: short, resetsAt: inHours(shortHours) },
      { id: 'weekly', label: 'Weekly', usedPercent: weekly, resetsAt: inHours(weeklyHours) },
      ...extra,
    ],
  });

  // 1. No weekly reset data stays neutral (balanced, pacing null).
  const noWeekly = route({
    text: 'Add a retry button',
    assessment: { tier: 'standard', effort: 'medium', reason: 'a focused feature' },
    mode: 'smart',
    candidates: agents({ codex: { usedPercent: 20 }, claude: { usedPercent: 20 } }),
  });
  assert.equal(noWeekly.pacing, undefined);
  assert.equal(noWeekly.effort, 'medium');

  // 2. Tight single subscription early in the week enters conserve posture and tapers effort.
  const tightSingle = [{
    provider: 'claude', eligible: true, billingSource: 'subscription', models: catalogs.claude,
    usage: makeUsage({ weekly: 75, weeklyHours: 120 }),
  }];
  const tightPace = weeklyPacing(tightSingle, { now });
  assert.equal(tightPace.posture, 'conserve');
  const conserveStd = route({
    text: 'Add a loading spinner',
    assessment: { tier: 'standard', effort: 'medium', reason: 'a focused UI change' },
    mode: 'smart', candidates: tightSingle, now,
  });
  assert.equal(conserveStd.pacing.posture, 'conserve');
  assert.equal(conserveStd.effort, 'low');
  assert.match(conserveStd.reason, /Pacing weekly allowance/);

  const conserveDeep = route({
    text: 'Refactor the worker queue',
    assessment: { tier: 'deep', effort: 'high', reason: 'a complex refactor' },
    mode: 'smart', candidates: tightSingle, now,
  });
  assert.equal(conserveDeep.model, 'opus');
  assert.equal(conserveDeep.effort, 'medium');

  // Dissatisfied follow-up floor is never tapered down by conserve.
  const rejected = dissatisfiedFloor({ tier: 'light', effort: 'low', reason: 'a quick reply', source: 'agent' }, 'That is wrong, still broken');
  const conserveFloor = route({ text: 'That is wrong, still broken', assessment: rejected, mode: 'smart', candidates: tightSingle, now });
  assert.equal(conserveFloor.effort, 'high');

  // 3. Multi-subscription pooling: adding a fresh second subscription lifts conserve into generous/balanced.
  const pooledTwo = [
    ...tightSingle,
    { provider: 'codex', eligible: true, billingSource: 'subscription', models: catalogs.codex, usage: makeUsage({ weekly: 5, weeklyHours: 120 }) },
  ];
  const pooledPace = weeklyPacing(pooledTwo, { now });
  assert.equal(pooledPace.accounts, 2);
  assert.notEqual(pooledPace.posture, 'conserve');

  // 4. Multi-account pooling on one provider via candidate.accounts.
  const multiAccount = [{
    provider: 'claude', eligible: true, billingSource: 'subscription', models: catalogs.claude,
    usage: makeUsage({ weekly: 75, weeklyHours: 120 }),
    accounts: [
      { accountId: 'acct-1', billingSource: 'subscription', usage: makeUsage({ weekly: 75, weeklyHours: 120 }), models: catalogs.claude },
      { accountId: 'acct-2', billingSource: 'subscription', usage: makeUsage({ weekly: 5, weeklyHours: 120 }), models: catalogs.claude },
    ],
  }];
  const multiPace = weeklyPacing(multiAccount, { now });
  assert.equal(multiPace.accounts, 2);
  assert(multiPace.ratio > tightPace.ratio);

  // 5. Generous posture raises effort on standard (high) and deep (highest).
  const generousPool = [{
    provider: 'claude', eligible: true, billingSource: 'subscription', models: catalogs.claude,
    usage: makeUsage({ weekly: 35, weeklyHours: 84 }),
  }];
  const genPace = weeklyPacing(generousPool, { now });
  assert.equal(genPace.posture, 'generous', String(genPace.ratio));
  const genStd = route({
    text: 'Add endpoint validation',
    assessment: { tier: 'standard', effort: 'medium', reason: 'a focused change' },
    mode: 'smart', candidates: generousPool, now,
  });
  assert.equal(genStd.model, 'sonnet');
  assert.equal(genStd.effort, 'high');
  assert.match(genStd.reason, /Weekly allowance has extra room/);

  const genDeep = route({
    text: 'Redesign the sync engine',
    assessment: { tier: 'deep', effort: 'high', reason: 'a complex redesign' },
    mode: 'smart', candidates: generousPool, now,
  });
  assert.equal(genDeep.model, 'opus', 'Generous does not yet unlock Ultra-only models.');
  assert.equal(genDeep.effort, 'max');

  // 6. Abundant posture steps up light -> medium, standard -> deep/medium (or standard/high on Codex), and deep -> Ultra models.
  const abundantPool = [
    { provider: 'claude', eligible: true, billingSource: 'subscription', models: catalogs.claude, usage: makeUsage({ weekly: 15, weeklyHours: 36 }) },
    { provider: 'codex', eligible: true, billingSource: 'subscription', models: catalogs.codex, usage: makeUsage({ weekly: 10, weeklyHours: 40 }) },
  ];
  assert.equal(weeklyPacing(abundantPool, { now }).posture, 'abundant');

  const abLight = route({
    text: 'Fix typo in README',
    assessment: { tier: 'light', effort: 'low', reason: 'a small edit' },
    mode: 'smart', candidates: abundantPool, now,
  });
  assert.equal(abLight.effort, 'medium');

  const abStdClaude = route({
    text: 'Add validation middleware',
    assessment: { tier: 'standard', effort: 'medium', reason: 'a focused change' },
    mode: 'smart', candidates: [abundantPool[0]], now,
  });
  assert.equal(abStdClaude.model, 'opus');
  assert.equal(abStdClaude.effort, 'medium');
  assert.match(abStdClaude.reason, /Plenty of weekly allowance left/);

  const abStdCodex = route({
    text: 'Add validation middleware',
    assessment: { tier: 'standard', effort: 'medium', reason: 'a focused change' },
    mode: 'smart', candidates: [abundantPool[1]], now,
  });
  assert.equal(abStdCodex.model, 'gpt-6.1-sol');
  assert.equal(abStdCodex.effort, 'high', 'Codex standard-tier workhorse gets high effort when abundant.');

  const abDeep = route({
    text: 'Redesign the distributed lock manager',
    assessment: { tier: 'deep', effort: 'high', reason: 'a complex redesign' },
    mode: 'smart', candidates: [abundantPool[0]], now,
  });
  assert.equal(abDeep.model, 'claude-fable-5-2');
  assert.equal(abDeep.effort, 'max');
  assert.match(abDeep.reason, /Plenty of weekly allowance left/);

  // Abundant refuses Ultra promotion when that model's own scoped weekly window is tight mid-week.
  const tightFablePool = [{
    provider: 'claude', eligible: true, billingSource: 'subscription', models: catalogs.claude,
    usage: makeUsage({
      weekly: 15, weeklyHours: 36,
      extra: [{ id: 'weekly_fable', label: 'Weekly · Fable', scope: 'fable', usedPercent: 70, resetsAt: inHours(96) }],
    }),
  }];
  const abDeepScopedTight = route({
    text: 'Redesign the distributed lock manager',
    assessment: { tier: 'deep', effort: 'high', reason: 'a complex redesign' },
    mode: 'smart', candidates: tightFablePool, now,
  });
  assert.equal(abDeepScopedTight.model, 'opus', 'Tight Fable weekly window keeps Smart on Opus.');

  // 7. Short-window burst guard caps upgrade postures back to balanced when every remaining account has >=70% 5-hour use.
  const shortBurstPool = [{
    provider: 'claude', eligible: true, billingSource: 'subscription', models: catalogs.claude,
    usage: makeUsage({ weekly: 15, weeklyHours: 36, short: 78, shortHours: 4 }),
  }];
  const burstPace = weeklyPacing(shortBurstPool, { now });
  assert.equal(burstPace.posture, 'balanced');
  assert.equal(burstPace.cappedByShortWindow, true);

  // 8. Usage habits shift posture for the exact same mid-week quota snapshot.
  const earlyWeek = [{
    provider: 'claude', eligible: true, billingSource: 'subscription', models: catalogs.claude,
    usage: makeUsage({ weekly: 20, weeklyHours: 134 }),
  }];
  const lightUserPace = weeklyPacing(earlyWeek, { now, habits: { observedDays: 21, demandMultiplier: 0.45 } });
  const heavyUserPace = weeklyPacing(earlyWeek, { now, habits: { observedDays: 21, demandMultiplier: 1.9 } });
  assert(lightUserPace.ratio > heavyUserPace.ratio);
  assert.equal(lightUserPace.posture, 'generous', String(lightUserPace.ratio));
  assert.equal(heavyUserPace.posture, 'conserve', String(heavyUserPace.ratio));

  // 8b. Cost-aware steps up (#214): weekly surplus steps an account up only while one run of the step-up costs at most a
  // tenth of its 5-hour limit (and a third of what's left), measured on the account or estimated from its plan, model
  // tier and effort level. Effort scales differ by agent, so Claude's max and Gemini's high are costed separately.
  const { planRoom, runCost } = globalThis.relayRouting;
  assert.equal(planRoom({ provider: 'claude', usage: { plan: 'Pro' } }).size, 'entry');
  assert.equal(planRoom({ provider: 'claude', usage: { plan: 'Max 5x' } }).size, 'large');
  assert.equal(planRoom({ provider: 'claude', usage: { plan: 'Max 20x' } }).size, 'xlarge');
  assert.equal(planRoom({ provider: 'codex', usage: { plan: 'plus' } }).size, 'entry');
  assert.equal(planRoom({ provider: 'codex', usage: { plan: 'pro' } }).size, 'large', 'ChatGPT Pro is the large plan.');
  assert.equal(planRoom({ provider: 'gemini', usage: { plan: 'Google AI Pro' } }).size, 'entry');
  assert.equal(planRoom({ provider: 'gemini', usage: { plan: 'Google AI Ultra' } }).size, 'large');
  assert.equal(runCost({ provider: 'claude' }, { id: 'opus', tier: 'deep' }, 'max'), null, 'Unknown plan with no measurements has no estimate.');
  const claudeMax = runCost({ provider: 'claude', usage: { plan: 'Pro' } }, { id: 'opus', tier: 'deep' }, 'max').points;
  const geminiHigh = runCost({ provider: 'gemini', usage: { plan: 'Google AI Pro' } }, { id: 'gemini-4-argon', tier: 'deep' }, 'high').points;
  assert(claudeMax > 3 * geminiHigh, 'Gemini on Google AI Pro burns far slower than Claude Pro at the top of its scale.');
  assert.deepEqual(runCost({ provider: 'claude', usage: { plan: 'Pro' }, usualSpend: { byModel: { 'opus|high': 6 } } }, { id: 'opus', tier: 'deep' }, 'high'), { points: 6, measured: true }, 'A measured cost replaces the estimate.');
  assert.equal(runCost({ provider: 'claude', usualSpend: { byModel: { 'opus|high': 6 } } }, { id: 'opus', tier: 'deep' }, 'max').points, 12, 'Another effort of a measured model is scaled.');

  const deepTask = { tier: 'deep', effort: 'high', reason: 'a complex redesign' };
  const standardTask = { tier: 'standard', effort: 'medium', reason: 'a focused change' };
  const withPlan = (pool, planName, extra = {}) => pool.map(row => ({ ...row, ...extra, usage: { ...row.usage, plan: planName } }));
  const proAbundant = route({ text: 'Redesign the lock manager', assessment: deepTask, mode: 'smart', candidates: withPlan([abundantPool[0]], 'Pro'), now });
  assert.equal(proAbundant.pacing.posture, 'abundant', 'Pooled weekly posture is unchanged.');
  assert.equal(proAbundant.model, 'opus', 'Fable costs too much of Claude Pro’s 5-hour limit.');
  assert.equal(proAbundant.effort, 'high', 'Max and xhigh on Claude Pro step back to high.');
  assert.match(proAbundant.reason, /Max effort on Opus 5\.5 would use about 36% of Claude’s 5-hour limit \(estimated for the Pro plan\), so high effort/);
  assert.equal(route({ text: 'Redesign the sync engine', assessment: deepTask, mode: 'smart', candidates: withPlan(generousPool, 'Pro'), now }).effort, 'high');
  const proStandard = route({ text: 'Add validation middleware', assessment: standardTask, mode: 'smart', candidates: withPlan([abundantPool[0]], 'Pro'), now });
  assert.equal(proStandard.model, 'sonnet', 'Opus for standard work costs too much on Claude Pro.');
  assert.equal(proStandard.effort, 'high', 'Sonnet at high is cheap enough to keep.');
  assert.match(proStandard.reason, /A deep model would use about 14% of Claude’s 5-hour limit/);
  const maxAbundant = route({ text: 'Redesign the lock manager', assessment: deepTask, mode: 'smart', candidates: withPlan([abundantPool[0]], 'Max 20x'), now });
  assert.equal(maxAbundant.model, 'claude-fable-5-2');
  assert.equal(maxAbundant.effort, 'max');
  // Codex Plus: Astra is held back, but Sol may still go above high.
  const plusAbundant = route({ text: 'Redesign the lock manager', assessment: deepTask, mode: 'smart', candidates: withPlan([abundantPool[1]], 'plus'), now });
  assert.equal(plusAbundant.model, 'gpt-6.1-sol');
  assert.match(plusAbundant.reason, /GPT-6-Astra would use about 13% of Codex’s 5-hour limit/);
  // Gemini on Google AI Pro: its top level is high and cheap there, so nothing is held back.
  const geminiAbundant = route({ text: 'Redesign the lock manager', assessment: deepTask, mode: 'smart', candidates: [{ provider: 'gemini', eligible: true, billingSource: 'subscription', models: catalogs.gemini, usage: { ...makeUsage({ weekly: 10, weeklyHours: 36 }), plan: 'Google AI Pro' } }], now });
  assert.equal(geminiAbundant.model, 'gemini-4-argon');
  assert.equal(geminiAbundant.effort, 'high');
  assert.doesNotMatch(geminiAbundant.reason, /5-hour limit/);
  // Measured costs on this account decide, whatever the plan is called.
  const measured = route({ text: 'Redesign the lock manager', assessment: deepTask, mode: 'smart', candidates: [{ ...abundantPool[0], usualSpend: { byModel: { 'claude-fable-5-2|max': 30, 'fable|max': 30, 'opus|max': 22 } } }], now });
  assert.equal(measured.model, 'opus');
  assert.equal(measured.effort, 'high');
  assert.match(measured.reason, /measured on this account/);
  // Each account's own 5-hour window must hold about three runs before it is stepped up, even with weekly surplus.
  const hotShort = route({ text: 'Redesign the sync engine', assessment: deepTask, mode: 'smart', candidates: [{ ...generousPool[0], usualSpend: { short: 12 }, usage: makeUsage({ weekly: 35, weeklyHours: 84, short: 66 }) }], now });
  assert.equal(hotShort.effort, 'high');
  assert.match(hotShort.reason, /5-hour limit has 34% left, so not stepping up/);

  // 9. replay forwards habits and adapts Smart as weekly quota drains across steps.
  const report = replay([
    { text: 'Add validation middleware', assessment: { tier: 'standard', effort: 'medium', reason: 'a focused change' }, spend: { weekly: 72, short: 10 } },
    { text: 'Add another endpoint', assessment: { tier: 'standard', effort: 'medium', reason: 'another focused change' } },
  ], { candidates: [abundantPool[0]], now, habits: { observedDays: 21, demandMultiplier: 1.4 } });
  assert.equal(report.smart.choices[0].pacing.posture, 'abundant');
  assert.equal(report.smart.choices[0].model, 'opus');
  assert.equal(report.smart.choices[1].pacing.posture, 'conserve');
  assert.equal(report.smart.choices[1].effort, 'low');
});

test('Ultra runs each account at the strongest model and effort its plan can sustain', () => {
  const now = Date.parse('2026-12-12T12:00:00Z');
  const agent = (provider, plan, { used = 10, resetsIn = 4 * 3600000, ...extra } = {}) => ({ provider, eligible: true, billingSource: 'subscription', models: catalogs[provider], ...extra, usage: { available: true, ...(plan ? { plan } : {}), checkedAt: new Date(now).toISOString(), windows: [{ label: '5-hour', usedPercent: used, resetsAt: new Date(now + resetsIn).toISOString() }] } });
  const deep = { text: 'Redesign the lock manager', assessment: { tier: 'deep', effort: 'high', reason: 'a complex redesign' }, mode: 'ultra', now };
  const light = { text: 'Fix the typo', assessment: { tier: 'light', effort: 'low', reason: 'a small edit' }, mode: 'ultra', now };
  const pick = (options, candidates) => { const choice = route({ ...options, candidates }); return [choice.provider, choice.model, choice.effort]; };

  // Claude Pro: Fable at max would take most of a 5-hour limit in one run, so Opus at high, and the reason says so.
  const pro = route({ ...deep, candidates: [agent('claude', 'Pro')] });
  assert.deepEqual([pro.model, pro.effort], ['opus', 'high']);
  assert.match(pro.reason, /Fable 5\.2 would use about 29% of Claude’s 5-hour limit \(estimated for the Pro plan\), so Opus 5\.5/);
  assert.match(pro.reason, /Max effort on Opus 5\.5 would use about 36% of Claude’s 5-hour limit \(estimated for the Pro plan\), so high effort/);
  assert.match(pro.escalation.held, /^Max effort on Opus 5\.5 would use about 36% of Claude’s 5-hour limit$/, 'A retry past the ceiling is offered, not taken.');
  // Larger plans, and accounts with no estimate, keep full strength.
  assert.deepEqual(pick(deep, [agent('claude', 'Max 5x')]), ['claude', 'claude-fable-5-2', 'max']);
  assert.deepEqual(pick(deep, [agent('claude', 'Max 20x')]), ['claude', 'claude-fable-5-2', 'max']);
  assert.deepEqual(pick(deep, [agent('claude', null)]), ['claude', 'claude-fable-5-2', 'max'], 'Unknown plan with nothing measured keeps the full ladder.');
  assert.doesNotMatch(route({ ...deep, candidates: [agent('claude', 'Max 20x')] }).reason, /5-hour limit/);
  // Codex Plus keeps Astra but not its top level; ChatGPT Pro keeps both.
  assert.deepEqual(pick(deep, [agent('codex', 'plus')]), ['codex', 'gpt-6-astra', 'xhigh']);
  assert.deepEqual(pick(deep, [agent('codex', 'pro')]), ['codex', 'gpt-6-astra', 'ultra']);
  // Smaller work: Opus at high fits a fresh Pro window, medium once most of it is used, never below medium.
  assert.deepEqual(pick(light, [agent('claude', 'Pro')]), ['claude', 'opus', 'high']);
  assert.deepEqual(pick(light, [agent('claude', 'Pro', { used: 70 })]), ['claude', 'opus', 'medium']);
  // On the free plan even Opus at medium is too much for small work, so Sonnet; deep work keeps a deep model at high.
  const free = route({ ...light, candidates: [agent('claude', 'Free')] });
  assert.deepEqual([free.model, free.effort], ['sonnet', 'high']);
  assert.match(free.reason, /Opus 5\.5 at medium effort would use about 30% of Claude’s 5-hour limit \(estimated for the Free plan\), so Sonnet 5\.5/);
  assert.deepEqual(pick(deep, [agent('claude', 'Free')]), ['claude', 'opus', 'high'], 'Never below what Smart would use for deep work.');
  // Measured costs on this account decide, whatever the plan is called.
  assert.deepEqual(pick(deep, [agent('claude', 'Pro', { usualSpend: { byModel: { 'claude-fable-5-2|high': 6, 'opus|high': 4 } } })]), ['claude', 'claude-fable-5-2', 'max']);
  // When the 5-hour limit resets soon, what's left would expire unused, so nothing is held back.
  assert.deepEqual(pick(deep, [agent('claude', 'Pro', { used: 60, resetsIn: 20 * 60000 })]), ['claude', 'claude-fable-5-2', 'max']);
  // With room alike, the agent that can run at full strength is preferred; with far more room, the other still wins.
  assert.deepEqual(pick(deep, [agent('claude', 'Pro'), agent('codex', 'plus')]), ['codex', 'gpt-6-astra', 'xhigh']);
  assert.deepEqual(pick(deep, [agent('claude', 'Pro'), agent('codex', 'plus', { used: 70 })]), ['claude', 'opus', 'high']);
  // Smart is unchanged on the same account.
  assert.deepEqual(pick({ ...deep, mode: 'smart' }, [agent('claude', 'Pro')]), ['claude', 'opus', 'high']);
});
