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
  msgTimestamps: number[];
}

const CLIP_TTL_MS = 60 * 60 * 1000; // 1 hour
const MAX_MESSAGES_PER_ROOM = 80;
const MAX_DMS_PER_ROOM = 120;
const MAX_WS_CHARS = 850_000;
const MAX_PUBLIC_TEXT_CHARS = 32_768;
const MAX_PUBLIC_IMAGE_CHARS = 650_000;
const MAX_AVATAR_CHARS = 65_536;
const RATE_LIMIT_WINDOW_MS = 10_000;
const RATE_LIMIT_MAX_MSGS = 20;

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
  if (obj.kty !== "EC" || obj.crv !== "P-256" || typeof obj.x !== "string" || typeof obj.y !== "string") {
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
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
  }

  private async wipeAssociatedFile(fileId?: string): Promise<void> {
    if (!fileId || !/^[a-f0-9-]{36}$/i.test(fileId)) return;
    try {
      const id = this.env.FILE_STORE.idFromName(fileId);
      await this.env.FILE_STORE.get(id).wipe();
    } catch {
      // Ignore if already expired
    }
  }

  private async updateAlarmFrom(messages: StoredMessage[], dms: StoredDM[]): Promise<void> {
    const expiries = [
      ...messages.map((m) => m.expiresAt),
      ...dms.map((d) => d.expiresAt),
    ];
    if (expiries.length === 0) {
      await this.ctx.storage.deleteAlarm();
      return;
    }
    await this.ctx.storage.setAlarm(Math.min(...expiries));
  }

  private async getActiveMessages(): Promise<StoredMessage[]> {
    const now = Date.now();
    const stored = (await this.ctx.storage.get<StoredMessage[]>("messages")) ?? [];
    const active: StoredMessage[] = [];
    for (const msg of stored) {
      if (msg.expiresAt > now) {
        active.push(msg);
      } else if (msg.fileId) {
        await this.wipeAssociatedFile(msg.fileId);
      }
    }
    if (active.length !== stored.length) {
      await this.saveMessages(active);
    }
    return active;
  }

  private async saveMessages(messages: StoredMessage[]): Promise<void> {
    if (messages.length === 0) {
      await this.ctx.storage.delete("messages");
    } else {
      await this.ctx.storage.put("messages", messages);
    }
    const dms = (await this.ctx.storage.get<StoredDM[]>("dms")) ?? [];
    await this.updateAlarmFrom(messages, dms);
  }

  private async getActiveDMs(): Promise<StoredDM[]> {
    const now = Date.now();
    const stored = (await this.ctx.storage.get<StoredDM[]>("dms")) ?? [];
    const active: StoredDM[] = [];
    for (const dm of stored) {
      if (dm.expiresAt > now) {
        active.push(dm);
      } else if (dm.fileId) {
        await this.wipeAssociatedFile(dm.fileId);
      }
    }
    if (active.length !== stored.length) {
      await this.saveDMs(active);
    }
    return active;
  }

  private async saveDMs(dms: StoredDM[]): Promise<void> {
    if (dms.length === 0) {
      await this.ctx.storage.delete("dms");
    } else {
      await this.ctx.storage.put("dms", dms);
    }
    const messages = (await this.ctx.storage.get<StoredMessage[]>("messages")) ?? [];
    await this.updateAlarmFrom(messages, dms);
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

  private async syncDirectoryCount(count: number): Promise<void> {
    const privateRoomId = await this.ctx.storage.get<string>("privateRoomId");
    if (!privateRoomId) return;
    try {
      const dirId = this.env.ROOM_DIRECTORY.idFromName("global");
      const dir = this.env.ROOM_DIRECTORY.get(dirId);
      await dir.updateActiveCount(privateRoomId, count);
    } catch {
      // Non-fatal
    }
  }

  private async touchDirectoryActivity(): Promise<void> {
    const privateRoomId = await this.ctx.storage.get<string>("privateRoomId");
    if (!privateRoomId) return;
    try {
      const dirId = this.env.ROOM_DIRECTORY.idFromName("global");
      const dir = this.env.ROOM_DIRECTORY.get(dirId);
      await dir.touchActivity(privateRoomId);
    } catch {
      // Non-fatal
    }
  }

  async wipeRoom(reason: "deleted" | "expired" = "deleted", idleTtlMs?: number): Promise<void> {
    const stored = (await this.ctx.storage.get<StoredMessage[]>("messages")) ?? [];
    for (const msg of stored) {
      if (msg.fileId) await this.wipeAssociatedFile(msg.fileId);
    }
    const storedDMs = (await this.ctx.storage.get<StoredDM[]>("dms")) ?? [];
    for (const dm of storedDMs) {
      if (dm.fileId) await this.wipeAssociatedFile(dm.fileId);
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
  }

  private broadcast(message: unknown, exclude?: WebSocket | Set<WebSocket>): void {
    const encoded = JSON.stringify(message);
    for (const ws of this.ctx.getWebSockets()) {
      if (exclude && (exclude instanceof Set ? exclude.has(ws) : ws === exclude)) continue;
      this.safeSend(ws, encoded);
    }
  }

  private async readKickedMembers(): Promise<KickedMemberSummary[]> {
    const detailed = (await this.ctx.storage.get<KickedMemberSummary[]>("kickedMembers")) ?? [];
    const legacyIds = (await this.ctx.storage.get<string[]>("kickedViewers")) ?? [];
    const byViewer = new Map<string, KickedMemberSummary>();
    for (const item of detailed) {
      if (item && typeof item.viewerId === "string" && item.viewerId) {
        byViewer.set(item.viewerId, {
          viewerId: item.viewerId,
          name: typeof item.name === "string" && item.name.trim() ? item.name.trim().slice(0, 28) : "Guest",
          avatar: sanitizeAvatar(item.avatar),
          kickedAt: typeof item.kickedAt === "number" ? item.kickedAt : 0,
        });
      }
    }
    for (const rawId of legacyIds) {
      if (typeof rawId === "string" && rawId && !byViewer.has(rawId)) {
        byViewer.set(rawId, {
          viewerId: rawId,
          name: "Removed member",
          avatar: "preset:fox",
          kickedAt: 0,
        });
      }
    }
    return Array.from(byViewer.values());
  }

  private async writeKickedMembers(list: KickedMemberSummary[]): Promise<KickedMemberSummary[]> {
    const bounded = list.slice(-200);
    await this.ctx.storage.put("kickedMembers", bounded);
    await this.ctx.storage.put(
      "kickedViewers",
      bounded.map((item) => item.viewerId)
    );
    return [...bounded].sort((a, b) => b.kickedAt - a.kickedAt);
  }

  async isViewerKicked(viewerId: string): Promise<boolean> {
    if (!viewerId) return false;
    const kicked = await this.readKickedMembers();
    return kicked.some((item) => item.viewerId === viewerId);
  }

  async listKickedMembers(): Promise<KickedMemberSummary[]> {
    const privateRoomId = await this.ctx.storage.get<string>("privateRoomId");
    if (!privateRoomId) return [];
    const kicked = await this.readKickedMembers();
    return [...kicked].sort((a, b) => b.kickedAt - a.kickedAt);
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
    const existing = (await this.readKickedMembers()).filter(
      (item) => item.viewerId !== targetViewerId
    );
    existing.push({
      viewerId: targetViewerId,
      name: cleanName,
      avatar: cleanAvatar,
      kickedAt: Date.now(),
    });
    const kicked = await this.writeKickedMembers(existing);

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
    const current = await this.readKickedMembers();
    const filtered = current.filter((item) => item.viewerId !== targetViewerId);
    const unKicked = filtered.length !== current.length;
    const kicked = unKicked
      ? await this.writeKickedMembers(filtered)
      : [...current].sort((a, b) => b.kickedAt - a.kickedAt);
    return { unKicked, kicked };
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
    for (let i = 2; i < 500; i++) {
      const suffix = ` ${i}`;
      const candidate = `${clean.slice(0, Math.max(1, 28 - suffix.length)).trimEnd()}${suffix}`;
      if (!takenLower.has(candidate.toLowerCase())) {
        return candidate;
      }
    }
    return `${clean.slice(0, 20)}-${crypto.randomUUID().slice(0, 4)}`;
  }

  private async broadcastPresence(exclude?: WebSocket | Set<WebSocket>): Promise<void> {
    const members = this.getOnlineMembers(exclude);
    const openCount = this.ctx
      .getWebSockets()
      .filter(
        (w) =>
          w.readyState <= WebSocket.OPEN &&
          !(exclude && (exclude instanceof Set ? exclude.has(w) : w === exclude))
      ).length;
    const devices = members.length || openCount;
    this.broadcast({ type: "presence", devices, members }, exclude);
    await this.syncDirectoryCount(devices);
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected WebSocket", { status: 426 });
    }

    const url = new URL(request.url);
    const rawViewer = (url.searchParams.get("viewerId") || "").trim();
    const viewerId = /^[a-z0-9-]{8,64}$/i.test(rawViewer) ? rawViewer : crypto.randomUUID();

    const privateRoomId = request.headers.get("X-Private-Room-Id");
    if (privateRoomId) {
      await this.ctx.storage.put("privateRoomId", privateRoomId);
      if (await this.isViewerKicked(viewerId)) {
        return new Response("You were removed from this room by the host.", { status: 403 });
      }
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
      msgTimestamps: [],
    };
    server.serializeAttachment(attachment);

    const messages = await this.getActiveMessages();
    const allDMs = await this.getActiveDMs();
    const myDMs = allDMs
      .filter((d) => d.senderId === viewerId || d.recipientId === viewerId)
      .map((d) => this.toClientDM(d));

    const members = this.getOnlineMembers();
    const devices = members.length || this.ctx.getWebSockets().length;

    this.safeSend(server, {
      type: "init",
      messages: messages.map((m) => this.toClientMessage(m)),
      dms: myDMs,
      members,
      devices,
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
      const requestedName =
        typeof data.name === "string" ? data.name.trim().slice(0, 28) : attachment.name;
      const requestedAvatar =
        typeof data.avatar === "string" && data.avatar.trim()
          ? sanitizeAvatar(data.avatar)
          : attachment.avatar;
      const pub = sanitizePubJwk(data.pubKeyJwk);
      const isExplicit = Boolean(data.explicit);
      const messages = await this.getActiveMessages();

      let finalName = requestedName;
      if (!isPlaceholderMemberName(requestedName)) {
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
        let msgChanged = false;
        for (const msg of messages) {
          if (msg.encrypted || msg.senderId !== attachment.viewerId) continue;
          if (nextName && msg.senderName !== nextName) {
            msg.senderName = nextName;
            msgChanged = true;
          }
          if (nextAvatar && msg.senderAvatar !== nextAvatar) {
            msg.senderAvatar = nextAvatar;
            msgChanged = true;
          }
        }
        if (msgChanged) {
          await this.saveMessages(messages);
        }

        const dms = await this.getActiveDMs();
        let dmChanged = false;
        for (const dm of dms) {
          if (dm.senderId !== attachment.viewerId) continue;
          if (nextName && dm.senderName !== nextName) {
            dm.senderName = nextName;
            dmChanged = true;
          }
          if (nextAvatar && dm.senderAvatar !== nextAvatar) {
            dm.senderAvatar = nextAvatar;
            dmChanged = true;
          }
        }
        if (dmChanged) {
          await this.saveDMs(dms);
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

      let msg: StoredMessage;

      if (encrypted) {
        const payload = typeof data.payload === "string" ? data.payload : "";
        if (!payload || payload.length > MAX_WS_CHARS - 2048) {
          this.safeSend(ws, { type: "error", message: "Encrypted message too large." });
          return;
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
          expiresAt: now + CLIP_TTL_MS,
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
            fmSize <= 0 ||
            fmSize > 200 * 1024 * 1024 ||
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

        msg = {
          id: crypto.randomUUID(),
          encrypted: false,
          kind,
          payload: textPayload,
          imageData: kind === "image" ? imageData : undefined,
          fileMeta,
          fileId: fileMeta?.fileId ?? fileId,
          mentions: mentions.length > 0 ? mentions : undefined,
          replyTo,
          senderName,
          senderAvatar: sanitizeAvatar(data.senderAvatar),
          senderId,
          ownerHash,
          deleted: false,
          createdAt: now,
          expiresAt: now + CLIP_TTL_MS,
        };
      }

      const messages = await this.getActiveMessages();
      messages.push(msg);
      if (messages.length > MAX_MESSAGES_PER_ROOM) {
        const evicted = messages.splice(0, messages.length - MAX_MESSAGES_PER_ROOM);
        for (const old of evicted) {
          if (old.fileId) await this.wipeAssociatedFile(old.fileId);
        }
      }
      await this.saveMessages(messages);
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

      const senderName =
        !isPlaceholderMemberName(attachment.name)
          ? attachment.name
          : typeof data.senderName === "string" && data.senderName.trim().length > 0
          ? data.senderName.trim().slice(0, 28)
          : attachment.name || "Member";

      const dm: StoredDM = {
        id: crypto.randomUUID(),
        senderId: attachment.viewerId,
        recipientId,
        senderName,
        senderAvatar: sanitizeAvatar(data.senderAvatar || attachment.avatar),
        senderPubJwk: sanitizePubJwk(data.senderPubJwk) || attachment.pubKeyJwk,
        recipientPubJwk: sanitizePubJwk(data.recipientPubJwk),
        payload,
        fileId,
        ownerHash,
        deleted: false,
        createdAt: now,
        expiresAt: now + CLIP_TTL_MS,
      };

      const dms = await this.getActiveDMs();
      dms.push(dm);
      if (dms.length > MAX_DMS_PER_ROOM) {
        const evicted = dms.splice(0, dms.length - MAX_DMS_PER_ROOM);
        for (const old of evicted) {
          if (old.fileId) await this.wipeAssociatedFile(old.fileId);
        }
      }
      await this.saveDMs(dms);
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

      const messages = await this.getActiveMessages();
      const target = messages.find((m) => m.id === id);
      if (!target || target.deleted) return;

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
      await this.saveMessages(messages);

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

      const dms = await this.getActiveDMs();
      const target = dms.find((d) => d.id === id);
      if (!target || target.deleted) return;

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
      await this.saveDMs(dms);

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
    await this.getActiveMessages();
    await this.getActiveDMs();
  }
}
