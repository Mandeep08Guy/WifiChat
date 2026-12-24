// Zero-dependency client-side ZIP (STORE, method 0) builder for WifiChat.
// Runs entirely in the browser with no external requests (strict CSP friendly).

const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC32_TABLE[i] = c >>> 0;
}

const SLICE_BYTES = 2 * 1024 * 1024;
const textEncoder = new TextEncoder();

function crc32Update(crc, bytes) {
  let c = crc >>> 0;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return c >>> 0;
}

function toDosDateTime(ms) {
  const d = new Date(Number.isFinite(ms) ? ms : Date.now());
  const year = Math.max(1980, Math.min(2107, d.getFullYear()));
  const month = d.getMonth() + 1;
  const day = d.getDate();
  const hours = d.getHours();
  const minutes = d.getMinutes();
  const seconds = Math.floor(d.getSeconds() / 2);
  const dosDate = ((year - 1980) << 9) | (month << 5) | day;
  const dosTime = (hours << 11) | (minutes << 5) | seconds;
  return { dosTime, dosDate };
}

export function sanitizeZipPath(rawPath) {
  const parts = String(rawPath || "file")
    .replace(/\\/g, "/")
    .split("/")
    .filter((seg) => seg && seg !== "." && seg !== "..");
  return parts.length > 0 ? parts.join("/") : "file";
}

function dedupeZipPath(path, used) {
  if (!used.has(path)) {
    used.add(path);
    return path;
  }
  const slash = path.lastIndexOf("/");
  const dir = slash >= 0 ? path.slice(0, slash + 1) : "";
  const base = slash >= 0 ? path.slice(slash + 1) : path;
  const dot = base.lastIndexOf(".");
  const stem = dot > 0 ? base.slice(0, dot) : base;
  const ext = dot > 0 ? base.slice(dot) : "";
  let n = 2;
  let candidate = `${dir}${stem} (${n})${ext}`;
  while (used.has(candidate)) {
    n += 1;
    candidate = `${dir}${stem} (${n})${ext}`;
  }
  used.add(candidate);
  return candidate;
}

export function estimateZipSize(entries) {
  let total = 22; // End of central directory
  for (const entry of entries) {
    const nameLen = textEncoder.encode(sanitizeZipPath(entry.path || entry.file?.name || "file")).length;
    total += 30 + nameLen + (entry.file?.size || 0) + 46 + nameLen + 16;
  }
  return total;
}

/**
 * Builds a standard STORE (uncompressed) ZIP Blob from [{ file, path }].
 * Keeps zero-copy Blob slices for file bodies and updates CRC-32 in 2 MB chunks.
 */
export async function buildZipBlob(entries, options = {}) {
  const { maxBytes = 200 * 1024 * 1024, onProgress = null } = options;
  const usedPaths = new Set();
  const normalized = entries
    .filter((e) => e && e.file)
    .map((e) => {
      const cleanPath = dedupeZipPath(sanitizeZipPath(e.path || e.file.name || "file"), usedPaths);
      return { file: e.file, path: cleanPath, nameBytes: textEncoder.encode(cleanPath) };
    });

  if (normalized.length === 0) {
    throw new Error("No files found to zip.");
  }

  let estimated = 22;
  let totalFileBytes = 0;
  for (const item of normalized) {
    totalFileBytes += item.file.size;
    estimated += 30 + item.nameBytes.length + item.file.size + 46 + item.nameBytes.length;
  }
  if (estimated > maxBytes) {
    throw new Error("Selected files exceed the 200 MB limit.");
  }

  const parts = [];
  const centralParts = [];
  let offset = 0;
  let processedBytes = 0;

  for (const item of normalized) {
    const size = item.file.size >>> 0;
    let crc = 0xffffffff;
    for (let pos = 0; pos < item.file.size; pos += SLICE_BYTES) {
      const slice = item.file.slice(pos, Math.min(item.file.size, pos + SLICE_BYTES));
      const buf = new Uint8Array(await slice.arrayBuffer());
      crc = crc32Update(crc, buf);
      processedBytes += buf.length;
      if (onProgress && totalFileBytes > 0) {
        onProgress(processedBytes, totalFileBytes);
      }
    }
    crc = (crc ^ 0xffffffff) >>> 0;

    const { dosTime, dosDate } = toDosDateTime(item.file.lastModified);
    const nameLen = item.nameBytes.length;

    // Local file header (30 bytes + filename)
    const lfh = new Uint8Array(30 + nameLen);
    const lfhView = new DataView(lfh.buffer);
    lfhView.setUint32(0, 0x04034b50, true);
    lfhView.setUint16(4, 20, true); // version needed: 2.0
    lfhView.setUint16(6, 0x0800, true); // general purpose bit 11: UTF-8
    lfhView.setUint16(8, 0, true); // compression method: STORE
    lfhView.setUint16(10, dosTime, true);
    lfhView.setUint16(12, dosDate, true);
    lfhView.setUint32(14, crc, true);
    lfhView.setUint32(18, size, true);
    lfhView.setUint32(22, size, true);
    lfhView.setUint16(26, nameLen, true);
    lfhView.setUint16(28, 0, true); // extra field len
    lfh.set(item.nameBytes, 30);

    parts.push(lfh);
    if (size > 0) {
      parts.push(item.file);
    }

    // Central directory header (46 bytes + filename)
    const cdh = new Uint8Array(46 + nameLen);
    const cdhView = new DataView(cdh.buffer);
    cdhView.setUint32(0, 0x02014b50, true);
    cdhView.setUint16(4, 20, true); // version made by
    cdhView.setUint16(6, 20, true); // version needed
    cdhView.setUint16(8, 0x0800, true); // UTF-8
    cdhView.setUint16(10, 0, true); // STORE
    cdhView.setUint16(12, dosTime, true);
    cdhView.setUint16(14, dosDate, true);
    cdhView.setUint32(16, crc, true);
    cdhView.setUint32(20, size, true);
    cdhView.setUint32(24, size, true);
    cdhView.setUint16(28, nameLen, true);
    cdhView.setUint16(30, 0, true); // extra len
    cdhView.setUint16(32, 0, true); // comment len
    cdhView.setUint16(34, 0, true); // disk number
    cdhView.setUint16(36, 0, true); // internal attrs
    cdhView.setUint32(38, 0, true); // external attrs
    cdhView.setUint32(42, offset >>> 0, true);
    cdh.set(item.nameBytes, 46);
    centralParts.push(cdh);

    offset += lfh.byteLength + size;
  }

  let cdSize = 0;
  for (const cdh of centralParts) {
    parts.push(cdh);
    cdSize += cdh.byteLength;
  }

  const eocd = new Uint8Array(22);
  const eocdView = new DataView(eocd.buffer);
  eocdView.setUint32(0, 0x06054b50, true);
  eocdView.setUint16(4, 0, true);
  eocdView.setUint16(6, 0, true);
  eocdView.setUint16(8, normalized.length, true);
  eocdView.setUint16(10, normalized.length, true);
  eocdView.setUint32(12, cdSize >>> 0, true);
  eocdView.setUint32(16, offset >>> 0, true);
  eocdView.setUint16(20, 0, true);
  parts.push(eocd);

  return new Blob(parts, { type: "application/zip" });
}
