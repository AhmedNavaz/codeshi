import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createPlanPdf, pdfName, allowed, PDF_PAGE_LIMIT } from '../desktop/plan-pdf.mjs';

// Electron stand-ins: a save dialog that answers as told, and windows that record how they were made and what they loaded.
function electron({ answer = null } = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'codeshi-plan-pdf-')), made = [], requests = [];
  let filter = null, permissions = null;
  const ses = { webRequest: { onBeforeRequest: fn => { filter = fn; } }, setPermissionRequestHandler: fn => { permissions = fn; } };
  class BrowserWindow {
    constructor(options) { this.options = options; this.destroyed = false; this.loaded = null; made.push(this); const page = this; this.webContents = { opener: null, navigation: null, setWindowOpenHandler(fn) { page.webContents.opener = fn; }, on(name, fn) { if (name === 'will-navigate') page.webContents.navigation = fn; }, async printToPDF(options) { page.printed = options; return Buffer.from(`%PDF of ${fs.readFileSync(new URL(page.loaded), 'utf8')}`); } }; }
    async loadURL(url) { this.loaded = url; const page = await new Promise(resolve => filter({ url }, resolve)); requests.push([url, page.cancel]); if (page.cancel) throw Error('blocked'); }
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; }
  }
  const dialog = { asked: [], async showSaveDialog(parent, options) { this.asked.push(options); return answer === null ? { canceled: true } : { canceled: false, filePath: path.join(folder, answer) }; } };
  const app = { getPath: name => name === 'temp' ? folder : path.join(folder, name) };
  const session = { fromPartition: (name, options) => { ses.name = name; ses.options = options; return ses; } };
  return { folder, made, requests, dialog, app, session, BrowserWindow, ses, check: url => new Promise(resolve => filter({ url }, resolve)), permissions: () => permissions };
}
const PAGE = '<!doctype html><html><body><h1>Plan</h1></body></html>';

test('a Plan PDF is printed in a hidden window with scripts off, in a session of its own, and saved where you chose (#97)', async () => {
  const fake = electron({ answer: 'Shop plan.pdf' });
  const save = createPlanPdf({ ...fake, random: () => 'abc' });
  const result = await save({ html: PAGE, name: 'Plan · Shop' }, 'parent');
  assert.deepEqual(result, { path: path.join(fake.folder, 'Shop plan.pdf'), name: 'Shop plan.pdf' });
  assert.equal(fs.readFileSync(result.path, 'utf8'), `%PDF of ${PAGE}`);
  assert.equal(fake.dialog.asked[0].defaultPath, path.join(fake.folder, 'documents', 'Plan · Shop.pdf'));
  const [page] = fake.made;
  assert.equal(page.options.show, false);
  assert.deepEqual({ ...page.options.webPreferences, session: undefined }, { session: undefined, javascript: false, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, spellcheck: false });
  assert.equal(page.options.webPreferences.session, fake.ses); assert.equal(fake.ses.name, 'codeshi-plan-pdf', 'Not the app’s own session, and not saved to disk.');
  assert.deepEqual(page.webContents.opener(), { action: 'deny' });
  let stopped = false; page.webContents.navigation({ preventDefault: () => { stopped = true; } }); assert(stopped, 'The page can’t go anywhere else.');
  assert.equal(page.printed.printBackground, true);
  assert.equal(page.destroyed, true);
  assert.equal(fs.existsSync(path.join(fake.folder, 'codeshi-plan-abc.html')), false, 'The page written to print from is removed.');
  // Once printed, the page can't be loaded in that session again, and nothing else ever can.
  assert.equal((await fake.check(pathToFileURL(path.join(fake.folder, 'codeshi-plan-abc.html')).href)).cancel, true);
  for (const url of ['https://example.com/x.png', 'http://127.0.0.1:4318/api/board', pathToFileURL('/etc/hosts').href]) assert.equal((await fake.check(url)).cancel, true, url);
  assert.equal((await fake.check('data:image/png;base64,AAAA')).cancel, false);
  let granted = null; fake.permissions()(null, 'media', value => { granted = value; }); assert.equal(granted, false);
});

test('cancelling the save dialog prints nothing, and a page that isn’t one is refused (#97)', async () => {
  const fake = electron({ answer: null }), save = createPlanPdf(fake);
  assert.equal(await save({ html: PAGE, name: 'Plan' }), null);
  assert.equal(fake.made.length, 0);
  await assert.rejects(save({ html: 42 }), /no page to print/);
  await assert.rejects(save({ html: '<html></html>' }), /no page to print/);
  await assert.rejects(save({ html: `<!doctype html>${'x'.repeat(PDF_PAGE_LIMIT)}` }), /too large for a PDF/);
  assert.equal(fake.dialog.asked.length, 1, 'Nothing is asked for a page that can’t be printed.');
});

test('the PDF’s file name has no characters a folder can’t hold, and only the page and its pictures load (#97)', () => {
  assert.equal(pdfName('Plan · a/b:c*?"<>|'), 'Plan · a-b-c------.pdf');
  assert.equal(pdfName(''), 'Codeshi Plan.pdf');
  assert.equal(pdfName('Plan.PDF'), 'Plan.pdf');
  // Built from this system's own paths: a file URL without a drive letter isn't a path on Windows.
  const page = path.resolve(os.tmpdir(), 'codeshi-plan-1.html'), pages = new Set([page]);
  assert.equal(allowed(pathToFileURL(page).href, pages), true);
  assert.equal(allowed(pathToFileURL(page.replace('plan-1', 'plan-2')).href, pages), false);
  assert.equal(allowed('data:text/plain,hi', pages), true);
  assert.equal(allowed('https://codeshi.dev', pages), false);
  assert.equal(allowed('file://%zz', pages), false);
});
