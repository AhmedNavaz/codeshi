// A workspace's settings as the phone sees them: its folders, and the rules saved by Always allow, which can be revoked here.
// Adding, renaming and removing folders stays on the computer.
import { useLocalSearchParams } from 'expo-router';
import { Alert } from 'react-native';

import { Page } from '@/components/screen';
import { Button, Group, Icon, Row } from '@/components/ui';
import { api } from '@/relay/connection';
import { useCodeshi } from '@/state/codeshi';
import { act, useLoad } from '@/state/load';
import { useColors } from '@/theme';

type Rule = { id: string; label?: string; scope?: string; kind?: string; provider?: string; text?: string; command?: string };

export default function WorkspaceSettings() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const colors = useColors();
  const { projects } = useCodeshi();
  const project = projects?.find(item => item.id === id);
  const { data, error, loading, refresh } = useLoad(() => api('/api/permissions', { project: id }), `permissions:${id}`);
  const rules: Rule[] = data?.rules || [];
  const revoke = (rule: Rule) => act(() => api('/api/permissions', { project: id, body: { revoke: rule.id } }), refresh);
  const resetAll = () => Alert.alert('Revoke every rule?', 'Agents ask again before each of these.', [
    { text: 'Cancel', style: 'cancel' }, { text: 'Revoke all', style: 'destructive', onPress: () => act(() => api('/api/permissions', { project: id, body: { reset: true } }), refresh) },
  ]);
  return (
    <Page loading={loading && !data} error={!data ? error : ''} refresh={refresh}>
      <Group title="Folders" footer="Add, rename or remove folders in Workspace settings on the computer.">
        {(project?.folders || []).map((folder, index, all) => (
          <Row key={folder.id} title={folder.name || folder.path.split('/').pop() || 'Folder'} detail={folder.path.replace(/^\/Users\/[^/]+/, '~')}
            leading={<Icon name={folder.available === false ? 'exclamationmark.triangle' : 'folder.fill'} size={15} color={folder.available === false ? colors.warning : colors.accent} />} chevron={false} last={index === all.length - 1} />
        ))}
      </Group>
      <Group title="Always allowed" footer="Saved with “Always allow in this workspace”. Revoking one means agents ask again.">
        {rules.length ? rules.map((rule, index) => (
          <Row key={rule.id} title={rule.label || rule.command || rule.text || rule.kind || 'Rule'} detail={[rule.scope, rule.provider].filter(Boolean).join(' · ') || null} chevron={false} last={index === rules.length - 1}
            side={<Button title="Revoke" compact kind="plain" onPress={() => revoke(rule)} />} />
        )) : <Row title="Nothing is always allowed" chevron={false} last />}
      </Group>
      {rules.length > 1 ? <Button title="Revoke all" kind="danger" style={{ marginHorizontal: 16 }} onPress={resetAll} /> : null}
    </Page>
  );
}
