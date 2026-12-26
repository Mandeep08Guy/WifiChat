import { DurableObject } from "cloudflare:workers";
import type { Env } from "./index";

export interface PublicFileMeta {
  fileId: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
  totalChunks: number;
}

export interface MentionRef {
  viewerId: string;
  name: string;
}

export interface ReplyRef {
  id: string;
  senderId?: string;
  senderName: string;
  preview: string;
}

export interface StoredMessage {
  id: string;
  encrypted: boolean;
  kind: "text" | "image" | "file";
  payload: string;
  imageData?: string;
  fileMeta?: PublicFileMeta;
  fileId?: string;
  mentions?: MentionRef[];
  replyTo?: ReplyRef;
  senderName: string;
  senderAvatar: string;
  senderId: string;
  ownerHash: string;
  deleted: boolean;
  deletedAt?: number;
  createdAt: number;
  expiresAt: number;
}

export interface StoredDM {
  id: string;
  senderId: string;
  recipientId: string;
  senderName: string;
  senderAvatar: string;
  senderPubJwk: Record<string, unknown> | null;
  recipientPubJwk: Record<string, unknown> | null;
  payload: string; // ECDH + AES-GCM encrypted JSON envelope
  fileId?: string;
  ownerHash: string;
  deleted: boolean;
  deletedAt?: number;
  createdAt: number;
  expiresAt: number;
}

export interface MemberSummary {
  viewerId: string;
  name: string;
  avatar: string;
  pubKeyJwk: Record<string, unknown> | null;
}

export interface KickedMemberSummary {
  viewerId: string;
  name: string;
  avatar: string;
  kickedAt: number;
}

interface SocketAttachment {
  clientId: string;
  viewerId: string;
  name: string;
  avatar: string;
  pubKeyJwk: Record<string, unknown> | null;
  isCreator?: boolean;
  msgTimestamps: number[];
  presenceTimestamps?: number[];
}

const CLIP_TTL_MS = 60 * 60 * 1000; // 1 hour default (and fixed for Public Wi-Fi)
const MIN_CLIP_TTL_MS = 60 * 1000; // 1 minute min for private rooms
const MAX_CLIP_TTL_MS = 5 * 60 * 60 * 1000; // 5 hours max for private rooms
const MAX_MESSAGES_PER_ROOM = 80;
const MAX_DMS_PER_ROOM = 120;
const MAX_WS_CHARS = 850_000;
const MAX_PUBLIC_TEXT_CHARS = 32_768;
const MAX_PUBLIC_IMAGE_CHARS = 650_000;
const MAX_AVATAR_CHARS = 12_000;
const RATE_LIMIT_WINDOW_MS = 10_000;
const RATE_LIMIT_MAX_MSGS = 20;
const PRESENCE_RATE_LIMIT_MAX = 15;

const SAFE_IMAGE_DATA_URL = /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i;
const SAFE_PRESET_AVATAR = /^preset:[a-z0-9_-]{1,24}$/i;

function sanitizeAvatar(raw: unknown): string {
  if (typeof raw !== "string") return "preset:fox";
  const trimmed = raw.trim();
  if (trimmed.length <= 64 && SAFE_PRESET_AVATAR.test(trimmed)) return trimmed;
  if (trimmed.length <= MAX_AVATAR_CHARS && SAFE_IMAGE_DATA_URL.test(trimmed)) return trimmed;
  return "preset:fox";
}

function sanitizePubJwk(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (
    obj.kty !== "EC" ||
    obj.crv !== "P-256" ||
    typeof obj.x !== "string" ||
    typeof obj.y !== "string" ||
    obj.x.length === 0 ||
    obj.x.length > 128 ||
    obj.y.length === 0 ||
    obj.y.length > 128
  ) {
    return null;
  }
  return { kty: "EC", crv: "P-256", x: obj.x, y: obj.y };
}

async function sha256Hex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function isPlaceholderMemberName(name: string): boolean {
  const trimmed = name.trim();
  return !trimmed || /^Device [A-F0-9]{4}$/i.test(trimmed);
}

export class ClipboardRoom extends DurableObject<Env> {
  private schemaReady = false;
  private lastSyncedCount: number | null = null;
  private lastDirectoryTouchAt = 0;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.ensureSchema();
      await this.migrateLegacyStorage();
    });
  }

  private ensureColumn(table: string, col: string, def: string): void {
    const cols = this.ctx.storage.sql
      .exec<{ name: string }>(`PRAGMA table_info(${table})`)
      .toArray();
    if (!cols.some((c) => c.name === col)) {
      this.ctx.storage.sql.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
    }
  }

  private ensureSchema(): void {
    if (this.schemaReady) return;
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS messages (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT UNIQUE NOT NULL,
        expires_at INTEGER NOT NULL,
        sender_id TEXT NOT NULL DEFAULT '',
        data TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_messages_expires ON messages (expires_at);
      CREATE TABLE IF NOT EXISTS dms (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT UNIQUE NOT NULL,
        expires_at INTEGER NOT NULL,
        sender_id TEXT NOT NULL DEFAULT '',
        recipient_id TEXT NOT NULL DEFAULT '',
        data TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_dms_expires ON dms (expires_at);
      CREATE TABLE IF NOT EXISTS viewer_tokens (
        viewer_id TEXT PRIMARY KEY,
        token_hash TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_viewer_tokens_updated ON viewer_tokens (updated_at);
      CREATE TABLE IF NOT EXISTS kicked_members (
        viewer_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        avatar TEXT NOT NULL,
        kicked_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS pending_files (
        file_id TEXT PRIMARY KEY,
        created_at INTEGER NOT NULL
      );
    `);
    this.ensureColumn("messages", "sender_id", "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn("dms", "sender_id", "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn("dms", "recipient_id", "TEXT NOT NULL DEFAULT ''");
    this.ctx.storage.sql.exec(`
      CREATE INDEX IF NOT EXISTS idx_messages_sender ON messages (sender_id);
      CREATE INDEX IF NOT EXISTS idx_dms_sender ON dms (sender_id);
      CREATE INDEX IF NOT EXISTS idx_dms_recipient ON dms (recipient_id);
    `);
    this.schemaReady = true;
  }

  private async migrateLegacyStorage(): Promise<void> {
    this.ensureSchema();
    const legacyMsgs = await this.ctx.storage.get<StoredMessage[]>("messages");
    if (Array.isArray(legacyMsgs)) {
      for (const msg of legacyMsgs) {
        if (!msg || typeof msg.id !== "string") continue;
        this.ctx.storage.sql.exec(
          "INSERT OR IGNORE INTO messages (id, expires_at, sender_id, data) VALUES (?, ?, ?, ?)",
          msg.id,
          typeof msg.expiresAt === "number" ? msg.expiresAt : Date.now() + CLIP_TTL_MS,
          typeof msg.senderId === "string" ? msg.senderId : "",
          JSON.stringify(msg)
        );
      }
      await this.ctx.storage.delete("messages");
    }

    const legacyDms = await this.ctx.storage.get<StoredDM[]>("dms");
    if (Array.isArray(legacyDms)) {
      for (const dm of legacyDms) {
        if (!dm || typeof dm.id !== "string") continue;
        this.ctx.storage.sql.exec(
          "INSERT OR IGNORE INTO dms (id, expires_at, sender_id, recipient_id, data) VALUES (?, ?, ?, ?, ?)",
          dm.id,
          typeof dm.expiresAt === "number" ? dm.expiresAt : Date.now() + CLIP_TTL_MS,
          typeof dm.senderId === "string" ? dm.senderId : "",
          typeof dm.recipientId === "string" ? dm.recipientId : "",
          JSON.stringify(dm)
        );
      }
      await this.ctx.storage.delete("dms");
    }

    // Backfill sender_id / recipient_id on migrated rows lacking them
    const unindexedMsgs = this.ctx.storage.sql
      .exec<{ seq: number; data: string }>("SELECT seq, data FROM messages WHERE sender_id = ''")
      .toArray();
    for (const row of unindexedMsgs) {
      try {
        const parsed = JSON.parse(row.data) as StoredMessage;
        if (parsed?.senderId) {
          this.ctx.storage.sql.exec(
            "UPDATE messages SET sender_id = ? WHERE seq = ?",
            parsed.senderId,
            row.seq
          );
        }
      } catch {}
    }
    const unindexedDms = this.ctx.storage.sql
      .exec<{ seq: number; data: string }>(
        "SELECT seq, data FROM dms WHERE sender_id = '' OR recipient_id = ''"
      )
      .toArray();
    for (const row of unindexedDms) {
      try {
        const parsed = JSON.parse(row.data) as StoredDM;
        if (parsed?.senderId || parsed?.recipientId) {
          this.ctx.storage.sql.exec(
            "UPDATE dms SET sender_id = ?, recipient_id = ? WHERE seq = ?",
            parsed.senderId || "",
            parsed.recipientId || "",
            row.seq
          );
        }
      } catch {}
    }

    // Migrate legacy KV kicked members into SQLite table
    const [legacyDetailed, legacyIds] = await Promise.all([
      this.ctx.storage.get<KickedMemberSummary[]>("kickedMembers"),
      this.ctx.storage.get<string[]>("kickedViewers"),
    ]);
    if (Array.isArray(legacyDetailed) || Array.isArray(legacyIds)) {
      for (const item of legacyDetailed || []) {
        if (item && typeof item.viewerId === "string" && item.viewerId) {
          this.ctx.storage.sql.exec(
            "INSERT OR REPLACE INTO kicked_members (viewer_id, name, avatar, kicked_at) VALUES (?, ?, ?, ?)",
            item.viewerId,
            typeof item.name === "string" && item.name.trim() ? item.name.trim().slice(0, 28) : "Guest",
            sanitizeAvatar(item.avatar),
            typeof item.kickedAt === "number" ? item.kickedAt : 0
          );
        }
      }
      for (const rawId of legacyIds || []) {
        if (typeof rawId === "string" && rawId) {
          this.ctx.storage.sql.exec(
            "INSERT OR IGNORE INTO kicked_members (viewer_id, name, avatar, kicked_at) VALUES (?, ?, ?, ?)",
            rawId,
            "Removed member",
            "preset:fox",
            0
          );
        }
      }
      await this.ctx.storage.delete(["kickedMembers", "kickedViewers"]);
    }
  }

  private async getRoomScopeKey(): Promise<string> {
    const stored = await this.ctx.storage.get<string>("roomKey");
    if (stored) return stored;
    const privId = await this.ctx.storage.get<string>("privateRoomId");
    return privId ? `priv:${privId}` : "";
  }

  private async wipeAssociatedFile(fileId?: string, preloadedBaseScope?: string): Promise<void> {
    if (!fileId || !/^[a-f0-9-]{36}$/i.test(fileId)) return;
    try {
      const baseScope = preloadedBaseScope !== undefined ? preloadedBaseScope : await this.getRoomScopeKey();
      if (!baseScope) return;
      const id = this.env.FILE_STORE.idFromName(fileId);
      await this.env.FILE_STORE.get(id).wipeIfScopeMatches(baseScope);
    } catch {
      // Ignore if already expired
    }
  }

  async registerPendingFile(fileId: string): Promise<void> {
    if (!/^[a-f0-9-]{36}$/i.test(fileId)) return;
    this.ensureSchema();
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO pending_files (file_id, created_at) VALUES (?, ?)",
      fileId,
      Date.now()
    );
  }

  private clearPendingFile(fileId?: string): void {
    if (!fileId || !/^[a-f0-9-]{36}$/i.test(fileId)) return;
    this.ensureSchema();
    this.ctx.storage.sql.exec("DELETE FROM pending_files WHERE file_id = ?", fileId);
  }

  private async purgeExpiredRows(now = Date.now()): Promise<boolean> {
    this.ensureSchema();
    const expiredMsgs = this.ctx.storage.sql
      .exec<{ data: string }>(
        "SELECT data FROM messages WHERE expires_at > 0 AND expires_at <= ?",
        now
      )
      .toArray();
    const expiredDms = this.ctx.storage.sql
      .exec<{ data: string }>("SELECT data FROM dms WHERE expires_at > 0 AND expires_at <= ?", now)
      .toArray();
    const changed = expiredMsgs.length > 0 || expiredDms.length > 0;
    if (changed) {
      const baseScope = await this.getRoomScopeKey();
      const fileIds: string[] = [];
      if (expiredMsgs.length > 0) {
        this.ctx.storage.sql.exec(
          "DELETE FROM messages WHERE expires_at > 0 AND expires_at <= ?",
          now
        );
        for (const row of expiredMsgs) {
          try {
            const parsed = JSON.parse(row.data) as StoredMessage;
            if (parsed?.fileId) fileIds.push(parsed.fileId);
          } catch {}
        }
      }
      if (expiredDms.length > 0) {
        this.ctx.storage.sql.exec(
          "DELETE FROM dms WHERE expires_at > 0 AND expires_at <= ?",
          now
        );
        for (const row of expiredDms) {
          try {
            const parsed = JSON.parse(row.data) as StoredDM;
            if (parsed?.fileId) fileIds.push(parsed.fileId);
          } catch {}
        }
      }
      if (fileIds.length > 0 && baseScope) {
        await Promise.allSettled(
          fileIds.map((fid) => this.wipeAssociatedFile(fid, baseScope))
        );
      }
      await this.refreshNextAlarm();
    }
    return changed;
  }

  private async refreshNextAlarm(): Promise<void> {
    this.ensureSchema();
    const minMsg = this.ctx.storage.sql
      .exec<{ next_exp: number | null }>(
        "SELECT MIN(expires_at) AS next_exp FROM messages WHERE expires_at > 0"
      )
      .one()?.next_exp;
    const minDm = this.ctx.storage.sql
      .exec<{ next_exp: number | null }>(
        "SELECT MIN(expires_at) AS next_exp FROM dms WHERE expires_at > 0"
      )
      .one()?.next_exp;
    const expiries = [minMsg, minDm].filter(
      (v): v is number => typeof v === "number" && Number.isFinite(v)
    );
    if (expiries.length === 0) {
      await this.ctx.storage.deleteAlarm();
      return;
    }
    await this.ctx.storage.setAlarm(Math.min(...expiries));
  }

  private async getActiveMessages(): Promise<StoredMessage[]> {
    this.ensureSchema();
    const now = Date.now();
    await this.purgeExpiredRows(now);

    const rows = this.ctx.storage.sql
      .exec<{ data: string }>("SELECT data FROM messages ORDER BY seq ASC")
      .toArray();
    const active: StoredMessage[] = [];
    for (const row of rows) {
      try {
        const parsed = JSON.parse(row.data) as StoredMessage;
        if (parsed && (parsed.expiresAt === 0 || parsed.expiresAt > now)) active.push(parsed);
      } catch {
        // Ignore malformed JSON
      }
    }
    return active;
  }

  private async appendMessage(msg: StoredMessage): Promise<void> {
    this.ensureSchema();
    this.ctx.storage.sql.exec(
      "INSERT INTO messages (id, expires_at, sender_id, data) VALUES (?, ?, ?, ?)",
      msg.id,
      msg.expiresAt,
      msg.senderId || "",
      JSON.stringify(msg)
    );
    const countRow = this.ctx.storage.sql
      .exec<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM messages")
      .one();
    const count = countRow?.cnt ?? 0;
    if (count > MAX_MESSAGES_PER_ROOM) {
      const excess = count - MAX_MESSAGES_PER_ROOM;
      const evicted = this.ctx.storage.sql
        .exec<{ seq: number; data: string }>(
          "SELECT seq, data FROM messages ORDER BY seq ASC LIMIT ?",
          excess
        )
        .toArray();
      if (evicted.length > 0) {
        const maxSeq = evicted[evicted.length - 1].seq;
        this.ctx.storage.sql.exec("DELETE FROM messages WHERE seq <= ?", maxSeq);
        const baseScope = await this.getRoomScopeKey();
        const fileIds: string[] = [];
        for (const row of evicted) {
          try {
            const parsed = JSON.parse(row.data) as StoredMessage;
            if (parsed?.fileId) fileIds.push(parsed.fileId);
          } catch {}
        }
        if (fileIds.length > 0 && baseScope) {
          await Promise.allSettled(
            fileIds.map((fid) => this.wipeAssociatedFile(fid, baseScope))
          );
        }
      }
    }
    await this.refreshNextAlarm();
  }

  private updateMessageRow(msg: StoredMessage): void {
    this.ensureSchema();
    this.ctx.storage.sql.exec(
      "UPDATE messages SET data = ?, expires_at = ?, sender_id = ? WHERE id = ?",
      JSON.stringify(msg),
      msg.expiresAt,
      msg.senderId || "",
      msg.id
    );
  }

  private async getActiveDMs(): Promise<StoredDM[]> {
    this.ensureSchema();
    const now = Date.now();
    await this.purgeExpiredRows(now);

    const rows = this.ctx.storage.sql
      .exec<{ data: string }>("SELECT data FROM dms ORDER BY seq ASC")
      .toArray();
    const active: StoredDM[] = [];
    for (const row of rows) {
      try {
        const parsed = JSON.parse(row.data) as StoredDM;
        if (parsed && (parsed.expiresAt === 0 || parsed.expiresAt > now)) active.push(parsed);
      } catch {
        // Ignore malformed JSON
      }
    }
    return active;
  }

  private async appendDM(dm: StoredDM): Promise<void> {
    this.ensureSchema();
    this.ctx.storage.sql.exec(
      "INSERT INTO dms (id, expires_at, sender_id, recipient_id, data) VALUES (?, ?, ?, ?, ?)",
      dm.id,
      dm.expiresAt,
      dm.senderId || "",
      dm.recipientId || "",
      JSON.stringify(dm)
    );
    const countRow = this.ctx.storage.sql
      .exec<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM dms")
      .one();
    const count = countRow?.cnt ?? 0;
    if (count > MAX_DMS_PER_ROOM) {
      const excess = count - MAX_DMS_PER_ROOM;
      const evicted = this.ctx.storage.sql
        .exec<{ seq: number; data: string }>(
          "SELECT seq, data FROM dms ORDER BY seq ASC LIMIT ?",
          excess
        )
        .toArray();
      if (evicted.length > 0) {
        const maxSeq = evicted[evicted.length - 1].seq;
        this.ctx.storage.sql.exec("DELETE FROM dms WHERE seq <= ?", maxSeq);
        const baseScope = await this.getRoomScopeKey();
        const fileIds: string[] = [];
        for (const row of evicted) {
          try {
            const parsed = JSON.parse(row.data) as StoredDM;
            if (parsed?.fileId) fileIds.push(parsed.fileId);
          } catch {}
        }
        if (fileIds.length > 0 && baseScope) {
          await Promise.allSettled(
            fileIds.map((fid) => this.wipeAssociatedFile(fid, baseScope))
          );
        }
      }
    }
    await this.refreshNextAlarm();
  }

  private updateDMRow(dm: StoredDM): void {
    this.ensureSchema();
    this.ctx.storage.sql.exec(
      "UPDATE dms SET data = ?, expires_at = ?, sender_id = ?, recipient_id = ? WHERE id = ?",
      JSON.stringify(dm),
      dm.expiresAt,
      dm.senderId || "",
      dm.recipientId || "",
      dm.id
    );
  }

  private toClientMessage(msg: StoredMessage) {
    if (msg.deleted) {
      return {
        id: msg.id,
        encrypted: msg.encrypted,
        kind: "text" as const,
        payload: "",
        senderName: msg.senderName,
        senderAvatar: msg.senderAvatar,
        senderId: msg.senderId,
        deleted: true,
        deletedAt: msg.deletedAt,
        createdAt: msg.createdAt,
        expiresAt: msg.expiresAt,
      };
    }

    return {
      id: msg.id,
      encrypted: msg.encrypted,
      kind: msg.kind,
      payload: msg.payload,
      imageData: msg.imageData,
      fileMeta: msg.fileMeta,
      mentions: msg.mentions,
      replyTo: msg.replyTo,
      senderName: msg.senderName,
      senderAvatar: msg.senderAvatar,
      senderId: msg.senderId,
      deleted: false,
      createdAt: msg.createdAt,
      expiresAt: msg.expiresAt,
    };
  }

  private toClientDM(dm: StoredDM) {
    return {
      id: dm.id,
      senderId: dm.senderId,
      recipientId: dm.recipientId,
      senderName: dm.senderName,
      senderAvatar: dm.senderAvatar,
      senderPubJwk: dm.senderPubJwk,
      recipientPubJwk: dm.recipientPubJwk,
      payload: dm.deleted ? "" : dm.payload,
      deleted: dm.deleted,
      deletedAt: dm.deletedAt,
      createdAt: dm.createdAt,
      expiresAt: dm.expiresAt,
    };
  }

  private getOnlineMembers(exclude?: WebSocket | Set<WebSocket>): MemberSummary[] {
    const byViewer = new Map<string, MemberSummary>();
    for (const ws of this.ctx.getWebSockets()) {
      if (exclude && (exclude instanceof Set ? exclude.has(ws) : ws === exclude)) continue;
      if (ws.readyState > WebSocket.OPEN) continue;
      const att = ws.deserializeAttachment() as SocketAttachment | null;
      if (!att?.viewerId) continue;
      const existing = byViewer.get(att.viewerId);
      if (!existing || (att.name && !existing.name) || (att.pubKeyJwk && !existing.pubKeyJwk)) {
        byViewer.set(att.viewerId, {
          viewerId: att.viewerId,
          name: att.name || existing?.name || "",
          avatar: att.avatar || existing?.avatar || "",
          pubKeyJwk: att.pubKeyJwk || existing?.pubKeyJwk || null,
        });
      }
    }
    return Array.from(byViewer.values());
  }

  private safeSend(ws: WebSocket, message: unknown): void {
    try {
      if (ws.readyState <= WebSocket.OPEN) {
        ws.send(typeof message === "string" ? message : JSON.stringify(message));
      }
    } catch {
      // Ignore closed or closing sockets
    }
  }

  private sendToViewers(viewerIds: string[], message: unknown): void {
    const encoded = JSON.stringify(message);
    const targetSet = new Set(viewerIds);
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() as SocketAttachment | null;
      if (!att?.viewerId || !targetSet.has(att.viewerId)) continue;
      this.safeSend(ws, encoded);
    }
  }

  private async syncDirectoryCount(count: number, privateRoomId?: string): Promise<void> {
    const rid = privateRoomId !== undefined ? privateRoomId : await this.ctx.storage.get<string>("privateRoomId");
    if (!rid || this.lastSyncedCount === count) return;
    this.lastSyncedCount = count;
    try {
      const dirId = this.env.ROOM_DIRECTORY.idFromName("global");
      const dir = this.env.ROOM_DIRECTORY.get(dirId);
      await dir.updateActiveCount(rid, count);
    } catch {
      this.lastSyncedCount = null;
    }
  }

  private async getRoomMessageTtlMs(): Promise<number> {
    const values = await this.ctx.storage.get(["privateRoomId", "messageTtlMs"]);
    const privateRoomId = values.get("privateRoomId") as string | undefined;
    if (!privateRoomId) return CLIP_TTL_MS;
    const stored = values.get("messageTtlMs") as number | undefined;
    if (stored === 0) return 0;
    if (
      typeof stored === "number" &&
      Number.isFinite(stored) &&
      stored >= MIN_CLIP_TTL_MS &&
      stored <= MAX_CLIP_TTL_MS
    ) {
      return Math.round(stored);
    }
    return CLIP_TTL_MS;
  }

  private async touchDirectoryActivity(): Promise<void> {
    const now = Date.now();
    if (now - this.lastDirectoryTouchAt < 30_000) return;
    const privateRoomId = await this.ctx.storage.get<string>("privateRoomId");
    if (!privateRoomId) return;
    this.lastDirectoryTouchAt = now;
    try {
      const dirId = this.env.ROOM_DIRECTORY.idFromName("global");
      const dir = this.env.ROOM_DIRECTORY.get(dirId);
      await dir.touchActivity(privateRoomId);
    } catch {
      this.lastDirectoryTouchAt = 0;
    }
  }

  async wipeRoom(reason: "deleted" | "expired" = "deleted", idleTtlMs?: number): Promise<void> {
    this.ensureSchema();
    const baseScope = await this.getRoomScopeKey();
    const fileIds = new Set<string>();
    const msgRows = this.ctx.storage.sql
      .exec<{ data: string }>("SELECT data FROM messages")
      .toArray();
    for (const row of msgRows) {
      try {
        const msg = JSON.parse(row.data) as StoredMessage;
        if (msg?.fileId) fileIds.add(msg.fileId);
      } catch {}
    }
    const dmRows = this.ctx.storage.sql
      .exec<{ data: string }>("SELECT data FROM dms")
      .toArray();
    for (const row of dmRows) {
      try {
        const dm = JSON.parse(row.data) as StoredDM;
        if (dm?.fileId) fileIds.add(dm.fileId);
      } catch {}
    }
    const pendingRows = this.ctx.storage.sql
      .exec<{ file_id: string }>("SELECT file_id FROM pending_files")
      .toArray();
    for (const row of pendingRows) {
      if (row?.file_id) fileIds.add(row.file_id);
    }
    if (fileIds.size > 0 && baseScope) {
      await Promise.allSettled(
        Array.from(fileIds).map((fid) => this.wipeAssociatedFile(fid, baseScope))
      );
    }

    const encoded = JSON.stringify({
      type: "room_deleted",
      reason,
      idleTtlMs: typeof idleTtlMs === "number" ? idleTtlMs : undefined,
    });
    for (const ws of this.ctx.getWebSockets()) {
      this.safeSend(ws, encoded);
      try {
        ws.close(4000, reason === "deleted" ? "Room deleted by creator" : "Room expired");
      } catch {
        // Ignore already-closed sockets
      }
    }

    await this.ctx.storage.deleteAll();
    await this.ctx.storage.deleteAlarm();
    this.schemaReady = false;
    this.lastSyncedCount = null;
    this.lastDirectoryTouchAt = 0;
  }

  private broadcast(message: unknown, exclude?: WebSocket | Set<WebSocket>): void {
    const encoded = JSON.stringify(message);
    for (const ws of this.ctx.getWebSockets()) {
      if (exclude && (exclude instanceof Set ? exclude.has(ws) : ws === exclude)) continue;
      this.safeSend(ws, encoded);
    }
  }

  private async readKickedMembers(): Promise<KickedMemberSummary[]> {
    this.ensureSchema();
    const rows = this.ctx.storage.sql
      .exec<{ viewer_id: string; name: string; avatar: string; kicked_at: number }>(
        "SELECT viewer_id, name, avatar, kicked_at FROM kicked_members ORDER BY kicked_at DESC LIMIT 200"
      )
      .toArray();
    return rows.map((r) => ({
      viewerId: r.viewer_id,
      name: r.name || "Guest",
      avatar: sanitizeAvatar(r.avatar),
      kickedAt: r.kicked_at || 0,
    }));
  }

  async isViewerKicked(viewerId: string): Promise<boolean> {
    if (!viewerId) return false;
    this.ensureSchema();
    const row = this.ctx.storage.sql
      .exec<{ viewer_id: string }>(
        "SELECT viewer_id FROM kicked_members WHERE viewer_id = ?",
        viewerId
      )
      .toArray()[0];
    return Boolean(row);
  }

  async authorizeViewerForFile(
    viewerId: string,
    viewerToken: string,
    checkKicked: boolean
  ): Promise<{ ok: boolean; status: number; error?: string }> {
    if (!/^[a-z0-9-]{8,64}$/i.test(viewerId) || !viewerToken || viewerToken.length < 16 || viewerToken.length > 128) {
      return { ok: false, status: 400, error: "Invalid viewer identity." };
    }
    this.ensureSchema();
    if (checkKicked && (await this.isViewerKicked(viewerId))) {
      return { ok: false, status: 403, error: "You were removed from this room by the host." };
    }
    const existingTokenRow = this.ctx.storage.sql
      .exec<{ token_hash: string }>(
        "SELECT token_hash FROM viewer_tokens WHERE viewer_id = ?",
        viewerId
      )
      .toArray()[0];
    const candidateHash = await sha256Hex(`vt:${viewerToken}`);
    if (existingTokenRow) {
      if (!constantTimeEqual(existingTokenRow.token_hash, candidateHash)) {
        return { ok: false, status: 403, error: "Session identity mismatch." };
      }
      this.ctx.storage.sql.exec(
        "UPDATE viewer_tokens SET updated_at = ? WHERE viewer_id = ?",
        Date.now(),
        viewerId
      );
    } else {
      this.ctx.storage.sql.exec(
        "INSERT INTO viewer_tokens (viewer_id, token_hash, updated_at) VALUES (?, ?, ?)",
        viewerId,
        candidateHash,
        Date.now()
      );
    }
    return { ok: true, status: 200 };
  }

  async listKickedMembers(): Promise<KickedMemberSummary[]> {
    const privateRoomId = await this.ctx.storage.get<string>("privateRoomId");
    if (!privateRoomId) return [];
    return this.readKickedMembers();
  }

  async kickViewer(
    targetViewerId: string,
    fallbackName = "",
    fallbackAvatar = ""
  ): Promise<{ kickedCount: number; kicked: KickedMemberSummary[] }> {
    const privateRoomId = await this.ctx.storage.get<string>("privateRoomId");
    if (!privateRoomId || !targetViewerId) {
      return { kickedCount: 0, kicked: [] };
    }

    let resolvedName = "";
    let resolvedAvatar = "";
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() as SocketAttachment | null;
      if (att?.viewerId !== targetViewerId) continue;
      if (!resolvedName && att.name) resolvedName = att.name;
      if (!resolvedAvatar && att.avatar) resolvedAvatar = att.avatar;
    }

    const cleanName =
      (resolvedName || fallbackName || "Guest").trim().slice(0, 28) || "Guest";
    const cleanAvatar = sanitizeAvatar(resolvedAvatar || fallbackAvatar || "preset:fox");
    this.ensureSchema();
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO kicked_members (viewer_id, name, avatar, kicked_at) VALUES (?, ?, ?, ?)",
      targetViewerId,
      cleanName,
      cleanAvatar,
      Date.now()
    );
    const kicked = await this.readKickedMembers();

    const closed = new Set<WebSocket>();
    const encoded = JSON.stringify({
      type: "kicked",
      roomId: privateRoomId,
      message: "You were removed from the room by the host.",
    });

    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() as SocketAttachment | null;
      if (att?.viewerId !== targetViewerId) continue;
      closed.add(ws);
      this.safeSend(ws, encoded);
      try {
        ws.close(4001, "Removed by room host");
      } catch {
        // Ignore already-closed sockets
      }
    }

    if (closed.size > 0) {
      await this.broadcastPresence(closed);
    }
    return { kickedCount: closed.size, kicked };
  }

  async unkickViewer(
    targetViewerId: string
  ): Promise<{ unKicked: boolean; kicked: KickedMemberSummary[] }> {
    const privateRoomId = await this.ctx.storage.get<string>("privateRoomId");
    if (!privateRoomId || !targetViewerId) {
      return { unKicked: false, kicked: [] };
    }
    this.ensureSchema();
    const hadRow = Boolean(
      this.ctx.storage.sql
        .exec<{ viewer_id: string }>(
          "SELECT viewer_id FROM kicked_members WHERE viewer_id = ?",
          targetViewerId
        )
        .toArray()[0]
    );
    if (hadRow) {
      this.ctx.storage.sql.exec("DELETE FROM kicked_members WHERE viewer_id = ?", targetViewerId);
    }
    const kicked = await this.readKickedMembers();
    return { unKicked: hadRow, kicked };
  }

  private getTakenNames(
    excludeViewerId: string,
    activeMessages: StoredMessage[]
  ): Set<string> {
    const taken = new Set<string>();
    for (const m of this.getOnlineMembers()) {
      if (m.viewerId !== excludeViewerId && !isPlaceholderMemberName(m.name)) {
        taken.add(m.name.trim().toLowerCase());
      }
    }
    for (const msg of activeMessages) {
      if (
        !msg.encrypted &&
        msg.senderId !== excludeViewerId &&
        !isPlaceholderMemberName(msg.senderName)
      ) {
        taken.add(msg.senderName.trim().toLowerCase());
      }
    }
    return taken;
  }

  private resolveUniqueMemberName(
    baseName: string,
    takenLower: Set<string>
  ): string {
    const clean = baseName.trim().slice(0, 28);
    if (!takenLower.has(clean.toLowerCase())) return clean;
    const stem = clean.replace(/(\s+(?:[2-9]|[1-9]\d{1,2}))+$/, "").trim() || clean;
    if (!takenLower.has(stem.toLowerCase())) return stem;
    for (let i = 2; i < 500; i++) {
      const suffix = ` ${i}`;
      const candidate = `${stem.slice(0, Math.max(1, 28 - suffix.length)).trimEnd()}${suffix}`;
      if (!takenLower.has(candidate.toLowerCase())) {
        return candidate;
      }
    }
    return `${stem.slice(0, 20)}-${crypto.randomUUID().slice(0, 4)}`;
  }

  private async getVisibilitySettings(): Promise<{
    privateRoomId: string;
    showMembers: boolean;
    showOnlineCount: boolean;
    visibilityVersion: number;
  }> {
    const vals = await this.ctx.storage.get([
      "privateRoomId",
      "showMembers",
      "showOnlineCount",
      "visibilityVersion",
    ]);
    const privateRoomId = (vals.get("privateRoomId") as string) || "";
    const showMembers = vals.get("showMembers") !== false;
    const showOnlineCount = vals.get("showOnlineCount") !== false;
    const rawVer = vals.get("visibilityVersion");
    const visibilityVersion =
      typeof rawVer === "number" && Number.isFinite(rawVer) ? rawVer : 0;
    return { privateRoomId, showMembers, showOnlineCount, visibilityVersion };
  }

  async setVisibilitySettings(settings: {
    showMembers?: boolean;
    showOnlineCount?: boolean;
    version?: number;
  }): Promise<void> {
    const cur = await this.getVisibilitySettings();
    const nextVer =
      typeof settings.version === "number" && Number.isFinite(settings.version)
        ? settings.version
        : cur.visibilityVersion + 1;
    if (nextVer < cur.visibilityVersion) {
      return;
    }
    const updates: Record<string, unknown> = { visibilityVersion: nextVer };
    if (typeof settings.showMembers === "boolean") {
      updates.showMembers = settings.showMembers;
    }
    if (typeof settings.showOnlineCount === "boolean") {
      updates.showOnlineCount = settings.showOnlineCount;
    }
    await this.ctx.storage.put(updates);
    await this.broadcastPresence();
  }

  async setMembersVisibility(showMembers: boolean): Promise<void> {
    await this.setVisibilitySettings({ showMembers });
  }

  private async broadcastPresence(exclude?: WebSocket | Set<WebSocket>): Promise<void> {
    const members = this.getOnlineMembers(exclude);
    const vis = await this.getVisibilitySettings();
    const isPrivate = Boolean(vis.privateRoomId);
    const openSockets = this.ctx
      .getWebSockets()
      .filter(
        (w) =>
          w.readyState <= WebSocket.OPEN &&
          !(exclude && (exclude instanceof Set ? exclude.has(w) : w === exclude))
      );
    const devices = members.length || openSockets.length;
    if (!isPrivate || (vis.showMembers && vis.showOnlineCount)) {
      this.broadcast(
        {
          type: "presence",
          devices,
          showMembers: true,
          showOnlineCount: true,
          members,
        },
        exclude
      );
    } else {
      for (const ws of openSockets) {
        const att = ws.deserializeAttachment() as SocketAttachment | null;
        const canSeeAll = Boolean(att?.isCreator);
        const visibleMembers =
          canSeeAll || (vis.showMembers && vis.showOnlineCount)
            ? members
            : members.filter((m) => m.viewerId === att?.viewerId);
        this.safeSend(ws, {
          type: "presence",
          devices: canSeeAll || vis.showOnlineCount ? devices : null,
          showMembers: vis.showMembers,
          showOnlineCount: vis.showOnlineCount,
          members: visibleMembers,
        });
      }
    }
    if (isPrivate) {
      await this.syncDirectoryCount(devices, vis.privateRoomId);
    }
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected WebSocket", { status: 426 });
    }

    this.ensureSchema();
    const url = new URL(request.url);
    const rawViewer = (url.searchParams.get("viewerId") || "").trim();
    const rawViewerToken = (url.searchParams.get("viewerToken") || "").trim();
    const viewerId = /^[a-z0-9-]{8,64}$/i.test(rawViewer) ? rawViewer : crypto.randomUUID();

    const privateRoomId = request.headers.get("X-Private-Room-Id");
    const isCreator = Boolean(privateRoomId && request.headers.get("X-Is-Creator") === "1");
    if (privateRoomId && (await this.isViewerKicked(viewerId))) {
      return new Response("You were removed from this room by the host.", { status: 403 });
    }

    const existingTokenRow = this.ctx.storage.sql
      .exec<{ token_hash: string }>(
        "SELECT token_hash FROM viewer_tokens WHERE viewer_id = ?",
        viewerId
      )
      .toArray()[0];

    if (rawViewerToken) {
      if (rawViewerToken.length < 16 || rawViewerToken.length > 128) {
        return new Response("Invalid viewer authentication token.", { status: 400 });
      }
      const candidateHash = await sha256Hex(`vt:${rawViewerToken}`);
      if (existingTokenRow) {
        if (!constantTimeEqual(existingTokenRow.token_hash, candidateHash)) {
          return new Response("Session identity mismatch.", { status: 403 });
        }
        this.ctx.storage.sql.exec(
          "UPDATE viewer_tokens SET updated_at = ? WHERE viewer_id = ?",
          Date.now(),
          viewerId
        );
      } else {
        this.ctx.storage.sql.exec(
          "INSERT INTO viewer_tokens (viewer_id, token_hash, updated_at) VALUES (?, ?, ?)",
          viewerId,
          candidateHash,
          Date.now()
        );
      }
    } else if (existingTokenRow) {
      return new Response("Authentication token required for this identity.", { status: 403 });
    }

    const roomKeyHeader = (request.headers.get("X-Room-Key") || "").trim();
    const metaUpdates: Record<string, unknown> = {};
    if (roomKeyHeader) metaUpdates.roomKey = roomKeyHeader;

    let initShowMembers = true;
    let initShowOnlineCount = true;
    if (privateRoomId) {
      metaUpdates.privateRoomId = privateRoomId;
      const curVis = await this.getVisibilitySettings();
      const rawVerHeader = request.headers.get("X-Visibility-Version");
      const headerVer =
        rawVerHeader !== null && rawVerHeader !== "" ? Number(rawVerHeader) : 0;
      initShowMembers = curVis.showMembers;
      initShowOnlineCount = curVis.showOnlineCount;
      if (headerVer >= curVis.visibilityVersion) {
        const rawShowMembersHeader = request.headers.get("X-Show-Members");
        const rawShowCountHeader = request.headers.get("X-Show-Online-Count");
        if (rawShowMembersHeader === "0" || rawShowMembersHeader === "1") {
          initShowMembers = rawShowMembersHeader === "1";
          metaUpdates.showMembers = initShowMembers;
        }
        if (rawShowCountHeader === "0" || rawShowCountHeader === "1") {
          initShowOnlineCount = rawShowCountHeader === "1";
          metaUpdates.showOnlineCount = initShowOnlineCount;
        }
        if (headerVer > 0) {
          metaUpdates.visibilityVersion = headerVer;
        }
      }
      const rawMsgTtlHeader = request.headers.get("X-Private-Message-Ttl-Ms");
      const rawMsgTtl =
        rawMsgTtlHeader !== null && rawMsgTtlHeader !== "" ? Number(rawMsgTtlHeader) : NaN;
      if (
        rawMsgTtl === 0 ||
        (Number.isFinite(rawMsgTtl) &&
          rawMsgTtl >= MIN_CLIP_TTL_MS &&
          rawMsgTtl <= MAX_CLIP_TTL_MS)
      ) {
        metaUpdates.messageTtlMs = rawMsgTtl === 0 ? 0 : Math.round(rawMsgTtl);
      }
    }
    if (Object.keys(metaUpdates).length > 0) {
      await this.ctx.storage.put(metaUpdates);
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    this.ctx.acceptWebSocket(server);
    const attachment: SocketAttachment = {
      clientId: crypto.randomUUID(),
      viewerId,
      name: "",
      avatar: "",
      pubKeyJwk: null,
      isCreator,
      msgTimestamps: [],
      presenceTimestamps: [],
    };
    server.serializeAttachment(attachment);

    const messages = await this.getActiveMessages();
    const allDMs = await this.getActiveDMs();
    const myDMs = allDMs
      .filter((d) => d.senderId === viewerId || d.recipientId === viewerId)
      .map((d) => this.toClientDM(d));

    const members = this.getOnlineMembers();
    const visibleInitMembers =
      !privateRoomId || isCreator || (initShowMembers && initShowOnlineCount)
        ? members
        : members.filter((m) => m.viewerId === viewerId);
    const devices = members.length || this.ctx.getWebSockets().length;

    this.safeSend(server, {
      type: "init",
      messages: messages.map((m) => this.toClientMessage(m)),
      dms: myDMs,
      members: visibleInitMembers,
      showMembers: initShowMembers,
      showOnlineCount: initShowOnlineCount,
      devices: !privateRoomId || isCreator || initShowOnlineCount ? devices : null,
    });

    await this.broadcastPresence(server);

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, rawMessage: string | ArrayBuffer): Promise<void> {
    if (typeof rawMessage !== "string") {
      this.safeSend(ws, { type: "error", message: "Binary messages are not supported." });
      return;
    }

    if (rawMessage.length > MAX_WS_CHARS) {
      this.safeSend(ws, { type: "error", message: "Message payload too large." });
      return;
    }

    const now = Date.now();
    const attachment = (ws.deserializeAttachment() as SocketAttachment | null) ?? {
      clientId: crypto.randomUUID(),
      viewerId: crypto.randomUUID(),
      name: "",
      avatar: "",
      pubKeyJwk: null,
      msgTimestamps: [],
    };
    attachment.msgTimestamps = attachment.msgTimestamps.filter(
      (ts) => now - ts < RATE_LIMIT_WINDOW_MS
    );

    let data: Record<string, unknown>;
    try {
      data = JSON.parse(rawMessage) as Record<string, unknown>;
    } catch {
      this.safeSend(ws, { type: "error", message: "Invalid JSON payload." });
      return;
    }

    if (data.type === "ping") {
      this.safeSend(ws, { type: "pong" });
      return;
    }

    if (data.type === "presence_update") {
      attachment.presenceTimestamps = (attachment.presenceTimestamps || []).filter(
        (ts) => now - ts < RATE_LIMIT_WINDOW_MS
      );
      if (attachment.presenceTimestamps.length >= PRESENCE_RATE_LIMIT_MAX) {
        this.safeSend(ws, { type: "error", message: "Too many profile updates—slow down." });
        return;
      }
      attachment.presenceTimestamps.push(now);
      ws.serializeAttachment(attachment);

      const requestedName =
        typeof data.name === "string" ? data.name.trim().slice(0, 28) : attachment.name;
      const requestedAvatar =
        typeof data.avatar === "string" && data.avatar.trim()
          ? sanitizeAvatar(data.avatar)
          : attachment.avatar;
      const pub = sanitizePubJwk(data.pubKeyJwk);
      const isExplicit = Boolean(data.explicit);
      const vis = await this.getVisibilitySettings();
      const isPrivate = Boolean(vis.privateRoomId);
      const hideOnlineNames = isPrivate && (!vis.showMembers || !vis.showOnlineCount);
      const messages = isPrivate ? [] : await this.getActiveMessages();

      let finalName = requestedName;
      if (!isPlaceholderMemberName(requestedName) && !hideOnlineNames) {
        const taken = this.getTakenNames(attachment.viewerId, messages);
        if (taken.has(requestedName.toLowerCase())) {
          if (isExplicit) {
            this.safeSend(ws, {
              type: "name_conflict",
              requestedName,
              message: `"${requestedName}" is already used in this room — pick another name.`,
            });
            return;
          }
          finalName = this.resolveUniqueMemberName(requestedName, taken);
          this.safeSend(ws, {
            type: "name_adjusted",
            previousName: requestedName,
            name: finalName,
          });
        }
      }

      attachment.name = finalName;
      attachment.avatar = requestedAvatar;
      if (pub) attachment.pubKeyJwk = pub;
      ws.serializeAttachment(attachment);

      for (const peerWs of this.ctx.getWebSockets()) {
        if (peerWs === ws) continue;
        const peerAtt = peerWs.deserializeAttachment() as SocketAttachment | null;
        if (peerAtt?.viewerId === attachment.viewerId) {
          peerAtt.name = attachment.name;
          if (attachment.avatar) peerAtt.avatar = attachment.avatar;
          if (pub) peerAtt.pubKeyJwk = pub;
          peerWs.serializeAttachment(peerAtt);
        }
      }

      const nextName = isPlaceholderMemberName(attachment.name) ? "" : attachment.name;
      const nextAvatar = attachment.avatar;
      if (nextName || nextAvatar) {
        if (!isPrivate) {
          for (const msg of messages) {
            if (msg.encrypted || msg.senderId !== attachment.viewerId) continue;
            let thisChanged = false;
            if (nextName && msg.senderName !== nextName) {
              msg.senderName = nextName;
              thisChanged = true;
            }
            if (nextAvatar && msg.senderAvatar !== nextAvatar) {
              msg.senderAvatar = nextAvatar;
              thisChanged = true;
            }
            if (thisChanged) {
              this.updateMessageRow(msg);
            }
          }
        }

        const mySentDmRows = this.ctx.storage.sql
          .exec<{ data: string }>("SELECT data FROM dms WHERE sender_id = ?", attachment.viewerId)
          .toArray();
        for (const row of mySentDmRows) {
          try {
            const dm = JSON.parse(row.data) as StoredDM;
            if (!dm || (dm.expiresAt > 0 && dm.expiresAt <= now)) continue;
            let thisChanged = false;
            if (nextName && dm.senderName !== nextName) {
              dm.senderName = nextName;
              thisChanged = true;
            }
            if (nextAvatar && dm.senderAvatar !== nextAvatar) {
              dm.senderAvatar = nextAvatar;
              thisChanged = true;
            }
            if (thisChanged) {
              this.updateDMRow(dm);
            }
          } catch {}
        }
      }

      await this.broadcastPresence();
      return;
    }

    if (attachment.msgTimestamps.length >= RATE_LIMIT_MAX_MSGS) {
      this.safeSend(ws, {
        type: "error",
        message: "Slow down a moment—rate limit reached.",
      });
      return;
    }
    attachment.msgTimestamps.push(now);
    ws.serializeAttachment(attachment);

    if (data.type === "message") {
      const encrypted = Boolean(data.encrypted);
      const senderId = attachment.viewerId;
      const senderToken =
        typeof data.senderToken === "string" && data.senderToken.trim()
          ? data.senderToken.trim()
          : attachment.clientId;
      const ownerHash = await sha256Hex(senderToken);
      const fileId =
        typeof data.fileId === "string" && /^[a-f0-9-]{36}$/i.test(data.fileId)
          ? data.fileId
          : undefined;

      const msgTtlMs = await this.getRoomMessageTtlMs();
      const privateRoomId = await this.ctx.storage.get<string>("privateRoomId");
      if (privateRoomId && !encrypted) {
        this.safeSend(ws, { type: "error", message: "Private room messages must be end-to-end encrypted." });
        return;
      }
      const msgExpiresAt = msgTtlMs === 0 ? 0 : now + msgTtlMs;
      let msg: StoredMessage;

      if (encrypted) {
        const payload = typeof data.payload === "string" ? data.payload : "";
        if (!payload || payload.length > MAX_WS_CHARS - 2048) {
          this.safeSend(ws, { type: "error", message: "Encrypted message too large." });
          return;
        }
        if (fileId) {
          const baseScope = await this.getRoomScopeKey();
          const ok = await this.env.FILE_STORE.get(this.env.FILE_STORE.idFromName(fileId)).verifyOwnerAndScope(
            baseScope,
            ownerHash
          );
          if (!ok) {
            this.safeSend(ws, { type: "error", message: "File upload unauthorized or not found." });
            return;
          }
          this.clearPendingFile(fileId);
        }
        msg = {
          id: crypto.randomUUID(),
          encrypted: true,
          kind: "text",
          payload,
          fileId,
          senderName: "Encrypted",
          senderAvatar: "",
          senderId,
          ownerHash,
          deleted: false,
          createdAt: now,
          expiresAt: msgExpiresAt,
        };
      } else {
        const kind = data.kind === "image" ? "image" : data.kind === "file" ? "file" : "text";
        const textPayload =
          typeof data.payload === "string" ? data.payload.slice(0, MAX_PUBLIC_TEXT_CHARS) : "";
        const imageData = typeof data.imageData === "string" ? data.imageData.trim() : "";
        let fileMeta: PublicFileMeta | undefined;

        if (kind === "image") {
          if (!imageData || imageData.length > MAX_PUBLIC_IMAGE_CHARS || !SAFE_IMAGE_DATA_URL.test(imageData)) {
            this.safeSend(ws, {
              type: "error",
              message: "Unsupported or oversized inline image.",
            });
            return;
          }
        } else if (kind === "file") {
          const fm = data.fileMeta as Record<string, unknown> | undefined;
          const fmFileId = typeof fm?.fileId === "string" ? fm.fileId : "";
          const fmName = typeof fm?.fileName === "string" ? fm.fileName.trim().slice(0, 180) : "";
          const fmMime =
            typeof fm?.mimeType === "string"
              ? fm.mimeType.slice(0, 120)
              : "application/octet-stream";
          const fmSize = typeof fm?.fileSize === "number" ? fm.fileSize : 0;
          const fmChunks = typeof fm?.totalChunks === "number" ? fm.totalChunks : 0;

          if (
            !/^[a-f0-9-]{36}$/i.test(fmFileId) ||
            !fmName ||
            !Number.isFinite(fmSize) ||
            fmSize <= 0 ||
            fmSize > 200 * 1024 * 1024 ||
            !Number.isInteger(fmChunks) ||
            fmChunks < 1 ||
            fmChunks > 256
          ) {
            this.safeSend(ws, { type: "error", message: "Invalid file metadata." });
            return;
          }
          fileMeta = {
            fileId: fmFileId,
            fileName: fmName,
            mimeType: fmMime,
            fileSize: fmSize,
            totalChunks: fmChunks,
          };
        } else if (!textPayload.trim()) {
          this.safeSend(ws, { type: "error", message: "Message cannot be empty." });
          return;
        }

        const senderName =
          !isPlaceholderMemberName(attachment.name)
            ? attachment.name
            : typeof data.senderName === "string" && data.senderName.trim().length > 0
            ? data.senderName.trim().slice(0, 28)
            : "Guest";

        const rawReply =
          data.replyTo && typeof data.replyTo === "object"
            ? (data.replyTo as Record<string, unknown>)
            : null;
        const replyId = typeof rawReply?.id === "string" ? rawReply.id.trim().slice(0, 64) : "";
        const replySenderName =
          typeof rawReply?.senderName === "string"
            ? rawReply.senderName.trim().slice(0, 28)
            : "";
        const replyPreview =
          typeof rawReply?.preview === "string" ? rawReply.preview.trim().slice(0, 140) : "";
        const replySenderId =
          typeof rawReply?.senderId === "string" && /^[a-z0-9-]{8,64}$/i.test(rawReply.senderId)
            ? rawReply.senderId
            : undefined;
        const replyTo: ReplyRef | undefined =
          replyId && replySenderName
            ? {
                id: replyId,
                senderId: replySenderId,
                senderName: replySenderName,
                preview: replyPreview || "Message",
              }
            : undefined;

        const rawMentions = Array.isArray(data.mentions) ? data.mentions : [];
        const mentions: MentionRef[] = rawMentions
          .slice(0, 12)
          .map((item) => {
            if (!item || typeof item !== "object") return null;
            const m = item as Record<string, unknown>;
            const viewerId = typeof m.viewerId === "string" ? m.viewerId.trim().slice(0, 64) : "";
            const name = typeof m.name === "string" ? m.name.trim().slice(0, 28) : "";
            return viewerId && name ? { viewerId, name } : null;
          })
          .filter((x): x is MentionRef => Boolean(x));

        const attachedFileId = fileMeta?.fileId ?? fileId;
        if (attachedFileId) {
          const baseScope = await this.getRoomScopeKey();
          const ok = await this.env.FILE_STORE.get(
            this.env.FILE_STORE.idFromName(attachedFileId)
          ).verifyOwnerAndScope(baseScope, ownerHash);
          if (!ok) {
            this.safeSend(ws, { type: "error", message: "File upload unauthorized or not found." });
            return;
          }
          this.clearPendingFile(attachedFileId);
        }

        msg = {
          id: crypto.randomUUID(),
          encrypted: false,
          kind,
          payload: textPayload,
          imageData: kind === "image" ? imageData : undefined,
          fileMeta,
          fileId: attachedFileId,
          mentions: mentions.length > 0 ? mentions : undefined,
          replyTo,
          senderName,
          senderAvatar: attachment.avatar ? sanitizeAvatar(attachment.avatar) : sanitizeAvatar(data.senderAvatar),
          senderId,
          ownerHash,
          deleted: false,
          createdAt: now,
          expiresAt: msgExpiresAt,
        };
      }

      await this.appendMessage(msg);
      await this.touchDirectoryActivity();

      this.broadcast({ type: "message", message: this.toClientMessage(msg) });
      return;
    }

    // Personal 1-on-1 E2EE DM routed only to sender and recipient
    if (data.type === "dm") {
      const recipientId = typeof data.recipientId === "string" ? data.recipientId.trim() : "";
      const payload = typeof data.payload === "string" ? data.payload : "";
      if (!/^[a-z0-9-]{8,64}$/i.test(recipientId) || recipientId === attachment.viewerId) {
        this.safeSend(ws, { type: "error", message: "Invalid DM recipient." });
        return;
      }
      if (!payload || payload.length > MAX_WS_CHARS - 2048) {
        this.safeSend(ws, { type: "error", message: "DM message is empty or too large." });
        return;
      }

      const senderToken =
        typeof data.senderToken === "string" && data.senderToken.trim()
          ? data.senderToken.trim()
          : attachment.clientId;
      const ownerHash = await sha256Hex(senderToken);
      const fileId =
        typeof data.fileId === "string" && /^[a-f0-9-]{36}$/i.test(data.fileId)
          ? data.fileId
          : undefined;
      if (fileId) {
        const baseScope = await this.getRoomScopeKey();
        const dmPair = [attachment.viewerId, recipientId].sort().join(":");
        const expectedScope = baseScope ? `${baseScope}:dm:${dmPair}` : "";
        const ok = await this.env.FILE_STORE.get(
          this.env.FILE_STORE.idFromName(fileId)
        ).verifyOwnerAndScope(expectedScope, ownerHash);
        if (!ok) {
          this.safeSend(ws, { type: "error", message: "File upload unauthorized or not found." });
          return;
        }
        this.clearPendingFile(fileId);
      }

      const senderName =
        !isPlaceholderMemberName(attachment.name)
          ? attachment.name
          : typeof data.senderName === "string" && data.senderName.trim().length > 0
          ? data.senderName.trim().slice(0, 28)
          : attachment.name || "Member";

      const msgTtlMs = await this.getRoomMessageTtlMs();
      const dm: StoredDM = {
        id: crypto.randomUUID(),
        senderId: attachment.viewerId,
        recipientId,
        senderName,
        senderAvatar: attachment.avatar ? sanitizeAvatar(attachment.avatar) : sanitizeAvatar(data.senderAvatar),
        senderPubJwk: attachment.pubKeyJwk || sanitizePubJwk(data.senderPubJwk),
        recipientPubJwk: sanitizePubJwk(data.recipientPubJwk),
        payload,
        fileId,
        ownerHash,
        deleted: false,
        createdAt: now,
        expiresAt: msgTtlMs === 0 ? 0 : now + msgTtlMs,
      };

      await this.appendDM(dm);
      await this.touchDirectoryActivity();

      this.sendToViewers([dm.senderId, dm.recipientId], {
        type: "dm",
        message: this.toClientDM(dm),
      });
      return;
    }

    // Sender-only Unsend for Room Messages
    if (data.type === "unsend") {
      const id = typeof data.id === "string" ? data.id : "";
      const senderToken = typeof data.senderToken === "string" ? data.senderToken.trim() : "";
      if (!id || !senderToken) return;

      const row = this.ctx.storage.sql
        .exec<{ data: string }>("SELECT data FROM messages WHERE id = ?", id)
        .toArray()[0];
      if (!row) return;
      let target: StoredMessage;
      try {
        target = JSON.parse(row.data) as StoredMessage;
      } catch {
        return;
      }
      if (!target || target.deleted || (target.expiresAt > 0 && target.expiresAt <= now)) return;

      const candidateHash = await sha256Hex(senderToken);
      if (!constantTimeEqual(candidateHash, target.ownerHash)) {
        this.safeSend(ws, { type: "error", message: "Only the sender can unsend this message." });
        return;
      }

      if (target.fileId) {
        await this.wipeAssociatedFile(target.fileId);
      }

      target.payload = "";
      target.imageData = undefined;
      target.fileMeta = undefined;
      target.fileId = undefined;
      target.mentions = undefined;
      target.replyTo = undefined;
      target.deleted = true;
      target.deletedAt = now;
      this.updateMessageRow(target);

      this.broadcast({
        type: "unsent",
        id: target.id,
        senderName: target.senderName,
        senderId: target.senderId,
        encrypted: target.encrypted,
      });
      return;
    }

    // Sender-only Unsend for 1-on-1 DMs
    if (data.type === "dm_unsend") {
      const id = typeof data.id === "string" ? data.id : "";
      const senderToken = typeof data.senderToken === "string" ? data.senderToken.trim() : "";
      if (!id || !senderToken) return;

      const row = this.ctx.storage.sql
        .exec<{ data: string }>("SELECT data FROM dms WHERE id = ?", id)
        .toArray()[0];
      if (!row) return;
      let target: StoredDM;
      try {
        target = JSON.parse(row.data) as StoredDM;
      } catch {
        return;
      }
      if (!target || target.deleted || (target.expiresAt > 0 && target.expiresAt <= now)) return;

      const candidateHash = await sha256Hex(senderToken);
      if (!constantTimeEqual(candidateHash, target.ownerHash)) {
        this.safeSend(ws, { type: "error", message: "Only the sender can unsend this message." });
        return;
      }

      if (target.fileId) {
        await this.wipeAssociatedFile(target.fileId);
      }

      target.payload = "";
      target.fileId = undefined;
      target.deleted = true;
      target.deletedAt = now;
      this.updateDMRow(target);

      this.sendToViewers([target.senderId, target.recipientId], {
        type: "dm_unsent",
        id: target.id,
        senderId: target.senderId,
        recipientId: target.recipientId,
        senderName: target.senderName,
      });
    }
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    try {
      ws.close();
    } catch {
      // Already closed
    }
    await this.broadcastPresence(ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    try {
      ws.close();
    } catch {
      // Already closed
    }
    await this.broadcastPresence(ws);
  }

  async alarm(): Promise<void> {
    const now = Date.now();
    await this.purgeExpiredRows(now);
    const tokenCutoff = now - 7 * 24 * 60 * 60 * 1000;
    const connectedIds = new Set<string>();
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() as SocketAttachment | null;
      if (att?.viewerId) connectedIds.add(att.viewerId);
    }
    const staleTokens = this.ctx.storage.sql
      .exec<{ viewer_id: string }>(
        "SELECT viewer_id FROM viewer_tokens WHERE updated_at < ?",
        tokenCutoff
      )
      .toArray();
    for (const row of staleTokens) {
      if (!connectedIds.has(row.viewer_id)) {
        this.ctx.storage.sql.exec("DELETE FROM viewer_tokens WHERE viewer_id = ?", row.viewer_id);
      }
    }
    this.ctx.storage.sql.exec(
      "DELETE FROM pending_files WHERE created_at < ?",
      now - 2 * 60 * 60 * 1000
    );
    await this.refreshNextAlarm();
  }
}
