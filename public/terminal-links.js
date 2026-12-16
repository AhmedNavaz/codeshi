(() => {
  'use strict';
  // Links and file paths in a terminal (#161), for the workspace terminal (terminal.js) and the CLI tab (cli-tab.js).
  // A click on a link, or on a file path a command printed, opens a small menu beside it: the whole address or path at
  // the top, then what can be done with it. Each item shows its shortcut: ⌘-click (Ctrl-click elsewhere) does the first
  // at once and ⇧⌘-click the second, without the menu. Settings › General can make a plain click do the first item, as
  // clicks did before. Links keep the terminal's rules (#83): HTTPS, or HTTP to this computer, with no name or password.
  // A file path is a link only once the server says it names a file in one of the workspace's folders. A right-click, or
  // a drag that selects text in a link, does what it did.
  const api = window.relayUI;
  if (!api) return;
  const mac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '');
  const windows = /Win/.test(navigator.platform || navigator.userAgent || '');
  const KEY = 'codeshi:terminal-click';
  const clickMode = () => { try { return localStorage.getItem(KEY) === 'open' ? 'open' : 'menu'; } catch { return 'menu'; } };
  const setClickMode = value => { try { localStorage.setItem(KEY, value === 'open' ? 'open' : 'menu'); } catch { /* A plain click keeps showing the menu. */ } };
  const keys = mac ? ['⌘-click', '⇧⌘-click'] : ['Ctrl+click', 'Ctrl+Shift+click'];
  const primary = event => !event.altKey && (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey);
  const LOOPBACK = ['localhost', '127.0.0.1', '[::1]'];
  const opens = url => !url.username && !url.password && (url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.includes(url.hostname)));
  const previewable = url => ['http:', 'https:'].includes(url.protocol) && LOOPBACK.includes(url.hostname) && !url.username && !url.password && window.relayPreview?.available === true && window.relayExperimental?.enabled?.('review') !== false;
  const REFUSED = 'That link didn’t open. The terminal opens HTTPS links, and HTTP links to localhost, without a name or password.';
  const bridgeError = error => String(error?.message || error).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
  const element = (tag, className, text) => { const value = document.createElement(tag); if (className) value.className = className; if (text !== undefined) value.textContent = text; return value; };

  async function openExternal(url, ctx) {
    try { if (window.relayDesktop?.openExternal) await window.relayDesktop.openExternal(url.href); else window.open(url.href, '_blank', 'noopener,noreferrer'); ctx.say(''); }
    catch (error) { ctx.say(`That link didn’t open. ${bridgeError(error)}`); }
  }
  async function copy(text, what, ctx) {
    try { await navigator.clipboard.writeText(text); api.announce?.(`${what} copied.`); ctx.say(''); }
    catch { ctx.say(`The ${what.toLowerCase()} could not be copied.`); }
  }

  // The menu: one for the page, placed beside the link it was opened from. Escape, a click elsewhere or scrolling closes it.
  const menu = element('div', 'terminal-menu terminal-link-menu'); menu.setAttribute('role', 'menu'); menu.hidden = true; menu.id = 'terminal-link-menu';
  const head = element('div', 'terminal-link-head'); head.setAttribute('role', 'presentation');
  const target = element('span', 'terminal-link-target'); target.id = 'terminal-link-target';
  menu.setAttribute('aria-describedby', target.id);
  head.append(target); menu.append(head);
  (document.body || document.documentElement).append(menu);
  let open = null;
  const items = () => [...menu.querySelectorAll('.terminal-link-item')];
  function close({ focus = false } = {}) {
    if (!open) return;
    const { ctx } = open; open = null; menu.hidden = true;
    if (focus) ctx.term.focus?.();
  }
  function item(action) {
    const button = element('button', 'terminal-menu-item terminal-link-action terminal-link-item'); button.type = 'button'; button.setAttribute('role', 'menuitem'); button.tabIndex = -1;
    const icon = element('span', 'terminal-link-icon'); icon.dataset.icon = action.icon; icon.setAttribute('aria-hidden', 'true');
    button.append(icon, element('span', 'terminal-menu-name', action.label));
    if (action.keys) button.append(element('kbd', 'terminal-link-keys', action.keys));
    button.dataset.action = action.id;
    button.addEventListener('click', () => { close({ focus: action.refocus }); action.run(); });
    return button;
  }
  // { title: what the link is, copy: a Copy button beside it, actions: the items, first and second with shortcuts }.
  function show(event, { label, title, copy: copying = null, actions }, ctx) {
    target.textContent = title;
    menu.setAttribute('aria-label', label);
    head.replaceChildren(target);
    if (copying) {
      const button = element('button', 'icon-button terminal-link-copy terminal-link-item'); button.type = 'button'; button.setAttribute('role', 'menuitem'); button.tabIndex = -1;
      button.setAttribute('aria-label', copying.label); button.title = copying.label; button.dataset.action = 'copy';
      button.addEventListener('click', () => { close({ focus: true }); copying.run(); });
      head.append(button);
    }
    menu.replaceChildren(head, ...actions.map(item));
    open = { ctx }; menu.hidden = false;
    // Below the pointer, or above it where the window ends; never past an edge.
    const width = menu.offsetWidth || 260, height = menu.offsetHeight || 120, x = Number(event.clientX) || 0, y = Number(event.clientY) || 0;
    const below = y + 14 + height <= (window.innerHeight || 0) - 4;
    menu.style.left = `${Math.max(4, Math.min(x - 8, (window.innerWidth || 0) - width - 4))}px`;
    menu.style.top = `${Math.max(4, below ? y + 14 : y - height - 6)}px`;
    menu.querySelector('.terminal-link-action')?.focus?.();
  }
  // ⌘-click does the first item and ⇧⌘-click the second, as their shortcuts say; a plain click shows the menu unless
  // Settings says to do the first. A shortcut with no item here shows the menu, so it never does nothing.
  function act(event, details, ctx, menuOnly = false) {
    if (ctx.plain) for (const action of details.actions) delete action.keys;
    const [first, second] = details.actions, chosen = menuOnly ? null : primary(event) ? (event.shiftKey ? second : first) : clickMode() === 'open' && !event.shiftKey ? first : null;
    if (chosen) { close(); chosen.run(); return; }
    show(event, details, ctx);
  }

  menu.addEventListener('keydown', event => {
    const list = items(), at = list.indexOf(document.activeElement);
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation?.(); close({ focus: true }); return; }
    if (event.key === 'Tab') { event.preventDefault(); close({ focus: true }); return; }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) || !list.length) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? list.length - 1 : (at + (event.key === 'ArrowDown' ? 1 : list.length - 1) + (at < 0 && event.key === 'ArrowUp' ? 1 : 0)) % list.length;
    list[next]?.focus?.();
  });
  document.addEventListener('mousedown', event => { if (open && !event.target?.closest?.('.terminal-link-menu')) close(); }, true);
  document.addEventListener('wheel', event => { if (open && !event.target?.closest?.('.terminal-link-menu')) close(); }, { capture: true, passive: true });
  document.addEventListener('scroll', event => { if (open && !event.target?.closest?.('.terminal-link-menu')) close(); }, true);
  window.addEventListener('resize', () => close());
  window.addEventListener('blur', () => close());
  window.addEventListener('relay-tabs', () => close());
  window.addEventListener('relay-state', () => close());

  // A link xterm found: an address it printed, or one a program marked up (OSC 8). A file:// link a program marked up is
  // a file path like any other.
  function link(event, uri, ctx, menuOnly = false) {
    if (!menuOnly && (event.button !== 0 || ctx.term.hasSelection?.())) return;
    let url = null; try { url = new URL(uri); } catch { /* Not an address. */ }
    if (url?.protocol === 'file:' && ctx.files) { markedFile(event, url, ctx, menuOnly); return; }
    if (!url || !opens(url)) { ctx.say(REFUSED); return; }
    const actions = [{ id: 'browser', label: window.relayDesktop ? 'Open in your browser' : 'Open in a new tab', keys: keys[0], icon: 'globe', refocus: true, run: () => openExternal(url, ctx) }];
    if (previewable(url)) actions.push({ id: 'preview', label: 'Open in Codeshi’s preview', keys: keys[1], icon: 'window', run: () => window.relayPreview.open(url.href) });
    act(event, { label: 'Link', title: url.href, copy: { label: 'Copy address', run: () => copy(url.href, 'Address', ctx) }, actions }, ctx, menuOnly);
  }
  async function markedFile(event, url, ctx, menuOnly = false) {
    let path = ''; try { path = decodeURIComponent(url.pathname); } catch { /* Not a path. */ }
    if (/^\/[A-Za-z]:[\\/]/.test(path)) path = path.slice(1);
    // ls --hyperlink and others name the computer, as file://its-name/path.
    const hash = /^#L?(\d+)(?::(\d+)|C(\d+))?$/i.exec(url.hash || ''), [found] = path ? await check([path], ctx) : [null];
    if (!found) { ctx.say('That file isn’t in this workspace’s folders, so it stays closed.'); return; }
    file(event, { ...found, line: hash ? Number(hash[1]) : null, column: hash ? Number(hash[2] || hash[3]) || null : null }, ctx, menuOnly);
  }
  // A file of the workspace: { folderId, relative, absolute, line, column }.
  function file(event, found, ctx, menuOnly = false) {
    if (!menuOnly && (event.button !== 0 || ctx.term.hasSelection?.())) return;
    const where = `${found.absolute}${found.line ? `:${found.line}${found.column ? `:${found.column}` : ''}` : ''}`;
    const actions = [{ id: 'codeshi', label: 'Open in Codeshi', keys: keys[0], icon: 'file', run: () => (ctx.open || (() => api.openFolderFile?.(found.folderId, found.relative, found.line)))() }];
    if (window.relayDesktop?.revealFile) actions.push({ id: 'reveal', label: mac ? 'Show in Finder' : windows ? 'Show in File Explorer' : 'Show in Folder', keys: keys[1], icon: 'folder', refocus: true, run: () => reveal(found, ctx) });
    actions.push({ id: 'copy-path', label: 'Copy path', icon: 'copy', refocus: true, run: () => copy(found.absolute, 'Path', ctx) });
    act(event, { label: 'File', title: where, actions }, ctx, menuOnly);
  }
  async function reveal(found, ctx) {
    try { await window.relayDesktop.revealFile({ projectId: ctx.projectId(), folderId: found.folderId, relative: found.relative }); ctx.say(''); }
    catch (error) { ctx.say(bridgeError(error)); }
  }

  // What looks like a file path in a line of output, with the line and column compilers and test runners print after it:
  // src/app.js:42:7, ./lib/a.ts(42,7), /Users/me/project/a.py, C:\project\a.cs or ~/project/Makefile. Addresses are the
  // web links addon's. Each is only a guess until the server checks it.
  const NAMES = new Set(['dockerfile', 'makefile', 'gemfile', 'rakefile', 'procfile', 'readme', 'license', 'changelog']);
  const RUN = /[^\s"'`<>()[\]{}|,;=]+/g, MAX_CANDIDATES = 20, MAX_PATH = 1024;
  function candidates(text) {
    const found = [];
    for (const match of text.matchAll(RUN)) {
      let run = match[0], start = match.index;
      const lead = /^:+/.exec(run)?.[0].length || 0; run = run.slice(lead); start += lead;
      run = run.replace(/[.,:;!?]+$/, '');
      // Node prints the files of a stack trace as file:// addresses.
      const scheme = /^file:\/\/[^/]*(?=\/)/i.exec(run)?.[0] || '';
      if (!scheme && (run.includes('://') || /^www\./i.test(run))) continue;
      const parts = /^(.+?)(?::(\d+)(?::(\d+))?)?$/.exec(run.slice(scheme.length));
      if (!parts) continue;
      let [, path, line = null, column = null] = parts, end = start + run.length;
      if (scheme) { try { path = decodeURIComponent(path); } catch { continue; } if (/^\/[A-Za-z]:[\\/]/.test(path)) path = path.slice(1); }
      // TypeScript and MSBuild put the place in brackets: a.ts(42,7).
      const bracket = !line && /^\((\d+)(?:,(\d+))?\)/.exec(text.slice(end));
      if (bracket) { line = bracket[1]; column = bracket[2] || null; end += bracket[0].length; }
      if (path.length > MAX_PATH || path.startsWith('-') || !/[A-Za-z]/.test(path)) continue;
      const base = path.split(/[\\/]/).pop() || '';
      if (!/[\\/]/.test(path) && !/\.[A-Za-z][\w-]*$/.test(base) && !NAMES.has(base.toLowerCase())) continue;
      if (!base || /^\.+$/.test(base)) continue;
      found.push({ path, line: line ? Number(line) : null, column: column ? Number(column) : null, start, end, text: text.slice(start, end) });
      if (found.length >= MAX_CANDIDATES) break;
    }
    return found;
  }
  // A line as it shows, with the rows it wrapped onto, and the cell each character sits in, so a path that wrapped is
  // one link from either row.
  function logicalLine(term, row) {
    const buffer = term.buffer?.active;
    if (!buffer?.getLine(row)) return null;
    let top = row;
    while (top > 0 && buffer.getLine(top)?.isWrapped && row - top < 20) top--;
    const cell = buffer.getNullCell?.(), cells = [];
    let text = '';
    for (let y = top; y < top + 40; y++) {
      const line = buffer.getLine(y);
      if (!line || (y > top && !line.isWrapped)) break;
      for (let x = 0; x < line.length; x++) {
        const at = line.getCell(x, cell);
        if (!at) break;
        const width = at.getWidth();
        if (!width) continue;
        const chars = at.getChars() || ' ';
        for (let index = 0; index < chars.length; index++) { text += chars[index]; cells.push({ x, y, width }); }
      }
      if (text.length > 8192) break;
    }
    return { text, cells };
  }
  // The server's answers, kept a few seconds per session, since pointing along output asks for each line it passes.
  const answers = new Map(), KEEP = 5000;
  function check(paths, ctx) {
    const id = ctx.session(), projectId = ctx.projectId(), now = Date.now();
    if (!id || !projectId) return Promise.resolve(paths.map(() => null));
    if (answers.size > 600) answers.clear();
    const key = path => `${projectId}\n${id}\n${path}`, wanted = [...new Set(paths.filter(path => { const kept = answers.get(key(path)); return !kept || now - kept.at > KEEP; }))];
    if (wanted.length) {
      const asked = api.post('/api/terminal/paths', { id, paths: wanted }, projectId).then(result => Array.isArray(result?.paths) ? result.paths : [], () => []);
      wanted.forEach((path, index) => answers.set(key(path), { at: now, value: asked.then(list => list[index] || null) }));
    }
    return Promise.all(paths.map(path => answers.get(key(path)).value));
  }
  function fileLinks(ctx) {
    return {
      provideLinks(y, callback) {
        const logical = ctx.files ? logicalLine(ctx.term, y - 1) : null, found = logical ? candidates(logical.text) : [];
        if (!found.length) { callback(undefined); return; }
        check(found.map(item => item.path), ctx).then(results => {
          const links = [];
          found.forEach((item, index) => {
            const hit = results[index], first = logical.cells[item.start], last = logical.cells[item.end - 1];
            if (!hit || !first || !last || last.y + 1 < y || first.y + 1 > y) return;
            const details = { ...hit, line: item.line, column: item.column };
            links.push({
              range: { start: { x: first.x + 1, y: first.y + 1 }, end: { x: last.x + last.width, y: last.y + 1 } }, text: item.text,
              decorations: { pointerCursor: true, underline: true },
              activate: event => file(event, details, ctx),
              hover: () => { ctx.pointed?.({ file: details }); ctx.hover?.(hit.absolute); }, leave: () => { ctx.pointed?.(null); ctx.hover?.(''); },
            });
          });
          callback(links.length ? links : undefined);
        }, () => callback(undefined));
      },
    };
  }

  // A terminal's links: { term, session: () => its session id, projectId: () => its workspace, say: text => shown in its
  // panel, hover: text => its tooltip, files: whether printed paths are links }. Returns xterm's linkHandler and the
  // handler for the web links addon.
  function attach(ctx) {
    // The link the pointer is over, so a right-click shows the same menu as a click.
    let pointed = null;
    ctx.pointed = value => { pointed = value; };
    const handler = (event, uri) => link(event, uri, ctx);
    const contextMenu = event => {
      if (!pointed) return false;
      if (pointed.uri) link(event, pointed.uri, ctx, true); else file(event, pointed.file, ctx, true);
      return true;
    };
    if (ctx.files && typeof ctx.term.registerLinkProvider === 'function') ctx.term.registerLinkProvider(fileLinks(ctx));
    return {
      handler, contextMenu,
      // For the web links addon's options and the OSC 8 handler: remember the address under the pointer.
      hover: (event, uri) => { pointed = { uri }; }, leave: () => { pointed = null; },
      close: () => { if (open?.ctx === ctx) close(); },
    };
  }
  // A file of the Files panel: the same menu on a right-click. found is { folderId, relative, absolute }; ctx has
  // projectId(), say(text) and open().
  function fileMenu(event, found, ctx) { file(event, found, { term: {}, plain: true, ...ctx }, true); }
  window.relayTerminalLinks = { attach, fileMenu, clickMode, setClickMode, keys, candidates, refused: REFUSED };
})();
