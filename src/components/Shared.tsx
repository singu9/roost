// ─────────────────────────────────────────────────────────────────────────────
// Shared.tsx — Reusable UI components
// ─────────────────────────────────────────────────────────────────────────────

import { Component, h } from 'preact';
import { useState, useEffect, useCallback, useRef } from 'preact/hooks';
import { signal, computed, effect } from '@preact/signals';
import { auth } from '../main';

// ── Toast System ─────────────────────────────────────────────────────────────
const toasts = signal<Array<{ id: string; type: 'success' | 'error' | 'warning' | 'info'; message: string }>>([]);

export function showToast(type: 'success' | 'error' | 'warning' | 'info', message: string) {
  const id = crypto.randomUUID();
  toasts.value = [...toasts.value, { id, type, message }];
  setTimeout(() => {
    toasts.value = toasts.value.filter(t => t.id !== id);
  }, 4000);
}

export function ToastContainer() {
  return (
    <div class="toast-container">
      {toasts.value.map(t => (
        <div key={t.id} class={`toast ${t.type}`}>
          <span>{t.message}</span>
        </div>
      ))}
    </div>
  );
}

// ── Modal ────────────────────────────────────────────────────────────────────
interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  children: any;
  footer?: any;
  size?: 'sm' | 'md' | 'lg';
}

export function Modal({ isOpen, onClose, title, children, footer, size = 'md' }: ModalProps) {
  if (!isOpen) return null;

  const handleOverlayClick = (e: MouseEvent) => {
    if (e.target === e.currentTarget) onClose();
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') onClose();
  };

  useEffect(() => {
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, []);

  const sizes = { sm: '400px', md: '560px', lg: '720px' };

  return (
    <div class="modal-overlay" onClick={handleOverlayClick} role="dialog" aria-modal="true" aria-labelledby="modal-title">
      <div class="modal" style={{ maxWidth: sizes[size] }}>
        <div class="modal-header">
          <h2 id="modal-title" class="modal-title">{title}</h2>
          <button class="btn btn-ghost btn-icon" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <div class="modal-body">{children}</div>
        {footer && <div class="modal-footer">{footer}</div>}
      </div>
    </div>
  );
}

// ── Context Menu ─────────────────────────────────────────────────────────────
interface ContextMenuItem {
  label: string;
  onClick?: () => void;
  danger?: boolean;
  disabled?: boolean;
  icon?: string;
}

interface ContextMenuProps {
  items: ContextMenuItem[];
  x: number;
  y: number;
  onClose: () => void;
}

export function ContextMenu({ items, x, y, onClose }: ContextMenuProps) {
  useEffect(() => {
    const handleClick = () => onClose();
    const handleKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('click', handleClick);
    document.addEventListener('keydown', handleKeyDown);
    return () => { document.removeEventListener('click', handleClick); document.removeEventListener('keydown', handleKeyDown); };
  }, [onClose]);

  return (
    <div class="context-menu" style={{ left: x, top: y }} role="menu">
      {items.map((item, i) => (
        item.label === 'separator' ? (
          <div key={i} class="context-menu-separator" />
        ) : (
          <button
            key={i}
            class={`context-menu-item ${item.danger ? 'danger' : ''} ${item.disabled ? '' : ''}`}
            onClick={() => { if (!item.disabled && item.onClick) { item.onClick(); onClose(); } }}
            disabled={item.disabled}
            role="menuitem"
          >
            {item.icon && <span>{item.icon}</span>}
            {item.label}
          </button>
        )
      ))}
    </div>
  );
}

// ── Confirm Dialog ───────────────────────────────────────────────────────────
export function confirmDialog(message: string, onConfirm: () => void, options?: { title?: string; confirmText?: string; danger?: boolean }) {
  const [open, setOpen] = useState(true);
  return (
    <Modal
      isOpen={open}
      onClose={() => setOpen(false)}
      title={options?.title || 'Confirm'}
      size="sm"
    >
      <p style={{ marginBottom: '16px', color: 'var(--text-secondary)' }}>{message}</p>
      <div class="modal-footer" slot="footer">
        <button class="btn btn-secondary" onClick={() => setOpen(false)}>Cancel</button>
        <button class={`btn ${options?.danger ? 'btn-danger' : 'btn-primary'}`} onClick={() => { onConfirm(); setOpen(false); }}>
          {options?.confirmText || 'Confirm'}
        </button>
      </div>
    </Modal>
  );
}

// ── Dropdown Menu ────────────────────────────────────────────────────────────
interface DropdownItem {
  label: string;
  onClick: () => void;
  danger?: boolean;
  disabled?: boolean;
  icon?: string;
}

interface DropdownProps {
  trigger: any;
  items: DropdownItem[];
}

export function Dropdown({ trigger, items }: DropdownProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('click', handleClick);
    return () => document.removeEventListener('click', handleClick);
  }, []);

  return (
    <div class="dropdown" ref={ref}>
      <div onClick={() => setOpen(!open)}>{trigger}</div>
      {open && (
        <div class="context-menu" style={{ position: 'absolute', top: '100%', right: 0, marginTop: '4px', zIndex: 200 }}>
          {items.map((item, i) => item.label === 'separator' ? (
            <div key={i} class="context-menu-separator" />
          ) : (
            <button
              key={i}
              class={`context-menu-item ${item.danger ? 'danger' : ''}`}
              onClick={() => { item.onClick(); setOpen(false); }}
              disabled={item.disabled}
            >
              {item.icon && <span>{item.icon}</span>}
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ── Loading Spinner ──────────────────────────────────────────────────────────
export function Spinner({ size = 20 }: { size?: number }) {
  return (
    <div class="spinner" style={{ width: `${size}px`, height: `${size}px` }} aria-label="Loading" />
  );
}

// ── Empty State ──────────────────────────────────────────────────────────────
interface EmptyStateProps {
  icon: string;
  title: string;
  description?: string;
  action?: { label: string; onClick: () => void };
}

export function EmptyState({ icon, title, description, action }: EmptyStateProps) {
  return (
    <div class="empty-state">
      <div class="empty-state-icon">{icon}</div>
      <div class="empty-state-title">{title}</div>
      {description && <div class="empty-state-desc">{description}</div>}
      {action && (
        <button class="btn btn-primary" style={{ marginTop: '16px' }} onClick={action.onClick}>
          {action.label}
        </button>
      )}
    </div>
  );
}

// ── Avatar/Initials ──────────────────────────────────────────────────────────
export function Avatar({ name, size = 32 }: { name: string; size?: number }) {
  const initials = name
    .split(' ')
    .map(n => n[0])
    .join('')
    .toUpperCase()
    .slice(0, 2);
  const hue = name.split('').reduce((acc, c) => acc + c.charCodeAt(0), 0) % 360;
  return (
    <div
      style={{
        flexShrink: 0,
        width: `${size}px`,
        height: `${size}px`,
        borderRadius: '50%',
        background: `hsl(${hue}, 60%, 40%)`,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        fontSize: `${Math.round(size * 0.4)}px`,
        fontWeight: 600,
        color: 'white',
      }}
    >
      {initials}
    </div>
  );
}

// ── Formatters ───────────────────────────────────────────────────────────────
export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatDate(ms: number): string {
  const date = new Date(ms);
  const now = new Date();
  const diff = now.getTime() - date.getTime();
  if (diff < 60000) return 'Just now';
  if (diff < 3600000) return `${Math.floor(diff / 60000)}m ago`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)}h ago`;
  if (diff < 604800000) return `${Math.floor(diff / 86400000)}d ago`;
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export function formatDateTime(ms: number): string {
  return new Date(ms).toLocaleString(undefined, {
    month: 'short', day: 'numeric', year: 'numeric',
    hour: '2-digit', minute: '2-digit'
  });
}

// ── File Icon ────────────────────────────────────────────────────────────────
export function FileIcon({ mime, isFolder, name }: { mime?: string; isFolder?: boolean; name: string }) {
  if (isFolder) return '📁';
  const ext = name.slice(name.lastIndexOf('.')).toLowerCase();
  const icons: Record<string, string> = {
    '.md': '📝', '.txt': '📄', '.json': '📋', '.js': '📜', '.ts': '📜',
    '.html': '🌐', '.css': '🎨', '.pdf': '📕',
    '.png': '🖼️', '.jpg': '🖼️', '.jpeg': '🖼️', '.gif': '🖼️', '.webp': '🖼️', '.svg': '🖼️',
    '.mp4': '🎬', '.webm': '🎬', '.mov': '🎬',
    '.mp3': '🎵', '.wav': '🎵', '.ogg': '🎵',
    '.zip': '📦', '.gz': '📦', '.tar': '📦',
  };
  return icons[ext] || '📄';
}

// ── useApi hook ──────────────────────────────────────────────────────────────
export function useApi() {
  const request = useCallback(async (path: string, options: RequestInit = {}) => {
    const res = await fetch(path, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...options.headers,
      },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }, []);

  return { request };
}

/** A note to open once the Notes view is showing (set by search). */
export const pendingNoteId = signal<string | null>(null);
