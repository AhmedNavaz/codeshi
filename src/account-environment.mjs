// The environment an agent runs with for one account (#186, docs/provider-accounts.md). The existing account keeps
// today's environment exactly. An added account gets its own profile folder, and everything that could make the agent sign
// in as someone else is taken out first: API keys, tokens, and a profile or keychain override inherited from the shell.
// The server's own environment is never changed; each call returns a new object.
//
// - Claude Code keeps its sign-in in CLAUDE_CONFIG_DIR, and on macOS in a keychain entry named after that folder.
//   CLAUDE_SECURESTORAGE_CONFIG_DIR is set to the same folder, so an inherited one can't point at another account's entry.
// - Codex keeps its sign-in in CODEX_HOME, as a file or a keychain entry named after the folder's real path.
// - Google's Antigravity runtime keeps its sign-in in GEMINI_HOME, which the Google connection sets from the account's
//   profile (src/antigravity.mjs). The runtime itself stays shared.
const CLEAR = {
  claude: /^(?:ANTHROPIC_(?:API_KEY|AUTH_TOKEN|BASE_URL|BEDROCK_BASE_URL|VERTEX_BASE_URL|VERTEX_PROJECT_ID|FOUNDRY_API_KEY|FOUNDRY_BASE_URL)|CLAUDE_CODE_(?:OAUTH_TOKEN|OAUTH_REFRESH_TOKEN|OAUTH_SCOPES|USE_BEDROCK|USE_VERTEX|USE_FOUNDRY|SKIP_BEDROCK_AUTH|SKIP_VERTEX_AUTH|API_KEY_HELPER_TTL_MS)|CLAUDE_CONFIG_DIR|CLAUDE_SECURESTORAGE_CONFIG_DIR|AWS_BEARER_TOKEN_BEDROCK)$/i,
  codex: /^(?:OPENAI_(?:API_KEY|BASE_URL|ORG_ID|ORGANIZATION|PROJECT)|CODEX_(?:API_KEY|HOME|ACCESS_TOKEN|AUTH_TOKEN))$/i,
  gemini: /^(?:GEMINI_HOME|GEMINI_API_KEY|GOOGLE_API_KEY|GOOGLE_APPLICATION_CREDENTIALS|GOOGLE_GENAI_USE_VERTEXAI|GOOGLE_CLOUD_PROJECT|GOOGLE_CLOUD_LOCATION)$/i,
};
export const clearedForAccounts = provider => CLEAR[provider];

export function accountEnvironment(account, env = process.env) {
  if (!account?.managed) return { ...env };
  if (!CLEAR[account.provider] || typeof account.home !== 'string' || !account.home) throw Object.assign(new Error('This account has no profile folder. Remove it and add it again.'), { status: 409, category: 'account' });
  const out = {};
  for (const [key, value] of Object.entries(env)) if (!CLEAR[account.provider].test(key)) out[key] = value;
  if (account.provider === 'claude') { out.CLAUDE_CONFIG_DIR = account.home; out.CLAUDE_SECURESTORAGE_CONFIG_DIR = account.home; }
  if (account.provider === 'codex') out.CODEX_HOME = account.home;
  return out;
}

// Where the Google connection keeps an account's profile: the existing one in the Google folder as before, an added one in
// its own folder, laid out the same way (profile/, and homes/ for runs with skills).
export const googleProfileRoot = (account, googleRoot) => account?.managed && account.provider === 'gemini' ? account.home : googleRoot;

// What a run's worker needs to start the agent as this account. The descriptor has the profile path, so it goes to the
// worker over its private channel and is never saved in a journal.
export const workerAccount = account => account ? { provider: account.provider, accountId: account.accountId, revision: account.revision, managed: account.managed, ...(account.managed ? { home: account.home } : {}) } : null;
