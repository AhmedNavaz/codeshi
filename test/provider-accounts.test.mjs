import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { scriptCLIs } from './platform.mjs';
import { AccountRegistry, cleanLabel, identityOf } from '../src/account-registry.mjs';
import { accountEnvironment } from '../src/account-environment.mjs';
import { accountStatus, connectAccount, disconnectAccount, signingIn, cancelSignIn, closeAccountConnections } from '../src/providers.mjs';
import { accountRoutes } from '../src/account-routes.mjs';
import { Broker } from '../src/broker.mjs';
import { continuationRequest } from '../src/context.mjs';

// Several accounts for one agent (#186, docs/provider-accounts.md). Every agent here is a stand-in: no real model or saved
// sign-in is used, and every profile is a temporary folder.
const temp = (t, name) => { const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `codeshi-${name}-`))); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };
const wait = async (done, ms = 20000) => { const deadline = Date.now() + ms; while (!done() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25)); return done(); };
// Sets environment variables for one test and puts them back afterwards.
const withEnv = (t, values) => { const saved = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]])); for (const [key, value] of Object.entries(values)) if (value === undefined) delete process.env[key]; else process.env[key] = value; t.after(() => { for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value; }); };

test('each agent starts with only the account already signed in on this computer, and old data needs nothing (#186)', t => {
  const root = temp(t, 'accounts'), registry = new AccountRegistry({ dataRoot: root });
  for (const provider of ['codex', 'claude', 'gemini']) {
    assert.deepEqual(registry.view()[provider].accounts.map(entry => entry.id), ['existing']);
    assert.equal(registry.defaultId(provider), 'existing');
    assert.equal(registry.multiple(provider), false);
    const descriptor = registry.descriptor(provider);
    assert.equal(descriptor.managed, false); assert.equal(descriptor.home, undefined, 'The existing account keeps its sign-in where its agent keeps it.');
  }
  assert.equal(fs.existsSync(path.join(root, 'accounts.json')), false, 'Nothing is written until an account changes.');
  assert.equal(fs.existsSync(path.join(root, 'accounts')), false);
});

test('an added account gets an opaque ID, a name of at most 60 characters and a private folder inside the data folder (#186)', t => {
  const root = temp(t, 'accounts'), registry = new AccountRegistry({ dataRoot: root });
  const added = registry.add('claude', { label: '  Work\n account  ' });
  assert.match(added.id, /^a[0-9a-f]{16}$/);
  assert.equal(added.label, 'Work account', 'A name is one line of plain text.');
  assert.equal(added.managed, true);
  const descriptor = registry.descriptor('claude', added.id);
  assert.equal(descriptor.home, path.join(root, 'accounts', 'claude', added.id));
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(descriptor.home).mode & 0o777, 0o700);
    assert.equal(fs.statSync(path.join(root, 'accounts.json')).mode & 0o777, 0o600);
  }
  assert.throws(() => cleanLabel('x'.repeat(61)), /60 characters/);
  assert.throws(() => registry.add('claude', { label: 'y'.repeat(61) }), /60 characters/);
  assert.throws(() => registry.descriptor('claude', '../escape'), error => error.status === 404, 'An ID can never name a path.');
  assert.deepEqual(new AccountRegistry({ dataRoot: root }).view(), registry.view(), 'The accounts are read back as they were saved.');
  assert.equal(registry.displayName('claude', added.id), 'Claude · Work account');
  assert.equal(registry.displayName('claude', registry.add('claude').id), 'Claude account 3', 'An account without a name is numbered after the existing one.');
  assert.equal(registry.displayName('claude', 'existing'), 'Claude');
  assert.equal(JSON.stringify(registry.view()).includes(root), false, 'No folder path leaves the server.');
});

test('a link in place of an account folder is refused, and removing the account removes only the link (#186)', { skip: process.platform === 'win32' && 'Links need extra rights on Windows' }, t => {
  const root = temp(t, 'accounts'), outside = temp(t, 'outside'), registry = new AccountRegistry({ dataRoot: root });
  fs.writeFileSync(path.join(outside, 'keep.txt'), 'mine');
  const added = registry.add('codex'), folder = path.join(root, 'accounts', 'codex', added.id);
  fs.rmSync(folder, { recursive: true }); fs.symlinkSync(outside, folder);
  assert.throws(() => registry.descriptor('codex', added.id), /link/, 'An agent is never given a folder outside Codeshi’s.');
  registry.remove('codex', added.id);
  assert.equal(fs.existsSync(folder), false);
  assert.equal(fs.readFileSync(path.join(outside, 'keep.txt'), 'utf8'), 'mine', 'What the link pointed at is left alone.');
});

test('turning an account off, choosing it for new tasks, and removing it while it is in use (#186)', t => {
  const root = temp(t, 'accounts'), registry = new AccountRegistry({ dataRoot: root }), added = registry.add('codex', { label: 'Work' });
  registry.setDefault('codex', added.id);
  assert.equal(registry.defaultId('codex'), added.id);
  registry.update('codex', added.id, { enabled: false });
  assert.equal(registry.defaultId('codex'), 'existing', 'An account that is off is never used for new tasks.');
  assert.throws(() => registry.setDefault('codex', added.id), /Turn this account on/);
  assert.throws(() => registry.update('codex', 'existing', { enabled: false }), /stays on/);
  registry.update('codex', added.id, { enabled: true });
  const release = registry.hold('codex', added.id, 'a run');
  assert.equal(registry.summary('codex', added.id).inUse, 'a run');
  assert.throws(() => registry.remove('codex', added.id), error => error.status === 409 && /in use by a run/.test(error.message));
  release(); release();
  assert.equal(registry.inUse('codex', added.id), null, 'Each use releases itself once.');
  assert.throws(() => registry.remove('codex', 'existing'), /can’t be removed/);
  registry.remove('codex', added.id);
  assert.equal(registry.get('codex', added.id), null);
  assert.equal(registry.defaultId('codex'), 'existing');
  assert.equal(fs.existsSync(path.join(root, 'accounts', 'codex', added.id)), false, 'Its folder goes with it.');
});

test('a sign-in, a sign-out or someone else signed in makes what was read for an account before out of date (#186)', t => {
  const registry = new AccountRegistry({ dataRoot: temp(t, 'accounts') }), added = registry.add('gemini');
  const before = registry.descriptor('gemini', added.id);
  assert.equal(registry.current(before), true);
  registry.bump('gemini', added.id);
  assert.equal(registry.current(before), false);
  const signedIn = registry.descriptor('gemini', added.id);
  assert.equal(registry.noteIdentity('gemini', added.id, identityOf('gemini', 'a@example.com')), false, 'The first person seen is only noted.');
  assert.equal(registry.current(signedIn), true);
  assert.equal(registry.noteIdentity('gemini', added.id, identityOf('gemini', 'b@example.com')), true);
  assert.equal(registry.current(signedIn), false, 'Someone else signed in outside Codeshi.');
  registry.noteIdentity('gemini', 'existing', identityOf('gemini', ' B@Example.com'));
  assert.equal(registry.summary('gemini', added.id).duplicate, true, 'The same person signed in twice is shown as sharing one allowance.');
  registry.update('gemini', added.id, { enabled: false });
  assert.equal(registry.current(registry.descriptor('gemini', added.id)), false, 'An account that is off is never current for a run.');
  assert.equal(JSON.stringify(registry.view()).includes('example.com'), false, 'No email is kept or shown.');
});

test('an added account’s agent gets its own profile folder, without keys or overrides that could sign it in as someone else (#186)', () => {
  const env = { PATH: '/usr/bin', HOME: '/home/me', ANTHROPIC_API_KEY: 'sk-ant', ANTHROPIC_AUTH_TOKEN: 'token', CLAUDE_CODE_OAUTH_TOKEN: 'oauth', CLAUDE_CONFIG_DIR: '/home/me/.claude-other', CLAUDE_SECURESTORAGE_CONFIG_DIR: '/home/me/.other', CLAUDE_CODE_USE_BEDROCK: '1', OPENAI_API_KEY: 'sk-openai', CODEX_API_KEY: 'key', CODEX_HOME: '/home/me/.codex', GEMINI_API_KEY: 'gemini', GEMINI_HOME: '/home/me/.gemini' };
  const frozen = { ...env };
  const claude = accountEnvironment({ provider: 'claude', accountId: 'a1', revision: 1, managed: true, home: '/data/accounts/claude/a1' }, env);
  assert.equal(claude.CLAUDE_CONFIG_DIR, '/data/accounts/claude/a1');
  assert.equal(claude.CLAUDE_SECURESTORAGE_CONFIG_DIR, '/data/accounts/claude/a1', 'An inherited keychain override can’t point at another account’s entry.');
  for (const key of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK']) assert.equal(claude[key], undefined, key);
  assert.equal(claude.OPENAI_API_KEY, 'sk-openai', 'Only what could change the Claude account is taken out.');
  assert.equal(claude.PATH, '/usr/bin');
  const codex = accountEnvironment({ provider: 'codex', accountId: 'a2', revision: 1, managed: true, home: '/data/accounts/codex/a2' }, env);
  assert.equal(codex.CODEX_HOME, '/data/accounts/codex/a2');
  for (const key of ['OPENAI_API_KEY', 'CODEX_API_KEY']) assert.equal(codex[key], undefined, key);
  const gemini = accountEnvironment({ provider: 'gemini', accountId: 'a3', revision: 1, managed: true, home: '/data/accounts/gemini/a3' }, env);
  for (const key of ['GEMINI_API_KEY', 'GEMINI_HOME']) assert.equal(gemini[key], undefined, key);
  assert.deepEqual(accountEnvironment({ provider: 'codex', accountId: 'existing', revision: 1, managed: false }, env), env, 'The existing account keeps today’s environment.');
  assert.deepEqual(env, frozen, 'The environment passed in is never changed.');
  assert.throws(() => accountEnvironment({ provider: 'codex', accountId: 'a4', revision: 1, managed: true }, env), /no profile folder/);
});

// A stand-in for Claude Code that keeps its sign-in in CLAUDE_CONFIG_DIR, as Claude Code does, and logs what it was given.
function claudeStandIn(root) {
  const bin = path.join(root, 'claude-stand-in.mjs'), log = path.join(root, 'claude.log');
  fs.writeFileSync(bin, `#!${process.execPath}
import fs from 'node:fs'; import path from 'node:path';
const args = process.argv.slice(2), dir = process.env.CLAUDE_CONFIG_DIR || ${JSON.stringify(path.join(root, 'default-claude'))}, mark = path.join(dir, 'signed-in');
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, config: process.env.CLAUDE_CONFIG_DIR ?? null, secure: process.env.CLAUDE_SECURESTORAGE_CONFIG_DIR ?? null, key: process.env.ANTHROPIC_API_KEY ?? null }) + '\\n');
if (args[0] === '--version') { console.log('2.1.312 (Claude Code)'); process.exit(0); }
if (args[0] === 'auth' && args[1] === 'status') { const signed = fs.existsSync(mark); console.log(JSON.stringify({ loggedIn: signed, authMethod: signed ? 'claude.ai' : 'none', configDirectory: process.env.CLAUDE_STAND_IN_READS || dir, ...(signed ? { email: fs.readFileSync(mark, 'utf8'), subscriptionType: 'max' } : {}) })); process.exit(0); }
if (args[0] === 'auth' && args[1] === 'login') { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(mark, 'work@example.com'); process.exit(0); }
if (args[0] === 'auth' && args[1] === 'logout') { fs.rmSync(mark, { force: true }); process.exit(0); }
process.exit(2);
`, { mode: 0o755 });
  return { bin, log: () => fs.readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse) };
}

test('an added Claude account is checked, signed in and signed out through Claude Code with only its own folder (#186)', { skip: scriptCLIs }, async t => {
  const root = temp(t, 'claude-accounts'), registry = new AccountRegistry({ dataRoot: path.join(root, 'data') }), claude = claudeStandIn(root);
  withEnv(t, { ANTHROPIC_API_KEY: 'sk-ant-from-the-shell', CLAUDE_STAND_IN_READS: undefined });
  const added = registry.add('claude', { label: 'Work' }), account = registry.descriptor('claude', added.id);
  const signedOut = await accountStatus('claude', { bin: claude.bin, account });
  assert.equal(signedOut.authenticated, false); assert.equal(signedOut.isolation, undefined);
  assert.equal((await connectAccount('claude', { bin: claude.bin, account })).started, true);
  assert(await wait(() => fs.existsSync(path.join(account.home, 'signed-in')), 5000), 'Claude Code signed in in the account’s own folder.');
  const signedIn = await accountStatus('claude', { bin: claude.bin, account });
  assert.equal(signedIn.authenticated, true); assert.equal(signedIn.billingSource, 'subscription');
  assert.equal(signedIn.identity, identityOf('claude', 'work@example.com'));
  assert.equal(JSON.stringify(signedIn).includes('work@example.com'), false, 'The email itself is never reported.');
  await disconnectAccount('claude', { bin: claude.bin, account });
  assert.equal((await accountStatus('claude', { bin: claude.bin, account })).authenticated, false);
  const calls = claude.log();
  assert(calls.some(call => call.args.join(' ') === 'auth login --claudeai'), 'An added account signs in to a Claude subscription only.');
  for (const call of calls) {
    assert.equal(call.config, account.home); assert.equal(call.secure, account.home);
    assert.equal(call.key, null, 'An API key from the shell can’t sign the added account in as someone else.');
  }
  await accountStatus('claude', { bin: claude.bin });
  const existing = claude.log().at(-1);
  assert.equal(existing.config, process.env.CLAUDE_CONFIG_DIR ?? null, 'The existing account runs as it does today.');
  assert.equal(existing.key, 'sk-ant-from-the-shell');
  // A Claude Code that read another folder than the one it was given would show another account's sign-in as this one's.
  withEnv(t, { CLAUDE_STAND_IN_READS: path.join(root, 'default-claude') });
  assert.equal((await accountStatus('claude', { bin: claude.bin, account })).isolation, 'failed');
});

// A stand-in for Codex's app-server that keeps its sign-in and usage in CODEX_HOME, as Codex does. auth.json holds the email
// it is signed in as, used the share of its limit used, hold makes a turn wait to be stopped. It logs each thread and sign-in.
function codexStandIn(root) {
  const bin = path.join(root, 'codex-stand-in.mjs'), log = path.join(root, 'codex.log'), fallback = path.join(root, 'default-codex');
  fs.mkdirSync(fallback, { recursive: true });
  fs.writeFileSync(bin, `#!${process.execPath}
import fs from 'node:fs'; import path from 'node:path'; import readline from 'node:readline';
if (process.argv.includes('--version')) { console.log('codex-cli 0.165.0'); process.exit(0); }
const home = process.env.CODEX_STAND_IN_LEAKS ? ${JSON.stringify(fallback)} : process.env.CODEX_HOME || ${JSON.stringify(fallback)};
const read = name => { try { return fs.readFileSync(path.join(home, name), 'utf8'); } catch { return null; } };
const send = value => console.log(JSON.stringify(value)), note = value => fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ home: process.env.CODEX_HOME ?? null, key: process.env.OPENAI_API_KEY ?? null, ...value }) + '\\n');
const threadId = 'thread-' + path.basename(home); let turn = null;
const end = status => { if (!turn) return; clearInterval(turn); turn = null; send({ method: 'turn/completed', params: { threadId, turn: { status } } }); };
const known = ['initialize', 'account/read', 'account/rateLimits/read', 'model/list', 'account/login/start', 'account/logout', 'thread/start', 'thread/resume', 'turn/interrupt', 'turn/start'];
readline.createInterface({ input: process.stdin }).on('line', line => {
  const m = JSON.parse(line);
  // A request this stand-in doesn't know is refused at once, as an older Codex would.
  if (m.id !== undefined && m.method && !known.includes(m.method)) { send({ id: m.id, error: { code: -32601, message: 'Unknown method' } }); return; }
  if (m.method === 'initialize') send({ id: m.id, result: {} });
  if (m.method === 'account/read') { const email = read('auth.json'); send({ id: m.id, result: { account: email ? { type: 'chatgpt', email, planType: 'plus' } : null, requiresOpenaiAuth: true } }); }
  if (m.method === 'account/rateLimits/read') send({ id: m.id, result: { rateLimits: { planType: 'plus', primary: { usedPercent: Number(read('used') ?? 10), windowDurationMins: 300, resetsAt: Math.floor(Date.now() / 1000) + 3600 } } } });
  if (m.method === 'model/list') send({ id: m.id, result: { data: [{ id: 'gpt-6.1-sol', model: 'gpt-6.1-sol', displayName: 'GPT Sol', isDefault: true }] } });
  if (m.method === 'account/login/start') { note({ login: true }); send({ id: m.id, result: { loginId: 'login-' + path.basename(home), authUrl: 'https://auth.openai.com/oauth/authorize?state=test' } }); }
  if (m.method === 'account/logout') { fs.rmSync(path.join(home, 'auth.json'), { force: true }); send({ id: m.id, result: {} }); }
  if (m.method === 'thread/start' || m.method === 'thread/resume') { note({ thread: m.method, threadId: m.params.threadId ?? null }); send({ id: m.id, result: { thread: { id: threadId }, model: 'gpt-6.1-sol' } }); }
  if (m.method === 'turn/interrupt') { send({ id: m.id, result: {} }); end('interrupted'); }
  if (m.method === 'turn/start') {
    send({ id: m.id, result: { turn: { id: 'turn-1' } } });
    if (Number(read('used') ?? 10) >= 100) { setTimeout(() => send({ method: 'turn/completed', params: { threadId, turn: { status: 'failed', error: { message: "You've hit your usage limit. Try again later." } } } }), 30); return; }
    const hold = read('hold') !== null;
    turn = setInterval(() => { if (hold && read('release') === null) return; send({ method: 'item/completed', params: { threadId, item: { id: 'a', type: 'agentMessage', text: 'Done on ' + path.basename(home) } } }); end('completed'); }, 30);
  }
});
`, { mode: 0o755 });
  return { bin, fallback, log: () => fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [] };
}
// Two Codex accounts with their own sign-in and limits: the one on this computer and an added one named Work.
function twoCodexAccounts(t, { existingUsed = 100, addedUsed = 10, preferences = { threshold: 90, automatic: true } } = {}) {
  const root = temp(t, 'codex-accounts'), codex = codexStandIn(root), workspace = path.join(root, 'project'), dataRoot = path.join(root, 'data');
  fs.mkdirSync(workspace);
  fs.writeFileSync(path.join(codex.fallback, 'auth.json'), 'me@example.com'); fs.writeFileSync(path.join(codex.fallback, 'used'), String(existingUsed));
  withEnv(t, { AI_RELAY_CODEX_BIN: codex.bin, AI_RELAY_CLAUDE_BIN: path.join(root, 'missing-claude'), AI_RELAY_GEMINI_BIN: path.join(root, 'missing-gemini'), CODEX_HOME: codex.fallback, OPENAI_API_KEY: 'sk-openai-from-the-shell', CODEX_STAND_IN_LEAKS: undefined });
  const accounts = new AccountRegistry({ dataRoot }), added = accounts.add('codex', { label: 'Work' }), home = accounts.descriptor('codex', added.id).home;
  fs.writeFileSync(path.join(home, 'auth.json'), 'work@example.com'); fs.writeFileSync(path.join(home, 'used'), String(addedUsed));
  const open = new Set();
  const broker = (options = {}) => { const made = new Broker({ workspace, dataDir: path.join(dataRoot, 'project'), accounts, handoffPreferences: () => preferences, ...options }); open.add(made); return made; };
  t.after(async () => { for (const made of open) await made.close(); closeAccountConnections(); });
  return { root, codex, workspace, dataRoot, accounts, added, home, broker };
}

test('at its limit, a task moves to another Codex account with room, on the same model, in a fresh session of that account (#186)', { skip: scriptCLIs }, async t => {
  const { codex, accounts, added, home, broker: make } = twoCodexAccounts(t);
  const broker = make(), c = broker.get(broker.create().id);
  broker.execution.setDefault(c, { mode: 'flow' });
  broker.start(c, { text: 'Build the feature', provider: 'codex', model: 'gpt-6.1-sol', mode: 'edit', approvalPolicy: 'ask' });
  assert(await wait(() => c.runs?.length >= 2 && c.lastRun?.id === c.runs[1].id && c.lastRun.status === 'complete'), JSON.stringify(c.messages.map(m => m.text)));
  const threads = codex.log().filter(entry => entry.thread);
  assert.deepEqual(threads.map(entry => [entry.thread, entry.home, entry.key]), [['thread/start', codex.fallback, 'sk-openai-from-the-shell'], ['thread/start', home, null]],
    'The existing account runs as today; the added one starts a fresh session with its own profile and no key from the shell.');
  assert.equal(c.runs[0].account, undefined); assert.equal(c.runs[1].account, added.id);
  assert.equal(c.runs[1].model, 'gpt-6.1-sol', 'The model stays the same.');
  assert.equal(c.messages.find(message => message.runId === c.runs[1].id && message.role === 'user')?.text, continuationRequest);
  assert.match(c.messages.map(message => message.text).join('\n'), /Codex reached its usage limit.*so Codeshi moved the task to Codex · Work, which still has room\./);
  assert.equal(c.sessions.codex.account, added.id);
  assert.equal(c.accounts.codex, added.id, 'The conversation stays on the account that took over.');
  assert.equal(c.quotaReadings.codex.windows[0].usedPercent, 100);
  assert.equal(c.quotaReadings[`codex@${added.id}`].windows[0].usedPercent, 10, 'Each account’s readings are kept apart.');
  // After a restart the run, its session and its readings are still the added account's.
  await broker.close();
  const reopened = make(), again = reopened.get(c.id);
  assert.equal(again.sessions.codex.account, added.id); assert.equal(again.runs[1].account, added.id); assert.equal(again.accounts.codex, added.id);
  assert.equal(again.quotaReadings[`codex@${added.id}`].windows[0].usedPercent, 10);
  // A message sent next stays on the account and its session.
  reopened.start(again, { text: 'One more thing', provider: 'codex', model: 'gpt-6.1-sol', mode: 'edit', approvalPolicy: 'ask' });
  assert(await wait(() => again.runs.length >= 3 && again.lastRun?.id === again.runs[2].id && again.lastRun.status));
  assert.deepEqual(codex.log().filter(entry => entry.thread).at(-1), { home, key: null, thread: 'thread/resume', threadId: `thread-${added.id}` });
  // Signing the account in again makes its session out of date, so the next message starts a fresh one.
  accounts.bump('codex', added.id);
  reopened.start(again, { text: 'And another', provider: 'codex', model: 'gpt-6.1-sol', mode: 'edit', approvalPolicy: 'ask' });
  assert(await wait(() => again.runs.length >= 4 && again.lastRun?.id === again.runs[3].id && again.lastRun.status));
  assert.equal(codex.log().filter(entry => entry.thread).at(-1).thread, 'thread/start');
  assert.equal(again.runs[3].account, added.id);
});

test('near its limit, Normal offers another account of the same agent first, and the prompts queued for the old account go with it (#186)', { skip: scriptCLIs }, async t => {
  const { codex, accounts, added, home, broker: make } = twoCodexAccounts(t, { existingUsed: 95, addedUsed: 12, preferences: { threshold: 90, automatic: false } });
  fs.writeFileSync(path.join(codex.fallback, 'hold'), '');
  const broker = make(), c = broker.get(broker.create().id);
  broker.queueAction(c, { action: 'pause' });
  broker.queueAction(c, { action: 'add', text: 'Next step', provider: 'codex', mode: 'edit' });
  broker.queueAction(c, { action: 'add', text: 'Stays here', provider: 'codex', mode: 'edit', account: 'existing' });
  assert.deepEqual(c.queue.map(item => [item.account, item.accountPinned ?? false]), [['existing', false], ['existing', true]], 'A queued prompt keeps the account it was accepted for; one you chose stays chosen.');
  broker.start(c, { text: 'Build the feature', provider: 'codex', model: 'gpt-6.1-sol', mode: 'edit', approvalPolicy: 'ask' });
  assert(await wait(() => codex.log().some(entry => entry.thread)));
  const run = broker.running;
  await broker.handoff.check(run);
  const offer = c.handoffOffer;
  assert.ok(offer, 'An offer is made.');
  assert.equal(offer.to.provider, 'codex'); assert.equal(offer.to.model, 'gpt-6.1-sol', 'The same model, on another account, comes before another model or agent.');
  assert.deepEqual([offer.from.account.id, offer.to.account.id, offer.to.account.name], ['existing', added.id, 'Codex · Work']);
  assert.deepEqual([offer.queue.count, offer.queue.stays], [1, 1]);
  await broker.acceptHandoff(c, { offerId: offer.id, queueDigest: offer.queue.digest });
  assert(await wait(() => c.lastRun?.accountId === added.id && c.lastRun.status === 'complete'));
  assert.equal(codex.log().filter(entry => entry.thread).at(-1).home, home);
  assert.equal(codex.log().filter(entry => entry.thread).at(-1).thread, 'thread/start', 'Another account starts a fresh session.');
  assert.deepEqual(c.queue.map(item => [item.text, item.account]), [['Next step', added.id], ['Stays here', 'existing']]);
  assert.match(c.messages.map(message => message.text).join('\n'), /Codex was close to its usage limit, so you moved the task to Codex · Work, which still has room\. 1 queued prompt moved to Codex · Work\./);
  // An offer made for an account that has since been signed out is out of date, and nothing starts on it.
  accounts.update('codex', added.id, { enabled: false });
  assert.equal(accounts.current(accounts.descriptor('codex', added.id)), false);
});

test('an account turned off, removed or signed in again can’t be used, and a reset wait for it stops (#186)', { skip: scriptCLIs }, async t => {
  const { accounts, added, broker: make } = twoCodexAccounts(t, { existingUsed: 100, addedUsed: 100, preferences: { threshold: 90, automatic: false } });
  const broker = make(), c = broker.get(broker.create().id);
  broker.start(c, { text: 'Build the feature', provider: 'codex', model: 'gpt-6.1-sol', mode: 'edit', approvalPolicy: 'ask', account: added.id });
  assert(await wait(() => c.lastRun?.status === 'incomplete'));
  assert.equal(c.lastRun.errorCategory, 'quota'); assert.equal(c.lastRun.accountId, added.id);
  broker.scheduleResume(c, { providers: ['codex'] });
  assert.deepEqual(c.resume.accounts.map(row => row.id), [added.id], 'Normal waits only for the account that stopped.');
  // The check that scheduling started finishes first; the next one sees the account signed in again.
  await broker.resume.checking;
  accounts.bump('codex', added.id);
  await broker.resume.tick();
  assert.equal(c.resume, null);
  assert.equal(c.resumeEnded.outcome, 'failed');
  assert.match(c.messages.at(-1).text, /accounts this task was waiting for were removed, turned off, or signed in or out/);
  accounts.update('codex', added.id, { enabled: false });
  assert.throws(() => broker.start(c, { text: 'Try it', provider: 'codex', mode: 'edit', approvalPolicy: 'ask', account: added.id }), /turned off/);
  assert.throws(() => broker.start(c, { text: 'Try it', provider: 'codex', mode: 'edit', approvalPolicy: 'ask', account: 'a0000000000000000' }), error => error.status === 404);
});

// The account routes, called as the server calls them.
async function call(registry, method, url, input = {}) {
  let status = 200, body;
  try {
    const handled = await accountRoutes({ req: { method }, res: {}, url: new URL(url, 'http://localhost'), registry, body: async () => input, json: (_, code, value) => { status = code; body = value; } });
    if (!handled) return { status: 404 };
  } catch (error) { return { status: error.status || 500, error: error.message, isolation: error.isolation }; }
  return { status, body };
}

test('adding an account checks that its agent keeps it apart before opening the agent’s own sign-in (#186)', { skip: scriptCLIs }, async t => {
  const { root, accounts, added: work, dataRoot } = twoCodexAccounts(t);
  const registry = { accounts, dataRoot, get: () => ({ path: root }) };
  // A Codex that ignored CODEX_HOME would show this computer's sign-in as the new account's.
  withEnv(t, { CODEX_STAND_IN_LEAKS: '1' });
  const leaked = await call(registry, 'POST', '/api/accounts/codex', { label: 'Leaky' });
  assert.equal(leaked.status, 409); assert.equal(leaked.isolation, 'failed'); assert.match(leaked.error, /isn’t keeping the account’s credentials apart/);
  assert.deepEqual(accounts.entries('codex').map(entry => entry.label), [null, 'Work'], 'An account that isn’t kept apart isn’t kept.');
  withEnv(t, { CODEX_STAND_IN_LEAKS: undefined });
  const first = await call(registry, 'POST', '/api/accounts/codex', { label: 'Personal' });
  assert.equal(first.status, 200);
  assert.equal(first.body.login.authUrl, 'https://auth.openai.com/oauth/authorize?state=test');
  assert.equal(signingIn('codex', first.body.account.id), true);
  assert.equal(JSON.stringify(first.body).includes(dataRoot), false, 'No profile folder leaves the server.');
  // Codex's sign-in listens on one fixed port, so a second one waits for the first.
  const second = await call(registry, 'POST', '/api/accounts/codex', { label: 'Side' });
  assert.equal(second.status, 200); assert.match(second.body.loginError, /Another Codex sign-in is open/);
  assert.equal((await call(registry, 'POST', `/api/providers/codex/cancel?account=${first.body.account.id}`)).body.cancelled, true);
  assert.equal(signingIn('codex', first.body.account.id), false);
  // An account in use can't be signed out or removed under its run.
  const release = accounts.hold('codex', work.id, 'a run');
  assert.equal((await call(registry, 'POST', `/api/providers/codex/disconnect?account=${work.id}`)).status, 409);
  assert.match((await call(registry, 'POST', `/api/accounts/codex/${work.id}/remove`)).error, /in use by a run/);
  release();
  const removed = await call(registry, 'POST', `/api/accounts/codex/${work.id}/remove`);
  assert.equal(removed.status, 200);
  assert.equal(fs.existsSync(path.join(dataRoot, 'accounts', 'codex', work.id)), false);
  assert.deepEqual(removed.body.providers.codex.accounts.map(entry => entry.label), [null, 'Personal', 'Side']);
  assert.equal((await call(registry, 'GET', '/api/providers/codex/account?account=../x')).status, 400);
  const status = await call(registry, 'GET', `/api/providers/codex/account?account=${first.body.account.id}`);
  assert.equal(status.body.authenticated, false); assert.equal(JSON.stringify(status.body).includes('example.com'), false);
  const named = await call(registry, 'POST', `/api/accounts/codex/${first.body.account.id}`, { label: 'Home', default: true });
  assert.equal(named.status, 200);
  assert.deepEqual([named.body.account.label, named.body.account.default, named.body.providers.codex.default], ['Home', true, first.body.account.id]);
});

test('an old conversation’s session is the existing account’s, and choosing another account starts that account’s own session (#186)', { skip: scriptCLIs }, async t => {
  const root = temp(t, 'accounts-upgrade'), workspace = path.join(root, 'project'), dataDir = path.join(root, 'data', 'project');
  fs.mkdirSync(workspace);
  fs.writeFileSync(path.join(workspace, '.mock-scenarios.json'), '{}');
  const fixture = fileURLToPath(new URL('./mock-cli.mjs', import.meta.url)), bin = path.join(root, 'codex-mock.mjs');
  fs.writeFileSync(bin, `#!${process.execPath}\nimport ${JSON.stringify(pathToFileURL(fixture).href)};\n`, { mode: 0o700 });
  withEnv(t, { OPENAI_API_KEY: 'sk-openai-from-the-shell' });
  const captures = () => fs.readFileSync(path.join(workspace, '.mock-captures.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  const first = new Broker({ workspace, dataDir, bins: { codex: bin } }), c = first.get(first.create().id);
  first.start(c, { text: 'Start', provider: 'codex', mode: 'edit', approvalPolicy: 'ask' });
  assert(await wait(() => c.lastRun?.status === 'complete'));
  await first.close();
  // As a journal saved before accounts: no account on the message, the run or the session.
  const journal = path.join(dataDir, `${c.id}.jsonl`);
  fs.writeFileSync(journal, fs.readFileSync(journal, 'utf8').split('\n').filter(Boolean).map(line => { const record = JSON.parse(line); delete record.account; delete record.accountRevision; return JSON.stringify(record); }).join('\n') + '\n');
  const accounts = new AccountRegistry({ dataRoot: path.join(root, 'data') }), added = accounts.add('codex', { label: 'Work' });
  const broker = new Broker({ workspace, dataDir, bins: { codex: bin }, accounts });
  t.after(() => broker.close());
  const again = broker.get(c.id);
  assert.equal(again.sessions.codex.account, 'existing');
  broker.start(again, { text: 'Carry on', provider: 'codex', mode: 'edit', approvalPolicy: 'ask' });
  assert(await wait(() => again.runs.length === 2 && again.lastRun?.id === again.runs[1].id && again.lastRun.status === 'complete'));
  assert(captures().at(-1).args.includes('resume'), 'Nothing changed: the session goes on.');
  assert.equal(captures().at(-1).account.openaiKey, 'sk-openai-from-the-shell');
  broker.start(again, { text: 'Now on Work', provider: 'codex', mode: 'edit', approvalPolicy: 'ask', account: added.id });
  assert(await wait(() => again.runs.length === 3 && again.lastRun?.id === again.runs[2].id && again.lastRun.status === 'complete'));
  const last = captures().at(-1);
  assert.equal(last.args.includes('resume'), false, 'Another account never resumes the old account’s session.');
  assert.equal(last.account.codexHome, accounts.descriptor('codex', added.id).home);
  assert.equal(last.account.openaiKey, null);
  assert.equal(again.lastRun.context.sessionReason, 'account-changed');
  assert.equal(again.sessions.codex.account, added.id);
});

test('Flow’s row for an agent uses the conversation’s account while it has room, else the account with the most room (#186)', async t => {
  const root = temp(t, 'accounts-routing'), workspace = path.join(root, 'project'); fs.mkdirSync(workspace);
  const accounts = new AccountRegistry({ dataRoot: path.join(root, 'data') }), work = accounts.add('codex', { label: 'Work' }), side = accounts.add('codex', { label: 'Side' });
  const bin = path.join(root, 'codex-mock.mjs'); fs.writeFileSync(bin, `#!${process.execPath}\n`, { mode: 0o755 });
  const broker = new Broker({ workspace, dataDir: path.join(root, 'data', 'project'), accounts, bins: { codex: bin } });
  t.after(() => broker.close());
  const c = broker.get(broker.create().id), router = broker.router, input = { mode: 'edit', text: 'Fix the bug' };
  const reading = (id, used) => router.readings.set(id === 'existing' ? 'codex' : `codex@${id}`, { at: Date.now(), bin: broker.usageOptions('codex').bin, accountId: id, revision: accounts.get('codex', id).revision, account: { installed: true, authenticated: true, billingSource: 'subscription' }, usage: { available: true, checkedAt: new Date().toISOString(), windows: [{ id: 'primary', label: '5-hour', usedPercent: used, resetsAt: new Date(Date.now() + 3600e3).toISOString() }] }, models: [{ id: 'gpt-6.1-sol', isDefault: true }] });
  const chosen = () => router.rows(c, input, ['codex'])[0].accountId;
  reading('existing', 20); reading(work.id, 50); reading(side.id, 5);
  assert.equal(chosen(), 'existing', 'The conversation’s account goes while it has room.');
  reading('existing', 99);
  assert.equal(chosen(), side.id, 'Otherwise the one with the most room, so an account at its limit never hides another.');
  accounts.update('codex', side.id, { enabled: false });
  assert.equal(chosen(), work.id, 'An account that is off is never chosen.');
  accounts.bump('codex', work.id);
  assert.equal(chosen(), 'existing', 'A reading from before a sign-in isn’t used.');
});

test('an added Google account keeps its own profile, and skill homes inside it, while the Antigravity runtime stays shared (#186)', { skip: process.platform === 'win32' && 'Skill homes use links, which need extra rights on Windows' }, async t => {
  const { antigravityInvocation } = await import('../src/antigravity.mjs');
  const root = temp(t, 'google-accounts'), googleRoot = path.join(root, 'google'), profile = path.join(root, 'accounts', 'gemini', 'a0123456789abcdef');
  const bin = path.join(googleRoot, 'runtime', 'agy_acp_server.par');
  withEnv(t, { GEMINI_API_KEY: 'from-the-shell' });
  const existing = antigravityInvocation({ bin, googleRoot, mode: 'edit', relay: null });
  const added = antigravityInvocation({ bin, googleRoot, googleProfile: profile, mode: 'edit', relay: null });
  assert.equal(existing.env.GEMINI_HOME, path.join(googleRoot, 'profile'), 'The existing Google account stays where it was.');
  assert.equal(added.env.GEMINI_HOME, path.join(profile, 'profile'));
  assert.equal(added.env.ANTIGRAVITY_HARNESS_PATH, existing.env.ANTIGRAVITY_HARNESS_PATH, 'One runtime serves every account.');
  assert.equal(added.env.GEMINI_API_KEY, undefined);
  const skills = path.join(root, 'skills-copy'); fs.mkdirSync(skills); fs.writeFileSync(path.join(skills, 'SKILL.md'), 'x');
  const withSkills = antigravityInvocation({ bin, googleRoot, googleProfile: profile, mode: 'edit', relay: null, skills: { folder: skills } });
  assert.equal(path.dirname(withSkills.env.GEMINI_HOME), path.join(profile, 'homes'), 'A run with skills keeps them in the account’s own folder.');
  withSkills.cleanup();
  assert.equal(fs.existsSync(path.join(googleRoot, 'homes')), false, 'Nothing of the added account is put in the existing account’s folder.');
});
