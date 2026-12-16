(() => {
  'use strict';
  const $ = id => document.getElementById(id), api = window.relayUI, shell = $('app-shell');
  if (!$('sidebar-switch') || !api) return;
  const views = ['workspaces', 'files', 'run', 'git'], panels = { workspaces: $('sidebar-workspaces'), files: $('explorer'), run: $('sidebar-run'), git: $('git-panel') };
  const bar = $('sidebar-project-bar'), projectTrigger = $('sidebar-project-trigger'), projectName = $('sidebar-project-name'), projectStatus = $('sidebar-project-status'), projectChevron = $('sidebar-project-chevron');
  const sep = $('sidebar-project-sep'), folderTrigger = $('sidebar-folder-trigger'), folderName = $('sidebar-folder-name');
  const switcher = $('sidebar-project-popover'), switcherFilter = $('sidebar-project-filter'), switcherList = $('sidebar-project-list');
  const folderMenu = $('sidebar-folder-popover'), folderList = $('sidebar-folder-list');
  const mac = /Mac|iPhone|iPad/.test(navigator.platform || ''), switchHint = mac ? '⌘P' : 'Ctrl+P';
  let active = 'workspaces', switcherIndex = 0, switcherOpener = null, folderOpener = null;
  try { const value = localStorage.getItem('throughline:sidebar-tool'); if (views.includes(value)) active = value; } catch { /* Optional layout. */ }
  const normal = () => window.relayFlow?.view?.() !== 'plan' && !window.relayFlow?.isDeck?.();
  const isOpen = element => Boolean(element?.matches?.(':popover-open'));
  const el = (tag, cls, text) => { const node = document.createElement(tag); if (cls) node.className = cls; if (text !== undefined) node.textContent = text; return node; };
  const currentProject = () => { const state = api.getState(); return state.projects.find(project => project.id === state.projectId) || null; };
  const folderLabel = (project, folder) => {
    const folders = project?.folders || [];
    const repeated = folders.filter(entry => (entry.displayName || entry.name) === (folder.displayName || folder.name)).length > 1;
    return repeated ? folder.name : folder.displayName || folder.name;
  };
  const projectBusy = () => { const state = api.getState(); return Boolean(state.pending || state.projectSaving); };
  const gitRepoFor = folderId => (window.relayGit?.data?.()?.repositories || []).find(repo => repo.folderId === folderId) || null;

  function gitStateBadge(repo) {
    if (!repo) return null;
    if (!repo.available) return el('span', 'sidebar-switcher-note', 'No Git');
    const changed = window.relayGit?.fileTotal ? window.relayGit.fileTotal(repo) : (repo.totalChanges || 0);
    const folders = window.relayGit?.untrackedFolderTotal ? window.relayGit.untrackedFolderTotal(repo) : 0;
    const more = repo.changesClipped ? '+' : '';
    const state = el('span', 'git-repo-state');
    if (changed) state.append(el('span', 'git-repo-count', `${changed}${more}`));
    if (folders) state.append(el('span', 'git-repo-untracked', `${folders} untracked`));
    if (!changed && !folders) state.append(el('span', 'git-repo-clean', 'Clean'));
    return state;
  }

  function closePopovers() {
    if (isOpen(switcher)) switcher.hidePopover?.();
    if (isOpen(folderMenu)) folderMenu.hidePopover?.();
  }

  function positionPopover(popover, centered = false) {
    if (!popover || !isOpen(popover)) return;
    const width = centered ? Math.min(360, Math.max(260, (window.innerWidth || 1000) - 24)) : Math.max(248, Math.min(340, Math.round((bar?.getBoundingClientRect?.().width || 260))));
    popover.style.width = `${width}px`;
    if (centered || !bar || bar.hidden || shell?.classList.contains('sidebar-collapsed')) {
      popover.style.top = '56px';
      popover.style.left = `${Math.max(12, Math.round(((window.innerWidth || 1000) - width) / 2))}px`;
      return;
    }
    const box = bar.getBoundingClientRect?.();
    if (!box) return;
    popover.style.top = `${Math.round(box.bottom + 4)}px`;
    popover.style.left = `${Math.max(8, Math.min(Math.round(box.left), (window.innerWidth || 1000) - width - 8))}px`;
  }

  function syncProjectBar() {
    if (!bar) return;
    const project = currentProject(), on = normal(), showBar = Boolean(on && project && active !== 'workspaces');
    bar.hidden = !showBar;
    if (!showBar) {
      if (isOpen(folderMenu)) folderMenu.hidePopover?.();
      return;
    }
    const state = api.getState(), folders = project.folders || [], multi = folders.length > 1;
    const level = api.sidebarLevel?.(), activeFolderId = api.selectedFolderId?.();
    const activeFolder = folders.find(folder => folder.id === activeFolderId) || folders[0] || null;
    if (projectName) projectName.textContent = project.name;
    if (projectTrigger) {
      projectTrigger.title = `Switch project (${switchHint})`;
      projectTrigger.setAttribute('aria-label', `Project: ${project.name}. Switch project (${switchHint})`);
      projectTrigger.disabled = projectBusy();
    }
    if (projectStatus) {
      const waiting = state.conversation?.pendingApprovals?.length || 0;
      const running = Boolean(project.runningConversationId);
      projectStatus.className = 'sidebar-project-status' + (waiting ? ' waiting' : running ? ' running' : '');
      projectStatus.textContent = waiting ? String(waiting) : '';
      projectStatus.title = waiting ? `${waiting} approval${waiting === 1 ? '' : 's'} waiting` : running ? 'Running' : '';
      projectStatus.hidden = !waiting && !running;
    }
    if (projectChevron) projectChevron.hidden = multi;
    if (sep) sep.hidden = !multi;
    if (folderTrigger) {
      folderTrigger.hidden = !multi;
      folderTrigger.disabled = projectBusy();
      if (multi) {
        // Git inspects one repository at a time, so show the active repo folder there without narrowing Files or Run.
        const label = active === 'git'
          ? (activeFolder ? folderLabel(project, activeFolder) : 'Folder')
          : (level === 'folder' && activeFolder ? folderLabel(project, activeFolder) : 'All folders');
        if (folderName) folderName.textContent = label;
        folderTrigger.title = active === 'git' ? `Repository folder: ${label}. Click to switch` : `Folder: ${label}. Choose All folders or one folder`;
        folderTrigger.setAttribute('aria-label', `Folder: ${label}. Switch folder`);
      }
    }
    if (isOpen(switcher)) renderSwitcher(false);
    if (isOpen(folderMenu)) renderFolderMenu(false);
  }

  function switcherOptions() { return [...(switcherList?.querySelectorAll('[role="option"]') || [])].filter(node => !node.disabled); }

  function highlightSwitcher(index, scroll = true) {
    const options = switcherOptions();
    if (!options.length) {
      switcherIndex = -1;
      switcherFilter?.removeAttribute('aria-activedescendant');
      return;
    }
    switcherIndex = ((index % options.length) + options.length) % options.length;
    options.forEach((option, idx) => option.classList.toggle('highlighted', idx === switcherIndex));
    const current = options[switcherIndex];
    if (current?.id) switcherFilter?.setAttribute('aria-activedescendant', current.id);
    if (scroll) current?.scrollIntoView?.({ block: 'nearest' });
  }

  function renderSwitcher(resetHighlight = false) {
    if (!switcherList) return;
    const state = api.getState(), query = (switcherFilter?.value || '').trim().toLowerCase();
    const busy = projectBusy(), level = api.sidebarLevel?.(), activeFolderId = api.selectedFolderId?.();
    switcherList.replaceChildren();
    let count = 0;
    for (const project of state.projects || []) {
      const folders = project.folders || [], multi = folders.length > 1, isCurrent = project.id === state.projectId;
      const projectMatch = !query || project.name.toLowerCase().includes(query);
      const matchingFolders = multi
        ? folders.filter(folder => !query || projectMatch || folderLabel(project, folder).toLowerCase().includes(query) || String(folder.path || '').toLowerCase().includes(query))
        : [];
      if (!projectMatch && !matchingFolders.length) continue;

      const waiting = isCurrent ? state.conversation?.pendingApprovals?.length || 0 : project.pendingApprovals || 0;
      const running = Boolean(project.runningConversationId);
      const elsewhere = !isCurrent && Boolean(state.windowsElsewhere?.includes(project.id));
      const workspaceSelected = isCurrent && (!multi || (active !== 'git' && level !== 'folder'));

      const row = el('button', 'sidebar-switcher-option workspace' + (isCurrent ? ' current' : '') + (project.available === false ? ' unavailable' : ''));
      row.type = 'button'; row.id = `sidebar-switcher-opt-${count++}`; row.tabIndex = -1; row.disabled = busy;
      row.setAttribute('role', 'option'); row.setAttribute('aria-selected', String(workspaceSelected));
      row.dataset.kind = 'workspace'; row.dataset.projectId = project.id;
      row.title = project.name + (elsewhere ? ' · open in another window' : !isCurrent && window.relayDesktop?.openWorkspaceWindow ? ` · ${mac ? '⌘' : 'Ctrl'}-click to open in a new window` : '');

      const icon = el('span', 'sidebar-switcher-icon workspace'); icon.setAttribute('aria-hidden', 'true');
      const title = el('span', 'sidebar-switcher-name', project.name);
      const meta = el('span', 'sidebar-switcher-meta');
      if (waiting) {
        const badge = el('span', 'workspace-approval-badge', String(waiting));
        badge.title = `${waiting} approval${waiting === 1 ? '' : 's'} waiting`;
        meta.append(badge);
      } else if (running) {
        meta.append(el('span', 'sidebar-switcher-running', 'Running'));
      }
      if (project.available === false) meta.append(el('span', 'sidebar-switcher-note', 'Folder not found'));
      else if (elsewhere) { const win = el('span', 'workspace-window-mark'); win.title = 'Open in another window'; win.setAttribute('aria-hidden', 'true'); meta.append(win); }
      const check = el('span', 'sidebar-switcher-check'); check.setAttribute('aria-hidden', 'true');
      row.append(icon, title, meta, check);
      row.addEventListener('click', event => {
        if ((mac ? event.metaKey : event.ctrlKey) && !isCurrent && api.openInWindow?.(project.id)) { switcher.hidePopover?.(); return; }
        switcher.hidePopover?.();
        if (api.selectScope) api.selectScope(project.id, null); else api.selectProject?.(project.id);
      });
      row.addEventListener('pointerenter', () => { const idx = switcherOptions().indexOf(row); if (idx >= 0) highlightSwitcher(idx, false); });
      switcherList.append(row);

      for (const folder of matchingFolders) {
        const label = folderLabel(project, folder);
        const folderSelected = isCurrent && (active === 'git' ? folder.id === activeFolderId : level === 'folder' && folder.id === activeFolderId);
        const item = el('button', 'sidebar-switcher-option folder' + (folder.available === false ? ' unavailable' : ''));
        item.type = 'button'; item.id = `sidebar-switcher-opt-${count++}`; item.tabIndex = -1; item.disabled = busy;
        item.setAttribute('role', 'option'); item.setAttribute('aria-selected', String(folderSelected));
        item.dataset.kind = 'folder'; item.dataset.projectId = project.id; item.dataset.folderId = folder.id;
        item.title = folder.path + (folder.available === false ? ' · folder not found' : '');

        const fIcon = el('span', 'sidebar-switcher-icon folder'); fIcon.setAttribute('aria-hidden', 'true');
        const fName = el('span', 'sidebar-switcher-name', label);
        const fMeta = el('span', 'sidebar-switcher-meta');
        if (folder.available === false) {
          fMeta.append(el('span', 'sidebar-switcher-note', 'Not found'));
        } else if (isCurrent) {
          const repo = gitRepoFor(folder.id);
          if (repo?.available && repo.branch) fMeta.append(el('span', 'sidebar-switcher-branch', repo.branch));
        }
        const fCheck = el('span', 'sidebar-switcher-check'); fCheck.setAttribute('aria-hidden', 'true');
        item.append(fIcon, fName, fMeta, fCheck);
        item.addEventListener('click', () => {
          switcher.hidePopover?.();
          if (api.selectScope) api.selectScope(project.id, folder.id);
          else { api.selectFolder?.(folder.id, project.id); if (!isCurrent) api.selectProject?.(project.id); }
        });
        item.addEventListener('pointerenter', () => { const idx = switcherOptions().indexOf(item); if (idx >= 0) highlightSwitcher(idx, false); });
        switcherList.append(item);
      }
    }
    if (!count) {
      switcherList.append(el('p', 'sidebar-switcher-empty', query ? 'No matching workspaces or folders.' : 'No workspaces yet.'));
      highlightSwitcher(-1, false);
      return;
    }
    const options = switcherOptions();
    if (resetHighlight) {
      const selectedIdx = query ? 0 : options.findIndex(option => option.getAttribute('aria-selected') === 'true');
      highlightSwitcher(selectedIdx >= 0 ? selectedIdx : 0, true);
    } else {
      highlightSwitcher(Math.min(Math.max(switcherIndex, 0), options.length - 1), false);
    }
  }

  function openProjectSwitcher({ anchor = null } = {}) {
    if (!switcher || !api.getState().projects?.length) return false;
    if (isOpen(folderMenu)) folderMenu.hidePopover?.();
    if (isOpen(switcher)) { switcher.hidePopover?.(); return true; }
    switcherOpener = anchor || document.activeElement;
    if (switcherFilter) switcherFilter.value = '';
    switcher.showPopover?.();
    positionPopover(switcher, !anchor && (!bar || bar.hidden || shell?.classList.contains('sidebar-collapsed')));
    renderSwitcher(true);
    switcherFilter?.focus?.();
    return true;
  }

  function renderFolderMenu(focusSelected = false) {
    if (!folderList) return;
    const project = currentProject(), folders = project?.folders || [];
    folderList.replaceChildren();
    if (!project || folders.length < 2) { if (isOpen(folderMenu)) folderMenu.hidePopover?.(); return; }
    const level = api.sidebarLevel?.(), activeFolderId = api.selectedFolderId?.(), busy = projectBusy(), onGit = active === 'git';
    if (!onGit) {
      const all = el('button', 'sidebar-switcher-option folder-choice all');
      all.type = 'button'; all.tabIndex = -1; all.disabled = busy;
      all.setAttribute('role', 'option'); all.setAttribute('aria-selected', String(level !== 'folder'));
      all.dataset.folderId = '';
      const icon = el('span', 'sidebar-switcher-icon workspace'); icon.setAttribute('aria-hidden', 'true');
      const name = el('span', 'sidebar-switcher-name', 'All folders');
      const meta = el('span', 'sidebar-switcher-meta'); meta.append(el('span', 'sidebar-switcher-note', `${folders.length} folders`));
      const check = el('span', 'sidebar-switcher-check'); check.setAttribute('aria-hidden', 'true');
      all.append(icon, name, meta, check);
      all.addEventListener('click', () => {
        folderMenu.hidePopover?.();
        if (api.selectScope) api.selectScope(project.id, null);
      });
      folderList.append(all);
    }
    for (const folder of folders) {
      const label = folderLabel(project, folder), repo = onGit ? gitRepoFor(folder.id) : null;
      const selected = onGit ? folder.id === activeFolderId : level === 'folder' && folder.id === activeFolderId;
      const option = el('button', 'sidebar-switcher-option folder-choice' + (folder.available === false ? ' unavailable' : ''));
      option.type = 'button'; option.tabIndex = -1; option.disabled = busy;
      option.setAttribute('role', 'option'); option.setAttribute('aria-selected', String(selected));
      option.dataset.folderId = folder.id;
      option.title = folder.path + (folder.available === false ? ' · folder not found' : '');
      const icon = el('span', 'sidebar-switcher-icon folder'); icon.setAttribute('aria-hidden', 'true');
      const name = el('span', 'sidebar-switcher-name', label);
      const meta = el('span', 'sidebar-switcher-meta');
      if (folder.available === false) {
        meta.append(el('span', 'sidebar-switcher-note', 'Not found'));
      } else if (repo) {
        if (repo.available && repo.branch) meta.append(el('span', 'sidebar-switcher-branch', repo.branch));
        const badge = gitStateBadge(repo);
        if (badge) meta.append(badge);
      }
      const check = el('span', 'sidebar-switcher-check'); check.setAttribute('aria-hidden', 'true');
      option.append(icon, name, meta, check);
      option.addEventListener('click', () => {
        folderMenu.hidePopover?.();
        if (api.selectScope) api.selectScope(project.id, folder.id);
        else { api.showFolderLevel?.(); api.selectFolder?.(folder.id, project.id); }
      });
      folderList.append(option);
    }
    if (focusSelected) {
      const options = [...folderList.querySelectorAll('[role="option"]')].filter(node => !node.disabled);
      (options.find(node => node.getAttribute('aria-selected') === 'true') || options[0])?.focus?.();
    }
  }

  function openFolderMenu() {
    const project = currentProject();
    if (!folderMenu || !project || (project.folders || []).length < 2) return false;
    if (isOpen(switcher)) switcher.hidePopover?.();
    if (isOpen(folderMenu)) { folderMenu.hidePopover?.(); return true; }
    folderOpener = folderTrigger;
    folderMenu.showPopover?.();
    positionPopover(folderMenu, false);
    renderFolderMenu(true);
    return true;
  }

  if (projectTrigger) {
    let wasOpen = false;
    projectTrigger.addEventListener('pointerdown', () => { wasOpen = isOpen(switcher); });
    projectTrigger.addEventListener('click', () => {
      const closing = wasOpen; wasOpen = false;
      if (closing && !isOpen(switcher)) return;
      openProjectSwitcher({ anchor: projectTrigger });
    });
  }
  if (folderTrigger) {
    let wasOpen = false;
    folderTrigger.addEventListener('pointerdown', () => { wasOpen = isOpen(folderMenu); });
    folderTrigger.addEventListener('click', () => {
      const closing = wasOpen; wasOpen = false;
      if (closing && !isOpen(folderMenu)) return;
      openFolderMenu();
    });
  }
  switcher?.addEventListener('toggle', event => {
    const open = (event.newState || (isOpen(switcher) ? 'open' : 'closed')) === 'open';
    projectTrigger?.setAttribute('aria-expanded', String(open));
    if (!open) {
      const back = switcherOpener; switcherOpener = null;
      if (back?.isConnected && !back.hidden && !back.closest?.('[hidden]')) back.focus?.();
    }
  });
  folderMenu?.addEventListener('toggle', event => {
    const open = (event.newState || (isOpen(folderMenu) ? 'open' : 'closed')) === 'open';
    folderTrigger?.setAttribute('aria-expanded', String(open));
    if (!open) {
      const back = folderOpener; folderOpener = null;
      if (back?.isConnected && !back.hidden && !back.closest?.('[hidden]')) back.focus?.();
    }
  });
  switcherFilter?.addEventListener('input', () => renderSwitcher(true));
  function handleSwitcherKey(event) {
    if (event.isComposing || !isOpen(switcher)) return;
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      const options = switcherOptions();
      if (!options.length) return;
      event.preventDefault();
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 : switcherIndex + (event.key === 'ArrowDown' ? 1 : -1);
      highlightSwitcher(next, true);
    } else if (event.key === 'Enter') {
      const option = switcherOptions()[switcherIndex];
      if (option) { event.preventDefault(); option.click(); }
    } else if (event.key === 'Escape') {
      event.preventDefault(); switcher.hidePopover?.();
    }
  }
  switcherFilter?.addEventListener('keydown', handleSwitcherKey);
  switcher?.addEventListener('keydown', event => { if (event.target !== switcherFilter) handleSwitcherKey(event); });
  folderList?.addEventListener('keydown', event => {
    const options = [...folderList.querySelectorAll('[role="option"]')].filter(node => !node.disabled);
    if (!options.length) return;
    const index = options.indexOf(document.activeElement);
    const go = next => { event.preventDefault(); options[((next % options.length) + options.length) % options.length]?.focus?.(); };
    if (event.key === 'ArrowDown') go(index < 0 ? 0 : index + 1);
    else if (event.key === 'ArrowUp') go(index < 0 ? options.length - 1 : index - 1);
    else if (event.key === 'Home') go(0);
    else if (event.key === 'End') go(options.length - 1);
    else if (event.key === 'Escape' || event.key === 'Tab') { event.preventDefault(); folderMenu.hidePopover?.(); }
  });
  window.addEventListener('resize', () => {
    if (isOpen(switcher)) positionPopover(switcher, !bar || bar.hidden || shell?.classList.contains('sidebar-collapsed'));
    if (isOpen(folderMenu)) positionPopover(folderMenu, false);
  });

  function sync() {
    const projectId = api.getState().projectId, on = normal();
    for (const view of views) {
      if (!panels[view].closest?.('#flow-detail-body')) panels[view].hidden = !on || active !== view;
      const button = $(`sidebar-tab-${view}`);
      button.setAttribute('aria-selected', String(active === view)); button.tabIndex = active === view ? 0 : -1;
      button.disabled = view !== 'workspaces' && !projectId;
    }
    $('project-commands').hidden = !on || active !== 'run';
    $('status-run')?.setAttribute('aria-pressed', String(active === 'run' && on));
    $('status-terminal')?.setAttribute('aria-pressed', String(on && Boolean(window.relayTerminal?.isOpen?.())));
    if (!panels.git.closest?.('#flow-detail-body')) $('open-git')?.setAttribute('aria-expanded', String(active === 'git' && on));
    for (const id of ['status-terminal', 'status-run']) if ($(id)) $(id).disabled = !projectId;
    syncProjectBar();
  }
  function show(view = 'workspaces') {
    if (!views.includes(view) || !normal() || view !== 'workspaces' && !api.getState().projectId) return;
    active = view;
    closePopovers();
    if (shell?.classList.contains('sidebar-collapsed')) window.relayLayout?.toggleSidebar();
    try { localStorage.setItem('throughline:sidebar-tool', active); } catch { /* Optional layout. */ }
    sync();
    window.dispatchEvent(new CustomEvent('relay-sidebar', { detail: { view: active, tool: active } }));
    if (active === 'run') window.dispatchEvent(new CustomEvent('relay-panel', { detail: { open: true, tool: 'run' } }));
  }
  for (const view of views) $(`sidebar-tab-${view}`).addEventListener('click', () => show(view));
  $('sidebar-switch').addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    const enabled = views.filter(view => !$(`sidebar-tab-${view}`).disabled), index = enabled.indexOf(active);
    const next = event.key === 'Home' ? enabled[0] : event.key === 'End' ? enabled.at(-1) : enabled[(index + (event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : enabled.length - 1)) % enabled.length];
    event.preventDefault(); show(next); $(`sidebar-tab-${next}`)?.focus();
  });
  $('status-run')?.addEventListener('click', () => show(active === 'run' ? 'workspaces' : 'run'));
  $('status-terminal')?.addEventListener('click', () => window.relayTerminal?.toggle ? window.relayTerminal.toggle() : window.relayTerminal?.open());
  // Compatibility for command-palette and Flow callers. There is no bottom panel.
  const showTool = tool => tool === 'terminal' ? window.relayTerminal?.open() : show('run');
  window.relayPanel = {
    show: showTool,
    hide: () => { if (active === 'run') show('workspaces'); window.relayTabs?.showChat(); },
    toggle: tool => tool === 'run' ? show(active === 'run' ? 'workspaces' : 'run') : window.relayTerminal?.toggle ? window.relayTerminal.toggle() : showTool('terminal'),
    isOpen: tool => normal() && (tool === 'run' ? active === 'run' : tool === 'terminal' ? Boolean(window.relayTerminal?.isOpen()) : active === 'run' || Boolean(window.relayTerminal?.isOpen())),
    active: () => window.relayTerminal?.isOpen() ? 'terminal' : active === 'run' ? 'run' : null,
  };
  window.relaySidebar = { show, hide: () => show('workspaces'), active: () => active, sync, syncProjectBar, openProjectSwitcher, openFolderMenu, projectBar: Boolean(bar) };
  window.addEventListener('relay-state', () => { if (!api.getState().projectId) active = 'workspaces'; sync(); });
  window.addEventListener('relay-flow', sync);
  window.addEventListener('relay-tabs', sync);
  sync();
})();
