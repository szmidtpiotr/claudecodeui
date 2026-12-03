import { getConnection } from '@/modules/database/connection.js';
import { projectsDb } from '@/modules/database/repositories/projects.db.js';
import { normalizeProjectPath } from '@/shared/utils.js';

/**
 * Provenance of a session's `custom_name`.
 *
 * Only `derived` titles (first user message, provider metadata) may be
 * replaced automatically; `user` and `ai` titles are kept as-is.
 */
export type SessionNameSource = 'user' | 'ai' | 'derived';

type SessionRow = {
  session_id: string;
  provider: string;
  provider_session_id?: string | null;
  project_path: string | null;
  jsonl_path: string | null;
  custom_name: string | null;
  name_source: SessionNameSource | null;
  parent_session_id?: string | null;
  isArchived: number;
  created_at: string;
  updated_at: string;
};

type SessionMetadataLookupRow = Pick<
  SessionRow,
  | 'session_id'
  | 'provider'
  | 'project_path'
  | 'jsonl_path'
  | 'custom_name'
  | 'name_source'
  | 'parent_session_id'
  | 'isArchived'
  | 'created_at'
  | 'updated_at'
> & { provider_session_id?: string | null };

type RecentSessionsPage = {
  sessions: SessionRow[];
  total: number;
};

function normalizeTimestamp(value?: string): string | null {
  if (!value) return null;

  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return null;
  }

  return parsed.toISOString();
}

function normalizeProjectPathForProvider(provider: string, projectPath: string): string {
  void provider;
  return normalizeProjectPath(projectPath);
}

export const sessionsDb = {
  createSession(
    sessionId: string,
    provider: string,
    projectPath: string,
    customName?: string,
    createdAt?: string,
    updatedAt?: string,
    jsonlPath?: string | null,
    nameSource?: SessionNameSource,
    parentSessionId?: string | null
  ): string {
    const db = getConnection();
    const createdAtValue = normalizeTimestamp(createdAt);
    const updatedAtValue = normalizeTimestamp(updatedAt);
    const normalizedProjectPath = normalizeProjectPathForProvider(provider, projectPath);

    // First, ensure the project path is recorded in the projects table,
    // since it's a foreign key in the sessions table.
    projectsDb.createProjectPath(normalizedProjectPath);

    db.prepare(
      `INSERT INTO sessions (session_id, provider, custom_name, name_source, project_path, jsonl_path, parent_session_id, isArchived, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, COALESCE(?, CURRENT_TIMESTAMP), COALESCE(?, CURRENT_TIMESTAMP))
       ON CONFLICT(session_id) DO UPDATE SET
         provider = excluded.provider,
         updated_at = excluded.updated_at,
         project_path = excluded.project_path,
         jsonl_path = excluded.jsonl_path,
         -- Only new activity brings an archived session back. A re-sync that
         -- carries the same transcript time (a watcher re-firing, a metadata
         -- touch) must not undo a manual or automatic archive.
         isArchived = CASE
           WHEN ? IS NULL OR sessions.updated_at IS NULL OR ? > sessions.updated_at THEN 0
           ELSE sessions.isArchived
         END,
         custom_name = COALESCE(excluded.custom_name, sessions.custom_name),
         name_source = COALESCE(excluded.name_source, sessions.name_source),
         parent_session_id = COALESCE(excluded.parent_session_id, sessions.parent_session_id)`
    ).run(
      sessionId,
      provider,
      customName ?? null,
      nameSource ?? null,
      normalizedProjectPath,
      jsonlPath ?? null,
      parentSessionId && parentSessionId !== sessionId ? parentSessionId : null,
      createdAtValue,
      updatedAtValue,
      updatedAtValue,
      updatedAtValue
    );

    return sessionId;
  },

  /**
   * Re-points one session row at another project.
   *
   * Both the owning project and the transcript location move together: the
   * synchronizer rebuilds `project_path` from the `cwd` recorded inside the
   * JSONL file, so a caller that changes this row without also rewriting and
   * relocating the transcript would see the move reverted on the next scan.
   *
   * `updated_at` is deliberately left untouched so moving a session does not
   * reorder the activity-sorted sidebar feed.
   */
  updateSessionProject(sessionId: string, projectPath: string, jsonlPath: string): boolean {
    const db = getConnection();
    const normalizedProjectPath = normalizeProjectPath(projectPath);

    // The project row is a foreign key target, so it has to exist first.
    projectsDb.createProjectPath(normalizedProjectPath);

    return (
      db
        .prepare(
          `UPDATE sessions
           SET project_path = ?, jsonl_path = ?
           WHERE session_id = ?`
        )
        .run(normalizedProjectPath, jsonlPath, sessionId).changes > 0
    );
  },

  updateSessionCustomName(
    sessionId: string,
    customName: string,
    nameSource: SessionNameSource = 'user'
  ): void {
    const db = getConnection();
    db.prepare(
      `UPDATE sessions
       SET custom_name = ?, name_source = ?
       WHERE session_id = ?`
    ).run(customName, nameSource, sessionId);
  },

  /**
   * Records the session a derived (forked) session came from. A self-reference
   * is ignored so a malformed marker cannot create a one-node cycle.
   */
  setSessionParent(sessionId: string, parentSessionId: string | null): void {
    const db = getConnection();
    const parent = parentSessionId && parentSessionId !== sessionId ? parentSessionId : null;
    db.prepare(
      `UPDATE sessions
       SET parent_session_id = ?
       WHERE session_id = ?`
    ).run(parent, sessionId);
  },

  /**
   * Walks the parent chain upwards and returns the ancestor ids, nearest first.
   *
   * The walk stops at a missing row, at `maxDepth`, or when it meets an id it
   * has already seen, so corrupt data with a cycle cannot loop forever.
   */
  getSessionAncestorIds(sessionId: string, maxDepth = 32): string[] {
    const db = getConnection();
    const statement = db.prepare('SELECT parent_session_id FROM sessions WHERE session_id = ?');
    const ancestors: string[] = [];
    const seen = new Set<string>([sessionId]);
    let current = sessionId;

    while (ancestors.length < maxDepth) {
      const row = statement.get(current) as { parent_session_id: string | null } | undefined;
      const parent = row?.parent_session_id ?? null;
      if (!parent || seen.has(parent)) {
        break;
      }
      ancestors.push(parent);
      seen.add(parent);
      current = parent;
    }

    return ancestors;
  },

  /** Direct derived sessions of one session, oldest first. */
  getChildSessions(parentSessionId: string): SessionRow[] {
    const db = getConnection();
    return db
      .prepare(
        `SELECT session_id, provider, provider_session_id, project_path, jsonl_path, custom_name, name_source, parent_session_id, isArchived, created_at, updated_at
         FROM sessions
         WHERE parent_session_id = ?
         ORDER BY datetime(created_at) ASC, session_id ASC`
      )
      .all(parentSessionId) as SessionRow[];
  },

  /**
   * Returns the oldest-activity-first batch of sessions whose title is still
   * machine-derived, so a title generator can work through the backlog without
   * ever touching a name the user or a previous generation run set.
   *
   * Only providers that keep a readable transcript on disk are considered.
   */
  getSessionsNeedingGeneratedTitle(limit: number): SessionRow[] {
    const db = getConnection();
    return db
      .prepare(
        `SELECT session_id, provider, provider_session_id, project_path, jsonl_path, custom_name, name_source, parent_session_id, isArchived, created_at, updated_at
         FROM sessions
         WHERE isArchived = 0
           AND (name_source IS NULL OR name_source = 'derived')
           AND jsonl_path IS NOT NULL
         ORDER BY datetime(COALESCE(updated_at, created_at)) DESC, session_id DESC
         LIMIT ?`
      )
      .all(limit) as SessionRow[];
  },

  getSessionById(sessionId: string): SessionMetadataLookupRow | null {
    const db = getConnection();
    const row = db
      .prepare(
        `SELECT session_id, provider, project_path, jsonl_path, custom_name, name_source, parent_session_id, isArchived, created_at, updated_at, provider_session_id
         FROM sessions
         WHERE session_id = ?
         ORDER BY updated_at DESC
         LIMIT 1`
      )
      .get(sessionId) as SessionMetadataLookupRow | undefined;

    return row ?? null;
  },

  getAllSessions(): SessionRow[] {
    const db = getConnection();
    return db
      .prepare(
        `SELECT session_id, provider, provider_session_id, project_path, jsonl_path, custom_name, name_source, parent_session_id, isArchived, created_at, updated_at
         FROM sessions
         WHERE isArchived = 0`
      )
      .all() as SessionRow[];
  },

  /**
   * Returns one globally ordered page of visible conversations.
   *
   * Pagination happens after archived sessions and sessions belonging to an
   * archived project have been excluded. This keeps the sidebar feed complete
   * and correctly ordered across projects instead of flattening only the
   * per-project slices already loaded by the client.
   */
  getRecentSessionsPage(limit: number, offset: number): RecentSessionsPage {
    const db = getConnection();
    const visibilityClause = `
      sessions.isArchived = 0
      AND (projects.isArchived IS NULL OR projects.isArchived = 0)
    `;
    const rows = db
      .prepare(
        `SELECT sessions.*
         FROM sessions
         LEFT JOIN projects ON projects.project_path = sessions.project_path
         WHERE ${visibilityClause}
         ORDER BY julianday(COALESCE(sessions.updated_at, sessions.created_at)) DESC,
                  sessions.session_id DESC
         LIMIT ? OFFSET ?`
      )
      .all(limit, offset) as SessionRow[];
    const countRow = db
      .prepare(
        `SELECT COUNT(*) AS count
         FROM sessions
         LEFT JOIN projects ON projects.project_path = sessions.project_path
         WHERE ${visibilityClause}`
      )
      .get() as { count: number } | undefined;

    return {
      sessions: rows,
      total: Number(countRow?.count ?? 0),
    };
  },

  /**
   * Archived rows are intentionally queried separately so the caller can render
   * them in a dedicated view without reintroducing them into active session lists.
   */
  getArchivedSessions(): SessionRow[] {
    const db = getConnection();
    return db
      .prepare(
        `SELECT session_id, provider, project_path, jsonl_path, custom_name, name_source, parent_session_id, isArchived, created_at, updated_at
         FROM sessions
         WHERE isArchived = 1
         ORDER BY datetime(COALESCE(updated_at, created_at)) DESC, session_id DESC`
      )
      .all() as SessionRow[];
  },

  getSessionsByProjectPath(projectPath: string): SessionRow[] {
    const db = getConnection();
    const normalizedProjectPath = normalizeProjectPath(projectPath);
    return db
      .prepare(
        `SELECT session_id, provider, project_path, jsonl_path, custom_name, name_source, parent_session_id, isArchived, created_at, updated_at
         FROM sessions
         WHERE project_path = ?
           AND isArchived = 0`
      )
      .all(normalizedProjectPath) as SessionRow[];
  },

  /**
   * Permanent project deletion must see every session row for the path,
   * including archived ones, so their transcript files can be cleaned up.
   */
  getSessionsByProjectPathIncludingArchived(projectPath: string): SessionRow[] {
    const db = getConnection();
    const normalizedProjectPath = normalizeProjectPath(projectPath);
    return db
      .prepare(
        `SELECT session_id, provider, project_path, jsonl_path, custom_name, name_source, parent_session_id, isArchived, created_at, updated_at
         FROM sessions
         WHERE project_path = ?`
      )
      .all(normalizedProjectPath) as SessionRow[];
  },

  getSessionsByProjectPathPage(projectPath: string, limit: number, offset: number): SessionRow[] {
    const db = getConnection();
    const normalizedProjectPath = normalizeProjectPath(projectPath);
    return db
      .prepare(
        `SELECT session_id, provider, project_path, jsonl_path, custom_name, name_source, parent_session_id, isArchived, created_at, updated_at
         FROM sessions
         WHERE project_path = ?
           AND isArchived = 0
         ORDER BY datetime(COALESCE(updated_at, created_at)) DESC, session_id DESC
         LIMIT ? OFFSET ?`
      )
      .all(normalizedProjectPath, limit, offset) as SessionRow[];
  },

  countSessionsByProjectPath(projectPath: string): number {
    const db = getConnection();
    const normalizedProjectPath = normalizeProjectPath(projectPath);
    const row = db
      .prepare(
        `SELECT COUNT(*) AS count
         FROM sessions
         WHERE project_path = ?
           AND isArchived = 0`
      )
      .get(normalizedProjectPath) as { count: number } | undefined;

    return Number(row?.count ?? 0);
  },

  deleteSessionsByProjectPath(projectPath: string): void {
    const db = getConnection();
    const normalizedProjectPath = normalizeProjectPath(projectPath);
    db.prepare(`DELETE FROM sessions WHERE project_path = ?`).run(normalizedProjectPath);
  },

  getSessionName(sessionId: string, provider: string): string | null {
    const db = getConnection();
    const row = db
      .prepare(
        `SELECT custom_name
         FROM sessions
         WHERE session_id = ? AND provider = ?`
      )
      .get(sessionId, provider) as { custom_name: string | null } | undefined;

    return row?.custom_name ?? null;
  },

  /**
   * Soft-delete and restore both use the same flag update so callers keep the
   * row, metadata, and file path intact while toggling visibility.
   */
  updateSessionIsArchived(sessionId: string, isArchived: boolean): void {
    const db = getConnection();
    db.prepare(
      `UPDATE sessions
       SET isArchived = ?
       WHERE session_id = ?`
    ).run(isArchived ? 1 : 0, sessionId);
  },

  /**
   * Archives every active session last updated before `cutoffIso`.
   *
   * Only the `isArchived` flag changes: transcripts stay on disk and
   * `updated_at` is left alone, so new activity still restores the row through
   * `createSession`. A session is skipped when it is in `keepIds` (pinned) or
   * when one of its derived sessions is still active and recent, so a busy
   * fork is never cut off from its parent.
   *
   * Returns the archived rows so the caller can log and broadcast them.
   */
  archiveSessionsInactiveSince(
    cutoffIso: string,
    keepIds: ReadonlySet<string> = new Set(),
  ): { session_id: string; provider: string }[] {
    const db = getConnection();
    const candidates = db
      .prepare(
        `SELECT s.session_id, s.provider
         FROM sessions s
         WHERE s.isArchived = 0
           AND s.updated_at IS NOT NULL
           AND s.updated_at < ?
           AND NOT EXISTS (
             SELECT 1 FROM sessions child
             WHERE child.parent_session_id = s.session_id
               AND child.isArchived = 0
               AND (child.updated_at IS NULL OR child.updated_at >= ?)
           )`
      )
      .all(cutoffIso, cutoffIso) as { session_id: string; provider: string }[];

    const toArchive = candidates.filter((row) => !keepIds.has(row.session_id));
    if (toArchive.length === 0) {
      return [];
    }

    const update = db.prepare('UPDATE sessions SET isArchived = 1 WHERE session_id = ? AND isArchived = 0');
    db.transaction((rows: { session_id: string }[]) => {
      for (const row of rows) update.run(row.session_id);
    })(toArchive);

    return toArchive;
  },

  deleteSessionById(sessionId: string): boolean {
    const db = getConnection();
    return db.prepare('DELETE FROM sessions WHERE session_id = ?').run(sessionId).changes > 0;
  },

  /**
   * Lists every indexed session together with the transcript it was built from.
   *
   * The prune pass uses this to find rows whose provider artifact no longer
   * exists, which is what happens when the CLI's own retention window deletes
   * an old transcript: the row survives and the UI keeps offering a thread
   * that opens empty.
   */
  listSessionTranscriptRefs(): Array<{
    session_id: string;
    provider: string;
    jsonl_path: string | null;
    updated_at: string | null;
  }> {
    const db = getConnection();
    return db
      .prepare(
        `SELECT session_id, provider, jsonl_path, updated_at
         FROM sessions`
      )
      .all() as Array<{
        session_id: string;
        provider: string;
        jsonl_path: string | null;
        updated_at: string | null;
      }>;
  },

  /**
   * Drops every session row indexed from one transcript path.
   *
   * A path is deleted rather than matched per session because some providers
   * keep many sessions inside a single artifact file (opencode's SQLite file),
   * so losing that file invalidates all of them at once.
   */
  deleteSessionsByJsonlPath(jsonlPath: string): string[] {
    const db = getConnection();
    const rows = db
      .prepare('SELECT session_id FROM sessions WHERE jsonl_path = ?')
      .all(jsonlPath) as Array<{ session_id: string }>;

    if (rows.length === 0) {
      return [];
    }

    db.prepare('DELETE FROM sessions WHERE jsonl_path = ?').run(jsonlPath);
    return rows.map((row) => row.session_id);
  },

  /**
   * Deletes the given session rows in one transaction.
   *
   * Ids are chunked because SQLite caps the number of bound parameters per
   * statement, and a prune of a long-neglected index can span thousands of rows.
   */
  deleteSessionsByIds(sessionIds: string[]): number {
    if (sessionIds.length === 0) {
      return 0;
    }

    const db = getConnection();
    const chunkSize = 500;
    let deleted = 0;

    const run = db.transaction((ids: string[]) => {
      for (let index = 0; index < ids.length; index += chunkSize) {
        const chunk = ids.slice(index, index + chunkSize);
        const placeholders = chunk.map(() => '?').join(', ');
        deleted += db
          .prepare(`DELETE FROM sessions WHERE session_id IN (${placeholders})`)
          .run(...chunk).changes;
      }
    });

    run(sessionIds);
    return deleted;
  },
};
