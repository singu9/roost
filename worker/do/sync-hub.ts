// ─────────────────────────────────────────────────────────────────────────────
// sync-hub.ts — Durable Object for realtime sync (Notetion M3/M4)
// ─────────────────────────────────────────────────────────────────────────────

import type { DurableObject } from '@cloudflare/workers-types';

export interface SyncMessage {
  type: 'note_update' | 'folder_update' | 'settings_update' | 'cursor' | 'presence';
  payload: any;
  accountId: string;
  clientId: string;
  timestamp: number;
}

export class SyncHub implements DurableObject {
  private sessions: Map<string, WebSocket> = new Map();
  private accountId: string;

  constructor(private state: DurableObjectState, private env: any) {
    this.accountId = state.id.toString();
  }

  async fetch(request: Request): Promise<Response> {
    const upgradeHeader = request.headers.get('Upgrade');
    if (upgradeHeader !== 'websocket') {
      return new Response('Expected WebSocket', { status: 400 });
    }

    const url = new URL(request.url);
    const clientId = url.searchParams.get('clientId') || crypto.randomUUID();
    const [client, server] = Object.values(new WebSocketPair());

    this.sessions.set(clientId, server);
    server.accept();

    // Send welcome message
    server.send(JSON.stringify({ type: 'welcome', clientId, accountId: this.accountId }));

    server.addEventListener('message', (event) => {
      try {
        const msg: SyncMessage = JSON.parse(event.data);
        this.broadcast(msg, clientId);
      } catch (err) {
        console.error('[SyncHub] Invalid message:', err);
      }
    });

    server.addEventListener('close', () => {
      this.sessions.delete(clientId);
      this.broadcast({
        type: 'presence',
        payload: { clientId, online: false },
        accountId: this.accountId,
        clientId,
        timestamp: Date.now(),
      }, clientId);
    });

    return new Response(null, { status: 101, webSocket: client });
  }

  private broadcast(msg: SyncMessage, excludeClientId?: string): void {
    const data = JSON.stringify(msg);
    for (const [id, ws] of this.sessions) {
      if (id !== excludeClientId && ws.readyState === WebSocket.OPEN) {
        ws.send(data);
      }
    }
  }
}