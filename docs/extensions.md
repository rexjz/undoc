# Optional MCP access and daily document archives

Both integrations are off by default. They use the existing Worker, D1, space Durable Objects and private R2 bucket. You can enable either one independently.

`AI_REQUIRE_APPROVAL` controls the built-in assistant only. External MCP writes always require a separate owner decision, including when the assistant saves edits automatically.

## Configuration

Use Worker variables for the non-secret settings below. For local development, use the ignored `.dev.vars` file. Use a Worker secret for `MCP_TOKEN` in a deployed environment. Keep that secret out of source, command arguments, URLs, client bundles and logs.

| Binding | Type | Effect |
| --- | --- | --- |
| `MCP_TOKEN` | Secret string | A dedicated 256-bit token encoded as 64 lowercase hexadecimal characters |
| `MCP_SPACE_ID` | String | UUID of the single space the token can access |
| `MCP_OWNER_ID` | String | UUID of the current owner of that space |
| `MCP_ALLOW_WRITE` | String | Only the exact value `true` enables proposals for owner review |
| `BACKUP_SPACE_ID` | String | UUID of the single space to archive. Leave unset to disable archives |
| `BACKUP_RETENTION` | String | Number of successful daily snapshots to keep, from `1` to `30`. Defaults to `7` |

Sign in as the owner and use `GET /api/me` for `user.id` and `GET /api/spaces` for the space ID with role `owner`. MCP requires all three token and ID settings. The Worker checks the configured pair against the D1 ownership record on every RPC. Deleting the space or changing its owner revokes access.

Generate 32 bytes with a cryptographically secure random generator in your secret manager. Configure the same lowercase hex value in the client’s secure credential store and the Worker secret. Give it to one trusted client only. Every holder can read **all published documents** in the configured space. Rotate the secret when changing clients, spaces or permissions. Remove it to disable MCP. A bearer token authenticates the integration as a whole and provides no individual client identities.

## Connecting a client

Point a Streamable HTTP client that supports manual bearer credentials at `https://<your-worker-host>/api/mcp`. Use HTTPS outside local loopback. Send one JSON-RPC message per POST with these headers.

```http
Authorization: Bearer <token from secure storage>
Content-Type: application/json
Accept: application/json, text/event-stream
```

The endpoint returns a single JSON response per request and an empty HTTP 202 for accepted notifications. It never issues a session ID. GET streams, batch requests, URL parameters, browser cross-origin access and cookie authentication are disabled.

- For [handshake-based MCP](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle), use `initialize` followed by `notifications/initialized`. The supported revisions are `2025-11-25`, `2025-06-18` and `2025-03-26`. Send the negotiated `MCP-Protocol-Version` on subsequent requests.
- For [MCP 2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http), send the version, client info and client capabilities in `params._meta`. Match `MCP-Protocol-Version`, `Mcp-Method` and, for tool calls, `Mcp-Name` to the body. Use `server/discover` for capability discovery.

For example, after initialization send the following JSON to read a published file.

```json
{
  "jsonrpc": "2.0",
  "id": 2,
  "method": "tools/call",
  "params": {
    "name": "read_file",
    "arguments": { "path": "notes/week.md" }
  }
}
```

Use `tools/list` to discover the active tool schemas.

| Tool | Arguments | Result |
| --- | --- | --- |
| `list_docs` | `{}` | Published paths, types and versions |
| `search_docs` | `query` | Up to 50 published matches with snippets |
| `read_file` | `path` | Published text and version |
| `write_file` | `path`, `content`, `version` | Optional single-file proposal awaiting owner review |

Use paths relative to the space root. Proposals accept up to 512 KiB of UTF-8 text. Pass version `0` for a new file or the latest published version for a replacement. A successful proposal returns a fresh `mcp-` run ID and `pending-review` status. The server freezes the proposal. A signed-in owner must review and approve or reject it separately in UnDoc. The token cannot decide proposals, access drafts, delete documents, invoke chat or forward arbitrary HTTP requests. Pending proposals remain available for review after you disable the token.

On tool failure, check `result.isError` and the returned text. After a conflict, reread the published document and check for outstanding reviews before retrying. Unknown tools and malformed protocol messages return JSON-RPC errors.

## Daily archives

The existing hourly scheduled handler calls `backup`. Its first successful run each UTC day writes one document export to `spaces/<id>/backups/YYYY-MM-DD.json`. Subsequent runs skip the export if that key already exists and enforce retention. Only daily snapshot names under this space’s backup prefix are eligible for pruning.

The export contains a point-in-time JSON `files` array of published documents and folders. It excludes attachment bytes, pending edits, version history, chats, users and permissions. Read the archive through authenticated R2 administration for recovery. The application has no archive download or automatic import endpoint.

Exports use a bounded 8 MiB buffer and [R2 multipart uploads](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/) up to 1 GiB per archive. Failed streams abort the upload. A later scheduled run can retry. Ownership is checked before export, before publication and after the R2 write. A deleted space is skipped. Space deletion also removes its archives through normal prefix cleanup. Keep an independent copy elsewhere if recovery after space deletion is required. Unsetting `BACKUP_SPACE_ID` stops both archiving and pruning.

## Local verification

Run `pnpm exec tsx --test tests/extensions.test.ts` for protocol, scope, staging and local D1/R2 tests. After `pnpm build`, run `pnpm exec node --test tests/extensions.local.mjs` for the real Worker and SpaceDO approval flow. The integration test creates disposable local state and a random in-memory token. It requires no cloud resources or credentials.
