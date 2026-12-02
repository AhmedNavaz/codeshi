// Reads the QR code on the computer. Only a Codeshi connection link is acted on; anything else is ignored.
import { CameraView, useCameraPermissions } from 'expo-camera';
import * as Haptics from 'expo-haptics';
import { useRouter } from 'expo-router';
import { useRef, useState } from 'react';
import { Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button, Icon } from '@/components/ui';
import { parseConnection, relay } from '@/relay/connection';

export default function Scan() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [permission, ask] = useCameraPermissions();
  const [note, setNote] = useState('Point the camera at the QR code in Codeshi on your computer.');
  const used = useRef(false);
  const close = () => router.back();
  return (
    <View style={styles.page}>
      {permission?.granted ? (
        <CameraView style={StyleSheet.absoluteFill} facing="back" barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
          onBarcodeScanned={({ data }) => {
            if (used.current) return;
            const found = parseConnection(data);
            if (!found) { setNote('That isn’t a Codeshi QR code. Use the one under Remote access, on Same Wi-Fi or Away from home.'); return; }
            used.current = true;
            Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
            relay.pair(data).catch(() => { /* The pairing screen says why. */ });
            close();
          }} />
      ) : (
        <View style={styles.ask}>
          <Text style={styles.text}>{permission?.canAskAgain === false ? 'Camera access is off for Codeshi. Turn it on in Settings to scan the QR code.' : 'Codeshi uses the camera only to scan the QR code that connects it to your computer.'}</Text>
          <Button title={permission?.canAskAgain === false ? 'Open Settings' : 'Allow camera'} kind="primary" onPress={() => (permission?.canAskAgain === false ? Linking.openSettings() : ask())} />
        </View>
      )}
      <View style={[styles.bar, { paddingTop: insets.top + 8 }]}>
        <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={close} hitSlop={12} style={styles.close}>
          <Icon name="xmark" size={18} color="#fffaf2" weight="semibold" />
        </Pressable>
      </View>
      {permission?.granted ? (
        <>
          <View pointerEvents="none" style={styles.frame} />
          <Text style={[styles.note, { bottom: insets.bottom + 40 }]}>{note}</Text>
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: '#0a0a0a' },
  bar: { position: 'absolute', left: 0, right: 0, top: 0, paddingHorizontal: 16, alignItems: 'flex-end' },
  close: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.5)' },
  frame: { position: 'absolute', alignSelf: 'center', top: '28%', width: 250, height: 250, borderRadius: 28, borderWidth: 3, borderColor: 'rgba(255,250,242,0.9)' },
  note: { position: 'absolute', left: 32, right: 32, textAlign: 'center', color: '#fffaf2', fontSize: 16, lineHeight: 22, textShadowColor: 'rgba(0,0,0,0.6)', textShadowRadius: 6 },
  ask: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 32, gap: 18 },
  text: { color: '#f5efe4', fontSize: 16, lineHeight: 22, textAlign: 'center' },
});
