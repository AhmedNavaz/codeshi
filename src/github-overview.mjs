import { command } from './routing-references.mjs';
import { friendlyError, ghJson, originOf } from './github-context.mjs';

// Where a workspace's GitHub project stands, for the phone: open issues, open pull requests with their checks, what
// was finished lately and the latest Actions runs. It reads through the person's own gh login, only reads, and asks
// GitHub only when the page is opened or pulled to refresh. Titles and names are GitHub's own public text, shortened.

const FAILED = new Set(['FAILURE', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'ERROR']);
const clip = (value, max) => { const text = String(value ?? '').replace(/\s+/g, ' ').trim(); return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text; };
const login = user => (typeof user?.login === 'string' ? clip(user.login, 60) : '');
const when = value => (typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? value : null);
const link = value => (typeof value === 'string' && /^https:\/\/github\.com\//.test(value) ? value : null);
const labels = list => (Array.isArray(list) ? list : []).slice(0, 6).map(label => ({ name: clip(label?.name, 40), color: /^[0-9a-f]{6}$/i.test(label?.color || '') ? label.color : null })).filter(label => label.name);

// A pull request's checks in one line: how many failed, are still running and passed.
export function checkSummary(rollup) {
  const checks = Array.isArray(rollup) ? rollup : [];
  let failed = 0, pending = 0;
  for (const check of checks) {
    const outcome = String(check?.conclusion || check?.state || '').toUpperCase();
    if (FAILED.has(outcome)) failed++;
    else if (check?.__typename === 'CheckRun' ? check.status !== 'COMPLETED' : ['PENDING', 'EXPECTED'].includes(outcome)) pending++;
  }
  const passed = checks.length - failed - pending;
  return { total: checks.length, failed, pending, passed, state: !checks.length ? 'none' : failed ? 'failing' : pending ? 'running' : 'passing' };
}

const REVIEW = { APPROVED: 'approved', CHANGES_REQUESTED: 'changes', REVIEW_REQUIRED: 'waiting' };
export function overviewFrom({ repo, folderId, issues = [], pulls = [], closed = [], merged = [], runs = [] }) {
  return {
    repo, folderId, url: `https://github.com/${repo}`,
    issues: issues.slice(0, 40).map(issue => ({
      number: issue.number, title: clip(issue.title, 200), url: link(issue.url), author: login(issue.author), updatedAt: when(issue.updatedAt),
      comments: Array.isArray(issue.comments) ? issue.comments.length : Number(issue.comments) || 0, labels: labels(issue.labels),
      assignees: (Array.isArray(issue.assignees) ? issue.assignees : []).slice(0, 4).map(login).filter(Boolean), milestone: issue.milestone?.title ? clip(issue.milestone.title, 60) : null,
    })),
    pulls: pulls.slice(0, 20).map(pull => ({
      number: pull.number, title: clip(pull.title, 200), url: link(pull.url), author: login(pull.author), updatedAt: when(pull.updatedAt), draft: pull.isDraft === true,
      branch: clip(pull.headRefName, 80), review: REVIEW[pull.reviewDecision] || null, checks: checkSummary(pull.statusCheckRollup),
    })),
    // What was finished lately, newest first: closed issues and merged pull requests together.
    done: [
      ...closed.map(issue => ({ kind: 'issue', number: issue.number, title: clip(issue.title, 200), url: link(issue.url), at: when(issue.closedAt), reason: issue.stateReason === 'NOT_PLANNED' ? 'not planned' : 'completed' })),
      ...merged.map(pull => ({ kind: 'pull', number: pull.number, title: clip(pull.title, 200), url: link(pull.url), at: when(pull.mergedAt), author: login(pull.author) })),
    ].sort((a, b) => String(b.at || '').localeCompare(String(a.at || ''))).slice(0, 15),
    runs: runs.slice(0, 12).map(run => ({
      id: run.databaseId, title: clip(run.displayTitle, 160), workflow: clip(run.workflowName, 80), branch: clip(run.headBranch, 80), event: clip(run.event, 30),
      status: String(run.status || '').toLowerCase(), conclusion: String(run.conclusion || '').toLowerCase() || null, at: when(run.createdAt), url: link(run.url),
    })),
  };
}

// The repositories the workspace's folders point at, and the overview of the chosen one (the first, unless named).
export async function githubOverview(folders, { folderId = '' } = {}, { run = command } = {}) {
  try {
    const origins = (await Promise.all(folders.map(async folder => ({ folder, repo: await originOf(folder, run) })))).filter(entry => entry.repo);
    if (!origins.length) throw Object.assign(new Error('No folder in this workspace has a GitHub remote named origin.'), { status: 404 });
    const chosen = (folderId && origins.find(entry => entry.folder.id === folderId)) || origins[0];
    const { repo } = chosen, cwd = chosen.folder.path;
    // The open lists must load; the rest is extra and is left empty if GitHub doesn't give it.
    const extra = promise => promise.catch(() => []);
    const [issues, pulls, closed, merged, runs] = await Promise.all([
      ghJson(run, ['issue', 'list', '--repo', repo, '--state', 'open', '--limit', '40', '--json', 'number,title,labels,comments,author,updatedAt,assignees,milestone,url'], cwd),
      ghJson(run, ['pr', 'list', '--repo', repo, '--state', 'open', '--limit', '20', '--json', 'number,title,isDraft,author,updatedAt,reviewDecision,statusCheckRollup,headRefName,url'], cwd),
      extra(ghJson(run, ['issue', 'list', '--repo', repo, '--state', 'closed', '--limit', '10', '--json', 'number,title,closedAt,stateReason,url'], cwd)),
      extra(ghJson(run, ['pr', 'list', '--repo', repo, '--state', 'merged', '--limit', '10', '--json', 'number,title,mergedAt,author,url'], cwd)),
      extra(ghJson(run, ['run', 'list', '--repo', repo, '--limit', '12', '--json', 'databaseId,displayTitle,workflowName,status,conclusion,headBranch,event,createdAt,url'], cwd)),
    ]);
    return {
      ...overviewFrom({ repo, folderId: chosen.folder.id, issues, pulls, closed, merged, runs }),
      repos: origins.map(entry => ({ folderId: entry.folder.id, folder: entry.folder.displayName || entry.folder.name || '', repo: entry.repo })),
      checkedAt: new Date().toISOString(),
    };
  } catch (error) { throw friendlyError(error, 'this repository'); }
}
