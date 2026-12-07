/**
 * Auth lokal në formën që pret supabase-js (GoTrue): token-a JWT HS256 të nënshkruar me një çelës të këtij kompjuteri.
 * Ka një përdorues lokal (pronari i programit); hyrja bëhet automatikisht nga programi me fjalëkalimin lokal.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Claims, Db } from "./db";

export type LocalUser = { id: string; email: string; full_name: string; created_at: string };

const b64url = (b: Buffer | string) => Buffer.from(b).toString("base64url");

export function signJwt(payload: Record<string, unknown>, secret: string): string {
  const head = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = b64url(JSON.stringify(payload));
  const sig = createHmac("sha256", secret).update(`${head}.${body}`).digest("base64url");
  return `${head}.${body}.${sig}`;
}

export function verifyJwt(token: string, secret: string): Record<string, unknown> | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const expected = createHmac("sha256", secret).update(`${parts[0]}.${parts[1]}`).digest();
  const given = Buffer.from(parts[2], "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as Record<string, unknown>;
    if (typeof payload.exp === "number" && payload.exp < Date.now() / 1000) return null;
    return payload;
  } catch {
    return null;
  }
}

export const LOCAL_ALIAS = "local@tufa.desktop";

type Reply = { status: number; body: unknown; headers?: Record<string, string> };

export class LocalAuth {
  private refresh = new Map<string, string>(); // refresh_token → user id

  constructor(
    private db: Db,
    private secret: string,
    /** Email-i i përdoruesit lokal; programi hyn me pseudonimin LOCAL_ALIAS pa ditur email-in. */
    private localEmail: () => string | null = () => null,
  ) {}

  /** Token-i për kërkesat pa sesion (roli anon), si "publishable key" i Supabase. */
  anonToken(): string {
    return signJwt({ role: "anon", iss: "tufa-desktop", iat: Math.floor(Date.now() / 1000) }, this.secret);
  }

  claimsFrom(authorization: string | undefined): Claims {
    const token = authorization?.replace(/^Bearer\s+/i, "") ?? "";
    const payload = token ? verifyJwt(token, this.secret) : null;
    if (!payload) return { role: "anon" };
    const role = payload.role === "authenticated" || payload.role === "service_role" ? payload.role : "anon";
    return { ...payload, role } as Claims;
  }

  async userById(id: string): Promise<LocalUser | null> {
    const r = await this.db.query<LocalUser>(
      "select u.id, u.email, coalesce(p.full_name, u.raw_user_meta_data->>'full_name', '') full_name, u.created_at::text from auth.users u left join public.users p on p.id = u.id where u.id = $1",
      [id],
    );
    return r.rows[0] ?? null;
  }

  private userJson(u: LocalUser) {
    return {
      id: u.id,
      aud: "authenticated",
      role: "authenticated",
      email: u.email,
      email_confirmed_at: u.created_at,
      confirmed_at: u.created_at,
      phone: "",
      last_sign_in_at: new Date().toISOString(),
      app_metadata: { provider: "email", providers: ["email"] },
      user_metadata: { full_name: u.full_name },
      identities: [],
      created_at: u.created_at,
      updated_at: u.created_at,
      is_anonymous: false,
    };
  }

  private session(u: LocalUser) {
    const now = Math.floor(Date.now() / 1000);
    const access = signJwt(
      { sub: u.id, role: "authenticated", aud: "authenticated", email: u.email, iat: now, exp: now + 3600, session_id: randomBytes(8).toString("hex"), aal: "aal1" },
      this.secret,
    );
    const refresh = randomBytes(24).toString("base64url");
    this.refresh.set(refresh, u.id);
    return { access_token: access, token_type: "bearer", expires_in: 3600, expires_at: now + 3600, refresh_token: refresh, user: this.userJson(u) };
  }

  async handle(method: string, path: string, query: URLSearchParams, body: Record<string, unknown>, authorization?: string): Promise<Reply> {
    const fail = (status: number, code: string, msg: string): Reply => ({ status, body: { code: status, error_code: code, msg, error: code, error_description: msg } });
    if (method === "POST" && path === "token") {
      const grant = query.get("grant_type");
      if (grant === "password") {
        let email = String(body.email ?? "").toLowerCase();
        if (email === LOCAL_ALIAS) email = this.localEmail() ?? "";
        const password = String(body.password ?? "");
        const r = await this.db.query<{ id: string; ok: boolean }>(
          "select id, encrypted_password = extensions.crypt($2, encrypted_password) ok from auth.users where lower(email) = $1",
          [email, password],
        );
        const row = r.rows[0];
        if (!row || !row.ok) return fail(400, "invalid_credentials", "Invalid login credentials");
        const u = await this.userById(row.id);
        await this.db.query("update auth.users set last_sign_in_at = now() where id = $1", [row.id]);
        return { status: 200, body: this.session(u!) };
      }
      if (grant === "refresh_token") {
        const token = String(body.refresh_token ?? "");
        const id = this.refresh.get(token);
        if (!id) return fail(400, "refresh_token_not_found", "Invalid Refresh Token: Refresh Token Not Found");
        this.refresh.delete(token);
        const u = await this.userById(id);
        if (!u) return fail(400, "user_not_found", "User not found");
        return { status: 200, body: this.session(u) };
      }
      return fail(400, "unsupported_grant_type", "Unsupported grant type");
    }
    if (path === "user" && (method === "GET" || method === "PUT")) {
      const claims = this.claimsFrom(authorization);
      if (claims.role !== "authenticated" || !claims.sub) return fail(401, "bad_jwt", "invalid JWT");
      const u = await this.userById(claims.sub);
      if (!u) return fail(404, "user_not_found", "User not found");
      if (method === "PUT" && body.data && typeof body.data === "object") {
        const name = (body.data as Record<string, unknown>).full_name;
        if (typeof name === "string") await this.db.query("update public.users set full_name = $2 where id = $1", [u.id, name]);
      }
      return { status: 200, body: this.userJson((await this.userById(u.id))!) };
    }
    if (path === "logout") return { status: 204, body: null };
    if (path === "settings") return { status: 200, body: { external: { email: true }, disable_signup: true, mailer_autoconfirm: true } };
    return fail(400, "not_supported", "Ky veprim nuk përdoret në programin desktop.");
  }
}
