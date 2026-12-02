// Tasks across workspaces: filterable by workspace & status, fast batched loading, and a "+" button to start a new task.
import { Stack, useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { NewTaskSheet } from '@/components/new-task-sheet';
import { Page } from '@/components/screen';
import { canMerge, type Task, taskState } from '@/components/tasks';
import { AgentMark, Button, Empty, Group, Icon, Orb, Row } from '@/components/ui';
import { api } from '@/relay/connection';
import { agentName } from '@/relay/types';
import { useCodeshi } from '@/state/codeshi';
import { useLoad } from '@/state/load';
import { useColors } from '@/theme';

type Listed = Task & { projectId: string; workspace: string };
type StatusFilter = 'all' | 'active' | 'needs' | 'merge' | 'finished';

const STATUS_TABS: { id: StatusFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'active', label: 'Working' },
  { id: 'needs', label: 'Needs you' },
  { id: 'merge', label: 'To merge' },
  { id: 'finished', label: 'Finished' },
];

export default function AllTasks() {
  const router = useRouter();
  const colors = useColors();
  const { projects } = useCodeshi();
  const [workspaceFilter, setWorkspaceFilter] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [creating, setCreating] = useState(false);

  const ids = (projects || []).map(item => item.id);
  const { data, error, loading, refresh } = useLoad(async () => {
    if (!projects?.length) return [] as Listed[];
    // Prefer the single batched endpoint (1 round-trip); fall back to per-workspace reads on older desktop builds.
    try {
      const batched = await api('/api/tasks?all=1');
      if (Array.isArray(batched?.tasks)) {
        return batched.tasks.filter((task: Listed) => !task.closed) as Listed[];
      }
    } catch { /* Older desktop version: fetch per workspace below. */ }
    const lists = await Promise.all(projects.map(async project => {
      try {
        return ((await api('/api/tasks', { project: project.id })).tasks || [])
          .map((task: Task) => ({ ...task, projectId: project.id, workspace: project.name }));
      } catch {
        return [];
      }
    }));
    return lists.flat().filter((task: Listed) => !task.closed) as Listed[];
  }, `all-tasks:${ids.join(',')}`, { every: 5000 });

  const allTasks = data || [];

  // Count open tasks per workspace for the filter chips.
  const countsByProject = useMemo(() => {
    const map = new Map<string, number>();
    for (const task of allTasks) map.set(task.projectId, (map.get(task.projectId) || 0) + 1);
    return map;
  }, [allTasks]);

  const byWorkspace = useMemo(
    () => (workspaceFilter ? allTasks.filter(task => task.projectId === workspaceFilter) : allTasks),
    [allTasks, workspaceFilter]
  );

  const filtered = useMemo(() => {
    if (statusFilter === 'all') return byWorkspace;
    if (statusFilter === 'needs') return byWorkspace.filter(task => taskState(task).orb === 'need');
    if (statusFilter === 'active') return byWorkspace.filter(task => ['running', 'waiting'].includes(task.status));
    if (statusFilter === 'merge') return byWorkspace.filter(task => canMerge(task));
    return byWorkspace.filter(task => taskState(task).orb !== 'need' && !['running', 'waiting'].includes(task.status) && !canMerge(task));
  }, [byWorkspace, statusFilter]);

  const groups: [string, Listed[]][] = [
    ['Needs you', filtered.filter(task => taskState(task).orb === 'need')],
    ['Working', filtered.filter(task => taskState(task).orb !== 'need' && ['running', 'waiting'].includes(task.status))],
    ['Ready to merge', filtered.filter(task => taskState(task).orb !== 'need' && canMerge(task))],
    ['Finished', filtered.filter(task => taskState(task).orb !== 'need' && !['running', 'waiting'].includes(task.status) && !canMerge(task)).slice(0, 30)],
  ];

  const hasProjects = (projects?.length || 0) > 0;

  return (
    <>
      <Stack.Screen options={{
        headerRight: () => (hasProjects ? (
          <Pressable accessibilityRole="button" accessibilityLabel="New task" onPress={() => setCreating(true)} hitSlop={10} style={styles.addBtn}>
            <Icon name="plus.circle.fill" size={24} color={colors.accent} />
          </Pressable>
        ) : undefined),
      }} />
      <Page tab loading={(loading || projects === null) && !data} error={!data ? error : ''} refresh={refresh}>
        {/* Workspace filter chips */}
        {(projects?.length || 0) > 1 ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.wsChips}>
            {[{ id: null as string | null, name: 'All workspaces', count: allTasks.length }, ...(projects || []).map(item => ({ id: item.id, name: item.name, count: countsByProject.get(item.id) || 0 }))].map(item => {
              const active = workspaceFilter === item.id;
              return (
                <Pressable
                  key={item.id || 'all'}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  onPress={() => setWorkspaceFilter(item.id)}
                  style={[styles.chip, { backgroundColor: active ? colors.accent : colors.raised, borderColor: active ? colors.accent : colors.border }]}>
                  <Text style={[styles.chipText, { color: active ? colors.onAccent : colors.textStrong }]} numberOfLines={1}>
                    {item.name}
                  </Text>
                  {item.count > 0 ? (
                    <View style={[styles.badge, { backgroundColor: active ? 'rgba(255,255,255,0.22)' : colors.strong }]}>
                      <Text style={[styles.badgeText, { color: active ? colors.onAccent : colors.muted }]}>{item.count}</Text>
                    </View>
                  ) : null}
                </Pressable>
              );
            })}
          </ScrollView>
        ) : null}

        {/* Status filter chips */}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.statusChips}>
          {STATUS_TABS.map(tab => {
            const active = statusFilter === tab.id;
            return (
              <Pressable
                key={tab.id}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                onPress={() => setStatusFilter(tab.id)}
                style={[styles.statusChip, { backgroundColor: active ? colors.accentBg : 'transparent', borderColor: active ? colors.accent : colors.border }]}>
                <Text style={[styles.statusText, { color: active ? colors.accent : colors.muted }]}>{tab.label}</Text>
              </Pressable>
            );
          })}
        </ScrollView>

        {filtered.length ? groups.filter(([, list]) => list.length).map(([title, list]) => (
          <Group key={title} title={title}>
            {list.map((task, index) => {
              const state = taskState(task);
              return (
                <Row
                  key={`${task.projectId}:${task.id}`}
                  title={task.title || 'Task'}
                  leading={<Orb state={state.orb} />}
                  side={<AgentMark provider={task.provider} />}
                  last={index === list.length - 1}
                  detail={[!workspaceFilter && (projects?.length || 0) > 1 ? task.workspace : '', state.words, agentName(task.provider)].filter(Boolean).join(' · ')}
                  onPress={() => router.push(canMerge(task) && state.orb !== 'need' ? { pathname: '/workspace/[id]/review', params: { id: task.projectId, task: task.id } } : { pathname: '/workspace/[id]', params: { id: task.projectId, task: task.id } })}
                />
              );
            })}
          </Group>
        )) : data ? (
          <Empty
            icon="square.split.2x1"
            title={workspaceFilter || statusFilter !== 'all' ? 'No matching tasks' : 'No tasks yet'}
            text="Start a parallel task in any workspace — it runs in its own isolated copy beside your main chat.">
            {hasProjects ? <Button title="New task" kind="primary" icon="plus" compact onPress={() => setCreating(true)} /> : null}
          </Empty>
        ) : null}
      </Page>

      <NewTaskSheet
        visible={creating}
        onClose={() => setCreating(false)}
        projects={projects || []}
        initialProjectId={workspaceFilter}
        onCreated={(projectId, taskId) => {
          refresh();
          router.push({ pathname: '/workspace/[id]', params: { id: projectId, task: taskId } });
        }}
      />
    </>
  );
}

const styles = StyleSheet.create({
  addBtn: { paddingHorizontal: 4 },
  wsChips: { paddingHorizontal: 16, gap: 8, marginBottom: 10 },
  statusChips: { paddingHorizontal: 16, gap: 8, marginBottom: 16 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 6, borderRadius: 999, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 13, paddingVertical: 7 },
  chipText: { fontSize: 14, fontWeight: '600', maxWidth: 160 },
  badge: { borderRadius: 999, paddingHorizontal: 6, paddingVertical: 1, minWidth: 20, alignItems: 'center' },
  badgeText: { fontSize: 11, fontWeight: '700' },
  statusChip: { borderRadius: 999, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 12, paddingVertical: 5 },
  statusText: { fontSize: 13, fontWeight: '600' },
});
