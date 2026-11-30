import nodePath from 'node:path';
import { installAntigravity } from './antigravity-install.mjs';
import { accountStatus, listModels, connectAccount, disconnectAccount, providerUsage, cancelSignIn, signingIn, clearUsage, accountsView } from './providers.mjs';
import { resolveBinary } from './resolve-binary.mjs';
import { EXISTING, validAccountId } from './account-registry.mjs';

// The agents' accounts (#186, docs/provider-accounts.md).
//
// /api/providers/<agent>/<action> works as before for the account already signed in on this computer, and takes
// ?account=<id> for another one: account, models, usage, connect (sign in), disconnect (sign out), cancel (a sign-in).
// /api/accounts lists every agent's accounts; POST /api/accounts/<agent> adds one and starts its sign-in;
// POST /api/accounts/<agent>/<id> renames it, turns it on or off, or makes it the one new tasks use; and
// POST /api/accounts/<agent>/<id>/remove signs it out and removes its profile.
//
// Responses name accounts by ID and the name you gave them. A profile's folder, an email or a credential never leaves
// the server, and nothing here grants a run any new permission or billing: that is still decided where each run starts.
const fail = (message, status = 400, extra = {}) => { throw Object.assign(new Error(message), { status, ...extra }); };
const names = { codex: 'Codex', claude: 'Claude', gemini: 'Gemini' };

export async function accountRoutes({ req, res, url, registry, body, json, options = {} }) {
  const accounts = registry.accounts;
  const providerMatch = url.pathname.match(/^\/api\/providers\/(codex|claude|gemini)\/(account|models|connect|disconnect|usage|install|cancel)$/);
  const accountMatch = url.pathname.match(/^\/api\/accounts(?:\/(codex|claude|gemini)(?:\/([a-z0-9]{1,32})(?:\/(remove))?)?)?$/);
  if (!providerMatch && !accountMatch) return false;
  const method = req.method;
  if (method !== 'GET' && method !== 'POST') fail('Unsupported method.', 405);
  const input = method === 'POST' ? await body(req) : {};
  const projectId = url.searchParams.get('projectId');
  const workspace = projectId ? registry.get(projectId).path : undefined;
  const googleRoot = nodePath.join(registry.dataRoot, 'google');
  const providerOptions = provider => ({ workspace, googleRoot, bin: resolveBinary(provider, { googleRoot }), ...options });
  // What is using an account, so it isn't signed out or removed under a run, a check or a sign-in.
  const busy = (provider, id) => accounts.inUse(provider, id) || (signingIn(provider, id) ? 'a sign-in' : null);
  // The accounts as Settings shows them, with each one's sign-in in progress.
  const view = () => accountsView(accounts);
  // An added account must start signed out: if a fresh profile already reports a sign-in, the agent is reading another
  // account's credentials, and Codeshi won't use it. Nothing secret is read; the agent only says whether it is signed in.
  const isolated = async (provider, id, status) => {
    const failed = status.isolation === 'failed' || status.isolation === 'unsupported' || accounts.neverSignedIn(provider, id) && status.authenticated === true;
    if (!failed) return;
    fail(status.isolation === 'unsupported' ? status.error : status.error || `${names[provider]} reported a sign-in for the new account before you signed in, so it isn’t keeping the account’s credentials apart from your others. Codeshi won’t use it. Update ${names[provider]}, then add the account again.`, 409, { category: 'account', isolation: 'failed' });
  };
  // note: whether to keep who is signed in. Not before the isolation check, which has to see the profile as it was.
  const check = async (provider, id, refresh, { note = true } = {}) => {
    const status = await accountStatus(provider, { ...providerOptions(provider), refresh, account: accounts.descriptor(provider, id) });
    if (note && status.identity && status.isolation !== 'failed') accounts.noteIdentity(provider, id, status.identity);
    return status;
  };

  if (providerMatch) {
    const [, provider, action] = providerMatch;
    if (action === 'install') { if (provider !== 'gemini' || method !== 'POST') fail('Use POST to install the Google connection.', 405); json(res, 200, await installAntigravity(googleRoot)); return true; }
    const requested = url.searchParams.get('account') || input.account || EXISTING;
    if (!validAccountId(requested)) fail('Choose one of this agent’s accounts.', 400);
    accounts.require(provider, requested);
    if (['connect', 'disconnect', 'cancel'].includes(action) && method !== 'POST') fail('Use POST.', 405);
    const refresh = url.searchParams.get('refresh') === '1', account = accounts.descriptor(provider, requested);
    if (action === 'account') { json(res, 200, { ...await check(provider, requested, refresh), account: requested }); return true; }
    if (action === 'models') { json(res, 200, await listModels(provider, { ...providerOptions(provider), refresh, account })); return true; }
    if (action === 'usage') { json(res, 200, await providerUsage(provider, { ...providerOptions(provider), refresh, account })); return true; }
    if (action === 'cancel') { json(res, 200, { ...cancelSignIn(provider, requested), providers: view() }); return true; }
    if (action === 'connect') {
      if (account.managed) await isolated(provider, requested, await check(provider, requested, true, { note: false }));
      // Signing in again gives the account new credentials: what was read or offered for it before is out of date.
      accounts.bump(provider, requested);
      json(res, 200, { ...await connectAccount(provider, { ...providerOptions(provider), account: accounts.descriptor(provider, requested) }), account: requested, providers: view() });
      return true;
    }
    const using = accounts.inUse(provider, requested);
    if (using) fail(`This account is in use by ${using}. Finish or stop it first, then sign out.`, 409, { inUse: using });
    const result = await disconnectAccount(provider, { ...providerOptions(provider), account });
    accounts.bump(provider, requested, { signedIn: false }); clearUsage(provider, requested);
    json(res, 200, { ...result, account: requested });
    return true;
  }

  const [, provider, id, action] = accountMatch;
  if (!provider) { if (method !== 'GET') fail('Use GET.', 405); json(res, 200, { providers: view() }); return true; }
  if (!id) {
    if (method !== 'POST') fail('Use POST to add an account.', 405);
    // Adding makes an empty profile, checks that the agent keeps it apart, then opens the agent's own sign-in. A sign-in
    // you cancel or that fails leaves the account signed out, to sign in again from its row.
    const added = accounts.add(provider, { label: input.label });
    let status;
    try {
      status = await check(provider, added.id, true, { note: false });
      if (!status.installed) fail(`Install ${names[provider]} before adding another account.`, 409);
      await isolated(provider, added.id, status);
    } catch (error) { try { accounts.remove(provider, added.id); } catch {} throw error; }
    let login = null, loginError = null;
    try { accounts.bump(provider, added.id); login = await connectAccount(provider, { ...providerOptions(provider), account: accounts.descriptor(provider, added.id) }); }
    catch (error) { loginError = error.message; }
    json(res, 200, { account: accounts.summary(provider, added.id), login, ...(loginError ? { loginError } : {}), providers: view() });
    return true;
  }
  if (!validAccountId(id)) fail('Choose one of this agent’s accounts.', 400);
  if (method !== 'POST') fail('Use POST.', 405);
  if (action === 'remove') {
    const entry = accounts.require(provider, id);
    if (!entry.managed) fail('The account already signed in on this computer can’t be removed here. Sign it out in its agent instead.', 400);
    const using = busy(provider, id);
    if (using) fail(`This account is in use by ${using}. Finish or stop it first.`, 409, { inUse: using });
    // Signed out first, through the agent, so its credentials (a file or a keychain entry) go too. If that fails while
    // the agent still says it is signed in, nothing is removed.
    const descriptor = accounts.descriptor(provider, id);
    try { await disconnectAccount(provider, { ...providerOptions(provider), account: descriptor }); }
    catch (error) {
      const status = await accountStatus(provider, { ...providerOptions(provider), refresh: true, account: descriptor }).catch(() => null);
      if (status?.authenticated === true) fail(`${names[provider]} couldn’t sign this account out (${String(error.message || 'no reason given').replace(/[.\s]+$/, '')}), so it wasn’t removed. Try again, or sign it out in ${names[provider]}.`, 502);
    }
    accounts.remove(provider, id); clearUsage(provider, id);
    json(res, 200, { removed: id, providers: view() });
    return true;
  }
  if (input.default === true) accounts.setDefault(provider, id);
  if (input.label !== undefined || input.enabled !== undefined) accounts.update(provider, id, { ...(input.label !== undefined ? { label: input.label } : {}), ...(input.enabled !== undefined ? { enabled: input.enabled === true } : {}) });
  json(res, 200, { account: accounts.summary(provider, id), providers: view() });
  return true;
}
