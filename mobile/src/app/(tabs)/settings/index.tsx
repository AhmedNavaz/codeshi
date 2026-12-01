// The app's own settings, and what the computer reports about its agents. Signing in to an agent and pairing other
// devices stay on the computer.
import Constants from 'expo-constants';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { Alert, Linking, Platform, ScrollView } from 'react-native';

import { ConnectionBanner } from '@/components/screen';
import { AgentMark, Group, Icon, Row } from '@/components/ui';
import { relay } from '@/relay/connection';
import { AGENTS, agentName, type Provider } from '@/relay/types';
import { useCodeshi, usedPercent, useRelay } from '@/state/codeshi';
import { type AppearanceChoice, useColors, useTheme } from '@/theme';

const APPEARANCES: [AppearanceChoice, string, string][] = [
  ['system', 'System', 'Follows your phone’s light or dark setting'],
  ['light', 'Light', 'Cream paper with dark ink'],
  ['dark', 'Dark', 'Near-black, for low light and OLED screens'],
  ['graphite', 'Graphite', 'Warm black'],
];

export default function Settings() {
  const colors = useColors();
  const { choice, choose } = useTheme();
  const {
    providers, accounts, usage, loadAgents,
    notifications, setNotifications,
    liveActivity, liveActivityRemote, setLiveActivity,
    ongoingStatus, setOngoingStatus,
  } = useCodeshi();
  const [pushBusy, setPushBusy] = useState(false);
  const state = useRelay();
  const router = useRouter();
  const page = (name: string) => () => router.push({ pathname: '/settings/[page]', params: { page: name } });
  useFocusEffect(useCallback(() => { loadAgents(null); }, [loadAgents]));
  const agents = AGENTS.filter(provider => providers[provider]?.available);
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
          : notifications === 'unconfigured' ? 'Not set up'
            : 'Off';

  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" style={{ backgroundColor: colors.bg }} contentContainerStyle={{ paddingTop: 8, paddingBottom: 32 }}>
      <ConnectionBanner />
      <Group title="Agents on your computer" footer="Sign in to an agent, or add one, in Codeshi on your computer.">
        {agents.length ? agents.map((provider, index) => {
          const account = accounts[provider], used = usedPercent(provider as Provider, accounts, usage);
          const detail = account?.authenticated === false ? 'Signed out' : account?.billingSource === 'api' ? 'Bills your API account' : account?.authenticated ? 'Signed in' : 'Checking…';
          return <Row key={provider} title={agentName(provider)} detail={detail} side={used === null ? undefined : `${Math.round(used)}% used`} leading={<AgentMark provider={provider} size={10} />} last={index === agents.length - 1} />;
        }) : <Row title="No agents found yet" detail="Codeshi checks the computer for Claude Code, Codex and Gemini." last />}
      </Group>
      <Group title="On your computer" footer="Changes here are saved on the computer and ask for Face ID.">
        <Row title="General" detail="Agent and access for new workspaces, Normal or Flow" icon="gearshape.fill" tint="muted" onPress={page('general')} />
        <Row title="Routing & handoffs" detail="When to offer a handoff, and the context limit" icon="arrow.triangle.swap" tint="info" onPress={page('routing')} />
        <Row title="Testing" detail="How often agents run tests" icon="checkmark.shield.fill" tint="success" onPress={page('testing')} />
        <Row title="Alerts" detail="Phone notifications, banners and sounds" icon="bell.fill" tint="warning" onPress={page('alerts')} />
        <Row title="Experimental" detail="Newer features, each on or off" icon="flask.fill" tint="accent" onPress={page('experimental')} last />
      </Group>
      <Group title="Appearance" footer="The app’s appearance is its own, so it doesn’t change the computer’s.">
        {APPEARANCES.map(([value, title, detail], index) => (
          <Row key={value} title={title} detail={detail} onPress={() => choose(value)} chevron={false} last={index === APPEARANCES.length - 1}
            side={choice === value ? <Icon name="checkmark" size={16} color={colors.accent} weight="semibold" /> : undefined} />
        ))}
      </Group>
      <Group title="This app" footer="Prompts, replies and approvals are encrypted on this phone and your computer before they pass through the relay. Remove device on the computer also disconnects it.">
        {(Platform.OS === 'ios' || Platform.OS === 'android') && (
          <Row
            title="Notifications"
            icon="bell.badge.fill"
            tint={notifications === 'on' ? 'accent' : 'muted'}
            side={notificationSide}
            chevron={false}
            detail="Encrypted on your computer and decrypted on this phone. Shows only what happened and which workspace; tapping opens the app."
            onPress={toggleNotifications}
          />
        )}
        {Platform.OS === 'ios' && (
          <Row
            title="Live Activity"
            icon="lock.display"
            tint={liveActivity ? 'accent' : 'muted'}
            side={!liveActivity ? 'Off' : liveActivityRemote ? 'On · Live' : 'On'}
            chevron={false}
            detail={liveActivityRemote
              ? 'Shows counts on the Lock Screen and Dynamic Island, updated remotely while the app is closed.'
              : 'Shows counts on the Lock Screen and Dynamic Island. Updates while open, and remotely once the push service is set up.'}
            onPress={() => setLiveActivity(!liveActivity).catch(() => Alert.alert('Couldn’t save this setting', 'Please try again.'))}
          />
        )}
        {Platform.OS === 'android' && (
          <Row
            title="Ongoing status"
            icon="lock.display"
            tint={ongoingStatus ? 'accent' : 'muted'}
            side={ongoingStatus ? 'On' : 'Off'}
            chevron={false}
            detail="Keeps a quiet status notification showing how many workspaces are working or need you, without workspace names."
            onPress={() => setOngoingStatus(!ongoingStatus).catch((error: any) => Alert.alert('Couldn’t save this setting', error?.message || 'Please try again.'))}
          />
        )}
        <Row title="Connection" icon="antenna.radiowaves.left.and.right" tint={state.online ? 'success' : 'danger'} side={state.demo ? 'Demo' : state.phase === 'active' ? (state.online ? (state.direct ? 'On this Wi-Fi' : 'Connected') : 'Reconnecting') : 'Connecting'}
          detail={state.demo || state.phase !== 'active' || !state.online ? undefined : state.direct ? 'Straight to your computer on this network, encrypted with this app’s key' : 'Through the relay, encrypted end to end. On the same Wi-Fi as your computer, the app connects straight to it.'} />
        <Row title="Face ID" icon="faceid" tint={state.faceId ? 'accent' : 'muted'} side={state.demo ? 'Not in the demo' : state.faceId ? 'On' : 'Off'} detail={state.demo ? 'Paired with a computer, merging, committing, undoing and settings ask for it' : state.faceId ? 'Merging, committing, undoing and settings ask for it' : 'Pair again with Face ID on to merge, commit or change settings from here'} />
        <Row title="Version" icon="info.circle.fill" tint="muted" side={Constants.expoConfig?.version || ''} />
        <Row title={state.demo ? 'Leave the demo' : 'Disconnect this app'} icon="xmark.circle.fill" tint="danger" destructive onPress={disconnect} chevron={false} last />
      </Group>
    </ScrollView>
  );
}
