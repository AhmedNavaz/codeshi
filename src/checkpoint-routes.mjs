import { runWindows, timelineCommit, timelineCommits } from './timeline-commits.mjs';

// Undo and redo a run's changes from its checkpoints (#20). Preview reads only; applying holds the workspace's
// mutation lease, so no agent, patch or other undo can change the same folders meanwhile.
// With ?task=, the same for one task's own runs (#88), in its copy or its folder (TaskCoordinator.checkpointWork).
const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
const PATHS = ['/api/checkpoints', '/api/checkpoints/commit', '/api/checkpoints/preview', '/api/checkpoints/apply'];
const READS = ['/api/checkpoints', '/api/checkpoints/commit'];
const sorted = entries => entries.sort((a, b) => String(b.at).localeCompare(String(a.at)));
const conversationOf = input => input.conversation == null ? null : Number.isSafeInteger(input.conversation?.count) && input.conversation.count > 0 ? { count: input.conversation.count } : fail('Review the conversation rewind again.');

export function createCheckpointRoutes({ registry, body, json }) {
  return async ({ req, res, url }) => {
    if (!PATHS.includes(url.pathname)) return false;
    if (req.method !== (READS.includes(url.pathname) ? 'GET' : 'POST')) fail(READS.includes(url.pathname) ? 'Use GET.' : 'Use POST.', 405);
    const projectId = url.searchParams.get('projectId');
    if (!projectId) fail('Select a workspace first.');
    const broker = registry.broker(projectId), c = broker.get(registry.mainConversationId(projectId));
    const taskId = url.searchParams.get('task');
    if (taskId) {
      if (!broker.tasks) fail('Tasks aren’t available in this workspace.', 404);
      // A task's Timeline lists its checkpoints only. Its copy's commits are Codeshi's own bookkeeping, and its folder's
      // commits are in the workspace chat's Timeline.
      if (url.pathname === '/api/checkpoints/commit') fail('A task’s Timeline lists its checkpoints only. Its folder’s commits are in the workspace chat’s Timeline.', 404);
      if (url.pathname === '/api/checkpoints') { const { lane } = broker.tasks.checkpointScope(c, taskId); json(res, 200, { entries: sorted(lane.broker.checkpoints.timeline(lane.c)) }); return true; }
      const input = await body(req, 16000);
      if (url.pathname === '/api/checkpoints/preview') { const { lane } = broker.tasks.checkpointScope(c, taskId); json(res, 200, await lane.broker.checkpoints.preview(lane.c, input.target)); return true; }
      const conversation = conversationOf(input);
      json(res, 200, await broker.tasks.checkpointWork(c, taskId, (laneBroker, laneC) => laneBroker.checkpoints.apply(laneC, input.target, input.digest, conversation)));
      return true;
    }
    // Checkpoints, undos and restores, with each folder's commits among them in time order. Commits are read only.
    if (url.pathname === '/api/checkpoints') {
      const entries = broker.checkpoints.timeline(c), oldest = entries.map(entry => entry.at).filter(Boolean).sort()[0] || null;
      const commits = timelineCommits(registry.get(projectId).folders, { since: oldest, runs: runWindows(entries), panel: c.gitCommits || [] });
      json(res, 200, { entries: sorted([...entries, ...commits]) }); return true;
    }
    if (url.pathname === '/api/checkpoints/commit') {
      const folder = registry.get(projectId).folders.find(entry => entry.id === url.searchParams.get('folderId'));
      if (!folder) fail('That folder is no longer in this workspace.', 404);
      json(res, 200, timelineCommit(folder, url.searchParams.get('hash'))); return true;
    }
    const input = await body(req, 16000);
    if (url.pathname === '/api/checkpoints/preview') { json(res, 200, await broker.checkpoints.preview(c, input.target)); return true; }
    if (broker.running) fail('Wait for the current run to finish before undoing changes.', 409);
    const conversation = conversationOf(input);
    json(res, 200, await registry.withMutation(projectId, 'undo', () => broker.checkpoints.apply(c, input.target, input.digest, conversation)));
    return true;
  };
}
