/**
 * Nëngrup i PostgREST-it, mjaftueshëm për supabase-js siç e përdor TUFA:
 *  GET/HEAD (select me embedding sipas FK, filtrat eq/neq/gt/gte/lt/lte/like/ilike/is/in/cs/cd/ov, not, or/and,
 *  order, limit/offset/Range, count=exact, single), POST (insert/upsert), PATCH, DELETE dhe POST /rpc/<funksion>.
 * Çdo kërkesë ekzekutohet si përdoruesi i token-it (rol + request.jwt.claims), prandaj RLS vlen njësoj si në Supabase.
 * Vlerat shkojnë gjithmonë si parametra; emrat (tabela, kolona, funksione) pranohen vetëm nga katalogu i bazës.
 */
import type { Claims, Db, Tx } from "./db";
import { asUser } from "./db";

export type RestRequest = {
  method: string;
  path: string; // pas /rest/v1/
  query: URLSearchParams;
  headers: Record<string, string | undefined>;
  body: unknown;
  claims: Claims;
};
export type RestResponse = { status: number; headers: Record<string, string>; body: string };

type Column = { name: string; type: string; generated: boolean; identityAlways: boolean };
type Relation = { name: string; kind: "r" | "v"; columns: Map<string, Column>; pk: string[] };
type ForeignKey = { name: string; table: string; columns: string[]; ref: string; refColumns: string[] };
type FnArg = { name: string; type: string; hasDefault: boolean };
type Fn = { name: string; args: FnArg[]; returnsSet: boolean; returnType: string; returnsComposite: boolean };

export class RestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details: string | null = null,
    readonly hint: string | null = null,
  ) {
    super(message);
  }
}

// ---------------------------------------------------------------------------
// Katalogu (rifreskohet pas migrimeve)
// ---------------------------------------------------------------------------
export class Catalog {
  relations = new Map<string, Relation>();
  fks: ForeignKey[] = [];
  fns = new Map<string, Fn[]>();

  static async load(db: Db): Promise<Catalog> {
    const c = new Catalog();
    const cols = await db.query<{ rel: string; kind: "r" | "v"; col: string; type: string; generated: string; identity: string }>(`
      select c.relname rel, case when c.relkind in ('v','m') then 'v' else 'r' end kind, a.attname col,
             format_type(a.atttypid, a.atttypmod) type, a.attgenerated generated, a.attidentity identity
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
      where n.nspname = 'public' and c.relkind in ('r','v','m','p') order by c.relname, a.attnum`);
    for (const r of cols.rows) {
      let rel = c.relations.get(r.rel);
      if (!rel) c.relations.set(r.rel, (rel = { name: r.rel, kind: r.kind, columns: new Map(), pk: [] }));
      rel.columns.set(r.col, { name: r.col, type: r.type, generated: r.generated === "s", identityAlways: r.identity === "a" });
    }
    const pks = await db.query<{ rel: string; cols: string[] }>(`
      select c.relname rel, array_agg(a.attname order by k.ord) cols
      from pg_constraint con join pg_class c on c.oid = con.conrelid join pg_namespace n on n.oid = c.relnamespace
      cross join lateral unnest(con.conkey) with ordinality k(attnum, ord)
      join pg_attribute a on a.attrelid = c.oid and a.attnum = k.attnum
      where n.nspname = 'public' and con.contype = 'p' group by c.relname`);
    for (const r of pks.rows) c.relations.get(r.rel)!.pk = r.cols;
    const fks = await db.query<{ name: string; tbl: string; cols: string[]; ref: string; refcols: string[] }>(`
      select con.conname name, c.relname tbl, f.relname ref,
             (select array_agg(a.attname order by k.ord) from unnest(con.conkey) with ordinality k(n, ord) join pg_attribute a on a.attrelid = c.oid and a.attnum = k.n) cols,
             (select array_agg(a.attname order by k.ord) from unnest(con.confkey) with ordinality k(n, ord) join pg_attribute a on a.attrelid = f.oid and a.attnum = k.n) refcols
      from pg_constraint con join pg_class c on c.oid = con.conrelid join pg_class f on f.oid = con.confrelid
      join pg_namespace n on n.oid = c.relnamespace join pg_namespace fn on fn.oid = f.relnamespace
      where con.contype = 'f' and n.nspname = 'public' and fn.nspname = 'public'`);
    c.fks = fks.rows.map((r) => ({ name: r.name, table: r.tbl, columns: r.cols, ref: r.ref, refColumns: r.refcols }));
    const fns = await db.query<{ name: string; argnames: string[] | null; argtypes: string[]; argmodes: string[] | null; ndefaults: number; retset: boolean; rettype: string; composite: boolean }>(`
      select p.proname name, p.proargnames argnames, p.proargmodes::text[] argmodes,
             coalesce((select array_agg(format_type(t, null) order by i) from unnest(coalesce(p.proallargtypes, p.proargtypes::oid[])) with ordinality u(t, i)), '{}') argtypes,
             p.pronargdefaults ndefaults, p.proretset retset, format_type(p.prorettype, null) rettype,
             (t.typtype = 'c' or p.prorettype = 'record'::regtype) composite
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace join pg_type t on t.oid = p.prorettype
      where n.nspname = 'public' and p.prokind = 'f'`);
    for (const r of fns.rows) {
      const modes = r.argmodes ?? r.argtypes.map(() => "i");
      const inputs: FnArg[] = [];
      r.argtypes.forEach((type, i) => {
        if (modes[i] === "i" || modes[i] === "b" || modes[i] === "v") inputs.push({ name: r.argnames?.[i] ?? "", type, hasDefault: false });
      });
      for (let i = inputs.length - r.ndefaults; i < inputs.length; i++) if (i >= 0) inputs[i].hasDefault = true;
      const list = c.fns.get(r.name) ?? [];
      list.push({ name: r.name, args: inputs, returnsSet: r.retset, returnType: r.rettype, returnsComposite: r.composite });
      c.fns.set(r.name, list);
    }
    return c;
  }

  relation(name: string): Relation {
    const rel = this.relations.get(name);
    if (!rel) throw new RestError(404, "PGRST205", `Could not find the table 'public.${name}' in the schema cache`);
    return rel;
  }
}

const q = (ident: string) => `"${ident.replace(/"/g, '""')}"`;

// ---------------------------------------------------------------------------
// select=...
// ---------------------------------------------------------------------------
type SelectItem =
  | { kind: "star" }
  | { kind: "column"; name: string; alias?: string; cast?: string; json?: string }
  | { kind: "embed"; relation: string; alias?: string; hint?: string; inner: boolean; items: SelectItem[] };

export function parseSelect(input: string): SelectItem[] {
  let i = 0;
  const s = input.replace(/\s+(?=([^"]*"[^"]*")*[^"]*$)/g, "");
  function list(): SelectItem[] {
    const items: SelectItem[] = [];
    while (i < s.length && s[i] !== ")") {
      items.push(item());
      if (s[i] === ",") i++;
    }
    return items;
  }
  function word(): string {
    const start = i;
    if (s[i] === '"') {
      i++;
      while (i < s.length && s[i] !== '"') i++;
      i++;
      return s.slice(start + 1, i - 1);
    }
    while (i < s.length && !",()!:".includes(s[i])) {
      if (s[i] === "-" && s[i + 1] === ">") i += 2;
      else i++;
    }
    return s.slice(start, i);
  }
  function item(): SelectItem {
    if (s[i] === "*") {
      i++;
      return { kind: "star" };
    }
    let name = word();
    let alias: string | undefined;
    if (s[i] === ":" && s[i + 1] !== ":") {
      i++;
      alias = name;
      name = word();
    }
    let hint: string | undefined;
    let inner = false;
    while (s[i] === "!") {
      i++;
      const h = word();
      if (h === "inner") inner = true;
      else if (h !== "left") hint = h;
    }
    if (s[i] === "(") {
      i++;
      const items = list();
      if (s[i] !== ")") throw new RestError(400, "PGRST100", "failed to parse select parameter");
      i++;
      return { kind: "embed", relation: name, alias, hint, inner, items };
    }
    let cast: string | undefined;
    if (s[i] === ":" && s[i + 1] === ":") {
      i += 2;
      cast = word();
    }
    let json: string | undefined;
    const arrow = name.indexOf("->");
    if (arrow > 0) {
      json = name.slice(arrow);
      name = name.slice(0, arrow);
    }
    return { kind: "column", name, alias, cast, json };
  }
  const items = list();
  if (i !== s.length) throw new RestError(400, "PGRST100", "failed to parse select parameter");
  return items.length ? items : [{ kind: "star" }];
}

const CASTS = new Set(["text", "int", "integer", "bigint", "numeric", "float", "boolean", "date", "timestamptz", "json", "jsonb", "uuid"]);

function jsonPath(column: string, path: string): { sql: string; key: string } {
  // col->a->>b  →  "col"->'a'->>'b'
  const parts = path.match(/->>?[^-]+/g) ?? [];
  let sql = column;
  let key = "";
  for (const p of parts) {
    const op = p.startsWith("->>") ? "->>" : "->";
    key = p.slice(op.length);
    sql += `${op}${/^\d+$/.test(key) ? key : `'${key.replace(/'/g, "''")}'`}`;
  }
  return { sql, key };
}

// ---------------------------------------------------------------------------
// Ndërtuesi i SQL-it
// ---------------------------------------------------------------------------
class Params {
  values: unknown[] = [];
  add(v: unknown): string {
    this.values.push(v);
    return `$${this.values.length}`;
  }
}

function projection(cat: Catalog, rel: Relation, alias: string, items: SelectItem[], params: Params, depth = 0): { sql: string; joins: string[] } {
  const parts: string[] = [];
  const joins: string[] = [];
  for (const it of items) {
    if (it.kind === "star") {
      parts.push(`${alias}.*`);
      continue;
    }
    if (it.kind === "column") {
      if (!rel.columns.has(it.name)) throw new RestError(400, "42703", `column ${rel.name}.${it.name} does not exist`);
      let sql = `${alias}.${q(it.name)}`;
      let key = it.name;
      if (it.json) {
        const p = jsonPath(sql, it.json);
        sql = p.sql;
        key = p.key;
      }
      if (it.cast) {
        if (!CASTS.has(it.cast)) throw new RestError(400, "PGRST100", `unsupported cast ${it.cast}`);
        sql = `(${sql})::${it.cast}`;
      }
      parts.push(`${sql} as ${q(it.alias ?? key)}`);
      continue;
    }
    // Embedding sipas FK
    const target = cat.relation(it.relation);
    const sub = `_e${depth}_${parts.length}`;
    const toOne = cat.fks.filter((f) => f.table === rel.name && f.ref === target.name && (!it.hint || f.name === it.hint || f.columns.includes(it.hint)));
    const toMany = cat.fks.filter((f) => f.table === target.name && f.ref === rel.name && (!it.hint || f.name === it.hint || f.columns.includes(it.hint)));
    const inner = projection(cat, target, sub, it.items, params, depth + 1);
    const key = q(it.alias ?? it.relation);
    if (toOne.length === 1 && toMany.length === 0) {
      const f = toOne[0];
      const on = f.columns.map((c, k) => `${sub}.${q(f.refColumns[k])} = ${alias}.${q(c)}`).join(" and ");
      const expr = `(select row_to_json(_x) from (select ${inner.sql} from public.${q(target.name)} ${sub} where ${on} limit 1) _x)`;
      parts.push(`${expr} as ${key}`);
      if (it.inner) joins.push(`${expr} is not null`);
    } else if (toMany.length === 1 && toOne.length === 0) {
      const f = toMany[0];
      const on = f.columns.map((c, k) => `${sub}.${q(c)} = ${alias}.${q(f.refColumns[k])}`).join(" and ");
      const expr = `(select coalesce(json_agg(row_to_json(_x)), '[]'::json) from (select ${inner.sql} from public.${q(target.name)} ${sub} where ${on}) _x)`;
      parts.push(`${expr} as ${key}`);
      if (it.inner) joins.push(`json_array_length(${expr}) > 0`);
    } else {
      throw new RestError(
        toOne.length + toMany.length ? 300 : 400,
        toOne.length + toMany.length ? "PGRST201" : "PGRST200",
        `Could not find a relationship between '${rel.name}' and '${target.name}' in the schema cache`,
      );
    }
  }
  return { sql: parts.join(", ") || `${alias}.*`, joins };
}

/** Ndan "a,b,(c,d),\"e,f\"" në nivelin e parë. */
function splitTop(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quoted = false;
  let cur = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '"' && s[i - 1] !== "\\") quoted = !quoted;
    if (!quoted && (ch === "(" || ch === "{" || ch === "[")) depth++;
    if (!quoted && (ch === ")" || ch === "}" || ch === "]")) depth--;
    if (!quoted && depth === 0 && ch === ",") {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  if (cur !== "") out.push(cur);
  return out;
}

const unquote = (v: string) => (v.length >= 2 && v.startsWith('"') && v.endsWith('"') ? v.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\") : v);

const OPS: Record<string, string> = { eq: "=", neq: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=", like: "like", ilike: "ilike", cs: "@>", cd: "<@", ov: "&&", match: "~", imatch: "~*" };

function condition(rel: Relation, alias: string, column: string, expr: string, params: Params): string {
  let negate = false;
  let rest = expr;
  if (rest.startsWith("not.")) {
    negate = true;
    rest = rest.slice(4);
  }
  const dot = rest.indexOf(".");
  if (dot < 0) throw new RestError(400, "PGRST100", `failed to parse filter (${expr})`);
  const op = rest.slice(0, dot);
  const value = rest.slice(dot + 1);
  let colName = column;
  let colSql: string;
  const arrow = column.indexOf("->");
  if (arrow > 0) {
    colName = column.slice(0, arrow);
    if (!rel.columns.has(colName)) throw new RestError(400, "42703", `column ${rel.name}.${colName} does not exist`);
    colSql = jsonPath(`${alias}.${q(colName)}`, column.slice(arrow)).sql;
  } else {
    if (!rel.columns.has(colName)) throw new RestError(400, "42703", `column ${rel.name}.${colName} does not exist`);
    colSql = `${alias}.${q(colName)}`;
  }
  let sql: string;
  if (op === "is") {
    const v = value.toLowerCase();
    if (!["null", "true", "false", "unknown"].includes(v)) throw new RestError(400, "PGRST100", `failed to parse filter (${expr})`);
    sql = `${colSql} is ${v}`;
  } else if (op === "in") {
    if (!value.startsWith("(") || !value.endsWith(")")) throw new RestError(400, "PGRST100", `failed to parse filter (${expr})`);
    const items = splitTop(value.slice(1, -1)).map(unquote);
    sql = items.length ? `${colSql} in (${items.map((v) => params.add(v)).join(", ")})` : "false";
  } else if (OPS[op]) {
    let v = unquote(value);
    if (op === "like" || op === "ilike") v = v.replace(/\*/g, "%");
    sql = `${colSql} ${OPS[op]} ${params.add(v)}`;
  } else {
    throw new RestError(400, "PGRST100", `unsupported operator ${op}`);
  }
  return negate ? `not (${sql})` : sql;
}

/** or=(a.eq.1,and(b.gt.2,c.is.null))  →  SQL */
function logic(rel: Relation, alias: string, op: "or" | "and", body: string, params: Params): string {
  if (!body.startsWith("(") || !body.endsWith(")")) throw new RestError(400, "PGRST100", `failed to parse logic tree (${body})`);
  const parts = splitTop(body.slice(1, -1)).map((p) => {
    let neg = false;
    let t = p;
    if (t.startsWith("not.")) {
      neg = true;
      t = t.slice(4);
    }
    let sql: string;
    const m = /^(or|and)(\(.*\))$/.exec(t);
    if (m) sql = logic(rel, alias, m[1] as "or" | "and", m[2], params);
    else {
      const dot = t.indexOf(".");
      sql = condition(rel, alias, t.slice(0, dot), t.slice(dot + 1), params);
    }
    return neg ? `not (${sql})` : sql;
  });
  return `(${parts.join(op === "or" ? " or " : " and ")})`;
}

const RESERVED = new Set(["select", "order", "limit", "offset", "on_conflict", "columns", "apikey"]);

function where(rel: Relation, alias: string, query: URLSearchParams, params: Params): string[] {
  const out: string[] = [];
  for (const [key, value] of query) {
    if (RESERVED.has(key)) continue;
    if (key === "or" || key === "and") out.push(logic(rel, alias, key, value, params));
    else if (key === "not.or" || key === "not.and") out.push(`not ${logic(rel, alias, key.slice(4) as "or" | "and", value, params)}`);
    else if (key.includes(".") && !key.includes("->")) continue; // filtra mbi tabela të embeduara: nuk përdoren nga TUFA
    else out.push(condition(rel, alias, key, value, params));
  }
  return out;
}

function orderBy(rel: Relation, alias: string, order: string | null): string {
  if (!order) return "";
  const parts = splitTop(order).map((p) => {
    const [col, ...mods] = p.split(".");
    if (!rel.columns.has(col)) throw new RestError(400, "42703", `column ${rel.name}.${col} does not exist`);
    const dir = mods.includes("desc") ? "desc" : "asc";
    const nulls = mods.includes("nullsfirst") ? " nulls first" : mods.includes("nullslast") ? " nulls last" : "";
    return `${alias}.${q(col)} ${dir}${nulls}`;
  });
  return parts.length ? ` order by ${parts.join(", ")}` : "";
}

function paging(query: URLSearchParams, headers: RestRequest["headers"]): { limit: number | null; offset: number } {
  let limit = query.has("limit") ? Number(query.get("limit")) : null;
  let offset = query.has("offset") ? Number(query.get("offset")) : 0;
  const range = headers["range"];
  const m = range && /^(\d+)-(\d*)$/.exec(range.trim());
  if (m) {
    offset = Number(m[1]);
    if (m[2]) limit = Number(m[2]) - offset + 1;
  }
  if (limit !== null && (!Number.isInteger(limit) || limit < 0)) throw new RestError(400, "PGRST103", "invalid limit");
  if (!Number.isInteger(offset) || offset < 0) throw new RestError(400, "PGRST103", "invalid offset");
  return { limit, offset };
}

function prefer(headers: RestRequest["headers"]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (headers["prefer"] ?? "").split(",")) {
    const [k, v] = part.trim().split("=");
    if (k) out[k] = v ?? "";
  }
  return out;
}

function wantsObject(headers: RestRequest["headers"]) {
  return (headers["accept"] ?? "").includes("application/vnd.pgrst.object+json");
}

function singleOrArray(rows: unknown[], headers: RestRequest["headers"], extra: Record<string, string> = {}, status = 200): RestResponse {
  if (wantsObject(headers)) {
    if (rows.length !== 1) {
      throw new RestError(406, "PGRST116", "JSON object requested, multiple (or no) rows returned", `The result contains ${rows.length} rows`);
    }
    return { status, headers: { "content-type": "application/vnd.pgrst.object+json; charset=utf-8", ...extra }, body: JSON.stringify(rows[0]) };
  }
  return { status, headers: { "content-type": "application/json; charset=utf-8", ...extra }, body: JSON.stringify(rows) };
}

// ---------------------------------------------------------------------------
// Ekzekutimi
// ---------------------------------------------------------------------------
async function readRows(tx: Tx, sql: string, params: Params): Promise<unknown[]> {
  const r = await tx.query<{ j: unknown[] | null }>(`select coalesce(json_agg(row_to_json(_r)), '[]'::json) as j from (${sql}) _r`, params.values);
  return (r.rows[0]?.j as unknown[]) ?? [];
}

async function select(tx: Tx, cat: Catalog, req: RestRequest, table: string): Promise<RestResponse> {
  const rel = cat.relation(table);
  const params = new Params();
  const items = parseSelect(req.query.get("select") ?? "*");
  const proj = projection(cat, rel, "t", items, params);
  const conds = [...where(rel, "t", req.query, params), ...proj.joins];
  const whereSql = conds.length ? ` where ${conds.join(" and ")}` : "";
  const { limit, offset } = paging(req.query, req.headers);
  const pref = prefer(req.headers);
  let total: number | null = null;
  if (pref.count) {
    const c = await tx.query<{ n: number }>(`select count(*)::int n from public.${q(rel.name)} t${whereSql}`, params.values);
    total = c.rows[0].n;
  }
  const extra: Record<string, string> = {};
  if (req.method === "HEAD") {
    extra["content-range"] = `*/${total ?? "*"}`;
    return { status: 200, headers: extra, body: "" };
  }
  const sql = `select ${proj.sql} from public.${q(rel.name)} t${whereSql}${orderBy(rel, "t", req.query.get("order"))}${limit !== null ? ` limit ${limit}` : ""}${offset ? ` offset ${offset}` : ""}`;
  const rows = await readRows(tx, sql, params);
  extra["content-range"] = rows.length ? `${offset}-${offset + rows.length - 1}/${total ?? "*"}` : `*/${total ?? "*"}`;
  return singleOrArray(rows, req.headers, extra);
}

function bodyRows(body: unknown): Record<string, unknown>[] {
  if (Array.isArray(body)) return body as Record<string, unknown>[];
  if (body && typeof body === "object") return [body as Record<string, unknown>];
  throw new RestError(400, "PGRST102", "Empty or invalid json");
}

function writableColumns(rel: Relation, rows: Record<string, unknown>[], columnsParam: string | null): string[] {
  const keys = new Set<string>();
  if (columnsParam) for (const c of columnsParam.split(",")) keys.add(unquote(c.trim()));
  else for (const r of rows) for (const k of Object.keys(r)) keys.add(k);
  const cols: string[] = [];
  for (const k of keys) {
    const c = rel.columns.get(k);
    if (!c) throw new RestError(400, "PGRST204", `Could not find the '${k}' column of '${rel.name}' in the schema cache`);
    if (c.generated) continue;
    cols.push(k);
  }
  return cols;
}

async function returning(tx: Tx, cat: Catalog, req: RestRequest, rel: Relation, mutation: string, params: Params, status: number): Promise<RestResponse> {
  const pref = prefer(req.headers);
  if (pref.return !== "representation") {
    const r = await tx.query<{ n: number }>(`with _m as (${mutation} returning 1) select count(*)::int n from _m`, params.values);
    const n = r.rows[0]?.n ?? 0;
    return { status: status === 201 ? 201 : 204, headers: pref.count ? { "content-range": `*/${n}` } : {}, body: "" };
  }
  const items = parseSelect(req.query.get("select") ?? "*");
  const proj = projection(cat, rel, "t", items, params);
  // CTE me insert/update/delete duhet të jetë në nivelin e sipërm
  const r = await tx.query<{ j: unknown[] | null }>(
    `with _m as (${mutation} returning *), _r as (select ${proj.sql} from _m t) select coalesce(json_agg(row_to_json(_r)), '[]'::json) as j from _r`,
    params.values,
  );
  const rows = (r.rows[0]?.j as unknown[]) ?? [];
  return singleOrArray(rows, req.headers, { "content-range": rows.length ? `0-${rows.length - 1}/*` : "*/*" }, status);
}

async function insert(tx: Tx, cat: Catalog, req: RestRequest, table: string): Promise<RestResponse> {
  const rel = cat.relation(table);
  const rows = bodyRows(req.body);
  const cols = writableColumns(rel, rows, req.query.get("columns"));
  const params = new Params();
  const pref = prefer(req.headers);
  const data = params.add(JSON.stringify(rows));
  const list = cols.map(q).join(", ");
  const overriding = cols.some((c) => rel.columns.get(c)!.identityAlways) ? " overriding system value" : "";
  let sql = cols.length
    ? `insert into public.${q(rel.name)} as t (${list})${overriding} select ${list} from json_populate_recordset(null::public.${q(rel.name)}, ${data}::json)`
    : `insert into public.${q(rel.name)} as t default values`;
  const resolution = pref.resolution;
  if (resolution === "merge-duplicates" || resolution === "ignore-duplicates") {
    const target = req.query.get("on_conflict")?.split(",").map((c) => c.trim()) ?? rel.pk;
    for (const c of target) if (!rel.columns.has(c)) throw new RestError(400, "42703", `column ${rel.name}.${c} does not exist`);
    const updates = cols.filter((c) => !target.includes(c));
    sql +=
      resolution === "ignore-duplicates" || !updates.length
        ? ` on conflict (${target.map(q).join(", ")}) do nothing`
        : ` on conflict (${target.map(q).join(", ")}) do update set ${updates.map((c) => `${q(c)} = excluded.${q(c)}`).join(", ")}`;
  }
  return returning(tx, cat, req, rel, sql, params, 201);
}

async function update(tx: Tx, cat: Catalog, req: RestRequest, table: string): Promise<RestResponse> {
  const rel = cat.relation(table);
  const row = bodyRows(req.body)[0];
  const cols = writableColumns(rel, [row], req.query.get("columns"));
  if (!cols.length) throw new RestError(400, "PGRST102", "Empty or invalid json");
  const params = new Params();
  const data = params.add(JSON.stringify(row));
  const conds = where(rel, "t", req.query, params);
  const list = cols.map(q).join(", ");
  const set = cols.length === 1 ? `${list} = (select ${list} from json_populate_record(null::public.${q(rel.name)}, ${data}::json))` : `(${list}) = (select ${list} from json_populate_record(null::public.${q(rel.name)}, ${data}::json))`;
  const sql = `update public.${q(rel.name)} as t set ${set}${conds.length ? ` where ${conds.join(" and ")}` : ""}`;
  return returning(tx, cat, req, rel, sql, params, 200);
}

async function remove(tx: Tx, cat: Catalog, req: RestRequest, table: string): Promise<RestResponse> {
  const rel = cat.relation(table);
  const params = new Params();
  const conds = where(rel, "t", req.query, params);
  const sql = `delete from public.${q(rel.name)} as t${conds.length ? ` where ${conds.join(" and ")}` : ""}`;
  return returning(tx, cat, req, rel, sql, params, 200);
}

/** Vlera JSON → tekst që Postgres e lexon për tipin e argumentit. */
function argValue(value: unknown, type: string): unknown {
  if (value === null || value === undefined) return null;
  if (type === "json" || type === "jsonb") return JSON.stringify(value);
  if (type.endsWith("[]") && Array.isArray(value)) {
    return `{${value.map((v) => (v === null ? "NULL" : `"${String(v).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`)).join(",")}}`;
  }
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

async function rpc(tx: Tx, cat: Catalog, req: RestRequest, name: string): Promise<RestResponse> {
  const candidates = cat.fns.get(name);
  if (!candidates) throw new RestError(404, "PGRST202", `Could not find the function public.${name} in the schema cache`);
  let args: Record<string, unknown> = {};
  if (req.method === "GET" || req.method === "HEAD") {
    for (const [k, v] of req.query) if (!RESERVED.has(k) && candidates.some((f) => f.args.some((a) => a.name === k))) args[k] = v;
  } else if (req.body && typeof req.body === "object" && !Array.isArray(req.body)) args = req.body as Record<string, unknown>;
  const keys = Object.keys(args);
  const fn = candidates.find((f) => keys.every((k) => f.args.some((a) => a.name === k)) && f.args.every((a) => a.hasDefault || keys.includes(a.name)));
  if (!fn) throw new RestError(404, "PGRST202", `Could not find the function public.${name}(${keys.join(", ")}) in the schema cache`);
  const params = new Params();
  const call = `public.${q(fn.name)}(${fn.args
    .filter((a) => keys.includes(a.name))
    .map((a) => `${q(a.name)} => ${params.add(argValue(args[a.name], a.type))}::${a.type}`)
    .join(", ")})`;
  if (fn.returnsSet || fn.returnsComposite) {
    // Si tabelë: lejon select/filtrat/order mbi rezultatin
    const r0 = await tx.query(`select * from ${call} limit 0`, params.values);
    const cols = new Map<string, Column>(r0.fields.map((f) => [f.name, { name: f.name, type: "", generated: false, identityAlways: false }]));
    const rel: Relation = { name, kind: "v", columns: cols, pk: [] };
    const filterQuery = new URLSearchParams([...req.query].filter(([k]) => !(k in args)));
    const items = parseSelect(req.query.get("select") ?? "*").filter((i) => i.kind !== "embed");
    const proj = projection(cat, rel, "t", items, params);
    const conds = where(rel, "t", filterQuery, params);
    const { limit, offset } = paging(req.query, req.headers);
    const sql = `select ${proj.sql} from ${call} t${conds.length ? ` where ${conds.join(" and ")}` : ""}${orderBy(rel, "t", req.query.get("order"))}${limit !== null ? ` limit ${limit}` : ""}${offset ? ` offset ${offset}` : ""}`;
    const rows = await readRows(tx, sql, params);
    if (!fn.returnsSet && !wantsObject(req.headers)) {
      return { status: 200, headers: { "content-type": "application/json; charset=utf-8" }, body: JSON.stringify(rows[0] ?? null) };
    }
    return singleOrArray(rows, req.headers);
  }
  const r = await tx.query<{ v: unknown }>(`select to_json(${call}) as v`, params.values);
  if (fn.returnType === "void") return { status: 204, headers: {}, body: "" };
  return { status: 200, headers: { "content-type": "application/json; charset=utf-8" }, body: JSON.stringify(r.rows[0]?.v ?? null) };
}

function pgError(e: unknown, claims: Claims): RestError {
  if (e instanceof RestError) return e;
  const err = e as { code?: string; message?: string; detail?: string; hint?: string };
  const code = err.code ?? "XX000";
  const status =
    code === "23505" || code === "23503" ? 409
    : code === "42501" ? (claims.role === "anon" ? 401 : 403)
    : code === "28000" || code === "28P01" ? 403
    : code === "42883" || code === "42P01" ? 404
    : code === "PGRST116" ? 406
    : code.startsWith("08") || code.startsWith("53") || code.startsWith("XX") ? 500
    : 400;
  return new RestError(status, code, err.message ?? "Database error", err.detail ?? null, err.hint ?? null);
}

export async function handleRest(db: Db, cat: Catalog, req: RestRequest): Promise<RestResponse> {
  try {
    const [first, second] = req.path.split("/").filter(Boolean);
    if (!first) throw new RestError(404, "PGRST125", "Invalid path specified in request URL");
    return await asUser(db, req.claims, async (tx) => {
      if (first === "rpc") {
        if (!second || !/^[a-z_][a-z0-9_]*$/i.test(second)) throw new RestError(404, "PGRST202", "function not found");
        return rpc(tx, cat, req, second);
      }
      if (!/^[a-z_][a-z0-9_]*$/i.test(first)) throw new RestError(404, "PGRST205", "table not found");
      switch (req.method) {
        case "GET":
        case "HEAD":
          return select(tx, cat, req, first);
        case "POST":
          return insert(tx, cat, req, first);
        case "PATCH":
          return update(tx, cat, req, first);
        case "DELETE":
          return remove(tx, cat, req, first);
        default:
          throw new RestError(405, "PGRST117", `Unsupported HTTP method: ${req.method}`);
      }
    });
  } catch (e) {
    const err = pgError(e, req.claims);
    return {
      status: err.status,
      headers: { "content-type": "application/json; charset=utf-8" },
      body: JSON.stringify({ code: err.code, message: err.message, details: err.details, hint: err.hint }),
    };
  }
}
