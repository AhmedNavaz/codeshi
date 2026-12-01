import { Text, VStack } from '@expo/ui/swift-ui';
import { createWidget, type WidgetEnvironment } from 'expo-widgets';

export type OverviewStatus = { working: number; needs: number; stale: boolean };
const empty: OverviewStatus = { working: 0, needs: 0, stale: true };

// The widget contains counts only. A scheduled stale entry prevents an old count appearing current indefinitely.
export default createWidget('CodeshiOverview', (props: OverviewStatus, environment: WidgetEnvironment) => {
  'widget';
  const status = props.stale ? 'Open Codeshi to refresh' : props.needs > 0
    ? `${props.needs} need you` : props.working > 0 ? `${props.working} working` : 'All quiet';
  if (environment.widgetFamily === 'accessoryInline') return <Text>{`Codeshi · ${status}`}</Text>;
  if (environment.widgetFamily === 'accessoryCircular') return <Text>{props.stale ? '…' : props.needs > 0 ? String(props.needs) : String(props.working)}</Text>;
  return <VStack><Text>Codeshi</Text><Text>{status}</Text></VStack>;
}, empty);
