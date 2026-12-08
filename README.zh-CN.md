# WGTemporaryEmail

一个隐私优先、可自托管的临时邮箱服务。

**示范站点：[https://mail.minecraft.fashion](https://mail.minecraft.fashion/)** · API 文档：[https://mail.minecraft.fashion/api](https://mail.minecraft.fashion/api) · 管理面板：`https://mail.minecraft.fashion/admin`

WGTemporaryEmail 基于两个优秀的开源项目整合构建，并扩展为一个完整、可上线的产品：

| 源项目 | 角色 | 本项目的扩展 |
|---|---|---|
| [Lm36/tempmail-server](https://github.com/Lm36/tempmail-server) | 后端（FastAPI API + Go MX 服务器 + PostgreSQL） | 管理 API（`/api/v1/admin/*`）、首次配置向导、配置热更新、长效邮箱与短期域名邮箱、API 令牌、通配符与私密域名、限流与 CPU 自适应准入、维护模式、存储上限自动清理、安全加固 |
| [Lm36/mailbucket](https://github.com/Lm36/mailbucket) | 用户前端（Next.js 15） | 集成进 `web/`、同源 API 调用、静态导出由 nginx 托管、16 语言管理面板 `/admin`、首次向导 `/setup`、XSS 消毒（DOMPurify）、16 语言国际化 |

所有项目均为 MIT 许可，保留原作者版权声明。感谢 [Lm36](https://github.com/Lm36) 的出色工作。

## 功能特性

- **符合 RFC 的 MX 服务器** - 在 25 端口接收任意邮件服务商投递的邮件
- **临时邮箱** - 无需注册即可获得地址，支持自定义用户名，收件箱支持附件、原始邮件下载、DKIM/SPF/DMARC 徽章、暗色模式
- **长效邮箱** - 地址永久保留，用它的令牌可在任何设备登录
- **短期域名邮箱池** - 最多 50 万个域名组成一个池，队列把最久未使用的域名分给每个新邮箱；自动 MX 检查会把失效的域名停用、恢复后重新启用
- **域名** - 支持精确域名、通配符（`*.example.com`）和私密域名；停用域名不影响已有地址；批量导入；MX 记录检查
- **API 与令牌** - 按项目划分的令牌、全局 API 密钥，以及带一键测试的在线 API 文档
- **管理面板**（16 语言）- 实时与窗口统计、主机负载、邮件/地址/域名管理、限流、配置热更新、手动清理
- **限流与负载保护** - 独立页面上的按 IP 限流、CPU 自适应准入和多 worker API，让站点在高负载下依然响应
- **首次配置向导** - 在浏览器中完成域名、主机名、管理令牌与面板域名的配置
- **Let's Encrypt 自动化** - 后台一键签发、自动续期，MX 与面板 HTTPS 共用一张证书；续期后 MX 无需重启
- **存储控制** - `max_storage_mb` 上限，最旧邮件自动清理；另有单地址邮件数上限；短期域名池有独立的上限
- **访问控制** - 绑定面板域名后，可屏蔽 IP/其他域名对用户面板的访问；管理面板与 API 始终可达
- **维护模式** - 一个开关就让访客的页面和 API 请求都返回维护提示（按访客语言显示），后台与收信照常运行
- **安全** - 速率限制、XSS 消毒、ORM 防注入、令牌常量时间比较、容器非 root 运行、强制数据库密码、无弱默认值
- **16 种语言** - English、简体中文、繁體中文、日本語、한국어、Español、Français、Deutsch、Português、Русский、العربية（RTL）、हिन्दी、Italiano、Türkçe、Bahasa Indonesia、Tiếng Việt

## 架构

```
公网
  │
  ├─ :25  ───────────────► mx     (Go SMTP，每 5 秒热重载 config.yaml)
  │
  └─ :80 / :443 ────────► web    (nginx：静态前端 + 反向代理)
       ├─ /                  用户面板（16 语言）
       ├─ /short             短期域名邮箱
       ├─ /admin             管理面板（16 语言）
       ├─ /setup             首次配置向导
       ├─ /api/* ──────────► api    (FastAPI，仅内网)
       ├─ /docs、/openapi.json ──► api    (Swagger)
       └─ /.well-known/acme-challenge/  (供 certbot 边车验证)
            │
            └──► postgres（仅内网）
```

- `api` 与 `postgres` 不映射宿主端口，全部经 nginx 访问。
- `certbot` 边车通过 HTTP-01 webroot 方式签发/续期证书；证书或配置变化时 `web` 自动热重载 nginx。

## 部署

### 环境要求

- 一个可管理 DNS 的域名（收信必须配 MX 记录）
- 一台有公网 IP 的 VPS；**25** 与 **80** 端口可达（面板 HTTPS 需要 443）
- Docker + Docker Compose，约 1 GB 内存（小机器建议加 swap）、数 GB 磁盘

### 方式 A：交互式安装脚本

```bash
git clone https://github.com/weige0831/WGTemporaryEmail.git
cd WGTemporaryEmail
./setup.sh
```

脚本会询问收信域名、邮件主机名、Web 端口、CORS、TLS 选项，随后生成 `config.yaml`（含随机管理令牌）与 `.env`、打印 DNS 记录，并执行 `docker compose up -d`。

### 方式 B：手动配置

```bash
git clone https://github.com/weige0831/WGTemporaryEmail.git
cd WGTemporaryEmail
cp config.yaml.example config.yaml
cp .env.example .env
# 1) 编辑 config.yaml：domains、server.hostname、admin.token、数据库密码
# 2) 编辑 .env：DB_PASSWORD（必填）、WEB_PORT（默认 80）
mkdir -p certs
docker compose up -d --build
```

首次访问会进入 **/setup 配置向导**（示例配置默认 `setup.initialized: false`），在浏览器中填写同样的内容即可。

### DNS 记录

```
mail.你的域名.     IN  A    <服务器 IP>      # 邮件主机名
你的域名.          IN  MX  10 mail.你的域名.
```

同时请向 VPS 服务商申请把服务器 IP 的反解（PTR）设置为 `mail.你的域名`。

### 启用 TLS / 面板 HTTPS

1. 管理面板 → 系统配置 → 面板访问域名：填写如 `mail.你的域名`，并在 DNS 中把该域名 A 记录指向服务器
2. TLS 证书卡片 → 填写邮箱 → **签发 / 续期证书**（SAN 证书同时覆盖邮件主机名与面板域名）
3. 打开 `tls.enabled` 开关。面板会提示需要重启 MX 容器才能生效；证书本身无需重启即可更新。
4. 面板 HTTPS 自动在 443 提供服务；证书自动续期

### 访问控制

管理面板 → 功能开关 → **允许通过 IP / 其他域名访问用户面板**：

- 开（默认）：任何地址都能访问用户面板
- 关：非正式域名与 IP 的访问会被重定向到正式面板域名；`/admin`、`/api/*`、`/docs` 与证书验证路径始终可从任何地址访问，绝不会把自己锁在外面

### 经端口转发（NAT、frp）时

当 25、80、443 端口经端口转发到达服务器时，所有连接在服务器看来都来自转发器的地址：日志里所有邮件只有一个来源，按 IP 的限制（`max_messages_per_hour_per_ip`、`max_connections_per_ip` 以及 nginx 的限流）会把所有人算作同一个客户端。如果转发器能发送 **PROXY protocol** 头（frp：`transport.proxyProtocolVersion = "v1"`），在 `.env` 中设置 `PROXY_PROTOCOL=1`，`mx` 和 `web` 容器就会从头里取到每个客户端自己的地址。只能在转发器同时开启的情况下设置：不带该头的连接会被关闭。`server.max_connections_per_ip`（默认 0，即关闭）正是为这种部署准备的。

### 邮件中的图片

显示邮件时，来自其他服务器的图片默认不加载，因为加载图片会让发件人知道邮件已被打开。读者可以对单封邮件选择“显示图片”（邮件上方的按钮）。想让所有邮件直接加载，在 `.env` 中为 `web` 容器设置 `REMOTE_IMAGES=true`。

### 日志与磁盘自动清理

- 邮件数据：过期地址自动删除，全站总量受 `max_storage_mb` 上限约束（默认 1 GB），最旧邮件优先清理
- 容器日志：每个服务按 10 MB × 3 个文件轮转（单容器最多 30 MB）
- 构建缓存：每周自动执行 `docker system prune` + `docker builder prune`（cron）
- apt 缓存：每月自动执行 `apt-get autoclean`（cron）
- journald 限制为 200 MB；以上配置由 `setup.sh` 自动完成

### 更新

```bash
cd WGTemporaryEmail
git pull
# 按顺序执行数据库迁移（全部执行也没问题：每个迁移都是幂等的；
# 006 和 007 使用 CONCURRENTLY / VACUUM，不要加 psql -1）
for f in db/migrations/*.sql; do
  docker compose exec -T postgres psql -U tempmail -d tempmail < "$f"
done
docker compose build
docker compose up -d --force-recreate
```

数据库迁移位于 `db/migrations/`，全部幂等可重复执行，只有从旧版本升级时才需要；全新安装由 `db/init/schema.sql` 建好完整结构。有两点需要知道：

- 如果 1.6 版本的 `domain`/`domain_rev` 列不存在（迁移 007），API 会拒绝启动，而不是继续接收无法存储的邮件。
- 短期域名模块需要迁移 009、010、011 和 012。缺少它们时该模块返回 503，其余功能照常；请在升级到 1.6.16 镜像之前执行 010、升级到 1.6.29 镜像之前执行 011，因为该模块的接口会读取它们添加的列。升级到 1.10.0 镜像之前也要先执行 012。

内存或磁盘较小的 VPS 可以在本机构建前端（`cd web && npm run build`），再用预构建覆盖文件（`docker-compose.prebuilt.yml`）部署 `web/out`；参见 [docs/deployment.md](docs/deployment.md#low-disk-deployments-prebuilt-frontend)。

### 卸载

```bash
docker compose down -v   # -v 会同时删除所有邮件数据
```

## 域名

域名在 `config.yaml` 中配置，并在管理面板的域名页面管理（单个添加或批量导入，每行一个）。

- **精确域名**：`your-domain.com` 接收发给 `user@your-domain.com` 的邮件。
- **通配符**：`*.example.com` 接收任意子域名的邮件，地址创建在具体的子域名上。它需要自己的 MX 记录：`*.example.com. IN MX 10 <mail host>`。
- **私密域名**：不会出现在 `GET /api/v1/domains` 中，只有带对应权限的令牌才能在其上创建地址。
- **停用**（`disabled_domains`）：只阻止创建新地址，已有地址继续收信，域名可以逐步下线。
- **MX 检查**：面板通过服务器自己的解析器查询每个域名的 MX 记录，并与 `server.hostname` 比对，DNS 还没配好的域名一眼就能看出来。

## 统计、限流与负载保护

- **统计**：仪表盘显示实时数据（活跃地址、已存邮件、最近 24 小时邮件）和 1 天、7 天、30 天、一年或全部时间的窗口统计（`GET /api/v1/admin/stats/overview?window=7d`）。计数随事件发生时写入，清理之后数据依然保留。
- **主机负载**：仪表盘显示服务器的 CPU 和内存使用情况。
- **限流**：独立页面 `/admin/rate-limits` 上有六个按 IP 的限制——地址创建、长效地址创建、API 创建、安装向导、后台、邮件读取；0 表示关闭该限制。
- **负载保护**：后台采样主机 CPU，并动态调整 API 接纳多少脚本请求（`adaptive.enabled`、`adaptive.start_cpu_percent`），脚本繁忙时浏览器依然能得到响应。API 默认运行两个 worker（`API_WORKERS`）。

## 长效邮箱与集成 API

除自动过期的临时邮箱外，服务还提供**长效邮箱**：地址永久保留，邮件在保留期（`tempmail.permanent_email_retention_days`，默认 30 天）后自动删除。可用 `tempmail.max_permanent_addresses` 限制长效邮箱总数（0 表示不限制）。

- **网页端**：`/mailbox` —— 自选用户名创建，保存访问令牌，之后在任何设备用令牌登录。收件箱与临时邮箱一致（搜索、自动刷新、HTML/纯文本、附件、下载原始邮件）。
- **API（需鉴权）**：在管理面板 → **API 令牌** 创建一个限定权限的令牌（`temp.create` / `permanent.create`），以 `X-API-Key` 请求头发送。
  - 临时邮箱：`POST /api/v1/api/temp-addresses`
  - 长效邮箱：`POST /api/v1/api/addresses`，请求体 `{"username": "...", "domain": "..."}`
- **全局 API 密钥**：config.yaml 中的 `integration.api_key` 拥有完整的管理权限（设置、域名、清理等），也可以创建两类邮箱。以 `Authorization: Bearer` 或 `X-API-Key` 发送。项目令牌只能创建邮箱。
- 在网页上直接创建邮箱无需密钥，按 IP 限流。

### API 创建总开关

- `integration.allow_creation`（默认 true）：关闭后，所有通过 API 密钥创建临时地址的请求都会被拒绝。
- 关闭后网页照常可用：自带页面会表明身份，直接的 API 调用不会。这样在挡住脚本的同时站点仍可使用；它不是安全边界。

## 短期域名邮箱

一个独立的模块，用于管理大量域名（数千个）组成的域名池。它与上面的临时邮箱、长效邮箱相互独立：有自己的表、自己的设置（config.yaml 中的 `shortmail`，在自己的页面上修改），其他接口不会列出或提供它。

域名池里的每个域名都是一个独立的可注册域名，它们的后缀都收录在 Public Suffix List（PSL）里。所以这里的每个邮箱都是独立域名上的地址，而不是大家共用的同一个域名下的又一个地址。

- 导入后约 1 秒开始检查，整批检查完后一起进入域名池。
- **域名**在 `/admin/short-domains` 添加，或用 `POST /api/v1/short/domains`（请求体 `{"domains": ["a.com", "b.com"]}`，单次最多 5,000 个），需要带 `short.domains.manage` 权限的令牌。域名池最多 50 万个域名。
- **分类**：`shortmail.categories` 按域名后缀给域名分组：域名以某个分类的任一后缀结尾就归入该分类（必须在点的边界上，名字中间恰好含有同样的字母不算），同时匹配多个分类时以列表中靠前的为准。`/admin/short-domains` 的列表可以按分类、单个后缀、状态或域名的一部分搜索来筛选，也可以从某一行只看那一个域名。创建邮箱时同样可以限定范围：`POST /api/v1/short/addresses` 的请求体可带 `category`、`suffix` 或 `uncategorized`（三选一）。保存后立即生效：模块会把整个域名池按新列表重新归类，并把每个域名归入的分类随域名存储（迁移 011），所以无论域名池多大，按分类统计和筛选都走索引。用户页 `/short` 提供同样的选择：列出当前有可用域名的分类和后缀、未分类的域名（来自 `GET /api/v1/short/status`），或者随机。
- **MX 检查**：每个域名每 `shortmail.mx_check_minutes`（默认 480 分钟）检查一次，只有所有 MX 记录都指向本机（`server.hostname`）时才会被使用。检查本身会操作开关：记录不再指向本机的域名立即停用，3 分钟后复查一次；复查时记录已恢复就立即启用，仍未恢复则保持停用，之后只跟随常规检查。手动停用的域名不会被检查自动重新启用。大量的到期域名按每批 5,000 个分批检查，从未检查过的域名排在最前面，新导入的域名不用排在后面等。检查查询用的解析器由 `shortmail.mx_nameservers` 指定（最多 3 个 IP 地址，留空用服务器自己的）：每次检查都是一次冷查询，域名池很大时它决定一轮检查要多久；一轮用的时间超过间隔时，日志会给出警告。没有应答的查询会在 2、8、32 分钟后依次重试，直到常规间隔。已经收不到信的域名会被计数：连续 `shortmail.mx_gone_disable_after` 次（默认 15 次）检测都得到 "no MX records" 或 "domain does not exist"，域名就被永久停用——它和手动停用的域名列在一起，手动启用之前不再检测。检测得到别的结果（MX 记录恢复，或指向了别处）就重新计数；没有应答的查询既不计数也不清零。`/admin/short-domains` 的列表会显示域名已经连续几次，那里的选择可以跨页，一次就能启用或删除成千上万个域名。
  - 域名失效只会在下一次检查时被发现，所以这个间隔就是失效域名最长还会被使用的时间：默认最长 8 小时。
- **创建邮箱**：`POST /api/v1/short/addresses` 或页面 `/short`。请求体可以为空，也可以带 `category`、`suffix`（见“分类”）或 `uncategorized`（`true`：未分类的域名）三者之一来限定范围：队列取出最久未使用的域名，每个域名每分钟最多被分配 `shortmail.takes_per_domain_per_minute` 次。本分钟额度用完时返回 `429` 并带 `Retry-After`；没有可用域名时返回 `503`。准入规则与常规创建接口一致，使用模块自己的开关 `shortmail.allow_api_creation`。
- **读取邮件**：`GET /api/v1/short/{token}/emails`、`GET /api/v1/short/{token}/emails/{id}`（还有 `/raw` 和 `/attachments/{id}`）、`GET /api/v1/short/{token}/info`、`DELETE /api/v1/short/{token}`。响应的结构与常规邮箱接口相同。
- 邮箱在 `shortmail.address_lifetime_hours`（默认 12 小时）后过期，并连同邮件一起删除。
- **统计**：仪表盘把这些邮箱和邮件与其他邮箱一样统计。它们的存储有独立的上限（`shortmail.max_storage_mb`，默认 50 GB）。
- 需要 `db/migrations/009_short_domains.sql`, `db/migrations/010_short_domain_auto_disable.sql` 和 `db/migrations/011_short_domain_scale.sql` 和 `db/migrations/012_short_domain_retire.sql`；见上面的“更新”一节。

## 维护模式

config.yaml 中的 `maintenance.enabled`，或管理面板设置页最上方的开关，可以在不停服务的情况下对访客关闭站点。立即生效，也可以用同样的方式关闭。

- **页面**返回维护提示（HTTP 503，带 `Retry-After`），按访客的语言显示。
- **API**：访客的每个请求都返回 `503 {"detail": {"code": "maintenance", "message": "..."}}`；`/api/v1/health` 仍然返回 200，并带 `"maintenance": true`。
- **保持可用**：管理面板、健康检查和安装向导，所以随时可以把维护模式关掉。MX 照常收信。

## 管理面板与 API

- 管理令牌：`config.yaml` 中的 `admin.token`（由 `setup.sh` 或配置向导生成）
- 全局 API 密钥：`config.yaml` 中的 `integration.api_key`（与管理令牌权限相同，另外还能创建邮箱；项目令牌只能创建邮箱）
- 带一键在线测试的 API 文档：`/api`；Swagger：`/docs`
- 详见 [docs/admin-panel.md](docs/admin-panel.md) 与 [docs/security.md](docs/security.md)

## 备份与恢复

- **数据库**（全部地址、邮件与附件）：
  ```bash
  docker exec tempmail_db pg_dump -U tempmail tempmail | gzip > backup-$(date +%F).sql.gz
  docker exec -i tempmail_db psql -U tempmail -d tempmail < backup.sql   # 恢复
  ```
- **配置**：`config.yaml`（管理令牌、数据库密码、集成密钥）与 `.env`，请另存备份——它们不在 git 中。
- **TLS**：`certs/`（`cert.pem`、`key.pem`），丢失可在面板重新签发。

## 多语言文档

- [English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Português](README.pt.md) · [Русский](README.ru.md) · [العربية](README.ar.md) · [हिन्दी](README.hi.md) · [Italiano](README.it.md) · [Türkçe](README.tr.md) · [Bahasa Indonesia](README.id.md) · [Tiếng Việt](README.vi.md)
- [部署指南](docs/deployment.md) ([简体中文](docs/deployment.zh-CN.md)) · [管理面板](docs/admin-panel.md) · [安全说明](docs/security.md)

## Changelog

见 [CHANGELOG.md](CHANGELOG.md)。最新的安装包在 [Releases 页面](https://github.com/weige0831/WGTemporaryEmail/releases)。

## 许可证

[MIT](LICENSE) —— 基于 [Lm36/tempmail-server](https://github.com/Lm36/tempmail-server) 与 [Lm36/mailbucket](https://github.com/Lm36/mailbucket)（均为 MIT）。
