import { HStack, Image, Spacer, Text, VStack } from '@expo/ui/swift-ui';
import {
  activityBackgroundTint,
  background,
  cornerRadius,
  fixedSize,
  font,
  foregroundStyle,
  frame,
  lineLimit,
  minimumScaleFactor,
  padding,
} from '@expo/ui/swift-ui/modifiers';
import { createLiveActivity, type LiveActivityEnvironment } from 'expo-widgets';

// Remote APNs pushes supply only { working, needs }; local updates from the app can include active workspace context.
export type ActivityStatus = {
  working: number;
  needs: number;
  workspace?: string;
  detail?: string;
};

export default createLiveActivity('CodeshiStatus', (props: ActivityStatus, environment: LiveActivityEnvironment) => {
  'widget';
  const accent = '#ef4a2e';
  const warning = '#f2b84b';
  const textStrong = '#f6f1e8';
  const muted = '#a69e92';
  const surface = '#141210';

  const stale = environment.isStale;
  const hasNeeds = !stale && props.needs > 0;
  const tone = hasNeeds ? warning : accent;
  const headline = stale
    ? 'Tap to refresh status'
    : props.workspace
      ? props.workspace
      : hasNeeds
        ? (props.needs === 1 ? '1 workspace needs you' : `${props.needs} workspaces need you`)
        : (props.working === 1 ? '1 agent working' : `${props.working} agents working`);
  const subtitle = stale
    ? 'Open Codeshi to sync with your computer'
    : props.detail
      ? props.detail
      : hasNeeds && props.working > 0
        ? `${props.needs} waiting · ${props.working} working`
        : hasNeeds
          ? 'Approval or reply waiting'
          : 'Running on your computer';
  // Apple Watch and CarPlay give the activity about a third of a phone banner, so they get counts first.
  const shortHeadline = stale
    ? 'Tap to refresh'
    : hasNeeds
      ? (props.needs === 1 ? '1 needs you' : `${props.needs} need you`)
      : `${props.working} working`;
  const shortDetail = stale
    ? 'Open Codeshi to sync'
    : props.workspace
      ? props.workspace
      : hasNeeds && props.working > 0
        ? `${props.working} still working`
        : hasNeeds
          ? 'Approval or reply waiting'
          : 'On your computer';

  const counts = (size: 'regular' | 'small') => {
    const icon = size === 'small' ? 10 : 11;
    const text = size === 'small' ? 12 : 13;
    const pad = size === 'small' ? { horizontal: 6, vertical: 2 } : { horizontal: 9, vertical: 4 };
    return (
      <HStack alignment="center" spacing={size === 'small' ? 4 : 6} modifiers={[fixedSize()]}>
        {props.needs > 0 ? (
          <HStack alignment="center" spacing={3} modifiers={[padding(pad), background('rgba(242,184,75,0.20)'), cornerRadius(999)]}>
            <Image systemName="hand.raised.fill" size={icon} color={warning} />
            <Text modifiers={[font({ size: text, weight: 'bold' }), foregroundStyle(warning)]}>{String(props.needs)}</Text>
          </HStack>
        ) : null}
        {props.working > 0 ? (
          <HStack alignment="center" spacing={3} modifiers={[padding(pad), background('rgba(239,74,46,0.22)'), cornerRadius(999)]}>
            <Image systemName="bolt.fill" size={icon} color={accent} />
            <Text modifiers={[font({ size: text, weight: 'bold' }), foregroundStyle(accent)]}>{String(props.working)}</Text>
          </HStack>
        ) : null}
      </HStack>
    );
  };

  return {
    banner: (
      <HStack
        alignment="center"
        spacing={12}
        modifiers={[
          padding({ horizontal: 16, vertical: 14 }),
          activityBackgroundTint(surface),
        ]}>
        <VStack
          alignment="center"
          modifiers={[
            frame({ width: 38, height: 38 }),
            background(tone),
            cornerRadius(11),
          ]}>
          <Text modifiers={[font({ size: 20, weight: 'bold' }), foregroundStyle('#fff7f0')]}>シ</Text>
        </VStack>

        <VStack alignment="leading" spacing={3}>
          <HStack alignment="center" spacing={6}>
            <Text modifiers={[font({ size: 11, weight: 'bold' }), foregroundStyle(tone)]}>
              CODESHI
            </Text>
            {!stale ? (
              <Text modifiers={[font({ size: 11, weight: 'semibold' }), foregroundStyle(muted)]}>
                {hasNeeds ? '· NEEDS YOU' : '· LIVE'}
              </Text>
            ) : null}
          </HStack>
          <Text modifiers={[font({ size: 16, weight: 'bold' }), foregroundStyle(textStrong), lineLimit(1), minimumScaleFactor(0.85)]}>
            {headline}
          </Text>
          <Text modifiers={[font({ size: 13, weight: 'medium' }), foregroundStyle(muted), lineLimit(1)]}>
            {subtitle}
          </Text>
        </VStack>

        <Spacer />

        {!stale ? counts('regular') : <Image systemName="arrow.clockwise" size={16} color={muted} />}
      </HStack>
    ),
    // Apple Watch Smart Stack and CarPlay (iOS 18+). Without this they shrink the phone banner and clip its text.
    bannerSmall: (
      <VStack
        alignment="leading"
        spacing={2}
        modifiers={[
          padding({ horizontal: 10, vertical: 8 }),
          frame({ maxWidth: Infinity, alignment: 'leading' }),
          activityBackgroundTint(surface),
        ]}>
        <HStack alignment="center" spacing={5}>
          <VStack alignment="center" modifiers={[frame({ width: 18, height: 18 }), background(tone), cornerRadius(5)]}>
            <Text modifiers={[font({ size: 10, weight: 'bold' }), foregroundStyle('#fff7f0')]}>シ</Text>
          </VStack>
          <Text modifiers={[font({ size: 12, weight: 'semibold' }), foregroundStyle(muted), lineLimit(1)]}>Codeshi</Text>
          <Spacer />
          {!stale ? counts('small') : <Image systemName="arrow.clockwise" size={11} color={muted} />}
        </HStack>
        <Text modifiers={[font({ size: 16, weight: 'bold' }), foregroundStyle(textStrong), lineLimit(1), minimumScaleFactor(0.7)]}>
          {shortHeadline}
        </Text>
        <Text modifiers={[font({ size: 12, weight: 'medium' }), foregroundStyle(muted), lineLimit(1), minimumScaleFactor(0.8)]}>
          {shortDetail}
        </Text>
      </VStack>
    ),
    compactLeading: (
      <HStack alignment="center" spacing={4} modifiers={[padding({ leading: 4 })]}>
        <Text modifiers={[font({ size: 13, weight: 'bold' }), foregroundStyle(accent)]}>シ</Text>
      </HStack>
    ),
    compactTrailing: (
      <HStack alignment="center" spacing={3} modifiers={[padding({ trailing: 4 })]}>
        {stale ? (
          <Image systemName="arrow.clockwise" size={11} color={muted} />
        ) : hasNeeds ? (
          <>
            <Image systemName="hand.raised.fill" size={11} color={warning} />
            <Text modifiers={[font({ size: 13, weight: 'bold' }), foregroundStyle(warning)]}>
              {String(props.needs)}
            </Text>
          </>
        ) : (
          <>
            <Image systemName="bolt.fill" size={11} color={accent} />
            <Text modifiers={[font({ size: 13, weight: 'bold' }), foregroundStyle(textStrong)]}>
              {String(props.working)}
            </Text>
          </>
        )}
      </HStack>
    ),
    minimal: (
      <Text modifiers={[font({ size: 13, weight: 'bold' }), foregroundStyle(tone)]}>
        {hasNeeds ? '!' : 'シ'}
      </Text>
    ),
    // The expanded island's top corners curve sharply beside the camera. Keep the top row short and inset from that
    // curve; the counts and text live in the full-width bottom row instead.
    expandedLeading: (
      <HStack alignment="center" spacing={6} modifiers={[padding({ leading: 8, top: 6 })]}>
        <VStack alignment="center" modifiers={[frame({ width: 22, height: 22 }), background(tone), cornerRadius(6)]}>
          <Text modifiers={[font({ size: 12, weight: 'bold' }), foregroundStyle('#fff7f0')]}>シ</Text>
        </VStack>
        <Text modifiers={[font({ size: 13, weight: 'semibold' }), foregroundStyle(textStrong), lineLimit(1)]}>Codeshi</Text>
      </HStack>
    ),
    expandedTrailing: (
      <HStack alignment="center" spacing={4} modifiers={[padding({ trailing: 8, top: 6 })]}>
        {stale ? (
          <Image systemName="arrow.clockwise" size={12} color={muted} />
        ) : (
          <Text modifiers={[font({ size: 11, weight: 'bold' }), foregroundStyle(tone), lineLimit(1)]}>
            {hasNeeds ? 'NEEDS YOU' : 'LIVE'}
          </Text>
        )}
      </HStack>
    ),
    expandedBottom: (
      <HStack alignment="center" spacing={10} modifiers={[padding({ top: 8, bottom: 4, horizontal: 8 })]}>
        <VStack alignment="leading" spacing={2}>
          <Text modifiers={[font({ size: 15, weight: 'bold' }), foregroundStyle(textStrong), lineLimit(1), minimumScaleFactor(0.85)]}>
            {headline}
          </Text>
          <Text modifiers={[font({ size: 12, weight: 'medium' }), foregroundStyle(muted), lineLimit(1)]}>
            {subtitle}
          </Text>
        </VStack>
        <Spacer />
        {!stale ? counts('regular') : null}
      </HStack>
    ),
  };
});
