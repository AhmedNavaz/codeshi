import { claudeRequestContext } from './context-state.mjs';
import { googleQuota } from './antigravity-usage.mjs';
import { isAntigravityACP, googleMetadata, connectGoogle, disconnectGoogle, closeGoogleConnections } from './antigravity.mjs';
import { geminiSetup, isAgy, agyUnsupported } from './gemini.mjs';
import { spawn, spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { probeCli } from './cli-probe.mjs';
import { resolveBinary, withBinaryPath } from './resolve-binary.mjs';
import { localEndpoint, verifyLocalModel } from './local-models.mjs';
import { claudeQuestions, claudeAnswers, codexQuestions, codexAnswers } from './agent-questions.mjs';
import { isToolApproval, toolApprovalRequest, toolApprovalAnswer, isToolApprovalQuestion, toolQuestionRequest, toolQuestionAnswer, permissionsRequest, permissionsAnswer, elicitationQuestions, elicitationCancelled, cannotShow, toolCallOutcome } from './codex-requests.mjs';
import { claudePlanName, readClaudeProfile } from './claude-plan.mjs';
import { accountEnvironment, googleProfileRoot } from './account-environment.mjs';
import { identityOf } from './account-registry.mjs';

export function classifyError(error) {
  const text = typeof error === 'string' ? error : `${error?.code || ''} ${error?.message || ''} ${JSON.stringify(error?.data || error || {})}`;
  if (/usage.?limit|rate.?limit|hit.*limit|limit.*reset|out of.*usage|quota|429|credits?.*(?:exhaust|deplet)|UsageLimitExceeded|RESOURCE_EXHAUSTED/i.test(text)) return 'quota';
  if (/unauth|not.?logged|login|sign.?in|authenticat|401|invalid.?api.?key/i.test(text)) return 'authentication';
  if (/ENOENT|not found|not installed|could not be found|Cannot find package/i.test(text)) return 'installation';
  if (/permission|approv|denied|sandbox|EACCES|EPERM/i.test(text)) return 'permission';
  if (/abort|cancel|stopped|interrupt/i.test(text)) return 'interrupted';
  if (/timed? out|ETIMEDOUT/i.test(text)) return 'timeout';
  if (/protocol|JSON|without complet|oversized|invalid.*event|unexpected.*event/i.test(text)) return 'protocol';
  return 'execution';
}
export function capabilities(provider, transport = 'auto') {
  const native = transport !== 'cli';
  return { approvals: native, nativeResume: provider !== 'gemini', models: native,
    readOnly: provider === 'codex' ? 'native-sandbox' : 'restricted-tools',
    hooks: 'User/project hooks disabled for this invocation; administrator policy may remain active.',
    readOnlyLimit: 'Access settings govern provider tools. They are not a host-wide guarantee against administrator hooks or external processes.' };
}

export function localCodexConfig(local) {
  return { model_provider: 'throughline_ollama', model: local.model,
    'model_providers.throughline_ollama': { name: 'Ollama (local)', base_url: localEndpoint(local.endpoint) + '/v1', wire_api: 'responses', requires_openai_auth: false, supports_websockets: false, request_max_retries: 0, stream_max_retries: 0, capabilities: { external_web_access: false, remote_compaction: 'unsupported' } },
    mcp_servers: {}, web_search: 'disabled', 'analytics.enabled': false, 'otel.exporter': 'none', 'otel.metrics_exporter': 'none', 'otel.trace_exporter': 'none',
    model_context_window: Math.min(local.contextWindow || 32768, 65536) };
}
const toml = value => typeof value === 'object' && value !== null ? '{' + Object.entries(value).map(([key, entry]) => JSON.stringify(key) + '=' + toml(entry)).join(',') + '}' : JSON.stringify(value);
// A routing assessment reads one short brief and returns JSON. On a real account, plugins, skills and the coding-agent
// instructions made that 20,000 input tokens and five seconds of thread setup, so its one process starts without them.
// Codex ignores a name it doesn't know; a version that refused one fails the assessment, and Send uses the local estimate.
const ASSESSOR_INSTRUCTIONS = 'You rate coding requests for a router. Reply with only one JSON object. Never perform the request.';
const ASSESSOR_DISABLED_FEATURES = ['apps', 'browser_use', 'browser_use_external', 'code_mode_host', 'computer_use', 'goals', 'guardian_approval', 'image_generation', 'in_app_browser', 'multi_agent', 'plugins', 'remote_plugin', 'shell_snapshot', 'shell_tool', 'skill_mcp_dependency_install', 'skill_search', 'sleep_tool', 'tool_suggest', 'unified_exec', 'view_image', 'worktrees', 'workspace_dependencies'];
const ASSESSOR_CONFIG = ['skills.include_instructions=false', 'include_permissions_instructions=false', 'include_apps_instructions=false', 'include_collaboration_mode_instructions=false', 'include_environment_context=false', 'include_apply_patch_tool=false', 'project_doc_max_bytes=0'];
export class CodexClient extends EventEmitter {
  // env: the account's own environment (src/account-environment.mjs); the server's when none is given.
  constructor({ bin, cwd = os.homedir(), spawnImpl = spawn, local, reviewSnapshot, routingAssessment, env: baseEnv = null } = {}) {
    super();
    this.pending = new Map(); this.counter = 0; this.closed = false;
    const args = ['-c', 'features.hooks=false', '-c', 'notify=[]'];
    if (reviewSnapshot) args.push('-c', 'mcp_servers={}', '-c', 'web_search="disabled"');
    if (routingAssessment) for (const setting of [...ASSESSOR_DISABLED_FEATURES.map(feature => `features.${feature}=false`), ...ASSESSOR_CONFIG]) args.push('-c', setting);
    if (local) for (const [key, value] of Object.entries(localCodexConfig(local))) args.push('-c', key + '=' + toml(value));
    const env = withBinaryPath(bin, { ...(baseEnv || process.env) });
    if (local) for (const key of Object.keys(env)) if (/^(?:OPENAI|CODEX_API|OLLAMA|ANTHROPIC)_/.test(key)) delete env[key];
    this.child = spawnImpl(bin, [...args, 'app-server'], { cwd, stdio: ['pipe', 'pipe', 'pipe'], shell: false, env });
    let diagnostic = '';
    this.child.stderr.on('data', chunk => { diagnostic = (diagnostic + chunk).slice(-16000); });
    const end = error => {
      if (this.closed) return;
      this.closed = true;
      for (const entry of this.pending.values()) { clearTimeout(entry.timer); entry.reject(error); }
      this.pending.clear(); this.emit('closed', error);
    };
    // App-server uses JSONL. Electron's readline also splits at Unicode line/paragraph separators, which are valid
    // inside JSON strings (including pasted prompts). Only LF delimits a frame; decode UTF-8 across pipe chunks first.
    let buffered = '';
    this.child.stdout.setEncoding('utf8');
    const receive = line => {
      if (this.closed) return;
      try {
        const message = JSON.parse(line);
        if (message.id !== undefined && !message.method) {
          const pending = this.pending.get(message.id);
          if (!pending) return;
          clearTimeout(pending.timer); this.pending.delete(message.id);
          if (message.error) pending.reject(Object.assign(new Error(message.error.message || 'Codex protocol error'), { data: message.error.data }));
          else pending.resolve(message.result);
        } else this.emit('message', message);
      } catch (error) {
        const failure = new Error(`Invalid Codex JSON-RPC protocol: ${error.message}`);
        this.close(); end(failure);
      }
    };
    this.child.stdout.on('data', chunk => {
      buffered += chunk;
      let boundary;
      while (!this.closed && (boundary = buffered.indexOf('\n')) !== -1) {
        const line = buffered.slice(0, boundary); buffered = buffered.slice(boundary + 1);
        receive(line);
      }
    });
    // Preserve a complete final record without LF, but never discard a truncated event or replay an accepted turn.
    this.child.stdout.on('end', () => { if (buffered && !this.closed) receive(buffered); buffered = ''; });
    this.child.on('error', end);
    this.child.on('close', (code, signal) => end(new Error(diagnostic || `Codex app-server closed (${code ?? signal}).`)));
    this.child.stdin.on('error', () => {});
  }
  send(message) { if (!this.closed) this.child.stdin.write(`${JSON.stringify(message)}\n`); }
  request(method, params = {}, timeout = 20000) {
    if (this.closed) return Promise.reject(new Error('Codex app-server is closed.'));
    const id = ++this.counter;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`Codex protocol timed out: ${method}`)); }, timeout);
      this.pending.set(id, { resolve, reject, timer }); this.send({ id, method, params });
    });
  }
  async initialize() { await this.request('initialize', { clientInfo: { name: 'ai_relay', title: 'Codeshi', version: '0.2.0' } }); this.send({ method: 'initialized', params: {} }); }
  close() { if (!this.closed) { this.child.stdin.end(); this.child.kill('SIGTERM'); } }
}

// The skills a Codex thread has (#86): only the ones enabled in Codeshi. Their copy is added as a skill folder of this
// app-server, and every other skill Codex finds (the repository's, the person's own, a plugin's, its built-in ones) is turned
// off for this thread through its config, never by writing the person's Codex settings. Returns the thread config and
// whether the copy was added. A Codex without these requests keeps its own skills, as before.
export async function codexSkillScope(client, config) {
  const folder = config.skills.folder || null;
  let own = null;
  if (folder) {
    try { await client.request('skills/extraRoots/set', { extraRoots: [folder] }, 5000); own = fs.realpathSync(folder); }
    catch { /* An older Codex: the skills are named in the prompt instead. */ }
  }
  let found;
  try { found = (await client.request('skills/list', { cwds: [...new Set([config.workspace, ...(config.workspaces || [])])], forceReload: true }, 10000)).data.flatMap(entry => entry.skills || []); }
  catch { return { config: {}, added: Boolean(own) }; }
  const ours = file => { if (!own) return false; const relative = path.relative(own, file); return Boolean(relative) && !relative.startsWith('..') && !path.isAbsolute(relative); };
  const off = [...new Set(found.map(skill => skill.path).filter(file => typeof file === 'string' && !ours(file)))].map(file => ({ path: file, enabled: false }));
  return { config: { 'skills.bundled.enabled': false, ...(off.length ? { 'skills.config': off } : {}) }, added: Boolean(own) };
}

export async function runCodex(config, { event, approval, question = null, metadata, cancelled = () => false, steerable = () => {}, clientFactory = options => new CodexClient(options), verifyLocal = verifyLocalModel }) {
  if (config.routingAssessment) { if (config.mode !== 'read' || config.sessionId) throw new Error('Routing assessments require read-only access and a fresh session.'); config = { ...config, reviewSnapshot: true }; }
  if (config.reviewSnapshot && (config.mode !== 'read' || config.sessionId)) throw new Error('Snapshot reviews require read-only access and a fresh native session.');
  if (config.local) config.local = { ...config.local, ...await verifyLocal(config.local.model, config.local.digest, { endpoint: config.local.endpoint }) };
  const client = clientFactory({ bin: config.bin, cwd: config.workspace, ...(config.account?.managed && !config.local ? { env: accountEnvironment(config.account) } : {}), ...(config.local ? { local: config.local } : {}), ...(config.reviewSnapshot ? { reviewSnapshot: true } : {}), ...(config.routingAssessment ? { routingAssessment: true } : {}) });
  let threadId, turnId, resolveEnd, rejectEnd, compactionId = null, compactionNumber = 0;
  // The files each change is about to write, from when it started: its approval names only the change.
  const changing = new Map();
  const ended = new Promise((resolve, reject) => { resolveEnd = resolve; rejectEnd = reject; });
  // Initialization failures may happen before awaiting the terminal promise.
  ended.catch(() => {});
  client.on('closed', rejectEnd);
  client.on('message', async message => {
    try {
      const p = message.params || {};
      if (message.id !== undefined && message.method) {
        if (['item/commandExecution/requestApproval', 'item/fileChange/requestApproval'].includes(message.method)) {
          const paths = message.method === 'item/fileChange/requestApproval' ? changing.get(p.itemId) || [] : [];
          // Codex says what a command approval is about in a `kind` of its own: "command", or "writeStdin" for input sent
          // to a terminal that is already running. The rules know an approval by the request it came in, so that stays
          // the kind, or the folder guard and remembered approvals would pass it by. Input for a terminal is marked,
          // since it isn't the command it names.
          const { kind: codexKind, ...params } = p;
          const allow = config.mode === 'read' ? false : await approval({ ...params, id: String(message.id), kind: message.method, ...(codexKind && codexKind !== 'command' ? { codexKind } : {}), ...(paths.length ? { paths } : {}) });
          client.send({ id: message.id, result: { decision: allow ? 'accept' : 'decline' } });
        } else if (message.method === 'mcpServer/elicitation/request' && isToolApproval(p)) {
          // Running a connector or MCP tool is an approval like a command, so it follows the run's policy.
          const allow = config.mode === 'read' ? false : await approval(toolApprovalRequest(message.id, p));
          client.send({ id: message.id, result: toolApprovalAnswer(allow) });
        } else if (message.method === 'mcpServer/elicitation/request') {
          const form = question && !config.reviewSnapshot && config.mode !== 'read' ? elicitationQuestions(p) : null;
          const result = form ? form.respond(await question({ id: String(message.id), questions: form.questions })) : null;
          if (!result && !config.reviewSnapshot) event({ type: 'relay.notice', text: cannotShow(p) });
          client.send({ id: message.id, result: result || elicitationCancelled() });
        } else if (message.method === 'item/permissions/requestApproval') {
          const allow = config.mode === 'read' ? false : await approval(permissionsRequest(message.id, p));
          client.send({ id: message.id, result: permissionsAnswer(p, allow) });
        } else if (message.method === 'item/tool/requestUserInput' && isToolApprovalQuestion(p)) {
          const allow = config.mode === 'read' ? false : await approval(toolQuestionRequest(message.id, p));
          client.send({ id: message.id, result: toolQuestionAnswer(p, allow) });
        } else if (message.method === 'item/tool/requestUserInput' && question && !config.reviewSnapshot) {
          // Codex asks you to choose: the question waits in Codeshi like an approval, and skipping it sends no answers.
          const questions = codexQuestions(p), answers = questions.length ? await question({ id: String(message.id), questions }) : null;
          client.send({ id: message.id, result: codexAnswers(p, answers || null) });
        } else client.send({ id: message.id, error: { code: -32601, message: 'This interaction is not supported by Codeshi; use the native client.' } });
        return;
      }
      if (p.threadId && threadId && p.threadId !== threadId) return;
      if (/reasoning.*(?:Delta|delta)|reasoning\//i.test(message.method)) event({ type: 'relay.progress', phase: 'reasoning' });
      if (message.method === 'item/commandExecution/outputDelta') event({ type: 'relay.progress', phase: 'tool' });
      if (message.method === 'thread/tokenUsage/updated') metadata({ usage: p.tokenUsage });
      if (p.item?.type === 'contextCompaction' && ['item/started', 'item/completed'].includes(message.method)) {
        compactionId = p.item.id || compactionId || `compaction-${++compactionNumber}`;
        event({ type: 'relay.compaction', id: compactionId, stage: message.method === 'item/started' ? 'started' : 'complete', source: 'codex-context-compaction' });
      }
      if (message.method === 'thread/compacted') {
        event({ type: 'relay.compaction', id: compactionId || `compaction-${++compactionNumber}`, stage: 'complete', source: 'codex-thread-compacted' });
        compactionId = null;
      }
      if (message.method === 'turn/plan/updated' && Array.isArray(p.plan)) event({ type: 'relay.plan', explanation: p.explanation || null, steps: p.plan.map(step => ({ text: step.step, status: step.status === 'completed' ? 'done' : step.status === 'inProgress' ? 'active' : 'pending' })) });
      if (message.method === 'item/agentMessage/delta') event({ type: 'relay.delta', id: p.itemId, text: p.delta });
      if (['item/started', 'item/completed'].includes(message.method)) {
        const item = p.item;
        if (item?.type === 'reasoning') event({ type: 'relay.progress', phase: 'reasoning' });
        if (item?.type === 'commandExecution' || item?.type === 'fileChange') event({ type: 'relay.progress', phase: message.method === 'item/started' ? 'tool' : 'working' });
        if (item?.type === 'agentMessage') event({ type: message.method === 'item/completed' ? 'item.completed' : 'item.started', item: { ...item, type: 'agent_message' } });
        if (item?.type === 'commandExecution') event({ type: message.method === 'item/completed' ? 'item.completed' : 'item.started', item: { ...item, type: 'command_execution', aggregated_output: item.aggregatedOutput || '', exit_code: item.exitCode ?? item.exit_code } });
        if (item?.type === 'fileChange') {
          if (message.method === 'item/started' && Array.isArray(item.changes)) changing.set(item.id, item.changes.map(change => change?.path).filter(value => typeof value === 'string'));
          else changing.delete(item.id);
          event({ type: message.method === 'item/completed' ? 'item.completed' : 'item.started', item: { ...item, type: 'file_change' } });
        }
        if (item?.type === 'mcpToolCall') event({ type: message.method === 'item/completed' ? 'item.completed' : 'item.started', item: { id: item.id, type: 'mcp_tool_call', tool: item.tool, status: item.status, error: item.error || null, result: toolCallOutcome(item) } });
      }
      if (message.method === 'error') event(p.willRetry ? { type: 'error', message: p.error?.message || 'Retrying connection' } : { type: 'turn.failed', error: p.error });
      if (message.method === 'turn/completed') {
        steerable(null);
        if (p.turn?.status === 'completed') { event({ type: 'turn.completed' }); resolveEnd(); }
        else rejectEnd(new Error(p.turn?.error?.message || `Codex turn ${p.turn?.status || 'failed'}`));
      }
    } catch (error) { rejectEnd(error); }
  });
  try {
    await client.initialize();
    if (cancelled()) throw new Error('Run interrupted.');
    let selectedEffort = config.effort || null, selectedModel = config.model || null;
    if (!config.local && (!selectedEffort || !selectedModel)) {
      try {
        const { data } = await client.request('model/list', { limit: 100, includeHidden: false }, 2500);
        const model = data.find(row => selectedModel ? [row.id, row.model].includes(selectedModel) : row.isDefault);
        if (!selectedModel) selectedModel = model?.model || model?.id || null;
        if (!selectedEffort) selectedEffort = model?.defaultReasoningEffort || null;
      } catch { /* Older clients may not expose defaults; do not invent one. */ }
    }
    const roots = [...new Set([config.workspace, ...(config.workspaces || [])])];
    // Full auto-approval keeps asking: with "never", Codex cannot request anything its sandbox blocks, so writing outside
    // the workspace would simply fail instead of reaching the broker, which approves it. It also has the network. Codex
    // only asks for that after a command has failed, and it can report an outage instead. Any request would be approved
    // and then run outside the sandbox altogether, so this allows less than asking does.
    const network = config.mode !== 'read' && config.approvalPolicy === 'auto';
    // Ask before changes uses untrusted, not the model-discretionary on-request policy. Reapply the current choice
    // to resumed threads and turn/start too, so a previous Full auto-approval run cannot carry its policy forward.
    const approvalPolicy = config.mode === 'read' ? 'never' : config.approvalPolicy === 'auto' ? 'on-request' : 'untrusted';
    const options = { cwd: config.workspace, approvalPolicy, approvalsReviewer: 'user', sandbox: config.mode === 'read' ? 'read-only' : 'workspace-write', config: { 'sandbox_workspace_write.writable_roots': config.mode === 'read' ? [] : roots, 'sandbox_workspace_write.network_access': network, ...(selectedEffort ? { model_reasoning_effort: selectedEffort } : {}), ...(config.local ? localCodexConfig(config.local) : {}), ...(config.reviewSnapshot ? { mcp_servers: {}, web_search: 'disabled' } : {}) }, ...(selectedModel ? { model: selectedModel } : {}), ...(config.local ? { modelProvider: 'throughline_ollama' } : {}), ...(config.local || config.reviewSnapshot ? { ephemeral: true } : {}), ...(config.routingAssessment ? { baseInstructions: ASSESSOR_INSTRUCTIONS, developerInstructions: '' } : {}) };
    if (config.local && (!selectedModel || config.sessionId)) throw new Error('Local runs require an explicit model and a fresh session.');
    const skills = config.skills && !config.routingAssessment && !config.reviewSnapshot ? config.skills : null, scope = skills ? await codexSkillScope(client, config) : null;
    if (scope) Object.assign(options.config, scope.config);
    // A skill you asked for goes in as Codex's own skill input. If its folder couldn't be added, Codex is told where the
    // skills are, so it can still read them.
    const skillInput = scope?.added ? (skills.chosen || []).filter(name => skills.names?.includes(name)).map(name => ({ type: 'skill', name, path: path.join(skills.folder, name, 'SKILL.md') })) : [];
    const skillPaths = skills?.folder && !scope.added && skills.names?.length ? [{ type: 'text', text: `The enabled skills couldn't be added to your skills list. Read one from here when it fits the task:\n${skills.names.map(name => `- ${name}: ${path.join(skills.folder, name, 'SKILL.md')}`).join('\n')}` }] : [];
    if (cancelled()) throw new Error('Run interrupted.');
    // Codex keeps its plan for the run with its plan tool, shown as a to-do list. A Codex that doesn't know the
    // setting refuses it, so the thread then starts without it.
    if (!config.reviewSnapshot) options.config['tools.update_plan'] = { enabled: true };
    const startThread = () => client.request(config.sessionId ? 'thread/resume' : 'thread/start', { ...options, ...(config.sessionId ? { threadId: config.sessionId } : {}) });
    let started;
    try { started = await startThread(); }
    catch (error) { if (!options.config['tools.update_plan'] || !/update_plan|UpdatePlanTool/i.test(error.message)) throw error; delete options.config['tools.update_plan']; started = await startThread(); }
    if (config.local && (started.thread.modelProvider !== 'throughline_ollama' || started.model && started.model !== selectedModel || started.thread.model && started.thread.model !== selectedModel)) throw new Error('The native client did not confirm the selected local provider and model. No task was sent.');
    threadId = started.thread.id;
    event({ type: 'thread.started', thread_id: threadId });
    metadata({ effectiveModel: started.model || started.thread.model || selectedModel || 'unknown', transport: 'app-server', effectiveEffort: started.reasoningEffort || selectedEffort || null, ...(config.local ? { connection: 'local', account: { authenticated: true, authMode: 'local', billingSource: 'local' } } : {}) });
    const turn = await client.request('turn/start', { threadId, ...(selectedEffort ? { effort: selectedEffort } : {}), input: [{ type: 'text', text: config.prompt }, ...skillPaths, ...skillInput, ...(config.images || []).flatMap(image => [{ type: 'text', text: 'Attached image: ' + image.name }, { type: 'localImage', path: image.path }])], cwd: config.workspace,
      approvalPolicy: options.approvalPolicy, approvalsReviewer: 'user', sandboxPolicy: config.mode === 'read' ? { type: 'readOnly', networkAccess: false } : { type: 'workspaceWrite', writableRoots: roots, networkAccess: network }, ...(selectedModel ? { model: selectedModel } : {}), ...(config.routingAssessment ? { outputSchema: config.outputSchema } : {}) });
    turnId = turn.turn.id;
    for (const item of skillInput) event({ type: 'relay.skill', name: item.name });
    // A note the person adds while Codex works joins this same turn; it fails once the turn has finished.
    if (!config.reviewSnapshot) steerable(async text => { await client.request('turn/steer', { threadId, expectedTurnId: turnId, input: [{ type: 'text', text }] }, 10000); });
    const timer = setInterval(() => { if (cancelled()) client.request('turn/interrupt', { threadId, turnId }).catch(() => {}); }, 200);
    try { await ended; } finally { clearInterval(timer); }
  } finally { steerable(null); client.close(); }
}

// How long a run waits for Claude once a turn has ended: settleMs for a finished background command or a late note to start
// another turn, and backgroundMs for a background command that never reports back. Claude stops its own background
// commands within two hours, so reaching that limit means something is stuck.
export const claudeWaits = { settleMs: 5000, backgroundMs: 125 * 60_000 };

export async function runClaude(config, { event, approval, refusal = () => null, question = null, metadata, cancelled = () => false, steerable = () => {}, queryImpl, waits = claudeWaits } = {}) {
  if (config.routingAssessment) { if (config.mode !== 'read' || config.sessionId) throw new Error('Routing assessments require read-only access and a fresh session.'); config = { ...config, reviewSnapshot: true }; question = null; }
  const query = queryImpl || (await import('@anthropic-ai/claude-agent-sdk')).query;
  // Not for a routing assessment or a background review, which load nothing.
  const skills = !config.routingAssessment && !config.reviewSnapshot && config.skills?.plugin && Array.isArray(config.skills.names) && config.skills.names.length ? config.skills : null;
  const controller = new AbortController();
  const timer = setInterval(() => { if (cancelled()) controller.abort(); }, 100);
  // The prompt is streamed, so a note the person adds while Claude works joins the turn at its next step. Permission
  // requests use this same connection, and a finished background command wakes Claude after its result (#112), so input
  // stays open until a turn has ended with nothing left that could start another.
  const inbox = []; let wake = null, open = true;
  const deliver = value => { if (wake) { const resolve = wake; wake = null; resolve(value); } else inbox.push(value); };
  const close = () => { if (!open) return; open = false; steerable(null); deliver(null); };
  const todoIds = new Set();
  // reportsState: this Claude says when it is idle. Without it, use turn results plus any background/request events.
  let reportsState = false, turnOver = false, live = 0, unread = false, settling = null, expiry = null, expired = false;
  const waitNoLonger = () => { clearTimeout(settling); clearTimeout(expiry); settling = expiry = null; };
  const review = () => {
    waitNoLonger();
    if (!open || !turnOver) return;
    if (live) expiry = setTimeout(() => { expired = true; controller.abort(); }, waits.backgroundMs);
    else if (unread) settling = setTimeout(close, waits.settleMs);
    else close();
  };
  const follow = message => {
    if (message.type === 'result' && !reportsState) { turnOver = true; review(); }
    if (message.type === 'assistant' && !reportsState) { turnOver = false; review(); }
    if (message.type !== 'system') return;
    if (message.subtype === 'session_state_changed') { reportsState = true; turnOver = message.state === 'idle'; review(); }
    // A model request has consumed the pending wake/note and is active work, even before its first assistant
    // message or session-state event. Cancel the old idle closing timer so a slow request can still ask permission.
    if (message.subtype === 'status' && message.status === 'requesting') { unread = false; turnOver = false; review(); }
    if (message.subtype === 'background_tasks_changed' && Array.isArray(message.tasks)) {
      const running = message.tasks.filter(task => !task.ambient).length;
      if (running < live) unread = true;
      live = running; review();
    }
  };
  const stuck = () => new Error(`A background command was still running after ${Math.round(waits.backgroundMs / 3_600_000)} hours, so Codeshi ended this run. Anything it was still doing may be incomplete.`);
  // Tools Codeshi answered itself. Declining one is a normal answer that Claude carries on from, unlike a request that never got through.
  const declined = new Set();
  try {
    const first = { type: 'user', parent_tool_use_id: null, message: { role: 'user', content: config.images?.length ? [
      { type: 'text', text: config.prompt },
      ...config.images.flatMap(image => [
        { type: 'text', text: 'Attached image: ' + image.name },
        { type: 'image', source: { type: 'base64', media_type: image.mime, data: image.data } },
      ]),
    ] : config.prompt } };
    async function* input() {
      yield first;
      while (true) { const next = inbox.length ? inbox.shift() : await new Promise(resolve => { wake = resolve; }); if (!next) return; yield next; }
    }
    if (!config.reviewSnapshot) steerable(async text => { if (!open || cancelled()) throw new Error('This turn has finished.'); unread = true; deliver({ type: 'user', parent_tool_use_id: null, priority: 'next', message: { role: 'user', content: text } }); });
    const stream = query({ prompt: input(), options: {
      // Plan mode runs a Haiku request on Sonnet in Claude Code 2.1 (#84). An assessment has no tools at all, so it doesn't need it.
      cwd: config.workspace, pathToClaudeCodeExecutable: config.bin, permissionMode: config.mode === 'read' && !config.routingAssessment ? 'plan' : 'default',
      // Current versions of Claude Code replace TodoWrite with task tools unless told otherwise, and Claude's plan comes from TodoWrite.
      env: { ...accountEnvironment(config.account), CLAUDE_CODE_ENABLE_TASKS: 'false', CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1' },
      additionalDirectories: [...new Set(config.workspaces || [])].filter(directory => directory !== config.workspace),
      settingSources: [], settings: { disableAllHooks: true, ...(skills ? { disableSkillShellExecution: true, disableBundledSkills: true, syncClaudeAiSkills: false } : {}) }, mcpServers: {}, strictMcpConfig: true, disallowedTools: ['mcp__*'],
      // Skills you enabled, through Claude's own skill system (#86): Codeshi's private plugin, and only its skills. Shell
      // lines in a skill are replaced rather than run, and Claude's built-in and synced skills stay off.
      ...(skills ? { plugins: [{ type: 'local', path: skills.plugin, skipMcpDiscovery: true }], skills: skills.names } : {}),
      // Claude enforces a spending limit itself when it is billed per use; on a subscription this isn't set (#87).
      ...(typeof config.maxBudgetUsd === 'number' ? { maxBudgetUsd: config.maxBudgetUsd } : {}),
      // TodoWrite only keeps Claude's own to-do list, shown as the run's plan; it reads and changes nothing. With
      // AskUserQuestion Claude can ask you to choose between options; asking changes nothing either, so read-only runs
      // keep it, and only a background review, which nobody answers, goes without.
      tools: config.routingAssessment ? [] : [...(config.mode === 'read' ? ['Read', 'Glob', 'Grep', 'TodoWrite'] : ['Read', 'Glob', 'Grep', 'Write', 'Edit', 'Bash', 'TodoWrite']), ...(question && !config.reviewSnapshot ? ['AskUserQuestion'] : []), ...(skills ? ['Skill'] : [])],
      ...(config.routingAssessment ? { maxTurns: 1, persistSession: false } : {}),
      includePartialMessages: true, ...(config.effort ? { effort: config.effort } : {}), abortController: controller, ...(config.sessionId ? { resume: config.sessionId } : {}), model: config.model || 'default',
      canUseTool: async (toolName, input, options) => {
        const answer = await decide(toolName, input, options);
        if (answer.behavior === 'deny' && options?.toolUseID) declined.add(options.toolUseID);
        return answer;
      },
    } });
    async function decide(toolName, input, options) {
      if (config.routingAssessment) return { behavior: 'deny', message: 'Routing assessment does not use tools.' };
      if (toolName === 'TodoWrite') return { behavior: 'allow', updatedInput: input };
      // Loading a skill reads its instructions and changes nothing, so an enabled one needs no approval. Any other skill
      // Claude knows of is refused, as are the arguments of a skill that isn't in Codeshi's list.
      if (toolName === 'Skill') return skills?.names.includes(String(input?.skill || '').replace(/^\//, '')) ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: `Only the skills enabled in Codeshi can be used here: ${skills?.names.join(', ') || 'none'}.` };
      // The questions wait in Codeshi like an approval; the answers go back with them, and skipping tells Claude to decide.
      if (toolName === 'AskUserQuestion') {
        const questions = question && !config.reviewSnapshot ? claudeQuestions(input) : [];
        const answers = questions.length ? await question({ id: options?.toolUseID || `${Date.now()}-${Math.random()}`, questions }) : null;
        return answers ? { behavior: 'allow', updatedInput: { ...input, answers: claudeAnswers(input, answers) } } : { behavior: 'deny', message: 'The user skipped these questions. Continue with your best judgement, and say which choices you made.' };
      }
      if (config.mode === 'read' && !['Read', 'Glob', 'Grep'].includes(toolName)) return { behavior: 'deny', message: 'Read-only mode blocks this tool.' };
      const id = options?.toolUseID || `${Date.now()}-${Math.random()}`, allow = await approval({ id, kind: toolName, input });
      // Codeshi says why when it refused the action itself, such as a change outside the task's own folder.
      return allow ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: refusal(id) || 'The user declined this action.' };
    }
    // Claude only sums a run up in its result, and a run that is stopped, as at a handoff, never gets one. Its messages each
    // carry their own usage, so what they add up to is kept until then, marked as a partial count.
    const seenUsage = new Map(), subagents = subagentUsage();
    let lastModelUsage = null;
    const countMessage = ({ id, usage }) => {
      if (!id || !usage) return;
      seenUsage.set(id, usage);
      const sum = key => {
        const reported = [...seenUsage.values()].map(item => item[key]).filter(value => typeof value === 'number' && Number.isFinite(value));
        return reported.length ? reported.reduce((total, value) => total + value, 0) : undefined;
      };
      metadata({ usage: { input_tokens: sum('input_tokens'), output_tokens: sum('output_tokens'), cache_read_input_tokens: sum('cache_read_input_tokens'), cache_creation_input_tokens: sum('cache_creation_input_tokens'), partial: true, ...subagents.reading(),
        ...(lastModelUsage ? { modelUsage: lastModelUsage, pendingUsage: { inputTokens: sum('input_tokens'), outputTokens: sum('output_tokens'), cacheReadInputTokens: sum('cache_read_input_tokens'), cacheCreationInputTokens: sum('cache_creation_input_tokens') } } : {}) } });
    };
    for await (const received of stream) {
      const message = received.type === 'result' && received.permission_denials?.length ? { ...received, permission_denials: received.permission_denials.filter(denial => !declined.has(denial.tool_use_id)) } : received;
      if (message.type === 'user' && message.tool_use_result) subagents.add(message);
      if (message.type === 'assistant' && message.message) {
        subagents.add(message);
        countMessage(message.message);
        const reading = !message.parent_tool_use_id && !message.agent_id && claudeRequestContext(message.message.usage);
        if (reading) metadata({ contextUsage: { ...reading, model: message.message.model || null } });
      }
      if (message.type === 'stream_event' && (message.event?.content_block?.type === 'thinking' || message.event?.delta?.type === 'thinking_delta')) event({ type: 'relay.progress', phase: 'reasoning' });
      if (message.type === 'system' && message.subtype === 'status' && message.status === 'compacting') event({ type: 'relay.progress', phase: 'compacting' });
      if (message.type === 'system' && message.subtype === 'init') metadata({ effectiveModel: message.model || 'unknown', transport: 'sdk', authMode: message.apiKeySource || 'unknown', effectiveEffort: message.effort ?? config.effort ?? null });
      if (message.context_usage && !message.parent_tool_use_id) metadata({ contextUsage: { used: message.context_usage.total_tokens, capacity: message.context_usage.raw_max_tokens,
        model: message.context_usage.model, source: 'claude-context-report', estimated: true, windowKind: 'compaction-policy-or-model' } });
      if (message.type === 'result') {
        metadata({ ...(message.modelUsage ? { effectiveModel: Object.keys(message.modelUsage).join(', ') || 'unknown' } : {}), ...(message.usage || message.modelUsage ? { usage: { ...message.usage, ...(message.modelUsage ? { modelUsage: message.modelUsage } : {}), ...subagents.reading() } } : {}), costUSD: message.total_cost_usd });
        lastModelUsage = message.modelUsage || null;
        seenUsage.clear();
      }
      follow(message);
      event(withoutTodos(message, todoIds, event));
    }
    if (expired) throw stuck();
  } catch (error) { throw expired ? stuck() : error; }
  finally { waitNoLonger(); close(); clearInterval(timer); }
}
// What Claude's subagents reported in their own messages over a whole run (#84). A subagent's messages name the tool call
// that started it, and a message streamed more than once counts once. Only what reached Codeshi is counted, so it is a
// lower bound, and nothing here is added to the run's total: Claude's own total already includes its subagents.
// Claude Code 2.1 streams only a subagent's tool-calling messages, with the output count from their start. Its final
// reply arrives only as the usage on the Agent tool's result, so that is added too; output stays an undercount.
export function subagentUsage() {
  const seen = new Map(), agents = new Set(), parents = new Map();
  return {
    add(message) {
      const reply = message.type === 'user' && message.tool_use_result, toolUse = reply && message.message?.content?.find?.(block => block?.type === 'tool_result')?.tool_use_id;
      if (reply && typeof reply === 'object' && reply.agentId && reply.usage && toolUse) {
        // Skip a reply already streamed as a message, which would have the same context counts.
        const same = usage => ['input_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens'].every(key => usage[key] === reply.usage[key]);
        if (![...(parents.get(toolUse) || [])].some(id => same(seen.get(id)))) { seen.set(`reply:${toolUse}`, reply.usage); agents.add(toolUse); }
        return;
      }
      const parent = message.parent_tool_use_id || message.agent_id, id = message.message?.id, usage = message.message?.usage;
      if (!parent || !id || !usage) return;
      seen.set(id, usage); agents.add(parent);
      if (!parents.has(parent)) parents.set(parent, new Set());
      parents.get(parent).add(id);
    },
    reading() {
      if (!seen.size) return {};
      const sum = key => { const values = [...seen.values()].map(usage => usage[key]).filter(value => typeof value === 'number' && Number.isFinite(value)); return values.length ? values.reduce((a, b) => a + b, 0) : undefined; };
      return { delegated: { input_tokens: sum('input_tokens'), output_tokens: sum('output_tokens'), cache_read_input_tokens: sum('cache_read_input_tokens'), cache_creation_input_tokens: sum('cache_creation_input_tokens'), messages: seen.size, agents: agents.size } };
    },
  };
}
// Claude's to-do list becomes the run's plan instead of tool activity.
function withoutTodos(message, todoIds, event) {
  const content = message.message?.content;
  if (!Array.isArray(content)) return message;
  if (message.type === 'assistant') for (const block of content) if (block.type === 'tool_use' && block.name === 'TodoWrite') {
    todoIds.add(block.id);
    const todos = Array.isArray(block.input?.todos) ? block.input.todos : [];
    event({ type: 'relay.plan', steps: todos.map(todo => ({ text: todo.status === 'in_progress' && todo.activeForm ? todo.activeForm : todo.content, status: todo.status === 'completed' ? 'done' : todo.status === 'in_progress' ? 'active' : 'pending' })) });
  }
  const kept = content.filter(block => !(block.type === 'tool_use' && block.name === 'TodoWrite') && !(block.type === 'tool_result' && todoIds.has(block.tool_use_id)));
  return kept.length === content.length ? message : { ...message, message: { ...message.message, content: kept } };
}

// Sign-ins in progress, by agent and account. Codex's sign-in listens on one fixed port, so a second one would cancel the
// first: only one Codex sign-in is open at a time, across every account.
const logins = new Map();
export function closeAccountConnections() { closeGoogleConnections(); for (const login of logins.values()) login.close(); logins.clear(); googleChecks.clear(); }
const loginKey = (provider, account) => `${provider}:${account?.accountId || 'existing'}`;
export function signingIn(provider, accountId = 'existing') { return logins.has(`${provider}:${accountId}`); }
// Every agent's accounts as the app shows them (src/account-registry.mjs view), each with its sign-in in progress.
export const accountsView = registry => Object.fromEntries(Object.entries(registry.view()).map(([provider, item]) => [provider, { ...item, accounts: item.accounts.map(entry => ({ ...entry, ...(signingIn(provider, entry.id) ? { signingIn: true } : {}) })) }]));
// Cancelling closes only that account's sign-in.
export function cancelSignIn(provider, accountId = 'existing') { const login = logins.get(`${provider}:${accountId}`); if (!login) return { cancelled: false }; login.close(); logins.delete(`${provider}:${accountId}`); return { cancelled: true }; }
// Each Google check starts the Antigravity runtime and a session, which takes seconds. The app asks for the account
// and its models together, so both share one check, and a signed-in result is reused briefly. Each account has its own.
export const GOOGLE_METADATA_TTL_MS = 10 * 60 * 1000;
export const GOOGLE_USAGE_TTL_MS = 5 * 60 * 1000;
const googleChecks = new Map();
export function clearGoogleMetadata() { googleChecks.clear(); }
function sharedGoogleMetadata({ bin, googleRoot, googleProfile, refresh = false, clientFactory }) {
  if (clientFactory) return googleMetadata({ bin, googleRoot, googleProfile }, clientFactory);
  const key = JSON.stringify([bin, googleRoot || null, googleProfile || null]), current = googleChecks.get(key);
  if (current && (current.pending || !refresh && Date.now() - current.at < GOOGLE_METADATA_TTL_MS)) return current.promise;
  const entry = { pending: true, at: 0 };
  entry.promise = googleMetadata({ bin, googleRoot, googleProfile }).then(result => {
    entry.pending = false; entry.at = Date.now();
    if (result.authenticated !== true && googleChecks.get(key) === entry) googleChecks.delete(key);
    return result;
  }, error => { if (googleChecks.get(key) === entry) googleChecks.delete(key); throw error; });
  googleChecks.set(key, entry);
  return entry.promise;
}
// account: which of the agent's accounts (src/account-registry.mjs descriptor); the existing one when none is given.
// An added account that turns out not to be kept apart from the others reports isolation 'failed' and is never used.
export async function accountStatus(provider, { bin = resolveBinary(provider), workspace = os.homedir(), googleRoot, refresh = false, clientFactory, account = null } = {}) {
  const base = { installed: false, available: false, authenticated: 'unknown', authMode: 'unknown', billingSource: 'unknown', usage: 'unknown', path: bin, capabilities: capabilities(provider), ...(account ? { account: account.accountId } : {}) };
  if (!bin) return { ...base, ...(provider === 'gemini' ? { message: geminiSetup } : {}) };
  const env = accountEnvironment(account);
  // An added account works only through a connection that keeps its sign-in apart: Claude Code, Codex's app-server and
  // Google's Antigravity connection. A path you set for the agent, or the Gemini CLI, keeps today's single account.
  if (account?.managed && provider === 'gemini' && !isAntigravityACP(bin)) return { ...base, installed: true, authenticated: 'unknown', isolation: 'unsupported', error: 'Added Google accounts need Codeshi’s Google connection. Install it in Settings.' };
  if (provider === 'gemini' && isAntigravityACP(bin)) {
    try {
      const { models, ...status } = await sharedGoogleMetadata({ bin, googleRoot, googleProfile: googleProfileRoot(account, googleRoot), refresh, clientFactory });
      return { ...base, ...status, capabilities: { ...base.capabilities, ...status.capabilities, readOnly: 'unavailable', hooks: 'Antigravity manages native hooks and workspace trust. Codeshi does not grant workspace-trust questions automatically.' }, message: 'Google Antigravity connection. Sign in with Google to use the models and allowance available to your account. Coding uses native approvals; read-only work uses Codex or Claude.' };
    } catch (error) {
      const category = error?.category || classifyError(error);
      const missing = category === 'installation';
      return { ...base, installed: !missing, available: category === 'timeout', authenticated: 'unknown', capabilities: { ...base.capabilities, readOnly: 'unavailable' }, error: error?.message || 'Google Antigravity connection status could not be checked.', errorCategory: category, message: error?.message || geminiSetup };
    }
  }
  if (account?.managed && provider === 'gemini') return { ...base, installed: true, authenticated: 'unknown', isolation: 'unsupported', error: 'Added Google accounts need Codeshi’s Google connection. Install it in Settings.' };
  const version = await probeCli(bin, ['--version'], 4000, env);
  // An installed CLI that answers too slowly is unverified, not missing.
  if (version.timedOut) return { ...base, installed: true, errorCategory: 'timeout' };
  if (version.status !== 0) return { ...base, errorCategory: 'installation' };
  base.installed = base.available = true; base.version = version.stdout.trim().slice(0, 200);
  if (provider === 'gemini') {
    if (isAgy(bin)) {
      return { ...base, available: false, authenticated: 'unknown', authMode: 'native-cli', billingSource: 'unknown', capabilities: { ...base.capabilities, approvals: false, readOnly: 'unavailable' }, message: agyUnsupported };
    }
    return { ...base, authMode: process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY ? 'api-key-present' : 'native-cli', billingSource: process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY ? 'api' : 'unknown', message: geminiSetup };
  }
  if (provider === 'claude') {
    const result = await probeCli(bin, ['auth', 'status', '--json'], 5000, env);
    if (result.timedOut) return { ...base, errorCategory: 'timeout' };
    try {
      const status = JSON.parse(result.stdout);
      // An added account is checked to be reading its own folder: a Claude Code that ignored CLAUDE_CONFIG_DIR would report
      // the default sign-in as this account's.
      if (account?.managed && typeof status.configDirectory === 'string' && !sameFolder(status.configDirectory, account.home)) return { ...base, authenticated: 'unknown', isolation: 'failed', error: 'This version of Claude Code didn’t keep the added account’s sign-in in its own folder, so Codeshi won’t use it. Update Claude Code, then try again.' };
      // The CLI says "pro" for Max accounts too; the profile in its config knows the plan and its tier (Max 5x, Max 20x).
      const plan = status.loggedIn === true ? claudePlanName({ subscriptionType: status.subscriptionType, ...readClaudeProfile({ env }) }) : null;
      const identity = status.loggedIn === true ? identityOf('claude', status.email) : null;
      return { ...base, authenticated: status.loggedIn ?? 'unknown', authMode: status.authMethod || status.apiKeySource || 'unknown', billingSource: /oauth|claude.?ai/i.test(status.authMethod || '') ? 'subscription' : /api.?key/i.test(status.authMethod || '') ? 'api' : 'unknown', subscriptionType: status.subscriptionType || null, ...(plan ? { planType: plan } : {}), ...(identity ? { identity } : {}) };
    } catch { return base; }
  }
  const client = new CodexClient({ bin, cwd: workspace, env });
  try {
    await client.initialize();
    const { account: signedIn, requiresOpenaiAuth } = await client.request('account/read', { refreshToken: false });
    let usage = 'unknown';
    try { usage = (await client.request('account/rateLimits/read', {}, 5000)).rateLimits || 'unknown'; } catch {}
    const identity = signedIn ? identityOf('codex', signedIn.email) : null;
    return { ...base, authenticated: signedIn ? (['chatgpt', 'apiKey'].includes(signedIn.type) ? true : 'unknown') : requiresOpenaiAuth === false ? 'unknown' : false, authMode: signedIn?.type || 'unknown', billingSource: signedIn?.type === 'chatgpt' ? 'subscription' : signedIn?.type === 'apiKey' ? 'api' : 'unknown', planType: signedIn?.planType || null, usage, ...(identity ? { identity } : {}) };
  } catch (error) { return { ...base, error: error.message, errorCategory: classifyError(error) }; }
  finally { client.close(); }
}
const sameFolder = (a, b) => { try { return fs.realpathSync(a) === fs.realpathSync(b); } catch { return path.resolve(a) === path.resolve(b); } };
// Plan usage windows, normalized for both providers: [{ id, label, usedPercent, resetsAt, scope? }].
const windowLabel = minutes => minutes >= 10080 ? 'Weekly' : minutes >= 1440 ? 'Daily' : minutes >= 60 ? `${Math.round(minutes / 60)}-hour` : 'Current';
export function codexUsageWindows(limits) {
  return ['primary', 'secondary'].map(id => limits?.[id]).filter(period => typeof period?.usedPercent === 'number').map((period, index) => ({ id: index ? 'secondary' : 'primary', label: windowLabel(period.windowDurationMins), usedPercent: period.usedPercent, resetsAt: Number.isFinite(period.resetsAt) ? new Date(period.resetsAt * 1000).toISOString() : null }));
}
export function claudeUsageWindows(limits) {
  const rows = [['five_hour', '5-hour'], ['seven_day', 'Weekly'], ['seven_day_opus', 'Weekly · Opus', 'opus'], ['seven_day_sonnet', 'Weekly · Sonnet', 'sonnet']].map(([id, label, scope]) => ({ id, label, scope, period: limits?.[id] }));
  for (const [index, period] of (Array.isArray(limits?.model_scoped) ? limits.model_scoped : []).entries()) if (period?.display_name) rows.push({ id: `model-${index}`, label: `Weekly · ${period.display_name}`, scope: String(period.display_name).toLowerCase(), period });
  return rows.filter(row => typeof row.period?.utilization === 'number').map(({ id, label, scope, period }) => ({ id, label, usedPercent: period.utilization, resetsAt: period.resets_at || null, ...(scope ? { scope } : {}) }));
}
const usageCache = new Map();
// Readings are kept per account and sign-in (#186): one account's usage is never another's, and a reading from before a
// sign-in or sign-out isn't used after it. accountId: one account's readings, else all of the agent's.
export function clearUsage(provider, accountId = null) { for (const key of usageCache.keys()) { const [agent, account] = JSON.parse(key); if (agent === provider && (!accountId || account === accountId)) usageCache.delete(key); } }
export function providerUsage(provider, { bin = resolveBinary(provider), workspace = os.homedir(), googleRoot, refresh = false, account = null } = {}) {
  const antigravity = provider === 'gemini' && isAntigravityACP(bin);
  const key = JSON.stringify([provider, account?.accountId || 'existing', account?.revision || 0, bin, antigravity ? null : workspace, googleRoot || null]);
  const cached = usageCache.get(key);
  const ttl = antigravity ? GOOGLE_USAGE_TTL_MS : 60000;
  if (!refresh && cached && Date.now() - cached.at < ttl) return cached.promise;
  const promise = readUsage(provider, bin, workspace, googleRoot, account).catch(error => ({ available: false, reason: error.message || 'Usage could not be read.' })).then(result => ({ provider, ...(account ? { account: account.accountId, accountRevision: account.revision } : {}), checkedAt: new Date().toISOString(), ...result }));
  usageCache.set(key, { at: Date.now(), promise });
  return promise;
}
async function readUsage(provider, bin, workspace, googleRoot, account = null) {
  const env = accountEnvironment(account);
  if (provider === 'gemini') {
    if (isAntigravityACP(bin)) return googleQuota({ bin, googleRoot, googleProfile: googleProfileRoot(account, googleRoot) });
    if (account?.managed) return { available: false, reason: 'Added Google accounts need Codeshi’s Google connection.' };
    return { available: false, reason: 'Gemini CLI does not expose account quota metadata through this connection. Check your Google account for usage and reset times.' };
  }
  if (!bin) return { available: false, reason: 'Install the provider CLI first.' };
  if (provider === 'claude') {
    const { query } = await import('@anthropic-ai/claude-agent-sdk');
    const controller = new AbortController();
    async function* noPrompt() { await new Promise(resolve => controller.signal.addEventListener('abort', resolve, { once: true })); }
    const stream = query({ prompt: noPrompt(), options: { cwd: workspace, pathToClaudeCodeExecutable: bin, env, settingSources: [], settings: { disableAllHooks: true }, mcpServers: {}, strictMcpConfig: true, disallowedTools: ['mcp__*'], abortController: controller } });
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
      // Claude Code only exposes plan usage through an experimental SDK call; treat its absence as "not reported".
      const read = stream.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET;
      if (typeof read !== 'function') return { available: false, reason: 'This Claude Code version does not report plan usage.' };
      const result = await read.call(stream, { skipBehaviors: true });
      const windows = result?.rate_limits_available ? claudeUsageWindows(result.rate_limits) : [];
      return windows.length ? { available: true, plan: claudePlanName({ subscriptionType: result.subscription_type, ...readClaudeProfile({ env }) }), windows } : { available: false, reason: 'Plan usage is reported only for Claude subscription accounts.' };
    } finally { clearTimeout(timeout); controller.abort(); stream.close(); }
  }
  const client = new CodexClient({ bin, cwd: workspace, env });
  try {
    await client.initialize();
    const limits = (await client.request('account/rateLimits/read', {}, 5000)).rateLimits, windows = codexUsageWindows(limits);
    return windows.length ? { available: true, plan: limits?.planType || null, windows } : { available: false, reason: 'Plan usage is not reported for this account.' };
  } finally { client.close(); }
}
const geminiModelsCache = { at: 0, models: null };
async function fetchAgyModels(bin, options = {}) {
  if (!options.refresh && geminiModelsCache.models && Date.now() - geminiModelsCache.at < 300000) {
    return { models: geminiModelsCache.models, source: 'antigravity-cli', manualSelection: true };
  }
  try {
    const probed = await probeCli(bin, ['models'], 15000);
    if (probed.status === 0 && probed.stdout) {
      const lines = probed.stdout.split('\n');
      const models = [];
      for (const line of lines) {
        const clean = line.replace(/^[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]\s*Fetching available models\.\.\./g, '').trim();
        const match = clean.match(/^([a-zA-Z0-9_.-]+)\s+(.+)$/);
        if (match) {
          const id = match[1].trim();
          const displayName = match[2].trim();
          if (id.toLowerCase().startsWith('gemini')) {
            models.push({
              id,
              model: id,
              displayName,
              isDefault: id === 'gemini-3.8-flash-medium',
              supportedReasoningEfforts: [
                { reasoningEffort: 'low', description: 'Low' },
                { reasoningEffort: 'medium', description: 'Medium' },
                { reasoningEffort: 'high', description: 'High' }
              ]
            });
          }
        }
      }
      if (models.length > 0) {
        geminiModelsCache.at = Date.now();
        geminiModelsCache.models = models;
        return { models, source: 'antigravity-cli', manualSelection: true };
      }
    }
  } catch {}
  return { models: [], source: 'unavailable', manualSelection: false, message: agyUnsupported };
}

export async function listModels(provider, options = {}) {
  if (provider === 'gemini') {
    const bin = options.bin || resolveBinary(provider);
    if (isAntigravityACP(bin)) {
      try {
        const result = await sharedGoogleMetadata({ bin, googleRoot: options.googleRoot, googleProfile: googleProfileRoot(options.account, options.googleRoot), refresh: options.refresh, clientFactory: options.clientFactory });
        if (Array.isArray(result?.models) && result.models.length > 0 && result.authenticated !== false) {
          return { ...result, models: result.models.filter(m => String(m.id || m.model || m.value || '').toLowerCase().startsWith('gemini')) };
        }
        const agyBin = resolveBinary('gemini', { googleRoot: options.googleRoot });
        if (agyBin && isAgy(agyBin)) {
          return fetchAgyModels(agyBin, options);
        }
        return result;
      } catch (error) {
        const category = error?.category || classifyError(error);
        return { models: [], source: 'unavailable', manualSelection: false, errorCategory: category, message: error?.message || 'Google models could not be loaded.' };
      }
    }
    if (isAgy(bin)) {
      return fetchAgyModels(bin, options);
    }
    return { models: [], source: 'native-cli', manualSelection: true, message: 'Use the Gemini CLI default or enter a model ID available to your account. The selected model is verified before sending a prompt.' };
  }
  if (provider === 'claude') {
    const { query } = await import('@anthropic-ai/claude-agent-sdk');
    const controller = new AbortController();
    async function* noPrompt() { await new Promise(resolve => controller.signal.addEventListener('abort', resolve, { once: true })); }
    const stream = query({ prompt: noPrompt(), options: { cwd: options.workspace || os.homedir(), pathToClaudeCodeExecutable: options.bin || resolveBinary(provider), env: accountEnvironment(options.account), settingSources: [], settings: { disableAllHooks: true }, mcpServers: {}, strictMcpConfig: true, disallowedTools: ['mcp__*'], abortController: controller } });
    const timeout = setTimeout(() => controller.abort(), 6000);
    try { const models = await stream.supportedModels(); return { models: models.map(model => ({ ...model, id: model.value, model: model.value })), source: 'provider', manualSelection: true }; }
    finally { clearTimeout(timeout); controller.abort(); stream.close(); }
  }
  const client = new CodexClient({ bin: options.bin || resolveBinary(provider), cwd: options.workspace || os.homedir(), env: accountEnvironment(options.account) });
  try { await client.initialize(); const result = await client.request('model/list', { limit: 100, includeHidden: false }); return { models: result.data, source: 'provider', nextCursor: result.nextCursor }; }
  finally { client.close(); }
}
// Sign-in through the agent's own flow, for one account. An added Claude account signs in to a Claude subscription only:
// Claude Console's keyless sign-in is kept outside CLAUDE_CONFIG_DIR, so it couldn't be kept apart from other accounts.
export async function connectAccount(provider, { bin = resolveBinary(provider), workspace = os.homedir(), googleRoot, clientFactory, account = null } = {}) {
  clearUsage(provider, account?.accountId || 'existing');
  const env = accountEnvironment(account), key = loginKey(provider, account);
  if (provider === 'gemini') {
    if (isAntigravityACP(bin)) {
      googleChecks.clear();
      try { return await connectGoogle({ bin, googleRoot, googleProfile: googleProfileRoot(account, googleRoot) }, clientFactory); }
      catch (error) { throw error?.status ? error : Object.assign(error instanceof Error ? error : new Error(String(error)), { status: /timed? out/i.test(error?.message || '') || error?.category === 'timeout' ? 504 : 502 }); }
    }
    if (account?.managed) throw Object.assign(new Error('Added Google accounts need Codeshi’s Google connection. Install it in Settings.'), { status: 409 });
    if (isAgy(bin)) return { started: false, nativeFlow: true, message: 'Sign in to Google using the Antigravity app or CLI (agy), then refresh status in Codeshi.' };
    return { started: false, nativeFlow: true, message: geminiSetup };
  }
  if (!bin) throw Object.assign(new Error('Install the provider CLI first.'), { status: 503 });
  if (provider === 'claude') {
    logins.get(key)?.close(); logins.delete(key);
    const child = spawn(bin, ['auth', 'login', ...(account?.managed ? ['--claudeai'] : [])], { stdio: ['ignore', 'pipe', 'pipe'], cwd: workspace, shell: false, env: withBinaryPath(bin, env) });
    const timer = setTimeout(() => { child.kill('SIGTERM'); if (logins.get(key) === entry) logins.delete(key); }, 10 * 60 * 1000); timer.unref();
    const entry = { close() { clearTimeout(timer); child.kill('SIGTERM'); } };
    logins.set(key, entry);
    child.on('close', () => { clearTimeout(timer); if (logins.get(key) === entry) logins.delete(key); });
    child.on('error', () => {}); child.stdout.resume(); child.stderr.resume();
    return { started: true, nativeFlow: true, message: account?.managed ? 'Claude Code started its own browser sign-in for a Claude subscription. Sign in there with the account you want here, then refresh status.' : 'Claude Code started its own browser authentication flow. Complete sign-in there, then refresh status. All native authentication choices remain available in the installed CLI.' };
  }
  // One Codex sign-in at a time: asking again for the same account shows the one that is open.
  const open = [...logins.entries()].find(([name]) => name.startsWith('codex:'));
  if (open && open[0] === key && open[1].login) return { ...open[1].login, message: 'Codex sign-in is already open. Finish it in your browser, then refresh status.' };
  if (open) throw Object.assign(new Error('Another Codex sign-in is open. Finish it in your browser, or cancel it, then try again.'), { status: 409, category: 'account' });
  const client = new CodexClient({ bin, cwd: workspace, env }); await client.initialize();
  try {
    const login = await client.request('account/login/start', { type: 'chatgpt' });
    const timer = setTimeout(() => entry.close(), 10 * 60 * 1000); timer.unref();
    const entry = { login, close() { clearTimeout(timer); client.close(); if (logins.get(key) === entry) logins.delete(key); } };
    logins.set(key, entry);
    client.on('message', message => { if (message.method === 'account/login/completed') entry.close(); });
    client.on('closed', () => { clearTimeout(timer); if (logins.get(key) === entry) logins.delete(key); });
    return login;
  } catch (error) { client.close(); throw error; }
}
export async function disconnectAccount(provider, { bin = resolveBinary(provider), workspace = os.homedir(), googleRoot, clientFactory, account = null } = {}) {
  clearUsage(provider, account?.accountId || 'existing');
  cancelSignIn(provider, account?.accountId || 'existing');
  const env = accountEnvironment(account);
  if (provider === 'gemini' && isAntigravityACP(bin)) {
    googleChecks.clear();
    try { return await disconnectGoogle({ bin, googleRoot, googleProfile: googleProfileRoot(account, googleRoot) }, clientFactory); }
    catch (error) { throw error?.status ? error : Object.assign(error instanceof Error ? error : new Error(String(error)), { status: /timed? out/i.test(error?.message || '') || error?.category === 'timeout' ? 504 : 502 }); }
  }
  if (provider === 'gemini') throw Object.assign(new Error('Manage Google and Gemini authentication in the native Antigravity or Gemini CLI. Codeshi stores no credentials.'), { status: 400 });
  if (!bin) throw Object.assign(new Error('Install the provider CLI first.'), { status: 503 });
  if (provider === 'claude') { const result = spawnSync(bin, ['auth', 'logout'], { cwd: workspace, encoding: 'utf8', timeout: 5000, shell: false, env: withBinaryPath(bin, env) }); if (result.status !== 0) throw new Error(result.stderr || 'Claude logout failed.'); return { disconnected: true }; }
  const client = new CodexClient({ bin, cwd: workspace, env }); try { await client.initialize(); await client.request('account/logout'); return { disconnected: true }; } finally { client.close(); }
}
