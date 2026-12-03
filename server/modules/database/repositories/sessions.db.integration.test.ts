import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection } from '@/modules/database/connection.js';
import { initializeDatabase } from '@/modules/database/init-db.js';
import { sessionsDb } from '@/modules/database/repositories/sessions.db.js';

async function withIsolatedDatabase(runTest: () => void | Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(tmpdir(), 'sessions-db-'));
  const databasePath = path.join(tempDirectory, 'auth.db');

  closeConnection();
  process.env.DATABASE_PATH = databasePath;
  await initializeDatabase();

  try {
    await runTest();
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) {
      delete process.env.DATABASE_PATH;
    } else {
      process.env.DATABASE_PATH = previousDatabasePath;
    }
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

test('session archive queries hide archived rows from active project views', async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createSession('session-active', 'claude', '/workspace/demo-project', 'Active Session');
    sessionsDb.createSession('session-archived', 'claude', '/workspace/demo-project', 'Archived Session');
    sessionsDb.updateSessionIsArchived('session-archived', true);

    const activeSessions = sessionsDb.getAllSessions();
    const archivedSessions = sessionsDb.getArchivedSessions();
    const activeProjectSessions = sessionsDb.getSessionsByProjectPath('/workspace/demo-project');
    const allProjectSessions = sessionsDb.getSessionsByProjectPathIncludingArchived('/workspace/demo-project');

    assert.deepEqual(activeSessions.map((session) => session.session_id), ['session-active']);
    assert.deepEqual(archivedSessions.map((session) => session.session_id), ['session-archived']);
    assert.deepEqual(activeProjectSessions.map((session) => session.session_id), ['session-active']);
    assert.deepEqual(
      allProjectSessions.map((session) => session.session_id).sort(),
      ['session-active', 'session-archived'],
    );
    assert.equal(sessionsDb.countSessionsByProjectPath('/workspace/demo-project'), 1);
  });
});

test('createSession reactivates archived rows when the session becomes active again', async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createSession('session-reused', 'claude', '/workspace/demo-project', 'First Name');
    sessionsDb.updateSessionIsArchived('session-reused', true);

    sessionsDb.createSession('session-reused', 'claude', '/workspace/demo-project', 'Updated Name');

    const activeSessions = sessionsDb.getAllSessions();
    const archivedSessions = sessionsDb.getArchivedSessions();
    const restoredSession = sessionsDb.getSessionById('session-reused');

    assert.equal(activeSessions.length, 1);
    assert.equal(activeSessions[0]?.session_id, 'session-reused');
    assert.equal(activeSessions[0]?.custom_name, 'Updated Name');
    assert.equal(archivedSessions.length, 0);
    assert.equal(restoredSession?.isArchived, 0);
  });
});

test('parent_session_id is stored, kept on re-sync and walked as ancestors', async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createSession('root', 'claude', '/workspace/demo-project', 'Root');
    sessionsDb.createSession('child', 'claude', '/workspace/demo-project', 'Child', undefined, undefined, null, 'user', 'root');
    sessionsDb.createSession('grandchild', 'claude', '/workspace/demo-project', 'Grandchild', undefined, undefined, null, 'user', 'child');

    // A later upsert without a parent (e.g. a rename-only scan) keeps the stored one.
    sessionsDb.createSession('child', 'claude', '/workspace/demo-project', 'Child renamed');

    assert.equal(sessionsDb.getSessionById('child')?.parent_session_id, 'root');
    assert.equal(sessionsDb.getSessionById('root')?.parent_session_id, null);
    assert.deepEqual(sessionsDb.getSessionAncestorIds('grandchild'), ['child', 'root']);
    assert.deepEqual(sessionsDb.getSessionAncestorIds('root'), []);
    assert.deepEqual(sessionsDb.getChildSessions('root').map((row) => row.session_id), ['child']);

    const page = sessionsDb.getSessionsByProjectPathPage('/workspace/demo-project', 10, 0);
    assert.equal(page.find((row) => row.session_id === 'grandchild')?.parent_session_id, 'child');
  });
});

test('self-references are dropped and cycles do not loop', async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createSession('self', 'claude', '/workspace/demo-project', 'Self', undefined, undefined, null, 'user', 'self');
    assert.equal(sessionsDb.getSessionById('self')?.parent_session_id, null);

    sessionsDb.createSession('a', 'claude', '/workspace/demo-project', 'A');
    sessionsDb.createSession('b', 'claude', '/workspace/demo-project', 'B');
    sessionsDb.setSessionParent('a', 'b');
    sessionsDb.setSessionParent('b', 'a');
    assert.deepEqual(sessionsDb.getSessionAncestorIds('a'), ['b']);
    assert.deepEqual(sessionsDb.getSessionAncestorIds('a', 1), ['b']);
  });
});

test('a re-sync with the same transcript time keeps an archived session archived', async () => {
  await withIsolatedDatabase(() => {
    const at = '2026-01-01T10:00:00.000Z';
    sessionsDb.createSession('s', 'claude', '/workspace/demo-project', 'S', at, at);
    sessionsDb.updateSessionIsArchived('s', true);

    sessionsDb.createSession('s', 'claude', '/workspace/demo-project', 'S', at, at);
    assert.equal(sessionsDb.getSessionById('s')?.isArchived, 1);

    sessionsDb.createSession('s', 'claude', '/workspace/demo-project', 'S', at, '2026-01-02T10:00:00.000Z');
    assert.equal(sessionsDb.getSessionById('s')?.isArchived, 0);
  });
});

test('archiveSessionsInactiveSince skips recent, pinned and parents of busy forks', async () => {
  await withIsolatedDatabase(() => {
    const old = '2026-01-01T00:00:00.000Z';
    const fresh = '2026-03-01T00:00:00.000Z';
    const cutoff = '2026-02-01T00:00:00.000Z';
    sessionsDb.createSession('old', 'claude', '/p', 'old', old, old);
    sessionsDb.createSession('recent', 'claude', '/p', 'recent', fresh, fresh);
    sessionsDb.createSession('pinned', 'claude', '/p', 'pinned', old, old);
    sessionsDb.createSession('parent', 'claude', '/p', 'parent', old, old);
    sessionsDb.createSession('fork', 'claude', '/p', 'fork', fresh, fresh, null, undefined, 'parent');
    sessionsDb.createSession('parent2', 'claude', '/p', 'parent2', old, old);
    sessionsDb.createSession('fork2', 'claude', '/p', 'fork2', old, old, null, undefined, 'parent2');

    const archived = sessionsDb.archiveSessionsInactiveSince(cutoff, new Set(['pinned']));
    assert.deepEqual(archived.map((row) => row.session_id).sort(), ['fork2', 'old', 'parent2']);
    assert.equal(sessionsDb.getSessionById('old')?.isArchived, 1);
    assert.equal(sessionsDb.getSessionById('old')?.updated_at, old);
    assert.equal(sessionsDb.getSessionById('parent')?.isArchived, 0);
    assert.equal(sessionsDb.getSessionById('pinned')?.isArchived, 0);

    assert.deepEqual(sessionsDb.archiveSessionsInactiveSince(cutoff, new Set(['pinned'])), []);
  });
});
