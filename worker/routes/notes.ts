// ─────────────────────────────────────────────────────────────────────────────
// notes.ts — REST API for notes (Notetion)
// ─────────────────────────────────────────────────────────────────────────────

import { Hono } from 'hono';
import type { AppEnv } from '../lib/auth';
import { requireAuth } from '../lib/auth';
import { Store, StoreError } from '../lib/store';

export const notesRoutes = new Hono<AppEnv>();
notesRoutes.use('*', requireAuth);

function json(data: any, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

// ── GET /api/notes — list notes ─────────────────────────────────────────────
notesRoutes.get('/', async (c) => {
  const store = new Store(c.env.DB, c.get('account').id);
  const folderId = c.req.query('folder_id') || null;
  const includeDeleted = c.req.query('trashed') === 'true';
  const notes = await store.listNotes(folderId, includeDeleted);
  return json({ notes });
});

// ── GET /api/notes/:id — get single note ────────────────────────────────────
notesRoutes.get('/:id', async (c) => {
  const store = new Store(c.env.DB, c.get('account').id);
  const note = await store.getNote(c.req.param('id'));
  if (!note) return json({ error: 'Not found' }, 404);
  if (note.deleted_at && c.req.query('trashed') !== 'true') return json({ error: 'Not found' }, 404);
  return json({ note });
});

// ── POST /api/notes — create note ───────────────────────────────────────────
notesRoutes.post('/', async (c) => {
  const store = new Store(c.env.DB, c.get('account').id);
  const body = await c.req.json().catch(() => ({}));
  try {
    const note = await store.createNote({
      folder_id: body.folder_id || null,
      title: body.title || '',
      content: body.content || '',
    });
    return json({ note }, 201);
  } catch (err) {
    if (err instanceof StoreError) return json({ error: err.message }, err.status);
    throw err;
  }
});

// ── PATCH /api/notes/:id — update note (optimistic concurrency) ─────────────
notesRoutes.patch('/:id', async (c) => {
  const store = new Store(c.env.DB, c.get('account').id);
  const body = await c.req.json().catch(() => ({}));
  const baseVersion = Number(body.base_version);
  if (!Number.isInteger(baseVersion)) return json({ error: 'base_version required' }, 400);

  try {
    const note = await store.updateNote(c.req.param('id'), {
      title: body.title,
      content: body.content,
      folder_id: body.folder_id,
      favorite: body.favorite,
      pinned: body.pinned,
      archived: body.archived,
      base_version: baseVersion,
    });
    return json({ note });
  } catch (err) {
    if (err instanceof StoreError) return json({ error: err.message }, err.status);
    throw err;
  }
});

// ── POST /api/notes/:id/restore — restore from trash ────────────────────────
notesRoutes.post('/:id/restore', async (c) => {
  const store = new Store(c.env.DB, c.get('account').id);
  try {
    const note = await store.restoreNote(c.req.param('id'));
    return json({ note });
  } catch (err) {
    if (err instanceof StoreError) return json({ error: err.message }, err.status);
    throw err;
  }
});

// ── DELETE /api/notes/:id — delete (trash) or permanent ─────────────────────
notesRoutes.delete('/:id', async (c) => {
  const store = new Store(c.env.DB, c.get('account').id);
  const permanent = c.req.query('permanent') === '1';
  try {
    await store.deleteNote(c.req.param('id'), permanent);
    return json({ ok: true });
  } catch (err) {
    if (err instanceof StoreError) return json({ error: err.message }, err.status);
    throw err;
  }
});

// ── GET /api/notes/:id/versions — version history ───────────────────────────
notesRoutes.get('/:id/versions', async (c) => {
  const store = new Store(c.env.DB, c.get('account').id);
  const versions = await store.listNoteVersions(c.req.param('id'));
  return json({ versions });
});