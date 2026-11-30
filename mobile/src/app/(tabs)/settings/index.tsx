// The app's own settings, and what the computer reports about its agents. Signing in to an agent and pairing other
// devices stay on the computer.
import Constants from 'expo-constants';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback } from 'react';
import { Alert, ScrollView } from 'react-native';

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
  const { providers, accounts, usage, loadAgents } = useCodeshi();
  const state = useRelay();
  const router = useRouter();
  const page = (name: string) => () => router.push({ pathname: '/settings/[page]', params: { page: name } });
  useFocusEffect(useCallback(() => { loadAgents(null); }, [loadAgents]));
  const agents = AGENTS.filter(provider => providers[provider]?.available);
  const disconnect = () => Alert.alert('Disconnect this app?', 'It stops receiving updates and can’t act on your computer until you scan a new QR code.', [
    { text: 'Cancel', style: 'cancel' }, { text: 'Disconnect', style: 'destructive', onPress: () => relay.logout() },
  ]);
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
        <Row title="Connection" icon="antenna.radiowaves.left.and.right" tint={state.online ? 'success' : 'danger'} side={state.phase === 'active' ? (state.online ? 'Connected' : 'Reconnecting') : 'Connecting'} />
        <Row title="Face ID" icon="faceid" tint={state.faceId ? 'accent' : 'muted'} side={state.faceId ? 'On' : 'Off'} detail={state.faceId ? 'Merging, committing, undoing and settings ask for it' : 'Pair again with Face ID on to merge, commit or change settings from here'} />
        <Row title="Version" icon="info.circle.fill" tint="muted" side={Constants.expoConfig?.version || ''} />
        <Row title="Disconnect this app" icon="xmark.circle.fill" tint="danger" destructive onPress={disconnect} chevron={false} last />
      </Group>
    </ScrollView>
  );
}
