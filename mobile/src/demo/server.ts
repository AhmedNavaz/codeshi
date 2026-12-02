// The demo's stand-in for Codeshi on a computer (#207). After Try the demo, the app's requests come here instead of
// going through the relay, and get answers shaped like the computer's. What you do changes only this copy in memory:
// no agent runs, nothing is sent anywhere, and leaving the demo forgets it all. The content is in src/demo/data.ts.
import {
  activity, CLI_OUTPUT, COMMAND_OUTPUT, DIFFS, FILES, HANDOFF, HOME, IMAGE, LIMITS, MEMORY, MODELS, NOTIFICATIONS, PREFERENCES, SKILLS,
  TERMINAL_OUTPUT, TREES, USAGE, WORKSPACES,
} from './data';
import { createDemoPreview } from './preview';

type Msg = { id: string; role: string; provider?: string; runId?: string; createdAt: string; text: string; attachments?: { id: string; name: string }[] };
type Run = { id: string; provider: string; startedAt: string };
type Chat = {
  id: string; projectId: string; taskId: string | null; provider: string; model: string; mode: string; approvalPolicy: string;
  messages: Msg[]; activeRun: Run | null; step: { runId: string; text: string } | null; pendingApprovals: any[]; status: string;
  lastRun: any; queue: any[]; queuePaused?: { reason: string; at: string; proceedTried?: boolean } | null; steps?: string[]; routing?: { mode: 'smart' | 'saver' | 'ultra'; allowApi?: boolean } | null;
};

const AGENT: Record<string, string> = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini' };
const SHELL_PROMPT = '\r\n\x1b[1;32m~/code/storefront\x1b[0m on \x1b[1;35mfeature/promo-codes\x1b[0m\r\n\x1b[1;31m❯\x1b[0m ';
const CLI_PROMPT = '\r\n\x1b[1;31m›\x1b[0m ';
const NOTHING_RUNS = '\x1b[2m(demo) Nothing runs in the demo. Connected to your computer, this is its real shell.\x1b[0m';
const fail = (message: string, status = 400): never => { throw Object.assign(new Error(message), { status }); };
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const merge = (target: any, patch: any) => {
  for (const [key, value] of Object.entries(patch || {})) {
    if (value && typeof value === 'object' && !Array.isArray(value) && target[key] && typeof target[key] === 'object') merge(target[key], value);
    else target[key] = value;
  }
  return target;
};

export function createDemo(changed: () => void) {
  const start = Date.now();
  const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
  let counter = 0;
  const id = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${++counter}`;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const later = (ms: number, work: () => void) => { const timer = setTimeout(() => { timers.delete(timer); work(); changed(); }, ms); timers.add(timer); };
  const folder = (projectId: string) => { const ws = WORKSPACES.find(item => item.id === projectId)!; return { id: `${projectId}-f`, name: ws.name, displayName: ws.name, path: `${HOME}/${ws.name}`, available: true }; };

  // ---- Conversations: each workspace's chat, and each task's.
  const message = (role: string, text: string, minutesAgo: number, extra: Partial<Msg> = {}): Msg => ({ id: id('msg'), role, text, createdAt: at(minutesAgo), ...extra });
  const chat = (fields: Partial<Chat> & Pick<Chat, 'id' | 'projectId' | 'provider'>): Chat => ({
    taskId: null, model: '', mode: 'edit', approvalPolicy: 'ask', messages: [], activeRun: null, step: null, pendingApprovals: [], status: 'complete', lastRun: null, queue: [], queuePaused: null, ...fields,
  });
  const chats: Chat[] = [
    chat({
      id: 'chat-storefront', projectId: 'demo-storefront', provider: 'claude', model: 'opus',
      activeRun: { id: 'run-promo', provider: 'claude', startedAt: at(6) }, status: 'running', step: { runId: 'run-promo', text: 'Writing tests for expired codes' },
      steps: ['Writing tests for expired codes', 'File changes:[{"path":"src/checkout/PromoCode.test.tsx"}]', '$ npm test -- PromoCode', 'File changes:[{"path":"src/checkout/OrderSummary.tsx"}]'],
      queue: [{ id: 'q-e2e', text: 'Run checkout E2E tests and verify the expired code banner', provider: 'claude', model: 'opus', mode: 'edit', approvalPolicy: 'ask', createdAt: at(1) }],
      messages: [
        message('user', 'Product images load slowly on the category pages. Can you lazy-load the ones below the fold?', 1560),
        message('assistant', 'Done. Images below the fold now load as you scroll:\n\n- `src/pages/Category.tsx` sets `loading="lazy"` on every image after the first row\n- The first four stay eager, so the top of the page doesn’t jump\n\nLighthouse on `/category/kitchen` went from **61** to **89**, and `npm test` passes.', 1556, { provider: 'claude' }),
        message('user', 'Add promo codes to checkout. Check them with the /promos/check endpoint and show the discount in the order summary.', 6, { runId: 'run-promo' }),
        message('assistant', `Here’s the plan:\n\n1. **PromoCode.tsx**: a code field with *Apply*, checked on the server\n2. **OrderSummary.tsx**: the discount line and the new total\n3. **promos.ts**: clear messages for invalid and expired codes\n\nThe field works, and tests for expired codes are next. This is the order summary with \`SPRING15\` applied:\n\n![Checkout with a promo code](${IMAGE.path})`, 2, { provider: 'claude', runId: 'run-promo' }),
      ],
    }),
    chat({
      id: 'chat-rounding', projectId: 'demo-storefront', taskId: 'task-rounding', provider: 'codex', model: 'gpt-6.1-terra', lastRun: { id: 'run-rounding', provider: 'codex', status: 'complete' },
      messages: [
        message('user', 'Fix rounding in cart totals: three items at $19.99 show as $59.96.', 52),
        message('assistant', 'Found it: prices were dollars stored as floats, so sums drifted. They’re now whole cents end to end, and `formatPrice` does the only conversion.\n\n- `src/cart/totals.ts`: cents, and discounts round to the nearest cent\n- `src/cart/totals.test.ts`: the $19.99 × 3 case and a discount case\n\nTests pass: **2 new, 10 in all**. It’s ready to review and merge.', 41, { provider: 'codex' }),
      ],
    }),
    chat({
      id: 'chat-orders', projectId: 'demo-storefront', taskId: 'task-orders', provider: 'gemini', model: 'gemini-4-hydrogen-high',
      activeRun: { id: 'run-orders', provider: 'gemini', startedAt: at(9) }, status: 'running', step: { runId: 'run-orders', text: '$ npm run build' },
      steps: ['$ npm run build', 'File changes:[{"path":"src/pages/OrderHistory.tsx"}]', 'Checking the account page’s routes'],
      messages: [
        message('user', 'Add an order history page under Account: the last 20 orders with their date, total and status.', 9, { runId: 'run-orders' }),
        message('assistant', 'I’ll add `src/pages/OrderHistory.tsx` and fetch orders through `src/api/client.ts`, like the other account pages. Statuses come from the API’s new `status` field.', 7, { provider: 'gemini', runId: 'run-orders' }),
      ],
    }),
    chat({
      id: 'chat-lazy', projectId: 'demo-storefront', taskId: 'task-lazy', provider: 'claude', lastRun: { id: 'run-lazy', provider: 'claude', status: 'complete' },
      messages: [message('user', 'Lazy-load product images below the fold.', 1600), message('assistant', 'Done, and merged: one file changed.', 1590, { provider: 'claude' })],
    }),
    chat({
      id: 'chat-api', projectId: 'demo-api', provider: 'codex', model: 'gpt-6.1-terra',
      activeRun: { id: 'run-status', provider: 'codex', startedAt: at(3) }, status: 'running', step: null,
      pendingApprovals: [{ id: 'ap-migrate', runId: 'run-status', kind: 'commandExecution', provider: 'codex', command: 'npx prisma migrate dev --name add_order_status', scope: { label: 'npx prisma migrate dev' } }],
      messages: [
        message('user', 'Add a status to orders: pending, paid, shipped or refunded. Existing orders should become paid.', 3, { runId: 'run-status' }),
        message('assistant', 'I added `status` to the `Order` model, defaulting to `pending`, and a migration that marks existing orders as `paid`:\n\n```sql\nALTER TABLE orders\n  ADD status order_status\n  NOT NULL DEFAULT \'pending\';\nUPDATE orders SET status = \'paid\';\n```\n\nNext I need to apply it to your local database.', 2, { provider: 'codex', runId: 'run-status' }),
      ],
    }),
    chat({
      id: 'chat-index', projectId: 'demo-api', taskId: 'task-index', provider: 'codex', lastRun: { id: 'run-index', provider: 'codex', status: 'complete' },
      messages: [message('user', 'Add an index for orders by customer.', 2900), message('assistant', 'Added the index and a migration for it. Merged.', 2890, { provider: 'codex' })],
    }),
    chat({
      id: 'chat-docs', projectId: 'demo-docs', provider: 'gemini', lastRun: { id: 'run-docs', provider: 'gemini', status: 'complete' },
      messages: [
        message('user', 'Write a getting-started page for the API.', 2880),
        message('assistant', 'Added `docs/getting-started.md`: creating a key, sending it as a bearer token, and a first `curl` request. It’s linked from the sidebar under **Guides**.', 2874, { provider: 'gemini' }),
      ],
    }),
  ];
  const chatOf = (cid: string) => chats.find(item => item.id === cid) || fail('That conversation isn’t in the demo.', 404);
  const mainChat = (projectId: string) => chats.find(item => item.projectId === projectId && !item.taskId)!;

  // ---- Tasks, each in its own copy.
  const tasks: any[] = [
    { id: 'task-rounding', projectId: 'demo-storefront', title: 'Fix rounding in cart totals', status: 'complete', provider: 'codex', model: 'gpt-6.1-terra', createdAt: at(52), startedAt: at(52), endedAt: at(41), files: ['src/cart/totals.ts', 'src/cart/totals.test.ts'] },
    { id: 'task-orders', projectId: 'demo-storefront', title: 'Add an order history page', status: 'running', provider: 'gemini', model: 'gemini-4-hydrogen-high', createdAt: at(9), startedAt: at(9), endedAt: null, files: ['src/pages/OrderHistory.tsx'] },
    { id: 'task-lazy', projectId: 'demo-storefront', title: 'Lazy-load product images', status: 'integrated', provider: 'claude', createdAt: at(1600), startedAt: at(1600), endedAt: at(1590), integration: { files: 1 }, files: ['src/pages/Category.tsx'] },
    { id: 'task-index', projectId: 'demo-api', title: 'Add an index for orders by customer', status: 'integrated', provider: 'codex', createdAt: at(2900), startedAt: at(2900), endedAt: at(2890), integration: { files: 2 }, files: ['prisma/schema.prisma'] },
  ];
  const taskOf = (taskId: string) => tasks.find(item => item.id === taskId) || fail('That task isn’t in the demo.', 404);
  const taskView = (task: any) => {
    const own = chats.find(item => item.taskId === task.id);
    const name = WORKSPACES.find(item => item.id === task.projectId)!.name;
    const open = !['integrated', 'kept', 'discarded'].includes(task.status);
    return {
      id: task.id, title: task.title, status: task.status, provider: task.provider, model: task.model || null, folderId: `${task.projectId}-f`, folderName: name, mode: 'worktree',
      worktree: open ? `${HOME}/.codeshi/tasks/${task.id}` : null, hasWorktree: open, conversationId: own?.id || null, createdAt: task.createdAt, startedAt: task.startedAt,
      runningStartedAt: task.status === 'running' ? task.startedAt : null, endedAt: task.endedAt, integration: task.integration || null, reason: null,
      approvals: own?.pendingApprovals.length || 0, questions: 0, closed: Boolean(task.closed), execution: { taskId: task.id, revision: 1 },
    };
  };

  // ---- A run: what the agent is doing, and its reply when it's done. In the demo the reply says that nothing ran.
  const demoReply = (c: Chat) => `This is the demo, so nothing ran. Connected to Codeshi on your computer, ${AGENT[c.provider] || 'the agent'} would work on this in **${WORKSPACES.find(item => item.id === c.projectId)!.name}**: you’d see each step here, approve commands and file changes when it asks, and review the result before anything is merged.`;
  function end(c: Chat, status: string) {
    if (c.activeRun) c.lastRun = { id: c.activeRun.id, provider: c.activeRun.provider, status, errorCategory: status === 'interrupted' ? 'interrupted' : null };
    c.activeRun = null; c.step = null; c.steps = undefined; c.pendingApprovals = []; c.status = status;
    const task = c.taskId ? tasks.find(item => item.id === c.taskId) : null;
    if (task && task.status === 'running') {
      task.status = status === 'interrupted' ? 'stopped' : 'complete'; task.endedAt = new Date().toISOString();
      for (const card of boards[task.projectId]?.cards || []) if (card.taskId === task.id) card.column = 'review';
    }
    if (!c.queuePaused && status !== 'interrupted') {
      const next = c.queue.shift();
      if (next) later(600, () => { if (next.provider) c.provider = next.provider; run(c, next.text); });
    }
  }
  function run(c: Chat, text: string, reply = demoReply(c), ms = 2600) {
    const runId = id('run');
    c.messages.push(message('user', text, 0, { runId }));
    c.activeRun = { id: runId, provider: c.provider, startedAt: new Date().toISOString() }; c.status = 'running';
    c.step = { runId, text: 'Reading the workspace' };
    later(ms, () => { if (c.activeRun?.id !== runId) return; c.messages.push(message('assistant', reply, 0, { provider: c.provider, runId })); end(c, 'complete'); });
  }
  // The runs already working change step every few seconds, so the demo looks alive.
  const ticker = setInterval(() => {
    let moved = false;
    for (const c of chats) if (c.activeRun && c.steps?.length && !c.pendingApprovals.length) { c.steps.push(c.steps.shift()!); c.step = { runId: c.activeRun.id, text: c.steps[0] }; moved = true; }
    if (moved) changed();
  }, 5000);

  // ---- The Plan.
  const card = (fields: any) => ({ notes: '', checks: [], agent: null, auto: false, dependsOn: [], draft: null, closed: false, commentCount: 0, revision: 1, result: null, role: 'builder', folderId: null, comments: [], ...fields });
  const boards: Record<string, { cards: any[]; schedules: any[] }> = {
    'demo-storefront': {
      cards: [
        card({ id: 'card-gift', title: 'Gift cards at checkout', notes: 'Let customers pay part of an order with a gift card balance.', column: 'backlog' }),
        card({ id: 'card-dark', title: 'Dark mode for the account pages', column: 'backlog', agent: { provider: 'claude' } }),
        card({ id: 'card-delivery', title: 'Delivery estimates on product pages', column: 'ready', agent: { provider: 'codex' }, notes: 'Use the shipping zones API.', checks: [{ text: 'Shows a range, not a single day', done: false }, { text: 'Falls back when the API is slow', done: false }] }),
        card({ id: 'card-saved', title: 'Save the cart for later', column: 'ready', agent: { provider: 'gemini' } }),
        card({ id: 'card-orders', title: 'Add an order history page', column: 'doing', agent: { provider: 'gemini' }, taskId: 'task-orders' }),
        card({ id: 'card-rounding', title: 'Fix rounding in cart totals', column: 'review', agent: { provider: 'codex' }, taskId: 'task-rounding', result: { summary: 'Totals are whole cents end to end, with 2 new tests.' }, comments: [{ id: 'cm1', text: 'Check the discount rounding too.', by: { kind: 'you' }, at: at(50) }] }),
        card({ id: 'card-lazy', title: 'Lazy-load product images', column: 'done', agent: { provider: 'claude' }, taskId: 'task-lazy', result: { summary: 'Images after the first row load as you scroll. Lighthouse went from 61 to 89.' } }),
      ],
      schedules: [{ id: 'schedule-deps', title: 'Check dependencies for security updates', target: { kind: 'prompt', text: 'Check our dependencies for security updates and list what needs upgrading.' }, when: { kind: 'weekdays', time: '08:00' }, paused: false, nextAt: nextWeekday(8) }],
    },
    'demo-api': { cards: [card({ id: 'card-refunds', title: 'Refunds endpoint', column: 'backlog', agent: { provider: 'codex' } })], schedules: [] },
    'demo-docs': { cards: [], schedules: [] },
  };
  const boardOf = (projectId: string) => boards[projectId] || fail('That workspace isn’t in the demo.', 404);
  const cardOf = (projectId: string, cardId: string) => boardOf(projectId).cards.find(item => item.id === cardId) || fail('That card isn’t in the demo.', 404);
  const cardView = (item: any) => {
    const task = item.taskId ? tasks.find(other => other.id === item.taskId) : null;
    const { comments, taskId, ...rest } = item;
    return { ...rest, commentCount: comments.length, taskState: task ? { ...taskView(task) } : null };
  };
  // Running a card starts a task, which "finishes" with the demo's reply a few seconds later.
  function startCard(projectId: string, item: any) {
    const provider = item.agent?.provider || 'claude', taskId = id('task');
    tasks.push({ id: taskId, projectId, title: item.title, status: 'running', provider, createdAt: at(0), startedAt: at(0), endedAt: null, files: ['src/App.tsx'] });
    const c = chat({ id: id('chat'), projectId, taskId, provider });
    chats.push(c); item.taskId = taskId; item.column = 'doing';
    run(c, [item.title, item.notes].filter(Boolean).join('\n\n'), undefined, 7000);
  }

  // ---- Git.
  const change = (path: string, code: string, added: number, removed: number) => ({ path, code, staged: code[0] !== ' ' && code[0] !== '?', added, removed });
  const commit = (hash: string, subject: string, author: string, minutesAgo: number) => ({ hash: hash.padEnd(40, '0'), shortHash: hash, subject, author, date: at(minutesAgo), url: null });
  const repos: Record<string, any> = {
    'demo-storefront': {
      branch: 'feature/promo-codes',
      changes: [change('src/checkout/PromoCode.tsx', 'A ', 18, 0), change('src/checkout/OrderSummary.tsx', ' M', 11, 2), change('src/api/promos.ts', ' M', 4, 1)],
      commits: [commit('8c41e2a', 'Lazy-load product images below the fold', 'Sam Rivera', 1550), commit('a17f03d', 'Show the cart count in the header badge', 'Sam Rivera', 1800), commit('5d2b9c0', 'Move payment calls into src/api', 'Ana Okafor', 2900), commit('e90c4b1', 'Add vitest and the first cart tests', 'Ana Okafor', 4400)],
    },
    'demo-api': {
      branch: 'main',
      changes: [change('prisma/schema.prisma', ' M', 8, 0), change('prisma/migrations/20261130_add_order_status/migration.sql', '??', 4, 0)],
      commits: [commit('3b8d1f7', 'Add an index for orders by customer', 'Ana Okafor', 2890), commit('c02e9aa', 'Return 410 for expired promo codes', 'Sam Rivera', 4300)],
    },
    'demo-docs': { branch: 'main', changes: [], commits: [commit('77e1c3d', 'Add the getting-started guide', 'Sam Rivera', 2874)] },
  };
  const repoView = (projectId: string) => {
    const repo = repos[projectId], name = WORKSPACES.find(item => item.id === projectId)!.name;
    return {
      folderId: `${projectId}-f`, name, alias: name, available: true, branch: repo.branch, githubURL: null, changes: repo.changes, totalChanges: repo.changes.length, changesClipped: false,
      stagedPaths: repo.changes.filter((item: any) => item.staged).map((item: any) => item.path), commits: repo.commits, error: null, committer: { name: 'Sam Rivera', email: 'sam@example.com' },
    };
  };

  // ---- Run commands, terminals and the Timeline.
  const commands: Record<string, { list: any[]; sessions: Record<string, any> }> = {
    'demo-storefront': {
      list: [{ id: 'cmd-dev', name: 'Dev server', command: 'npm run dev', key: 'dev' }, { id: 'cmd-test', name: 'Tests', command: 'npm test', test: true, key: 'test' }, { id: 'cmd-build', name: 'Build', command: 'npm run build', key: 'build' }],
      sessions: {
        'cmd-dev': { status: 'running', startedAt: at(48), endedAt: null, exitCode: null, output: COMMAND_OUTPUT.dev, urls: ['http://localhost:5173/'] },
        'cmd-test': { status: 'exited', startedAt: at(5), endedAt: at(5), exitCode: 0, output: COMMAND_OUTPUT.test },
      },
    },
    'demo-api': { list: [{ id: 'cmd-api', name: 'API server', command: 'npm run dev', key: 'api' }], sessions: { 'cmd-api': { status: 'running', startedAt: at(120), endedAt: null, exitCode: null, output: '> api-server@1.4.0 dev\n> tsx watch src/server.ts\n\nListening on http://localhost:4000\n', urls: ['http://localhost:4000/'] } } },
    'demo-docs': { list: [], sessions: {} },
  };
  const terminals: Record<string, { sessions: any[]; cli: any | null; buffers: Record<string, string> }> = {};
  const terminalsOf = (projectId: string) => {
    if (terminals[projectId]) return terminals[projectId];
    boardOf(projectId);
    const main = projectId === 'demo-storefront';
    const base = { folderId: `${projectId}-f`, folderName: WORKSPACES.find(item => item.id === projectId)!.name, cols: 50, rows: 30, startedAt: at(40) };
    terminals[projectId] = main
      ? { sessions: [{ id: 'term-1', kind: 'shell', ...base, cwd: `${HOME}/storefront`, shell: 'zsh', status: 'running' }], cli: { id: 'cli-1', kind: 'cli', ...base, status: 'running' }, buffers: { 'term-1': TERMINAL_OUTPUT, 'cli-1': CLI_OUTPUT } }
      : { sessions: [], cli: null, buffers: {} };
    return terminals[projectId];
  };
  const typed: Record<string, string> = {};
  function type(projectId: string, sessionId: string, data: string) {
    const place = terminalsOf(projectId), session = [...place.sessions, place.cli].find(item => item?.id === sessionId) || fail('That terminal ended.', 404);
    const prompt = session.kind === 'cli' ? CLI_PROMPT : SHELL_PROMPT;
    let out = '';
    for (const char of data.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').replace(/\x1b./g, '')) {
      if (char === '\r') { out += (typed[sessionId] ? `\r\n${NOTHING_RUNS}\r\n` : '') + prompt; typed[sessionId] = ''; }
      else if (char === '\x03') { out += '^C' + prompt; typed[sessionId] = ''; }
      else if (char === '\x7f') { if (typed[sessionId]) { typed[sessionId] = typed[sessionId].slice(0, -1); out += '\b \b'; } }
      else if (char >= ' ') { typed[sessionId] = (typed[sessionId] || '') + char; out += char; }
    }
    place.buffers[sessionId] += out;
  }
  const timeline: Record<string, any[]> = {
    'demo-storefront': [
      { id: 'run-promo', kind: 'run', runId: 'run-promo', provider: 'claude', prompt: 'Add promo codes to checkout. Check them with the /promos/check endpoint and show the discount in the order summary.', at: at(6), status: 'running', files: 3, paths: ['src/checkout/PromoCode.tsx', 'src/checkout/OrderSummary.tsx', 'src/api/promos.ts'] },
      { id: 'commit-8c41e2a', kind: 'commit', subject: 'Lazy-load product images below the fold', shortHash: '8c41e2a', folder: 'storefront', at: at(1550) },
      { id: 'run-lazy', kind: 'run', runId: 'run-lazy', provider: 'claude', prompt: 'Product images load slowly on the category pages. Can you lazy-load the ones below the fold?', at: at(1560), status: 'complete', files: 1, paths: ['src/pages/Category.tsx'] },
      { id: 'commit-a17f03d', kind: 'commit', subject: 'Show the cart count in the header badge', shortHash: 'a17f03d', folder: 'storefront', at: at(1800) },
    ],
    'demo-api': [{ id: 'run-status', kind: 'run', runId: 'run-status', provider: 'codex', prompt: 'Add a status to orders: pending, paid, shipped or refunded.', at: at(3), status: 'running', files: 2, paths: ['prisma/schema.prisma'] }],
    'demo-docs': [{ id: 'run-docs', kind: 'run', runId: 'run-docs', provider: 'gemini', prompt: 'Write a getting-started page for the API.', at: at(2880), status: 'complete', files: 1, paths: ['docs/getting-started.md'] }],
  };

  // ---- Everything else that can change.
  const memory = clone(MEMORY) as Record<string, any[]>;
  const suggestions: Record<string, any[]> = { 'demo-storefront': [{ key: 'run-tests', kind: 'convention', text: 'Run npm test before committing; there’s no hook that does it.' }], 'demo-api': [], 'demo-docs': [] };
  const rules: Record<string, any[]> = {
    'demo-storefront': [{ id: 'rule-test', label: 'npm test', scope: 'This workspace', provider: 'Claude' }, { id: 'rule-build', label: 'npm run build', scope: 'This workspace', provider: 'Codex' }],
    'demo-api': [], 'demo-docs': [],
  };
  const settings = { preferences: clone(PREFERENCES), notifications: clone(NOTIFICATIONS), handoff: clone(HANDOFF) };
  let keepAwake = true;
  const attachments: Record<string, { name: string; data: string }> = {};

  // ---- What the computer would say.
  const projects = () => WORKSPACES.map(ws => {
    const own = chats.filter(item => item.projectId === ws.id), main = mainChat(ws.id);
    const working = tasks.some(task => task.projectId === ws.id && task.status === 'running');
    return {
      id: ws.id, name: ws.name, path: `${HOME}/${ws.name}`, folders: [folder(ws.id)], conversationId: main.id, available: true, updatedAt: at(1),
      runningConversationId: main.activeRun ? main.id : working ? 'parallel-task' : null, pendingApprovals: own.reduce((sum, item) => sum + item.pendingApprovals.length, 0),
    };
  });
  const needs = () => {
    const out: any[] = [];
    for (const c of chats) for (const ask of c.pendingApprovals) {
      out.push({ id: `need-${ask.id}`, kind: 'approval', projectId: c.projectId, workspace: WORKSPACES.find(item => item.id === c.projectId)!.name, taskId: c.taskId, title: c.taskId ? taskOf(c.taskId).title : 'Workspace chat', detail: `${AGENT[c.provider]} wants to run ${ask.command}` });
    }
    for (const task of tasks) if (task.status === 'complete') {
      out.push({ id: `need-${task.id}`, kind: 'review', projectId: task.projectId, workspace: WORKSPACES.find(item => item.id === task.projectId)!.name, taskId: task.id, title: task.title, detail: `${task.files.length} file${task.files.length === 1 ? '' : 's'} ready to merge · tests passed` });
    }
    return out;
  };
  const conversation = (c: Chat, tail: number) => {
    const shown = c.messages.slice(-tail);
    return {
      id: c.id, title: c.messages[0]?.text.slice(0, 60) || '', status: c.status, provider: c.provider, model: c.model, effort: null, mode: c.mode, approvalPolicy: c.approvalPolicy,
      models: { [c.provider]: c.model }, efforts: {}, routing: c.routing ?? null, pendingApprovals: c.pendingApprovals, canAddToRun: Boolean(c.activeRun), queue: c.queue, queuePaused: c.queuePaused ?? null,
      handoffOffer: null, retryOffer: null, resume: null, limitSwitching: null, parallelTasks: c.taskId ? [] : tasks.filter(task => task.projectId === c.projectId && task.status !== 'discarded').map(taskView),
      task: c.taskId ? taskView(taskOf(c.taskId)) : null, cursor: c.messages.length, executionRevision: 0, execution: { defaults: { revision: 0 } }, activeRun: c.activeRun,
      lastRun: c.lastRun, delta: false, earlier: c.messages.length - shown.length, step: c.step, messages: shown, plans: [],
    };
  };
  const preview = (projectId: string, path: string) => {
    if (path === IMAGE.path) return { name: path.split('/').pop(), mime: IMAGE.mime, kind: 'image', bytes: Math.round(IMAGE.data.length * 0.75), folderId: `${projectId}-f`, path, data: IMAGE.data };
    const text = FILES[`${projectId}:${path}`] ?? `// ${path}\n// A sample file in the Codeshi demo.\n`;
    return { name: path.split('/').pop(), mime: 'text/plain', kind: 'text', bytes: text.length, folderId: `${projectId}-f`, path, text, editable: false };
  };
  const review = (task: any) => ({
    files: task.files.map((path: string) => {
      const diff = DIFFS[`${task.projectId}:${path}`] || `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1,3 +1,4 @@\n // ${path}\n+// Changed by ${AGENT[task.provider]} in the demo.\n`;
      const added = (diff.match(/^\+(?!\+\+)/gm) || []).length, removed = (diff.match(/^-(?!--)/gm) || []).length;
      return { path, change: diff.includes('new file mode') ? 'add' : 'update', added, removed, status: 'clean', kind: 'lines', diff };
    }),
    digest: `demo-${task.id}`, conflicts: 0, check: { status: 'passed', command: 'npm test', exitCode: 0, output: 'Test Files  3 passed (3)\n     Tests  10 passed (10)' }, canCheck: true, testCommand: 'npm test', testing: false,
    folder: WORKSPACES.find(item => item.id === task.projectId)!.name, resolve: { can: false }, task: taskView(task),
  });

  function get(path: string, q: URLSearchParams, projectId: string) {
    if (path === '/api/projects') return projects();
    if (path === '/api/needs-you') { const items = needs(); return { at: at(0), total: items.length, items }; }
    if (path === '/api/status') return { providers: Object.fromEntries(Object.keys(AGENT).map(key => [key, { available: true, installed: true }])) };
    const provider = path.match(/^\/api\/providers\/(claude|codex|gemini)\/(account|usage|models)$/);
    if (provider) {
      const [, name, what] = provider;
      if (what === 'account') return { installed: true, available: true, authenticated: true, billingSource: 'subscription' };
      if (what === 'usage') return { provider: name, available: true, checkedAt: at(0), windows: [{ id: 'five_hour', label: '5-hour', usedPercent: USAGE[name][0], resetsAt: at(-140) }, { id: 'seven_day', label: 'Weekly', usedPercent: USAGE[name][1], resetsAt: at(-3 * 1440) }] };
      return { models: MODELS[name], source: 'demo' };
    }
    if (path === '/api/computer') {
      const running = chats.some(item => item.activeRun);
      return { name: 'MacBook Pro', platform: 'darwin', version: '1.3.0', uptime: Math.round(273_600 + (Date.now() - start) / 1000), codeshiSince: at(300), battery: { percent: 86, charging: false, charged: false, plugged: true }, keepAwake: { supported: true, enabled: keepAwake, active: keepAwake && running } };
    }
    if (path === '/api/keep-awake') return { supported: true, enabled: keepAwake, active: keepAwake };
    if (path === '/api/activity') return activity(q.get('workspace'));
    if (path === '/api/preferences') return settings.preferences;
    if (path === '/api/notifications') return settings.notifications;
    if (path === '/api/handoff-preferences') return settings.handoff;
    if (path === '/api/tasks' && q.get('all') === '1') return { tasks: tasks.map(task => ({ ...taskView(task), projectId: task.projectId, workspaceName: WORKSPACES.find(item => item.id === task.projectId)?.name || '' })) };
    boardOf(projectId);
    if (path === '/api/conversation') {
      const taskId = q.get('task'), c = taskId ? chats.find(item => item.taskId === taskId) || fail('That task isn’t in the demo.', 404) : mainChat(projectId);
      return conversation(c, Math.min(Math.max(Number(q.get('tail')) || 40, 1), 100));
    }
    if (path === '/api/tasks') return { tasks: tasks.filter(task => task.projectId === projectId).map(taskView) };
    if (path === '/api/board') {
      const board = boardOf(projectId);
      return { cards: board.cards.map(cardView), closed: false, chat: null, schedules: board.schedules, runs: [], taskLimits: LIMITS, suggest: null, splits: [], revision: 1, access: { mode: 'edit', approvalPolicy: 'ask' }, folders: [{ id: `${projectId}-f`, name: folder(projectId).name }] };
    }
    const cardRead = path.match(/^\/api\/board\/cards\/([\w-]+)\/(answer|comments)$/);
    if (cardRead) { const item = cardOf(projectId, cardRead[1]); return cardRead[2] === 'answer' ? { text: item.result?.summary || '' } : { comments: item.comments }; }
    if (path === '/api/git') return { checkedAt: at(0), repositories: [repoView(projectId)] };
    if (path === '/api/git/diff') {
      const file = q.get('path') || '', diff = DIFFS[`${projectId}:${file}`] || `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1,2 +1,3 @@\n // ${file}\n+// A sample change in the Codeshi demo.\n`;
      return { folderId: q.get('folderId'), path: file, code: ' M', diff, truncated: false };
    }
    if (path === '/api/files') {
      const dir = (q.get('path') || '').replace(/\/$/, ''), list = TREES[projectId]?.[dir] || [];
      return { folderId: q.get('folderId'), path: dir, entries: list.map(name => ({ name: name.replace(/\/$/, ''), path: [dir, name.replace(/\/$/, '')].filter(Boolean).join('/'), kind: name.endsWith('/') ? 'directory' : 'file' })), nextOffset: null };
    }
    if (path === '/api/files/preview') return preview(projectId, q.get('path') || '');
    if (path === '/api/attachments/preview') {
      const file = attachments[q.get('id') || ''] || fail('That photo isn’t here any more.', 404);
      return { name: file.name, kind: 'image', mime: /\.png$/i.test(file.name) ? 'image/png' : 'image/jpeg', data: file.data };
    }
    if (path === '/api/commands') {
      const place = commands[projectId], wanted = q.get('output');
      return { commands: place.list, sessions: Object.fromEntries(Object.entries(place.sessions).map(([key, session]) => [key, key === wanted ? session : { ...session, output: undefined }])) };
    }
    if (path === '/api/checkpoints') return { entries: timeline[projectId] };
    if (path === '/api/memory') return { entries: memory[projectId].map(entry => ({ status: 'active', ...entry })), suggestions: suggestions[projectId], limit: 200 };
    if (path === '/api/skills') return { dirs: [], enabled: projectId === 'demo-storefront' ? ['frontend-implementation', 'test-authoring'] : ['api-contracts'], available: SKILLS };
    if (path === '/api/budget') return { policy: LIMITS, defaults: LIMITS, quota: {} };
    if (path === '/api/permissions') return { rules: rules[projectId] };
    if (path === '/api/terminal') { const place = terminalsOf(projectId); return { sessions: place.sessions, shell: 'zsh', cli: place.cli, cliAvailable: true }; }
    if (path === '/api/terminal/output') {
      const place = terminalsOf(projectId), sessionId = q.get('id') || '', session = [...place.sessions, place.cli].find(item => item?.id === sessionId) || fail('That terminal ended.', 404);
      const buffer = place.buffers[sessionId] || '', since = q.has('since') ? Number(q.get('since')) : NaN, known = Number.isSafeInteger(since) && since >= 0 && since <= buffer.length;
      return { reset: !known, data: known ? buffer.slice(since) : buffer, offset: buffer.length, session };
    }
    const extra = extras.get(path, q, projectId);
    if (extra !== undefined) return extra;
    return fail('This isn’t in the demo. Connect to Codeshi on your computer to use it.', 404);
  }

  function post(path: string, q: URLSearchParams, projectId: string, body: any) {
    if (path === '/api/keep-awake') { keepAwake = body.enabled === true; return { supported: true, enabled: keepAwake, active: keepAwake }; }
    if (path === '/api/preferences') return merge(settings.preferences, body);
    if (path === '/api/notifications') return merge(settings.notifications, body);
    if (path === '/api/handoff-preferences') return merge(settings.handoff, body);
    boardOf(projectId);
    const talk = path.match(/^\/api\/conversations\/([\w-]+)\/([\w-]+)$/);
    if (talk) {
      const c = chatOf(talk[1]), action = talk[2];
      if (action === 'messages' || action === 'continue') {
        if (c.activeRun) return fail('A run is working. Your message waits in the queue instead.', 409);
        if (body.provider) c.provider = body.provider;
        if (action === 'continue') { run(c, 'Continue where you stopped.'); return {}; }
        run(c, String(body.text || ''));
        const sent = c.messages.at(-1)!, ids: string[] = Array.isArray(body.attachments) ? body.attachments : [];
        if (ids.length) sent.attachments = ids.filter(key => attachments[key]).map(key => ({ id: key, name: attachments[key].name }));
        return { accepted: true };
      }
      if (action === 'queue') {
        if (body.action === 'add') {
          c.queue.push({ id: id('queued'), text: String(body.text || ''), provider: body.provider || c.provider, model: body.model || null, effort: body.effort || null, mode: body.mode || c.mode, approvalPolicy: body.approvalPolicy || c.approvalPolicy, ...(body.routing ? { routing: body.routing } : {}), createdAt: new Date().toISOString() });
        } else if (body.action === 'update') {
          const item = c.queue.find(entry => entry.id === body.id) || fail('This queued prompt has already started or been removed.', 409);
          if (typeof body.text === 'string' && body.text.trim()) item.text = body.text.trim();
          if (typeof body.provider === 'string' && body.provider) { item.provider = body.provider; delete item.routing; }
          if ('model' in body) { item.model = body.model || null; delete item.routing; }
          if ('effort' in body) item.effort = body.effort || null;
        } else if (body.action === 'switch_provider') {
          const item = c.queue.find(entry => entry.id === body.id) || fail('This queued prompt has already started or been removed.', 409);
          item.provider = body.provider; item.model = null; item.effort = null; delete item.routing;
          c.queuePaused = null;
        } else if (body.action === 'move') {
          const idx = c.queue.findIndex(entry => entry.id === body.id);
          if (idx === -1) fail('This queued prompt has already started or been removed.', 409);
          const target = Number(body.index);
          if (Number.isInteger(target) && target >= 0 && target < c.queue.length) {
            const [item] = c.queue.splice(idx, 1);
            c.queue.splice(target, 0, item);
          }
        } else if (body.action === 'pause') {
          c.queuePaused = { reason: 'You paused the queue.', at: new Date().toISOString() };
        } else if (body.action === 'resume') {
          c.queuePaused = null;
          if (!c.activeRun && c.queue.length) {
            const next = c.queue.shift();
            if (next) later(100, () => { if (next.provider) c.provider = next.provider; run(c, next.text); });
          }
        } else if (body.action === 'remove') c.queue = c.queue.filter(item => item.id !== body.id);
        else if (body.action === 'clear') c.queue = [];
        return { queue: c.queue, queuePaused: c.queuePaused ?? null };
      }
      if (action === 'steer') {
        if (!c.activeRun) { c.queue.push({ id: id('queued'), text: String(body.text || ''), provider: c.provider, mode: c.mode, approvalPolicy: c.approvalPolicy }); return { added: false }; }
        c.messages.push(message('user', String(body.text || ''), 0, { runId: c.activeRun.id }));
        return { added: true };
      }
      if (action === 'stop') {
        if (c.activeRun) { c.messages.push(message('error', 'Stopped by you.', 0)); c.queue = []; end(c, 'interrupted'); }
        return {};
      }
      if (action === 'provider') { for (const key of ['provider', 'mode', 'approvalPolicy'] as const) if (typeof body[key] === 'string') c[key] = body[key]; c.model = body.model || ''; return {}; }
      if (action === 'routing') { c.routing = body.mode ? { mode: body.mode, allowApi: body.allowApi === true } : null; return { routing: c.routing }; }
      if (action === 'approval') {
        const ask = c.pendingApprovals.find(item => item.id === body.approvalId) || fail('That request was already answered.', 409);
        c.pendingApprovals = c.pendingApprovals.filter(item => item !== ask);
        if (body.remember === 'workspace') rules[c.projectId].push({ id: id('rule'), label: ask.scope?.label || ask.command, scope: 'This workspace', provider: AGENT[c.provider] });
        const runId = c.activeRun?.id;
        if (body.allow) {
          c.step = runId ? { runId, text: `$ ${ask.command}` } : null;
          later(2800, () => {
            if (!c.activeRun || c.activeRun.id !== runId) return;
            c.messages.push(message('assistant', ask.id === 'ap-migrate' ? 'Applied `20261130_add_order_status`. The 1,284 existing orders are now `paid`, and new ones start as `pending`.\n\n`npm test` passes: **112 tests**.' : 'Done. (In the demo, nothing really ran.)', 0, { provider: c.provider, runId }));
            end(c, 'complete');
          });
        } else {
          c.messages.push(message('assistant', ask.id === 'ap-migrate' ? 'Okay, I didn’t run it. The migration is ready in `prisma/migrations/20261130_add_order_status/`, so you can apply it yourself with `npx prisma migrate dev` when you’re ready.' : 'Okay, I didn’t run it.', 0, { provider: c.provider, runId }));
          end(c, 'complete');
        }
        return {};
      }
      if (action === 'memory') {
        const list = memory[c.projectId];
        if (body.action === 'add') { list.push({ id: id('memory'), kind: body.kind || 'convention', text: String(body.text || '') }); if (body.suggestion) suggestions[c.projectId] = suggestions[c.projectId].filter(item => item.key !== body.suggestion); }
        else if (body.action === 'retire' || body.action === 'remove') memory[c.projectId] = list.filter(item => item.id !== body.id);
        else if (body.action === 'dismiss') suggestions[c.projectId] = suggestions[c.projectId].filter(item => item.key !== body.key);
        return {};
      }
      return {};
    }
    if (path === '/api/attachments') { const key = id('photo'); attachments[key] = { name: String(body.name || 'photo.jpg'), data: String(body.data || '') }; return { id: key, name: attachments[key].name }; }
    if (path === '/api/tasks') {
      const prompt = String(body.prompt || '').trim(), title = String(body.title || prompt.split('\n')[0] || 'New task').slice(0, 80);
      const provider = typeof body.provider === 'string' ? body.provider : 'claude', taskId = id('task');
      const created = { id: taskId, projectId, title, status: 'running', provider, createdAt: at(0), startedAt: at(0), endedAt: null, files: ['src/App.tsx'] };
      tasks.unshift(created);
      const c = chat({ id: id('chat'), projectId, taskId, provider, mode: body.mode || 'edit', approvalPolicy: body.approvalPolicy || 'ask' });
      chats.push(c);
      run(c, prompt || title, undefined, 4500);
      return { task: taskView(created) };
    }
    const taskAction = path.match(/^\/api\/tasks\/([\w-]+)\/(review|check|merge|keep|discard|resolve|start|close)$/);
    if (taskAction) {
      const task = taskOf(taskAction[1]), action = taskAction[2];
      if (action === 'review' || action === 'check') return review(task);
      if (action === 'resolve') return { started: false };
      if (action === 'start') { task.status = 'running'; return {}; }
      if (action === 'close') { task.closed = true; return {}; }
      if (task.status !== 'complete' && task.status !== 'stopped') return fail('This task has nothing to merge.', 409);
      const moved = (to: string) => { for (const item of boardOf(task.projectId).cards) if (item.taskId === task.id) item.column = to; };
      if (action === 'merge') { task.status = 'integrated'; task.integration = { files: task.files.length }; moved('done'); return { merged: task.files.length }; }
      if (action === 'keep') { const branch = `codeshi/${task.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`; task.status = 'kept'; task.integration = { branch }; moved('done'); return { branch }; }
      task.status = 'discarded'; moved('backlog'); return {};
    }
    if (path === '/api/board/cards') {
      const item = card({ id: id('card'), title: String(body.title || 'New card'), notes: body.notes || '', agent: body.agent || null, checks: body.checks || [], column: body.column || 'backlog' });
      boardOf(projectId).cards.push(item); return { card: cardView(item) };
    }
    const cardAction = path.match(/^\/api\/board\/cards\/([\w-]+)\/([\w-]+)$/);
    if (cardAction) {
      const item = cardOf(projectId, cardAction[1]), action = cardAction[2];
      if (action === 'edit') { for (const key of ['title', 'notes', 'agent', 'checks']) if (key in body) item[key] = body[key]; item.revision++; }
      else if (action === 'move') item.column = body.column;
      else if (action === 'remove') boardOf(projectId).cards = boardOf(projectId).cards.filter(other => other !== item);
      else if (action === 'accept') item.column = 'done';
      else if (action === 'send-back') { item.column = 'ready'; item.reason = body.reason || null; }
      else if (action === 'stop') { const c = chats.find(other => other.taskId && other.taskId === item.taskId); if (c?.activeRun) end(c, 'interrupted'); item.column = 'ready'; }
      else if (action === 'comment') item.comments.push({ id: id('comment'), text: String(body.text || ''), by: { kind: 'you' }, at: at(0) });
      return { card: cardView(item) };
    }
    if (path === '/api/board/run') { const board = boardOf(projectId); for (const item of board.cards.filter(other => (body.ids || []).includes(other.id))) startCard(projectId, item); return { started: (body.ids || []).length }; }
    if (path === '/api/board/drafts' || path === '/api/board/stop') return {};
    const schedule = path.match(/^\/api\/board\/schedules\/([\w-]+)\/(pause|resume|run|remove)$/);
    if (schedule) {
      const board = boardOf(projectId), item = board.schedules.find(other => other.id === schedule[1]) || fail('That schedule isn’t in the demo.', 404);
      if (schedule[2] === 'pause' || schedule[2] === 'resume') item.paused = schedule[2] === 'pause';
      else if (schedule[2] === 'remove') board.schedules = board.schedules.filter(other => other !== item);
      else startCard(projectId, card({ id: id('card'), title: item.title, notes: item.target?.text || '', column: 'ready', agent: { provider: 'claude' } }));
      return {};
    }
    if (path === '/api/git/stage' || path === '/api/git/unstage') {
      const repo = repos[projectId], paths: string[] | null = Array.isArray(body.paths) ? body.paths : null;
      for (const item of repo.changes) if (!paths || paths.includes(item.path)) item.staged = path === '/api/git/stage';
      return {};
    }
    if (path === '/api/git/commit') {
      const repo = repos[projectId], expected: string[] = Array.isArray(body.expected) ? body.expected : repo.changes.map((item: any) => item.path);
      const hash = Math.random().toString(16).slice(2, 9), made = commit(hash, String(body.message || '').split('\n')[0], 'Sam Rivera', 0);
      repo.changes = repo.changes.filter((item: any) => !expected.includes(item.path)); repo.commits.unshift(made);
      timeline[projectId].unshift({ id: `commit-${hash}`, kind: 'commit', subject: made.subject, shortHash: hash, folder: WORKSPACES.find(item => item.id === projectId)!.name, at: at(0) });
      return { commit: made };
    }
    if (path === '/api/git/pull-request/preview' || path === '/api/git/pull-request') return fail('The demo doesn’t push anything. Connected to your computer, this pushes the branch and opens a pull request on GitHub.', 409);
    const command = path.match(/^\/api\/commands\/(start|stop|restart)$/);
    if (command) {
      const place = commands[projectId], item = place.list.find(other => other.id === body.id) || fail('That command isn’t in the demo.', 404);
      if (command[1] === 'stop') { place.sessions[item.id] = { ...place.sessions[item.id], status: 'stopped', exitCode: null, endedAt: at(0) }; return {}; }
      place.sessions[item.id] = { status: 'running', startedAt: at(0), endedAt: null, exitCode: null, output: '', urls: [] };
      later(1500, () => {
        const session = place.sessions[item.id]; if (session.status !== 'running') return;
        session.output = COMMAND_OUTPUT[item.key] || `$ ${item.command}\n`;
        if (item.key === 'dev') session.urls = ['http://localhost:5173/']; else if (item.key !== 'api') Object.assign(session, { status: 'exited', exitCode: 0, endedAt: at(0) });
      });
      return {};
    }
    if (path === '/api/checkpoints/preview' || path === '/api/checkpoints/apply') {
      const entry = timeline[projectId].find(item => item.runId === body.target?.id) || fail('That run isn’t in the demo.', 404);
      if (path.endsWith('apply')) { entry.reverted = true; return {}; }
      return { digest: `demo-${entry.id}`, prompt: entry.prompt, files: entry.paths.map((file: string) => ({ folder: folder(projectId).name, path: file, action: (DIFFS[`${projectId}:${file}`] || '').includes('new file mode') ? 'remove' : 'restore', diff: DIFFS[`${projectId}:${file}`] })) };
    }
    if (path === '/api/permissions') { rules[projectId] = body.reset ? [] : rules[projectId].filter(rule => rule.id !== body.revoke); return { rules: rules[projectId] }; }
    if (path === '/api/terminal/start') {
      const place = terminalsOf(projectId), sessionId = id('term'), base = { folderId: `${projectId}-f`, folderName: folder(projectId).name, cols: 50, rows: 30, startedAt: at(0), status: 'running' };
      const session = body.kind === 'cli' ? { id: sessionId, kind: 'cli', ...base } : { id: sessionId, kind: 'shell', ...base, cwd: `${HOME}/${folder(projectId).name}`, shell: 'zsh' };
      if (body.kind === 'cli') place.cli = session; else place.sessions.push(session);
      place.buffers[sessionId] = body.kind === 'cli' ? `\x1b[1mcodeshi\x1b[0m · ${base.folderName}${CLI_PROMPT}` : SHELL_PROMPT.replace(/storefront/, base.folderName).replace(/^\r\n/, '');
      return { session };
    }
    if (path === '/api/terminal/input') { type(projectId, String(body.id || ''), String(body.data || '')); return {}; }
    if (path === '/api/terminal/unlock' || path === '/api/terminal/resize') { const place = terminalsOf(projectId); return { session: [...place.sessions, place.cli].find(item => item?.id === body.id) || null }; }
    if (path === '/api/terminal/stop') {
      const place = terminalsOf(projectId), session = [...place.sessions, place.cli].find(item => item?.id === body.id);
      if (session) session.status = 'exited';
      return { session: null };
    }
    const extra = extras.post(path, q, projectId, body);
    if (extra !== undefined) return extra;
    return fail('This isn’t in the demo. Connect to Codeshi on your computer to use it.', 404);
  }

  // GitHub and Preview (src/demo/preview.ts): a running dev server's address, and photos Point and tell adds.
  const extras = createDemoPreview({
    running: projectId => Object.values(commands[projectId]?.sessions || {}).filter((session: any) => session.status === 'running').flatMap((session: any) => session.urls || []),
    attach: (name, data) => { const key = id('photo'); attachments[key] = { name, data }; return key; },
  });
  return {
    async call(method: 'GET' | 'POST', target: string, body?: unknown) {
      // A short pause, as a request to the computer would take, so screens show their loading states as they really do.
      await new Promise(resolve => setTimeout(resolve, 90));
      const url = new URL(target, 'https://demo.local'), projectId = url.searchParams.get('projectId') || '';
      const value = method === 'GET' ? get(url.pathname, url.searchParams, projectId) : post(url.pathname, url.searchParams, projectId, body ?? {});
      if (method === 'POST') changed();
      return clone(value);
    },
    stop() { clearInterval(ticker); for (const timer of timers) clearTimeout(timer); timers.clear(); },
  };
}

function nextWeekday(hour: number) {
  const next = new Date(); next.setHours(hour, 0, 0, 0);
  if (next <= new Date()) next.setDate(next.getDate() + 1);
  while (next.getDay() === 0 || next.getDay() === 6) next.setDate(next.getDate() + 1);
  return next.toISOString();
}
