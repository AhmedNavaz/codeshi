// The relay code is shared with the phone page, which runs in a browser. These give the app the browser features it
// uses. Expo already provides a streaming fetch, URL and the text decoders.
import { install } from 'react-native-quick-crypto';

// WebCrypto (AES-GCM, ECDH, HKDF, PBKDF2) and getRandomValues, done natively.
install();

if (typeof AbortSignal.timeout !== 'function') {
  AbortSignal.timeout = (ms: number) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new Error('The operation timed out.')), ms);
    return controller.signal;
  };
}
