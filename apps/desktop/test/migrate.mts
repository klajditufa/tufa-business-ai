import { openDb, asUser } from "../src/db.ts";
import { readFileSync, mkdtempSync, cpSync, mkdirSync } from "node:fs";
import { join } from "node:path";
const root = "/home/claude/tufa-business-ai";
const sqlDir = mkdtempSync("/tmp/claude-0/sqlv-");
cpSync(join(root, "apps/desktop/src/sql/00_desktop_shim.sql"), join(sqlDir, "00_desktop_shim.sql"));
cpSync(join(root, "supabase/migrations"), join(sqlDir, "migrations"), { recursive: true });
cpSync(join(root, "supabase/seed"), join(sqlDir, "seed"), { recursive: true });
const t0 = Date.now();
const db = await openDb(undefined, sqlDir, (m) => process.stdout.write(m.replace("migrim: ", "") + " "));
console.log("\nmigrimet:", Date.now() - t0, "ms");
await db.exec(readFileSync(join(root, "supabase/seed/03_demo.sql"), "utf8"));
let tests = readFileSync(join(root, "supabase/tests/10_rls_isolation.sql"), "utf8");
const vars: Record<string, string> = {};
tests = tests.split("\n").filter((l) => { const m = /^\\set (\w+)\s+(.*)$/.exec(l); if (m) vars[m[1]] = m[2].trim(); return !l.startsWith("\\"); }).join("\n");
for (const [k, v] of Object.entries(vars)) tests = tests.replaceAll(`:'${k}'`, v).replaceAll(`:${k}`, v);
const notices: string[] = [];
try {
  await db.exec(tests, { onNotice: (n: any) => notices.push(n.message) } as any);
} catch (e: any) { console.log("ERROR", e.message); }
console.log(notices.filter((n) => !n.startsWith("ok: ")).join("\n"));
const r = await asUser(db, { role: "authenticated", sub: "11111111-1111-4111-8111-111111111111" }, (tx) => tx.query("select count(*)::int n, auth.uid() u, current_user cu from public.companies"));
console.log(r.rows);

console.log((await db.query("select sales_count from public.company_turnover('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', (current_date - interval '13 months')::date, current_date)")).rows, (await db.query("select min(issue_date), max(issue_date), count(*) from invoices where company_id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' and direction='sale'")).rows);
