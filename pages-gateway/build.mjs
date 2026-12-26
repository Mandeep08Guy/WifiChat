import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const targetArg = process.argv.find((arg) => arg.startsWith("--target="));
const target = targetArg ? targetArg.slice("--target=".length).trim().toLowerCase() : "wifichat";

const TARGETS = {
  wifichat: {
    brand: "WifiChat",
    altBrand: "Wifzy",
    prefix: "wifichat",
    origin: "https://wifichat.pages.dev",
    outDir: "dist",
    webSiteAlt: ["Wifzy", "Wifi Chat", "Wi-Fi Chat", "wifichat.pages.dev"],
    webAppAlt: ["Wifzy", "Wifi Chat", "Same-Wi-Fi Clipboard", "Local Wi-Fi Chat"],
  },
  wifzy: {
    brand: "Wifzy",
    altBrand: "",
    prefix: "wifzy",
    origin: "https://wifzy.in",
    outDir: "dist-wifzy",
    webSiteAlt: ["wifzy.in", "Wi-Fi Clipboard", "Wi-Fi Chat"],
    webAppAlt: ["Same-Wi-Fi Clipboard", "Local Wi-Fi Chat"],
  },
};

const cfg = TARGETS[target];
if (!cfg) {
  throw new Error(`Unknown target "${target}". Expected one of: ${Object.keys(TARGETS).join(", ")}`);
}

const rootDir = path.resolve(import.meta.dirname, "..");
const srcDir = path.join(rootDir, "public");
const distDir = path.join(import.meta.dirname, cfg.outDir);

fs.rmSync(distDir, { recursive: true, force: true });
fs.cpSync(srcDir, distDir, { recursive: true });

if (target !== "wifzy") {
  fs.rmSync(path.join(distDir, "worlds.js"), { force: true });
}

// 1. Rewrite index.html brand, URLs, and structured data
const indexPath = path.join(distDir, "index.html");
let html = fs.readFileSync(indexPath, "utf8");

const brandLabel = cfg.altBrand ? `${cfg.brand} (${cfg.altBrand})` : cfg.brand;
const titleText = `${cfg.brand} — Same-Wi-Fi Clipboard, File Sharing &amp; Private Chat`;
const descText = `${brandLabel} — free online clipboard, local Wi-Fi chat &amp; file sharing between phone, laptop, and PC. No login or app: copy-paste links, screenshots, folders &amp; 200 MB files.`;
const ogDescText = `${brandLabel} is a free browser-based online clipboard, local Wi-Fi chat, and cross-device file sharing app (no login or app). Send text, screenshots, videos, folders, and files up to 200 MB.`;

html = html
  .replace(/<html\b([^>]*)>/, (match, attrs) =>
    /\bdata-site=/.test(attrs)
      ? match.replace(/\bdata-site="[^"]*"/, `data-site="${target}"`)
      : `<html${attrs} data-site="${target}">`
  )
  .replace(/<title>[\s\S]*?<\/title>/, `<title>${titleText}</title>`)
  .replace(
    /<meta name="application-name" content="[^"]*" \/>/,
    `<meta name="application-name" content="${cfg.brand}" />`
  )
  .replace(
    /<meta name="apple-mobile-web-app-title" content="[^"]*" \/>/,
    `<meta name="apple-mobile-web-app-title" content="${cfg.brand}" />`
  )
  .replace(
    /<meta name="description"\s+content="[^"]*" \/>/,
    `<meta name="description"\n    content="${descText}" />`
  )
  .replace(
    /<link rel="canonical" href="[^"]*" \/>/,
    `<link rel="canonical" href="${cfg.origin}/" />`
  )
  .replace(
    /<meta property="og:site_name" content="[^"]*" \/>/,
    `<meta property="og:site_name" content="${cfg.brand}" />`
  )
  .replace(
    /<meta property="og:title" content="[^"]*" \/>/,
    `<meta property="og:title" content="${titleText}" />`
  )
  .replace(
    /<meta property="og:description"\s+content="[^"]*" \/>/,
    `<meta property="og:description"\n    content="${ogDescText}" />`
  )
  .replace(
    /<meta property="og:url" content="[^"]*" \/>/,
    `<meta property="og:url" content="${cfg.origin}/" />`
  )
  .replace(
    /<meta property="og:image" content="[^"]*" \/>/,
    `<meta property="og:image" content="${cfg.origin}/icon-512.png" />`
  )
  .replace(
    /<meta property="og:image:alt" content="[^"]*" \/>/,
    `<meta property="og:image:alt" content="${cfg.brand} logo" />`
  )
  .replace(
    /<meta name="twitter:title" content="[^"]*" \/>/,
    `<meta name="twitter:title" content="${titleText}" />`
  )
  .replace(
    /<meta name="twitter:description"\s+content="[^"]*" \/>/,
    `<meta name="twitter:description"\n    content="${ogDescText}" />`
  )
  .replace(
    /<meta name="twitter:image" content="[^"]*" \/>/,
    `<meta name="twitter:image" content="${cfg.origin}/icon-512.png" />`
  )
  .replace(/How (?:Wifzy|WifiChat) works/g, `How ${cfg.brand} works`)
  .replace(/How (?:Wifzy|WifiChat) Works/g, `How ${cfg.brand} Works`)
  .replace(/alt="(?:Wifzy|WifiChat) logo"/g, `alt="${cfg.brand} logo"`)
  .replace(/<h1>(?:Wifzy|WifiChat)<\/h1>/g, `<h1>${cfg.brand}</h1>`)
  .replace(/placeholder="(?:Wifzy|WifiChat)-Batch"/g, `placeholder="${cfg.brand}-Batch"`);

// Update JSON-LD and recompute exact CSP SHA-256 hash
const ldMatch = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
if (!ldMatch) {
  throw new Error("Missing JSON-LD <script> block in public/index.html");
}
const ldObj = JSON.parse(ldMatch[1]);
for (const node of ldObj["@graph"] || []) {
  if (node["@type"] === "WebSite") {
    node.name = cfg.brand;
    node.alternateName = cfg.webSiteAlt;
    node.url = `${cfg.origin}/`;
  } else if (node["@type"] === "WebApplication") {
    node.name = cfg.brand;
    node.alternateName = cfg.webAppAlt;
    node.url = `${cfg.origin}/`;
    node.image = `${cfg.origin}/icon-512.png`;
    node.description = `${brandLabel} is a free browser-based online clipboard, local Wi-Fi chat, and cross-device file sharing app between phone, tablet, laptop, and PC with no login, no sign-up, and no app install. Supports copy-paste snippets, links, screenshots, photos, videos, folders, and large files up to 200 MB, plus temporary encrypted private rooms, 1-on-1 DMs, and auto-deleting messages.`;
  }
}
const newLd = JSON.stringify(ldObj);
html = html.replace(
  /<script type="application\/ld\+json">[\s\S]*?<\/script>/,
  `<script type="application/ld+json">${newLd}</script>`
);
// 2. Rewrite app.js display brand, filenames, and emit content-hashed immutable assets
const contentHash = (content) =>
  crypto.createHash("sha256").update(content).digest("hex").slice(0, 8);
const emitHashedAsset = (fileName) => {
  const fullPath = path.join(distDir, fileName);
  const ext = path.extname(fileName);
  const base = path.basename(fileName, ext);
  const raw = fs.readFileSync(fullPath);
  const hashedName = `${base}.${contentHash(raw)}${ext}`;
  fs.writeFileSync(path.join(distDir, hashedName), raw);
  fs.rmSync(fullPath, { force: true });
  return hashedName;
};

const editorHashed = emitHashedAsset("editor.js");
const avatarsHashed = emitHashedAsset("avatars.js");
const cryptoHashed = emitHashedAsset("crypto.js");
const zipHashed = emitHashedAsset("zip.js");
const worldsHashed = target === "wifzy" ? emitHashedAsset("worlds.js") : "";
const stylesHashed = emitHashedAsset("styles.css");
const themeInitHashed = emitHashedAsset("theme-init.js");

const appPath = path.join(distDir, "app.js");
let appJs = fs.readFileSync(appPath, "utf8");
appJs = appJs
  .replace(/logo\.alt = "(?:Wifzy|WifiChat) logo";/g, `logo.alt = "${cfg.brand} logo";`)
  .replace(/\? "(?:Wifzy|WifiChat)"/g, `? "${cfg.brand}"`)
  .replace(/"(?:Wifzy|WifiChat)-Batch"/g, `"${cfg.brand}-Batch"`)
  .replace(/from "\/editor\.js"/g, `from "/${editorHashed}"`)
  .replace(/from "\/avatars\.js"/g, `from "/${avatarsHashed}"`)
  .replace(/from "\/crypto\.js"/g, `from "/${cryptoHashed}"`)
  .replace(/from "\/zip\.js"/g, `from "/${zipHashed}"`);
if (worldsHashed) {
  appJs = appJs
    .replace(/from "\/worlds\.js"/g, `from "/${worldsHashed}"`)
    .replace(/import\("\/worlds\.js"\)/g, `import("/${worldsHashed}")`);
}
fs.writeFileSync(appPath, appJs, "utf8");
const appHashed = emitHashedAsset("app.js");

// Point HTML at content-hashed assets so browsers/WebAPKs cache long-term and always pick up fresh deploys
html = html
  .replace(/href="\/styles\.css"/g, `href="/${stylesHashed}"`)
  .replace(/src="\/theme-init\.js"/g, `src="/${themeInitHashed}"`)
  .replace(/src="\/app\.js"/g, `src="/${appHashed}"`);

fs.writeFileSync(indexPath, html, "utf8");

// 3. Patch _headers with the exact SHA-256 hash, strip workers.dev rules, and add immutable asset caching
const headersPath = path.join(distDir, "_headers");
const rawHeaders = fs
  .readFileSync(headersPath, "utf8")
  .replace(/\r?\nhttps:\/\/wifidrop-clipboard\.mandeepbandla\.workers\.dev\/\*[\s\S]*$/m, "")
  .trimEnd();
const hash = `'sha256-${crypto.createHash("sha256").update(newLd, "utf8").digest("base64")}'`;
if (!/'sha256-[A-Za-z0-9+/=]+'/.test(rawHeaders)) {
  throw new Error("Missing existing SHA-256 hash in public/_headers");
}
const hashedAssets = [
  editorHashed,
  avatarsHashed,
  cryptoHashed,
  zipHashed,
  stylesHashed,
  themeInitHashed,
  appHashed,
];
if (worldsHashed) hashedAssets.push(worldsHashed);
const cacheRules = hashedAssets
  .map((name) => `/${name}\n  Cache-Control: public, max-age=31536000, immutable`)
  .join("\n\n");
fs.writeFileSync(
  headersPath,
  `${rawHeaders.replace(/'sha256-[A-Za-z0-9+/=]+'/, hash)}\n\n${cacheRules}\n`,
  "utf8"
);

// 4. Rewrite site.webmanifest, robots.txt, and sitemap.xml
const manifestPath = path.join(distDir, "site.webmanifest");
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
manifest.name = cfg.brand;
manifest.short_name = cfg.brand;
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");

const robotsPath = path.join(distDir, "robots.txt");
const robots = fs.readFileSync(robotsPath, "utf8").replace(/https:\/\/[^/\s]+\/sitemap\.xml/g, `${cfg.origin}/sitemap.xml`);
fs.writeFileSync(robotsPath, robots, "utf8");

const todayIso = new Date().toISOString().slice(0, 10);
const sitemapPath = path.join(distDir, "sitemap.xml");
const sitemap = fs
  .readFileSync(sitemapPath, "utf8")
  .replace(/<loc>https:\/\/[^<]+<\/loc>/g, `<loc>${cfg.origin}/</loc>`)
  .replace(/<lastmod>[^<]+<\/lastmod>/g, `<lastmod>${todayIso}</lastmod>`);
fs.writeFileSync(sitemapPath, sitemap, "utf8");

console.log(`Built "${target}" (${cfg.brand}, ${cfg.origin}) -> pages-gateway/${cfg.outDir}`);
