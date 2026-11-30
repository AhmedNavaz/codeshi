// Run: the workspace's own commands (its dev server, tests, build), started, stopped and restarted from here, each with
// its output. Commands are added and changed on the computer; typing in a terminal stays there too.
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable } from 'react-native';

import { Page } from '@/components/screen';
import { Empty, Group, Icon, Orb, Row } from '@/components/ui';
import { api } from '@/relay/connection';
import { act, useLoad } from '@/state/load';
import { useColors } from '@/theme';

type Command = { id: string; name: string; command: string; folderId?: string; directory?: string; test?: boolean };
type Session = { status: string; exitCode?: number | null; startedAt?: string; endedAt?: string | null; error?: string | null };
const live = (session?: Session) => session && ['starting', 'running'].includes(session.status);

export default function Run() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const colors = useColors();
  const [busy, setBusy] = useState('');
  // The list without each command's output, which its own screen loads.
  const { data, error, loading, refresh } = useLoad(() => api('/api/commands?output=none', { project: id }), `commands:${id}`);
  const commands: Command[] = data?.commands || [];
  const sessions: Record<string, Session> = data?.sessions || {};
  const toggle = async (command: Command) => {
    setBusy(command.id);
    await act(() => api(`/api/commands/${live(sessions[command.id]) ? 'stop' : 'start'}`, { project: id, body: { id: command.id } }), refresh);
    setBusy('');
  };
  return (
    <Page loading={loading && !data} error={!data ? error : ''} refresh={refresh}>
      {commands.length ? (
        <Group title="Commands" footer="Add or change commands in the Run panel on the computer.">
          {commands.map((command, index) => {
            const session = sessions[command.id], running = live(session);
            const state = running ? 'Running' : !session ? 'Not run yet' : session.status === 'exited' && session.exitCode === 0 ? 'Finished' : session.error || (session.exitCode != null ? `Stopped · exit ${session.exitCode}` : 'Stopped');
            return (
              <Row key={command.id} title={command.name} detail={`${state}${command.test ? ' · Test command' : ''}\n${command.command}`} lines={3}
                leading={<Orb state={running ? 'working' : session && session.exitCode && session.exitCode !== 0 ? 'stopped' : 'idle'} />}
                side={(
                  <Pressable accessibilityRole="button" accessibilityLabel={`${running ? 'Stop' : 'Start'} ${command.name}`} hitSlop={8} disabled={busy === command.id} onPress={() => toggle(command)}>
                    <Icon name={running ? 'stop.circle.fill' : 'play.circle.fill'} size={26} color={running ? colors.danger : colors.accent} />
                  </Pressable>
                )}
                onPress={() => router.push({ pathname: '/workspace/[id]/output', params: { id, command: command.id, name: command.name } })} last={index === commands.length - 1} />
            );
          })}
        </Group>
      ) : data ? <Empty icon="play.rectangle" title="No commands yet" text="Add your dev server, tests or build in the Run panel on the computer, and start them from here." /> : null}
    </Page>
  );
}
