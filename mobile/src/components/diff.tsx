// A file's changes as Git shows them, a line at a time: added lines green, removed lines red, each part's header muted.
import { memo } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { mono, useColors } from '@/theme';

const MAX_LINES = 4000;

export const Diff = memo(function Diff({ diff, truncated }: { diff: string; truncated?: boolean }) {
  const colors = useColors();
  const all = String(diff || '').replace(/\r\n/g, '\n').split('\n');
  // Git's own header lines say what the screen already does.
  const lines = all.filter(line => !/^(diff --git|index |--- |\+\+\+ |new file mode|deleted file mode|similarity index|rename from|rename to)/.test(line));
  const shown = lines.slice(0, MAX_LINES);
  if (!shown.some(line => line.trim())) return <Text style={[styles.note, { color: colors.muted }]}>No line changes to show. The file may be binary, or only its permissions changed.</Text>;
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.scroll}>
      <View>
        {shown.map((line, index) => {
          const kind = line.startsWith('@@') ? 'hunk' : line.startsWith('+') ? 'add' : line.startsWith('-') ? 'remove' : 'same';
          return (
            <Text key={index} selectable
              style={[styles.line, {
                color: kind === 'hunk' ? colors.muted : kind === 'add' ? colors.success : kind === 'remove' ? colors.danger : colors.text,
                backgroundColor: kind === 'add' ? colors.successBg : kind === 'remove' ? colors.dangerBg : 'transparent',
              }, kind === 'hunk' && styles.hunk]}>
              {line || ' '}
            </Text>
          );
        })}
        {truncated || lines.length > MAX_LINES ? <Text style={[styles.note, { color: colors.muted }]}>The rest of this file’s changes are on the computer.</Text> : null}
      </View>
    </ScrollView>
  );
});

const styles = StyleSheet.create({
  scroll: { paddingVertical: 8 },
  line: { fontFamily: mono, fontSize: 12.5, lineHeight: 18, paddingHorizontal: 12, minWidth: '100%' },
  hunk: { marginTop: 8 },
  note: { fontSize: 14, lineHeight: 20, padding: 16 },
});
