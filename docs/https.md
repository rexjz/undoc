# undoc.sh 的 HTTPS 策略

生产发布前按 [部署步骤](../README.md) 重新生成配置，确认唯一自定义域为 `undoc.sh`，`assets.run_worker_first` 为布尔值 `true`。旧配置只覆盖部分路径，单独发布 Worker 代码会让静态文件和 SPA 导航绕过检查。[Cloudflare 静态资源路由](https://developers.cloudflare.com/workers/static-assets/routing/worker-script/)允许 Worker 先处理全部请求，随后由 `ASSETS.fetch` 提供页面和资源。代价是静态访问也会产生 Worker 调用。预览和本地配置沿用原路由，不调整全区规则。

| 到达 Worker 的请求 | 预期结果 |
| --- | --- |
| `http://undoc.sh` 普通 GET、HEAD | 308，目标固定为 `https://undoc.sh` 加原路径和查询串。忽略转发头和原端口，双斜杠仍属于路径 |
| 同一主机的 HTTP 升级、明文 WebSocket 或其余方法 | 403，无 Location。鉴权、读取正文和转发到 Durable Object 之前就终止请求 |
| `https://undoc.sh` | 保留原路由、同源检查、Cookie 和静态安全头。除 101 外添加 `Strict-Transport-Security: max-age=86400`，WSS 升级原样返回 |
| 本地开发 | HTTP 的 `localhost`、`127.0.0.1`、`[::1]` 继续使用本地 Cookie，无 HSTS |

[HSTS](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Strict-Transport-Security) 仅作用于当前主机，每次接收该响应头后生效一天，不启用子域或预加载。浏览器首次访问 HTTP 仍可能发出明文请求。拒绝 POST 无法收回已发出的内容，旧 HTTP 标签页应关闭并从 HTTPS 重新打开。需要撤销 HSTS 时，在有效 HTTPS 连接上发送 `max-age=0`，仅移除响应头会让现有记录保留到期。

## 本地验证

安装依赖后运行下列命令。集成测试使用本地 Worker、临时静态目录、隔离的 D1 和 SpaceDO，不访问线上账号。已有内核产物时可跳过内核准备。

```sh
mise exec node@26 -- pnpm exec tsx --test tests/https.test.ts
mise exec node@26 -- pnpm kernel:prepare
mise exec node@26 -- pnpm exec node --test tests/https.local.mjs
```

## 上线验收

无凭据检查首跳，保留响应头且不跟随跳转。

```sh
curl -q -sS -D - -o /dev/null 'http://undoc.sh/notes/123?tab=a%2Fb&x=1'
curl -q -sSI 'http://undoc.sh/spark.svg'
curl -q -sS -D - -o /dev/null -X POST 'http://undoc.sh/api/login'
curl -q -sS -D - 'https://undoc.sh/api/me'
```

1. 复查首页、SPA 深链、线上实际 JS 和 CSS 路径、`/api/me`、`/api/spaces`、`/api/mcp`。确认 HTTP 首跳符合上表，HTTPS 不回跳，页面和资源可正常加载。匿名 HTTPS 的 me 返回空用户，spaces 返回 401，未启用的 MCP 返回 404。
2. 只用空请求检查明文登录和 MCP POST，确认被拒绝且没有 Location 或 Set-Cookie。明文 WebSocket 同样应被拒绝。
3. 使用获准的测试账号，仅通过 HTTPS 验证登录、刷新、空间列表、文档及聊天 WSS、退出后会话失效。不要记录凭据或 Cookie 值。

## 生产验收记录

2026-12-19，应用提交 `7b976a5`，Worker 版本 `a50dd601-5041-45df-a0d2-2399271825fe`。此次发布只包含传输保护。

- 首页、带查询参数的 SPA 深链、实际入口 JS 和 CSS、`/api/me`、`/api/spaces` 和 `/api/mcp` 的 HTTP GET 与 HEAD 均返回 308。HTTPS 目标保留路径和查询参数，并返回仅当前主机生效的一天 HSTS。
- HTTP 登录、注册和 MCP 的空 POST 及明文 WebSocket 升级均返回 403。未通过 HTTP 发送凭据。
- 新 Chromium 上下文从 HTTP 首页经 308 到达 HTTPS。登录后收到 Secure 和 HttpOnly 会话 Cookie，刷新后空间列表返回 200，临时空间的文档和聊天 WSS 均连接成功。已删除临时空间，测试会话退出后访问空间列表返回 401。
