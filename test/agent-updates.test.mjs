import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAgentUpdates, isNewer, managedBy, versionNumber } from '../src/agent-updates.mjs';

// A fake agent: its version is whatever the file says, and nothing here reaches the network or runs an installer.
function fixture(t, { version = '0.165.0', help = 'Commands:\n  update            Update Codex to the latest version\n', run, enabled, newest = '0.180.0' } = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'codeshi-agent-updates-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const bin = path.join(folder, 'codex');
  fs.writeFileSync(bin, version);
  const asked = [], clock = { now: 1_000_000_000_000 };
  const updates = createAgentUpdates({ file: path.join(folder, 'agent-updates.json'), enabled, resolve: provider => provider === 'codex' ? bin : null,
    probe: async (file, [flag]) => ({ status: 0, stdout: flag === '--help' ? help : `codex-cli ${fs.readFileSync(file, 'utf8')}` }),
    fetchImpl: async url => { asked.push(url); return { ok: true, json: async () => ({ version: newest }) }; },
    run: run || (async file => { fs.writeFileSync(file, newest); return { ok: true, output: 'done' }; }), now: () => clock.now });
  return { updates, bin, asked, clock, folder };
}

test('versions are read and compared by number', () => {
  assert.equal(versionNumber('2.1.358 (Claude Code)'), '2.1.358');
  assert.equal(isNewer('0.180.0', '0.165.0'), true);
  assert.equal(isNewer('2.1.358', '2.1.358'), false);
  assert.equal(isNewer('2.1.99', '2.1.358'), false);
  assert.equal(isNewer(null, '1.0.0'), false);
  assert.equal(managedBy('/Applications/ChatGPT.app/Contents/Resources/codex'), 'app');
  assert.equal(managedBy('/Users/a/.vscode/extensions/openai.chatgpt-1/bin/codex'), 'extension');
  assert.equal(managedBy('/opt/homebrew/Caskroom/codex/0.180.0/bin/codex'), null);
});

test('a newer version is reported, asked for once a day, and installed only on request', async t => {
  const { updates, asked, clock } = fixture(t);
  const first = (await updates.view()).agents.codex;
  assert.deepEqual([first.installed, first.latest, first.available, first.canUpdate, first.command], ['0.165.0', '0.180.0', true, true, 'codex update']);
  await updates.view();
  assert.equal(asked.length, 1);
  clock.now += 25 * 60 * 60 * 1000;
  await updates.view();
  assert.equal(asked.length, 2);
  await updates.update('codex');
  await updates.job('codex').finished;
  const after = (await updates.view()).agents.codex;
  assert.deepEqual([after.installed, after.available, after.job.status], ['0.180.0', false, 'done']);
});

test('an update that changes nothing says so', async t => {
  const { updates } = fixture(t, { run: async () => ({ ok: true, output: 'Checking…\nManaged by your package manager.' }) });
  await updates.update('codex');
  await updates.job('codex').finished;
  const { job } = (await updates.view()).agents.codex;
  assert.equal(job.status, 'failed');
  assert.match(job.message, /package manager/);
});

test('an agent without an update command is not run, and turning checks off asks nothing', async t => {
  let ran = 0;
  const old = fixture(t, { help: 'Commands:\n  exec  Run\n', run: async () => { ran++; return { ok: true, output: '' }; } });
  await assert.rejects(old.updates.update('codex'), /can’t update this copy/);
  assert.equal(ran, 0);
  assert.equal((await old.updates.view()).agents.codex.canUpdate, false);
  const off = fixture(t, { enabled: () => false });
  assert.deepEqual(await off.updates.view(), { enabled: false, agents: {} });
  assert.equal(off.asked.length, 0);
});
