// The Plan as an image or a PDF (#97). board.js hands over what to draw: each card with its place on the Canvas, the
// arrows as the Canvas draws them and the phases' frames. This file draws them on a light page, the same in a light or dark
// window, and writes the page a PDF prints from: the chart, then the cards' details from the Markdown export.
// Nothing here reads the Plan itself or goes over the network. Every word in the PDF's page is escaped, and the page
// allows no scripts and loads nothing but its own pictures, so a card's text can't do anything when it's printed.
(() => {
  'use strict';
  const FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, sans-serif';
  // The colours of the Markdown export's Mermaid chart, so the three exports look alike.
  const TONES = {
    backlog: { fill: '#f4f1ec', stroke: '#9a958d', text: '#5f5a52' },
    ready: { fill: '#eef3fb', stroke: '#5b7fb8', text: '#34578f' },
    doing: { fill: '#fdecea', stroke: '#d9381e', text: '#a52a15' },
    review: { fill: '#fdf4e3', stroke: '#c48a1a', text: '#8a5f0c' },
    done: { fill: '#eaf5ec', stroke: '#3d8b4f', text: '#2c6a3b' },
    draft: { fill: '#f4f1ec', stroke: '#7a756d', text: '#5f5a52' },
  };
  const PAGE = '#fbfaf7', INK = '#1f1d1a', MUTED = '#6f6a62', LINE = '#a39d93', PAD = 48, HEAD = 76;
  // A canvas can't be much larger than this in Chromium, in either direction or in all.
  const MAX_SIDE = 16000, MAX_AREA = 120e6;

  function bounds(chart) {
    const boxes = [...chart.cards.map(card => ({ left: card.x, top: card.y, right: card.x + chart.width, bottom: card.y + card.h })), ...(chart.frames || [])];
    if (!boxes.length) return { left: 0, top: 0, right: 320, bottom: 0 };
    return { left: Math.min(...boxes.map(box => box.left)), top: Math.min(...boxes.map(box => box.top)), right: Math.max(...boxes.map(box => box.right)), bottom: Math.max(...boxes.map(box => box.bottom)) };
  }
  // How much finer than the Canvas the picture is: twice, for a sharp picture, unless that would be too large to make.
  function scaleFor(width, height) {
    return Math.max(0.1, Math.min(2, MAX_SIDE / width, MAX_SIDE / height, Math.sqrt(MAX_AREA / (width * height))));
  }

  function rounded(g, x, y, w, h, r) {
    g.beginPath(); g.moveTo(x + r, y); g.lineTo(x + w - r, y); g.quadraticCurveTo(x + w, y, x + w, y + r); g.lineTo(x + w, y + h - r);
    g.quadraticCurveTo(x + w, y + h, x + w - r, y + h); g.lineTo(x + r, y + h); g.quadraticCurveTo(x, y + h, x, y + h - r); g.lineTo(x, y + r);
    g.quadraticCurveTo(x, y, x + r, y); g.closePath();
  }
  // Text cut to a width, with an ellipsis when it had to be.
  function fitted(g, text, width) {
    const value = String(text || '');
    if (g.measureText(value).width <= width) return value;
    let low = 0, high = value.length;
    while (low < high) { const mid = Math.ceil((low + high) / 2); if (g.measureText(`${value.slice(0, mid).trimEnd()}…`).width <= width) low = mid; else high = mid - 1; }
    return `${value.slice(0, low).trimEnd()}…`;
  }
  // Words in lines no wider than width, at most max lines, the last ending in an ellipsis when there was more.
  function wrap(g, text, width, max) {
    if (max <= 0) return [];
    const words = String(text || '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean), lines = [];
    let line = '';
    for (let index = 0; index < words.length; index++) {
      const word = words[index], next = line ? `${line} ${word}` : word;
      if (g.measureText(next).width <= width) { line = next; continue; }
      if (line) lines.push(line); line = word;
      if (lines.length === max) { lines[max - 1] = fitted(g, `${lines[max - 1]} ${words.slice(index).join(' ')}`, width); return lines; }
      // A single word wider than the card is cut rather than run past its edge.
      if (g.measureText(line).width > width) line = fitted(g, line, width);
    }
    if (line) lines.push(line);
    return lines.length > max ? [...lines.slice(0, max - 1), fitted(g, lines.slice(max - 1).join(' '), width)] : lines;
  }

  function drawCard(g, card, width) {
    const tone = TONES[card.tone] || TONES.backlog, inner = width - 28, x = card.x, y = card.y, h = Math.max(card.h, 72);
    g.save();
    rounded(g, x, y, width, h, 9); g.fillStyle = '#ffffff'; g.fill();
    g.lineWidth = 1; g.strokeStyle = tone.stroke; if (card.draft) g.setLineDash([5, 4]); g.stroke(); g.setLineDash([]);
    rounded(g, x, y, width, h, 9); g.clip();
    g.fillStyle = tone.stroke; g.fillRect(x, y, 3, h);
    g.textBaseline = 'alphabetic';
    // The top row: the status as a pill, and who does it at the right.
    let top = y + 14;
    g.font = `600 10.5px ${FONT}`;
    const status = card.closed ? `${card.status} · Closed` : card.status, pill = Math.min(g.measureText(status).width + 16, inner * 0.6);
    rounded(g, x + 14, top, pill, 18, 9); g.fillStyle = tone.fill; g.fill();
    g.fillStyle = tone.text; g.fillText(fitted(g, status, pill - 16), x + 22, top + 12.5);
    g.font = `500 11px ${FONT}`; g.fillStyle = MUTED; g.textAlign = 'right';
    g.fillText(fitted(g, card.who || '', inner - pill - 10), x + width - 14, top + 12.5); g.textAlign = 'left';
    top += 32;
    const bottom = y + h - 12, room = (step, reserve = 0) => Math.max(0, Math.floor((bottom - top - reserve) / step));
    g.font = `600 13px ${FONT}`; g.fillStyle = INK;
    const labels = (card.labels || []).length ? 18 : 0, titleLines = wrap(g, card.title, inner, Math.max(1, Math.min(3, room(17, labels))));
    for (const line of titleLines) { g.fillText(line, x + 14, top + 11); top += 17; }
    if (card.gist) {
      g.font = `11.5px ${FONT}`; g.fillStyle = MUTED; top += 3;
      const gistLines = wrap(g, card.gist, inner, Math.min(2, room(15, labels)));
      for (const line of gistLines) { g.fillText(line, x + 14, top + 10); top += 15; }
      if (!gistLines.length) top -= 3;
    }
    if (labels && bottom - top >= 16) {
      g.font = `500 10.5px ${FONT}`; let left = x + 14;
      for (const name of card.labels.slice(0, 4)) {
        const text = fitted(g, name, 90), w = g.measureText(text).width + 12;
        if (left + w > x + width - 14) break;
        rounded(g, left, top + 4, w, 16, 8); g.fillStyle = '#efece6'; g.fill(); g.fillStyle = MUTED; g.fillText(text, left + 6, top + 15.5);
        left += w + 4;
      }
    }
    g.restore();
  }
  function drawArrow(g, link) {
    g.save();
    g.strokeStyle = link.done ? TONES.done.stroke : LINE; g.fillStyle = g.strokeStyle; g.lineWidth = 1.5;
    g.stroke(new Path2D(link.d));
    // The head points the way the arrow enters its card: down into its top, or right into its left side.
    const { x, y } = link.end; g.beginPath();
    if (link.down) { g.moveTo(x, y); g.lineTo(x - 4.5, y - 8); g.lineTo(x + 4.5, y - 8); } else { g.moveTo(x, y); g.lineTo(x - 8, y - 4.5); g.lineTo(x - 8, y + 4.5); }
    g.closePath(); g.fill(); g.restore();
  }

  // chart: { cards: [{ x, y, h, title, status, tone, who, gist, labels, draft, closed }], width, links: [{ d, end, down,
  // done }], frames: [{ name, left, top, right, bottom }], heading, subheading, note }. Returns the canvas drawn on.
  function draw(chart, make = () => document.createElement('canvas')) {
    const box = bounds(chart), width = Math.max(box.right - box.left, 360) + PAD * 2, height = box.bottom - box.top + PAD * 2 + HEAD + (chart.note ? 18 : 0);
    const scale = scaleFor(width, height), canvas = make();
    canvas.width = Math.round(width * scale); canvas.height = Math.round(height * scale);
    const g = canvas.getContext('2d');
    g.scale(scale, scale);
    g.fillStyle = PAGE; g.fillRect(0, 0, width, height);
    g.fillStyle = INK; g.font = `700 20px ${FONT}`; g.fillText(fitted(g, chart.heading || 'Plan', width - PAD * 2), PAD, PAD + 8);
    g.fillStyle = MUTED; g.font = `12.5px ${FONT}`; g.fillText(fitted(g, chart.subheading || '', width - PAD * 2), PAD, PAD + 30);
    if (chart.note) g.fillText(fitted(g, chart.note, width - PAD * 2), PAD, PAD + 48);
    g.translate(PAD - box.left, PAD + HEAD + (chart.note ? 18 : 0) - box.top);
    for (const frame of chart.frames || []) {
      rounded(g, frame.left, frame.top, frame.right - frame.left, frame.bottom - frame.top, 12);
      g.fillStyle = 'rgba(31, 29, 26, 0.035)'; g.fill(); g.strokeStyle = '#ddd8cf'; g.lineWidth = 1; g.stroke();
      g.fillStyle = MUTED; g.font = `600 11.5px ${FONT}`; g.fillText(fitted(g, frame.name, frame.right - frame.left - 28), frame.left + 14, frame.top + 21);
    }
    for (const link of chart.links || []) drawArrow(g, link);
    for (const card of chart.cards) drawCard(g, card, chart.width);
    return canvas;
  }
  const png = canvas => new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('The picture was too large to save.')), 'image/png'));

  // ---- The PDF's page
  const escape = text => String(text ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  // `code` in a line of the export, the rest as plain words. Nothing else in a card's text becomes markup.
  const inline = text => String(text).split(/(`[^`\n]+`)/).map((part, index) => index % 2 ? `<code>${escape(part.slice(1, -1))}</code>` : escape(part)).join('');
  // The Markdown export (src/board.mjs) as HTML: its headings, lists, checklists and paragraphs. Its Mermaid chart is
  // where the picture goes; any other fenced block, which can only be from a card's notes, stays as it was written.
  function details(markdown, picture = '') {
    const out = [], lines = String(markdown || '').replace(/\r\n?/g, '\n').split('\n');
    let list = null, para = [];
    const endPara = () => { if (para.length) { out.push(`<p>${para.map(inline).join('<br>')}</p>`); para = []; } };
    const endList = () => { if (list) { out.push(`</${list}>`); list = null; } };
    const open = kind => { endPara(); if (list !== kind) { endList(); out.push(`<${kind}>`); list = kind; } };
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index];
      const fence = line.match(/^```\s*(\S*)/);
      if (fence) {
        endPara(); endList();
        const body = []; while (++index < lines.length && !/^```\s*$/.test(lines[index])) body.push(lines[index]);
        if (fence[1] === 'mermaid') { if (picture) out.push(`<figure><img src="${escape(picture)}" alt="The Plan's cards and arrows"></figure>`); }
        else out.push(`<pre>${escape(body.join('\n'))}</pre>`);
        continue;
      }
      const heading = line.match(/^(#{1,3}) (.*)$/);
      if (heading) { endPara(); endList(); const level = heading[1].length; out.push(`<h${level}>${inline(heading[2])}</h${level}>`); continue; }
      const check = line.match(/^(?:- |\d+\. )\[([ x])\] (.*)$/);
      if (check) { open(/^\d/.test(line) ? 'ol' : 'ul'); out.push(`<li class="check${check[1] === 'x' ? ' done' : ''}"><span class="box">${check[1] === 'x' ? '✓' : ''}</span>${inline(check[2])}</li>`); continue; }
      const item = line.match(/^- (.*)$/);
      if (item) { open('ul'); out.push(`<li>${inline(item[1])}</li>`); continue; }
      // A comment's later lines are indented under it.
      if (list && /^ {2}\S/.test(line)) { out[out.length - 1] = out.at(-1).replace(/<\/li>$/, `<br>${inline(line.trim())}</li>`); continue; }
      if (!line.trim()) { endPara(); endList(); continue; }
      endList(); para.push(line);
    }
    endPara(); endList();
    return out.join('\n');
  }
  // The whole page, printed by the app in a window with scripts off and no network.
  function page({ title = 'Plan', subtitle = '', markdown = '', picture = '' } = {}) {
    return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<title>${escape(title)}</title>
<style>
  @page { size: A4; margin: 16mm 14mm; }
  * { box-sizing: border-box; }
  body { margin: 0; color: ${INK}; font: 10.5pt/1.5 ${FONT}; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .subtitle { margin: -6pt 0 14pt; color: ${MUTED}; font-size: 9.5pt; }
  h1 { margin: 0 0 8pt; font-size: 18pt; }
  h2 { margin: 18pt 0 6pt; padding-bottom: 3pt; border-bottom: 1px solid #e4e0d8; font-size: 13pt; break-after: avoid; }
  h3 { margin: 12pt 0 4pt; font-size: 11pt; break-after: avoid; }
  p { margin: 0 0 6pt; white-space: pre-wrap; overflow-wrap: anywhere; }
  ul, ol { margin: 0 0 6pt; padding-left: 16pt; }
  li { margin: 1pt 0; overflow-wrap: anywhere; }
  li.check { list-style: none; margin-left: -14pt; }
  .box { display: inline-block; width: 9pt; height: 9pt; margin-right: 5pt; border: 1px solid #9a958d; border-radius: 2px; font-size: 7pt; line-height: 9pt; text-align: center; vertical-align: -1pt; }
  li.done { color: ${MUTED}; }
  code, pre { font: 9pt ui-monospace, "SF Mono", Menlo, monospace; }
  code { padding: 0 2pt; border-radius: 3px; background: #f1eee8; }
  pre { margin: 0 0 6pt; padding: 6pt 8pt; border-radius: 4px; background: #f6f4ef; white-space: pre-wrap; overflow-wrap: anywhere; }
  figure { margin: 6pt 0 10pt; break-inside: avoid; }
  img { display: block; max-width: 100%; max-height: 235mm; margin: 0 auto; object-fit: contain; border: 1px solid #e4e0d8; border-radius: 6px; }
</style></head>
<body>
${details(markdown, picture).replace('</h1>', () => `</h1>${subtitle ? `\n<p class="subtitle">${escape(subtitle)}</p>` : ''}`)}
</body></html>`;
  }

  window.codeshiPlanExport = Object.freeze({ draw, png, details, page, scaleFor, TONES });
})();
