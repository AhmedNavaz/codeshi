// Newer versions of Claude Code and Codex. Codeshi lists only the models the installed agent reports, so an old one
// hides newer models. Once a day the latest version number is read from the public npm registry (nothing about this
// computer is sent), and an update is the agent's own `update` command, run only when the person asks for it.
import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { atomicJSON } from './patches.mjs';
import { probeCli } from './cli-probe.mjs';
import { commandEnvironment, resolveBinary, withBinaryPath } from './resolve-binary.mjs';

const PACKAGES = { codex: '@openai/codex', claude: '@anthropic-ai/claude-code' };
const NAMES = { codex: 'Codex', claude: 'Claude Code' };
const DAY = 24 * 60 * 60 * 1000, HOUR = 60 * 60 * 1000;
// A slow download can take a long time, and stopping an installer half way can leave the agent broken.
const UPDATE_TIMEOUT = 2 * HOUR;

export const versionNumber = text => String(text || '').match(/\d+\.\d+\.\d+/)?.[0] || null;
export function isNewer(latest, installed) {
  if (!latest || !installed) return false;
  const a = latest.split('.').map(Number), b = installed.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}
// A copy that comes inside an app or an editor extension is updated by that app, not by its own command.
export function managedBy(file) {
  const where = String(file).replaceAll('\\', '/');
  if (/\/(ChatGPT|Codex)\.app\//.test(where)) return 'app';
  return /\/\.vscode(-insiders)?\/extensions\//.test(where) ? 'extension' : null;
}
const lastLines = text => String(text || '').replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').split(/[\r\n]+/).map(line => line.trim()).filter(Boolean).slice(-3).join(' ').slice(-400);

const runUpdate = (bin, env) => new Promise(resolve => {
  const child = execFile(bin, ['update'], { encoding: 'utf8', timeout: UPDATE_TIMEOUT, maxBuffer: 16 * 1024 * 1024, shell: false, env },
    (error, stdout, stderr) => resolve({ ok: !error, output: `${stdout || ''}\n${stderr || ''}` }));
  child.stdin?.end();
});

export function createAgentUpdates({ file, enabled = () => true, bins = {}, resolve = provider => resolveBinary(provider, { override: bins[provider] }),
  probe = probeCli, run = runUpdate, fetchImpl = (...args) => fetch(...args), now = Date.now } = {}) {
  let latest = {};
  try { latest = JSON.parse(fs.readFileSync(file, 'utf8')).latest || {}; } catch { /* Nothing checked yet. */ }
  const failedAt = {}, installed = new Map(), jobs = {};

  async function latestVersion(provider) {
    const saved = latest[provider];
    if (saved && now() - saved.at < DAY) return saved.version;
    if (failedAt[provider] && now() - failedAt[provider] < HOUR) return saved?.version || null;
    try {
      const response = await fetchImpl(`https://registry.npmjs.org/${PACKAGES[provider]}/latest`, { signal: AbortSignal.timeout(5000) });
      const version = response.ok ? versionNumber((await response.json()).version) : null;
      if (!version) throw new Error('No version reported.');
      latest = { ...latest, [provider]: { version, at: now() } };
      try { atomicJSON(file, { latest }); } catch { /* Asked again after a restart. */ }
      return version;
    } catch { failedAt[provider] = now(); return saved?.version || null; }
  }

  // Asked again only when the program behind the path changes, such as after an update.
  async function inspect(bin) {
    let real, stat;
    try { real = fs.realpathSync(bin); stat = fs.statSync(real); } catch { return null; }
    const key = `${real}\0${stat.mtimeMs}\0${stat.size}`, known = installed.get(bin);
    if (known?.key === key) return known;
    const env = withBinaryPath(bin, commandEnvironment());
    const answered = await probe(bin, ['--version'], 4000, env), version = answered.status === 0 ? versionNumber(answered.stdout) : null;
    if (!version) return null;
    const help = await probe(bin, ['--help'], 4000, env);
    const info = { key, version, managedBy: managedBy(real), hasUpdate: /^\s*update\b/m.test(help.stdout || '') };
    installed.set(bin, info);
    return info;
  }

  async function agent(provider) {
    const bin = resolve(provider), info = bin ? await inspect(bin) : null;
    if (!info) return null;
    const newest = await latestVersion(provider);
    return { installed: info.version, latest: newest, available: isNewer(newest, info.version), managedBy: info.managedBy,
      canUpdate: info.hasUpdate && !info.managedBy, command: info.hasUpdate && !info.managedBy ? `${provider} update` : null };
  }

  async function view() {
    const on = enabled(), agents = {};
    await Promise.all(Object.keys(PACKAGES).map(async provider => {
      const found = on ? await agent(provider) : null, job = jobs[provider];
      if (found || job) agents[provider] = { ...found, ...(job ? { job } : {}) };
    }));
    return { enabled: on, agents };
  }

  // Starts the update and returns at once; view() reports how it went.
  async function update(provider) {
    const fail = (message, status = 409) => { throw Object.assign(new Error(message), { status }); };
    if (!Object.hasOwn(PACKAGES, provider)) fail('Codeshi can update Claude Code and Codex.', 404);
    if (jobs[provider]?.status === 'running') return;
    const job = jobs[provider] = { status: 'running', startedAt: new Date(now()).toISOString() };
    try {
      const bin = resolve(provider), before = bin ? await inspect(bin) : null;
      if (!before?.hasUpdate || before.managedBy) fail(`Codeshi can’t update this copy of ${NAMES[provider]}. Update it where you installed it.`);
      const finished = run(bin, withBinaryPath(bin, commandEnvironment())).then(async result => {
        installed.delete(bin);
        const after = (await inspect(bin))?.version || null, newest = await latestVersion(provider);
        const updated = after && (after !== before.version || !isNewer(newest, after));
        jobs[provider] = updated ? { status: 'done', version: after }
          : { status: 'failed', version: after || before.version, message: lastLines(result.output) };
      }).catch(error => { jobs[provider] = { status: 'failed', version: before.version, message: lastLines(error.message) }; });
      Object.defineProperty(job, 'finished', { value: finished });
    } catch (error) { delete jobs[provider]; throw error; }
  }

  return { view, update, job: provider => jobs[provider] || null };
}
