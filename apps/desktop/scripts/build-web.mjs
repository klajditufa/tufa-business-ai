// Ndërton aplikacionin web (apps/web) si server Next i pavarur për programin desktop dhe e kopjon te build/web.
import { execSync } from "node:child_process";
import { cpSync, rmSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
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
// electron-builder nuk kopjon dosjet node_modules te extraResources: ato shkojnë si një zip
// që programi e hap në kopjen e vet të aplikacionit (src/electron/main.ts, preparedWebDir).
{
  const nm = join(out, "web", "node_modules");
  const files = {};
  const walk = (dir, rel) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(p, r);
      else if (e.isFile()) files[r] = [readFileSync(p), { level: 6, mode: statSync(p).mode & 0o777 }];
    }
  };
  walk(nm, "");
  writeFileSync(join(out, "web", "node_modules.zip"), zipSync(files));
  rmSync(nm, { recursive: true, force: true });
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
