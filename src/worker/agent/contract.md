# Space chat integration

Only mount chat for owners and editors. Use `useAgent({agent:"space-do",name:spaceId,query:{sessionId:activeId}})` from `agents/react` and `useAgentChat({agent,syncMessagesToServer:false,getInitialMessages:null,messages:history})` from `@cloudflare/ai-chat/react`. Keep default resume and server auto-continuation. Use `sendMessage({id,role:"user",parts:[{type:"text",text}]})`, `stop()` and the approval helper below. Client transcript replacement, clearHistory, regenerate, file parts and custom client tools are disabled. The server accepts a single new user text part up to 16,000 characters and ignores client history. To avoid sending large transcripts back with each prompt, use `prepareSendMessagesRequest: ({messages}) => ({body:{messages:messages.slice(-1),sessionId:activeId}})`.

## Sessions

Use these endpoints under `/agents/space-do/:id` with same-origin credentials.

- GET `/sessions` returns `{enabled:boolean, requireApproval:boolean, activeId:string, sessions:{id:string,title:string,createdAt:number,locale:"zh-CN"|"en"|"legacy"|null}[]}`. If disabled, show history but disable prompting. The server requires `AI_MODEL` plus either a Workers AI binding named `AI` or an OpenAI-compatible `AI_BASE_URL` and `AI_API_KEY`. Workers AI takes precedence.
- POST `/sessions` with JSON `{title?:string}` creates and activates a session. POST `/sessions` with `{id:string}` switches. Both return the same shape as GET. Show the server error on 409 during streaming or pending review.
- Creation snapshots the authenticated profile. An unbound default session (`null`) uses the first admitted sender's profile. Pre-upgrade histories keep their original reply policy (`legacy`). An inactive pre-upgrade row may still be null until first restored. Never infer a bound language from a connected browser. Client locale and instructions are ignored. A supplied `sessionId` must match the active session.
- One active session per space, shared across tabs and editors. Refetch sessions on document socket `{"type":"sessions-changed"}`. Remount chat keyed by space and activeId on change.
- Load `GET /get-messages?sessionId=<activeId>` before mounting the SDK. Both history and socket upgrades reject a mismatched session ID. Reconnect remounts the client, reloads history and lets the SDK probe for a resumable stream. Only an explicit Stop should cancel a server turn.
- Bound session, history and review requests to 15 seconds, each document PUT and the total pre-send save wait to 20 seconds. A save timeout leaves the document draft intact. After 30 seconds without a first reply or recovery update, or 60 seconds without stream progress, offer reconnect. Silence alone never triggers a send, approval or cancellation.

## Automatic saves

When `AI_REQUIRE_APPROVAL` is unset or `false`, the server binds each new run to the initiating editor or owner and their authenticated session. Clients receive `requireApproval:false` for display. They cannot set policy or supply the identity. Closing the browser allows the durable turn to finish. Use `stop()` to cancel before publication.

`write_file`, `edit_file`, `delete_file` and successful `run_bash` calls share a private overlay. `commit_staging` records an optional history summary and ends tool use. Only a clean model stop can trigger publication, including when the model omitted that tool. SpaceDO freezes the batch, checks the original session and edit grant again, checks for cancellation, then commits all files with version checks in one SQLite transaction. Errors, nonzero shell exits, step or output limits, lost access and conflicts prevent publication. The SDK can recover transient provider failures before a final result.

For a completed turn with changes, render `data-undoc-apply` with `data:{status:'applied'|'conflict'|'denied'|'failed',count:number}`. This is the server's saved result. A scheduled summary alone does not confirm publication. Automatic saves never send approval frames. External MCP proposals still require a separate owner decision.

## Manual review

Set `AI_REQUIRE_APPROVAL=true` to require review for new runs. Unrecognized explicit values also require review. Pending reviews retain their original policy across configuration changes. Always render an existing request even if the session now advertises automatic saving.

For an assistant tool part with `isToolUIPart(part) && getToolName(part)==="commit_staging" && part.state==="approval-requested"`, use `part.input` as `{runId:string,summary:string}` and fetch `/api/spaces/:id/docs/changes?runId=...`. Render each change and permit selection by exact path.

- Accept all with `addToolApprovalResponse({id:part.approval.id,approved:true})`.
- Reject all with `addToolApprovalResponse({id:part.approval.id,approved:false})`.
- Accept selected and discard the remainder with `agent.send(JSON.stringify({type:"cf_agent_tool_approval",toolCallId:part.toolCallId,approvalId:part.approval.id,approved:true,autoContinue:true,paths:selectedPaths}))`. The installed SDK drops `reason` in its helper, so use this extended SDK frame only for a subset. Require a non-empty selection. Label the discard explicitly.

Disable prompting until review completes. Do not submit the assistant transcript or follow approval with another sendMessage. A document socket receives only invalidations at `/api/spaces/:id/docs/ws` and should never send messages.

## Persistence and limits

- In manual mode AI SDK 7 uses `toolApproval.commit_staging` for the `needsApproval` policy. SpaceDO binds the server-generated run, call ID and summary to a frozen overlay before publishing an approval request. The server checks the SDK's own persisted assistant message and approval ID, records the editor's selection, and validates it again before execution. A version conflict leaves the human changes in place and discards the obsolete draft. A stopped or completed manual turn with no pending approval also discards any remaining drafts.
- `@cloudflare/ai-chat` 0.13 uses a durable task lane for new turns and retains legacy fiber recovery. Its stream buffer, replay, retry alarms and pending approvals share the same DO. The turn is limited to 12 steps and each step to 4,096 generated tokens. Older tool outputs become excerpts, and SQLite stores a rolling extractive summary per conversation. The raw transcript remains in SDK Sessions.
- Session switching copies the active transcript via the SDK's streaming history iterator. It takes time proportional to both conversations. A durable marker recovers interrupted switches. There is one active conversation per space. Concurrent prompts receive a busy response during generation or review.
- Socket tags and authenticated attachment state distinguish observers and chat clients. The platform calls `DELETE /internal/revoke` with trusted `x-undoc-user` and optionally `x-undoc-session` on demotion, removal and logout. Space deletion closes sockets and schedules the SDK's durable teardown alarm. The acknowledgement means teardown was scheduled. Recheck the SDK's constructor wrappers, protocol frames, `_openChatTurns` and `_cf_scheduleDestroy` when upgrading.
- The `Shell` adapter receives only a run-scoped list, read and stage interface plus the turn's abort signal. Its instance is created on the first `run_bash` call.

## Local verification

Use disposable local bindings and the loopback-only provider in the test suite. The API key argument below is a dummy marker ignored by the fixture. Run the dev server and the test command in separate terminals.

```sh
pnpm exec tsx --test tests/agent.test.ts
pnpm kernel:prepare
pnpm exec wrangler d1 migrations apply DB --config tests/agent.wrangler.jsonc --local --persist-to .wrangler/agent-test
pnpm exec wrangler dev --config tests/agent.wrangler.jsonc --local --persist-to .wrangler/agent-test --port 18313 --inspector-port 19313 --var AI_MODEL:test --var AI_BASE_URL:http://127.0.0.1:19384/v1 --var AI_API_KEY:unused
TEST_PORT=18313 TEST_PROVIDER_PORT=19384 node tests/acceptance/review.mjs --auto
```

For browser fault injection, build with `pnpm build` and use the root Wrangler config with fresh local migrations and the same loopback variables in automatic mode. Run `BENCH_DEPS=/path/to/node_modules node tests/chat-recovery.local.mjs` with Playwright Core and Chromium installed. The test runs its own provider on port 19384.

Restart the same dev server with `--var AI_REQUIRE_APPROVAL:true` appended for the manual tests.

```sh
pnpm exec node --test tests/agent.local.mjs
TEST_PORT=18313 TEST_PROVIDER_PORT=19384 node tests/acceptance/review.mjs
TEST_PORT=18313 TEST_PROVIDER_PORT=19384 node tests/acceptance/review.mjs --shell
```
