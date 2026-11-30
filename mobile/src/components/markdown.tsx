// A reply's Markdown, read by the phone page's own parser (public/phone-logic.js) and drawn with native text. Only
// http(s) links open, in the browser. Nothing in a reply is run or shown as HTML.
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { memo, useState } from 'react';
import { Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { L, type Span } from '@/relay/logic';
import { mono, useColors } from '@/theme';

function Spans({ text, style }: { text: string; style?: object }) {
  const colors = useColors();
  return (
    <Text style={[styles.text, { color: colors.text }, style]} selectable>
      {L.spans(text).map((span: Span, index: number) => {
        if (span.type === 'code') return <Text key={index} style={[styles.inlineCode, { backgroundColor: colors.dark ? colors.strong : colors.panel, color: colors.textStrong }]}>{span.text}</Text>;
        if (span.type === 'bold') return <Text key={index} style={{ fontWeight: '700', color: colors.textStrong }}>{span.text}</Text>;
        if (span.type === 'italic') return <Text key={index} style={{ fontStyle: 'italic' }}>{span.text}</Text>;
        if (span.type === 'link') return <Text key={index} style={{ color: colors.accent }} accessibilityRole="link" onPress={() => Linking.openURL(span.href!)}>{span.text}</Text>;
        return span.text;
      })}
    </Text>
  );
}

function CodeBlock({ text, language }: { text: string; language: string }) {
  const colors = useColors();
  const [copied, setCopied] = useState(false);
  return (
    <View style={[styles.code, { backgroundColor: colors.panel, borderColor: colors.border }]}>
      <View style={styles.codeHead}>
        <Text style={[styles.codeLanguage, { color: colors.muted }]}>{language || 'code'}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Copy code" hitSlop={10}
          onPress={() => { Clipboard.setStringAsync(text); Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {}); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>
          <Text style={[styles.codeLanguage, { color: copied ? colors.success : colors.accent }]}>{copied ? 'Copied' : 'Copy'}</Text>
        </Pressable>
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false}>
        <Text selectable style={[styles.codeText, { color: colors.textStrong }]}>{text}</Text>
      </ScrollView>
    </View>
  );
}

// A workspace image's Markdown is left out, since the image shows under the reply (components/images.tsx), and a link to a
// file reads as its label. Web links stay links.
const tidy = (text: string) => String(text || '')
  .replace(/!\[[^\]]*\]\((?!https?:)[^)\s]+\.(?:png|jpe?g|gif|webp)(?:\s+"[^"]*")?\)/gi, '')
  .replace(/(^|[^!])\[([^\]\n]+)\]\((?!https?:)[^)\s]+\)/g, (_, before, label) => `${before}\`${label}\``);

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  const colors = useColors();
  return (
    <View style={styles.blocks}>
      {L.blocks(tidy(text)).map((block, index) => {
        switch (block.type) {
          case 'code': return <CodeBlock key={index} text={block.text} language={block.language} />;
          case 'heading': return <Spans key={index} text={block.text} style={[styles.heading, { color: colors.textStrong, fontSize: block.level <= 2 ? 19 : 17 }]} />;
          case 'rule': return <View key={index} style={[styles.rule, { backgroundColor: colors.border }]} />;
          case 'quote': return <View key={index} style={[styles.quote, { borderLeftColor: colors.borderStrong }]}><Spans text={block.text} style={{ color: colors.muted }} /></View>;
          case 'list': return (
            <View key={index} style={styles.list}>
              {block.items.map((item, at) => (
                <View key={at} style={styles.item}>
                  <Text style={[styles.text, styles.marker, { color: colors.muted }]}>{block.ordered ? `${at + 1}.` : '•'}</Text>
                  <Spans text={item} style={styles.itemText} />
                </View>
              ))}
            </View>
          );
          case 'table': return (
            <ScrollView key={index} horizontal showsHorizontalScrollIndicator={false}>
              <View style={[styles.table, { borderColor: colors.border }]}>
                {[block.head, ...block.rows].map((row, at) => (
                  <View key={at} style={[styles.tableRow, at > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border }, at === 0 && { backgroundColor: colors.panel }]}>
                    {row.map((cell, column) => <View key={column} style={styles.cell}><Spans text={cell} style={[styles.cellText, at === 0 && { fontWeight: '600', color: colors.textStrong }]} /></View>)}
                  </View>
                ))}
              </View>
            </ScrollView>
          );
          default: return <Spans key={index} text={block.text} />;
        }
      })}
    </View>
  );
});

const styles = StyleSheet.create({
  blocks: { gap: 10 },
  text: { fontSize: 16, lineHeight: 23 },
  heading: { fontWeight: '700', lineHeight: 25, marginTop: 4 },
  inlineCode: { fontFamily: mono, fontSize: 14 },
  code: { borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, paddingBottom: 10, overflow: 'hidden' },
  codeHead: { flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 12, paddingTop: 8, paddingBottom: 6 },
  codeLanguage: { fontSize: 12, fontWeight: '600' },
  codeText: { fontFamily: mono, fontSize: 13, lineHeight: 19, paddingHorizontal: 12 },
  rule: { height: StyleSheet.hairlineWidth, marginVertical: 4 },
  quote: { borderLeftWidth: 3, paddingLeft: 12 },
  list: { gap: 5 },
  item: { flexDirection: 'row', gap: 8 },
  marker: { minWidth: 16 },
  itemText: { flex: 1 },
  table: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 8, overflow: 'hidden' },
  tableRow: { flexDirection: 'row' },
  cell: { width: 150, paddingHorizontal: 10, paddingVertical: 8 },
  cellText: { fontSize: 14, lineHeight: 19 },
});
