// A workspace's folders and files, as the computer's file view lists them. Read only: files are edited on the computer.
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';

import { Page } from '@/components/screen';
import { Empty, Group, Icon, Row } from '@/components/ui';
import { api } from '@/relay/connection';
import { useCodeshi } from '@/state/codeshi';
import { useLoad } from '@/state/load';
import { useColors } from '@/theme';

type Entry = { name: string; path: string; kind: 'directory' | 'file' | string };
const icon = (entry: Entry) => entry.kind === 'directory' ? 'folder.fill'
  : /\.(png|jpe?g|gif|webp|svg|ico|avif|bmp)$/i.test(entry.name) ? 'photo' : /\.(md|txt)$/i.test(entry.name) ? 'doc.text' : 'doc';

export default function Files() {
  const { id, folderId, path = '' } = useLocalSearchParams<{ id: string; folderId?: string; path?: string }>();
  const router = useRouter();
  const colors = useColors();
  const { projects } = useCodeshi();
  const folders = projects?.find(item => item.id === id)?.folders || [];
  const folder = folderId || (folders.length === 1 ? folders[0].id : '');
  const { data, error, loading, refresh } = useLoad(
    () => (folder ? api(`/api/files?${new URLSearchParams({ folderId: folder, path })}`, { project: id }) : Promise.resolve(null)),
    `files:${id}:${folder}:${path}`, { live: false });
  const entries: Entry[] = data?.entries || [];
  const title = path ? path.split('/').pop() : folders.find(item => item.id === folder)?.name || 'Files';
  // A workspace with several folders starts by choosing one.
  if (!folder) return (
    <Page>
      <Group title="Folders">
        {folders.map((item, index) => (
          <Row key={item.id} title={item.name || item.path.split('/').pop() || 'Folder'} detail={item.path.replace(/^\/Users\/[^/]+/, '~')} leading={<Icon name="folder.fill" size={16} color={colors.accent} />}
            last={index === folders.length - 1} onPress={() => router.push({ pathname: '/workspace/[id]/files', params: { id, folderId: item.id } })} />
        ))}
      </Group>
    </Page>
  );
  return (
    <>
      <Stack.Screen options={{ title }} />
      <Page loading={loading && !data} error={!data ? error : ''} refresh={refresh}>
        {entries.length ? (
          <Group>
            {entries.map((entry, index) => (
              <Row key={entry.path} title={entry.name} leading={<Icon name={icon(entry) as any} size={16} color={entry.kind === 'directory' ? colors.accent : colors.muted} />} last={index === entries.length - 1}
                onPress={() => router.push({ pathname: entry.kind === 'directory' ? '/workspace/[id]/files' : '/workspace/[id]/file', params: { id, folderId: folder, path: entry.path } })} />
            ))}
          </Group>
        ) : data ? <Empty icon="folder" title="Empty folder" /> : null}
      </Page>
    </>
  );
}
