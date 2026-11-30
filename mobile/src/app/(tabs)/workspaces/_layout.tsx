import { Stack } from 'expo-router';

import { useLargeTitle } from '@/components/screen';

export default function Layout() {
  const options = useLargeTitle();
  return (
    <Stack screenOptions={options}>
      <Stack.Screen name="index" options={{ title: 'Workspaces' }} />
    </Stack>
  );
}
