import { ClipboardRoom } from "./room";
import { RoomDirectory } from "./directory";
import { FileStore, MAX_CHUNK_BYTES } from "./filestore";

export { ClipboardRoom, RoomDirectory, FileStore };

export interface Env {
  CLIPBOARD_ROOM: DurableObjectNamespace<ClipboardRoom>;
  ROOM_DIRECTORY: DurableObjectNamespace<RoomDirectory>;
  FILE_STORE: DurableObjectNamespace<FileStore>;
  ASSETS: Fetcher;
  ROOM_SALT?: string;
}

const SECURITY_HEADERS: Record<string, string> = {
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "Content-Security-Policy": [
    "default-src 'self'",
    "script-src 'self' 'sha256-IuSShWlLVH9RS+iMzkCxb3BtAbExO6STjjHua+QtMfA='",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: blob:",
    "media-src 'self' data: blob:",
    "connect-src 'self' ws: wss:",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; "),
};

function withSecurityHeaders(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(SECURITY_HEADERS)) {
    headers.set(key, value);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function normalizeNetworkIp(rawIp: string): string {
  const trimmed = rawIp.trim().toLowerCase();
  if (!trimmed || trimmed === "::1") return "127.0.0.1";
  if (!trimmed.includes(":")) return trimmed;

  const zoneStripped = trimmed.split("%")[0];
  const mappedMatch = zoneStripped.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i);
  if (mappedMatch) return mappedMatch[1];

  const parts = zoneStripped.split("::");
  if (parts.length > 2) return zoneStripped;
  const left = parts[0] ? parts[0].split(":").filter(Boolean) : [];
  const right = parts[1] ? parts[1].split(":").filter(Boolean) : [];
  const missing = 8 - (left.length + right.length);
  if (missing < 0) return zoneStripped;
  const full = parts.length === 2 ? [...left, ...Array(missing).fill("0"), ...right] : left;
  if (full.length !== 8) return zoneStripped;
  const prefix64 = full.slice(0, 4).map((h) => h.padStart(4, "0")).join(":");
  return `${prefix64}::/64`;
}

function getClientIP(request: Request): string {
  const cfIp = request.headers.get("cf-connecting-ip");
  if (cfIp && cfIp.trim().length > 0) {
    return normalizeNetworkIp(cfIp);
  }
  return "127.0.0.1";
}

async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function getWifiNetworkHash(env: Env, request: Request): Promise<string> {
  const ip = getClientIP(request);
  const salt = env.ROOM_SALT || "local-dev-salt-change-in-prod";
  return sha256Hex(`${salt}:wifi:${ip}`);
}

function getDirectoryStub(env: Env) {
  return env.ROOM_DIRECTORY.get(env.ROOM_DIRECTORY.idFromName("global"));
}

async function parseRoomMemberAction(request: Request): Promise<
  | { ok: true; creatorToken: string; viewerId: string; name: string; avatar: string }
  | { ok: false; response: Response }
> {
  let creatorToken = (request.headers.get("X-Creator-Token") || "").trim();
  let viewerId = "";
  let name = "";
  let avatar = "";
  try {
    const body = (await request.json()) as Record<string, unknown>;
    if (!creatorToken && typeof body.creatorToken === "string") {
      creatorToken = body.creatorToken.trim();
    }
    viewerId = typeof body.viewerId === "string" ? body.viewerId.trim() : "";
    name = typeof body.name === "string" ? body.name.trim() : "";
    avatar = typeof body.avatar === "string" ? body.avatar.trim() : "";
  } catch {
    return {
      ok: false,
      response: withSecurityHeaders(Response.json({ error: "Invalid JSON" }, { status: 400 })),
    };
  }
  return { ok: true, creatorToken, viewerId, name, avatar };
}

const SAFE_DM_PAIR = /^[a-z0-9-]{8,64}:[a-z0-9-]{8,64}$/i;

async function resolveScope(
  env: Env,
  request: Request,
  mode: string,
  roomId: string,
  authVerifier: string,
  dmPair = "",
  viewerId = ""
): Promise<{ ok: true; scopeKey: string; authHash: string } | { ok: false; status: number; error: string }> {
  const ip = getClientIP(request);
  const salt = env.ROOM_SALT || "local-dev-salt-change-in-prod";
  let dmSuffix = "";
  if (dmPair) {
    if (!SAFE_DM_PAIR.test(dmPair)) {
      return { ok: false, status: 400, error: "Invalid DM pair identifier." };
    }
    const [p1, p2] = dmPair.split(":");
    if (viewerId && viewerId !== p1 && viewerId !== p2) {
      return { ok: false, status: 403, error: "Not a participant in this DM." };
    }
    dmSuffix = `:dm:${dmPair}`;
  }

  if (mode === "public") {
    const ipHash = await sha256Hex(`${salt}:public:${ip}`);
    return { ok: true, scopeKey: `pub:${ipHash}${dmSuffix}`, authHash: "" };
  }

  if (mode === "private") {
    if (!/^[a-f0-9-]{36}$/i.test(roomId) || !/^[a-f0-9]{64}$/i.test(authVerifier)) {
      return { ok: false, status: 400, error: "Invalid private room credentials." };
    }
    const authHash = await sha256Hex(authVerifier.toLowerCase());
    return { ok: true, scopeKey: `priv:${roomId}${dmSuffix}`, authHash };
  }

  return { ok: false, status: 400, error: "Invalid mode." };
}

function getRoomKeyFromScope(scopeKey: string): string {
  const idx = scopeKey.indexOf(":dm:");
  return idx >= 0 ? scopeKey.slice(0, idx) : scopeKey;
}

async function readBodyWithLimit(request: Request, maxBytes: number): Promise<ArrayBuffer | null> {
  const clHeader = request.headers.get("Content-Length");
  if (clHeader !== null) {
    const cl = Number(clHeader);
    if (!Number.isFinite(cl) || cl < 0 || cl > maxBytes) return null;
  }
  if (!request.body) return new ArrayBuffer(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      try {
        await reader.cancel();
      } catch {}
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out.buffer;
}

function isAllowedOrigin(request: Request, url: URL): boolean {
  const originHeader = request.headers.get("Origin");
  if (originHeader === null) return true;
  const trimmed = originHeader.trim();
  if (!trimmed || trimmed === "null") return false;
  try {
    return new URL(trimmed).origin === url.origin;
  } catch {
    return false;
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (
      url.pathname.startsWith("/api/") &&
      ["POST", "PUT", "DELETE", "PATCH"].includes(request.method) &&
      !isAllowedOrigin(request, url)
    ) {
      return withSecurityHeaders(
        Response.json({ error: "Cross-origin request forbidden." }, { status: 403 })
      );
    }

    if (url.pathname === "/api/status") {
      return withSecurityHeaders(
        Response.json({
          ok: true,
          timestamp: Date.now(),
        })
      );
    }

    if (url.pathname === "/api/rooms" && request.method === "GET") {
      const networkHash = await getWifiNetworkHash(env, request);
      const creatorToken = (request.headers.get("X-Creator-Token") || "").trim();
      const directory = getDirectoryStub(env);
      const rooms = await directory.listRooms(networkHash, creatorToken);
      return withSecurityHeaders(Response.json({ rooms }));
    }

    if (url.pathname === "/api/rooms" && request.method === "POST") {
      let body: Record<string, unknown>;
      try {
        body = (await request.json()) as Record<string, unknown>;
      } catch {
        return withSecurityHeaders(Response.json({ error: "Invalid JSON" }, { status: 400 }));
      }

      try {
        const ip = getClientIP(request);
        const salt = env.ROOM_SALT || "local-dev-salt-change-in-prod";
        const creatorIpHash = await sha256Hex(`${salt}:create:${ip}`);
        const networkHash = await getWifiNetworkHash(env, request);
        const directory = getDirectoryStub(env);
        const room = await directory.createRoom({
          name: typeof body.name === "string" ? body.name : "",
          avatar: typeof body.avatar === "string" ? body.avatar : "preset:fox",
          roomSalt: typeof body.roomSalt === "string" ? body.roomSalt : "",
          authVerifier: typeof body.authVerifier === "string" ? body.authVerifier : "",
          creatorToken: typeof body.creatorToken === "string" ? body.creatorToken : "",
          keyMode: body.keyMode === "passphrase" ? "passphrase" : "pin4",
          accessScope: body.accessScope === "anyone" ? "anyone" : "wifi",
          idleTtlMs:
            body.idleTtlMs !== undefined
              ? typeof body.idleTtlMs === "number"
                ? body.idleTtlMs
                : NaN
              : undefined,
          messageTtlMs:
            body.messageTtlMs !== undefined
              ? typeof body.messageTtlMs === "number"
                ? body.messageTtlMs
                : NaN
              : undefined,
          showTimers: Boolean(body.showTimers),
          showMembers: body.showMembers !== false,
          showOnlineCount: body.showOnlineCount !== false,
          networkHash,
          creatorIpHash,
          listed: true,
        });
        return withSecurityHeaders(Response.json({ room }, { status: 201 }));
      } catch (err) {
        const message = err instanceof Error ? err.message : "Unable to create room.";
        const status = /rate limit|too many/i.test(message) ? 429 : 400;
        return withSecurityHeaders(Response.json({ error: message }, { status }));
      }
    }

    const roomActionMatch = url.pathname.match(/^\/api\/rooms\/([a-f0-9-]{36})$/i);
    if (roomActionMatch && (request.method === "DELETE" || request.method === "PATCH")) {
      const roomId = roomActionMatch[1];
      let creatorToken = (request.headers.get("X-Creator-Token") || "").trim();
      let parsedBody: Record<string, unknown> = {};
      try {
        parsedBody = (await request.json()) as Record<string, unknown>;
        if (!creatorToken && typeof parsedBody.creatorToken === "string") {
          creatorToken = parsedBody.creatorToken.trim();
        }
      } catch {
        // Empty body is fine on DELETE if header was provided
      }

      const directory = getDirectoryStub(env);
      if (request.method === "DELETE") {
        const res = await directory.deleteRoom(roomId, creatorToken);
        if (!res.ok) {
          return withSecurityHeaders(Response.json({ error: res.error }, { status: res.status }));
        }
        return withSecurityHeaders(Response.json({ ok: true }));
      }

      const hasShowTimers = typeof parsedBody.showTimers === "boolean";
      const hasShowMembers = typeof parsedBody.showMembers === "boolean";
      const hasShowOnlineCount = typeof parsedBody.showOnlineCount === "boolean";
      if (!hasShowTimers && !hasShowMembers && !hasShowOnlineCount) {
        return withSecurityHeaders(
          Response.json(
            { error: "Expected boolean showTimers, showMembers, or showOnlineCount." },
            { status: 400 }
          )
        );
      }
      const res = await directory.updateRoomSettings(roomId, creatorToken, {
        ...(hasShowTimers ? { showTimers: Boolean(parsedBody.showTimers) } : {}),
        ...(hasShowMembers ? { showMembers: Boolean(parsedBody.showMembers) } : {}),
        ...(hasShowOnlineCount ? { showOnlineCount: Boolean(parsedBody.showOnlineCount) } : {}),
      });
      if (!res.ok) {
        return withSecurityHeaders(Response.json({ error: res.error }, { status: res.status }));
      }
      return withSecurityHeaders(Response.json({ ok: true, room: res.room }));
    }

    const kickMatch = url.pathname.match(/^\/api\/rooms\/([a-f0-9-]{36})\/kick$/i);
    if (kickMatch && request.method === "POST") {
      const parsed = await parseRoomMemberAction(request);
      if (!parsed.ok) return parsed.response;

      const directory = getDirectoryStub(env);
      const res = await directory.kickMember(
        kickMatch[1],
        parsed.creatorToken,
        parsed.viewerId,
        parsed.name,
        parsed.avatar
      );
      if (!res.ok) {
        return withSecurityHeaders(Response.json({ error: res.error }, { status: res.status }));
      }
      return withSecurityHeaders(
        Response.json({ ok: true, kickedCount: res.kickedCount || 0, kicked: res.kicked || [] })
      );
    }

    const kickedListMatch = url.pathname.match(/^\/api\/rooms\/([a-f0-9-]{36})\/kicked$/i);
    if (kickedListMatch && request.method === "GET") {
      const creatorToken = (request.headers.get("X-Creator-Token") || "").trim();
      const directory = getDirectoryStub(env);
      const res = await directory.listKickedMembers(kickedListMatch[1], creatorToken);
      if (!res.ok) {
        return withSecurityHeaders(Response.json({ error: res.error }, { status: res.status }));
      }
      return withSecurityHeaders(Response.json({ ok: true, kicked: res.kicked || [] }));
    }

    const unkickMatch = url.pathname.match(/^\/api\/rooms\/([a-f0-9-]{36})\/unkick$/i);
    if (unkickMatch && request.method === "POST") {
      const parsed = await parseRoomMemberAction(request);
      if (!parsed.ok) return parsed.response;

      const directory = getDirectoryStub(env);
      const res = await directory.unkickMember(unkickMatch[1], parsed.creatorToken, parsed.viewerId);
      if (!res.ok) {
        return withSecurityHeaders(Response.json({ error: res.error }, { status: res.status }));
      }
      return withSecurityHeaders(
        Response.json({ ok: true, unKicked: Boolean(res.unKicked), kicked: res.kicked || [] })
      );
    }

    if (url.pathname === "/api/rooms/verify" && request.method === "POST") {
      let body: Record<string, unknown>;
      try {
        body = (await request.json()) as Record<string, unknown>;
      } catch {
        return withSecurityHeaders(Response.json({ error: "Invalid JSON" }, { status: 400 }));
      }

      const roomId = typeof body.roomId === "string" ? body.roomId.trim() : "";
      const authVerifier = typeof body.authVerifier === "string" ? body.authVerifier.trim() : "";
      const ip = getClientIP(request);
      const salt = env.ROOM_SALT || "local-dev-salt-change-in-prod";
      const ipHash = await sha256Hex(`${salt}:auth:${ip}`);
      const networkHash = await getWifiNetworkHash(env, request);

      const directory = getDirectoryStub(env);
      const result = await directory.verifyRoomAccess(roomId, authVerifier, ipHash, networkHash);

      if (!result.ok) {
        return withSecurityHeaders(
          Response.json({ error: result.message || "Unauthorized" }, { status: result.status })
        );
      }

      const viewerId = typeof body.viewerId === "string" ? body.viewerId.trim() : "";
      if (/^[a-z0-9-]{8,64}$/i.test(viewerId)) {
        const roomStub = env.CLIPBOARD_ROOM.get(env.CLIPBOARD_ROOM.idFromName(`priv:${roomId}`));
        if (await roomStub.isViewerKicked(viewerId)) {
          return withSecurityHeaders(
            Response.json({ error: "You were removed from this room by the host." }, { status: 403 })
          );
        }
      }

      return withSecurityHeaders(Response.json({ ok: true, room: result.room }));
    }

    // Initialize chunked file upload (up to 200 MB)
    if (url.pathname === "/api/files/init" && request.method === "POST") {
      let body: Record<string, unknown>;
      try {
        body = (await request.json()) as Record<string, unknown>;
      } catch {
        return withSecurityHeaders(Response.json({ error: "Invalid JSON" }, { status: 400 }));
      }

      const mode = typeof body.mode === "string" ? body.mode : "";
      const roomId = typeof body.roomId === "string" ? body.roomId.trim() : "";
      const authVerifier = typeof body.auth === "string" ? body.auth.trim() : "";
      const senderToken = typeof body.senderToken === "string" ? body.senderToken.trim() : "";
      const totalChunks = typeof body.totalChunks === "number" ? body.totalChunks : 0;
      const totalBytes = typeof body.totalBytes === "number" ? body.totalBytes : 0;

      const dmPair = typeof body.dmPair === "string" ? body.dmPair.trim() : "";
      const viewerId = (
        request.headers.get("X-Viewer-Id") ||
        (typeof body.viewerId === "string" ? body.viewerId : "")
      ).trim();
      const viewerToken = (
        request.headers.get("X-Viewer-Token") ||
        (typeof body.viewerToken === "string" ? body.viewerToken : "")
      ).trim();

      if (!senderToken) {
        return withSecurityHeaders(Response.json({ error: "Missing sender token." }, { status: 400 }));
      }
      if (!viewerId || !viewerToken) {
        return withSecurityHeaders(Response.json({ error: "Missing viewer credentials." }, { status: 401 }));
      }

      const scope = await resolveScope(env, request, mode, roomId, authVerifier, dmPair, viewerId);
      if (!scope.ok) {
        return withSecurityHeaders(Response.json({ error: scope.error }, { status: scope.status }));
      }

      const ip = getClientIP(request);
      const salt = env.ROOM_SALT || "local-dev-salt-change-in-prod";
      const directory = getDirectoryStub(env);
      const networkHash = mode === "private" ? await getWifiNetworkHash(env, request) : "";
      let requiredFileNetworkHash: string | undefined;
      let fileTtlMs: number | undefined;
      if (mode === "private") {
        const ipHash = await sha256Hex(`${salt}:auth:${ip}`);
        const check = await directory.verifyRoomAccess(roomId, authVerifier, ipHash, networkHash);
        if (!check.ok) {
          return withSecurityHeaders(Response.json({ error: check.message || "Unauthorized" }, { status: check.status }));
        }
        if (check.room?.accessScope === "wifi") {
          requiredFileNetworkHash = networkHash;
        }
        if (typeof check.room?.messageTtlMs === "number") {
          fileTtlMs = check.room.messageTtlMs;
        }
      }

      const roomStub = env.CLIPBOARD_ROOM.get(
        env.CLIPBOARD_ROOM.idFromName(getRoomKeyFromScope(scope.scopeKey))
      );
      const viewerAuth = await roomStub.authorizeViewerForFile(
        viewerId,
        viewerToken,
        mode === "private"
      );
      if (!viewerAuth.ok) {
        return withSecurityHeaders(
          Response.json({ error: viewerAuth.error || "Forbidden" }, { status: viewerAuth.status })
        );
      }

      const uploadIpHash = await sha256Hex(`${salt}:upload:${ip}`);
      const uploadRate = await directory.checkFileUploadRate(uploadIpHash);
      if (!uploadRate.ok) {
        return withSecurityHeaders(
          Response.json({ error: uploadRate.error || "Too many uploads." }, { status: 429 })
        );
      }

      const fileId = crypto.randomUUID();
      const ownerHash = await sha256Hex(senderToken);
      const fileStub = env.FILE_STORE.get(env.FILE_STORE.idFromName(fileId));
      const initResult = await fileStub.initFile({
        scopeKey: scope.scopeKey,
        authHash: scope.authHash,
        ownerHash,
        networkHash: requiredFileNetworkHash,
        totalChunks,
        totalBytes,
        ttlMs: fileTtlMs,
      });

      if (!initResult.ok) {
        return withSecurityHeaders(Response.json({ error: initResult.error }, { status: 400 }));
      }

      await roomStub.registerPendingFile(fileId).catch(() => {});
      return withSecurityHeaders(Response.json({ fileId }, { status: 201 }));
    }

    // Cancel / cleanup partial file upload: DELETE /api/files/:fileId
    const deleteFileMatch = url.pathname.match(/^\/api\/files\/([a-f0-9-]{36})$/i);
    if (deleteFileMatch && request.method === "DELETE") {
      const fileId = deleteFileMatch[1];
      const mode = request.headers.get("X-Mode") || "";
      const roomId = (request.headers.get("X-Room-Id") || "").trim();
      const auth = (request.headers.get("X-Room-Auth") || "").trim();
      const senderToken = (request.headers.get("X-Sender-Token") || "").trim();
      const dmPair = (request.headers.get("X-DM-Pair") || "").trim();
      const viewerId = (request.headers.get("X-Viewer-Id") || "").trim();
      const viewerToken = (request.headers.get("X-Viewer-Token") || "").trim();

      if (!senderToken) {
        return withSecurityHeaders(Response.json({ error: "Missing sender token." }, { status: 400 }));
      }
      if (!viewerId || !viewerToken) {
        return withSecurityHeaders(Response.json({ error: "Missing viewer credentials." }, { status: 401 }));
      }

      const scope = await resolveScope(env, request, mode, roomId, auth, dmPair, viewerId);
      if (!scope.ok) {
        return withSecurityHeaders(Response.json({ error: scope.error }, { status: scope.status }));
      }

      const roomStub = env.CLIPBOARD_ROOM.get(
        env.CLIPBOARD_ROOM.idFromName(getRoomKeyFromScope(scope.scopeKey))
      );
      const viewerAuth = await roomStub.authorizeViewerForFile(
        viewerId,
        viewerToken,
        mode === "private"
      );
      if (!viewerAuth.ok) {
        return withSecurityHeaders(
          Response.json({ error: viewerAuth.error || "Forbidden" }, { status: viewerAuth.status })
        );
      }

      const ownerHash = await sha256Hex(senderToken);
      const callerNetworkHash = mode === "private" ? await getWifiNetworkHash(env, request) : "";
      const fileStub = env.FILE_STORE.get(env.FILE_STORE.idFromName(fileId));
      const res = await fileStub.deleteIfOwner(scope.scopeKey, scope.authHash, ownerHash, callerNetworkHash);
      if (!res.ok) {
        return withSecurityHeaders(Response.json({ error: res.error }, { status: res.status }));
      }
      return withSecurityHeaders(Response.json({ ok: true }));
    }

    // Chunk upload & download: /api/files/:fileId/chunk/:idx
    const chunkMatch = url.pathname.match(/^\/api\/files\/([a-f0-9-]{36})\/chunk\/(\d+)$/i);
    if (chunkMatch) {
      const fileId = chunkMatch[1];
      const idx = Number.parseInt(chunkMatch[2], 10);
      const mode = request.headers.get("X-Mode") || "";
      const roomId = (request.headers.get("X-Room-Id") || "").trim();
      const auth = (request.headers.get("X-Room-Auth") || "").trim();
      const dmPair = (request.headers.get("X-DM-Pair") || "").trim();
      const viewerId = (request.headers.get("X-Viewer-Id") || "").trim();
      const viewerToken = (request.headers.get("X-Viewer-Token") || "").trim();

      if (!viewerId || !viewerToken) {
        return withSecurityHeaders(Response.json({ error: "Missing viewer credentials." }, { status: 401 }));
      }

      const scope = await resolveScope(env, request, mode, roomId, auth, dmPair, viewerId);
      if (!scope.ok) {
        return withSecurityHeaders(Response.json({ error: scope.error }, { status: scope.status }));
      }

      const roomStub = env.CLIPBOARD_ROOM.get(
        env.CLIPBOARD_ROOM.idFromName(getRoomKeyFromScope(scope.scopeKey))
      );
      const viewerAuth = await roomStub.authorizeViewerForFile(
        viewerId,
        viewerToken,
        mode === "private"
      );
      if (!viewerAuth.ok) {
        return withSecurityHeaders(
          Response.json({ error: viewerAuth.error || "Forbidden" }, { status: viewerAuth.status })
        );
      }

      const callerNetworkHash = mode === "private" ? await getWifiNetworkHash(env, request) : "";
      const fileStub = env.FILE_STORE.get(env.FILE_STORE.idFromName(fileId));

      if (request.method === "PUT") {
        const senderToken = (request.headers.get("X-Sender-Token") || "").trim();
        if (!senderToken) {
          return withSecurityHeaders(Response.json({ error: "Missing sender token." }, { status: 400 }));
        }
        const ownerHash = await sha256Hex(senderToken);
        const bytes = await readBodyWithLimit(request, MAX_CHUNK_BYTES);
        if (bytes === null) {
          return withSecurityHeaders(Response.json({ error: "Chunk exceeds 4 MB limit." }, { status: 413 }));
        }
        const res = await fileStub.putChunk(idx, bytes, scope.scopeKey, scope.authHash, ownerHash, callerNetworkHash);
        if (!res.ok) {
          return withSecurityHeaders(Response.json({ error: res.error }, { status: res.status }));
        }
        return withSecurityHeaders(Response.json({ ok: true }));
      }

      if (request.method === "GET") {
        const res = await fileStub.getChunk(idx, scope.scopeKey, scope.authHash, callerNetworkHash);
        if (!res.ok || !res.data) {
          return withSecurityHeaders(Response.json({ error: res.error || "Not found" }, { status: res.status }));
        }
        return withSecurityHeaders(
          new Response(res.data, {
            status: 200,
            headers: {
              "Content-Type": "application/octet-stream",
              "Cache-Control": "no-store",
            },
          })
        );
      }
    }

    if (url.pathname === "/api/ws") {
      if (!isAllowedOrigin(request, url)) {
        return withSecurityHeaders(new Response("Cross-origin WebSocket forbidden", { status: 403 }));
      }
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
        return withSecurityHeaders(new Response("Expected WebSocket upgrade", { status: 426 }));
      }

      const mode = url.searchParams.get("mode");
      const ip = getClientIP(request);
      const salt = env.ROOM_SALT || "local-dev-salt-change-in-prod";

      if (mode === "public") {
        const ipHash = await sha256Hex(`${salt}:public:${ip}`);
        const roomKey = `pub:${ipHash}`;
        const id = env.CLIPBOARD_ROOM.idFromName(roomKey);
        const headers = new Headers(request.headers);
        headers.delete("X-Private-Room-Id");
        headers.delete("X-Private-Message-Ttl-Ms");
        headers.delete("X-Is-Creator");
        headers.delete("X-Show-Members");
        headers.delete("X-Show-Online-Count");
        headers.delete("X-Visibility-Version");
        headers.set("X-Room-Key", roomKey);
        const forwarded = new Request(request.url, { headers, method: request.method });
        return env.CLIPBOARD_ROOM.get(id).fetch(forwarded);
      }

      if (mode === "private") {
        const roomId = (url.searchParams.get("roomId") || "").trim();
        const authVerifier = (url.searchParams.get("auth") || "").trim();

        if (!/^[a-f0-9-]{36}$/i.test(roomId) || !/^[a-f0-9]{64}$/i.test(authVerifier)) {
          return withSecurityHeaders(new Response("Invalid private room credentials", { status: 400 }));
        }

        const ipHash = await sha256Hex(`${salt}:auth:${ip}`);
        const networkHash = await getWifiNetworkHash(env, request);
        const directory = getDirectoryStub(env);
        const result = await directory.verifyRoomAccess(roomId, authVerifier, ipHash, networkHash);

        if (!result.ok) {
          return withSecurityHeaders(new Response(result.message || "Unauthorized", { status: result.status }));
        }

        const roomKey = `priv:${roomId}`;
        const id = env.CLIPBOARD_ROOM.idFromName(roomKey);
        const headers = new Headers(request.headers);
        headers.set("X-Private-Room-Id", roomId);
        headers.set("X-Room-Key", roomKey);
        headers.delete("X-Is-Creator");
        const wsCreatorToken = (url.searchParams.get("creatorToken") || "").trim();
        if (wsCreatorToken && (await directory.isCreatorForRoom(roomId, wsCreatorToken))) {
          headers.set("X-Is-Creator", "1");
        }
        headers.set("X-Show-Members", result.room?.showMembers === false ? "0" : "1");
        headers.set("X-Show-Online-Count", result.room?.showOnlineCount === false ? "0" : "1");
        headers.set("X-Visibility-Version", String(result.showMembersVersion || 1));
        if (typeof result.room?.messageTtlMs === "number") {
          headers.set("X-Private-Message-Ttl-Ms", String(result.room.messageTtlMs));
        }
        const forwarded = new Request(request.url, { headers, method: request.method });
        return env.CLIPBOARD_ROOM.get(id).fetch(forwarded);
      }

      return withSecurityHeaders(new Response("Invalid mode", { status: 400 }));
    }

    if (url.pathname.startsWith("/api/")) {
      return withSecurityHeaders(Response.json({ error: "Method not allowed or endpoint not found." }, { status: 405 }));
    }

    const assetResponse = await env.ASSETS.fetch(request);
    return withSecurityHeaders(assetResponse);
  },
};
