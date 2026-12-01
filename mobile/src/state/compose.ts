// What another page puts into a workspace's message box: an issue or pull request from GitHub, or what Point and tell
// picked on a preview, with its picture. The conversation takes it the next time it shows and adds it to what's already
// typed, for you to read, add to and send. Nothing is sent by itself.
export type Handoff = { text: string; files?: { id: string; name: string; uri: string }[] };

const waiting = new Map<string, Handoff[]>();

export function handToChat(projectId: string, handoff: Handoff) {
  waiting.set(projectId, [...(waiting.get(projectId) || []), handoff]);
}

export function takeHandoffs(projectId: string): Handoff[] {
  const list = waiting.get(projectId) || [];
  waiting.delete(projectId);
  return list;
}
