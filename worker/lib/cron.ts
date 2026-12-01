// ─────────────────────────────────────────────────────────────────────────────
// cron.ts — Scheduled cleanup tasks (runs against both databases)
// ─────────────────────────────────────────────────────────────────────────────

import type { Env } from '../lib/auth';
import { DriveStore } from './drive';

export async function runCleanup(env: Env): Promise<void> {
  const now = Date.now();
  const db = env.DB;

  try {
    // ── roost-notes ──
    // 1. Delete expired sessions
    const deletedSessions = await db.prepare('DELETE FROM sessions WHERE expires_at < ?1').bind(now).run();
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

    // 3. Keep the last 50 versions per note
    await db.prepare(`
      DELETE FROM note_versions
      WHERE id NOT IN (
        SELECT id FROM note_versions nv
        WHERE nv.note_id = note_versions.note_id
        ORDER BY version DESC LIMIT 50
      )
    `).run();
  } catch (err) {
    console.error('[cron] Notes cleanup failed:', err);
  }

  try {
    // ── roost-files ──
    // 4. Chunks whose file no longer exists
    const n = await new DriveStore(env.FILES_DB).purgeOrphanChunks();
    if (n > 0) console.log(`[cron] Removed ${n} orphaned chunks`);
  } catch (err) {
    console.error('[cron] Files cleanup failed:', err);
  }
}
