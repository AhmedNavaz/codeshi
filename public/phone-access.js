(() => {
  'use strict';
  const { t, tn } = window.codeshiText;
  const APP_STORE_URL = 'https://apps.apple.com/us/app/codeshi/id6840995268';
  const openExternal = async url => { if (window.relayDesktop?.openExternal) await window.relayDesktop.openExternal(url); else window.open(url, '_blank', 'noopener,noreferrer'); };
  const node = (tag, text, cls) => { const e = document.createElement(tag); if (text !== undefined) e.textContent = text; if (cls) e.className = cls; return e; };
  let target, kit, signature = '', selectedAddress = '', connection = 'local', checking = false, mutating = false, revision = 0, focusPhone = false, lastState = null, appQr = '', showAppQr = false;
  const entry = document.getElementById('connect-phone');
  if (entry) {
    entry.addEventListener('click', async () => { focusPhone = true; await window.relaySettings?.open('phone'); load(true); });
  }
  // The section draws only while it can be seen: in Settings, or wherever else hosts it and says so.
  let shown = null;
  const visible = () => Boolean(target?.isConnected) && Boolean(shown ? shown() : document.getElementById('settings')?.open);
  function seenAgo(at) {
    if (!Number.isFinite(at) || at <= 0) return '';
    const seconds = Math.max(1, Math.floor((Date.now() - at) / 1000));
    if (seconds < 60) return t('just now');
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return t('{minutes}m ago', { minutes });
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return t('{hours}h ago', { hours });
    return t('{days}d ago', { days: Math.floor(hours / 24) });
  }
  function deviceDescription(device, durationText) {
    const lead = device.activeNow ? t('Active now') : device.lastSeenAt ? t('Allowed · last seen {time}', { time: seenAgo(device.lastSeenAt) }) : t('Allowed · not open right now');
    return `${lead}${device.notifications ? ' · ' + t('notifications on') : ''} · ${durationText}`;
  }
  function updateEntry(state) {
    if (!entry) return;
    if (state.remote?.devices.some(item => item.state === 'pending')) connection = 'remote';
    else if (state.devices.some(item => item.state === 'pending')) connection = 'local';
    const devices = [...state.devices, ...(state.remote?.devices || [])];
    const pending = devices.filter(item => item.state === 'pending').length, active = devices.filter(item => item.state === 'active').length;
    const activeNow = devices.filter(item => item.state === 'active' && item.activeNow).length;
    document.getElementById('connect-phone-label').textContent = state.enabled || state.remote?.enabled ? t('Remote access on') : t('Remote access');
    const count = document.getElementById('connect-phone-count'); count.hidden = !pending; count.textContent = String(pending);
    // Green means Codeshi is open on a phone right now. An allowed phone that isn't open stays allowed, but isn't in use.
    entry.dataset.connected = String(activeNow > 0);
    entry.title = pending ? tn(pending, '1 pairing request waiting for approval', '{count} pairing requests waiting for approval') : activeNow ? tn(activeNow, '1 paired phone active now', '{count} paired phones active now') : active ? tn(active, '1 paired phone allowed, not open right now', '{count} paired phones allowed, none open right now') : t('Remote access from your phone or tablet, on the same Wi-Fi or away from home');
  }
  function revealPhone() { if (focusPhone) { focusPhone = false; requestAnimationFrame(() => target?.isConnected && target.scrollIntoView({ block: 'start' })); } }
  function revealQR(qr, requested) {
    if (!requested) return;
    requestAnimationFrame(() => {
      if (qr.isConnected && visible()) {
        qr.scrollIntoView({ block: 'center', inline: 'nearest', behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
      }
    });
  }
  async function load(force = false) {
    if (checking || mutating || (document.hidden && !force && document.documentElement.dataset.smokeTest !== 'true')) return;
    checking = true;
    const request = revision;
    try { const state = await window.relayUI.api('/api/phone'); if (request !== revision) return; updateEntry(state); const next = JSON.stringify(state); if (visible() && (force || next !== signature)) { signature = next; draw(state); } }
    catch (error) { if (!signature && target?.isConnected) { target.replaceChildren(); kit.note(target, error.message || t('Remote access could not be loaded.')); } }
    finally { checking = false; }
  }
  async function action(input) {
    revision++; mutating = true;
    try { const state = await window.relayUI.post('/api/phone', input); signature = JSON.stringify(state); updateEntry(state); draw(state, input.action === 'start' || input.action === 'invite'); }
    finally { mutating = false; }
  }
  async function toggleAppQr() {
    if (showAppQr) { showAppQr = false; if (lastState) draw(lastState); return; }
    if (!appQr) {
      const result = await window.relayUI.post('/api/phone', { action: 'app-qr' });
      if (!result?.qr) throw new Error(t('Could not create the App Store QR code.'));
      appQr = result.qr;
    }
    showAppQr = true;
    if (lastState) draw(lastState);
  }
  function drawAppDownload(rows) {
    kit.row(rows, {
      label: t('Codeshi for iPhone'),
      description: t('Download the iPhone app from the App Store, then scan the QR code for Same Wi-Fi or Away from home in it.'),
      keywords: 'iphone ios app store download mobile remote app qr',
      control: [
        kit.button(showAppQr ? t('Hide QR') : t('Scan QR'), toggleAppQr),
        kit.button(t('Download on App Store ↗'), () => openExternal(APP_STORE_URL)),
      ],
    });
    if (showAppQr && appQr) {
      const qr = node('img', undefined, 'phone-pair-qr'); qr.src = appQr; qr.alt = t('Scan to download Codeshi for iPhone on the App Store'); qr.width = 180; qr.height = 180;
      kit.row(rows, {
        label: t('Scan to download'),
        description: t('Point your iPhone camera at this QR code to open Codeshi on the App Store.'),
        control: qr,
      }).classList.add('phone-qr-row');
    }
  }
  function draw(state, revealInvite = false) {
    lastState = state;
    if (!target?.isConnected) return;
    if (!state.interfaces.some(item => item.address === selectedAddress)) selectedAddress = state.interfaces[0]?.address || '';
    target.replaceChildren();
    const choice = kit.group(target, t('Remote access'), t('See progress, send prompts and answer approvals from the Codeshi app on your iPhone. Keep the computer awake with Codeshi open.'));
    drawAppDownload(choice);
    kit.select(choice, { label: t('Connection'), options: [['local', t('Same Wi-Fi')], ['remote', t('Away from home')]], value: connection, onChange: value => { connection = value; draw(state); } });
    if (connection === 'remote') { drawRemote(state.remote, choice, revealInvite); revealPhone(); return; }
    const rows = choice;
    kit.row(rows, { label: state.enabled ? t('Same-Wi-Fi access is on') : t('Same-Wi-Fi access is off'), description: state.enabled ? t('Only phones you approve can use Codeshi. Turning this off disconnects every phone connected on this network.') : t('Connects the app on this network only, with no internet needed. Off by default and after every restart. Use a network you trust.'), keywords: 'remote access phone mobile wifi wi-fi local network pairing approval', control: kit.button(state.enabled ? t('Turn off') : t('Enable same-Wi-Fi access'), () => action(state.enabled ? { action: 'stop' } : { action: 'start', address: selectedAddress || state.interfaces[0]?.address }), state.enabled ? '' : 'primary') });
    if (!state.enabled) {
      if (state.interfaces.length) {
        kit.select(rows, { label: t('Network'), description: t('Choose the address reachable from your phone.'), options: state.interfaces.map(item => [item.address, `${item.name} · ${item.address}`]), value: selectedAddress || state.interfaces[0].address, onChange: value => { selectedAddress = value; } });
      } else kit.row(rows, { label: t('No private network found'), description: t('Connect to Wi-Fi or Ethernet, then close and reopen Settings.') });
      revealPhone(); return;
    }
    if (state.invite?.qr) {
      const qr = node('img', undefined, 'phone-pair-qr'); qr.src = state.invite.qr; qr.alt = t('Scan to open the one-use Codeshi pairing link'); qr.width = 220; qr.height = 220;
      kit.row(rows, { label: t('Scan to connect'), description: t('Scan this QR code in the Codeshi app. Check that the number on your phone appears below, then allow it here. It works once and expires after five minutes.'), control: qr }).classList.add('phone-qr-row');
      revealQR(qr, revealInvite);
    }
    kit.row(rows, { label: t('Connect another phone'), description: t('Allow local-network access in your firewall if asked. You approve every new phone here.'), control: kit.button(state.invite ? t('New QR code') : t('Show QR code'), () => action({ action: 'invite' })) });
    for (const device of state.devices) {
      const pending = device.state === 'pending';
      kit.row(rows, { label: device.name, description: pending ? t('Check {code} on your phone. Allow gives this phone control of all saved workspaces, including prompts, Stop and approvals.', { code: device.code }) : deviceDescription(device, t('Connected for up to 12 hours, or until you turn off access or quit Codeshi.')), control: pending ? [kit.button(t('Decline'), () => action({ action: 'deny', id: device.id })), kit.button(t('Allow'), () => action({ action: 'allow', id: device.id }), 'primary')] : kit.button(t('Remove device'), () => action({ action: 'revoke', id: device.id }), 'danger') });
    }
    kit.note(target, t('A phone connected here stays connected for up to 12 hours, until you turn this off or quit Codeshi. For a connection that lasts across restarts and works anywhere, use Away from home.'));
    revealPhone();
  }
  function drawRemote(state, rows, revealInvite) {
    if (!state?.configured) { kit.note(target, state?.error || t('Remote access is not configured in this build. Same Wi-Fi pairing is available.')); return; }
    const manage = input => action({ ...input, connection: 'remote' });
    kit.row(rows, { label: state.enabled ? t('Remote access is on') : t('Remote access is off'), description: t('Works over mobile data or another Wi-Fi network. Firebase carries encrypted messages between the paired phone and computer. On the same network, the Codeshi app connects to this computer directly instead, encrypted the same way. Paired phones stay allowed for up to a week and across Codeshi restarts until you turn this off or remove them.'), control: kit.button(state.enabled ? t('Turn off remote access') : t('Enable remote access'), () => manage({ action: state.enabled ? 'stop' : 'start' }), state.enabled ? '' : 'primary') });
    if (state.error) kit.note(target, state.error);
    if (!state.enabled) return;
    if (state.invite) {
      const qr = node('img', undefined, 'phone-pair-qr'); qr.src = state.invite.qr; qr.alt = t('Scan to pair a phone for remote access'); qr.width = 220; qr.height = 220;
      kit.row(rows, { label: t('Scan to connect'), description: t('Scan this QR code in the Codeshi app. Check the number below, then allow the phone. This QR code works once and expires after five minutes.'), control: qr }).classList.add('phone-qr-row');
      revealQR(qr, revealInvite);
    }
    kit.row(rows, { label: t('Connect another phone'), description: t('Every new phone needs approval here.'), control: kit.button(state.invite ? t('New QR code') : t('Show QR code'), () => manage({ action: 'invite' })) });
    for (const device of state.devices) {
      const pending = device.state === 'pending';
      kit.row(rows, { label: device.name, description: pending ? t('Check {code} on your phone. Allow gives it control of saved workspaces, prompts, Stop and approvals.', { code: device.code }) : deviceDescription(device, t('Connected for up to a week and across restarts. Remove it here to disconnect it immediately.')), control: pending ? [kit.button(t('Decline'), () => manage({ action: 'deny', id: device.id })), kit.button(t('Allow'), () => manage({ action: 'allow', id: device.id }), 'primary')] : kit.button(t('Remove device'), () => manage({ action: 'revoke', id: device.id }), 'danger') });
    }
    kit.note(target, t('Both devices need internet. Turn on notifications in the app to get alerts on your lock screen. Same Wi-Fi access has its own on/off control.'));
  }
  // settings(host, kit, isShown): draw the section into host with the Settings kit. A host other than Settings
  // passes isShown, saying whether the section can be seen, so a closed sheet gets no redraws or scrolling.
  window.relayPhone = { settings(host, settingsKit, isShown = null) {
    target = node('div', undefined, 'settings-section'); host.append(target); kit = settingsKit; shown = isShown; signature = '';
    kit.note(target, t('Loading remote access…')); Promise.resolve().then(() => load(true));
  } };
  setInterval(() => load(), 2000); Promise.resolve().then(() => load());
})();
