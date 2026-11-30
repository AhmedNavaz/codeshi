import { Stack } from 'expo-router';

import { useLargeTitle } from '@/components/screen';

// A settings page opened from a link still has Settings to go back to.
export const unstable_settings = { anchor: 'index' };

export default function Layout() {
  const options = useLargeTitle();
  return (
    <Stack screenOptions={options}>
      <Stack.Screen name="index" options={{ title: 'Settings' }} />
      <Stack.Screen name="[page]" options={{ title: '', headerLargeTitle: false }} />
    </Stack>
  );
}
