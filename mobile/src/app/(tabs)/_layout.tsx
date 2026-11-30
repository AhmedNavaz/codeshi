import { NativeTabs } from 'expo-router/native-tabs';

import { useCodeshi } from '@/state/codeshi';
import { useColors } from '@/theme';

// What can't wait: approvals, questions, handoffs, retries and plans to approve.
const URGENT = new Set(['approval', 'question', 'handoff', 'retry', 'plan']);

export default function TabLayout() {
  const colors = useColors();
  const { needs, projects } = useCodeshi();
  const urgent = needs ? needs.filter(item => URGENT.has(item.kind)).length : (projects || []).reduce((sum, item) => sum + (item.pendingApprovals || 0), 0);
  return (
    <NativeTabs tintColor={colors.accent} minimizeBehavior="onScrollDown">
      <NativeTabs.Trigger name="(home)">
        <NativeTabs.Trigger.Label>Home</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf={{ default: 'house', selected: 'house.fill' }} md="home" />
        {urgent ? <NativeTabs.Trigger.Badge>{urgent > 9 ? '9+' : String(urgent)}</NativeTabs.Trigger.Badge> : null}
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="workspaces">
        <NativeTabs.Trigger.Label>Workspaces</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf={{ default: 'folder', selected: 'folder.fill' }} md="folder" />
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="tasks">
        <NativeTabs.Trigger.Label>Tasks</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf={{ default: 'square.stack', selected: 'square.stack.fill' }} md="view_agenda" />
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="activity">
        <NativeTabs.Trigger.Label>Activity</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf={{ default: 'chart.bar', selected: 'chart.bar.fill' }} md="bar_chart" />
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="settings">
        <NativeTabs.Trigger.Label>Settings</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf={{ default: 'gearshape', selected: 'gearshape.fill' }} md="settings" />
      </NativeTabs.Trigger>
    </NativeTabs>
  );
}
