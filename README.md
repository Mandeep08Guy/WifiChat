# Wifzy (WifiChat) — Same-Wi-Fi Clipboard, E2EE Private Rooms & Personal Chats

Zero-friction online clipboard and ephemeral real-time chat built on **Cloudflare Workers**, **Durable Objects**, **Cloudflare Pages**, and the **Web Crypto API**.

Devices sharing the same network IP land directly in a scoped **Public** feed to exchange text snippets, images, or files up to **200 MB** without signing in—while **Private Rooms**, **1-on-1 Direct Messages**, and **`@mentions`** keep sensitive shares end-to-end encrypted in the browser.

---

## Live Endpoints

Both URLs connect to the same Durable Objects backend and share live rooms, messages, and files:

| Surface | URL | Role |
| --- | --- | --- |
| **Cloudflare Pages — WifiChat** | https://wifichat.pages.dev | Serves **WifiChat** branding and forwards `/api/*` + WebSockets over `env.API` |
| **Cloudflare Pages — Wifzy** | https://wifzy.pages.dev | Serves **Wifzy** branding and forwards `/api/*` + WebSockets over `env.API` (same rooms/messages) |
| **Cloudflare Worker Backend** | https://wifidrop-clipboard.mandeepbandla.workers.dev | Core Worker hosting `ClipboardRoom`, `RoomDirectory`, and `FileStore` Durable Objects |

> **Architecture note:** `wifichat.pages.dev` uses a Cloudflare Service Binding (`services: [{ binding: "API", service: "wifidrop-clipboard" }]` in [`pages-gateway/wrangler.jsonc`](pages-gateway/wrangler.jsonc)) to proxy `/api/*` and WebSocket upgrades directly to `wifidrop-clipboard`.

---

## Key Features

### 1. Public Same-Wi-Fi Clipboard & Chat
- Devices sharing the same public IP (hashed server-side with `ROOM_SALT`) automatically connect to a network-scoped `ClipboardRoom` WebSocket room.
- Instant sharing of multiline text (`Enter` inserts a newline, `Ctrl`/`Cmd+Enter` or Send submits; `Tab` indents at `tab-size: 4` and `Shift+Tab` un-indents), clipboard paste button (`Paste`), drag-and-drop, inline images, video previews, and chunked files up to **200 MB**.
- Built-in pre-send secret detector warns before posting API keys, tokens, or passwords to Public chat (`detectSensitiveText` in [`public/crypto.js`](public/crypto.js)).
- Smart floating **Scroll to bottom** button (`#scrollBottomBtn`) tracks unread messages arriving while scrolled up.

### 2. Scoped & E2EE Private Rooms
- Create or search rooms from the **Private chats** popover (`#roomSearchInput` filters active rooms live) with two independent controls:
  - **Who can access** dropdown (`Same Wi-Fi` default vs `Everyone with code`):
    - **`Same Wi-Fi`**: Server-enforced visibility and access restricted to devices sharing the creator's hashed network IP across `/api/rooms`, `/api/rooms/verify`, `/api/ws`, and `FileStore` chunk transfers.
    - **`Everyone with code`**: Listed in **Private Chats / Rooms** and joinable from any network with the room's key or passphrase.
  - **Room protection**: **4-Character Key** (default) or **Passphrase (6+)** (`keyMode: "pin4" | "passphrase"`).
  - **Auto-delete when idle** dropdown (`15 min` default, `30 min`, `1 hr`, `2 hr`, `5 hr`, or **Custom** `1–300 min` up to 5 hr max).
- Raw keys never leave the browser: **PBKDF2** (`SHA-256`, 100,000 iterations) derives both an `authVerifier` and a 256-bit **AES-GCM** encryption key.
- Brute-force lockout (`5` wrong attempts lock verification per IP hash for **15 minutes**), configurable idle room auto-deletion (up to **5 hours**), host **Delete Room**, and host **Kick** / **Unkick** controls in **Active Members** (`4001` immediate disconnect, rejoin block, and an admin-only kicked list below active members).

### 3. Replies, Long-Message Collapse, Live Renames & Name Uniqueness
- **Reply to Specific Messages:** Tap **Reply** on any text bubble, image, or file card (across Public chat, Private rooms, and 1-on-1 DMs) to quote it cleanly above the composer; encrypted `replyTo` references stay inside the AES-GCM envelope for Private rooms and DMs. Tapping a quote box scrolls to and highlights text bubbles, image cards, file cards, or tombstones, and updates dynamically to `"Message unsent"` if the quoted message is removed.
- **Collapse Long Messages:** Messages longer than **22 lines** (or 520px rendered height) automatically collapse with a soft fade and **Read more** / **Show less** toggle while **Copy** still copies the full untruncated text.
- **Unique Names & Live Rename Propagation:** Updating your profile name/avatar syncs across prior messages, DMs, and reply quotes. Case-insensitive name uniqueness is enforced per room across both currently online participants and active 1-hour message history (while allowing the same device to keep its name and auto-adjusting collisions on join).

### 4. Active Members, 1-on-1 Encrypted DMs, `@Mentions` & Bell Inbox
- Tap **`X online`** at the top-left to inspect active room members, start a **1-on-1 DM**, or (for Private Room hosts) **Kick** an active member and **Unkick** anyone from the admin-only **Kicked Members** list below.
- Direct messages use ephemeral **P-256 ECDH** + **AES-GCM-256** (`getOrCreateEcdhIdentity`, `deriveSharedDmKey` in [`public/crypto.js`](public/crypto.js)), delivered solely to the sender/recipient sockets and isolated inside `FileStore` via `X-DM-Pair`.
- Type **`@`** in any composer to pick online members (`ArrowUp`/`ArrowDown`/`Enter`/`Tab` or tap).
- **Notifications (Bell)** popover collects unread `@mentions` and DM threads with **View** / **Open**, **Mark read**, per-item clear (`×`), **Clear all** (clearing DM notifications without deleting DM conversation history), and an opt-in **Push alerts** prompt using the browser `Notification` API for background mentions and DMs.

### 5. Client-Side Media Editor, 200 MB Chunked Transfers & Ephemeral TTL
- Built-in **Media Editor** ([`public/editor.js`](public/editor.js)) handles image/avatar cropping with aspect presets (`Free`, `1:1`, `4:3`, `16:9`), 90° rotation, horizontal flip, freehand markup, and video start/end trimming prior to upload.
- Large uploads split into **2 MB** chunks stored in `FileStore` (SQLite-backed Durable Object) with **Pause / Resume / Cancel** (`DELETE /api/files/:fileId`) and binary AES-GCM chunk encryption in Private rooms and DMs.
- **Unsend** removes the sender's messages/files for all participants with a tombstone indicator, the per-message **`⋮`** dropdown consolidates **Reply**, **Select** (multi-select batch delete), **Delete for me** (local-only removal), and **Unsend**, and all messages, DMs, and files expire automatically after **1 hour**.

### 6. Paper-Ink Neumorphic UI & Built-in Guide
- Handwritten editorial typography (`Dancing Script`, `Caveat`, `Kalam`, `Satisfy`), soft **Neumorphism** elevation across **7 palettes** (`Paper`, `Matcha`, `Draft`, `Clay`, `Mulberry`, `Sepia`, `E-Ink`) in `Light`, `Dark`, and `System` modes, mobile-responsive layout (`<= 640px`), and an in-app **How Wifzy works** guide (`i` inside the top-left menu).

---

## Project Structure

```text
├── src/
│   ├── index.ts          # Worker router, CSP/security headers, network hashing, /api/rooms, /api/files, /api/ws
│   ├── room.ts           # ClipboardRoom DO (WebSockets, public/E2EE rooms & DMs, replies, mentions, unsend, kick, 1h TTL)
│   ├── directory.ts      # RoomDirectory DO (Same Wi-Fi vs Everyone scoping, PIN/passphrase verify, lockout, kick, 15m TTL)
│   └── filestore.ts      # FileStore SQLite DO (2 MB chunks up to 200 MB, X-DM-Pair & Wi-Fi network lock, 1h TTL)
├── public/
│   ├── index.html        # App shell, anchored popovers, Create Room visibility dropdown, reply/upload bars & guide modal
│   ├── styles.css        # Neumorphic styling, 7 paper/ink palettes, reply quotes, collapse mask, responsive mobile layout
│   ├── app.js            # WebSocket client, E2EE rooms & DMs, replies, @mentions, notifications/push alerts, host kick
│   ├── crypto.js         # PBKDF2, P-256 ECDH, AES-GCM-256 message/binary chunk encryption & secret detector
│   ├── editor.js         # Canvas image/avatar crop/rotate/markup & video trim editor
│   ├── avatars.js        # Preset animal SVG avatars & client image compression
│   ├── theme-init.js     # Pre-paint theme/mode loader (strict CSP compatible)
│   └── _headers          # Cloudflare Pages security headers & strict CSP
├── pages-gateway/
│   ├── functions/api/[[path]].js  # Pages Function forwarding /api/* via Worker Service Binding (env.API)
│   ├── build.mjs                  # Builds pages-gateway/dist from public/
│   └── wrangler.jsonc             # Pages project config ("wifichat") & API service binding
├── wrangler.jsonc        # Worker config ("wifidrop-clipboard") & Durable Object migrations
└── package.json
```

---

## Local Development & Deployment

### Prerequisites
- Node.js 20+
- Cloudflare account authenticated with Wrangler (`npx wrangler login`)

### Commands

```bash
# Install dependencies
npm install

# Run TypeScript typecheck
npm run typecheck

# Start local Cloudflare Workers + Durable Objects dev server
npm run dev

# Deploy core Worker & Durable Objects (wifidrop-clipboard)
npm run deploy

# Build & deploy Cloudflare Pages gateways (wifichat & wifzy)
npm run deploy:pages
npm run deploy:wifzy

# Deploy Worker + both Pages gateways together
npm run deploy:all
```

> Deploy the Worker (`npm run deploy`) before the Pages gateways (`npm run deploy:pages` / `npm run deploy:wifzy`) whenever `src/*` or shared `public/*` assets change, because both `wifichat` and `wifzy` forward API and WebSocket traffic to `wifidrop-clipboard` via `env.API`.

---

## Security Headers

Static assets and API responses enforce a strict Content Security Policy (`script-src 'self'`, `frame-ancestors 'none'`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`) configured in [`src/index.ts`](src/index.ts) and [`public/_headers`](public/_headers).
