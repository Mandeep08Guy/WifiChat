import fs from "node:fs";
import path from "node:path";

const rootDir = path.resolve(import.meta.dirname, "..");
const srcDir = path.join(rootDir, "public");
const distDir = path.join(import.meta.dirname, "dist");

fs.rmSync(distDir, { recursive: true, force: true });
fs.cpSync(srcDir, distDir, { recursive: true });
console.log("Copied public assets to pages-gateway/dist");
