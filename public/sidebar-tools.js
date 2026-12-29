(() => {
  'use strict';
  const $ = id => document.getElementById(id), api = window.relayUI, shell = $('app-shell');
  if (!$('sidebar-switch') || !api) return;
  const views = ['workspaces', 'files', 'run', 'git'], panels = { workspaces: $('sidebar-workspaces'), files: $('explorer'), run: $('sidebar-run'), git: $('git-panel') };
  const bar = $('sidebar-project-bar'), projectTrigger = $('sidebar-project-trigger'), projectName = $('sidebar-project-name'), projectStatus = $('sidebar-project-status'), otherStatus = $('sidebar-other-status'), projectChevron = $('sidebar-project-chevron');
  const folderTrigger = $('sidebar-folder-trigger'), folderKicker = $('sidebar-folder-kicker'), folderName = $('sidebar-folder-name');
  const switcher = $('sidebar-project-popover'), switcherFilter = $('sidebar-project-filter'), switcherList = $('sidebar-project-list');
  const switcherNew = $('sidebar-switcher-new'), switcherSettings = $('sidebar-switcher-settings');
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
    const viewportWidth = window.innerWidth || 1000;
    const width = Math.min(viewportWidth - 24, popover === switcher ? Math.max(240, Math.round(bar?.getBoundingClientRect?.().width || 240)) : Math.max(280, Math.round(bar?.getBoundingClientRect?.().width || 280)));
    popover.style.width = `${width}px`;
    if (centered || !bar || bar.hidden || shell?.classList.contains('sidebar-collapsed')) {
      popover.style.top = '56px';
      popover.style.left = `${Math.max(12, Math.round(((window.innerWidth || 1000) - width) / 2))}px`;
      return;
    }
    const box = (popover === folderMenu ? folderTrigger : projectTrigger)?.getBoundingClientRect?.();
    if (!box) return;
    popover.style.top = `${Math.round(box.bottom + 4)}px`;
    popover.style.left = `${Math.max(8, Math.min(Math.round(box.left), (window.innerWidth || 1000) - width - 8))}px`;
  }

  function syncProjectBar() {
    if (!bar) return;
    const state = api.getState(), project = currentProject(), on = normal(), busy = projectBusy();
    bar.hidden = !on;
    if (!on) {
      closePopovers();
      return;
    }
    if (switcherNew) switcherNew.disabled = busy;
    if (switcherSettings) {
      switcherSettings.hidden = !project;
      switcherSettings.disabled = !project || busy;
    }
    if (!project) {
      if (projectName) projectName.textContent = state.projects?.length ? 'Choose workspace' : 'No workspaces';
      if (projectTrigger) {
        projectTrigger.title = state.projects?.length ? `Switch workspace (${switchHint})` : 'No workspaces yet';
        projectTrigger.setAttribute('aria-label', projectTrigger.title);
        projectTrigger.disabled = busy || !state.projects?.length;
      }
      if (projectStatus) projectStatus.hidden = true;
      if (otherStatus) otherStatus.hidden = true;
      if (projectChevron) projectChevron.hidden = !state.projects?.length;
      if (folderTrigger) folderTrigger.hidden = true;
      return;
    }
    const folders = project.folders || [], multi = folders.length > 1;
    const level = api.sidebarLevel?.(), activeFolderId = api.selectedFolderId?.();
    const activeFolder = folders.find(folder => folder.id === activeFolderId) || folders[0] || null;
    if (projectName) projectName.textContent = project.name;
    if (projectTrigger) {
      projectTrigger.title = `Switch workspace (${switchHint})`;
      projectTrigger.setAttribute('aria-label', `Workspace: ${project.name}. Switch workspace (${switchHint})`);
      projectTrigger.disabled = busy;
    }
    if (projectChevron) projectChevron.hidden = false;
    if (projectStatus) {
      const waiting = state.conversation?.pendingApprovals?.length || 0;
      const running = Boolean(project.runningConversationId);
      projectStatus.className = 'sidebar-project-status' + (waiting ? ' waiting' : running ? ' running' : '');
      projectStatus.textContent = waiting ? String(waiting) : '';
      projectStatus.title = waiting ? `${waiting} approval${waiting === 1 ? '' : 's'} waiting` : running ? 'Running' : '';
      projectStatus.hidden = !waiting && !running;
    }
    if (otherStatus) {
      const others = (state.projects || []).filter(entry => entry.id !== state.projectId);
      const otherWaiting = others.reduce((sum, entry) => sum + (entry.pendingApprovals || 0), 0);
      const otherRunning = others.filter(entry => entry.runningConversationId).length;
      otherStatus.className = 'sidebar-other-status' + (otherWaiting ? ' waiting' : otherRunning ? ' running' : '');
      otherStatus.textContent = otherWaiting ? String(otherWaiting) : '';
      otherStatus.title = otherWaiting
        ? `${otherWaiting} approval${otherWaiting === 1 ? '' : 's'} waiting in other workspaces`
        : otherRunning
          ? `${otherRunning} other workspace${otherRunning === 1 ? '' : 's'} running`
          : '';
      otherStatus.hidden = !otherWaiting && !otherRunning;
    }
    if (folderTrigger) {
      folderTrigger.hidden = !multi;
      folderTrigger.disabled = busy;
      if (multi) {
        // Git inspects one repository at a time, so show the active repo folder there without narrowing Files or Run.
        const onGit = active === 'git';
        const label = onGit
          ? (activeFolder ? folderLabel(project, activeFolder) : 'Folder')
          : (level === 'folder' && activeFolder ? folderLabel(project, activeFolder) : 'All folders');
        if (folderKicker) folderKicker.textContent = onGit ? 'Repository' : 'Folder';
        if (folderName) folderName.textContent = label;
        folderTrigger.title = onGit ? `Repository folder: ${label}. Click to switch` : `Folder: ${label}. Choose All folders or one folder`;
        folderTrigger.setAttribute('aria-label', `${onGit ? 'Repository' : 'Folder'}: ${label}. Switch folder`);
      }
    }
    if (isOpen(switcher)) renderSwitcher(false);
    if (isOpen(folderMenu)) renderFolderMenu(false);
  }

  function switcherOptions() { return [...(switcherList?.querySelectorAll('[role="option"]') || [])].filter(node => !node.disabled); }

  function highlightSwitcher(index, scroll = true) {
    const options = switcherOptions();
    switcherList?.querySelectorAll('.highlighted').forEach(node => node.classList.remove('highlighted'));
    if (!options.length) {
      switcherIndex = -1;
      switcherFilter?.removeAttribute('aria-activedescendant');
      return;
    }
    switcherIndex = ((index % options.length) + options.length) % options.length;
    options.forEach((option, idx) => {
      const on = idx === switcherIndex;
      if (on) {
        option.classList.add('highlighted');
        option.closest?.('.sidebar-switcher-row')?.classList.add('highlighted');
      }
    });
    const current = options[switcherIndex];
    if (current?.id) switcherFilter?.setAttribute('aria-activedescendant', current.id);
    if (scroll) current?.scrollIntoView?.({ block: 'nearest' });
  }

  function renderSwitcher(resetHighlight = false) {
    if (!switcherList) return;
    const state = api.getState(), query = (switcherFilter?.value || '').trim().toLowerCase();
    const busy = projectBusy();
    const canOpenWindow = Boolean(window.relayDesktop?.openWorkspaceWindow);
    switcherList.replaceChildren();
    let count = 0;
    for (const project of state.projects || []) {
      const isCurrent = project.id === state.projectId;
      const projectMatch = !query || project.name.toLowerCase().includes(query) || String(project.path || '').toLowerCase().includes(query);
      if (!projectMatch) continue;

      const waiting = isCurrent ? state.conversation?.pendingApprovals?.length || 0 : project.pendingApprovals || 0;
      const running = Boolean(project.runningConversationId);
      const elsewhere = !isCurrent && Boolean(state.windowsElsewhere?.includes(project.id));
      const workspaceSelected = isCurrent;

      const group = el('div', 'sidebar-switcher-row' + (workspaceSelected ? ' selected' : ''));
      const row = el('button', 'sidebar-switcher-option workspace' + (isCurrent ? ' current' : '') + (project.available === false ? ' unavailable' : ''));
      row.type = 'button'; row.id = `sidebar-switcher-opt-${count++}`; row.tabIndex = -1; row.disabled = busy;
      row.setAttribute('role', 'option'); row.setAttribute('aria-selected', String(workspaceSelected));
      row.dataset.kind = 'workspace'; row.dataset.projectId = project.id;
      row.title = project.name + (elsewhere ? ' · open in another window' : !isCurrent && canOpenWindow ? ` · ${mac ? '⌘' : 'Ctrl'}-click to open in a new window` : '');

      const title = el('span', 'sidebar-switcher-name', project.name);
      const details = el('span', 'sidebar-switcher-details');
      details.append(title);
      const meta = el('span', 'sidebar-switcher-meta');
      if (waiting) {
        const badge = el('span', 'workspace-approval-badge', String(waiting));
        badge.title = `${waiting} approval${waiting === 1 ? '' : 's'} waiting`;
        meta.append(badge);
      } else if (running) {
        meta.append(el('span', 'sidebar-switcher-running', 'Running'));
      }
      if (project.available === false) meta.append(el('span', 'sidebar-switcher-note', 'Folder not found'));
      else if (elsewhere && !canOpenWindow) { const win = el('span', 'workspace-window-mark'); win.title = 'Open in another window'; win.setAttribute('aria-hidden', 'true'); meta.append(win); }
      const check = el('span', 'sidebar-switcher-check'); check.setAttribute('aria-hidden', 'true');
      row.append(details, meta, check);
      row.addEventListener('click', event => {
        if ((mac ? event.metaKey : event.ctrlKey) && !isCurrent && api.openInWindow?.(project.id)) { switcher.hidePopover?.(); return; }
        switcher.hidePopover?.();
        if (api.selectScope) api.selectScope(project.id, null); else api.selectProject?.(project.id);
      });
      row.addEventListener('auxclick', event => {
        if (event.button === 1 && !isCurrent && api.openInWindow?.(project.id)) {
          event.preventDefault();
          switcher.hidePopover?.();
        }
      });
      row.addEventListener('contextmenu', event => {
        if (window.relayDesktop?.workspaceMenu && api.workspaceContextMenu) {
          event.preventDefault();
          switcher.hidePopover?.();
          api.workspaceContextMenu(project.id);
        }
      });
      row.addEventListener('pointerenter', () => { const idx = switcherOptions().indexOf(row); if (idx >= 0) highlightSwitcher(idx, false); });
      group.append(row);

      if (!isCurrent && project.available !== false && canOpenWindow) {
        const winBtn = el('button', 'sidebar-switcher-action window' + (elsewhere ? ' elsewhere' : ''));
        winBtn.type = 'button'; winBtn.disabled = busy;
        const winLabel = elsewhere ? `Show ${project.name} window` : `Open ${project.name} in a new window`;
        winBtn.title = winLabel;
        winBtn.setAttribute('aria-label', winLabel);
        winBtn.setAttribute('data-action', 'open-window');
        winBtn.dataset.projectId = project.id;
        winBtn.addEventListener('click', event => {
          event.stopPropagation();
          switcher.hidePopover?.();
          api.openInWindow?.(project.id);
        });
        group.append(winBtn);
      }

      switcherList.append(group);

    }
    if (!count) {
      switcherList.append(el('p', 'sidebar-switcher-empty', query ? 'No matching workspaces.' : 'No workspaces yet.'));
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
      const name = el('span', 'sidebar-switcher-name', 'All folders');
      const meta = el('span', 'sidebar-switcher-meta'); meta.append(el('span', 'sidebar-switcher-note', `${folders.length} folders`));
      const check = el('span', 'sidebar-switcher-check'); check.setAttribute('aria-hidden', 'true');
      all.append(name, meta, check);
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
  switcherNew?.addEventListener('click', () => {
    switcherOpener = null;
    closePopovers();
    $('create-workspace')?.click();
  });
  switcherSettings?.addEventListener('click', () => {
    const id = api.getState().projectId;
    switcherOpener = null;
    closePopovers();
    if (id) api.openWorkspaceOptions?.(id);
  });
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
    // Let focused actions (new window, new workspace, settings) handle Enter themselves.
    if (event.target?.closest?.('.sidebar-switcher-action, .sidebar-switcher-footer-btn') && event.key !== 'Escape') return;
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      const options = switcherOptions();
      if (!options.length) return;
      event.preventDefault();
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 : switcherIndex + (event.key === 'ArrowDown' ? 1 : -1);
      highlightSwitcher(next, true);
    } else if (event.key === 'Enter') {
      const option = switcherOptions()[switcherIndex];
      if (option) {
        event.preventDefault();
        if ((mac ? event.metaKey : event.ctrlKey) && option.dataset.kind === 'workspace' && option.dataset.projectId && option.dataset.projectId !== api.getState().projectId && api.openInWindow?.(option.dataset.projectId)) {
          switcher.hidePopover?.();
          return;
        }
        option.click();
      }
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
    const projectId = api.getState().projectId, on = normal(), hasProject = Boolean(projectId);
    const collapsed = Boolean(shell?.classList.contains('sidebar-collapsed'));
    for (const view of views) {
      if (!panels[view].closest?.('#flow-detail-body')) panels[view].hidden = !on || active !== view;
      const button = $(`sidebar-tab-${view}`);
      const selected = active === view;
      button.setAttribute('aria-selected', String(selected));
      button.tabIndex = selected ? 0 : -1;
      button.disabled = view !== 'workspaces' && !hasProject;
    }
    $('project-commands').hidden = !on || !hasProject || active !== 'run';
    $('status-run')?.setAttribute('aria-pressed', String(hasProject && active === 'run' && on && !collapsed));
    $('status-terminal')?.setAttribute('aria-pressed', String(on && Boolean(window.relayTerminal?.isOpen?.())));
    if (!panels.git.closest?.('#flow-detail-body')) $('open-git')?.setAttribute('aria-expanded', String(hasProject && active === 'git' && on && !collapsed));
    for (const id of ['status-terminal', 'status-run']) if ($(id)) $(id).disabled = !hasProject;
    syncProjectBar();
  }
  function show(view = 'workspaces') {
    if (!views.includes(view) || !normal() || view !== 'workspaces' && !api.getState().projectId) return;
    const wasCollapsed = Boolean(shell?.classList.contains('sidebar-collapsed'));
    const reselect = active === view && !wasCollapsed;
    active = view;
    closePopovers();
    if (wasCollapsed) window.relayLayout?.toggleSidebar();
    try { localStorage.setItem('throughline:sidebar-tool', active); } catch { /* Optional layout. */ }
    sync();
    window.dispatchEvent(new CustomEvent('relay-sidebar', { detail: { view: active, tool: active, reselect } }));
    if (active === 'run') window.dispatchEvent(new CustomEvent('relay-panel', { detail: { open: true, tool: 'run' } }));
  }
  function hide() {
    show('workspaces');
  }
  for (const view of views) $(`sidebar-tab-${view}`).addEventListener('click', () => show(view));
  $('sidebar-switch').addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    const enabled = views.filter(view => !$(`sidebar-tab-${view}`).disabled);
    if (!enabled.length) return;
    const index = enabled.indexOf(active);
    const next = event.key === 'Home' ? enabled[0] : event.key === 'End' ? enabled.at(-1) : enabled[(index + (event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : enabled.length - 1)) % enabled.length];
    event.preventDefault(); show(next); $(`sidebar-tab-${next}`)?.focus();
  });
  $('status-run')?.addEventListener('click', () => show(active === 'run' && !shell?.classList.contains('sidebar-collapsed') ? 'workspaces' : 'run'));
  $('status-terminal')?.addEventListener('click', () => window.relayTerminal?.toggle ? window.relayTerminal.toggle() : window.relayTerminal?.open());
  // Compatibility for command-palette and Flow callers. There is no bottom panel.
  const showTool = tool => tool === 'terminal' ? window.relayTerminal?.open() : show('run');
  window.relayPanel = {
    show: showTool,
    hide: () => { if (active === 'run') show('workspaces'); window.relayTabs?.showChat(); },
    toggle: tool => tool === 'run' ? show(active === 'run' && !shell?.classList.contains('sidebar-collapsed') ? 'workspaces' : 'run') : window.relayTerminal?.toggle ? window.relayTerminal.toggle() : showTool('terminal'),
    isOpen: tool => normal() && (tool === 'run' ? active === 'run' && !shell?.classList.contains('sidebar-collapsed') : tool === 'terminal' ? Boolean(window.relayTerminal?.isOpen()) : (active === 'run' && !shell?.classList.contains('sidebar-collapsed')) || Boolean(window.relayTerminal?.isOpen())),
    active: () => window.relayTerminal?.isOpen() ? 'terminal' : active === 'run' ? 'run' : null,
  };
  window.relaySidebar = { show, hide, active: () => active, sync, syncProjectBar, openProjectSwitcher, openFolderMenu, projectBar: Boolean(bar) };
  window.addEventListener('relay-state', () => { if (!api.getState().projectId) active = 'workspaces'; sync(); });
  window.addEventListener('relay-flow', sync);
  window.addEventListener('relay-tabs', sync);
  window.addEventListener('relay-layout', sync);
  sync();
})();
