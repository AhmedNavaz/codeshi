import { HStack, Image, Spacer, Text, VStack } from '@expo/ui/swift-ui';
import {
  background,
  cornerRadius,
  font,
  foregroundStyle,
  frame,
  lineLimit,
  padding,
} from '@expo/ui/swift-ui/modifiers';
import { createWidget, type WidgetEnvironment } from 'expo-widgets';

export type OverviewStatus = { working: number; needs: number; stale: boolean };
const empty: OverviewStatus = { working: 0, needs: 0, stale: true };

// The widget contains counts only. A scheduled stale entry prevents an old count appearing current indefinitely.
export default createWidget('CodeshiOverview', (props: OverviewStatus, environment: WidgetEnvironment) => {
  'widget';
  const accent = '#ef4a2e';
  const warning = '#f2b84b';
  const success = '#5ad08b';
  const textStrong = '#f6f1e8';
  const muted = '#a69e92';

  const status = props.stale
    ? 'Tap to refresh'
    : props.needs > 0
      ? `${props.needs} need you`
      : props.working > 0
        ? `${props.working} working`
        : 'All quiet';

  if (environment.widgetFamily === 'accessoryInline') return <Text>{`Codeshi · ${status}`}</Text>;
  if (environment.widgetFamily === 'accessoryCircular') {
    return (
      <VStack alignment="center" spacing={1}>
        <Text modifiers={[font({ size: 11, weight: 'bold' })]}>シ</Text>
        <Text modifiers={[font({ size: 14, weight: 'bold' })]}>
          {props.stale ? '…' : props.needs > 0 ? String(props.needs) : String(props.working)}
        </Text>
      </VStack>
    );
  }

  return (
    <VStack alignment="leading" spacing={8} modifiers={[padding({ all: 14 }), background('#141210')]}>
      <HStack alignment="center" spacing={8}>
        <VStack
          alignment="center"
          modifiers={[
            frame({ width: 24, height: 24 }),
            background(props.needs > 0 ? warning : accent),
            cornerRadius(7),
          ]}>
          <Text modifiers={[font({ size: 13, weight: 'bold' }), foregroundStyle('#fff7f0')]}>シ</Text>
        </VStack>
        <Text modifiers={[font({ size: 12, weight: 'bold' }), foregroundStyle(muted)]}>CODESHI</Text>
        <Spacer />
      </HStack>
      <Spacer />
      <Text modifiers={[font({ size: 18, weight: 'bold' }), foregroundStyle(textStrong), lineLimit(2)]}>
        {status}
      </Text>
      {!props.stale ? (
        <HStack alignment="center" spacing={8}>
          <HStack alignment="center" spacing={3}>
            <Image systemName="bolt.fill" size={11} color={props.working > 0 ? accent : muted} />
            <Text modifiers={[font({ size: 12, weight: 'semibold' }), foregroundStyle(props.working > 0 ? textStrong : muted)]}>
              {String(props.working)}
            </Text>
          </HStack>
          <HStack alignment="center" spacing={3}>
            <Image systemName="hand.raised.fill" size={11} color={props.needs > 0 ? warning : muted} />
            <Text modifiers={[font({ size: 12, weight: 'semibold' }), foregroundStyle(props.needs > 0 ? warning : muted)]}>
              {String(props.needs)}
            </Text>
          </HStack>
          {props.working === 0 && props.needs === 0 ? (
            <Image systemName="checkmark.seal.fill" size={11} color={success} />
          ) : null}
        </HStack>
      ) : null}
    </VStack>
  );
}, empty);
