// ─────────────────────────────────────────────────────────────────────────────
// DriveView.tsx — File manager (ported from d1-driver public/app.js)
// ─────────────────────────────────────────────────────────────────────────────

import { Component, h } from 'preact';
import { useState, useEffect, useRef, useCallback } from 'preact/hooks';
import { signal, computed, effect } from '@preact/signals';
import { useApi, showToast, formatSize, formatDate, FileIcon, Modal, ContextMenu, Spinner, confirmDialog } from './Shared';

type ViewMode = 'grid' | 'list';

export function DriveView() {
  const [currentPath, setCurrentPath] = useState('/');
  const [viewMode, setViewMode] = useState<ViewMode>('grid');
  const [items, setItems] = useState<Array<any>>([]);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; item: any } | null>(null);
  const [uploadProgress, setUploadProgress] = useState<Map<string, number>>(new Map());
  const [showMoveDialog, setShowMoveDialog] = useState<{ item: any; folders: Array<any> } | null>(null);
  const [showCopyDialog, setShowCopyDialog] = useState<{ item: any; folders: Array<any> } | null>(null);
  const [newFolderName, setNewFolderName] = useState('');
  const [renameItem, setRenameItem] = useState<{ item: any; name: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const { request } = useApi();

  // Load folder contents
  const loadFolder = useCallback(async (path: string) => {
    setLoading(true);
    setSelected(new Set());
    try {
      const data = await request(`/api/files?path=${encodeURIComponent(path)}`);
      setItems(data.items || []);
      setCurrentPath(path);
      window.dispatchEvent(new CustomEvent('drive-changed'));
    } catch (err: any) {
      showToast('error', err.message);
    } finally {
      setLoading(false);
    }
  }, [request]);

  // Listen for navigation events from sidebar
  useEffect(() => {
    const handleNavigate = (e: CustomEvent) => {
      if (e.detail.path !== undefined) loadFolder(e.detail.path);
    };
    window.addEventListener('navigate-drive', handleNavigate as EventListener);
    return () => window.removeEventListener('navigate-drive', handleNavigate as EventListener);
  }, [loadFolder]);

  // Initial load
  useEffect(() => {
    loadFolder('/');
  }, [loadFolder]);

  // ── Selection handling ────────────────────────────────────────────────────
  const toggleSelect = (path: string) => {
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const selectAll = () => {
    setSelected(new Set(items.map(i => i.path)));
  };

  const clearSelection = () => setSelected(new Set());

  // ── Folder navigation ─────────────────────────────────────────────────────
  const navigateTo = (path: string) => loadFolder(path);
  const navigateUp = () => {
    if (currentPath === '/') return;
    const parent = currentPath.split('/').slice(0, -1).join('/') || '/';
    loadFolder(parent);
  };

  // ── File operations ───────────────────────────────────────────────────────
  const handleCreateFolder = async () => {
    const name = prompt('New folder name:');
    if (!name) return;
    try {
      await request('/api/files/mkdir', { method: 'POST', body: JSON.stringify({ path: currentPath === '/' ? '/' + name : currentPath + '/' + name }) });
      showToast('success', 'Folder created');
      loadFolder(currentPath);
    } catch (err: any) {
      showToast('error', err.message);
    }
  };

  const handleUpload = async (files: FileList) => {
    const fileArray = Array.from(files);
    for (const file of fileArray) {
      const path = currentPath === '/' ? '/' + file.name : currentPath + '/' + file.name;
      try {
        // Init upload
        const initRes = await request('/api/files/upload-init', {
          method: 'POST',
          body: JSON.stringify({ path, size: file.size, mime: file.type }),
        });
        const uploadId = initRes.id;

        // Upload in pieces (4 MB each)
        const PIECE_MAX = 4 * 1024 * 1024;
        let pieceSeq = 0;
        let offset = 0;
        const progressKey = `${uploadId}`;
        
        while (offset < file.size) {
          const chunk = file.slice(offset, Math.min(offset + PIECE_MAX, file.size));
          const buf = await chunk.arrayBuffer();
          await request(`/api/files/upload-piece?id=${uploadId}&seq=${pieceSeq}`, {
            method: 'POST',
            body: buf,
          });
          offset += chunk.size;
          pieceSeq++;
          setUploadProgress(prev => {
            const next = new Map(prev);
            next.set(progressKey, Math.round((offset / file.size) * 100));
            return next;
          });
        }

        // Finish
        await request('/api/files/upload-finish', {
          method: 'POST',
          body: JSON.stringify({ id: uploadId, size: file.size }),
        });
        showToast('success', `Uploaded ${file.name}`);
      } catch (err: any) {
        showToast('error', `Failed to upload ${file.name}: ${err.message}`);
      } finally {
        setUploadProgress(prev => { const next = new Map(prev); next.delete(file.name); return next; });
      }
    }
    loadFolder(currentPath);
  };

  const handleDelete = async (paths: string[]) => {
    if (!paths.length) return;
    if (!confirm(`Delete ${paths.length} item(s)?`)) return;
    try {
      for (const path of paths) {
        await request('/api/files/delete', { method: 'POST', body: JSON.stringify({ path }) });
      }
      showToast('success', 'Deleted');
      loadFolder(currentPath);
    } catch (err: any) {
      showToast('error', err.message);
    }
  };

  const handleMove = async (paths: string[], destPath: string) => {
    try {
      for (const path of paths) {
        await request('/api/files/move', {
          method: 'POST',
          body: JSON.stringify({ from: path, to: destPath + '/' + path.split('/').pop() }),
        });
      }
      showToast('success', 'Moved');
      loadFolder(currentPath);
    } catch (err: any) {
      showToast('error', err.message);
    }
  };

  const handleCopy = async (paths: string[], destPath: string) => {
    try {
      for (const path of paths) {
        await request('/api/files/copy', {
          method: 'POST',
          body: JSON.stringify({ from: path, to: destPath + '/' + path.split('/').pop() }),
        });
      }
      showToast('success', 'Copied');
      loadFolder(currentPath);
    } catch (err: any) {
      showToast('error', err.message);
    }
  };

  const handleRename = async (item: any, newName: string) => {
    const destPath = currentPath === '/' ? '/' + newName : currentPath + '/' + newName;
    try {
      await request('/api/files/move', {
        method: 'POST',
        body: JSON.stringify({ from: item.path, to: destPath }),
      });
      showToast('success', 'Renamed');
      loadFolder(currentPath);
    } catch (err: any) {
      showToast('error', err.message);
    }
  };

  const handleDownload = async (item: any) => {
    try {
      const res = await fetch(`/api/files/download?path=${encodeURIComponent(item.path)}`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = item.name;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err: any) {
      showToast('error', err.message);
    }
  };

  const handlePreview = (item: any) => {
    // Open preview modal
    window.open(`/api/files/download?path=${encodeURIComponent(item.path)}`, '_blank');
  };

  // ── Context menu ──────────────────────────────────────────────────────────
  const openContextMenu = (e: MouseEvent, item: any) => {
    e.preventDefault();
    if (!selected.has(item.path)) {
      setSelected(new Set([item.path]));
    }
    setContextMenu({ x: e.clientX, y: e.clientY, item });
  };

  const closeContextMenu = () => setContextMenu(null);

  const contextMenuItems = contextMenu ? [
    { label: contextMenu.item.is_folder ? '📁 Open' : '👁️ Preview', onClick: () => { contextMenu.item.is_folder ? navigateTo(contextMenu.item.path) : handlePreview(contextMenu.item); closeContextMenu(); } },
    { label: 'separator' },
    { label: '✏️ Rename', onClick: () => { setRenameItem({ item: contextMenu.item, name: contextMenu.item.name }); closeContextMenu(); } },
    { label: '📋 Copy', onClick: () => { openCopyDialog(contextMenu.item); closeContextMenu(); } },
    { label: '📦 Move', onClick: () => { openMoveDialog(contextMenu.item); closeContextMenu(); } },
    { label: 'separator' },
    { label: '⬇️ Download', onClick: () => { handleDownload(contextMenu.item); closeContextMenu(); }, disabled: contextMenu.item.is_folder },
    { label: 'separator' },
    { label: '🗑️ Delete', onClick: () => { handleDelete([contextMenu.item.path]); closeContextMenu(); }, danger: true },
  ] : [];

  // ── Move/Copy dialogs ─────────────────────────────────────────────────────
  const openMoveDialog = async (item: any) => {
    try {
      const data = await request('/api/files/dirs');
      setShowMoveDialog({ item, folders: data.folders || [] });
    } catch (err: any) {
      showToast('error', err.message);
    }
  };

  const openCopyDialog = async (item: any) => {
    try {
      const data = await request('/api/files/dirs');
      setShowCopyDialog({ item, folders: data.folders || [] });
    } catch (err: any) {
      showToast('error', err.message);
    }
  };

  // ── Keyboard shortcuts ────────────────────────────────────────────────────
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'a') { e.preventDefault(); selectAll(); }
      if (e.key === 'Escape') { clearSelection(); closeContextMenu(); }
      if (e.key === 'Delete' || e.key === 'Backspace') { handleDelete(Array.from(selected)); }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [selected]);

  // ── Drag and drop upload ──────────────────────────────────────────────────
  const handleDragOver = (e: DragEvent) => { e.preventDefault(); e.stopPropagation(); };
  const handleDrop = (e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer?.files.length) handleUpload(e.dataTransfer.files);
  };

  // ── Render ────────────────────────────────────────────────────────────────
  const breadcrumbs = currentPath.split('/').filter(Boolean);
  
  return (
    <div class="drive-view" style={{ flex: 1, display: 'flex', flexDirection: 'column', height: '100%' }}
      onDragOver={handleDragOver} onDrop={handleDrop}
    >
      {/* Toolbar */}
      <div class="glass" style={{ padding: '8px 12px', display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', borderBottom: '1px solid var(--border-color)' }}>
        {/* Breadcrumbs */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '4px', flex: 1, minWidth: 0, overflow: 'hidden' }}>
          <button class="btn btn-ghost btn-sm" onClick={() => loadFolder('/')} title="Root">🏠</button>
          {breadcrumbs.map((segment, i) => (
            <span key={i} style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
              <span style={{ color: 'var(--text-muted)' }}>/</span>
              <button class="btn btn-ghost btn-sm" style={{ padding: '2px 8px' }} onClick={() => loadFolder('/' + breadcrumbs.slice(0, i + 1).join('/'))}>
                {segment}
              </button>
            </span>
          ))}
        </div>
        
        {/* Actions */}
        <div style={{ display: 'flex', gap: '8px' }}>
          <label class="btn btn-secondary btn-sm" style={{ cursor: 'pointer' }}>
            📤 Upload
            <input type="file" ref={fileInputRef} multiple onChange={e => { const target = e.target as HTMLInputElement; if (target.files) handleUpload(target.files); }} style={{ display: 'none' }} />
          </label>
          <button class="btn btn-secondary btn-sm" onClick={handleCreateFolder}>📁 New Folder</button>
          <div style={{ width: '1px', background: 'var(--border-color)', margin: '0 8px' }} />
          <button class={`btn btn-sm ${viewMode === 'grid' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setViewMode('grid')} title="Grid view">⊞</button>
          <button class={`btn btn-sm ${viewMode === 'list' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setViewMode('list')} title="List view">☰</button>
          {selected.size > 0 && (
            <>
              <div style={{ width: '1px', background: 'var(--border-color)', margin: '0 8px' }} />
              <button class="btn btn-danger btn-sm" onClick={() => handleDelete(Array.from(selected))}>🗑️ Delete ({selected.size})</button>
            </>
          )}
        </div>
      </div>

      {/* Upload progress */}
      {uploadProgress.size > 0 && (
        <div style={{ padding: '8px 12px', borderBottom: '1px solid var(--border-color)', background: 'var(--bg-glass)' }}>
          {Array.from(uploadProgress.entries()).map(([key, progress]) => (
            <div key={key} style={{ marginBottom: '4px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12px', marginBottom: '2px' }}>
                <span>Uploading...</span>
                <span>{progress}%</span>
              </div>
              <div style={{ height: '4px', background: 'var(--bg-tertiary)', borderRadius: '2px', overflow: 'hidden' }}>
                <div style={{ width: `${progress}%`, height: '100%', background: 'var(--accent)', transition: 'width 0.3s' }} />
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Content */}
      <div class="content-area" style={{ flex: 1, overflow: 'auto', position: 'relative' }}>
        {loading ? (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%' }}>
            <Spinner size={32} />
          </div>
        ) : items.length === 0 ? (
          <div class="empty-state" style={{ height: '100%', justifyContent: 'center' }}>
            <div class="empty-state-icon">📁</div>
            <div class="empty-state-title">This folder is empty</div>
            <div class="empty-state-desc">Drag files here or click "Upload" to get started</div>
          </div>
        ) : viewMode === 'grid' ? (
          <div class="file-grid" style={{ padding: '12px', display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: '12px' }}>
            {items.map(item => (
              <FileGridItem
                key={item.path}
                item={item}
                selected={selected.has(item.path)}
                onClick={() => toggleSelect(item.path)}
                onDblClick={() => item.is_folder ? navigateTo(item.path) : handlePreview(item)}
                onContextMenu={(e: MouseEvent) => openContextMenu(e, item)}
                onDownload={handleDownload}
                onRename={() => setRenameItem({ item, name: item.name })}
              />
            ))}
          </div>
        ) : (
          <div class="file-list" style={{ padding: '8px' }}>
            {items.map(item => (
              <FileListItem
                key={item.path}
                item={item}
                selected={selected.has(item.path)}
                onClick={() => toggleSelect(item.path)}
                onDblClick={() => item.is_folder ? navigateTo(item.path) : handlePreview(item)}
                onContextMenu={(e: MouseEvent) => openContextMenu(e, item)}
              />
            ))}
          </div>
        )}
      </div>

      {/* Modals */}
      {contextMenu && <ContextMenu items={contextMenuItems} x={contextMenu.x} y={contextMenu.y} onClose={closeContextMenu} />}
      {renameItem && (
        <Modal isOpen onClose={() => setRenameItem(null)} title="Rename" size="sm">
          <input class="input input-lg" defaultValue={renameItem.name} onKeyDown={e => e.key === 'Enter' && handleRename(renameItem.item, e.currentTarget.value)} autoFocus />
          <div class="modal-footer" slot="footer">
            <button class="btn btn-secondary" onClick={() => setRenameItem(null)}>Cancel</button>
            <button class="btn btn-primary" onClick={() => { const input = document.querySelector('.modal-body input') as HTMLInputElement; if (input) handleRename(renameItem.item, input.value); }}>Rename</button>
          </div>
        </Modal>
      )}
      {showMoveDialog && (
        <MoveCopyDialog
          {...showMoveDialog}
          title="Move to..."
          onConfirm={handleMove}
          onClose={() => setShowMoveDialog(null)}
        />
      )}
      {showCopyDialog && (
        <MoveCopyDialog
          {...showCopyDialog}
          title="Copy to..."
          onConfirm={handleCopy}
          onClose={() => setShowCopyDialog(null)}
        />
      )}
    </div>
  );
}

// ── File Grid Item ──────────────────────────────────────────────────────────
function FileGridItem({ item, selected, onClick, onDblClick, onContextMenu, onDownload, onRename }: any) {
  return (
    <div
      class={`file-item ${selected ? 'selected' : ''}`}
      onClick={onClick}
      onDblClick={onDblClick}
      onContextMenu={onContextMenu}
      style={{ flexDirection: 'column', alignItems: 'flex-start', padding: '12px' }}
    >
      <div class="file-icon" style={{ fontSize: '32px', marginBottom: '8px' }}>
        {FileIcon({ mime: item.mime, isFolder: item.is_folder, name: item.name })}
      </div>
      <div class="file-info" style={{ width: '100%' }}>
        <div class="file-name" title={item.name}>{item.name}</div>
        <div class="file-meta">
          {!item.is_folder && formatSize(item.size)}
          {formatDate(item.updated_at)}
        </div>
      </div>
      {!item.is_folder && (
        <button class="btn btn-ghost btn-sm" onClick={e => { e.stopPropagation(); onDownload(item); }} style={{ marginTop: '8px', alignSelf: 'flex-start' }}>⬇️</button>
      )}
    </div>
  );
}

// ── File List Item ──────────────────────────────────────────────────────────
function FileListItem({ item, selected, onClick, onDblClick, onContextMenu }: any) {
  return (
    <div
      class={`file-item ${selected ? 'selected' : ''}`}
      onClick={onClick}
      onDblClick={onDblClick}
      onContextMenu={onContextMenu}
    >
      <div class="file-icon">{FileIcon({ mime: item.mime, isFolder: item.is_folder, name: item.name })}</div>
      <div class="file-info">
        <div class="file-name">{item.name}</div>
        <div class="file-meta">
          {item.is_folder ? 'Folder' : item.mime}
          {formatSize(item.size)}
          {formatDate(item.updated_at)}
        </div>
      </div>
    </div>
  );
}

// ── Move/Copy Dialog ────────────────────────────────────────────────────────
interface MoveCopyDialogProps {
  item: { path: string; name: string };
  folders: Array<{ id: string; name: string; path: string }>;
  title: string;
  onConfirm: (paths: string[], destPath: string) => void;
  onClose: () => void;
}

function MoveCopyDialog({ item, folders, title, onConfirm, onClose }: MoveCopyDialogProps) {
  const [selectedFolder, setSelectedFolder] = useState<string>('/');
  const [filter, setFilter] = useState('');

  const filteredFolders = folders.filter((f: { path: string }) => f.path.toLowerCase().includes(filter.toLowerCase()));

  const handleConfirm = () => {
    onConfirm([item.path], selectedFolder);
    onClose();
  };

  return (
    <Modal isOpen onClose={onClose} title={title} size="md">
      <div style={{ marginBottom: '16px' }}>
        <input class="input input-lg" placeholder="Filter folders..." value={filter} onChange={e => { const target = e.target as HTMLInputElement; setFilter(target.value); }} />
      </div>
      <div style={{ maxHeight: '300px', overflow: 'auto' }}>
        <button
          class={`tree-item-content ${selectedFolder === '/' ? 'selected' : ''}`}
          onClick={() => setSelectedFolder('/')}
          style={{ width: '100%', justifyContent: 'flex-start' }}
        >
          <span>🏠</span> <span>Root</span>
        </button>
        {filteredFolders.map(folder => (
          <button
            key={folder.id}
            class={`tree-item-content ${selectedFolder === folder.path ? 'selected' : ''}`}
            onClick={() => setSelectedFolder(folder.path)}
            style={{ width: '100%', justifyContent: 'flex-start', paddingLeft: `${20 + (folder.path.split('/').length - 1) * 16}px` }}
          >
            <span>📁</span> <span>{folder.name}</span>
          </button>
        ))}
      </div>
      <div class="modal-footer" slot="footer">
        <button class="btn btn-secondary" onClick={onClose}>Cancel</button>
        <button class="btn btn-primary" onClick={handleConfirm} disabled={!selectedFolder}>{title === 'Move to...' ? 'Move' : 'Copy'}</button>
      </div>
    </Modal>
  );
}

export default DriveView;