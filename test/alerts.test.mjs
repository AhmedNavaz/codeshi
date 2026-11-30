import assert from 'node:assert/strict';
import test from 'node:test';
import { alertDefaults, alertPlan, alertPreferences, alertSample, alertSound, mergeAlertPreferences, momentOf, pillPlacement, pillSample, progressPillOn } from '../src/alerts.mjs';

const plain = value => JSON.parse(JSON.stringify(value));

test('alerts default to banners and the Dock for every moment, with sounds off until turned on', () => {
  assert.deepEqual(alertPreferences(), {
    banner: { on: true, attention: true, finished: true, stopped: true, panel: false },
    sound: { on: false, attention: true, finished: true, stopped: true, volume: 70, background: false },
    bounce: { on: true, attention: true, finished: true, stopped: true },
    badge: { on: true, attention: true, finished: true, stopped: true },
    phone: { on: true, attention: true, finished: true, stopped: true },
    statusItem: true,
    progressPill: false,
    pillOverFullScreen: false,
  });
  const read = alertPreferences(); read.banner.on = false;
  assert.equal(alertDefaults.banner.on, true, 'Reading settings never changes the defaults.');
});

test('settings saved by earlier versions read the way they worked', () => {
  // "Notify when runs finish or need approval" covered banners and the Dock bounce together; the panel was `overlay`.
  const off = alertPreferences({ enabled: false, overlay: true, statusItem: false });
  assert.deepEqual([off.banner.on, off.bounce.on, off.badge.on, off.banner.panel, off.statusItem], [false, false, true, true, false]);
  // Sounds had a switch of their own and an object with each kind, the volume and "only when not in front".
  const sounds = alertPreferences({ sound: true, sounds: { attention: true, finished: false, stopped: true, background: true, volume: 40 } });
  assert.deepEqual(sounds.sound, { on: true, attention: true, finished: false, stopped: true, volume: 40, background: true });
  assert.deepEqual(alertPreferences({ sounds: { volume: 25, chime: true, finished: 'no' } }).sound, { ...alertDefaults.sound, volume: 25 }, 'Unknown or broken old settings fall back to the defaults.');
  // Once saved in the current shape, the old keys are gone and the new ones are read as they are.
  assert.deepEqual(alertPreferences({ banner: { on: false, finished: false, panel: true, extra: true }, sound: { on: true, volume: 101 }, statusItem: 'yes' }).banner, { on: false, attention: true, finished: false, stopped: true, panel: true });
  assert.equal(alertPreferences({ sound: { on: true, volume: 101 } }).sound.volume, 70);
  for (const broken of [null, 'on', [], { banner: [] }, { badge: 'off' }]) assert.deepEqual(alertPreferences(broken), plain(alertDefaults), JSON.stringify(broken));
});

test('a change is checked whole before any of it is kept, and changes only what it names', () => {
  const current = alertPreferences();
  const next = mergeAlertPreferences(current, { bounce: { finished: false }, sound: { on: true, volume: 35 }, statusItem: false });
  assert.deepEqual([next.bounce, next.sound.on, next.sound.volume, next.sound.attention, next.statusItem], [{ on: true, attention: true, finished: false, stopped: true }, true, 35, true, false]);
  assert.equal(current.bounce.finished, true, 'The current settings are not changed in place.');
  for (const wrong of [null, [], 'on', { banners: { on: true } }, { banner: true }, { banner: { on: 'yes' } }, { banner: { volume: 10 } }, { bounce: { panel: true } }, { badge: { background: true } }, { sound: { volume: 101 } }, { sound: { volume: 2.5 } }, { sound: { chime: true } }, { statusItem: 'yes' }, { enabled: false }])
    assert.throws(() => mergeAlertPreferences(current, wrong), error => error.status === 400, JSON.stringify(wrong));
  assert.throws(() => mergeAlertPreferences(current, { banner: { on: false }, sound: { volume: 500 } }), /Volume/);
  assert.equal(current.banner.on, true, 'A change with a mistake in it keeps nothing.');
});

test('each kind of alert belongs to a moment; progress reports show like their moment but play no sound', () => {
  assert.deepEqual(['approval', 'handoff', 'finished', 'started', 'stopped', 'failed', 'expired', 'waiting', 'other'].map(momentOf), ['attention', 'attention', 'finished', 'finished', 'stopped', 'stopped', 'stopped', 'stopped', null]);
  const everything = mergeAlertPreferences(alertPreferences(), { sound: { on: true } });
  assert.deepEqual(alertPlan({ kind: 'started' }, everything), { moment: 'finished', badge: true, bounce: true, notification: true, panel: false, sound: false });
  assert.deepEqual(alertPlan({ kind: 'other' }, everything), { moment: null, badge: false, bounce: false, notification: false, panel: false, sound: false }, 'An alert of an unknown kind goes nowhere.');
});

test('an alert goes only the ways turned on for its moment, and nowhere outside the window while it is in front', () => {
  const preferences = mergeAlertPreferences(alertPreferences(), { sound: { on: true, finished: false }, bounce: { finished: false }, badge: { on: false } });
  assert.deepEqual(alertPlan({ kind: 'approval' }, preferences), { moment: 'attention', badge: false, bounce: true, notification: true, panel: false, sound: true });
  assert.deepEqual(alertPlan({ kind: 'finished' }, preferences), { moment: 'finished', badge: false, bounce: false, notification: true, panel: false, sound: false });
  assert.deepEqual(alertPlan({ kind: 'approval' }, preferences, { focused: true }), { moment: 'attention', badge: false, bounce: false, notification: false, panel: false, sound: true }, 'In front, the page shows it; whether a sound plays there is the page’s choice.');
  const quiet = mergeAlertPreferences(preferences, { banner: { on: false }, bounce: { on: false } });
  assert.deepEqual(alertPlan({ kind: 'stopped' }, quiet), { moment: 'stopped', badge: false, bounce: false, notification: false, panel: false, sound: true }, 'A way turned off keeps its moments but is skipped.');
  assert.equal(alertPlan({ kind: 'approval' }, mergeAlertPreferences(preferences, { sound: { volume: 0 } })).sound, false, 'No volume plays nothing.');
});

test('a banner is the panel near the top of the screen when chosen and there, or else a notification, never both', () => {
  const panel = mergeAlertPreferences(alertPreferences(), { banner: { panel: true } });
  assert.deepEqual([alertPlan({ kind: 'finished' }, panel).panel, alertPlan({ kind: 'finished' }, panel).notification], [true, false]);
  assert.deepEqual([alertPlan({ kind: 'finished' }, panel, { panelAvailable: false }).panel, alertPlan({ kind: 'finished' }, panel, { panelAvailable: false }).notification], [false, true], 'Where there is no panel, such as on Windows, the notification shows.');
  const off = mergeAlertPreferences(panel, { banner: { stopped: false } });
  assert.deepEqual([alertPlan({ kind: 'failed' }, off).panel, alertPlan({ kind: 'failed' }, off).notification], [false, false]);
});

test('the page is told which sound to play, at what volume and whether only when Codeshi is not in front', () => {
  const preferences = mergeAlertPreferences(alertPreferences(), { sound: { on: true, volume: 40, background: true } });
  const sound = alertSound({ kind: 'handoff', projectId: 'p1' }, preferences);
  assert.match(sound.id, /^[\da-f-]{36}$/);
  assert.deepEqual({ ...sound, id: null }, { id: null, sound: 'attention', volume: 40, background: true, kind: 'handoff', projectId: 'p1' });
  assert.equal(alertSound({ kind: 'expired' }, preferences).sound, 'stopped');
  assert.equal(alertSound({ kind: 'waiting' }, preferences), null, 'Waiting for another reset reports progress, quietly.');
  assert.equal(alertSound({ kind: 'finished' }, alertPreferences()), null, 'Sounds are off until turned on.');
});

test('the progress pill is a choice of its own, whichever way banners show and with or without the menu bar status (#75)', () => {
  assert.equal(progressPillOn(alertPreferences()), false, 'Off for settings saved before it existed.');
  const on = mergeAlertPreferences(alertPreferences(), { progressPill: true });
  assert.equal(progressPillOn(on), true, 'With banners as notifications.');
  assert.equal(progressPillOn(mergeAlertPreferences(on, { banner: { panel: true } })), true);
  assert.equal(progressPillOn(mergeAlertPreferences(on, { banner: { on: false }, statusItem: false })), true, 'Without banners or the menu bar status.');
  assert.equal(alertPreferences({ progressPill: true }).progressPill, true);
  assert.equal(alertPreferences({ progressPill: 'yes' }).progressPill, false);
  assert.throws(() => mergeAlertPreferences(on, { progressPill: 'yes' }), /on or off/);
  assert.throws(() => mergeAlertPreferences(on, { banner: { progress: true } }), /on or off/);
  assert.equal(progressPillOn(null), false);
});

test('the pill stays off full-screen apps until chosen, and on Windows, where it can’t, it needs that choice to show (#156)', () => {
  const fresh = alertPreferences({ progressPill: true });
  assert.deepEqual(pillPlacement(fresh, 'darwin'), { on: true, fullScreen: false }, 'A new installation’s pill stays off full-screen apps.');
  assert.deepEqual(pillPlacement(fresh, 'win32'), { on: false, fullScreen: true }, 'On Windows a pill turned on for the Mac stays off.');
  const both = mergeAlertPreferences(fresh, { pillOverFullScreen: true });
  assert.deepEqual([pillPlacement(both, 'darwin'), pillPlacement(both, 'win32')], [{ on: true, fullScreen: true }, { on: true, fullScreen: true }]);
  const pillOff = mergeAlertPreferences(both, { progressPill: false });
  assert.deepEqual([pillPlacement(pillOff, 'darwin'), pillPlacement(pillOff, 'win32')], [{ on: false, fullScreen: false }, { on: false, fullScreen: true }], 'Over full-screen apps means nothing without the pill.');
  assert.equal(alertPreferences({ pillOverFullScreen: 'yes' }).pillOverFullScreen, false);
  assert.throws(() => mergeAlertPreferences(both, { pillOverFullScreen: 1 }), error => error.status === 400 && /full-screen/.test(error.message));
  assert.deepEqual(pillPlacement(null, 'darwin'), { on: false, fullScreen: false });
});

test('Try it plans each moment as if you were in another app, with an example that names no real work', () => {
  const preferences = mergeAlertPreferences(alertPreferences(), { bounce: { finished: false }, banner: { panel: true } });
  const attention = alertSample('attention', preferences);
  assert.equal(attention.kind, 'handoff', 'Not an approval, which would stay until answered.');
  assert.deepEqual([attention.plan.panel, attention.plan.notification, attention.plan.badge, attention.plan.bounce], [true, false, true, true]);
  assert.deepEqual([alertSample('finished', preferences).plan.bounce, alertSample('finished', preferences, { panelAvailable: false }).plan.notification], [false, true]);
  assert.match(alertSample('stopped', preferences).title, /^Example/);
  assert.equal(alertSample('toString', preferences), null); assert.equal(alertSample('', preferences), null);
  assert.equal(alertSample('finished', preferences, { t: text => `«${text}»` }).title, '«Example: task finished»');
  assert.deepEqual(pillSample(), { kind: 'progress', title: 'Codex · Editing · 2 files changed', body: 'Example' });
});
