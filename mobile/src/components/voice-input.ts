// On-device voice dictation for the chat composer using expo-speech-recognition (free, uses Apple Speech on iOS
// and Android SpeechRecognizer on Android). Loaded optionally so older native binaries never crash at startup.
import * as Haptics from 'expo-haptics';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Linking } from 'react-native';

import type { ExpoSpeechRecognitionModuleType } from 'expo-speech-recognition/build/ExpoSpeechRecognitionModule.types';

let cachedModule: ExpoSpeechRecognitionModuleType | null | undefined;

function getSpeechModule(): ExpoSpeechRecognitionModuleType | null {
  if (cachedModule !== undefined) return cachedModule;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const pkg = require('expo-speech-recognition');
    cachedModule = pkg?.ExpoSpeechRecognitionModule ?? null;
  } catch {
    cachedModule = null;
  }
  return cachedModule ?? null;
}

export function useVoiceInput({
  value,
  onChange,
}: {
  value: string;
  onChange: (next: string) => void;
}) {
  const [listening, setListening] = useState(false);
  const valueRef = useRef(value);
  valueRef.current = value;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const prefixRef = useRef('');
  const listeningRef = useRef(false);

  const stop = useCallback(() => {
    const mod = getSpeechModule();
    listeningRef.current = false;
    setListening(false);
    try {
      mod?.stop();
    } catch {
      // Already stopped.
    }
  }, []);

  useEffect(() => {
    const mod = getSpeechModule();
    if (!mod?.addListener) return;
    const subs = [
      mod.addListener('start', () => {
        listeningRef.current = true;
        setListening(true);
      }),
      mod.addListener('end', () => {
        listeningRef.current = false;
        setListening(false);
      }),
      mod.addListener('result', event => {
        const transcript = event?.results?.[0]?.transcript?.trim();
        if (!transcript) return;
        const base = prefixRef.current;
        const joined = base ? `${base}${base.endsWith('\n') ? '' : ' '}${transcript}` : transcript;
        onChangeRef.current(joined);
        if (event.isFinal) {
          prefixRef.current = joined;
        }
      }),
      mod.addListener('error', event => {
        listeningRef.current = false;
        setListening(false);
        const code = event?.error;
        if (!code || code === 'aborted' || code === 'no-speech') return;
        if (code === 'not-allowed' || code === 'service-not-allowed') {
          Alert.alert(
            'Microphone & speech access needed',
            'Allow Microphone and Speech Recognition for Codeshi in Settings to dictate messages.',
            [
              { text: 'Not now', style: 'cancel' },
              { text: 'Open Settings', onPress: () => { Linking.openSettings().catch(() => {}); } },
            ],
          );
        } else {
          Alert.alert('Voice input stopped', event?.message || 'Could not capture speech. Try again.');
        }
      }),
    ];
    return () => {
      for (const sub of subs) {
        try { sub?.remove?.(); } catch { /* Ignored */ }
      }
      if (listeningRef.current) {
        try { mod.abort(); } catch { /* Ignored */ }
      }
    };
  }, []);

  const toggle = useCallback(async () => {
    const mod = getSpeechModule();
    if (!mod) {
      Alert.alert(
        'Rebuild app for voice input',
        'On-device voice dictation was just added and needs a fresh iOS or Android native build to activate the microphone module.',
      );
      return;
    }

    if (listeningRef.current) {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
      stop();
      return;
    }

    try {
      const permission = await mod.requestPermissionsAsync();
      if (!permission.granted) {
        Alert.alert(
          'Microphone & speech access needed',
          'Allow Microphone and Speech Recognition in Settings to dictate messages.',
          [
            { text: 'Not now', style: 'cancel' },
            { text: 'Open Settings', onPress: () => { Linking.openSettings().catch(() => {}); } },
          ],
        );
        return;
      }

      prefixRef.current = valueRef.current.trimEnd();
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
      mod.start({
        interimResults: true,
        continuous: true,
        addsPunctuation: true,
      });
    } catch (failure: any) {
      listeningRef.current = false;
      setListening(false);
      Alert.alert('Voice input unavailable', failure?.message || 'Could not start speech recognition.');
    }
  }, [stop]);

  return {
    listening,
    available: Boolean(getSpeechModule()),
    toggle,
    stop,
  };
}
