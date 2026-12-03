/**
 * Splits a project's session tree into the rows shown straight away and the
 * rows folded under "Older sessions".
 *
 * Shared by the client (rendering) and the server test runner (tests), so it
 * stays a dependency-free pure function.
 *
 * Rules:
 * - A whole family (top-level session plus its derived sessions) moves
 *   together, so an active fork never ends up hidden under its parent or left
 *   orphaned above it.
 * - A family stays visible when any member was active within the threshold,
 *   or any member is in `keepVisibleIds` (pinned, running, needing attention,
 *   open on screen).
 * - The newest `minVisibleFamilies` families always stay visible, so a project
 *   left alone for a week still shows its latest work instead of only a fold.
 * - `hideAfterMs <= 0` turns hiding off: every row is visible.
 * - Row order is kept within each group.
 */

/** Settings shared by the sidebar, the settings screen and the server job. */
export type SessionTidySettings = {
  /** Hours without activity before a session folds under "Older"; 0 = never. */
  hideAfterHours: number;
  /** Days without activity before the server archives a session; 0 = never. */
  archiveAfterDays: number;
};

export const DEFAULT_SESSION_TIDY_SETTINGS: SessionTidySettings = {
  hideAfterHours: 72,
  archiveAfterDays: 30,
};

export const MAX_HIDE_AFTER_HOURS = 24 * 365;
export const MAX_ARCHIVE_AFTER_DAYS = 3650;

/** Families kept visible regardless of age. */
export const MIN_VISIBLE_FAMILIES = 3;

function clampWhole(value: unknown, max: number, fallback: number): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(0, Math.round(parsed)), max);
}

/** Coerces stored or user-entered values into valid settings. */
export function normalizeSessionTidySettings(value: unknown): SessionTidySettings {
  const source = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  return {
    hideAfterHours: clampWhole(source.hideAfterHours, MAX_HIDE_AFTER_HOURS, DEFAULT_SESSION_TIDY_SETTINGS.hideAfterHours),
    archiveAfterDays: clampWhole(source.archiveAfterDays, MAX_ARCHIVE_AFTER_DAYS, DEFAULT_SESSION_TIDY_SETTINGS.archiveAfterDays),
  };
}

export type TidyRowInput = {
  session: { id: string };
  depth: number;
};

export type SessionTidySplit<R> = {
  visibleRows: R[];
  olderRows: R[];
  /** Number of sessions (rows) folded under "Older". */
  olderSessionCount: number;
};

type SplitOptions<R extends TidyRowInput> = {
  hideAfterMs: number;
  now: number;
  /** Last activity of a row in epoch ms, or null when unknown. */
  activityOf: (row: R) => number | null;
  keepVisibleIds: ReadonlySet<string>;
  minVisibleFamilies?: number;
};

export function splitInactiveFamilies<R extends TidyRowInput>(
  rows: R[],
  options: SplitOptions<R>,
): SessionTidySplit<R> {
  if (!(options.hideAfterMs > 0)) {
    return { visibleRows: rows, olderRows: [], olderSessionCount: 0 };
  }

  // Rows come depth-first, so a family runs from a depth-0 row to the next one.
  const families: R[][] = [];
  for (const row of rows) {
    if (row.depth === 0 || families.length === 0) families.push([row]);
    else families[families.length - 1].push(row);
  }

  const cutoff = options.now - options.hideAfterMs;
  const minVisible = options.minVisibleFamilies ?? MIN_VISIBLE_FAMILIES;
  const visibleRows: R[] = [];
  const olderRows: R[] = [];

  families.forEach((family, index) => {
    const keep =
      index < minVisible ||
      family.some((row) => {
        if (options.keepVisibleIds.has(row.session.id)) return true;
        const activity = options.activityOf(row);
        // Unknown age is treated as recent: hiding it would lose it silently.
        return activity === null || activity >= cutoff;
      });
    (keep ? visibleRows : olderRows).push(...family);
  });

  return { visibleRows, olderRows, olderSessionCount: olderRows.length };
}

/** Parses an ISO-ish timestamp into epoch ms, or null. */
export function parseActivityTime(value: unknown): number | null {
  if (typeof value !== 'string' || !value) return null;
  const parsed = new Date(value).getTime();
  return Number.isNaN(parsed) ? null : parsed;
}
