(() => {
  'use strict';
  // Workspace Deck (#203 Slice 3): a calm bird's-eye view of 2 to 4 workspaces side by side (or in an adaptive 2x2 grid),
  // reusing the live steering cards from companion-lanes.js. Workspaces waiting on an approval, question, failed check or
  // review highlight immediately and optionally float to the front, without reordering under your cursor while focused.
  const $ = id => document.getElementById(id), api = window.relayUI, lanes = window.relayLanes;
  const shell = $('app-shell'), host = $('deck-view'), grid = $('deck-grid');
  const summary = $('deck-summary'), priorityButton = $('deck-priority');
  const menuButton = $('deck-workspaces'), menuLabel = $('deck-workspaces-label'), menu = $('deck-workspaces-menu');
  if (!api || !lanes?.createCard || !shell || !host || !grid) return;

  const MIN = 2, MAX = 4;
  const desktop = window.relayDesktop;
  const scope = typeof location === 'undefined' ? null : new URLSearchParams(location.search).get('workspace');
  const KEY = `codeshi:deck:${scope ? `window:${scope}` : 'main'}`;
  const node = (tag, cls, text) => { const value = document.createElement(tag); if (cls) value.className = cls; if (text !== undefined) value.textContent = text; return value; };

  let ids = [], priority = true, customised = false, open = false, shownOrder = [], pendingReorder = false;
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (saved && typeof saved === 'object') {
      if (Array.isArray(saved.ids)) ids = saved.ids.filter(id => typeof id === 'string').slice(0, MAX);
      if (typeof saved.priority === 'boolean') priority = saved.priority;
      if (typeof saved.customised === 'boolean') customised = saved.customised;
    }
  } catch { /* Saved Deck preferences are a convenience. */ }

  function save() {
    try { localStorage.setItem(KEY, JSON.stringify({ ids, priority, customised })); } catch { /* A convenience only. */ }
  }

  const state = () => api.getState();
  const elsewhere = () => state().windowsElsewhere || [];
  const project = id => state().projects?.find(item => item.id === id) || null;
  const nameOf = id => project(id)?.name || 'Workspace';
  const allAvailable = () => (state().projects || []).filter(item => item.available !== false);
  const localAvailable = () => allAvailable().filter(item => !elsewhere().includes(item.id));
  const canOpen = () => allAvailable().length >= MIN;

  const cards = new Map();

  function waitingCount(item) {
    return (item.id === state().projectId ? state().conversation?.pendingApprovals?.length : item.pendingApprovals) || 0;
  }

  // Pick 2–4 workspaces when first opening Deck, or backfill when a removed/popped-out workspace drops below 2.
  function reconcileIds() {
    const local = localAvailable(), localSet = new Set(local.map(item => item.id));
    let next = ids.filter((id, index) => localSet.has(id) && ids.indexOf(id) === index).slice(0, MAX);
    const targetCount = customised ? Math.min(MIN, local.length) : Math.min(MAX, local.length);
    if (next.length < targetCount) {
      const seeded = [];
      const push = id => { if (id && localSet.has(id) && !next.includes(id) && !seeded.includes(id)) seeded.push(id); };
      push(state().projectId);
      for (const pinned of lanes.ids?.() || []) push(pinned);
      const ranked = [...local].sort((a, b) => (waitingCount(b) - waitingCount(a)) || (Number(Boolean(b.runningConversationId)) - Number(Boolean(a.runningConversationId))));
      for (const item of ranked) push(item.id);
      next = [...next, ...seeded].slice(0, customised ? Math.max(next.length, targetCount) : targetCount);
    }
    if (JSON.stringify(next) !== JSON.stringify(ids)) {
      ids = next;
      save();
    }
    return ids;
  }

  function tierOf(card) {
    if (!card) return 3;
    const [kind] = card.state();
    if (kind === 'question' || kind === 'approval') return 0;
    if (['failed', 'review', 'attention'].includes(kind)) return 1;
    if (kind === 'working' || kind === 'waiting') return 2;
    return 3;
  }
  const priorityTone = tier => tier === 0 ? 'urgent' : tier === 1 ? 'attention' : tier === 2 ? 'active' : 'quiet';

  async function expand(id, taskId = null) {
    if (id && state().projectId !== id) await api.selectProject(id);
    window.relayFlow?.leave?.();
    if (taskId && state().projectId === id) await window.relayTaskThreads?.select?.(taskId);
  }

  async function popOut(id) {
    if (!desktop?.openWorkspaceWindow) return;
    const rest = ids.filter(item => item !== id);
    // Free this window's claim first when popping out its active projectId, so desktop/main.mjs opens a new window.
    if (state().projectId === id && rest[0]) await api.selectProject(rest[0]);
    ids = rest;
    customised = true;
    save();
    const remainingLocal = localAvailable().filter(item => item.id !== id);
    if (ids.length < MIN && remainingLocal.length < MIN) window.relayFlow?.leave?.();
    else sync(true);
    desktop.openWorkspaceWindow(id).catch(error => api.showNotice?.(error.message));
  }

  async function remove(id) {
    if (ids.length <= MIN) {
      const other = ids.find(item => item !== id) || id;
      await expand(other);
      api.announce?.(`Left Workspace Deck; opened ${nameOf(other)}.`);
      return;
    }
    const name = nameOf(id);
    ids = ids.filter(item => item !== id);
    customised = true;
    save();
    if (state().projectId === id && ids[0]) await api.selectProject(ids[0]);
    sync(true);
    api.announce?.(`${name} removed from Workspace Deck.`);
  }

  function ensureCard(id) {
    let card = cards.get(id);
    if (card) return card;
    card = lanes.createCard(id, {
      place: 'in Workspace Deck',
      expandLabel: 'Expand: open in full workspace view',
      closeLabel: 'Remove from Deck',
      onExpand: expand,
      onPopOut: popOut,
      onClose: remove,
      onUpdate: () => { if (open) refreshStatus(false); },
    });
    card.root.classList.add('deck-lane');
    cards.set(id, card);
    return card;
  }

  function clearCards(keepIds = []) {
    const keep = new Set(keepIds);
    for (const [id, card] of [...cards.entries()]) {
      if (!keep.has(id)) {
        cards.delete(id);
        card.destroy();
      }
    }
  }

  const deckContains = target => Boolean(target && (host.contains(target) || grid.contains(target)));

  function computeOrder(force = false) {
    const desired = !priority ? [...ids] : [...ids].sort((a, b) => (tierOf(cards.get(a)) - tierOf(cards.get(b))) || (ids.indexOf(a) - ids.indexOf(b)));
    const sameSet = shownOrder.length === ids.length && ids.every(id => shownOrder.includes(id));
    if (!force && sameSet && deckContains(document.activeElement)) {
      if (JSON.stringify(desired) !== JSON.stringify(shownOrder)) pendingReorder = true;
      return shownOrder;
    }
    pendingReorder = false;
    shownOrder = desired;
    return shownOrder;
  }

  function refreshStatus(forceOrder = false) {
    if (!open) return;
    let needCount = 0, workingCount = 0;
    for (const id of ids) {
      const card = cards.get(id);
      if (!card) continue;
      const tier = tierOf(card), [kind] = card.state();
      card.root.dataset.priority = priorityTone(tier);
      const closeLabel = ids.length <= MIN ? 'Close lane and exit Deck' : 'Remove from Deck';
      if (card.closeButton && card.closeButton.title !== closeLabel) {
        card.closeButton.title = closeLabel;
        card.closeButton.setAttribute('aria-label', closeLabel);
      }
      if (tier <= 1) needCount += 1;
      if (kind === 'working') workingCount += 1;
    }
    const order = computeOrder(forceOrder);
    grid.dataset.count = String(order.length);
    grid.classList.toggle('priority-on', priority);
    const currentChildren = [...grid.children].map(el => el.dataset?.projectId);
    if (JSON.stringify(currentChildren) !== JSON.stringify(order)) {
      const focused = deckContains(document.activeElement) ? document.activeElement : null;
      grid.replaceChildren(...order.map(id => cards.get(id)?.root).filter(Boolean));
      if (focused?.isConnected) focused.focus({ preventScroll: true });
    }
    if (summary) {
      const total = order.length, all = allAvailable().length;
      const parts = [all > total ? `${total} of ${all} workspaces` : `${total} workspaces`];
      if (needCount) parts.push(`${needCount} ${needCount === 1 ? 'needs' : 'need'} you`);
      if (workingCount) parts.push(`${workingCount} working`);
      if (!needCount && !workingCount) parts.push('All quiet');
      const text = parts.join(' · ');
      if (summary.textContent !== text) summary.textContent = text;
      summary.dataset.attention = String(needCount > 0);
    }
    if (priorityButton) priorityButton.setAttribute('aria-pressed', String(priority));
    if (menuLabel) {
      const all = allAvailable().length, text = all > order.length ? `Workspaces (${order.length}/${all})` : `Workspaces (${order.length})`;
      if (menuLabel.textContent !== text) menuLabel.textContent = text;
    }
    if (menu?.matches?.(':popover-open')) fillMenu();
  }

  function renderWindowedFallback() {
    clearCards([]);
    lanes.setDeckIds([]);
    grid.dataset.count = '1';
    const box = node('div', 'deck-empty');
    const title = node('h2', 'deck-empty-title', 'Your other workspaces are open in their own windows');
    const note = node('p', 'deck-empty-note', 'Close another workspace window or add a workspace here to steer two to four workspaces side by side.');
    const actions = node('div', 'deck-empty-actions');
    for (const item of allAvailable().filter(entry => elsewhere().includes(entry.id))) {
      const btn = node('button', 'secondary-button', `Show ${item.name}’s window`);
      btn.type = 'button';
      btn.addEventListener('click', () => desktop?.openWorkspaceWindow?.(item.id).catch(err => api.showNotice?.(err.message)));
      actions.append(btn);
    }
    const back = node('button', 'primary-button', 'Exit Deck');
    back.type = 'button';
    back.addEventListener('click', () => window.relayFlow?.leave?.());
    actions.append(back);
    box.append(title, note, actions);
    grid.replaceChildren(box);
    if (summary) summary.textContent = 'Other workspaces are in separate windows';
  }

  function sync(forceOrder = false) {
    if (!open) return;
    if (!canOpen()) { window.relayFlow?.leave?.(); return; }
    reconcileIds();
    if (ids.length < MIN) { renderWindowedFallback(); return; }
    clearCards(ids);
    for (const id of ids) ensureCard(id);
    lanes.setDeckIds(ids);
    refreshStatus(forceOrder);
  }

  function fillMenu() {
    if (!menu) return;
    const rows = (state().projects || []).map(item => {
      const inDeck = ids.includes(item.id), inWindow = elsewhere().includes(item.id), unavailable = item.available === false;
      const atMin = inDeck && ids.length <= MIN, atMax = !inDeck && !inWindow && ids.length >= MAX;
      const waiting = waitingCount(item);
      const stateWord = unavailable ? 'Folder not found' : inWindow ? 'In another window' : waiting ? `${waiting} waiting` : item.runningConversationId ? 'Working' : inDeck ? 'Shown' : '';
      const tone = unavailable ? 'unavailable' : inWindow ? 'elsewhere' : waiting ? 'waiting' : item.runningConversationId ? 'running' : '';
      const button = node('button', 'header-menu-item deck-menu-item');
      button.type = 'button';
      button.dataset.projectId = item.id;
      button.setAttribute('role', inWindow ? 'menuitem' : 'menuitemcheckbox');
      if (!inWindow) button.setAttribute('aria-checked', String(inDeck));
      button.disabled = unavailable || atMin || atMax;
      button.title = unavailable ? 'Folder not found' : inWindow ? `Bring ${item.name}’s window forward` : atMin ? 'Deck shows 2 to 4 workspaces' : atMax ? 'Showing the maximum of 4 workspaces — uncheck one first' : item.name;
      const mark = node('span', `deck-menu-check${inDeck ? ' checked' : inWindow ? ' window' : ''}`);
      mark.setAttribute('aria-hidden', 'true');
      const name = node('span', 'deck-menu-name', item.name);
      const detail = node('span', `deck-menu-state${tone ? ` ${tone}` : ''}`, stateWord);
      button.append(mark, name, detail);
      button.addEventListener('click', async () => {
        if (inWindow) {
          menu.hidePopover?.();
          desktop?.openWorkspaceWindow?.(item.id).catch(error => api.showNotice?.(error.message));
          return;
        }
        if (inDeck) {
          if (ids.length <= MIN) return;
          ids = ids.filter(entry => entry !== item.id);
          customised = true;
          save();
          if (state().projectId === item.id && ids[0]) await api.selectProject(ids[0]);
        } else {
          if (ids.length >= MAX) return;
          ids = [...ids, item.id];
          customised = true;
          save();
        }
        sync(true);
        fillMenu();
      });
      return button;
    });
    const extra = [];
    if (customised && localAvailable().length > MIN) {
      const reset = node('button', 'header-menu-item deck-menu-reset', 'Reset to active workspaces');
      reset.type = 'button'; reset.setAttribute('role', 'menuitem');
      reset.addEventListener('click', () => { customised = false; ids = []; save(); menu.hidePopover?.(); sync(true); });
      extra.push(reset);
    }
    const create = node('button', 'header-menu-item deck-menu-new', 'New workspace…');
    create.type = 'button'; create.setAttribute('role', 'menuitem');
    create.addEventListener('click', () => { menu.hidePopover?.(); window.relayFlow?.leave?.(); $('create-workspace')?.click(); });
    extra.push(create);
    const sep = node('div', 'workspace-switch-separator'); sep.setAttribute('role', 'separator');
    menu.replaceChildren(...rows, sep, ...extra);
  }

  function show() {
    if (open) return;
    open = true;
    host.hidden = false;
    sync(true);
  }

  function hide() {
    if (!open) return;
    open = false;
    host.hidden = true;
    menu?.hidePopover?.();
    lanes.setDeckIds([]);
    clearCards([]);
    shownOrder = [];
    pendingReorder = false;
  }

  function reveal(id, approvalId = null) {
    if (!open) return false;
    const card = cards.get(id);
    if (!card) return false;
    return card.reveal(approvalId);
  }

  window.codeshiKeyboard?.menu(menu);
  menu?.addEventListener('beforetoggle', event => { if (event.newState === 'open') fillMenu(); });
  menuButton?.addEventListener('click', () => { if (!menu?.showPopover) fillMenu(); });
  priorityButton?.addEventListener('click', () => {
    priority = !priority;
    save();
    refreshStatus(true);
    api.announce?.(priority ? 'Workspaces that need you move to the front.' : 'Workspaces stay in your chosen order.');
  });
  const onFocusOut = event => {
    if (pendingReorder && !deckContains(event.relatedTarget)) refreshStatus(true);
  };
  host.addEventListener('focusout', onFocusOut);
  if (!host.contains(grid)) grid.addEventListener('focusout', onFocusOut);
  window.addEventListener('relay-state', () => { if (open) sync(false); });

  window.relayDeck = {
    show,
    hide,
    isOpen: () => open,
    canOpen,
    ids: () => [...ids],
    reveal,
    expand,
  };
})();
