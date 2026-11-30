// One file, read only, with line numbers; an image shows as itself. A file link in a reply opens here at its line.
import { Image } from 'expo-image';
import { Stack, useLocalSearchParams } from 'expo-router';
import { type ComponentRef, useEffect, useRef } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { Page } from '@/components/screen';
import { Empty } from '@/components/ui';
import { api } from '@/relay/connection';
import { useLoad } from '@/state/load';
import { mono, useColors } from '@/theme';

const LINE = 18, MAX_LINES = 5000;

export default function FileScreen() {
  const { id, folderId, path, task, line } = useLocalSearchParams<{ id: string; folderId: string; path: string; task?: string; line?: string }>();
  const colors = useColors();
  const query = new URLSearchParams({ folderId, path, ...(task ? { taskId: task } : {}) });
  const { data, error, loading, refresh } = useLoad(() => api(`/api/files/preview?${query}`, { project: id }), `file:${id}:${task || ''}:${folderId}:${path}`, { live: false });
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const lines: string[] = typeof data?.text === 'string' ? data.text.replace(/\r\n/g, '\n').split('\n').slice(0, MAX_LINES) : [];
  const target = Number(line) || 0;
  useEffect(() => { if (target > 1 && lines.length) setTimeout(() => scroll.current?.scrollTo({ y: Math.max(0, (target - 4) * LINE), animated: false }), 50); }, [target, lines.length]);
  const width = String(lines.length).length;
  const image = data?.kind === 'image' && data?.data ? `data:${data.mime};base64,${data.data}` : null;
  return (
    <>
      <Stack.Screen options={{ title: String(path || '').split('/').pop() || 'File' }} />
      {loading && !data || (!data && error) ? <Page loading={loading} error={error} refresh={refresh} /> : image ? (
        <Page refresh={refresh}><Image source={{ uri: image }} style={styles.image} contentFit="contain" accessibilityLabel={String(path)} /></Page>
      ) : lines.length ? (
        <ScrollView ref={scroll} style={{ backgroundColor: colors.bg }} contentContainerStyle={styles.page}>
          <Text selectable style={[styles.path, { color: colors.muted }]}>{path}</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false}>
            <View>
              {lines.map((text, index) => (
                <View key={index} style={[styles.row, index + 1 === target && { backgroundColor: colors.warningBg }]}>
                  <Text style={[styles.number, { color: colors.borderStrong, width: width * 8 + 10 }]}>{index + 1}</Text>
                  <Text selectable style={[styles.code, { color: colors.textStrong }]}>{text || ' '}</Text>
                </View>
              ))}
            </View>
          </ScrollView>
          {data?.truncated || (data?.text || '').split('\n').length > MAX_LINES ? <Text style={[styles.path, { color: colors.muted, marginTop: 12 }]}>The rest of this file is on the computer.</Text> : null}
        </ScrollView>
      ) : <Page><Empty icon="doc" title={data?.kind === 'binary' ? 'Not a text file' : 'Empty file'} text={data?.kind === 'binary' ? 'Open it on the computer.' : undefined} /></Page>}
    </>
  );
}

const styles = StyleSheet.create({
  page: { paddingVertical: 12 },
  path: { fontFamily: mono, fontSize: 12, marginHorizontal: 16, marginBottom: 8 },
  row: { flexDirection: 'row', minHeight: LINE },
  number: { fontFamily: mono, fontSize: 12, lineHeight: LINE, textAlign: 'right', paddingRight: 10 },
  code: { fontFamily: mono, fontSize: 12.5, lineHeight: LINE, paddingRight: 16 },
  image: { width: '100%', aspectRatio: 1 },
});
