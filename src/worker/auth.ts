import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { HttpError, json, readJson, requireMethod } from "./http.ts";

const lifetime = 7 * 86400;

export interface User {
  id: string;
  email: string;
}

export function normalizeEmail(raw: unknown) {
  const email = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (email.length > 254 || !/^[^\s@\x00-\x1f]+@[^\s@\x00-\x1f]+\.[^\s@\x00-\x1f]+$/u.test(email)) {
    throw new HttpError(400, "Invalid email address");
  }
  return email;
}

function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

// Bound peak memory per derivation to fit the Worker. Keep costs in the format for future upgrades.
const scheme = "scrypt$16384$8$5";
function derive(password: string, salt: string) {
  return scryptSync(password, salt, 32, { N: 16384, r: 8, p: 5 });
}

function encode(password: string) {
  const salt = randomBytes(16).toString("hex");
  return [scheme, salt, derive(password, salt).toString("hex")].join("$");
}

function verify(password: string, stored?: string) {
  const parts = stored?.split("$");
  const salt = parts?.[4] ?? randomBytes(16).toString("hex");
  const expected = Buffer.from(parts?.[5] ?? "00".repeat(32), "hex");
  const actual = derive(password, salt);
  return expected.length === actual.length && timingSafeEqual(actual, expected)
    && parts?.slice(0, 4).join("$") === scheme;
}

function local(request: Request) {
  const { protocol, hostname } = new URL(request.url);
  return protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
}

function cookieName(request: Request) {
  return local(request) ? "undoc-local" : "__Host-undoc";
}

function cookie(request: Request, token: string) {
  return `${cookieName(request)}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${token ? lifetime : 0}${local(request) ? "" : "; Secure"}`;
}

export function sessionHash(request: Request) {
  const prefix = cookieName(request) + "=";
  const token = request.headers.get("cookie")?.split(";")
    .map(part => part.trim()).find(part => part.startsWith(prefix))?.slice(prefix.length);
  return token && /^[a-f0-9]{64}$/.test(token) ? digest(token) : null;
}

export async function currentUser(db: D1Database, hash: string | null) {
  if (!hash) return null;
  return db.prepare(`SELECT id, email FROM sessions JOIN users ON user_id = id
                     WHERE token_hash = ? AND expires_at > ?`).bind(hash, Date.now()).first<User>();
}

// Enforce limits before expensive scrypt work, atomically across Worker isolates.
async function throttle(db: D1Database, request: Request, email: string) {
  const address = request.headers.get("cf-connecting-ip") ?? "local";
  const now = Date.now();
  const count = db.prepare(`INSERT INTO auth_attempts(scope, attempts, expires_at)
    VALUES (?, 1, ?) ON CONFLICT(scope) DO UPDATE SET
    attempts = CASE WHEN expires_at <= ? THEN 1 ELSE attempts + 1 END,
    expires_at = CASE WHEN expires_at <= ? THEN excluded.expires_at ELSE expires_at END
    RETURNING attempts`);
  const [byIp, byAccount] = await db.batch<{ attempts: number }>(
    [address, address + ":" + email].map(key => count.bind(digest(key), now + 60_000, now, now))
  );
  if (byIp.results[0].attempts > 30 || byAccount.results[0].attempts > 8) {
    throw new HttpError(429, "Too many attempts. Try again in a minute.");
  }
}

export async function authenticate(request: Request, db: D1Database, action: string, registrationCode?: string) {
  requireMethod(request, "POST");
  const previous = sessionHash(request);
  const revoke = db.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(previous);
  if (action === "logout") {
    if (previous) await revoke.run();
    return json({ ok: true }, 200, { "Set-Cookie": cookie(request, "") });
  }
  const data = await readJson(request);
  const email = normalizeEmail(data.email);
  const password = data.password;
  if (typeof password !== "string" || password.length < 8 || password.length > 1024) {
    throw new HttpError(400, "Password must contain 8 to 1024 characters");
  }
  await throttle(db, request, email);
  let id: string;
  if (action === "register") {
    const code = request.headers.get("x-undoc-registration") ?? (typeof data.registrationCode === "string" ? data.registrationCode : "");
    if (registrationCode && !timingSafeEqual(Buffer.from(digest(code)), Buffer.from(digest(registrationCode)))) {
      throw new HttpError(403, "Registration code required or invalid");
    }
    id = crypto.randomUUID();
    const inserted = await db.prepare(`INSERT INTO users(id,email,password_hash,created_at)
      VALUES(?,?,?,?) ON CONFLICT(email) DO NOTHING RETURNING id`)
      .bind(id, email, encode(password), Date.now()).first();
    if (!inserted) throw new HttpError(409, "Email is already registered");
  } else {
    const row = await db.prepare("SELECT id,password_hash FROM users WHERE email = ?")
      .bind(email).first<{ id: string; password_hash: string }>();
    if (!verify(password, row?.password_hash) || !row) {
      throw new HttpError(401, "Invalid email or password");
    }
    id = row.id;
  }
  const token = randomBytes(32).toString("hex");
  await db.batch([revoke, db.prepare("INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)")
    .bind(digest(token), id, Date.now() + lifetime * 1000)]);
  return json({ user: { id, email } }, 200, { "Set-Cookie": cookie(request, token) });
}
