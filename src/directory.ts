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
  activeCount: number;
  createdAt: number;
}

interface StoredRoomRecord extends PublicRoomSummary {
  authHash: string;
  creatorHash: string;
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

export const INACTIVE_ROOM_TTL_MS = 15 * 60 * 1000; // Default 15 minutes inactive auto-delete
export const MIN_ROOM_IDLE_TTL_MS = 60 * 1000; // 1 minute minimum custom duration
export const MAX_ROOM_IDLE_TTL_MS = 5 * 60 * 60 * 1000; // 5 hours maximum duration
const ABANDONED_TAB_TTL_MS = 60 * 60 * 1000; // 1 hour minimum when open tabs sit idle
const MAX_ACTIVE_ROOMS = 80;
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MS = 15 * 60 * 1000;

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

export class RoomDirectory extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
  }

  private resolveAccessScope(room: StoredRoomRecord): RoomAccessScope {
    if (room.accessScope === "anyone") return "anyone";
    if (room.accessScope === "wifi" && room.networkHash) return "wifi";
    return room.networkHash ? "wifi" : "anyone";
  }

  private getStoredRoomTtlMs(room: Partial<StoredRoomRecord>): number {
    if (
      typeof room.idleTtlMs === "number" &&
      Number.isFinite(room.idleTtlMs) &&
      room.idleTtlMs >= MIN_ROOM_IDLE_TTL_MS &&
      room.idleTtlMs <= MAX_ROOM_IDLE_TTL_MS
    ) {
      return Math.round(room.idleTtlMs);
    }
    return INACTIVE_ROOM_TTL_MS;
  }

  private getRoomExpiry(room: StoredRoomRecord): number {
    const ttlMs = this.getStoredRoomTtlMs(room);
    if (room.emptySince !== null && room.emptySince !== undefined) {
      return room.emptySince + ttlMs;
    }
    return room.lastActiveAt + Math.max(ttlMs, ABANDONED_TAB_TTL_MS);
  }

  private toPublicSummary(room: StoredRoomRecord): PublicRoomSummary {
    return {
      id: room.id,
      name: room.name,
      avatar: room.avatar,
      roomSalt: room.roomSalt,
      keyMode: room.keyMode === "passphrase" ? "passphrase" : "pin4",
      accessScope: this.resolveAccessScope(room),
      idleTtlMs: this.getStoredRoomTtlMs(room),
      activeCount: room.activeCount,
      createdAt: room.createdAt,
    };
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

  private async getRoomsMap(): Promise<Record<string, StoredRoomRecord>> {
    const now = Date.now();
    const map = (await this.ctx.storage.get<Record<string, StoredRoomRecord>>("rooms")) ?? {};
    let changed = false;

    for (const [id, room] of Object.entries(map)) {
      if (now >= this.getRoomExpiry(room)) {
        delete map[id];
        changed = true;
        await this.wipeRoomInstance(id, "expired", this.getStoredRoomTtlMs(room));
      }
    }

    if (changed) {
      await this.ctx.storage.put("rooms", map);
      await this.scheduleNextAlarm(map);
    }
    return map;
  }

  async listRooms(viewerNetworkHash = ""): Promise<PublicRoomSummary[]> {
    const map = await this.getRoomsMap();
    const cleanViewerHash = viewerNetworkHash.trim().toLowerCase();
    return Object.values(map)
      .filter((r) => {
        if (!r.listed) return false;
        const scope = this.resolveAccessScope(r);
        if (scope === "anyone") return true;
        return Boolean(cleanViewerHash && r.networkHash && constantTimeEqual(r.networkHash, cleanViewerHash));
      })
      .sort((a, b) => b.activeCount - a.activeCount || b.createdAt - a.createdAt)
      .map((r) => this.toPublicSummary(r));
  }

  async createRoom(input: {
    name: string;
    avatar: string;
    roomSalt: string;
    authVerifier: string;
    creatorToken: string;
    keyMode?: "pin4" | "passphrase";
    accessScope?: RoomAccessScope;
    idleTtlMs?: number;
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
    if (!input.creatorToken || input.creatorToken.trim().length < 8) {
      throw new Error("Missing creator token.");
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

    const accessScope: RoomAccessScope = input.accessScope === "anyone" ? "anyone" : "wifi";
    const networkHash = typeof input.networkHash === "string" ? input.networkHash.trim().toLowerCase() : "";
    if (accessScope === "wifi" && !/^[a-f0-9]{64}$/i.test(networkHash)) {
      throw new Error("Missing Wi-Fi network identifier.");
    }

    const map = await this.getRoomsMap();
    const entries = Object.values(map);
    if (entries.length >= MAX_ACTIVE_ROOMS) {
      const oldest = entries.sort(
        (a, b) => a.activeCount - b.activeCount || a.lastActiveAt - b.lastActiveAt
      )[0];
      if (oldest) {
        delete map[oldest.id];
        await this.wipeRoomInstance(oldest.id, "expired", this.getStoredRoomTtlMs(oldest));
      }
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
      avatar: input.avatar.slice(0, 65_536),
      roomSalt: input.roomSalt.toLowerCase(),
      keyMode,
      accessScope,
      idleTtlMs,
      networkHash: accessScope === "wifi" ? networkHash : undefined,
      authHash,
      creatorHash,
      listed: input.listed !== false,
      activeCount: 0,
      createdAt: now,
      lastActiveAt: now,
      emptySince: now,
    };

    map[id] = record;
    await this.ctx.storage.put("rooms", map);
    await this.scheduleNextAlarm(map);

    return this.toPublicSummary(record);
  }

  private async authorizeCreator(
    roomId: string,
    creatorToken: string,
    notCreatorMessage: string
  ): Promise<{ ok: boolean; status: number; error?: string }> {
    const map = await this.getRoomsMap();
    const room = map[roomId];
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
    return { ok: true, status: 200 };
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

    const map = await this.getRoomsMap();
    delete map[roomId];
    await this.ctx.storage.put("rooms", map);
    await this.scheduleNextAlarm(map);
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
  ): Promise<{ ok: boolean; status: number; message?: string; room?: PublicRoomSummary }> {
    const map = await this.getRoomsMap();
    const room = map[roomId];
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
    };
  }

  async updateActiveCount(roomId: string, activeCount: number): Promise<void> {
    const map = await this.getRoomsMap();
    const room = map[roomId];
    if (!room) return;

    const now = Date.now();
    const clamped = Math.max(0, activeCount);
    room.activeCount = clamped;
    room.lastActiveAt = now;
    if (clamped > 0) {
      room.emptySince = null;
    } else if (room.emptySince === null) {
      room.emptySince = now;
    }

    await this.ctx.storage.put("rooms", map);
    await this.scheduleNextAlarm(map);
  }

  async touchActivity(roomId: string): Promise<void> {
    const map = await this.getRoomsMap();
    const room = map[roomId];
    if (!room) return;
    room.lastActiveAt = Date.now();
    await this.ctx.storage.put("rooms", map);
    await this.scheduleNextAlarm(map);
  }

  async alarm(): Promise<void> {
    await this.getRoomsMap();
  }
}
