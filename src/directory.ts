import { DurableObject } from "cloudflare:workers";
import type { Env } from "./index";
import type { KickedMemberSummary } from "./room";

export type RoomAccessScope = "wifi" | "anyone";

export interface PublicRoomSummary {
  id: string;
  name: string;
  avatar: string;
  roomSalt: string;
  keyMode?: "pin4" | "passphrase";
  accessScope: RoomAccessScope;
  idleTtlMs: number;
  messageTtlMs: number;
  showTimers?: boolean;
  showMembers?: boolean;
  showOnlineCount?: boolean;
  activeCount: number | null;
  createdAt: number;
}

interface StoredRoomRecord extends Omit<PublicRoomSummary, "activeCount"> {
  activeCount: number;
  showMembersVersion?: number;
  authHash: string;
  creatorHash: string;
  creatorIpHash?: string;
  networkHash?: string;
  listed: boolean;
  lastActiveAt: number;
  emptySince: number | null;
}

interface AttemptTracker {
  failures: number;
  lockedUntil: number;
  lastAttemptAt: number;
}

interface RateWindow {
  count: number;
  resetAt: number;
}

export const INACTIVE_ROOM_TTL_MS = 15 * 60 * 1000; // Default 15 minutes inactive auto-delete
export const MIN_ROOM_IDLE_TTL_MS = 60 * 1000; // 1 minute minimum custom duration
export const MAX_ROOM_IDLE_TTL_MS = 5 * 60 * 60 * 1000; // 5 hours maximum duration
export const DEFAULT_MESSAGE_TTL_MS = 60 * 60 * 1000; // Default 1 hour message auto-delete
export const MIN_MESSAGE_TTL_MS = 60 * 1000; // 1 minute minimum message auto-delete
export const MAX_MESSAGE_TTL_MS = 5 * 60 * 60 * 1000; // 5 hours maximum message auto-delete
const ABANDONED_TAB_TTL_MS = 60 * 60 * 1000; // 1 hour minimum when open tabs sit idle
const MAX_ACTIVE_ROOMS = 200;
const MAX_CONCURRENT_ROOMS_PER_IP = 12;
const ROOM_CREATE_WINDOW_MS = 15 * 60 * 1000;
const MAX_ROOMS_PER_IP_WINDOW = 30;
const UPLOAD_RATE_WINDOW_MS = 10 * 60 * 1000;
const MAX_UPLOADS_PER_IP_WINDOW = 60;
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MS = 15 * 60 * 1000;
const SAFE_PRESET_AVATAR = /^preset:[a-z0-9_-]{1,24}$/i;
const SAFE_DATA_IMAGE = /^data:image\/(?:png|jpeg|webp);base64,[a-z0-9+/=]+$/i;
const SAFE_CREATOR_TOKEN = /^[a-f0-9]{32,128}$/i;
const ROOM_KEY_PREFIX = "room:";

function sanitizeRoomAvatar(raw: string): string {
  const trimmed = raw.trim();
  if (SAFE_PRESET_AVATAR.test(trimmed)) return trimmed.slice(0, 32);
  if (trimmed.length <= 65_536 && SAFE_DATA_IMAGE.test(trimmed)) return trimmed;
  return "preset:fox";
}

async function sha256Hex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function rCreatorMatch(candidateHash: string, storedHash?: string): boolean {
  return Boolean(candidateHash && storedHash && constantTimeEqual(candidateHash, storedHash));
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export class RoomDirectory extends DurableObject<Env> {
  private lastAuxiliaryPruneAt = 0;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
  }

  private resolveAccessScope(room: StoredRoomRecord): RoomAccessScope {
    if (room.accessScope === "anyone") return "anyone";
    if (room.accessScope === "wifi" && room.networkHash) return "wifi";
    return room.networkHash ? "wifi" : "anyone";
  }

  private getStoredTtlMs(
    rawValue: unknown,
    defaultMs: number,
    minMs: number,
    maxMs: number
  ): number {
    if (
      typeof rawValue === "number" &&
      Number.isFinite(rawValue) &&
      rawValue >= minMs &&
      rawValue <= maxMs
    ) {
      return Math.round(rawValue);
    }
    return defaultMs;
  }

  private getStoredRoomTtlMs(room: Partial<StoredRoomRecord>): number {
    return this.getStoredTtlMs(
      room.idleTtlMs,
      INACTIVE_ROOM_TTL_MS,
      MIN_ROOM_IDLE_TTL_MS,
      MAX_ROOM_IDLE_TTL_MS
    );
  }

  private getStoredMessageTtlMs(room: Partial<StoredRoomRecord>): number {
    if (room.messageTtlMs === 0) return 0;
    const rawMsgTtl = this.getStoredTtlMs(
      room.messageTtlMs,
      DEFAULT_MESSAGE_TTL_MS,
      MIN_MESSAGE_TTL_MS,
      MAX_MESSAGE_TTL_MS
    );
    return Math.min(rawMsgTtl, this.getStoredRoomTtlMs(room));
  }

  private getRoomExpiry(room: StoredRoomRecord): number {
    const ttlMs = this.getStoredRoomTtlMs(room);
    if (room.emptySince !== null && room.emptySince !== undefined) {
      return room.emptySince + ttlMs;
    }
    return room.lastActiveAt + Math.max(ttlMs, ABANDONED_TAB_TTL_MS);
  }

  private toPublicSummary(room: StoredRoomRecord, isCreator = false): PublicRoomSummary {
    const showOnlineCount = room.showOnlineCount !== false;
    return {
      id: room.id,
      name: room.name,
      avatar: room.avatar,
      roomSalt: room.roomSalt,
      keyMode: room.keyMode === "passphrase" ? "passphrase" : "pin4",
      accessScope: this.resolveAccessScope(room),
      idleTtlMs: this.getStoredRoomTtlMs(room),
      messageTtlMs: this.getStoredMessageTtlMs(room),
      showTimers: Boolean(room.showTimers),
      showMembers: room.showMembers !== false,
      showOnlineCount,
      activeCount: showOnlineCount || isCreator ? room.activeCount : null,
      createdAt: room.createdAt,
    };
  }

  private async deleteRoomAttempts(roomId: string): Promise<void> {
    const roomAttempts = await this.ctx.storage.list({ prefix: `att:${roomId}:` });
    const attKeys = [...roomAttempts.keys()];
    for (let i = 0; i < attKeys.length; i += 128) {
      await this.ctx.storage.delete(attKeys.slice(i, i + 128));
    }
  }

  private async getSingleRoom(roomId: string): Promise<StoredRoomRecord | null> {
    if (!roomId || !/^[a-f0-9-]{36}$/i.test(roomId)) return null;
    const key = `${ROOM_KEY_PREFIX}${roomId}`;
    const room = await this.ctx.storage.get<StoredRoomRecord>(key);
    if (!room) return null;
    if (Date.now() >= this.getRoomExpiry(room)) {
      await this.ctx.storage.delete(key);
      await this.deleteRoomAttempts(roomId);
      await this.wipeRoomInstance(roomId, "expired", this.getStoredRoomTtlMs(room));
      return null;
    }
    return room;
  }

  private async scheduleNextAlarmFromStorage(): Promise<void> {
    const stored = await this.ctx.storage.list<StoredRoomRecord>({ prefix: ROOM_KEY_PREFIX });
    const map: Record<string, StoredRoomRecord> = {};
    for (const [k, v] of stored) {
      if (v) map[v.id || k.slice(ROOM_KEY_PREFIX.length)] = v;
    }
    await this.scheduleNextAlarm(map);
  }

  private async wipeRoomInstance(
    roomId: string,
    reason: "deleted" | "expired",
    idleTtlMs?: number
  ): Promise<void> {
    try {
      const id = this.env.CLIPBOARD_ROOM.idFromName(`priv:${roomId}`);
      await this.env.CLIPBOARD_ROOM.get(id).wipeRoom(reason, idleTtlMs);
    } catch {
      // Non-fatal if DO has no state
    }
  }

  private async scheduleNextAlarm(map: Record<string, StoredRoomRecord>): Promise<void> {
    const entries = Object.values(map);
    if (entries.length === 0) {
      await this.ctx.storage.deleteAlarm();
      return;
    }
    const nextExpiry = Math.min(...entries.map((r) => this.getRoomExpiry(r)));
    await this.ctx.storage.setAlarm(nextExpiry);
  }

  private async consumeRateLimit(
    key: string,
    limit: number,
    windowMs: number
  ): Promise<{ ok: boolean; remaining: number }> {
    const now = Date.now();
    const existing = await this.ctx.storage.get<RateWindow>(key);
    if (!existing || now >= existing.resetAt) {
      await this.ctx.storage.put(key, { count: 1, resetAt: now + windowMs });
      return { ok: true, remaining: Math.max(0, limit - 1) };
    }
    if (existing.count >= limit) {
      return { ok: false, remaining: 0 };
    }
    await this.ctx.storage.put(key, { count: existing.count + 1, resetAt: existing.resetAt });
    return { ok: true, remaining: Math.max(0, limit - existing.count - 1) };
  }

  private async pruneAuxiliaryKeys(force = false): Promise<void> {
    const now = Date.now();
    if (!force && now - this.lastAuxiliaryPruneAt < 60_000) {
      return;
    }
    this.lastAuxiliaryPruneAt = now;

    const attEntries = await this.ctx.storage.list<AttemptTracker>({ prefix: "att:" });
    const expiredKeys: string[] = [];
    for (const [key, tracker] of attEntries) {
      const expiresAt = Math.max(tracker.lockedUntil || 0, (tracker.lastAttemptAt || 0) + LOCKOUT_MS);
      if (now >= expiresAt) {
        expiredKeys.push(key);
      }
    }

    const rateEntries = await this.ctx.storage.list<RateWindow>({ prefix: "rate:" });
    for (const [key, win] of rateEntries) {
      if (!win || now >= (win.resetAt || 0)) {
        expiredKeys.push(key);
      }
    }

    for (let i = 0; i < expiredKeys.length; i += 128) {
      await this.ctx.storage.delete(expiredKeys.slice(i, i + 128));
    }
  }

  private async getRoomsMap(pruneAux = false): Promise<Record<string, StoredRoomRecord>> {
    const now = Date.now();
    const map: Record<string, StoredRoomRecord> = {};
    let changed = false;

    const legacyMap = await this.ctx.storage.get<Record<string, StoredRoomRecord>>("rooms");
    if (legacyMap && typeof legacyMap === "object") {
      const toPersist: Record<string, StoredRoomRecord> = {};
      for (const [id, room] of Object.entries(legacyMap)) {
        if (!room || typeof room !== "object") continue;
        if (now >= this.getRoomExpiry(room)) {
          await this.wipeRoomInstance(id, "expired", this.getStoredRoomTtlMs(room));
          changed = true;
        } else {
          toPersist[`${ROOM_KEY_PREFIX}${id}`] = room;
        }
      }
      const entries = Object.entries(toPersist);
      for (let i = 0; i < entries.length; i += 128) {
        await this.ctx.storage.put(Object.fromEntries(entries.slice(i, i + 128)));
      }
      await this.ctx.storage.delete("rooms");
      changed = true;
    }

    const stored = await this.ctx.storage.list<StoredRoomRecord>({ prefix: ROOM_KEY_PREFIX });
    const expiredStorageKeys: string[] = [];
    const toWipe: Array<{ roomId: string; ttlMs: number }> = [];
    for (const [key, room] of stored) {
      const roomId = room?.id || key.slice(ROOM_KEY_PREFIX.length);
      if (!room || now >= this.getRoomExpiry(room)) {
        expiredStorageKeys.push(key);
        toWipe.push({ roomId, ttlMs: this.getStoredRoomTtlMs(room || {}) });
        changed = true;
      } else {
        map[roomId] = room;
      }
    }

    if (expiredStorageKeys.length > 0) {
      for (let i = 0; i < expiredStorageKeys.length; i += 128) {
        await this.ctx.storage.delete(expiredStorageKeys.slice(i, i + 128));
      }
      for (const item of toWipe) {
        await this.wipeRoomInstance(item.roomId, "expired", item.ttlMs);
      }
    }

    if (changed) {
      await this.scheduleNextAlarm(map);
    }
    if (pruneAux || changed) {
      await this.pruneAuxiliaryKeys(pruneAux);
    }
    return map;
  }

  async checkFileUploadRate(ipHash: string): Promise<{ ok: boolean; error?: string }> {
    const clean = ipHash.trim().toLowerCase();
    if (!clean) return { ok: true };
    const rate = await this.consumeRateLimit(
      `rate:upload:${clean}`,
      MAX_UPLOADS_PER_IP_WINDOW,
      UPLOAD_RATE_WINDOW_MS
    );
    if (!rate.ok) {
      return {
        ok: false,
        error: "Rate limit reached for file uploads. Please wait a few minutes.",
      };
    }
    return { ok: true };
  }

  async listRooms(viewerNetworkHash = "", creatorToken = ""): Promise<PublicRoomSummary[]> {
    const map = await this.getRoomsMap();
    const cleanViewerHash = viewerNetworkHash.trim().toLowerCase();
    const cleanCreator = creatorToken.trim();
    const creatorHash = SAFE_CREATOR_TOKEN.test(cleanCreator)
      ? await sha256Hex(cleanCreator)
      : "";
    return Object.values(map)
      .filter((r) => {
        if (!r.listed) return false;
        const scope = this.resolveAccessScope(r);
        if (scope === "anyone") return true;
        return Boolean(cleanViewerHash && r.networkHash && constantTimeEqual(r.networkHash, cleanViewerHash));
      })
      .sort((a, b) => {
        const aVis = a.showOnlineCount !== false || Boolean(creatorHash && rCreatorMatch(creatorHash, a.creatorHash));
        const bVis = b.showOnlineCount !== false || Boolean(creatorHash && rCreatorMatch(creatorHash, b.creatorHash));
        const aCount = aVis ? a.activeCount : -1;
        const bCount = bVis ? b.activeCount : -1;
        return bCount - aCount || b.createdAt - a.createdAt;
      })
      .map((r) =>
        this.toPublicSummary(r, Boolean(creatorHash && rCreatorMatch(creatorHash, r.creatorHash)))
      );
  }

  async createRoom(input: {
    name: string;
    avatar: string;
    roomSalt: string;
    authVerifier: string;
    creatorToken: string;
    creatorIpHash?: string;
    keyMode?: "pin4" | "passphrase";
    accessScope?: RoomAccessScope;
    idleTtlMs?: number;
    messageTtlMs?: number;
    showTimers?: boolean;
    showMembers?: boolean;
    showOnlineCount?: boolean;
    networkHash?: string;
    listed?: boolean;
  }): Promise<PublicRoomSummary> {
    const name = input.name.trim().slice(0, 36);
    if (name.length < 2) {
      throw new Error("Room name must be at least 2 characters.");
    }
    if (!/^[a-f0-9]{32}$/i.test(input.roomSalt) || !/^[a-f0-9]{64}$/i.test(input.authVerifier)) {
      throw new Error("Invalid cryptographic parameters.");
    }
    if (!input.creatorToken || !SAFE_CREATOR_TOKEN.test(input.creatorToken.trim())) {
      throw new Error("Invalid or missing creator token.");
    }

    let idleTtlMs = INACTIVE_ROOM_TTL_MS;
    if (input.idleTtlMs !== undefined) {
      if (
        typeof input.idleTtlMs !== "number" ||
        !Number.isFinite(input.idleTtlMs) ||
        input.idleTtlMs < MIN_ROOM_IDLE_TTL_MS ||
        input.idleTtlMs > MAX_ROOM_IDLE_TTL_MS
      ) {
        throw new Error("Auto-delete timer must be between 1 minute and 5 hours.");
      }
      idleTtlMs = Math.round(input.idleTtlMs);
    }

    let messageTtlMs = Math.min(DEFAULT_MESSAGE_TTL_MS, idleTtlMs);
    if (input.messageTtlMs !== undefined) {
      if (input.messageTtlMs === 0) {
        messageTtlMs = 0;
      } else if (
        typeof input.messageTtlMs !== "number" ||
        !Number.isFinite(input.messageTtlMs) ||
        input.messageTtlMs < MIN_MESSAGE_TTL_MS ||
        input.messageTtlMs > MAX_MESSAGE_TTL_MS
      ) {
        throw new Error(
          "Message auto-delete timer must be between 1 minute and 5 hours, or delete with the room."
        );
      } else {
        messageTtlMs = Math.round(input.messageTtlMs);
        if (messageTtlMs > idleTtlMs) {
          throw new Error("Message auto-delete timer cannot exceed the room idle timer.");
        }
      }
    }

    const accessScope: RoomAccessScope = input.accessScope === "anyone" ? "anyone" : "wifi";
    const networkHash = typeof input.networkHash === "string" ? input.networkHash.trim().toLowerCase() : "";
    if (accessScope === "wifi" && !/^[a-f0-9]{64}$/i.test(networkHash)) {
      throw new Error("Missing Wi-Fi network identifier.");
    }

    const map = await this.getRoomsMap();
    const entries = Object.values(map);
    const creatorIpHash =
      typeof input.creatorIpHash === "string" ? input.creatorIpHash.trim().toLowerCase() : "";
    if (creatorIpHash) {
      const concurrent = entries.filter((r) => r.creatorIpHash === creatorIpHash).length;
      if (concurrent >= MAX_CONCURRENT_ROOMS_PER_IP) {
        throw new Error("Too many active rooms created from your network. Delete an old room first.");
      }
      const rate = await this.consumeRateLimit(
        `rate:create:${creatorIpHash}`,
        MAX_ROOMS_PER_IP_WINDOW,
        ROOM_CREATE_WINDOW_MS
      );
      if (!rate.ok) {
        throw new Error("Rate limit reached for creating rooms. Please wait a few minutes.");
      }
    }

    if (entries.length >= MAX_ACTIVE_ROOMS) {
      const nowMs = Date.now();
      const idleRooms = entries
        .filter((r) => r.activeCount === 0 && nowMs - r.lastActiveAt > 60_000)
        .sort((a, b) => a.lastActiveAt - b.lastActiveAt);
      const oldest = idleRooms[0];
      if (!oldest) {
        throw new Error("Too many active rooms right now. Please try again shortly.");
      }
      await this.ctx.storage.delete(`${ROOM_KEY_PREFIX}${oldest.id}`);
      await this.deleteRoomAttempts(oldest.id);
      delete map[oldest.id];
      await this.wipeRoomInstance(oldest.id, "expired", this.getStoredRoomTtlMs(oldest));
    }

    const now = Date.now();
    const id = crypto.randomUUID();
    const authHash = await sha256Hex(input.authVerifier.toLowerCase());
    const creatorHash = await sha256Hex(input.creatorToken.trim());
    const keyMode: "pin4" | "passphrase" =
      input.keyMode === "passphrase" ? "passphrase" : "pin4";

    const record: StoredRoomRecord = {
      id,
      name,
      avatar: sanitizeRoomAvatar(input.avatar),
      roomSalt: input.roomSalt.toLowerCase(),
      keyMode,
      accessScope,
      idleTtlMs,
      messageTtlMs,
      showTimers: Boolean(input.showTimers),
      showMembers: input.showMembers !== false,
      showOnlineCount: input.showOnlineCount !== false,
      showMembersVersion: 1,
      networkHash: accessScope === "wifi" ? networkHash : undefined,
      authHash,
      creatorHash,
      creatorIpHash: creatorIpHash || undefined,
      listed: input.listed !== false,
      activeCount: 0,
      createdAt: now,
      lastActiveAt: now,
      emptySince: now,
    };

    map[id] = record;
    await this.ctx.storage.put(`${ROOM_KEY_PREFIX}${id}`, record);
    await this.scheduleNextAlarm(map);

    return this.toPublicSummary(record, true);
  }

  private async authorizeCreator(
    roomId: string,
    creatorToken: string,
    notCreatorMessage: string
  ): Promise<{ ok: boolean; status: number; error?: string; room?: StoredRoomRecord }> {
    const room = await this.getSingleRoom(roomId);
    if (!room) {
      return { ok: false, status: 404, error: "Room not found or already expired." };
    }
    if (!creatorToken || !room.creatorHash) {
      return { ok: false, status: 403, error: notCreatorMessage };
    }

    const candidateHash = await sha256Hex(creatorToken.trim());
    if (!constantTimeEqual(candidateHash, room.creatorHash)) {
      return { ok: false, status: 403, error: notCreatorMessage };
    }
    return { ok: true, status: 200, room };
  }

  async isCreatorForRoom(roomId: string, creatorToken: string): Promise<boolean> {
    if (!roomId || !creatorToken || creatorToken.trim().length < 8) return false;
    const room = await this.getSingleRoom(roomId);
    if (!room || !room.creatorHash) return false;
    const candidateHash = await sha256Hex(creatorToken.trim());
    return constantTimeEqual(candidateHash, room.creatorHash);
  }

  async updateRoomSettings(
    roomId: string,
    creatorToken: string,
    patch: { showTimers?: boolean; showMembers?: boolean; showOnlineCount?: boolean }
  ): Promise<{ ok: boolean; status: number; error?: string; room?: PublicRoomSummary }> {
    const auth = await this.authorizeCreator(
      roomId,
      creatorToken,
      "Only the room creator can change room visibility settings."
    );
    if (!auth.ok || !auth.room) return auth;

    const prevShowTimers = auth.room.showTimers;
    const prevShowMembers = auth.room.showMembers;
    const prevShowOnlineCount = auth.room.showOnlineCount;
    const prevVersion = auth.room.showMembersVersion || 1;

    let visibilityChanged = false;
    if (typeof patch.showTimers === "boolean") {
      auth.room.showTimers = patch.showTimers;
    }
    if (typeof patch.showMembers === "boolean") {
      auth.room.showMembers = patch.showMembers;
      visibilityChanged = true;
    }
    if (typeof patch.showOnlineCount === "boolean") {
      auth.room.showOnlineCount = patch.showOnlineCount;
      visibilityChanged = true;
    }

    if (visibilityChanged) {
      const nextVersion = prevVersion + 1;
      auth.room.showMembersVersion = nextVersion;
      await this.ctx.storage.put(`${ROOM_KEY_PREFIX}${roomId}`, auth.room);
      try {
        const id = this.env.CLIPBOARD_ROOM.idFromName(`priv:${roomId}`);
        await this.env.CLIPBOARD_ROOM.get(id).setVisibilitySettings({
          showMembers: auth.room.showMembers !== false,
          showOnlineCount: auth.room.showOnlineCount !== false,
          version: nextVersion,
        });
      } catch {
        auth.room.showTimers = prevShowTimers;
        auth.room.showMembers = prevShowMembers;
        auth.room.showOnlineCount = prevShowOnlineCount;
        auth.room.showMembersVersion = prevVersion;
        await this.ctx.storage.put(`${ROOM_KEY_PREFIX}${roomId}`, auth.room);
        return {
          ok: false,
          status: 502,
          error: "Could not sync visibility settings to active room. Please try again.",
        };
      }
    } else {
      await this.ctx.storage.put(`${ROOM_KEY_PREFIX}${roomId}`, auth.room);
    }

    return { ok: true, status: 200, room: this.toPublicSummary(auth.room, true) };
  }

  async setTimersVisibility(
    roomId: string,
    creatorToken: string,
    showTimers: boolean
  ): Promise<{ ok: boolean; status: number; error?: string; room?: PublicRoomSummary }> {
    return this.updateRoomSettings(roomId, creatorToken, { showTimers });
  }

  async setMembersVisibility(
    roomId: string,
    creatorToken: string,
    showMembers: boolean
  ): Promise<{ ok: boolean; status: number; error?: string; room?: PublicRoomSummary }> {
    return this.updateRoomSettings(roomId, creatorToken, { showMembers });
  }

  async deleteRoom(
    roomId: string,
    creatorToken: string
  ): Promise<{ ok: boolean; status: number; error?: string }> {
    const auth = await this.authorizeCreator(
      roomId,
      creatorToken,
      "Only the room creator can delete this room."
    );
    if (!auth.ok) return auth;

    await this.ctx.storage.delete(`${ROOM_KEY_PREFIX}${roomId}`);
    await this.deleteRoomAttempts(roomId);
    await this.scheduleNextAlarmFromStorage();
    await this.wipeRoomInstance(roomId, "deleted");
    return { ok: true, status: 200 };
  }

  async kickMember(
    roomId: string,
    creatorToken: string,
    targetViewerId: string,
    targetName = "",
    targetAvatar = ""
  ): Promise<{
    ok: boolean;
    status: number;
    error?: string;
    kickedCount?: number;
    kicked?: KickedMemberSummary[];
  }> {
    const auth = await this.authorizeCreator(
      roomId,
      creatorToken,
      "Only the room host can remove members."
    );
    if (!auth.ok) return auth;

    const cleanTarget = targetViewerId.trim();
    if (!/^[a-z0-9-]{8,64}$/i.test(cleanTarget)) {
      return { ok: false, status: 400, error: "Invalid member ID." };
    }

    const id = this.env.CLIPBOARD_ROOM.idFromName(`priv:${roomId}`);
    const result = await this.env.CLIPBOARD_ROOM.get(id).kickViewer(
      cleanTarget,
      targetName,
      targetAvatar
    );
    return {
      ok: true,
      status: 200,
      kickedCount: result.kickedCount,
      kicked: result.kicked,
    };
  }

  async listKickedMembers(
    roomId: string,
    creatorToken: string
  ): Promise<{ ok: boolean; status: number; error?: string; kicked?: KickedMemberSummary[] }> {
    const auth = await this.authorizeCreator(
      roomId,
      creatorToken,
      "Only the room host can view kicked members."
    );
    if (!auth.ok) return auth;

    const id = this.env.CLIPBOARD_ROOM.idFromName(`priv:${roomId}`);
    const kicked = await this.env.CLIPBOARD_ROOM.get(id).listKickedMembers();
    return { ok: true, status: 200, kicked };
  }

  async unkickMember(
    roomId: string,
    creatorToken: string,
    targetViewerId: string
  ): Promise<{
    ok: boolean;
    status: number;
    error?: string;
    unKicked?: boolean;
    kicked?: KickedMemberSummary[];
  }> {
    const auth = await this.authorizeCreator(
      roomId,
      creatorToken,
      "Only the room host can unkick members."
    );
    if (!auth.ok) return auth;

    const cleanTarget = targetViewerId.trim();
    if (!/^[a-z0-9-]{8,64}$/i.test(cleanTarget)) {
      return { ok: false, status: 400, error: "Invalid member ID." };
    }

    const id = this.env.CLIPBOARD_ROOM.idFromName(`priv:${roomId}`);
    const result = await this.env.CLIPBOARD_ROOM.get(id).unkickViewer(cleanTarget);
    return {
      ok: true,
      status: 200,
      unKicked: result.unKicked,
      kicked: result.kicked,
    };
  }

  async verifyRoomAccess(
    roomId: string,
    authVerifier: string,
    clientIpHash: string,
    viewerNetworkHash = ""
  ): Promise<{
    ok: boolean;
    status: number;
    message?: string;
    room?: PublicRoomSummary;
    showMembersVersion?: number;
  }> {
    const room = await this.getSingleRoom(roomId);
    if (!room) {
      return { ok: false, status: 404, message: "Room not found or expired." };
    }

    const accessScope = this.resolveAccessScope(room);
    const cleanViewerHash = viewerNetworkHash.trim().toLowerCase();
    if (
      accessScope === "wifi" &&
      (!cleanViewerHash || !room.networkHash || !constantTimeEqual(room.networkHash, cleanViewerHash))
    ) {
      return {
        ok: false,
        status: 403,
        message: "This room is limited to devices on the creator's Wi-Fi.",
      };
    }

    const attemptKey = `att:${roomId}:${clientIpHash}`;
    const now = Date.now();
    const tracker = (await this.ctx.storage.get<AttemptTracker>(attemptKey)) ?? {
      failures: 0,
      lockedUntil: 0,
      lastAttemptAt: 0,
    };

    if (tracker.lockedUntil > now) {
      const mins = Math.ceil((tracker.lockedUntil - now) / 60000);
      return {
        ok: false,
        status: 429,
        message: `Too many wrong keys. Try again in ${mins} minute${mins === 1 ? "" : "s"}.`,
      };
    }

    if (!/^[a-f0-9]{64}$/i.test(authVerifier)) {
      return { ok: false, status: 400, message: "Invalid key verifier." };
    }

    const candidateHash = await sha256Hex(authVerifier.toLowerCase());
    if (!constantTimeEqual(candidateHash, room.authHash)) {
      tracker.failures = now - tracker.lastAttemptAt > LOCKOUT_MS ? 1 : tracker.failures + 1;
      tracker.lastAttemptAt = now;
      if (tracker.failures >= MAX_FAILED_ATTEMPTS) {
        tracker.lockedUntil = now + LOCKOUT_MS;
      }
      await this.ctx.storage.put(attemptKey, tracker);
      const remaining = Math.max(0, MAX_FAILED_ATTEMPTS - tracker.failures);
      return {
        ok: false,
        status: 401,
        message:
          remaining > 0
            ? `Incorrect key. ${remaining} attempt${remaining === 1 ? "" : "s"} left.`
            : "Too many wrong keys. Locked for 15 minutes.",
      };
    }

    await this.ctx.storage.delete(attemptKey);
    return {
      ok: true,
      status: 200,
      room: this.toPublicSummary(room),
      showMembersVersion: room.showMembersVersion || 1,
    };
  }

  async updateActiveCount(roomId: string, activeCount: number): Promise<void> {
    const room = await this.getSingleRoom(roomId);
    if (!room) return;

    const now = Date.now();
    const clamped = Math.max(0, activeCount);
    const transitionedEmpty = (room.emptySince === null) !== (clamped === 0);
    room.activeCount = clamped;
    room.lastActiveAt = now;
    if (clamped > 0) {
      room.emptySince = null;
    } else if (room.emptySince === null) {
      room.emptySince = now;
    }

    await this.ctx.storage.put(`${ROOM_KEY_PREFIX}${roomId}`, room);
    if (transitionedEmpty) {
      await this.scheduleNextAlarmFromStorage();
    }
  }

  async touchActivity(roomId: string): Promise<void> {
    const room = await this.getSingleRoom(roomId);
    if (!room) return;
    room.lastActiveAt = Date.now();
    await this.ctx.storage.put(`${ROOM_KEY_PREFIX}${roomId}`, room);
  }

  async alarm(): Promise<void> {
    await this.getRoomsMap(true);
  }
}
