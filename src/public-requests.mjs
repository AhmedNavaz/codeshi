import { command } from './routing-references.mjs';
import { friendlyError, originOf } from './github-context.mjs';
import { canonicalStringify, invalid, scanSecrets, validatePublicPackage, validateSolution } from './collaboration-format.mjs';

// Public help requests (#158). An approved Ask a Friend request is posted where anyone can read it and answer, and
// GitHub is where it lives: Codeshi hosts nothing. Posting uses the person's own gh login. The request is a public gist,
// and when a workspace folder's repository is public, an issue there can link to it. Helpers answer in the comments,
// with a solution in a gist of their own or pasted in the comment. Every solution goes through the same checks, review,
// tests and recovery as a friend's, under the GitHub account that sent it. Reading happens once per click, never in
// the background.

export const REQUEST_FILE = 'codeshi-request.json';
export const SOLUTION_FILE = 'codeshi-solution.json';
const README = 'README.md';
export const MAX_PUBLIC_SOLUTIONS = 20; // the same as a private link's
const MAX_GIST_READS = 30; // gists opened in one check, so a flood of links can't use up the API limit
const MAX_COMMENT_PAGES = 10; // up to 1,000 comments in each place
const README_MESSAGE = 6000; // a message's text in the readable copy; the request file has all of it
const README_LIMIT = 512 * 1024;
export const MAX_PUBLIC_BYTES = 1024 * 1024; // GitHub's API sends a gist file whole up to about 1 MB
const READ_LIMIT = 8 * 1024 * 1024;
const RAW_LIMIT = 4 * 1024 * 1024;
const GIST_ID = /^[0-9a-f]{5,40}$/i;
const GIST_LINK = /https:\/\/gist\.github\.com\/(?:[A-Za-z0-9-]{1,39}\/)?([0-9a-f]{5,40})(?![0-9A-Za-z])/gi;
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})(?:\[bot\])?$/;
// An owner/name as GitHub allows them. A name can't be . or .., so it can't step out of an API route.
const REPO = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/(?!\.\.?$)[\w.-]{1,100}$/;
export const GIST_PLACEHOLDER = '(the gist’s link goes here)';

const now = () => new Date().toISOString();
const clip = (value, limit) => { const text = String(value || '').trim(); return text.length > limit ? `${text.slice(0, limit).trimEnd()}\n[Shortened]` : text; };
const firstLine = (value, limit = 110) => { const line = String(value || '').split('\n').map(part => part.trim()).find(Boolean) || ''; return line.length > limit ? `${line.slice(0, limit - 1).trimEnd()}…` : line; };
const same = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
const PROVIDERS = { codex: 'Codex', claude: 'Claude', gemini: 'Gemini' };
const speaker = message => message.role === 'user' ? 'Person asking' : message.role === 'assistant' ? PROVIDERS[message.provider] || 'Agent'
  : message.role === 'activity' ? 'Agent activity' : message.role === 'error' ? 'Error' : 'Codeshi';

// Text from the request always sits in a code block, longer than any run of backticks inside it, so GitHub shows it as
// written: an @name in it notifies nobody, #12 links nothing, and markdown or HTML in it isn't rendered.
export function fenced(text) {
  const value = String(text ?? ''); let longest = 0, run = 0;
  for (const character of value) { run = character === '`' ? run + 1 : 0; if (run > longest) longest = run; }
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return `${fence}text\n${value}\n${fence}`;
}

// A gist or an issue with a help request: https://gist.github.com/<user>/<id> or https://github.com/<owner>/<repo>/issues/<n>.
export function parseGitHubLink(input) {
  const text = String(input || '').trim();
  let match = text.match(/^https:\/\/gist\.github\.com\/(?:[A-Za-z0-9-]{1,39}\/)?([0-9a-f]{5,40})\/?(?:[?#].*)?$/i);
  if (match) return { kind: 'gist', id: match[1].toLowerCase() };
  match = text.match(/^https:\/\/github\.com\/([^/?#]+\/[^/?#]+)\/issues\/(\d{1,9})\/?(?:[?#].*)?$/i);
  if (match && REPO.test(match[1])) return { kind: 'issue', repo: match[1], number: Number(match[2]) };
  throw invalid('Paste the link to a GitHub gist or issue with a Codeshi help request.');
}
export const gistLinks = text => [...new Set([...String(text || '').matchAll(GIST_LINK)].map(match => match[1].toLowerCase()))];

// The code blocks in a comment, as written. A solution pasted into a comment is one of them.
export function codeBlocks(body) {
  const blocks = [], lines = String(body || '').replace(/\r\n?/g, '\n').split('\n'); let fence = null, buffer = [];
  for (const line of lines) {
    const mark = line.match(/^ {0,3}(`{3,}|~{3,})/);
    if (!fence) { if (mark) { fence = mark[1]; buffer = []; } continue; }
    if (mark && mark[1][0] === fence[0] && mark[1].length >= fence.length && line.trim() === mark[1]) { blocks.push(buffer.join('\n')); fence = null; continue; }
    buffer.push(line);
  }
  return blocks;
}

export function issueTitle(pkg) {
  return `Help wanted: ${firstLine(pkg.goal) || firstLine(pkg.problem) || 'a Codeshi help request'}`;
}
const gistDescription = pkg => `Codeshi help request: ${firstLine(pkg.goal, 180) || firstLine(pkg.problem, 180) || 'help wanted'}`;

// What the gist shows people, built only from the approved request.
export function requestReadme(pkg, issueURL = null) {
  const lines = ['# Codeshi help request', '', 'Someone working with a coding agent in Codeshi is asking for help. They reviewed and approved everything here before posting it. Nothing else from their project is shared.', ''];
  if (issueURL) lines.push(`It’s discussed on GitHub at ${issueURL}`, '');
  const part = (title, value) => { if (String(value || '').trim()) lines.push(`## ${title}`, '', fenced(value), ''); };
  part('Goal', pkg.goal); part('What’s blocking it', pkg.problem); part('What should happen', pkg.expectedOutcome);
  part('Decisions so far', pkg.decisions.map(item => `- ${item}`).join('\n'));
  part('Unfinished tasks', pkg.tasks.map(item => `- ${item}`).join('\n'));
  if (pkg.messages.length) {
    lines.push('## The conversation so far', '');
    let size = lines.join('\n').length;
    for (const [index, message] of pkg.messages.entries()) {
      const text = message.text.length > README_MESSAGE ? `${message.text.slice(0, README_MESSAGE).trimEnd()}\n[Shortened here. The full text is in ${REQUEST_FILE}.]` : message.text;
      const entry = [`### ${speaker(message)}`, '', fenced(text), ''];
      size += entry.join('\n').length;
      if (size > README_LIMIT) { lines.push(`[${plural(pkg.messages.length - index, 'more message')} ${pkg.messages.length - index === 1 ? 'is' : 'are'} in ${REQUEST_FILE}.]`, ''); break; }
      lines.push(...entry);
    }
  }
  const creatable = pkg.baseline.filter(file => file.sha256 === null).map(file => file.path);
  if (creatable.length) lines.push('## Files a solution may create', '', fenced(creatable.join('\n')), '');
  lines.push('## How to help', '',
    `- **With Codeshi:** in **Ask a friend › Help someone**, paste the link to this ${issueURL ? 'gist or the issue' : 'gist'} and choose a workspace to open it in. Opening it writes no files and runs nothing. When you have a fix, **Post solution on GitHub** answers ${issueURL ? 'on the issue' : 'in the comments here'}.`,
    `- **Without Codeshi:** reply ${issueURL ? 'on the issue' : 'in the comments'} in plain words.`, '',
    'Nothing you send runs by itself: the person who asked reviews every change before applying it.', '',
    `The exact request is in \`${REQUEST_FILE}\`.`);
  return lines.join('\n');
}

export function issueBody(pkg, gistURL) {
  const lines = [`A help request posted from Codeshi. The full request, with what the agent tried, is in a public gist: ${gistURL}`, ''];
  const part = (title, value, limit) => { if (String(value || '').trim()) lines.push(`**${title}**`, '', fenced(clip(value, limit)), ''); };
  part('Goal', pkg.goal, 4000); part('What’s blocking it', pkg.problem, 4000); part('What should happen', pkg.expectedOutcome, 2000);
  lines.push('**How to help**', '',
    '- With Codeshi: in Ask a friend › Help someone, paste the link to this issue. Opening it writes no files and runs nothing. When you have a fix, Post solution on GitHub answers here.',
    '- Without Codeshi: reply here in plain words.', '',
    'Nothing sent here runs by itself: every change is reviewed before it’s applied.');
  return lines.join('\n');
}

const operation = file => file.baseHash === null ? 'Add' : file.content === null ? 'Delete' : 'Update';
function solutionReadme(solution, source) {
  const where = source.issue?.url || source.gist.url, files = solution.patch.files;
  return ['# Codeshi solution', '', `A proposed solution to the help request at ${where}. The exact solution is in \`${SOLUTION_FILE}\`. The person who asked reviews it in Codeshi before applying anything.`, '',
    '## Explanation', '', fenced(solution.explanation || '(none)'), '',
    ...(files.length ? ['## Changes', '', fenced(files.map(file => `${operation(file)} ${file.path}`).join('\n'))] : ['It explains the fix and changes no files.'])].join('\n');
}
function answerComment(solution, gistURL) {
  const files = solution.patch.files.length;
  return [`A proposed solution, sent from Codeshi: ${gistURL}`, '', fenced(clip(solution.explanation || '(No explanation.)', 4000)), '',
    files ? `It changes ${plural(files, 'file')}. Nothing in it runs by itself.` : 'It explains the fix and changes no files.'].join('\n');
}

// What a handoff record keeps about its public life, without the comments already read.
export function publicSummary(record) {
  if (!record) return null;
  const { seen, ...rest } = record; return rest;
}

async function bounded(response, limit) {
  const chunks = []; let size = 0;
  if (response.body) for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > limit) throw invalid('GitHub sent more than Codeshi reads at once.', 413);
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}

export class PublicRequests {
  constructor({ collaboration, run = command, fetchImpl = globalThis.fetch } = {}) {
    if (!collaboration) throw new Error('PublicRequests needs the collaboration service.');
    this.collaboration = collaboration; this.run = run; this.fetch = fetchImpl; this.locks = new Map();
  }
  // One action at a time for each request, so a double click can't post twice.
  exclusive(key, task) {
    const next = (this.locks.get(key) || Promise.resolve()).catch(() => {}).then(task);
    this.locks.set(key, next);
    next.finally(() => { if (this.locks.get(key) === next) this.locks.delete(key); }).catch(() => {});
    return next;
  }
  gh(args, { input, timeout = 30000 } = {}) {
    return this.run('gh', ['api', '--hostname', 'github.com', ...args], { timeout, maxBuffer: READ_LIMIT, ...(input === undefined ? {} : { input: JSON.stringify(input) }) });
  }
  async ghJSON(args, options) { const out = String(await this.gh(args, options) || '').trim(); return out ? JSON.parse(out) : null; }
  // Reading works without gh too: a public gist or issue is readable by anyone, so a helper doesn't need gh to open one.
  async read(route) {
    try { return await this.ghJSON([route]); }
    catch (error) {
      if (!/GitHub CLI unavailable|ENOENT|gh auth login|not logged in|HTTP 401/i.test(String(error?.message || ''))) throw error;
      if (typeof this.fetch !== 'function') throw error;
      const response = await this.fetch(`https://api.github.com/${route}`, { redirect: 'error', signal: AbortSignal.timeout(20000),
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Codeshi', 'X-GitHub-Api-Version': '2022-11-28' } });
      const text = await bounded(response, READ_LIMIT);
      if (!response.ok) throw new Error(`GitHub answered HTTP ${response.status}`);
      return JSON.parse(text);
    }
  }
  // The API cuts a gist file off at 1 MB; a bigger one is read from GitHub's own raw address, and only from there.
  async fileText(file) {
    if (!file?.truncated) return typeof file?.content === 'string' ? file.content : null;
    let url; try { url = new URL(file.raw_url); } catch { return null; }
    if (url.protocol !== 'https:' || url.hostname !== 'gist.githubusercontent.com' || url.port || url.username || url.password || Number(file.size) > RAW_LIMIT) return null;
    const response = await this.fetch(url.href, { redirect: 'error', signal: AbortSignal.timeout(20000), headers: { 'User-Agent': 'Codeshi' } });
    if (!response.ok) return null;
    return bounded(response, RAW_LIMIT);
  }
  writeError(error, what) {
    if (error?.status) return error;
    const text = String(error?.message || '');
    let message = `GitHub couldn’t ${what}. Check that gh works in a terminal, then try again.`, status = 502;
    if (/GitHub CLI unavailable|ENOENT/.test(text)) { message = 'Install the GitHub CLI (gh) and sign in with gh auth login to post on GitHub.'; status = 400; }
    else if (/gh auth login|not logged in|HTTP 401/i.test(text)) { message = 'Sign in to the GitHub CLI with gh auth login, then try again.'; status = 400; }
    else if (/HTTP 410|issues? (?:are|has been) disabled/i.test(text)) { message = `GitHub couldn’t ${what}: issues are turned off there.`; status = 409; }
    else if (/HTTP 40[34]|scope|Resource not accessible/i.test(text)) {
      message = /gist/.test(what) ? `GitHub didn’t let your gh login ${what}. Gists need the gist scope: run gh auth refresh -s gist, then try again.`
        : `GitHub didn’t let your gh login ${what}. Check that your account can do that there, then try again.`;
      status = 403;
    }
    else if (/HTTP 422/.test(text)) { message = `GitHub didn’t accept it, so it couldn’t ${what}.`; status = 422; }
    else if (error?.killed || /ETIMEDOUT|AbortError|timed? ?out/i.test(text)) message = `GitHub took too long to ${what}. Check GitHub before trying again, in case it went through.`;
    return Object.assign(new Error(message), { status });
  }
  async account() {
    let user; try { user = await this.ghJSON(['user']); } catch (error) { throw this.writeError(error, 'confirm your account'); }
    if (!LOGIN.test(user?.login || '')) throw invalid('GitHub returned an account Codeshi can’t read.', 502);
    return user.login;
  }
  // The public repositories of this workspace's folders where an issue can be opened.
  async repositories(projectId) {
    const folders = this.collaboration.registry.get(projectId).folders || [];
    const origins = [...new Set((await Promise.all(folders.map(folder => originOf(folder, this.run)))).filter(Boolean))].slice(0, 8);
    const found = [];
    for (const repo of origins) {
      let info; try { info = await this.ghJSON([`repos/${repo}`]); } catch { continue; }
      if (info?.private === false && info.has_issues !== false && !info.archived && REPO.test(info.full_name || '')) found.push({ repo: info.full_name, url: `https://github.com/${info.full_name}` });
    }
    return found;
  }
  // Only context goes public: no source files, and nothing secret scanning finds.
  publicPackage(input) {
    const pkg = validatePublicPackage(input);
    if (pkg.mode !== 'context' || pkg.files.length) throw invalid('A public request shares context only. Leave out source files, or send them with a private link or a request file.', 409);
    if (scanSecrets(pkg).length) throw invalid('Remove possible secrets and machine-specific paths before posting publicly. Secret scanning is an aid, not a guarantee.', 409);
    if (Buffer.byteLength(canonicalStringify(pkg)) > MAX_PUBLIC_BYTES) throw invalid('A public request can be up to 1 MB. Include fewer or shorter messages.', 413);
    return pkg;
  }
  // Everything a person sees before posting: the account, where an issue can go, and the exact text of each.
  async preview(projectId, input) {
    const pkg = this.publicPackage(input);
    const [login, repositories] = await Promise.all([this.account(), this.repositories(projectId)]);
    return { login, repositories, title: issueTitle(pkg), issue: issueBody(pkg, GIST_PLACEHOLDER), readme: requestReadme(pkg) };
  }
  post(projectId, handoffId, { repo = null, acknowledged } = {}) {
    if (acknowledged !== true) throw invalid('Confirm that anyone can read this request, for good, before posting it.');
    if (repo !== null && (typeof repo !== 'string' || !REPO.test(repo))) throw invalid('Choose a repository from the list.');
    return this.exclusive(handoffId, async () => {
      const handoff = this.collaboration.getHandoff(projectId, handoffId);
      if (handoff.direction !== 'outgoing' || handoff.status !== 'approved') throw invalid('Approve an outgoing request before posting it.', 409);
      if (handoff.public?.status === 'closed') throw invalid('This request was taken down. Prepare a new one to post again.', 410);
      const pkg = this.publicPackage(handoff.package);
      let record = handoff.public || null;
      const target = repo && !record?.issue ? (await this.repositories(projectId)).find(item => same(item.repo, repo)) : null;
      if (repo && !record?.issue && !target) throw invalid('An issue can be opened only on a public repository of this workspace.', 409);
      // A retry after a failure carries on: the gist is never posted twice.
      if (!record?.gist) {
        const login = await this.account();
        let gist; try { gist = await this.ghJSON(['--method', 'POST', 'gists', '--input', '-'], { timeout: 60000, input: { description: gistDescription(pkg), public: true,
          files: { [README]: { content: requestReadme(pkg) }, [REQUEST_FILE]: { content: canonicalStringify(pkg) } } } }); }
        catch (error) { throw this.writeError(error, 'create the gist'); }
        if (!GIST_ID.test(gist?.id || '') || !String(gist?.html_url || '').startsWith('https://gist.github.com/')) throw invalid('GitHub returned a gist Codeshi can’t read. Check your gists on GitHub before trying again.', 502);
        record = { status: 'posted', login: LOGIN.test(gist.owner?.login || '') ? gist.owner.login : login, gist: { id: gist.id.toLowerCase(), url: gist.html_url }, issue: null,
          postedAt: now(), checkedAt: null, seen: {}, summary: { talk: 0, problems: [] }, dismissed: [], lastError: null };
        this.collaboration.setPublic(projectId, handoffId, record);
        this.collaboration.note(projectId, handoff.conversationId, `Help request ${handoffId} posted publicly on GitHub: ${record.gist.url}. Anyone can read it. No AI was used.`);
      }
      if (target) {
        try {
          const issue = await this.ghJSON(['--method', 'POST', `repos/${target.repo}/issues`, '--input', '-'], { input: { title: issueTitle(pkg), body: issueBody(pkg, record.gist.url) } });
          if (!Number.isSafeInteger(issue?.number) || !String(issue?.html_url || '').startsWith('https://github.com/')) throw invalid('GitHub returned an issue Codeshi can’t read. Check the repository before trying again.', 502);
          record = { ...record, issue: { repo: target.repo, number: issue.number, url: issue.html_url }, lastError: null };
          this.collaboration.setPublic(projectId, handoffId, record);
          this.collaboration.note(projectId, handoff.conversationId, `Help request ${handoffId} has an issue on ${target.repo}: ${issue.html_url}. No AI was used.`);
          // The gist links back to the issue, so whoever finds either sees the whole thread. Without it the gist still works.
          await this.gh(['--method', 'PATCH', `gists/${record.gist.id}`, '--input', '-'], { input: { files: { [README]: { content: requestReadme(pkg, issue.html_url) } } } }).catch(() => {});
        } catch (error) {
          record = { ...record, lastError: this.writeError(error, `open an issue on ${target.repo}`).message };
          this.collaboration.setPublic(projectId, handoffId, record);
        }
      }
      return publicSummary(record);
    });
  }
  // Reads the comments on the gist and the issue for solutions. A comment's solution is a gist of the commenter's own
  // linked in it, or the solution file pasted into it. A comment read before is read again only once it's edited.
  check(projectId, handoffId) {
    return this.exclusive(handoffId, async () => {
      const handoff = this.collaboration.getHandoff(projectId, handoffId);
      let record = handoff.public;
      if (handoff.direction !== 'outgoing' || !record?.gist) throw invalid('Post this request publicly first.', 409);
      if (record.status === 'closed') throw invalid('This request was taken down, so there’s nothing more to check.', 410);
      const places = [{ kind: 'gist', route: `gists/${record.gist.id}/comments`, name: 'the gist' },
        ...(record.issue ? [{ kind: 'issue', route: `repos/${record.issue.repo}/issues/${record.issue.number}/comments`, name: 'the issue' }] : [])];
      const comments = [];
      for (const place of places) for (let page = 1; page <= MAX_COMMENT_PAGES; page++) {
        let batch; try { batch = await this.read(`${place.route}?per_page=100&page=${page}`); }
        catch (error) {
          if (place.kind === 'gist' && /HTTP 404|Not Found/i.test(String(error?.message || ''))) throw invalid('The gist is gone from GitHub. Take the request down here too.', 410);
          throw friendlyError(error, place.name);
        }
        if (!Array.isArray(batch)) break;
        comments.push(...batch.map(comment => ({ ...comment, place: place.kind })));
        if (batch.length < 100) break;
      }
      // What was read is kept only for comments still on GitHub, so a deleted comment stops counting.
      const before = record.seen || {}, seen = {}, received = [], dismissed = new Set(record.dismissed || []);
      const known = new Set(this.collaboration.listSolutions(projectId, handoffId).map(item => item.id));
      let reads = 0, full = false;
      for (const comment of comments) {
        const login = comment.user?.login, key = `${comment.place}:${comment.id}`, stamp = String(comment.updated_at || comment.created_at || '');
        if (!LOGIN.test(login || '') || !Number.isSafeInteger(comment.id) || same(login, record.login)) continue;
        if (before[key]?.at === stamp) { seen[key] = before[key]; continue; }
        const found = await this.solutionsIn(comment, handoff, record, () => reads++ < MAX_GIST_READS);
        if (found.deferred) continue; // over this check's reading budget; the next check reads it
        const url = String(comment.html_url || '').startsWith('https://') ? comment.html_url : null;
        let entry = { at: stamp, kind: found.solutions.length ? 'solution' : found.problems.length ? 'problem' : 'talk' };
        if (found.problems.length) entry = { ...entry, login, url, error: String(found.problems[0]).slice(0, 300) };
        for (const solution of found.solutions) {
          if (dismissed.has(solution.id) || known.has(solution.id)) continue;
          if (known.size >= MAX_PUBLIC_SOLUTIONS) { full = true; entry = null; break; }
          try { received.push(this.collaboration.receiveSolution(projectId, solution, { from: { login, url, via: 'github' } })); known.add(solution.id); }
          catch (error) { entry = { at: stamp, kind: 'problem', login, url, error: String(error.message || 'This solution couldn’t be accepted.').slice(0, 300) }; }
        }
        if (entry) seen[key] = entry;
      }
      const entries = Object.values(seen);
      record = { ...this.collaboration.getHandoff(projectId, handoffId).public, seen, checkedAt: now(), lastError: null,
        summary: { talk: entries.filter(entry => entry.kind === 'talk').length, problems: entries.filter(entry => entry.kind === 'problem').slice(-10).map(({ login, url, error }) => ({ login, url, error })), full } };
      this.collaboration.setPublic(projectId, handoffId, record);
      return { public: publicSummary(record), received };
    });
  }
  async solutionsIn(comment, handoff, record, budget) {
    const values = [], problems = [], body = String(comment.body || '').slice(0, 70000);
    for (const block of codeBlocks(body)) {
      const text = block.trim();
      if (!text.startsWith('{') || !text.includes('ai-relay.solution')) continue;
      try { const value = JSON.parse(text); if (value?.schema === 'ai-relay.solution') values.push(value); }
      catch { problems.push('The solution pasted in this comment isn’t valid JSON.'); }
    }
    for (const id of gistLinks(body).filter(id => id !== record.gist.id).slice(0, 3)) {
      if (!budget()) return { deferred: true, solutions: [], problems: [] };
      let gist; try { gist = await this.read(`gists/${id}`); } catch { continue; } // a link to something else, or a deleted gist
      for (const file of Object.values(gist?.files || {}).filter(file => /\.json$/i.test(file?.filename || '')).slice(0, 5)) {
        let value; try { value = JSON.parse(await this.fileText(file)); } catch { continue; }
        if (value?.schema !== 'ai-relay.solution') continue;
        // The person who comments gets the credit, so the gist must be theirs.
        if (!same(gist.owner?.login, comment.user.login)) { problems.push(`The linked solution is in a gist by ${LOGIN.test(gist.owner?.login || '') ? gist.owner.login : 'someone else'}, not by the person who commented.`); continue; }
        values.push(value);
      }
    }
    const solutions = [];
    for (const value of values.slice(0, 5)) {
      try { solutions.push(validateSolution(value, { handoffId: handoff.id })); }
      catch (error) { problems.push(/different handoff/.test(error.message) ? 'This solution is for a different request.' : error.message); }
    }
    return { solutions, problems };
  }
  // Deletes the gist and closes the issue. Copies made elsewhere aren't Codeshi's to remove.
  close(projectId, handoffId) {
    return this.exclusive(handoffId, async () => {
      const handoff = this.collaboration.getHandoff(projectId, handoffId);
      let record = handoff.public;
      if (handoff.direction !== 'outgoing' || !record?.gist) throw invalid('This request isn’t posted publicly.', 409);
      // A previous attempt may have deleted the gist but failed to close the issue. Retry the issue alone in that case.
      if (record.status === 'closed' && (!record.issue || !record.lastError)) return publicSummary(record);
      if (record.status !== 'closed') {
        try { await this.gh(['--method', 'DELETE', `gists/${record.gist.id}`]); }
        catch (error) { if (!/HTTP 404|Not Found/i.test(String(error?.message || ''))) throw this.writeError(error, 'delete the gist'); }
      }
      let issueError = null;
      if (record.issue) {
        try { await this.gh(['--method', 'PATCH', `repos/${record.issue.repo}/issues/${record.issue.number}`, '--input', '-'], { input: { state: 'closed' } }); }
        catch (error) { issueError = this.writeError(error, 'close the issue').message; }
      }
      record = { ...record, status: 'closed', closedAt: now(), lastError: issueError };
      this.collaboration.setPublic(projectId, handoffId, record);
      this.collaboration.note(projectId, handoff.conversationId, `Help request ${handoffId} taken down: its gist is deleted${record.issue ? issueError ? ', and its issue is still open' : ' and its issue closed' : ''}. Copies others made may remain. No AI was used.`);
      return publicSummary(record);
    });
  }

  // A helper opens a request from its link. Nothing is imported until they choose where it goes.
  async open(link) {
    const target = parseGitHubLink(link);
    let gistId = target.kind === 'gist' ? target.id : null, issue = null;
    if (target.kind === 'issue') {
      let found; try { found = await this.read(`repos/${target.repo}/issues/${target.number}`); } catch (error) { throw friendlyError(error, 'that issue'); }
      if (found?.pull_request) throw invalid('That link is a pull request. Paste the link to the issue with the help request.');
      gistId = gistLinks(found?.body)[0];
      if (!gistId) throw invalid('That issue has no link to a Codeshi help request.', 404);
      issue = { repo: target.repo, number: target.number, url: String(found.html_url || '').startsWith('https://github.com/') ? found.html_url : `https://github.com/${target.repo}/issues/${target.number}` };
    }
    let gist; try { gist = await this.read(`gists/${gistId}`); } catch (error) { throw friendlyError(error, 'that gist'); }
    const file = gist?.files?.[REQUEST_FILE];
    if (!file) throw invalid('That gist has no Codeshi help request in it.', 404);
    const text = await this.fileText(file).catch(() => null);
    let value; try { value = JSON.parse(text); } catch { value = null; }
    if (!value || typeof value !== 'object') throw invalid('The help request in that gist can’t be read.');
    let pkg; try { pkg = validatePublicPackage(value); } catch (error) { throw invalid(`That gist’s help request can’t be opened: ${error.message}`); }
    const owner = LOGIN.test(gist.owner?.login || '') ? gist.owner.login : null;
    return { package: pkg, source: { gist: { id: String(gist.id || gistId).toLowerCase(), url: String(gist.html_url || '').startsWith('https://gist.github.com/') ? gist.html_url : `https://gist.github.com/${gistId}`, owner }, issue } };
  }
  // The helper's answer: a public gist with the solution, and a comment on the request that links it.
  answer(projectId, handoffId, { solution: input, acknowledged } = {}) {
    if (acknowledged !== true) throw invalid('Confirm that anyone can read your solution, for good, before posting it.');
    return this.exclusive(handoffId, async () => {
      const handoff = this.collaboration.getHandoff(projectId, handoffId), source = handoff.public;
      if (handoff.direction !== 'incoming' || !source?.gist) throw invalid('Only a request opened from a GitHub link can be answered on GitHub.', 409);
      const solution = validateSolution(input, { handoffId });
      this.collaboration.patches.checkApproved(solution, handoff.package.baseline);
      this.collaboration.checkPublicPrivacy(solution);
      let answer = (source.answers || []).find(item => item.solutionId === solution.id);
      if (answer?.comment) return answer;
      if (!answer) {
        const login = await this.account();
        let gist; try { gist = await this.ghJSON(['--method', 'POST', 'gists', '--input', '-'], { timeout: 60000, input: { description: `Codeshi solution for ${source.issue?.url || source.gist.url}`, public: true,
          files: { [README]: { content: solutionReadme(solution, source) }, [SOLUTION_FILE]: { content: canonicalStringify(solution) } } } }); }
        catch (error) { throw this.writeError(error, 'create the gist'); }
        if (!GIST_ID.test(gist?.id || '') || !String(gist?.html_url || '').startsWith('https://gist.github.com/')) throw invalid('GitHub returned a gist Codeshi can’t read. Check your gists on GitHub before trying again.', 502);
        answer = { solutionId: solution.id, login, gist: { id: gist.id.toLowerCase(), url: gist.html_url }, comment: null, postedAt: now() };
        this.collaboration.setPublic(projectId, handoffId, { ...source, answers: [...(source.answers || []), answer].slice(-20) });
      }
      const where = source.issue ? `repos/${source.issue.repo}/issues/${source.issue.number}/comments` : `gists/${source.gist.id}/comments`;
      let comment; try { comment = await this.ghJSON(['--method', 'POST', where, '--input', '-'], { input: { body: answerComment(solution, answer.gist.url) } }); }
      catch (error) { throw this.writeError(error, source.issue ? 'comment on the issue' : 'comment on the gist'); }
      answer = { ...answer, comment: { url: String(comment?.html_url || '').startsWith('https://') ? comment.html_url : source.issue?.url || source.gist.url } };
      const latest = this.collaboration.getHandoff(projectId, handoffId).public;
      this.collaboration.setPublic(projectId, handoffId, { ...latest, answers: (latest.answers || []).map(item => item.solutionId === solution.id ? answer : item) });
      this.collaboration.note(projectId, handoff.conversationId, `Solution ${solution.id} posted publicly on GitHub: ${answer.comment.url}. Anyone can read it. No AI was used.`);
      return answer;
    });
  }
}

// Where an opened request came from, as the helper's own app sent it back on import. Only its shape is kept.
export function requestSource(value) {
  if (value === undefined || value === null) return null;
  const gist = value?.gist, issue = value?.issue ?? null;
  if (!gist || !GIST_ID.test(gist.id || '') || !/^https:\/\/gist\.github\.com\/[\w/-]+$/.test(gist.url || '') || (gist.owner != null && !LOGIN.test(gist.owner))) throw invalid('This request’s GitHub link can’t be read.');
  if (issue !== null && (!REPO.test(issue?.repo || '') || !Number.isSafeInteger(issue.number) || issue.number < 1 || !/^https:\/\/github\.com\/[\w./-]+\/issues\/\d+$/.test(issue.url || ''))) throw invalid('This request’s GitHub issue link can’t be read.');
  return { gist: { id: gist.id.toLowerCase(), url: gist.url, owner: gist.owner || null }, issue: issue && { repo: issue.repo, number: issue.number, url: issue.url }, openedAt: now(), answers: [] };
}
