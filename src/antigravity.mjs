import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GeminiClient } from './acp-client.mjs';
import { toolOutput } from './acp-tools.mjs';
import { commandEnvironment, withBinaryPath } from './resolve-binary.mjs';
import { googleRelay, relayEnvironment } from './google-relay.mjs';
import { cleanQuestions } from './agent-questions.mjs';
import { identityOf } from './account-registry.mjs';
import { PLAN_MCP_SERVER, PLAN_MCP_TOOL, parsePlanArguments } from './plan-mcp-server.mjs';

export { PLAN_MCP_SERVER, PLAN_MCP_TOOL };
export const PLAN_MCP_SCRIPT = fileURLToPath(new URL('./plan-mcp-server.mjs', import.meta.url));
export const antigravityPlanPrompt = [
  'For any task with multiple steps, maintain a live checklist using the `update_plan` tool so the user can see your progress.',
  'Create a short plan (3–7 concrete steps) near the start of the task with the current step marked `in_progress`, and call `update_plan` as you complete steps or revise the plan so the checklist stays accurate through completion.',
  'Keep at most one step `in_progress` at a time, and mark finished steps `completed` before giving your final reply.',
  'If the task brief includes an unfinished plan from an earlier turn, update it with `update_plan` to reflect current progress.',
  'Skip `update_plan` for simple single-step questions.',
].join(' ');
export function antigravityPlanMcpServer({ execPath = process.execPath, script = PLAN_MCP_SCRIPT } = {}) {
  return { name: PLAN_MCP_SERVER, command: execPath, args: [script], env: [{ name: 'ELECTRON_RUN_AS_NODE', value: '1' }] };
}
export function isAntigravityPlanTool(tool) {
  const mcp = tool?._meta?.mcp;
  return Boolean(mcp && mcp.server === PLAN_MCP_SERVER && mcp.tool === PLAN_MCP_TOOL);
}
export function antigravityPlanUpdate(tool) {
  return parsePlanArguments(tool?.rawInput);
}

export const isAntigravityACP = bin => /^(?:agy_acp_server(?:\.par|\.exe)?|antigravity-acp)$/i.test(path.basename(bin || ''));
export const antigravityReadOnly = 'Antigravity does not expose a verified read-only mode through this connection. Choose Edit with approvals, or use Codex or Claude for read-only work.';
// Older runtimes without additionalDirectories can still work as a task in one folder.
export const antigravityOneFolder = 'This Antigravity runtime does not support additional workspace folders. Reinstall the Google connection in Settings, run the message as a task in one folder, or choose Codex or Claude for the whole workspace.';
// images: whether its prompts take images, which routing needs before sending a message with images there (#12).
export const antigravityCapabilities = initialized => ({ additionalDirectories: Boolean(initialized.agentCapabilities?.sessionCapabilities?.additionalDirectories), images: initialized.agentCapabilities?.promptCapabilities?.image === true });
// Antigravity sends fixed-choice questions through the permission RPC. Every option is an answer, regardless of
// its permission kind; only the person's selected label may choose its native optionId. ACP cannot take free text.
export function antigravityQuestion({ toolCall, options }) {
  if (!Array.isArray(options) || !options.length) return null;
  const ids = new Set();
  for (const option of options) {
    if (typeof option?.optionId !== 'string' || !option.optionId.trim() || ids.has(option.optionId)) return null;
    ids.add(option.optionId);
  }
  const labels = options.map(option => typeof option.name === 'string' && option.name.trim() || option.optionId);
  const makeQuestions = numbered => cleanQuestions([{ id: toolCall?.toolCallId, header: 'Question', question: toolCall?.title || 'Choose an option.', options: labels.map((label, index) => ({ label: numbered ? `${index + 1}. ${label}` : label })), other: false }]);
  let questions = makeQuestions(false);
  // Labels are bounded and deduplicated by the shared UI. Keep choices distinct even when their names collide.
  if (questions[0]?.options.length !== options.length) questions = makeQuestions(true);
  if (questions[0]?.options.length !== options.length) return null;
  return {
    questions,
    respond(answers) {
      const label = Array.isArray(answers) && answers.length === 1 && Array.isArray(answers[0]) && answers[0].length === 1 ? answers[0][0] : null;
      const index = questions[0].options.findIndex(option => option.label === label);
      return { outcome: index < 0 ? { outcome: 'cancelled' } : { outcome: 'selected', optionId: options[index].optionId } };
    },
  };
}
export function antigravitySessionParams(initialized, { workspace, workspaces = [], reviewSnapshot = false, routingAssessment = false, planTool = true } = {}) {
  const cwd = path.resolve(workspace);
  const additionalDirectories = [...new Set(workspaces.map(folder => path.resolve(folder)))].filter(folder => folder !== cwd);
  if (additionalDirectories.length && !antigravityCapabilities(initialized).additionalDirectories) throw Object.assign(new Error(antigravityOneFolder), { details: { folderChoice: true } });
  const withPlan = !reviewSnapshot && !routingAssessment && planTool !== false;
  return {
    cwd,
    mcpServers: withPlan ? [antigravityPlanMcpServer()] : [],
    ...(additionalDirectories.length ? { additionalDirectories } : {}),
    ...(withPlan ? { _meta: { antigravity: { eagerMcpServers: [PLAN_MCP_SERVER], systemPrompt: { append: antigravityPlanPrompt } } } } : {}),
  };
}
export const defaultGoogleRoot = () => path.join(os.homedir(), '.local/share/throughline/google');
// Gemini's own skill system (#86). Antigravity finds skills in its home's `config/skills` (and a project's `.agents/skills`
// and `.gemini/skills`), and there is no way to give one session a folder of its own. So a run with enabled skills uses a
// Gemini home for that set of skills: `config/skills` holds their copy, and everything else in it links to the profile, so
// the sign-in, saved conversations and trusted folders are the profile's own. Homes are keyed by the copy, so runs with
// different skills never see each other's.
export const skillHome = (googleRoot, folder) => path.join(googleRoot || defaultGoogleRoot(), 'homes', path.basename(folder));
export const homeSkillsFolder = home => path.join(home, 'config', 'skills');
// Symbolic links need extra rights on Windows, so there Gemini gets skills as instructions.
export const skillHomesSupported = (platform = process.platform) => platform !== 'win32';
// Something the runtime replaced in a home, instead of writing through the link, goes back to the profile. Two runs may
// link the same home at once, so a link that is already there is fine.
const link = (target, at) => { try { fs.symlinkSync(target, at); } catch (error) { if (error.code !== 'EEXIST') throw error; } };
function linkProfile(home, profile) {
  for (const name of fs.readdirSync(profile)) {
    if (name === 'config') continue;
    const at = path.join(home, name), target = path.join(profile, name), stat = fs.lstatSync(at, { throwIfNoEntry: false });
    if (stat?.isSymbolicLink()) continue;
    if (stat) { if (stat.isFile() && stat.mtimeMs > fs.statSync(target).mtimeMs) fs.renameSync(at, target); else fs.rmSync(at, { recursive: true, force: true }); }
    link(target, at);
  }
  for (const name of fs.readdirSync(home)) {
    const at = path.join(home, name);
    if (name === 'config' || fs.existsSync(path.join(profile, name)) || fs.lstatSync(at).isSymbolicLink()) continue;
    fs.renameSync(at, path.join(profile, name)); link(path.join(profile, name), at);
  }
}
export function prepareSkillHome(googleRoot, profile, folder) {
  const home = skillHome(googleRoot, folder), skills = homeSkillsFolder(home);
  if (!fs.existsSync(path.join(skills, '.complete'))) {
    const building = `${skills}.${process.pid}.${Date.now()}`;
    try {
      fs.mkdirSync(path.dirname(skills), { recursive: true, mode: 0o700 });
      fs.cpSync(folder, building, { recursive: true });
      try { fs.renameSync(building, skills); } catch (error) { if (!fs.existsSync(path.join(skills, '.complete'))) throw error; }
    } finally { fs.rmSync(building, { recursive: true, force: true }); }
  }
  linkProfile(home, profile);
  return home;
}
// googleProfile: where one Google account keeps its sign-in (#186), laid out like the Google folder: profile/, and homes/
// for runs with skills. The existing account's is the Google folder itself; an added account has its own, and the runtime
// installed in the Google folder is shared by all of them.
export function antigravityInvocation(config) {
  if (config.mode === 'read') throw new Error(antigravityReadOnly);
  const root = config.googleProfile || config.googleRoot || defaultGoogleRoot(), profile = path.join(root, 'profile');
  fs.mkdirSync(profile, { recursive: true, mode: 0o700 });
  const home = config.skills?.folder ? prepareSkillHome(root, profile, config.skills.folder) : profile;
  // The runtime starts the agent's commands without a login shell, so they see only this PATH. An app opened from Finder
  // has a minimal one, without node, gh or anything else the person installed.
  const env = { ...withBinaryPath(config.bin, commandEnvironment()), GEMINI_HOME: home, ANTIGRAVITY_HARNESS_PATH: path.join(path.dirname(config.bin), process.platform === 'win32' ? 'localharness_external.exe' : 'localharness_external') };
  // This connection uses personal Google OAuth. Never fall back to ambient API billing.
  for (const key of Object.keys(env)) if (/^(?:GEMINI_API_KEY|GOOGLE_API_KEY|GOOGLE_APPLICATION_CREDENTIALS|GOOGLE_GENAI_USE_VERTEXAI|AGY_|ANTIGRAVITY_API)/.test(key)) delete env[key];
  return { args: process.platform === 'linux' ? ['--uid='] : [], env: relayEnvironment(env, config.relay), cleanup() { if (home !== profile) try { linkProfile(home, profile); } catch { /* Fixed on the next run. */ } } };
}
// The runtime copies one of its own skills into the folder it runs in, where it shows as an untracked folder and a commit
// can pick it up. Returns what removes that copy after a run: only if this run added it, only that file, and a folder only
// once nothing else is left in it. A project's own skills folder is never touched.
export function removeRuntimeSkill(workspace) {
  const skills = path.join(workspace, 'skills'), folder = path.join(skills, 'system', 'run-workflow'), file = path.join(folder, 'SKILL.md');
  if (fs.existsSync(file)) return () => {};
  return () => {
    try {
      const text = fs.readFileSync(file, 'utf8');
      if (!/^name: run-workflow$/m.test(text) || !/^\s*namespace: system$/m.test(text)) return;
      fs.rmSync(file);
      for (const directory of [folder, path.dirname(folder), skills]) fs.rmdirSync(directory);
    } catch { /* Absent, or a folder that still holds something else. */ }
  };
}
// The relay is a convenience: without it the runtime connects directly, as it would on its own.
export const antigravityRelay = (options, { commands = false } = {}) => options.relay !== undefined ? Promise.resolve(options.relay) : googleRelay({ commands }).catch(() => null);
// On Windows, the standalone agy_acp_server.exe bundle takes ~20+ seconds to unpack and initialize.
export const antigravityInitializeTimeout = (platform = process.platform) => platform === 'win32' ? 45000 : 15000;
// Metadata and usage probes spawn a fresh runtime, initialize, and open a session (plus /usage), which routinely takes
// 5–12s on macOS and longer on Windows. Keep probe budgets above initialize + session setup so probes finish cleanly.
export const antigravityProbeTimeout = (platform = process.platform) => antigravityInitializeTimeout(platform) + 15000;
// Antigravity's runtime reports fatal backend/executor errors by failing in-flight tool updates with this text and
// still resolving session/prompt with end_turn. Real shell failures carry an integer exit code and are ordinary steps.
const antigravityTerminationText = /^(Encountered retryable error from model provider:\s*)?Agent execution terminated due to error\.\s*(?:\(([\s\S]*)\))?/;
export function antigravityToolTermination(tool) {
  if (!tool || tool.status !== 'failed') return null;
  const raw = tool.rawOutput;
  if (raw && typeof raw === 'object' && (Number.isInteger(raw.exitCode) || Number.isInteger(raw.exit_code))) return null;
  const output = toolOutput(tool);
  const match = output.match(antigravityTerminationText);
  if (!match) return null;
  return { retryable: Boolean(match[1]), raw: output, detail: (match[2] || '').replace(/^"|"$/g, '').trim() };
}
export function antigravityResponseError(text) {
  const reply = String(text || '').trim();
  if (!reply) return null;
  if (/^Usage Limit Reached\r?\n\r?\nYou have reached your current quota for this period\./.test(reply)) return reply;
  if (/^Agent execution error:\s+(?:model unreachable|iterateResponseStream|agent executor error|Error \d{3}\b)/i.test(reply)) return reply;
  return null;
}
export function antigravityExecutionError(terminated, response = '') {
  const reply = String(response || '').trim();
  const canned = antigravityResponseError(reply);
  if (terminated) {
    // A retryable provider error can recover and finish with a normal reply.
    if (terminated.retryable && reply && !canned && !terminated.raw.includes(reply)) return null;
  } else if (!canned) return null;
  const combined = `${reply}\n${terminated?.raw || ''}`;
  const category = /usage.?limit|rate.?limit|quota|\b429\b|RESOURCE_EXHAUSTED|credits?.*(?:exhaust|deplet)/i.test(combined) ? 'quota'
    : /unauth|not.?logged|login|sign.?in|authenticat|\b401\b/i.test(combined) ? 'authentication'
    : /timed? out|ETIMEDOUT|DEADLINE_EXCEEDED|\b504\b/i.test(combined) ? 'timeout'
    : /Bad Gateway|model unreachable|Failed to connect|CCPAConnectionError|iterateResponseStream|URLError|SSLEOFError|\b50[23]\b|UNAVAILABLE/i.test(combined) ? 'network'
    : 'execution';
  let message;
  if (category === 'quota' && /^Usage Limit Reached\b/i.test(reply)) message = reply.slice(0, 600);
  else if (canned) message = reply.slice(0, 600);
  else if (reply) {
    const code = terminated?.detail?.match(/\bError\s+(\d{3})\b/);
    const suffix = code && !reply.includes(code[1]) ? ` (Error ${code[1]})` : '';
    message = `Antigravity ended the turn with an error: ${reply.slice(0, 450)}${suffix}`;
  } else {
    message = `Antigravity ended the turn with an error: ${(terminated.detail || terminated.raw).slice(0, 500)}`;
  }
  return Object.assign(new Error(message), { category });
}
// The runtime reports a failed Google request as a bare "Internal error"; its log says what actually went wrong.
export function googleConnectionError(error, log) {
  if (/timed? out/i.test(error?.message || '')) return Object.assign(new Error(error.message), { category: 'timeout' });
  if (!/CCPAConnectionError|Network connection failed|URLError|SSLEOFError|timed out/i.test(log || '')) return error;
  return Object.assign(new Error('Codeshi could not reach Google’s Antigravity service. Check your internet connection, then refresh the Gemini status.'), { category: 'network' });
}
export const initializeAntigravity = (client, timeout = antigravityInitializeTimeout()) => client.request('initialize', { protocolVersion: 1, clientInfo: { name: 'throughline', version: '0.11.0' }, clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: false } }, timeout);
export function verifyAntigravity(initialized) {
  const version = initialized.agentInfo?.version?.match(/^(\d+)\.(\d+)\.(\d+)/);
  if (initialized.protocolVersion !== 1 || initialized.agentInfo?.name !== 'antigravity-acp' || !version || +version[1] < 1 || +version[1] === 1 && (+version[2] < 4 || +version[2] === 4 && +version[3] < 5)) throw new Error('Antigravity ACP 1.4.5 or newer is required. Reinstall the Google connection in Settings.');
}
const leaves = options => (options || []).flatMap(option => option.options ? leaves(option.options) : [option]);
const effortOption = options => options?.find(option => ['thinking_level', 'thought_level'].includes(option.id));
const levelOrder = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
// Each model has its own thinking levels (Gemini Carbon stops at high while Neon offers xhigh). A level the chosen model
// doesn't offer, from a setting saved for another model, becomes the closest offered level at or below it.
export function nearestThinkingLevel(requested, offered) {
  if (offered.includes(requested)) return requested;
  const rank = levelOrder.indexOf(requested), known = offered.filter(level => levelOrder.includes(level));
  if (rank < 0 || !known.length) return null;
  const below = known.filter(level => levelOrder.indexOf(level) <= rank);
  const pick = list => list.reduce((best, level) => Math.abs(levelOrder.indexOf(level) - rank) < Math.abs(levelOrder.indexOf(best) - rank) ? level : best);
  return pick(below.length ? below : known);
}
export async function configureAntigravitySession(client, session, config) {
  for (let [id, value] of [['mode', 'default'], ...(config.model ? [['model', config.model]] : []), ...(config.effort ? [['thinking_level', config.effort]] : [])]) {
    const option = session.configOptions?.find(option => option.id === id || id === 'thinking_level' && option.id === 'thought_level');
    const offered = leaves(option?.options).map(entry => entry?.value).filter(entry => typeof entry === 'string' && entry);
    if (id === 'thinking_level' && option) value = nearestThinkingLevel(value, offered) || value;
    if (!option || !offered.includes(value)) {
      const detail = id === 'model' || id === 'thinking_level' ? ` (${value}${offered.length ? `; offered: ${offered.join(', ')}` : ''})` : '';
      throw Object.assign(new Error(`Antigravity does not offer the requested ${id}${detail}. No prompt was sent.`), {
        code: 'antigravity_option_unavailable',
        category: 'execution',
        configId: id,
        requestedValue: value,
        offeredValues: offered,
      });
    }
    if (option.currentValue !== value) {
      const result = await client.request('session/set_config_option', { sessionId: session.sessionId, configId: option.id, value });
      if (Array.isArray(result?.configOptions)) session.configOptions = result.configOptions;
    }
    if (session.configOptions?.find(row => row.id === option.id)?.currentValue !== value) throw new Error(`Antigravity did not confirm ${id}. No prompt was sent.`);
  }
}
export function antigravityAccount(session) {
  const tier = session?._meta?.antigravity?.tier;
  return { authenticated: true, authMode: 'google-oauth', billingSource: tier?.id && tier?.name ? 'subscription' : 'unknown', ...(tier?.name ? { planType: String(tier.name).slice(0, 120) } : {}) };
}
// Which Google account a session is, kept only as a hash, when the runtime says (#186). Only an account check reports it.
export function antigravityIdentity(session) {
  const meta = session?._meta?.antigravity;
  return identityOf('gemini', meta?.email || meta?.user?.email || meta?.account?.email);
}

// Each Antigravity metadata or quota check opens a throwaway session whose cwd is `<GEMINI_HOME>/metadata`.
// The runtime persists every session as `.db`/`.db-shm`/`.db-wal`/`.meta` under `antigravity-acp/conversations/`
// and exposes no delete RPC (#213). Remove each probe session once its client exits, and sweep older probe
// sessions in the background without ever touching real conversations.
const SESSION_ID_PATTERN = /^[A-Za-z0-9._-]+$/;
const PROBE_SWEEP_INTERVAL_MS = 60 * 60 * 1000;
const PROBE_SWEEP_MIN_AGE_MS = 60 * 1000;
const activeProbeSessions = new Set();
const sweptProbeHomes = new Map();
export const antigravityConversationsDir = geminiHome => path.join(geminiHome, 'antigravity-acp', 'conversations');
export const antigravityBrainDir = geminiHome => path.join(geminiHome, 'antigravity-acp', 'brain');
function sameFilesystemPath(a, b, platform = process.platform) {
  const norm = value => {
    const resolved = path.resolve(value);
    return platform === 'win32' ? resolved.toLowerCase() : resolved;
  };
  if (norm(a) === norm(b)) return true;
  try { return norm(fs.realpathSync(a)) === norm(fs.realpathSync(b)); } catch { return false; }
}
export function trackProbeSession(sessionId) {
  if (typeof sessionId === 'string' && SESSION_ID_PATTERN.test(sessionId)) activeProbeSessions.add(sessionId);
}
export function removeAntigravitySession(geminiHome, sessionId) {
  if (!geminiHome || typeof sessionId !== 'string' || !SESSION_ID_PATTERN.test(sessionId)) return;
  const conversations = antigravityConversationsDir(geminiHome);
  for (const suffix of ['.db', '.db-shm', '.db-wal', '.meta']) {
    try { fs.rmSync(path.join(conversations, `${sessionId}${suffix}`), { force: true }); } catch {}
  }
  try { fs.rmSync(path.join(antigravityBrainDir(geminiHome), sessionId), { recursive: true, force: true }); } catch {}
}
export async function sweepAntigravityProbeSessions(geminiHome, { minAgeMs = PROBE_SWEEP_MIN_AGE_MS, activeIds = activeProbeSessions, now = Date.now } = {}) {
  if (!geminiHome) return { removed: 0 };
  const conversations = antigravityConversationsDir(geminiHome);
  const metadataDir = path.join(geminiHome, 'metadata');
  let dir;
  try { dir = await fs.promises.opendir(conversations); }
  catch (error) { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return { removed: 0 }; throw error; }
  let removed = 0, seen = 0;
  try {
    for await (const entry of dir) {
      if (++seen % 50 === 0) await new Promise(resolve => setImmediate(resolve));
      if (!entry.name.endsWith('.meta')) continue;
      const sessionId = entry.name.slice(0, -5);
      if (!SESSION_ID_PATTERN.test(sessionId) || activeIds?.has(sessionId)) continue;
      const metaPath = path.join(conversations, entry.name);
      try {
        const stat = await fs.promises.stat(metaPath);
        if (!stat.isFile() || now() - stat.mtimeMs < minAgeMs) continue;
        const meta = JSON.parse(await fs.promises.readFile(metaPath, 'utf8'));
        if (typeof meta?.cwd !== 'string' || !sameFilesystemPath(meta.cwd, metadataDir)) continue;
      } catch { continue; }
      for (const suffix of ['.db', '.db-shm', '.db-wal', '.meta']) {
        try { await fs.promises.rm(path.join(conversations, `${sessionId}${suffix}`), { force: true }); } catch {}
      }
      try { await fs.promises.rm(path.join(antigravityBrainDir(geminiHome), sessionId), { recursive: true, force: true }); } catch {}
      removed++;
    }
  } finally {
    try { await dir.close(); } catch {}
  }
  return { removed };
}
export function scheduleProbeSessionSweep(geminiHome, { force = false } = {}) {
  if (!geminiHome) return null;
  const key = path.resolve(geminiHome);
  if (!fs.existsSync(antigravityConversationsDir(key))) return null;
  const state = sweptProbeHomes.get(key) || { running: false, lastAt: 0 };
  if (state.running || !force && Date.now() - state.lastAt < PROBE_SWEEP_INTERVAL_MS) return null;
  state.running = true;
  sweptProbeHomes.set(key, state);
  return sweepAntigravityProbeSessions(key)
    .catch(() => ({ removed: 0 }))
    .finally(() => { state.running = false; state.lastAt = Date.now(); });
}
function waitForChildClose(child, timeoutMs = 2000) {
  if (!child || typeof child.once !== 'function' || child.exitCode != null || child.signalCode != null) return Promise.resolve();
  return new Promise(resolve => {
    let settled = false;
    const finish = () => { if (settled) return; settled = true; clearTimeout(timer); child.off?.('close', finish); resolve(); };
    const timer = setTimeout(finish, timeoutMs);
    timer.unref?.();
    child.once('close', finish);
  });
}
export async function closeProbeClient(client, geminiHome, sessionId, { sweep = true } = {}) {
  activeClients.delete(client);
  client.close();
  await waitForChildClose(client.child);
  if (sessionId) {
    activeProbeSessions.delete(sessionId);
    removeAntigravitySession(geminiHome, sessionId);
  }
  if (sweep && geminiHome) scheduleProbeSessionSweep(geminiHome);
}

const connections = new Map(), activeClients = new Set();
export function closeGoogleConnections() {
  for (const entry of connections.values()) entry.client.close();
  connections.clear();
  for (const client of activeClients) client.close();
  activeClients.clear();
}
export function createGoogleMetadataClient({ bin, googleRoot, googleProfile, relay }, clientFactory) {
  const options = antigravityInvocation({ bin, googleRoot, googleProfile, mode: 'edit', relay });
  const geminiHome = options.env.GEMINI_HOME;
  const cwd = path.join(geminiHome, 'metadata'); fs.mkdirSync(cwd, { recursive: true, mode: 0o700 });
  const client = clientFactory({ bin, cwd, ...options });
  activeClients.add(client);
  client.child?.once?.('close', () => activeClients.delete(client));
  // Metadata and login never grant tool, workspace-trust or question requests.
  client.on('message', message => { if (message.id !== undefined) client.send({ id: message.id, error: { code: -32601, message: 'No tools are permitted during connection setup.' } }); });
  let log = ''; client.on('diagnostic', text => { log = String(text); });
  return { client, cwd, geminiHome, log: () => log };
}
export async function googleMetadata(options, clientFactory = options => new GeminiClient(options)) {
  const { client, cwd, geminiHome, log } = createGoogleMetadataClient({ ...options, relay: await antigravityRelay(options) }, clientFactory);
  let sessionId = null;
  try {
    const initialized = await initializeAntigravity(client);
    verifyAntigravity(initialized);
    const capabilities = antigravityCapabilities(initialized);
    try {
      const session = await client.request('session/new', { cwd, mcpServers: [] }, 15000);
      sessionId = typeof session?.sessionId === 'string' ? session.sessionId : null;
      trackProbeSession(sessionId);
      const model = session.configOptions?.find(option => option.id === 'model');
      const efforts = option => leaves(option?.options).filter(row => typeof row.value === 'string').map(row => ({ reasoningEffort: row.value, description: row.name || row.value }));
      const rows = leaves(model?.options).filter(row => typeof row.value === 'string'), byModel = new Map();
      // The levels the session lists belong to its current model, so switch through the others to read theirs. This only
      // changes the throwaway metadata session's settings; no prompt is sent. A model that can't be read keeps the session's.
      if (model) {
        byModel.set(model.currentValue, efforts(effortOption(session.configOptions)));
        for (const row of rows) {
          if (byModel.has(row.value)) continue;
          try {
            const result = await client.request('session/set_config_option', { sessionId: session.sessionId, configId: 'model', value: row.value }, 10000);
            if (Array.isArray(result?.configOptions)) byModel.set(row.value, efforts(effortOption(result.configOptions)));
          } catch {}
        }
      }
      const fallback = efforts(effortOption(session.configOptions));
      const models = rows.map(row => ({ id: row.value, model: row.value, displayName: row.name || row.value, description: row.description || '', isDefault: row.value === model.currentValue, supportedReasoningEfforts: byModel.get(row.value) || fallback }));
      const identity = antigravityIdentity(session);
      return { installed: true, available: true, version: initialized.agentInfo.version, ...antigravityAccount(session), ...(identity ? { identity } : {}), models, capabilities, source: 'antigravity-acp', manualSelection: false };
    } catch (error) {
      if (!/authenticat|sign.?in|login/i.test(error.message)) throw googleConnectionError(error, log());
      return { installed: true, available: true, version: initialized.agentInfo.version, authenticated: false, authMode: 'google-oauth', billingSource: 'unknown', models: [], capabilities, source: 'antigravity-acp', manualSelection: false, message: 'Sign in with Google to see the models available to your Antigravity account.' };
    }
  } catch (error) { throw googleConnectionError(error, log()); }
  finally { await closeProbeClient(client, geminiHome, sessionId); }
}
export async function connectGoogle(options, clientFactory = options => new GeminiClient(options)) {
  const key = options.googleProfile || options.googleRoot || defaultGoogleRoot();
  const current = connections.get(key); if (current) return { started: true, nativeFlow: true, authUrl: current.url, message: 'Google sign-in is already open. Complete it in your browser, then refresh status.' };
  const { client } = createGoogleMetadataClient({ ...options, relay: await antigravityRelay(options) }, clientFactory);
  try {
    const initialized = await initializeAntigravity(client);
    verifyAntigravity(initialized);
    if (!initialized.authMethods?.some(method => method.id === 'oauth-personal')) throw new Error('This runtime does not offer personal Google sign-in.');
    const entry = { client, url: null }; connections.set(key, entry);
    let urlReady; const firstURL = new Promise(resolve => { urlReady = resolve; });
    client.on('diagnostic', chunk => {
      for (const value of chunk.split(/\r?\n/).slice(0, -1).join('\n').match(/https:\/\/accounts\.google\.com\/[^\s<>"']+/g) || []) { try { const url = new URL(value); if (url.protocol === 'https:' && url.hostname === 'accounts.google.com') { entry.url = url.href; urlReady(); } } catch {} }
    });
    const authentication = client.request('authenticate', { methodId: 'oauth-personal' }, 10 * 60 * 1000);
    let completed = false, failure;
    const done = authentication.then(() => { completed = true; }, error => { failure = error; }).finally(() => { connections.delete(key); activeClients.delete(client); client.close(); });
    let timer;
    await Promise.race([done, firstURL, new Promise(resolve => { timer = setTimeout(resolve, 8000); })]); clearTimeout(timer);
    if (failure) throw failure;
    return { started: !completed, nativeFlow: true, ...(entry.url ? { authUrl: entry.url } : {}), message: completed ? 'Google sign-in completed. Refresh status to load your models.' : 'Complete Google sign-in in your browser, then refresh status. Credentials are managed by the official Antigravity runtime.' };
  } catch (error) { activeClients.delete(client); client.close(); connections.delete(key); throw error; }
}
export async function disconnectGoogle(options, clientFactory = options => new GeminiClient(options)) {
  const key = options.googleProfile || options.googleRoot || defaultGoogleRoot(), current = connections.get(key); current?.client.close(); connections.delete(key);
  const { client } = createGoogleMetadataClient({ ...options, relay: await antigravityRelay(options) }, clientFactory);
  try { const initialized = await initializeAntigravity(client); if (!initialized.agentCapabilities?.auth?.logout) throw new Error('Manage sign-out in the native Antigravity client.'); await client.request('logout'); return { disconnected: true }; }
  finally { activeClients.delete(client); client.close(); }
}
