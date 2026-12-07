/**
 * Serveri lokal i programit (vetëm në 127.0.0.1): një port i vetëm për gjithçka që sheh dritarja.
 *  /rest/v1, /auth/v1, /storage/v1  → "Supabase" lokal (PGlite + gateway)
 *  /desktop/...                      → hyrja e parë (fillim nga e para ose import nga TUFA online)
 *  çdo gjë tjetër                    → aplikacioni Next.js (TUFA Business AI), që punon brenda programit
 * Nuk ka asnjë server në internet; vetëm CIS-i dhe portali e-Filing kontaktohen direkt nga ky kompjuter.
 */
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, mkdirSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { openDb, type Db } from "./db";
import { Catalog, handleRest } from "./rest";
import { LocalAuth } from "./auth";
import { LocalStorage, storageDir } from "./storage";
import { importFromCloud, type ImportProgress } from "./importer";
import { welcomePage } from "./welcome";

export type DesktopConfig = { secret: string; localPassword: string; localEmail: string | null; setupDone: boolean };

export type ServerOptions = {
  dataDir: string;
  sqlDir: string;
  port: number;
  nextPort: () => number | null;
  log?: (m: string) => void;
  onSetupDone?: () => void;
  /** Vetëm për teste të importit. */
  cloud?: { url: string; key: string };
};

const MAX_BODY = 40 * 1024 * 1024;

export function loadConfig(dataDir: string): DesktopConfig {
  mkdirSync(dataDir, { recursive: true });
  const file = join(dataDir, "config.json");
  if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8")) as DesktopConfig;
  const cfg: DesktopConfig = { secret: randomBytes(48).toString("base64url"), localPassword: randomBytes(24).toString("base64url"), localEmail: null, setupDone: false };
  saveConfig(dataDir, cfg);
  return cfg;
}

export function saveConfig(dataDir: string, cfg: DesktopConfig) {
  const file = join(dataDir, "config.json");
  writeFileSync(file, JSON.stringify(cfg, null, 2));
  try {
    chmodSync(file, 0o600);
  } catch {
    /* Windows */
  }
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error("too large"));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function send(res: ServerResponse, status: number, headers: Record<string, string>, body: Buffer | string) {
  res.writeHead(status, { "x-content-type-options": "nosniff", ...headers });
  res.end(body);
}

export async function startServer(opts: ServerOptions) {
  const log = opts.log ?? (() => {});
  const cfg = loadConfig(opts.dataDir);
  const db: Db = await openDb(join(opts.dataDir, "pgdata"), opts.sqlDir, log);
  let catalog = await Catalog.load(db);
  const auth = new LocalAuth(db, cfg.secret, () => cfg.localEmail);
  const storage = new LocalStorage(db, storageDir(opts.dataDir), cfg.secret);
  let importState: ImportProgress | null = null;
  const host = `127.0.0.1:${opts.port}`;

  async function createLocalUser(id: string, email: string, fullName: string) {
    await db.query(
      `insert into auth.users (id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data)
       values ($1, 'authenticated', 'authenticated', $2, extensions.crypt($3, extensions.gen_salt('bf')), now(), '{"provider":"email","providers":["email"]}', jsonb_build_object('full_name', $4::text))
       on conflict (id) do update set email = excluded.email, encrypted_password = excluded.encrypted_password`,
      [id, email.toLowerCase(), cfg.localPassword, fullName],
    );
    cfg.localEmail = email.toLowerCase();
  }

  function finishSetup() {
    cfg.setupDone = true;
    saveConfig(opts.dataDir, cfg);
    opts.onSetupDone?.();
  }

  async function desktop(req: IncomingMessage, res: ServerResponse, url: URL) {
    if (url.pathname === "/desktop/welcome") {
      if (cfg.setupDone) return send(res, 302, { location: "/app" }, "");
      return send(res, 200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }, welcomePage());
    }
    if (req.method !== "POST" || cfg.setupDone && url.pathname !== "/desktop/api/import-status") {
      if (url.pathname === "/desktop/api/import-status") return send(res, 200, { "content-type": "application/json" }, JSON.stringify(importState));
      return send(res, 404, {}, "");
    }
    // Vetëm nga vetë dritarja e programit
    if (req.headers.origin && req.headers.origin !== `http://${host}`) return send(res, 403, {}, "");
    const body = JSON.parse((await readBody(req)).toString("utf8") || "{}") as Record<string, string>;
    if (url.pathname === "/desktop/api/setup") {
      const name = String(body.full_name ?? "").trim().slice(0, 120) || "Përdoruesi";
      const email = String(body.email ?? "").trim().toLowerCase() || "une@tufa.local";
      if (!/^[^@\s]+@[^@\s]+$/.test(email)) return send(res, 400, { "content-type": "application/json" }, JSON.stringify({ error: "Email-i nuk është i vlefshëm." }));
      await createLocalUser(randomUUID(), email, name);
      finishSetup();
      return send(res, 200, { "content-type": "application/json" }, JSON.stringify({ ok: true }));
    }
    if (url.pathname === "/desktop/api/import") {
      if (importState?.running) return send(res, 409, { "content-type": "application/json" }, JSON.stringify({ error: "Importi po vazhdon." }));
      importState = { running: true, step: "Po hyj në TUFA online…", done: 0, tables: [], error: null, finished: false };
      void importFromCloud({
        db,
        cloud: opts.cloud,
        email: String(body.email ?? ""),
        password: String(body.password ?? ""),
        storageRoot: storageDir(opts.dataDir),
        createLocalUser,
        progress: (p) => (importState = { ...importState!, ...p }),
        log,
      }).then(
        async () => {
          catalog = await Catalog.load(db);
          importState = { ...importState!, running: false, finished: true, step: "Importi përfundoi." };
          finishSetup();
        },
        (e: Error) => (importState = { ...importState!, running: false, error: e.message }),
      );
      return send(res, 202, { "content-type": "application/json" }, JSON.stringify({ ok: true }));
    }
    return send(res, 404, {}, "");
  }

  function proxy(req: IncomingMessage, res: ServerResponse) {
    const port = opts.nextPort();
    if (!port) return send(res, 503, { "content-type": "text/html; charset=utf-8", "retry-after": "1" }, "<meta http-equiv=refresh content=1>Po hapet TUFA…");
    const upstream = httpRequest(
      { host: "127.0.0.1", port, method: req.method, path: req.url, headers: { ...req.headers, host } },
      (up) => {
        res.writeHead(up.statusCode ?? 502, up.headers);
        up.pipe(res);
      },
    );
    upstream.on("error", () => send(res, 502, { "content-type": "text/plain; charset=utf-8" }, "TUFA po niset…"));
    req.pipe(upstream);
  }

  const server = createServer(async (req, res) => {
    try {
      // Vetëm adresa e programit (mbrojtje nga DNS rebinding)
      if (req.headers.host !== host) return send(res, 421, {}, "");
      const url = new URL(req.url ?? "/", `http://${host}`);
      const path = url.pathname;
      if (path.startsWith("/desktop/")) return await desktop(req, res, url);
      if (path.startsWith("/rest/v1/")) {
        const raw = req.method === "GET" || req.method === "HEAD" ? Buffer.alloc(0) : await readBody(req);
        const r = await handleRest(db, catalog, {
          method: req.method ?? "GET",
          path: path.slice("/rest/v1/".length),
          query: url.searchParams,
          headers: req.headers as Record<string, string | undefined>,
          body: raw.length ? JSON.parse(raw.toString("utf8")) : undefined,
          claims: auth.claimsFrom(req.headers.authorization),
        });
        return send(res, r.status, r.headers, r.body);
      }
      if (path.startsWith("/auth/v1/")) {
        const raw = req.method === "GET" ? Buffer.alloc(0) : await readBody(req);
        const r = await auth.handle(req.method ?? "GET", path.slice("/auth/v1/".length), url.searchParams, raw.length ? JSON.parse(raw.toString("utf8")) : {}, req.headers.authorization);
        return send(res, r.status, { "content-type": "application/json; charset=utf-8", ...(r.headers ?? {}) }, r.body === null ? "" : JSON.stringify(r.body));
      }
      if (path.startsWith("/storage/v1/")) {
        const raw = req.method === "GET" || req.method === "HEAD" ? Buffer.alloc(0) : await readBody(req);
        const r = await storage.handle(req.method ?? "GET", path.slice("/storage/v1/".length), url.searchParams, req.headers as Record<string, string | undefined>, raw, auth.claimsFrom(req.headers.authorization));
        return send(res, r.status, r.headers, r.body);
      }
      if (!cfg.setupDone && !path.startsWith("/_next/")) return send(res, 302, { location: "/desktop/welcome" }, "");
      return proxy(req, res);
    } catch (e) {
      log(`gabim: ${(e as Error).stack ?? e}`);
      if (!res.headersSent) send(res, 500, { "content-type": "application/json" }, JSON.stringify({ message: (e as Error).message }));
      else res.end();
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port, "127.0.0.1", () => resolve());
  });
  log(`TUFA lokal: http://${host}`);
  return {
    url: `http://${host}`,
    config: cfg,
    db,
    anonKey: auth.anonToken(),
    async close() {
      await new Promise((r) => server.close(r));
      await db.close();
    },
  };
}
