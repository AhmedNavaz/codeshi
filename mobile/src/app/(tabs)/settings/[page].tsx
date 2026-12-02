// Alert triggers on this phone: which moments on your computer should send a notification here.
// Changes apply to the computer's notification settings with one Face ID check, leaving desktop-only
// alerts (banners, sound, Dock) untouched.
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Alert, StyleSheet, Switch, Text } from 'react-native';

import { Page } from '@/components/screen';
import { Button, Group, Row } from '@/components/ui';
import { api } from '@/relay/connection';
import { useRelay } from '@/state/codeshi';
import { useLoad } from '@/state/load';
import { useColors } from '@/theme';

const MOMENTS: [string, string, string][] = [
  ['attention', 'Needs you', 'Approvals, questions, and tasks waiting for your input.'],
  ['finished', 'Finished', 'When an agent finishes a run or task.'],
  ['stopped', 'Stopped', 'When a run stops early or hits an error.'],
];

export default function SettingsPage() {
  const { page } = useLocalSearchParams<{ page: string }>();
  const router = useRouter();
  const colors = useColors();
  const relay = useRelay();
  const isAlerts = page === 'alerts';
  const { data, error, loading, refresh } = useLoad<Record<string, any> | null>(
    () => (isAlerts ? api('/api/notifications') : Promise.resolve(null)),
    `settings:${page || 'unknown'}`,
    { live: false },
  );
  const [edit, setEdit] = useState<Record<string, any> | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (data && !edit) setEdit(structuredClone(data));
  }, [data, edit]);

  const phone = edit?.phone || { on: true, attention: true, finished: true, stopped: true };
  const changed = Boolean(data && edit && JSON.stringify(edit.phone) !== JSON.stringify(data.phone));

  async function save() {
    if (!edit) return;
    setSaving(true);
    try {
      await api('/api/notifications', {
        body: edit,
        confirm: 'Change phone alert triggers on your computer',
      });
      setEdit(null);
      await refresh();
    } catch (failure: any) {
      Alert.alert('Not saved', failure?.message || 'Try again.');
    } finally {
      setSaving(false);
    }
  }

  const toggle = (value: boolean, change: (next: boolean) => void) => (
    <Switch value={value} onValueChange={change} trackColor={{ true: colors.accent }} />
  );

  const patchPhone = (patch: Record<string, boolean>) => {
    if (!edit) return;
    setEdit({ ...edit, phone: { ...phone, ...patch } });
  };

  return (
    <>
      <Stack.Screen
        options={{
          title: isAlerts ? 'Alert triggers' : 'Settings',
          headerRight: () => (changed ? <Button title="Save" kind="plain" compact icon="faceid" busy={saving} onPress={save} /> : undefined),
        }}
      />
      <Page tab loading={isAlerts && loading && !data} error={isAlerts && !data ? error : ''} refresh={async () => { setEdit(null); await refresh(); }}>
        {isAlerts && edit ? (
          <>
            {!relay.faceId ? (
              <Text style={[styles.note, { color: colors.warning }]}>
                Codeshi on your computer has no Face ID key for this app, so it can only show these. Change them on the computer, or disconnect and pair again.
              </Text>
            ) : null}
            <Group
              title="Phone notifications"
              footer="Choose which events on your computer send a notification to this phone. Desktop banners, sound, and Dock alerts are managed on your computer."
            >
              <Row
                title="Send phone alerts"
                detail="Master switch for notifications sent to your paired phone."
                side={toggle(phone.on !== false, on => patchPhone({ on }))}
                chevron={false}
              />
              {MOMENTS.map(([moment, words, detail], index) => (
                <Row
                  key={moment}
                  title={words}
                  detail={detail}
                  side={toggle(phone[moment] !== false && phone.on !== false, value => patchPhone({ [moment]: value, ...(value ? { on: true } : {}) }))}
                  chevron={false}
                  last={index === MOMENTS.length - 1}
                />
              ))}
            </Group>
            {changed ? <Button title="Save with Face ID" kind="primary" icon="faceid" busy={saving} style={styles.save} onPress={save} /> : null}
            {changed ? <Button title="Discard changes" kind="plain" style={styles.discard} onPress={() => setEdit(null)} /> : null}
          </>
        ) : !isAlerts ? (
          <Group footer="Desktop-only settings are configured in Codeshi on your computer.">
            <Row title="Back to Settings" icon="chevron.left" tint="muted" onPress={() => router.back()} last />
          </Group>
        ) : null}
      </Page>
    </>
  );
}

const styles = StyleSheet.create({
  note: { fontSize: 14, lineHeight: 19, marginHorizontal: 24, marginBottom: 16 },
  save: { marginHorizontal: 16 },
  discard: { marginHorizontal: 16, marginTop: 6 },
});
