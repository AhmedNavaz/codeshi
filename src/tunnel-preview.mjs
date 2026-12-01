import { execFile, spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { shareTarget } from './lan-preview.mjs';

const execFileAsync = promisify(execFile);

// Free away-from-home live preview using Cloudflare Quick Tunnels (cloudflared tunnel --url <localUrl>).
// Zero server costs, no account needed, no manual install: if cloudflared isn't already on the computer, Codeshi
// downloads the official SHA-256-verified binary into its own data folder on first use and caches it for instant
// launches afterwards. Tunnels close when stopped, after TUNNEL_IDLE, or when Codeshi exits.
export const TUNNEL_IDLE = 30 * 60_000;
export const TUNNEL_LIMIT = 2;
export const CLOUDFLARED_VERSION = '2026.11.2';
const START_TIMEOUT_MS = 16_000;
const INSTALL_WAIT_MS = 6_000;
const DOWNLOAD_TIMEOUT_MS = 120_000;
const URL_PATTERN = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;
const CANDIDATES = ['/opt/homebrew/bin/cloudflared', '/usr/local/bin/cloudflared', '/usr/bin/cloudflared', 'cloudflared'];

const CLOUDFLARED_ASSETS = {
  'darwin-arm64': { name: 'cloudflared-darwin-arm64.tgz', sha256: 'f6d58eeec91ad1ec5fd1f7e4a587303772929b2625be5d24068033851c36ff55', tgz: true },
  'darwin-x64': { name: 'cloudflared-darwin-amd64.tgz', sha256: '6153d9ec629174882a3adbff2f7dc5a24b4f3bdd7ccc38eaa84fba26eb890311', tgz: true },
  'win32-x64': { name: 'cloudflared-windows-amd64.exe', sha256: '555b46c85582461d189cac30d14ad05480d612613801be9f110b8ce08c5b2113', tgz: false },
  'win32-arm64': { name: 'cloudflared-windows-amd64.exe', sha256: '555b46c85582461d189cac30d14ad05480d612613801be9f110b8ce08c5b2113', tgz: false },
  'win32-ia32': { name: 'cloudflared-windows-386.exe', sha256: '272154d4b8a83a2a9bd55502ab27e721838c42772396751eb5a5fc4739c9f23a', tgz: false },
  'linux-x64': { name: 'cloudflared-linux-amd64', sha256: '56f13335143ec0e22772963290683a84a04114a35ec64cbc794a4d39ff9bb8cf', tgz: false },
  'linux-arm64': { name: 'cloudflared-linux-arm64', sha256: '04a7b7f08bce85d56b26ffe1fdbfbb21a074495a363d16f0783c40e25b5c5281', tgz: false },
};

export function cloudflaredAsset(platform = process.platform, arch = process.arch) {
  const entry = CLOUDFLARED_ASSETS[`${platform}-${arch}`];
  if (!entry) return null;
  return {
    ...entry,
    url: `https://github.com/cloudflare/cloudflared/releases/download/${CLOUDFLARED_VERSION}/${entry.name}`,
  };
}

export function managedCloudflaredPath(dataRoot, platform = process.platform) {
  const base = dataRoot || path.join(os.homedir(), '.codeshi');
  return path.join(base, 'bin', platform === 'win32' ? 'cloudflared.exe' : 'cloudflared');
}

function isExecutable(filePath, platform = process.platform) {
  try {
    fs.accessSync(filePath, platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK);
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

export function findCloudflared({ dataRoot = null, platform = process.platform } = {}) {
  if (dataRoot) {
    const managed = managedCloudflaredPath(dataRoot, platform);
    if (isExecutable(managed, platform)) return managed;
  }
  for (const candidate of CANDIDATES) {
    if (candidate.startsWith('/')) {
      if (isExecutable(candidate, platform)) return candidate;
    } else {
      const check = spawnSync(platform === 'win32' ? 'where' : 'which', [candidate], { encoding: 'utf8', timeout: 2000 });
      if (check.status === 0) {
        const found = String(check.stdout || '').trim().split(/\r?\n/)[0]?.trim();
        if (found && isExecutable(found, platform)) return found;
      }
    }
  }
  return null;
}

export async function downloadCloudflared({
  dataRoot = null,
  platform = process.platform,
  arch = process.arch,
  fetchImpl = fetch,
  signal = null,
  onProgress = null,
} = {}) {
  const asset = cloudflaredAsset(platform, arch);
  if (!asset) {
    throw Object.assign(new Error(`Automatic Live Tunnel setup isn’t available for ${platform}/${arch}.`), { status: 409, code: 'CLOUDFLARED_UNSUPPORTED' });
  }
  const dest = managedCloudflaredPath(dataRoot, platform);
  const binDir = path.dirname(dest);
  fs.mkdirSync(binDir, { recursive: true });

  const suffix = randomBytes(6).toString('hex');
  const partFile = path.join(binDir, `.cloudflared-${suffix}.part`);
  const extractDir = asset.tgz ? path.join(binDir, `.cloudflared-extract-${suffix}`) : null;

  const combinedSignal = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)])
    : AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS);

  try {
    const response = await fetchImpl(asset.url, { redirect: 'follow', signal: combinedSignal });
    if (!response.ok || !response.body) {
      throw Object.assign(new Error(`Couldn’t download the Live Tunnel helper (HTTP ${response.status}).`), { status: 502 });
    }

    const total = Number(response.headers.get('content-length')) || 0;
    let received = 0;
    const hash = createHash('sha256');
    const out = fs.createWriteStream(partFile, { mode: 0o600 });

    try {
      for await (const chunk of response.body) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        hash.update(buf);
        received += buf.length;
        if (!out.write(buf)) await new Promise(resolve => out.once('drain', resolve));
        if (total > 0) onProgress?.({ percent: Math.min(99, Math.round((received / total) * 100)) });
      }
      await new Promise((resolve, reject) => out.end(err => (err ? reject(err) : resolve())));
    } catch (err) {
      out.destroy();
      throw err;
    }

    const digest = hash.digest('hex');
    if (digest !== asset.sha256) {
      throw Object.assign(new Error('Downloaded Live Tunnel helper failed integrity verification. Please try again.'), { status: 502 });
    }

    if (asset.tgz) {
      fs.mkdirSync(extractDir, { recursive: true });
      await execFileAsync('tar', ['-xzf', partFile, '-C', extractDir], { timeout: 30_000 });
      const extracted = path.join(extractDir, 'cloudflared');
      if (!fs.existsSync(extracted) || !fs.statSync(extracted).isFile()) {
        throw Object.assign(new Error('Downloaded Live Tunnel archive didn’t contain cloudflared.'), { status: 502 });
      }
      fs.chmodSync(extracted, 0o755);
      fs.renameSync(extracted, dest);
    } else {
      if (platform !== 'win32') fs.chmodSync(partFile, 0o755);
      fs.renameSync(partFile, dest);
    }
    onProgress?.({ percent: 100 });
    return dest;
  } finally {
    try { fs.rmSync(partFile, { force: true }); } catch { /* Ignore. */ }
    if (extractDir) { try { fs.rmSync(extractDir, { recursive: true, force: true }); } catch { /* Ignore. */ } }
  }
}

export function createTunnelShares({
  dataRoot = null,
  now = Date.now,
  idle = TUNNEL_IDLE,
  limit = TUNNEL_LIMIT,
  installWaitMs = INSTALL_WAIT_MS,
  startTimeoutMs = START_TIMEOUT_MS,
  findBinary = () => findCloudflared({ dataRoot }),
  downloadBinary = ({ signal, onProgress }) => downloadCloudflared({ dataRoot, signal, onProgress }),
  canAutoDownload = () => Boolean(cloudflaredAsset()),
  spawnProcess = spawn,
} = {}) {
  const tunnels = new Map();
  let cachedBin = undefined;
  let installPromise = null;
  let installAbort = null;
  let installProgress = null;
  let installError = null;

  const binary = () => {
    if (cachedBin !== undefined) return cachedBin;
    cachedBin = findBinary();
    return cachedBin;
  };
  const sweep = setInterval(() => {
    for (const tunnel of [...tunnels.values()]) if (now() - tunnel.usedAt > idle) stop(tunnel.id);
  }, 60_000);
  sweep.unref?.();

  function stop(id) {
    const tunnel = tunnels.get(id);
    if (!tunnel) return false;
    tunnels.delete(id);
    try { tunnel.child?.kill('SIGTERM'); } catch { /* Already exited. */ }
    return true;
  }

  function view(tunnel, pathName = '/') {
    const cleanPath = pathName && pathName !== '/' ? pathName : '';
    return {
      id: tunnel.id,
      target: tunnel.target.href,
      url: `${tunnel.publicUrl}${cleanPath}`,
      publicUrl: tunnel.publicUrl,
      idleMinutes: Math.round(idle / 60_000),
    };
  }

  function ensureInstall() {
    if (installPromise) return installPromise;
    installAbort = new AbortController();
    installProgress = { percent: null };
    installError = null;
    const promise = Promise.resolve()
      .then(() => downloadBinary({ signal: installAbort.signal, onProgress: p => { installProgress = p; } }))
      .then(installedPath => {
        cachedBin = installedPath;
        installPromise = null;
        installAbort = null;
        installProgress = null;
        return installedPath;
      })
      .catch(error => {
        installPromise = null;
        installAbort = null;
        installProgress = null;
        installError = error;
        throw error;
      });
    // Prevent unhandledRejection when a caller returns pending early and the background download fails later.
    promise.catch(() => {});
    installPromise = promise;
    return promise;
  }

  async function start({ projectId, url }) {
    const target = shareTarget(url);
    if (!target) throw Object.assign(new Error('Live tunnel opens your dev server’s local address only, such as http://localhost:3000.'), { status: 400 });

    const existing = [...tunnels.values()].find(item => item.projectId === projectId && item.target.origin === target.origin && item.publicUrl);
    if (existing) {
      existing.usedAt = now();
      return view(existing, target.pathname + target.search);
    }

    // Refresh binary lookup if previously missing, in case the user or another process installed cloudflared.
    if (!binary()) cachedBin = findBinary();
    let bin = binary();

    if (!bin) {
      if (installError && !installPromise) {
        const previous = installError;
        installError = null;
        throw Object.assign(new Error(previous.message || 'Couldn’t set up Live Tunnel. Try again.'), { status: previous.status || 502 });
      }
      if (!canAutoDownload()) {
        throw Object.assign(new Error('Live Tunnel isn’t supported automatically on this computer yet. Install cloudflared to enable it.'), { status: 409, code: 'CLOUDFLARED_MISSING' });
      }
      const pending = ensureInstall();
      let timer;
      const outcome = await Promise.race([
        pending.then(pathFound => ({ done: true, pathFound }), error => ({ done: true, error })),
        new Promise(resolve => { timer = setTimeout(() => resolve({ done: false }), installWaitMs); }),
      ]);
      clearTimeout(timer);
      if (!outcome.done) {
        const percent = installProgress?.percent ?? null;
        return {
          pending: true,
          stage: 'downloading',
          percent,
          message: percent !== null
            ? `Setting up Live Tunnel for the first time (${percent}%)…`
            : 'Setting up Live Tunnel for the first time…',
        };
      }
      if (outcome.error) {
        installError = null;
        throw Object.assign(new Error(outcome.error.message || 'Couldn’t set up Live Tunnel. Try again.'), { status: outcome.error.status || 502 });
      }
      bin = outcome.pathFound;
    }

    if (tunnels.size >= limit) stop([...tunnels.values()].sort((a, b) => a.usedAt - b.usedAt)[0].id);

    const id = randomBytes(6).toString('hex');
    const localOrigin = `${target.protocol}//${target.host}`;
    const child = spawnProcess(bin, ['tunnel', '--no-autoupdate', '--url', localOrigin], { stdio: ['ignore', 'pipe', 'pipe'] });

    const publicUrl = await new Promise((resolve, reject) => {
      let settled = false, stderrTail = '';
      const finish = (error, found) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) { try { child.kill('SIGTERM'); } catch { /* Ignore. */ } reject(error); }
        else resolve(found);
      };
      const timer = setTimeout(() => finish(Object.assign(new Error('Cloudflare Tunnel took too long to start. Check your computer’s internet connection and try again.'), { status: 504 })), startTimeoutMs);
      const scan = chunk => {
        const text = String(chunk || '');
        stderrTail = (stderrTail + text).slice(-600);
        const match = text.match(URL_PATTERN);
        if (match) finish(null, match[0]);
      };
      child.stdout?.on('data', scan);
      child.stderr?.on('data', scan);
      child.once('error', error => finish(Object.assign(new Error(`Couldn’t start cloudflared: ${error.message}`), { status: 500 })));
      child.once('exit', code => finish(Object.assign(new Error(`cloudflared exited before opening a tunnel (${code ?? 'stopped'}).`), { status: 502 })));
    });

    const entry = { id, projectId, target, publicUrl, child, usedAt: now() };
    tunnels.set(id, entry);
    child.once('exit', () => { if (tunnels.get(id) === entry) tunnels.delete(id); });
    return view(entry, target.pathname + target.search);
  }

  function list(projectId) {
    return [...tunnels.values()]
      .filter(tunnel => tunnel.projectId === projectId)
      .map(tunnel => ({ id: tunnel.id, target: tunnel.target.href, url: tunnel.publicUrl }));
  }

  function close() {
    clearInterval(sweep);
    try { installAbort?.abort(); } catch { /* Ignore. */ }
    for (const id of [...tunnels.keys()]) stop(id);
  }

  return {
    available: () => { if (!cachedBin) cachedBin = findBinary(); return Boolean(cachedBin) || Boolean(canAutoDownload()); },
    installed: () => { if (!cachedBin) cachedBin = findBinary(); return Boolean(cachedBin); },
    start,
    stop,
    list,
    close,
  };
}
