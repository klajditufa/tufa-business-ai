/**
 * Baza e të dhënave e programit: Postgres i plotë në WebAssembly (PGlite), në dosjen e të dhënave të përdoruesit.
 * Nuk ka server dhe nuk ka binarë vendas: i njëjti skedar punon në Mac dhe Windows.
 * Në nisje aplikohen shim-i (rolet, auth, storage si Supabase) dhe migrimet e reja nga supabase/migrations.
 */
import { PGlite, type Transaction } from "@electric-sql/pglite";
import { citext } from "@electric-sql/pglite/contrib/citext";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

export type Db = PGlite;
export type Tx = Transaction;

export type Claims = { sub?: string; role: "anon" | "authenticated" | "service_role"; email?: string; [k: string]: unknown };

const SEEDS = ["01_tax_rules.sql", "02_tax_calendar.sql"];

export async function openDb(dataDir: string | undefined, sqlDir: string, log: (m: string) => void = () => {}): Promise<Db> {
  const db = await PGlite.create({ dataDir, extensions: { citext, pgcrypto } });
  await db.exec(`create schema if not exists tufa_desktop;
    create table if not exists tufa_desktop.migrations (name text primary key, applied_at timestamptz not null default now());`);
  const applied = new Set((await db.query<{ name: string }>("select name from tufa_desktop.migrations")).rows.map((r) => r.name));
  const steps: [string, string][] = [["00_desktop_shim.sql", join(sqlDir, "00_desktop_shim.sql")]];
  const migrations = join(sqlDir, "migrations");
  for (const f of readdirSync(migrations).filter((f) => f.endsWith(".sql")).sort()) steps.push([f, join(migrations, f)]);
  for (const f of SEEDS) if (existsSync(join(sqlDir, "seed", f))) steps.push([`seed/${f}`, join(sqlDir, "seed", f)]);
  for (const [name, file] of steps) {
    if (applied.has(name)) continue;
    log(`migrim: ${name}`);
    const sql = readFileSync(file, "utf8");
    await db.transaction(async (tx) => {
      await tx.exec(`set search_path = "$user", public, extensions;\n${sql}`);
      await tx.query("insert into tufa_desktop.migrations (name) values ($1)", [name]);
    });
  }
  await db.exec(`set search_path = "$user", public, extensions;`);
  return db;
}

/**
 * Ekzekuton një punë si përdoruesi i token-it (si PostgREST): rol + request.jwt.claims brenda një transaksioni,
 * që RLS dhe auth.uid() të sillen njësoj si në Supabase.
 */
export async function asUser<T>(db: Db, claims: Claims, work: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    const role = ["anon", "authenticated", "service_role"].includes(claims.role) ? claims.role : "anon";
    await tx.query("select set_config('request.jwt.claims', $1, true), set_config('request.jwt.claim.sub', $2, true), set_config('request.jwt.claim.role', $3, true)", [
      JSON.stringify(claims),
      claims.sub ?? "",
      role,
    ]);
    await tx.exec(`set local role ${role}; set local search_path = "$user", public, extensions;`);
    return work(tx);
  });
}
