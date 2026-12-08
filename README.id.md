# WGTemporaryEmail

Layanan email sementara sekali pakai yang mengutamakan privasi dan dapat di-hosting sendiri.

**Demo langsung: [https://mail.minecraft.fashion](https://mail.minecraft.fashion/)** · Referensi API: [https://mail.minecraft.fashion/api](https://mail.minecraft.fashion/api) · Panel admin: `https://mail.minecraft.fashion/admin`

WGTemporaryEmail diintegrasikan dari dua proyek sumber terbuka yang luar biasa dan diperluas menjadi produk lengkap yang siap produksi:

| Proyek sumber | Peran | Perluasan di proyek ini |
|---|---|---|
| [Lm36/tempmail-server](https://github.com/Lm36/tempmail-server) | Backend (FastAPI API + server MX Go + PostgreSQL) | API admin (`/api/v1/admin/*`), wizard penyiapan awal, pembaruan konfigurasi panas, kotak surat permanen dan domain pendek, token API, domain wildcard dan privat, batas laju dengan penerimaan berbasis CPU, mode pemeliharaan, batas penyimpanan dengan pembersihan otomatis, penguatan keamanan |
| [Lm36/mailbucket](https://github.com/Lm36/mailbucket) | Frontend pengguna (Next.js 15) | Terintegrasi di `web/`, panggilan API dari origin yang sama, ekspor statis yang dilayani nginx, panel admin `/admin` dalam 16 bahasa, wizard awal `/setup`, sanitasi XSS (DOMPurify), i18n dalam 16 bahasa |

Semua proyek berlisensi MIT dengan pemberitahuan hak cipta asli dipertahankan. Terima kasih kepada [Lm36](https://github.com/Lm36) atas karya luar biasa.

## Fitur

- **Server MX sesuai RFC** - menerima email dari penyedia mana pun di port 25
- **Kotak surat sementara** - alamat tanpa pendaftaran, nama pengguna pilihan sendiri, kotak masuk dengan lampiran, unduh email asli, lencana DKIM/SPF/DMARC, mode gelap
- **Kotak surat permanen** - alamat yang tetap ada; masuk dengan token-nya dari perangkat mana pun
- **Pool kotak surat domain pendek** - hingga setengah juta domain dalam satu pool; antrean memberi setiap kotak baru domain yang paling lama tidak digunakan, dan pemeriksaan MX otomatis menonaktifkan domain yang bermasalah lalu mengaktifkannya kembali
- **Domain** - eksak, wildcard (`*.example.com`) dan privat; nonaktifkan domain tanpa mengganggu alamat yang ada; impor massal; pemeriksaan record MX
- **API dan token** - token dengan scope per proyek, kunci API global, dan referensi API dengan uji coba sekali klik
- **Panel admin** (16 bahasa) - statistik real-time dan per periode, beban server, manajemen email/alamat/domain, batas laju, pembaruan konfigurasi panas, pembersihan manual
- **Pembatasan laju dan perlindungan beban** - batas per IP di halaman khusus, penerimaan berbasis CPU, dan API multi-worker menjaga situs tetap responsif di bawah beban
- **Wizard penyiapan awal** - atur domain, hostname, token admin, dan domain panel dari browser
- **Otomasi Let's Encrypt** - penerbitan sekali klik dari panel, pembaruan otomatis; MX dan HTTPS panel berbagi satu sertifikat, pembaruan tidak memerlukan restart MX
- **Kontrol penyimpanan** - batas `max_storage_mb`, email terlama dibersihkan otomatis; batas email per alamat; pool domain pendek punya batas sendiri
- **Kontrol akses** - ikat domain panel dan blokir akses situs pengguna via IP/domain lain; panel admin dan API selalu dapat diakses
- **Mode pemeliharaan** - satu sakelar menutup semua halaman dan rute API bagi pengunjung dengan pemberitahuan dalam bahasa mereka, sementara panel admin dan penerimaan email tetap berjalan
- **Keamanan** - pembatasan laju, sanitasi XSS, SQL via ORM, perbandingan token waktu konstan, kontainer non-root, kata sandi DB wajib, tanpa default lemah
- **16 bahasa** - English, 简体中文, 繁體中文, 日本語, 한국어, Español, Français, Deutsch, Português, Русский, العربية (RTL), हिन्दी, Italiano, Türkçe, Bahasa Indonesia, Tiếng Việt

## Arsitektur

```
Internet
  │
  ├─ :25  ───────────────► mx     (Go SMTP, memuat ulang config.yaml setiap 5 detik)
  │
  └─ :80 / :443 ────────► web    (nginx: frontend statis + proksi balik)
       ├─ /                  panel pengguna (16 bahasa)
       ├─ /short             kotak surat domain pendek
       ├─ /admin             panel admin (16 bahasa)
       ├─ /setup             wizard penyiapan awal
       ├─ /api/* ──────────► api    (FastAPI, hanya jaringan internal)
       ├─ /docs, /openapi.json ──► api    (Swagger)
       └─ /.well-known/acme-challenge/  (untuk sidecar certbot)
            │
            └──► postgres (hanya internal)
```

- `api` dan `postgres` tidak memublikasikan port ke host; semuanya lewat nginx.
- Sidecar `certbot` menerbitkan/memperbarui sertifikat via HTTP-01 webroot; `web` memuat ulang nginx otomatis saat sertifikat atau konfigurasi berubah.

## Penerapan

### Persyaratan

- Domain dengan akses DNS (record MX wajib untuk menerima email)
- VPS dengan IP publik; port **25** dan **80** dapat diakses (443 untuk HTTPS panel)
- Docker + Docker Compose, ~1 GB RAM (tambahkan swap di VPS kecil), beberapa GB disk

### Opsi A: skrip penyiapan interaktif

```bash
git clone https://github.com/weige0831/WGTemporaryEmail.git
cd WGTemporaryEmail
./setup.sh
```

Skrip menanyakan domain penerima, hostname email, port web, CORS, dan opsi TLS, lalu membuat `config.yaml` (dengan token admin acak) dan `.env`, menampilkan record DNS, dan menjalankan `docker compose up -d --build`.

### Opsi B: penyiapan manual

```bash
git clone https://github.com/weige0831/WGTemporaryEmail.git
cd WGTemporaryEmail
cp config.yaml.example config.yaml
cp .env.example .env
# 1) edit config.yaml: domains, server.hostname, admin.token, kata sandi DB
# 2) edit .env: DB_PASSWORD (wajib), WEB_PORT (default 80)
mkdir -p certs
docker compose up -d --build
```

Saat kunjungan pertama, **wizard /setup** terbuka (contoh bawaan `setup.initialized: false`); isi nilai yang sama di browser.

### Record DNS

```
mail.domain-anda.  IN  A    <IP server>      # hostname email
domain-anda.       IN  MX  10 mail.domain-anda.
```

Minta juga penyedia VPS untuk mengatur DNS balik (PTR) IP server menjadi `mail.domain-anda`.

### Mengaktifkan TLS / HTTPS panel

1. Panel admin → Pengaturan → Domain akses panel: isi mis. `mail.domain-anda` dan arahkan record A-nya ke server di DNS
2. Kartu sertifikat TLS → isi email Anda → **Terbitkan / perbarui sertifikat** (sertifikat SAN mencakup hostname email dan domain panel)
3. Aktifkan `tls.enabled`. Panel lalu memberi tahu bahwa penerapannya memerlukan restart kontainer MX; sertifikatnya sendiri diterapkan tanpa restart.
4. HTTPS panel otomatis dilayani di port 443; pembaruan sepenuhnya otomatis

### Kontrol akses

Panel admin → Sakelar → **Izinkan akses panel pengguna via IP / domain lain**:

- AKTIF (default): panel dapat diakses dari alamat mana pun
- NONAKTIF: akses dari domain tidak resmi dan IP dialihkan ke domain resmi panel; `/admin`, `/api/*`, `/docs`, dan jalur tantangan ACME tetap dapat diakses dari alamat mana pun agar Anda tidak pernah terkunci

### Di balik penerus port (NAT, frp)

Saat port 25, 80, dan 443 mencapai server melalui penerus port, semua koneksi tampak berasal dari alamat penerus: log menampilkan satu pengirim untuk semua email, dan batas per IP (`max_messages_per_hour_per_ip`, `max_connections_per_ip`, serta bucket nginx) menghitung semua orang sebagai satu klien. Jika penerus dapat mengirim header **PROXY protocol** (frp: `transport.proxyProtocolVersion = "v1"`), atur `PROXY_PROTOCOL=1` di `.env` dan kontainer `mx` serta `web` akan mengambil alamat asli tiap klien dari header itu. Aktifkan hanya bersamaan dengan penerus: koneksi tanpa header akan ditutup. `server.max_connections_per_ip` (default 0 = nonaktif) memang disediakan untuk kasus ini.

### Gambar di dalam email

Saat email ditampilkan, gambar dari server lain tidak dimuat, karena memuat satu gambar saja memberi tahu pengirim bahwa email telah dibuka. Pembaca dapat menampilkannya untuk satu email ("Tampilkan gambar", di atas email). Agar langsung dimuat di semua email, atur `REMOTE_IMAGES=true` di `.env` untuk kontainer `web`.

### Pembersihan otomatis log & disk

- Data email: alamat kedaluwarsa dihapus otomatis, total dibatasi `max_storage_mb` (default 1GB) - yang terlama dibersihkan lebih dulu
- Log kontainer: setiap layanan merotasi log 10MB × 3 file (maks 30MB per kontainer)
- Cache build: `docker system prune` + `docker builder prune` mingguan (cron)
- Cache apt: `apt-get autoclean` bulanan (cron)
- journald dibatasi 200MB; semuanya dikonfigurasi otomatis oleh `setup.sh`

### Memperbarui

```bash
cd WGTemporaryEmail
git pull
# terapkan migrasi database secara berurutan (semuanya tidak masalah: masing-masing idempoten;
# 006 dan 007 memakai CONCURRENTLY / VACUUM, jadi JANGAN memakai psql -1)
for f in db/migrations/*.sql; do
  docker compose exec -T postgres psql -U tempmail -d tempmail < "$f"
done
docker compose build
docker compose up -d --force-recreate
```

Migrasi berada di `db/migrations/`, bersifat idempoten (boleh diulang) dan hanya diperlukan saat memperbarui instalasi yang dibuat sebelum fitur terkait ada; instalasi baru menerima skema lengkap dari `db/init/schema.sql`. Dua hal yang perlu diketahui:

- API menolak dimulai jika kolom `domain`/`domain_rev` versi 1.6 (migrasi 007) tidak ada, alih-alih menerima email yang tidak bisa disimpan.
- Modul domain pendek memerlukan migrasi 009, 010, 011 dan 012. Tanpa ketiganya modul itu menjawab 503 dan semua bagian lain tetap berjalan seperti biasa; terapkan 010 sebelum image 1.6.16 dan 011 sebelum image 1.6.29, karena endpoint modul membaca kolom yang ditambahkannya. Terapkan juga 012 sebelum image 1.10.0.

Pada VPS kecil, bangun frontend di mesin Anda sendiri (`cd web && npm run build`) dan deploy `web/out` dengan override pra-bangun (`docker-compose.prebuilt.yml`); lihat [docs/deployment.md](docs/deployment.md#low-disk-deployments-prebuilt-frontend).

### Menghapus

```bash
docker compose down -v   # -v juga menghapus semua data email
```

## Domain

Domain dikonfigurasi di `config.yaml` dan dikelola di halaman domain panel admin (tambah satu per satu atau impor massal, satu per baris).

- **Eksak**: `your-domain.com` menerima email untuk `user@your-domain.com`.
- **Wildcard**: `*.example.com` menerima email dari subdomain mana pun; alamat dibuat di subdomain yang konkret. Memerlukan record MX sendiri: `*.example.com. IN MX 10 <mail host>`.
- **Privat**: domain privat tidak muncul di `GET /api/v1/domains`, dan hanya token dengan scope terkait yang dapat membuat alamat di dalamnya.
- **Dinonaktifkan** (`disabled_domains`): hanya mencegah pembuatan alamat baru; alamat yang ada tetap menerima email, sehingga domain bisa dipensiunkan secara bertahap.
- **Pemeriksaan MX**: panel menanyakan record MX setiap domain lewat resolver server sendiri dan membandingkannya dengan `server.hostname`, sehingga domain yang DNS-nya belum diatur langsung terlihat.

## Statistik, batas laju dan perlindungan beban

- **Statistik**: dasbor menampilkan angka real-time (alamat aktif, email tersimpan, email 24 jam terakhir) dan statistik periode 1 hari, 7 hari, 30 hari, setahun atau sepanjang waktu (`GET /api/v1/admin/stats/overview?window=7d`). Penghitung ditulis saat peristiwa terjadi, jadi angkanya bertahan setelah pembersihan.
- **Beban server**: dasbor menampilkan penggunaan CPU dan memori server.
- **Batas laju**: enam batas per IP di halaman khusus, `/admin/rate-limits` - pembuatan alamat, pembuatan alamat permanen, pembuatan lewat API, penyiapan, administrasi dan pembacaan email; 0 menonaktifkan batas.
- **Perlindungan beban**: sampler latar belakang membaca CPU server dan menyesuaikan berapa banyak permintaan skrip yang diterima API (`adaptive.enabled`, `adaptive.start_cpu_percent`), sehingga browser tetap mendapat jawaban saat skrip membuat server sibuk. API secara default berjalan dengan dua worker (`API_WORKERS`).

## Kotak surat permanen dan API integrasi

Selain alamat sementara yang kedaluwarsa, layanan ini menyediakan **kotak surat permanen**: alamat disimpan selamanya dan emailnya dihapus setelah masa retensi (`tempmail.permanent_email_retention_days`, default 30 hari). Jumlah kotak permanen dapat dibatasi dengan `tempmail.max_permanent_addresses` (0 = tanpa batas).

- **Web**: `/mailbox` - pilih nama, simpan token akses, lalu masuk dengan token itu dari perangkat mana pun. Kotak masuknya sama seperti yang sementara (pencarian, penyegaran otomatis, HTML/teks, lampiran, unduh email mentah).
- **API (terautentikasi)**: buat token dengan scope di panel admin -> **Token API** (`temp.create` / `permanent.create`) dan kirim sebagai `X-API-Key`.
  - sementara: `POST /api/v1/api/temp-addresses`
  - permanen: `POST /api/v1/api/addresses` dengan isi `{"username": "...", "domain": "..."}`
- **Kunci API global**: `integration.api_key` di config.yaml memiliki akses admin penuh (pengaturan, domain, pembersihan, ...) dan juga dapat membuat kedua jenis kotak. Kirim sebagai `Authorization: Bearer` atau `X-API-Key`. Token proyek hanya untuk membuat.
- Membuat kotak lewat situs tidak perlu kunci dan dibatasi per IP.

### Sakelar umum pembuatan lewat API

- `integration.allow_creation` (default true): nonaktifkan untuk menghentikan semua pembuatan alamat sementara dengan kunci API.
- Saat sakelar nonaktif, situs tetap berfungsi: halaman bawaannya mengidentifikasi diri, panggilan API langsung tidak. Dengan begitu situs tetap dapat dipakai sementara skrip tetap di luar; ini bukan batas keamanan.

## Kotak surat domain pendek (短期域名邮箱)

Modul terpisah untuk pool berisi banyak domain (ribuan). Independen dari kotak surat sementara dan permanen: tabel sendiri, pengaturan sendiri (`shortmail` di config.yaml, diedit di halaman khusus), dan tidak ada endpoint milik keduanya yang mendaftar atau melayaninya.

Setiap domain di pool adalah domain registrable tersendiri, dengan akhirannya terdaftar di Public Suffix List (PSL). Karena itu, kotak surat di sini adalah alamat di domain yang mandiri, bukan satu alamat lagi di domain yang dipakai bersama semua pengguna.

- Impor diperiksa sekitar satu detik setelah diterima, dan seluruh batch masuk ke pool bersama-sama setelah lolos pemeriksaan.
- **Domain** ditambahkan di `/admin/short-domains` atau lewat `POST /api/v1/short/domains` (isi `{"domains": ["a.com", "b.com"]}`, hingga 5.000 per permintaan) dengan token yang memiliki scope `short.domains.manage`. Kumpulan tersebut menampung hingga 500.000 domain.
- **Kategori**: `shortmail.categories` mengelompokkan domain berdasarkan akhiran: domain yang namanya berakhir dengan salah satu akhiran sebuah kategori termasuk dalam kategori itu (pada batas titik, sehingga huruf yang sama di tengah nama tidak dihitung), dan jika beberapa cocok kategori teratas dalam daftar yang berlaku. Daftar di `/admin/short-domains` dapat difilter berdasarkan kategori, satu akhiran, status, atau pencarian sebagian nama, dan dari satu baris domain tersebut saja dapat ditampilkan. Saat membuat kotak surat, pilihan dapat dibatasi dengan cara yang sama: `POST /api/v1/short/addresses` menerima `category`, `suffix` atau `uncategorized` di isi, salah satu saja. Daftar yang disimpan langsung berlaku: modul mengelompokkan seluruh kumpulan kembali menurut daftar itu dan menyimpan bersama setiap domain kategori tempatnya berada (migrasi 011), sehingga menghitung dan menyaring menurut kategori adalah pencarian lewat indeks sebesar apa pun kumpulannya. Halaman `/short` menawarkan pilihan yang sama: kategori dan akhiran dengan domain tersedia, domain tanpa kategori (`GET /api/v1/short/status`), atau sembarang.
- **Pemeriksaan MX**: setiap domain diperiksa setiap `shortmail.mx_check_minutes` (default 480 menit) dan hanya dipakai selama semua record MX-nya mengarah ke server ini (`server.hostname`). Pemeriksaan menggerakkan sakelarnya sendiri: domain yang record-nya berhenti mengarah ke sini segera dinonaktifkan dan tiga menit kemudian diperiksa ulang; jika record-nya sudah mengarah ke sini lagi pada saat itu, domain segera diaktifkan kembali, jika belum, domain tetap nonaktif dan hanya diperiksa lagi pada pemeriksaan rutin berikutnya. Domain yang Anda nonaktifkan manual tidak pernah diaktifkan kembali oleh pemeriksaan. Penumpukan besar diperiksa dalam potongan 5.000, domain yang belum pernah diperiksa lebih dulu, sehingga impor tidak menunggu di belakangnya. Resolver yang ditanyai pemeriksaan diatur dengan `shortmail.mx_nameservers` (sampai tiga alamat IP; kosong untuk resolver server sendiri): setiap pemeriksaan adalah kueri dingin, jadi pada kumpulan besar pengaturan ini menentukan berapa lama satu putaran berlangsung, dan log memberi peringatan ketika satu putaran lebih lama daripada intervalnya. Kueri yang tidak dijawab dicoba lagi setelah 2, 8, 32 menit, dan seterusnya, sampai interval reguler. Domain yang sudah tidak bisa menerima surat di sini dihitung: setelah `shortmail.mx_gone_disable_after` pemeriksaan beruntun (default 15) tidak menemukan catatan MX atau domainnya, domain dinonaktifkan permanen; domain tersebut terdaftar bersama domain yang dinonaktifkan secara manual dan tidak diperiksa lagi sampai Anda mengaktifkannya secara manual. Pemeriksaan dengan hasil lain (catatannya mengarah ke sini lagi, atau ke tempat lain) memulai hitungan dari awal; kueri tanpa jawaban tidak dihitung dan tidak mereset hitungan. Daftar di `/admin/short-domains` menunjukkan seberapa jauh sebuah domain sudah menuju ke situ, dan pilihan di sana dapat mencakup beberapa halaman, sehingga ribuan domain bisa diaktifkan atau dihapus sekaligus.
  - Domain yang bermasalah baru ketahuan saat pemeriksaan berikutnya, jadi interval ini adalah waktu maksimal domain tersebut masih bisa terpakai: hingga 8 jam dengan nilai default.
- **Membuat kotak**: `POST /api/v1/short/addresses` atau halaman `/short`. Isi bisa kosong atau berisi salah satu dari `category`, `suffix` (lihat Kategori) dan `uncategorized` (`true`: domain tanpa kategori) untuk membatasi pilihan: antrean memilih domain yang paling lama tidak digunakan, dan setiap domain diberikan paling banyak `shortmail.takes_per_domain_per_minute` kali per menit. `429` dengan `Retry-After` saat kuota menit habis; `503` saat tidak ada domain yang siap. Penerimaannya sama dengan rute pembuatan biasa, dengan sakelar khusus modul `shortmail.allow_api_creation`.
- **Membaca email**: `GET /api/v1/short/{token}/emails`, `GET /api/v1/short/{token}/emails/{id}` (juga `/raw` dan `/attachments/{id}`), `GET /api/v1/short/{token}/info`, `DELETE /api/v1/short/{token}`. Responsnya memiliki bentuk yang sama dengan endpoint kotak biasa.
- Kotak kedaluwarsa setelah `shortmail.address_lifetime_hours` (default 12) dan dihapus bersama emailnya.
- **Statistik**: dasbor menghitung kotak ini dan emailnya seperti lainnya. Penyimpanannya punya batas sendiri (`shortmail.max_storage_mb`, default 50 GB).
- Memerlukan `db/migrations/009_short_domains.sql`, `db/migrations/010_short_domain_auto_disable.sql` dan `db/migrations/011_short_domain_scale.sql` dan `db/migrations/012_short_domain_retire.sql`; lihat bagian Memperbarui di atas.

## Mode pemeliharaan

`maintenance.enabled` di config.yaml, atau sakelar di bagian atas halaman pengaturan panel admin, menutup situs bagi pengunjung tanpa menghentikan apa pun. Berlaku seketika dan dimatikan dengan cara yang sama.

- **Halaman** menjawab dengan pemberitahuan pemeliharaan (HTTP 503 dengan `Retry-After`) dalam bahasa pengunjung.
- **API**: setiap permintaan pengunjung menerima `503 {"detail": {"code": "maintenance", "message": "..."}}`; `/api/v1/health` tetap menjawab 200 dan melaporkan `"maintenance": true`.
- **Tetap terbuka**: panel admin, pemeriksaan kesehatan dan wizard penyiapan, sehingga mode selalu bisa dimatikan. MX tetap menerima email.

## Panel admin dan API

- Token admin: `admin.token` di `config.yaml` (dibuat oleh `setup.sh` atau wizard penyiapan)
- Kunci API global: `integration.api_key` di `config.yaml` (akses penuh yang sama dengan token admin, plus pembuatan kotak; token proyek hanya untuk membuat)
- Referensi API dengan uji coba sekali klik: `/api`; Swagger: `/docs`
- Lihat [docs/admin-panel.md](docs/admin-panel.md) dan [docs/security.md](docs/security.md)

## Cadangan dan pemulihan

- **Basis data** (semua alamat, email, dan lampiran):
  ```bash
  docker exec tempmail_db pg_dump -U tempmail tempmail | gzip > backup-$(date +%F).sql.gz
  docker exec -i tempmail_db psql -U tempmail -d tempmail < backup.sql   # pulihkan
  ```
- **Konfigurasi**: `config.yaml` (token admin, sandi basis data, kunci integrasi) dan `.env`; simpan salinannya, keduanya tidak ada di git.
- **TLS**: `certs/` (`cert.pem`, `key.pem`); bisa diterbitkan ulang dari panel.

## Dokumentasi multibahasa

- [English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Português](README.pt.md) · [Русский](README.ru.md) · [العربية](README.ar.md) · [हिन्दी](README.hi.md) · [Italiano](README.it.md) · [Türkçe](README.tr.md) · [Bahasa Indonesia](README.id.md) · [Tiếng Việt](README.vi.md)
- [Panduan penerapan](docs/deployment.md) ([简体中文](docs/deployment.zh-CN.md)) · [Panel admin](docs/admin-panel.md) · [Keamanan](docs/security.md)

## Changelog

Lihat [CHANGELOG.md](CHANGELOG.md). Paket terbaru ada di [halaman rilis](https://github.com/weige0831/WGTemporaryEmail/releases).

## Lisensi

[MIT](LICENSE) — berdasarkan [Lm36/tempmail-server](https://github.com/Lm36/tempmail-server) dan [Lm36/mailbucket](https://github.com/Lm36/mailbucket) (keduanya MIT).
