import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { ProjectRegistry } from '../src/projects.mjs';
import { CollaborationService } from '../src/collaboration.mjs';
import { sealPackage, sealSolution, validatePublicPackage } from '../src/collaboration-format.mjs';
import { fenced, codeBlocks, parseGitHubLink, gistLinks, issueBody, requestReadme, REQUEST_FILE, SOLUTION_FILE, GIST_PLACEHOLDER, MAX_PUBLIC_SOLUTIONS } from '../src/public-requests.mjs';

// Public help requests (#158) live on GitHub. This GitHub keeps gists, issues and comments in memory and answers the
// gh api calls Codeshi makes, as whichever account is signed in (actor). Nothing here reaches the network.
function fakeGitHub({ origins = {}, repos = {} } = {}) {
  const state = { actor: 'owner-dev', gists: new Map(), issues: new Map(), threads: new Map(), calls: [], fetches: [], next: 1, noGh: false, truncate: new Set() };
  const id = () => (state.next++).toString(16).padStart(32, 'a');
  const stamp = () => new Date(Date.UTC(2026, 11, 6, 12, 0, 0, state.next++)).toISOString();
  const missing = () => new Error('Command failed: gh api\ngh: Not Found (HTTP 404)');
  const thread = key => { if (!state.threads.has(key)) state.threads.set(key, []); return state.threads.get(key); };
  const view = gist => ({ ...gist, files: Object.fromEntries(Object.entries(gist.files).map(([name, file]) => {
    const cut = state.truncate.has(name);
    return [name, { filename: name, size: Buffer.byteLength(file.content), truncated: cut, content: cut ? file.content.slice(0, 10) : file.content, raw_url: `https://gist.githubusercontent.com/${gist.owner.login}/${gist.id}/raw/${name}` }];
  })) });
  function comment(place, key, login, body) {
    const number = state.next++, at = stamp(), gist = place === 'gist' ? state.gists.get(key) : null;
    const entry = { id: number, user: { login }, body, created_at: at, updated_at: at,
      html_url: gist ? `${gist.html_url}#gistcomment-${number}` : `https://github.com/${key.replace('#', '/issues/')}#issuecomment-${number}` };
    thread(`${place}:${key}`).push(entry); return entry;
  }
  function edit(entry, body) { entry.body = body; entry.updated_at = stamp(); }
  function serve(method, route, body) {
    const [where, query = ''] = route.split('?'), page = Number(new URLSearchParams(query).get('page') || 1), reply = value => JSON.stringify(value);
    const pageOf = list => reply(list.slice((page - 1) * 100, page * 100));
    let m;
    if (where === 'user') return reply({ login: state.actor });
    if ((m = where.match(/^repos\/([^/]+\/[^/]+)$/))) { if (!repos[m[1]]) throw missing(); return reply(repos[m[1]]); }
    if (where === 'gists' && method === 'POST') {
      const gistId = id(), gist = { id: gistId, html_url: `https://gist.github.com/${state.actor}/${gistId}`, owner: { login: state.actor }, public: body.public, description: body.description,
        files: Object.fromEntries(Object.entries(body.files).map(([name, file]) => [name, { content: file.content }])) };
      state.gists.set(gistId, gist); return reply(view(gist));
    }
    if ((m = where.match(/^gists\/([0-9a-f]+)$/))) {
      const gist = state.gists.get(m[1]); if (!gist) throw missing();
      if (method === 'DELETE') { state.gists.delete(m[1]); return ''; }
      if (method === 'PATCH') for (const [name, file] of Object.entries(body.files)) gist.files[name] = { content: file.content };
      return reply(view(gist));
    }
    if ((m = where.match(/^gists\/([0-9a-f]+)\/comments$/))) {
      if (!state.gists.has(m[1])) throw missing();
      return method === 'POST' ? reply(comment('gist', m[1], state.actor, body.body)) : pageOf(thread(`gist:${m[1]}`));
    }
    if ((m = where.match(/^repos\/([^/]+\/[^/]+)\/issues$/)) && method === 'POST') {
      const number = state.issues.size + 1, issue = { number, title: body.title, body: body.body, state: 'open', user: { login: state.actor }, html_url: `https://github.com/${m[1]}/issues/${number}` };
      state.issues.set(`${m[1]}#${number}`, issue); return reply(issue);
    }
    if ((m = where.match(/^repos\/([^/]+\/[^/]+)\/issues\/(\d+)$/))) {
      const issue = state.issues.get(`${m[1]}#${m[2]}`); if (!issue) throw missing();
      if (method === 'PATCH') Object.assign(issue, body);
      return reply(issue);
    }
    if ((m = where.match(/^repos\/([^/]+\/[^/]+)\/issues\/(\d+)\/comments$/))) {
      const key = `${m[1]}#${m[2]}`; if (!state.issues.has(key)) throw missing();
      return method === 'POST' ? reply(comment('issue', key, state.actor, body.body)) : pageOf(thread(`issue:${key}`));
    }
    throw new Error(`Unexpected GitHub call: ${method} ${route}`);
  }
  async function run(bin, args, options = {}) {
    if (bin !== 'gh') { const origin = origins[options.cwd]; if (!origin) throw new Error('No origin'); return `${origin}\n`; }
    if (state.noGh) throw new Error('GitHub CLI unavailable');
    assert.deepEqual(args.slice(0, 3), ['api', '--hostname', 'github.com']);
    let method = 'GET', route = null;
    for (let i = 3; i < args.length; i++) { if (args[i] === '--method') method = args[++i]; else if (args[i] === '--input') assert.equal(args[++i], '-'); else route = args[i]; }
    const body = options.input === undefined ? undefined : JSON.parse(options.input);
    state.calls.push({ method, route, body, args });
    return serve(method, route, body);
  }
  async function fetchImpl(url, options = {}) {
    state.fetches.push({ url, options });
    const parsed = new URL(url);
    if (parsed.hostname === 'api.github.com') {
      try { return new Response(serve('GET', parsed.pathname.slice(1) + parsed.search), { status: 200 }); }
      catch { return new Response('{"message":"Not Found"}', { status: 404 }); }
    }
    const raw = parsed.pathname.match(/^\/[^/]+\/([0-9a-f]+)\/raw\/(.+)$/);
    const file = raw && state.gists.get(raw[1])?.files[decodeURIComponent(raw[2])];
    return file ? new Response(file.content, { status: 200 }) : new Response('Not Found', { status: 404 });
  }
  return { state, run, fetch: fetchImpl, comment, edit, as(login) { state.actor = login; } };
}

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codeshi-public-requests-'));
  const dataRoot = path.join(root, 'private'), owner = path.join(root, 'owner'), helper = path.join(root, 'helper');
  fs.mkdirSync(owner); fs.mkdirSync(helper);
  const registry = new ProjectRegistry({ dataRoot, bins: { codex: path.join(root, 'missing-codex'), claude: path.join(root, 'missing-claude') } });
  const first = registry.add({ path: owner }), second = registry.add({ path: helper });
  let modelCalls = 0;
  const original = registry.broker.bind(registry);
  registry.broker = id => { const broker = original(id); broker.start = () => { modelCalls++; throw new Error('Public requests must never start an agent.'); }; return broker; };
  const origins = {};
  for (const folder of registry.get(first.id).folders) origins[folder.path] = 'https://github.com/acme/app.git';
  const github = fakeGitHub({ origins, repos: { 'acme/app': { full_name: 'acme/app', private: false, has_issues: true, archived: false } } });
  const service = new CollaborationService({ registry, dataRoot, github: { run: github.run, fetchImpl: github.fetch } });
  const broker = registry.broker(first.id), conversation = broker.create();
  t.after(async () => { assert.equal(modelCalls, 0); await registry.close(); fs.rmSync(root, { recursive: true, force: true }); });
  return { root, owner, helper, registry, first, second, broker, conversation, service, github, requests: service.publicRequests };
}
async function contextRequest(env, input = {}) {
  const message = env.broker.message(env.broker.get(env.conversation.id), 'user', 'The login page loops after sign-in. @maintainer said #12 is related; see `auth.js`.\n```\nRedirect loop\n```');
  const preview = env.service.prepare(env.first.id, env.conversation.id, { mode: 'context', goal: 'Fix the login redirect loop', problem: 'It loops after sign-in.', expectedOutcome: 'Sign-in lands on the dashboard.', messageIds: [message], newPaths: ['docs/fix.md'], ...input });
  return env.service.approve(env.first.id, env.conversation.id, { package: preview.package, approvedIntegrity: preview.package.integrity });
}
function solution(handoffId, extra = {}) {
  return sealSolution({ schema: 'ai-relay.solution', version: 1, id: randomUUID(), handoffId, createdAt: new Date().toISOString(), explanation: 'Clear the stale session before redirecting.',
    assumptions: [], verification: ['Signed in twice locally.'], patch: { format: 'ai-relay.text.v1', files: [{ path: 'docs/fix.md', baseHash: null, content: '# Fix\n' }] }, ...extra });
}
const pasted = value => `Here is my fix:\n\n\`\`\`json\n${JSON.stringify(value, null, 2)}\n\`\`\`\n`;
const posted = (env, method, pattern) => env.github.state.calls.filter(call => call.method === method && pattern.test(call.route));

test('request text sits in code blocks longer than any backticks in it, and links and solutions are found in comments', () => {
  assert.equal(fenced('plain'), '```text\nplain\n```');
  assert.equal(fenced('has ``` inside'), '````text\nhas ``` inside\n````');
  assert.deepEqual(parseGitHubLink('https://gist.github.com/owner-dev/0123456789abcdef0123'), { kind: 'gist', id: '0123456789abcdef0123' });
  assert.deepEqual(parseGitHubLink('https://gist.github.com/0123456789ABCDEF0123#file-readme-md'), { kind: 'gist', id: '0123456789abcdef0123' });
  assert.deepEqual(parseGitHubLink(' https://github.com/acme/app/issues/12#issuecomment-1 '), { kind: 'issue', repo: 'acme/app', number: 12 });
  for (const bad of ['http://gist.github.com/x/0123456789abcdef0123', 'https://evil.example/acme/app/issues/1', 'https://github.com/acme/app/pull/3', 'acme/app#3', '',
    'https://github.com/../user/issues/1', 'https://github.com/acme/../issues/1', 'https://github.com/acme/./issues/1', 'https://github.com/ac_me/app/issues/1']) assert.throws(() => parseGitHubLink(bad), /gist or issue/);
  assert.deepEqual(parseGitHubLink('https://github.com/acme/acme.github.io/issues/2'), { kind: 'issue', repo: 'acme/acme.github.io', number: 2 });
  assert.deepEqual(gistLinks('See [it](https://gist.github.com/helper-dev/abcdef0123456789abcd) and https://gist.github.com/abcdef0123456789abcd again, not https://gist.github.com/x/abcdef0123456789abcdzz'), ['abcdef0123456789abcd']);
  assert.deepEqual(codeBlocks('a\n```json\n{"x":1}\n```\nb\n~~~~\n```\ninner\n~~~~\n'), ['{"x":1}', '```\ninner']);
});

test('posting goes to a public gist and an issue on the workspace’s public repository, only after confirmation, and never twice', async t => {
  const env = setup(t), handoff = await contextRequest(env);
  const plan = await env.requests.preview(env.first.id, handoff.package);
  assert.equal(plan.login, 'owner-dev'); assert.deepEqual(plan.repositories, [{ repo: 'acme/app', url: 'https://github.com/acme/app' }]);
  assert.equal(plan.title, 'Help wanted: Fix the login redirect loop'); assert(plan.issue.includes(GIST_PLACEHOLDER));
  assert.equal(env.github.state.gists.size, 0, 'A preview posts nothing.');

  assert.throws(() => env.requests.post(env.first.id, handoff.id, { repo: 'acme/app' }), /anyone can read/);
  await assert.rejects(env.requests.post(env.first.id, handoff.id, { repo: 'someone/else', acknowledged: true }), /public repository of this workspace/);
  assert.equal(env.github.state.gists.size, 0);

  const result = await env.requests.post(env.first.id, handoff.id, { repo: 'acme/app', acknowledged: true });
  assert.equal(result.status, 'posted'); assert.equal(result.login, 'owner-dev'); assert.equal(result.lastError, null);
  const gist = env.github.state.gists.get(result.gist.id);
  assert.equal(gist.public, true); assert.deepEqual(Object.keys(gist.files).sort(), ['README.md', REQUEST_FILE]);
  assert.equal(validatePublicPackage(JSON.parse(gist.files[REQUEST_FILE].content)).integrity, handoff.package.integrity);
  // The request travels on stdin, never on the command line.
  const create = posted(env, 'POST', /^gists$/)[0];
  assert(!create.args.some(arg => arg.includes('redirect loop')));
  // Text from the request is in code blocks, so @maintainer and #12 stay plain text on GitHub.
  const readme = gist.files['README.md'].content;
  assert(readme.includes('````text\nThe login page loops after sign-in. @maintainer said #12'));
  assert(!readme.includes(env.owner) && !readme.includes(fs.realpathSync(env.owner)));
  assert(readme.includes('It’s discussed on GitHub at https://github.com/acme/app/issues/1'), 'The gist links back to the issue.');
  const issue = env.github.state.issues.get('acme/app#1');
  assert.equal(issue.title, 'Help wanted: Fix the login redirect loop'); assert(issue.body.includes(result.gist.url)); assert(issue.body.includes('```text\nFix the login redirect loop\n```'));
  assert.deepEqual(result.issue, { repo: 'acme/app', number: 1, url: 'https://github.com/acme/app/issues/1' });
  assert.equal(env.service.getHandoff(env.first.id, handoff.id).public.gist.id, result.gist.id);
  assert(env.broker.get(env.conversation.id).messages.some(message => message.role === 'system' && message.text.includes('posted publicly on GitHub')));

  await env.requests.post(env.first.id, handoff.id, { repo: 'acme/app', acknowledged: true });
  assert.equal(posted(env, 'POST', /^gists$/).length, 1); assert.equal(posted(env, 'POST', /issues$/).length, 1);
});

test('only context goes public: source files, possible secrets and unreadable accounts are refused before anything is posted', async t => {
  const env = setup(t);
  fs.writeFileSync(path.join(env.owner, 'app.js'), 'export const value = 1;\n');
  const preview = env.service.prepare(env.first.id, env.conversation.id, { mode: 'source', goal: 'Look at app.js', files: ['app.js'] });
  const source = await env.service.approve(env.first.id, env.conversation.id, { package: preview.package, approvedIntegrity: preview.package.integrity });
  await assert.rejects(env.requests.preview(env.first.id, source.package), /context only/);
  await assert.rejects(env.requests.post(env.first.id, source.id, { acknowledged: true }), /context only/);
  const secret = sealPackage({ schema: 'ai-relay.handoff', version: 1, id: randomUUID(), createdAt: new Date().toISOString(), mode: 'context', goal: 'Help', problem: 'key sk-abcdefghijklmnopqrstuvwxyz1234567890', expectedOutcome: '', decisions: [], tasks: [], messages: [], files: [], baseline: [] });
  await assert.rejects(env.requests.preview(env.first.id, secret), /possible secrets/);
  env.github.state.noGh = true;
  const handoff = await contextRequest(env);
  await assert.rejects(env.requests.post(env.first.id, handoff.id, { acknowledged: true }), /Install the GitHub CLI/);
  assert.equal(env.github.state.gists.size, 0);
});

test('a gist without an issue works, and a failed issue keeps the gist and can be retried', async t => {
  const env = setup(t), handoff = await contextRequest(env);
  const original = env.github.run;
  let refuse = true;
  env.service.publicRequests.run = async (bin, args, options) => {
    if (refuse && args.includes('repos/acme/app/issues')) throw new Error('Command failed: gh api\ngh: Issues are disabled for this repo (HTTP 410)');
    return original(bin, args, options);
  };
  const first = await env.requests.post(env.first.id, handoff.id, { repo: 'acme/app', acknowledged: true });
  assert.equal(first.issue, null); assert.match(first.lastError, /issues are turned off/);
  refuse = false;
  const second = await env.requests.post(env.first.id, handoff.id, { repo: 'acme/app', acknowledged: true });
  assert.equal(second.gist.id, first.gist.id); assert.equal(second.issue.number, 1); assert.equal(second.lastError, null);

  const alone = await contextRequest(env, { goal: 'Gist only' });
  const result = await env.requests.post(env.first.id, alone.id, { acknowledged: true });
  assert.equal(result.issue, null); assert.equal(env.github.state.gists.size, 2);
  assert(env.github.state.gists.get(result.gist.id).files['README.md'].content.includes('answers in the comments here'));
});

test('checking collects valid solutions with the commenter’s name and explains the rest, reading each comment once', async t => {
  const env = setup(t), handoff = await contextRequest(env);
  const pub = await env.requests.post(env.first.id, handoff.id, { repo: 'acme/app', acknowledged: true });
  // A helper's own gist with a solution, linked in a comment on the issue.
  env.github.as('helper-dev');
  const fix = solution(handoff.id);
  const helperGist = JSON.parse(await env.github.run('gh', ['api', '--hostname', 'github.com', '--method', 'POST', 'gists', '--input', '-'], { input: JSON.stringify({ public: true, files: { [SOLUTION_FILE]: { content: JSON.stringify(fix) } } }) }));
  env.github.as('owner-dev');
  const linked = env.github.comment('issue', 'acme/app#1', 'helper-dev', `My fix is in ${helperGist.html_url}`);
  env.github.comment('issue', 'acme/app#1', 'copycat', `Same fix: ${helperGist.html_url}`);
  const paste = solution(handoff.id, { explanation: 'Pasted fix.' });
  env.github.comment('gist', pub.gist.id, 'paster', pasted(paste));
  env.github.comment('gist', pub.gist.id, 'confused', pasted(solution(randomUUID())));
  env.github.comment('gist', pub.gist.id, 'reacher', pasted(solution(handoff.id, { patch: { format: 'ai-relay.text.v1', files: [{ path: 'src/other.js', baseHash: null, content: 'x' }] } })));
  const talk = env.github.comment('issue', 'acme/app#1', 'chatty', 'Have you tried clearing cookies?');
  env.github.comment('issue', 'acme/app#1', 'owner-dev', pasted(solution(handoff.id)));

  const result = await env.requests.check(env.first.id, handoff.id);
  assert.deepEqual(result.received.map(record => record.from.login).sort(), ['helper-dev', 'paster']);
  const helped = result.received.find(record => record.from.login === 'helper-dev');
  assert.equal(helped.from.url, linked.html_url); assert.equal(helped.solution.id, fix.id); assert.equal(helped.from.via, 'github');
  assert.equal(result.public.summary.talk, 1);
  const problems = result.public.summary.problems.map(problem => `${problem.login}: ${problem.error}`);
  assert(problems.some(text => /^copycat: .*gist by helper-dev, not by the person who commented/.test(text)));
  assert(problems.some(text => /^confused: This solution is for a different request/.test(text)));
  assert(problems.some(text => /^reacher: Patch touches a file that was not approved/.test(text)));
  assert.equal(result.public.seen, undefined, 'The comments already read stay out of the reply.');
  const notes = env.broker.get(env.conversation.id).messages.filter(message => message.role === 'system').map(message => message.text);
  assert(notes.some(text => text.startsWith('Solution from helper-dev on GitHub received')));
  assert(!notes.some(text => text.includes('Pasted fix.') || text.includes('Signed in twice locally.')), 'A stranger’s words stay out of the conversation an agent reads.');

  const reads = env.github.state.calls.length;
  const again = await env.requests.check(env.first.id, handoff.id);
  assert.equal(again.received.length, 0);
  assert.equal(env.github.state.calls.filter(call => /^gists\/[0-9a-f]+$/.test(call.route)).length, env.github.state.calls.slice(0, reads).filter(call => /^gists\/[0-9a-f]+$/.test(call.route)).length, 'Unchanged comments are not read again.');

  // An edited comment is read again.
  const late = solution(handoff.id, { explanation: 'Edited in later.' });
  env.github.edit(talk, pasted(late));
  const edited = await env.requests.check(env.first.id, handoff.id);
  assert.deepEqual(edited.received.map(record => record.solution.id), [late.id]); assert.equal(edited.public.summary.talk, 0);

  // A comment deleted on GitHub stops counting.
  env.github.comment('issue', 'acme/app#1', 'chatty', 'Any luck?');
  assert.equal((await env.requests.check(env.first.id, handoff.id)).public.summary.talk, 1);
  const issueThread = env.github.state.threads.get('issue:acme/app#1'); issueThread.splice(issueThread.findIndex(entry => entry.body === 'Any luck?'), 1);
  const copycat = issueThread.findIndex(entry => entry.user.login === 'copycat'); issueThread.splice(copycat, 1);
  const pruned = await env.requests.check(env.first.id, handoff.id);
  assert.equal(pruned.public.summary.talk, 0); assert(!pruned.public.summary.problems.some(problem => problem.login === 'copycat'));
});

test('a removed solution is not collected again, and a request keeps at most 20', async t => {
  const env = setup(t), handoff = await contextRequest(env);
  const pub = await env.requests.post(env.first.id, handoff.id, { acknowledged: true });
  const spam = env.github.comment('gist', pub.gist.id, 'spammer', pasted(solution(handoff.id, { explanation: 'Buy now' })));
  const [received] = (await env.requests.check(env.first.id, handoff.id)).received;
  assert.throws(() => env.service.dismissSolution(env.first.id, 'not-a-solution'), /not found/);
  assert.deepEqual(env.service.dismissSolution(env.first.id, received.id), { removed: received.id });
  assert.equal(env.service.listSolutions(env.first.id, handoff.id).length, 0);
  env.github.edit(spam, `${spam.body}\nedited`);
  assert.equal((await env.requests.check(env.first.id, handoff.id)).received.length, 0, 'A removed solution stays removed.');

  for (let index = 0; index < MAX_PUBLIC_SOLUTIONS + 2; index++) env.github.comment('gist', pub.gist.id, `helper-${index}`, pasted(solution(handoff.id, { explanation: `Fix ${index}` })));
  const full = await env.requests.check(env.first.id, handoff.id);
  assert.equal(full.received.length, MAX_PUBLIC_SOLUTIONS); assert.equal(full.public.summary.full, true);
  assert.equal(env.service.listSolutions(env.first.id, handoff.id).length, MAX_PUBLIC_SOLUTIONS);

  // A friend's solution from a file can't be removed this way, and an applied one can't be removed at all.
  const friend = env.service.receiveSolution(env.first.id, solution(handoff.id));
  assert.throws(() => env.service.dismissSolution(env.first.id, friend.id), /public request/);
  const applied = full.received[0];
  await env.service.applySolution(env.first.id, applied.id, { approvedIntegrity: applied.solution.integrity });
  assert.throws(() => env.service.dismissSolution(env.first.id, applied.id), /haven’t applied/);
});

test('taking a request down deletes the gist and closes the issue, and nothing more is checked or posted', async t => {
  const env = setup(t), handoff = await contextRequest(env);
  const pub = await env.requests.post(env.first.id, handoff.id, { repo: 'acme/app', acknowledged: true });
  const closed = await env.requests.close(env.first.id, handoff.id);
  assert.equal(closed.status, 'closed'); assert.equal(closed.lastError, null);
  assert.equal(env.github.state.gists.has(pub.gist.id), false); assert.equal(env.github.state.issues.get('acme/app#1').state, 'closed');
  await assert.rejects(env.requests.check(env.first.id, handoff.id), /taken down/);
  await assert.rejects(env.requests.post(env.first.id, handoff.id, { acknowledged: true }), /taken down/);
  assert.equal((await env.requests.close(env.first.id, handoff.id)).status, 'closed');
  assert(env.broker.get(env.conversation.id).messages.some(message => message.role === 'system' && /taken down: its gist is deleted and its issue closed/.test(message.text)));

  // A gist already deleted on GitHub still closes here.
  const other = await contextRequest(env, { goal: 'Second request' });
  const second = await env.requests.post(env.first.id, other.id, { acknowledged: true });
  env.github.state.gists.delete(second.gist.id);
  await assert.rejects(env.requests.check(env.first.id, other.id), /gist is gone/);
  assert.equal((await env.requests.close(env.first.id, other.id)).status, 'closed');
});

test('a failed issue closure can be retried after the gist is deleted', async t => {
  const env = setup(t), handoff = await contextRequest(env);
  const pub = await env.requests.post(env.first.id, handoff.id, { repo: 'acme/app', acknowledged: true });
  const original = env.github.run;
  let refuse = true;
  env.requests.run = async (bin, args, options) => {
    if (refuse && args.includes('PATCH') && args.includes('repos/acme/app/issues/1')) throw new Error('gh: Forbidden (HTTP 403)');
    return original(bin, args, options);
  };
  const partial = await env.requests.close(env.first.id, handoff.id);
  assert.equal(partial.status, 'closed'); assert.match(partial.lastError, /close the issue/);
  assert.equal(env.github.state.gists.has(pub.gist.id), false);
  assert.equal(env.github.state.issues.get('acme/app#1').state, 'open');
  await assert.rejects(env.requests.check(env.first.id, handoff.id), /taken down/);
  await assert.rejects(env.requests.post(env.first.id, handoff.id, { acknowledged: true }), /taken down/);
  refuse = false;
  const retried = await env.requests.close(env.first.id, handoff.id);
  assert.equal(retried.lastError, null); assert.equal(env.github.state.issues.get('acme/app#1').state, 'closed');
  assert.equal(posted(env, 'DELETE', /^gists\//).length, 1, 'Retry closes only the issue.');
});

test('a helper opens a request from its link, answers on GitHub, and the owner collects and applies the answer', async t => {
  const env = setup(t), handoff = await contextRequest(env);
  const pub = await env.requests.post(env.first.id, handoff.id, { repo: 'acme/app', acknowledged: true });
  env.github.as('helper-dev');
  const opened = await env.requests.open('https://github.com/acme/app/issues/1');
  assert.equal(opened.package.integrity, handoff.package.integrity);
  assert.deepEqual(opened.source, { gist: { id: pub.gist.id, url: pub.gist.url, owner: 'owner-dev' }, issue: { repo: 'acme/app', number: 1, url: 'https://github.com/acme/app/issues/1' } });
  assert.equal((await env.requests.open(pub.gist.url)).source.issue, null);
  await assert.rejects(env.requests.open('https://github.com/acme/app/issues/99'), /Couldn't find that issue/);
  await assert.rejects(env.requests.open('https://example.com/x'), /gist or issue/);
  await assert.rejects(env.service.importRequest(env.second.id, opened.package, { source: { gist: { id: pub.gist.id, url: 'https://evil.example/x' } } }), /GitHub link/);

  const { handoff: incoming } = await env.service.importRequest(env.second.id, opened.package, { source: opened.source });
  assert.equal(incoming.public.gist.id, pub.gist.id); assert.equal(incoming.public.issue.number, 1);
  const helperChat = env.registry.broker(env.second.id).get(incoming.conversationId);
  assert(helperChat.messages.some(message => message.role === 'system' && message.text.includes('posted by someone you may not know')));
  assert.equal(fs.existsSync(path.join(env.helper, 'docs')), false, 'Opening writes no files.');

  fs.mkdirSync(path.join(env.helper, 'docs')); fs.writeFileSync(path.join(env.helper, 'docs', 'fix.md'), '# Fix\nClear the session first.\n');
  const built = env.service.buildSolution(env.second.id, incoming.id, { files: ['docs/fix.md'], explanation: 'Clear the session before the redirect.' });
  assert.throws(() => env.requests.answer(env.second.id, incoming.id, { solution: built }), /anyone can read your solution/);
  const answer = await env.requests.answer(env.second.id, incoming.id, { solution: built, acknowledged: true });
  assert.equal(answer.login, 'helper-dev'); assert.match(answer.comment.url, /^https:\/\/github\.com\/acme\/app\/issues\/1#issuecomment-/);
  const answerGist = env.github.state.gists.get(answer.gist.id);
  assert.equal(answerGist.owner.login, 'helper-dev'); assert.equal(JSON.parse(answerGist.files[SOLUTION_FILE].content).id, built.id);
  assert.deepEqual(await env.requests.answer(env.second.id, incoming.id, { solution: built, acknowledged: true }), answer);
  assert.equal(posted(env, 'POST', /\/comments$/).length, 1, 'Answering again posts nothing new.');
  await assert.rejects(env.requests.answer(env.first.id, handoff.id, { solution: built, acknowledged: true }), /opened from a GitHub link/);

  env.github.as('owner-dev');
  const { received } = await env.requests.check(env.first.id, handoff.id);
  assert.equal(received.length, 1); assert.equal(received[0].from.login, 'helper-dev'); assert.equal(received[0].solution.id, built.id);
  await env.service.applySolution(env.first.id, received[0].id, { approvedIntegrity: built.integrity });
  assert.equal(fs.readFileSync(path.join(env.owner, 'docs', 'fix.md'), 'utf8'), '# Fix\nClear the session first.\n');
});

test('without gh a helper still reads a public request, and a large file is read only from GitHub’s raw address', async t => {
  const env = setup(t), handoff = await contextRequest(env);
  const pub = await env.requests.post(env.first.id, handoff.id, { acknowledged: true });
  env.github.state.noGh = true;
  const opened = await env.requests.open(pub.gist.url);
  assert.equal(opened.package.integrity, handoff.package.integrity);
  assert(env.github.state.fetches.every(entry => entry.options.redirect === 'error'));
  assert.equal(new URL(env.github.state.fetches[0].url).hostname, 'api.github.com');

  env.github.state.truncate.add(REQUEST_FILE);
  assert.equal((await env.requests.open(pub.gist.url)).package.integrity, handoff.package.integrity);
  assert(env.github.state.fetches.some(entry => new URL(entry.url).hostname === 'gist.githubusercontent.com'));
  const fileText = env.requests.fileText.bind(env.requests);
  assert.equal(await fileText({ truncated: true, raw_url: 'https://evil.example/raw/file.json', size: 10 }), null);
  assert.equal(await fileText({ truncated: true, raw_url: 'http://gist.githubusercontent.com/a/b/raw/c', size: 10 }), null);
  assert.equal(await fileText({ truncated: true, raw_url: 'https://gist.githubusercontent.com:8443/a/b/raw/c', size: 10 }), null);
  assert.equal(await fileText({ truncated: true, raw_url: 'https://user:pass@gist.githubusercontent.com/a/b/raw/c', size: 10 }), null);
});

test('the readable copy names every speaker, keeps text as written and stays within its size', () => {
  const pkg = sealPackage({ schema: 'ai-relay.handoff', version: 1, id: randomUUID(), createdAt: new Date().toISOString(), mode: 'context', goal: 'Goal with <b>html</b>', problem: '', expectedOutcome: '',
    decisions: ['Keep the API'], tasks: [], messages: [{ role: 'user', text: 'Hi' }, { role: 'assistant', provider: 'claude', text: 'x'.repeat(7000) }, { role: 'error', text: 'Boom' }], files: [], baseline: [] });
  const readme = requestReadme(pkg);
  assert(readme.includes('### Person asking') && readme.includes('### Claude') && readme.includes('### Error'));
  assert(readme.includes('```text\nGoal with <b>html</b>\n```'));
  assert(readme.includes('[Shortened here. The full text is in codeshi-request.json.]'));
  assert(!readme.includes("What’s blocking it"), 'Empty parts are left out.');
  const body = issueBody(pkg, 'https://gist.github.com/owner-dev/0123456789abcdef0123');
  assert(body.startsWith('A help request posted from Codeshi.')); assert(body.includes('https://gist.github.com/owner-dev/0123456789abcdef0123'));
  const many = sealPackage({ ...pkg, id: randomUUID(), messages: Array.from({ length: 120 }, (_, index) => ({ role: 'user', text: `${index} ${'y'.repeat(5000)}` })) });
  const long = requestReadme(many);
  assert(long.length < 600 * 1024); assert.match(long, /\[\d+ more messages are in codeshi-request\.json\.\]/);
});
