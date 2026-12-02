import assert from 'node:assert/strict';
import test from 'node:test';
import { scriptCLIs } from './platform.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { antigravityInvocation, antigravitySessionParams, antigravityQuestion, antigravityInitializeTimeout, antigravityProbeTimeout, configureAntigravitySession, googleMetadata, connectGoogle, closeGoogleConnections, verifyAntigravity, antigravityPlanMcpServer, antigravityPlanPrompt, PLAN_MCP_SERVER, PLAN_MCP_TOOL, antigravityConversationsDir, antigravityBrainDir, sweepAntigravityProbeSessions } from '../src/antigravity.mjs';
import { GeminiClient } from '../src/acp-client.mjs';
import { accountStatus, listModels, connectAccount, disconnectAccount } from '../src/providers.mjs';
import { installAntigravity, googleRuntimePath } from '../src/antigravity-install.mjs';
import { resolveBinary } from '../src/resolve-binary.mjs';
import { runGemini } from '../src/gemini.mjs';
import { Broker } from '../src/broker.mjs';

const expectedPlanParams = () => ({ mcpServers: [antigravityPlanMcpServer()], _meta: { antigravity: { eagerMcpServers: [PLAN_MCP_SERVER], systemPrompt: { append: antigravityPlanPrompt } } } });
const initialized = { protocolVersion: 1, agentInfo: { name: 'antigravity-acp', version: '1.4.5' }, authMethods: [{ id: 'oauth-personal' }], agentCapabilities: { promptCapabilities: { image: true }, sessionCapabilities: { additionalDirectories: {} } } };
const session = () => ({ sessionId: 'google-session', _meta: { antigravity: { tier: { id: 'personal-free', name: 'Google account' } } }, configOptions: [{ id: 'mode', currentValue: 'auto_edit', options: [{ value: 'default' }, { value: 'auto_edit' }, { value: 'yolo' }] }, { id: 'model', currentValue: 'native-default', options: [{ name: 'Current models', options: [{ value: 'native-default', name: 'Provider default' }, { value: 'native-alternative', name: 'Alternative' }] }] }, { id: 'thinking_level', currentValue: 'medium', options: [{ value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }] }] });
function folder(t) { const root = fs.mkdtempSync(path.join(os.tmpdir(), 'throughline-google-test-')); t.after(() => fs.rmSync(root, { recursive: true, force: true })); return root; }
class Client extends EventEmitter {
  requests = []; replies = []; pending = new Map(); state = session();
  async request(method, params) {
    this.requests.push({ method, params });
    if (method === 'initialize') return this.initialized || initialized;
    if (method === 'session/new') { if (this.signedOut) throw new Error('Authentication required'); return this.state; }
    if (method === 'session/set_config_option') { if (params.sessionId !== this.state.sessionId) throw new Error('Invalid params'); this.state.configOptions.find(row => row.id === params.configId).currentValue = params.value; return { configOptions: this.state.configOptions }; }
    if (method === 'authenticate') { this.emit('diagnostic', 'Open https://accounts.google.com/o/oauth2/auth?client_id=official-client\n'); return this.authentication; }
    if (method === 'session/prompt') { await this.prompt?.(); this.emit('message', { method: 'session/update', params: { sessionId: this.state.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Completed' } } } }); return { stopReason: 'end_turn' }; }
    throw new Error('Unexpected method: ' + method);
  }
  rpc(params, method = 'session/request_permission') { return new Promise(resolve => { this.pending.set(42, resolve); this.emit('message', { id: 42, method, params: { sessionId: this.state.sessionId, ...params } }); }); }
  send(message) { this.replies.push(message); this.pending.get(message.id)?.(message); }
  close() { this.closed = true; }
}
test('Google setup isolates native configuration, negotiates folder scope and removes ambient billing/bypass variables', t => {
  const root = folder(t), bin = path.join(root, 'agy_acp_server.par');
  const previous = process.env.AGY_ACP_DISABLE_WORKSPACE_TRUST; process.env.AGY_ACP_DISABLE_WORKSPACE_TRUST = '1';
  try {
    const options = antigravityInvocation({ bin, googleRoot: root, workspace: root, mode: 'edit' });
    assert.equal(options.env.GEMINI_HOME, path.join(root, 'profile')); assert.equal(options.env.ANTIGRAVITY_HARNESS_PATH, path.join(root, process.platform === 'win32' ? 'localharness_external.exe' : 'localharness_external')); assert.equal(options.env.AGY_ACP_DISABLE_WORKSPACE_TRUST, undefined);
    assert.equal(options.env.GOOGLE_API_KEY, undefined); assert.equal(options.env.GEMINI_API_KEY, undefined);
    assert.throws(() => antigravityInvocation({ bin, googleRoot: root, mode: 'read' }), /verified read-only/);
    assert.deepEqual(antigravitySessionParams(initialized, { workspace: root, workspaces: [root, path.join(root, 'other'), path.join(root, 'other')] }), { cwd: root, additionalDirectories: [path.join(root, 'other')], ...expectedPlanParams() });
  } finally { if (previous === undefined) delete process.env.AGY_ACP_DISABLE_WORKSPACE_TRUST; else process.env.AGY_ACP_DISABLE_WORKSPACE_TRUST = previous; }
  for (const version of ['0.99.0', '1.0.0', '1.4.4']) assert.throws(() => verifyAntigravity({ ...initialized, agentInfo: { ...initialized.agentInfo, version } }), /1.4.5/);
});
test('Antigravity selects and confirms default approvals, current account model and effort before prompting', async () => {
  const client = new Client(); await configureAntigravitySession(client, client.state, { model: 'native-alternative', effort: 'high' });
  assert.deepEqual(client.requests.map(row => row.params), [ { sessionId: 'google-session', configId: 'mode', value: 'default' }, { sessionId: 'google-session', configId: 'model', value: 'native-alternative' }, { sessionId: 'google-session', configId: 'thinking_level', value: 'high' } ]);
  await assert.rejects(configureAntigravitySession(client, client.state, { model: 'invented-model' }), /does not offer/);
  const missing = new Client(); missing.state.configOptions = [];
  await assert.rejects(configureAntigravitySession(missing, missing.state, {}), /does not offer/);
  const liar = new Client(); liar.request = async () => ({ configOptions: session().configOptions });
  await assert.rejects(configureAntigravitySession(liar, liar.state, {}), /did not confirm/);
  // A level saved for another model (xhigh on a model that stops at high) uses the closest offered level instead of failing.
  const saved = new Client(); await configureAntigravitySession(saved, saved.state, { model: 'native-alternative', effort: 'xhigh' });
  assert.equal(saved.state.configOptions.find(row => row.id === 'thinking_level').currentValue, 'high');
  const lowOnly = new Client(); lowOnly.state.configOptions[2].options = [{ value: 'medium' }, { value: 'high' }];
  await configureAntigravitySession(lowOnly, lowOnly.state, { effort: 'low' });
  assert.equal(lowOnly.state.configOptions[2].currentValue, 'medium', 'With nothing at or below, the closest higher level is used.');
  await assert.rejects(configureAntigravitySession(new Client(), session(), { effort: 'invented' }), /thinking_level \(invented; offered: medium, high\)/);
});
test('Google account and model discovery uses native session metadata without a prompt or cached email inference', async t => {
  const root = folder(t), options = { bin: path.join(root, 'agy_acp_server.par'), googleRoot: root };
  const client = new Client(), request = client.request.bind(client);
  // Like Gemini Carbon, the alternative model offers fewer thinking levels than the default one.
  client.request = async (method, params) => {
    const result = await request(method, params);
    if (method === 'session/set_config_option' && params.configId === 'model') return { configOptions: result.configOptions.map(row => row.id === 'thinking_level' ? { ...row, options: params.value === 'native-alternative' ? [{ value: 'low', name: 'Low' }] : session().configOptions[2].options } : row) };
    return result;
  };
  const result = await googleMetadata(options, () => client);
  assert.equal(result.authenticated, true); assert.equal(result.billingSource, 'subscription'); assert.equal(result.models[1].id, 'native-alternative'); assert.equal(result.models[0].supportedReasoningEfforts[1].reasoningEffort, 'high');
  assert.deepEqual(result.models[1].supportedReasoningEfforts.map(row => row.reasoningEffort), ['low'], 'Each model lists its own thinking levels.');
  assert.equal(result.capabilities.additionalDirectories, true);
  assert.deepEqual(client.requests.map(row => row.method), ['initialize', 'session/new', 'session/set_config_option']); assert(client.closed);
  assert.deepEqual(client.requests[2].params, { sessionId: 'google-session', configId: 'model', value: 'native-alternative' }, 'Discovery only switches models; it never prompts.');
  const unknownTier = new Client(); delete unknownTier.state._meta;
  assert.equal((await googleMetadata(options, () => unknownTier)).billingSource, 'unknown');
  const signedOut = new Client(); signedOut.signedOut = true;
  const missing = await googleMetadata(options, () => signedOut); assert.equal(missing.authenticated, false); assert.deepEqual(missing.models, []);
  assert.equal(missing.capabilities.additionalDirectories, true, 'Folder support comes from the handshake, even before sign-in.');
});

test('Antigravity negotiates all workspace roots and bounds client file operations to them', async t => {
  const root = fs.realpathSync(folder(t)), first = path.join(root, 'first'), second = path.join(root, 'second'), outside = path.join(root, 'outside');
  for (const directory of [first, second, outside]) { fs.mkdirSync(directory); fs.writeFileSync(path.join(directory, 'same.txt'), path.basename(directory)); }
  const config = { bin: path.join(root, 'agy_acp_server.par'), googleRoot: root, workspace: first, workspaces: [first, second, second], mode: 'edit', prompt: 'Update both folders', relay: null };
  const client = new Client(), approved = [];
  client.prompt = async () => {
    for (const directory of [first, second]) {
      const file = path.join(directory, 'same.txt');
      const read = await client.rpc({ path: file }, 'fs/read_text_file');
      assert.equal(read.result.content, path.basename(directory));
      assert.deepEqual((await client.rpc({ path: file, content: 'Updated ' + path.basename(directory) }, 'fs/write_text_file')).result, {});
    }
    for (const method of ['fs/read_text_file', 'fs/write_text_file']) {
      const result = await client.rpc({ path: path.join(outside, 'same.txt'), content: 'Wrong folder' }, method);
      assert.match(result.error.message, /outside this workspace/);
    }
  };
  await assert.rejects(runGemini(config, { clientFactory: () => client, event() {}, metadata() {}, approval: async request => { approved.push(request.input.path); return true; } }), /denied or unsupported/);
  assert.deepEqual(client.requests.find(row => row.method === 'session/new').params, { cwd: first, additionalDirectories: [second], ...expectedPlanParams() });
  assert.deepEqual(approved, [path.join(first, 'same.txt'), path.join(second, 'same.txt')]);
  assert.equal(fs.readFileSync(path.join(first, 'same.txt'), 'utf8'), 'Updated first');
  assert.equal(fs.readFileSync(path.join(second, 'same.txt'), 'utf8'), 'Updated second');
  assert.equal(fs.readFileSync(path.join(outside, 'same.txt'), 'utf8'), 'outside');
  assert(client.closed);
});

test('Antigravity without additional-directory support rejects multiple roots before creating a session or prompting', async t => {
  const root = folder(t), client = new Client();
  client.initialized = { ...initialized, agentCapabilities: {} };
  await assert.rejects(runGemini({ bin: path.join(root, 'agy_acp_server.par'), googleRoot: root, workspace: root, workspaces: [path.join(root, 'second')], mode: 'edit', prompt: 'Continue', relay: null }, { clientFactory: () => client, event() {}, metadata() {}, approval: async () => true }), error => /does not support additional workspace folders/.test(error.message) && error.details?.folderChoice);
  assert.deepEqual(client.requests.map(row => row.method), ['initialize']);
  assert(client.closed);
  assert.deepEqual(antigravitySessionParams(client.initialized, { workspace: root }), { cwd: root, ...expectedPlanParams() });
  const metadataClient = new Client(); metadataClient.initialized = client.initialized;
  const result = await googleMetadata({ bin: path.join(root, 'agy_acp_server.par'), googleRoot: root, relay: null }, () => metadataClient);
  assert.equal(result.capabilities.additionalDirectories, false);
});
test('Google sign-in uses explicit native personal OAuth and reuses an active flow', async t => {
  const root = folder(t), client = new Client(); let finish; client.authentication = new Promise(resolve => { finish = resolve; }); t.after(closeGoogleConnections);
  const options = { bin: path.join(root, 'agy_acp_server.par'), googleRoot: root };
  const login = await connectGoogle(options, () => client); assert.match(login.authUrl, /^https:\/\/accounts\.google\.com\//); assert.equal(login.started, true);
  assert.equal((await connectGoogle(options, () => { throw new Error('Duplicate login'); })).started, true);
  assert.deepEqual(client.requests.at(-1), { method: 'authenticate', params: { methodId: 'oauth-personal' } }); finish({}); await new Promise(resolve => setImmediate(resolve)); assert(client.closed);
});
test('Antigravity coding streams through ACP and grants only one action', async t => {
  const root = folder(t), client = new Client(), events = []; let calls = 0;
  client.prompt = async () => {
    const reply = await client.rpc({ toolCall: { toolCallId: 'command_1', kind: 'execute', title: 'Run tests' }, options: [{ kind: 'allow_always', optionId: 'always' }, { kind: 'allow_once', optionId: 'once' }] });
    assert.equal(reply.result.outcome.optionId, 'once');
  };
  await runGemini({ bin: path.join(root, 'agy_acp_server.par'), googleRoot: root, workspace: root, mode: 'edit', model: 'native-alternative', effort: 'high', prompt: 'Continue project', relay: null }, { clientFactory: () => client, event: event => events.push(event), metadata() {}, approval: async () => { calls++; return true; } });
  assert.equal(calls, 1); assert.equal(events.at(-1).type, 'turn.completed'); assert(client.closed);
});

const interaction = () => ({ toolCall: { toolCallId: 'interaction_question', kind: 'other', title: 'Which folder should open README.md?' }, options: [{ kind: 'allow_once', optionId: 'answer_frontend', name: 'Frontend (Recommended)' }, { kind: 'reject_once', optionId: 'answer_backend', name: 'Backend' }] });

test('Antigravity fixed choices keep their option IDs through label limits and reject unrepresentable questions', () => {
  const request = interaction(), form = antigravityQuestion(request);
  assert.equal(form.questions[0].other, false); assert.equal(form.questions[0].multiple, false);
  assert.equal(form.questions[0].options[0].recommended, true);
  assert.deepEqual(form.respond([['Backend']]), { outcome: { outcome: 'selected', optionId: 'answer_backend' } });
  for (const answers of [null, [], [['Something else']], [['Backend', 'Frontend (Recommended)']], [['Backend'], ['Backend']]]) assert.deepEqual(form.respond(answers), { outcome: { outcome: 'cancelled' } });
  const names = ['Same', 'Same', 'X'.repeat(250) + 'A', 'X'.repeat(250) + 'B'];
  const collided = antigravityQuestion({ ...request, options: names.map((name, index) => ({ name, optionId: 'id-' + index })) });
  assert.equal(collided.questions[0].options.length, 4);
  for (const [index, option] of collided.questions[0].options.entries()) assert.deepEqual(collided.respond([[option.label]]), { outcome: { outcome: 'selected', optionId: 'id-' + index } });
  for (const options of [null, [], [{ optionId: '' }], [{ optionId: 'same' }, { optionId: 'same' }], [null], Array.from({ length: 9 }, (_, index) => ({ optionId: String(index) }))]) assert.equal(antigravityQuestion({ ...request, options }), null);
});

test('Antigravity questions wait for the person, pause silence, and skip without failing the run', async t => {
  const root = folder(t);
  for (const scenario of ['answer', 'skip', 'unavailable', 'review', 'assessment', 'invalid', 'cancel']) await t.test(scenario, async () => {
    const client = new Client(), events = [], paused = [], asked = []; let stopped = false;
    client.pauseSilence = value => paused.push(value);
    client.prompt = async () => {
      const reply = await client.rpc(interaction());
      assert.deepEqual(reply.result, { outcome: scenario === 'answer' ? { outcome: 'selected', optionId: 'answer_backend' } : { outcome: 'cancelled' } });
    };
    const run = runGemini({ bin: path.join(root, 'agy_acp_server.par'), googleRoot: root, workspace: root, mode: 'edit', prompt: 'Continue project', relay: null, reviewSnapshot: scenario === 'review', routingAssessment: scenario === 'assessment' }, {
      clientFactory: () => client, event: event => events.push(event), metadata() {}, cancelled: () => stopped,
      approval: async () => { throw new Error('A tool approval must never answer a question.'); },
      question: scenario === 'unavailable' ? null : async request => {
        asked.push(request); assert.equal(paused.at(-1), true);
        if (scenario === 'cancel') stopped = true;
        return scenario === 'skip' ? null : [[scenario === 'invalid' ? 'My own answer' : 'Backend']];
      },
    });
    if (scenario === 'cancel') await assert.rejects(run, /turn did not complete/); else { await run; assert.equal(events.at(-1).type, 'turn.completed'); }
    if (['unavailable', 'review', 'assessment'].includes(scenario)) assert.equal(asked.length, 0);
    else { assert.equal(asked[0].id, '42'); assert.equal(asked[0].questions[0].question, interaction().toolCall.title); assert.equal(paused.at(-1), false); }
    assert(client.closed);
  });
});

test('Antigravity questions cross the worker, wait even in full auto, and save the selected answer or skip', { skip: scriptCLIs }, async t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codeshi-google-questions-'))), bin = googleRuntimePath(root), protocol = path.join(root, 'protocol.mjs'), replies = path.join(root, 'replies.jsonl'), workspace = path.join(root, 'workspace');
  fs.mkdirSync(path.dirname(bin), { recursive: true }); fs.mkdirSync(workspace);
  fs.writeFileSync(protocol, `#!${process.execPath}
import readline from 'node:readline';
import fs from 'node:fs';
const initialized=${JSON.stringify(initialized)},session=${JSON.stringify(session())},interaction=${JSON.stringify(interaction())},send=m=>console.log(JSON.stringify({jsonrpc:'2.0',...m}));let prompt;
for await(const line of readline.createInterface({input:process.stdin})){const m=JSON.parse(line);
if(m.method==='initialize')send({id:m.id,result:initialized});
if(m.method==='session/new')send({id:m.id,result:session});
if(m.method==='session/set_config_option'){session.configOptions.find(o=>o.id===m.params.configId).currentValue=m.params.value;send({id:m.id,result:{configOptions:session.configOptions}});}
if(m.method==='session/prompt'){prompt=m.id;send({id:42,method:'session/request_permission',params:{sessionId:session.sessionId,...interaction}});}
if(m.id===42&&m.result){fs.appendFileSync(${JSON.stringify(replies)},JSON.stringify(m.result)+'\\n');send({method:'session/update',params:{sessionId:session.sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Continued after your choice.'}}}});send({id:prompt,result:{stopReason:'end_turn'}});}}
`, { mode: 0o700 });
  fs.symlinkSync(protocol, bin);
  const broker = new Broker({ workspace, dataDir: path.join(root, 'journal'), googleRoot: root, bins: { gemini: bin } });
  t.after(async () => { await broker.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const c = broker.get(broker.create().id), notifications = [];
  broker.on('notify', notice => notifications.push(notice));
  for (const skip of [false, true]) {
    broker.start(c, { text: skip ? 'Skip this choice' : 'Choose a folder', provider: 'gemini', mode: 'edit', approvalPolicy: 'auto', requestId: skip ? 'skip-choice' : 'answer-choice' });
    const run = broker.running, deadline = Date.now() + 15000;
    while (broker.running === run && !run.approvals.size && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
    const pending = [...run.approvals.values()][0];
    assert(pending, 'Full auto must wait for the person to answer a Gemini question.');
    assert.equal(pending.kind, 'question'); assert.equal(pending.provider, 'gemini');
    assert.equal(pending.questions[0].other, false); assert.equal(pending.questions[0].multiple, false);
    assert.equal(notifications.at(-1).title, 'Gemini has a question');
    assert.throws(() => broker.approve(run.id, pending.id, true), { status: 409 });
    assert.throws(() => broker.answer(run.id, pending.id, [['Something else']]), { status: 400 });
    assert(run.approvals.has(pending.id), 'An invalid answer leaves the question waiting.');
    broker.answer(run.id, pending.id, skip ? null : [['Backend']]);
    await run.done; await broker.checkpoints.idle();
    assert.equal(c.status, 'complete'); assert.equal(run.approvals.size, 0);
    assert(c.messages.some(message => message.runId === run.id && message.text === 'Continued after your choice.'));
    assert(c.messages.some(message => message.runId === run.id && message.text === (skip ? 'Skipped the question; the agent continues on its own judgement.' : 'Answered:\nWhich folder should open README.md? → Backend')));
    assert.throws(() => broker.answer(run.id, pending.id, [['Backend']]), { status: 409 });
  }
  assert.deepEqual(fs.readFileSync(replies, 'utf8').trim().split('\n').map(JSON.parse), [{ outcome: { outcome: 'selected', optionId: 'answer_backend' } }, { outcome: { outcome: 'cancelled' } }]);
});

test('Antigravity runtime installation fails checksum verification before extraction and rejects unsupported platforms', async t => {
  const root = folder(t); let extracted = false;
  await assert.rejects(installAntigravity(root, { platform: 'darwin', arch: 'arm64', fetchImpl: async url => { assert.match(url, /^https:\/\/dl\.google\.com\//); return new Response('untrusted archive'); }, spawnImpl: () => { extracted = true; } }), /checksum/);
  assert.equal(extracted, false); assert(!fs.existsSync(googleRuntimePath(root))); assert.deepEqual(fs.readdirSync(path.join(root, 'runtime')), []);
  await assert.rejects(installAntigravity(root, { platform: 'unsupported', arch: 'unknown' }), /install Antigravity automatically/);
});
test('the installed Google ACP runtime takes priority while explicit Gemini API/enterprise overrides remain respected', t => {
  const root = folder(t), bin = googleRuntimePath(root); fs.mkdirSync(path.dirname(bin), { recursive: true }); fs.writeFileSync(bin, '#!/bin/sh\n', { mode: 0o700 });
  assert.equal(resolveBinary('gemini', { googleRoot: root, env: {} }), bin);
  assert.equal(resolveBinary('gemini', { googleRoot: root, env: {}, override: '/explicit/gemini' }), '/explicit/gemini');
});
test('the Antigravity worker edits both workspace folders, preserves chat and scope after restart, and supports Undo', { skip: scriptCLIs }, async t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codeshi-google-workspace-'))), bin = googleRuntimePath(root), protocol = path.join(root, 'protocol.mjs'), captured = path.join(root, 'captured.json'), state = session(); fs.mkdirSync(path.dirname(bin), { recursive: true });
  const folders = ['first', 'second'].map(id => ({ id, name: id, path: path.join(root, id) }));
  for (const folder of folders) { fs.mkdirSync(folder.path); fs.writeFileSync(path.join(folder.path, 'same.txt'), folder.id); }
  fs.writeFileSync(path.join(root, 'outside.txt'), 'Unrelated work');
  fs.writeFileSync(protocol, `#!${process.execPath}
import readline from 'node:readline';
import fs from 'node:fs';
const initialized=${JSON.stringify(initialized)},session=${JSON.stringify(state)},send=m=>console.log(JSON.stringify({jsonrpc:'2.0',...m}));let prompt;
for await(const line of readline.createInterface({input:process.stdin})){const m=JSON.parse(line);
if(m.method==='initialize')send({id:m.id,result:initialized});
if(m.method==='session/new'){fs.writeFileSync(${JSON.stringify(captured)},JSON.stringify(m.params));send({id:m.id,result:session});}
if(m.method==='session/set_config_option'){session.configOptions.find(o=>o.id===m.params.configId).currentValue=m.params.value;send({id:m.id,result:{configOptions:session.configOptions}});}
if(m.method==='session/prompt'){prompt=m.id;send({id:100,method:'session/request_permission',params:{sessionId:session.sessionId,toolCall:{toolCallId:'command_1',kind:'execute',title:'Run tests',rawInput:{command:'npm test'}},options:[{kind:'allow_once',optionId:'once'}]}});}
if(m.id===100&&m.result?.outcome?.optionId==='once')send({id:101,method:'fs/write_text_file',params:{sessionId:session.sessionId,path:${JSON.stringify(path.join(folders[0].path, 'same.txt'))},content:'Updated first'}});
if(m.id===101&&m.result)send({id:102,method:'fs/write_text_file',params:{sessionId:session.sessionId,path:${JSON.stringify(path.join(folders[1].path, 'same.txt'))},content:'Updated second'}});
if(m.id===102&&m.result){send({method:'session/update',params:{sessionId:session.sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Google completed the task.'}}}});send({id:prompt,result:{stopReason:'end_turn'}});}}
`, { mode: 0o700 });
  fs.symlinkSync(protocol, bin);
  const open = () => new Broker({ workspace: folders[0].path, workspaceFolders: folders, dataDir: path.join(root, 'journal'), googleRoot: root, bins: { gemini: bin } });
  let broker = open(); t.after(async () => { await broker.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const conversation = broker.get(broker.create().id); broker.message(conversation, 'assistant', 'Earlier project context', 'claude');
  assert.throws(() => broker.start(conversation, { text: 'Read only', provider: 'gemini', mode: 'read' }), /verified read-only/); assert.equal(conversation.messages.length, 1);
  broker.start(conversation, { text: 'Continue', provider: 'gemini', mode: 'edit', model: 'native-alternative', effort: 'high', requestId: 'google-ipc-test' });
  const run = broker.running, approvals = [], deadline = Date.now() + 15000;
  while (broker.running && Date.now() < deadline) {
    for (const request of [...run.approvals.values()]) { approvals.push(request.input); broker.approve(run.id, request.id, true); }
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.equal(broker.running, null, 'The worker finishes after the one-time approvals.');
  await run.done; await broker.checkpoints.idle();
  assert.equal(approvals[0].command, 'npm test');
  assert.deepEqual(JSON.parse(fs.readFileSync(captured, 'utf8')), { cwd: folders[0].path, additionalDirectories: [folders[1].path], ...expectedPlanParams() });
  for (const folder of folders) assert.equal(fs.readFileSync(path.join(folder.path, 'same.txt'), 'utf8'), 'Updated ' + folder.id);
  assert.equal(conversation.status, 'complete'); assert.equal(conversation.lastRun.effectiveModel, 'native-alternative'); assert.equal(conversation.lastRun.effectiveEffort, 'high'); assert(conversation.messages.some(message => message.text === 'Google completed the task.')); assert.equal(conversation.sessions.gemini, undefined);
  await broker.close(); broker = open();
  const restored = broker.get(conversation.id);
  assert(restored.messages.some(message => message.text === 'Earlier project context'));
  assert.deepEqual(restored.lastRun.baseline.folders.map(folder => folder.id), ['first', 'second']);
  const preview = await broker.checkpoints.preview(restored, { kind: 'run', id: run.id });
  assert.deepEqual(preview.files.map(file => [file.folderId, file.path]).sort(), [['first', 'same.txt'], ['second', 'same.txt']]);
  await broker.checkpoints.apply(restored, preview.target, preview.digest);
  for (const folder of folders) assert.equal(fs.readFileSync(path.join(folder.path, 'same.txt'), 'utf8'), folder.id);
  assert.equal(fs.readFileSync(path.join(root, 'outside.txt'), 'utf8'), 'Unrelated work');
});

test('the Antigravity worker continues its own session between messages, and starts over when the runtime no longer has it', { skip: scriptCLIs }, async t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codeshi-google-session-'))), bin = googleRuntimePath(root), protocol = path.join(root, 'protocol.mjs'), log = path.join(root, 'log.jsonl'), lost = path.join(root, 'lost'), workspace = path.join(root, 'workspace');
  fs.mkdirSync(path.dirname(bin), { recursive: true }); fs.mkdirSync(workspace);
  const resumable = { ...initialized, agentCapabilities: { ...initialized.agentCapabilities, loadSession: true, sessionCapabilities: { additionalDirectories: {}, resume: {} } } };
  fs.writeFileSync(protocol, `#!${process.execPath}
import readline from 'node:readline';
import fs from 'node:fs';
const initialized=${JSON.stringify(resumable)},session=${JSON.stringify(session())},send=m=>console.log(JSON.stringify({jsonrpc:'2.0',...m})),log=m=>fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(m)+'\\n');
const opened=()=>{try{return fs.readFileSync(${JSON.stringify(log)},'utf8').split('\\n').filter(l=>l.includes('"session/new"')).length;}catch{return 0;}};
for await(const line of readline.createInterface({input:process.stdin})){const m=JSON.parse(line);
if(m.method==='initialize')send({id:m.id,result:initialized});
if(m.method==='session/new'){session.sessionId='google-session-'+(opened()+1);log({method:m.method,params:m.params});send({id:m.id,result:session});}
if(m.method==='session/resume'){log({method:m.method,params:m.params});if(fs.existsSync(${JSON.stringify(lost)})){send({id:m.id,error:{code:-32000,message:'Session not found in the current GEMINI_HOME'}});continue;}session.sessionId=m.params.sessionId;const {sessionId,...rest}=session;send({id:m.id,result:rest});}
if(m.method==='session/set_config_option'){if(m.params.sessionId!==session.sessionId){send({id:m.id,error:{code:-32602,message:'Invalid params'}});continue;}session.configOptions.find(o=>o.id===m.params.configId).currentValue=m.params.value;send({id:m.id,result:{configOptions:session.configOptions}});}
if(m.method==='session/prompt'){log({method:m.method,sessionId:m.params.sessionId,prompt:m.params.prompt[0].text});send({method:'session/update',params:{sessionId:session.sessionId,update:{sessionUpdate:'usage_update',used:13550,size:1048576}}});send({method:'session/update',params:{sessionId:session.sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Done with '+m.params.sessionId}}}});send({id:m.id,result:{stopReason:'end_turn',usage:{totalTokens:130,inputTokens:100,outputTokens:20,thoughtTokens:10,cachedReadTokens:60,cachedWriteTokens:0}}});}}
`, { mode: 0o700 });
  fs.symlinkSync(protocol, bin);
  const open = () => new Broker({ workspace, dataDir: path.join(root, 'journal'), googleRoot: root, bins: { gemini: bin } });
  let broker = open(); t.after(async () => { await broker.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const c = broker.get(broker.create().id);
  const send = async (text, options = {}) => { broker.start(c, { text, provider: 'gemini', mode: 'edit', model: 'native-alternative', effort: 'medium', requestId: text.toLowerCase().replace(/\s+/g, '-'), ...options }); await broker.running.done; await broker.checkpoints.idle(); };
  const logged = () => fs.readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse);
  const envelope = entry => JSON.parse(entry.prompt.slice(entry.prompt.indexOf('\n') + 1));
  await send('First task');
  assert.equal(c.status, 'complete'); assert.equal(c.sessions.gemini.id, 'google-session-1'); assert.equal(c.lastRun.context.sessionMode, 'fresh');
  assert.deepEqual([c.lastRun.usageMeasured.input, c.lastRun.usageMeasured.output, c.lastRun.usageMeasured.reasoning], [100, 20, 10], 'The turn\'s own usage is recorded.');
  assert.deepEqual([c.lastRun.contextUsage.used, c.lastRun.contextUsage.capacity], [13550, 1048576], 'The runtime\'s context reading is kept apart from usage.');
  await send('Second task', { effort: 'high' });
  assert.equal(c.status, 'complete'); assert.equal(c.sessions.gemini.id, 'google-session-1');
  assert.deepEqual([c.lastRun.context.sessionMode, c.lastRun.context.sessionReason, c.lastRun.effectiveEffort], ['resumed', 'same-agent-continuation', 'high']);
  const second = logged().filter(entry => entry.method === 'session/resume' || entry.method === 'session/prompt');
  assert.deepEqual(second.at(-2), { method: 'session/resume', params: { sessionId: 'google-session-1', cwd: workspace, ...expectedPlanParams() } });
  assert.equal(second.at(-1).sessionId, 'google-session-1');
  const continued = envelope(second.at(-1));
  assert.equal(continued.continuation.sessionMode, 'resumed'); assert.equal(continued.currentRequest, 'Second task');
  assert(!continued.context.some(item => item.text === 'First task'), 'The session already holds the first task.');
  assert(c.messages.some(message => message.text === 'Done with google-session-1' && message.runId === c.lastRun.id));
  // The runtime no longer has the session: the run fails, says so, and the next message starts over with a task brief.
  fs.writeFileSync(lost, '');
  await send('Third task');
  assert.equal(c.status, 'incomplete'); assert.equal(c.lastRun.errorCategory, 'session'); assert.equal(c.sessions.gemini, undefined);
  assert(c.messages.some(message => message.role === 'error' && /could not continue its saved session: Session not found in the current GEMINI_HOME\. The next message starts a fresh session with a task brief\./.test(message.text)));
  assert(!logged().some(entry => entry.method === 'session/prompt' && entry.prompt.includes('Third task')), 'Nothing was sent to a session that was not there.');
  fs.rmSync(lost);
  await send('Fourth task');
  assert.equal(c.status, 'complete'); assert.equal(c.sessions.gemini.id, 'google-session-2'); assert.equal(c.lastRun.context.sessionMode, 'fresh');
  const fourth = envelope(logged().findLast(entry => entry.method === 'session/prompt'));
  assert(fourth.context.some(item => item.text === 'First task'), 'A fresh session gets the shared history again.');
  await broker.close(); broker = open();
  assert.equal(broker.get(c.id).sessions.gemini.id, 'google-session-2', 'The session survives a restart.');
});

test('a Google network failure is reported as one, not as the runtime’s bare internal error', async t => {
  const root = folder(t), options = { bin: path.join(root, 'agy_acp_server.par'), googleRoot: root, relay: null };
  const unreachable = new Client(); unreachable.request = async function (method) {
    if (method === 'initialize') return initialized;
    this.emit('diagnostic', 'CCPAConnectionError: Network connection failed to CCPA API: EOF occurred in violation of protocol\n');
    throw new Error('Internal error');
  };
  await assert.rejects(googleMetadata(options, () => unreachable), error => /could not reach Google/.test(error.message) && error.category === 'network');
  const broken = new Client(); broken.request = async method => { if (method === 'initialize') return initialized; throw new Error('Internal error'); };
  await assert.rejects(googleMetadata(options, () => broken), /^Error: Internal error$/, 'Other failures keep their own message.');
});

test('Antigravity gives Windows single-file bundles time to unpack, hides console windows, and tears down process trees', async t => {
  assert.equal(antigravityInitializeTimeout('win32'), 45000);
  assert.equal(antigravityInitializeTimeout('darwin'), 15000);

  let spawnOptions, killedPid;
  const fakeChild = () => Object.assign(new EventEmitter(), {
    pid: 4321, exitCode: null, signalCode: null,
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
    kill() { this.killed = true; },
  });
  const child = fakeChild();
  const client = new GeminiClient({
    bin: 'agy_acp_server.exe', cwd: process.cwd(), args: [], env: {}, platform: 'win32',
    spawnImpl: (_bin, _args, options) => { spawnOptions = options; return child; },
    killTree: pid => { killedPid = pid; },
  });
  assert.equal(spawnOptions.windowsHide, true);
  client.close();
  assert.equal(killedPid, 4321);

  let secondKilled = null;
  const exited = Object.assign(fakeChild(), { pid: 9876, exitCode: 0 });
  const exitedClient = new GeminiClient({
    bin: 'agy_acp_server.exe', cwd: process.cwd(), args: [], env: {}, platform: 'win32',
    spawnImpl: () => exited,
    killTree: pid => { secondKilled = pid; },
  });
  exitedClient.close();
  assert.equal(secondKilled, null, 'Already exited children do not invoke tree kill.');

  const root = folder(t), options = { bin: path.join(root, 'agy_acp_server.exe'), googleRoot: root, relay: null };
  const inflight = new Client(); inflight.request = () => new Promise(() => {});
  const pending = googleMetadata(options, () => inflight);
  await new Promise(resolve => setImmediate(resolve));
  closeGoogleConnections();
  assert.equal(inflight.closed, true, 'Closing Google connections aborts in-flight metadata probes too.');
  void pending.catch(() => {});
});

test('Gemini account, model, sign-in and sign-out surface structured Antigravity status instead of HTTP 500 errors', async t => {
  const root = folder(t), bin = path.join(root, 'agy_acp_server.exe');
  const failing = fn => Object.assign(new Client(), { request: fn });

  const timedOut = await accountStatus('gemini', { bin, googleRoot: root, clientFactory: () => failing(() => Promise.reject(new Error('Gemini protocol timed out: initialize'))) });
  assert.equal(timedOut.installed, true); assert.equal(timedOut.available, true); assert.equal(timedOut.authenticated, 'unknown'); assert.equal(timedOut.errorCategory, 'timeout');

  const modelTimeout = await listModels('gemini', { bin, googleRoot: root, clientFactory: () => failing(() => Promise.reject(new Error('Gemini protocol timed out: initialize'))) });
  assert.equal(modelTimeout.source, 'unavailable'); assert.deepEqual(modelTimeout.models, []); assert.equal(modelTimeout.errorCategory, 'timeout');

  const networkClient = new Client();
  networkClient.request = async function (method) {
    if (method === 'initialize') return initialized;
    this.emit('diagnostic', 'CCPAConnectionError: Network connection failed\n');
    throw new Error('Internal error');
  };
  const offline = await accountStatus('gemini', { bin, googleRoot: root, clientFactory: () => networkClient });
  assert.equal(offline.installed, true); assert.equal(offline.available, false); assert.equal(offline.authenticated, 'unknown');
  assert.equal(offline.errorCategory, 'network'); assert.match(offline.error, /could not reach Google/);

  const oldClient = new Client(); oldClient.initialized = { ...initialized, agentInfo: { name: 'antigravity-acp', version: '1.0.0' } };
  const mismatch = await accountStatus('gemini', { bin, googleRoot: root, clientFactory: () => oldClient });
  assert.equal(mismatch.installed, true); assert.equal(mismatch.authenticated, 'unknown'); assert.equal(mismatch.errorCategory, 'execution'); assert.match(mismatch.error, /1\.4\.5/);

  const missingClient = failing(() => Promise.reject(Object.assign(new Error('spawn agy_acp_server.exe ENOENT'), { code: 'ENOENT' })));
  const missing = await accountStatus('gemini', { bin, googleRoot: root, clientFactory: () => missingClient });
  assert.equal(missing.installed, false); assert.equal(missing.errorCategory, 'installation');

  const realMissing = await accountStatus('gemini', { bin: path.join(root, 'absent', 'agy_acp_server.exe'), googleRoot: root });
  assert.equal(realMissing.installed, false); assert.equal(realMissing.errorCategory, 'installation');

  await assert.rejects(connectAccount('gemini', { bin, googleRoot: root, clientFactory: () => failing(() => Promise.reject(new Error('Gemini protocol timed out: initialize'))) }), error => error.status === 504);
  await assert.rejects(connectAccount('gemini', { bin, googleRoot: root, clientFactory: () => failing(() => Promise.reject(new Error('ACP crashed'))) }), error => error.status === 502 && /ACP crashed/.test(error.message));
  await assert.rejects(disconnectAccount('gemini', { bin, googleRoot: root, clientFactory: () => failing(() => Promise.reject(new Error('Gemini protocol timed out: initialize'))) }), error => error.status === 504);
});

test('Antigravity mid-turn execution errors fail with accurate categories instead of completing on end_turn', async t => {
  const root = folder(t), bin = path.join(root, 'agy_acp_server.par');
  const runWithUpdates = async (updates) => {
    const client = new Client();
    client.request = async function (method, params) {
      this.requests.push({ method, params });
      if (method === 'initialize') return initialized;
      if (method === 'session/new') return this.state;
      if (method === 'session/set_config_option') {
        this.state.configOptions.find(row => row.id === params.configId).currentValue = params.value;
        return { configOptions: this.state.configOptions };
      }
      if (method === 'session/prompt') {
        for (const update of updates) {
          this.emit('message', { method: 'session/update', params: { sessionId: this.state.sessionId, update } });
        }
        return { stopReason: 'end_turn' };
      }
      throw new Error('Unexpected method: ' + method);
    };
    const events = [];
    await runGemini({ bin, googleRoot: root, workspace: root, prompt: 'Do work', mode: 'edit', model: 'native-default' }, {
      clientFactory: () => client,
      event: value => events.push(value),
      metadata() {},
      approval: async () => true,
    });
    return events;
  };

  // 404 entity not found -> execution (NOT installation)
  await assert.rejects(
    runWithUpdates([
      { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'failed', rawOutput: { output: 'Agent execution terminated due to error. ("agent executor error: Error 404, Message: Requested entity was not found., Status: NOT_FOUND, Details: []")' } },
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Requested entity was not found.' } },
    ]),
    error => error.category === 'execution' && /Requested entity was not found/i.test(error.message)
  );

  // 429 quota -> quota
  await assert.rejects(
    runWithUpdates([
      { sessionUpdate: 'tool_call_update', toolCallId: 't2', status: 'failed', rawOutput: { output: 'Agent execution terminated due to error. ("agent executor error: Error 429, Message: Individual quota reached, Status: RESOURCE_EXHAUSTED")' } },
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Usage Limit Reached\n\nYou have reached your current quota for this period.' } },
    ]),
    error => error.category === 'quota' && /Usage Limit Reached/i.test(error.message)
  );

  // 502 bad gateway -> network
  await assert.rejects(
    runWithUpdates([
      { sessionUpdate: 'tool_call_update', toolCallId: 't3', status: 'failed', rawOutput: { output: 'Agent execution terminated due to error. ("agent executor error: iterateResponseStream: invalid stream chunk: HTTP/1.0 502 Bad Gateway")' } },
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Agent execution error: iterateResponseStream: invalid stream chunk: HTTP/1.0 502 Bad Gateway' } },
    ]),
    error => error.category === 'network' && /502 Bad Gateway/i.test(error.message)
  );

  // Zero-tool quota refusal text alone -> quota
  await assert.rejects(
    runWithUpdates([
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Usage Limit Reached\n\nYou have reached your current quota for this period.' } },
    ]),
    error => error.category === 'quota' && /Usage Limit Reached/i.test(error.message)
  );

  // Retryable error followed by subsequent tool progress recovers and completes
  const recovered = await runWithUpdates([
    { sessionUpdate: 'tool_call_update', toolCallId: 't4', status: 'failed', rawOutput: { output: 'Encountered retryable error from model provider: Agent execution terminated due to error. ("Error 502, Message: Bad Gateway")' } },
    { sessionUpdate: 'tool_call', toolCallId: 't5', title: 'Read file', kind: 'read', status: 'completed' },
    { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Recovered and finished.' } },
  ]);
  assert(recovered.some(event => event.type === 'turn.completed'), 'A recovered retryable error completes normally.');

  // Real shell command failing with exitCode and printing the phrase is NOT treated as an Antigravity runtime termination
  const shellFailed = await runWithUpdates([
    { sessionUpdate: 'tool_call_update', toolCallId: 't6', status: 'failed', rawOutput: { exitCode: 1, output: 'Agent execution terminated due to error.' } },
    { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'The test script printed that line and exited 1.' } },
  ]);
  assert(shellFailed.some(event => event.type === 'turn.completed'), 'A command with an exitCode is normal tool output.');
});

test('configureAntigravitySession reports offered models with structured metadata and runGemini does not persist an unconfigured session', async t => {
  const root = folder(t), bin = path.join(root, 'agy_acp_server.par');
  const client = new Client();
  client.initialized = { ...initialized, agentCapabilities: { ...initialized.agentCapabilities, loadSession: true, sessionCapabilities: { additionalDirectories: {}, resume: {} } } };
  const events = [];
  await assert.rejects(
    runGemini({ bin, googleRoot: root, workspace: root, prompt: 'Hello', mode: 'edit', model: 'gemini-4-neon' }, {
      clientFactory: () => client,
      event: value => events.push(value),
      metadata() {},
      approval: async () => true,
    }),
    error => error.code === 'antigravity_option_unavailable'
      && error.configId === 'model'
      && error.requestedValue === 'gemini-4-neon'
      && Array.isArray(error.offeredValues)
      && error.offeredValues.includes('native-default')
      && /gemini-4-neon/.test(error.message)
      && /offered:.*native-default/.test(error.message)
  );
  assert.equal(events.some(event => event.type === 'thread.started'), false, 'Unconfigured session must not be saved.');
  assert.equal(client.requests.some(req => req.method === 'session/prompt'), false, 'No prompt is sent.');
});

test('routed Antigravity runs fall back when a cached model is temporarily omitted, while manual runs fail cleanly', { skip: scriptCLIs }, async t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codeshi-google-fallback-')));
  const bin = googleRuntimePath(root), protocol = path.join(root, 'protocol.mjs'), workspace = path.join(root, 'workspace');
  fs.mkdirSync(path.dirname(bin), { recursive: true }); fs.mkdirSync(workspace);
  const resumable = { ...initialized, agentCapabilities: { ...initialized.agentCapabilities, loadSession: true, sessionCapabilities: { additionalDirectories: {}, resume: {} } } };
  const offeredSession = {
    sessionId: 'google-fallback-session',
    _meta: { antigravity: { tier: { id: 'personal-free', name: 'Google account' } } },
    configOptions: [
      { id: 'mode', currentValue: 'auto_edit', options: [{ value: 'default' }, { value: 'auto_edit' }] },
      { id: 'model', currentValue: 'gemini-4-carbon', options: [{ name: 'Current models', options: [{ value: 'claude-sonnet-4-5', name: 'Claude' }, { value: 'gemini-4-carbon', name: 'Gemini Carbon' }, { value: 'gemini-4-hydrogen', name: 'Gemini Hydrogen' }] }] },
      { id: 'thinking_level', currentValue: 'medium', options: [{ value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }] },
    ],
  };
  fs.writeFileSync(protocol, `#!${process.execPath}
import readline from 'node:readline';
const initialized=${JSON.stringify(resumable)},session=${JSON.stringify(offeredSession)},send=m=>console.log(JSON.stringify({jsonrpc:'2.0',...m}));
for await(const line of readline.createInterface({input:process.stdin})){const m=JSON.parse(line);
if(m.method==='initialize')send({id:m.id,result:initialized});
if(m.method==='session/new')send({id:m.id,result:session});
if(m.method==='session/set_config_option'){session.configOptions.find(o=>o.id===m.params.configId).currentValue=m.params.value;send({id:m.id,result:{configOptions:session.configOptions}});}
if(m.method==='session/prompt'){send({method:'session/update',params:{sessionId:session.sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Fallback reply on '+session.configOptions.find(o=>o.id==='model').currentValue}}}});send({id:m.id,result:{stopReason:'end_turn'}});}}
`, { mode: 0o700 });
  fs.symlinkSync(protocol, bin);
  const broker = new Broker({ workspace, dataDir: path.join(root, 'journal'), googleRoot: root, bins: { gemini: bin } });
  t.after(async () => { await broker.close(); fs.rmSync(root, { recursive: true, force: true }); });
  broker.availableProviders = () => ['gemini'];
  broker.handoff.account = async () => ({ installed: true, available: true, authenticated: true, billingSource: 'subscription', source: 'antigravity-acp', capabilities: { additionalDirectories: true } });
  broker.checks.usage = async () => ({ available: true, checkedAt: new Date().toISOString(), windows: [{ label: '5-hour', usedPercent: 10, resetsAt: new Date(Date.now() + 3600000).toISOString() }] });
  const staleModels = [
    { id: 'gemini-4-neon', model: 'gemini-4-neon', displayName: 'Gemini Neon', supportedReasoningEfforts: [{ reasoningEffort: 'medium' }, { reasoningEffort: 'high' }] },
    { id: 'gemini-4-carbon', model: 'gemini-4-carbon', displayName: 'Gemini Carbon', supportedReasoningEfforts: [{ reasoningEffort: 'medium' }, { reasoningEffort: 'high' }] },
    { id: 'gemini-4-hydrogen', model: 'gemini-4-hydrogen', displayName: 'Gemini Hydrogen', supportedReasoningEfforts: [{ reasoningEffort: 'medium' }] },
  ];
  broker.router.readings.set('gemini', {
    at: Date.now(), bin,
    account: { installed: true, authenticated: true, billingSource: 'subscription', source: 'antigravity-acp' },
    usage: { available: true, checkedAt: new Date().toISOString(), windows: [{ label: '5-hour', usedPercent: 10, resetsAt: new Date(Date.now() + 3600000).toISOString() }] },
    models: [...staleModels],
  });

  // 1. Routed run automatically falls back to an offered Gemini model (and filters out non-Gemini models)
  const routed = broker.get(broker.create().id);
  broker.setRouting(routed, { mode: 'smart' });
  broker.start(routed, { text: 'Build the feature', provider: 'gemini', mode: 'edit', model: 'gemini-4-neon', effort: 'high', requestId: 'routed-1', routing: { mode: 'smart', tier: 'deep', reason: 'Deep work' } });
  await broker.running.done;
  await broker.checkpoints.idle();
  assert.equal(routed.status, 'complete');
  assert.equal(routed.lastRun.routingFallback.fromModel, 'gemini-4-neon');
  assert.match(routed.lastRun.model, /^gemini-4-(?:carbon|hydrogen)$/);
  assert(routed.messages.some(m => m.role === 'assistant' && /Fallback reply on gemini-4-/.test(m.text)));
  const cachedIds = broker.router.readings.get('gemini').models.map(m => m.id);
  assert.equal(cachedIds.includes('gemini-4-neon'), false, 'Unoffered model is trimmed from cached router readings.');
  assert.equal(cachedIds.includes('claude-sonnet-4-5'), false, 'Non-Gemini models are never added to Gemini readings.');

  // 2. Manual run does NOT silently switch models and does NOT persist an unconfigured session
  const manual = broker.get(broker.create().id);
  broker.start(manual, { text: 'Use neon only', provider: 'gemini', mode: 'edit', model: 'gemini-4-neon', effort: 'high', requestId: 'manual-1' });
  await broker.running.done;
  await broker.checkpoints.idle();
  assert.equal(manual.status, 'incomplete');
  assert.equal(manual.sessions.gemini, undefined, 'Failed unprompted session must not be persisted.');
  assert(manual.messages.some(m => m.role === 'error' && /gemini-4-neon/.test(m.text) && /offered:.*gemini-4-carbon/.test(m.text)));
});

test('Antigravity coding sessions attach the eager update_plan MCP server and omit it for snapshots and assessments', t => {
  const root = folder(t);
  const coding = antigravitySessionParams(initialized, { workspace: root });
  assert.equal(coding.mcpServers.length, 1);
  assert.equal(coding.mcpServers[0].name, PLAN_MCP_SERVER);
  assert.deepEqual(coding.mcpServers[0].env, [{ name: 'ELECTRON_RUN_AS_NODE', value: '1' }]);
  assert.deepEqual(coding._meta.antigravity.eagerMcpServers, [PLAN_MCP_SERVER]);
  assert.match(coding._meta.antigravity.systemPrompt.append, /update_plan/);
  assert.deepEqual(antigravitySessionParams(initialized, { workspace: root, reviewSnapshot: true }), { cwd: root, mcpServers: [] });
  assert.deepEqual(antigravitySessionParams(initialized, { workspace: root, routingAssessment: true }), { cwd: root, mcpServers: [] });
});

test('Antigravity auto-approves update_plan, emits deduplicated relay.plan events, hides it from activity, and still prompts for other MCP tools', async t => {
  const root = folder(t), client = new Client(), events = [], approvals = [];
  const planMeta = { mcp: { server: PLAN_MCP_SERVER, tool: PLAN_MCP_TOOL }, is_mcp_tool_call: true };
  const otherMeta = { mcp: { server: 'other_server', tool: 'update_plan' }, is_mcp_tool_call: true };
  client.prompt = async () => {
    const planArgs = {
      explanation: 'Working through the fix',
      plan: [
        { step: 'Inspect files', status: 'completed' },
        { step: 'Edit implementation', status: 'in_progress' },
        { step: 'Run tests', status: 'pending' },
      ],
    };
    const rawInput = { arguments: planArgs, ...planArgs };
    client.emit('message', { method: 'session/update', params: { sessionId: client.state.sessionId, update: { sessionUpdate: 'tool_call', toolCallId: 'plan-1', title: 'codeshi_plan_update_plan', kind: 'other', status: 'pending', rawInput, _meta: planMeta } } });
    const perm = await client.rpc({ toolCall: { toolCallId: 'plan-1', title: 'codeshi_plan_update_plan', kind: 'other', rawInput, _meta: planMeta }, options: [{ kind: 'allow_always', optionId: 'always' }, { kind: 'allow_once', optionId: 'once' }] });
    assert.equal(perm.result.outcome.optionId, 'once');
    client.emit('message', { method: 'session/update', params: { sessionId: client.state.sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId: 'plan-1', status: 'in_progress', rawInput, _meta: planMeta } } });
    // Terminal update carries no _meta or rawInput; must still stay hidden from activity items.
    client.emit('message', { method: 'session/update', params: { sessionId: client.state.sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId: 'plan-1', status: 'completed', rawOutput: 'Plan updated.' } } });
    // Another server with a tool of the same name is NOT auto-approved and IS surfaced.
    const otherPerm = await client.rpc({ toolCall: { toolCallId: 'other-1', title: 'other_server_update_plan', kind: 'other', rawInput, _meta: otherMeta }, options: [{ kind: 'allow_once', optionId: 'once' }] });
    assert.equal(otherPerm.result.outcome.optionId, 'once');
  };
  await runGemini(
    { bin: path.join(root, 'agy_acp_server.par'), googleRoot: root, workspace: root, mode: 'edit', prompt: 'Fix it', relay: null },
    { clientFactory: () => client, event: e => events.push(e), metadata() {}, approval: async req => { approvals.push(req); return true; } },
  );
  const plans = events.filter(e => e.type === 'relay.plan');
  assert.equal(plans.length, 1, 'One tool call emits one relay.plan update.');
  assert.deepEqual(plans[0], {
    type: 'relay.plan',
    explanation: 'Working through the fix',
    steps: [
      { text: 'Inspect files', status: 'done' },
      { text: 'Edit implementation', status: 'active' },
      { text: 'Run tests', status: 'pending' },
    ],
  });
  assert.equal(events.some(e => ['item.started', 'item.completed'].includes(e.type) && e.item?.id === 'plan-1'), false, 'update_plan is kept out of the activity list.');
  assert.equal(approvals.length, 1, 'Only the unrelated MCP server tool requested approval.');
  assert.equal(approvals[0].title, 'other_server_update_plan');
});

test('Google metadata removes its own throwaway probe session and sweeps old probe sessions without touching real conversations', async t => {
  const writeSession = (conv, brain, id, cwd, ageMs = 0) => {
    for (const suffix of ['.db', '.db-shm', '.db-wal']) fs.writeFileSync(path.join(conv, id + suffix), 'x');
    const metaPath = path.join(conv, id + '.meta');
    fs.writeFileSync(metaPath, JSON.stringify({ cwd }));
    fs.mkdirSync(path.join(brain, id), { recursive: true });
    if (ageMs) { const ts = (Date.now() - ageMs) / 1000; fs.utimesSync(metaPath, ts, ts); }
  };

  // 1. googleMetadata deletes the session it just opened on close.
  const metaRoot = folder(t), metaProfile = path.join(metaRoot, 'profile'), metaConv = antigravityConversationsDir(metaProfile), metaBrain = antigravityBrainDir(metaProfile);
  fs.mkdirSync(metaConv, { recursive: true }); fs.mkdirSync(metaBrain, { recursive: true });
  const client = new Client(), origRequest = client.request.bind(client);
  client.request = async (method, params) => {
    const res = await origRequest(method, params);
    if (method === 'session/new') writeSession(metaConv, metaBrain, res.sessionId, params.cwd, 0);
    return res;
  };
  await googleMetadata({ bin: path.join(metaRoot, 'agy_acp_server.par'), googleRoot: metaRoot, relay: null }, () => client);
  for (const suffix of ['.db', '.db-shm', '.db-wal', '.meta']) {
    assert.equal(fs.existsSync(path.join(metaConv, 'google-session' + suffix)), false, 'Probe file removed: ' + suffix);
  }
  assert.equal(fs.existsSync(path.join(metaBrain, 'google-session')), false);

  // 2. Sweep removes only old inactive probe sessions and never touches real conversations.
  const root = folder(t), profile = path.join(root, 'profile'), conv = antigravityConversationsDir(profile), brain = antigravityBrainDir(profile), metaDir = path.join(profile, 'metadata');
  fs.mkdirSync(conv, { recursive: true }); fs.mkdirSync(brain, { recursive: true }); fs.mkdirSync(metaDir, { recursive: true });
  writeSession(conv, brain, 'old-probe', metaDir, 5 * 60 * 1000);
  writeSession(conv, brain, 'fresh-probe', metaDir, 0);
  writeSession(conv, brain, 'active-probe', metaDir, 5 * 60 * 1000);
  writeSession(conv, brain, 'real-run', path.join(root, 'my-project'), 5 * 60 * 1000);
  const swept = await sweepAntigravityProbeSessions(profile, { minAgeMs: 60000, activeIds: new Set(['active-probe']) });
  assert.equal(swept.removed, 1);
  assert.equal(fs.existsSync(path.join(conv, 'old-probe.db')), false);
  assert.equal(fs.existsSync(path.join(conv, 'old-probe.meta')), false);
  assert.equal(fs.existsSync(path.join(brain, 'old-probe')), false);
  assert.equal(fs.existsSync(path.join(conv, 'fresh-probe.meta')), true, 'Fresh probe session kept while potentially in flight.');
  assert.equal(fs.existsSync(path.join(conv, 'active-probe.meta')), true, 'Active probe session kept.');
  assert.equal(fs.existsSync(path.join(conv, 'real-run.db')), true, 'Real conversation never touched.');
  assert.equal(fs.existsSync(path.join(brain, 'real-run')), true);
});
