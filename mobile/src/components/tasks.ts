// What a task is, and how its state reads, shared by a workspace's Tasks and the Tasks tab.
import type { OrbState } from '@/components/ui';

export type Task = {
  id: string; title: string; status: string; provider?: string; model?: string | null; folderName?: string; mode?: string; closed?: boolean;
  worktree?: string; approvals?: number; pendingApprovals?: number; reason?: string | null; integration?: { files?: number; branch?: string | null } | null; board?: unknown;
};
export const ENDED = new Set(['integrated', 'kept', 'discarded', 'cancelled']);
export const canMerge = (task: Task) => task.mode === 'worktree' && Boolean(task.worktree) && ['complete', 'stopped', 'failed', 'interrupted'].includes(task.status);
export const needs = (task: Task) => (task.approvals || task.pendingApprovals || 0) > 0;
export function taskState(task: Task): { orb: OrbState; words: string } {
  if (needs(task)) return { orb: 'need', words: 'Needs you' };
  if (task.status === 'running') return { orb: 'working', words: 'Working' };
  if (task.status === 'waiting') return { orb: 'idle', words: 'Waiting to start' };
  if (canMerge(task)) return { orb: 'done', words: task.status === 'complete' ? 'Ready to merge' : 'Stopped · changes to review' };
  if (task.status === 'integrated') return { orb: 'done', words: task.integration?.files ? `Merged · ${task.integration.files} file${task.integration.files === 1 ? '' : 's'}` : 'Merged' };
  if (task.status === 'kept') return { orb: 'done', words: `Kept as ${task.integration?.branch || 'a branch'}` };
  if (task.status === 'discarded') return { orb: 'idle', words: 'Discarded' };
  if (['failed', 'stopped', 'interrupted', 'lost', 'detached'].includes(task.status)) return { orb: 'stopped', words: task.status === 'failed' ? 'Failed' : task.status === 'lost' ? 'Its copy is gone' : task.status === 'detached' ? 'Its folder left the workspace' : 'Stopped' };
  return { orb: 'done', words: 'Finished' };
}
