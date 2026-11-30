'use dom';
// A terminal or the CLI tab, drawn by xterm.js, as on the computer. Output arrives as numbered pieces from the app, which
// reads them from the computer; what you type goes back to the app, which sends it only to a session you unlocked.
import '@xterm/xterm/css/xterm.css';
import { Terminal } from '@xterm/xterm';
import { useEffect, useRef } from 'react';

type Feed = { seq: number; data: string; reset: boolean };
type Theme = { background: string; foreground: string; cursor: string; selection: string; accent: string };

export default function TerminalView({ feed, cols, rows, fontSize, theme, typing, onInput }: {
  feed: Feed; cols: number; rows: number; fontSize: number; theme: Theme; typing: boolean;
  onInput: (data: string) => Promise<void>;
  dom?: import('expo/dom').DOMProps;
}) {
  const host = useRef<HTMLDivElement>(null), term = useRef<Terminal | null>(null), seen = useRef(0), typingRef = useRef(typing);
  typingRef.current = typing;
  useEffect(() => {
    const terminal = new Terminal({
      cols, rows, fontSize, fontFamily: 'Menlo, ui-monospace, monospace', lineHeight: 1.15, cursorBlink: true, scrollback: 5000, allowProposedApi: false,
      theme: { background: theme.background, foreground: theme.foreground, cursor: theme.cursor, selectionBackground: theme.selection },
    });
    terminal.open(host.current!);
    // Keys only go anywhere once the session is unlocked; until then the terminal is for watching.
    const typed = terminal.onData(data => { if (typingRef.current) onInput(data).catch(() => {}); });
    term.current = terminal;
    return () => { typed.dispose(); terminal.dispose(); term.current = null; };
    // The terminal is made once; its size and output change through the effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { term.current?.resize(Math.max(20, cols), Math.max(5, rows)); }, [cols, rows]);
  useEffect(() => {
    const terminal = term.current;
    if (!terminal || feed.seq === seen.current) return;
    seen.current = feed.seq;
    if (feed.reset) terminal.reset();
    if (feed.data) terminal.write(feed.data);
  }, [feed]);
  return (
    <div style={{ background: theme.background, width: '100vw', height: '100vh', overflow: 'auto', WebkitOverflowScrolling: 'touch', padding: 6, boxSizing: 'border-box' }}
      onClick={() => { if (typingRef.current) term.current?.focus(); }}>
      <div ref={host} />
    </div>
  );
}
