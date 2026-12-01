// Loads something from the computer and loads it again when the computer says something changed, at most once a second,
// since each request is a relay round trip.
//
// Every request goes through one mailbox, one at a time (relay/connection.ts), so what loads matters more than how fast:
// - Only the screen in front reloads on updates. A tab or a page under this one used to reload on every update too, and
//   while an agent worked those reloads queued up in front of the screen you were on and of what you sent.
// - What a screen showed is kept for this app session, by key. Opening it again shows that at once, and it's replaced
//   when the computer answers, instead of starting from a spinner every time.
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert } from 'react-native';

import { relay } from '@/relay/connection';

const KEEP = 60; // Screens' last data kept, the oldest dropped first.
const kept = new Map<string, unknown>();
export function remember(key: string, value: unknown) {
  kept.delete(key); kept.set(key, value);
  while (kept.size > KEEP) kept.delete(kept.keys().next().value!);
}
export const recall = <T>(key: string) => kept.get(key) as T | undefined;
// A new pairing or the demo shows another computer's workspaces under the same keys.
relay.subscribe(state => { if (state.phase !== 'active') kept.clear(); });

// every: the least time between reloads on updates, for a screen that asks once per workspace.
export function useLoad<T>(load: () => Promise<T>, key: string, { live = true, every = 1000 }: { live?: boolean; every?: number } = {}) {
  const [data, setData] = useState<T | null>(() => recall<T>(key) ?? null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(() => !kept.has(key));
  const current = useRef(key), busy = useRef(false), again = useRef(false), focused = useRef(false), loadedAt = useRef(0);
  current.current = key;
  const refresh = useCallback(async () => {
    if (busy.current) { again.current = true; return; }
    busy.current = true; loadedAt.current = Date.now();
    const asked = key;
    try { const value = await load(); if (current.current === asked) { setData(value); setError(''); } remember(asked, value); }
    catch (failure: any) { if (current.current === asked) setError(failure?.message || 'Couldn’t load this.'); }
    finally {
      busy.current = false;
      if (current.current === asked) setLoading(false);
      if (again.current) { again.current = false; refresh(); }
    }
    // The key names what's loaded; load itself changes on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; } // The state above already started from what was kept.
    const saved = recall<T>(key);
    setData(saved ?? null); setLoading(saved === undefined); setError('');
  }, [key]);
  // A screen coming back to the front loads again, since updates were skipped while it was behind another one.
  useFocusEffect(useCallback(() => { focused.current = true; refresh(); return () => { focused.current = false; }; }, [refresh]));
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    // Everything in front loads again when the connection comes back; live things also on each update.
    const off = relay.onEvent(type => {
      if (!(type === 'ready' || (live && type === 'update'))) return;
      if (!focused.current) return;
      if (!timer) timer = setTimeout(() => { timer = null; refresh(); }, type === 'ready' ? 200 : Math.max(1000, every - (Date.now() - loadedAt.current)));
    });
    return () => { off(); if (timer) clearTimeout(timer); };
  }, [live, every, refresh]);
  // A screen's own setData (after an action) is what it shows now, so it's what it opens with next time too.
  const set = useCallback((value: T | null | ((previous: T | null) => T | null)) => {
    setData(previous => { const next = typeof value === 'function' ? (value as (previous: T | null) => T | null)(previous) : value; if (next !== null) remember(key, next); return next; });
  }, [key]);
  return { data, error, loading, refresh, setData: set };
}

// Runs an action, says why if it didn't work, and refreshes what's shown either way.
export async function act<T>(work: () => Promise<T>, after?: () => unknown, failedTitle = 'Not done'): Promise<T | null> {
  try { return await work(); }
  catch (failure: any) { Alert.alert(failedTitle, failure?.message || 'Try again.'); return null; }
  finally { await after?.(); }
}
