/**
 * Importi një herë nga TUFA online (Supabase) në bazën e këtij kompjuteri.
 * Hyhet me llogarinë e përdoruesit (email + fjalëkalim) dhe lexohet vetëm ajo që RLS i lejon atij;
 * fjalëkalimi i llogarisë online nuk ruhet. Kredencialet e ruajtura në Vault nuk lexohen (nuk dalin kurrë nga Supabase).
 */
import { createClient } from "@supabase/supabase-js";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import type { Db } from "./db";

export const CLOUD_URL = "https://znqptnmhfbhvwjzborbv.supabase.co";
export const CLOUD_KEY = "sb_publishable_lZw2p_OJadKsRwCyiTepeg_gGgHa5KI";

export type ImportProgress = { running: boolean; step: string; done: number; tables: { name: string; rows: number; error?: string }[]; error: string | null; finished: boolean };

/** Tabelat që kopjohen (renditja nuk ka rëndësi: FK-të çaktivizohen gjatë importit). */
const TABLES = [
  "organizations", "organization_memberships", "companies", "company_memberships", "invitations",
  "fiscal_periods", "customers", "suppliers", "invoices", "invoice_items", "invoice_documents",
  "tax_obligations", "tax_declarations", "documents", "integrations", "sync_jobs", "import_batches", "import_rows",
  "bank_transactions", "notifications", "tasks",
  "payroll_declarations", "payroll_declaration_lines", "rent_withholdings", "customs_declarations", "company_registry",
  "ai_conversations", "ai_messages", "audit_logs", "subscriptions",
];

type Options = {
  db: Db;
  /** Vetëm për teste: një tjetër "Supabase" në vend të TUFA online. */
  cloud?: { url: string; key: string };
  email: string;
  password: string;
  storageRoot: string;
  createLocalUser: (id: string, email: string, fullName: string) => Promise<void>;
  progress: (p: Partial<ImportProgress>) => void;
  log: (m: string) => void;
};

export async function importFromCloud(o: Options) {
  const cloud = createClient(o.cloud?.url ?? CLOUD_URL, o.cloud?.key ?? CLOUD_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: auth, error } = await cloud.auth.signInWithPassword({ email: o.email.trim(), password: o.password });
  if (error || !auth.user) throw new Error("Hyrja në TUFA online dështoi: kontrolloni email-in dhe fjalëkalimin.");
  const me = auth.user;
  const tables: ImportProgress["tables"] = [];

  // Kolonat që shkruhen (pa ato të gjeneruara)
  const meta = await o.db.query<{ rel: string; col: string; generated: string; identity: string }>(`
    select c.relname rel, a.attname col, a.attgenerated generated, a.attidentity identity
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
    where n.nspname = 'public' and c.relkind in ('r','p')`);
  const columns = new Map<string, { cols: Set<string>; identity: boolean }>();
  for (const r of meta.rows) {
    const t = columns.get(r.rel) ?? { cols: new Set<string>(), identity: false };
    if (r.generated !== "s") t.cols.add(r.col);
    if (r.identity === "a") t.identity = true;
    columns.set(r.rel, t);
  }

  async function fetchAll(table: string): Promise<Record<string, unknown>[]> {
    const rows: Record<string, unknown>[] = [];
    for (let from = 0; ; from += 1000) {
      const { data, error: e } = await cloud.from(table).select("*").range(from, from + 999);
      if (e) throw new Error(e.message);
      rows.push(...((data ?? []) as Record<string, unknown>[]));
      if (!data || data.length < 1000) return rows;
    }
  }

  async function insert(table: string, rows: Record<string, unknown>[]) {
    const t = columns.get(table);
    if (!t || !rows.length) return 0;
    const keys = [...new Set(rows.flatMap((r) => Object.keys(r)))].filter((k) => t.cols.has(k));
    const list = keys.map((k) => `"${k}"`).join(", ");
    for (let i = 0; i < rows.length; i += 500) {
      await o.db.query(
        `insert into public."${table}" (${list})${t.identity ? " overriding system value" : ""} select ${list} from json_populate_recordset(null::public."${table}", $1::json) on conflict do nothing`,
        [JSON.stringify(rows.slice(i, i + 500))],
      );
    }
    return rows.length;
  }

  // Përdoruesit: llogaria juaj bëhet përdoruesi lokal; të tjerët (anëtarët e ftuar) mbeten si profile.
  o.progress({ step: "Po lexoj përdoruesit…" });
  const users = await fetchAll("users");
  const self = users.find((u) => u.id === me.id);
  await o.db.exec("set session_replication_role = replica");
  try {
    await o.createLocalUser(me.id, me.email ?? o.email, String(self?.full_name ?? ""));
    for (const u of users) {
      if (u.id === me.id) continue;
      await o.db.query("insert into auth.users (id, email, encrypted_password, raw_user_meta_data) values ($1, $2, null, '{}') on conflict do nothing", [u.id, u.email]);
    }
    await o.db.query("delete from public.users where id = any($1::uuid[])", [users.map((u) => u.id)]);
    tables.push({ name: "users", rows: await insert("users", users) });

    for (const [i, table] of TABLES.entries()) {
      o.progress({ step: `Po kopjoj ${table}…`, done: Math.round((i / TABLES.length) * 90), tables: [...tables] });
      try {
        const rows = await fetchAll(table);
        tables.push({ name: table, rows: await insert(table, rows) });
      } catch (e) {
        tables.push({ name: table, rows: 0, error: (e as Error).message });
        o.log(`import ${table}: ${(e as Error).message}`);
      }
    }

    // Dokumentet e ngarkuara (skedarët)
    o.progress({ step: "Po shkarkoj dokumentet…", done: 92, tables: [...tables] });
    const docs = await o.db.query<{ storage_path: string; mime: string | null; size_bytes: number | null }>("select storage_path, mime, size_bytes from public.documents where storage_path is not null");
    let files = 0;
    for (const d of docs.rows) {
      const { data, error: e } = await cloud.storage.from("documents").download(d.storage_path);
      if (e || !data) continue;
      const full = resolve(o.storageRoot, "documents", d.storage_path);
      if (!full.startsWith(resolve(o.storageRoot, "documents") + sep)) continue;
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, Buffer.from(await data.arrayBuffer()));
      await o.db.query("insert into storage.objects (bucket_id, name, owner, metadata) values ('documents', $1, $2, $3) on conflict do nothing", [
        d.storage_path,
        me.id,
        JSON.stringify({ mimetype: d.mime, size: d.size_bytes }),
      ]);
      files++;
    }
    tables.push({ name: "skedarë dokumentesh", rows: files });
  } finally {
    await o.db.exec("set session_replication_role = origin");
    await cloud.auth.signOut().catch(() => {});
  }
  o.progress({ done: 100, tables });
}
