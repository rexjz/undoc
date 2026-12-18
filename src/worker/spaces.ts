import { normalizeEmail, type User } from "./auth.ts";
import { HttpError, json, ok, readJson, requireMethod } from "./http.ts";

export type Role = "owner" | "editor" | "viewer";

export async function roleFor(db: D1Database, space: string, userId: string) {
  return db.prepare("SELECT role FROM space_access WHERE space_id = ? AND user_id = ?")
    .bind(space, userId).first<Role>("role");
}

export async function spaces(request: Request, db: D1Database, user: User) {
  requireMethod(request, "GET", "POST");
  if (request.method === "GET") {
    const { results } = await db.prepare(`SELECT id,name,role FROM spaces
      JOIN space_access ON space_id = id WHERE user_id = ? ORDER BY created_at,id`)
      .bind(user.id).all();
    return json({ spaces: results });
  }
  const data = await readJson(request);
  const name = typeof data.name === "string" ? data.name.trim() : "";
  if (!name || name.length > 120 || /[\x00-\x1f]/.test(name)) {
    throw new HttpError(400, "Invalid space name");
  }
  const id = crypto.randomUUID();
  await db.prepare("INSERT INTO spaces(id,name,owner_id,created_at) VALUES(?,?,?,?)")
    .bind(id, name, user.id, Date.now()).run();
  return json({ space: { id, name, role: "owner" } });
}

export async function members(request: Request, db: D1Database, space: string, user: User) {
  requireMethod(request, "GET", "POST", "DELETE");
  if (request.method === "GET") {
    const { results } = await db.prepare(`SELECT email,role FROM space_access
      JOIN users ON id = user_id WHERE space_id = ? ORDER BY role = 'owner' DESC, email`)
      .bind(space).all();
    return json({ members: results });
  }
  const data = request.method === "POST" ? await readJson(request) : null;
  const email = normalizeEmail(data ? data.email : new URL(request.url).searchParams.get("email"));
  if (email === user.email) throw new HttpError(409, "Cannot change space ownership");
  if (data) {
    if (data.role !== "editor" && data.role !== "viewer") throw new HttpError(400, "Invalid role");
    const granted = await db.prepare(`INSERT INTO space_members(space_id,user_id,role)
      SELECT spaces.id,users.id,? FROM users,spaces
      WHERE users.email = ? AND spaces.id = ? AND spaces.owner_id = ?
      ON CONFLICT(space_id,user_id) DO UPDATE SET role = excluded.role RETURNING user_id`)
      .bind(data.role, email, space, user.id).first();
    if (!granted) throw new HttpError(404, "Space or registered user not found");
  } else {
    await db.prepare(`DELETE FROM space_members WHERE space_id = ?
      AND user_id = (SELECT id FROM users WHERE email = ?)`).bind(space, email).run();
  }
  return ok();
}
