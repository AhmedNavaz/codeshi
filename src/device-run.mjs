import fs from 'node:fs';
import path from 'node:path';

// Run on a device (the desktop's Devices tab): the command that builds this folder's app and opens it on the chosen
// simulator, emulator or phone. It is worked out from the project's own files: Flutter, Expo, React Native, Capacitor,
// an Xcode project or a Gradle project. The person sees the command, can change it, and it runs in a terminal of the
// workspace, as if they had typed it. Nothing here runs anything.
const SAFE = /^[A-Za-z0-9._/:@%+=,-]+$/;
// For a POSIX shell, or for PowerShell on Windows: a value with anything unusual goes in single quotes.
export function quote(value, platform = process.platform) {
  const text = String(value ?? '');
  if (text && SAFE.test(text)) return text;
  return platform === 'win32' ? `'${text.replace(/'/g, "''")}'` : `'${text.replace(/'/g, `'\\''`)}'`;
}
const readJson = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const readText = file => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };
const exists = file => { try { fs.accessSync(file); return true; } catch { return false; } };
const list = folder => { try { return fs.readdirSync(folder); } catch { return []; } };

// What kind of app the folder holds, from its files.
export function projectKind(folder) {
  if (exists(path.join(folder, 'pubspec.yaml')) && /\bflutter\s*:/.test(readText(path.join(folder, 'pubspec.yaml')))) return 'flutter';
  const pkg = readJson(path.join(folder, 'package.json'));
  const deps = { ...(pkg?.dependencies || {}), ...(pkg?.devDependencies || {}) };
  if (deps.expo) return 'expo';
  if (deps['react-native']) return 'react-native';
  if (deps['@capacitor/core'] || deps['@capacitor/cli']) return 'capacitor';
  if (list(folder).some(name => /\.(xcworkspace|xcodeproj)$/.test(name))) return 'xcode';
  if (exists(path.join(folder, 'settings.gradle')) || exists(path.join(folder, 'settings.gradle.kts'))) return 'gradle';
  return null;
}
export const KIND_NAMES = { flutter: 'Flutter', expo: 'Expo', 'react-native': 'React Native', capacitor: 'Capacitor', xcode: 'Xcode', gradle: 'Gradle' };

// An Xcode project's scheme, guessed from its name: a workspace first, as CocoaPods projects need it.
function xcodeProject(folder) {
  const names = list(folder), workspace = names.find(name => name.endsWith('.xcworkspace')), project = names.find(name => name.endsWith('.xcodeproj'));
  const chosen = workspace || project;
  return chosen ? { flag: workspace ? '-workspace' : '-project', file: chosen, scheme: chosen.replace(/\.(xcworkspace|xcodeproj)$/, '') } : null;
}
// The app's id from app/build.gradle(.kts), so it can be opened once it's installed.
export function applicationId(folder) {
  for (const file of ['app/build.gradle', 'app/build.gradle.kts']) {
    const match = /applicationId\s*=?\s*["']([A-Za-z][\w.]*)["']/.exec(readText(path.join(folder, file)));
    if (match) return match[1];
  }
  return null;
}

// device: { platform: 'ios' | 'android', udid (iOS), serial (a running Android device), avd (an emulator's name) }.
// tools: { adb } the adb Codeshi found, used where the shell may not have it.
// An app one folder down, as in a repository with the app in mobile/ or apps/mobile, is run from its folder.
const SKIP = new Set(['node_modules', 'build', 'dist', 'ios', 'android', 'Pods', 'vendor']);
export function findApp(folder) {
  if (projectKind(folder)) return { folder, sub: '' };
  const children = list(folder).filter(name => !name.startsWith('.') && !SKIP.has(name)).sort();
  const below = name => list(path.join(folder, name)).filter(child => !child.startsWith('.') && !SKIP.has(child)).sort().map(child => `${name}/${child}`);
  for (const sub of [...children, ...['apps', 'packages'].filter(name => children.includes(name)).flatMap(below)]) {
    const place = path.join(folder, sub);
    try { if (!fs.statSync(place).isDirectory()) continue; } catch { continue; }
    if (projectKind(place)) return { folder: place, sub };
  }
  return { folder, sub: '' };
}
export function runCommand(root, device, { platform = process.platform, adb = null } = {}) {
  const { folder, sub } = findApp(root), q = value => quote(value, platform);
  const result = runIn(folder, device, { platform, adb, q });
  if (!sub || !result.command) return result;
  return { ...result, folder: sub, command: `cd ${q(sub)} ${platform === 'win32' ? ';' : '&&'} ${result.command}` };
}
function runIn(folder, device, { platform, adb, q }) {
  const kind = projectKind(folder);
  const base = { kind, label: kind ? KIND_NAMES[kind] : null };
  if (!kind) return { ...base, command: '', note: 'Codeshi didn’t find a Flutter, Expo, React Native, Capacitor, Xcode or Gradle project in this folder. Type the command that runs your app.' };
  const ios = device.platform === 'ios', id = ios ? device.udid : device.serial || device.avd;
  if (!id) return { ...base, command: '', note: 'Start the device first.' };
  if (kind === 'flutter') return { ...base, command: `flutter run -d ${q(id)}` };
  if (kind === 'expo') return { ...base, command: ios ? `npx expo run:ios --device ${q(id)}` : `npx expo run:android --device ${q(device.avd || id)}` };
  if (kind === 'react-native') return { ...base, command: ios ? `npx react-native run-ios --udid ${q(id)}` : `npx react-native run-android --deviceId ${q(id)}` };
  if (kind === 'capacitor') return { ...base, command: `npx cap run ${ios ? 'ios' : 'android'} --target ${q(id)}` };
  if (kind === 'xcode') {
    if (!ios) return { ...base, command: '', note: 'This folder has an Xcode project, which runs on iOS simulators. Type the command that runs your app on Android.' };
    const project = xcodeProject(folder), out = 'build/codeshi', app = `${out}/Build/Products/Debug-iphonesimulator/${project.scheme}.app`;
    return { ...base, note: `Builds the “${project.scheme}” scheme. Change it if your app’s scheme has another name.`,
      command: `xcodebuild ${project.flag} ${q(project.file)} -scheme ${q(project.scheme)} -configuration Debug -destination ${q(`id=${id}`)} -derivedDataPath ${out} build && xcrun simctl install ${q(id)} ${q(app)} && xcrun simctl launch ${q(id)} "$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' ${q(`${app}/Info.plist`)})"` };
  }
  // Gradle: install the debug build on that device, then open it.
  if (ios) return { ...base, command: '', note: 'This folder has a Gradle project, which runs on Android. Type the command that runs your app on iOS.' };
  if (!device.serial) return { ...base, command: '', note: 'Start the emulator first.' };
  const app = applicationId(folder), gradlew = platform === 'win32' ? '.\\gradlew' : './gradlew', adbCommand = adb ? q(adb) : 'adb';
  const install = platform === 'win32' ? `$env:ANDROID_SERIAL=${q(device.serial)}; ${gradlew} installDebug` : `ANDROID_SERIAL=${q(device.serial)} ${gradlew} installDebug`;
  const launch = app ? `${adbCommand} -s ${q(device.serial)} shell monkey -p ${q(app)} -c android.intent.category.LAUNCHER 1` : '';
  return { ...base, command: launch ? `${install}${platform === 'win32' ? '; if ($?) { ' + launch + ' }' : ` && ${launch}`}` : install };
}
