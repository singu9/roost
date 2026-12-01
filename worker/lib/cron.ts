// ─────────────────────────────────────────────────────────────────────────────
// cron.ts — Scheduled cleanup tasks
// ─────────────────────────────────────────────────────────────────────────────

import type { Env } from '../lib/auth';

export async function runCleanup(env: Env): Promise<void> {
  const now = Date.now();
  const db = env.DB;

  try {
    // 1. Delete expired sessions
    const deletedSessions = await db.prepare(
      'DELETE FROM sessions WHERE expires_at < ?1'
    ).bind(now).run();
    if ((deletedSessions.meta.changes ?? 0) > 0) {
      console.log(`[cron] Deleted ${deletedSessions.meta.changes} expired sessions`);
    }

    // 2. Purge soft-deleted notes past purge_at
    const purgedNotes = await db.prepare(
      'DELETE FROM notes WHERE deleted_at IS NOT NULL AND purge_at < ?1'
    ).bind(now).run();
    if ((purgedNotes.meta.changes ?? 0) > 0) {
      console.log(`[cron] Purged ${purgedNotes.meta.changes} notes`);
    }

    // 3. Clean up old note versions (keep last 50 per note)
    await db.prepare(`
      DELETE FROM note_versions
      WHERE id NOT IN (
        SELECT id FROM note_versions nv
        WHERE nv.note_id = note_versions.note_id
        ORDER BY version DESC LIMIT 50
      )
    `).run();

    // 4. Clean up orphaned chunks (nodes that no longer exist)
    await db.prepare(`
      DELETE FROM chunks
      WHERE node_id NOT IN (SELECT id FROM nodes)
    `).run();

    // 5. Clean up orphaned folder entries (folders with no nodes and no children)
    await db.prepare(`
      DELETE FROM folders
      WHERE id NOT IN (SELECT DISTINCT folder_id FROM nodes WHERE folder_id IS NOT NULL)
        AND id NOT IN (SELECT DISTINCT parent_id FROM folders WHERE parent_id IS NOT NULL)
    `).run();

  } catch (err) {
    console.error('[cron] Cleanup failed:', err);
  }
}