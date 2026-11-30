// Images in a conversation (#80, #207). A Markdown image, a link to an image or an image's path in a reply shows under it,
// read from the workspace as the computer's file preview reads it, as on the desktop: PNG, JPEG, GIF or WebP, at most six
// a reply, never from the web. Photos you attached show on your message. Tapping one opens it full screen, to zoom.
import { Image } from 'expo-image';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Icon } from '@/components/ui';
import { api } from '@/relay/connection';
import type { Folder } from '@/relay/types';
import { useColors } from '@/theme';

const LIMIT = 6, CACHE = 48, IMAGE = /\.(png|jpe?g|gif|webp)$/i;
const cache = new Map<string, Promise<string | null>>();
function remember(key: string, load: () => Promise<string | null>) {
  let entry = cache.get(key);
  if (entry) cache.delete(key);
  else entry = load().catch(() => null);
  cache.set(key, entry);
  while (cache.size > CACHE) cache.delete(cache.keys().next().value!);
  return entry;
}

// The image paths a reply mentions, in the order it mentions them. Web addresses stay links.
export function imagePaths(text: string) {
  const found: string[] = [], add = (raw?: string) => {
    if (!raw) return;
    let value = raw.trim().replace(/^<|>$/g, '').replace(/^file:\/\//, '').replace(/:\d+(?::\d+)?$/, '');
    try { value = decodeURI(value); } catch { /* Keep it as written. */ }
    if (/^[a-z][a-z0-9+.-]*:/i.test(value) || !IMAGE.test(value) || found.includes(value)) return;
    found.push(value);
  };
  const source = String(text || '');
  for (const match of source.matchAll(/!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) add(match[1]);
  for (const match of source.matchAll(/`([^`\s]+)`/g)) add(match[1]);
  for (const match of source.replace(/```[\s\S]*?```/g, ' ').matchAll(/(?:^|[\s(])((?:~|\.{1,2})?\/?[\w@.+-]+(?:\/[\w@.+ -]+)*\.(?:png|jpe?g|gif|webp))(?=$|[\s),.:;!?])/gim)) add(match[1]);
  return found.slice(0, LIMIT);
}

// Which folder a path is in, and where: a full path inside one of the workspace's folders, or a relative one tried in each.
function places(path: string, folders: Folder[]) {
  const clean = path.replace(/^\.\//, '');
  if (clean.startsWith('/') || clean.startsWith('~')) {
    const variants = (value: string) => [value, value.replace(/^\/private\//, '/'), value.startsWith('/tmp/') || value.startsWith('/var/') ? `/private${value}` : value];
    for (const folder of folders) for (const root of variants(folder.path)) for (const full of variants(clean)) {
      if (full.startsWith(`${root}/`)) return [{ folderId: folder.id, relative: full.slice(root.length + 1) }];
    }
    return [];
  }
  return folders.map(folder => ({ folderId: folder.id, relative: clean }));
}
async function readImage(projectId: string, path: string, folders: Folder[], taskId?: string | null) {
  const found: string[] = [];
  for (const place of places(path, folders)) {
    try {
      const file = await api(`/api/files/preview?${new URLSearchParams({ folderId: place.folderId, path: place.relative, ...(taskId ? { taskId } : {}) })}`, { project: projectId });
      if (file?.kind === 'image' && /^image\/(png|jpeg|gif|webp)$/.test(file.mime) && typeof file.data === 'string') found.push(`data:${file.mime};base64,${file.data}`);
    } catch { /* Not in this folder. */ }
  }
  // A relative path in several folders is ambiguous, so it isn't shown, as on the desktop.
  return found.length === 1 ? found[0] : null;
}

function Viewer({ uri, name, onClose }: { uri: string | null; name: string; onClose(): void }) {
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={Boolean(uri)} animationType="fade" transparent onRequestClose={onClose} statusBarTranslucent>
      <View style={styles.viewer}>
        <ScrollView maximumZoomScale={5} minimumZoomScale={1} centerContent contentContainerStyle={styles.zoom} showsHorizontalScrollIndicator={false} showsVerticalScrollIndicator={false}>
          {uri ? <Image source={{ uri }} style={styles.full} contentFit="contain" accessibilityLabel={name} /> : null}
        </ScrollView>
        <View style={[styles.viewerBar, { paddingTop: insets.top + 8 }]}>
          <Text style={styles.viewerName} numberOfLines={1}>{name}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Close" hitSlop={12} onPress={onClose} style={styles.close}><Icon name="xmark" size={16} color="#fff" weight="bold" /></Pressable>
        </View>
      </View>
    </Modal>
  );
}

function Thumb({ cacheKey, load, name, onOpen }: { cacheKey: string; load: () => Promise<string | null>; name: string; onOpen(uri: string): void }) {
  const colors = useColors();
  const [uri, setUri] = useState<string | null | undefined>(undefined);
  // Loaded once for each image; the cache answers again at once when the list is drawn again.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { let live = true; load().then(value => { if (live) setUri(value); }); return () => { live = false; }; }, [cacheKey]);
  if (uri === null) return null;
  return (
    <Pressable accessibilityRole="imagebutton" accessibilityLabel={`Open ${name}`} onPress={() => uri && onOpen(uri)}
      style={[styles.thumb, { backgroundColor: colors.panel, borderColor: colors.border }]}>
      {uri ? <Image source={{ uri }} style={StyleSheet.absoluteFill} contentFit="cover" transition={150} /> : <ActivityIndicator color={colors.muted} />}
    </Pressable>
  );
}

export function ReplyImages({ text, projectId, folders, taskId }: { text: string; projectId: string; folders: Folder[]; taskId?: string | null }) {
  const [open, setOpen] = useState<{ uri: string; name: string } | null>(null);
  const paths = imagePaths(text);
  if (!paths.length || !folders.length) return null;
  return (
    <View style={styles.grid}>
      {paths.map(path => (
        <Thumb key={path} cacheKey={`${projectId}:${taskId || ''}:${path}`} name={path.split('/').pop() || path} load={() => remember(`${projectId}:${taskId || ''}:${path}`, () => readImage(projectId, path, folders, taskId))}
          onOpen={uri => setOpen({ uri, name: path.split('/').pop() || path })} />
      ))}
      <Viewer uri={open?.uri || null} name={open?.name || ''} onClose={() => setOpen(null)} />
    </View>
  );
}

export function AttachedImages({ files, projectId }: { files: { id?: string; name: string }[]; projectId: string }) {
  const [open, setOpen] = useState<{ uri: string; name: string } | null>(null);
  const images = files.filter(file => file.id && IMAGE.test(file.name)).slice(0, LIMIT);
  if (!images.length) return null;
  return (
    <View style={[styles.grid, styles.end]}>
      {images.map(file => (
        <Thumb key={file.id} cacheKey={`attachment:${file.id}`} name={file.name} onOpen={uri => setOpen({ uri, name: file.name })}
          load={() => remember(`attachment:${file.id}`, async () => {
            const read = await api(`/api/attachments/preview?${new URLSearchParams({ id: file.id! })}`, { project: projectId });
            return read?.kind === 'image' && typeof read.data === 'string' ? `data:${read.mime};base64,${read.data}` : null;
          })} />
      ))}
      <Viewer uri={open?.uri || null} name={open?.name || ''} onClose={() => setOpen(null)} />
    </View>
  );
}

const styles = StyleSheet.create({
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 6 },
  end: { justifyContent: 'flex-end' },
  thumb: { width: 148, height: 108, borderRadius: 14, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  viewer: { flex: 1, backgroundColor: 'rgba(0,0,0,0.96)' },
  zoom: { flexGrow: 1, justifyContent: 'center' },
  full: { width: '100%', aspectRatio: 1, minHeight: 300 },
  viewerBar: { position: 'absolute', left: 0, right: 0, top: 0, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, gap: 12 },
  viewerName: { flex: 1, color: '#f6f1e8', fontSize: 15, fontWeight: '600' },
  close: { width: 34, height: 34, borderRadius: 17, backgroundColor: 'rgba(255,255,255,0.16)', alignItems: 'center', justifyContent: 'center' },
});
