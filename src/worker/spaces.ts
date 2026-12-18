import { normalizeEmail, type User } from "./auth.ts";
import type { SendToSpace } from "./cleanup.ts";
import { revokeSockets } from "./sockets.ts";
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

export async function members(request: Request, db: D1Database, space: string, user: User, send: SendToSpace) {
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
  const member = await db.prepare("SELECT id FROM users WHERE email = ?").bind(email).first<{ id: string }>();
  if (!member) throw new HttpError(404, "Registered user not found");
  let mutation: D1PreparedStatement;
  if (data) {
    if (data.role !== "editor" && data.role !== "viewer") throw new HttpError(400, "Invalid role");
    mutation = db.prepare(`INSERT INTO space_members(space_id,user_id,role)
      SELECT id,?,? FROM spaces WHERE id = ? AND owner_id = ?
      ON CONFLICT(space_id,user_id) DO UPDATE SET role = excluded.role RETURNING user_id`)
      .bind(member.id, data.role, space, user.id);
  } else {
    mutation = db.prepare("DELETE FROM space_members WHERE space_id = ? AND user_id = ?")
      .bind(space, member.id);
  }
  // Commit reductions and the queue of open sessions together. The sweep will
  // retry closure even if the Worker is interrupted after the D1 commit.
  const statements = [mutation];
  if (data?.role !== "editor") {
    statements.push(db.prepare(`UPDATE socket_sessions SET expires_at = 0
      WHERE space_id = ? AND user_id = ? RETURNING space_id`).bind(space, member.id));
  }
  const [changed, sockets] = await db.batch(statements);
  if (data && !changed.results.length) throw new HttpError(404, "Space not found");
  if (sockets?.results.length) {
    await revokeSockets(send, space, member.id);
    await db.prepare("DELETE FROM socket_sessions WHERE space_id = ? AND user_id = ? AND expires_at = 0")
      .bind(space, member.id).run();
  }
  return ok();
}
