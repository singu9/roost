// ─────────────────────────────────────────────────────────────────────────────
// main.tsx — Frontend entry point
// ─────────────────────────────────────────────────────────────────────────────

import { render } from 'preact';
import { signal } from '@preact/signals';
import App from './App';
// @ts-ignore - CSS modules not typed
import './styles/global.css';

// Global signals for auth state
export const auth = signal<{ account: { id: string; username: string; role: string } | null; loading: boolean }>({
  account: null,
  loading: true,
});

// Check auth on load
async function checkAuth() {
  try {
    const res = await fetch('/api/auth/me');
    if (res.ok) {
      const data = await res.json();
      auth.value = { account: data.account, loading: false };
    } else {
      auth.value = { account: null, loading: false };
    }
  } catch {
    auth.value = { account: null, loading: false };
  }
}

checkAuth();

// Render
render(<App />, document.getElementById('root')!);