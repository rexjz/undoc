# UnDoc

[简体中文](./README.zh-CN.md)

> Durable FS, On-Demand OS

UnDoc (`undoc.sh`) is a technical demo of a document agent built with `unkernel` and Cloudflare Workers. Manage folders on the left, edit and preview standard Markdown and plain text in the center, and ask the assistant on the right to find or rewrite documents. When a task calls for a script, the assistant runs it in the workspace with `run_bash`.

The entire app runs on Cloudflare Workers. A single Worker handles routing and authentication. A shared D1 database stores accounts and the space index. Each space has its own `SpaceDO` Durable Object built with `@cloudflare/ai-chat` and the Vercel AI SDK. Its SQLite database holds documents, a full-text index, staged changes, version history, and resumable conversations. R2 stores attachments, exported PDFs, and the read-only toolchain.

Each `run_bash` call starts a single-core, 64 MiB Linux 7.x guest inside `SpaceDO` using `unkernel` (Wasm). The guest has no JIT or external network access and times out after 15 seconds. It uses `9p` for a copy-on-write workspace at `/workspace` and read-only tools in `/opt/bin`. Only the agent can use the sandbox. There is no interactive terminal.

A successful command stages its changes. **By default, the assistant saves all changes as one version when the turn finishes successfully.** To restore the entire space, open **Version history** in the sidebar.

[Architecture](docs/architecture/undoc-architecture-design.md) · [Sessions and approvals](src/worker/agent/contract.md) · [MCP and scheduled archives](docs/extensions.md)

## Open-source credits

- **Linux and filesystems.** [unkernel](https://github.com/pithings/unkernel) runs [Linux](https://github.com/torvalds/linux) in WebAssembly. Its kernel port builds on [linux-wasm](https://github.com/joelseverin/linux-wasm). UnDoc implements unkernel's `Fs` interface for two 9p mounts, a copy-on-write `/workspace` and a read-only `/opt` backed by R2.
- **Chat and sessions.** [Cloudflare Agents SDK](https://github.com/cloudflare/agents) provides the `AIChatAgent` base class for `SpaceDO`, persistent chat sessions, and stream resumption after reconnecting.
- **Model and tool calls.** UnDoc uses the [Vercel AI SDK](https://github.com/vercel/ai) to stream model responses and run multi-step tool calls. [Zod](https://github.com/colinhacks/zod) validates tool inputs and incoming chat messages.
- **Guest tools.** [BusyBox](https://github.com/vda-linux/busybox_mirror) supplies the base shell and utilities. The optional toolchain includes [Bash](https://savannah.gnu.org/git/?group=bash), [QuickJS](https://github.com/bellard/quickjs), [MicroPython](https://github.com/micropython/micropython), and [TinyCC](https://repo.or.cz/w/tinycc.git) for running or compiling code. [ripgrep](https://github.com/BurntSushi/ripgrep), [jq](https://github.com/jqlang/jq), and [SQLite](https://github.com/sqlite/sqlite) handle search and data processing. [Typst](https://github.com/typst/typst) generates PDFs.

## Quick demo

On an instance with a model enabled, create an empty test space and send either prompt below to the assistant on the right. Try working with Markdown files, running commands in the server-side `unkernel` Linux sandbox, and restoring a previous version. Both prompts tell the assistant to stop if any target already exists, so it won't overwrite your files.

**English**

```text
Work only in a new empty test space. First check whether notes/, summary.md, summary.pdf, or summary.pdf.md already exists; if any does, stop without modifying anything. Otherwise, create 3 short Markdown notes under notes/ with #tags and - [ ] tasks. Then use run_bash to print `uname -srm` and list `/opt/bin`, count #tags and open `- [ ]` tasks across notes/ into `summary.md`, and if `/opt/bin/typst` exists, compile the same summary in English into a one-page `summary.pdf`. Finish with a concise version summary.
```

**简体中文**

```text
请仅在新建的空白测试空间中执行。先检查 notes/、summary.md、summary.pdf 或 summary.pdf.md 是否已存在，只要存在任意一个就立即停止，不做任何修改。若均不存在，先在 notes/ 下创建 3 篇简短的 Markdown 笔记，包含 #tags 和 `- [ ]` 待办项。再调用 run_bash 输出 `uname -srm` 并列出 `/opt/bin`，统计 notes/ 中的标签和未完成待办写入 `summary.md`。如果 `/opt/bin/typst` 存在，将同一汇总以英文编译为一页 `summary.pdf`。最后附上简短的版本摘要。
```

Expand the `run_bash` tool details to see the kernel version and available tools. Open `summary.md` in the file tree. If `/opt/bin/typst` is available, you'll also see `summary.pdf.md` with a link to the PDF in R2. To undo the changes, open **Version history** in the sidebar.

## Local development

Use Node.js 24.20 or later and pnpm 10.4.1. Node.js 26 also works for development and acceptance testing. On first launch, the dev script prepares the Linux kernel, builds the frontend, applies local D1 migrations, and starts Wrangler.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open the local URL that Wrangler prints. By default, only the knowledge base is available. Local registration is open when no invitation code is configured.

To enable local chat, set `AI_BASE_URL`, `AI_API_KEY`, and `AI_MODEL` in an untracked `.dev.vars` file. Point `AI_BASE_URL` at the root of an OpenAI-compatible API. In production, the Workers AI binding takes precedence. Tools load documents into the model's context on demand, so choose a provider suited to the sensitivity of your data.

## Appearance and language

UnDoc defaults to **Burnt orange** in light mode. On the sign-in and registration pages, below the file tree, or in settings, choose **Burnt orange** or **Fjord** and select light, dark, or system mode. Appearance preferences are local to the browser and shared by all accounts in the same browser profile. If browser storage is restricted, you can still change the appearance for the current page. See [Tailwind v4 migration and long-document performance tests](docs/design/tailwind-migration.md) for implementation and retesting details.

UnDoc supports English and Simplified Chinese. The sign-in and registration pages default to English. Use the language switcher in the upper right. UnDoc saves your selection when you register. After sign-in, you can change your account language in the workspace sidebar. Older accounts without a language preference keep Simplified Chinese.

New conversations use the creator's account language. The default conversation gets its language when someone sends the first prompt. Changing the interface language leaves existing prompts, suggested next steps, and history unchanged. Conversations with messages from before the upgrade continue to follow the sender's language. See [Language preferences, migration, and verification](docs/i18n.md).

<a name="助手保存策略"></a>

## How the assistant saves changes

Space owners and editors can use the built-in assistant. The assistant stages changes during each turn. When the model finishes normally, the server rechecks the sender's session and edit permissions, then saves the entire batch as one version. The assistant can supply a summary with `commit_staging`. Otherwise, UnDoc generates one automatically.

A turn can continue after you close the page. To discard unsaved changes, click **Stop** while the assistant is generating a response. If execution fails, the response is cut short, access expires, or a version conflict occurs, the server discards the entire batch.

To require manual review, set `AI_REQUIRE_APPROVAL=true` in your local `.dev.vars` or add `"AI_REQUIRE_APPROVAL": "true"` to `vars` in the deployment configuration. You can review each diff separately. **Approving selected files discards all other drafts in the batch.** If the setting is unset or `false`, new requests save automatically. Existing drafts still await review. External MCP access is disabled by default. Even with writes enabled, MCP clients can only submit proposals for the space owner to review.

## Linux and the toolchain

The build script verifies a pinned version of [unkernel](https://github.com/pithings/unkernel/tree/8c60aa6), adjusts the kw9p mount options in the base image, and strips the SMP patch, disk template, and debug names. It uses the upstream kernel with some drivers still included, without rebuilding Linux from scratch. Each command gets a fresh single-core, 64 MiB guest with JIT and external networking disabled.

BusyBox works locally without extra tools. For the full toolchain, install uv, Python, gcc, make, bison, flex, gawk, curl, tar, xz, unzip, and file on x86_64 Linux, then run the following commands.

```sh
bash scripts/build-tools.sh
node scripts/toolchain.mjs local
```

The build script downloads and verifies source archives, then cross-compiles Bash, SQLite, QuickJS, MicroPython (minimal), and TinyCC with Zig 0.14.1. It also verifies release binaries for jq, ripgrep, and Typst. BusyBox provides awk, sed, and diff. TinyCC can compile standalone object files but lacks a full set of system development headers.

The build regenerates `src/worker/toolchain.json`. Local rebuilds can change content hashes. Before deploying, check that the target R2 bucket contains the objects listed in the manifest. Keep upstream copyright and license notices and meet each component's source distribution and notice requirements when distributing binaries.

## Testing

```sh
pnpm typecheck
pnpm test
pnpm build
node --test tests/extensions.local.mjs
```

Use isolated local test data. Run the commands below in one terminal. In a second terminal, run `pnpm test:platform:local` followed by `node tests/acceptance/review.mjs --auto`. These tests cover automatic saves, sandbox writes, version restoration, conflicts, permission changes, and cancellation. The test scripts serve fixed model responses on local port 19918. All other components run the actual Worker code.

```sh
pnpm db:local
pnpm exec wrangler dev --local --port 8787 --var AI_MODEL:test --var AI_BASE_URL:http://127.0.0.1:19918/v1 --var AI_API_KEY:fixture
```

To test manual review, append `--var AI_REQUIRE_APPROVAL:true` to the Wrangler dev command above and restart the server. Run `node tests/acceptance/review.mjs`, then `node tests/acceptance/review.mjs --shell`. For more tests, see [Agent recovery](src/worker/agent/contract.md#local-verification) and [Sandbox acceptance tests](tests/sandbox.local.mjs).

## Deployment

Apply the D1 migration `0003_user_profiles.sql` before deploying this release. The migration command below applies all pending migrations in order.

Check the active Wrangler account, the `undoc` D1 database, and the private `undoc-assets` R2 bucket. This project has already been deployed, so you can reuse those resources. Production binds the apex domain and disables both workers.dev and version preview URLs. **The preview configuration shares the production Worker and data.** Never deploy it over an existing production instance.

```sh
pnpm exec wrangler whoami
node scripts/cloud-config.mjs production
pnpm exec wrangler d1 migrations apply DB --remote -c wrangler.cloud.json
pnpm build
pnpm exec wrangler deploy --config wrangler.cloud.json --dry-run
```

On first deployment or when changing the toolchain, upload the built tools with `node scripts/toolchain.mjs remote`. Rebuild the app after any manifest change.

For the first release, set `REGISTRATION_CODE` with `wrangler deploy --config wrangler.cloud.json --secrets-file <path-to-private-file>`. Use a JSON file outside the repository with permissions set to `0600`. For subsequent releases, run `pnpm deploy`. Wrangler keeps existing secrets. Production registration is disabled if the invitation code secret is missing.

To choose a model, set `UNDOC_AI_MODEL` before generating the configuration. Keep optional extension settings in `vars` in the base configuration. Each run overwrites `wrangler.cloud.json`.

## Runtime limits and behavior

- **Spaces and permissions.** Each space has one `SpaceDO` and one active conversation shared by members. Owners and editors can start conversations. Viewers can only read published content. On conflict, the newer published version wins. Restoring an earlier version creates a new version.
- **Files and changes.** Each text file can be up to 512 KiB and each attachment up to 10 MiB. Staged changes per turn are limited to 2 MiB of diffs and 256 paths. Exports include the published file tree and text, with links to attachments.
- **Shell and PDFs.** A successful command stages text changes in one batch. Each command has a 15-second timeout and an 8,000-byte limit per output stream. Empty directories created in the guest do not persist. PDFs are private R2 attachments linked from Markdown. Cancellation, rejection of the link, a process failure, or a cleanup failure can leave attachments behind. Deleting the space clears its entire R2 prefix.
- **Model calls.** Manual review uses the AI SDK 7 tool approval policy. The Agents SDK persists streamed messages, handles recovery, and manages hibernating connections. Each turn allows up to 12 steps and 4,096 output tokens per step. Cost depends on the model, the number of calls, and CPU time.
- **Deletion and extensions.** Deleting a space revokes access immediately. Background cleanup can retry. Scheduled archives and MCP are disabled by default. The architecture leaves room for long-running tasks across spaces and a separate `SandboxDO`.
