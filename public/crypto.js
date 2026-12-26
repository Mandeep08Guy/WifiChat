const encoder = new TextEncoder();
const decoder = new TextDecoder();

function bytesToBase64(bytes) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(b64) {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function bytesToHex(bytes) {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function generateSaltHex() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return bytesToHex(bytes);
}

export async function deriveRoomSecrets(pinKey, roomSaltHex) {
  const cleanKey = String(pinKey).trim();
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    encoder.encode(cleanKey),
    "PBKDF2",
    false,
    ["deriveBits", "deriveKey"]
  );

  const [authBits, aesKey] = await Promise.all([
    crypto.subtle.deriveBits(
      {
        name: "PBKDF2",
        salt: encoder.encode(`wifidrop-auth-v2:${roomSaltHex}`),
        iterations: 100_000,
        hash: "SHA-256",
      },
      keyMaterial,
      256
    ),
    crypto.subtle.deriveKey(
      {
        name: "PBKDF2",
        salt: encoder.encode(`wifidrop-e2ee-v2:${roomSaltHex}`),
        iterations: 100_000,
        hash: "SHA-256",
      },
      keyMaterial,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"]
    ),
  ]);
  const authVerifier = bytesToHex(new Uint8Array(authBits));

  return { authVerifier, aesKey };
}

export async function encryptEnvelope(aesKey, envelopeObj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = JSON.stringify(envelopeObj);
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    aesKey,
    encoder.encode(plaintext)
  );
  return JSON.stringify({
    iv: bytesToBase64(iv),
    ct: bytesToBase64(new Uint8Array(encrypted)),
  });
}

export async function decryptEnvelope(aesKey, payloadString) {
  const parsed = JSON.parse(payloadString);
  const iv = base64ToBytes(parsed.iv);
  const ct = base64ToBytes(parsed.ct);
  const decrypted = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv },
    aesKey,
    ct
  );
  return JSON.parse(decoder.decode(decrypted));
}

export async function encryptBinaryChunk(aesKey, arrayBuffer) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    aesKey,
    arrayBuffer
  );
  const out = new Uint8Array(12 + encrypted.byteLength);
  out.set(iv, 0);
  out.set(new Uint8Array(encrypted), 12);
  return out;
}

export async function decryptBinaryChunk(aesKey, arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  if (bytes.byteLength <= 12) {
    throw new Error("Corrupted encrypted chunk.");
  }
  const iv = bytes.subarray(0, 12);
  const ct = bytes.subarray(12);
  return crypto.subtle.decrypt({ name: "AES-GCM", iv }, aesKey, ct);
}

export async function getOrCreateEcdhIdentity() {
  try {
    const raw = sessionStorage.getItem("wifidrop_ecdh_jwk");
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed?.publicJwk && parsed?.privateJwk) {
        const publicKey = await crypto.subtle.importKey(
          "jwk",
          parsed.publicJwk,
          { name: "ECDH", namedCurve: "P-256" },
          true,
          []
        );
        const privateKey = await crypto.subtle.importKey(
          "jwk",
          parsed.privateJwk,
          { name: "ECDH", namedCurve: "P-256" },
          true,
          ["deriveKey"]
        );
        return { publicKey, privateKey, publicJwk: parsed.publicJwk };
      }
    }
  } catch {
    // Regenerate if storage entry was corrupted
  }

  const pair = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveKey"]
  );
  const publicJwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  const privateJwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  try {
    sessionStorage.setItem("wifidrop_ecdh_jwk", JSON.stringify({ publicJwk, privateJwk }));
  } catch {
    // Non-fatal
  }
  return { publicKey: pair.publicKey, privateKey: pair.privateKey, publicJwk };
}

export async function deriveSharedDmKey(myPrivateKey, peerPublicJwk) {
  const peerKey = await crypto.subtle.importKey(
    "jwk",
    peerPublicJwk,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    []
  );
  return crypto.subtle.deriveKey(
    { name: "ECDH", public: peerKey },
    myPrivateKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

export function detectSensitiveText(text) {
  const patterns = [
    { label: "Private Key", regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
    {
      label: "API Secret / Token",
      regex: /\b(sk-[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,})\b/,
    },
    { label: "AWS Access Key", regex: /\bAKIA[0-9A-Z]{16}\b/ },
    {
      label: "JWT Token",
      regex: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
    },
    {
      label: "Credential Assignment",
      regex: /(password|passwd|secret|api[_-]?key|token)\s*[:=]\s*\S{4,}/i,
    },
  ];

  for (const p of patterns) {
    if (p.regex.test(text)) return p.label;
  }
  return null;
}
