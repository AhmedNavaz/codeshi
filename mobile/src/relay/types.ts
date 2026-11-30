// What the computer sends, as far as the app reads it. Fields the app doesn't use are left out.
export type Provider = 'codex' | 'claude' | 'gemini';
export const AGENTS: Provider[] = ['codex', 'claude', 'gemini'];
export const AGENT_NAMES: Record<string, string> = { codex: 'Codex', claude: 'Claude', gemini: 'Gemini' };
export const agentName = (provider?: string | null) => (provider && AGENT_NAMES[provider]) || 'The agent';

export type Folder = { id: string; name?: string; path: string; available?: boolean };
export type Project = {
  id: string; name: string; path: string; folders: Folder[]; available?: boolean;
  runningConversationId: string | null; pendingApprovals: number; updatedAt?: string;
};

export type NeedKind = 'approval' | 'question' | 'handoff' | 'retry' | 'plan' | 'check' | 'review' | 'card' | 'held' | 'limit' | 'schedule';
export type Need = { id: string; kind: NeedKind; projectId: string; workspace?: string; taskId?: string | null; title?: string; detail?: string };

export type Message = {
  id: string; role: 'user' | 'assistant' | 'error' | 'system' | 'note' | string; text: string; provider?: string; runId?: string;
  attachments?: { id?: string; name: string }[]; orchestrationId?: string; continuation?: boolean; at?: string;
};

export type Approval = {
  id: string; runId: string; kind?: string; provider?: string; title?: string; command?: string; details?: string; connector?: string;
  input?: Record<string, any>; scope?: { label: string };
};
export type Question = {
  id: string; runId: string; kind: 'question'; provider?: string; blocking?: boolean;
  questions: { header?: string; question: string; link?: string; multiple?: boolean; other?: boolean; secret?: boolean; options?: { label: string; description?: string; recommended?: boolean }[] }[];
};
export type Ask = Approval | Question;

export type Task = { id: string; title: string; status: string; provider?: string; approvals?: number; hasWorktree?: boolean };

export type Conversation = {
  id: string | null; status?: string; provider?: string; model?: string; effort?: string | null; mode?: string; approvalPolicy?: string;
  efforts?: Record<string, Record<string, string>>;
  activeRun?: { id: string; provider?: string; startedAt?: string } | null;
  lastRun?: { id: string; provider?: string; status?: string; errorCategory?: string } | null;
  pendingApprovals?: Ask[]; parallelTasks?: Task[]; task?: Task | null;
  queue?: { id: string; text: string }[]; queuePaused?: boolean;
  handoffOffer?: any; retryOffer?: any; resume?: any; limitSwitching?: any; routing?: { mode: string; allowApi?: boolean; check?: boolean } | null;
  execution?: { defaults?: { revision?: number }; active?: any };
  taskPolicy?: { allowedProviders?: string[] };
  messages: Message[]; delta?: boolean; earlier?: number; cursor?: number; step?: { runId?: string; text: string } | null;
};
