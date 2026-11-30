// Photos for a message: chosen or taken, then shrunk to 2,048 pixels as a JPEG, as the phone page does, so each fits in one
// encrypted relay packet. Larger ones are shrunk again rather than refused.
import { manipulateAsync, SaveFormat } from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';

const PACKET_ROOM = 900 * 1024; // Base64 characters, leaving room in the relay's 1 MiB packet for the request around it.

export type Photo = { name: string; data: string; uri: string };

export async function choosePhotos(source: 'library' | 'camera'): Promise<Photo[]> {
  const options: ImagePicker.ImagePickerOptions = { mediaTypes: ['images'], quality: 1, allowsMultipleSelection: source === 'library', selectionLimit: 6 };
  if (source === 'camera') {
    const allowed = await ImagePicker.requestCameraPermissionsAsync();
    if (!allowed.granted) throw new Error('Camera access is off for Codeshi. Turn it on in Settings to take a photo.');
  }
  const result = source === 'camera' ? await ImagePicker.launchCameraAsync(options) : await ImagePicker.launchImageLibraryAsync(options);
  if (result.canceled) return [];
  const photos: Photo[] = [];
  for (const asset of result.assets) {
    let width = Math.min(2048, Math.max(asset.width || 2048, asset.height || 2048)), compress = 0.85, shrunk = null;
    for (let tries = 0; tries < 4; tries++) {
      const resize = (asset.width || 0) >= (asset.height || 0) ? { width: Math.min(width, asset.width || width) } : { height: Math.min(width, asset.height || width) };
      shrunk = await manipulateAsync(asset.uri, [{ resize }], { compress, format: SaveFormat.JPEG, base64: true });
      if ((shrunk.base64 || '').length <= PACKET_ROOM) break;
      width = Math.round(width * 0.75); compress = Math.max(0.5, compress - 0.1);
    }
    if (!shrunk?.base64 || shrunk.base64.length > PACKET_ROOM) throw new Error('This photo is too large to send from the phone.');
    const base = (asset.fileName || 'photo').replace(/\.[^.]+$/, '') || 'photo';
    photos.push({ name: `${base}.jpg`, data: shrunk.base64, uri: shrunk.uri });
  }
  return photos;
}
