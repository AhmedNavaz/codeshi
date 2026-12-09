// Starting and finishing independent tasks (#88). Each answers for the workspace's main conversation, which records who owns what.
const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
export function createTaskRoutes({ registry, body, json }) {
  return async ({ req, res, url }) => {
    if (url.pathname !== '/api/tasks' && !url.pathname.startsWith('/api/tasks/')) return false;
    // Batched read across every workspace so the mobile Tasks tab loads in a single round-trip.
    if (url.pathname === '/api/tasks' && req.method === 'GET' && url.searchParams.get('all') === '1') {
      const all = [];
      for (const project of registry.list()) {
        try {
          const broker = registry.broker(project.id), c = broker.get(registry.mainConversationId(project.id));
          for (const task of broker.tasks.list(c)) all.push({ ...task, projectId: project.id, workspace: project.name });
        } catch { /* Skip unavailable workspaces. */ }
      }
      json(res, 200, { tasks: all });
      return true;
    }
    const projectId = url.searchParams.get('projectId');
    if (!projectId) fail('Select a workspace first.');
    const broker = registry.broker(projectId), c = broker.get(registry.mainConversationId(projectId)), tasks = broker.tasks;
    if (url.pathname === '/api/tasks') {
      if (req.method === 'GET') { json(res, 200, { tasks: tasks.list(c) }); return true; }
      if (req.method !== 'POST') fail('Use GET or POST.', 405);
      json(res, 202, tasks.start(c, await body(req)));
      return true;
    }
    if (req.method !== 'POST') fail('Use POST.', 405);
    const input = await body(req);
    if (url.pathname === '/api/tasks/plan') { json(res, 200, tasks.preview(c, input)); return true; }
    if (url.pathname === '/api/tasks/from-queue') { json(res, 202, tasks.fromQueue(c, input)); return true; }
    // Race mode (#16): two agents, one task, each in its own copy; you keep one.
    if (url.pathname === '/api/tasks/race') { json(res, 202, tasks.race(c, input)); return true; }
    const race = url.pathname.match(/^\/api\/tasks\/race\/([\da-f-]{36})\/(compare|keep)$/);
    if (race) { json(res, 200, race[2] === 'compare' ? tasks.raceView(c, race[1]) : tasks.raceKeep(c, race[1], typeof input.taskId === 'string' ? input.taskId : '')); return true; }
    const match = url.pathname.match(/^\/api\/tasks\/([\da-f-]{36})\/(review|check|merge|resolve|keep|discard|start|close|execution-policy)$/);
    if (!match) fail('Not found.', 404);
    const [, id, action] = match;
    json(res, 200, action === 'execution-policy' ? tasks.executionPolicy(c, id, input) : action === 'review' ? tasks.review(c, id) : action === 'check' ? await tasks.check(c, id, input) : action === 'merge' ? await tasks.integrate(c, id, input) : action === 'resolve' ? tasks.resolve(c, id, input) : action === 'keep' ? tasks.keep(c, id) : action === 'discard' ? tasks.discard(c, id) : action === 'start' ? tasks.resumeWaiting(c, id) : tasks.closeTask(c, id));
    return true;
  };
}
