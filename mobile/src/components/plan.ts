// A Plan card and schedule as the computer sends them, and how a card reads, shared by the Plan and a card's details.
import type { OrbState } from '@/components/ui';
import { agentName } from '@/relay/types';

export const COLUMNS = ['backlog', 'ready', 'doing', 'review', 'done'] as const;
export const COLUMN_NAMES: Record<string, string> = { backlog: 'Backlog', ready: 'Ready', doing: 'Doing', review: 'Review', done: 'Done' };
export type BoardCard = {
  id: string; title: string; notes?: string; column: string; revision: number; agent?: { provider: string; model?: string | null } | null; auto?: boolean;
  checks?: { text: string; done: boolean }[]; dependsOn?: string[]; draft?: unknown; closed?: boolean; folderId?: string | null; commentCount?: number;
  result?: { summary?: string; status?: string } | null; reason?: string | null; role?: string;
  taskState?: { id: string; status: string; approvals?: number; hasWorktree?: boolean; provider?: string; conversationId?: string | null; integration?: { files?: number | null; branch?: string | null } | null } | null;
};
export type Schedule = { id: string; title?: string; target?: { kind: string; cardId?: string; text?: string }; when: { kind?: string; at?: string; time?: string; days?: number[] } | any; paused?: boolean; nextAt?: string | null; missed?: unknown };

export const cardOrb = (card: BoardCard): OrbState => card.taskState?.approvals ? 'need' : card.column === 'doing' ? 'working' : card.column === 'review' ? 'done' : card.column === 'done' ? 'done' : 'idle';
export const cardDetail = (card: BoardCard) => {
  const checks = card.checks || [], done = checks.filter(item => item.done).length;
  return [card.draft ? 'Draft' : '', card.auto ? 'Auto' : card.agent ? agentName(card.agent.provider) : 'No agent yet', card.taskState?.approvals ? 'Needs you' : '', checks.length ? `${done}/${checks.length} checks` : '', card.dependsOn?.length ? `Waits for ${card.dependsOn.length}` : '']
    .filter(Boolean).join(' · ');
};
