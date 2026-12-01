// A workspace's tasks side by side (#88): what needs you, what's working, what's ready to merge, and what finished.
// Each opens its own chat; one whose copy has changes opens Review and merge.
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { ActionSheetIOS, Alert, Platform, Pressable } from 'react-native';

import { NewTaskSheet } from '@/components/new-task-sheet';
import { Page } from '@/components/screen';
import { canMerge, ENDED, needs, type Task, taskState } from '@/components/tasks';
import { AgentMark, Button, Empty, Group, Icon, Orb, Row } from '@/components/ui';
import { api } from '@/relay/connection';
import { agentName } from '@/relay/types';
import { useCodeshi } from '@/state/codeshi';
import { act, useLoad } from '@/state/load';
import { useColors } from '@/theme';

export default function Tasks() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const colors = useColors();
  const { projects } = useCodeshi();
  const [creating, setCreating] = useState(false);
  const { data, error, loading, refresh } = useLoad(() => api('/api/tasks', { project: id }), `tasks:${id}`);
  const tasks: Task[] = (data?.tasks || []).filter((task: Task) => !task.closed);
  const groups: [string, Task[]][] = [
    ['Needs you', tasks.filter(needs)],
    ['Working', tasks.filter(task => !needs(task) && ['running', 'waiting'].includes(task.status))],
    ['Ready to merge', tasks.filter(task => !needs(task) && canMerge(task))],
    ['Finished', tasks.filter(task => !needs(task) && !['running', 'waiting'].includes(task.status) && !canMerge(task))],
  ];
  const chat = (task: Task) => router.push({ pathname: '/workspace/[id]', params: { id, task: task.id } });
  const review = (task: Task) => router.push({ pathname: '/workspace/[id]/review', params: { id, task: task.id } });
  function more(task: Task) {
    const options: { label: string; run(): void; destructive?: boolean }[] = [{ label: 'Open its chat', run: () => chat(task) }];
    if (canMerge(task)) options.push({ label: 'Review and merge', run: () => review(task) });
    if (task.status === 'waiting') options.push({ label: 'Start now', run: () => act(() => api(`/api/tasks/${task.id}/start`, { project: id, body: {} }), refresh) });
    if (ENDED.has(task.status) || (task.mode !== 'worktree' && !['running', 'waiting'].includes(task.status))) options.push({ label: 'Close', run: () => act(() => api(`/api/tasks/${task.id}/close`, { project: id, body: {} }), refresh) });
    if (Platform.OS === 'ios') ActionSheetIOS.showActionSheetWithOptions({ title: task.title, options: [...options.map(option => option.label), 'Cancel'], cancelButtonIndex: options.length }, index => options[index]?.run());
    else Alert.alert(task.title, undefined, [...options.map(option => ({ text: option.label, onPress: option.run })), { text: 'Cancel', style: 'cancel' as const }]);
  }
  return (
    <>
      <Stack.Screen options={{
        title: 'Tasks',
        headerRight: () => (
          <Pressable accessibilityRole="button" accessibilityLabel="New task" onPress={() => setCreating(true)} hitSlop={10} style={{ paddingHorizontal: 4 }}>
            <Icon name="plus.circle.fill" size={23} color={colors.accent} />
          </Pressable>
        ),
      }} />
      <Page loading={loading && !data} error={!data ? error : ''} refresh={refresh}>
        {tasks.length ? groups.filter(([, list]) => list.length).map(([title, list]) => (
          <Group key={title} title={title}>
            {list.map((task, index) => {
              const state = taskState(task);
              return (
                <Row key={task.id} title={task.title || 'Task'} leading={<Orb state={state.orb} />} last={index === list.length - 1}
                  detail={[state.words, agentName(task.provider), task.folderName].filter(Boolean).join(' · ')}
                  side={<AgentMark provider={task.provider} />}
                  onPress={() => (canMerge(task) && !needs(task) ? review(task) : chat(task))} onLongPress={() => more(task)} />
              );
            })}
          </Group>
        )) : (
          <Empty icon="square.split.2x1" title="No tasks" text="Tasks you start beside the Workspace chat show here, each in its own copy of the folder.">
            <Button title="New task" kind="primary" icon="plus" compact onPress={() => setCreating(true)} />
          </Empty>
        )}
      </Page>
      <NewTaskSheet
        visible={creating}
        onClose={() => setCreating(false)}
        projects={projects || []}
        initialProjectId={id}
        lockProject
        onCreated={(projectId, taskId) => {
          refresh();
          router.push({ pathname: '/workspace/[id]', params: { id: projectId, task: taskId } });
        }}
      />
    </>
  );
}
