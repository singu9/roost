// ─────────────────────────────────────────────────────────────────────────────
// NotesView.tsx — Markdown editor (ported from Notetion)
// ─────────────────────────────────────────────────────────────────────────────

import { Component, h } from 'preact';
import { useState, useEffect, useRef, useCallback } from 'preact/hooks';
import { signal, computed, effect } from '@preact/signals';
import { pendingNoteId, useApi, showToast, formatDate, FileIcon, Modal, ContextMenu, Avatar, EmptyState, Spinner } from './Shared';

// CodeMirror imports
import { EditorView, keymap, lineNumbers, highlightActiveLineGutter, drawSelection, highlightSpecialChars, crosshairCursor, rectangularSelection } from '@codemirror/view';
import { EditorState, type Extension as CMExtension, Compartment, Transaction } from '@codemirror/state';
import { basicSetup } from 'codemirror';
import { markdown } from '@codemirror/lang-markdown';
import { markdownLanguage } from '@codemirror/lang-markdown';
import { syntaxHighlighting, defaultHighlightStyle } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';
import { oneDark } from '@codemirror/theme-one-dark';
import { history, historyKeymap } from '@codemirror/commands';
import { searchKeymap } from '@codemirror/search';
import { closeBrackets } from '@codemirror/autocomplete';
// @ts-ignore - mermaid has no types
import mermaid from 'mermaid';
// @ts-ignore - katex CSS
import 'katex/dist/katex.min.css';
// @ts-ignore - katex has no types
import katex from 'katex';

function debounce<T extends (...args: any[]) => any>(fn: T, ms: number): T {
  let timeoutId: ReturnType<typeof setTimeout>;
  return ((...args: any[]) => {
    clearTimeout(timeoutId);
    timeoutId = setTimeout(() => fn(...args), ms);
  }) as T;
}

// Markdown rendering
import MarkdownIt from 'markdown-it';
import Prism from 'prismjs';
// Language order matters: each component extends one loaded before it
import 'prismjs/components/prism-clike';
import 'prismjs/components/prism-javascript';
import 'prismjs/components/prism-typescript';
import 'prismjs/components/prism-c';
import 'prismjs/components/prism-python';
import 'prismjs/components/prism-rust';
import 'prismjs/components/prism-go';
import 'prismjs/components/prism-java';
import 'prismjs/components/prism-cpp';
import 'prismjs/components/prism-css';
import 'prismjs/components/prism-json';
import 'prismjs/components/prism-markdown';
import 'prismjs/components/prism-yaml';
import 'prismjs/components/prism-bash';
import 'prismjs/components/prism-docker';
import 'prismjs/components/prism-sql';
import 'prismjs/components/prism-graphql';
import 'prismjs/components/prism-toml';
// @ts-ignore
import 'prismjs/components/prism-jsx';
import 'prismjs/components/prism-tsx';

interface Note {
  id: string;
  folder_id: string | null;
  title: string;
  content: string;
  version: number;
  favorite: number;
  pinned: number;
  archived: number;
  deleted_at: number | null;
  created_at: number;
  updated_at: number;
}

export function NotesView() {
  const [currentNote, setCurrentNote] = useState<Note | null>(null);
  const [notesList, setNotesList] = useState<Array<Note>>([]);
  const [folderId, setFolderId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [viewMode, setViewMode] = useState<'edit' | 'preview' | 'split'>('split');
  const [searchQuery, setSearchQuery] = useState('');
  const [showNewNote, setShowNewNote] = useState(false);
  const [newNoteTitle, setNewNoteTitle] = useState('');
  const [showMoveDialog, setShowMoveDialog] = useState(false);
  const [folders, setFolders] = useState<Array<any>>([]);
  const editorViewRef = useRef<EditorView | null>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const { request } = useApi();

  // Initialize CodeMirror
  useEffect(() => {
    if (editorViewRef.current) return;

    const extensions = [
      basicSetup,
      lineNumbers(),
      highlightActiveLineGutter(),
      drawSelection(),
      highlightSpecialChars(),
      crosshairCursor(),
      rectangularSelection(),
      history(),
      markdown({ base: markdownLanguage }),
      syntaxHighlighting(defaultHighlightStyle),
      oneDark,
      EditorView.theme({
        '&': { fontSize: '14px', lineHeight: '1.6', height: '100%' },
        '.cm-content': { padding: '24px 32px' },
        '.cm-scroller': { fontFamily: "'JetBrains Mono', 'Fira Code', monospace" },
        '&.cm-focused .cm-cursor': { borderLeftColor: 'var(--accent)' },
        '&.cm-focused .cm-selectionBackground': { backgroundColor: 'var(--accent-dim)' },
      }),
      EditorView.updateListener.of((update) => {
        if (update.docChanged) {
          const content = update.state.doc.toString();
          debouncedSave(content);
        }
      }),
      keymap.of([...historyKeymap, ...searchKeymap]),
    ];

    const state = EditorState.create({ doc: '', extensions });
    const view = new EditorView({ state, parent: document.createElement('div') });
    editorViewRef.current = view;

    // Mount after a tick
    setTimeout(() => {
      const editorEl = document.querySelector('.cm-editor');
      if (editorEl && view) {
        editorEl.appendChild(view.dom);
      }
    }, 0);

    return () => { view.destroy(); editorViewRef.current = null; };
  }, []);

  // Load folders
  useEffect(() => {
    loadFolders();
  }, []);

  const loadFolders = async () => {
    try {
      const data = await request('/api/folders?flat=true');
      setFolders(data.folders || []);
    } catch (err) {
      console.error('Failed to load folders:', err);
    }
  };

  // Load notes list
  const loadNotes = useCallback(async () => {
    setLoading(true);
    try {
      const data = await request(`/api/notes?${folderId ? `folder_id=${folderId}&` : ''}trashed=false`);
      setNotesList(data.notes || []);
    } catch (err: any) {
      showToast('error', err.message);
    } finally {
      setLoading(false);
    }
  }, [folderId, request]);

  useEffect(() => {
    loadNotes();
  }, [loadNotes]);

  // Listen for navigation events
  useEffect(() => {
    const handleNavigate = (e: CustomEvent) => {
      if (e.detail.folderId !== undefined) {
        setFolderId(e.detail.folderId);
      }
    };
    const handleOpenNote = (e: CustomEvent) => {
      if (e.detail.id) openNote(e.detail.id);
    };
    window.addEventListener('navigate-notes', handleNavigate as EventListener);
    window.addEventListener('open-note', handleOpenNote as EventListener);
    if (pendingNoteId.value) { openNote(pendingNoteId.value); pendingNoteId.value = null; }
    return () => {
      window.removeEventListener('navigate-notes', handleNavigate as EventListener);
      window.removeEventListener('open-note', handleOpenNote as EventListener);
    };
  }, []);

  // Autosave. The editor's listener is created once, so everything it needs is
  // read from refs, never from state captured at mount.
  const noteRef = useRef<Note | null>(null);
  useEffect(() => { noteRef.current = currentNote; }, [currentNote]);
  const loadingDocRef = useRef(false);   // true while we load text into the editor
  const saveTimer = useRef<any>(null);
  const pending = useRef<string | null>(null);
  const inflight = useRef(false);

  const flushSave = async (): Promise<void> => {
    const note = noteRef.current;
    const content = pending.current;
    if (!note || content === null || inflight.current) return;
    pending.current = null;
    inflight.current = true;
    setSaving(true);
    try {
      const patch = (version: number) => request(`/api/notes/${note.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ content, base_version: version }),
      });
      let updated;
      try {
        updated = await patch(note.version);
      } catch (err: any) {
        if (err.message !== 'Version conflict') throw err;
        // Single user: the editor holds the newest text, so retry on the latest version
        const fresh = await request(`/api/notes/${note.id}`);
        updated = await patch(fresh.note.version);
      }
      if (noteRef.current?.id === note.id) {
        noteRef.current = updated.note;
        setCurrentNote(updated.note);
      }
      setNotesList(prev => prev.map(n => n.id === note.id ? updated.note : n));
    } catch (err: any) {
      showToast('error', `Save failed: ${err.message}`);
    } finally {
      inflight.current = false;
      setSaving(false);
      if (pending.current !== null) flushSave();
    }
  };

  const debouncedSave = (content: string) => {
    if (loadingDocRef.current) return;
    pending.current = content;
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(flushSave, 800);
  };

  /** Replace the editor text without triggering a save. */
  const setEditorText = (text: string) => {
    const v = editorViewRef.current;
    if (!v) return;
    loadingDocRef.current = true;
    v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: text } });
    loadingDocRef.current = false;
  };

  // Open note
  const openNote = async (id: string) => {
    try {
      // Save any unsaved typing on the note we're leaving
      clearTimeout(saveTimer.current);
      await flushSave();
      const data = await request(`/api/notes/${id}`);
      noteRef.current = data.note;
      setCurrentNote(data.note);
      setEditorText(data.note.content || '');
    } catch (err: any) {
      showToast('error', err.message);
    }
  };

  // Create new note
  const createNote = async () => {
    if (!newNoteTitle.trim()) return;
    try {
      const data = await request('/api/notes', {
        method: 'POST',
        body: JSON.stringify({ folder_id: folderId, title: newNoteTitle, content: '' }),
      });
      setNotesList(prev => [data.note, ...prev]);
      setNewNoteTitle('');
      setShowNewNote(false);
      openNote(data.note.id);
    } catch (err: any) {
      showToast('error', err.message);
    }
  };

  // Delete note
  const deleteNote = async (id: string) => {
    if (!confirm('Move to trash?')) return;
    try {
      await request(`/api/notes/${id}`, { method: 'DELETE' });
      setNotesList(prev => prev.filter(n => n.id !== id));
      if (currentNote?.id === id) {
        clearTimeout(saveTimer.current);
        pending.current = null;
        noteRef.current = null;
        setCurrentNote(null);
        setEditorText('');
      }
      showToast('success', 'Moved to trash');
    } catch (err: any) {
      showToast('error', err.message);
    }
  };

  // Toggle favorite/pin/archive
  const toggleFlag = async (flag: 'favorite' | 'pinned' | 'archived') => {
    if (!currentNote) return;
    try {
      const updated = await request(`/api/notes/${currentNote.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ [flag]: currentNote[flag] ? 0 : 1, base_version: currentNote.version }),
      });
      setCurrentNote(updated.note);
      setNotesList(prev => prev.map(n => n.id === currentNote.id ? updated.note : n));
    } catch (err: any) {
      showToast('error', err.message);
    }
  };

  // Move note to folder
  const moveNote = async (destFolderId: string | null) => {
    if (!currentNote) return;
    try {
      const updated = await request(`/api/notes/${currentNote.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ folder_id: destFolderId, base_version: currentNote.version }),
      });
      setCurrentNote(updated.note);
      setShowMoveDialog(false);
      loadNotes();
    } catch (err: any) {
      showToast('error', err.message);
    }
  };

  // Render preview
  useEffect(() => {
    if (!previewRef.current || !currentNote) return;
    renderPreview(currentNote.content);
  }, [currentNote?.content, viewMode]);

  const renderPreview = async (content: string) => {
    if (!previewRef.current) return;
    const md = new MarkdownIt({
      html: true,
      linkify: true,
      typographer: true,
      highlight: (code: string, lang: string) => {
        try {
          if (lang && Prism.languages[lang]) {
            return Prism.highlight(code, Prism.languages[lang], lang);
          }
        } catch {}
        return code;
      },
    });

    // Mermaid support
    const defaultFence = md.renderer.rules.fence;
    md.renderer.rules.fence = (tokens, idx, options, env, self) => {
      const token = tokens[idx];
      if (token.info.trim() === 'mermaid') {
        return `<div class="mermaid">${token.content}</div>`;
      }
      return defaultFence!(tokens, idx, options, env, self);
    };

    // KaTeX inline support: replace $...$ with rendered math
    const defaultInline = md.renderer.rules.text;
    md.renderer.rules.text = (tokens, idx, options, env, self) => {
      const token = tokens[idx];
      let content = token.content;
      // Simple inline math: $...$
      content = content.replace(/\$([^$\n]+)\$/g, (_, math) => {
        try {
          return katex.renderToString(math, { throwOnError: false, displayMode: false });
        } catch { return `$${math}$`; }
      });
      // Block math: $$...$$
      content = content.replace(/\$\$([^$\n]+)\$\$/g, (_, math) => {
        try {
          return katex.renderToString(math, { throwOnError: false, displayMode: true });
        } catch { return `$$${math}$$`; }
      });
      token.content = content;
      return defaultInline!(tokens, idx, options, env, self);
    };

    const html = md.render(content);
    previewRef.current!.innerHTML = html;

    // Render mermaid diagrams
    const mermaidElements = previewRef.current!.querySelectorAll('.mermaid');
    mermaidElements.forEach((el: Element, i) => {
      if (!el.hasAttribute('data-processed')) {
        el.setAttribute('data-processed', 'true');
        mermaid.render(`mermaid-${Date.now()}-${i}`, el.textContent || '').then((result: { svg: string }) => {
          el.innerHTML = result.svg;
        }).catch(() => {});
      }
    });

    // Render KaTeX display math
    const katexElements = previewRef.current!.querySelectorAll('.math-display, .math-inline');
    katexElements.forEach((el: Element) => {
      if (!el.hasAttribute('data-katex-rendered')) {
        el.setAttribute('data-katex-rendered', 'true');
        try {
          katex.render(el.textContent || '', el as HTMLElement, { throwOnError: false, displayMode: el.classList.contains('math-display') });
        } catch {}
      }
    });
  };

  // Filter notes by search
  const filteredNotes = notesList.filter(note =>
    note.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
    note.content.toLowerCase().includes(searchQuery.toLowerCase())
  );

  // ── Render ────────────────────────────────────────────────────────────────
  return (
    <div class="notes-view" style={{ flex: 1, display: 'flex', flexDirection: 'column', height: '100%' }}>
      {/* Toolbar */}
      <div class="glass" style={{ padding: '8px 12px', display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', borderBottom: '1px solid var(--border-color)' }}>
        <div style={{ display: 'flex', gap: '4px', flex: 1 }}>
          <input
            class="input"
            type="search"
            placeholder="Filter notes..."
            value={searchQuery}
            onChange={(e: Event) => setSearchQuery((e.target as HTMLInputElement).value)}
            style={{ width: '280px' }}
          />
        </div>
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
          {currentNote && (
            <>
              <button class={`btn btn-sm ${currentNote.favorite ? 'btn-primary' : 'btn-secondary'}`} onClick={() => toggleFlag('favorite')} title="Favorite">⭐</button>
              <button class={`btn btn-sm ${currentNote.pinned ? 'btn-primary' : 'btn-secondary'}`} onClick={() => toggleFlag('pinned')} title="Pin">📌</button>
              <button class={`btn btn-sm ${currentNote.archived ? 'btn-primary' : 'btn-secondary'}`} onClick={() => toggleFlag('archived')} title="Archive">📦</button>
              <div style={{ width: '1px', background: 'var(--border-color)', margin: '0 8px' }} />
              <button class="btn btn-secondary btn-sm" onClick={() => setShowMoveDialog(true)}>📁 Move</button>
              <button class="btn btn-danger btn-sm" onClick={() => deleteNote(currentNote.id)}>🗑️</button>
            </>
          )}
          <div style={{ width: '1px', background: 'var(--border-color)', margin: '0 8px' }} />
          <button class="btn btn-primary" onClick={() => setShowNewNote(true)}>+ New Note</button>
        </div>
      </div>

      {/* Main content */}
      <div class="content-area" style={{ flex: 1, display: 'flex', overflow: 'hidden', padding: 0 }}>
        {/* Notes list sidebar */}
        <aside style={{ width: '300px', borderRight: '1px solid var(--border-color)', background: 'var(--bg-secondary)', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
          <div style={{ padding: '12px', borderBottom: '1px solid var(--border-color)' }}>
            <h3 style={{ fontSize: '12px', fontWeight: '600', textTransform: 'uppercase', color: 'var(--text-muted)' }}>
              {folderId ? (folders.find(f => f.id === folderId)?.name || 'Folder') : 'All Notes'} ({filteredNotes.length})
            </h3>
          </div>
          <div style={{ flex: 1, overflow: 'auto' }}>
            {loading ? (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%' }}>
                <Spinner size={24} />
              </div>
            ) : filteredNotes.length === 0 ? (
              <EmptyState icon="📝" title="No notes" description="Create your first note" action={{ label: '+ New Note', onClick: () => setShowNewNote(true) }} />
            ) : (
              <ul style={{ listStyle: 'none', padding: '8px' }}>
                {filteredNotes.map(note => (
                  <li key={note.id} style={{ marginBottom: '4px' }}>
                    <button
                      class={`tree-item-content ${currentNote?.id === note.id ? 'selected' : ''}`}
                      onClick={() => openNote(note.id)}
                      style={{ width: '100%', justifyContent: 'flex-start', textAlign: 'left', gap: '10px', padding: '8px 12px' }}
                    >
                      <span>{note.favorite ? '⭐' : note.pinned ? '📌' : '📝'}</span>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div class="file-name" style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {note.title || 'Untitled'}
                        </div>
                        <div class="file-meta">{formatDate(note.updated_at)}</div>
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </aside>

        {/* Editor / Preview */}
        <div style={{ flex: 1, display: 'flex', flexDirection: viewMode === 'split' ? 'row' : 'column', overflow: 'hidden', minWidth: 0 }}>
          {/* Editor pane */}
          <div
            class="cm-editor"
            style={{
              flex: viewMode === 'preview' ? 0 : 1,
              borderRight: viewMode === 'split' ? '1px solid var(--border-color)' : 'none',
              background: 'var(--bg-primary)',
              minWidth: 0,
              height: '100%',
              display: 'flex',
              flexDirection: 'column',
            }}
          >
            {viewMode !== 'preview' && (
              <div style={{ flex: 1, position: 'relative' }}>
                <div style={{ position: 'absolute', inset: 0 }} ref={el => {
                  if (el && editorViewRef.current && !editorViewRef.current.dom.parentElement) {
                    el.appendChild(editorViewRef.current.dom);
                  }
                }} />
              </div>
            )}
          </div>

          {/* Preview pane */}
          {viewMode !== 'edit' && (
            <div
              class="md-preview"
              style={{
                flex: viewMode === 'split' ? 1 : 0,
                overflow: 'auto',
                padding: '24px 32px',
                minWidth: 0,
              }}
              ref={previewRef}
            >
              {currentNote ? null : (
                <EmptyState icon="📝" title="Select a note" description="Or create a new one to start writing" />
              )}
            </div>
          )}
        </div>
      </div>

      {/* Modals */}
      {showNewNote && (
        <Modal isOpen onClose={() => setShowNewNote(false)} title="New Note" size="sm">
          <input class="input input-lg" value={newNoteTitle} onChange={(e: Event) => setNewNoteTitle((e.target as HTMLInputElement).value)} placeholder="Note title" autoFocus onKeyDown={e => e.key === 'Enter' && createNote()} />
          <div class="modal-footer" slot="footer">
            <button class="btn btn-secondary" onClick={() => setShowNewNote(false)}>Cancel</button>
            <button class="btn btn-primary" onClick={createNote}>Create</button>
          </div>
        </Modal>
      )}

      {showMoveDialog && (
        <Modal isOpen onClose={() => setShowMoveDialog(false)} title="Move Note" size="md">
          <div style={{ maxHeight: '300px', overflow: 'auto' }}>
            <button
              class={`tree-item-content ${!folderId ? 'selected' : ''}`}
              onClick={() => moveNote(null)}
              style={{ width: '100%', justifyContent: 'flex-start', padding: '8px 12px' }}
            >
              <span>📝</span> <span>All Notes (root)</span>
            </button>
            {folders.map(folder => (
              <button
                key={folder.id}
                class={`tree-item-content ${folderId === folder.id ? 'selected' : ''}`}
                onClick={() => moveNote(folder.id)}
                style={{ width: '100%', justifyContent: 'flex-start', paddingLeft: `${12 + (folder.path.split('/').length - 1) * 16}px` }}
              >
                <span>📁</span> <span>{folder.name}</span>
              </button>
            ))}
          </div>
          <div class="modal-footer" slot="footer">
            <button class="btn btn-secondary" onClick={() => setShowMoveDialog(false)}>Cancel</button>
          </div>
        </Modal>
      )}
    </div>
  );
}

// ── Debounce helper ─────────────────────────────────────────────────────────
export default NotesView;