import { access, readFile } from "node:fs/promises";

const required = [
  "index.html",
  "manifest.webmanifest",
  "sw.js",
  ".nojekyll",
  "icons/favicon-32.png",
  "icons/apple-touch-icon.png",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "icons/icon-maskable-512.png",
  "models/uvdoc-grid.onnx",
  "models/LICENSE-APACHE-2.0.txt",
];

await Promise.all(required.map((path) => access(new URL(`../dist/${path}`, import.meta.url))));
const manifest = JSON.parse(
  await readFile(new URL("../dist/manifest.webmanifest", import.meta.url), "utf8"),
);
if (manifest.start_url !== "./" || manifest.scope !== "./" || manifest.display !== "standalone") {
  throw new Error("Manifest is not configured for a GitHub Pages project path.");
}
if (!manifest.icons.some((icon) => icon.purpose === "maskable")) {
  throw new Error("Manifest has no maskable icon.");
}

const html = await readFile(new URL("../dist/index.html", import.meta.url), "utf8");
if (!html.includes("./manifest.webmanifest") || !html.includes("./assets/")) {
  throw new Error("Built HTML does not use repository-relative assets.");
}

const serviceWorker = await readFile(new URL("../dist/sw.js", import.meta.url), "utf8");
if (!serviceWorker.includes("request.mode === \"navigate\"") || !serviceWorker.includes("/models/")) {
  throw new Error("Service worker is missing offline navigation or heavy-asset caching.");
}

console.log(`Pages artifact OK (${required.length} required files, relative base, PWA)`);
