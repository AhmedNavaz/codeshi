import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';

// File paths a terminal printed (#161), such as src/app.js:42:7 in a test failure. The page finds what looks like a
// path in a line and asks which are files; a path is a file of the workspace only if it names a file inside one of its
// folders, once links are followed. One outside every folder, or that doesn't exist, stays plain text. A relative path
// is read from where the shell is now, then where it started, then each folder. Line numbers stay with the page.
export const PATH_CANDIDATES = 40, PATH_LENGTH = 1024;

const inside = (root, target) => target === root || target.startsWith(root.endsWith(path.sep) ? root : root + path.sep);

// Each folder of the workspace that is on this computer, by its real place.
export function folderRoots(project) {
  return (project?.folders || []).map(folder => {
    try { const root = fs.realpathSync.native(folder.path); return fs.statSync(root).isDirectory() ? { folder, root } : null; }
    catch { return null; }
  }).filter(Boolean);
}

// The workspace file a path names: its folder and its place there, or null. The innermost folder wins when one folder
// is inside another.
function placed(target, roots) {
  let real;
  try { real = fs.realpathSync.native(target); if (!fs.statSync(real).isFile()) return null; } catch { return null; }
  const match = roots.filter(item => inside(item.root, real)).sort((a, b) => b.root.length - a.root.length)[0];
  if (!match || real === match.root) return null;
  const relative = path.relative(match.root, real);
  return { folderId: match.folder.id, folderName: match.folder.displayName || match.folder.name, relative: relative.split(path.sep).join('/'), absolute: path.join(match.folder.path, relative), real };
}

export function resolvePrinted(raw, { roots, bases, home = os.homedir() }) {
  if (typeof raw !== 'string' || !raw || raw.length > PATH_LENGTH || raw.includes('\0')) return null;
  let text = raw;
  if (/^~[\\/]/.test(text)) text = path.join(home, text.slice(2));
  if (path.isAbsolute(text)) { const found = placed(text, roots); return found && view(found); }
  const tries = bases.map(base => path.resolve(base, text));
  // A path that starts with a folder's name, as agents write them in a workspace with several folders.
  const [first, ...rest] = text.split(/[\\/]/);
  if (rest.length) for (const { folder, root } of roots) if ([folder.displayName, folder.name].includes(first)) tries.push(path.resolve(root, ...rest));
  for (const target of tries) { const found = placed(target, roots); if (found) return view(found); }
  return null;
}
const view = ({ real, ...found }) => found;

// A file of one folder of the workspace, by its real place, for Show in Finder. Anything else is refused.
export function workspaceFile(project, folderId, relative) {
  const folder = (project?.folders || []).find(item => item.id === folderId);
  if (!folder || typeof relative !== 'string' || !relative || relative.length > PATH_LENGTH || relative.includes('\0') || path.isAbsolute(relative)) throw new Error('That file isn’t in this workspace.');
  const roots = folderRoots({ folders: [folder] });
  const found = roots.length ? placed(path.resolve(roots[0].root, ...relative.split('/')), roots) : null;
  if (!found) throw new Error('That file isn’t in this workspace’s folders any more.');
  return found.real;
}

// Where a shell is now, after any cd: read from the system, since a shell needn't say. null when it can't be told.
export function processDirectory(pid, platform = process.platform) {
  return new Promise(resolve => {
    if (!Number.isInteger(pid) || pid <= 0) { resolve(null); return; }
    if (platform === 'linux') { fs.readlink(`/proc/${pid}/cwd`, (error, value) => resolve(error ? null : value)); return; }
    if (platform !== 'darwin') { resolve(null); return; }
    execFile('/usr/sbin/lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'], { timeout: 1500 }, (error, stdout) => {
      const line = String(stdout || '').split('\n').find(item => item.startsWith('n/'));
      resolve(!error && line ? line.slice(1) : null);
    });
  });
}
