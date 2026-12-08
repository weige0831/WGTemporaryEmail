# WGTemporaryEmail

프라이버시 우선의 셀프호스팅 일회용 임시 이메일 서비스.

**데모 사이트: [https://mail.minecraft.fashion](https://mail.minecraft.fashion/)** · API 레퍼런스: [https://mail.minecraft.fashion/api](https://mail.minecraft.fashion/api) · 관리 패널: `https://mail.minecraft.fashion/admin`

WGTemporaryEmail은 두 개의 훌륭한 오픈소스 프로젝트를 통합하고, 완전한 운영용 제품으로 확장한 것입니다.

| 원본 프로젝트 | 역할 | 본 프로젝트의 확장 |
|---|---|---|
| [Lm36/tempmail-server](https://github.com/Lm36/tempmail-server) | 백엔드 (FastAPI API + Go MX 서버 + PostgreSQL) | 관리 API(`/api/v1/admin/*`), 최초 설정 마법사, 설정 핫 업데이트, 영구 및 단기 도메인 메일함, API 토큰, 와일드카드와 비공개 도메인, CPU 기반 속도 제한, 점검 모드, 저장 한도 자동 정리, 보안 강화 |
| [Lm36/mailbucket](https://github.com/Lm36/mailbucket) | 사용자 프론트엔드 (Next.js 15) | `web/`에 통합, 동일 출처 API 호출, 정적 내보내기를 nginx로 제공, 16개 언어 관리 패널 `/admin`, 최초 마법사 `/setup`, XSS 살균(DOMPurify), 16개 언어 지원 |

모든 프로젝트는 MIT 라이선스이며 원저작자의 저작권 표기를 유지합니다. 훌륭한 작업을 해주신 [Lm36](https://github.com/Lm36)님께 감사드립니다.

## 기능

- **RFC 호환 MX 서버** - 포트 25에서 모든 제공업체의 메일을 수신
- **임시 메일함** - 등록 없이 주소를 발급, 사용자 이름 지정 가능. 첨부파일, 원본 메일 다운로드, DKIM/SPF/DMARC 배지, 다크 모드를 갖춘 받은편지함
- **영구 메일함** - 주소가 계속 유지되는 메일함. 해당 토큰으로 어느 기기에서든 로그인할 수 있습니다
- **단기 도메인 메일함 풀** - 최대 50만 개의 도메인을 하나의 풀로. 큐가 가장 오래 사용하지 않은 도메인을 새 메일함에 할당하고, 자동 MX 검사가 잘못된 도메인을 중지·복구합니다
- **도메인** - 일반, 와일드카드(`*.example.com`), 비공개 도메인 지원. 기존 주소에 영향을 주지 않고 도메인 비활성화, 대량 가져오기, MX 레코드 검사
- **API와 토큰** - 프로젝트별 범위 토큰, 전역 API 키, 원클릭 테스트가 포함된 API 참고서
- **관리 패널**(16개 언어) - 실시간 및 기간별 통계, 호스트 부하, 메일/주소/도메인 관리, 속도 제한, 설정 핫 업데이트, 수동 정리
- **속도 제한과 부하 보호** - 전용 페이지의 IP별 속도 제한, CPU 기반 허용 제어, 멀티 워커 API로 높은 부하에서도 응답 유지
- **최초 설정 마법사** - 브라우저에서 도메인·호스트명·관리 토큰·패널 도메인 설정
- **Let's Encrypt 자동화** - 관리 패널에서 원클릭 발급, 자동 갱신. MX와 패널 HTTPS가 한 장의 인증서를 공유하며 갱신 후 MX 재시작 불필요
- **저장 제어** - `max_storage_mb` 상한, 가장 오래된 메일부터 자동 삭제. 주소당 메일 수 제한 포함. 단기 도메인 풀에는 별도의 상한이 있습니다
- **접근 제어** - 패널 도메인 바인딩 후 IP/다른 도메인의 사용자 패널 접근 차단 가능. 관리 패널과 API는 항상 접근 가능
- **점검 모드** - 스위치 하나로 방문자의 페이지와 API에 점검 중 안내를 방문자의 언어로 반환하고, 관리 패널과 메일 수신은 계속 동작합니다
- **보안** - 속도 제한, XSS 살균, ORM 기반 SQL 보호, 상수 시간 토큰 비교, 비루트 컨테이너, DB 비밀번호 필수, 취약한 기본값 없음
- **16개 언어** - English, 简体中文, 繁體中文, 日本語, 한국어, Español, Français, Deutsch, Português, Русский, العربية(RTL), हिन्दी, Italiano, Türkçe, Bahasa Indonesia, Tiếng Việt

## 아키텍처

```
인터넷
  │
  ├─ :25  ───────────────► mx     (Go SMTP, config.yaml을 5초마다 핫 리로드)
  │
  └─ :80 / :443 ────────► web    (nginx: 정적 프론트엔드 + 리버스 프록시)
       ├─ /                  사용자 패널(16개 언어)
       ├─ /short             단기 도메인 메일함
       ├─ /admin             관리 패널(16개 언어)
       ├─ /setup             최초 설정 마법사
       ├─ /api/* ──────────► api    (FastAPI, 내부 네트워크 전용)
       ├─ /docs, /openapi.json ──► api    (Swagger)
       └─ /.well-known/acme-challenge/  (certbot 사이드카용)
            │
            └──► postgres(내부 전용)
```

- `api`와 `postgres`는 호스트에 포트를 공개하지 않으며 모든 트래픽은 nginx를 통합니다.
- `certbot` 사이드카가 HTTP-01 webroot 방식으로 인증서를 발급·갱신하며, 인증서나 설정 변경 시 `web`이 nginx를 자동 리로드합니다.

## 배포

### 요구 사항

- DNS를 관리할 수 있는 도메인(메일 수신에 MX 레코드 필수)
- 공인 IP가 있는 VPS. 포트 **25**와 **80** 접근 가능(패널 HTTPS는 443)
- Docker + Docker Compose, 약 1GB 메모리(작은 VPS는 swap 권장), 수 GB 디스크

### 방법 A: 대화형 설치 스크립트

```bash
git clone https://github.com/weige0831/WGTemporaryEmail.git
cd WGTemporaryEmail
./setup.sh
```

수신 도메인, 메일 호스트명, 웹 포트, CORS, TLS 옵션을 묻고 `config.yaml`(랜덤 관리 토큰 포함)과 `.env`를 생성한 뒤 DNS 레코드를 출력하고 `docker compose up -d --build`를 실행합니다.

### 방법 B: 수동 설정

```bash
git clone https://github.com/weige0831/WGTemporaryEmail.git
cd WGTemporaryEmail
cp config.yaml.example config.yaml
cp .env.example .env
# 1) config.yaml 편집: domains, server.hostname, admin.token, DB 비밀번호
# 2) .env 편집: DB_PASSWORD(필수), WEB_PORT(기본 80)
mkdir -p certs
docker compose up -d --build
```

첫 방문 시 **/setup 마법사**가 열립니다(예제 설정은 `setup.initialized: false`). 브라우저에서 같은 내용을 입력하면 됩니다.

### DNS 레코드

```
mail.내도메인.  IN  A    <서버 IP>      # 메일 호스트명
내도메인.       IN  MX  10 mail.내도메인.
```

또한 VPS 제공업체에 서버 IP의 역방향 DNS(PTR)를 `mail.내도메인`으로 설정해 달라고 요청하세요.

### TLS / 패널 HTTPS 활성화

1. 관리 패널 → 시스템 설정 → 패널 접속 도메인: `mail.내도메인` 등을 입력하고 DNS A 레코드를 서버로 연결
2. TLS 인증서 카드 → 이메일 입력 → **인증서 발급 / 갱신**(SAN 인증서가 메일 호스트명과 패널 도메인을 모두 포함)
3. `tls.enabled`를 켭니다. 적용하려면 MX 컨테이너를 재시작해야 한다고 패널이 안내합니다. 인증서 자체는 재시작 없이 반영됩니다.
4. 패널 HTTPS는 443에서 자동 제공되며 인증서는 자동 갱신됩니다

### 접근 제어

관리 패널 → 기능 스위치 → **IP / 다른 도메인으로 사용자 패널 접속 허용**:

- 켬(기본): 어느 주소에서든 사용자 패널 접근 가능
- 끔: 비공식 도메인과 IP의 접근은 공식 패널 도메인으로 리디렉션됩니다. `/admin`, `/api/*`, `/docs`, 인증서 검증 경로는 항상 어느 주소에서든 접근 가능하므로 스스로 잠기는 일이 없습니다

### 포트 포워딩(NAT, frp) 뒤에 있을 때

25, 80, 443 포트가 포트 포워딩을 거쳐 서버에 도달하면 서버는 모든 연결을 포워더 주소에서 온 것으로 봅니다. 로그에는 모든 메일의 발신지가 하나로 찍히고, IP별 제한(`max_messages_per_hour_per_ip`, `max_connections_per_ip`, nginx 버킷)은 모든 사람을 한 클라이언트로 셉니다. 포워더가 **PROXY protocol** 헤더를 보낼 수 있으면(frp: `transport.proxyProtocolVersion = "v1"`) `.env`에 `PROXY_PROTOCOL=1`을 설정하십시오. 그러면 `mx`와 `web` 컨테이너가 각 클라이언트의 실제 주소를 헤더에서 가져옵니다. 반드시 포워더에서도 함께 켜고 설정하십시오. 헤더 없는 연결은 닫힙니다. `server.max_connections_per_ip`(기본값 0 = 끄기)은 바로 이 경우를 위한 설정입니다.

### 메일 안의 이미지

메일을 표시할 때 다른 서버의 이미지는 불러오지 않습니다. 불러오면 발신자에게 메일이 열렸음이 알려지기 때문입니다. 읽는 사람은 메일마다 "이미지 표시"(메일 위쪽 버튼)를 선택할 수 있습니다. 모든 메일에서 처음부터 불러오게 하려면 `.env`에서 `web` 컨테이너에 `REMOTE_IMAGES=true`를 설정하십시오.

### 로그 및 디스크 자동 정리

- 메일 데이터: 만료 주소 자동 삭제, 총량은 `max_storage_mb`(기본 1GB)로 제한 - 가장 오래된 메일부터 정리
- 컨테이너 로그: 각 서비스는 10MB × 3개 파일로 로테이션(컨테이너당 최대 30MB)
- 빌드 캐시: `docker system prune` + `docker builder prune` 매주 실행(cron)
- apt 캐시: `apt-get autoclean` 매월 실행(cron)
- journald는 200MB로 제한되며, 위 설정은 `setup.sh`가 자동 구성

### 업데이트

```bash
cd WGTemporaryEmail
git pull
# 데이터베이스 마이그레이션을 순서대로 적용합니다(모두 실행해도 됩니다. 각각 멱등입니다;
# 006과 007은 CONCURRENTLY / VACUUM을 사용하므로 psql -1은 사용하지 마세요)
for f in db/migrations/*.sql; do
  docker compose exec -T postgres psql -U tempmail -d tempmail < "$f"
done
docker compose build
docker compose up -d --force-recreate
```

마이그레이션은 `db/migrations/`에 있으며 모두 멱등(재실행 가능)이고, 해당 기능 이전에 만든 설치를 업그레이드할 때만 필요합니다. 새 설치는 `db/init/schema.sql`이 전체 구조를 만듭니다. 알아둘 점이 두 가지 있습니다.

- 1.6의 `domain`/`domain_rev` 열이 없으면(마이그레이션 007) API는 시작을 거부합니다. 저장할 수 없는 메일을 계속 받지 않습니다.
- 단기 도메인 모듈에는 마이그레이션 009, 010, 011, 012가 필요합니다. 없으면 해당 모듈은 503을 반환하고 나머지는 정상 동작합니다. 모듈의 엔드포인트가 이들이 추가하는 열을 읽으므로 1.6.16 이미지보다 먼저 010을, 1.6.29 이미지보다 먼저 011을 적용하세요. 마찬가지로 1.10.0 이미지보다 먼저 012를 적용하세요.

작은 VPS에서는 작업 PC에서 프론트엔드를 빌드하고(`cd web && npm run build`), 사전 빌드 덮어쓰기 파일(`docker-compose.prebuilt.yml`)로 `web/out`을 배포할 수 있습니다. [docs/deployment.md](docs/deployment.md#low-disk-deployments-prebuilt-frontend)를 참조하세요.

### 제거

```bash
docker compose down -v   # -v는 모든 메일 데이터도 삭제
```

## 도메인

도메인은 `config.yaml`에서 설정하고 관리 패널의 도메인 페이지에서 관리합니다(단건 추가 또는 한 줄에 하나씩 대량 가져오기).

- **일반**: `your-domain.com`은 `user@your-domain.com`으로 보낸 메일을 받습니다.
- **와일드카드**: `*.example.com`은 모든 하위 도메인으로 보낸 메일을 받으며, 주소는 구체적인 하위 도메인 위에 만들어집니다. 전용 MX 레코드가 필요합니다: `*.example.com. IN MX 10 <mail host>`.
- **비공개**: `GET /api/v1/domains`에 표시되지 않으며, 일치하는 범위의 토큰만 그 위에 주소를 만들 수 있습니다.
- **비활성화**(`disabled_domains`): 새 주소 만들기만 막습니다. 기존 주소는 계속 메일을 받으므로 도메인을 단계적으로 폐기할 수 있습니다.
- **MX 검사**: 패널이 서버 자체의 리졸버로 각 도메인의 MX 레코드를 조회해 `server.hostname`과 비교하므로, DNS가 아직 설정되지 않은 도메인은 한눈에 보입니다.

## 통계, 속도 제한, 부하 보호

- **통계**: 대시보드에 실시간 수치(활성 주소, 저장된 메일, 최근 24시간 메일)와 1일·7일·30일·1년·전체 기간의 기간별 통계가 표시됩니다(`GET /api/v1/admin/stats/overview?window=7d`). 카운터는 이벤트 발생 시 기록되므로 정리 후에도 수치가 남습니다.
- **호스트 부하**: 대시보드에 서버의 CPU와 메모리 사용량이 표시됩니다.
- **속도 제한**: 전용 페이지 `/admin/rate-limits`에 IP별 제한이 6개 있습니다. 주소 생성, 영구 주소 생성, API 생성, 설정, 관리, 메일 읽기. 0은 해당 제한을 끕니다.
- **부하 보호**: 백그라운드 샘플러가 호스트 CPU를 읽어 API가 받아들이는 스크립트 요청 수를 조정합니다(`adaptive.enabled`, `adaptive.start_cpu_percent`). 스크립트가 바빠도 브라우저는 계속 응답을 받습니다. API는 기본적으로 2개의 워커로 동작합니다(`API_WORKERS`).

## 영구 메일함과 연동 API

자동 만료되는 임시 주소 외에 **영구 메일함**을 제공합니다. 주소는 영구 보존되고 메일은 보관 기간(`tempmail.permanent_email_retention_days`, 기본 30일)이 지나면 삭제됩니다. 영구 메일함 총수는 `tempmail.max_permanent_addresses`로 제한할 수 있습니다(0 = 무제한).

- **웹**: `/mailbox` —— 사용자 이름을 정해 만들고 액세스 토큰을 저장하면 어느 기기에서든 그 토큰으로 로그인할 수 있습니다. 받은편지함은 임시 메일함과 동일합니다(검색, 자동 새로고침, HTML/텍스트, 첨부, 원본 다운로드).
- **API(인증 필요)**: 관리 패널 → **API 토큰**에서 범위가 정해진 토큰을 만들고(`temp.create` / `permanent.create`), `X-API-Key`로 보냅니다.
  - 임시: `POST /api/v1/api/temp-addresses`
  - 영구: `POST /api/v1/api/addresses`, 본문은 `{"username": "...", "domain": "..."}`
- **전역 API 키**: config.yaml의 `integration.api_key`는 완전한 관리 권한(설정, 도메인, 정리 등)을 가지며 두 종류의 메일함도 만들 수 있습니다. `Authorization: Bearer` 또는 `X-API-Key`로 보냅니다. 프로젝트 토큰은 생성 전용입니다.
- 웹사이트에서 직접 만드는 것은 키가 필요 없고 IP별로 속도 제한됩니다.

### API 생성 마스터 스위치

- `integration.allow_creation`(기본 true): 끄면 API 키로 임시 주소를 만드는 모든 요청이 중단됩니다.
- 꺼진 동안에도 웹사이트는 그대로 사용할 수 있습니다. 번들된 페이지는 자신을 표시하고, 직접 API 호출은 표시하지 않습니다. 스크립트를 막으면서 사이트는 사용할 수 있게 유지하기 위한 것으로, 보안 경계가 아닙니다.

## 단기 도메인 메일함

수많은 도메인(수천 개)을 풀로 관리하는 별도의 모듈입니다. 위의 임시·영구 메일함과 독립적이며, 자체 테이블과 자체 설정(config.yaml의 `shortmail`, 전용 페이지에서 편집)을 갖고, 다른 엔드포인트는 이 모듈을 나열하거나 제공하지 않습니다.

풀의 각 도메인은 저마다 독립된 등록 가능 도메인이며, 그 접미사는 Public Suffix List(PSL)에 등재되어 있습니다. 따라서 여기서 만든 메일함은 모두 독립된 도메인 위의 주소이지, 모든 사용자가 함께 쓰는 도메인 위의 또 하나의 주소가 아닙니다.

- 가져오기는 등록 약 1초 후 검사되며, 검사가 끝난 배치 전체가 함께 풀에 들어갑니다.
- **도메인**은 `/admin/short-domains`에서 추가하거나, `short.domains.manage` 범위의 토큰으로 `POST /api/v1/short/domains`(본문 `{"domains": ["a.com", "b.com"]}`, 한 번에 최대 5,000개)로 추가합니다. 풀에는 최대 50만 개의 도메인을 넣을 수 있습니다.
- **분류**: `shortmail.categories`가 접미사별로 도메인을 묶습니다. 도메인 이름이 분류의 접미사 중 하나로 끝나면(점 경계에서만. 이름 중간에 같은 글자가 있어도 해당하지 않음) 해당 분류에 속하며, 여러 곳에 해당하면 목록에서 앞쪽 분류가 우선합니다. `/admin/short-domains`의 목록은 분류, 접미사 하나, 상태, 이름 일부 검색으로 좁힐 수 있고, 한 행에서 그 도메인만 표시할 수도 있습니다. 메일함 생성 시에도 같은 방식으로 범위를 정할 수 있습니다. `POST /api/v1/short/addresses`의 본문에는 `category`, `suffix`, `uncategorized` 중 하나를 넣습니다. 저장하면 즉시 적용됩니다. 모듈이 전체 풀을 새 목록으로 다시 분류하고 각 도메인이 속한 분류를 도메인과 함께 저장하므로(마이그레이션 011) 풀의 크기와 관계없이 분류별 집계와 필터링이 인덱스로 처리됩니다.사용자 페이지 `/short`에서도 같은 선택을 할 수 있습니다. 사용 가능한 도메인이 있는 분류와 접미사, 분류 없는 도메인(`GET /api/v1/short/status`) 또는 무작위입니다.
- **MX 검사**: 각 도메인은 `shortmail.mx_check_minutes`(기본 480분)마다 검사되며, MX 레코드가 모두 이 서버를 가리키는 동안만 사용됩니다(`server.hostname`). 검사가 스위치를 직접 움직입니다. 레코드가 이 서버를 가리키지 않게 된 도메인은 즉시 중지되고 3분 후 다시 확인됩니다. 그때 다시 가리키고 있으면 즉시 복구되고, 그렇지 않으면 중지된 채로 이후에는 정기 검사에서만 확인됩니다. 직접 중지한 도메인은 검사로 자동 복구되지 않습니다. 기한이 지난 도메인이 많으면 5,000개씩 나누어 검사하며 한 번도 검사하지 않은 도메인을 먼저 처리하므로, 가져온 도메인이 그 뒤에서 기다리지 않습니다. 검사가 조회하는 리졸버는 `shortmail.mx_nameservers`로 지정합니다(IP 주소 최대 3개, 비워 두면 서버 자체 리졸버). 매번 콜드 조회이므로 풀이 클 때는 한 바퀴 검사 시간이 여기서 정해지고, 한 바퀴가 간격보다 오래 걸리면 로그에 경고가 남습니다. 응답이 없던 조회는 2분, 8분, 32분… 순으로 다시 시도하며 정기 간격을 넘지 않습니다.더 이상 메일을 받을 수 없게 된 도메인은 따로 셉니다. `shortmail.mx_gone_disable_after`회(기본 15회) 연속으로 MX 레코드가 없거나 도메인이 없다는 결과가 나오면 그 도메인은 영구적으로 비활성화됩니다. 수동으로 비활성화한 도메인과 같은 목록에 표시되며, 수동으로 활성화하기 전까지는 다시 검사되지 않습니다. 다른 결과(MX 레코드가 다시 발견되었거나 다른 곳을 가리킴)가 나오면 횟수는 처음부터 다시 세며, 응답 없는 조회는 횟수에 들어가지도 초기화하지도 않습니다. `/admin/short-domains` 목록은 도메인이 얼마나 진행되었는지 보여 주고, 그곳의 선택은 여러 페이지에 걸칠 수 있어 수천 개의 도메인을 한 번에 활성화하거나 삭제할 수 있습니다.
  - 잘못된 도메인은 다음 검사 때 발견되므로, 이 간격이 잘못된 도메인이 계속 사용될 수 있는 최대 시간입니다. 기본값에서는 최대 8시간입니다.
- **메일함 생성**: `POST /api/v1/short/addresses` 또는 페이지 `/short`. 본문은 비워 두거나, 범위를 좁히는 `category`, `suffix`(「분류」 참조), `uncategorized`(`true`: 분류 없는 도메인) 중 하나를 넣습니다. 큐가 가장 오래 사용하지 않은 도메인을 고르고, 각 도메인은 매분 `shortmail.takes_per_domain_per_minute`회까지만 할당됩니다. 이 분의 할당을 다 쓰면 `Retry-After`가 담긴 `429`, 준비된 도메인이 없으면 `503`이 반환됩니다. 허용 규칙은 일반 생성 경로와 같고, 모듈 자체 스위치 `shortmail.allow_api_creation`을 따릅니다.
- **메일 읽기**: `GET /api/v1/short/{token}/emails`, `GET /api/v1/short/{token}/emails/{id}`(`/raw`와 `/attachments/{id}`도 있음), `GET /api/v1/short/{token}/info`, `DELETE /api/v1/short/{token}`. 응답 형태는 일반 메일함 엔드포인트와 같습니다.
- 메일함은 `shortmail.address_lifetime_hours`(기본 12)가 지나면 만료되어 메일과 함께 삭제됩니다.
- **통계**: 대시보드는 이 메일함과 메일을 다른 것과 똑같이 집계합니다. 저장 공간에는 별도의 상한이 있습니다(`shortmail.max_storage_mb`, 기본 50 GB).
- `db/migrations/009_short_domains.sql`, `db/migrations/010_short_domain_auto_disable.sql`과 `db/migrations/011_short_domain_scale.sql`과 `db/migrations/012_short_domain_retire.sql`이 필요합니다. 위의 업데이트 섹션을 참조하세요.

## 점검 모드

config.yaml의 `maintenance.enabled` 또는 관리 패널 설정 페이지 맨 위의 스위치로, 아무것도 멈추지 않고 방문자에게 사이트를 닫을 수 있습니다. 즉시 적용되며 같은 방법으로 끌 수 있습니다.

- **페이지**는 점검 중 안내(`Retry-After`가 담긴 HTTP 503)를 방문자의 언어로 반환합니다.
- **API**: 방문자의 모든 요청은 `503 {"detail": {"code": "maintenance", "message": "..."}}`를 받습니다. `/api/v1/health`는 계속 200을 반환하며 `"maintenance": true`를 알립니다.
- **열어두는 것**: 관리 패널, 상태 확인, 설정 마법사. 그래서 언제든 모드를 끌 수 있습니다. MX는 메일을 계속 받습니다.

## 관리 패널과 API

- 관리 토큰: `config.yaml`의 `admin.token`(`setup.sh` 또는 설정 마법사가 생성)
- 전역 API 키: `config.yaml`의 `integration.api_key`(관리 토큰과 같은 완전한 권한에 메일함 생성까지 가능. 프로젝트 토큰은 생성 전용)
- 원클릭 테스트가 포함된 API 참고서: `/api`, Swagger: `/docs`
- [docs/admin-panel.md](docs/admin-panel.md)와 [docs/security.md](docs/security.md)를 참조하세요.

## 백업 및 복원

- **데이터베이스**(모든 주소, 메일, 첨부):
  ```bash
  docker exec tempmail_db pg_dump -U tempmail tempmail | gzip > backup-$(date +%F).sql.gz
  docker exec -i tempmail_db psql -U tempmail -d tempmail < backup.sql   # 복원
  ```
- **설정**: `config.yaml`(관리 토큰, DB 비밀번호, 연동 키)과 `.env`. git에 없으므로 따로 보관하세요.
- **TLS**: `certs/`(`cert.pem`, `key.pem`). 분실 시 패널에서 재발급할 수 있습니다.

## 다국어 문서

- [English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Português](README.pt.md) · [Русский](README.ru.md) · [العربية](README.ar.md) · [हिन्दी](README.hi.md) · [Italiano](README.it.md) · [Türkçe](README.tr.md) · [Bahasa Indonesia](README.id.md) · [Tiếng Việt](README.vi.md)
- [배포 가이드](docs/deployment.md) ([简体中文](docs/deployment.zh-CN.md)) · [관리 패널](docs/admin-panel.md) · [보안](docs/security.md)

## Changelog

[CHANGELOG.md](CHANGELOG.md)를 참조하세요. 최신 패키지는 [Releases 페이지](https://github.com/weige0831/WGTemporaryEmail/releases)에 있습니다.

## 라이선스

[MIT](LICENSE) — [Lm36/tempmail-server](https://github.com/Lm36/tempmail-server) 및 [Lm36/mailbucket](https://github.com/Lm36/mailbucket)(모두 MIT) 기반.
