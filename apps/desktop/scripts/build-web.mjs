// Ndërton aplikacionin web (apps/web) si server Next i pavarur për programin desktop dhe e kopjon te build/web.
import { execSync } from "node:child_process";
import { cpSync, rmSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, lstatSync, realpathSync } from "node:fs";
import { zipSync } from "fflate";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..", "..");
const web = join(root, "apps", "web");
const out = join(here, "..", "build");
export const PORT = 47821;

const env = {
  ...process.env,
  TUFA_DESKTOP: "1",
  NEXT_PUBLIC_TUFA_DESKTOP: "1",
  NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${PORT}`,
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "tufa-desktop-local-key",
  NEXT_TELEMETRY_DISABLED: "1",
};
rmSync(join(web, ".next"), { recursive: true, force: true });
execSync("pnpm exec next build", { cwd: web, env, stdio: "inherit" });

rmSync(join(out, "web"), { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(join(web, ".next", "standalone"), join(out, "web"), { recursive: true, dereference: true, verbatimSymlinks: false });
cpSync(join(web, ".next", "static"), join(out, "web", "apps", "web", ".next", "static"), { recursive: true });
// sharp (optimizimi i imazheve) ka binarë vetëm për Linux këtu dhe nuk përdoret: hiqet.
for (const dir of [join(out, "web", "node_modules", ".pnpm"), join(out, "web", "node_modules")]) {
  if (!existsSync(dir)) continue;
  for (const name of readdirSync(dir)) if (/^(@img|sharp)/.test(name)) rmSync(join(dir, name), { recursive: true, force: true });
}
// node_modules i Next standalone vjen me strukturën e pnpm (lidhje simbolike, shpesh absolute drejt kësaj makine).
// E kthejmë në një node_modules të sheshtë me skedarë realë: web/node_modules/<paketa>.
{
  const nm = join(out, "web", "node_modules");
  const store = join(web, ".next", "standalone", "node_modules", ".pnpm");
  const flat = join(out, "web", "flat_modules");
  const chosen = new Map(); // emri → { dir, version }
  for (const entry of readdirSync(store)) {
    const inner = join(store, entry, "node_modules");
    if (!existsSync(inner)) continue;
    const names = [];
    for (const n of readdirSync(inner)) {
      if (n.startsWith("@")) for (const m of readdirSync(join(inner, n))) names.push(`${n}/${m}`);
      else names.push(n);
    }
    for (const name of names) {
      const dir = join(inner, name);
      if (lstatSync(dir).isSymbolicLink()) continue; // varësi e lidhur: paketa reale është në hyrjen e vet
      if (/^(@img\/|sharp$)/.test(name)) continue; // optimizimi i imazheve nuk përdoret
      const pj = join(dir, "package.json");
      const version = existsSync(pj) ? JSON.parse(readFileSync(pj, "utf8")).version ?? "0.0.0" : "0.0.0";
      const prev = chosen.get(name);
      const newer = (a, b) => a.split(".").map(Number).reduce((r, x, i) => r || x - (Number(b.split(".")[i]) || 0), 0) > 0;
      if (!prev || newer(version, prev.version)) chosen.set(name, { dir, version });
    }
  }
  rmSync(flat, { recursive: true, force: true });
  for (const [name, { dir }] of chosen) cpSync(realpathSync(dir), join(flat, ...name.split("/")), { recursive: true, dereference: true });
  rmSync(nm, { recursive: true, force: true });
  rmSync(join(out, "web", "apps", "web", "node_modules"), { recursive: true, force: true });
  if (!chosen.has("next")) throw new Error("next mungon në standalone");
  // asnjë lidhje simbolike nuk duhet të mbetet në paketë
  const links = [];
  const scan = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isSymbolicLink()) links.push(p); else if (e.isDirectory()) scan(p); } };
  scan(join(out, "web", "apps"));
  if (links.length) throw new Error(`lidhje simbolike: ${links.slice(0, 5).join(", ")}`);
  console.log(`  node_modules: ${chosen.size} paketa (${[...chosen.keys()].join(", ")})`);

  // electron-builder nuk kopjon dosjet node_modules te extraResources: shkojnë si një zip
  // që programi e hap në kopjen e vet të aplikacionit (src/electron/main.ts, preparedWebDir).
  const files = {};
  const walk = (dir, rel) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(p, r);
      else if (e.isFile()) files[r] = [readFileSync(p), { level: 6 }];
      else throw new Error(`lidhje simbolike e mbetur: ${p}`);
    }
  };
  walk(flat, "");
  writeFileSync(join(out, "web", "node_modules.zip"), zipSync(files));
  rmSync(flat, { recursive: true, force: true });
}
if (existsSync(join(web, "public"))) cpSync(join(web, "public"), join(out, "web", "apps", "web", "public"), { recursive: true });

// SQL: shim-i i programit + migrimet dhe seed-et e Supabase
rmSync(join(out, "sql"), { recursive: true, force: true });
mkdirSync(join(out, "sql"), { recursive: true });
cpSync(join(here, "..", "src", "sql", "00_desktop_shim.sql"), join(out, "sql", "00_desktop_shim.sql"));
cpSync(join(root, "supabase", "migrations"), join(out, "sql", "migrations"), { recursive: true });
mkdirSync(join(out, "sql", "seed"), { recursive: true });
for (const f of ["01_tax_rules.sql", "02_tax_calendar.sql"]) cpSync(join(root, "supabase", "seed", f), join(out, "sql", "seed", f));
console.log("✓ build/web dhe build/sql gati");
