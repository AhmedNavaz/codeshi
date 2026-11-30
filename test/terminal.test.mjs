import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { CLI_ENTRY, MAX_SESSIONS, SCROLLBACK, TerminalSessions, cliCommand, loginShell, prepareHelper, processTree, shellArguments, windowsCliLaunch } from '../src/terminal.mjs';
import { createRelayServer } from '../src/server.mjs';
import { processDirectory, workspaceFile } from '../src/terminal-paths.mjs';
import { writeConnection } from '../desktop/cli.mjs';

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, ms = 8000) { const end = Date.now() + ms; while (!check()) { if (Date.now() > end) throw new Error('Timed out waiting'); await wait(20); } }
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

// A pseudo-terminal stand-in: records what it was asked to do, and lets a test send output or end the shell.
function fakePty() {
  const spawned = [];
  return { spawned, spawn(file, args, options) {
    const listeners = { data: [], exit: [] };
    const shell = { file, args, options, pid: 999000 + spawned.length, input: [], sizes: [], killed: [],
      onData: fn => listeners.data.push(fn), onExit: fn => listeners.exit.push(fn),
      write: data => shell.input.push(data), resize: (cols, rows) => shell.sizes.push([cols, rows]),
      kill: signal => { shell.killed.push(signal); setTimeout(() => shell.exit(0, 1), 5); },
      emit: data => listeners.data.forEach(fn => fn(data)), exit: (exitCode, signal = 0) => listeners.exit.forEach(fn => fn({ exitCode, signal })) };
    spawned.push(shell); return shell;
  } };
}
function workspaces(t, count = 2) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'throughline-terminal-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const projects = new Map();
  for (let index = 0; index < count; index++) {
    const folders = ['web', 'api'].map(name => { const where = path.join(root, `project-${index}`, name); fs.mkdirSync(where, { recursive: true }); return { id: name, name, path: where }; });
    projects.set(`project-${index}`, { id: `project-${index}`, folders });
  }
  const registry = Object.assign(new EventEmitter(), { get: id => { if (!projects.has(id)) throw Object.assign(new Error('No such workspace.'), { status: 404 }); return projects.get(id); } });
  return { root, projects, registry };
}

test('a terminal opens the person’s login shell in the chosen folder, as a tab of its own', async t => {
  const { registry, projects } = workspaces(t), pty = fakePty();
  const sessions = new TerminalSessions({ registry, pty, shell: '/bin/zsh', flushMs: 1 });
  t.after(() => sessions.close());
  const session = sessions.start('project-0', { folderId: 'api', cols: 120, rows: 40 });
  assert.deepEqual([session.status, session.folderName, session.cwd, session.cols, session.rows], ['running', 'api', projects.get('project-0').folders[1].path, 120, 40]);
  const [shell] = pty.spawned;
  assert.deepEqual([shell.file, shell.args, shell.options.cwd, shell.options.name, shell.options.env.TERM, shell.options.env.TERM_PROGRAM], ['/bin/zsh', ['-l'], projects.get('project-0').folders[1].path, 'xterm-256color', 'xterm-256color', 'Codeshi']);
  assert.deepEqual([session.tabId, session.pane, session.split], [session.id, 0, null]);
  assert.throws(() => sessions.start('project-1', { folderId: 'missing' }), /Choose an attached workspace folder/);
  assert.equal(sessions.start('project-1', { folderId: 'web', cols: 5000 }).cols, 1000, 'Sizes are kept within bounds.');
  assert.deepEqual(sessions.state('project-1').sessions.map(item => item.folderId), ['web']);
  assert.equal(sessions.state('project-1').shell, 'zsh');
});

test('the CLI tab runs the codeshi command on this engine, one per workspace, apart from the shells', async t => {
  const { registry, projects } = workspaces(t), pty = fakePty();
  const cli = cliCommand('/data/cli.json', { execPath: '/Applications/Codeshi.app/Contents/MacOS/Codeshi' });
  const sessions = new TerminalSessions({ registry, pty, shell: '/bin/zsh', flushMs: 1, platform: 'darwin', cli });
  t.after(() => sessions.close());
  assert.equal(cliCommand(null), null, 'Without a connection file there is no CLI tab.');
  assert.equal(path.basename(CLI_ENTRY), 'codeshi.mjs');
  const shell = sessions.start('project-0', { folderId: 'web' });
  const first = sessions.start('project-0', { kind: 'cli', cols: 90, rows: 30 });
  const spawned = pty.spawned[1];
  assert.deepEqual([first.kind, first.shell, first.folderId, first.cwd, spawned.file, spawned.args, spawned.options.cols], ['cli', 'codeshi', 'web', projects.get('project-0').folders[0].path, '/Applications/Codeshi.app/Contents/MacOS/Codeshi', [CLI_ENTRY, '--workspace', 'project-0'], 90]);
  assert.deepEqual([spawned.options.env.ELECTRON_RUN_AS_NODE, spawned.options.env.CODESHI_CONNECTION, spawned.options.env.CODESHI_EMBEDDED, spawned.options.env.FORCE_COLOR, spawned.options.env.COLORTERM], ['1', '/data/cli.json', '1', '2', '']);
  assert.equal(sessions.start('project-0', { kind: 'cli' }).id, first.id, 'Opening it again returns the one that runs.');
  const state = sessions.state('project-0');
  assert.deepEqual([state.sessions.map(item => item.id), state.cli.id, state.cliAvailable], [[shell.id], first.id, true], 'The shells list leaves the CLI tab out.');
  spawned.exit(0);
  const again = sessions.start('project-0', { kind: 'cli' });
  assert.notEqual(again.id, first.id, 'One that ended gives way to a new one.');
  assert.equal(sessions.state('project-0').cli.id, again.id);
  await sessions.stop('project-0', again.id);
  assert.equal(sessions.state('project-0').cli, null);
  const plain = new TerminalSessions({ registry, pty, shell: '/bin/zsh', flushMs: 1, platform: 'darwin' });
  t.after(() => plain.close());
  assert.throws(() => plain.start('project-0', { kind: 'cli' }), /works in the Codeshi app/);
  assert.equal(plain.state('project-0').cliAvailable, false);
});

test('on Windows, the CLI tab starts through cmd.exe with paths kept in environment variables', async t => {
  const launch = windowsCliLaunch(
    { file: 'C:\\Program Files\\Codeshi & Co\\Codeshi.exe', args: ['C:\\Users\\me (1)\\100%\\codeshi.mjs', '--workspace', 'ws & 1'], env: { ELECTRON_RUN_AS_NODE: '1' } },
    { ComSpec: 'C:\\Windows\\System32\\cmd.exe' },
  );
  assert.equal(launch.file, 'C:\\Windows\\System32\\cmd.exe');
  assert.equal(launch.args, '/d /s /c ""%CODESHI_CLI_EXEC%" "%CODESHI_CLI_ARG_0%" "%CODESHI_CLI_ARG_1%" "%CODESHI_CLI_ARG_2%""');
  assert.deepEqual(launch.env, {
    ELECTRON_RUN_AS_NODE: '1',
    CODESHI_CLI_EXEC: 'C:\\Program Files\\Codeshi & Co\\Codeshi.exe',
    CODESHI_CLI_ARG_0: 'C:\\Users\\me (1)\\100%\\codeshi.mjs',
    CODESHI_CLI_ARG_1: '--workspace',
    CODESHI_CLI_ARG_2: 'ws & 1',
  });

  const { registry } = workspaces(t), pty = fakePty();
  const cli = cliCommand('C:\\Users\\me\\AppData\\Roaming\\Codeshi\\cli.json', { execPath: 'C:\\Program Files\\Codeshi\\Codeshi.exe' });
  const sessions = new TerminalSessions({ registry, pty, shell: 'cmd.exe', flushMs: 1, platform: 'win32', endTree: async () => {}, cli });
  t.after(() => sessions.close());
  sessions.start('project-0', { kind: 'cli', cols: 100, rows: 30 });
  const [spawned] = pty.spawned;
  assert.match(spawned.file, /cmd\.exe$/i);
  assert.equal(typeof spawned.args, 'string');
  assert.equal(spawned.options.env.CODESHI_CLI_EXEC, 'C:\\Program Files\\Codeshi\\Codeshi.exe');
  assert.equal(spawned.options.env.CODESHI_CLI_ARG_0, CLI_ENTRY);
  assert.deepEqual([spawned.options.env.CODESHI_CLI_ARG_1, spawned.options.env.CODESHI_CLI_ARG_2], ['--workspace', 'project-0']);
  assert.equal(spawned.options.env.ELECTRON_RUN_AS_NODE, '1');
  assert.equal(spawned.options.env.CODESHI_EMBEDDED, '1');
});

test('a workspace keeps several shells: tabs of their own, or two panes of a tab split side by side or stacked', async t => {
  const { registry } = workspaces(t), pty = fakePty();
  const sessions = new TerminalSessions({ registry, pty, shell: '/bin/zsh', flushMs: 1 });
  t.after(() => sessions.close());
  const web = sessions.start('project-0', { folderId: 'web' }), api = sessions.start('project-0', { folderId: 'api' });
  assert.notEqual(web.tabId, api.tabId, 'Each new shell opens in a tab of its own.');
  const beside = sessions.start('project-0', { folderId: 'web', split: { of: web.id, direction: 'right' } });
  assert.deepEqual([beside.tabId, beside.pane, beside.split], [web.tabId, 1, 'right']);
  assert.throws(() => sessions.start('project-0', { folderId: 'api', split: { of: web.id, direction: 'down' } }), /already has two panes/);
  assert.throws(() => sessions.start('project-0', { folderId: 'api', split: { of: api.id, direction: 'sideways' } }), /right or down/);
  assert.throws(() => sessions.start('project-1', { folderId: 'web', split: { of: web.id, direction: 'down' } }), /session ended/, 'A tab of another workspace cannot be split.');
  assert.deepEqual(sessions.state('project-0').sessions.map(item => [item.folderId, item.tabId === web.tabId ? 'first' : 'second', item.pane]), [['web', 'first', 0], ['web', 'first', 1], ['api', 'second', 0]], 'Tabs in the order they opened, each tab’s panes in order.');
  // Input reaches only the pane it was typed in.
  sessions.write('project-0', beside.id, 'npm run dev\r');
  assert.deepEqual(pty.spawned.map(shell => shell.input.length), [0, 0, 1]);
  // Ending the first pane leaves the other as the tab's only pane, and the tab can be split again.
  await sessions.stop('project-0', web.id);
  assert.deepEqual(sessions.state('project-0').sessions.filter(item => item.tabId === web.tabId).map(item => [item.id, item.pane, item.split]), [[beside.id, 0, null]]);
  const stacked = sessions.start('project-0', { folderId: 'api', split: { of: beside.id, direction: 'down' } });
  assert.deepEqual([stacked.tabId, stacked.pane, stacked.split], [web.tabId, 1, 'down']);
  // A shell that ended can be started again in its place, keeping its tab; a running one cannot be replaced.
  assert.throws(() => sessions.start('project-0', { folderId: 'api', replace: api.id }), /still running/);
  pty.spawned[1].exit(0);
  const again = sessions.start('project-0', { folderId: 'web', replace: api.id });
  assert.deepEqual([again.tabId, again.pane, again.folderId], [api.tabId, 0, 'web']);
  assert.equal(sessions.state('project-0').sessions.some(item => item.id === api.id), false);
  // Each workspace keeps up to eight shells.
  while (sessions.state('project-0').sessions.length < MAX_SESSIONS) sessions.start('project-0', { folderId: 'api' });
  assert.throws(() => sessions.start('project-0', { folderId: 'api' }), /keeps up to 8 terminals/);
  assert.equal(sessions.start('project-1', { folderId: 'api' }).status, 'running', 'Another workspace has its own eight.');
});

test('input, resizing and output stay with their own workspace’s session', async t => {
  const { registry } = workspaces(t), pty = fakePty();
  const sessions = new TerminalSessions({ registry, pty, shell: '/bin/zsh', flushMs: 1 });
  t.after(() => sessions.close());
  const first = sessions.start('project-0', { folderId: 'web' }), second = sessions.start('project-1', { folderId: 'web' });
  const seen = { first: [], second: [] };
  sessions.subscribe('project-0', first.id, null, event => seen.first.push(event));
  sessions.subscribe('project-1', second.id, null, event => seen.second.push(event));
  sessions.write('project-0', first.id, 'ls\r');
  sessions.resize('project-1', second.id, { cols: 90, rows: 20 });
  assert.deepEqual(pty.spawned[0].input, ['ls\r']); assert.deepEqual(pty.spawned[1].input, []);
  assert.deepEqual(pty.spawned[1].sizes, [[90, 20]]);
  assert.throws(() => sessions.write('project-1', first.id, 'rm -rf .\r'), /session ended/, 'A session id from another workspace is refused.');
  pty.spawned[0].emit('README.md\r\n');
  await until(() => seen.first.some(event => event.type === 'data' && event.data));
  assert.deepEqual(seen.second.filter(event => event.data), [], 'Output never reaches another workspace.');
  assert.throws(() => sessions.write('project-0', first.id, 'x'.repeat(70000)), /too large/);
});

test('scrollback is bounded, and a view that reconnects gets what it missed, or all of it when it fell too far behind', async t => {
  const { registry } = workspaces(t, 1), pty = fakePty();
  const sessions = new TerminalSessions({ registry, pty, shell: '/bin/zsh', flushMs: 1 });
  t.after(() => sessions.close());
  const session = sessions.start('project-0', { folderId: 'web' }), shell = pty.spawned[0];
  shell.emit('one\r\n'); shell.emit('two\r\n');
  const replay = []; sessions.subscribe('project-0', session.id, 5, event => replay.push(event));
  assert.deepEqual(replay[0], { type: 'data', data: 'two\r\n', offset: 10 });
  const fresh = []; sessions.subscribe('project-0', session.id, null, event => fresh.push(event));
  assert.deepEqual(fresh[0], { type: 'reset', data: 'one\r\ntwo\r\n', offset: 10 });
  shell.emit('x'.repeat(SCROLLBACK));
  const behind = []; sessions.subscribe('project-0', session.id, 5, event => behind.push(event));
  assert.equal(behind[0].type, 'reset'); assert.equal(behind[0].data.length, SCROLLBACK);
});

test('an exited shell keeps its output and says how it ended; a new session replaces it; a failed start is reported', async t => {
  const { registry } = workspaces(t, 1), pty = fakePty();
  const sessions = new TerminalSessions({ registry, pty, shell: '/bin/zsh', flushMs: 1 });
  t.after(() => sessions.close());
  const session = sessions.start('project-0', { folderId: 'web' }), events = [];
  sessions.subscribe('project-0', session.id, null, event => events.push(event));
  pty.spawned[0].emit('bye\r\n'); pty.spawned[0].exit(3);
  assert.deepEqual(events.at(-1).session.status, 'exited'); assert.equal(events.at(-1).session.exitCode, 3);
  assert(events.some(event => event.data === 'bye\r\n'), 'Output before the exit is delivered first.');
  assert.throws(() => sessions.write('project-0', session.id, 'ls\r'), /The shell has exited/);
  const later = []; sessions.subscribe('project-0', session.id, null, event => later.push(event));
  assert.deepEqual(later.map(event => event.type), ['reset', 'exit']);
  const next = sessions.start('project-0', { folderId: 'api' });
  assert.notEqual(next.id, session.id);
  const broken = new TerminalSessions({ registry, pty: { spawn: () => { throw new Error('posix_spawnp failed.'); } }, shell: '/bin/zsh' });
  const failed = broken.start('project-0', { folderId: 'web' });
  assert.equal(failed.status, 'failed'); assert.match(failed.error, /The shell could not start: posix_spawnp failed/);
});

test('ending a session hangs up the shell and stops every process it started; removing the workspace or quitting does the same', async t => {
  const { registry, projects } = workspaces(t), pty = fakePty(), children = [];
  t.after(() => { for (const child of children) try { child.kill('SIGKILL'); } catch {} });
  const started = () => { const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']); children.push(child); return child.pid; };
  const trees = new Map();
  const sessions = new TerminalSessions({ registry, pty, shell: '/bin/zsh', flushMs: 1, stopGrace: 200, tree: async pid => trees.get(pid) || [], platform: 'darwin' });
  const one = sessions.start('project-0', { folderId: 'web' }), two = sessions.start('project-1', { folderId: 'web' });
  const first = [started(), started()], second = [started()];
  trees.set(pty.spawned[0].pid, first); trees.set(pty.spawned[1].pid, second);
  const ended = await sessions.stop('project-0', one.id);
  assert.equal(ended.status, 'stopped');
  assert.deepEqual(pty.spawned[0].killed, ['SIGHUP']);
  await until(() => first.every(pid => !alive(pid)));
  assert(second.every(alive), 'Another workspace’s terminal keeps running.');
  assert.deepEqual(sessions.state('project-0').sessions, []);
  projects.delete('project-1'); registry.emit('projects');
  await until(() => second.every(pid => !alive(pid)));
  sessions.start('project-0', { folderId: 'api' }); trees.set(pty.spawned[2].pid, [started()]);
  await sessions.close();
  await until(() => !alive(trees.get(pty.spawned[2].pid)[0]));
  assert.throws(() => sessions.start('project-0', { folderId: 'web' }), /stopping/);
});

test('stopping a stubborn shell re-reads its process tree after stopGrace, and killAll stops active shells immediately', { skip: process.platform === 'win32' }, async t => {
  const { registry } = workspaces(t, 1), children = [];
  t.after(() => { for (const child of children) try { child.kill('SIGKILL'); } catch {} });
  const spawnStubborn = () => {
    const child = spawn(process.execPath, ['-e', 'process.on("SIGTERM",()=>{});process.on("SIGHUP",()=>{});setInterval(()=>{},1000)']);
    children.push(child);
    return child;
  };
  let lateChild = null, treeCalls = 0;
  const pty = {
    spawn() {
      const shellChild = spawnStubborn();
      const listeners = { exit: [] };
      shellChild.on('exit', (code, sig) => listeners.exit.forEach(fn => fn({ exitCode: code ?? 0, signal: sig })));
      return {
        pid: shellChild.pid,
        onData() {},
        onExit: fn => listeners.exit.push(fn),
        kill: () => { lateChild = spawnStubborn(); },
      };
    },
  };
  const sessions = new TerminalSessions({
    registry,
    pty,
    shell: '/bin/zsh',
    flushMs: 1,
    stopGrace: 60,
    platform: 'darwin',
    tree: async () => {
      treeCalls++;
      return lateChild ? [lateChild.pid] : [];
    },
  });
  const started = sessions.start('project-0', { folderId: 'web' });
  const shellPid = sessions.sessions.get(started.id).pid;
  await sessions.stop('project-0', started.id);
  assert(treeCalls >= 2, 'The process tree is re-read when the shell ignores SIGHUP.');
  await until(() => !alive(shellPid) && lateChild && !alive(lateChild.pid));

  const killSessions = new TerminalSessions({ registry, pty, shell: '/bin/zsh', flushMs: 1, platform: 'darwin' });
  const running = killSessions.start('project-0', { folderId: 'web' });
  const killPid = killSessions.sessions.get(running.id).pid;
  assert(alive(killPid));
  killSessions.killAll();
  await until(() => !alive(killPid));
});

test('on Windows, ending a session ends the shell’s whole process tree at once', async t => {
  const { registry } = workspaces(t), pty = fakePty(), ended = [];
  const sessions = new TerminalSessions({ registry, pty, shell: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', flushMs: 1, stopGrace: 200, platform: 'win32', endTree: async pid => { ended.push(pid); }, tree: async () => { throw new Error('Windows has no process list to walk.'); } });
  t.after(() => sessions.close());
  const session = sessions.start('project-0', { folderId: 'web' });
  assert.deepEqual(pty.spawned[0].args, ['-NoLogo'], 'PowerShell is not given a login flag.');
  assert.equal(sessions.state('project-0').shell, 'powershell');
  assert.equal((await sessions.stop('project-0', session.id)).status, 'stopped');
  assert.deepEqual(ended, [pty.spawned[0].pid]);
  assert.deepEqual(pty.spawned[0].killed, [undefined], 'Windows has no hangup signal to send.');
});

test('Windows opens PowerShell 7 when it is installed, then Windows PowerShell, then Command Prompt', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'throughline-windows-shell-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const system = path.join(root, 'Windows'), tools = path.join(root, 'PowerShell 7');
  const env = { SystemRoot: system, Path: `.;${tools}`, ComSpec: path.join(system, 'System32', 'cmd.exe') };
  assert.equal(loginShell(env, 'win32'), env.ComSpec);
  const windowsPowerShell = path.join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  fs.mkdirSync(path.dirname(windowsPowerShell), { recursive: true }); fs.writeFileSync(windowsPowerShell, '');
  assert.equal(loginShell(env, 'win32'), windowsPowerShell);
  fs.mkdirSync(tools); fs.writeFileSync(path.join(tools, 'pwsh.exe'), '');
  assert.equal(loginShell(env, 'win32'), path.join(tools, 'pwsh.exe'));
  assert.deepEqual([shellArguments('C:\\Windows\\System32\\cmd.exe'), shellArguments('/bin/zsh'), shellArguments(path.join(tools, 'pwsh.exe'))], [[], ['-l'], ['-NoLogo']]);
});

test('the process tree includes every descendant of a shell', { skip: process.platform === 'win32' }, async t => {
  const parent = spawn('/bin/sh', ['-c', 'sleep 30 & sleep 30 & wait']);
  t.after(() => { try { process.kill(parent.pid, 'SIGKILL'); } catch {} });
  await until(() => execFileSync('/bin/ps', ['-axo', 'ppid=']).toString().split('\n').filter(line => Number(line.trim()) === parent.pid).length === 2);
  const tree = await processTree(parent.pid);
  assert.equal(tree.length, 2);
  for (const pid of tree) process.kill(pid, 'SIGKILL');
});

test('node-pty’s helper is made executable for a copy run from source', { skip: process.platform === 'win32' && 'Windows files have no execute permission' }, t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'throughline-pty-helper-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const helper = path.join(root, 'prebuilds', 'darwin-arm64', 'spawn-helper');
  fs.mkdirSync(path.dirname(helper), { recursive: true }); fs.writeFileSync(helper, '', { mode: 0o644 });
  prepareHelper(root, 'darwin', 'arm64');
  assert.equal(fs.statSync(helper).mode & 0o111, 0o111);
});

test('a real shell runs commands and resizes through the HTTP routes, streams its output, and ending it stops what it started', { skip: process.platform !== 'darwin' }, async t => {
  const workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'throughline-terminal-live-')));
  const saved = process.env.SHELL; process.env.SHELL = '/bin/sh';
  const relay = createRelayServer({ workspace, dataDir: path.join(workspace, '.relay-data'), lock: false });
  process.env.SHELL = saved;
  t.after(async () => { await relay.close({ force: true }); fs.rmSync(workspace, { recursive: true, force: true }); });
  await new Promise(resolve => relay.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${relay.server.address().port}`, [project] = relay.registry.list();
  const post = async (name, body) => { const response = await fetch(`${base}/api/terminal/${name}?projectId=${project.id}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-AI-Relay': '1' }, body: JSON.stringify(body) }); return { status: response.status, data: await response.json() }; };
  const started = await post('start', { folderId: project.folders[0].id, cols: 80, rows: 24 });
  assert.equal(started.status, 201); assert.equal(started.data.status, 'running');
  const id = started.data.id;
  const stream = await fetch(`${base}/api/terminal/stream?projectId=${project.id}&id=${id}`);
  assert.equal(stream.headers.get('content-type'), 'text/event-stream');
  let received = '', closed = false;
  (async () => { const decoder = new TextDecoder(); for await (const chunk of stream.body) received += decoder.decode(chunk); closed = true; })().catch(() => { closed = true; });
  const marker = path.join(workspace, 'background.pid');
  await post('input', { id, data: `echo "in $(pwd)"; stty size; sleep 300 & echo $! > ${JSON.stringify(marker)}\r` });
  await until(() => received.includes(`in ${workspace}`) && received.includes('24 80') && fs.existsSync(marker) && fs.readFileSync(marker, 'utf8').trim());
  await post('resize', { id, cols: 132, rows: 50 });
  await post('input', { id, data: 'stty size\r' });
  await until(() => received.includes('50 132'));
  const background = Number(fs.readFileSync(marker, 'utf8').trim());
  assert(alive(background));
  const ended = await post('stop', { id });
  assert.equal(ended.data.status, 'stopped');
  await until(() => !alive(background) && closed);
  assert.match(received, /^id: \d+\nevent: reset\n/);
  assert.equal((await post('input', { id, data: 'ls\r' })).status, 409);
});

test('a path a shell printed is a file link only when it names a file in one of the workspace’s folders, read from where the shell is now (#161)', async t => {
  const { root, registry, projects } = workspaces(t, 1), pty = fakePty(), project = projects.get('project-0'), [web, api] = project.folders;
  const write = (where, text = 'x') => { fs.mkdirSync(path.dirname(where), { recursive: true }); fs.writeFileSync(where, text); };
  write(path.join(web.path, 'src', 'app.js')); write(path.join(web.path, 'packages', 'ui', 'src', 'app.js')); write(path.join(api.path, 'lib', 'db.ts'));
  write(path.join(root, 'secret.txt'));
  fs.symlinkSync(path.join(root, 'secret.txt'), path.join(web.path, 'escape.txt'));
  fs.symlinkSync(path.join(api.path, 'lib', 'db.ts'), path.join(web.path, 'db-link.ts'));
  let here = null;
  const sessions = new TerminalSessions({ registry, pty, shell: '/bin/zsh', flushMs: 1, directoryOf: async () => here });
  t.after(() => sessions.close());
  const shell = sessions.start('project-0', { folderId: 'web' });
  const ask = async list => (await sessions.paths('project-0', shell.id, list)).paths;
  const file = (folder, relative) => ({ folderId: folder.id, folderName: folder.name, relative, absolute: path.join(folder.path, relative) });
  // Relative to the shell's folder, then the other folders; starting with a folder's name; or in full.
  assert.deepEqual(await ask(['src/app.js', './src/app.js', 'lib/db.ts', 'api/lib/db.ts', path.join(api.path, 'lib', 'db.ts')]), [file(web, 'src/app.js'), file(web, 'src/app.js'), file(api, 'lib/db.ts'), file(api, 'lib/db.ts'), file(api, 'lib/db.ts')]);
  // A link inside the workspace is the file it leads to; one that leads out isn't a file of the workspace.
  assert.deepEqual(await ask(['db-link.ts', 'escape.txt']), [file(api, 'lib/db.ts'), null]);
  // Outside every folder, missing, a folder, or not a path at all: plain text.
  assert.deepEqual(await ask(['../../secret.txt', path.join(root, 'secret.txt'), 'missing.js', 'src', '', 'x'.repeat(2000), 42, 'src/app.js\0', '~/secret.txt']), Array(9).fill(null));
  // After a cd, where the shell is now comes first.
  here = path.join(web.path, 'packages', 'ui');
  sessions.sessions.get(shell.id).here = null;
  assert.deepEqual(await ask(['src/app.js', 'lib/db.ts']), [file(web, 'packages/ui/src/app.js'), file(api, 'lib/db.ts')]);
  // Another workspace's session, or a session that ended, is refused; at most 40 are answered at once.
  await assert.rejects(sessions.paths('project-0', 'missing', []), /session ended/);
  await assert.rejects(sessions.paths('project-0', shell.id, 'src/app.js'), /as a list/);
  assert.equal((await ask(Array(60).fill('src/app.js'))).length, 40);

  // Show in Finder takes a folder and a place in it, and reveals only a file that is there.
  assert.equal(workspaceFile(project, 'api', 'lib/db.ts'), path.join(api.path, 'lib', 'db.ts'));
  for (const [folderId, relative] of [['web', 'escape.txt'], ['web', '../api/lib/db.ts'], ['web', path.join(api.path, 'lib', 'db.ts')], ['missing', 'src/app.js'], ['web', 'src'], ['web', 'nope.js'], ['web', '']]) {
    assert.throws(() => workspaceFile(project, folderId, relative), /isn’t in this workspace/, `${folderId}:${relative}`);
  }
});

test('a real shell’s printed paths are read from the folder it has moved to', { skip: process.platform !== 'darwin' && process.platform !== 'linux' }, async t => {
  const workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'throughline-terminal-paths-')));
  fs.mkdirSync(path.join(workspace, 'packages', 'ui', 'src'), { recursive: true });
  fs.writeFileSync(path.join(workspace, 'packages', 'ui', 'src', 'app.js'), 'ui');
  const saved = process.env.SHELL; process.env.SHELL = '/bin/sh';
  const relay = createRelayServer({ workspace, dataDir: path.join(workspace, '.relay-data'), lock: false });
  process.env.SHELL = saved;
  t.after(async () => { await relay.close({ force: true }); fs.rmSync(workspace, { recursive: true, force: true }); });
  await new Promise(resolve => relay.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${relay.server.address().port}`, [project] = relay.registry.list();
  const post = async (name, body) => { const response = await fetch(`${base}/api/terminal/${name}?projectId=${project.id}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-AI-Relay': '1' }, body: JSON.stringify(body) }); return { status: response.status, data: await response.json() }; };
  const { data: started } = await post('start', { folderId: project.folders[0].id, cols: 80, rows: 24 });
  assert.deepEqual((await post('paths', { id: started.id, paths: ['src/app.js'] })).data, { paths: [null] }, 'Not in the folder the shell started in.');
  await post('input', { id: started.id, data: 'cd packages/ui\r' });
  let found = null;
  for (let tries = 0; tries < 40 && !found; tries++) { await wait(100); found = (await post('paths', { id: started.id, paths: ['src/app.js'] })).data.paths[0]; }
  assert.deepEqual(found, { folderId: project.folders[0].id, folderName: project.folders[0].displayName || project.folders[0].name, relative: 'packages/ui/src/app.js', absolute: path.join(project.folders[0].path, 'packages', 'ui', 'src', 'app.js') });
  assert.equal(await processDirectory(process.pid), fs.realpathSync(process.cwd()), 'This process’s own folder, read the same way.');
  assert.equal(await processDirectory(-1), null);
  await post('stop', { id: started.id });
});

test('on Windows, a real shell runs commands through the HTTP routes, and ending it stops what it started', { skip: process.platform !== 'win32' }, async t => {
  // The long form of the folder's path, as the shell reports it, also when the temporary folder has a short 8.3 name.
  const workspace = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'throughline-terminal-live-')));
  const relay = createRelayServer({ workspace, dataDir: path.join(workspace, '.relay-data'), lock: false });
  t.after(async () => { await relay.close({ force: true }); fs.rmSync(workspace, { recursive: true, force: true }); });
  await new Promise(resolve => relay.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${relay.server.address().port}`, [project] = relay.registry.list();
  const post = async (name, body) => { const response = await fetch(`${base}/api/terminal/${name}?projectId=${project.id}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-AI-Relay': '1' }, body: JSON.stringify(body) }); return { status: response.status, data: await response.json() }; };
  const started = await post('start', { folderId: project.folders[0].id, cols: 80, rows: 24 });
  assert.equal(started.status, 201); assert.equal(started.data.status, 'running');
  const id = started.data.id;
  const stream = await fetch(`${base}/api/terminal/stream?projectId=${project.id}&id=${id}`);
  let received = '', closed = false;
  (async () => { const decoder = new TextDecoder(); for await (const chunk of stream.body) received += decoder.decode(chunk); closed = true; })().catch(() => { closed = true; });
  // Joined text is printed so the shell's echo of the command never matches. The background process has no console of
  // its own to close with the terminal, so only ending the process tree stops it.
  const marker = path.join(workspace, 'background.pid');
  const command = /cmd\.exe$/i.test(started.data.shell)
    ? `if /i "%CD%"=="${workspace}" (echo cwd-%OS%)\r`
    : `if ((Get-Location).Path -eq '${workspace}') { 'cwd-' + 'ok' }; $p = Start-Process -PassThru -WindowStyle Hidden -FilePath ping.exe -ArgumentList '-n','300','127.0.0.1'; Set-Content -Encoding ascii -Path '${marker}' -Value $p.Id\r`;
  await post('input', { id, data: command });
  await until(() => /cwd-(?:ok|Windows_NT)/.test(received), 20000);
  if (!/cmd\.exe$/i.test(started.data.shell)) {
    await until(() => fs.existsSync(marker) && fs.readFileSync(marker, 'utf8').trim(), 20000);
    const background = Number(fs.readFileSync(marker, 'utf8').trim());
    assert(alive(background));
    t.after(() => { try { process.kill(background); } catch {} });
    assert.equal((await post('stop', { id })).data.status, 'stopped');
    await until(() => !alive(background) && closed);
  } else {
    assert.equal((await post('stop', { id })).data.status, 'stopped');
    await until(() => closed);
  }
  assert.equal((await post('input', { id, data: 'dir\r' })).status, 409);
});

test('on Windows, the CLI tab runs through Electron in a real pseudo-terminal, handles commands and exits cleanly', { skip: process.platform !== 'win32', timeout: 30000 }, async t => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'throughline-cli-live-')));
  const workspace = path.join(root, 'my & app (1)');
  fs.mkdirSync(workspace, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: workspace });
  const connection = path.join(root, 'cli.json');
  const relay = createRelayServer({ workspace, dataDir: path.join(root, '.relay-data'), accessToken: 'tok', lock: false });
  const { default: electron } = await import('electron');
  const sessions = new TerminalSessions({ registry: relay.registry, cli: cliCommand(connection, { execPath: electron }) });
  t.after(async () => {
    for (const session of sessions.sessions.values()) try { session.process?.kill?.(); } catch {}
    await sessions.close();
    await relay.close({ force: true });
    fs.rmSync(root, { recursive: true, force: true });
  });
  await new Promise(resolve => relay.server.listen(0, '127.0.0.1', resolve));
  writeConnection(connection, { url: `http://127.0.0.1:${relay.server.address().port}`, token: 'tok', version: 'test' });
  const [project] = relay.registry.list();
  const started = sessions.start(project.id, { kind: 'cli', cols: 100, rows: 30 });
  assert.equal(started.status, 'running');
  let screen = '', exited = null;
  const strip = value => value.replace(/\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07|\x1b[=>]/g, '');
  const unsubscribe = sessions.subscribe(project.id, started.id, null, event => {
    if (event.type === 'reset' || event.type === 'data') screen += event.data;
    if (event.type === 'exit') exited = event.session;
  });
  t.after(unsubscribe);
  await until(() => /for shortcuts/.test(strip(screen)), 20000);
  assert.match(strip(screen), /Codeshi \d+\.\d+/);
  assert.match(strip(screen), /my & app \(1\) ⎇ main/);
  sessions.resize(project.id, started.id, { cols: 110, rows: 32 });
  sessions.write(project.id, started.id, '/help\r');
  await until(() => /Commands[\s\S]*\/handoff/.test(strip(screen)), 15000);
  sessions.write(project.id, started.id, '/exit\r');
  await until(() => exited !== null, 15000);
  assert.equal(exited.exitCode, 0);
});

test('a phone reads a terminal by offset instead of the stream, picking up where it left off or getting the scrollback (#207)', async t => {
  const { registry } = workspaces(t, 1), pty = fakePty();
  const sessions = new TerminalSessions({ registry, pty, shell: '/bin/zsh', flushMs: 1 });
  t.after(() => sessions.close());
  const session = sessions.start('project-0', { folderId: 'web' }), shell = pty.spawned[0];
  shell.emit('one\r\n'); shell.emit('two\r\n');
  await until(() => sessions.readSince('project-0', session.id, null).offset === 10);
  assert.deepEqual(sessions.readSince('project-0', session.id, null), { reset: true, data: 'one\r\ntwo\r\n', offset: 10, session: sessions.view(sessions.session('project-0', session.id)) });
  const later = sessions.readSince('project-0', session.id, 5);
  assert.equal(later.reset, false); assert.equal(later.data, 'two\r\n');
  assert.equal(sessions.readSince('project-0', session.id, 10).data, '', 'Nothing new since the last read.');
  assert.equal(sessions.readSince('project-0', session.id, 99).reset, true, 'An offset it never had gets the scrollback.');
  assert.throws(() => sessions.readSince('project-1', session.id, 0), /No such workspace|ended/);
});
