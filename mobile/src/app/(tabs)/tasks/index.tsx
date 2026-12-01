// Tasks across every workspace: what needs you, what's working, what's ready to merge and what finished, newest first.
import { useRouter } from 'expo-router';

import { Page } from '@/components/screen';
import { AgentMark, Empty, Group, Orb, Row } from '@/components/ui';
import { api } from '@/relay/connection';
import { agentName } from '@/relay/types';
import { useCodeshi } from '@/state/codeshi';
import { useLoad } from '@/state/load';

import { canMerge, type Task, taskState } from '@/components/tasks';

type Listed = Task & { projectId: string; workspace: string };

export default function AllTasks() {
  const router = useRouter();
  const { projects } = useCodeshi();
  const ids = (projects || []).map(item => item.id);
  // One request per workspace, one after another over the relay.
  const { data, error, loading, refresh } = useLoad(async () => {
    const lists = await Promise.all((projects || []).map(async project => {
      try { return ((await api('/api/tasks', { project: project.id })).tasks || []).map((task: Task) => ({ ...task, projectId: project.id, workspace: project.name })); }
      catch { return []; }
    }));
    return lists.flat().filter((task: Listed) => !task.closed) as Listed[];
  }, `all-tasks:${ids.join(',')}`, { every: 5000 });
  const tasks = data || [];
  const groups: [string, Listed[]][] = [
    ['Needs you', tasks.filter(task => taskState(task).orb === 'need')],
    ['Working', tasks.filter(task => taskState(task).orb !== 'need' && ['running', 'waiting'].includes(task.status))],
    ['Ready to merge', tasks.filter(task => taskState(task).orb !== 'need' && canMerge(task))],
    ['Finished', tasks.filter(task => taskState(task).orb !== 'need' && !['running', 'waiting'].includes(task.status) && !canMerge(task)).slice(0, 30)],
  ];
  return (
    <Page loading={(loading || projects === null) && !data} error={!data ? error : ''} refresh={refresh}>
      {tasks.length ? groups.filter(([, list]) => list.length).map(([title, list]) => (
        <Group key={title} title={title}>
          {list.map((task, index) => {
            const state = taskState(task);
            return (
              <Row key={`${task.projectId}:${task.id}`} title={task.title || 'Task'} leading={<Orb state={state.orb} />} side={<AgentMark provider={task.provider} />} last={index === list.length - 1}
                detail={[(projects?.length || 0) > 1 ? task.workspace : '', state.words, agentName(task.provider)].filter(Boolean).join(' · ')}
                onPress={() => router.push(canMerge(task) && state.orb !== 'need' ? { pathname: '/workspace/[id]/review', params: { id: task.projectId, task: task.id } } : { pathname: '/workspace/[id]', params: { id: task.projectId, task: task.id } })} />
            );
          })}
        </Group>
      )) : data ? <Empty icon="square.split.2x1" title="No tasks" text="Tasks and Plan cards that run beside a Workspace chat show here, from every workspace." /> : null}
    </Page>
  );
}
