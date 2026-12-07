// Importi: instanca A luan "TUFA online", instanca B importon prej saj.
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { startServer } from "../src/server.ts";
const sqlDir = join(import.meta.dirname, "../build/sql");
const A = await startServer({ dataDir: "/tmp/claude-0/tufa-data", sqlDir, port: 47822, nextPort: () => null });
rmSync("/tmp/claude-0/tufa-b", { recursive: true, force: true });
const B = await startServer({ dataDir: "/tmp/claude-0/tufa-b", sqlDir, port: 47823, nextPort: () => null, cloud: { url: "http://127.0.0.1:47822", key: "x" } });
const cfgA = JSON.parse(readFileSync("/tmp/claude-0/tufa-data/config.json", "utf8"));
const r = await fetch("http://127.0.0.1:47823/desktop/api/import", { method: "POST", headers: { "content-type": "application/json", origin: "http://127.0.0.1:47823" }, body: JSON.stringify({ email: cfgA.localEmail, password: cfgA.localPassword }) });
console.log("import:", r.status);
let s: any;
for (let i = 0; i < 60; i++) { await new Promise((ok) => setTimeout(ok, 500)); s = await (await fetch("http://127.0.0.1:47823/desktop/api/import-status")).json(); if (s?.finished || s?.error) break; }
console.log(s.error ?? "përfundoi", s.tables.filter((t: any) => t.rows || t.error).map((t: any) => `${t.name}:${t.error ? "ERR " + t.error : t.rows}`).join(", "));
const q = async (db: any, sql: string) => (await db.query(sql)).rows;
for (const sql of ["select count(*)::int n from companies", "select count(*)::int n from invoices", "select count(*)::int n from organization_memberships", "select count(*)::int n from storage.objects", "select email from auth.users"]) {
  console.log(sql, JSON.stringify(await q(A.db, sql)), "→", JSON.stringify(await q(B.db, sql)));
}
const cfgB = JSON.parse(readFileSync("/tmp/claude-0/tufa-b/config.json", "utf8"));
console.log("B setupDone", cfgB.setupDone, "email", cfgB.localEmail);
// B mund të hyjë dhe sheh subjektin
const login = await fetch("http://127.0.0.1:47823/auth/v1/token?grant_type=password", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "local@tufa.desktop", password: cfgB.localPassword }) });
const tok = (await login.json()).access_token;
const comps = await (await fetch("http://127.0.0.1:47823/rest/v1/companies?select=nipt,legal_name", { headers: { authorization: `Bearer ${tok}` } })).json();
console.log("B sheh:", JSON.stringify(comps));
await A.close(); await B.close();
