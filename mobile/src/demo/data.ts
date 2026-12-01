// The demo's sample content (#207): three made-up workspaces with chats, tasks, a Plan, Git changes, files, a terminal
// and Activity, so someone without Codeshi on a computer, such as App Review, can see what the app does. Nothing here is
// real: the shop, people and numbers are invented, and nothing is sent anywhere. src/demo/server.ts serves it.
import { CHECKOUT_JPEG } from './image';

export const IMAGE = { path: 'docs/checkout-promo.jpg', mime: 'image/jpeg', data: CHECKOUT_JPEG };
export const HOME = '/Users/you/code';

export const WORKSPACES = [
  { id: 'demo-storefront', name: 'storefront' },
  { id: 'demo-api', name: 'api-server' },
  { id: 'demo-docs', name: 'docs-site' },
];

// Files, by workspace, as folder → entries. A folder's path ends with a slash.
export const TREES: Record<string, Record<string, string[]>> = {
  'demo-storefront': {
    '': ['docs/', 'public/', 'src/', 'package.json', 'README.md', 'tsconfig.json', 'vite.config.ts'],
    docs: ['architecture.md', 'checkout-promo.jpg'],
    public: ['favicon.svg', 'robots.txt'],
    src: ['api/', 'cart/', 'checkout/', 'pages/', 'App.tsx', 'main.tsx'],
    'src/api': ['client.ts', 'payments.ts', 'promos.ts'],
    'src/cart': ['CartBadge.tsx', 'totals.test.ts', 'totals.ts'],
    'src/checkout': ['Checkout.tsx', 'OrderSummary.tsx', 'PromoCode.tsx'],
    'src/pages': ['Account.tsx', 'Category.tsx', 'Home.tsx', 'OrderHistory.tsx'],
  },
  'demo-api': {
    '': ['prisma/', 'src/', 'test/', 'package.json', 'README.md'],
    prisma: ['migrations/', 'schema.prisma'],
    'prisma/migrations': ['20261130_add_order_status/'],
    'prisma/migrations/20261130_add_order_status': ['migration.sql'],
    src: ['routes/', 'server.ts'],
    'src/routes': ['orders.ts', 'promos.ts'],
    test: ['orders.test.ts'],
  },
  'demo-docs': {
    '': ['docs/', 'package.json', 'README.md'],
    docs: ['authentication.md', 'getting-started.md', 'webhooks.md'],
  },
};

export const FILES: Record<string, string> = {
  'demo-storefront:package.json': `{
  "name": "storefront",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "vite",
    "build": "tsc && vite build",
    "test": "vitest run"
  },
  "dependencies": {
    "react": "^19.2.0",
    "react-dom": "^19.2.0",
    "react-router": "^7.9.0"
  },
  "devDependencies": {
    "typescript": "^5.9.0",
    "vite": "^7.1.0",
    "vitest": "^3.2.0"
  }
}
`,
  'demo-storefront:README.md': `# Lark & Pine storefront

The shop's web front end: product pages, the cart and checkout.

- \`npm run dev\` starts it at http://localhost:5173
- \`npm test\` runs the tests
- Prices are integers in cents everywhere; format them only in the UI.
`,
  'demo-storefront:src/checkout/PromoCode.tsx': `import { useState } from 'react';
import { checkPromo, type Promo } from '../api/promos';

// A promo code field for checkout. The code is checked on the server, never trusted from the page.
export function PromoCode({ subtotal, onApply }: { subtotal: number; onApply(promo: Promo | null): void }) {
  const [code, setCode] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);

  async function apply() {
    setBusy(true); setProblem('');
    try {
      const promo = await checkPromo(code.trim(), subtotal);
      onApply(promo);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'That code didn’t work.');
      onApply(null);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="promo">
      <input value={code} onChange={event => setCode(event.target.value.toUpperCase())} placeholder="Promo code" aria-label="Promo code" />
      <button onClick={apply} disabled={!code.trim() || busy}>Apply</button>
      {problem ? <p role="alert">{problem}</p> : null}
    </div>
  );
}
`,
  'demo-storefront:src/checkout/OrderSummary.tsx': `import { useState } from 'react';
import type { Promo } from '../api/promos';
import { formatPrice, subtotal } from '../cart/totals';
import { PromoCode } from './PromoCode';

export function OrderSummary({ items }: { items: CartItem[] }) {
  const [promo, setPromo] = useState<Promo | null>(null);
  const before = subtotal(items);
  const discount = promo ? promo.discount : 0;
  return (
    <section aria-label="Order summary">
      {items.map(item => <Line key={item.id} item={item} />)}
      <PromoCode subtotal={before} onApply={setPromo} />
      <Row label="Subtotal" value={formatPrice(before)} />
      {promo ? <Row label={\`Promo \${promo.code} (\${promo.percent}% off)\`} value={\`−\${formatPrice(discount)}\`} /> : null}
      <Row label="Total" value={formatPrice(before - discount)} strong />
    </section>
  );
}
`,
  'demo-storefront:src/api/promos.ts': `import { client } from './client';

export type Promo = { code: string; percent: number; discount: number };

// Checks a promo code against the cart's subtotal, in cents. The server decides the discount.
export async function checkPromo(code: string, subtotal: number): Promise<Promo> {
  const response = await client.post('/promos/check', { code, subtotal });
  if (response.status === 404) throw new Error('That code isn’t valid.');
  if (response.status === 410) throw new Error('That code has expired.');
  return response.json();
}
`,
  'demo-storefront:src/cart/totals.ts': `// Prices are whole cents, so totals never pick up floating-point drift.
export type CartItem = { id: string; price: number; quantity: number };

export function subtotal(items: CartItem[]): number {
  return items.reduce((sum, item) => sum + item.price * item.quantity, 0);
}

export function applyDiscount(cents: number, percent: number): number {
  return cents - Math.round((cents * percent) / 100);
}

export function formatPrice(cents: number): string {
  return \`$\${(cents / 100).toFixed(2)}\`;
}
`,
  'demo-storefront:src/cart/totals.test.ts': `import { describe, expect, test } from 'vitest';
import { applyDiscount, formatPrice, subtotal } from './totals';

describe('totals', () => {
  test('three items at $19.99 come to $59.97', () => {
    expect(formatPrice(subtotal([{ id: 'a', price: 1999, quantity: 3 }]))).toBe('$59.97');
  });
  test('a 15% discount rounds to the nearest cent', () => {
    expect(applyDiscount(1999, 15)).toBe(1699);
  });
});
`,
  'demo-storefront:docs/architecture.md': `# How the storefront is built

- **React + Vite**, routed with React Router.
- **src/api** talks to the api-server; nothing else calls \`fetch\` directly.
- **src/cart** keeps prices in cents.
- **src/checkout** is the payment step: the card form, promo codes and the order summary.
`,
  'demo-api:prisma/migrations/20261130_add_order_status/migration.sql': `-- Orders get a status. Existing orders were all paid, so they're backfilled as paid.
CREATE TYPE "OrderStatus" AS ENUM ('pending', 'paid', 'shipped', 'refunded');
ALTER TABLE "Order" ADD COLUMN "status" "OrderStatus" NOT NULL DEFAULT 'pending';
UPDATE "Order" SET "status" = 'paid';
`,
  'demo-api:README.md': `# api-server

The shop's API: orders, payments and promo codes. \`npm run dev\` starts it on port 4000.
`,
  'demo-docs:docs/getting-started.md': `# Getting started

1. Create an API key in the dashboard.
2. Send it as a bearer token.
3. Make your first request:

\`\`\`sh
curl https://api.example.com/v1/orders -H "Authorization: Bearer $API_KEY"
\`\`\`
`,
};

// Unified diffs, by workspace and path, for Changes, Review and merge, and Timeline.
export const DIFFS: Record<string, string> = {
  'demo-storefront:src/checkout/PromoCode.tsx': `diff --git a/src/checkout/PromoCode.tsx b/src/checkout/PromoCode.tsx
new file mode 100644
--- /dev/null
+++ b/src/checkout/PromoCode.tsx
@@ -0,0 +1,18 @@
+import { useState } from 'react';
+import { checkPromo, type Promo } from '../api/promos';
+
+// A promo code field for checkout. The code is checked on the server, never trusted from the page.
+export function PromoCode({ subtotal, onApply }: { subtotal: number; onApply(promo: Promo | null): void }) {
+  const [code, setCode] = useState('');
+  const [problem, setProblem] = useState('');
+  const [busy, setBusy] = useState(false);
+
+  async function apply() {
+    setBusy(true); setProblem('');
+    try {
+      onApply(await checkPromo(code.trim(), subtotal));
+    } catch (error) {
+      setProblem(error instanceof Error ? error.message : 'That code didn’t work.');
+    } finally { setBusy(false); }
+  }
+}
`,
  'demo-storefront:src/checkout/OrderSummary.tsx': `diff --git a/src/checkout/OrderSummary.tsx b/src/checkout/OrderSummary.tsx
--- a/src/checkout/OrderSummary.tsx
+++ b/src/checkout/OrderSummary.tsx
@@ -1,14 +1,25 @@
+import { useState } from 'react';
+import type { Promo } from '../api/promos';
 import { formatPrice, subtotal } from '../cart/totals';
+import { PromoCode } from './PromoCode';

 export function OrderSummary({ items }: { items: CartItem[] }) {
-  const total = subtotal(items);
+  const [promo, setPromo] = useState<Promo | null>(null);
+  const before = subtotal(items);
+  const discount = promo ? promo.discount : 0;
   return (
     <section aria-label="Order summary">
       {items.map(item => <Line key={item.id} item={item} />)}
-      <Row label="Total" value={formatPrice(total)} strong />
+      <PromoCode subtotal={before} onApply={setPromo} />
+      <Row label="Subtotal" value={formatPrice(before)} />
+      {promo ? <Row label={\`Promo \${promo.code}\`} value={\`−\${formatPrice(discount)}\`} /> : null}
+      <Row label="Total" value={formatPrice(before - discount)} strong />
     </section>
   );
 }
`,
  'demo-storefront:src/api/promos.ts': `diff --git a/src/api/promos.ts b/src/api/promos.ts
--- a/src/api/promos.ts
+++ b/src/api/promos.ts
@@ -1,8 +1,11 @@
 import { client } from './client';

-export type Promo = { code: string; percent: number };
+export type Promo = { code: string; percent: number; discount: number };

+// Checks a promo code against the cart's subtotal, in cents. The server decides the discount.
 export async function checkPromo(code: string, subtotal: number): Promise<Promo> {
   const response = await client.post('/promos/check', { code, subtotal });
+  if (response.status === 404) throw new Error('That code isn’t valid.');
+  if (response.status === 410) throw new Error('That code has expired.');
   return response.json();
 }
`,
  'demo-storefront:src/cart/totals.ts': `diff --git a/src/cart/totals.ts b/src/cart/totals.ts
--- a/src/cart/totals.ts
+++ b/src/cart/totals.ts
@@ -1,13 +1,15 @@
-export type CartItem = { id: string; price: number; quantity: number }; // price in dollars
+// Prices are whole cents, so totals never pick up floating-point drift.
+export type CartItem = { id: string; price: number; quantity: number };

 export function subtotal(items: CartItem[]): number {
   return items.reduce((sum, item) => sum + item.price * item.quantity, 0);
 }

-export function applyDiscount(amount: number, percent: number): number {
-  return amount - amount * percent / 100;
+export function applyDiscount(cents: number, percent: number): number {
+  return cents - Math.round((cents * percent) / 100);
 }

-export const formatPrice = (amount: number) => \`$\${amount.toFixed(2)}\`;
+export function formatPrice(cents: number): string {
+  return \`$\${(cents / 100).toFixed(2)}\`;
+}
`,
  'demo-storefront:src/cart/totals.test.ts': `diff --git a/src/cart/totals.test.ts b/src/cart/totals.test.ts
--- a/src/cart/totals.test.ts
+++ b/src/cart/totals.test.ts
@@ -1,4 +1,12 @@
 import { describe, expect, test } from 'vitest';
-import { subtotal } from './totals';
+import { applyDiscount, formatPrice, subtotal } from './totals';

-describe('totals', () => {});
+describe('totals', () => {
+  test('three items at $19.99 come to $59.97', () => {
+    expect(formatPrice(subtotal([{ id: 'a', price: 1999, quantity: 3 }]))).toBe('$59.97');
+  });
+  test('a 15% discount rounds to the nearest cent', () => {
+    expect(applyDiscount(1999, 15)).toBe(1699);
+  });
+});
`,
  'demo-storefront:src/pages/Category.tsx': `diff --git a/src/pages/Category.tsx b/src/pages/Category.tsx
--- a/src/pages/Category.tsx
+++ b/src/pages/Category.tsx
@@ -12,7 +12,7 @@ export function Category({ products }: { products: Product[] }) {
     <ul className="grid">
-      {products.map(product => <img key={product.id} src={product.image} alt={product.name} />)}
+      {products.map((product, index) => <img key={product.id} src={product.image} alt={product.name} loading={index < 4 ? 'eager' : 'lazy'} />)}
     </ul>
`,
};

export const TERMINAL_OUTPUT = [
  '\x1b[1;32m~/code/storefront\x1b[0m on \x1b[1;35mfeature/promo-codes\x1b[0m\r\n',
  '\x1b[1;31m❯\x1b[0m git status --short\r\n',
  '\x1b[32mA \x1b[0m src/checkout/PromoCode.tsx\r\n',
  '\x1b[31m M\x1b[0m src/checkout/OrderSummary.tsx\r\n',
  '\x1b[31m M\x1b[0m src/api/promos.ts\r\n',
  '\r\n\x1b[1;32m~/code/storefront\x1b[0m on \x1b[1;35mfeature/promo-codes\x1b[0m\r\n',
  '\x1b[1;31m❯\x1b[0m npm test\r\n\r\n',
  ' \x1b[7;32m RUN \x1b[0m v3.2.4 ~/code/storefront\r\n\r\n',
  ' \x1b[32m✓\x1b[0m src/cart/totals.test.ts \x1b[2m(2 tests)\x1b[0m 4ms\r\n',
  ' \x1b[32m✓\x1b[0m src/checkout/PromoCode.test.tsx \x1b[2m(5 tests)\x1b[0m 38ms\r\n',
  ' \x1b[32m✓\x1b[0m src/pages/Category.test.tsx \x1b[2m(3 tests)\x1b[0m 21ms\r\n\r\n',
  '\x1b[2m Test Files \x1b[0m \x1b[1;32m3 passed\x1b[0m (3)\r\n',
  '\x1b[2m      Tests \x1b[0m \x1b[1;32m10 passed\x1b[0m (10)\r\n',
  '\x1b[2m   Duration \x1b[0m 612ms\r\n\r\n',
  '\x1b[1;32m~/code/storefront\x1b[0m on \x1b[1;35mfeature/promo-codes\x1b[0m\r\n',
  '\x1b[1;31m❯\x1b[0m ',
].join('');

export const CLI_OUTPUT = [
  '\x1b[1mcodeshi\x1b[0m · storefront · Claude\r\n\r\n',
  '\x1b[1;31m›\x1b[0m what changed in checkout today?\r\n\r\n',
  'Three files, all for promo codes:\r\n',
  '  • \x1b[36msrc/checkout/PromoCode.tsx\x1b[0m (new): the code field and its Apply button\r\n',
  '  • \x1b[36msrc/checkout/OrderSummary.tsx\x1b[0m: shows the discount and the new total\r\n',
  '  • \x1b[36msrc/api/promos.ts\x1b[0m: says why a code was refused\r\n\r\n',
  '\x1b[1;31m›\x1b[0m ',
].join('');

export const COMMAND_OUTPUT: Record<string, string> = {
  dev: '> storefront@0.9.0 dev\n> vite\n\n  VITE v7.1.4  ready in 412 ms\n\n  ➜  Local:   http://localhost:5173/\n  ➜  Network: use --host to expose\n\n12:41:08 [vite] page reload src/checkout/OrderSummary.tsx\n12:44:51 [vite] hmr update /src/checkout/PromoCode.tsx\n',
  test: '> storefront@0.9.0 test\n> vitest run\n\n RUN  v3.2.4 ~/code/storefront\n\n ✓ src/cart/totals.test.ts (2 tests) 4ms\n ✓ src/checkout/PromoCode.test.tsx (5 tests) 38ms\n ✓ src/pages/Category.test.tsx (3 tests) 21ms\n\n Test Files  3 passed (3)\n      Tests  10 passed (10)\n   Duration  612ms\n',
  build: '> storefront@0.9.0 build\n> tsc && vite build\n\nvite v7.1.4 building for production...\n✓ 214 modules transformed.\ndist/index.html                  0.46 kB\ndist/assets/index-4f1c2a.css    18.21 kB\ndist/assets/index-9b7e3d.js    196.40 kB\n✓ built in 1.84s\n',
};

export const MEMORY: Record<string, { id: string; kind: string; text: string }[]> = {
  'demo-storefront': [
    { id: 'm1', kind: 'convention', text: 'Prices are integers in cents. Format them only in the UI, with formatPrice.' },
    { id: 'm2', kind: 'decision', text: 'Only src/api talks to the api-server; components never call fetch directly.' },
    { id: 'm3', kind: 'solution', text: 'If the dev server shows a blank page after switching branches, delete node_modules/.vite and start it again.' },
    { id: 'm4', kind: 'failed-approach', text: 'Mocking the payments API with nock broke on Node 22. Use the fake in test/fakes/payments.ts instead.' },
  ],
  'demo-api': [
    { id: 'm5', kind: 'convention', text: 'Every migration needs a down step, or a note saying why it can’t be undone.' },
  ],
  'demo-docs': [],
};

export const SKILLS = [
  ['accessibility', 'Check and fix interface changes so they work with a keyboard and a screen reader, and with low vision. Use when building or reviewing controls, forms, dialogs, menus, or anything interactive.'],
  ['api-contracts', 'Design or change an API so that its callers and its implementation agree before either is built. Use for new endpoints, changed request or response shapes, and work split between frontend and backend.'],
  ['database-migration-planning', 'Plan a database schema or data migration so it can run safely against real data and be undone. Use for new tables or columns, changed types, backfills, indexes and anything that alters stored data.'],
  ['frontend-implementation', 'Build or change user interface components so they match the project\'s existing patterns and hold up in every state. Use for frontend, component, page, layout or styling work.'],
  ['independent-review', 'Review someone else\'s change as a skeptical reader, looking for real defects rather than style. Use when asked to review a diff, a pull request, or work another agent finished.'],
  ['test-authoring', 'Write tests that fail for the right reason and protect behavior rather than implementation. Use when adding tests, fixing a bug that needs a regression test, or checking a change you can\'t otherwise verify.'],
].map(([folder, description]) => ({ folder, name: folder, description }));

export const MODELS: Record<string, { id: string; displayName: string; supportedEffortLevels?: string[] }[]> = {
  claude: [
    { id: 'opus', displayName: 'Opus 5.5', supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] },
    { id: 'sonnet', displayName: 'Sonnet 5.5', supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] },
    { id: 'haiku', displayName: 'Haiku 5.5', supportedEffortLevels: ['low', 'medium', 'high'] },
  ],
  codex: [
    { id: 'gpt-6.1-terra', displayName: 'GPT-6.1 Terra', supportedEffortLevels: ['low', 'medium', 'high', 'xhigh'] },
    { id: 'gpt-6-luna', displayName: 'GPT-6-Luna', supportedEffortLevels: ['low', 'medium', 'high'] },
  ],
  gemini: [
    { id: 'gemini-4-hydrogen-high', displayName: 'Gemini 4 Hydrogen (High)' },
    { id: 'gemini-3.8-flash-medium', displayName: 'Gemini 3.8 Flash (Medium)' },
  ],
};

export const USAGE: Record<string, number[]> = { claude: [38, 54], codex: [22, 41], gemini: [12, 30] };

export const LIMITS = { allowedProviders: null, allowedModels: null, maxConcurrent: 3, maxWorkingMinutes: 60, maxTokens: null, maxSpendUSD: null, maxRetries: 3, maxReviews: 5, maxHandoffs: 4, maxRepeatedFailures: 5 };

export const PREFERENCES = {
  defaults: { provider: 'claude', model: null, effort: null, mode: 'edit', billing: 'subscription', view: 'normal' },
  theme: 'system', language: 'system', activeLanguage: 'en', languages: [{ id: 'en', name: 'English', direction: 'ltr' }],
  verificationCadence: 'as-needed', contextLimit: 'auto', suggestions: true,
  experimental: { remote: true, plan: true, review: true, smartResults: false, tasks: true }, onboarding: { step: 0 }, firstRun: false,
};
export const NOTIFICATIONS = {
  banner: { on: true, attention: true, finished: true, stopped: true, panel: false },
  sound: { on: false, attention: true, finished: true, stopped: true, volume: 70, background: false },
  bounce: { on: true, attention: true, finished: true, stopped: true },
  badge: { on: true, attention: true, finished: true, stopped: true },
  phone: { on: true, attention: true, finished: true, stopped: true },
  statusItem: true, progressPill: true, pillOverFullScreen: false,
};
export const HANDOFF = { threshold: 90, automatic: false, limitAsked: false };

// Activity: today's numbers and a few weeks before, the same each time the demo opens.
const iso = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
const NUMBERS = ['activeMs', 'breaks', 'longestMs', 'prompts', 'runs', 'tokens', 'cards', 'groups', 'merges', 'games'] as const;
const SHARE: Record<string, number> = { 'demo-storefront': 0.56, 'demo-api': 0.3, 'demo-docs': 0.14 };
export function activity(workspace: string | null) {
  const now = new Date(), share = workspace ? SHARE[workspace] ?? 0 : 1, days: any[] = [];
  for (let back = 24; back >= 0; back--) {
    const date = new Date(now); date.setDate(now.getDate() - back);
    const weekend = date.getDay() === 0 || date.getDay() === 6;
    if (weekend && back % 3) continue;
    const today = back === 0, n = (back * 37) % 11;
    const day: any = {
      date: iso(date), activeMs: today ? 11_520_000 : (weekend ? 3_600_000 : 9_000_000) + n * 900_000, breaks: today ? 2 : 2 + (n % 3), longestMs: 4_200_000,
      prompts: today ? 23 : 12 + n * 2, runs: today ? 31 : 16 + n * 3, tokens: today ? 1_264_000 : 520_000 + n * 96_000,
      cards: today ? 3 : n % 4, groups: 0, merges: today ? 4 : 1 + (n % 3), games: 0, lunch: !weekend, rhythm: n % 2 === 0, spans: [],
    };
    day.agents = { claude: Math.round(day.tokens * 0.52), codex: Math.round(day.tokens * 0.33), gemini: Math.round(day.tokens * 0.15) };
    if (share !== 1) {
      for (const key of NUMBERS) day[key] = Math.round(day[key] * share);
      for (const key of Object.keys(day.agents)) day.agents[key] = Math.round(day.agents[key] * share);
    }
    days.push(day);
  }
  const months = new Map<string, any[]>();
  for (const day of days) { const key = day.date.slice(0, 7); months.set(key, [...(months.get(key) || []), day]); }
  return {
    tracking: true, today: iso(now), activeMs: days.at(-1)?.activeMs || 0, workspace, workspacesSince: now.getTime() - 40 * 86_400_000,
    months: [...months.entries()].reverse().map(([month, list]) => ({
      month, days: list,
      totals: { daysWorked: list.length, ...Object.fromEntries(NUMBERS.map(key => [key, list.reduce((sum, day) => sum + day[key], 0)])), agents: {} },
    })),
  };
}
