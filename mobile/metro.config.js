// The app speaks the same protocol as the phone page, so it loads the page's own files from public/ and the relay's
// public settings from remote/ instead of keeping copies that could drift apart.
const path = require('node:path');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
const repository = path.resolve(__dirname, '..');

config.watchFolders = [...(config.watchFolders || []), path.join(repository, 'public'), path.join(repository, 'remote')];
if (!config.resolver.sourceExts.includes('mjs')) config.resolver.sourceExts.push('mjs');
// The app's own packages come first. The shared files in public/ and remote/ import only each other, so the desktop's
// node_modules is never reached; packages that keep their own nested node_modules (such as Reanimated) still resolve.
config.resolver.nodeModulesPaths = [path.join(__dirname, 'node_modules')];

module.exports = config;
