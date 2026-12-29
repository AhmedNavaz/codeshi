import { createHash } from 'node:crypto';
import { findApp, KIND_NAMES, projectKind, runCommand } from './device-run.mjs';

// The desktop's Devices tab (public/devices.js): iOS simulators, Android emulators and phones connected with USB
// debugging. It lists them, starts and shuts them down, shows a running one's screen and passes taps and typing to it
// (simulators.mjs, shared with the phone's Preview), and works out the command that runs the workspace's app on one.
// The command itself runs in a terminal of the workspace, which the page opens, so it is the person's own run.
const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };

export function createDeviceRoutes({ registry, body, json, simulators, platform = process.platform }) {
  async function route({ req, res, url }) {
    if (!/^\/api\/devices(?:\/|$)/.test(url.pathname)) return false;
    const path = url.pathname, method = req.method;
    if (path === '/api/devices' && method === 'GET') { json(res, 200, await simulators.devices()); return true; }
    if (path === '/api/devices/screen' && method === 'GET') {
      const id = String(url.searchParams.get('id') || ''), shot = await simulators.shot(id);
      const hash = createHash('sha256').update(shot.image).digest('hex').slice(0, 24);
      json(res, 200, hash === url.searchParams.get('since') ? { same: true, hash } : { hash, image: shot.image, mime: shot.mime, width: shot.width, height: shot.height });
      return true;
    }
    // Run in the sidebar asks which folder holds a phone app before any device is chosen: the folder Run shows first,
    // then the workspace's others in order. No app anywhere means the sidebar doesn't offer Run on device.
    if (path === '/api/devices/app' && method === 'GET') {
      const project = registry.get(String(url.searchParams.get('projectId') || ''));
      if (!project) fail('Select a workspace first.');
      const wanted = url.searchParams.get('folderId') || '', folders = [...project.folders].sort((a, b) => (b.id === wanted) - (a.id === wanted));
      for (const folder of folders) {
        const { folder: place, sub } = findApp(folder.path), kind = projectKind(place);
        if (kind) { json(res, 200, { app: { folderId: folder.id, folder: folder.displayName || folder.name, sub, kind, label: KIND_NAMES[kind] } }); return true; }
      }
      json(res, 200, { app: null });
      return true;
    }
    if (path === '/api/devices/run' && method === 'GET') {
      const project = registry.get(String(url.searchParams.get('projectId') || ''));
      if (!project) fail('Select a workspace first.');
      const folder = project.folders.find(entry => entry.id === url.searchParams.get('folderId')) || project.folders[0];
      if (!folder) fail('This workspace has no folder.');
      const id = String(url.searchParams.get('id') || ''), { devices } = await simulators.devices(), device = devices.find(item => item.id === id);
      if (!device) fail('That device isn’t here anymore.', 404);
      json(res, 200, { folderId: folder.id, device: device.id, ...runCommand(folder.path, device, { platform, adb: simulators.adbPath?.() || null }) });
      return true;
    }
    if (method !== 'POST') fail('That isn’t something the Devices tab can do.', 405);
    const input = await body(req, 8 * 1024), id = String(input.id || '');
    if (path === '/api/devices/boot') { json(res, 200, await simulators.boot(id)); return true; }
    if (path === '/api/devices/shutdown') { json(res, 200, await simulators.shutdown(id)); return true; }
    if (path === '/api/devices/window') { json(res, 200, await simulators.showWindow(id)); return true; }
    if (path === '/api/devices/input') { json(res, 200, await simulators.input(id, input)); return true; }
    fail('That isn’t something the Devices tab can do.', 404);
  }
  return { route };
}
