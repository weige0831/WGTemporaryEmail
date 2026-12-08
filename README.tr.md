# WGTemporaryEmail

Gizlilik öncelikli, kendi sunucunuzda barındırılabilen tek kullanımlık geçici e-posta hizmeti.

**Canlı demo: [https://mail.minecraft.fashion](https://mail.minecraft.fashion/)** · API başvurusu: [https://mail.minecraft.fashion/api](https://mail.minecraft.fashion/api) · Yönetim paneli: `https://mail.minecraft.fashion/admin`

WGTemporaryEmail, iki mükemmel açık kaynak projeden entegre edilerek tam ve üretime hazır bir ürüne genişletilmiştir:

| Kaynak proje | Rol | Bu projedeki genişletmeler |
|---|---|---|
| [Lm36/tempmail-server](https://github.com/Lm36/tempmail-server) | Arka uç (FastAPI API + Go MX sunucusu + PostgreSQL) | Yönetim API'si (`/api/v1/admin/*`), ilk kurulum sihirbazı, sıcak yapılandırma güncellemesi, kalıcı ve kısa alan adı posta kutuları, API belirteçleri, joker ve özel alan adları, CPU'ya göre yönlendirilen kabul ile hız sınırları, bakım modu, otomatik temizlikli depolama sınırı, güvenlik sağlamlaştırma |
| [Lm36/mailbucket](https://github.com/Lm36/mailbucket) | Kullanıcı arayüzü (Next.js 15) | `web/` içinde bütünleşik, aynı kaynaktan API çağrıları, nginx'in sunduğu statik dışa aktarım, 16 dilli yönetim paneli `/admin`, ilk kurulum sihirbazı `/setup`, XSS temizliği (DOMPurify), 16 dilli i18n |

Tüm projeler MIT lisanslıdır; orijinal telif bildirimleri korunur. Harika çalışmaları için [Lm36](https://github.com/Lm36)'ya teşekkürler.

## Özellikler

- **RFC uyumlu MX sunucusu** - 25 numaralı bağlantı noktasından her sağlayıcıdan posta alır
- **Geçici posta kutuları** - kayıt gerektirmeyen bir adres, kendi seçtiğiniz kullanıcı adları, ekli gelen kutusu, orijinal postayı indirme, DKIM/SPF/DMARC rozetleri, karanlık mod
- **Kalıcı posta kutuları** - kalıcı bir adres; belirtecini kullanarak her cihazdan giriş yapın
- **Kısa alan adı posta kutusu havuzu** - tek havuzda yarım milyona kadar alan adı; bir kuyruk her yeni kutuya en uzun süredir kullanılmayan alan adını verir, otomatik MX kontrolü ise bozuk alan adlarını kapatıp geri açar
- **Alan adları** - tam, joker (`*.example.com`) ve özel; mevcut adresleri etkilemeden bir alan adını kapatın; toplu içe aktarma; MX kaydı kontrolü
- **API ve belirteçler** - proje başına kapsamlı belirteçler, genel bir API anahtarı ve tek tıkla denemeli API referansı
- **Yönetim paneli** (16 dil) - canlı ve dönem istatistikleri, sunucu yükü, e-posta/adres/alan adı yönetimi, hız sınırları, sıcak yapılandırma güncellemesi, manuel temizlik
- **Hız sınırlama ve yük koruması** - ayrı bir sayfada IP başına limitler, CPU'ya göre yönlendirilen kabul ve çok işçili API siteyi yük altında duyarlı tutar
- **İlk kurulum sihirbazı** - alan adları, ana makine adı, yönetici anahtarı ve panel alan adını tarayıcıdan yapılandırın
- **Let's Encrypt otomasyonu** - panelden tek tıkla verme, otomatik yenileme; MX ile panel HTTPS'i tek sertifikayı paylaşır, yenilemeler MX'i yeniden başlatmayı gerektirmez
- **Depolama kontrolü** - `max_storage_mb` sınırı, en eski e-postalar otomatik silinir; adres başına e-posta sınırı; kısa alan adı havuzunun kendi sınırı vardır
- **Erişim kontrolü** - panel alan adı bağlayıp kullanıcı sitesine IP/diğer alan adlarından erişimi engelleyin; yönetim paneli ve API her zaman erişilebilir kalır
- **Bakım modu** - tek bir anahtar tüm sayfaları ve API yollarını ziyaretçilere kapatır ve onlara dillerinde bir uyarı gösterir; yönetim paneli ve posta alımı çalışmaya devam eder
- **Güvenlik** - hız sınırlama, XSS temizliği, ORM üzerinden SQL, sabit zamanlı belirteç karşılaştırma, root olmayan konteynerler, zorunlu veritabanı parolası, zayıf varsayılan yok
- **16 dil** - English, 简体中文, 繁體中文, 日本語, 한국어, Español, Français, Deutsch, Português, Русский, العربية (RTL), हिन्दी, Italiano, Türkçe, Bahasa Indonesia, Tiếng Việt

## Mimari

```
İnternet
  │
  ├─ :25  ───────────────► mx     (Go SMTP, config.yaml dosyasını her 5 sn'de yeniden yükler)
  │
  └─ :80 / :443 ────────► web    (nginx: statik arayüz + ters proxy)
       ├─ /                  kullanıcı paneli (16 dil)
       ├─ /short             kısa alan adı posta kutuları
       ├─ /admin             yönetim paneli (16 dil)
       ├─ /setup             ilk kurulum sihirbazı
       ├─ /api/* ──────────► api    (FastAPI, yalnızca iç ağ)
       ├─ /docs, /openapi.json ──► api    (Swagger)
       └─ /.well-known/acme-challenge/  (certbot yan konteyneri için)
            │
            └──► postgres (yalnızca iç)
```

- `api` ve `postgres` ana makineye bağlantı noktası yayınlamaz; her şey nginx üzerinden gider.
- `certbot` yan konteyneri sertifikaları HTTP-01 webroot ile verir/yeniler; sertifika veya yapılandırma değişince `web` nginx'i otomatik yeniden yükler.

## Kurulum

### Gereksinimler

- DNS erişimi olan bir alan adı (posta almak için MX kaydı zorunludur)
- Genel IP'li bir VPS; **25** ve **80** bağlantı noktaları erişilebilir (panel HTTPS'i için 443)
- Docker + Docker Compose, ~1 GB RAM (küçük VPS'lerde swap ekleyin), birkaç GB disk

### Seçenek A: etkileşimli kurulum betiği

```bash
git clone https://github.com/weige0831/WGTemporaryEmail.git
cd WGTemporaryEmail
./setup.sh
```

Betik alım alan adlarını, posta ana makine adını, web bağlantı noktasını, CORS ve TLS seçeneklerini sorar; `config.yaml` (rastgele yönetici anahtarıyla) ve `.env` oluşturur, DNS kayıtlarını gösterir ve `docker compose up -d --build` çalıştırır.

### Seçenek B: elle yapılandırma

```bash
git clone https://github.com/weige0831/WGTemporaryEmail.git
cd WGTemporaryEmail
cp config.yaml.example config.yaml
cp .env.example .env
# 1) config.yaml'i düzenleyin: domains, server.hostname, admin.token, DB parolası
# 2) .env'i düzenleyin: DB_PASSWORD (zorunlu), WEB_PORT (varsayılan 80)
mkdir -p certs
docker compose up -d --build
```

İlk ziyarette **/setup sihirbazı** açılır (örnekte `setup.initialized: false`); aynı değerleri tarayıcıda doldurun.

### DNS kayıtları

```
mail.alan-adınız.  IN  A    <sunucu IP'si>      # posta ana makine adı
alan-adınız.       IN  MX  10 mail.alan-adınız.
```

Ayrıca VPS sağlayıcınızdan sunucu IP'sinin ters DNS (PTR) kaydını `mail.alan-adınız` olarak ayarlamasını isteyin.

### TLS / panel HTTPS'i etkinleştirme

1. Yönetim paneli → Sistem Ayarları → Panel erişim alan adı: örn. `mail.alan-adınız` girin ve DNS'te A kaydını sunucuya yönlendirin
2. TLS sertifika kartı → e-postanızı girin → **Sertifika ver / yenile** (SAN sertifikası hem posta ana makine adını hem panel alan adını kapsar)
3. `tls.enabled` ayarını açın. Panel, uygulanması için MX kapsayıcısının yeniden başlatılması gerektiğini belirtir; sertifikanın kendisi yeniden başlatma olmadan devreye girer.
4. Panel HTTPS'i 443 numaralı bağlantı noktasında otomatik sunulur; yenileme tamamen otomatiktir

### Erişim kontrolü

Yönetim paneli → Özellik Anahtarları → **Kullanıcı paneline IP / diğer alan adlarıyla erişime izin ver**:

- AÇIK (varsayılan): kullanıcı paneline her adresten erişilebilir
- KAPALI: resmî olmayan alan adları ve IP'lerden erişim resmî panel alan adına yönlendirilir; `/admin`, `/api/*`, `/docs` ve ACME doğrulama yolu her adresten erişilebilir kalır, böylece asla dışarıda kilitli kalmazsınız

### Bir bağlantı noktası yönlendiricisinin (NAT, frp) arkasında

25, 80 ve 443 bağlantı noktaları bir yönlendirici üzerinden sunucuya ulaştığında, tüm bağlantılar yönlendiricinin adresinden geliyormuş gibi görünür: günlüklerde tüm postalar için tek bir gönderen vardır ve IP başına sınırlar (`max_messages_per_hour_per_ip`, `max_connections_per_ip`, nginx kovaları) herkesi tek bir istemci olarak sayar. Yönlendirici **PROXY protocol** başlığını gönderebiliyorsa (frp: `transport.proxyProtocolVersion = "v1"`), `.env` içinde `PROXY_PROTOCOL=1` ayarlayın; `mx` ve `web` kapları her istemcinin gerçek adresini bu başlıktan alır. Bunu yalnızca yönlendiricide de etkinleştirirken açın: başlık olmadan gelen bağlantı kapatılır. `server.max_connections_per_ip` (varsayılan 0 = kapalı) tam olarak bu durum için vardır.

### Postadaki görseller

Bir posta gösterilirken diğer sunuculardaki görseller yüklenmez; çünkü bir görselin yüklenmesi gönderene postanın açıldığını bildirir. Okuyucu bunları tek bir posta için gösterebilir (postanın üstündeki "Görselleri göster"). Tüm postalarda baştan yüklenmeleri için `web` kabına `.env` içinde `REMOTE_IMAGES=true` ayarlayın.

### Günlük ve disk otomatik temizliği

- Posta verileri: süresi dolan adresler otomatik silinir, toplam `max_storage_mb` (varsayılan 1GB) ile sınırlanır - en eskiden başlanır
- Konteyner günlükleri: her hizmet 10MB × 3 dosya olarak döner (konteyner başına en fazla 30MB)
- Derleme önbelleği: `docker system prune` + `docker builder prune` haftalık (cron)
- apt önbelleği: `apt-get autoclean` aylık (cron)
- journald 200MB ile sınırlı; yukarıdakilerin tümünü `setup.sh` otomatik yapılandırır

### Güncelleme

```bash
cd WGTemporaryEmail
git pull
# veritabanı göçlerini sırayla uygulayın (hepsini birden uygulamak da sorun değil: her biri idempotent;
# 006 ve 007 CONCURRENTLY / VACUUM kullanır, bu yüzden psql -1 KULLANMAYIN)
for f in db/migrations/*.sql; do
  docker compose exec -T postgres psql -U tempmail -d tempmail < "$f"
done
docker compose build
docker compose up -d --force-recreate
```

Göçler `db/migrations/` içindedir, idempotenttir (tekrarlanabilir) ve yalnızca ilgili özellikten önce kurulmuş bir kurulumu güncellerken gerekir; yeni kurulum tam şemayı `db/init/schema.sql` dosyasından alır. Bilinmesi gereken iki nokta:

- API, 1.6 sürümünün `domain`/`domain_rev` sütunları (göç 007) eksikse, kaydedilemeyecek postaları kabul etmek yerine başlamayı reddeder.
- Kısa alan adı modülü 009, 010, 011 ve 012 göçlerini gerektirir. Bunlar olmadan bu modül 503 verir ve geri kalan her şey eskisi gibi çalışır; modülün uç noktaları bu göçlerin eklediği sütunları okuduğu için 010'u 1.6.16 imajlarından, 011'i 1.6.29 imajlarından önce uygulayın. Aynı şekilde 012'yi 1.10.0 imajlarından önce uygulayın.

Küçük bir VPS'te ön yüzü kendi makinenizde derleyin (`cd web && npm run build`) ve `web/out` klasörünü önceden derlenmiş override ile (`docker-compose.prebuilt.yml`) dağıtın; bkz. [docs/deployment.md](docs/deployment.md#low-disk-deployments-prebuilt-frontend).

### Kaldırma

```bash
docker compose down -v   # -v tüm posta verilerini de siler
```

## Alan adları

Alan adları `config.yaml` içinde yapılandırılır ve yönetim panelindeki alan adları sayfasından yönetilir (tekli ekleme veya toplu içe aktarma, satır başına bir tane).

- **Tam**: `your-domain.com`, `user@your-domain.com` için posta alır.
- **Joker**: `*.example.com`, her alt alan adının postasını alır; adres belirli bir alt alan adında oluşturulur. Kendi MX kaydını gerektirir: `*.example.com. IN MX 10 <mail host>`.
- **Özel**: özel bir alan adı `GET /api/v1/domains` içinde listelenmez ve yalnızca uygun kapsama sahip bir belirteç üzerinde adres oluşturabilir.
- **Kapalı** (`disabled_domains`): yalnızca yeni adres oluşturulmasını engeller; mevcut adresler posta almaya devam eder, böylece bir alan adı aşamalı olarak kullanımdan kaldırılabilir.
- **MX kontrolü**: panel, her alan adının MX kaydını sunucunun kendi çözümleyicisiyle sorgular ve `server.hostname` ile karşılaştırır; DNS ayarı yapılmamış bir alan adı hemen göze batar.

## İstatistikler, hız sınırları ve yük koruması

- **İstatistikler**: panel canlı sayıları (etkin adresler, saklanan posta, son 24 saatin postası) ve 1 gün, 7 gün, 30 gün, bir yıl ya da tüm zamanlar için dönem istatistiklerini gösterir (`GET /api/v1/admin/stats/overview?window=7d`). Sayaçlar olaylar gerçekleştiğinde yazılır, bu yüzden sayılar temizlikten sonra da kalır.
- **Sunucu yükü**: panel sunucunun CPU ve bellek kullanımını gösterir.
- **Hız sınırları**: ayrı bir sayfada, `/admin/rate-limits`, IP başına altı limit - adres oluşturma, kalıcı adres oluşturma, API ile oluşturma, kurulum, yönetim ve posta okuma; 0 bir limiti kapatır.
- **Yük koruması**: arka plandaki bir örnekleyici sunucunun CPU'sunu okur ve API'nin kaç betik isteğini kabul edeceğini ayarlar (`adaptive.enabled`, `adaptive.start_cpu_percent`); böylece betikler sunucuyu meşgul ederken tarayıcılar yanıt almaya devam eder. API varsayılan olarak iki işçiyle çalışır (`API_WORKERS`).

## Kalıcı posta kutuları ve entegrasyon API'si

Otomatik süresi dolan geçici adreslerin yanında **kalıcı posta kutuları** da sunulur: adres kalıcı olarak saklanır, iletiler saklama süresi (`tempmail.permanent_email_retention_days`, varsayılan 30 gün) dolduğunda silinir. Kalıcı posta kutusu sayısı `tempmail.max_permanent_addresses` ile sınırlandırılabilir (0 = sınırsız).

- **Web**: `/mailbox` - bir kullanıcı adı seçin, erişim anahtarını kaydedin, sonra her cihazdan bu anahtarla giriş yapın. Gelen kutusu geçici kutudaki gibi çalışır (arama, otomatik yenileme, HTML/düz metin, ekler, ham ileti indirme).
- **API (kimlik doğrulamalı)**: yönetim paneli -> **API Belirteçleri** altında kapsamlı bir belirteç oluşturun (`temp.create` / `permanent.create`) ve `X-API-Key` olarak gönderin.
  - geçici: `POST /api/v1/api/temp-addresses`
  - kalıcı: `POST /api/v1/api/addresses`, `{"username": "...", "domain": "..."}` gövdesiyle
- **Genel API anahtarı**: config.yaml içindeki `integration.api_key` tam yönetici erişimine sahiptir (ayarlar, alan adları, temizlik, ...) ve iki kutu türünü de oluşturabilir. `Authorization: Bearer` veya `X-API-Key` olarak gönderin. Proje belirteçleri yalnızca oluşturma içindir.
- Siteden kutu oluşturmak anahtar gerektirmez ve IP başına sınırlıdır.

### API ile oluşturmanın genel anahtarı

- `integration.allow_creation` (varsayılan true): API anahtarıyla geçici adres oluşturulmasını tamamen durdurmak için kapatın.
- Anahtar kapalıyken site çalışmaya devam eder: sitenin kendi sayfaları kendini tanıtır, doğrudan API çağrıları tanıtamaz. Böylece betikler dışarıda kalırken site kullanılabilir olur; bu bir güvenlik sınırı değildir.

## Kısa alan adı posta kutuları (短期域名邮箱)

Çok sayıda alandan (binlerce) oluşan bir havuz için ayrı bir modül. Geçici ve kalıcı posta kutularından bağımsızdır: kendi tabloları, kendi ayarları (`shortmail`, config.yaml içinde, ayrı bir sayfada düzenlenir) vardır ve o kutuların hiçbir uç noktası onu listelemez ya da ona hizmet etmez.

Havuzdaki her alan adı başlı başına kaydedilebilir bir alan adıdır ve eki Public Suffix List'te (PSL) yer alır. Bu yüzden buradaki bir kutu, bağımsız bir alan adındaki bir adrestir; tüm kullanıcıların paylaştığı bir alan adındaki bir adres değildir.

- Bir içe aktarma ulaşmasından yaklaşık bir saniye sonra denetlenir ve bütün parti denetimden geçince tek seferde havuza girer.
- **Alan adları** `/admin/short-domains` sayfasında ya da `POST /api/v1/short/domains` ile (`{"domains": ["a.com", "b.com"]}` gövdesi, istek başına en fazla 5.000) eklenir; `short.domains.manage` kapsamına sahip bir belirteç gerekir. Havuz en fazla 500.000 alan adı alır.
- **Kategoriler**: `shortmail.categories` alan adlarını eklerine göre gruplar: adı, bir kategorinin eklerinden biriyle sona eren alan adı o kategoriye aittir (nokta sınırında, bu yüzden adın ortasındaki aynı harfler sayılmaz) ve birkaçı eşleşiyorsa listede ilk sıradaki kategori geçerlidir. `/admin/short-domains` altındaki liste kategoriye, tek bir eke, duruma ya da adın bir parçasını aramaya göre filtrelenir ve bir satırdan yalnızca o alan adı gösterilebilir. Posta kutusu oluştururken de seçim aynı şekilde daraltılabilir: `POST /api/v1/short/addresses`, gövdesinde `category`, `suffix` veya `uncategorized` kabul eder, yalnızca biri. Kaydedilen liste hemen yürürlüğe girer: modül tüm havuzu ona göre yeniden sınıflandırır ve her alan adının hangi kategoriye ait olduğunu alan adıyla birlikte saklar (011 göçü); böylece kategoriye göre sayma ve filtreleme, havuz ne kadar büyük olursa olsun indeks üzerinden yapılır. `/short` sayfası aynı seçimi sunar: kullanılabilir alan adı olan kategoriler ve ekler, kategorisi olmayan alan adları (`GET /api/v1/short/status`) ya da herhangi biri.
- **MX kontrolü**: her alan adı `shortmail.mx_check_minutes` aralığında (varsayılan 480 dakika) kontrol edilir ve yalnızca tüm MX kayıtları bu sunucuya işaret ederken kullanılır (`server.hostname`). Kontrol anahtarı kendisi yönetir: kayıtları burayı göstermeyi bırakan alan adı hemen kapatılır ve üç dakika sonra yeniden kontrol edilir; kayıtları o zamana dek yeniden burayı gösteriyorsa hemen geri açılır, göstermiyorsa kapalı kalır ve yalnızca bir sonraki düzenli kontrolünde yeniden bakılır. El ile kapatılan bir alan adını kontrol asla geri açmaz. Büyük bir birikim, 5.000'erlik dilimler hâlinde denetlenir ve hiç denetlenmemiş alan adları öndedir; böylece bir içe aktarma onun arkasında beklemez. Denetimin sorduğu çözücüler `shortmail.mx_nameservers` ile belirlenir (en fazla üç IP adresi; boş bırakılırsa sunucunun kendi çözücüleri): her denetim soğuk bir sorgudur, bu yüzden büyük bir havuzda bir turun ne kadar süreceğini bunlar belirler; tur aralıktan uzun sürerse günlükte uyarı görünür. Yanıtsız kalan bir sorgu 2, 8, 32 dakika vb. sonra yeniden denenir, en fazla düzenli aralıkta. Artık buraya e-posta alamayan bir alan adı sayılır: `shortmail.mx_gone_disable_after` üst üste kontrol (varsayılan 15) MX kaydı ya da alan adı bulamazsa, alan adı kalıcı olarak kapatılır; elle kapatılan alan adlarıyla birlikte listelenir ve siz elle açana kadar bir daha denetlenmez. Farklı bir sonuç veren bir kontrol (kayıtları yeniden burayı ya da başka bir yeri gösterir) sayımı baştan başlatır; yanıtsız bir sorgu ne sayılır ne de sayımı sıfırlar. `/admin/short-domains` altındaki liste bir alan adının ne kadar ilerlediğini gösterir ve oradaki bir seçim sayfalar arasında uzanabilir; böylece binlerce alan adı tek seferde açılabilir veya silinebilir.
  - Bozuk bir alan adı ancak bir sonraki kontrolde fark edilir; bu yüzden aralık, alan adının kullanımda kalabileceği en uzun süredir: varsayılan değerle 8 saate kadar.
- **Kutu oluşturma**: `POST /api/v1/short/addresses` ya da `/short` sayfası. Gövde boştur ya da seçimi daraltmak için `category`, `suffix` (Kategoriler bölümüne bakın) ve `uncategorized` (`true`: kategorisi olmayan alan adları) öğelerinden birini içerir: bir kuyruk en uzun süredir kullanılmayan alan adını seçer ve her alan adı dakikada en fazla `shortmail.takes_per_domain_per_minute` kez verilir. Dakikanın kotası bitince `Retry-After` ile `429`; hazır alan adı yoksa `503`. Kabul, olağan oluşturma yollarındaki gibidir, modülün kendi anahtarı `shortmail.allow_api_creation` ile.
- **Posta okuma**: `GET /api/v1/short/{token}/emails`, `GET /api/v1/short/{token}/emails/{id}` (ayrıca `/raw` ve `/attachments/{id}`), `GET /api/v1/short/{token}/info`, `DELETE /api/v1/short/{token}`. Yanıtlar olağan kutu uç noktalarıyla aynı biçimdedir.
- Kutular `shortmail.address_lifetime_hours` sonra (varsayılan 12) sona erer ve postalarıyla birlikte silinir.
- **İstatistikler**: panel bu kutuları ve postalarını diğerleri gibi sayar. Depolamalarının kendi sınırı vardır (`shortmail.max_storage_mb`, varsayılan 50 GB).
- `db/migrations/009_short_domains.sql`, `db/migrations/010_short_domain_auto_disable.sql` ve `db/migrations/011_short_domain_scale.sql` ve `db/migrations/012_short_domain_retire.sql` gerekir; yukarıdaki Güncelleme bölümüne bakın.

## Bakım modu

config.yaml içindeki `maintenance.enabled` ya da yönetim panelinin ayarlar sayfasının üstündeki anahtar, hiçbir şeyi durdurmadan siteyi ziyaretçilere kapatır. Anında etkiler ve aynı yolla kapanır.

- **Sayfalar**, ziyaretçinin dilinde bir bakım bildirimiyle (`Retry-After` içeren HTTP 503) yanıt verir.
- **API**: ziyaretçinin her isteği `503 {"detail": {"code": "maintenance", "message": "..."}}` alır; `/api/v1/health` 200 yanıtlamaya ve `"maintenance": true` bildirmeye devam eder.
- **Açık kalır**: yönetim paneli, sağlık denetimleri ve kurulum sihirbazı, böylece mod her zaman kapatılabilir. MX posta kabul etmeye devam eder.

## Yönetim paneli ve API

- Yönetici anahtarı: `config.yaml` içinde `admin.token` (`setup.sh` veya kurulum sihirbazı tarafından oluşturulur)
- Genel API anahtarı: `config.yaml` içinde `integration.api_key` (yönetici anahtarıyla aynı tam erişim, artı kutu oluşturma; proje belirteçleri yalnızca oluşturma içindir)
- Tek tıkla denemeli API referansı: `/api`; Swagger: `/docs`
- Bkz. [docs/admin-panel.md](docs/admin-panel.md) ve [docs/security.md](docs/security.md)

## Yedekleme ve geri yükleme

- **Veritabanı** (tüm adresler, iletiler ve ekler):
  ```bash
  docker exec tempmail_db pg_dump -U tempmail tempmail | gzip > backup-$(date +%F).sql.gz
  docker exec -i tempmail_db psql -U tempmail -d tempmail < backup.sql   # geri yükle
  ```
- **Yapılandırma**: `config.yaml` (yönetici anahtarı, DB parolası, entegrasyon anahtarı) ve `.env`; kopyalarını güvende tutun, git'te değiller.
- **TLS**: `certs/` (`cert.pem`, `key.pem`); kaybolursa panelden yeniden alınabilir.

## Çok dilli belgeler

- [English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Português](README.pt.md) · [Русский](README.ru.md) · [العربية](README.ar.md) · [हिन्दी](README.hi.md) · [Italiano](README.it.md) · [Türkçe](README.tr.md) · [Bahasa Indonesia](README.id.md) · [Tiếng Việt](README.vi.md)
- [Dağıtım kılavuzu](docs/deployment.md) ([简体中文](docs/deployment.zh-CN.md)) · [Yönetim paneli](docs/admin-panel.md) · [Güvenlik](docs/security.md)

## Changelog

Bkz. [CHANGELOG.md](CHANGELOG.md). En yeni paketler [sürümler sayfasında](https://github.com/weige0831/WGTemporaryEmail/releases).

## Lisans

[MIT](LICENSE) — [Lm36/tempmail-server](https://github.com/Lm36/tempmail-server) ve [Lm36/mailbucket](https://github.com/Lm36/mailbucket) (her ikisi de MIT) tabanlıdır.
