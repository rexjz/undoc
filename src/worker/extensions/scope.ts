export interface ExtensionEnv {
  MCP_TOKEN?: string;
  MCP_OWNER_ID?: string;
  MCP_SPACE_ID?: string;
  MCP_ALLOW_WRITE?: string;
  BACKUP_SPACE_ID?: string;
  BACKUP_RETENTION?: string;
}

export function isId(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
}

export function ownerOf(db: D1Database, space: string) {
  return db.prepare("SELECT owner_id FROM spaces WHERE id = ?").bind(space).first<string>("owner_id");
}

// Construct every internal request from scratch. Never propagate authorization,
// cookies, arbitrary paths, SDK headers or caller-selected routing information.
export function documentRequest(space: string, owner: string, action: "file" | "tree" | "search" | "export",
  query?: Record<string, string>) {
  const url = new URL(`https://undoc.internal/api/spaces/${space}/docs/${action}`);
  if (query) url.search = new URLSearchParams(query).toString();
  return new Request(url, {
    headers: { "x-undoc-user": owner, "x-undoc-role": "viewer", "x-undoc-space": space },
  });
}
