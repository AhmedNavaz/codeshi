import { execFile, spawn as spawnProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { commandEnvironment } from './resolve-binary.mjs';

// Simulators on the phone: pictures of the iOS simulators and Android emulators running on this computer, for seeing
// what an app looks like from anywhere.
// - iOS, through Xcode's simctl: pictures, opening a link in the simulator, and light or dark appearance. Apple gives
//   simctl no way to tap, so taps and typing work only when Meta's idb is installed (`brew install idb-companion` and
//   `pip install fb-idb`).
// - Android, through adb: pictures, taps, swipes, typing and the Back and Home buttons.
// On the desktop, the Devices tab (public/devices.js) also lists every simulator and emulator, running or not, and
// starts and shuts them down: simctl boot and shutdown, and the Android SDK's emulator for an AVD.
// Every command is run with its arguments as a list, never through a shell; text typed into an Android emulator is
// escaped for the emulator's own shell.
const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
const ID = /^[A-Za-z0-9._:-]{1,80}$/;

function run(file, args, { timeout = 10_000, encoding = 'utf8', maxBuffer = 4 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout, encoding, maxBuffer, env: commandEnvironment(), windowsHide: true }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
  });
}
function findTool(name, extra = []) {
  const env = commandEnvironment(), places = [...extra, ...(env.PATH || env.Path || '').split(path.delimiter)].filter(place => place && path.isAbsolute(place));
  for (const place of places) {
    const file = path.join(place, process.platform === 'win32' ? `${name}.exe` : name);
    try { if (fs.statSync(file).isFile()) return file; } catch { /* The next place. */ }
  }
  return null;
}
const sdkHomes = () => [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT, path.join(os.homedir(), 'Library', 'Android', 'sdk'), path.join(os.homedir(), 'Android', 'Sdk'), process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Android', 'Sdk')].filter(Boolean);
const AVD = /^[A-Za-z0-9._-]{1,80}$/;
const androidHomes = () => [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT, path.join(os.homedir(), 'Library', 'Android', 'sdk'), path.join(os.homedir(), 'Android', 'Sdk')].filter(Boolean).map(home => path.join(home, 'platform-tools'));

// What `simctl list devices booted -j` says, as the phone's list.
export function bootedSimulators(json) {
  const devices = [];
  for (const [runtime, list] of Object.entries(json?.devices || {})) for (const device of list || []) {
    if (device?.state !== 'Booted' || !ID.test(device.udid || '')) continue;
    const version = /SimRuntime\.(\w+)-(\d+)-(\d+)/.exec(runtime);
    devices.push({ id: `ios:${device.udid}`, platform: 'ios', name: String(device.name || 'Simulator').slice(0, 60), os: version ? `${version[1]} ${version[2]}.${version[3]}` : '' });
  }
  return devices;
}
// What `simctl list devices available -j` says: every simulator, running or not, newest system first.
export function allSimulators(json) {
  const devices = [];
  for (const [runtime, list] of Object.entries(json?.devices || {})) for (const device of list || []) {
    if (device?.isAvailable === false || !ID.test(device?.udid || '')) continue;
    const version = /SimRuntime\.(\w+)-(\d+)-(\d+)/.exec(runtime);
    const state = device.state === 'Booted' ? 'booted' : device.state === 'Booting' ? 'booting' : device.state === 'Shutting Down' ? 'stopping' : 'shutdown';
    devices.push({ id: `ios:${device.udid}`, platform: 'ios', kind: 'simulator', udid: device.udid, name: String(device.name || 'Simulator').slice(0, 60), os: version ? `${version[1]} ${version[2]}.${version[3]}` : '', family: version?.[1] || '', version: version ? Number(version[2]) * 100 + Number(version[3]) : 0, state });
  }
  const order = { iOS: 0, watchOS: 2, tvOS: 3, xrOS: 4 };
  return devices.sort((a, b) => (a.state === 'booted' ? 0 : 1) - (b.state === 'booted' ? 0 : 1) || (order[a.family] ?? 1) - (order[b.family] ?? 1) || (/^iPhone/.test(b.name) ? 1 : 0) - (/^iPhone/.test(a.name) ? 1 : 0) || b.version - a.version || a.name.localeCompare(b.name));
}
// What `emulator -list-avds` says: one AVD name a line. The emulator also prints notices, which aren't names.
export function avdNames(text) {
  return String(text || '').split(/\r?\n/).map(line => line.trim()).filter(line => AVD.test(line));
}
// What `adb devices -l` says: running devices and emulators, with their model.
export function androidDevices(text) {
  return String(text || '').split('\n').slice(1).map(line => line.trim()).filter(Boolean).map(line => {
    const [serial, state] = line.split(/\s+/), model = /model:(\S+)/.exec(line)?.[1];
    return state === 'device' && ID.test(serial) ? { id: `android:${serial}`, platform: 'android', name: (model || serial).replace(/_/g, ' ').slice(0, 60), os: 'Android', emulator: serial.startsWith('emulator-') } : null;
  }).filter(Boolean);
}
// Text for `adb shell input text`: printable ASCII only, spaces as %s and everything else escaped for the emulator's shell.
export function adbText(text) {
  const value = String(text ?? '');
  if (!value || value.length > 500 || /[^\x20-\x7e]/.test(value)) fail('Type up to 500 plain characters (letters, digits and punctuation) into an Android emulator.');
  return value.replace(/[^A-Za-z0-9 ]/g, character => `\\${character}`).replace(/ /g, '%s');
}

export function createSimulators({ platform = process.platform, exec = run, spawn = spawnProcess, now = Date.now, tools = { xcrun: () => (platform === 'darwin' ? '/usr/bin/xcrun' : null), adb: () => findTool('adb', androidHomes()), idb: () => findTool('idb'), emulator: () => findTool('emulator', sdkHomes().map(home => path.join(home, 'emulator'))), open: () => (platform === 'darwin' ? '/usr/bin/open' : null) }, resize = null, sips = platform === 'darwin' ? '/usr/bin/sips' : null } = {}) {
  const sizes = new Map(), starting = new Map(), avdOf = new Map();
  // Every simulator and emulator for the desktop's Devices tab: iOS simulators in any state, Android AVDs whether running
  // or not, and phones connected with USB debugging. An AVD that was just started shows as starting until adb sees it.
  async function devices() {
    const xcrun = tools.xcrun(), adb = tools.adb(), idb = tools.idb(), emulator = tools.emulator?.() || null;
    const [ios, running, avds] = await Promise.all([
      xcrun ? exec(xcrun, ['simctl', 'list', 'devices', 'available', '-j'], { timeout: 15_000 }).then(text => allSimulators(JSON.parse(text))).catch(() => []) : [],
      adb ? exec(adb, ['devices', '-l'], { timeout: 6000 }).then(androidDevices).catch(() => []) : [],
      emulator ? exec(emulator, ['-list-avds'], { timeout: 10_000 }).then(avdNames).catch(() => []) : [],
    ]);
    const android = [];
    for (const device of running) {
      const serial = device.id.slice('android:'.length);
      if (device.emulator && !avdOf.has(serial) && adb) {
        const name = await exec(adb, ['-s', serial, 'emu', 'avd', 'name'], { timeout: 3000 }).then(text => String(text).split(/\r?\n/)[0].trim()).catch(() => '');
        if (AVD.test(name)) avdOf.set(serial, name);
      }
      const avd = device.emulator ? avdOf.get(serial) || null : null;
      if (avd) starting.delete(avd);
      android.push({ ...device, kind: device.emulator ? 'emulator' : 'device', serial, avd, name: avd ? avd.replace(/_/g, ' ') : device.name, state: 'booted', taps: true });
    }
    for (const [avd, at] of starting) if (now() - at > 180_000) starting.delete(avd);
    for (const avd of avds) {
      if (android.some(device => device.avd === avd)) continue;
      android.push({ id: `avd:${avd}`, platform: 'android', kind: 'emulator', avd, serial: null, name: avd.replace(/_/g, ' '), os: 'Android', state: starting.has(avd) ? 'booting' : 'shutdown', taps: true });
    }
    for (const serial of avdOf.keys()) if (!running.some(device => device.id === `android:${serial}`)) avdOf.delete(serial);
    return {
      devices: [...ios.map(device => ({ ...device, taps: Boolean(idb) })), ...android],
      tools: { xcode: Boolean(xcrun), adb: Boolean(adb), idb: Boolean(idb), emulator: Boolean(emulator) },
      platform,
    };
  }
  async function boot(id) {
    const value = String(id || '');
    if (value.startsWith('avd:')) {
      const avd = value.slice(4), emulator = tools.emulator?.();
      if (!AVD.test(avd)) fail('Choose an Android emulator.');
      if (!emulator) fail('Starting an Android emulator needs the Android SDK’s emulator. Install it with Android Studio’s SDK Manager.', 409);
      if (!avdNames(await exec(emulator, ['-list-avds'], { timeout: 10_000 }).catch(() => '')).includes(avd)) fail('That emulator isn’t in Android Studio’s list anymore.', 404);
      // The emulator runs on its own, in its own window, and keeps running if Codeshi quits.
      const child = spawn(emulator, ['-avd', avd], { detached: true, stdio: 'ignore', env: commandEnvironment(), windowsHide: true });
      child.on?.('error', () => starting.delete(avd));
      child.unref?.();
      starting.set(avd, now());
      return { done: true, state: 'booting' };
    }
    const { platform: kind, serial } = parse(value);
    if (kind !== 'ios') fail('That Android device is already running.', 409);
    const xcrun = tools.xcrun(); if (!xcrun) fail('iOS simulators need Xcode on this Mac.', 409);
    try { await exec(xcrun, ['simctl', 'boot', serial], { timeout: 120_000 }); }
    catch (error) { if (!/current state: Booted/i.test(String(error?.stderr || error?.message || ''))) fail(`That simulator didn’t start. ${String(error?.stderr || error?.message || '').trim().split('\n').pop()}`.trim(), 409); }
    return { done: true, state: 'booted' };
  }
  async function shutdown(id) {
    const { platform: kind, serial } = parse(id);
    if (kind === 'ios') {
      const xcrun = tools.xcrun(); if (!xcrun) fail('iOS simulators need Xcode on this Mac.', 409);
      try { await exec(xcrun, ['simctl', 'shutdown', serial], { timeout: 60_000 }); }
      catch (error) { if (!/current state: Shutdown/i.test(String(error?.stderr || error?.message || ''))) fail('That simulator didn’t shut down.', 409); }
    } else {
      if (!serial.startsWith('emulator-')) fail('Codeshi shuts down emulators only. Unplug a phone to disconnect it.', 409);
      const adb = tools.adb(); if (!adb) fail('Android emulators need adb from the Android SDK.', 409);
      await exec(adb, ['-s', serial, 'emu', 'kill'], { timeout: 15_000 }).catch(() => fail('That emulator didn’t shut down.', 409));
    }
    sizes.delete(id);
    return { done: true };
  }
  // Apple's Simulator app, showing this simulator. An Android emulator has a window of its own.
  async function showWindow(id) {
    const { platform: kind, serial } = parse(id), open = tools.open?.();
    if (kind !== 'ios') fail('An Android emulator shows in its own window.', 409);
    if (!open) fail('Apple’s Simulator app is on macOS only.', 409);
    await exec(open, ['-a', 'Simulator', '--args', '-CurrentDeviceUDID', serial], { timeout: 15_000 });
    return { done: true };
  }
  async function list() {
    const xcrun = tools.xcrun(), adb = tools.adb(), idb = tools.idb();
    const [ios, android] = await Promise.all([
      xcrun ? exec(xcrun, ['simctl', 'list', 'devices', 'booted', '-j']).then(text => bootedSimulators(JSON.parse(text))).catch(() => []) : [],
      adb ? exec(adb, ['devices', '-l'], { timeout: 6000 }).then(androidDevices).catch(() => []) : [],
    ]);
    return {
      devices: [...ios.map(device => ({ ...device, taps: Boolean(idb) })), ...android.map(device => ({ ...device, taps: true }))],
      tools: { xcode: Boolean(xcrun), adb: Boolean(adb), idb: Boolean(idb) },
    };
  }
  function parse(id) {
    const match = /^(ios|android):([A-Za-z0-9._:-]{1,80})$/.exec(String(id || ''));
    if (!match) fail('Choose a running simulator.');
    return { platform: match[1], serial: match[2] };
  }
  // A picture as a JPEG no taller than 1400 pixels, with its full size for taps.
  async function shot(id) {
    const { platform: kind, serial } = parse(id);
    let image;
    if (kind === 'ios') {
      const xcrun = tools.xcrun(); if (!xcrun) fail('iOS simulators need Xcode on this Mac.', 409);
      // simctl writes its picture only to a file (given `-`, it makes a file named "-"), so it goes to a new folder.
      const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'codeshi-sim-')), file = path.join(folder, 'screen.jpg');
      try {
        await exec(xcrun, ['simctl', 'io', serial, 'screenshot', '--type=jpeg', file], { timeout: 15_000 });
        image = fs.readFileSync(file);
      } catch { image = null; } finally { fs.rmSync(folder, { recursive: true, force: true }); }
      if (!image?.length) fail('Codeshi couldn’t take a picture of that simulator. Check that it’s still running.', 409);
    } else {
      const adb = tools.adb(); if (!adb) fail('Android emulators need adb from the Android SDK.', 409);
      image = await exec(adb, ['-s', serial, 'exec-out', 'screencap', '-p'], { encoding: 'buffer', maxBuffer: 48 * 1024 * 1024, timeout: 15_000 }).catch(() => fail('Codeshi couldn’t take a picture of that emulator. Check that it’s still running.', 409));
      if (!image?.length) fail('Codeshi couldn’t take a picture of that emulator. Check that it’s still running.', 409);
    }
    const full = imageSize(image);
    if (full) sizes.set(id, full);
    const small = await shrink(image, kind === 'ios' ? 'jpeg' : 'png');
    return { image: small.data.toString('base64'), mime: 'image/jpeg', width: small.width || full?.width || null, height: small.height || full?.height || null, full };
  }
  // At most 1400 pixels tall, and small enough for the relay: a second, smaller try if the first is too big.
  async function shrink(buffer, kind) {
    const first = await shrinkTo(buffer, kind, 1400, 62);
    return first.data.length <= 320 * 1024 ? first : shrinkTo(buffer, kind, 1100, 48);
  }
  async function shrinkTo(buffer, kind, height, quality) {
    if (resize) { try { return await resize(buffer, { height, quality }); } catch { /* Tried below. */ } }
    if (sips) {
      const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'codeshi-sim-')), input = path.join(folder, `in.${kind === 'png' ? 'png' : 'jpg'}`), output = path.join(folder, 'out.jpg');
      try {
        fs.writeFileSync(input, buffer);
        await exec(sips, ['-s', 'format', 'jpeg', '-s', 'formatOptions', String(quality), '-Z', String(height), input, '--out', output], { timeout: 10_000 });
        const data = fs.readFileSync(output);
        return { data, ...(imageSize(data) || {}) };
      } catch { /* Sent as it is below. */ } finally { fs.rmSync(folder, { recursive: true, force: true }); }
    }
    return { data: buffer, ...(imageSize(buffer) || {}) };
  }
  // fx and fy are where the person touched, as fractions of the picture's width and height.
  async function input(id, action = {}) {
    const { platform: kind, serial } = parse(id), at = (value, size) => Math.round(Math.min(1, Math.max(0, Number(value) || 0)) * size);
    const kindOf = String(action.action || '');
    if (kind === 'ios') {
      const xcrun = tools.xcrun(); if (!xcrun) fail('iOS simulators need Xcode on this Mac.', 409);
      if (kindOf === 'open') {
        const url = String(action.url || '');
        if (url.length > 2000 || !/^[a-z][a-z0-9+.-]{0,40}:/i.test(url)) fail('Enter a link, such as https://… or your app’s own myapp://… link.');
        await exec(xcrun, ['simctl', 'openurl', serial, url]); return { done: true };
      }
      if (kindOf === 'appearance') { await exec(xcrun, ['simctl', 'ui', serial, 'appearance', action.dark ? 'dark' : 'light']); return { done: true }; }
      const idb = tools.idb();
      if (!idb) fail('Taps and typing in an iOS simulator need idb on the computer (brew install idb-companion, then pip install fb-idb). Pictures work without it.', 409);
      const size = await points(idb, serial);
      if (kindOf === 'tap') await exec(idb, ['ui', 'tap', '--udid', serial, String(at(action.fx, size.width)), String(at(action.fy, size.height))]);
      else if (kindOf === 'swipe') await exec(idb, ['ui', 'swipe', '--udid', serial, String(at(action.fx, size.width)), String(at(action.fy, size.height)), String(at(action.tx, size.width)), String(at(action.ty, size.height))]);
      else if (kindOf === 'type') { const text = String(action.text ?? ''); if (!text || text.length > 500) fail('Type up to 500 characters.'); await exec(idb, ['ui', 'text', '--udid', serial, text]); }
      else if (kindOf === 'home') await exec(idb, ['ui', 'button', '--udid', serial, 'HOME']);
      else fail('That isn’t something Codeshi can do in a simulator.');
      return { done: true };
    }
    const adb = tools.adb(); if (!adb) fail('Android emulators need adb from the Android SDK.', 409);
    // Only taps and swipes need the screen's size, from a picture.
    const size = ['tap', 'swipe'].includes(kindOf) ? sizes.get(id) || await shot(id).then(() => sizes.get(id)) : null;
    if (['tap', 'swipe'].includes(kindOf) && !size) fail('Take a picture of the emulator first.', 409);
    const shell = args => exec(adb, ['-s', serial, 'shell', 'input', ...args]);
    if (kindOf === 'tap') await shell(['tap', String(at(action.fx, size.width)), String(at(action.fy, size.height))]);
    else if (kindOf === 'swipe') await shell(['swipe', String(at(action.fx, size.width)), String(at(action.fy, size.height)), String(at(action.tx, size.width)), String(at(action.ty, size.height)), '250']);
    else if (kindOf === 'type') await shell(['text', adbText(action.text)]);
    else if (kindOf === 'appearance') await exec(adb, ['-s', serial, 'shell', 'cmd', 'uimode', 'night', action.dark ? 'yes' : 'no']);
    else if (kindOf === 'key') { const code = { back: '4', home: '3', enter: '66', delete: '67' }[action.key]; if (!code) fail('Choose Back, Home, Enter or Delete.'); await shell(['keyevent', code]); }
    else if (kindOf === 'open') {
      const url = String(action.url || '');
      if (url.length > 2000 || !/^[a-z][a-z0-9+.-]{0,40}:[^\s'"`\\]*$/i.test(url)) fail('Enter a link, such as https://… or your app’s own myapp://… link.');
      await exec(adb, ['-s', serial, 'shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', `'${url}'`]);
    } else fail('That isn’t something Codeshi can do in an emulator.');
    return { done: true };
  }
  const pointSizes = new Map();
  async function points(idb, serial) {
    if (pointSizes.has(serial)) return pointSizes.get(serial);
    const described = JSON.parse(await exec(idb, ['describe', '--udid', serial, '--json']));
    const screen = described?.screen_dimensions || {};
    const size = { width: Number(screen.width_points) || 390, height: Number(screen.height_points) || 844 };
    pointSizes.set(serial, size); return size;
  }
  return { list, devices, boot, shutdown, showWindow, shot, input, adbPath: () => tools.adb() };
}

// The width and height of a PNG or JPEG, read from its header.
export function imageSize(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 24) return null;
  if (buffer.readUInt32BE(0) === 0x89504e47) return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
  if (buffer[0] === 0xff && buffer[1] === 0xd8) {
    for (let offset = 2; offset + 9 < buffer.length;) {
      if (buffer[offset] !== 0xff) { offset++; continue; }
      const marker = buffer[offset + 1], length = buffer.readUInt16BE(offset + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { width: buffer.readUInt16BE(offset + 7), height: buffer.readUInt16BE(offset + 5) };
      offset += 2 + length;
    }
  }
  return null;
}
