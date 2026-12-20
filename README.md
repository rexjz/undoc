# UnDoc

> **A document agent powered by unkernel and Cloudflare Workers.**
> 由 `unkernel` 与 Cloudflare Workers 驱动的文档 Agent（可运行技术 Demo，运行于 `undoc.sh`）。

在左栏管理目录、中栏编辑和预览标准 Markdown（及 `.csv` / `.json` 等纯文本文件），在右栏让内置 Agent 检索、改写文档，或在需要脚本、统计与排版时调用 `run_bash`，于**服务端**按需拉起一颗 64 MiB Linux 沙盒操作工作区。

- **标准 Markdown 工作区**：纯文本文件树，无私有块模型，也不把 Markdown 当作可自行执行的笔记本。**内置助手默认在对话正常结束时原子保存新增、修改和删除**（含沙盒产物），可随时从侧栏「版本历史」恢复整个空间的先前版本。
- **Cloudflare Workers**：单共享 Worker 处理路由与鉴权，全局 D1 存用户和空间索引；每个空间对应独立 Durable Object（`SpaceDO`，基于 `@cloudflare/ai-chat` 与 Vercel AI SDK），在同库 SQLite 内承载文档、FTS5 索引、暂存区、版本历史与可恢复对话；R2 存放附件、导出 PDF 与只读工具链。
- **`unkernel` Linux 沙盒**：编译为 WebAssembly 的真实 Linux 7.x 内核（`aarch64` 解释器，运行在 Cloudflare Workers 服务端而非浏览器端）。每次 `run_bash` 在 `SpaceDO` 内启动全新、单核、无 JIT、无外网、64 MiB 内存、限时 15 秒的客体，通过 `9p`（copy-on-write）挂载 `/workspace` 与只读 `/opt/bin`（`bash`、`rg`、`jq`、`awk`、`sed`、`diff`、`sqlite3`、`qjs`、`micropython`、`tcc`、`typst`）。这不是供人工直接交互的任意终端，且仅在退出码为 `0` 时暂存工作区变更。

[架构设计](docs/architecture/undoc-architecture-design.md) · [会话和审批协议](src/worker/agent/contract.md) · [MCP 和定期归档](docs/extensions.md)

## 快速演示

进入任意空间（空空间或已有笔记均可，无需外部网络或凭据），将下面任意一条指令直接发给右侧助手，即可在一轮内验证标准 Markdown、`9p` `/workspace` 叠加、`unkernel` 真 Linux 7.x 无外网沙盒与版本历史回滚：

**English（默认会话）**：

```text
Inspect the Markdown files in this space (if it is empty, first create 3 short engineering notes under notes/ with #tags and - [ ] tasks). Then use run_bash in the unkernel Linux sandbox to: (1) print `uname -srm`, `/proc/net/dev` (confirming only loopback), and the tools under `/opt/bin`; (2) scan the Markdown files to count #tags and list open `- [ ]` tasks, writing a clean Markdown table to `summary.md`; (3) if `typst` exists in `/opt/bin`, compile the same English summary into a one-page `summary.pdf`. Commit the batch with a concise version summary.
```

**简体中文**：

```text
检查当前空间里的 Markdown 文件（如果空间为空，先在 notes/ 下创建 3 篇简短的工程笔记，包含 #标签 和 `- [ ]` 待办项）。然后调用 run_bash 在 unkernel Linux 沙盒中完成三件事：（1）输出 `uname -srm`、`/proc/net/dev`（确认仅有回环网卡）以及 `/opt/bin` 下的可用工具；（2）用命令行脚本统计全部 Markdown 中的标签频次与未完成待办，写入带表格的 `summary.md`；（3）如果 `/opt/bin` 中有 `typst`，再用英文标题和统计表把同一份汇总编译成单页 `summary.pdf`。完成后按规范提交简短的版本摘要。
```

展开回复中的 `run_bash` 工具卡片可核对 `Linux 7.x ... aarch64` 与仅 `lo:` 回环网卡输出；文件树会生成 `summary.md`（若环境已加载 `/opt/bin/typst`，还会生成指向 R2 附件的 `summary.pdf.md`）；打开侧栏「版本历史」可一键回滚整轮改动。本地未构建可选 `/opt` 工具链时，指令会自动跳过 `typst` 并凭基础 BusyBox 完成前两步。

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
