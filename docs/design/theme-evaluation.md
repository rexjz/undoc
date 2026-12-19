# UnDoc 多主题评估 · 烧橙与峡湾

> 本文记录迁移前的评估。当前实现、生产包验证和新版基准见 [Tailwind 迁移验收](tailwind-migration.md)。如需复现本文实验，请使用提交 `df4cf7e` 的源码及脚本。

2026-12-20（上海） · 代码基线 `bd4a73f` · [交互原型](undoc-ui-prototype.html) · [体验指南](undoc-ui-proposal.md) · [浅色](workspace-desktop.png) / [深色](workspace-dark.png) / [峡湾](workspace-fjord-dark.png)

**建议现在选 A，保留 CSS，先抽出语义变量。** 同一组助手组件用三种方法都能在运行时换肤。加入第三套配色时，每种方法都只追加两组变量，组件改动为零。Tailwind v4 的价值在统一组件的写法和状态组合。当前项目更直接的问题是 67 条普通声明仍有颜色字面量，另有外置 SVG、CodeMirror 高亮、账号偏好和首屏恢复需要单独处理。先解决这些，保留以后接入 Tailwind 的接口。

## 三条路线用同一把尺子

下表的成本和风险是基于现有代码的判断。构建实测另列。三条路线都假设同一份配色表、同一套可访问性要求、同一套 Profile 和编辑器方案。

| 标准 | A · CSS + 语义变量 | B · 增量 Tailwind v4 | C · 界面全面迁移 Tailwind v4 |
| --- | --- | --- | --- |
| 首次改动 | 两张样式表按语义归并，保留现有类和断点 | A 的配色表，加 Vite 插件、扫描范围、层顺序、组件边界，先迁新组件 | 与 B 相同的基础设施，再核查全部 12 个 TSX 文件，逐步删旧规则 |
| 加配色及模式 | 补浅、深变量，注册可选值和名称 | 映射稳定时同 A，无需新工具类 | 同 A。若在 JSX 逐色铺开 `dark:` 或每套主题写分支，维护量随组件数增加 |
| 状态和维护 | 原有 `:focus-visible`、`aria-pressed`、响应式规则可沿用，需限制全局选择器和硬编码 | 新组件的 hover、disabled、断点和属性变体可就近阅读。共存期须明确每个属性的归属 | 常用布局、间距和状态写法统一。精确保留旧尺寸会出现较多任意值，复杂排版和编辑器仍需专门样式 |
| 构建及回归 | 无新依赖。重点是前景与背景、图标、弹窗、选区 | 新增两个构建依赖，需查扫描漏项、类名冲突、层级、浏览器下限 | 同 B，另需重跑所有视图、焦点、抽屉、预览、表单和动态状态。Preflight 可独立选择 |
| 撤回成本 | 保留旧色表可快速回退 | 按组件撤回，保留共享变量 | 需要分批保留旧组件对照，整站一次切换最难回撤 |

**何时重新评估。** 若下一轮要同时重写多个面板，或反复遇到同一按钮、间距、响应式状态在不同页面漂移，先用 B 试做一个带表单、弹窗和移动断点的新面板。记录同等功能的改动时间、重复状态规则、评审返工、产物和视觉差异。若多个代表性面板都减少维护工作，浏览器覆盖可接受，旧样式能随迁移删除，再考虑 C。单纯增加配色数量不会改变上述比较。

## 项目基线与容易漏掉的地方

- [依赖](../../package.json) 与 [锁文件](../../pnpm-lock.yaml) 为 React 19.3.1、Vite 8.4.2、lucide-react 1.94.0、react-markdown 10.1.0、remark-gfm 4.0.1、@uiw/react-codemirror 4.25.14、@codemirror/lang-markdown 6.5.3。未引入 Tailwind。[入口](../../src/web/main.tsx) 先加载 `styles.css`，再加载 `panels.css`，目前均未分层。
- 用 PostCSS 8.5.35 在临时副本遍历两文件。共 310 行、255 个规则节点（含关键帧，逗号选择器按一条计）、736 个声明（含自定义属性）。按值匹配十六进制颜色、`white`、`black` 和 RGB/HSL/OKLCH 函数，含阴影、渐变和遮罩，排除 `transparent`、变量引用、SVG 和 JS。两文件分别 59 与 18 处，合计 77 次、69 种原写法，落在 74 条声明中。扣掉根部 7 个颜色变量，剩 **50 + 17 条**需检查。不同写法可同色，遮罩黑也不必盲目换色。
- 对 `src/web/*.tsx` 逐字匹配，12 个文件有 168 处 `className=`，其中 7 处以表达式开头。唯一 `style={` 是 [Sidebar](../../src/web/Sidebar.tsx) 的目录缩进，保留数值计算。数字表示审查范围，不等于必须改动的组件数。[Workspace](../../src/web/Workspace.tsx) 的 1000 px JS 断点与 CSS 成对工作，另有 760 px 媒体查询及 600 / 420 px 文档容器查询，替换为默认断点会错开抽屉和工具栏。
- [品牌组件](../../src/web/ui.tsx) 和 [助手](../../src/web/Assistant.tsx) 使用外置 [Logo](../../public/undoc.svg) 和 [星标](../../public/spark.svg)。两者的蓝色渐变不会继承宿主页面变量。桌面登录还有 `paper.webp` 配合 multiply 混合，移动端另有蓝白渐变。[入口 HTML](../../index.html) 的 favicon 与 theme-color 也独立。
- [Markdown](../../src/web/Markdown.tsx) 同时服务文章和助手回复。已有 `.prose li::marker` 只设颜色和字重，无法恢复被重置的列表符号。[Editor](../../src/web/Editor.tsx) 保留 Markdown 标题装饰与围栏识别，未传 theme，包装器默认浅色。现有 CSS 还写死选区、占位和标题首段颜色。仅修改根部 `--accent` 会遗漏这些状态。

## 隔离构建与浏览器对照（实测）

在 `/tmp` 复制前端、公开资源与构建脚本，复用项目已安装的锁定依赖，Tailwind 与分析工具装在临时目录。Node 26.13.0、pnpm 10.4.1、Vite 8.4.2。基线执行 `pnpm build` 成功，已有 Editor 分块约 628.91 kB（Vite 报告 gzip 215.29 kB）及 SWR / Lucide 的 `use client` 警告。首轮环境 Node 24.19 低于项目要求，已换上述版本复跑。

**相同范围。** 在完整前端副本中只改 [Assistant](../../src/web/Assistant.tsx) 的提问气泡、待审卡片及其段落，保留原有尺寸、折行、布局和文案。三组都给 `--q-bg`、`--q-text`、`--review-bg`、`--review-line` 设置两套配色 × 两种明暗。A 仅替换色值。B 把气泡改成工具类，卡片仍用 CSS。C 把两者及段落都改成工具类。另跑一组 C 加 Preflight。**C 只代表样本内全迁，无法据此预测整站重写后的体积或工期。**

| 组别 | CSS 原始 / gzip（B） | 全部 JS 原始 / gzip（B） | Vite 中位数 [最小–最大]（ms） |
| --- | ---: | ---: | ---: |
| 原项目 | 18,142 / 5,410 | 1,325,858 / 425,526 | 308 [285–342] |
| A | 18,545 / 5,561 | 1,325,858 / 425,528 | 319 [279–354] |
| B | 18,861 / 5,705 | 1,326,027 / 425,627 | 352 [322–403] |
| C | 19,382 / 5,912 | 1,326,166 / 425,693 | 354 [340–378] |
| C 加 Preflight | 23,502 / 6,907 | 1,326,166 / 425,700 | 361 [341–372] |

每组预热 1 次，再轮换次序顺序执行 7 次独立 `vite build`，计进程墙钟时间，排除安装与 kernel 准备。取末轮 `dist/assets` 下 CSS、JS，逐文件用 Node `gzipSync` 默认级别压缩再求和，含懒加载块，不含 HTML、图片和服务端。与 Vite 自报压缩量的差别来自统计方法。B 和 C 相对 A 的 CSS + JS gzip 分别多 243 B 和 516 B。计时区间重叠，小样难以区分机器抖动、插件固定成本与规模效应，不能据此判定首屏或开发热更新速度。

**再加一套配色。** 给三组分别追加 `[data-theme=moss]` 与其深色覆盖，共 8 个变量赋值。CSS 各增 200 B，gzip 分别增 53 / 52 / 54 B。未改 TSX 或映射，浏览器读得三组气泡背景均从 `#E5EFDF` 变为 `#233629`。这是样本色表的边际成本，未包括产品选择器、翻译、Profile 校验与测试。

**回归复现。** 用各组产物 CSS 和对应类名渲染同一份 304 px 宽静态结构，含换行、70 字符长词、待审段落、普通 `.prose ul > li`。四套组合下 A/B/C 的 4 个节点各 11 项计算样式一致（前景、背景、边框、圆角、内外距、宽高、折行、空白和列表符号）。C 需把原 unlayered 的 `p { margin: 0 }` 所在重置规则移入 base。保留原重置时实测段距为 0，移入后恢复上 8 px、下 16 px。加 Preflight 后四组列表符号均从 `disc` 变成 `none`，零宽边框样式也由 none 变 solid。此处检查的是构建产物和静态夹具，没有连接业务服务。

## Tailwind v4 试点应怎样接

2026-12-20 用 Context7 核对 Tailwind CSS 与 CodeMirror 官方仓库，另联网查阅下列一手资料。Tailwind 文档标示 v4.3，实验锁定 `tailwindcss` 与 `@tailwindcss/vite` **4.3.5**。以下是 B/C 的隔离配置要点，路径相对 `src/web/panels.css`。其余颜色按相同方式映射。

```css
@layer theme, base, components, utilities;
@import "tailwindcss/theme.css" layer(theme) prefix(tw);
@import "tailwindcss/utilities.css" layer(utilities) prefix(tw) source(none);
@source "./";
@theme inline {
  --color-q-bg: var(--q-bg);
  --color-q-text: var(--q-text);
  --color-review-bg: var(--review-bg);
  --color-review-line: var(--review-line);
}
```

- 按 [Vite 集成](https://tailwindcss.com/docs/installation/using-vite) 在 Vite 配置中导入 `@tailwindcss/vite` 并注册 `plugins: [tailwindcss()]`。按 [主题变量](https://tailwindcss.com/docs/theme#referencing-other-variables) 使用顶层 `@theme inline` 把 `tw:bg-q-bg tw:text-q-text` 映射到运行时变量。配色覆盖仍写在普通 CSS 选择器内。检查 [浏览器要求](https://tailwindcss.com/docs/compatibility) 中的 Chrome 111、Safari 16.4、Firefox 128 及目标 WebView。
- 按 [Preflight](https://tailwindcss.com/docs/preflight#disabling-preflight) 分开导入并省掉重置。按 [CSS 层叠顺序](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/At-rules/@layer) 复核旧样式。同源常规声明中，未分层样式优先于具名层，即使后者选择器更具体。前缀能隔离类名，不能解决层级。一次迁完一个组件所需的旧规则，单独梳理全局 button、p、svg 与焦点的 `!important`。
- [类名扫描](https://tailwindcss.com/docs/detecting-classes-in-source-files) 读取文本，试点只扫 web，避免文档原型、测试和 Worker 字符串误入产物。把状态映射为完整类名，避免拼 `tw:bg-${color}`。保留目录动态缩进以及编辑器的 `level-` 拼接和配套 CSS。若组件移出 web，显式追加扫描目录。
- [暗色模式](https://tailwindcss.com/docs/dark-mode#using-a-data-attribute) 默认跟随媒体查询。如确需暗色专属结构，用 `@custom-variant dark (&:where([data-mode=dark], [data-mode=dark] *));` 与根部解析后的模式统一。通常颜色由变量直接切换，浅暗无需两份类名。

## 主题结构与迁移建议

**1 · 先约定角色。** 根节点 `data-theme=ember|fjord` 表示配色，`data-mode=light|dark` 表示实际明暗。用户偏好另含 `system`，仅选此项时监听 `prefers-color-scheme`，切回手动即忽略系统变化。设置 [color-scheme](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/color-scheme) 以覆盖原生控件。默认烧橙浅色。参考 [GitHub Primer 的颜色层次与模式](https://primer.style/product/getting-started/foundations/color-usage/) 将基础色、功能色、组件特殊用途分层。参考 [开源 VS Code 的主题接口](https://code.visualstudio.com/api/references/theme-color#diff-editor-colors) 分开定义编辑器选区、差异行和状态提示，避免品牌改色改变增删语义。

| 角色 | 原型使用 | 产品接入检查 |
| --- | --- | --- |
| 表面与文字 | `--canvas / --surface / --raised / --subtle`，`--ink / --body / --muted` | 根节点和加载态、登录、三栏、原生 dialog 及遮罩。普通分隔线与必要的表单边界 `--control` 分开 |
| 品牌与交互 | `--brand / --accent / --wash / --action / --on-action / --focus` | 图标用 currentColor。Logo 与助手星标沿用轮廓，内联可变色 SVG 或使用掩膜，另更新 favicon 和 theme-color。登录与空状态插画在深色下核对混合模式，必要时换中性资源 |
| 阅读与写入 | `--selection / --code-bg / --keyword / --function` | [Markdown](../../src/web/Markdown.tsx) 同查链接、引用、任务、表格、复制、代码和助手工具输出，保留图片白名单与相对路径。原型流程图为可信内嵌样例，不改写用户附件 |
| 反馈与审阅 | `--success / --danger` 各有配套背景 | [审阅](../../src/web/Review.tsx) 建议单列增删前景和背景变量，可先引用成功和错误色。保留 + / − 和超时回退前后文，覆盖禁用合并、拒绝、离线、冲突与重试。原型单文件仅演示追加 |

**2 · 接编辑器，保留实例。** 项目锁定 view 6.44.3、state 6.7.6、language 6.13.1。[官方样式示例](https://github.com/codemirror/website/blob/main/site/examples/styling/index.md) 将 `EditorView.theme` 与语法着色分开。按 [高亮实现](https://github.com/codemirror/language/blob/main/src/highlight.ts) 用 `syntaxHighlighting(HighlightStyle.define(...))` 映射 Lezer 标签，覆盖标题、链接、代码、标点和强调。用 [Compartment](https://github.com/codemirror/website/blob/main/site/examples/config/index.md#compartments) 仅在明暗变化时分发 `reconfigure`，将 `{dark: true}` 或浅色配置交给编辑器，配色切换依赖变量。核查原生 `::selection` 和绘制选区、光标、搜索命中、占位、中文输入与上传。去掉冲突的硬编码覆盖，不用主题当 React key。

**编辑器独立实测。** 在临时 React 页面让 @uiw 包装器使用 `theme="none"`、Markdown、上述配置槽和标题高亮。向 `# View` 追加 ` test`，选中位置 2–6。烧橙浅色 → 峡湾浅色 → 峡湾深色，标题计算色依次为 `#963E14`、`#005C67`、`#7DE5DB`，dark facet 依次为 false、false、true。实例、文本和选区保持，undo 返回 true 并还原原文。小样直接解析锁内传递依赖，正式直接导入 language 和 @lezer/highlight 时应声明依赖。未覆盖应用完整扩展、输入法或联机保存。[离线原型](undoc-ui-prototype.html#edit) 使用 textarea，验证范围与该实验分开。

**3 · 账号持久化与首屏。** 下列为建议，未执行数据库或接口操作。

1. 现有 [user_profiles](../../migrations/0003_user_profiles.sql) 仅存语言，[PATCH 处理](../../src/worker/auth.ts) 强制要求 locale，响应也仅返回 locale。建议兼容迁移添加 `theme`、`mode`，默认 ember、light。读旧账号时保留语言原有的 zh-CN 回退。同步扩展 [User 类型](../../src/web/api.ts)、注册、登录、`/api/me` 及资料响应，保留老客户端只写语言的行为。
2. PATCH 校验白名单、当前账号与 userId，按提供字段更新，避免主题请求覆盖语言或反向覆盖。缺资料行按原回退规则插入。外观在本地即时预览，合并快速操作、串行保存，以最后确认值回滚失败，丢弃旧账号和过期响应。切换空间不改个人偏好。
3. [生产 CSP](../../public/_headers) 限制脚本为同源。避免直接粘贴内联脚本。建议在 head 先由小型同源同步脚本读取上次已确认的外观缓存并设置根属性，预置默认背景及 color-scheme，再加载应用。缓存仅含受限外观枚举，用户确认后按账号核对，登出、过期或换号清除启动提示。读取失败回退默认；共享设备可只显示中性加载层直到 `/api/me` 确认。冷启动或远端偏好变化仍可能校正一次，需录制首帧验证。
4. 外观和 [语言偏好](../i18n.md) 分开保存。访客英文开场，登录注册往返保留临时语言，登录恢复账号，注册继承选择。默认会话首个有效问题绑定，显式新建立即绑定，既有及 legacy 会话沿用原策略。外观写入不修改 locale、不触发会话重建、不阻断提问。离线原型只保留本页内存，刷新回到入口指定状态。

**4 · 添加下一套主题。** 注册稳定 ID、两种语言的名称与色样，补齐浅色、深色变量及服务端枚举，检查最终计算值与回退。复用组件、图标、图表和高亮映射。若某个新配色仍要修改组件 JSX，先检查是否缺少角色。建议用自动检查限制组件新增颜色字面量，并按主题 × 明暗生成色对及截图用例。

## 可读性和验收

**原型实测。** 按 WCAG 2.2 [文本对比度](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html)、[非文本对比度](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html) 和 [不只依赖颜色](https://www.w3.org/WAI/WCAG22/Understanding/use-of-color.html) 核查。对每套组合取根变量最终 sRGB 值，线性化后按相对亮度比计算，按未舍入值判断。每组抽查 23 对文字与 14 对界面色，最小值分别 4.90∶1 与 3.18∶1。下表均为比值，显示两位小数。

| 配色 | 正文 / 纸面 | 说明 / 侧栏 | 选中文字 / 选中底 | 按钮文字 / 主按钮 | 关键字 / 代码底 | 错误 / 错误底 | 焦点 / 纸面 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 烧橙浅色 | 12.25 | 5.51 | 5.83 | 6.07 | 6.89 | 6.21 | 6.90 |
| 烧橙深色 | 12.41 | 8.25 | 6.83 | 8.36 | 7.69 | 7.21 | 9.01 |
| 峡湾浅色 | 11.09 | 5.68 | 6.35 | 6.40 | 6.25 | 6.21 | 7.48 |
| 峡湾深色 | 13.18 | 9.33 | 7.92 | 8.96 | 8.11 | 7.21 | 11.34 |

烧橙 `#C65D28` 对暖白 `#FFFDF9` 仅 4.14∶1，配纯白字 4.20∶1。用在图标折面、色点、选中指示条和图表描边。正常字号强调文字用 `#963E14`，白字按钮底用 `#A64416`。当前文件另有粗体、侧条和 aria-current，色点有勾，模式有图标、描边和 aria-pressed，错误有文字及恢复动作。抽查不等于完整 WCAG 认证。

**浏览器实测。** Playwright Core 1.57.0 + Chromium 143.0.7499.4，zh-CN、离线 `file://`。11 组视口含 320×568、1000 / 1001 断点、横屏和 1440×900。每组切换四种配色组合、模拟系统变化和手动覆盖。复核弹窗、抽屉、编辑、长文件名、未发问题、单文件审阅、访客及会话语言，163 次可见容器检查未发现横向溢出（scrollWidth 超出 clientWidth 1 px 以上），无外部请求或控制台错误。另在 320 px 宽度用 Enter 选择深色，焦点保留 2 px 轮廓，Esc 依次关闭弹窗和抽屉后焦点回到入口。操作说明和截图见 [指南](undoc-ui-proposal.md)。

**上线前仍需验收。** 先在隔离环境跑 typecheck、test、build、[双语回归](../i18n.md) 和 [业务验收](../acceptance.md)。覆盖账号交替登录、旧资料缺行、写入失败、禁用存储、跨端刷新、慢网首屏，切主题时保留真实编辑撤销栈、上传、流式回复与多文件审批。再查 Safari、Firefox、真机软键盘、键盘焦点、强制颜色、读屏和 200% 缩放。本次未改生产应用、依赖、锁文件或数据库，未运行真实 API 或部署。
