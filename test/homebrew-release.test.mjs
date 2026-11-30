import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const workflow = fs.readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const homebrew = workflow.split(/^(?= {2}\S)/m).find(block => block.startsWith('  homebrew:\n')) || '';
const tokenStep = homebrew.split(/^(?= {6}- )/m).find(block => block.startsWith('      - name: Check the tap token exists\n')) || '';
const shellOnly = { skip: process.platform === 'win32' && 'The Homebrew release job runs Bash on Linux.' };

function checkToken(token) {
  // Execute the workflow's own check, stopping at the next step so tests never download or publish anything.
  const script = tokenStep.match(/^        run: \|\n((?: {10}.*\n|\n)+)/m)?.[1];
  assert.ok(script, 'The Homebrew job checks its token before updating the tap.');
  assert.doesNotMatch(tokenStep, /^        if:/m, 'The token check always runs for an eligible release.');
  const result = spawnSync('bash', ['--noprofile', '--norc', '-e', '-c', script.replace(/^ {10}/gm, '')], {
    encoding: 'utf8',
    timeout: 5000,
    env: {
      PATH: process.env.PATH,
      TAP_TOKEN: token,
      GITHUB_REPOSITORY: 'AhmedNavaz/codeshi',
      GITHUB_REPOSITORY_OWNER: 'AhmedNavaz',
      GITHUB_OUTPUT: '/dev/null',
    },
  });
  assert.ifError(result.error);
  return { status: result.status, output: result.stdout + result.stderr };
}

test('a missing Homebrew tap token fails the release job with setup instructions', shellOnly, () => {
  const result = checkToken('');
  assert.notEqual(result.status, 0, 'A skipped tap update must not look like a successful release job.');
  assert.match(result.output, /::error::.*HOMEBREW_TAP_TOKEN/);
  assert.match(result.output, /Settings|settings\/secrets\/actions/, 'The error tells the owner where to configure the secret.');
});

test('a configured Homebrew tap token allows the update without logging the secret', shellOnly, () => {
  const token = 'test-only-homebrew-token-do-not-log';
  const result = checkToken(token);
  assert.equal(result.status, 0, result.output);
  assert.ok(!result.output.includes(token), 'The token value stays out of workflow logs.');
});
