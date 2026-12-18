# Space chat integration

Only mount chat for owners and editors. Use `useAgent({agent:"space-do",name:spaceId})` from `agents/react` and `useAgentChat({agent})` from `@cloudflare/ai-chat/react`. Keep the default history fetch, resume and server auto-continuation. Use `sendMessage({text})`, `stop()` and the approval helper below. Client transcript replacement, clearHistory, regenerate, file parts and custom client tools are disabled.

## Sessions

Use these endpoints under `/agents/space-do/:id` with same-origin credentials.

- GET `/sessions` returns `{enabled:boolean, activeId:string, sessions:{id:string,title:string,createdAt:number}[]}`. If disabled, show history but disable prompting and explain that the server needs AI_BASE_URL, AI_MODEL and AI_API_KEY.
- POST `/sessions` with JSON `{title?:string}` creates and activates a session. POST `/sessions` with `{id:string}` switches. Both return the same shape as GET. Show the server error on 409 during streaming or pending review.
- One active session per space, shared across tabs and editors. Refetch sessions on document socket `{"type":"sessions-changed"}`. Remount chat keyed by space and activeId on change.

## Review

For an assistant tool part with `isToolUIPart(part) && getToolName(part)==="commit_staging" && part.state==="approval-requested"`, use `part.input` as `{runId:string,summary:string}` and fetch `/api/spaces/:id/docs/changes?runId=...`. Render each change and permit selection by exact path.

- Accept all with `addToolApprovalResponse({id:part.approval.id,approved:true})`.
- Reject all with `addToolApprovalResponse({id:part.approval.id,approved:false})`.
- Accept selected and discard the remainder with `agent.send(JSON.stringify({type:"cf_agent_tool_approval",toolCallId:part.toolCallId,approvalId:part.approval.id,approved:true,autoContinue:true,paths:selectedPaths}))`. The installed SDK drops `reason` in its helper, so use this extended SDK frame only for a subset. Require a non-empty selection. Label the discard explicitly.

Disable prompting until review completes. Do not submit the assistant transcript or follow approval with another sendMessage. A document socket receives only invalidations at `/api/spaces/:id/docs/ws` and should never send messages.
