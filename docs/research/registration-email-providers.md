# undoc.sh 注册邮箱验证码选型

查证日期 2026-12-20（上海时间）。仓库基线 `7b495f3`。仅调研公开资料与代码，未查线上套餐、密钥、DNS 或用户数据，未开户、发信或部署。通过 Context7 交叉核对 Cloudflare Email Service、D1、Resend、Amazon SES，价格与限制以文中官方链接为准。

## 结论

**首选 Cloudflare Email Sending，备用 Resend Free。** [项目架构 §7](../architecture/undoc-architecture-design.md) 按 Workers Paid 起步。若实际已付费、使用 Cloudflare DNS、账号日额足够且实测通过，原生绑定省去第三方账户和发信 API 密钥，低量增量费用为零。若上述条件不满足、不能接受 Beta 或目标邮箱实测不佳，先试 Resend。首版只启用一家。SES 适合已有生产权限或以后量大时再评估，当前节省的费用难抵审核、签名和事件配置工作。

**建议新注册同时要求邀请码、邮箱验证码和密码。** 邮箱验证只证明当时能收信。保留现有密码登录与旧会话，防止开放注册同时放开模型用量。

## 可核实的发送条件和价格

以下均为美元，按单收件人事务邮件比较。“任意”表示无需平台预先验证收件人，仍受限流、反滥用和退信抑制约束。

| 服务 | 能否向新用户发码 | 最低费用与限额 |
| --- | --- | --- |
| [Cloudflare Email Sending](https://developers.cloudflare.com/email-service/) | [公开 Beta](https://developers.cloudflare.com/changelog/post/2026-04-16-email-sending-public-beta/)，[接入发信域](https://developers.cloudflare.com/email-service/get-started/send-emails/)后 Workers Paid 可发给任意地址。官方流程未列单独生产审批。Workers Free 仅限本账号已验证的目的地址。Email Routing 负责收信转发，只开 Routing 的旧发送路径也限已验证地址。 | [Workers Paid 最低 $5/月/账号](https://developers.cloudflare.com/workers/platform/pricing/)，[每账期含 3,000 封，超出 $0.35/千封](https://developers.cloudflare.com/email-service/platform/pricing/)。已验证目的地址免费且免日额。其他地址有[动态账号日额及每个 DNS 区域的突发限制](https://developers.cloudflare.com/email-service/platform/limits/)，新号保守，可申请提高，未公布统一起始值。已受理后硬退仍计费。 |
| [Resend](https://resend.com/docs/knowledge-base/does-resend-require-production-approval) | 免费账号无需生产审批或脱离沙箱。验证自有发信域即可发给任意地址，测试域 [resend.dev](https://resend.com/docs/knowledge-base/403-error-resend-dev-domain) 只能发给账号本人的邮箱。 | [免费 $0，3,000 封/月、100 封/UTC 日、3 个域](https://resend.com/docs/knowledge-base/account-quotas-and-limits)，收发共享额度，超额 429，不排队。[默认全团队 10 请求/秒](https://resend.com/docs/api-reference/rate-limit)。[Pro $20/月含 50,000 封](https://resend.com/pricing.md)，无日额，主动开启超量后 $0.90/千封。 |
| [Amazon SES](https://docs.aws.amazon.com/ses/latest/dg/request-production-access.html) | 分区沙箱仅限验证过的收件地址或域及模拟器，200 封/24 小时、1 封/秒。验证发信身份，按区提交事务用途、站点和退信投诉处理说明。官方给出 96 小时内初次回复，获批后才可任意发，生产日额与速率查账号。 | [新账号自 2026-07-21 默认 Essentials](https://aws.amazon.com/ses/pricing/)，每月前 1,000 万封 $0.16/千封，可切换按项计费 $0.10/千封，两者无固定月费。新 AWS 客户最高 $200 共享抵扣金，须于开户 12 个月内用完。未计任何长期免费封数。 |

**估算**（无附件，含重发，不计税、其他资源或抵扣，额度未被其他业务占用）。每月 500 次注册各发一封，另重发 100 封，峰值 50 封/日。若日额允许，600 封的 Cloudflare 增量 $0（专为发信升级则至少 $5），Resend $0，SES Essentials 约 $0.096，按项约 $0.06。若某天集中 120 封，Resend Free 当天至少差 20 封。Cloudflare 的月赠额同样不能代替日额核验。

## 域名、Worker 与退信

建议独立发信子域，例如 `Undoc <verify@auth.undoc.sh>`。先盘点已有 MX、SPF 和继承的 DMARC 策略，只配发信所需记录，保留根域收信路由。同一主机避免多条 SPF。验收时看原始邮件中的 SPF、DKIM 和 DMARC 结果，确认 SPF 和 DKIM 均通过，至少一项与可见 From 域对齐，DMARC 通过。已有严格策略不擅自放宽。

| 服务 | 账号与 DNS 准备 | 发送与排障 |
| --- | --- | --- |
| Cloudflare | 确认 Workers 订阅、域权限、日额。在 Email Sending 中接入子域，复核[自动记录](https://developers.cloudflare.com/email-service/configuration/domains/)，包括 `cf-bounce` 的 MX 和 SPF、DKIM TXT，无现有 DMARC 时会加 `p=reject`。 | [绑定](https://developers.cloudflare.com/email-service/configuration/send-bindings/) `send_email`，仅限制 `allowed_sender_addresses`，不固定收件人。[env.EMAIL.send({from,to,subject,text})](https://developers.cloudflare.com/email-service/api/send-emails/workers-api/) 返回 `messageId`。查 Activity log、分析或[投递事件](https://developers.cloudflare.com/email-service/reference/event-subscriptions/)，[自动按发送域抑制相应退信和投诉](https://developers.cloudflare.com/email-service/platform/changelog/)。 |
| Resend | 建团队，按[控制台值](https://resend.com/docs/guides/dns/cloudflare)配回邮子域 MX、SPF TXT 和 DKIM TXT，另核对 [DMARC](https://resend.com/docs/dashboard/domains/dmarc)。建[限域发送密钥](https://resend.com/docs/api-reference/api-keys/create-api-key)。 | [Workers](https://resend.com/docs/send-with-cloudflare-workers) 可用 fetch [POST /emails](https://resend.com/docs/api-reference/emails/send-email)，Bearer 鉴权，按返回 id 查日志或[事件](https://resend.com/docs/webhooks/event-types)。[硬退、投诉按团队抑制](https://resend.com/docs/dashboard/emails/suppressions)。 |
| SES | 准备 AWS 计费、区域、生产权限和最小 IAM 权限。[Easy DKIM 三条 CNAME](https://docs.aws.amazon.com/ses/latest/dg/creating-identities.html)，默认 MAIL FROM 可用 [DKIM 对齐 DMARC](https://docs.aws.amazon.com/ses/latest/dg/send-email-authentication-dmarc.html)，[自定义 MAIL FROM](https://docs.aws.amazon.com/ses/latest/dg/mail-from.html) 另配 MX 与 SPF TXT。 | Worker 可调用 [SES v2 HTTPS](https://docs.aws.amazon.com/ses/latest/APIReference-V2/API_SendEmail.html)，需兼容的 [SigV4 签名](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_sigv.html)实现，未实测 SDK。用配置集向 [SNS 或 CloudWatch 发布事件](https://docs.aws.amazon.com/ses/latest/dg/monitor-using-event-publishing.html)，检查[账号级退信和投诉抑制](https://docs.aws.amazon.com/ses/latest/dg/sending-email-suppression-list.html)。 |

## 现状与最小接入建议

[生产配置生成器](../../scripts/cloud-config.mjs)设置 `REQUIRE_INVITATION=true`。[平台路由](../../src/worker/platform.ts)在缺少 `REGISTRATION_CODE` 时关闭注册（503）。[认证](../../src/worker/auth.ts)只要配置了该密钥就校验邀请码，请求头 `x-undoc-registration` 优先于 `registrationCode`。本地无两项配置可直接注册。邮箱去首尾空白并小写，密码 8–1024 字符，scrypt 前 D1 原子限流为每分钟 IP 30 次、IP 与邮箱组合 8 次，无法单独限制跨 IP 给同一邮箱发信。

[D1 初始表](../../migrations/0001_platform.sql)约束邮箱唯一，[资料表](../../migrations/0003_user_profiles.sql)保存语言。当前重复邮箱返回 409，建号成功后另开一批语句轮换七天会话。[前端](../../src/web/main.tsx)注册成功后用 [confirmSession](../../src/web/api.ts) 读 `/api/me`，只重试读。[空间成员授权](../../src/worker/spaces.ts)按已注册邮箱查人，不属于注册邀请。

以下为提案，数字是 Demo 起始值，参考 OWASP 的[防枚举](https://cheatsheetseries.owasp.org/cheatsheets/Forgot_Password_Cheat_Sheet.html)与[一次性验证码建议](https://cheatsheetseries.owasp.org/cheatsheets/Multifactor_Authentication_Cheat_Sheet.html)。

1. **发码。** 在登录态校验之前新增同源 JSON `POST /api/register/code`，仅收邮箱、邀请码和 `locale`。复用 HTTPS、Origin、8 KiB、no-store 和邀请码校验，两步都检查当前邀请配置。先限 IP，再验邀请，再按邮箱限流。严格校验单个裸邮箱，拒绝列表和头注入。发码不收密码、不建号。对已注册、被抑制、邮箱冷却及正常请求统一返回 202、随机 `challengeId` 和相同提示（如“若符合注册条件，请查收验证码”），后台仅对合格新地址发信。用 [ctx.waitUntil](https://developers.cloudflare.com/workers/runtime-apis/context/) 隔离发送耗时，需从 Worker 入口向下传递上下文，任务失败可经冷却后重发。IP 超限统一 429，全站关闭统一 503，避免按账号状态泄露差异。
2. **验证码状态。** 新 D1 迁移增加可空 `users.email_verified_at` 和挑战表。以规范化邮箱的带密钥摘要为主键，每个邮箱只保留最新挑战，记录随机 ID、用途、验证码 HMAC、到期、失败次数、消费标志和发送状态，建到期索引。使用安全均匀随机六位码（保留前导零），HMAC 绑定注册用途、邮箱、ID 和码，密钥独立。10 分钟过期，错 5 次即失效，重发时原子替换旧码，异步更新必须匹配 ID。扩展 [sweep](../../src/worker/cleanup.ts) 清理过期记录，校验不依赖清理时间。
3. **防刷。** 用 `auth_attempts` 独立命名空间和条件写入原子占额，发码每 IP 10 次/10 分钟，每邮箱间隔 60 秒、每小时 3 封、每天 5 封。另限跨 IP 每邮箱验证 10 次/小时，重发不清零。保留原登录注册限流，发送前预扣全站日预算（如 Resend Free 80 封，Cloudflare 按已核实日额留余量），异常时暂停发码或增加[服务端校验的 Turnstile](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/)。
4. **原子建号。** 原 `POST /api/register` 增收 `challengeId` 和 `emailCode`，邀请码字段保持独立。校验邮箱、密码、语言和邀请后，恒时比较验证码摘要，错码仅对匹配 ID 的有效挑战原子递增计数。正确才计算密码哈希。在同一 [D1 batch](https://developers.cloudflare.com/d1/worker-api/d1-database/) 内按邮箱、ID、摘要、有效期、次数、未失败且未消费等条件更新，写入本次全新随机消费标识。仅从匹配该标识的行 `INSERT … SELECT` 新用户及验证时间，再按新用户 ID 插入资料。零行更新不会自动回滚，后续语句也要带条件并检查返回行。唯一冲突绝不更新旧用户。无效、过期、已用或重复统一提示重试或登录，消除原 409 枚举。仅建号成功后沿用原会话轮换、旧连接清理与 Cookie 复核，若此后失败引导密码登录。
5. **界面与策略。** 注册页区分邀请码和验证码，发送按钮独立，改邮箱清空验证码和挑战 ID，显示倒计时和重发入口。按 [i18n 约定](../i18n.md)更新 `messages.ts`、`errors.ts` 和两套纯文本邮件，写明用途、时限、勿分享和非本人可忽略。访客默认 `en`，可选 `zh-CN`，注册保存提交时语言。旧账号验证时间留空、无资料仍读简中，登录不加验证。日后明确决定开放后，同时调整配置生成器的邀请开关和移除旧邀请码密钥，仅保留验证码与密码，先评估模型预算。

## 故障与上线验收

- 新增单一 `sendRegistrationCode` 适配函数，在 [Env](../../src/worker/env.ts) 和配置生成源声明绑定（当前 Workers 类型已含 `SendEmail`），避免手改生成的配置。API 密钥与 HMAC 密钥用 [Worker Secrets](https://developers.cloudflare.com/workers/configuration/secrets/)。固定 From、标题和正文模板，关闭跟踪。应用只记请求 ID、服务商消息 ID、状态、耗时和聚合计数，禁止记录完整邮箱、码、密码、邀请、正文或密钥，限制服务商后台访问。
- 设发送超时。明确拒绝则标记该挑战失败，结果未知时保留至过期或重发，不盲目换商补发。Resend 同一次重试可用 [24 小时幂等键](https://resend.com/docs/dashboard/emails/idempotency-keys)。首版查后台，硬退和投诉停发，切换前同步抑制名单。若接 Resend webhook，单独路由[验原始请求签名](https://resend.com/docs/webhooks/verify-webhooks-requests)并去重，不放宽其他 API 同源检查。发信故障或额度耗尽时关闭新发码并告警，允许有效码完成。缺少邀请或验证码校验密钥时关闭注册，旧登录照常。
- 先迁移后灰度。本地用假发信器，覆盖 `tests/platform.test.ts`、HTTPS 和 i18n 路径，测邀请缺失/轮换、直接提交绕过、并发重发与双消费、过期、错码上限、跨 IP 限额、超时、重复邮箱、旧登录和 Cookie 丢失。回滚时先关闭注册，避免恢复免验证码路径。
- 经授权后，用自控 QQ、163、Gmail、Outlook 邮箱分别测试两种语言，跨时段测首发和重发。用未列入 Cloudflare 已验证目的地址的收件箱走真实路径。逐次记录 API 受理、[收件服务器接受](https://developers.cloudflare.com/email-service/concepts/email-lifecycle/)、收件箱或垃圾箱、延迟和实际注册结果。建议每类邮箱都能在 60 秒内在收件箱看到首封并在有效期内完成验证，再小范围开放。失败先核查 DNS、退信码、抑制和域信誉，再对备用商做同组测试。[服务器接受不保证进收件箱](https://developers.cloudflare.com/email-service/concepts/deliverability/)，没有实测数据可推算国内外送达率。
