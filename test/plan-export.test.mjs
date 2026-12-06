import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

// public/plan-export.js (#97) in a bare window, with a canvas that records what is drawn on it.
function load() {
  const window = {};
  class Path2D { constructor(d) { this.d = d; } }
  vm.runInNewContext(fs.readFileSync(new URL('../public/plan-export.js', import.meta.url), 'utf8'), { window, Path2D, Math, String, Promise, Error, Object, Number }, { filename: 'public/plan-export.js' });
  return window.codeshiPlanExport;
}
function recorder() {
  const calls = [], texts = [];
  const g = new Proxy({ font: '', fillStyle: '', strokeStyle: '', lineWidth: 1, textAlign: 'left', textBaseline: 'alphabetic' }, {
    get(target, key) {
      if (key in target) return target[key];
      if (key === 'measureText') return text => ({ width: String(text).length * 6.5 });
      if (key === 'fillText') return (text, x, y) => texts.push({ text, x, y, font: target.font });
      return (...args) => calls.push([key, ...args]);
    },
    set(target, key, value) { target[key] = value; return true; },
  });
  const canvas = { width: 0, height: 0, getContext: () => g };
  return { canvas, calls, texts };
}
const chart = extra => ({
  width: 248, heading: 'Plan · Shop', subheading: 'Exported from Codeshi on 6 Dec 2026 · 2 cards', note: '',
  cards: [
    { x: 0, y: 0, h: 120, title: 'Agree the API', status: 'Done', tone: 'done', who: 'Claude · Opus', gist: 'Endpoints for checkout', labels: ['api'], draft: false, closed: false },
    { x: 300, y: 0, h: 120, title: 'Build the checkout page with every payment method the shop takes today', status: 'Draft', tone: 'draft', who: 'Auto · Smart', gist: '', labels: [], draft: true, closed: true },
  ],
  links: [{ d: 'M248 60 C288 60 260 60 300 60', end: { x: 300, y: 60 }, down: false, done: true }],
  frames: [{ name: 'Checkout', left: -16, top: -34, right: 564, bottom: 136 }],
  ...extra,
});

test('the picture draws every card, arrow and frame on a light page, at twice the size when it fits (#97)', () => {
  const plan = load(), { canvas, calls, texts } = recorder();
  assert.equal(plan.draw(chart(), () => canvas), canvas);
  // 580 wide plus the margins, 170 tall plus the heading.
  assert.equal(canvas.width, (580 + 96) * 2); assert.equal(canvas.height, (170 + 96 + 76) * 2);
  const words = texts.map(item => item.text);
  for (const word of ['Plan · Shop', 'Agree the API', 'Done', 'Claude · Opus', 'Endpoints for checkout', 'api', 'Checkout', 'Draft · Closed', 'Auto · Smart']) assert(words.includes(word), `“${word}” is drawn`);
  assert(calls.some(([name, path]) => name === 'stroke' && path?.d === 'M248 60 C288 60 260 60 300 60'), 'The arrow is the Canvas’s own curve.');
  assert(calls.some(([name, dash]) => name === 'setLineDash' && dash.length === 2), 'A draft card has a dashed edge.');
  // A long title wraps inside its card, and nothing is written past the card's right edge.
  const long = texts.filter(item => item.font.startsWith('600 13px') && item.x === 314);
  assert(long.length >= 2, 'The long title takes more than one line.');
  assert(long.every(item => item.text.length * 6.5 <= 248 - 28), 'Each line fits the card.');
});

test('a compact card with a wrapped title keeps room for its labels instead of crowding them out (#97)', () => {
  const plan = load(), { canvas, texts } = recorder();
  plan.draw(chart({
    cards: [{ x: 0, y: 0, h: 126, title: 'Run end-to-end checkout and refund QA', status: 'Ready', tone: 'ready', who: 'Gemini · Pro', gist: 'Verify declined cards and retries', labels: ['qa'], draft: false, closed: false }],
    links: [], frames: [],
  }), () => canvas);
  assert(texts.some(item => item.text === 'qa'), 'The label still fits below the wrapped title.');
  assert(!texts.some(item => item.font.startsWith('11.5px')), 'Gist is omitted when there is no room above the labels.');
});

test('a Plan too large for a canvas is drawn smaller instead of failing (#97)', () => {
  const plan = load();
  assert.equal(plan.scaleFor(1000, 800), 2);
  assert(plan.scaleFor(30000, 2000) * 30000 <= 16000);
  const scale = plan.scaleFor(12000, 12000); assert((12000 * scale) ** 2 <= 120e6 + 1);
});

test('a closed-card note is written under the heading, and the cards move down to make room (#97)', () => {
  const plan = load(), { canvas, texts } = recorder();
  plan.draw(chart({ note: '1 card closed to agents is left out.' }), () => canvas);
  assert(texts.some(item => item.text === '1 card closed to agents is left out.'));
  assert.equal(canvas.height, (170 + 96 + 76 + 18) * 2);
});

test('the PDF page escapes every card’s words, puts the picture where the Mermaid chart was, and runs no scripts (#97)', () => {
  const plan = load();
  const markdown = [
    '# Plan', '', 'Exported from Codeshi on 2026-12-06. 2 cards.', '',
    '```mermaid', 'flowchart LR', '  c1["<img src=x onerror=alert(1)>"]', '```', '',
    '## Ready', '', '### <script>alert("card")</script>', '',
    '- Agent: Claude (opus, high)', '- Labels: a & b', '',
    'Notes with `code <b>` and a <iframe src="https://example.com">', 'second line', '',
    '```js', 'const x = "</pre><script>bad()</script>";', '```', '',
    'Done means:', '', '- [x] Tests pass', '- [ ] Docs', '',
    'Comments:', '', '- You, 2026-12-06: first line', '  second line',
  ].join('\n');
  const html = plan.page({ title: 'Plan · <Shop>', subtitle: 'Workspace: <Shop>', markdown, picture: 'data:image/png;base64,AAAA' });
  assert(html.startsWith('<!doctype html>'));
  assert.match(html, /Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"/);
  assert.doesNotMatch(html, /<script>|<iframe|<img src=x|<b>/, 'Nothing from a card becomes markup.');
  assert.match(html, /<h3>&lt;script&gt;alert\(&quot;card&quot;\)&lt;\/script&gt;<\/h3>/);
  assert.match(html, /<figure><img src="data:image\/png;base64,AAAA" alt="The Plan's cards and arrows"><\/figure>/);
  assert.doesNotMatch(html, /flowchart LR/, 'The Mermaid source is replaced by the picture.');
  assert.match(html, /<pre>const x = &quot;&lt;\/pre&gt;&lt;script&gt;bad\(\)&lt;\/script&gt;&quot;;<\/pre>/);
  assert.match(html, /<code>code &lt;b&gt;<\/code>/);
  assert.match(html, /<li class="check done"><span class="box">✓<\/span>Tests pass<\/li>/);
  assert.match(html, /<li class="check"><span class="box"><\/span>Docs<\/li>/);
  assert.match(html, /<li>You, 2026-12-06: first line<br>second line<\/li>/);
  assert.match(html, /<h1>Plan<\/h1>\n<p class="subtitle">Workspace: &lt;Shop&gt;<\/p>/);
  assert.match(html, /<title>Plan · &lt;Shop&gt;<\/title>/);
});

test('without a picture, the PDF page leaves the chart out (#97)', () => {
  const plan = load();
  const html = plan.page({ markdown: '# Plan\n\n```mermaid\nflowchart LR\n```\n' });
  assert.doesNotMatch(html, /<figure|<img/);
});
