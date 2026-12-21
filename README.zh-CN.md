# UnDoc

[English](./README.md)

> Durable FS, On-Demand OS

UnDoc（`undoc.sh`）是由 `unkernel` 与 Cloudflare Workers 驱动的文档 Agent 技术演示。左栏管理目录，中栏编辑和预览标准 Markdown 及纯文本文件，右栏内置 Agent 负责检索、改写文档，并在需要脚本处理时调用 `run_bash` 操作工作区。

整个应用运行在 Cloudflare Workers 上。单个 Worker 负责路由和鉴权，全局 D1 保存账号与空间索引，每个空间对应一个独立的 `SpaceDO` Durable Object（基于 `@cloudflare/ai-chat` 与 Vercel AI SDK），在同库 SQLite 内维护文档、全文索引、暂存区、版本历史和可恢复对话，R2 保存附件、导出 PDF 与只读工具链。

当 Agent 调用 `run_bash` 时，服务端在 `SpaceDO` 内用 `unkernel` 启动单核、无 JIT、无外网的 64 MiB Linux 7.x 客体（Wasm），超时 15 秒，通过 copy-on-write 的 `9p` 挂载 `/workspace` 与只读 `/opt/bin`。该沙盒仅由 Agent 调用，并非人工交互终端。命令成功后只暂存工作区变更，**内置助手默认在整轮正常结束后统一保存为一个版本**，也可在侧栏「版本历史」中恢复整个空间。

[架构设计](docs/architecture/undoc-architecture-design.md) · [会话和审批协议](src/worker/agent/contract.md) · [MCP 和定期归档](docs/extensions.md)

## 开源致谢

- **Linux 与文件系统**　[unkernel](https://github.com/pithings/unkernel) 在 WebAssembly 中运行 [Linux](https://github.com/torvalds/linux)，其内核移植工作基于 [linux-wasm](https://github.com/joelseverin/linux-wasm)。UnDoc 实现了 unkernel 的 `Fs` 接口，通过 9p 挂载写时复制的工作区 `/workspace`，并将 R2 中的工具以只读方式挂载到 `/opt`。
- **对话与会话管理**　[Cloudflare Agents SDK](https://github.com/cloudflare/agents) 提供了 `SpaceDO` 的基类 `AIChatAgent`，用于持久化会话，并在断线重连后继续传输回复。
- **模型与工具调用**　UnDoc 使用 [Vercel AI SDK](https://github.com/vercel/ai) 流式接收模型回复并执行多步工具调用，使用 [Zod](https://github.com/colinhacks/zod) 校验工具参数和收到的对话消息。
- **沙盒工具**　[BusyBox](https://github.com/vda-linux/busybox_mirror) 提供基础 Shell 和常用命令。在可选工具链中，[Bash](https://savannah.gnu.org/git/?group=bash)、[QuickJS](https://github.com/bellard/quickjs)、[MicroPython](https://github.com/micropython/micropython) 和 [TinyCC](https://repo.or.cz/w/tinycc.git) 用于运行或编译代码，[ripgrep](https://github.com/BurntSushi/ripgrep)、[jq](https://github.com/jqlang/jq) 和 [SQLite](https://github.com/sqlite/sqlite) 用于搜索和数据处理，[Typst](https://github.com/typst/typst) 用于导出 PDF。

## 快速演示

在已启用模型的实例上新建一个空白测试空间，把下面任一指令发给右侧助手，即可体验标准 Markdown 文件、服务端 `unkernel` Linux 沙盒与版本历史回滚。若空间内已存在同名文件，指令会要求助手立即停止，避免覆盖已有文档。

**English**

```text
Work only in a new empty test space. First check whether notes/, summary.md, summary.pdf, or summary.pdf.md already exists; if any does, stop without modifying anything. Otherwise, create 3 short Markdown notes under notes/ with #tags and - [ ] tasks. Then use run_bash to print `uname -srm` and list `/opt/bin`, count #tags and open `- [ ]` tasks across notes/ into `summary.md`, and if `/opt/bin/typst` exists, compile the same summary in English into a one-page `summary.pdf`. Finish with a concise version summary.
```

**简体中文**

```text
请仅在新建的空白测试空间中执行。先检查 notes/、summary.md、summary.pdf 或 summary.pdf.md 是否已存在，只要存在任意一个就立即停止，不做任何修改。若均不存在，先在 notes/ 下创建 3 篇简短的 Markdown 笔记，包含 #tags 和 `- [ ]` 待办项。再调用 run_bash 输出 `uname -srm` 并列出 `/opt/bin`，统计 notes/ 中的标签和未完成待办写入 `summary.md`。如果 `/opt/bin/typst` 存在，将同一汇总以英文编译为一页 `summary.pdf`。最后附上简短的版本摘要。
```

运行后可展开 `run_bash` 工具详情查看内核与工具列表，在文件树查看生成的 `summary.md`（若环境已加载 `/opt/bin/typst`，还会生成指向 R2 附件的 `summary.pdf.md`），并在侧栏「版本历史」中恢复变更。

## 本地开发

使用 Node.js 24.20 以上版本和 pnpm 10.4.1。开发与验收也可用 Node.js 26。首次启动会准备 Linux 内核、构建前端、迁移本地 D1 并启动 Wrangler。

```sh
pnpm install --frozen-lockfile
pnpm dev
```

打开 Wrangler 输出的本地地址。默认仅提供知识库功能，未配置邀请码时允许本地注册。若要启用本地对话，在未被 Git 跟踪的 `.dev.vars` 中设置 `AI_BASE_URL`、`AI_API_KEY`、`AI_MODEL`。地址应指向兼容 OpenAI 的 API 根路径。生产配置优先使用 Workers AI 绑定。文档由工具按需读入模型上下文，请按数据敏感性选择推理服务。

## 外观和语言

默认使用烧橙浅色。登录页、注册页、文件树底部和设置里都能选择烧橙或峡湾（Fjord），并切换浅色、深色或跟随系统。外观只保存在当前浏览器，同一浏览器配置中的账号共用。存储受限时，当前页面仍可切换。实现和复测见 [Tailwind v4 与长文性能验收](docs/design/tailwind-migration.md)。

支持英语和简体中文。登录页和注册页默认使用英语，可在右上角切换语言。注册时会保存当前选择。登录后使用账号偏好，可在工作区侧栏修改。没有语言资料的旧账号仍使用简体中文。

新建对话使用创建者的账号语言。预建的默认对话在首次提问时确定语言。切换界面不会改变已有对话的提示、下一步建议或历史。升级前已有消息的对话继续跟随提问者的语言。详情见[语言偏好、迁移与验证](docs/i18n.md)。

## 助手保存策略

空间所有者和编辑者可以使用内置助手。每轮修改先暂存，模型正常结束时由服务端复查发起人的登录状态和编辑权限，再将整批变更保存为一个版本。调用 `commit_staging` 可指定摘要，省略时自动生成。关闭网页后任务仍可继续。要取消尚未保存的修改，请在生成期间点击「停止」。执行失败、回复截断、权限失效或版本冲突时，整批变更都不会保存。

如需人工审核，在本地 `.dev.vars` 设置 `AI_REQUIRE_APPROVAL=true`，或在部署配置的 `vars` 中设置 `"AI_REQUIRE_APPROVAL": "true"`。可逐个核对差异，批准选中文件会丢弃其余草稿。未设置或设为 `false` 时，新请求自动保存，已有待审草稿仍需处理。外部 MCP 默认关闭，即使启用写入也只能向空间所有者提交待审提案。

## Linux 与工具链

构建脚本校验固定版本的 [unkernel](https://github.com/pithings/unkernel/tree/8c60aa6)，修改基础镜像内的 kw9p 挂载参数，移除 SMP 补丁、磁盘模板及调试名称。每次命令使用一个新的单核、禁用 JIT 和外网的 64 MiB 客体。上游内核保留部分驱动。没有自行重编译整个 Linux 内核。

本地不装扩展工具也可使用基础 BusyBox。要准备完整工具链，在 x86_64 Linux 安装 uv、Python、gcc、make、bison、flex、gawk、curl、tar、xz、unzip、file 后运行以下命令。

```sh
bash scripts/build-tools.sh
node scripts/toolchain.mjs local
```

脚本下载校验过的源文件，使用 Zig 0.14.1 交叉编译 Bash、SQLite、QuickJS、MicroPython minimal 和 TinyCC，并校验 jq、ripgrep、Typst 的发行文件。awk、sed 和 diff 来自 BusyBox。TinyCC 适用于编译独立目标文件，没有完整的系统开发头文件。脚本会重建 `src/worker/toolchain.json`。本地重新编译可能改变内容哈希，发布前确认目标 R2 已包含清单中的对应对象。请保留上游版权与许可，分发二进制时同时满足各组件的源码及通知要求。

## 测试

```sh
pnpm typecheck
pnpm test
pnpm build
node --test tests/extensions.local.mjs
```

使用独立的本地测试数据。在一个终端运行下列命令，另一个终端依次执行 `pnpm test:platform:local` 和 `node tests/acceptance/review.mjs --auto`，验证自动保存、沙盒写入、历史恢复、冲突、权限变更和取消。测试脚本占用本地 19918 端口，提供固定的模型响应。其余组件运行真实 Worker 代码。

```sh
pnpm db:local
pnpm exec wrangler dev --local --port 8787 --var AI_MODEL:test --var AI_BASE_URL:http://127.0.0.1:19918/v1 --var AI_API_KEY:fixture
```

测试手动模式时，在上述 Wrangler 启动命令末尾追加 `--var AI_REQUIRE_APPROVAL:true` 并重新启动，依次执行 `node tests/acceptance/review.mjs` 和 `node tests/acceptance/review.mjs --shell`。更多测试见 [Agent 恢复测试](src/worker/agent/contract.md#local-verification) 和 [沙盒验收步骤](tests/sandbox.local.mjs)。

## 部署

发布本版本前，先应用 D1 迁移 `0003_user_profiles.sql`。下方迁移命令会按顺序应用尚未执行的迁移。

确认 Wrangler 当前账号、D1 数据库 `undoc` 和私有 R2 桶 `undoc-assets`。本仓库已部署过，不需要重复创建。生产部署会绑定根域名，禁用 workers.dev 和版本预览地址。预览配置使用同一个 Worker 和数据资源，已有生产部署时不要用它替换生产配置。

```sh
pnpm exec wrangler whoami
node scripts/cloud-config.mjs production
pnpm exec wrangler d1 migrations apply DB --remote -c wrangler.cloud.json
pnpm build
pnpm exec wrangler deploy --config wrangler.cloud.json --dry-run
```

首次部署或更换工具链时，用 `node scripts/toolchain.mjs remote` 上传已构建的工具，并在清单变更后重新构建。首次发布请通过 `wrangler deploy --config wrangler.cloud.json --secrets-file <私有文件路径>` 设置 `REGISTRATION_CODE`。文件使用 JSON 格式，保存在仓库外，权限设为 0600。后续发布运行 `pnpm deploy`，Wrangler 保留已有密钥。生产环境若缺少邀请码密钥会关闭注册。可在配置生成前通过 `UNDOC_AI_MODEL` 指定模型。自选的扩展配置需保存在基础配置的 vars 中，生成的 `wrangler.cloud.json` 会被覆盖。

## 运行边界

- 每个空间一个 SpaceDO，成员共享当前会话。所有者和编辑者可以发起对话，查看者只能读取已发布内容。冲突时保留正式库中的新版本。历史恢复会增加一个新版本。
- 文本文件最大 512 KiB，附件最大 10 MiB，单轮暂存差异合计最大 2 MiB 或 256 个路径。导出包含已发布的文件树及文本，附件保留链接。
- Shell 在命令成功后批量暂存文本变更。超时 15 秒，每条输出流最多 8,000 字节。未写入文件的空目录不会从客体持久化。PDF 以私有 R2 附件和 Markdown 链接交付，取消、拒绝链接、进程异常或清理失败可能留下附件，删除空间时会清理整个前缀。
- 手动模式使用 AI SDK 7 的工具审批策略。Agents SDK 负责流式消息持久化、恢复和休眠连接。每次推理最多 12 步，每步最多 4,096 个输出 token。成本与模型、实际调用次数和 CPU 时间有关。
- 删除空间会立即撤销访问，后台清理可重试。定期归档与 MCP 默认禁用。跨空间长任务及独立 SandboxDO 是架构中保留的扩展方向。
