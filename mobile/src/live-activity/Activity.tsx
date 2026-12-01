import { HStack, Text, VStack } from '@expo/ui/swift-ui';
import { createLiveActivity, type LiveActivityEnvironment } from 'expo-widgets';

// Only general counts leave the app's normal UI. Never put a workspace name or message here.
export type ActivityStatus = { working: number; needs: number };

export default createLiveActivity('CodeshiStatus', (props: ActivityStatus, environment: LiveActivityEnvironment) => {
  'widget';
  const status = environment.isStale ? 'Open Codeshi to refresh' : props.needs > 0
    ? `${props.needs} need you` : `${props.working} working`;
  return {
    banner: <HStack><VStack><Text>Codeshi</Text><Text>{status}</Text></VStack></HStack>,
    compactLeading: <Text>シ</Text>,
    compactTrailing: <Text>{environment.isStale ? '…' : props.needs > 0 ? '!' : String(props.working)}</Text>,
    minimal: <Text>シ</Text>,
    expandedLeading: <Text>Codeshi</Text>,
    expandedBottom: <Text>{status}</Text>,
  };
});
