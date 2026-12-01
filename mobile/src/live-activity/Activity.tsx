import { HStack, Image, Spacer, Text, VStack } from '@expo/ui/swift-ui';
import {
  activityBackgroundTint,
  background,
  cornerRadius,
  font,
  foregroundStyle,
  frame,
  lineLimit,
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
            background(hasNeeds ? warning : accent),
            cornerRadius(11),
          ]}>
          <Text modifiers={[font({ size: 20, weight: 'bold' }), foregroundStyle('#fff7f0')]}>シ</Text>
        </VStack>

        <VStack alignment="leading" spacing={3}>
          <HStack alignment="center" spacing={6}>
            <Text modifiers={[font({ size: 11, weight: 'bold' }), foregroundStyle(hasNeeds ? warning : accent)]}>
              CODESHI
            </Text>
            {!stale ? (
              <Text modifiers={[font({ size: 11, weight: 'semibold' }), foregroundStyle(muted)]}>
                {hasNeeds ? '· NEEDS YOU' : '· LIVE'}
              </Text>
            ) : null}
          </HStack>
          <Text modifiers={[font({ size: 16, weight: 'bold' }), foregroundStyle(textStrong), lineLimit(1)]}>
            {headline}
          </Text>
          <Text modifiers={[font({ size: 13, weight: 'medium' }), foregroundStyle(muted), lineLimit(1)]}>
            {subtitle}
          </Text>
        </VStack>

        <Spacer />

        {!stale ? (
          <VStack alignment="trailing" spacing={6}>
            {props.needs > 0 ? (
              <HStack
                alignment="center"
                spacing={4}
                modifiers={[
                  padding({ horizontal: 9, vertical: 4 }),
                  background('rgba(242,184,75,0.20)'),
                  cornerRadius(999),
                ]}>
                <Image systemName="hand.raised.fill" size={11} color={warning} />
                <Text modifiers={[font({ size: 12, weight: 'bold' }), foregroundStyle(warning)]}>
                  {String(props.needs)}
                </Text>
              </HStack>
            ) : null}
            {props.working > 0 ? (
              <HStack
                alignment="center"
                spacing={4}
                modifiers={[
                  padding({ horizontal: 9, vertical: 4 }),
                  background('rgba(239,74,46,0.22)'),
                  cornerRadius(999),
                ]}>
                <Image systemName="bolt.fill" size={11} color={accent} />
                <Text modifiers={[font({ size: 12, weight: 'bold' }), foregroundStyle(accent)]}>
                  {String(props.working)}
                </Text>
              </HStack>
            ) : null}
          </VStack>
        ) : (
          <Image systemName="arrow.clockwise" size={16} color={muted} />
        )}
      </HStack>
    ),
    compactLeading: (
      <HStack alignment="center" spacing={4} modifiers={[padding({ leading: 2 })]}>
        <Text modifiers={[font({ size: 13, weight: 'bold' }), foregroundStyle(accent)]}>シ</Text>
      </HStack>
    ),
    compactTrailing: (
      <HStack alignment="center" spacing={3} modifiers={[padding({ trailing: 2 })]}>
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
      <Text modifiers={[font({ size: 13, weight: 'bold' }), foregroundStyle(hasNeeds ? warning : accent)]}>
        {hasNeeds ? '!' : 'シ'}
      </Text>
    ),
    expandedLeading: (
      <HStack alignment="center" spacing={8}>
        <VStack
          alignment="center"
          modifiers={[
            frame({ width: 28, height: 28 }),
            background(hasNeeds ? warning : accent),
            cornerRadius(8),
          ]}>
          <Text modifiers={[font({ size: 14, weight: 'bold' }), foregroundStyle('#fff7f0')]}>シ</Text>
        </VStack>
        <Text modifiers={[font({ size: 13, weight: 'bold' }), foregroundStyle(textStrong)]}>Codeshi</Text>
      </HStack>
    ),
    expandedTrailing: (
      <HStack alignment="center" spacing={6}>
        {!stale && props.needs > 0 ? (
          <HStack
            alignment="center"
            spacing={3}
            modifiers={[
              padding({ horizontal: 8, vertical: 3 }),
              background('rgba(242,184,75,0.22)'),
              cornerRadius(999),
            ]}>
            <Image systemName="hand.raised.fill" size={10} color={warning} />
            <Text modifiers={[font({ size: 12, weight: 'bold' }), foregroundStyle(warning)]}>
              {String(props.needs)}
            </Text>
          </HStack>
        ) : null}
        {!stale && props.working > 0 ? (
          <HStack
            alignment="center"
            spacing={3}
            modifiers={[
              padding({ horizontal: 8, vertical: 3 }),
              background('rgba(239,74,46,0.22)'),
              cornerRadius(999),
            ]}>
            <Image systemName="bolt.fill" size={10} color={accent} />
            <Text modifiers={[font({ size: 12, weight: 'bold' }), foregroundStyle(accent)]}>
              {String(props.working)}
            </Text>
          </HStack>
        ) : null}
      </HStack>
    ),
    expandedBottom: (
      <VStack alignment="leading" spacing={2} modifiers={[padding({ top: 4, horizontal: 4 })]}>
        <Text modifiers={[font({ size: 15, weight: 'bold' }), foregroundStyle(textStrong), lineLimit(1)]}>
          {headline}
        </Text>
        <Text modifiers={[font({ size: 12, weight: 'medium' }), foregroundStyle(muted), lineLimit(1)]}>
          {subtitle}
        </Text>
      </VStack>
    ),
  };
});
