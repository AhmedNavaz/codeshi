// Changes: Git for each folder (#18). What's staged and what isn't, each file's diff, staging, committing exactly what's
// shown, opening a pull request, and the latest commits. Committing and pushing ask for Face ID.
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { Alert, Linking, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { Page } from '@/components/screen';
import { Button, Card, Empty, Group, Icon, Label, Row } from '@/components/ui';
import { api } from '@/relay/connection';
import { act, useLoad } from '@/state/load';
import { mono, useColors } from '@/theme';

type Change = { path: string; code: string; staged: boolean; added?: number; removed?: number };
type Repo = {
  folderId: string; name: string; available: boolean; branch?: string; githubURL?: string | null; changes: Change[]; totalChanges: number; changesClipped?: boolean;
  stagedPaths: string[]; commits: { shortHash: string; subject: string; author: string; date: string; url?: string | null }[]; error?: string | null;
};
type Preview = { folderId: string; branch: string; base: string; head: string; onBase: boolean; commits: { shortHash: string; subject: string }[]; existing?: { url: string } | null; upToDate: boolean; blocked: string | null; suggestedBranch: string | null; draft: { title: string; body: string }; unpushed?: number; uncommitted?: number };

const describe = (change: Change) => {
  const code = change.code.trim();
  const word = code.includes('?') ? 'New' : code.includes('A') ? 'Added' : code.includes('D') ? 'Deleted' : code.includes('R') ? 'Renamed' : code.includes('U') ? 'Conflict' : 'Changed';
  return [word, change.added || change.removed ? `+${change.added || 0} −${change.removed || 0}` : ''].filter(Boolean).join(' · ');
};

function Folder({ repo, projectId, refresh }: { repo: Repo; projectId: string; refresh: () => Promise<unknown> }) {
  const router = useRouter();
  const colors = useColors();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState('');
  const [pull, setPull] = useState<(Preview & { title: string; body: string; newBranch: string }) | null>(null);
  const staged = repo.changes.filter(change => change.staged), rest = repo.changes.filter(change => !change.staged);
  const run = async (label: string, work: () => Promise<any>) => { setBusy(label); const value = await act(work, refresh); setBusy(''); return value; };
  const stage = (paths: string[] | null, back = false) => run('stage', () => api(back ? '/api/git/unstage' : '/api/git/stage', { project: projectId, body: { folderId: repo.folderId, ...(paths ? { paths } : { all: true }) } }));
  const diff = (change: Change) => router.push({ pathname: '/workspace/[id]/diff', params: { id: projectId, folderId: repo.folderId, path: change.path } });
  async function commit() {
    const text = message.trim();
    if (!text) { Alert.alert('Write a commit message'); return; }
    let expected = repo.stagedPaths;
    if (!expected.length) {
      // Nothing staged commits everything listed, as on the computer: staged first, then committed as shown.
      const result = await run('stage', () => api('/api/git/stage', { project: projectId, body: { folderId: repo.folderId, all: true } }));
      expected = result?.git?.repositories?.find((item: Repo) => item.folderId === repo.folderId)?.stagedPaths || [];
      if (!expected.length) return;
    }
    const done = await run('commit', () => api('/api/git/commit', { project: projectId, body: { folderId: repo.folderId, message: text, expected }, confirm: `Commit ${expected.length} file${expected.length === 1 ? '' : 's'} in ${repo.name}` }));
    if (done?.commit) { setMessage(''); Alert.alert('Committed', `${done.commit.shortHash || ''} ${text.split('\n')[0]}`.trim()); }
  }
  async function preview() {
    const value: Preview | null = await run('preview', () => api('/api/git/pull-request/preview', { project: projectId, body: { folderId: repo.folderId } }));
    if (!value) return;
    if (value.blocked) { Alert.alert('Nothing to open yet', value.blocked); return; }
    if (value.upToDate && value.existing) { Alert.alert('Already open', 'The pull request already has every commit.', [{ text: 'OK' }, { text: 'Open on GitHub', onPress: () => Linking.openURL(value.existing!.url) }]); return; }
    setPull({ ...value, title: value.draft?.title || '', body: value.draft?.body || '', newBranch: value.suggestedBranch || '' });
  }
  async function open() {
    if (!pull) return;
    const result = await run('pull', () => api('/api/git/pull-request', { project: projectId, body: { folderId: repo.folderId, title: pull.title, body: pull.body, expected: { branch: pull.branch, head: pull.head, base: pull.base }, ...(pull.onBase ? { newBranch: pull.newBranch } : {}) }, confirm: pull.existing ? `Push to ${pull.branch}` : `Push and open a pull request for ${repo.name}` }));
    if (result?.pull?.url) { setPull(null); Alert.alert(result.updated ? 'Pushed' : 'Pull request opened', result.pull.url, [{ text: 'OK' }, { text: 'Open on GitHub', onPress: () => Linking.openURL(result.pull.url) }]); }
  }
  if (!repo.available) return <Group title={repo.name}><Row title={repo.error || 'This folder isn’t a Git repository.'} chevron={false} last /></Group>;
  return (
    <>
      <View style={styles.repoHead}>
        <Text style={[styles.repoName, { color: colors.textStrong }]}>{repo.name}</Text>
        <View style={[styles.branch, { backgroundColor: colors.dark ? colors.strong : colors.border }]}><Icon name="arrow.triangle.branch" size={12} /><Text style={[styles.branchText, { color: colors.text }]}>{repo.branch || 'No branch'}</Text></View>
      </View>
      {repo.changes.length ? (
        <>
          {staged.length ? (
            <Group title={`Staged · ${staged.length}`}>
              {staged.map((change, index) => (
                <Row key={`s:${change.path}`} title={change.path} mono detail={describe(change)} onPress={() => diff(change)} last={index === staged.length - 1}
                  side={<Pressable accessibilityRole="button" accessibilityLabel={`Unstage ${change.path}`} hitSlop={8} onPress={() => stage([change.path], true)}><Icon name="minus.circle" size={20} color={colors.accent} /></Pressable>} chevron={false} />
              ))}
            </Group>
          ) : null}
          {rest.length ? (
            <Group title={`Changes · ${rest.length}`}>
              {rest.map((change, index) => (
                <Row key={`u:${change.path}`} title={change.path} mono detail={describe(change)} onPress={() => diff(change)} last={index === rest.length - 1}
                  side={<Pressable accessibilityRole="button" accessibilityLabel={`Stage ${change.path}`} hitSlop={8} onPress={() => stage([change.path])}><Icon name="plus.circle" size={20} color={colors.accent} /></Pressable>} chevron={false} />
              ))}
            </Group>
          ) : null}
          <View style={styles.buttons}>
            {rest.length ? <Button title="Stage all" compact busy={busy === 'stage'} onPress={() => stage(null)} /> : null}
            {staged.length ? <Button title="Unstage all" compact busy={busy === 'stage'} onPress={() => stage(null, true)} /> : null}
          </View>
          <Card style={styles.commit}>
            <TextInput value={message} onChangeText={setMessage} placeholder="Commit message" placeholderTextColor={colors.muted} multiline maxLength={10000}
              style={[styles.message, { color: colors.textStrong, borderColor: colors.border, backgroundColor: colors.input }]} accessibilityLabel="Commit message" />
            <Button title={staged.length ? `Commit ${staged.length} file${staged.length === 1 ? '' : 's'}` : 'Commit all'} kind="primary" icon="faceid" busy={busy === 'commit'} disabled={!message.trim() || Boolean(busy)} onPress={commit} />
          </Card>
        </>
      ) : <Text style={[styles.clean, { color: colors.muted }]}>No changes. Everything is committed.</Text>}
      {pull ? (
        <Card style={styles.commit}>
          <Label>{pull.existing ? 'Push to the open pull request' : `Pull request into ${pull.base}`}</Label>
          {!pull.existing ? <TextInput value={pull.title} onChangeText={title => setPull({ ...pull, title })} placeholder="Title" placeholderTextColor={colors.muted} style={[styles.message, styles.single, { color: colors.textStrong, borderColor: colors.border, backgroundColor: colors.input }]} /> : null}
          {!pull.existing ? <TextInput value={pull.body} onChangeText={body => setPull({ ...pull, body })} placeholder="Description" placeholderTextColor={colors.muted} multiline style={[styles.message, { color: colors.textStrong, borderColor: colors.border, backgroundColor: colors.input }]} /> : null}
          {pull.onBase ? <TextInput value={pull.newBranch} onChangeText={newBranch => setPull({ ...pull, newBranch })} placeholder="New branch name" autoCapitalize="none" autoCorrect={false} placeholderTextColor={colors.muted} style={[styles.message, styles.single, { color: colors.textStrong, borderColor: colors.border, backgroundColor: colors.input, fontFamily: mono }]} /> : null}
          <Text style={[styles.small, { color: colors.muted }]}>{pull.commits.length} commit{pull.commits.length === 1 ? '' : 's'}: {pull.commits.slice(0, 3).map(item => item.subject).join(' · ')}{pull.uncommitted ? ` · ${pull.uncommitted} uncommitted change${pull.uncommitted === 1 ? ' stays' : 's stay'} here` : ''}</Text>
          <View style={styles.buttons}>
            <Button title="Cancel" compact onPress={() => setPull(null)} />
            <Button title={pull.existing ? 'Push' : 'Push and open'} kind="primary" compact icon="faceid" busy={busy === 'pull'} onPress={open} />
          </View>
        </Card>
      ) : repo.githubURL ? <View style={styles.buttons}><Button title="Open pull request" compact icon="arrow.triangle.pull" busy={busy === 'preview'} onPress={preview} /></View> : null}
      {repo.commits.length ? (
        <Group title="Latest commits">
          {repo.commits.slice(0, 15).map((item, index) => (
            <Row key={item.shortHash} title={item.subject} detail={`${item.shortHash} · ${item.author} · ${new Date(item.date).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`}
              onPress={item.url ? () => Linking.openURL(item.url!) : undefined} chevron={Boolean(item.url)} last={index === Math.min(repo.commits.length, 15) - 1} />
          ))}
        </Group>
      ) : null}
    </>
  );
}

export default function Changes() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { data, error, loading, refresh } = useLoad(() => api('/api/git', { project: id }), `git:${id}`);
  const repos: Repo[] = data?.repositories || [];
  return (
    <Page loading={loading && !data} error={!data ? error : ''} refresh={refresh}>
      {repos.length ? repos.map(repo => <Folder key={repo.folderId} repo={repo} projectId={id} refresh={refresh} />)
        : data ? <Empty icon="arrow.triangle.branch" title="No Git here" text="None of this workspace’s folders is a Git repository." /> : null}
    </Page>
  );
}

const styles = StyleSheet.create({
  repoHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginHorizontal: 32, marginBottom: 12 },
  repoName: { fontSize: 20, fontWeight: '700' },
  branch: { flexDirection: 'row', alignItems: 'center', gap: 5, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 4 },
  branchText: { fontSize: 13, fontFamily: mono },
  buttons: { flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginHorizontal: 16, marginTop: -14, marginBottom: 18 },
  commit: { marginHorizontal: 16, marginBottom: 26 },
  message: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 10, paddingHorizontal: 12, paddingTop: 10, paddingBottom: 10, fontSize: 15, minHeight: 70, textAlignVertical: 'top' },
  single: { minHeight: 0 },
  small: { fontSize: 13, lineHeight: 18 },
  clean: { fontSize: 15, marginHorizontal: 32, marginBottom: 24 },
});
