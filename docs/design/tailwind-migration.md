# Tailwind v4 上线前的本地验收

2026-12-20，上海。原型见 [UnDoc UI](undoc-ui-prototype.html)，选型时的 [A/B/C 数据和判定方法](markdown-render-performance.md) 仍保留。这里 A 是 `df4cf7e`，B 是迁移后的实际前端。旧报告的 B 仅替换了 8 个容器，不能与本次数字直接拼接。

## 维护界面

- [Vite](../../vite.config.ts) 使用 `@tailwindcss/vite`。[theme.css](../../src/web/theme.css) 只引入 theme 和 utilities，关闭自动扫描，显式读取同目录 TSX 与 [classes.ts](../../src/web/classes.ts)。新增目录或样式常量文件时追加 `@source`，状态映射写完整类名。没有 Preflight、Typography、浏览器编译器或运行时 Markdown 遍历。
- [共享控件](../../src/web/ui.tsx) 管理图标按钮、表单、弹窗、加载和报错。[base.css](../../src/web/base.css) 只保留基础元素、焦点、选区与隐藏行为。[prose.css](../../src/web/prose.css) 保留 GFM、代码块、表格、链接、正文与聊天排版，[editor.css](../../src/web/editor.css) 专管 CodeMirror 内部元素。文档保留原来的最大宽度和字号，抽屉按 1000 px 断点切换，文档栏以 600 / 420 px 容器查询折叠。
- 登录、注册、首次建空间、侧栏和设置共用 [外观选择器](../../src/web/Appearance.tsx)。同源 [启动脚本](../../public/appearance.js) 先读取并校验 `localStorage['undoc:appearance']`，失效或受限默认烧橙浅色。同一浏览器配置下的同源账号共享该选择，登出后保留。语言仍按原来的访客与账号规则处理。
- [外观状态](../../src/web/appearanceStore.ts) 以 `data-theme` 和 `data-mode` 应用配色和实际明暗，`data-preference` 记录是否跟随系统。原生控件、主题色、图标和编辑器高亮随变量更新。只有外观控件和编辑器订阅，编辑器仅在实际明暗变化时更新主题扩展。新增配色需同时更新变量、启动白名单、TS 类型、双语名称和选择器。站点图标使用静态默认色。

## 长文对照

[第一批逐轮数据](benchmarks/migration-1.json) · [第二批逐轮数据](benchmarks/migration-2.json) · [第三批逐轮数据](benchmarks/migration-3.json) · [重算统计](benchmarks/summary.mjs)

**长文首次预览的慢样本值得跟踪。** 72 轮合并后，首次预览中位数从 116.65 到 116.50 ms，p90 从 135.00 到 143.00 ms。三批的 p90 增幅依次为 11.4、7.8、6.1 ms。返回预览中位数从 105.15 到 100.45 ms，助手追加从 91.40 到 92.50 ms。按原文整批判据，关键动作没有连续两批同时超过 5% 和 2 ms 的中位数增幅，p90 也未连续增加一帧。不能据此保证无回退。

每项为触发操作到下一帧的中位数 / p90，单位 ms。三批共 72 个配对轮次，每个单元格 24 次。

| 内容与动作 | 第一批 A | 第一批 B | 第二批 A | 第二批 B | 第三批 A | 第三批 B |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 普通 · 首次 | 25.55 / 38.30 | 23.10 / 35.20 | 26.80 / 34.90 | 24.20 / 36.30 | 24.75 / 35.10 | 25.35 / 35.60 |
| 普通 · 返回 | 21.10 / 26.70 | 20.85 / 24.30 | 21.65 / 27.40 | 21.55 / 28.10 | 22.25 / 24.20 | 20.55 / 27.00 |
| 普通 · 助手追加 | 19.70 / 25.50 | 19.45 / 21.40 | 20.20 / 25.40 | 17.80 / 20.20 | 19.30 / 24.50 | 18.90 / 25.20 |
| 普通 · 换色 | 16.70 / 16.80 | 16.70 / 17.00 | 16.70 / 16.90 | 16.70 / 16.80 | 16.70 / 16.90 | 16.70 / 16.90 |
| 长文 · 首次 | 120.20 / 134.40 | 111.65 / 145.80 | 117.65 / 135.00 | 121.15 / 142.80 | 115.00 / 136.90 | 117.35 / 143.00 |
| 长文 · 返回 | 108.55 / 131.60 | 98.10 / 128.60 | 101.40 / 132.30 | 102.20 / 130.00 | 106.10 / 128.20 | 99.85 / 120.70 |
| 长文 · 助手追加 | 96.85 / 117.60 | 96.60 / 109.30 | 92.75 / 106.20 | 90.10 / 112.70 | 82.20 / 108.30 | 86.30 / 102.00 |
| 长文 · 换色 | 28.85 / 29.90 | 16.80 / 18.80 | 28.40 / 29.50 | 16.90 / 18.20 | 28.20 / 30.30 | 16.90 / 18.20 |

- **按首次文档顺序拆分。** 事后取每轮第一个尺寸恰好为长文的样本（每批 8 对，合计 24 对），首次预览中位数 A 130.30、B 136.95 ms，p90 分别为 138.10、158.40 ms。三个批次该子组中位数均变慢。解析及树转换中位数 82.25 → 84.15 ms，布局 14.28 → 17.36 ms，样式重算 9.58 → 7.46 ms，各项有重叠。长文排第二、第三时中位数分别从 113.70 到 104.75、111.85 到 106.75 ms。这是已加载编辑器后的首次预览，未计首屏导航。额外尝试在临时页面仅给预览设置 `contain: strict`，进程中断前完成 17 轮，未消除该现象，未纳入正式数据或产品。首篇长文仍有回退风险。
- **诊断性跟踪。** 在相同生产夹具上，单独按 ABBA 三次循环，每次重新导航并直接初始化长文，在首次挂载前后用 CDP Tracing 记录 devtools.timeline、v8 和 blink.user_timing。6 次 B 的计时窗口内各有一次超过 0.5 ms 的 MajorGC（8.2、7.0、7.6、8.5、5.9、4.1 ms），6 次 A 均未观察到。另在临时页面分别去掉启动脚本、去掉 CSS 注册属性或为 B 新建标签页，仍能观察到 MajorGC。跟踪开销、堆状态与调度会影响时机，尚不能确定因果。没有通过延迟显示、跳过节点、预解析或强制 GC 来改变结果。
- **误差。** 三批长文首次预览同轮差值的中位数及配对重抽区间分别为 −0.85 [−20.50, 9.00]、7.10 [−5.50, 11.10]、1.20 [−7.50, 15.10] ms，均跨零。逐批统计由下方脚本重算。合并统计直接汇集 72 个值，p90 取排序第 65 项。各组滚动间隔 p95 均为 16.90 ms，未出现超过 25 ms 的间隔。

[构建器](benchmarks/build.mjs) 在临时目录用 git archive 读取基线，B 读取当前工作区，均使用本仓库已安装的同版依赖。使用实际 Workspace、Sidebar、Editor、Assistant、I18n 和 Markdown。文档、会话和 [SDK 消息源](benchmarks/reply.tsx) 由内存替代，保留真实助手的消息渲染与跟随滚动。相同 [语料](benchmarks/fixture.tsx) 和计时探针，每批独立启动 Chromium，预热 3 轮，再按 AB / BA 轮换 24 轮，尺寸顺序也轮换。每批 720 个动作，含短文与额外的保留预览对照。第一批 B 为 `c23596a`，第二批为 `dfb3642`，第三批为 `d520c06`。第一批到第二批仅增加设置按钮的无障碍名称和改动空白，第三批前端相同。前两批期间并行做了浏览器验收，第三批已关闭本地服务及验收浏览器。前两批共用的外层命令最终返回 143，两批均已输出第 24 轮并清理临时项目。重新读取逐轮数据校验轮数、顺序、动作、计数和滚动记录，未缺样。

- 59,315 字节长文共 3,422 个元素，桌面正文 770 × 54,301 px。每轮断言正文尺寸、元素数、横向溢出和解析次数。正常挂载、返回和追加各一次解析，换色和保留预览为零次。应用仍按原有逻辑卸载预览，保留树只用于基准。
- 1440、390、320 px 浅深色短文检查列表、任务框、表格、代码滚动、模拟剪贴板、内外链及正文 HTML（忽略共享复制按钮的 class）。新配色和控件尺寸有意变化，分别记录截图与样式散列。第三批还逐项核对文章及助手正文元素的尺寸和排版，复制按钮除外。
- Node 26.13.0，Linux i9-12900KS 限定 6 核，Playwright Core 1.57.0、无头 Chromium 143，1440 × 900。从操作开始到下一次 rAF 的间隔仅近似可见更新，受共享主机负载、GC 和刷新率影响。未计网络、冷启动、实际屏幕呈现、真机软键盘、持续流式输入或图片解码。换色仅切根属性，A 使用旧实验暗色覆盖，B 使用产品色表，均未计偏好存储与编辑器重新配置。

## 复测步骤

仓库须含基线提交、git 和 tar。以 pnpm 安装锁定依赖。临时工具目录可换成已有 Playwright Core 的 node_modules。原 A/B/C 实验需用 `df4cf7e` 对应的脚本与源码。

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm build
lab="$(mktemp -d)"
pnpm --dir "$lab" add playwright-core@1.57.0
export BENCH_DEPS="$lab/node_modules"
node "$BENCH_DEPS/playwright-core/cli.js" install chromium --only-shell
bench=docs/design/benchmarks
node "$bench/summary.mjs"
node "$bench/summary.mjs" "$bench/migration-1.json"
node "$bench/summary.mjs" "$bench/migration-2.json"
node "$bench/summary.mjs" "$bench/migration-3.json"
node "$bench/run.mjs" "$lab/new.json" 24
node "$bench/summary.mjs" "$lab/new.json"
```

本次计时另加 `taskset -c 4,6,8,10,12,14`，其他机器按实际处理器调整。请在干净工作区运行，记录的 revision 取 HEAD。

## 本地生产包验证

[浏览器脚本](../../tests/appearance.local.mjs) 使用上面的 dist，与本地 Wrangler、临时 D1、真实 WebSocket 和 [回环模型](../../tests/acceptance/provider.mjs) 配合。仅在独立测试环境执行，会创建临时账号、空间与文档。在仓库根目录分别启动以下两个进程，保持运行直至测试结束。

```sh
node --input-type=module -e "import {fixture} from './tests/acceptance/provider.mjs'; fixture().server.listen(19434,'127.0.0.1')"
```

```sh
state="$(mktemp -d)"
pnpm exec wrangler d1 migrations apply DB --local --persist-to "$state"
pnpm exec wrangler dev --local --persist-to "$state" --port 18432 --inspector-port 19432 \
  --var AI_MODEL:test --var AI_REQUIRE_APPROVAL:true \
  --var AI_BASE_URL:http://127.0.0.1:19434/v1 --var AI_API_KEY:unused
```

在已设置 BENCH_DEPS 的终端执行。可选用 SHOTS 指向现有临时目录保存截图。

```sh
TEST_PORT=18432 node tests/appearance.local.mjs
TOUCH=1 TEST_PORT=18432 node tests/appearance.local.mjs
```

实测覆盖 320、390、760、1000、1001、1440 px。检查注册、登录、创建空间、编辑保存、换肤后选区和撤销、预览与复制、语言切换、成员、搜索、历史、助手提问、手机审阅与合并、抽屉焦点、重新登录和禁用存储。另检查控制台错误和主要可见容器溢出。触摸模式使用 Chromium 模拟，未验证真机、Safari、Firefox、读屏器和真实模型。
