import { Stack } from 'expo-router';

import { useLargeTitle } from '@/components/screen';

export default function Layout() {
  const options = useLargeTitle();
  return (
    <Stack screenOptions={options}>
      {/* The control room draws its own header. */}
      <Stack.Screen name="index" options={{ title: 'Home', headerShown: false }} />
    </Stack>
  );
}
