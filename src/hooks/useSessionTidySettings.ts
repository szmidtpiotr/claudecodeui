import { useCallback, useEffect, useState } from 'react';

import { api } from '../utils/api';
import {
  DEFAULT_SESSION_TIDY_SETTINGS,
  normalizeSessionTidySettings,
  type SessionTidySettings,
} from '../../shared/sessionTidy';

// Server-backed (GET/PUT /api/settings/session-tidy) because the server's
// archive job uses the same values. A module-level cache keeps every sidebar
// project and the settings screen in step within a tab; focus re-pulls so a
// change made on another device shows up here.

let cache: SessionTidySettings = DEFAULT_SESSION_TIDY_SETTINGS;
let loaded = false;
let loading = false;
const subscribers = new Set<() => void>();

function notify(): void {
  subscribers.forEach((fn) => fn());
}

async function loadFromServer(): Promise<void> {
  if (loading) return;
  loading = true;
  try {
    const res = await api.getSessionTidy();
    const data = await res.json();
    if (res.ok && data?.settings) {
      cache = normalizeSessionTidySettings(data.settings);
      loaded = true;
      notify();
    }
  } catch (err) {
    console.error('Failed to load session tidy settings:', err);
  } finally {
    loading = false;
  }
}

export function useSessionTidySettings() {
  const [, forceUpdate] = useState(0);
  const refresh = useCallback(() => forceUpdate((n) => n + 1), []);

  useEffect(() => {
    subscribers.add(refresh);
    if (!loaded) void loadFromServer();
    const onFocus = () => { void loadFromServer(); };
    window.addEventListener('focus', onFocus);
    return () => {
      subscribers.delete(refresh);
      window.removeEventListener('focus', onFocus);
    };
  }, [refresh]);

  /** Saves new values; resolves to how many sessions the server archived. */
  const save = useCallback(async (next: SessionTidySettings): Promise<number> => {
    const previous = cache;
    cache = normalizeSessionTidySettings(next); // optimistic
    notify();
    try {
      const res = await api.setSessionTidy(cache);
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      cache = normalizeSessionTidySettings(data.settings);
      notify();
      return Number(data.archived) || 0;
    } catch (err) {
      cache = previous;
      notify();
      throw err;
    }
  }, []);

  return { settings: cache, loaded, save };
}
