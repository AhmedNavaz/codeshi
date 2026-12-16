(() => {
  'use strict';
  // Find in the file in front, for ⌘F / Ctrl+F and the menu bar's Find items: the read-only source, the editor's
  // highlighted text and the unsaved-changes comparison. The conversation's own find (conversation-search.js) keeps
  // the keys whenever a file is not in front.
  const $ = id => document.getElementById(id), api = window.relayUI;
  const bar = $('file-search'), input = $('file-search-input'), count = $('file-search-count'), content = $('file-preview-content');
  if (!api?.commands || !bar || !input || !content) return;
  // Line numbers, diff markers and the editor's gutter are interface, not file text.
  const skippedClasses = ['line-number', 'diff-number', 'diff-sign', 'file-editor-gutter'];
  const skipped = node => ['TEXTAREA', 'BUTTON', 'STYLE', 'SCRIPT'].includes(node.tagName) || skippedClasses.some(name => node.classList.contains(name));
  // Text inside these elements continues the surrounding text, so a match can cross syntax colors but not two lines.
  const inline = new Set(['A', 'ABBR', 'B', 'CODE', 'DEL', 'EM', 'I', 'KBD', 'MARK', 'S', 'SMALL', 'SPAN', 'STRONG', 'SUB', 'SUP', 'U']);
  const lineClasses = ['source-line', 'diff-line'];
  const supported = typeof Highlight === 'function' && typeof CSS !== 'undefined' && Boolean(CSS.highlights);
  const all = supported ? new Highlight() : null, active = supported ? new Highlight() : null;
  if (active) active.priority = 1;
  // A huge file with a one-letter query would make a range for every letter; the count says when it stopped.
  const limit = 5000;
  let matches = [], current = -1, capped = false, text = null, shownFile = null, queued = false;

  const fileKey = () => `${$('file-preview-name')?.textContent || ''}\n${$('file-preview-path')?.textContent || ''}`;
  const fileShown = () => Boolean(window.relayFiles?.shown?.());
  const blocked = () => Boolean(document.querySelector('dialog[open]'));

  function runs() {
    const found = [];
    let run = null;
    const visit = parent => {
      for (const node of parent.childNodes) {
        if (node.nodeType === 3) { if (!run) found.push(run = { nodes: [], text: '' }); run.nodes.push({ node, start: run.text.length }); run.text += node.data; continue; }
        if (node.nodeType !== 1) continue;
        const skip = skipped(node), separate = skip || !inline.has(node.tagName) || lineClasses.some(name => node.classList.contains(name));
        if (separate) run = null;
        if (!skip) visit(node);
        if (separate) run = null;
      }
    };
    visit(content);
    return found;
  }
  function search(query) {
    const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu'), found = [];
    capped = false;
    text ||= runs();
    for (const run of text) {
      // Matches come in order, so one pass over the run's text nodes maps every match to its start and end nodes.
      let index = 0;
      const point = (offset, end) => {
        while (index < run.nodes.length - 1 && (end ? run.nodes[index].start + run.nodes[index].node.data.length < offset : run.nodes[index + 1].start <= offset)) index++;
        return [run.nodes[index].node, offset - run.nodes[index].start];
      };
      for (const match of run.text.matchAll(pattern)) {
        if (found.length >= limit) { capped = true; return found; }
        const range = document.createRange();
        range.setStart(...point(match.index)); range.setEnd(...point(match.index + match[0].length, true));
        found.push(range);
      }
    }
    return found;
  }
  // The first match in view or below it, otherwise the closest one above.
  function nearest() {
    const top = content.getBoundingClientRect().top;
    let low = 0, high = matches.length;
    while (low < high) { const middle = (low + high) >> 1; if (matches[middle].getBoundingClientRect().bottom >= top) high = middle; else low = middle + 1; }
    return Math.min(low, matches.length - 1);
  }
  function reveal(range) {
    const view = content.getBoundingClientRect(), rect = range.getBoundingClientRect();
    if (rect.top < view.top || rect.bottom > view.bottom) content.scrollTop += rect.top - view.top - (view.height - rect.height) / 2;
    // The editor's gutter and the line numbers take the first 56px, so a match must clear them.
    if (rect.left < view.left + 72 || rect.right > view.right) content.scrollLeft += rect.left - view.left - view.width / 3;
  }
  function show(index, scroll = true) {
    current = index;
    if (active) { active.clear(); if (matches[current]) active.add(matches[current]); }
    const more = capped ? '+' : '';
    count.textContent = matches.length ? `${current + 1} of ${matches.length}${more}` : input.value.trim() ? 'No results' : '';
    $('file-search-previous').disabled = $('file-search-next').disabled = !matches.length;
    if (scroll && matches[current]) reveal(matches[current]);
  }
  function find(keep = false) {
    const previous = current, query = input.value.trim();
    matches = query ? search(query) : [];
    if (all) { all.clear(); for (const range of matches) all.add(range); }
    // A re-render keeps the current match and the scroll position; a new query or another file starts from what is in view.
    if (keep && previous >= 0 && matches.length) show(Math.min(previous, matches.length - 1), false);
    else show(matches.length ? nearest() : -1, !keep);
  }
  function move(step) {
    if (!matches.length) return;
    show((current + step + matches.length) % matches.length);
  }
  // What is selected in the file, on one line, becomes the text to find, as in VS Code.
  function selection() {
    const field = $('file-editor-input');
    let picked = '';
    if (field && document.activeElement === field && typeof field.selectionStart === 'number') picked = field.value.slice(field.selectionStart, field.selectionEnd);
    else { const selected = window.getSelection?.(); if (selected && !selected.isCollapsed && content.contains(selected.anchorNode)) picked = String(selected); }
    return picked.length <= 200 && !/[\r\n]/.test(picked) ? picked.trim() : '';
  }
  function open() {
    const opening = bar.hidden, picked = selection();
    bar.hidden = false;
    if (picked) input.value = picked;
    input.focus(); input.select();
    if (!opening && !picked) return;
    shownFile = fileKey();
    if (supported) { CSS.highlights.set('file-search', all); CSS.highlights.set('file-search-current', active); }
    text = null;
    find();
  }
  function close(focus = true) {
    const editing = $('file-editor-input');
    bar.hidden = true; matches = []; current = -1; text = null; capped = false; count.textContent = '';
    if (supported) { CSS.highlights.delete('file-search'); CSS.highlights.delete('file-search-current'); all.clear(); active.clear(); }
    if (focus && editing?.isConnected) editing.focus();
  }

  // Dialogs cover the file, and any other tab in front of it takes the keys back for its own find.
  const commands = api.commands, earlier = { find: commands.find, 'find-next': commands['find-next'], 'find-previous': commands['find-previous'] };
  const mine = () => fileShown() && !blocked();
  Object.assign(commands, {
    find: () => { if (!mine()) return earlier.find?.() ?? false; open(); return true; },
    'find-next': () => { if (!mine()) return earlier['find-next']?.() ?? false; if (bar.hidden) open(); else move(1); return true; },
    'find-previous': () => { if (!mine()) return earlier['find-previous']?.() ?? false; if (bar.hidden) open(); else move(-1); return true; },
  });
  input.addEventListener('input', () => find());
  input.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !event.isComposing) { event.preventDefault(); close(); }
    else if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); move(event.shiftKey ? -1 : 1); }
  });
  $('file-search-previous').addEventListener('click', () => { move(-1); input.focus(); });
  $('file-search-next').addEventListener('click', () => { move(1); input.focus(); });
  $('file-search-close').addEventListener('click', () => close());
  // Typing in the editor, switching files and the file's own changes rebuild the text, which detaches the old ranges.
  const refresh = () => {
    queued = false;
    if (bar.hidden) return;
    text = null;
    const key = fileKey(), other = key !== shownFile;
    shownFile = key;
    find(!other);
  };
  if (typeof MutationObserver === 'function') {
    new MutationObserver(() => { if (bar.hidden || queued) return; queued = true; requestAnimationFrame(refresh); }).observe(content, { childList: true, subtree: true, characterData: true });
  }
  window.addEventListener('relay-state', () => { if (!bar.hidden && !fileShown()) { /* the file went away with its tab */ close(false); } });
})();
