import fs from 'node:fs';
import { atomicJSON } from '../src/patches.mjs';

export const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([\da-zA-Z.-]+))?(?:\+[\da-zA-Z.-]+)?$/;
export function compareVersions(left, right) {
  const a = left.match(versionPattern), b = right.match(versionPattern);
  for (let i = 1; i <= 3; i++) if (Number(a[i]) !== Number(b[i])) return Number(a[i]) > Number(b[i]) ? 1 : -1;
  if (a[4] === b[4]) return 0;
  if (!a[4] || !b[4]) return a[4] ? -1 : 1;
  const ap = a[4].split('.'), bp = b[4].split('.');
  for (let i = 0; i < Math.max(ap.length, bp.length); i++) {
    if (ap[i] === undefined || bp[i] === undefined) return ap[i] === undefined ? -1 : 1;
    if (ap[i] === bp[i]) continue;
    const an = /^\d+$/.test(ap[i]), bn = /^\d+$/.test(bp[i]);
    if (an && bn) return Number(ap[i]) > Number(bp[i]) ? 1 : -1;
    if (an !== bn) return an ? -1 : 1;
    return ap[i] > bp[i] ? 1 : -1;
  }
  return 0;
}

// The installed changelog is the source of truth. Unreleased and newer entries never appear.
// Each item becomes plain text, without GitHub issue/PR references or HTML: the entry's bold
// title when it has one, and the start of its explanation, whole sentences where they fit.
const BRIEF = 230, LONGEST = 300;
const unlink = text => text.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
const plain = text => unlink(text).replace(/`([^`]+)`/g, '$1').replace(/\*\*([^*]+)\*\*/g, '$1').replace(/\*([^*\s][^*]*)\*/g, '$1');
const tidy = text => plain(text).replace(/\s*\((?:[^()]*#\d+[^()]*|thanks\s+@[^()]+)\)/gi, '').replace(/\s+/g, ' ').trim();

function brief(text) {
  const ends = [...text.matchAll(/[.!?]["”’)]?\s+(?=[A-Z0-9"“‘(<])/g)].map(match => match.index + match[0].trimEnd().length);
  ends.push(text.length);
  let end = ends[0];
  for (const next of ends) { if (next > BRIEF) break; end = next; }
  if (end <= LONGEST) return text.slice(0, end);
  const cut = text.slice(0, LONGEST), space = cut.lastIndexOf(' ');
  return cut.slice(0, space > LONGEST / 2 ? space : LONGEST).replace(/[\s,;:·–-]+$/, '') + '…';
}

function summarizeItem(line) {
  // "**Title** (#12). Text", "**Title.** Text" and "**Title (#12)**: Text" have a title; a line
  // that only starts with bold words, such as "**Text size** in Settings: …", is all text.
  const titled = unlink(line).match(/^\*\*([^*]+)\*\*(?:\s*\([^()]*#\d+[^()]*\))?([.:]?)(?:\s+(.*))?$/);
  if (titled && (titled[2] || /[.:!?]$/.test(titled[1].trim()) || !titled[3])) {
    return { title: tidy(titled[1]).replace(/[.:]$/, '').slice(0, 120), text: brief(tidy(titled[3] || '')) };
  }
  return { title: '', text: brief(tidy(line)) };
}

const internalSectionPattern = /^(?:internal|developer|tooling|tests?|documentation|docs|chores?|maintenance|infrastructure|ci|build)\b/i;

const internalPatterns = [
  /\b(?:backend\s+modules?|source\s+code|codebase|repository\s+root|repo\s+layout|directory\s+structure)\b/i,
  /\b(?:live|lives|moved)\s+in\s+`?src\/?`?/i,
  /\bcontributor\s+documentation\b/i,
  /\bdeveloper\s+documentation\b/i,
  /\b(?:test\s+coverage|tests?\s+cover|unit\s+tests?|automated\s+checks?|smoke\s+tests?)\b/i,
  /\b(?:sharing-container\s+inputs?|build\s+pipeline|packaging\s+inputs?|CI\/CD|dockerfile)\b/i,
  /\b(?:social-preview\s+artwork|package\s+description\s+in\s+the\s+README)\b/i,
  /\bseparate\s+interface\s+and\s+HTTP\s+route\s+modules\b/i,
];

// Contributors a release thanks. A line of its own, "Thanks to [@name](…) for the import fixes.", is kept as a
// sentence; "thanks @name" inside an item names them only. Only the login is kept, never the link: the page builds
// the GitHub address from it.
const LOGIN = /@([A-Za-z\d](?:[A-Za-z\d-]{0,37}[A-Za-z\d])?)(?![\w-])/g;
const logins = text => [...new Set([...unlink(text).matchAll(LOGIN)].map(match => match[1]))];
function addThanks(release, names, text = '') {
  for (const login of names) {
    const known = release.thanks.find(item => item.login.toLowerCase() === login.toLowerCase());
    if (known) { if (text && !known.text) known.text = text; } else if (release.thanks.length < 12) release.thanks.push({ login, text });
  }
}

function isUserFacingItem(text) {
  return !internalPatterns.some(pattern => pattern.test(text));
}

export function releaseNotes(changelog, current, since = null) {
  const releases = []; let release, section;
  for (const line of changelog.slice(0, 2 * 1024 * 1024).split(/\r?\n/)) {
    if (line.startsWith('## ')) {
      const heading = line.match(/^## \[([^\]]+)\](?: - (\d{4}-\d{2}-\d{2}))?/);
      release = heading && versionPattern.test(heading[1]) ? { version: heading[1], date: heading[2] || null, sections: [], thanks: [] } : null;
      section = null; if (release) releases.push(release);
    } else if (release && line.startsWith('### ')) {
      const title = plain(line.slice(4)).trim().slice(0, 80);
      section = internalSectionPattern.test(title) ? null : { title, items: [] };
      if (section && release.sections.length < 8) release.sections.push(section);
    } else if (release && /^Thanks to\b/i.test(line)) {
      addThanks(release, logins(line), brief(tidy(line)));
    } else if (release && /^- /.test(line)) {
      // An item left out of the notes, such as a test, still has its contributor thanked.
      const credit = line.search(/\bthanks\s+\[?@/i);
      if (credit >= 0) addThanks(release, logins(line.slice(credit)));
      if (section && isUserFacingItem(line) && section.items.length < 20) section.items.push(summarizeItem(line.slice(2)));
    }
  }
  if (!releases.some(item => compareVersions(item.version, current) === 0)) return [];
  const available = releases
    .map(item => ({ ...item, sections: item.sections.filter(s => s.items.length > 0) }))
    .filter(item => item.sections.length > 0 && compareVersions(item.version, current) <= 0);
  if (since) {
    return available
      .filter(item => compareVersions(item.version, since) > 0)
      .sort((a, b) => compareVersions(b.version, a.version))
      .slice(0, 5);
  }
  const matching = available.filter(item => compareVersions(item.version, current) === 0);
  if (matching.length > 0) return matching;
  const latest = available.sort((a, b) => compareVersions(b.version, a.version))[0];
  return latest ? [latest] : [];
}

// App bundles change when updated, reinstalled or translocated. Only the app version decides
// whether to announce an update; saved workspaces always open normally.
export function createReleaseState({ filename, version, changelog = '', existing = false }) {
  if (!versionPattern.test(version)) throw new Error('Invalid application version.');
  let saved = null;
  try { saved = JSON.parse(fs.readFileSync(filename, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error; }
  const previous = typeof saved?.lastSeenVersion === 'string' && versionPattern.test(saved.lastSeenVersion) ? saved.lastSeenVersion : null;
  let updated = previous ? compareVersions(version, previous) > 0 : existing || typeof saved?.install === 'string';
  const record = () => atomicJSON(filename, { version: 2, lastSeenVersion: version });
  if (!updated && !previous) record(); // A fresh profile starts onboarding without an update announcement.
  const get = () => ({ version, previousVersion: previous, updated, releases: releaseNotes(changelog, version, updated ? previous : null) });
  return {
    get,
    acknowledge() { if (updated) { record(); updated = false; } return get(); },
  };
}
