// The Plan as a PDF (#97). The page asks where to save it, then the page it wrote (public/plan-export.js) is printed in a
// hidden window of its own: scripts off, sandboxed, in a session of its own that loads nothing but that page and the
// pictures inside it, and that can't open or go to anything else. The page is a file in the temporary folder for the
// moment it's printed, since a picture of a large Plan is too long for an address.
import path from 'node:path';
import fsDefault from 'node:fs';
import { randomBytes } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const PDF_PAGE_LIMIT = 48 * 1024 * 1024;
const PARTITION = 'codeshi-plan-pdf';

// A file name you'd recognise, without characters a folder can't hold.
export function pdfName(name) {
  const base = String(name || 'Codeshi Plan').replace(/\.pdf$/i, '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').replace(/\s+/g, ' ').trim().slice(0, 120) || 'Codeshi Plan';
  return `${base}.pdf`;
}

// What the printing session may load: the page being printed, and the pictures written into it.
export function allowed(url, pages) {
  if (url.startsWith('data:')) return true;
  if (!url.startsWith('file:')) return false;
  try { return pages.has(fileURLToPath(url)); } catch { return false; }
}

export function createPlanPdf({ app, BrowserWindow, dialog, session, fs = fsDefault, random = () => randomBytes(12).toString('hex') }) {
  const pages = new Set();
  let ses = null;
  const printing = () => {
    if (ses) return ses;
    ses = session.fromPartition(PARTITION, { cache: false });
    ses.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !allowed(details.url, pages) }));
    ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    return ses;
  };
  // { html, name } from the page; answers { path, name } once saved, or null when you cancel.
  return async function savePlanPdf(input, parent) {
    const html = input?.html;
    if (typeof html !== 'string' || !html.startsWith('<!doctype html>')) throw Error('There is no page to print.');
    if (Buffer.byteLength(html) > PDF_PAGE_LIMIT) throw Error('This Plan is too large for a PDF. Export it as Markdown instead.');
    const choice = await dialog.showSaveDialog(parent, { defaultPath: path.join(app.getPath('documents'), pdfName(input?.name)), filters: [{ name: 'PDF', extensions: ['pdf'] }], properties: ['createDirectory', 'showOverwriteConfirmation'] });
    if (choice.canceled || !choice.filePath) return null;
    const file = path.join(app.getPath('temp'), `codeshi-plan-${random()}.html`);
    let page = null;
    try {
      fs.writeFileSync(file, html, { mode: 0o600 });
      pages.add(file);
      page = new BrowserWindow({ show: false, width: 900, height: 1200, webPreferences: { session: printing(), javascript: false, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, spellcheck: false } });
      page.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      page.webContents.on('will-navigate', event => event.preventDefault());
      await page.loadURL(pathToFileURL(file).href);
      const pdf = await page.webContents.printToPDF({ pageSize: 'A4', printBackground: true, preferCSSPageSize: true });
      fs.writeFileSync(choice.filePath, pdf);
      return { path: choice.filePath, name: path.basename(choice.filePath) };
    } finally {
      pages.delete(file);
      if (page && !page.isDestroyed()) page.destroy();
      try { fs.rmSync(file, { force: true }); } catch { /* The temporary folder is cleared by the system too. */ }
    }
  };
}
