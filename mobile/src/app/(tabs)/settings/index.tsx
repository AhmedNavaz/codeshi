// Focused mobile settings: agents & quota status, phone notifications & Live Activity, app appearance, and connection.
// Desktop-only preferences (Dock badges, desktop defaults, experimental flags, context limits) stay on the computer.
import Constants from 'expo-constants';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { Alert, Linking, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';

import { ConnectionBanner, TAB_BAR_CLEARANCE } from '@/components/screen';
import { AgentMark, Group, Icon, Row } from '@/components/ui';
import { relay } from '@/relay/connection';
import { AGENTS, agentName, type Provider } from '@/relay/types';
import { useCodeshi, usedPercent, useRelay } from '@/state/codeshi';
import { type AppearanceChoice, useColors, useTheme } from '@/theme';

const APPEARANCES: [AppearanceChoice, string][] = [
  ['system', 'System'],
  ['light', 'Light'],
  ['dark', 'Dark'],
  ['graphite', 'Graphite'],
];

export default function Settings() {
  const colors = useColors();
  const { choice, choose } = useTheme();
  const {
    projects, providers, accounts, usage, loadAgents,
    notifications, setNotifications,
    liveActivity, liveActivityRemote, setLiveActivity,
    ongoingStatus, setOngoingStatus,
  } = useCodeshi();
  const [pushBusy, setPushBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const state = useRelay();
  const router = useRouter();
  const firstProjectId = projects?.[0]?.id ?? null;
  useFocusEffect(useCallback(() => { loadAgents(firstProjectId); }, [loadAgents, firstProjectId]));
  const agents = AGENTS.filter(provider => providers[provider]?.available || accounts[provider]?.available || accounts[provider]?.installed);

  const onRefresh = async () => {
    setRefreshing(true);
    try { await loadAgents(firstProjectId, true); } finally { setRefreshing(false); }
  };

  const disconnect = () => (state.demo
    ? Alert.alert('Leave the demo?', 'You’ll be back at Connect to Codeshi, and what you did in the demo is forgotten.', [
      { text: 'Cancel', style: 'cancel' }, { text: 'Leave', style: 'destructive', onPress: () => relay.logout() },
    ])
    : Alert.alert('Disconnect this app?', 'It stops receiving updates and can’t act on your computer until you scan a new QR code.', [
      { text: 'Cancel', style: 'cancel' }, { text: 'Disconnect', style: 'destructive', onPress: () => relay.logout() },
    ]));

  const toggleNotifications = async () => {
    if (pushBusy) return;
    if (state.demo) { Alert.alert('Not in the demo', 'Pair with Codeshi on your computer to turn on lock-screen notifications.'); return; }
    if (notifications === 'denied') {
      Alert.alert('Notifications are off in Settings', 'Allow notifications for Codeshi in your phone’s Settings, then try again.', [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Open Settings', onPress: () => Linking.openSettings().catch(() => {}) },
      ]);
      return;
    }
    setPushBusy(true);
    try {
      const next = notifications !== 'on';
      const result = await setNotifications(next);
      if (next && result.status !== 'on' && result.message) {
        Alert.alert('Notifications not turned on', result.message);
      }
    } catch (error: any) {
      Alert.alert('Couldn’t update notifications', error?.message || 'Please try again.');
    } finally {
      setPushBusy(false);
    }
  };

  const notificationSide = pushBusy ? 'Saving…'
    : state.demo ? 'Off'
      : notifications === 'on' ? 'On'
        : notifications === 'denied' ? 'Blocked'
          : notifications === 'unconfigured' ? 'Update desktop'
            : 'Off';

  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      style={{ backgroundColor: colors.bg }}
      contentContainerStyle={{ paddingTop: 8, paddingBottom: TAB_BAR_CLEARANCE }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.muted} />}
    >
      <ConnectionBanner />

      <Group title="Agents & usage" footer="Sign in or add agents in Codeshi on your computer.">
        {agents.length ? agents.map((provider, index) => {
          const account = accounts[provider], used = usedPercent(provider as Provider, accounts, usage);
          const detail = account?.authenticated === false ? 'Signed out'
            : account?.authenticated === true ? (account.billingSource === 'api' ? 'API billing' : 'Signed in')
            : account?.errorCategory ? 'Couldn’t check'
            : account?.authenticated === 'unknown' ? 'Not verified'
            : 'Checking…';
          return <Row key={provider} title={agentName(provider)} detail={detail} side={used === null ? undefined : `${Math.round(used)}% used`} leading={<AgentMark provider={provider} size={10} />} last={index === agents.length - 1} />;
        }) : <Row title="Checking agents…" detail="Claude Code, Codex and Gemini on your computer." last />}
      </Group>

      <Group title="Alerts on this phone" footer="End-to-end encrypted between your computer and this phone. Never approves anything from the lock screen.">
        {(Platform.OS === 'ios' || Platform.OS === 'android') && (
          <Row
            title="Push notifications"
            icon="bell.badge.fill"
            tint={notifications === 'on' ? 'accent' : 'muted'}
            side={notificationSide}
            chevron={false}
            detail="Encrypted alerts when an agent needs approval, finishes, or stops."
            onPress={toggleNotifications}
          />
        )}
        {!state.demo ? (
          <Row
            title="Alert triggers"
            detail="Choose whether Needs you, Finished, or Stopped notify this phone"
            icon="slider.horizontal.3"
            tint="warning"
            onPress={() => router.push({ pathname: '/settings/[page]', params: { page: 'alerts' } })}
          />
        ) : null}
        {Platform.OS === 'ios' && (
          <Row
            title="Live Activity"
            icon="lock.display"
            tint={liveActivity ? 'accent' : 'muted'}
            side={!liveActivity ? 'Off' : liveActivityRemote ? 'On · Live' : 'On'}
            chevron={false}
            detail="Shows active workspaces and pending approvals on your Lock Screen and Dynamic Island."
            onPress={() => setLiveActivity(!liveActivity).catch(() => Alert.alert('Couldn’t save this setting', 'Please try again.'))}
            last
          />
        )}
        {Platform.OS === 'android' && (
          <Row
            title="Ongoing status"
            icon="lock.display"
            tint={ongoingStatus ? 'accent' : 'muted'}
            side={ongoingStatus ? 'On' : 'Off'}
            chevron={false}
            detail="Keeps a quiet status notification showing how many workspaces are active."
            onPress={() => setOngoingStatus(!ongoingStatus).catch((error: any) => Alert.alert('Couldn’t save this setting', error?.message || 'Please try again.'))}
            last
          />
        )}
      </Group>

      <Group title="Appearance" footer="Applies only to this phone.">
        <View style={styles.themeWrap}>
          {APPEARANCES.map(([value, label]) => {
            const active = choice === value;
            return (
              <Pressable
                key={value}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                onPress={() => choose(value)}
                style={[styles.themeChip, { backgroundColor: active ? colors.accent : colors.strong, borderColor: active ? colors.accent : colors.border }]}>
                <Text style={[styles.themeText, { color: active ? colors.onAccent : colors.textStrong }]}>{label}</Text>
              </Pressable>
            );
          })}
        </View>
      </Group>

      <Group title="Connection & app" footer="Prompts, replies and approvals are end-to-end encrypted. Removing this device on your computer also disconnects it.">
        <Row
          title="Connection"
          icon="antenna.radiowaves.left.and.right"
          tint={state.online ? 'success' : 'danger'}
          side={state.demo ? 'Demo' : state.phase === 'active' ? (state.online ? (state.wifiOnly ? 'Same Wi-Fi' : state.direct ? 'Direct Wi-Fi' : 'Relay') : 'Reconnecting') : 'Connecting'}
          detail={state.demo || state.phase !== 'active' ? undefined
            : state.wifiOnly ? (state.online ? 'Encrypted link on this Wi-Fi only · ends when Same Wi-Fi access is turned off on your computer' : 'Rejoin the Wi-Fi your computer is on')
            : !state.online ? undefined : state.direct ? 'Direct encrypted link on your local Wi-Fi' : 'Encrypted via relay · switches to Direct Wi-Fi automatically on your home network'}
        />
        <Row
          title="Face ID"
          icon="faceid"
          tint={state.faceId ? 'accent' : 'muted'}
          side={state.demo ? 'Demo' : state.faceId ? 'On' : 'Off'}
          detail={state.faceId ? 'Confirms merges, commits, pushes and terminal unlocks' : 'Pair again with Face ID enabled to merge or commit from this phone'}
        />
        <Row title="Version" icon="info.circle.fill" tint="muted" side={Constants.expoConfig?.version || ''} />
        <Row title={state.demo ? 'Leave the demo' : 'Disconnect this app'} icon="xmark.circle.fill" tint="danger" destructive onPress={disconnect} chevron={false} last />
      </Group>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  themeWrap: { flexDirection: 'row', gap: 8, padding: 12 },
  themeChip: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: 10, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth },
  themeText: { fontSize: 13, fontWeight: '700' },
});
