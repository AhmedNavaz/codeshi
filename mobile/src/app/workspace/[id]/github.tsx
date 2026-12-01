// GitHub: where the workspace's project stands, read on the computer through your gh login. Open issues and pull
// requests, what was finished lately, and the latest Actions runs. An issue or pull request opens to read in full and
// to hand to the agent. Loaded when the page opens or you pull to refresh, never in the background.
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { ActionSheetIOS, Linking, Platform, Pressable, StyleSheet, Text, View } from 'react-native';

import { Page } from '@/components/screen';
import { Button, Empty, Group, Icon, Orb, Pill, Row, type Tint } from '@/components/ui';
import { api } from '@/relay/connection';
import { useLoad } from '@/state/load';
import { useColors } from '@/theme';
import { newerComputer } from './preview';

type Label = { name: string; color: string | null };
type Checks = { total: number; failed: number; pending: number; passed: number; state: 'none' | 'failing' | 'running' | 'passing' };
type Overview = {
  repo: string; folderId: string; url: string; checkedAt?: string;
  repos: { folderId: string; folder: string; repo: string }[];
  issues: { number: number; title: string; url: string | null; author: string; updatedAt: string | null; comments: number; labels: Label[]; assignees: string[]; milestone: string | null }[];
  pulls: { number: number; title: string; url: string | null; author: string; updatedAt: string | null; draft: boolean; branch: string; review: 'approved' | 'changes' | 'waiting' | null; checks: Checks }[];
  done: { kind: 'issue' | 'pull'; number: number; title: string; url: string | null; at: string | null; reason?: string }[];
  runs: { id: number; title: string; workflow: string; branch: string; event: string; status: string; conclusion: string | null; at: string | null; url: string | null }[];
};
type Tab = 'issues' | 'pulls' | 'done' | 'actions';

export function ago(iso?: string | null) {
  if (!iso) return '';
  const minutes = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return days < 30 ? `${days} d ago` : new Date(iso).toLocaleDateString();
}
const CHECKS: Record<Checks['state'], { text: string; tint: Tint }> = { none: { text: 'No checks', tint: 'muted' }, failing: { text: 'Checks failing', tint: 'danger' }, running: { text: 'Checks running', tint: 'warning' }, passing: { text: 'Checks pass', tint: 'success' } };
const REVIEW: Record<string, string> = { approved: 'Approved', changes: 'Changes requested', waiting: 'Review needed' };

export default function GitHub() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const colors = useColors();
  const [tab, setTab] = useState<Tab>('issues');
  const [folderId, setFolderId] = useState('');
  const [fresh, setFresh] = useState(false);
  const { data, error, loading, refresh } = useLoad<Overview>(
    () => api(`/api/git/github?${new URLSearchParams({ ...(folderId ? { folderId } : {}), ...(fresh ? { fresh: '1' } : {}) })}`, { project: id }).catch(newerComputer),
    `github:${id}:${folderId}`, { live: false });
  const reload = async () => { setFresh(true); await refresh(); setFresh(false); };
  const open = (kind: 'issue' | 'pull', number: number, title: string) => router.push({ pathname: '/workspace/[id]/github-item' as any, params: { id, number: String(number), folderId: data?.folderId || '', kind, title } });
  const chooseRepo = () => {
    const repos = data?.repos || [];
    const pick = (index: number) => { const repo = repos[index]; if (repo) setFolderId(repo.folderId); };
    if (Platform.OS === 'ios') ActionSheetIOS.showActionSheetWithOptions({ title: 'Repository', options: [...repos.map(repo => `${repo.repo}${repo.folder ? ` · ${repo.folder}` : ''}`), 'Cancel'], cancelButtonIndex: repos.length }, pick);
  };
  const counts: Record<Tab, number | null> = { issues: data?.issues.length ?? null, pulls: data?.pulls.length ?? null, done: null, actions: null };
  const failing = data?.runs.filter(run => run.conclusion === 'failure').length || 0;

  return (
    <>
      <Stack.Screen options={{ title: data?.repo?.split('/')[1] || 'GitHub', headerRight: () => data?.url ? (
        <Pressable accessibilityRole="button" accessibilityLabel="Open on GitHub" hitSlop={10} onPress={() => Linking.openURL(data.url)}>
          <Icon name="safari" size={20} color={colors.accent} />
        </Pressable>
      ) : null }} />
      <Page loading={loading && !data} error={!data ? error : ''} refresh={reload}
        footer={data ? <Text style={[styles.footer, { color: colors.muted }]}>Read through your gh login on the computer{data.checkedAt ? ` · ${ago(data.checkedAt)}` : ''}. Pull down to check again.</Text> : null}>
        {data ? (
          <>
            {data.repos.length > 1 ? (
              <Pressable accessibilityRole="button" onPress={chooseRepo} style={[styles.repo, { borderColor: colors.border, backgroundColor: colors.raised }]}>
                <Icon name="shippingbox" size={15} color={colors.muted} />
                <Text style={[styles.repoText, { color: colors.textStrong }]} numberOfLines={1}>{data.repo}</Text>
                <Icon name="chevron.up.chevron.down" size={13} color={colors.muted} />
              </Pressable>
            ) : null}
            <View style={styles.tabs} accessibilityRole="tablist">
              {(['issues', 'pulls', 'done', 'actions'] as Tab[]).map(name => {
                const on = tab === name, label = { issues: 'Issues', pulls: 'Pull requests', done: 'Done', actions: 'Actions' }[name];
                return (
                  <Pressable key={name} accessibilityRole="tab" accessibilityState={{ selected: on }} onPress={() => setTab(name)}
                    accessibilityLabel={name === 'actions' && failing ? `Actions, ${failing} failed` : undefined}
                    style={[styles.tab, { backgroundColor: on ? colors.accent : colors.strong, borderColor: on ? colors.accent : colors.border }]}>
                    <Text style={[styles.tabText, { color: on ? colors.onAccent : colors.text }]} numberOfLines={1}>{label}{counts[name] != null ? ` ${counts[name]}` : ''}</Text>
                    {name === 'actions' && failing ? <View style={[styles.failed, { backgroundColor: on ? colors.onAccent : colors.danger }]} /> : null}
                  </Pressable>
                );
              })}
            </View>

            {tab === 'issues' ? (data.issues.length ? (
              <Group footer="Open an issue to read it and hand it to the agent.">
                {data.issues.map((issue, index) => (
                  <Row key={issue.number} title={`#${issue.number} ${issue.title}`} lines={3} onPress={() => open('issue', issue.number, issue.title)} last={index === data.issues.length - 1}
                    detail={[issue.labels.map(label => label.name).join(', '), issue.milestone ? `Milestone: ${issue.milestone}` : '', issue.assignees.length ? `@${issue.assignees.join(', @')}` : '', issue.comments ? `${issue.comments} comment${issue.comments === 1 ? '' : 's'}` : '', `updated ${ago(issue.updatedAt)}`].filter(Boolean).join(' · ')} />
                ))}
              </Group>
            ) : <Empty icon="checkmark.circle" title="No open issues" text="Nothing is waiting on GitHub for this repository." />) : null}

            {tab === 'pulls' ? (data.pulls.length ? (
              <Group>
                {data.pulls.map((pull, index) => (
                  <Row key={pull.number} title={`#${pull.number} ${pull.title}`} lines={3} onPress={() => open('pull', pull.number, pull.title)} last={index === data.pulls.length - 1}
                    leading={<Orb state={pull.checks.state === 'failing' ? 'stopped' : pull.checks.state === 'running' ? 'working' : pull.checks.state === 'passing' ? 'done' : 'idle'} />}
                    detail={[pull.draft ? 'Draft' : pull.review ? REVIEW[pull.review] : '', CHECKS[pull.checks.state].text + (pull.checks.failed ? ` (${pull.checks.failed})` : ''), pull.branch, `@${pull.author}`, ago(pull.updatedAt)].filter(Boolean).join(' · ')} />
                ))}
              </Group>
            ) : <Empty icon="arrow.triangle.pull" title="No open pull requests" />) : null}

            {tab === 'done' ? (data.done.length ? (
              <Group footer="Issues closed and pull requests merged lately.">
                {data.done.map((item, index) => (
                  <Row key={`${item.kind}${item.number}`} title={`#${item.number} ${item.title}`} icon={item.kind === 'pull' ? 'arrow.triangle.merge' : item.reason === 'not planned' ? 'slash.circle' : 'checkmark.circle.fill'}
                    tint={item.kind === 'pull' ? 'info' : item.reason === 'not planned' ? 'muted' : 'success'} last={index === data.done.length - 1}
                    detail={`${item.kind === 'pull' ? 'Merged' : item.reason === 'not planned' ? 'Closed as not planned' : 'Closed'} ${ago(item.at)}`} onPress={() => open(item.kind, item.number, item.title)} />
                ))}
              </Group>
            ) : <Empty icon="clock" title="Nothing finished lately" />) : null}

            {tab === 'actions' ? (data.runs.length ? (
              <Group footer="Tap a run to open it on GitHub.">
                {data.runs.map((run, index) => {
                  const live = run.status !== 'completed', ok = run.conclusion === 'success';
                  return (
                    <Row key={run.id} title={run.title || run.workflow} lines={2} last={index === data.runs.length - 1}
                      leading={<Orb state={live ? 'working' : ok ? 'done' : run.conclusion === 'failure' ? 'stopped' : 'idle'} />}
                      detail={[run.workflow, run.branch, live ? (run.status === 'queued' ? 'Queued' : 'Running') : ok ? 'Passed' : run.conclusion ? run.conclusion[0].toUpperCase() + run.conclusion.slice(1).replace('_', ' ') : '', ago(run.at)].filter(Boolean).join(' · ')}
                      onPress={run.url ? () => Linking.openURL(run.url!) : undefined} />
                  );
                })}
              </Group>
            ) : <Empty icon="gearshape.2" title="No Actions runs" />) : null}

            {tab === 'pulls' && data.pulls.some(pull => pull.checks.state === 'failing') ? (
              <View style={styles.hint}><Pill text="Open a pull request with failing checks to hand the failure to the agent" tint="danger" icon="exclamationmark.triangle" /></View>
            ) : null}
          </>
        ) : null}
        {!data && error ? <View style={styles.hint}><Button title="Try again" onPress={reload} /></View> : null}
      </Page>
    </>
  );
}

const styles = StyleSheet.create({
  repo: { marginHorizontal: 16, marginBottom: 12, borderRadius: 14, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 12, paddingVertical: 10, flexDirection: 'row', alignItems: 'center', gap: 8 },
  repoText: { flex: 1, fontSize: 15, fontWeight: '600' },
  tabs: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginHorizontal: 16, marginBottom: 16 },
  tab: { flexDirection: 'row', alignItems: 'center', gap: 6, borderRadius: 999, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 13, paddingVertical: 7 },
  failed: { width: 7, height: 7, borderRadius: 4 },
  tabText: { fontSize: 14, fontWeight: '600' },
  hint: { marginHorizontal: 16, marginTop: -10, marginBottom: 20 },
  footer: { fontSize: 13, lineHeight: 18, marginHorizontal: 24, textAlign: 'center' },
});
