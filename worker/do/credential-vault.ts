// ─────────────────────────────────────────────────────────────────────────────
// credential-vault.ts — Durable Object for encrypted credential storage (Notetion M8)
// Deprecated: credentials now sealed with BACKUP_ENCRYPTION_KEY in D1.
// Kept for migration compatibility (wrangler.jsonc migration v1 declares this class).
// ─────────────────────────────────────────────────────────────────────────────

import type { DurableObject } from '@cloudflare/workers-types';

export class CredentialVault implements DurableObject {
  constructor(private state: DurableObjectState, private env: any) {}

  async fetch(request: Request): Promise<Response> {
    return new Response('Not implemented', { status: 501 });
  }
}