import { DarkTheme, DefaultTheme, router, Stack, ThemeProvider as NavigationTheme } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useMemo } from 'react';
import { LogBox } from 'react-native';

import { CodeshiProvider, useCodeshi, useRelay } from '@/state/codeshi';
import { ThemeProvider, useColors } from '@/theme';

SplashScreen.preventAutoHideAsync().catch(() => {});
// React Native's own notice when a native animation reports with nothing listening. Harmless, and it covers the tab bar.
// Expo's DOM web view can answer a prop update after its screen has gone (the terminal), which is harmless.
LogBox.ignoreLogs(['Sending `onAnimatedValueUpdate` with no listeners registered.', "Unable to find the 'DomWebView' view"]);
// Development builds taking App Store screenshots (EXPO_PUBLIC_CODESHI_SHOTS=1) show no development notices at all.
if (__DEV__ && process.env.EXPO_PUBLIC_CODESHI_SHOTS === '1') LogBox.ignoreAllLogs(true);
// Development builds only, and only when the bundler is started with EXPO_PUBLIC_CODESHI_DRIVER: a simulator with no
// window can't be tapped, so a script on the computer names the screen to open, for screenshots (see mobile/README.md).
// It takes a route, never code. Release builds drop it, since __DEV__ is false there.
const driver = __DEV__ ? process.env.EXPO_PUBLIC_CODESHI_DRIVER : undefined;
if (driver) {
  let last = '';
  setInterval(() => {
    fetch(driver).then(response => (response.ok ? response.text() : '')).then(text => {
      const route = text.trim();
      if (route.startsWith('/') && route !== last) { last = route; router.navigate(route as never); }
    }).catch(() => { /* The script isn't running. */ });
  }, 1000);
}

// A workspace's screens, each with the title it opens with.
const WORKSPACE_SCREENS: [string, string][] = [
  ['index', ''], ['tasks', 'Tasks'], ['review', 'Review and merge'], ['diff', 'Changes'], ['plan', 'Plan'], ['card', 'Card'],
  ['changes', 'Changes'], ['files', 'Files'], ['file', 'File'], ['run', 'Run'], ['output', 'Output'], ['timeline', 'Timeline'],
  ['brief', 'Brief'], ['settings', 'Workspace settings'], ['terminal', 'Terminal'],
  ['preview', 'Preview'], ['live', 'Live on this Wi-Fi'], ['pictures', 'Pictures'], ['github', 'GitHub'], ['github-item', 'GitHub'],
];

export default function RootLayout() {
  return (
    <ThemeProvider>
      <CodeshiProvider>
        <Navigation />
      </CodeshiProvider>
    </ThemeProvider>
  );
}

function Navigation() {
  const colors = useColors();
  const relay = useRelay();
  const { projects, pendingWorkspaceId, clearPendingWorkspace, refreshProjects, refreshNeeds } = useCodeshi();
  useEffect(() => { if (relay.phase !== 'loading') SplashScreen.hideAsync().catch(() => {}); }, [relay.phase]);
  // A paired app stays open while it reconnects, as when the computer sleeps. Pairing shows only until it's approved.
  const paired = relay.phase === 'active' || (relay.known && relay.phase === 'connecting');
  // Open the workspace named by a tapped notification once projects are loaded; handle stale/removed workspaces safely.
  useEffect(() => {
    if (!paired || !pendingWorkspaceId || !projects) return;
    const exists = projects.some(project => project.id === pendingWorkspaceId);
    const targetId = pendingWorkspaceId;
    clearPendingWorkspace();
    refreshProjects();
    refreshNeeds(true);
    if (exists) {
      router.push({ pathname: '/workspace/[id]', params: { id: targetId } });
    } else {
      router.navigate('/' as never);
    }
  }, [paired, pendingWorkspaceId, projects, clearPendingWorkspace, refreshProjects, refreshNeeds]);
  const theme = useMemo(() => {
    const base = colors.dark ? DarkTheme : DefaultTheme;
    return { ...base, colors: { ...base.colors, primary: colors.accent, background: colors.bg, card: colors.bg, text: colors.textStrong, border: colors.border, notification: colors.accent } };
  }, [colors]);
  if (relay.phase === 'loading') return null;
  return (
    <NavigationTheme value={theme}>
      <StatusBar style={colors.dark ? 'light' : 'dark'} />
      <Stack screenOptions={{ headerTintColor: colors.accent, headerTitleStyle: { color: colors.textStrong }, contentStyle: { backgroundColor: colors.bg } }}>
        <Stack.Protected guard={paired}>
          <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
          {/* A conversation is a flipped list, newest at the bottom, which iOS's see-through header and its edge blur
              don't expect: they blurred the whole conversation. So a workspace's headers are solid, with no edge effect. */}
          {WORKSPACE_SCREENS.map(([name, title]) => (
            <Stack.Screen key={name} name={`workspace/[id]/${name}`} options={{
              title, headerBackTitle: 'Back', headerTransparent: false, headerStyle: { backgroundColor: colors.bg }, headerShadowVisible: false,
              scrollEdgeEffects: { top: 'hidden', bottom: 'hidden' },
            }} />
          ))}
        </Stack.Protected>
        <Stack.Protected guard={!paired}>
          <Stack.Screen name="pair" options={{ headerShown: false }} />
        </Stack.Protected>
        <Stack.Screen name="scan" options={{ presentation: 'fullScreenModal', headerShown: false }} />
      </Stack>
    </NavigationTheme>
  );
}
