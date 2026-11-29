// Teste inicial: carrega o núcleo snes9x headless e roda 60 frames do ROM.
import { LibretroHost } from "romdev-core-host";
import * as platform from "romdev-platform-snes";
import { writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const ROM = path.join(ROOT, "public/games/Super Metroid.sfc");
const OUT = path.join(__dirname);

const host = new LibretroHost();
await host.loadCore(platform.core.jsPath, platform.core.wasmPath);
console.log("Core carregado:", platform.core.name);

await host.loadMedia({ platform: "snes", path: ROM });
console.log("ROM carregado:", ROM);

host.stepFrames(60);
const status = host.getStatus();
console.log("Status:", JSON.stringify(status));

const shot = host.screenshot();
const pngPath = path.join(OUT, "shot-boot.png");
mkdirSync(OUT, { recursive: true });
writeFileSync(pngPath, Buffer.from(shot.pngBase64, "base64"));
console.log("Screenshot salvo:", pngPath, `(${shot.width}x${shot.height})`);

console.log("Boot OK ✅");
process.exit(0);
