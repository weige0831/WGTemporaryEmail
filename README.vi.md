# WGTemporaryEmail

Dịch vụ email tạm thời dùng một lần, tự lưu trữ và ưu tiên quyền riêng tư.

**Demo trực tiếp: [https://mail.minecraft.fashion](https://mail.minecraft.fashion/)** · Tham chiếu API: [https://mail.minecraft.fashion/api](https://mail.minecraft.fashion/api) · Bảng quản trị: `https://mail.minecraft.fashion/admin`

WGTemporaryEmail được tích hợp từ hai dự án mã nguồn mở xuất sắc và mở rộng thành một sản phẩm hoàn chỉnh, sẵn sàng cho sản xuất:

| Dự án gốc | Vai trò | Mở rộng trong dự án này |
|---|---|---|
| [Lm36/tempmail-server](https://github.com/Lm36/tempmail-server) | Backend (FastAPI API + máy chủ MX Go + PostgreSQL) | API quản trị (`/api/v1/admin/*`), trình hướng dẫn thiết lập lần đầu, cập nhật cấu hình nóng, hộp thư vĩnh viễn và hộp thư tên miền ngắn, token API, tên miền wildcard và riêng tư, giới hạn tốc độ với mức chấp nhận theo tải CPU, chế độ bảo trì, giới hạn dung lượng với dọn dẹp tự động, tăng cường bảo mật |
| [Lm36/mailbucket](https://github.com/Lm36/mailbucket) | Frontend người dùng (Next.js 15) | Tích hợp trong `web/`, gọi API cùng nguồn, bản xuất tĩnh do nginx phục vụ, bảng quản trị `/admin` bằng 16 ngôn ngữ, trình hướng dẫn `/setup`, làm sạch XSS (DOMPurify), i18n 16 ngôn ngữ |

Tất cả các dự án đều theo giấy phép MIT, giữ nguyên thông báo bản quyền gốc. Cảm ơn [Lm36](https://github.com/Lm36) vì công việc tuyệt vời.

## Tính năng

- **Máy chủ MX chuẩn RFC** - nhận thư từ mọi nhà cung cấp trên cổng 25
- **Hộp thư tạm thời** - địa chỉ không cần đăng ký, tên người dùng tự chọn, hộp thư đến có tệp đính kèm, tải thư gốc, huy hiệu DKIM/SPF/DMARC, chế độ tối
- **Hộp thư vĩnh viễn** - địa chỉ luôn được giữ; đăng nhập bằng token của nó từ mọi thiết bị
- **Bể hộp thư tên miền ngắn** - tới nửa triệu tên miền trong một bể; hàng đợi cấp cho mỗi hộp thư mới tên miền lâu không dùng nhất, và việc kiểm tra MX tự động tắt tên miền hỏng rồi bật lại khi phục hồi
- **Tên miền** - chính xác, wildcard (`*.example.com`) và riêng tư; tắt một tên miền mà không ảnh hưởng địa chỉ hiện có; nhập hàng loạt; kiểm tra bản ghi MX
- **API và token** - token theo phạm vi cho từng dự án, một khóa API toàn cục và tài liệu tham chiếu API có thử một chạm
- **Bảng quản trị** (16 ngôn ngữ) - thống kê theo thời gian thực và theo giai đoạn, tải máy chủ, quản lý thư/địa chỉ/tên miền, giới hạn tốc độ, cập nhật cấu hình nóng, dọn dẹp thủ công
- **Giới hạn tốc độ và bảo vệ tải** - giới hạn theo IP trong trang riêng, mức chấp nhận theo tải CPU và API đa worker giữ cho trang luôn phản hồi khi bị quá tải
- **Trình hướng dẫn thiết lập lần đầu** - cấu hình tên miền, hostname, token quản trị và tên miền bảng ngay trên trình duyệt
- **Tự động hóa Let's Encrypt** - cấp một chạm từ bảng, gia hạn tự động; MX và HTTPS bảng dùng chung một chứng chỉ, gia hạn không cần khởi động lại MX
- **Kiểm soát dung lượng** - giới hạn `max_storage_mb`, thư cũ nhất tự bị xóa; giới hạn thư trên mỗi địa chỉ; bể tên miền ngắn có giới hạn riêng
- **Kiểm soát truy cập** - ràng buộc tên miền bảng và chặn truy cập trang người dùng qua IP/tên miền khác; bảng quản trị và API luôn truy cập được
- **Chế độ bảo trì** - một công tắc đóng tất cả trang và tuyến API với khách truy cập, kèm thông báo bằng ngôn ngữ của họ, trong khi bảng quản trị và việc nhận thư vẫn hoạt động
- **Bảo mật** - giới hạn tốc độ, làm sạch XSS, SQL qua ORM, so sánh token thời gian hằng, container không root, mật khẩu DB bắt buộc, không có mặc định yếu
- **16 ngôn ngữ** - English, 简体中文, 繁體中文, 日本語, 한국어, Español, Français, Deutsch, Português, Русский, العربية (RTL), हिन्दी, Italiano, Türkçe, Bahasa Indonesia, Tiếng Việt

## Kiến trúc

```
Internet
  │
  ├─ :25  ───────────────► mx     (Go SMTP, tải lại config.yaml mỗi 5 giây)
  │
  └─ :80 / :443 ────────► web    (nginx: frontend tĩnh + proxy ngược)
       ├─ /                  bảng người dùng (16 ngôn ngữ)
       ├─ /short             hộp thư tên miền ngắn
       ├─ /admin             bảng quản trị (16 ngôn ngữ)
       ├─ /setup             trình hướng dẫn lần đầu
       ├─ /api/* ──────────► api    (FastAPI, chỉ mạng nội bộ)
       ├─ /docs, /openapi.json ──► api    (Swagger)
       └─ /.well-known/acme-challenge/  (cho sidecar certbot)
            │
            └──► postgres (chỉ nội bộ)
```

- `api` và `postgres` không mở cổng ra host; mọi thứ đi qua nginx.
- Sidecar `certbot` cấp/gia hạn chứng chỉ qua HTTP-01 webroot; `web` tự tải lại nginx khi chứng chỉ hoặc cấu hình thay đổi.

## Triển khai

### Yêu cầu

- Một tên miền có quyền quản lý DNS (bản ghi MX bắt buộc để nhận thư)
- VPS có IP công khai; cổng **25** và **80** truy cập được (443 cho HTTPS bảng)
- Docker + Docker Compose, ~1 GB RAM (thêm swap trên VPS nhỏ), vài GB đĩa

### Cách A: kịch bản cài đặt tương tác

```bash
git clone https://github.com/weige0831/WGTemporaryEmail.git
cd WGTemporaryEmail
./setup.sh
```

Kịch bản hỏi tên miền nhận thư, hostname email, cổng web, CORS và tùy chọn TLS, tạo `config.yaml` (kèm token quản trị ngẫu nhiên) và `.env`, in các bản ghi DNS rồi chạy `docker compose up -d --build`.

### Cách B: cấu hình thủ công

```bash
git clone https://github.com/weige0831/WGTemporaryEmail.git
cd WGTemporaryEmail
cp config.yaml.example config.yaml
cp .env.example .env
# 1) sửa config.yaml: domains, server.hostname, admin.token, mật khẩu DB
# 2) sửa .env: DB_PASSWORD (bắt buộc), WEB_PORT (mặc định 80)
mkdir -p certs
docker compose up -d --build
```

Lần truy cập đầu tiên sẽ mở **trình hướng dẫn /setup** (ví dụ có sẵn `setup.initialized: false`); điền các giá trị tương tự trên trình duyệt.

### Bản ghi DNS

```
mail.ten-mien-cua-ban.  IN  A    <IP máy chủ>      # hostname email
ten-mien-cua-ban.       IN  MX  10 mail.ten-mien-cua-ban.
```

Đồng thời yêu cầu nhà cung cấp VPS đặt DNS ngược (PTR) của IP máy chủ thành `mail.ten-mien-cua-ban`.

### Bật TLS / HTTPS cho bảng

1. Bảng quản trị → Cấu hình hệ thống → Tên miền truy cập bảng: điền ví dụ `mail.ten-mien-cua-ban` và trỏ bản ghi A của nó về máy chủ trong DNS
2. Thẻ chứng chỉ TLS → nhập email của bạn → **Cấp / gia hạn chứng chỉ** (chứng chỉ SAN bao phủ cả hostname email lẫn tên miền bảng)
3. Bật `tls.enabled`. Bảng quản trị khi đó sẽ báo rằng cần khởi động lại container MX để áp dụng; còn chứng chỉ thì được nhận mà không cần khởi động lại.
4. HTTPS bảng tự động phục vụ trên cổng 443; gia hạn hoàn toàn tự động

### Kiểm soát truy cập

Bảng quản trị → Công tắc → **Cho phép truy cập bảng người dùng qua IP / tên miền khác**:

- BẬT (mặc định): bảng truy cập được từ mọi địa chỉ
- TẮT: truy cập từ tên miền không chính thức và IP được chuyển hướng sang tên miền chính thức của bảng; `/admin`, `/api/*`, `/docs` và đường dẫn thử thách ACME vẫn truy cập được từ mọi địa chỉ để bạn không bao giờ bị khóa ngoài

### Đằng sau một bộ chuyển tiếp cổng (NAT, frp)

Khi các cổng 25, 80 và 443 đến máy chủ qua bộ chuyển tiếp cổng, mọi kết nối đều có vẻ đến từ địa chỉ của bộ chuyển tiếp: nhật ký chỉ ghi một nguồn gửi cho toàn bộ thư, và các giới hạn theo IP (`max_messages_per_hour_per_ip`, `max_connections_per_ip` cùng các bucket của nginx) tính mọi người là một máy khách duy nhất. Nếu bộ chuyển tiếp có thể gửi tiêu đề **PROXY protocol** (frp: `transport.proxyProtocolVersion = "v1"`), hãy đặt `PROXY_PROTOCOL=1` trong `.env`; các container `mx` và `web` sẽ lấy địa chỉ thật của từng máy khách từ tiêu đề đó. Chỉ bật cùng lúc với bộ chuyển tiếp: kết nối không có tiêu đề sẽ bị đóng. `server.max_connections_per_ip` (mặc định 0 = tắt) dành riêng cho trường hợp này.

### Ảnh trong thư

Khi hiển thị thư, các ảnh từ máy chủ khác không được tải, vì việc tải một ảnh cho người gửi biết thư đã được mở. Người đọc có thể hiển thị chúng cho từng thư ("Hiện hình ảnh", phía trên thư). Để tải chúng trong mọi thư, đặt `REMOTE_IMAGES=true` trong `.env` cho container `web`.

### Tự động dọn dẹp nhật ký và ổ đĩa

- Dữ liệu thư: địa chỉ hết hạn tự xóa, tổng dung lượng giới hạn bởi `max_storage_mb` (mặc định 1GB) - thư cũ nhất được dọn trước
- Nhật ký container: mỗi dịch vụ xoay vòng 10MB × 3 tệp (tối đa 30MB mỗi container)
- Cache build: `docker system prune` + `docker builder prune` hàng tuần (cron)
- Cache apt: `apt-get autoclean` hàng tháng (cron)
- journald giới hạn 200MB; `setup.sh` tự cấu hình toàn bộ điều trên

### Cập nhật

```bash
cd WGTemporaryEmail
git pull
# áp dụng các migration của cơ sở dữ liệu theo thứ tự (chạy hết cũng được: mỗi cái đều idempotent;
# 006 và 007 dùng CONCURRENTLY / VACUUM, vì vậy KHÔNG dùng psql -1)
for f in db/migrations/*.sql; do
  docker compose exec -T postgres psql -U tempmail -d tempmail < "$f"
done
docker compose build
docker compose up -d --force-recreate
```

Các migration nằm trong `db/migrations/`, idempotent (chạy lại được) và chỉ cần khi cập nhật một bản cài đặt được tạo trước khi có tính năng tương ứng; bản cài mới nhận toàn bộ schema từ `db/init/schema.sql`. Có hai điều cần biết:

- API từ chối khởi động nếu thiếu các cột `domain`/`domain_rev` của bản 1.6 (migration 007), thay vì nhận thư mà không thể lưu.
- Module tên miền ngắn cần migration 009, 010, 011 và 012. Thiếu chúng, module đó trả về 503 còn mọi thứ khác vẫn hoạt động như trước; hãy áp dụng 010 trước các image 1.6.16 và 011 trước các image 1.6.29, vì các endpoint của module đọc các cột do chúng thêm vào. Cũng hãy áp dụng 012 trước các image 1.10.0.

Trên VPS nhỏ, hãy build frontend trên máy của bạn (`cd web && npm run build`) và triển khai `web/out` với override dựng sẵn (`docker-compose.prebuilt.yml`); xem [docs/deployment.md](docs/deployment.md#low-disk-deployments-prebuilt-frontend).

### Gỡ cài đặt

```bash
docker compose down -v   # -v cũng xóa toàn bộ dữ liệu thư
```

## Tên miền

Tên miền được cấu hình trong `config.yaml` và quản lý tại trang tên miền của bảng quản trị (thêm từng cái hoặc nhập hàng loạt, mỗi dòng một tên miền).

- **Chính xác**: `your-domain.com` nhận thư cho `user@your-domain.com`.
- **Wildcard**: `*.example.com` nhận thư của mọi tên miền con; địa chỉ được tạo trên tên miền con cụ thể. Cần bản ghi MX riêng: `*.example.com. IN MX 10 <mail host>`.
- **Riêng tư**: tên miền riêng tư không xuất hiện trong `GET /api/v1/domains`, và chỉ token có phạm vi tương ứng mới có thể tạo địa chỉ trên đó.
- **Đã tắt** (`disabled_domains`): chỉ chặn tạo địa chỉ mới; các địa chỉ hiện có vẫn nhận thư, nên một tên miền có thể được đưa ra khỏi phục vụ từ từ.
- **Kiểm tra MX**: bảng quản trị truy vấn bản ghi MX của từng tên miền qua trình phân giải của chính máy chủ và so sánh với `server.hostname`, nên tên miền chưa cấu hình DNS sẽ lộ ra ngay.

## Thống kê, giới hạn tốc độ và bảo vệ tải

- **Thống kê**: bảng điều khiển hiển thị số liệu theo thời gian thực (địa chỉ đang hoạt động, thư đã lưu, thư trong 24 giờ qua) và thống kê theo giai đoạn 1 ngày, 7 ngày, 30 ngày, một năm hoặc toàn bộ thời gian (`GET /api/v1/admin/stats/overview?window=7d`). Bộ đếm được ghi ngay khi sự kiện xảy ra, nên số liệu vẫn còn sau khi dọn dẹp.
- **Tải máy chủ**: bảng điều khiển hiển thị mức sử dụng CPU và bộ nhớ của máy chủ.
- **Giới hạn tốc độ**: sáu giới hạn theo IP trong trang riêng, `/admin/rate-limits` - tạo địa chỉ, tạo địa chỉ vĩnh viễn, tạo qua API, thiết lập, quản trị và đọc thư; đặt 0 để tắt một giới hạn.
- **Bảo vệ tải**: một tiến trình nền lấy mẫu tải CPU của máy chủ và điều chỉnh số yêu cầu từ script mà API chấp nhận (`adaptive.enabled`, `adaptive.start_cpu_percent`), nhờ đó trình duyệt vẫn nhận được phản hồi khi script làm máy chủ quá tải. Mặc định API chạy hai worker (`API_WORKERS`).

## Hộp thư vĩnh viễn và API tích hợp

Ngoài địa chỉ tạm thời tự hết hạn, dịch vụ còn có **hộp thư vĩnh viễn**: địa chỉ được giữ mãi mãi, còn thư sẽ bị xóa sau thời gian lưu trữ (`tempmail.permanent_email_retention_days`, mặc định 30 ngày). Số hộp thư vĩnh viễn có thể giới hạn bằng `tempmail.max_permanent_addresses` (0 = không giới hạn).

- **Web**: `/mailbox` - chọn tên, lưu token truy cập, rồi đăng nhập bằng token đó từ bất kỳ thiết bị nào. Hộp thư hoạt động như hộp tạm thời (tìm kiếm, tự làm mới, HTML/văn bản, tệp đính kèm, tải thư gốc).
- **API (có xác thực)**: tạo token có phạm vi tại bảng quản trị -> **Token API** (`temp.create` / `permanent.create`) và gửi nó dưới dạng `X-API-Key`.
  - tạm thời: `POST /api/v1/api/temp-addresses`
  - vĩnh viễn: `POST /api/v1/api/addresses` với nội dung `{"username": "...", "domain": "..."}`
- **Khóa API toàn cục**: `integration.api_key` trong config.yaml có toàn quyền quản trị (cài đặt, tên miền, dọn dẹp, ...) và có thể tạo cả hai loại hộp thư. Gửi dưới dạng `Authorization: Bearer` hoặc `X-API-Key`. Token dự án chỉ dùng để tạo.
- Tạo hộp thư trên web không cần khóa và bị giới hạn theo IP.

### Công tắc chung cho việc tạo qua API

- `integration.allow_creation` (mặc định true): tắt để chặn mọi việc tạo địa chỉ tạm thời bằng khóa API.
- Khi công tắc tắt, trang web vẫn hoạt động: các trang dựng sẵn tự nhận diện, còn gọi API trực tiếp thì không. Nhờ vậy trang vẫn dùng được trong khi script bị chặn ở ngoài; đây không phải ranh giới bảo mật.

## Hộp thư tên miền ngắn (短期域名邮箱)

Một module riêng cho bể gồm nhiều tên miền (hàng nghìn). Nó độc lập với hộp thư tạm thời và vĩnh viễn: bảng riêng, cài đặt riêng (`shortmail` trong config.yaml, chỉnh ở trang riêng), và không endpoint nào của hai loại hộp thư kia liệt kê hay phục vụ nó.

Mỗi tên miền trong vùng là một tên miền có thể đăng ký riêng, với hậu tố được ghi trong Public Suffix List (PSL). Vì vậy, hộp thư ở đây là một địa chỉ trên một tên miền độc lập, chứ không phải thêm một địa chỉ trên một tên miền mà mọi người dùng cùng chia sẻ.

- Một lượt nhập được kiểm tra khoảng một giây sau khi đến, và cả lô cùng vào bể sau khi kiểm tra xong.
- **Tên miền** được thêm tại `/admin/short-domains` hoặc qua `POST /api/v1/short/domains` (nội dung `{"domains": ["a.com", "b.com"]}`, tối đa 5.000 mỗi yêu cầu), bằng token có phạm vi `short.domains.manage`. Vùng này chứa được tới 500.000 tên miền.
- **Phân loại**: `shortmail.categories` nhóm các tên miền theo hậu tố: tên miền có tên kết thúc bằng một trong các hậu tố của một phân loại sẽ thuộc phân loại đó (tại ranh giới dấu chấm, nên các chữ cái giống nhau nằm giữa tên không được tính), và nếu khớp nhiều phân loại, phân loại đứng trước trong danh sách được áp dụng. Danh sách tại `/admin/short-domains` có thể lọc theo phân loại, một hậu tố, trạng thái hoặc tìm một phần của tên, và từ một hàng có thể chỉ hiển thị tên miền đó. Khi tạo hộp thư cũng có thể thu hẹp lựa chọn theo cách tương tự: `POST /api/v1/short/addresses` nhận `category`, `suffix` hoặc `uncategorized` trong thân yêu cầu, chỉ một trong ba. Danh sách đã lưu có hiệu lực ngay: module phân loại lại toàn bộ vùng theo danh sách đó và lưu cùng mỗi tên miền phân loại mà nó thuộc về (migration 011), nên đếm và lọc theo phân loại là tra cứu chỉ mục dù vùng có lớn đến đâu. Trang `/short` đưa ra lựa chọn tương tự: các phân loại và hậu tố có tên miền khả dụng, các tên miền chưa phân loại (`GET /api/v1/short/status`), hoặc bất kỳ.
- **Kiểm tra MX**: mỗi tên miền được kiểm tra mỗi `shortmail.mx_check_minutes` (mặc định 480 phút) và chỉ được dùng khi tất cả bản ghi MX của nó trỏ về máy chủ này (`server.hostname`). Việc kiểm tra tự thao tác công tắc: tên miền có bản ghi ngừng trỏ về đây sẽ bị tắt ngay và được kiểm tra lại ba phút sau; nếu đến lúc đó bản ghi đã trỏ về đây lại thì nó được bật lại ngay, nếu chưa thì vẫn tắt và chỉ được kiểm tra lại ở lần kiểm tra định kỳ tiếp theo. Tên miền bạn tắt thủ công sẽ không bao giờ được kiểm tra bật lại. Khi có nhiều tên miền quá hạn, việc kiểm tra chia thành từng phần 5.000, tên miền chưa từng kiểm tra đi trước, nên tên miền mới nhập không phải chờ ở sau. Bộ phân giải mà việc kiểm tra hỏi được đặt bằng `shortmail.mx_nameservers` (tối đa ba địa chỉ IP; để trống dùng trình phân giải của máy chủ): mỗi lần kiểm tra là một truy vấn nguội, nên với vùng lớn thiết lập này quyết định một vòng kéo dài bao lâu, và nhật ký cảnh báo khi một vòng dài hơn khoảng thời gian. Truy vấn không có phản hồi được thử lại sau 2, 8, 32 phút, v.v., cho tới khoảng thời gian thường. Tên miền không còn nhận được thư ở đây sẽ được đếm: khi `shortmail.mx_gone_disable_after` lần kiểm tra liên tiếp (mặc định 15) đều không tìm thấy bản ghi MX hoặc tên miền, tên miền bị tắt hẳn; nó nằm trong danh sách cùng các tên miền bị tắt thủ công và không được kiểm tra lại cho đến khi bạn bật nó thủ công. Lần kiểm tra có kết quả khác (bản ghi trỏ về đây lại, hoặc đi nơi khác) sẽ đếm lại từ đầu; truy vấn không có phản hồi không được tính và cũng không đặt lại số đếm. Danh sách tại `/admin/short-domains` cho biết một tên miền đã đi được bao xa, và lựa chọn ở đó có thể trải trên nhiều trang, nên hàng nghìn tên miền có thể được bật hoặc xóa trong một lần.
  - Tên miền hỏng chỉ bị phát hiện ở lần kiểm tra kế tiếp, nên khoảng kiểm tra chính là thời gian tối đa nó còn có thể được dùng: tối đa 8 giờ với giá trị mặc định.
- **Tạo hộp thư**: `POST /api/v1/short/addresses` hoặc trang `/short`. Nội dung có thể để trống hoặc chứa một trong `category`, `suffix` (xem Phân loại) và `uncategorized` (`true`: các tên miền chưa phân loại) để thu hẹp lựa chọn: hàng đợi chọn tên miền lâu không dùng nhất, và mỗi tên miền được cấp tối đa `shortmail.takes_per_domain_per_minute` lần mỗi phút. Trả `429` kèm `Retry-After` khi hết hạn mức phút; `503` khi không có tên miền sẵn sàng. Việc chấp nhận giống các tuyến tạo thông thường, kèm công tắc riêng của module `shortmail.allow_api_creation`.
- **Đọc thư**: `GET /api/v1/short/{token}/emails`, `GET /api/v1/short/{token}/emails/{id}` (cả `/raw` và `/attachments/{id}`), `GET /api/v1/short/{token}/info`, `DELETE /api/v1/short/{token}`. Phản hồi có cùng dạng với các endpoint hộp thư thông thường.
- Hộp thư hết hạn sau `shortmail.address_lifetime_hours` (mặc định 12) và bị xóa cùng thư của nó.
- **Thống kê**: bảng điều khiển tính các hộp thư này và thư của chúng như mọi hộp khác. Kho lưu trữ của chúng có giới hạn riêng (`shortmail.max_storage_mb`, mặc định 50 GB).
- Cần `db/migrations/009_short_domains.sql`, `db/migrations/010_short_domain_auto_disable.sql` và `db/migrations/011_short_domain_scale.sql` và `db/migrations/012_short_domain_retire.sql`; xem phần Cập nhật ở trên.

## Chế độ bảo trì

`maintenance.enabled` trong config.yaml, hoặc công tắc ở đầu trang cài đặt của bảng quản trị, đóng trang web với khách truy cập mà không dừng bất cứ thứ gì. Có hiệu lực ngay và tắt cũng dễ như vậy.

- **Các trang** phản hồi bằng thông báo bảo trì (HTTP 503 kèm `Retry-After`) theo ngôn ngữ của khách.
- **API**: mọi yêu cầu của khách nhận `503 {"detail": {"code": "maintenance", "message": "..."}}`; `/api/v1/health` vẫn trả 200 và báo `"maintenance": true`.
- **Vẫn mở**: bảng quản trị, kiểm tra sức khỏe và trình hướng dẫn thiết lập, để luôn có thể tắt chế độ. MX vẫn tiếp nhận thư.

## Bảng quản trị và API

- Token quản trị: `admin.token` trong `config.yaml` (do `setup.sh` hoặc trình hướng dẫn thiết lập tạo)
- Khóa API toàn cục: `integration.api_key` trong `config.yaml` (cùng toàn quyền với token quản trị, cộng thêm việc tạo hộp thư; token dự án chỉ để tạo)
- Tài liệu tham chiếu API có thử một chạm: `/api`; Swagger: `/docs`
- Xem [docs/admin-panel.md](docs/admin-panel.md) và [docs/security.md](docs/security.md)

## Sao lưu và phục hồi

- **Cơ sở dữ liệu** (toàn bộ địa chỉ, thư và tệp đính kèm):
  ```bash
  docker exec tempmail_db pg_dump -U tempmail tempmail | gzip > backup-$(date +%F).sql.gz
  docker exec -i tempmail_db psql -U tempmail -d tempmail < backup.sql   # phục hồi
  ```
- **Cấu hình**: `config.yaml` (token quản trị, mật khẩu CSDL, khóa tích hợp) và `.env`; hãy sao lưu ở nơi an toàn, chúng không nằm trong git.
- **TLS**: `certs/` (`cert.pem`, `key.pem`); có thể cấp lại từ bảng quản trị.

## Tài liệu đa ngôn ngữ

- [English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Português](README.pt.md) · [Русский](README.ru.md) · [العربية](README.ar.md) · [हिन्दी](README.hi.md) · [Italiano](README.it.md) · [Türkçe](README.tr.md) · [Bahasa Indonesia](README.id.md) · [Tiếng Việt](README.vi.md)
- [Hướng dẫn triển khai](docs/deployment.md) ([简体中文](docs/deployment.zh-CN.md)) · [Bảng quản trị](docs/admin-panel.md) · [Bảo mật](docs/security.md)

## Changelog

Xem [CHANGELOG.md](CHANGELOG.md). Các gói mới nhất nằm ở [trang phát hành](https://github.com/weige0831/WGTemporaryEmail/releases).

## Giấy phép

[MIT](LICENSE) — dựa trên [Lm36/tempmail-server](https://github.com/Lm36/tempmail-server) và [Lm36/mailbucket](https://github.com/Lm36/mailbucket) (đều MIT).
