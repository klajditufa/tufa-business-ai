/**
 * Storage lokal në formën e Supabase Storage (vetëm ato që përdor TUFA: upload, remove, createSignedUrl dhe shkarkimi).
 * Skedarët ruhen në dosjen e të dhënave; rreshti në storage.objects shkruhet si përdoruesi, që politikat RLS
 * të bucket-it "documents" (0009_storage.sql) të vendosin kush mund të shkruajë, lexojë ose fshijë.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { asUser, type Claims, type Db } from "./db";
import { signJwt, verifyJwt } from "./auth";

type Reply = { status: number; headers: Record<string, string>; body: Buffer | string };

const json = (status: number, body: unknown): Reply => ({ status, headers: { "content-type": "application/json; charset=utf-8" }, body: JSON.stringify(body) });
const err = (status: number, error: string, message: string) => json(status, { statusCode: String(status), error, message });

function safePath(root: string, bucket: string, name: string): string {
  if (!/^[a-z0-9_-]+$/i.test(bucket) || !name || name.includes("\0") || name.split("/").some((p) => p === ".." || p === "")) {
    throw new Error("invalid path");
  }
  const full = resolve(root, bucket, name);
  if (!full.startsWith(resolve(root, bucket) + sep)) throw new Error("invalid path");
  return full;
}

/** Pjesa e parë e skedarit në një multipart/form-data (storage-js dërgon skedarin si fushë e formës). */
function multipartFile(body: Buffer, contentType: string): { data: Buffer; type: string } | null {
  const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);
  if (!m) return null;
  const boundary = Buffer.from(`--${m[1] ?? m[2]}`);
  let pos = body.indexOf(boundary);
  while (pos >= 0) {
    const start = pos + boundary.length + 2;
    const headEnd = body.indexOf("\r\n\r\n", start);
    if (headEnd < 0) return null;
    const head = body.subarray(start, headEnd).toString("utf8");
    const next = body.indexOf(boundary, headEnd);
    if (next < 0) return null;
    if (/filename=/i.test(head) || /name="?"?(?:;|$)/i.test(head)) {
      const type = /content-type:\s*([^\r\n]+)/i.exec(head)?.[1] ?? "application/octet-stream";
      return { data: body.subarray(headEnd + 4, next - 2), type };
    }
    pos = next;
  }
  return null;
}

export class LocalStorage {
  constructor(
    private db: Db,
    private root: string,
    private secret: string,
  ) {}

  async handle(method: string, path: string, query: URLSearchParams, headers: Record<string, string | undefined>, body: Buffer, claims: Claims): Promise<Reply> {
    try {
      // object/sign/<bucket>/<name>
      let m = /^object\/sign\/([^/]+)\/(.+)$/.exec(path);
      if (m && method === "POST") return await this.sign(m[1], decodeURIComponent(m[2]), body, claims);
      if (m && method === "GET") return this.download(m[1], decodeURIComponent(m[2]), query);
      m = /^object\/(?:authenticated\/)?([^/]+)\/(.+)$/.exec(path);
      if (m && method === "GET") return await this.read(m[1], decodeURIComponent(m[2]), claims);
      if (m && (method === "POST" || method === "PUT")) return await this.upload(m[1], decodeURIComponent(m[2]), headers, body, claims, method === "PUT" || headers["x-upsert"] === "true");
      m = /^object\/([^/]+)\/?$/.exec(path);
      if (m && method === "DELETE") return await this.remove(m[1], body, claims);
      return err(400, "not_supported", "Ky veprim i storage nuk përdoret në programin desktop.");
    } catch (e) {
      const pg = e as { code?: string; message?: string };
      if (pg.code === "42501") return err(403, "Unauthorized", "new row violates row-level security policy");
      if (pg.code === "23505") return err(409, "Duplicate", "The resource already exists");
      return err(400, "InvalidRequest", pg.message ?? "invalid request");
    }
  }

  private async upload(bucket: string, name: string, headers: Record<string, string | undefined>, body: Buffer, claims: Claims, upsert: boolean): Promise<Reply> {
    const file = safePath(this.root, bucket, name);
    const ct = headers["content-type"] ?? "";
    const part = ct.startsWith("multipart/form-data") ? multipartFile(body, ct) : { data: body, type: ct || "application/octet-stream" };
    if (!part) return err(400, "InvalidRequest", "missing file");
    const limit = await this.db.query<{ file_size_limit: number | null; allowed_mime_types: string[] | null }>("select file_size_limit, allowed_mime_types from storage.buckets where id = $1", [bucket]);
    const b = limit.rows[0];
    if (!b) return err(404, "Bucket not found", "Bucket not found");
    if (b.file_size_limit && part.data.length > Number(b.file_size_limit)) return err(413, "Payload too large", "The object exceeded the maximum allowed size");
    if (b.allowed_mime_types?.length && !b.allowed_mime_types.includes(part.type.split(";")[0])) return err(415, "invalid_mime_type", `mime type ${part.type} is not supported`);
    const id = await asUser(this.db, claims, async (tx) => {
      const sql = upsert
        ? "insert into storage.objects (bucket_id, name, owner, metadata) values ($1, $2, auth.uid(), $3) on conflict (bucket_id, name) do update set metadata = excluded.metadata, updated_at = now() returning id"
        : "insert into storage.objects (bucket_id, name, owner, metadata) values ($1, $2, auth.uid(), $3) returning id";
      const r = await tx.query<{ id: string }>(sql, [bucket, name, JSON.stringify({ mimetype: part.type, size: part.data.length })]);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, part.data);
      return r.rows[0].id;
    });
    return json(200, { Key: `${bucket}/${name}`, Id: id });
  }

  /** Shkarkim me sesion (supabase-js download()): vetëm nëse RLS e lejon rreshtin. */
  private async read(bucket: string, name: string, claims: Claims): Promise<Reply> {
    const meta = await asUser(this.db, claims, async (tx) => (await tx.query<{ metadata: { mimetype?: string } | null }>("select metadata from storage.objects where bucket_id = $1 and name = $2", [bucket, name])).rows[0]);
    if (!meta) return err(404, "not_found", "Object not found");
    const file = safePath(this.root, bucket, name);
    if (!existsSync(file)) return err(404, "not_found", "Object not found");
    return { status: 200, headers: { "content-type": meta.metadata?.mimetype ?? "application/octet-stream", "cache-control": "no-store" }, body: readFileSync(file) };
  }

  private async remove(bucket: string, body: Buffer, claims: Claims): Promise<Reply> {
    const prefixes = (JSON.parse(body.toString("utf8") || "{}").prefixes ?? []) as string[];
    const removed = await asUser(this.db, claims, async (tx) => {
      const r = await tx.query<{ name: string; id: string }>("delete from storage.objects where bucket_id = $1 and name = any($2::text[]) returning id, name", [bucket, prefixes]);
      return r.rows;
    });
    for (const row of removed) {
      try {
        rmSync(safePath(this.root, bucket, row.name), { force: true });
      } catch {
        /* shteg i pavlefshëm: rreshti u fshi, skedari s'ka ekzistuar */
      }
    }
    return json(200, removed.map((r) => ({ bucket_id: bucket, name: r.name, id: r.id })));
  }

  private async sign(bucket: string, name: string, body: Buffer, claims: Claims): Promise<Reply> {
    const expiresIn = Number(JSON.parse(body.toString("utf8") || "{}").expiresIn ?? 60);
    const visible = await asUser(this.db, claims, async (tx) => (await tx.query("select 1 from storage.objects where bucket_id = $1 and name = $2", [bucket, name])).rows.length > 0);
    if (!visible) return err(404, "not_found", "Object not found");
    const token = signJwt({ url: `${bucket}/${name}`, exp: Math.floor(Date.now() / 1000) + Math.min(Math.max(expiresIn, 1), 86400) }, this.secret);
    return json(200, { signedURL: `/object/sign/${bucket}/${name.split("/").map(encodeURIComponent).join("/")}?token=${token}` });
  }

  private download(bucket: string, name: string, query: URLSearchParams): Reply {
    const payload = verifyJwt(query.get("token") ?? "", this.secret);
    if (!payload || payload.url !== `${bucket}/${name}`) return err(400, "InvalidJWT", "invalid signature");
    const file = safePath(this.root, bucket, name);
    if (!existsSync(file)) return err(404, "not_found", "Object not found");
    const headers: Record<string, string> = { "content-type": "application/octet-stream", "cache-control": "no-store" };
    const download = query.get("download");
    if (download !== null) headers["content-disposition"] = `attachment; filename*=UTF-8''${encodeURIComponent(download || name.split("/").pop()!)}`;
    return { status: 200, headers, body: readFileSync(file) };
  }
}

export const storageDir = (dataDir: string) => join(dataDir, "storage");
