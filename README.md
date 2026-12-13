# WifiDrop — Same-Wi-Fi Clipboard, E2EE Private Rooms & Personal Chats

Zero-friction online clipboard and ephemeral real-time chat built on **Cloudflare Workers**, **Durable Objects**, **Cloudflare Pages**, and **Web Crypto API**.

Devices on the same network (public IP scope) land directly in a shared room to drop text snippets, images, or files up to **200 MB**—while **Private Rooms**, **1-on-1 Direct Messages**, and **`@mentions`** keep sensitive shares end-to-end encrypted in the browser.

---

## Live Testing Links

Both endpoints are backed by the same Durable Objects backend and share live rooms, messages, and files:

| Surface | URL | Role |
| --- | --- | --- |
| **Cloudflare Pages Gateway** *(recommended for mobile)* | https://wifichat.pages.dev | Serves static assets and forwards `/api/*` + WebSockets over a Service Binding (`env.API`) |
| **Cloudflare Worker Backend** | https://wifidrop-clipboard.mandeepbandla.workers.dev | Core Worker hosting `ClipboardRoom`, `RoomDirectory`, and `FileStore` Durable Objects |

> **Why keep both?** `wifichat.pages.dev` uses a Cloudflare Service Binding (`services: [{ binding: "API", service: "wifidrop-clipboard" }]` in [`pages-gateway/wrangler.jsonc`](pages-gateway/wrangler.jsonc)) to route `/api/*` requests and WebSocket upgrades directly to `wifidrop-clipboard`, giving mobile browsers a short `*.pages.dev` domain without breaking Durable Object state.

---

## Key Features

### 1. Public Same-Wi-Fi Clipboard
- Devices sharing the same public network IP (hashed server-side with `ROOM_SALT`) automatically connect to a scoped `ClipboardRoom` WebSocket room, with an empty-state reminder that shared Wi-Fi or mobile carrier CGNAT networks share one Public feed.
- Paste or drop text, inline images, videos, or any file up to **200 MB** with one-click copy/download.
- Automatic sensitive-secret detector warns before posting tokens/keys/passwords to Public Chat (`detectSensitiveText` in [`public/crypto.js`](public/crypto.js)).

### 2. Code-Locked Private Rooms (End-to-End Encrypted)
- Create a named room protected by either a quick **4-character key** (default) or a **6+ character passphrase** (`Passphrase (6+)` toggle) via the **Private chats** upward menu.
- Raw room keys never leave the browser: PBKDF2 (`SHA-256`, 100,000 iterations) derives both an authentication verifier (`authVerifier`) and an encryption key (`AES-GCM`, 256-bit).
- Room names/presence update live; empty/inactive private rooms auto-delete after **15 minutes**, and creators can delete their room at any time using their stored creator token.
- Brute-force lockout (`5` failed key attempts locks verification per IP hash for 15 minutes).

### 3. Active Members List & 1-on-1 Encrypted DMs
- Tap **`X online`** at the top-left to view everyone currently connected in the room and start a **1-on-1 personal chat** (`Chat`).
- Direct messages use ephemeral session **P-256 ECDH** key exchange + **AES-GCM-256** (`getOrCreateEcdhIdentity`, `deriveSharedDmKey` in [`public/crypto.js`](public/crypto.js)), routed exclusively between sender and recipient sockets and isolated at the `FileStore` layer via `X-DM-Pair` scoping.

### 4. `@Mentions` & Unified Notifications
- Type **`@`** in any composer (Public Chat, Private Room, or DM) to open an upward autocomplete menu of active room members (`ArrowUp`/`ArrowDown`/`Enter`/`Tab` or tap).
- Mentioned recipients get highlighted badges (`.mention-chip.me` + `.msg-bubble.mentioned-me`), instant toast alerts, tab title counters (`(N)`), optional granted background desktop alerts, and clickable entries in the top-right **Bell Notifications** dropdown (`Jump` straight to the message or open DM threads).

### 5. Media Editor & Chunked 200 MB File Transfers
- Built-in client-side **Media Editor** ([`public/editor.js`](public/editor.js)) supports crop/aspect ratios, 90-degree rotation, horizontal flip, freehand markup, avatar framing, and video start/end trimming before upload.
- Files split into **2 MB** chunks (`FileStore` SQLite Durable Object) with **Pause / Resume / Cancel** upload controls and encrypted binary chunking in Private Rooms and DMs.
- **Unsend** removes any message or attachment for all participants with a WhatsApp-style tombstone notice.
- All messages, DMs, and files expire automatically after **1 hour**.

### 6. Editorial UI & Customization
- Handwritten editorial aesthetic (`Dancing Script`, `Caveat`, `Kalam`, `Satisfy`), anchored dropdown/dropup menus with subtle background blur (`backdrop-filter: blur(2.5px)`), responsive mobile dock layout, and **7 paper & ink themes** (`Paper`, `Matcha`, `Draft`, `Clay`, `Mulberry`, `Sepia`, `E-Ink`) across `Light`, `Dark`, and `System` modes.

---

## Project Structure

```text
├── src/
│   ├── index.ts          # Worker router, security headers/CSP, /api/rooms, /api/files, /api/ws
│   ├── room.ts           # ClipboardRoom Durable Object (WebSockets, DMs, mentions, 1h expiry, unsend)
│   ├── directory.ts      # RoomDirectory Durable Object (room list, PIN verifier, creator delete, 15m TTL)
│   └── filestore.ts      # FileStore SQLite Durable Object (2 MB chunks up to 200 MB, X-DM-Pair scoping)
├── public/
│   ├── index.html        # Semantic HTML shell & anchored popover menus
│   ├── styles.css        # Editorial typography, 7 paper/ink themes, dark/light tokens, responsive layout
│   ├── app.js            # WebSocket client, E2EE orchestration, DMs, @mentions, notifications
│   ├── crypto.js         # PBKDF2, ECDH P-256, AES-GCM-256 envelopes & binary chunk encryption
│   ├── editor.js         # Canvas image/avatar cropper, markup & video trim editor
│   ├── avatars.js        # Preset animal SVG avatars & client image compression
│   ├── theme-init.js     # Pre-paint theme initialization (strict CSP friendly)
│   └── _headers          # Cloudflare Pages security headers & strict CSP
├── pages-gateway/
│   ├── functions/api/[[path]].js  # Pages Function forwarding /api/* via Worker Service Binding
│   ├── build.mjs                  # Copies public/ into pages-gateway/dist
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

# Build & deploy Cloudflare Pages gateway (wifichat)
npm run deploy:pages
```

> Note: Deploy the Worker (`npm run deploy`) before deploying the Pages gateway (`npm run deploy:pages`) when backend `/api/*` routes change, since `wifichat` binds directly to `wifidrop-clipboard`.

---

## Security Headers

Static responses and API endpoints enforce strict Content Security Policy (`script-src 'self'`, `frame-ancestors 'none'`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`) configured in [`src/index.ts`](src/index.ts) and [`public/_headers`](public/_headers).
