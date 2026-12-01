// ─────────────────────────────────────────────────────────────────────────────
// App.tsx — Main application component
// ─────────────────────────────────────────────────────────────────────────────

import { Component, h } from 'preact';
import { useState, useEffect, useCallback, useRef } from 'preact/hooks';
import { signal, computed, effect } from '@preact/signals';
import { auth } from './main';
import { pendingNoteId, ToastContainer, Modal, Spinner, Avatar, formatDate, FileIcon, useApi, EmptyState } from './components/Shared';
import { DriveView } from './components/DriveView';
import { NotesView } from './components/NotesView';

type Tab = 'drive' | 'notes' | 'search';

export function App() {
  const [activeTab, setActiveTab] = useState<Tab>('drive');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [showLogin, setShowLogin] = useState(false);
  const { request } = useApi();

  useEffect(() => {
    const onSwitch = (e: CustomEvent) => setActiveTab(e.detail.tab);
    window.addEventListener('switch-tab', onSwitch as EventListener);
    return () => window.removeEventListener('switch-tab', onSwitch as EventListener);
  }, []);

  // Check auth state
  useEffect(() => {
    effect(() => {
      if (auth.value.loading) return;
      if (!auth.value.account) {
        setShowLogin(true);
      } else {
        setShowLogin(false);
      }
    });
  }, []);

  const handleLogin = async (username: string, password: string) => {
    try {
      const data = await request('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username, password }),
      });
      auth.value = { account: data.account, loading: false };
    } catch (err: any) {
      alert(err.message);
    }
  };

  const handleLogout = async () => {
    try { await request('/api/auth/logout', { method: 'POST' }); } catch {}
    auth.value = { account: null, loading: false };
  };

  if (auth.value.loading) {
    return (
      <div class="app" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <Spinner size={32} />
      </div>
    );
  }

  if (showLogin || !auth.value.account) {
    return (
      <div class="app login-page">
        <LoginCard onLogin={handleLogin} />
      </div>
    );
  }

  return (
    <div class="app">
      <ToastContainer />
      <header class="app-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <button class="btn btn-ghost btn-icon" onClick={() => setSidebarOpen(!sidebarOpen)} aria-label="Toggle sidebar">
            ☰
          </button>
          <h1 style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '18px', fontWeight: '700', color: 'var(--text-primary)' }}>
            <img class="app-logo-mark" src="/mark.svg" alt="" />
            Roost
          </h1>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <div class="tabs" role="tablist">
            <button role="tab" class={`tab ${activeTab === 'drive' ? 'active' : ''}`} onClick={() => setActiveTab('drive')} aria-selected={activeTab === 'drive'}>📁 Drive</button>
            <button role="tab" class={`tab ${activeTab === 'notes' ? 'active' : ''}`} onClick={() => setActiveTab('notes')} aria-selected={activeTab === 'notes'}>📝 Notes</button>
            <button role="tab" class={`tab ${activeTab === 'search' ? 'active' : ''}`} onClick={() => setActiveTab('search')} aria-selected={activeTab === 'search'}>🔍 Search</button>
          </div>
          <Avatar name={auth.value.account!.username} size={32} />
          <button class="btn btn-ghost btn-icon" onClick={handleLogout} aria-label="Logout">↩</button>
        </div>
      </header>

      <div class="app-body">
      <div class={`sidebar-overlay ${sidebarOpen ? 'open' : ''}`} onClick={() => setSidebarOpen(false)} />
      <aside class={`sidebar ${sidebarOpen ? 'open' : ''}`} role="complementary" aria-label="Sidebar">
        {activeTab === 'drive' && <DriveSidebar />}
        {activeTab === 'notes' && <NotesSidebar />}
        {activeTab === 'search' && <SearchSidebar />}
      </aside>

      <main class="main-content">
        <div class="tab-bar">
          <div style={{ flex: 1 }}></div>
          <span style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
            {auth.value.account?.username} • {auth.value.account?.role}
          </span>
        </div>
        <div class="content-area">
          {activeTab === 'drive' && <DriveView />}
          {activeTab === 'notes' && <NotesView />}
          {activeTab === 'search' && <SearchView />}
        </div>
      </main>
      </div>
    </div>
  );
}

// ── Login Card ───────────────────────────────────────────────────────────────
function LoginCard({ onLogin }: { onLogin: (u: string, p: string) => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: Event) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      await onLogin(username, password);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div class="glass login-card" style={{ maxWidth: '400px', width: '100%' }}>
      <div class="login-header">
        <img class="login-logo" src="/favicon.svg" alt="" width="72" height="72" />
        <h2 class="login-title">Roost</h2>
        <p class="login-subtitle">Unified Drive + Notepad on Cloudflare</p>
      </div>
      <form onSubmit={handleSubmit} class="login-form">
        {error && <div class="login-error">{error}</div>}
        <div class="login-input-group">
          <label class="login-label">Username</label>
          <input class="input input-lg" type="text" value={username} onChange={(e: Event) => setUsername((e.target as HTMLInputElement).value)} required autoComplete="username" />
        </div>
        <div class="login-input-group">
          <label class="login-label">Password</label>
          <input class="input input-lg" type="password" value={password} onChange={(e: Event) => setPassword((e.target as HTMLInputElement).value)} required autoComplete="current-password" />
        </div>
        <button class="btn btn-primary btn-lg" type="submit" disabled={loading} style={{ marginTop: '8px' }}>
          {loading ? <Spinner size={18} /> : 'Sign In'}
        </button>
      </form>
    </div>
  );
}

// ── Drive Sidebar ────────────────────────────────────────────────────────────
function DriveSidebar() {
  const [folders, setFolders] = useState<Array<any>>([]);
  const [loading, setLoading] = useState(true);
  const { request } = useApi();

  useEffect(() => {
    loadFolders();
    // Refresh whenever the drive view reloads (new folder, move, delete, upload)
    const onChange = () => loadFolders();
    window.addEventListener('drive-changed', onChange);
    return () => window.removeEventListener('drive-changed', onChange);
  }, []);

  const loadFolders = async () => {
    try {
      // Drive folders live in the roost-files database; /api/files/dirs lists their paths
      const data = await request('/api/files/dirs');
      setFolders((data.folders || [])
        .filter((p: string) => p !== '/')
        .map((p: string) => ({ id: p, path: p, name: p.split('/').pop() })));
    } catch (err) {
      console.error('Failed to load folders:', err);
    } finally {
      setLoading(false);
    }
  };

  const handleCreateFolder = async () => {
    const name = prompt('Folder name:');
    if (!name) return;
    try {
      await request('/api/files/mkdir', {
        method: 'POST',
        body: JSON.stringify({ path: '/' + name }),
      });
      loadFolders();
    } catch (err: any) {
      alert(err.message);
    }
  };

  const handleNavigateDrive = (path: string) => {
    window.dispatchEvent(new CustomEvent('navigate-drive', { detail: { path } }));
  };

  return (
    <div class="tree" style={{ padding: '12px', height: '100%', overflow: 'auto' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '12px', padding: '0 8px' }}>
        <span style={{ fontSize: '11px', fontWeight: '600', textTransform: 'uppercase', color: 'var(--text-muted)' }}>Drive Folders</span>
        <button class="btn btn-ghost btn-sm" onClick={handleCreateFolder} title="New folder">+</button>
      </div>
      {loading ? <Spinner /> : (
        <ul style={{ listStyle: 'none' }}>
          <li class="tree-item">
            <button class="tree-item-content" style={{ fontWeight: 500 }} onClick={() => handleNavigateDrive('/')}>
              <span>🏠</span> <span>Root</span>
            </button>
          </li>
          {folders.map(folder => (
            <li key={folder.id} class="tree-item">
              <button class="tree-item-content" onClick={() => handleNavigateDrive(folder.path)}>
                <span>📁</span> <span>{folder.name}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ── Notes Sidebar ────────────────────────────────────────────────────────────
function NotesSidebar() {
  const [folders, setFolders] = useState<Array<any>>([]);
  const [loading, setLoading] = useState(true);
  const { request } = useApi();

  useEffect(() => {
    loadFolders();
  }, []);

  const loadFolders = async () => {
    try {
      const data = await request('/api/folders?flat=true');
      setFolders(data.folders || []);
    } catch (err) {
      console.error('Failed to load folders:', err);
    } finally {
      setLoading(false);
    }
  };

  const handleCreateFolder = async () => {
    const name = prompt('Folder name:');
    if (!name) return;
    try {
      await request('/api/folders', {
        method: 'POST',
        body: JSON.stringify({ name }),
      });
      loadFolders();
    } catch (err: any) {
      alert(err.message);
    }
  };

  const handleNavigateNotes = (folderId: string | null) => {
    window.dispatchEvent(new CustomEvent('navigate-notes', { detail: { folderId } }));
  };

  return (
    <div class="tree" style={{ padding: '12px', height: '100%', overflow: 'auto' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '12px', padding: '0 8px' }}>
        <span style={{ fontSize: '11px', fontWeight: '600', textTransform: 'uppercase', color: 'var(--text-muted)' }}>Notes Folders</span>
        <button class="btn btn-ghost btn-sm" onClick={handleCreateFolder} title="New folder">+</button>
      </div>
      {loading ? <Spinner /> : (
        <ul style={{ listStyle: 'none' }}>
          <li class="tree-item">
            <button class="tree-item-content" style={{ fontWeight: 500 }} onClick={() => handleNavigateNotes(null)}>
              <span>📝</span> <span>All Notes</span>
            </button>
          </li>
          {folders.map(folder => (
            <li key={folder.id} class="tree-item">
              <button class="tree-item-content" onClick={() => handleNavigateNotes(folder.id)}>
                <span>📁</span> <span>{folder.name}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ── Search Sidebar ───────────────────────────────────────────────────────────
function SearchSidebar() {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Array<any>>([]);
  const [loading, setLoading] = useState(false);
  const { request } = useApi();

  const handleSearch = async (q: string) => {
    setQuery(q);
    if (!q.trim()) { setResults([]); return; }
    setLoading(true);
    try {
      const data = await request(`/api/search/search?q=${encodeURIComponent(q)}&limit=20`);
      setResults(data.results || []);
    } catch (err) {
      console.error('Search failed:', err);
    } finally {
      setLoading(false);
    }
  };

  const handleOpenNote = (id: string) => {
    // Switch to Notes; NotesView picks up the pending note when it mounts
    pendingNoteId.value = id;
    window.dispatchEvent(new CustomEvent('switch-tab', { detail: { tab: 'notes' } }));
  };

  return (
    <div style={{ padding: '12px', height: '100%', display: 'flex', flexDirection: 'column' }}>
      <div style={{ marginBottom: '12px' }}>
        <input
          class="input input-lg"
          type="search"
          placeholder="Search notes..."
          value={query}
          onInput={(e: Event) => handleSearch((e.target as HTMLInputElement).value)}
          autoFocus
        />
      </div>
      <div style={{ flex: 1, overflow: 'auto' }}>
        {loading ? <Spinner /> : results.length === 0 ? (
          <div class="empty-state" style={{ padding: '24px' }}>
            <div class="empty-state-icon">🔍</div>
            <div class="empty-state-title">No results</div>
            <div class="empty-state-desc">Try a different search term</div>
          </div>
        ) : (
          <ul style={{ listStyle: 'none' }}>
            {results.map(note => (
              <li key={note.id} class="tree-item" style={{ marginBottom: '8px' }}>
                <button class="tree-item-content" onClick={() => handleOpenNote(note.id)}>
                  <span>{note.favorite ? '⭐' : '📝'}</span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div class="file-name">{note.title || 'Untitled'}</div>
                    <div class="file-meta">{formatDate(note.updated_at)}</div>
                  </div>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

// ── Search View ──────────────────────────────────────────────────────────────
function SearchView() {
  return (
    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', textAlign: 'center', padding: '48px' }}>
      <div class="empty-state-icon" style={{ fontSize: '64px' }}>🔍</div>
      <h2 style={{ marginTop: '16px', fontSize: '24px' }}>Search</h2>
      <p style={{ color: 'var(--text-muted)', marginTop: '8px', maxWidth: '400px' }}>
        Use the sidebar to search across all your notes. Results appear instantly as you type.
      </p>
    </div>
  );
}

export default App;