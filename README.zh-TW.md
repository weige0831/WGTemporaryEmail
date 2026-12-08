# WGTemporaryEmail

一個隱私優先、可自行架設的拋棄式臨時信箱服務。

**示範站點：[https://mail.minecraft.fashion](https://mail.minecraft.fashion/)** · API 文件：[https://mail.minecraft.fashion/api](https://mail.minecraft.fashion/api) · 管理面板：`https://mail.minecraft.fashion/admin`

WGTemporaryEmail 基於兩個優秀的開源專案整合建構，並擴充為一個完整、可直接上線的產品：

| 原始專案 | 角色 | 本專案的擴充 |
|---|---|---|
| [Lm36/tempmail-server](https://github.com/Lm36/tempmail-server) | 後端（FastAPI API + Go MX 伺服器 + PostgreSQL） | 管理 API（`/api/v1/admin/*`）、首次設定精靈、設定熱更新、長效信箱與短期網域信箱、API 權杖、萬用字元與私人網域、限流與 CPU 自適應准入、維護模式、儲存上限自動清理、安全強化 |
| [Lm36/mailbucket](https://github.com/Lm36/mailbucket) | 使用者前端（Next.js 15） | 整合進 `web/`、同源 API 呼叫、靜態匯出由 nginx 託管、16 語言管理面板 `/admin`、首次精靈 `/setup`、XSS 消毒（DOMPurify）、16 語言國際化 |

所有專案皆為 MIT 授權，保留原作者版權聲明。感謝 [Lm36](https://github.com/Lm36) 的出色工作。

## 功能特性

- **符合 RFC 的 MX 伺服器** - 於 25 連接埠接收任何郵件服務商投遞的郵件
- **臨時信箱** - 不需註冊即可取得地址，支援自訂使用者名稱，收件匣支援附件、原始郵件下載、DKIM/SPF/DMARC 徽章、暗色模式
- **長效信箱** - 地址永久保留，用它的權杖可在任何裝置登入
- **短期網域信箱池** - 最多 50 萬個網域組成一個池，佇列把最久未使用的網域分給每個新信箱；自動 MX 檢查會把失效的網域停用、恢復後重新啟用
- **網域** - 支援精確網域、萬用字元（`*.example.com`）與私人網域；停用網域不影響既有地址；批次匯入；MX 記錄檢查
- **API 與權杖** - 依專案劃分的權杖、全域 API 金鑰，以及帶一鍵測試的線上 API 文件
- **管理面板**（16 語言）- 即時與區間統計、主機負載、郵件/地址/網域管理、限流、設定熱更新、手動清理
- **限流與負載保護** - 獨立頁面上的按 IP 限流、CPU 自適應准入與多 worker API，讓站點在高負載下依然有回應
- **首次設定精靈** - 在瀏覽器中完成網域、主機名稱、管理權杖與面板網域的設定
- **Let's Encrypt 自動化** - 後台一鍵簽發、自動續期，MX 與面板 HTTPS 共用一張憑證；續期後 MX 無需重新啟動
- **儲存控制** - `max_storage_mb` 上限，最舊郵件自動清理；另有單一地址郵件數上限；短期網域池有獨立的上限
- **存取控制** - 綁定面板網域後，可封鎖 IP/其他網域對使用者面板的存取；管理面板與 API 永遠可達
- **維護模式** - 一個開關就讓訪客的頁面和 API 請求都回傳維護提示（依訪客語言顯示），後台與收信照常運作
- **安全** - 速率限制、XSS 消毒、ORM 防注入、權杖常數時間比較、容器非 root 執行、強制資料庫密碼、無弱預設值
- **16 種語言** - English、简体中文、繁體中文、日本語、한국어、Español、Français、Deutsch、Português、Русский、العربية（RTL）、हिन्दी、Italiano、Türkçe、Bahasa Indonesia、Tiếng Việt

## 架構

```
網際網路
  │
  ├─ :25  ───────────────► mx     (Go SMTP，每 5 秒熱重載 config.yaml)
  │
  └─ :80 / :443 ────────► web    (nginx：靜態前端 + 反向代理)
       ├─ /                  使用者面板（16 語言）
       ├─ /short             短期網域信箱
       ├─ /admin             管理面板（16 語言）
       ├─ /setup             首次設定精靈
       ├─ /api/* ──────────► api    (FastAPI，僅內網)
       ├─ /docs、/openapi.json ──► api    (Swagger)
       └─ /.well-known/acme-challenge/  (供 certbot 邊車驗證)
            │
            └──► postgres（僅內網）
```

- `api` 與 `postgres` 不映射宿主連接埠，全部經 nginx 存取。
- `certbot` 邊車以 HTTP-01 webroot 方式簽發/續期憑證；憑證或設定變化時 `web` 自動熱重載 nginx。

## 部署

### 環境需求

- 一個可管理 DNS 的網域（收信必須設定 MX 記錄）
- 一台有公網 IP 的 VPS；**25** 與 **80** 連接埠可達（面板 HTTPS 需要 443）
- Docker + Docker Compose，約 1 GB 記憶體（小機器建議加 swap）、數 GB 磁碟

### 方式 A：互動式安裝腳本

```bash
git clone https://github.com/weige0831/WGTemporaryEmail.git
cd WGTemporaryEmail
./setup.sh
```

腳本會詢問收信網域、郵件主機名稱、Web 連接埠、CORS、TLS 選項，接著產生 `config.yaml`（含隨機管理權杖）與 `.env`、列印 DNS 記錄，並執行 `docker compose up -d`。

### 方式 B：手動設定

```bash
git clone https://github.com/weige0831/WGTemporaryEmail.git
cd WGTemporaryEmail
cp config.yaml.example config.yaml
cp .env.example .env
# 1) 編輯 config.yaml：domains、server.hostname、admin.token、資料庫密碼
# 2) 編輯 .env：DB_PASSWORD（必填）、WEB_PORT（預設 80）
mkdir -p certs
docker compose up -d --build
```

首次存取會進入 **/setup 設定精靈**（範例設定預設 `setup.initialized: false`），在瀏覽器中填寫同樣的內容即可。

### DNS 記錄

```
mail.你的網域.     IN  A    <伺服器 IP>      # 郵件主機名稱
你的網域.          IN  MX  10 mail.你的網域.
```

同時請向 VPS 服務商申請把伺服器 IP 的反解（PTR）設定為 `mail.你的網域`。

### 啟用 TLS / 面板 HTTPS

1. 管理面板 → 系統設定 → 面板存取網域：填寫如 `mail.你的網域`，並於 DNS 中把該網域 A 記錄指向伺服器
2. TLS 憑證卡片 → 填寫信箱 → **簽發 / 續期憑證**（SAN 憑證同時涵蓋郵件主機名稱與面板網域）
3. 開啟 `tls.enabled` 開關。面板會提示需要重新啟動 MX 容器才會生效；憑證本身不需要重新啟動即可更新。
4. 面板 HTTPS 自動於 443 提供服務；憑證自動續期

### 存取控制

管理面板 → 功能開關 → **允許透過 IP / 其他網域存取使用者面板**：

- 開（預設）：任何位址都能存取使用者面板
- 關：非正式網域與 IP 的存取會被重新導向到正式面板網域；`/admin`、`/api/*`、`/docs` 與憑證驗證路徑永遠可從任何位址存取，絕不會把自己鎖在外面

### 經連接埠轉送（NAT、frp）時

當 25、80、443 連接埠經轉送到達伺服器時，所有連線在伺服器看來都來自轉送器的位址：日誌裡所有郵件只有一個來源，按 IP 的限制（`max_messages_per_hour_per_ip`、`max_connections_per_ip` 以及 nginx 的限流）會把所有人算作同一個用戶端。如果轉送器能傳送 **PROXY protocol** 標頭（frp：`transport.proxyProtocolVersion = "v1"`），在 `.env` 中設定 `PROXY_PROTOCOL=1`，`mx` 與 `web` 容器就會從標頭取得每個用戶端自己的位址。只能在轉送器同時啟用時設定：不含該標頭的連線會被關閉。`server.max_connections_per_ip`（預設 0，即關閉）正是為這種部署準備的。

### 郵件中的圖片

顯示郵件時，來自其他伺服器的圖片預設不載入，因為載入圖片會讓寄件者知道郵件已被開啟。讀者可以對單封郵件選擇「顯示圖片」（郵件上方的按鈕）。若想讓所有郵件直接載入，在 `.env` 中為 `web` 容器設定 `REMOTE_IMAGES=true`。

### 日誌與磁碟自動清理

- 郵件資料：過期地址自動刪除，全站總量受 `max_storage_mb` 上限約束（預設 1 GB），最舊郵件優先清理
- 容器日誌：每個服務以 10 MB × 3 個檔案輪轉（單一容器最多 30 MB）
- 建置快取：每週自動執行 `docker system prune` + `docker builder prune`（cron）
- apt 快取：每月自動執行 `apt-get autoclean`（cron）
- journald 限制為 200 MB；以上設定由 `setup.sh` 自動完成

### 更新

```bash
cd WGTemporaryEmail
git pull
# 依順序執行資料庫遷移（全部執行也沒問題：每個遷移都是冪等的；
# 006 和 007 使用 CONCURRENTLY / VACUUM，不要加 psql -1）
for f in db/migrations/*.sql; do
  docker compose exec -T postgres psql -U tempmail -d tempmail < "$f"
done
docker compose build
docker compose up -d --force-recreate
```

資料庫遷移位於 `db/migrations/`，全部冪等可重複執行，只有從舊版本升級時才需要；全新安裝由 `db/init/schema.sql` 建好完整結構。有兩點需要知道：

- 如果 1.6 版本的 `domain`/`domain_rev` 欄位不存在（遷移 007），API 會拒絕啟動，而不是繼續接收無法儲存的郵件。
- 短期網域模組需要遷移 009、010、011 和 012。缺少它們時該模組回傳 503，其餘功能照常；請在升級到 1.6.16 映像檔之前執行 010、升級到 1.6.29 映像檔之前執行 011，因為該模組的端點會讀取它們新增的欄位。升級到 1.10.0 映像檔之前也要先執行 012。

記憶體或磁碟較小的 VPS 可以在本機建置前端（`cd web && npm run build`），再用預先建置的覆寫檔（`docker-compose.prebuilt.yml`）部署 `web/out`；請見 [docs/deployment.md](docs/deployment.md#low-disk-deployments-prebuilt-frontend)。

### 解除安裝

```bash
docker compose down -v   # -v 會同時刪除所有郵件資料
```

## 網域

網域在 `config.yaml` 中設定，並在管理面板的網域頁面管理（單獨新增或批次匯入，每行一個）。

- **精確網域**：`your-domain.com` 接收寄給 `user@your-domain.com` 的郵件。
- **萬用字元**：`*.example.com` 接收任意子網域的郵件，地址建立在具體的子網域上。它需要自己的 MX 記錄：`*.example.com. IN MX 10 <mail host>`。
- **私人網域**：不會出現在 `GET /api/v1/domains` 中，只有帶對應權限的權杖才能在其上建立地址。
- **停用**（`disabled_domains`）：只阻止建立新地址，既有地址繼續收信，網域可以逐步下線。
- **MX 檢查**：面板透過伺服器自己的解析器查詢每個網域的 MX 記錄，並與 `server.hostname` 比對，DNS 還沒設好的網域一眼就能看出來。

## 統計、限流與負載保護

- **統計**：儀表板顯示即時資料（活躍地址、已存郵件、最近 24 小時郵件）和 1 天、7 天、30 天、一年或全部時間的區間統計（`GET /api/v1/admin/stats/overview?window=7d`）。計數在事件發生時寫入，清理之後資料依然保留。
- **主機負載**：儀表板顯示伺服器的 CPU 和記憶體使用情形。
- **限流**：獨立頁面 `/admin/rate-limits` 上有六個按 IP 的限制——地址建立、長效地址建立、API 建立、設定精靈、後台、郵件讀取；0 表示關閉該限制。
- **負載保護**：背景取樣主機 CPU，並動態調整 API 接納多少腳本請求（`adaptive.enabled`、`adaptive.start_cpu_percent`），腳本繁忙時瀏覽器依然能得到回應。API 預設執行兩個 worker（`API_WORKERS`）。

## 長效信箱與整合 API

除自動過期的臨時信箱外，服務另提供**長效信箱**：地址永久保留，郵件在保留期（`tempmail.permanent_email_retention_days`，預設 30 天）後自動刪除。可用 `tempmail.max_permanent_addresses` 限制長效信箱總數（0 表示不限制）。

- **網頁端**：`/mailbox` —— 自選使用者名稱建立，保存存取權杖，之後可在任何裝置以權杖登入。收件匣與臨時信箱一致（搜尋、自動重新整理、HTML/純文字、附件、下載原始郵件）。
- **API（需驗證）**：在管理面板 → **API 權杖** 建立一個限定權限的權杖（`temp.create` / `permanent.create`），以 `X-API-Key` 標頭傳送。
  - 臨時信箱：`POST /api/v1/api/temp-addresses`
  - 長效信箱：`POST /api/v1/api/addresses`，內容 `{"username": "...", "domain": "..."}`
- **全域 API 金鑰**：config.yaml 中的 `integration.api_key` 擁有完整的管理權限（設定、網域、清理等），也可以建立兩類信箱。以 `Authorization: Bearer` 或 `X-API-Key` 傳送。專案權杖只能建立信箱。
- 在網頁上直接建立信箱不需要金鑰，依 IP 限流。

### API 建立總開關

- `integration.allow_creation`（預設 true）：關閉後，所有透過 API 金鑰建立臨時地址的請求都會被拒絕。
- 關閉後網頁照常可用：內建頁面會表明身分，直接的 API 呼叫不會。這樣在擋住腳本的同時站點仍可使用；它不是安全邊界。

## 短期網域信箱

一個獨立的模組，用於管理大量網域（數千個）組成的網域池。它與上面的臨時信箱、長效信箱相互獨立：有自己的資料表、自己的設定（config.yaml 中的 `shortmail`，在自己的頁面上修改），其他端點不會列出或提供它。

網域池裡的每個網域都是一個獨立的可註冊網域，它們的後綴都收錄在 Public Suffix List（PSL）裡。所以這裡的每個信箱都是獨立網域上的地址，而不是大家共用的同一個網域下的又一個地址。

- 匯入後約 1 秒開始檢查，整批檢查完後一起進入網域池。
- **網域**在 `/admin/short-domains` 新增，或用 `POST /api/v1/short/domains`（內容 `{"domains": ["a.com", "b.com"]}`，單次最多 5,000 個），需要帶 `short.domains.manage` 權限的權杖。網域池最多 50 萬個網域。
- **分類**：`shortmail.categories` 依網域後綴為網域分組：網域以某個分類的任一後綴結尾就歸入該分類（必須在點的邊界上，名稱中間恰好含有相同的字母不算），同時符合多個分類時以清單中靠前的為準。`/admin/short-domains` 的清單可以按分類、單一後綴、狀態或網域名稱的一部分搜尋來篩選，也可以從某一列只看那一個網域。建立信箱時同樣可以限定範圍：`POST /api/v1/short/addresses` 的請求內容可帶 `category`、`suffix` 或 `uncategorized`（三選一）。儲存後立即生效：模組會把整個網域池按新清單重新歸類，並把每個網域歸入的分類隨網域儲存（遷移 011），所以無論網域池多大，按分類統計和篩選都走索引。使用者頁面 `/short` 提供同樣的選擇：列出目前有可用網域的分類和後綴、未分類的網域（來自 `GET /api/v1/short/status`），或者隨機。
- **MX 檢查**：每個網域每 `shortmail.mx_check_minutes`（預設 480 分鐘）檢查一次，只有所有 MX 記錄都指向本機（`server.hostname`）時才會被使用。檢查本身會操作開關：記錄不再指向本機的網域立即停用，3 分鐘後複查一次；複查時記錄已恢復就立即啟用，仍未恢復則保持停用，之後只跟隨常規檢查。手動停用的網域不會被檢查自動重新啟用。大量的到期網域按每批 5,000 個分批檢查，從未檢查過的網域排在最前面，新匯入的網域不用排在後面等。檢查查詢用的解析器由 `shortmail.mx_nameservers` 指定（最多 3 個 IP 位址，留空用伺服器自己的）：每次檢查都是一次冷查詢，網域池很大時它決定一輪檢查要多久；一輪用的時間超過間隔時，日誌會給出警告。沒有應答的查詢會在 2、8、32 分鐘後依次重試，直到常規間隔。已經收不到信的網域會被計數：連續 `shortmail.mx_gone_disable_after` 次（預設 15 次）檢測都得到 "no MX records" 或 "domain does not exist"，網域就被永久停用——它和手動停用的網域列在一起，手動啟用之前不再檢測。檢測得到別的結果（MX 紀錄恢復，或指向了別處）就重新計數；沒有應答的查詢既不計數也不清零。`/admin/short-domains` 的列表會顯示網域已經連續幾次，那裡的選取可以跨頁，一次就能啟用或刪除成千上萬個網域。
  - 網域失效只會在下一次檢查時被發現，所以這個間隔就是失效網域最長還會被使用的時間：預設最長 8 小時。
- **建立信箱**：`POST /api/v1/short/addresses` 或頁面 `/short`。內容可以為空，也可以帶 `category`、`suffix`（見「分類」）或 `uncategorized`（`true`：未分類的網域）三者之一來限定範圍：佇列取出最久未使用的網域，每個網域每分鐘最多被分配 `shortmail.takes_per_domain_per_minute` 次。本分鐘額度用完時回傳 `429` 並帶 `Retry-After`；沒有可用網域時回傳 `503`。准入規則與常規建立端點一致，使用模組自己的開關 `shortmail.allow_api_creation`。
- **讀取郵件**：`GET /api/v1/short/{token}/emails`、`GET /api/v1/short/{token}/emails/{id}`（還有 `/raw` 和 `/attachments/{id}`）、`GET /api/v1/short/{token}/info`、`DELETE /api/v1/short/{token}`。回應的結構與常規信箱端點相同。
- 信箱在 `shortmail.address_lifetime_hours`（預設 12 小時）後過期，並連同郵件一起刪除。
- **統計**：儀表板把這些信箱和郵件與其他信箱一樣統計。它們的儲存有獨立的上限（`shortmail.max_storage_mb`，預設 50 GB）。
- 需要 `db/migrations/009_short_domains.sql`, `db/migrations/010_short_domain_auto_disable.sql` 和 `db/migrations/011_short_domain_scale.sql` 和 `db/migrations/012_short_domain_retire.sql`；請見上面的「更新」一節。

## 維護模式

config.yaml 中的 `maintenance.enabled`，或管理面板設定頁最上方的開關，可以在不停服務的情況下對訪客關閉網站。立即生效，也可以用同樣的方式關閉。

- **頁面**回傳維護提示（HTTP 503，帶 `Retry-After`），依訪客的語言顯示。
- **API**：訪客的每個請求都回傳 `503 {"detail": {"code": "maintenance", "message": "..."}}`；`/api/v1/health` 仍然回傳 200，並帶 `"maintenance": true`。
- **保持可用**：管理面板、健康檢查和設定精靈，所以隨時可以把維護模式關掉。MX 照常收信。

## 管理面板與 API

- 管理權杖：`config.yaml` 中的 `admin.token`（由 `setup.sh` 或設定精靈產生）
- 全域 API 金鑰：`config.yaml` 中的 `integration.api_key`（與管理權杖權限相同，另外還能建立信箱；專案權杖只能建立信箱）
- 帶一鍵線上測試的 API 文件：`/api`；Swagger：`/docs`
- 詳見 [docs/admin-panel.md](docs/admin-panel.md) 與 [docs/security.md](docs/security.md)

## 備份與還原

- **資料庫**（所有地址、郵件與附件）：
  ```bash
  docker exec tempmail_db pg_dump -U tempmail tempmail | gzip > backup-$(date +%F).sql.gz
  docker exec -i tempmail_db psql -U tempmail -d tempmail < backup.sql   # 還原
  ```
- **設定**：`config.yaml`（管理權杖、資料庫密碼、整合金鑰）與 `.env`，請另行備份——它們不在 git 中。
- **TLS**：`certs/`（`cert.pem`、`key.pem`），遺失可在面板重新簽發。

## 多語言文件

- [English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Português](README.pt.md) · [Русский](README.ru.md) · [العربية](README.ar.md) · [हिन्दी](README.hi.md) · [Italiano](README.it.md) · [Türkçe](README.tr.md) · [Bahasa Indonesia](README.id.md) · [Tiếng Việt](README.vi.md)
- [部署指南](docs/deployment.md) ([简体中文](docs/deployment.zh-CN.md)) · [管理面板](docs/admin-panel.md) · [安全說明](docs/security.md)

## 更新日誌

請見 [CHANGELOG.md](CHANGELOG.md)。最新的安裝包在 [Releases 頁面](https://github.com/weige0831/WGTemporaryEmail/releases)。

## 授權

[MIT](LICENSE) —— 基於 [Lm36/tempmail-server](https://github.com/Lm36/tempmail-server) 與 [Lm36/mailbucket](https://github.com/Lm36/mailbucket)（均為 MIT）。
