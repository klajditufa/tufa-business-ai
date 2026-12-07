// Përgatit dosjen app/ që paketon electron-builder: main + preload-et (esbuild) dhe PGlite (WASM).
import { build } from "esbuild";
import { cpSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const pkgDir = join(here, "..");
const root = join(pkgDir, "..", "..");
const ext = join(root, "extension", "tufa-efiling");
const out = join(pkgDir, "app");
const pkg = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));

// 1. Skriptet e shtesës si funksione (një funksion për kontekst, që TufaPortal të jetë i përbashkët pa eval)
const read = (f) => readFileSync(join(ext, f), "utf8");
writeFileSync(
  join(pkgDir, "src", "electron", "portal-scripts.generated.ts"),
  `// GJENERUAR nga scripts/build-main.mjs nga extension/tufa-efiling — mos e ndrysho.\n/* eslint-disable */\n// @ts-nocheck\nexport function runPortal() {\n${read("portal.js")}\n${read("capture.js")}\n}\nexport function runLogin() {\n${read("login.js")}\n}\n`,
);

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, "dist"), { recursive: true });
const common = { bundle: true, platform: "node", format: "cjs", target: "node20", external: ["electron", "@electric-sql/pglite"], logLevel: "warning", legalComments: "none" };
await build({ ...common, entryPoints: [join(pkgDir, "src", "electron", "main.ts")], outfile: join(out, "dist", "main.js") });
await build({ ...common, entryPoints: [join(pkgDir, "src", "electron", "preload-app.ts")], outfile: join(out, "dist", "preload-app.js") });
await build({ ...common, entryPoints: [join(pkgDir, "src", "electron", "preload-portal.ts")], outfile: join(out, "dist", "preload-portal.js") });

// 2. PGlite (Postgres në WebAssembly) si modul i jashtëm, me skedarët .wasm/.data
const require = createRequire(join(pkgDir, "package.json"));
const pglite = realpathSync(join(pkgDir, "node_modules", "@electric-sql", "pglite"));
cpSync(pglite, join(out, "node_modules", "@electric-sql", "pglite"), { recursive: true, dereference: true });

writeFileSync(
  join(out, "package.json"),
  JSON.stringify({ name: "tufa-business", productName: pkg.productName, version: pkg.version, description: pkg.description, author: pkg.author, main: "dist/main.js", dependencies: { "@electric-sql/pglite": pkg.dependencies["@electric-sql/pglite"] } }, null, 2),
);
console.log("✓ app/ gati");
