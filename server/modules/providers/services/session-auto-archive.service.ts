import { appConfigDb, sessionsDb } from '@/modules/database/index.js';
import { emitSessionMetadataChanged } from '@/modules/providers/services/session-events.js';
import type { LLMProvider } from '@/shared/types.js';

import {
  normalizeSessionTidySettings,
  type SessionTidySettings,
} from '../../../../shared/sessionTidy.js';

/** app_config key holding the sidebar tidy settings (global, all users). */
export const SESSION_TIDY_KEY = 'session_tidy';

/** Per-user pinned-session lists, written by the settings route. */
const PINNED_SESSIONS_PREFIX = 'pinned_sessions:';

/** First pass shortly after startup, then a few times a day. */
const FIRST_RUN_DELAY_MS = 5 * 60 * 1000;
const RUN_INTERVAL_MS = 6 * 60 * 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;

let firstRunTimer: ReturnType<typeof setTimeout> | null = null;
let intervalTimer: ReturnType<typeof setInterval> | null = null;
let runInFlight = false;

export function readSessionTidySettings(): SessionTidySettings {
  const raw = appConfigDb.get(SESSION_TIDY_KEY);
  if (!raw) return normalizeSessionTidySettings(undefined);
  try {
    return normalizeSessionTidySettings(JSON.parse(raw));
  } catch {
    return normalizeSessionTidySettings(undefined);
  }
}

export function writeSessionTidySettings(value: unknown): SessionTidySettings {
  const settings = normalizeSessionTidySettings(value);
  appConfigDb.set(SESSION_TIDY_KEY, JSON.stringify(settings));
  return settings;
}

function readAllPinnedSessionIds(): Set<string> {
  const pinned = new Set<string>();
  for (const raw of appConfigDb.listValuesByPrefix(PINNED_SESSIONS_PREFIX)) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        for (const id of parsed) if (typeof id === 'string') pinned.add(id);
      }
    } catch {
      // A corrupt list protects nothing; the other users' pins still count.
    }
  }
  return pinned;
}

export const sessionAutoArchiveService = {
  /**
   * Archives sessions with no activity for `archiveAfterDays`.
   *
   * Archiving only flips the database flag: transcripts stay on disk, so the
   * blog chronicle and memory tools still read them, and new activity in the
   * transcript brings the session back. Pinned sessions are never archived.
   */
  runOnce(now: number = Date.now()): { archived: number; skipped: boolean } {
    const { archiveAfterDays } = readSessionTidySettings();
    if (archiveAfterDays <= 0) {
      return { archived: 0, skipped: true };
    }

    const cutoffIso = new Date(now - archiveAfterDays * DAY_MS).toISOString();
    const archived = sessionsDb.archiveSessionsInactiveSince(cutoffIso, readAllPinnedSessionIds());

    if (archived.length > 0) {
      console.log('[Sessions] Auto-archived inactive sessions', {
        archived: archived.length,
        archiveAfterDays,
      });
      // One event is enough: the watcher broadcasts the whole project list.
      emitSessionMetadataChanged({
        sessionId: archived[0].session_id,
        provider: archived[0].provider as LLMProvider,
      });
    }

    return { archived: archived.length, skipped: false };
  },

  /** Starts the periodic pass. Timers are unreferenced and never overlap. */
  start(): void {
    if (firstRunTimer || intervalTimer) {
      return;
    }

    const tick = () => {
      if (runInFlight) return;
      runInFlight = true;
      try {
        sessionAutoArchiveService.runOnce();
      } catch (error: unknown) {
        console.warn('[Sessions] Auto-archive pass failed:', error);
      } finally {
        runInFlight = false;
      }
    };

    firstRunTimer = setTimeout(() => {
      firstRunTimer = null;
      tick();
    }, FIRST_RUN_DELAY_MS);
    firstRunTimer.unref?.();

    intervalTimer = setInterval(tick, RUN_INTERVAL_MS);
    intervalTimer.unref?.();
  },
};
