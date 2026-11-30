# 管理面板（Admin Panel）

tempmail-server 自带一个中文管理面板，与用户前端一起构建、一起部署。

- **用户前端**：`http://服务器IP/`（原 mailbucket 界面）
- **管理面板**：`http://服务器IP/admin`
- **API 文档**：`http://服务器IP/docs`（FastAPI Swagger）
- **首次配置向导**：`http://服务器IP/setup`（首次访问自动跳转）

## 首次配置向导

当 `config.yaml` 中 `setup.initialized: false`（或未设置该字段）时，访问任何页面都会
自动跳转到 `/setup` 向导，完成以下配置后服务即可使用：

- 收信域名（至少一个，可多个）
- 邮件服务器主机名（MX 记录指向的名称）
- 管理令牌（留空自动生成，生成后仅显示一次）
- 可选：地址有效期、总存储上限、是否允许自定义用户名、服务器公网 IP（用于生成 DNS 提示）

向导完成后会显示管理令牌和需要添加的 DNS 记录（A + MX）。完成即置
`setup.initialized: true`，之后向导接口返回 403，所有配置改由管理面板负责。
向导接口在未初始化期间无需认证，但有每 IP 每分钟 5 次的限流；请尽快完成初始化。

`setup.sh` 会交互式收集同样的配置并写入 `setup.initialized: true`，因此脚本部署的
机器不会再出现向导。

## 登录

管理面板接受两种全权凭证：

- `admin.token`：管理面板登录令牌。
- 全局 API Key（`integration.api_key`）：权限与管理令牌相同，也可放在
  `X-API-Key` 中供脚本调用。

```yaml
admin:
  token: YOUR_ADMIN_TOKEN
integration:
  api_key: YOUR_GLOBAL_API_KEY
```

登录后，凭证只保存在浏览器 localStorage 中，每次请求通过 `Authorization: Bearer <token>` 发送
（全局 API Key 也可用 `X-API-Key`）。修改后热重载立即生效（无需重启）。

## 功能

- **统计面板**：支持 最近 1 天 / 7 天 / 30 天 / 365 天 / 全部 五种时间窗切换，指标包括
  新建邮箱（短效/长效拆分）、收件总数、投递到长效邮箱的邮件数、长效邮箱当前数量、
  已被清理的地址与邮件数、日均收件/日均新建、峰值日，以及按日（长窗口自动按周/月合并）
  的活动趋势柱状图；下方保留当前状态（活跃地址、存储邮件数、未读、24 小时收件、存储占用、
  运行时长、域名与数据库状态）。这些数字来自 `stats_daily` 按日计数表——清理会删除地址和
  邮件行，只从现存表里统计会丢掉历史，所以创建/收件/清理都在发生时累加计数
  （MX 收信时累加，API 创建与清理时累加），计数从本版本开始完整记录。
- **邮件管理**：全站邮件搜索、查看详情（正文/邮件头/校验结果/附件）、删除
- **地址管理**：全站地址搜索、查看地址及其邮件、删除（连带删除其邮件）
- **域名管理**：添加（单条 / 批量导入，每行一个）/ 移除 / **启用停用**域名，实时生效；
  支持**泛解析**：添加 `*.example.com` 后即可创建任意子域的邮箱（`a.example.com`、
  `a.b.example.com`），DNS 侧配置 `*.example.com MX 10 邮件主机名` 即可，MX 校验会
  自动探测一个随机子域来验证记录是否生效
  （API 立即生效，MX 收信服务 ≤15 秒生效）。停用只拦截**新建**：该域名不能创建新地址，
  已创建的地址（未过期）照常收信、查看，直到到期，适合渐进下线一个域名。停用的域名会从
  用户端可选的域名列表里消失。
  还可以把域名设为**私密**：私密域名不会出现在公开域名列表，短效和长效邮箱都必须携带
  具备对应创建权限的 API 令牌（`X-API-Key`）才能创建；已有地址照常收信。私密与启用/停用
  互相独立，可同时设置。
- **系统配置**：查看当前配置（敏感信息脱敏），热更新白名单字段（含邮件服务器主机名、管理令牌）
- **数据清理**：手动触发清理（过期地址 + 超出存储上限的最旧邮件）

## 存储上限

`tempmail.max_storage_mb`（默认 1024，即 1 GB）控制全站邮件（含附件）的总占用上限：

- `0` 表示不限制
- 当总占用超过上限时，清理任务会按 **最旧邮件优先** 删除邮件，直到低于上限
- 该检查随清理循环运行（每 `cleanup_interval_hours` 小时一次），也可在「数据清理」页手动触发
- 统计口径为 `emails.size_bytes`（整封原始邮件大小，含附件；删除邮件时附件级联删除）

同时，`max_emails_per_address` 现在会正确生效：MX 收信服务每次收信后异步检查该地址的邮件数，
超过则删除最旧的（此前该值被硬编码为 100，已修复）。

## 配置热更新说明

管理面板修改配置后，后端直接改写 `config.yaml` 并在进程内热重载：

- **API 服务**：`tempmail.*`、`validation.*`、`cors.allow_origins`、
  `server.max_message_size_mb`、`server.docs_enabled` 立即生效
- **MX 服务**：每 15 秒检测一次 `config.yaml`，域名列表、单封大小限制变更自动生效
- **例外**：`database.pool_size` / `database.max_overflow` 在连接池创建时读取，需重启 API 容器生效

注意：热更新改写 `config.yaml` 时 YAML 注释会丢失（值保持不变）。如需保留注释，直接手工编辑 `config.yaml` 后重启 API 容器即可。

## 维护模式

后台“设置”页最上方的“维护模式”开关，对应 `config.yaml` 里的 `maintenance.enabled`。打开并保存后立即生效，不需要重启：

- **前台页面**：所有页面返回“服务维护中，暂不可用”（HTTP 503，带 `Retry-After`），按访客的浏览器语言显示（面板支持的语言之外显示中英文）。
- **API**：访客的每个请求都返回 `503 {"detail": {"code": "maintenance", "message": "..."}}`；已经打开的页面会直接显示维护提示，而不是报错。`/api/v1/health` 仍然返回 200，并带 `"maintenance": true`。
- **保持可用**：管理后台、健康检查、安装向导。所以随时可以在同一个开关上关闭维护模式；维护期间后台每一页顶部都有黄色横幅提醒。
- **邮件**：MX 照常收信，维护期间不会丢信。

## 管理 API

所有接口位于 `/api/v1/admin/*`，需要 `Authorization: Bearer <admin.token>`（或全局 API Key，放在 Bearer 或 X-API-Key 中）。项目令牌不能访问这些接口。
无令牌或令牌错误返回 401。接口列表（完整定义见 `/docs`）：

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/v1/admin/stats` | 系统统计 |
| GET | `/api/v1/admin/addresses` | 地址列表（分页、搜索） |
| GET | `/api/v1/admin/addresses/{id}` | 地址详情及其邮件 |
| DELETE | `/api/v1/admin/addresses/{id}` | 删除地址及其邮件 |
| GET | `/api/v1/admin/emails` | 全站邮件列表（分页、搜索） |
| GET | `/api/v1/admin/emails/{id}` | 邮件详情 |
| DELETE | `/api/v1/admin/emails/{id}` | 删除邮件 |
| GET | `/api/v1/admin/domains` | 域名列表（含用量统计） |
| POST | `/api/v1/admin/domains` | 添加域名 |
| DELETE | `/api/v1/admin/domains/{domain}` | 移除域名 |
| PATCH | `/api/v1/admin/domains/{domain}` | 启用/停用/私密（`{"enabled": false}`、`{"private": true}`，可同时传） |
| POST | `/api/v1/admin/domains/batch` | 批量导入（每行一个，可含 `check` 开关） |
| GET | `/api/v1/admin/tokens` | 列出所有 API 令牌（不含明文与哈希） |
| POST | `/api/v1/admin/tokens` | 创建令牌（`{"name": "...", "scopes": ["temp.create"]}`，明文仅返回一次） |
| PATCH | `/api/v1/admin/tokens/{id}` | 重命名/调整权限/启用停用 |
| DELETE | `/api/v1/admin/tokens/{id}` | 删除令牌（立即失效） |
| GET | `/api/v1/admin/config` | 查看配置（脱敏） |
| PUT | `/api/v1/admin/config` | 热更新白名单配置 |
| POST | `/api/v1/admin/cleanup/run` | 立即执行过期地址清理 |

## 全局 API Key

`integration.api_key` 是全局密钥，权限等同管理令牌，并额外可用于创建短效/长效邮箱：

- `Authorization: Bearer <global key>`：可登录管理面板、调用全部管理 API。
- `X-API-Key: <global key>`：适合脚本/外部系统，同样拥有全部管理权限。

在「系统配置 → 全局 API Key」查看状态或重新生成；旧密钥立即失效。
项目令牌（下一节）只能创建邮箱，不能访问管理 API。

## API 令牌（/admin/tokens）

面板可以为不同项目分别签发 API 令牌。与管理令牌/全局 API Key 不同，
项目令牌只能创建邮箱，不能访问管理 API：

- 创建时填写项目名称，并勾选权限：**创建短效邮箱**（`temp.create`）和/或
  **创建长效邮箱**（`permanent.create`）。令牌只能执行被勾选的操作。
- 明文令牌只在创建时显示一次，数据库只保存 SHA-256 哈希；之后无法找回，只能重新创建。
- 可以随时停用、重新启用或删除某个令牌，使用该令牌的请求会立即返回 401。
- 调用方式：在 `X-API-Key` 请求头中携带令牌。
  - 短效：`POST /api/v1/api/temp-addresses`；公开域名可不带令牌，私密域名必须携带，
    也可在 `POST /api/v1/addresses` 时携带 `X-API-Key`。
  - 长效：`POST /api/v1/api/addresses`，或在 `POST /api/v1/permanent-addresses` 时携带
    `X-API-Key`（用于私密域名）。
- 全局 API Key（`integration.api_key`）拥有完整管理权限，也可创建短效/长效邮箱；
  它在令牌页面下方单独标注，可在「系统配置 → 全局 API Key」中重新生成。

## 长效邮箱

- 用户可在 `/mailbox` 自助创建长效邮箱（公开域名无需密钥，按 IP 限流）；外部系统用
  `POST /api/v1/api/addresses` + `X-API-Key` 创建。
- 私密域名的长效邮箱必须携带具备 `permanent.create` 权限的令牌；短效邮箱同样必须携带
  `temp.create` 权限的令牌。
- 地址永久保留，邮件按「系统配置 → 长效邮箱邮件保留天数」自动清理（默认 30 天，
  配置键 `tempmail.permanent_email_retention_days`，该值可在面板修改）。
- 地址管理页对长效邮箱显示「长效」徽章与「永不过期」，普通临时地址仍显示剩余有效期。

## 长效地址管理（/admin/mailboxes）

除「地址管理」外，面板为长效邮箱提供了独立页面：

- **概览卡片**：长效地址总数、邮件总数与未读数、占用存储、当前邮件保留期（含「立即清理一次」按钮，直接执行保留期清理）。
- **创建邮箱**：填写用户名并选择域名即可创建；返回的**访问令牌只显示一次**，它是之后读取该邮箱的唯一凭证（页面会提示并支持一键复制）。
- **列表**：每个邮箱的邮件数、未读数、占用存储、创建时间与最近收信时间；支持按地址搜索与分页。
- **清除邮件（保留地址）**：删掉该邮箱的全部邮件但保留地址，适合「地址继续用、历史邮件清空」的场景。
- **删除邮箱**：连同地址与全部邮件永久删除（有二次确认）。

对应管理 API：`GET/POST /api/v1/admin/permanent-addresses`、
`GET /api/v1/admin/permanent-addresses/stats`、
`POST /api/v1/admin/permanent-addresses/{id}/purge-emails`、
`POST /api/v1/admin/permanent-addresses/run-retention`（均需管理令牌）。
