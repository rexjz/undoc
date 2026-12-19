# UnDoc (`undoc.sh`) 架构设计文档

> **当前实现说明**　本文原设计中的内置 Agent 审批流程对应可选的 `AI_REQUIRE_APPROVAL=true` 模式。默认情况下，服务端在本轮正常完成后复核权限和文件版本，原子应用暂存的写入和删除，包括 `run_bash` 的变更。`commit_staging` 提供可选的历史摘要。外部 MCP 提案仍需空间所有者审批。详见[会话协议](../../src/worker/agent/contract.md)。

**UnDoc**（域名 `undoc.sh`）是一款全套托管在 Cloudflare 上的个人云知识库网页应用，由标准 Markdown 编辑器与侧边栏 AI Agent 组成，核心理念是“标准 Markdown 文件树 + 按需唤起的 Linux Shell 沙盒”。

系统采用极简的**“单共享 Worker + 全局 D1 + 共享 R2 + 单空间单 Durable Object（`SpaceDO`）”**架构。每个知识空间对应一个独立的 `SpaceDO`：它基于 Cloudflare Agents SDK 的薄壳基类 `AIChatAgent`（`@cloudflare/ai-chat`）与标准 **Vercel AI SDK** 运行，在同一进程与同一份本地 SQLite 内统一承载文档资产、对话历史、自研知识库上下文压缩器，以及按需唤起的 64 MiB `unkernel` 微型 Linux 沙盒——零跨 DO RPC、同库 ACID 事务、全程按需计费并在闲置或等待审批时自动休眠。

---

## 1. 产品定位与架构目标

UnDoc 面向个人知识库的日常记录、归档整理、跨库检索、数据分析与文档排版输出。整套架构围绕六个核心约束设计：

- **100% Cloudflare 全家桶闭环**：静态托管、路由鉴权、全局关系库、单空间文档与会话库、对象存储、异步 Agent 运行时与 Linux 沙盒全部收口在单一 Cloudflare 账号内，无外部服务器或容器集群运维。
- **标准 Markdown 与数据自主权**：底层始终为标准 Markdown、CSV、JSON 与纯文本文件树，不引入私有块模型或扩展语法，随时可导出或接入标准工具链。
- **单空间单 DO 极简隔离**：每个知识空间独立绑定一个 `SpaceDO`，独享 128 MiB 内存与最高 10 GB 本地 SQLite。多用户、多空间天然水平隔离；空间内部零跨 DO RPC，文件读写、草稿合并与对话记录全部在进程内直调。
- **轻量可控的 Agent 大脑 + 自研上下文压缩**：直接以 `AIChatAgent` 处理通信、落盘与恢复，将多步工具循环、模型路由与针对知识库定制的上下文压缩器 100% 留在业务代码中，无黑盒框架锁定。
- **关网页不断连、崩溃可续跑**：流式 chunk 实时缓冲落盘到 `SpaceDO` SQLite，浏览器关闭不取消服务端 Turn；重连自动补帧，遇节点驱逐或上游 429/5xx 限流时由 `runFiber()` 保留已生成内容并退避续跑。
- **先暂存，完成后原子保存**　内置 Agent 的写操作落入 `staging_files`，任务正常结束后默认自动保存。手动模式下，`SpaceDO` 可在等待审阅时休眠。

---

## 2. 系统整体多租户拓扑（单空间单 DO）

全平台仅需维护一套共享 Worker 部署。每当用户新建一个知识空间，系统仅在全局 D1 写入一条元数据记录，并在首次访问时按 `space_id` 懒加载对应的 `SpaceDO`；若未来出现跨全库的超长批处理任务，可由 `SpaceDO` 按需派发给 Cloudflare Workflows（`AgentWorkflow`）。

```mermaid
flowchart TB
    subgraph Client["浏览器客户端 (undoc.sh Web App)"]
        Editor["左栏目录树 + 中栏 Markdown 编辑器 / Diff 审阅"]
        Sidebar["右栏侧边栏 Agent (useAgentChat / 进度 / 审批操作)"]
    end

    subgraph Platform["Cloudflare 全局平台层 (单一部署)"]
        Assets["Cloudflare Static Assets\n(前端静态资源托管)"]
        Worker["共享 Cloudflare Worker\n(路由 / 鉴权 / 权限校验 / 附件签名)"]
        D1[("全局 Cloudflare D1\n(用户 / 空间索引 / 权限 / 套餐)")]
        R2[("共享 Cloudflare R2\n(按 space_id 前缀隔离附件\n+ 公共只读 Linux 工具链)")]
        Workflow["Cloudflare Workflows (可选扩展)\nAgentWorkflow 承接跨全库超长批处理"]
    end

    subgraph Spaces["多空间水平隔离层 (每个 space_id 独立 1 个 SpaceDO)"]
        S1["SpaceDO #1 (专属 128 MiB)\nAIChatAgent + AI SDK + 自研压缩\n本地 SQLite (文档 + 对话) + 按需 unkernel"]
        S2["SpaceDO #2 (专属 128 MiB)\n空闲自动休眠 ($0 计算费)"]
        SN["SpaceDO #N (按需懒创建)"]
    end

    LLM["外部大模型 API / Cloudflare AI Gateway"]

    Client -- "静态资源加载" --> Assets
    Editor -- "文档 WebSocket Hibernation\n(经 Worker 鉴权转发)" --> Worker
    Sidebar -- "对话流 / 断线补帧 / 审批回复\n(经 Worker 鉴权转发)" --> Worker

    Worker -- "鉴权与空间权限查询" --> D1
    Worker -- "按 space_id 路由至目标空间" --> S1
    Worker -. "按 space_id 路由" .-> S2

    S1 -- "模型推理请求" --> LLM
    S1 -. "读写空间附件 / 只读拉取工具链" .-> R2
    S1 -. "可选: 派发超长批处理任务" .-> Workflow
```

各组件边界如下：

| 层级组件 | 核心职责 | 隔离与成本特征 |
| --- | --- | --- |
| **Static Assets** | 托管 `undoc.sh` 前端单页应用（目录树、Markdown 编辑器、Diff 审阅面板与侧边栏）。 | 全球静态分发，免费且不计入 Worker 请求数。 |
| **共享 Worker** | 统一登录鉴权、查 D1 校验空间访问权限、分发 HTTP/WebSocket 请求至目标 `SpaceDO`、代理或签发 R2 附件访问。 | 无状态横向扩展，全平台只需部署维护一套代码。 |
| **全局 D1 数据库** | 仅存极轻量的全局业务元数据（用户、空间目录、成员与分享权限、会话凭据）。 | 单库上限 10 GB，支持免费全球只读副本与 30 天时间点恢复（Time Travel），不存文档正文。 |
| **`SpaceDO`（每空间 1 个）** | 继承 `AIChatAgent`，统一承载该空间的文档树、FTS5 索引、草稿覆盖层、历史快照、完整对话流、自研上下文压缩器，以及按需拉起的 64 MiB `unkernel` 沙盒。 | 独享 128 MiB 内存与最高 10 GB SQLite；零跨 DO RPC，闲置与等待审批期间自动休眠停费。 |
| **共享 R2 存储** | 存放各空间图片、上传文件与导出成品 PDF，以及全平台共享的只读静态 Linux 工具链包。 | 附件按 `spaces/{space_id}/` 前缀逻辑隔离，零出站流量费。 |
| **Cloudflare Workflows（可选）** | 预留扩展层。当未来出现动辄数十分钟的跨全库批处理任务时，由 `SpaceDO` 按需触发 `AgentWorkflow` 步级执行。 | V1 阶段无需启用，零额外复杂度，后续平滑接入。 |

---

## 3. 单空间 `SpaceDO` 内部结构与内存预算

在一个 `SpaceDO` 内部，Agent 推理层与文档/沙盒层通过进程内异步串行队列直接协作，共享同一份本地 SQLite 数据库。

```mermaid
flowchart LR
    subgraph SpaceDO["SpaceDO (单空间专属 128 MiB · 继承 AIChatAgent)"]
        subgraph ConnLayer["双通道 WebSocket Hibernation"]
            ChatWS["侧边栏会话流\n(断线自动补帧 / 多标签同步)"]
            DocWS["编辑器文档同步\n(多端实时状态推送)"]
        end

        subgraph AgentLayer["Agent 编排层 (~几 MiB)"]
            Fiber["runFiber() 恢复引擎\n(流式保活 / 驱逐与 429·5xx 续跑)"]
            Compactor["自研知识库上下文压缩器\n(旧 read/bash 输出折叠为路径+摘要\n始终钉死目标与 staging 变更清单)"]
            AISDK["Vercel AI SDK 工具循环\n(streamText 多步调用 / needsApproval)"]
            Fiber --- AISDK
            Compactor -- "精炼模型上下文" --> AISDK
        end

        Mutex["单空间文件操作串行队列\n(防止并发写冲突与 JSPI 调度冲突)"]

        subgraph ExecLayer["两级工具执行层 (进程内直调，零 RPC)"]
            FastPath["极速宿主 JS 路径 (~1-2 ms)\n目录 / FTS5 检索 / 单篇读写\nDiff 生成 / 乐观锁合并 / 回滚"]
            SandboxPath["按需 Linux 沙盒路径 (冷启 20-80 ms)\n仅在 run_bash 触发时唤起"]

            subgraph Guest["unkernel Wasm 实例 (单核 / 无 JIT / 64 MiB)"]
                Kernel["精简 Linux 7.x 内核 (arch/wasm)"]
                Emu["kwemu aarch64 解释器"]
                Kernel --- Emu
            end

            subgraph VFS["9p over vsock 桥接 (cache=none)"]
                WorkMount["/workspace 挂载点\n读: staging 优先回退 files\n写: 默认落入 staging_files"]
                OptMount["/opt 挂载点 (只读)\n有界 LRU 缓存 (8-16 MiB)"]
            end

            SandboxPath --> Guest
            Guest <--> WorkMount
            Guest <--> OptMount
        end

        SQL[("SpaceDO 本地 SQLite (同库事务)\n文档域: files / files_fts / staging_files / commits / blobs\n会话域: chat_messages / stream_chunks / context_summaries")]

        ChatWS <--> AISDK
        AISDK -- "进程内直调快慢工具" --> Mutex
        DocWS -- "人类保存与审阅" --> Mutex
        Mutex --> FastPath
        Mutex --> SandboxPath

        SQL -- "完整历史" --> Compactor
        AISDK -- "消息与 chunk 缓冲" --> SQL
        FastPath <--> SQL
        WorkMount <--> SQL
        FastPath --> DocWS
    end

    R2[("Cloudflare R2\nshared/toolchain 只读包\nspaces/{space_id}/assets")]
    OptMount -. "首次按需分块拉取" .-> R2
```

### 128 MiB 内存分账与故障边界

- **静态内存预算宽裕**：`unkernel` 线性内存固定 **64 MiB**，R2 只读 `/opt` 工具链有界 LRU 缓存锁死在 **8 至 16 MiB**，`AIChatAgent` + Vercel AI SDK + 压缩器仅占 **数 MiB**；常规热态占用约 **75 至 85 MiB**，距离 128 MiB 红线保留 40+ MiB 安全缓冲。
- **极端 OOM 兜底与未来拆分路径**：若某次异常脚本在 `unkernel` 内撞爆 128 MiB 导致 `SpaceDO` 触发 OOM 重启，正式文档与历史草稿均已实时落盘 SQLite 不会丢失，且 `AIChatAgent` 的 `runFiber()` 会在重启后自动恢复中断的对话流；如果未来产品出现高频重脚本需求，可将 `unkernel` 抽离为独立的无状态/独立 `SandboxDO`，其余表结构与工具契约无需变动。

---

## 4. 异步 Agent Turn、按需沙盒与保存时序

`AIChatAgent` 在断线后继续执行任务。服务端在接收新消息时固定发起人身份和保存策略，已有待审草稿仍按手动模式处理。

```mermaid
sequenceDiagram
    actor User as 用户 (undoc.sh)
    participant Worker as 共享 Worker
    participant Space as SpaceDO (AIChatAgent + SQLite)
    participant LLM as 外部 LLM API
    participant VM as unkernel (SpaceDO 内按需唤起)

    User->>Worker: 通过 useAgentChat 提交整理/分析/排版指令
    Worker->>Space: 鉴权后经 WebSocket Hibernation 送达
    Space->>Space: 消息落盘 SQLite 并启动持久任务
    Note over User,Space: 此后用户可关闭网页或断网<br/>默认不取消服务端 Turn，所有 chunk 实时缓冲落盘

    Space->>Space: 自研压缩器从 SQLite 组装精炼模型上下文
    Space->>LLM: Vercel AI SDK streamText 发起推理 (推流+缓冲)
    LLM-->>Space: 调用快工具 (search_docs / read_file)
    Space->>Space: 进程内直查 SQLite FTS5 与 files (~1-2 ms，不启 VM)

    Space->>Space: 步间上下文裁剪 (折叠过期大段读入)
    Space->>LLM: 回传结果，继续推理
    LLM-->>Space: 调用深度工具 run_bash (批量重构 / Typst 排版)
    Space->>VM: 若未启动则冷启 unkernel (20-80 ms)，挂 9p cache=none
    activate VM
    VM->>Space: 通过 9p 读取 /workspace 与只读 /opt，写入落入 staging_files
    VM-->>Space: 返回 stdout / stderr 与草稿变更清单
    deactivate VM

    Space->>LLM: 回传执行结果
    alt 默认自动保存
        opt 指定版本摘要
            LLM-->>Space: 调用 commit_staging 记录摘要
        end
        LLM-->>Space: 正常结束本轮生成
        Space->>Space: 冻结变更，复查会话及编辑权限，检查取消状态
    else AI_REQUIRE_APPROVAL=true
        LLM-->>Space: 调用 commit_staging 请求审阅
        Space->>Space: 冻结变更并持久化审批请求
        Space-->>User: 展示待审批卡片，支持重连恢复
        User->>Worker: 审阅差异并选择批准的文件
        Worker->>Space: 投递 tool approval 响应
    end
    Note over Space: 仅成功且有权保存的变更进入下列步骤
    Space->>Space: 校验 base_version 乐观锁，单事务将 staging 合入 files 并记 commit
    Space-->>User: 经文档 WebSocket 同步更新至所有在线设备
    Space-->>User: 通过对话报告保存结果
```

---

## 5. 两层数据模型与存储边界

系统的结构化数据仅分布在两类 SQLite 存储域中：全局 D1 管理账号与空间索引，每个 `SpaceDO` 的本地 SQLite 在同库内按“文档资产域”与“会话压缩域”清晰分表。

```mermaid
erDiagram
    USERS ||--o{ SPACES : owns
    USERS ||--o{ SPACE_MEMBERS : joins
    SPACES ||--o{ SPACE_MEMBERS : grants

    USERS {
        string user_id PK "全局 D1"
        string email
        string plan_tier
        datetime created_at
    }

    SPACES {
        string space_id PK "全局 D1 · 绑定 1 个 SpaceDO"
        string owner_id FK
        string name
        datetime created_at
    }

    SPACE_MEMBERS {
        string space_id FK "全局 D1"
        string user_id FK
        string role "owner / editor / viewer"
    }

    CHAT_MESSAGES ||--o{ STREAM_CHUNKS : buffered_by
    CHAT_MESSAGES ||--o| CONTEXT_SUMMARIES : compacted_into

    CHAT_MESSAGES {
        string message_id PK "SpaceDO SQLite (会话域)"
        string session_id "支持多会话切换"
        string role "user / assistant / tool"
        blob parts_json "含审批状态与自定义 data parts"
        int created_at
    }

    STREAM_CHUNKS {
        string stream_id PK "SpaceDO SQLite (会话域)"
        string message_id FK
        int seq "chunk 序号用于断线补帧"
        blob chunk_payload
    }

    CONTEXT_SUMMARIES {
        string summary_id PK "SpaceDO SQLite (自研压缩)"
        string session_id
        string through_message_id FK "已压缩截止消息锚点"
        string summary_text "知识库定制结构化摘要"
        int token_estimate
    }

    FILES ||--o| STAGING_FILES : overlaid_by
    FILES ||--o| FILES_FTS : indexed_in
    COMMITS ||--o{ BLOBS : references

    FILES {
        string path PK "SpaceDO SQLite (文档域)"
        string type "file 或 dir"
        int mode "POSIX 权限位"
        blob content "UTF-8 文本或轻量数据"
        int version "乐观锁版本号"
        int mtime_ms
    }

    STAGING_FILES {
        string path PK "SpaceDO SQLite (文档域)"
        blob content "Agent 草稿修改内容"
        int base_version "修改时的基线版本"
        bool deleted "是否标记删除"
        string run_id "关联任务批次"
    }

    FILES_FTS {
        string path "SpaceDO SQLite (文档域)"
        string plain_text "SQLite FTS5 全文倒排索引"
    }

    COMMITS {
        string commit_id PK "SpaceDO SQLite (文档域)"
        string parent_id
        string author "human 或 agent"
        string summary
        string manifest_json "路径到 sha256 映射"
        int created_at
    }

    BLOBS {
        string sha256 PK "SpaceDO SQLite (文档域)"
        blob content "内容寻址去重正文"
    }
```

### 存储分流与空间清理规则

- **附件与大文件分流**：`SpaceDO` 的 SQLite 仅存轻量纯文本与结构化文件（Markdown、CSV、JSON、YAML）以及对话记录。图片、用户上传的原始 PDF、以及 Agent 经 `typst` 编译产出的成品 PDF 统一存入 R2 的 `spaces/{space_id}/assets/` 路径，正文只留标准链接。
- **空间销毁闭环**：当用户删除某个知识空间时，共享 Worker 仅需三步即可彻底回收资源——删除 D1 中的 `SPACES` 与 `SPACE_MEMBERS` 记录、清空 R2 对应 `spaces/{space_id}/` 前缀下全部对象、触发该空间唯一 `SpaceDO` 的全量存储清空。

---

## 6. 关键架构决策记录（ADR）

### ADR-01：采用“单共享 Worker + 单空间单 DO（`SpaceDO`）”而非独立 Worker 或双 DO 拆分
- **决策**：全平台只部署一套共享 Worker；每个空间绑定唯一一个 `SpaceDO`，在同一进程和同一份本地 SQLite 内承载文档、会话与按需 `unkernel`。
- **理由**：在放弃具有不可回滚表迁移风险的实验性 Harness 后，拆双 DO 的核心顾虑已不复存在。合为单 DO 后彻底消除跨 DO Workers RPC、支持同库 ACID 事务、简化空间清理逻辑，且在执行 `run_bash` 时仅计 1 个 DO（128 MB）而非 2 个 DO（256 MB）的活跃时长费用；同时内存预算（约 75–85 MiB / 128 MiB）仍有充足余量，未来真有重隔离诉求时再单独抽离 `SandboxDO` 即可。

### ADR-02：采用 `AIChatAgent` + Vercel AI SDK，自研核心循环而非采用黑盒 Harness
- **决策**：`SpaceDO` 直接继承 `@cloudflare/ai-chat` 的 `AIChatAgent`，内部用标准 **Vercel AI SDK** 编写多步工具循环，所有工具进程内直调本地文档与沙盒服务；保留未来通过 `runWorkflow()` 接入 `AgentWorkflow` 的扩展口。
- **理由**：UnDoc 的核心是一个简洁的文档 + Shell Agent。`AIChatAgent` 原生提供 SQLite 大消息分片持久化、关网页继续跑与断线补帧、`runFiber()` 节点驱逐与 429/5xx 退避恢复、以及 `needsApproval` 免超时人工审批；在此薄壳之上自己编写循环，既无框架黑盒与升级锁定，又能自由切换任意大模型供应商。

### ADR-03：自研知识库专用上下文压缩器，存储与推理上下文彻底解耦
- **决策**：`SpaceDO` SQLite 保留全量原始消息供 UI 完整回看；在每次 LLM 推理及多步循环的步间准备阶段，运行自研上下文压缩器构造精炼输入，并将周期性摘要落盘至 `CONTEXT_SUMMARIES`。
- **理由**：知识库 Agent 的上下文膨胀主要来自重复读取大篇幅 Markdown 与 `run_bash` 输出。自研压缩器可按领域规则精准裁剪：保留最近 1 至 2 步原始工具输出，将更早的 `read_file` / `run_bash` 结果折叠为“文件路径 + 关键结论摘要”，并把当前 `staging_files` 变更清单与原始任务目标钉在上下文头部，Token 效率与长程遵循度显著优于通用框架的机械截断。

### ADR-04：数据库采用全 Cloudflare 原生方案（全局 D1 + `SpaceDO` 内置 SQLite + R2）
- **决策**：全局账号与空间目录采用 Cloudflare D1，单空间文档、版本历史与对话压缩全部采用 `SpaceDO` 内置 SQLite，大文件与工具链采用 R2。暂不引入外部 Postgres 或向量数据库。
- **理由**：D1 负责极低频写入的全局元数据，高频文档与会话读写天然按空间水平分片到各 `SpaceDO` SQLite 中；原生 Binding 零连接池管理成本，全套服务收口在同一张 $5/月 账单内。

### ADR-05：坚持标准 Markdown，不引入私有文档语法
- **决策**：知识库正文严格采用标准 Markdown，表格型业务数据以独立 `.csv` / `.json` 文件存于同一文件树，不做私有嵌入式渲染语法。
- **理由**：确保文档可直接被 UNIX 文本工具、Git、本地 Markdown 编辑器及各类大模型无损读取与处理，消除用户的数据锁定顾虑。

### ADR-06：两级工具箱设计（快路径直连 SQLite，慢路径按需唤起 `unkernel`）
- **决策**：`SpaceDO` 内的工具按职责分流：目录查看、FTS5 全文检索、单篇读写与精确局部编辑直走宿主 JS（~1–2 ms，不启 VM）；批量正则整理、脚本统计、格式转换与 PDF 排版走 `run_bash` 按需唤起 `unkernel`（20–80 ms）。
- **理由**：80% 以上的高频日常操作完全跳过虚拟机启动，兼顾极致响应速度与 64 MiB 沙盒预算。

### ADR-07　所有 Agent 写操作经过 `staging_files` 覆盖层，按服务端策略保存

宿主写工具和 `unkernel` 成功执行后产生的文件变更都进入本轮暂存区。读操作优先读取本轮变更，再回退到正式文档。默认模式在任务成功结束时将整批变更写入一个历史版本。工具失败、停止生成或版本冲突会阻止保存，避免留下部分修改。

手动模式保留 AI SDK 工具审批、逐篇选择和拒绝能力。用户可在任一模式下恢复历史版本。独立的 MCP 提案仅允许空间所有者审阅和决定。

### ADR-08：并发写冲突与 9p 缓存一致性治理
- **决策**：`SpaceDO` 内置单空间文件操作异步串行队列；写回与草稿合并执行基于 `version` 的乐观锁（CAS）校验；`unkernel` 挂载 `/workspace` 时显式设置 9p 为无缓存模式（`cache=none`）。
- **理由**：串行队列同时消除并发写冲突并满足 `workerd` 下 JSPI 必须由单请求上下文驱动的要求；乐观锁避免人类编辑与 Agent 合并之间出现更新丢失；关闭 9p 缓存消除默认 1 秒 `metatimeout` 导致的热态虚拟机脏读。

### ADR-09：精简 `unkernel` 与静态工具链选型，划清 64 MiB 能力边界
- **决策**：编译关闭 SMP 与 JIT（`KW_SMP=0`、`KWEMU_JIT=0`）并裁去块设备、音视频与桌面驱动的精简 `unkernel.wasm`；R2 只读 `/opt` 工具链精选轻量静态 `aarch64-linux-musl` 二进制（`rg`、`jq`、`awk`、`sed`、`sqlite3`、`qjs`、`micropython`、`tcc`、`typst`、`diff`），并通过有界 LRU 缓存（8–16 MiB）按需分块加载。
- **理由**：单核无 JIT 解释器与 64 MiB guest RAM 足以在数百毫秒内稳定跑通文本管道、轻量脚本与 Typst 排版，但明确不承接 `gcc`/`clang` 重优化、`go build`、`cargo build`、`npm install` 或重型 OCR/机器学习任务。若未来需要重型算力，可在工具路由层直接扩展外部容器后端，无需改动现有底座。

### ADR-10：WebSocket 强制采用 Hibernation API，V1 聚焦单人多端
- **决策**：`SpaceDO` 面向前端的对话与文档长连接一律使用 WebSocket Hibernation API；V1 版本面向单人多设备（桌面端与移动端），采用版本号乐观锁与增量推送，暂不引入多人实时 CRDT（如 Yjs）。
- **理由**：防止用户长时间挂着网页标签页阻塞 DO 休眠而消耗 Duration 额度；聚焦单人多端大幅降低初期协同状态复杂度，且未来在 `SpaceDO` 中平滑叠加 Yjs 层时无需改动文件树与 9p 契约。

---

## 7. 成本模型与分阶段演进路线

### 成本特征与控费红线

- **起步方案**：免费版 Worker 单次调用 10 ms CPU 上限无法完成 `unkernel` 启动，且 `SpaceDO`、D1 与 R2 组合直接使用 **Workers Paid 方案（$5 / 月起）** 即可覆盖全部起步需求。
- **额度宽裕度**：Paid 方案每月自带 1,000 万次 Worker 请求、3,000 万 CPU ms、D1 250 亿读行/5,000 万写行/5 GB 存储、100 万次 DO 请求、400,000 GB-s DO 时长（约 868 小时活跃时长）、5 GB DO SQLite 存储与 10 GB R2 免费存储且零出站流量费。
- **核心控费红线**：所有长连接必须走 WebSocket Hibernation；审批等待必须走 `needsApproval` 挂起释放调用；`run_bash` 必须设置硬性执行超时与输出大小截断，并将 `abortSignal` 透传给推理流与工具执行，避免用户点“停止”或脚本死循环继续消耗算力与 Token。

### 分阶段实施路线

1. **第一阶段（UnDoc 核心知识库 + 快速工具与自研压缩）**：在 `undoc.sh` 上线前端 Markdown 编辑器与 Diff 审阅界面、共享 Worker、全局 D1、以及每空间一个 `SpaceDO`（`AIChatAgent` + Vercel AI SDK + 自研上下文压缩器 + SQLite 文件树/FTS5/`staging_files`/版本历史 + R2 附件）。先仅接入极速 JS 工具，最快投入日常使用。
2. **第二阶段（在 `SpaceDO` 内接入 `unkernel`）**：完成单核无 JIT 精简内核构建，通过 `cache=none` 的 9p 挂载第一阶段已就绪的 `files`/`staging_files` 视图，接入 R2 有界 LRU `/opt` 工具链，并追加 `run_bash` 工具，正式兑现 `undoc.sh` 的 Shell 能力。
3. **第三阶段（开放生态、长任务与按需拆分）**：按需启用 `AgentWorkflow` 承接跨全库超长批处理任务；在共享 Worker 上增加 Streamable HTTP MCP 门面（供外部 AI 客户端安全读写个人知识库），并补充 Git Smart HTTP 同步或定期 R2/GitHub 归档备份；仅当未来出现高频重型沙盒隔离需求时，再将 `unkernel` 拆为独立 `SandboxDO`。
