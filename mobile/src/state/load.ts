// Loads something from the computer and loads it again when the computer says something changed, at most once a second,
// since each request is a relay round trip.
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert } from 'react-native';

import { relay } from '@/relay/connection';

export function useLoad<T>(load: () => Promise<T>, key: string, { live = true }: { live?: boolean } = {}) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const current = useRef(key), busy = useRef(false), again = useRef(false);
  current.current = key;
  const refresh = useCallback(async () => {
    if (busy.current) { again.current = true; return; }
    busy.current = true;
    const asked = key;
    try { const value = await load(); if (current.current === asked) { setData(value); setError(''); } }
    catch (failure: any) { if (current.current === asked) setError(failure?.message || 'Couldn’t load this.'); }
    finally {
      busy.current = false;
      if (current.current === asked) setLoading(false);
      if (again.current) { again.current = false; refresh(); }
    }
    // The key names what's loaded; load itself changes on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  useEffect(() => { setData(null); setLoading(true); setError(''); }, [key]);
  useFocusEffect(useCallback(() => { refresh(); }, [refresh]));
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    // Everything loads again when the connection comes back; live things also on each update.
    const off = relay.onEvent(type => { if ((type === 'ready' || (live && type === 'update')) && !timer) timer = setTimeout(() => { timer = null; refresh(); }, type === 'ready' ? 200 : 1000); });
    return () => { off(); if (timer) clearTimeout(timer); };
  }, [live, refresh]);
  return { data, error, loading, refresh, setData };
}

// Runs an action, says why if it didn't work, and refreshes what's shown either way.
export async function act<T>(work: () => Promise<T>, after?: () => unknown, failedTitle = 'Not done'): Promise<T | null> {
  try { return await work(); }
  catch (failure: any) { Alert.alert(failedTitle, failure?.message || 'Try again.'); return null; }
  finally { await after?.(); }
}
