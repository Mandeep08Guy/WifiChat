import { DurableObject } from "cloudflare:workers";
import type { Env } from "./index";

export interface FileInitParams {
  scopeKey: string; // "pub:<ipHash>" or "priv:<roomId>"
  authHash: string; // "" for public, sha256(authVerifier) for private
  ownerHash: string; // sha256(senderToken)
  networkHash?: string; // sha256(salt:wifi:ip) when private room is Wi-Fi-only
  totalChunks: number;
  totalBytes: number;
  ttlMs?: number;
}

interface FileMeta {
  scopeKey: string;
  authHash: string;
  ownerHash: string;
  networkHash?: string;
  totalChunks: number;
  totalBytes: number;
  expiresAt: number;
}

const FILE_TTL_MS = 60 * 60 * 1000; // 1 hour default
const MIN_FILE_TTL_MS = 60 * 1000; // 1 minute min
const MAX_FILE_TTL_MS = 5 * 60 * 60 * 1000; // 5 hours max
const ROOM_LIFETIME_FILE_SAFETY_TTL_MS = 24 * 60 * 60 * 1000; // 24h safety cap for room-lifetime uploads
const MAX_FILE_BYTES = 200 * 1024 * 1024; // 200 MB
export const MAX_CHUNK_BYTES = 4 * 1024 * 1024; // 4 MB safety ceiling per chunk

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export class FileStore extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS chunks (
          idx INTEGER PRIMARY KEY,
          data BLOB NOT NULL
        );
      `);
    });
  }

  async initFile(params: FileInitParams): Promise<{ ok: boolean; error?: string }> {
    if (
      !Number.isFinite(params.totalBytes) ||
      params.totalBytes <= 0 ||
      params.totalBytes > MAX_FILE_BYTES
    ) {
      return { ok: false, error: "File exceeds the 200 MB limit." };
    }
    if (
      !Number.isInteger(params.totalChunks) ||
      params.totalChunks < 1 ||
      params.totalChunks > 256
    ) {
      return { ok: false, error: "Invalid chunk count." };
    }

    const ttlMs =
      params.ttlMs === 0 && params.scopeKey.startsWith("priv:")
        ? ROOM_LIFETIME_FILE_SAFETY_TTL_MS
        : typeof params.ttlMs === "number" &&
          Number.isFinite(params.ttlMs) &&
          params.ttlMs >= MIN_FILE_TTL_MS &&
          params.ttlMs <= MAX_FILE_TTL_MS
        ? Math.round(params.ttlMs)
        : FILE_TTL_MS;

    const meta: FileMeta = {
      scopeKey: params.scopeKey,
      authHash: params.authHash,
      ownerHash: params.ownerHash,
      networkHash: params.networkHash ? params.networkHash.trim().toLowerCase() : undefined,
      totalChunks: params.totalChunks,
      totalBytes: params.totalBytes,
      expiresAt: Date.now() + ttlMs,
    };

    await this.ctx.storage.put("meta", meta);
    await this.ctx.storage.setAlarm(meta.expiresAt);
    return { ok: true };
  }

  private async getValidMeta(): Promise<FileMeta | null> {
    const meta = await this.ctx.storage.get<FileMeta>("meta");
    if (!meta) return null;
    if (Date.now() > meta.expiresAt) {
      await this.wipe();
      return null;
    }
    return meta;
  }

  private isAuthorized(
    meta: FileMeta,
    scopeKey: string,
    authHash: string,
    callerNetworkHash = ""
  ): boolean {
    if (!constantTimeEqual(meta.scopeKey, scopeKey)) return false;
    if (meta.authHash && !constantTimeEqual(meta.authHash, authHash)) return false;
    if (meta.networkHash) {
      const cleanCaller = callerNetworkHash.trim().toLowerCase();
      if (!cleanCaller || !constantTimeEqual(meta.networkHash, cleanCaller)) return false;
    }
    return true;
  }

  async putChunk(
    index: number,
    bytes: ArrayBuffer,
    scopeKey: string,
    authHash: string,
    ownerHash: string,
    callerNetworkHash = ""
  ): Promise<{ ok: boolean; status: number; error?: string }> {
    const meta = await this.getValidMeta();
    if (!meta) return { ok: false, status: 404, error: "File upload session not found or expired." };
    if (
      !this.isAuthorized(meta, scopeKey, authHash, callerNetworkHash) ||
      !constantTimeEqual(meta.ownerHash, ownerHash)
    ) {
      return { ok: false, status: 403, error: "Unauthorized upload." };
    }
    if (!Number.isInteger(index) || index < 0 || index >= meta.totalChunks) {
      return { ok: false, status: 400, error: "Invalid chunk index." };
    }
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_CHUNK_BYTES) {
      return { ok: false, status: 400, error: "Invalid chunk size." };
    }

    const row = this.ctx.storage.sql
      .exec<{ otherBytes: number }>(
        "SELECT COALESCE(SUM(CASE WHEN idx != ? THEN LENGTH(data) ELSE 0 END), 0) AS otherBytes FROM chunks",
        index
      )
      .one();
    const maxAllowedBytes = Math.min(MAX_FILE_BYTES, meta.totalBytes) + meta.totalChunks * 64;
    if ((row?.otherBytes ?? 0) + bytes.byteLength > maxAllowedBytes) {
      return { ok: false, status: 413, error: "File exceeds declared upload size limit." };
    }

    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO chunks (idx, data) VALUES (?, ?)",
      index,
      new Uint8Array(bytes)
    );
    return { ok: true, status: 200 };
  }

  async getChunk(
    index: number,
    scopeKey: string,
    authHash: string,
    callerNetworkHash = ""
  ): Promise<{ ok: boolean; status: number; data?: Uint8Array; error?: string }> {
    const meta = await this.getValidMeta();
    if (!meta) return { ok: false, status: 410, error: "File is no longer available." };
    if (!this.isAuthorized(meta, scopeKey, authHash, callerNetworkHash)) {
      return { ok: false, status: 403, error: "Access denied." };
    }
    if (!Number.isInteger(index) || index < 0 || index >= meta.totalChunks) {
      return { ok: false, status: 400, error: "Invalid chunk index." };
    }

    const rows = this.ctx.storage.sql
      .exec<{ data: ArrayBuffer }>("SELECT data FROM chunks WHERE idx = ?", index)
      .toArray();
    if (rows.length === 0) {
      return { ok: false, status: 404, error: "Chunk missing." };
    }

    return { ok: true, status: 200, data: new Uint8Array(rows[0].data) };
  }

  async verifyOwnerAndScope(expectedScopeKey: string, ownerHash: string): Promise<boolean> {
    if (!ownerHash) return false;
    const meta = await this.getValidMeta();
    if (!meta) return false;
    if (!constantTimeEqual(meta.ownerHash, ownerHash)) return false;
    if (expectedScopeKey) {
      return constantTimeEqual(meta.scopeKey, expectedScopeKey);
    }
    return meta.scopeKey.startsWith("pub:");
  }

  async wipeIfScopeMatches(baseScopeKey: string): Promise<boolean> {
    if (!baseScopeKey) return false;
    const meta = await this.ctx.storage.get<FileMeta>("meta");
    if (!meta) return false;
    const allowed =
      constantTimeEqual(meta.scopeKey, baseScopeKey) ||
      meta.scopeKey.startsWith(`${baseScopeKey}:dm:`);
    if (!allowed) return false;
    await this.wipe();
    return true;
  }

  async wipe(): Promise<void> {
    this.ctx.storage.sql.exec("DELETE FROM chunks");
    await this.ctx.storage.delete("meta");
    await this.ctx.storage.deleteAlarm();
  }

  async deleteIfOwner(
    scopeKey: string,
    authHash: string,
    ownerHash: string,
    callerNetworkHash = ""
  ): Promise<{ ok: boolean; status: number; error?: string }> {
    const meta = await this.getValidMeta();
    if (!meta) return { ok: true, status: 200 };
    if (
      !this.isAuthorized(meta, scopeKey, authHash, callerNetworkHash) ||
      !constantTimeEqual(meta.ownerHash, ownerHash)
    ) {
      return { ok: false, status: 403, error: "Unauthorized file cancellation." };
    }
    await this.wipe();
    return { ok: true, status: 200 };
  }

  async alarm(): Promise<void> {
    await this.wipe();
  }
}
