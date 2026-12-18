# UnDoc

个人 Markdown 知识库。登录后创建空间，在左栏管理文件，中间编辑和预览，右侧让 AI 检索、分析或提出修改。批准前可以逐个核对差异。部分批准会丢弃同批次中未选中的草稿。

[架构设计](docs/architecture/undoc-architecture-design.md) · [会话和审批协议](src/worker/agent/contract.md) · [MCP 和定期归档](docs/extensions.md)

## 本地开发

使用 Node.js 24.20 以上版本和 pnpm 10.4.1。开发与验收也可用 Node.js 26。首次启动会准备 Linux 内核、构建前端、迁移本地 D1 并启动 Wrangler。

```sh
pnpm install --frozen-lockfile
pnpm dev
```

打开 Wrangler 输出的本地地址。默认仅提供知识库功能，未配置邀请码时允许本地注册。若要启用本地对话，在未被 Git 跟踪的 `.dev.vars` 中设置 `AI_BASE_URL`、`AI_API_KEY`、`AI_MODEL`。地址应指向兼容 OpenAI 的 API 根路径。生产配置优先使用 Workers AI 绑定。文档由工具按需读入模型上下文，请按数据敏感性选择推理服务。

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

使用独立的本地测试数据。要测试断线与审批，在一个终端运行下列命令，另一个终端依次执行 `pnpm test:platform:local`、`node tests/acceptance/review.mjs`、`node tests/acceptance/review.mjs --shell`。测试脚本占用本地 19918 端口，提供固定的模型响应。其余组件运行真实 Worker 代码。

```sh
pnpm db:local
pnpm exec wrangler dev --local --port 8787 --var AI_MODEL:test --var AI_BASE_URL:http://127.0.0.1:19918/v1 --var AI_API_KEY:fixture
```

更多测试见 [Agent 恢复测试](src/worker/agent/contract.md#local-verification) 和 [沙盒验收步骤](tests/sandbox.local.mjs)。

## 部署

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
- 文本文件最大 512 KiB，附件最大 10 MiB，待审阅差异合计最大 2 MiB 或 256 个路径。导出包含已发布的文件树及文本，附件保留链接。
- Shell 在命令成功后将文本批量写入草稿。超时 15 秒，每条输出流最多 8,000 字节。未写入文件的空目录不会从客体持久化。PDF 以私有 R2 附件和 Markdown 链接交付，拒绝链接、进程异常或清理失败可能留下附件，删除空间时会清理整个前缀。
- 审批使用 AI SDK 7 的工具审批策略。Agents SDK 负责流式消息持久化、恢复和休眠连接。每次推理最多 12 步，每步最多 4,096 个输出 token。成本与模型、实际调用次数和 CPU 时间有关。
- 删除空间会立即撤销访问，后台清理可重试。定期归档与 MCP 默认禁用。跨空间长任务及独立 SandboxDO 是架构中保留的扩展方向。
