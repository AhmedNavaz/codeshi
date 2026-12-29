import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { allSimulators, avdNames, createSimulators } from '../src/simulators.mjs';
import { findApp, projectKind, quote, runCommand } from '../src/device-run.mjs';
import { phoneRemoteRoute } from '../src/phone-remote.mjs';
import { createDeviceRoutes } from '../src/device-routes.mjs';

const UDID = '74C0681F-B626-46AB-9F1C-ABCDEF012345';
const simctl = { devices: {
  'com.apple.CoreSimulator.SimRuntime.iOS-26-0': [{ udid: 'OLD-1', name: 'iPhone 16', state: 'Shutdown', isAvailable: true }],
  'com.apple.CoreSimulator.SimRuntime.iOS-27-1': [{ udid: UDID, name: 'iPhone Duo', state: 'Booted', isAvailable: true }, { udid: 'PAD-1', name: 'iPad Air', state: 'Shutdown', isAvailable: true }, { udid: 'GONE-1', name: 'Broken', state: 'Shutdown', isAvailable: false }],
  'com.apple.CoreSimulator.SimRuntime.watchOS-12-0': [{ udid: 'WATCH-1', name: 'Apple Watch', state: 'Shutdown', isAvailable: true }],
} };

test('every simulator is listed, running first, then iPhones by newest system, without unavailable ones', () => {
  const list = allSimulators(simctl);
  assert.deepEqual(list.map(device => [device.udid, device.state]), [[UDID, 'booted'], ['OLD-1', 'shutdown'], ['PAD-1', 'shutdown'], ['WATCH-1', 'shutdown']]);
  assert.equal(list[0].id, `ios:${UDID}`);
  assert.equal(list[0].os, 'iOS 27.1');
  assert.deepEqual(avdNames('INFO | Storing crashdata\nPixel_9_Pro\nflutter_emulator\n\nbad name\n'), ['Pixel_9_Pro', 'flutter_emulator']);
});

function fakeTools(calls, { avds = 'Pixel_9_Pro\nTablet_API_34\n', adb = 'List of devices attached\nemulator-5554 device product:sdk model:sdk_gphone64 transport_id:1\nR58M123 device usb:1 model:Galaxy_S24\n' } = {}) {
  const exec = async (file, args) => {
    calls.push([file, ...args]);
    if (file === '/usr/bin/xcrun' && args[1] === 'list') return JSON.stringify(simctl);
    if (file === '/sdk/emulator') return avds;
    if (file === '/sdk/adb' && args[0] === 'devices') return adb;
    if (file === '/sdk/adb' && args.includes('avd')) return 'Pixel_9_Pro\nOK\n';
    return '';
  };
  const spawned = [];
  const spawn = (file, args, options) => { spawned.push({ file, args, options }); return { on() {}, unref() {} }; };
  return { exec, spawn, spawned, tools: { xcrun: () => '/usr/bin/xcrun', adb: () => '/sdk/adb', idb: () => null, emulator: () => '/sdk/emulator', open: () => '/usr/bin/open' } };
}

test('the Devices list joins running emulators to their AVD, and keeps phones and stopped AVDs apart', async () => {
  const calls = [], fake = fakeTools(calls), sims = createSimulators({ platform: 'darwin', exec: fake.exec, spawn: fake.spawn, tools: fake.tools, sips: null });
  const { devices, tools } = await sims.devices();
  assert.deepEqual(tools, { xcode: true, adb: true, idb: false, emulator: true });
  const android = devices.filter(device => device.platform === 'android').map(device => [device.id, device.kind, device.state, device.avd]);
  assert.deepEqual(android, [['android:emulator-5554', 'emulator', 'booted', 'Pixel_9_Pro'], ['android:R58M123', 'device', 'booted', null], ['avd:Tablet_API_34', 'emulator', 'shutdown', 'Tablet_API_34']]);
  assert.equal(devices.find(device => device.platform === 'ios').taps, false, 'iOS taps need idb');
});

test('starting and stopping: an AVD in its own process, simulators through simctl, and only known names', async () => {
  const calls = [], fake = fakeTools(calls, { adb: 'List of devices attached\n' }), sims = createSimulators({ platform: 'darwin', exec: fake.exec, spawn: fake.spawn, tools: fake.tools, sips: null });
  assert.deepEqual(await sims.boot('avd:Tablet_API_34'), { done: true, state: 'booting' });
  assert.deepEqual([fake.spawned[0].file, ...fake.spawned[0].args], ['/sdk/emulator', '-avd', 'Tablet_API_34']);
  assert.equal(fake.spawned[0].options.detached, true);
  assert.equal((await sims.devices()).devices.find(device => device.avd === 'Tablet_API_34').state, 'booting');
  await assert.rejects(sims.boot('avd:Unknown_Avd'), error => error.status === 404);
  await assert.rejects(sims.boot('avd:a;rm -rf'), /Choose an Android emulator/);
  await sims.boot(`ios:${UDID}`);
  assert.deepEqual(calls.at(-1), ['/usr/bin/xcrun', 'simctl', 'boot', UDID]);
  await sims.shutdown(`ios:${UDID}`);
  assert.deepEqual(calls.at(-1), ['/usr/bin/xcrun', 'simctl', 'shutdown', UDID]);
  await sims.shutdown('android:emulator-5554');
  assert.deepEqual(calls.at(-1), ['/sdk/adb', '-s', 'emulator-5554', 'emu', 'kill']);
  await assert.rejects(sims.shutdown('android:R58M123'), /emulators only/);
  await sims.showWindow(`ios:${UDID}`);
  assert.deepEqual(calls.at(-1), ['/usr/bin/open', '-a', 'Simulator', '--args', '-CurrentDeviceUDID', UDID]);
  await sims.input('android:emulator-5554', { action: 'appearance', dark: true });
  assert.deepEqual(calls.at(-1), ['/sdk/adb', '-s', 'emulator-5554', 'shell', 'cmd', 'uimode', 'night', 'yes']);
});

function project(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codeshi-devices-'));
  for (const [name, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); fs.writeFileSync(path.join(root, name), text); }
  return root;
}
const ios = { platform: 'ios', udid: UDID }, emulator = { platform: 'android', serial: 'emulator-5554', avd: 'Pixel_9_Pro' };

test('Run app works out the command from the project’s own files', () => {
  const flutter = project({ 'pubspec.yaml': 'name: a\ndependencies:\n  flutter:\n    sdk: flutter\n' });
  assert.equal(runCommand(flutter, ios).command, `flutter run -d ${UDID}`);
  assert.equal(runCommand(flutter, emulator).command, 'flutter run -d emulator-5554');
  const expo = project({ 'package.json': JSON.stringify({ dependencies: { expo: '1', 'react-native': '1' } }) });
  assert.equal(runCommand(expo, ios).command, `npx expo run:ios --device ${UDID}`);
  assert.equal(runCommand(expo, emulator).command, 'npx expo run:android --device Pixel_9_Pro');
  const rn = project({ 'package.json': JSON.stringify({ dependencies: { 'react-native': '1' } }) });
  assert.equal(runCommand(rn, emulator).command, 'npx react-native run-android --deviceId emulator-5554');
  const cap = project({ 'package.json': JSON.stringify({ dependencies: { '@capacitor/core': '1' } }) });
  assert.equal(runCommand(cap, ios).command, `npx cap run ios --target ${UDID}`);
  const xcode = project({ 'My App.xcodeproj/project.pbxproj': '' });
  assert.match(runCommand(xcode, ios).command, /^xcodebuild -project 'My App\.xcodeproj' -scheme 'My App' .* && xcrun simctl launch /);
  assert.equal(runCommand(xcode, emulator).command, '');
  const gradle = project({ 'settings.gradle': '', 'app/build.gradle': 'android { defaultConfig { applicationId "com.example.app" } }' });
  assert.equal(runCommand(gradle, emulator, { platform: 'darwin', adb: '/sdk/platform-tools/adb' }).command, 'ANDROID_SERIAL=emulator-5554 ./gradlew installDebug && /sdk/platform-tools/adb -s emulator-5554 shell monkey -p com.example.app -c android.intent.category.LAUNCHER 1');
  assert.equal(runCommand(gradle, { platform: 'android', avd: 'Pixel_9_Pro', serial: null }).command, '', 'a stopped emulator has no serial to install on');
  const none = project({ 'README.md': '' });
  assert.equal(projectKind(none), null);
  assert.equal(runCommand(none, ios).command, '');
});

test('an app one folder down runs from its folder, and odd names are quoted for the shell', () => {
  const root = project({ 'package.json': JSON.stringify({ name: 'server' }), 'node_modules/x/package.json': JSON.stringify({ dependencies: { expo: '1' } }), 'mobile app/package.json': JSON.stringify({ dependencies: { expo: '1' } }) });
  assert.equal(findApp(root).sub, 'mobile app');
  assert.equal(runCommand(root, ios, { platform: 'darwin' }).command, `cd 'mobile app' && npx expo run:ios --device ${UDID}`);
  const nested = project({ 'apps/phone/pubspec.yaml': 'flutter:\n' });
  assert.equal(runCommand(nested, ios, { platform: 'darwin' }).command, `cd apps/phone && flutter run -d ${UDID}`);
  assert.equal(quote("it's", 'darwin'), `'it'\\''s'`);
  assert.equal(quote("it's", 'win32'), `'it''s'`);
  assert.equal(quote('$(reboot)', 'darwin'), `'$(reboot)'`);
});

test('a paired phone can’t reach the desktop’s Devices tab', () => {
  for (const [method, route] of [['GET', '/api/devices'], ['GET', '/api/devices/run?projectId=a'], ['GET', '/api/devices/app?projectId=a'], ['POST', '/api/devices/boot'], ['POST', '/api/devices/shutdown'], ['POST', '/api/devices/input']]) assert.equal(phoneRemoteRoute(method, route, {}), null, `${method} ${route}`);
});

test('Run finds the folder with the phone app before any device is chosen: the folder Run shows first, then the others', async () => {
  const web = project({ 'package.json': JSON.stringify({ dependencies: { next: '1' } }) });
  const phone = project({ 'mobile/pubspec.yaml': 'flutter:\n' });
  const ios = project({ 'App.xcodeproj/project.pbxproj': '' });
  const folders = [{ id: 'web', name: 'web', path: web }, { id: 'phone', name: 'phone', displayName: 'Phone app', path: phone }, { id: 'ios', name: 'ios', path: ios }];
  const routes = createDeviceRoutes({ registry: { get: id => (id === 'p' ? { folders } : id === 'w' ? { folders: [folders[0]] } : null) }, body: async () => ({}), json: (res, status, value) => { res.status = status; res.value = value; }, simulators: {} });
  const ask = async query => { const res = {}; await routes.route({ req: { method: 'GET' }, res, url: new URL(`http://localhost/api/devices/app?${query}`) }); return res.value; };
  assert.deepEqual((await ask('projectId=p')).app, { folderId: 'phone', folder: 'Phone app', sub: 'mobile', kind: 'flutter', label: 'Flutter' });
  assert.equal((await ask('projectId=p&folderId=ios')).app.kind, 'xcode', 'the folder Run shows comes first');
  assert.equal((await ask('projectId=w')).app, null, 'a website has no app to run on a device');
  await assert.rejects(ask('projectId=missing'), /Select a workspace/);
});
