// Every workspace on the computer, with its state, searchable from the header.
import { Stack, useRouter } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, RefreshControl, ScrollView, View } from 'react-native';

import { ConnectionBanner, TAB_BAR_CLEARANCE } from '@/components/screen';
import { Empty, Group, Pill, Row } from '@/components/ui';
import { useCodeshi } from '@/state/codeshi';
import { useColors } from '@/theme';

export default function Workspaces() {
  const router = useRouter();
  const colors = useColors();
  const { projects, refreshProjects } = useCodeshi();
  const [query, setQuery] = useState('');
  const [pulling, setPulling] = useState(false);
  const shown = (projects || []).filter(item => !query.trim() || `${item.name} ${item.folders.map(folder => folder.name || folder.path).join(' ')}`.toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <>
      <Stack.Screen options={{ headerSearchBarOptions: { placeholder: 'Search workspaces', onChangeText: event => setQuery(event.nativeEvent.text), hideWhenScrolling: true } }} />
      <ScrollView contentInsetAdjustmentBehavior="automatic" style={{ backgroundColor: colors.bg }} contentContainerStyle={{ paddingTop: 8, paddingBottom: TAB_BAR_CLEARANCE }}
        refreshControl={<RefreshControl refreshing={pulling} onRefresh={async () => { setPulling(true); await refreshProjects(); setPulling(false); }} tintColor={colors.muted} />}>
        <ConnectionBanner />
        {projects === null ? <View style={{ paddingVertical: 60 }}><ActivityIndicator color={colors.muted} /></View>
          : !projects.length ? <Empty icon="folder.badge.plus" title="No workspaces yet" text="Add a workspace in Codeshi on your computer, and it shows here." />
          : !shown.length ? <Empty icon="magnifyingglass" title="No matches" text={`Nothing called “${query.trim()}”.`} />
          : (
            <Group>
              {shown.map((item, index) => (
                <Row key={item.id} title={item.name}
                  detail={item.folders.length > 1 ? item.folders.map(folder => folder.name || folder.path.split('/').pop()).join(', ') : item.folders[0]?.path?.replace(/^\/Users\/[^/]+/, '~') || null}
                  side={item.pendingApprovals ? <Pill text="Needs you" tint="warning" /> : item.runningConversationId ? <Pill text="Working" tint="accent" /> : undefined}
                  icon={item.folders.length > 1 ? 'square.stack.3d.up.fill' : 'folder.fill'} tint={item.pendingApprovals ? 'warning' : item.runningConversationId ? 'accent' : 'muted'}
                  last={index === shown.length - 1} onPress={() => router.push({ pathname: '/workspace/[id]', params: { id: item.id } })} />
              ))}
            </Group>
          )}
      </ScrollView>
    </>
  );
}
