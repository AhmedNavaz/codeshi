import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes, randomUUID } from 'node:crypto';

// Several accounts for one agent (#186, docs/provider-accounts.md). Each agent always has its `existing` account: the
// sign-in already on this computer, used as it is today and never copied, moved or signed out by a migration. An added
// account is a managed profile: an empty folder of its own under Codeshi's data folder, signed in through the agent's own
// sign-in, so its credentials never mix with another account's.
//
// The registry lives beside projects.json, outside every workspace's backup, and holds only what Codeshi needs to choose an
// account: an opaque ID, the name you gave it, whether it is on, which one new tasks use, and a revision that changes on
// every sign-in and sign-out so readings, offers and native sessions from before can't be mistaken for current ones. A
// profile's path is worked out from the agent and ID, never taken from a request, and never leaves the server.
export const EXISTING = 'existing';
export const ACCOUNT_PROVIDERS = ['codex', 'claude', 'gemini'];
export const ACCOUNT_LIMIT = 8;
const LABEL_MAX = 60;
const ID = /^(?:existing|a[0-9a-f]{16})$/;
const fail = (message, status = 400, extra = {}) => Object.assign(new Error(message), { status, ...extra });
export const validAccountId = id => typeof id === 'string' && ID.test(id);
const agentName = provider => ({ codex: 'Codex', claude: 'Claude', gemini: 'Gemini' })[provider] || provider;

// A name you gave an account: plain text on one line, at most 60 characters. Empty means no name.
export function cleanLabel(value) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') throw fail('Enter a name for the account.');
  const text = value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!text) return null;
  if ([...text].length > LABEL_MAX) throw fail(`Use up to ${LABEL_MAX} characters for an account name.`);
  return text;
}
// Which person an account belongs to, as a short hash of what the agent reported (an email), so two profiles signed in
// as the same person can be told apart from two people without keeping the address itself.
export const identityOf = (provider, email) => typeof email === 'string' && email.trim() ? createHash('sha256').update(`${provider}:${email.trim().toLowerCase()}`).digest('hex').slice(0, 16) : null;

export class AccountRegistry {
  // dataRoot null keeps everything in memory with only the existing accounts: a broker made on its own, as in tests.
  constructor({ dataRoot = null } = {}) {
    this.file = dataRoot ? path.join(dataRoot, 'accounts.json') : null;
    this.root = dataRoot ? path.join(dataRoot, 'accounts') : null;
    this.holds = new Map(); this.listeners = new Set(); this.seen = null;
    this.state = this.read();
  }

  empty() { return { version: 1, accounts: [], defaults: {}, existing: {} }; }
  read() {
    if (!this.file) return this.empty();
    let source;
    try { const stat = fs.statSync(this.file); this.seen = stat.mtimeMs; source = fs.readFileSync(this.file, 'utf8'); }
    catch (error) { if (error.code === 'ENOENT') return this.empty(); throw error; }
    const saved = JSON.parse(source), state = this.empty();
    if (saved?.version !== 1) throw new Error(`Unsupported account registry: ${this.file}`);
    for (const item of Array.isArray(saved.accounts) ? saved.accounts : []) {
      if (!ACCOUNT_PROVIDERS.includes(item?.provider) || !validAccountId(item.id) || item.id === EXISTING) continue;
      let label = null; try { label = cleanLabel(item.label); } catch {}
      state.accounts.push({ id: item.id, provider: item.provider, label, enabled: item.enabled !== false, revision: Number.isSafeInteger(item.revision) && item.revision > 0 ? item.revision : 1, createdAt: typeof item.createdAt === 'string' ? item.createdAt : null, ...(typeof item.identity === 'string' && /^[0-9a-f]{16}$/.test(item.identity) ? { identity: item.identity } : {}), ...(item.signedIn === true ? { signedIn: true } : {}) });
    }
    for (const provider of ACCOUNT_PROVIDERS) {
      const id = saved.defaults?.[provider];
      if (validAccountId(id)) state.defaults[provider] = id;
      const existing = saved.existing?.[provider];
      if (existing && typeof existing === 'object') { let label = null; try { label = cleanLabel(existing.label); } catch {} state.existing[provider] = { label, revision: Number.isSafeInteger(existing.revision) && existing.revision > 0 ? existing.revision : 1, ...(typeof existing.identity === 'string' && /^[0-9a-f]{16}$/.test(existing.identity) ? { identity: existing.identity } : {}) }; }
    }
    return state;
  }
  // Another window of the app may have changed the file.
  fresh() {
    if (!this.file) return this.state;
    try { if (fs.statSync(this.file).mtimeMs !== this.seen) this.state = this.read(); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    return this.state;
  }
  save() {
    this.changed();
    if (!this.file) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const temporary = path.join(path.dirname(this.file), `.accounts-${process.pid}-${randomUUID()}.tmp`); let fd;
    try {
      fd = fs.openSync(temporary, 'wx', 0o600); fs.writeFileSync(fd, `${JSON.stringify(this.state, null, 2)}\n`); fs.fsyncSync(fd); fs.closeSync(fd); fd = undefined;
      fs.renameSync(temporary, this.file); this.seen = fs.statSync(this.file).mtimeMs;
    } finally { if (fd !== undefined) fs.closeSync(fd); try { fs.unlinkSync(temporary); } catch (error) { if (error.code !== 'ENOENT') throw error; } }
  }
  onChange(listener) { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  changed() { for (const listener of this.listeners) { try { listener(); } catch {} } }

  provider(provider) { if (!ACCOUNT_PROVIDERS.includes(provider)) throw fail('Choose Codex, Claude or Gemini.'); return provider; }
  existing(provider) { const saved = this.fresh().existing[provider] || {}; return { id: EXISTING, provider, label: saved.label || null, enabled: true, managed: false, revision: saved.revision || 1, createdAt: null, ...(saved.identity ? { identity: saved.identity } : {}) }; }
  // Every account of an agent: the existing one first, then added ones in the order they were added.
  entries(provider) { this.provider(provider); return [this.existing(provider), ...this.fresh().accounts.filter(item => item.provider === provider).map(item => ({ ...item, managed: true }))]; }
  get(provider, id) { if (!ACCOUNT_PROVIDERS.includes(provider) || !validAccountId(id)) return null; return this.entries(provider).find(item => item.id === id) || null; }
  require(provider, id) { const entry = this.get(provider, id); if (!entry) throw fail(`That ${agentName(provider)} account is no longer in Codeshi. Choose another one.`, 404, { category: 'account' }); return entry; }
  // The account new tasks use: the one you chose, while it is still here and on, else the existing one.
  defaultId(provider) { const id = this.fresh().defaults[provider], entry = id && this.get(provider, id); return entry?.enabled ? entry.id : EXISTING; }
  enabled(provider) { return this.entries(provider).filter(item => item.enabled); }
  // Whether an agent has more than its existing account, which is all there is to choose from otherwise.
  multiple(provider) { return this.entries(provider).length > 1; }

  // What a run, a check or a sign-in is given: frozen, and resolved here so a request can never name a path.
  descriptor(provider, id = this.defaultId(provider)) {
    const entry = this.require(provider, id);
    return Object.freeze({ provider, accountId: entry.id, revision: entry.revision, managed: entry.managed, ...(entry.managed ? { home: this.profileDir(provider, entry.id) } : {}) });
  }
  // A descriptor that is still current: the account is still here, on, and signed in or out no differently since.
  current(descriptor) {
    if (!descriptor) return false;
    const entry = this.get(descriptor.provider, descriptor.accountId);
    return Boolean(entry && entry.enabled && entry.revision === descriptor.revision);
  }

  // What may leave the server: names and states, never a path, an email or a credential.
  summary(provider, id) {
    const entry = this.require(provider, id), others = this.entries(provider).filter(item => item.id !== id && item.identity);
    return { id: entry.id, provider, label: entry.label, managed: entry.managed, enabled: entry.enabled, default: this.defaultId(provider) === entry.id, revision: entry.revision, ...(entry.identity && others.some(item => item.identity === entry.identity) ? { duplicate: true } : {}), ...(this.inUse(provider, id) ? { inUse: this.inUse(provider, id) } : {}) };
  }
  view() { return Object.fromEntries(ACCOUNT_PROVIDERS.map(provider => [provider, { default: this.defaultId(provider), accounts: this.entries(provider).map(item => ({ ...this.summary(provider, item.id), name: this.displayName(provider, item.id) })) }])); }
  // The name you gave an account, if any.
  label(provider, id) { return this.get(provider, id)?.label || null; }
  // An account as the conversation names it: Codex for the existing one, Codex · Work for one you named, and Codex
  // account 2 for an added one you didn't. One that has gone is named by its agent.
  displayName(provider, id) {
    const entry = id ? this.get(provider, id) : null, agent = agentName(provider);
    if (!entry) return agent;
    if (entry.label) return `${agent} · ${entry.label}`;
    return entry.managed ? `${agent} account ${this.entries(provider).filter(item => item.managed).findIndex(item => item.id === id) + 2}` : agent;
  }

  // The folder an added account's agent keeps its sign-in in. Made on first use, private to this user, and checked to be
  // a real folder inside Codeshi's own, so a link can't send an agent's credentials anywhere else.
  profileDir(provider, id) {
    if (!this.root) throw fail('Added accounts need Codeshi’s data folder.', 500);
    if (!ACCOUNT_PROVIDERS.includes(provider) || !validAccountId(id) || id === EXISTING) throw fail('Invalid account.', 400);
    const parent = path.join(this.root, provider), folder = path.join(parent, id);
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    for (const directory of [this.root, parent, folder]) if (fs.lstatSync(directory).isSymbolicLink()) throw fail('An account folder is a link, so Codeshi won’t use it. Remove the account and add it again.', 409);
    const real = fs.realpathSync(folder), base = fs.realpathSync(this.root);
    if (path.relative(base, real) !== path.join(provider, id)) throw fail('An account folder is outside Codeshi’s data folder, so Codeshi won’t use it.', 409);
    try { fs.chmodSync(real, 0o700); } catch {}
    return real;
  }

  add(provider, { label = null } = {}) {
    this.provider(provider);
    if (!this.root) throw fail('Added accounts need Codeshi’s data folder.', 500);
    const state = this.fresh();
    if (state.accounts.filter(item => item.provider === provider).length >= ACCOUNT_LIMIT) throw fail(`Codeshi keeps up to ${ACCOUNT_LIMIT} added accounts for ${agentName(provider)}. Remove one first.`, 409);
    const entry = { id: `a${randomBytes(8).toString('hex')}`, provider, label: cleanLabel(label), enabled: true, revision: 1, createdAt: new Date().toISOString() };
    state.accounts.push(entry);
    try { this.profileDir(provider, entry.id); } catch (error) { state.accounts = state.accounts.filter(item => item !== entry); throw error; }
    this.save();
    return this.summary(provider, entry.id);
  }
  update(provider, id, { label, enabled } = {}) {
    const entry = this.require(provider, id), state = this.fresh();
    if (!entry.managed) {
      if (enabled === false) throw fail('The account already signed in on this computer stays on. Sign it out in its agent if you don’t want it used.', 400);
      if (label !== undefined) state.existing[provider] = { ...state.existing[provider], label: cleanLabel(label), revision: entry.revision, ...(entry.identity ? { identity: entry.identity } : {}) };
    } else {
      const saved = state.accounts.find(item => item.provider === provider && item.id === id);
      if (label !== undefined) saved.label = cleanLabel(label);
      if (enabled !== undefined) saved.enabled = enabled === true;
    }
    this.save();
    return this.summary(provider, id);
  }
  setDefault(provider, id) {
    const entry = this.require(provider, id);
    if (!entry.enabled) throw fail('Turn this account on before new tasks use it.', 409);
    this.fresh().defaults[provider] = id; this.save();
    return this.summary(provider, id);
  }
  // A sign-in or sign-out: everything read or offered for the account before it is out of date.
  bump(provider, id, { signedIn } = {}) {
    const entry = this.require(provider, id), state = this.fresh();
    if (entry.managed) { const saved = state.accounts.find(item => item.provider === provider && item.id === id); saved.revision = entry.revision + 1; delete saved.identity; if (signedIn !== undefined) { if (signedIn) saved.signedIn = true; else delete saved.signedIn; } }
    else state.existing[provider] = { ...state.existing[provider], label: entry.label, revision: entry.revision + 1 };
    this.save();
  }
  // What the agent says about who is signed in. A different person than before means the account changed outside
  // Codeshi, so it gets a new revision too, and nothing from before is used again.
  noteIdentity(provider, id, identity) {
    const entry = this.get(provider, id);
    if (!entry || !identity || entry.identity === identity) return false;
    const state = this.fresh(), saved = entry.managed ? state.accounts.find(item => item.provider === provider && item.id === id) : (state.existing[provider] ||= { label: entry.label, revision: entry.revision });
    const changed = Boolean(entry.identity);
    saved.identity = identity; if (changed) saved.revision = entry.revision + 1;
    if (entry.managed) saved.signedIn = true;
    this.save();
    return changed;
  }
  // A profile that has never been signed in, which is what the isolation check before a sign-in expects.
  neverSignedIn(provider, id) { const entry = this.get(provider, id); return Boolean(entry?.managed && !entry.signedIn); }
  remove(provider, id) {
    const entry = this.require(provider, id);
    if (!entry.managed) throw fail('The account already signed in on this computer can’t be removed here. Sign it out in its agent instead.', 400);
    const busy = this.inUse(provider, id); if (busy) throw fail(`This account is in use by ${busy}. Finish or stop it first.`, 409, { inUse: busy });
    const state = this.fresh();
    state.accounts = state.accounts.filter(item => !(item.provider === provider && item.id === id));
    if (state.defaults[provider] === id) delete state.defaults[provider];
    this.save();
    this.clearProfile(provider, id);
  }
  // Only the account's own folder goes, and only if it is the real folder inside Codeshi's: a link is removed as a link.
  clearProfile(provider, id) {
    if (!this.root || !validAccountId(id) || id === EXISTING || !ACCOUNT_PROVIDERS.includes(provider)) return;
    const folder = path.join(this.root, provider, id);
    let stat; try { stat = fs.lstatSync(folder); } catch (error) { if (error.code === 'ENOENT') return; throw error; }
    if (stat.isSymbolicLink()) { fs.unlinkSync(folder); return; }
    const base = fs.realpathSync(this.root);
    if (path.relative(base, fs.realpathSync(folder)) !== path.join(provider, id)) throw fail('An account folder is outside Codeshi’s data folder, so Codeshi didn’t remove it.', 409);
    fs.rmSync(folder, { recursive: true, force: true });
  }

  // What is using an account right now (a run, a check, a review or a sign-in), so it can't be signed out or removed
  // under it. Each use releases itself once.
  hold(provider, id, what = 'a run') {
    const key = `${provider}:${id}`, uses = this.holds.get(key) || [], use = { what };
    uses.push(use); this.holds.set(key, uses);
    let released = false;
    return () => { if (released) return; released = true; const left = (this.holds.get(key) || []).filter(item => item !== use); if (left.length) this.holds.set(key, left); else this.holds.delete(key); };
  }
  inUse(provider, id) { return this.holds.get(`${provider}:${id}`)?.[0]?.what || null; }
}
