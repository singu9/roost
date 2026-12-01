import { api, ApiError } from "./api";
import { dualPane, leftPane, rightPane } from "./panes";
import { updateNoteMeta } from "./store";

/** The note in the active editor pane (what "current note" means while the Drive tab is showing). */
export function currentNoteId(): string | null {
  const pane = leftPane.value.active || !dualPane.value ? leftPane.value : rightPane.value;
  return pane.noteId ?? leftPane.value.noteId ?? null;
}

/**
 * Append a Markdown snippet to the current note through the normal versioned PATCH (used by the Drive's
 * "Insert into current note"; the editor is not mounted while the Drive is showing). Returns the note title.
 */
export async function appendToCurrentNote(snippet: string): Promise<string> {
  const id = currentNoteId();
  if (!id) throw new Error("no_current_note");
  for (let attempt = 0; ; attempt++) {
    const { note } = await api.getNote(id);
    if (note.deleted_at !== null) throw new Error("note_deleted");
    const cur = note.content;
    const content = cur + (cur && !cur.endsWith("\n") ? "\n\n" : cur ? "\n" : "") + snippet + "\n";
    try {
      const res = await api.patchNote(id, { content, base_version: note.version });
      updateNoteMeta(res.note);
      return res.note.title;
    } catch (err) {
      // A just-closed editor may still be flushing its last edit: re-read and retry.
      if (!(err instanceof ApiError && err.status === 409) || attempt >= 2) throw err;
    }
  }
}
