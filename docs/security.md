# 安全说明（Security）

本文档汇总本项目已实施的安全控制与部署时的安全注意事项。

## 已实施的安全控制

- **认证**：
  - 用户地址访问使用 `secrets.token_urlsafe(48)` 生成的 64 位高熵令牌
  - 管理面板令牌与全局 API Key 的比较都使用 `hmac.compare_digest`（常量时间，防时序侧信道）
  - 全局 API Key（`integration.api_key`）拥有与管理令牌相同的全权；项目 API 令牌只能创建邮箱，不能访问管理接口
- **速率限制**（内存滑动窗口，按 IP）：
  - `POST /api/v1/addresses`：每 IP 每分钟 50 次（可配置）；匿名调用 `POST /api/v1/api/temp-addresses`
    计入同一额度（1.10.1 起）
  - `/api/v1/admin/*`：API 120 次/分钟，nginx 边缘 240 次/分钟（防令牌暴力破解）
- **SQL 注入防护**：全部数据库访问走 SQLAlchemy ORM 参数化查询；LIKE 搜索对
  `%` / `_` / `\` 做了通配符转义，搜索词去掉控制字符并截到 200 个字符
- **XSS 防护**：邮件 HTML 正文渲染前经 DOMPurify 消毒；iframe 的 `sandbox` 只给
  `allow-popups allow-popups-to-escape-sandbox`（不给脚本，也不给同源），邮件里的
  链接在新标签页打开并带 `noopener noreferrer`
- **邮件里的远程图片**：默认不加载（见下文「已接受的风险」）。除了逐个筛掉之外，
  图片被拦下时邮件的框架里还会写入一条内容安全策略（`img-src data:` 等），
  由浏览器兜底：筛漏的写法也发不出请求
- **附件下载**：文件名清洗 `/`、`\` 防止路径穿越
- **越权防护**：每条邮件/附件路由都校验 token 与地址的归属关系
- **开放中继防护**：MX 在 RCPT 阶段校验域名白名单 + 地址存在性
- **配置安全**：
  - `GET /admin/config` 对所有密钥类字段脱敏（按字段名匹配 token/api_key/secret/password），包括数据库密码、管理令牌与全局 API Key；管理面板展示前还会再过滤一次
  - `PUT /admin/config` 仅允许白名单字段；`admin.token` 在白名单内，属于有意的「轮换令牌」能力（调用者必须已知当前令牌，不构成提权），面板退出后请用新令牌登录
  - 手写进 `config.yaml` 的 `admin.token` 与 `integration.api_key` 不足 16 个字符时
    （安装向导与面板的规则是 16-128），加载时即被置空：对应接口保持关闭、日志记一条
    error，直到文件里换成足够长的值（1.10.1 起）
  - `config.yaml` 读不出来（手改写坏、写到一半断电）时，读取回退到进程内最后一次
    读到的完整配置；既没有备份也一无所知时，保存设置会被拒绝（503），不会把
    整个文件覆盖成只剩这一项（1.10.1 起）
- **最小暴露**：postgres 与 api 不映射宿主端口，仅 mx(25) 与 web(80) 对外

## 容器用户与权限

`api`、`mx`、`postgres` 以非 root 用户运行（api 与 mx 为 uid 1000）。`web`(nginx) 与 `certbot` 仍以 root 运行以绑定 80/443 和写证书目录，目前仅启用 `no-new-privileges` 与网络隔离；只读根文件系统和更细的 capability 收敛仍是待完成的加固项。以下描述以 api 为例（api 为 uid 1000 的
`tempmail` 用户）。为使管理面板热更新能写回挂载的 `config.yaml`，`setup.sh`
会将该文件属主设为 uid 1000。

## 部署时的安全注意事项

1. **务必运行 `./setup.sh`** 生成随机 `DB_PASSWORD` 与管理令牌，不要沿用示例占位值。
   若手动配置，`DB_PASSWORD` 未设置时 `docker compose up` 会直接报错退出（无弱默认值）。
2. **首次配置向导**：`setup.initialized: false` 时 `/api/v1/setup/complete` 无需认证即可
   写入配置（每 IP 每分钟限 5 次）。请部署后第一时间完成向导（或使用 setup.sh 部署），
   完成后该接口即返回 403。
3. **CORS**：集成部署为同源（nginx 反代 `/api`），无需跨域。`allow_credentials`
   默认 `false`；如需跨域请显式列出前端域名，不要用 `*`。
3. **速率限制为进程内实现**：适用于单 uvicorn worker（本 compose 默认部署形态）。
   若水平扩容到多 worker/多实例，需改用共享存储（如 Redis）限流。
4. **反代 IP 透传**：`web/entrypoint.sh` 生成的 nginx 配置用 `X-Forwarded-For $remote_addr` 覆盖传递真实
   客户端 IP。若在 web 前再套一层 CDN/LB，需在那一层正确设置 `X-Forwarded-For`，
   否则限流统计的 IP 会失真。

## 速率限制一览

| 端点 | 限制 |
| --- | --- |
| `POST /api/v1/addresses` | 50 次/分钟/IP（可配置） |
| `POST /api/v1/permanent-addresses` | 20 次/分钟/IP（可配置） |
| `POST /api/v1/api/addresses`（需 X-API-Key，`permanent.create`） | 默认 API 进程不限；nginx 边缘 1200 次/分钟/IP；`max_permanent_addresses` 控制总量（新安装默认 1000） |
| `POST /api/v1/api/temp-addresses`（公开域名可匿名；私密域名需 X-API-Key/`temp.create`） | 带 X-API-Key：默认 API 进程不限，nginx 边缘 1200 次/分钟/IP；匿名调用另计入 `POST /api/v1/addresses` 的额度（1.10.1 起）；地址到期后由清理任务删除 |
| `POST /api/v1/setup/complete` | 5 次/分钟/IP；nginx 边缘 240 次/分钟/IP |
| `/api/v1/admin/*` | 120 次/分钟/IP（可配置）；nginx 边缘 240 次/分钟/IP |
| `/api/v1/{token}/*`（读取/下载） | 300 次/分钟/IP（可配置） |
| nginx 边缘限流 | `/api/` 1200 次/分钟/IP（突发 600）、每 IP 120 并发；`/api/v1/api/` 1200 次/分钟/IP（突发 600）；`/api/v1/setup/` 与 `/api/v1/admin/` 240 次/分钟/IP（突发 120）。设 `EDGE_LIMITS_ENABLED=false` 可整体关闭 |

API 令牌按项目独立签发（管理面板 → API 令牌），每个令牌只有勾选的创建权限；数据库只保存
SHA-256 哈希，明文仅在创建时显示一次。私密域名不会出现在公开域名列表，短效与长效创建都
必须携带具备对应权限的令牌。令牌可随时停用或删除，下一次请求立即失效。带
`short.domains.manage` 的令牌可以读取整个域名池、增删改池内域名（删除会连带其上的邮箱）
并触发复检，请只签发给可信的项目；它做的每次改动都在 API 日志里记下令牌名称
（`Short-domain API, token "…"`，1.10.1 起），密钥本身不会写进日志。

## 首次安装的抢注防护

镜像为未初始化的实例生成一次性安装密钥（`setup.key`），并在启动日志中打印：
`docker compose logs api | grep 'Setup key'`。向导必须提交该密钥才能完成初始化，
因此互联网上的陌生人无法抢先接管一个刚部署好的实例。

## 令牌与日志

- 邮箱令牌是 URL 路径的一部分（`/api/v1/{token}/...`）。nginx 访问日志通过
  `map` 规则把该段替换为 `<token>`，API 容器则完全关闭了 uvicorn 访问日志，
  避免邮箱凭据落进 `docker logs`。
- 管理令牌、全局 API Key 只保存在浏览器 localStorage，请勿在共享设备上登录管理面板。

## 已接受的风险与剩余加固项（附理由）

以下项目经评估后选择保留，理由一并记录，便于后续复核：

- **PostgreSQL 使用镜像默认的超级用户**：`tempmail` 角色由官方镜像创建为超级用户。
  数据库端口未对外暴露、应用全部使用参数化查询（已核查无字符串拼接），且
  没有提供更低权限角色的可行路径（对象属主即该角色）。若要彻底收敛，需要
  自行初始化角色并在 `db/init` 中授权。
- **令牌明文存储**：`addresses.token` 以明文入库。同一库里本来就存放着邮件
  正文，因此哈希化带来的边际收益很小；同时系统提供的是"令牌即邮箱"的模型。
  代价是：拿到数据库即可读任意邮箱——这与拿到数据库即可读全部邮件等价。
- **邮箱 HTML 中的远程图片**：默认不加载（`web.remote_images: false`）：追踪像素被换成
  提示，读者可以在这封邮件里点「显示图片」。接受的风险是读者点了之后：那一刻发件人能
  知道邮件被打开。拦截由两层组成——筛掉指向其他服务器的图片与样式地址（包括没写完的
  `url(`、`image-set(`、`@font-face`，以及 `srcset` 里用反斜杠写出的地址），加上邮件
  框架内的内容安全策略（`img-src data:`）由浏览器兜底。
- **web/certbot 容器**：仍为 root + 可写根文件系统；建议后续迁移到只读根文件系统、
  最小 capability 集和非 root nginx。
- **MX 配置文件**：仍挂载完整 `config.yaml`，其中包含管理令牌与全局 API Key；
  如 MX 被攻陷可获得管理权限。建议后续生成仅含 domains/database/server/tls 的
  独立 MX 配置。
- **MIME 存储放大**：同一封多收件人邮件仍按收件人重复存储；已有内联存储上限和
  存储清理兜底，但长期方案是消息去重后多对多关联。
- **`X-Forwarded-For` 直接采信第一个值**：nginx 以 `$remote_addr` 覆盖写入，
  且 api 端口未发布；仅当有人额外加一层会"追加"而非"覆盖"的代理时才会失效。
- **`setup.sh` 的宿主 certbot 路径**：与容器内 certbot 各自管理证书目录，二者
  不共享续期状态；容器化路径（面板一键签发）是推荐方式，宿主路径仅为兼容保留。

## 容器隔离现状

- `web`(nginx) 不再挂载 `config.yaml`：api 容器会把 nginx 需要的开关
  （`WEB_HOSTNAME`、`ALLOW_IP`、`TLS_ENABLED`、`TLS_SELF_SIGNED`、`DOCS_ENABLED`）写入
  共享卷里的 `web-config.env`，前端容器因此拿不到数据库密码与管理令牌。
- **只有受信任的证书才强制 HTTPS**：`TLS_SELF_SIGNED=true` 时（占位证书、尚未签发的
  自签证书）nginx 不做 HTTP→HTTPS 跳转、也不下发 HSTS。否则全新实例和管理面板会被
  浏览器证书警告挡在门外，而这些页面恰恰是签发正式证书的入口。证书由面板签发后，
  api 检测到证书变化会重写该文件，nginx 在 20 秒内自动切换到强制 HTTPS + HSTS
  （两条自检：`openssl x509 -in certs/cert.pem -noout -subject -issuer`，主体与颁发者
  相同即视为自签；api 容器内完成判断，因为 nginx 镜像不含 openssl/python）。
- 网络分为 `frontend`（web↔api）、`backend`（api↔mx↔postgres）和 `egress`（certbot），
  被攻陷的 nginx 无法直连数据库，certbot 也不再能直连数据库/API。
- `api`/`mx` 以只读根文件系统 + `cap_drop: ALL` + `no-new-privileges` 运行，
  并设置了内存与 PID 上限。
- `certs/` 以只读方式挂载进 web，自签名占位证书保存在镜像内部目录，
  前端容器无法替换 MX 信任的证书。

以上限流值都可在**管理面板 → 系统配置 → 限流**或 `config.yaml` 的 `rate_limits:` 段调整
（0 表示关闭该限制），修改后**立即生效**，无需重启。注意限流按**客户端 IP** 计算：
公司网络/移动网络等共享出口 IP 的用户会共用同一额度，因此创建类限制建议留出余量。
如果服务前面还有一层会「追加」而非「覆盖」`X-Forwarded-For` 的代理，需要相应调整
`api/app/rate_limit.py` 的取值逻辑。

## 数据库连接池与自愈

- API 默认 **2 个 uvicorn worker**；每个 worker 的连接池为
  `pool_size + max_overflow`（默认 10 + 10 = 20），加 MX 的 10 个连接与
  20 个管理/autovacuum 余量，总计不超过 PostgreSQL 默认的 100 连接。
  `pool_timeout` 为 10 秒：拿不到连接时快速报错，不会长时间挂起。
- Postgres 设置了 `idle_in_transaction_session_timeout=60s`：任何被挂起请求
  遗留的空闲事务会自动终止，不会永久占住连接槽位。
- `FAULTHANDLER_SECONDS`（compose 默认 120）会让 API 定期把所有线程栈打进容器
  日志；连接池使用率达到 80% 时看门狗也会告警并转储线程栈，便于定位"卡住"问题。
- 若需调整池大小：改 `config.yaml` 的 `database.pool_size / max_overflow`，
  并同步确保 Postgres 的 `max_connections`（默认 100；启动时会按 API_WORKERS 校验总预算）足够容纳。
