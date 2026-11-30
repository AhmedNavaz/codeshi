// The computer's own settings, a page per subject as on the computer: General, Routing & handoffs, Testing, Alerts and
// Experimental. Edits wait on this page and are saved together with one Face ID, since they change the computer.
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Alert, StyleSheet, Switch, Text } from 'react-native';

import { Page } from '@/components/screen';
import { AgentMark, Button, Group, Icon, Row } from '@/components/ui';
import { api } from '@/relay/connection';
import { AGENTS, agentName } from '@/relay/types';
import { useRelay } from '@/state/codeshi';
import { useLoad } from '@/state/load';
import { useColors } from '@/theme';

const PAGES: Record<string, string> = { general: 'General', routing: 'Routing & handoffs', testing: 'Testing', alerts: 'Alerts', experimental: 'Experimental' };
const ALERT_ROWS: [string, string][] = [['phone', 'Phone notification'], ['banner', 'Banner on the computer'], ['sound', 'Sound'], ['badge', 'Dock badge'], ['bounce', 'Bounce the Dock icon']];
const MOMENTS: [string, string][] = [['attention', 'Needs you'], ['finished', 'Finished'], ['stopped', 'Stopped']];
const EXPERIMENTS: [string, string, string][] = [['tasks', 'Tasks side by side', 'Tasks beside the Workspace chat, each in its own copy.'], ['plan', 'Plan', 'Cards, columns and schedules.'], ['review', 'Cross-agent review', 'One agent reviews another’s changes.'], ['smartResults', 'Smart results', 'Which agents and models pass your tests most.']];
const THRESHOLDS: [number, string][] = [[0, 'Never offer'], [80, 'At 80%'], [90, 'At 90%'], [95, 'At 95%']];

export default function SettingsPage() {
  const { page } = useLocalSearchParams<{ page: string }>();
  const router = useRouter();
  const colors = useColors();
  const relay = useRelay();
  const source = page === 'alerts' ? '/api/notifications' : page === 'routing' ? '/api/handoff-preferences' : '/api/preferences';
  const { data, error, loading, refresh } = useLoad(async () => ({ value: await api(source), ...(page === 'routing' ? { preferences: await api('/api/preferences') } : {}) }), `settings:${page}`, { live: false });
  const [edit, setEdit] = useState<any>(null);
  const [extra, setExtra] = useState<any>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => { if (data && !edit) { setEdit(structuredClone(data.value)); if (data.preferences) setExtra({ contextLimit: data.preferences.contextLimit }); } }, [data, edit]);
  const changed = Boolean(data && edit && (JSON.stringify(edit) !== JSON.stringify(data.value) || (extra && data.preferences && extra.contextLimit !== data.preferences.contextLimit)));
  async function save() {
    setSaving(true);
    try {
      const confirm = `Change ${PAGES[page] || 'settings'} on your computer`;
      if (page === 'alerts') await api('/api/notifications', { body: edit, confirm });
      else if (page === 'routing') {
        await api('/api/handoff-preferences', { body: { threshold: edit.threshold, automatic: edit.automatic }, confirm });
        if (extra.contextLimit !== data!.preferences.contextLimit) await api('/api/preferences', { body: { contextLimit: extra.contextLimit }, confirm });
      } else if (page === 'testing') await api('/api/preferences', { body: { verificationCadence: edit.verificationCadence, suggestions: edit.suggestions }, confirm });
      else if (page === 'general') await api('/api/preferences', { body: { defaults: { provider: edit.defaults.provider, mode: edit.defaults.mode, view: edit.defaults.view } }, confirm });
      else if (page === 'experimental') { const { remote, ...rest } = edit.experimental; await api('/api/preferences', { body: { experimental: rest }, confirm }); }
      setEdit(null); await refresh();
    } catch (failure: any) { Alert.alert('Not saved', failure?.message || 'Try again.'); }
    finally { setSaving(false); }
  }
  const check = (on: boolean) => (on ? <Icon name="checkmark" size={16} color={colors.accent} weight="semibold" /> : undefined);
  const toggle = (value: boolean, change: (next: boolean) => void) => <Switch value={value} onValueChange={change} trackColor={{ true: colors.accent }} />;
  return (
    <>
      <Stack.Screen options={{
        title: PAGES[page] || 'Settings',
        headerRight: () => (changed ? <Button title="Save" kind="plain" compact icon="faceid" busy={saving} onPress={save} /> : undefined),
      }} />
      <Page loading={loading && !data} error={!data ? error : ''} refresh={async () => { setEdit(null); await refresh(); }}>
        {edit ? (
          <>
            {!relay.faceId ? <Text style={[styles.note, { color: colors.warning }]}>This app paired without Face ID, so it can only show these. Change them on the computer, or pair again with Face ID on.</Text> : null}
            {page === 'general' ? (
              <>
                <Group title="New workspaces start with" footer="The agent and access a new workspace’s chat starts with.">
                  {AGENTS.map((provider, index) => <Row key={provider} title={agentName(provider)} leading={<AgentMark provider={provider} size={10} />} side={check(edit.defaults.provider === provider)} chevron={false} last={index === AGENTS.length - 1} onPress={() => setEdit({ ...edit, defaults: { ...edit.defaults, provider } })} />)}
                </Group>
                <Group title="Access">
                  <Row title="Can edit files" side={check(edit.defaults.mode === 'edit')} chevron={false} onPress={() => setEdit({ ...edit, defaults: { ...edit.defaults, mode: 'edit' } })} />
                  <Row title="Read only" side={check(edit.defaults.mode === 'read')} chevron={false} last onPress={() => setEdit({ ...edit, defaults: { ...edit.defaults, mode: 'read' } })} />
                </Group>
                <Group title="Work in" footer="Normal shows every panel and your own choices. Flow keeps the chat and routes each message.">
                  <Row title="Normal" side={check(edit.defaults.view === 'normal')} chevron={false} onPress={() => setEdit({ ...edit, defaults: { ...edit.defaults, view: 'normal' } })} />
                  <Row title="Flow" side={check(edit.defaults.view === 'flow')} chevron={false} last onPress={() => setEdit({ ...edit, defaults: { ...edit.defaults, view: 'flow' } })} />
                </Group>
              </>
            ) : null}
            {page === 'routing' ? (
              <>
                <Group title="Offer a handoff" footer="When an agent nears its usage limit, Codeshi offers to move the work to one with room.">
                  {THRESHOLDS.map(([value, label], index) => <Row key={value} title={label} side={check(edit.threshold === value)} chevron={false} last={index === THRESHOLDS.length - 1} onPress={() => setEdit({ ...edit, threshold: value })} />)}
                </Group>
                <Group>
                  <Row title="Hand off without asking" detail="Moves the work by itself at that point." side={toggle(edit.automatic === true, automatic => setEdit({ ...edit, automatic }))} chevron={false} last />
                </Group>
                {extra ? (
                  <Group title="Context limit" footer="When a conversation reaches this size, Codeshi carries it on in a fresh session with a summary. Automatic follows each model’s own size.">
                    {(['auto', 100000, 200000, 500000, 'off'] as const).map((value, index) => <Row key={String(value)} title={value === 'auto' ? 'Automatic' : value === 'off' ? 'Off' : `${value.toLocaleString()} tokens`} side={check(extra.contextLimit === value)} chevron={false} last={index === 4} onPress={() => setExtra({ contextLimit: value })} />)}
                  </Group>
                ) : null}
              </>
            ) : null}
            {page === 'testing' ? (
              <>
                <Group title="Testing cadence" footer="How often agents run broad tests while you review.">
                  <Row title="As needed" detail="Agents test when it helps." side={check(edit.verificationCadence === 'as-needed')} chevron={false} onPress={() => setEdit({ ...edit, verificationCadence: 'as-needed' })} />
                  <Row title="Review first" detail="Focused checks while you review; full tests when you ask to finish." side={check(edit.verificationCadence === 'review-first')} chevron={false} last onPress={() => setEdit({ ...edit, verificationCadence: 'review-first' })} />
                </Group>
                <Group>
                  <Row title="Suggestions after a run" side={toggle(edit.suggestions !== false, suggestions => setEdit({ ...edit, suggestions }))} chevron={false} last />
                </Group>
              </>
            ) : null}
            {page === 'alerts' ? ALERT_ROWS.filter(([key]) => edit[key]).map(([key, label]) => (
              <Group key={key} title={label}>
                <Row title="On" side={toggle(edit[key].on !== false, on => setEdit({ ...edit, [key]: { ...edit[key], on } }))} chevron={false} />
                {MOMENTS.map(([moment, words], index) => (
                  <Row key={moment} title={words} side={toggle(edit[key][moment] !== false && edit[key].on !== false, value => setEdit({ ...edit, [key]: { ...edit[key], [moment]: value } }))} chevron={false} last={index === MOMENTS.length - 1} />
                ))}
              </Group>
            )) : null}
            {page === 'experimental' ? (
              <Group footer="Remote access, which this app uses, is turned on or off on the computer.">
                {EXPERIMENTS.map(([key, title, detail], index) => (
                  <Row key={key} title={title} detail={detail} side={toggle(edit.experimental?.[key] === true, on => setEdit({ ...edit, experimental: { ...edit.experimental, [key]: on } }))} chevron={false} last={index === EXPERIMENTS.length - 1} />
                ))}
              </Group>
            ) : null}
            {changed ? <Button title="Save with Face ID" kind="primary" icon="faceid" busy={saving} style={styles.save} onPress={save} /> : null}
            {changed ? <Button title="Discard changes" kind="plain" style={styles.discard} onPress={() => setEdit(null)} /> : null}
          </>
        ) : null}
        {!PAGES[page] ? <Button title="Back" onPress={() => router.back()} /> : null}
      </Page>
    </>
  );
}

const styles = StyleSheet.create({
  note: { fontSize: 14, lineHeight: 19, marginHorizontal: 32, marginBottom: 16 },
  save: { marginHorizontal: 16 },
  discard: { marginHorizontal: 16, marginTop: 6 },
});
