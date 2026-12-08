# WGTemporaryEmail

プライバシー最優先の、セルフホスト可能な使い捨て一時メールサービス。

**デモサイト：[https://mail.minecraft.fashion](https://mail.minecraft.fashion/)** · API リファレンス：[https://mail.minecraft.fashion/api](https://mail.minecraft.fashion/api) · 管理パネル：`https://mail.minecraft.fashion/admin`

WGTemporaryEmail は2つの優れたオープンソースプロジェクトを統合し、本番運用可能な完成品へと拡張したものです。

| 元プロジェクト | 役割 | 本プロジェクトでの拡張 |
|---|---|---|
| [Lm36/tempmail-server](https://github.com/Lm36/tempmail-server) | バックエンド（FastAPI API + Go MX サーバー + PostgreSQL） | 管理 API（`/api/v1/admin/*`）、初回セットアップウィザード、設定のホットアップデート、永続・短期ドメインメールボックス、API トークン、ワイルドカードとプライベートドメイン、CPU 連動のレート制限、メンテナンスモード、ストレージ上限の自動クリーンアップ、セキュリティ強化 |
| [Lm36/mailbucket](https://github.com/Lm36/mailbucket) | ユーザーフロントエンド（Next.js 15） | `web/` に統合、同一オリジンの API 呼び出し、静的エクスポートを nginx で配信、16 言語の管理パネル `/admin`、初回ウィザード `/setup`、XSS サニタイズ（DOMPurify）、16 言語対応 |

すべてのプロジェクトは MIT ライセンスで、原作者の著作権表示を保持しています。素晴らしい仕事をしてくれた [Lm36](https://github.com/Lm36) に感謝します。

## 機能

- **RFC 準拠の MX サーバー** - ポート25で任意のプロバイダーからメールを受信
- **一時メールボックス** - 登録なしでアドレスを取得、ユーザー名の指定も可能。添付ファイル、生メールのダウンロード、DKIM/SPF/DMARC バッジ、ダークモードに対応した受信トレイ
- **永続メールボックス** - アドレスがずっと残るメールボックス。そのトークンでどの端末からでもログインできます
- **短期ドメインメールボックスプール** - 最大 50 万のドメインをひとつのプールに。キューが最も使われていないドメインを新しいメールボックスに割り当て、自動 MX チェックが不正なドメインを停止・復帰させます
- **ドメイン** - 通常、ワイルドカード（`*.example.com`）、プライベートに対応。既存アドレスに影響を与えずドメインを無効化、一括インポート、MX レコードのチェック
- **API とトークン** - プロジェクトごとのスコープ付きトークン、グローバル API キー、ワンクリックテスト付きの API リファレンス
- **管理パネル**（16 言語）- リアルタイムと期間別の統計、ホストの負荷、メール/アドレス/ドメイン管理、レート制限、設定のホットアップデート、手動クリーンアップ
- **レート制限と負荷保護** - 専用ページの IP ごとのレート制限、CPU に連動した受け入れ制御、マルチワーカー API で高負荷時も応答を維持
- **初回セットアップウィザード** - ブラウザ上でドメイン・ホスト名・管理トークン・パネルドメインを設定
- **Let's Encrypt 自動化** - 管理パネルからワンクリック発行、自動更新。MX とパネル HTTPS で1枚の証明書を共有し、更新後も MX の再起動は不要
- **ストレージ制御** - `max_storage_mb` の上限、最も古いメールから自動削除。アドレスごとのメール数上限もあり。短期ドメインプールには独自の上限があります
- **アクセス制御** - パネルドメインを設定後、IP/他ドメインからのユーザーパネルアクセスを遮断可能。管理パネルと API は常に到達可能
- **メンテナンスモード** - スイッチひとつで、訪問者へのページと API にメンテナンス中の案内を訪問者の言語で返し、管理パネルとメール受信は動き続けます
- **セキュリティ** - レート制限、XSS サニタイズ、ORM による SQL 保護、定数時間トークン比較、非 root コンテナ、DB パスワード必須、弱いデフォルトなし
- **16言語** - English、简体中文、繁體中文、日本語、한국어、Español、Français、Deutsch、Português、Русский、العربية（RTL）、हिन्दी、Italiano、Türkçe、Bahasa Indonesia、Tiếng Việt

## アーキテクチャ

```
インターネット
  │
  ├─ :25  ───────────────► mx     (Go SMTP、config.yaml を 5 秒ごとにホットリロード)
  │
  └─ :80 / :443 ────────► web    (nginx：静的フロントエンド + リバースプロキシ)
       ├─ /                  ユーザーパネル（16言語）
       ├─ /short             短期ドメインメールボックス
       ├─ /admin             管理パネル（16言語）
       ├─ /setup             初回セットアップウィザード
       ├─ /api/* ──────────► api    (FastAPI、内部ネットワークのみ)
       ├─ /docs、/openapi.json ──► api    (Swagger)
       └─ /.well-known/acme-challenge/  (certbot サイドカー用)
            │
            └──► postgres（内部のみ）
```

- `api` と `postgres` はホストにポート公開せず、すべて nginx 経由です。
- `certbot` サイドカーが HTTP-01 webroot 方式で証明書を発行・更新し、証明書や設定の変更時は `web` が nginx を自動リロードします。

## デプロイ

### 要件

- DNS を管理できるドメイン（メール受信には MX レコードが必要）
- パブリック IP を持つ VPS。ポート **25** と **80** が到達可能（パネル HTTPS には 443）
- Docker + Docker Compose、約1GBメモリ（小さい VPS では swap 推奨）、数GBのディスク

### 方法A：対話式セットアップスクリプト

```bash
git clone https://github.com/weige0831/WGTemporaryEmail.git
cd WGTemporaryEmail
./setup.sh
```

受信ドメイン、メールホスト名、Web ポート、CORS、TLS の選択を尋ねられ、`config.yaml`（ランダムな管理トークン付き）と `.env` を生成し、DNS レコードを表示して `docker compose up -d --build` を実行します。

### 方法B：手動セットアップ

```bash
git clone https://github.com/weige0831/WGTemporaryEmail.git
cd WGTemporaryEmail
cp config.yaml.example config.yaml
cp .env.example .env
# 1) config.yaml を編集：domains、server.hostname、admin.token、DB パスワード
# 2) .env を編集：DB_PASSWORD（必須）、WEB_PORT（既定 80）
mkdir -p certs
docker compose up -d --build
```

初回アクセス時は **/setup ウィザード**が開きます（サンプル設定は `setup.initialized: false` のため）。ブラウザ上で同じ内容を入力すれば完了です。

### DNS レコード

```
mail.あなたのドメイン.  IN  A    <サーバーIP>      # メールホスト名
あなたのドメイン.       IN  MX  10 mail.あなたのドメイン.
```

あわせて VPS プロバイダーに、サーバー IP の逆引き（PTR）を `mail.あなたのドメイン` に設定するよう依頼してください。

### TLS / パネル HTTPS の有効化

1. 管理パネル → システム設定 → パネルアクセスドメイン：`mail.あなたのドメイン` などを入力し、DNS の A レコードをサーバーへ向ける
2. TLS 証明書カード → メールアドレスを入力 → **証明書を発行 / 更新**（SAN 証明書がメールホスト名とパネルドメインの両方をカバー）
3. `tls.enabled` をオンにします。適用には MX コンテナの再起動が必要だとパネルが案内します。証明書自体は再起動なしで反映されます。
4. パネル HTTPS は 443 で自動提供され、証明書は自動更新されます

### アクセス制御

管理パネル → 機能スイッチ → **IP / 他のドメインからのユーザーパネルアクセスを許可**：

- オン（既定）：どのアドレスからもユーザーパネルにアクセス可能
- オフ：非公式ドメインや IP からのアクセスは公式パネルドメインへリダイレクト。`/admin`、`/api/*`、`/docs`、証明書検証パスは常にどのアドレスからも到達可能で、自分を締め出す心配はありません

### ポート転送の内側（NAT・frp）にある場合

25・80・443 番ポートがポート転送経由でサーバーに届く場合、サーバーから見るとすべての接続が転送元のアドレスから来たことになります。ログではすべてのメールの送信元が1つにまとめられ、IP ごとの制限（`max_messages_per_hour_per_ip`、`max_connections_per_ip`、nginx のバケット）は全員を1つのクライアントとして数えます。転送器が **PROXY protocol** ヘッダーを送れる場合（frp：`transport.proxyProtocolVersion = "v1"`）、`.env` で `PROXY_PROTOCOL=1` を設定すると、`mx` と `web` の各コンテナはそのヘッダーからクライアントごとのアドレスを取ります。必ず転送器側での有効化と同時に設定してください。ヘッダーのない接続は閉じられます。`server.max_connections_per_ip`（既定 0 = オフ）はまさにこのための設定です。

### メール内の画像

メールを表示するとき、他のサーバーにある画像は読み込みません。読み込むと、送信者にメールが開かれたことが伝わるためです。読者はメールごとに「画像を表示」（メールの上のボタン）を選べます。すべてのメールで最初から読み込ませるには、`.env` で `web` コンテナに `REMOTE_IMAGES=true` を設定します。

### ログとディスクの自動クリーンアップ

- メールデータ: 期限切れアドレスは自動削除され、総量は `max_storage_mb`(既定 1GB)に制限。最も古いメールから削除
- コンテナログ: 各サービスは 10MB × 3 ファイルでローテーション(1コンテナ最大30MB)
- ビルドキャッシュ: `docker system prune` + `docker builder prune` を毎週実行(cron)
- apt キャッシュ: `apt-get autoclean` を毎月実行(cron)
- journald は 200MB に制限。以上の設定は `setup.sh` が自動で行います

### 更新

```bash
cd WGTemporaryEmail
git pull
# データベースマイグレーションを順番に適用（すべて実行しても問題ありません。どれも冪等です；
# 006 と 007 は CONCURRENTLY / VACUUM を使うため、psql -1 は使わないでください）
for f in db/migrations/*.sql; do
  docker compose exec -T postgres psql -U tempmail -d tempmail < "$f"
done
docker compose build
docker compose up -d --force-recreate
```

マイグレーションは `db/migrations/` にあり、どれも冪等（再実行可能）で、対応する機能より前のインストールをアップグレードするときにだけ必要です。新規インストールでは `db/init/schema.sql` が完全な構造を作ります。知っておくべき点が 2 つあります。

- 1.6 の `domain`/`domain_rev` カラムがない場合（マイグレーション 007）、API は起動を拒否します。保存できないメールを受け取り続けることはありません。
- 短期ドメインモジュールにはマイグレーション 009、010、011、012 が必要です。なければそのモジュールは 503 を返し、それ以外は正常に動きます。モジュールのエンドポイントがこれらで追加されるカラムを読むため、1.6.16 のイメージより先に 010 を、1.6.29 のイメージより先に 011 を適用してください。同様に、1.10.0 のイメージより先に 012 を適用してください。

小さな VPS では、手元のマシンでフロントエンドをビルドし（`cd web && npm run build`）、プリビルトの上書きファイル（`docker-compose.prebuilt.yml`）で `web/out` をデプロイできます。[docs/deployment.md](docs/deployment.md#low-disk-deployments-prebuilt-frontend) を参照してください。

### アンインストール

```bash
docker compose down -v   # -v はすべてのメールデータも削除
```

## ドメイン

ドメインは `config.yaml` で設定し、管理パネルのドメインページで管理します（単体追加、または 1 行に 1 つの一括インポート）。

- **通常**：`your-domain.com` は `user@your-domain.com` 宛てのメールを受け取ります。
- **ワイルドカード**：`*.example.com` は任意のサブドメイン宛てのメールを受け取り、アドレスは具体的なサブドメイン上に作成されます。専用の MX レコードが必要です：`*.example.com. IN MX 10 <mail host>`。
- **プライベート**：`GET /api/v1/domains` には表示されず、対応するスコープを持つトークンだけがアドレスを作成できます。
- **無効**（`disabled_domains`）：新しいアドレスの作成だけを止めます。既存のアドレスはメールを受け取り続けるため、ドメインを段階的に廃止できます。
- **MX チェック**：パネルはサーバー自身のリゾルバーで各ドメインの MX レコードを引いて `server.hostname` と比較するため、DNS がまだ設定されていないドメインは一目でわかります。

## 統計、レート制限、負荷保護

- **統計**：ダッシュボードにはリアルタイムの数値（アクティブなアドレス、保存済みメール、過去 24 時間のメール）と、1 日・7 日・30 日・1 年・全期間の期間別統計が表示されます（`GET /api/v1/admin/stats/overview?window=7d`）。カウンターはイベント発生時に書き込まれるため、クリーンアップ後も数値は残ります。
- **ホストの負荷**：ダッシュボードにサーバーの CPU とメモリの使用状況が表示されます。
- **レート制限**：専用ページ `/admin/rate-limits` に IP ごとの制限が 6 つあります。アドレス作成、永続アドレス作成、API 作成、セットアップ、管理、メール読み取り。0 でその制限は無効になります。
- **負荷保護**：バックグラウンドのサンプラーがホストの CPU を読み、API が受け入れるスクリプトリクエストの数を調整します（`adaptive.enabled`、`adaptive.start_cpu_percent`）。スクリプトが混雑していてもブラウザーには応答が届きます。API は既定で 2 つのワーカーで動きます（`API_WORKERS`）。

## 永続メールボックスと連携 API

自動失効する一時アドレスに加えて、**永続メールボックス**も利用できます。アドレスは永久に保持され、メールは保持期間（`tempmail.permanent_email_retention_days`、既定 30 日）を過ぎると削除されます。永続メールボックスの総数は `tempmail.max_permanent_addresses` で制限できます（0 は無制限）。

- **Web**: `/mailbox` —— ユーザー名を決めて作成し、アクセストークンを保存すれば、どの端末からでもそのトークンでログインできます。受信トレイは一時メールと同じ操作感です（検索・自動更新・HTML/テキスト・添付・生メールのダウンロード）。
- **API（要認証）**：管理パネル → **API トークン** でスコープ付きトークンを作成し（`temp.create` / `permanent.create`）、`X-API-Key` として送ります。
  - 一時：`POST /api/v1/api/temp-addresses`
  - 永続：`POST /api/v1/api/addresses`、本文は `{"username": "...", "domain": "..."}`
- **グローバル API キー**：config.yaml の `integration.api_key` は完全な管理者権限（設定、ドメイン、クリーンアップなど）を持ち、両方の種類のメールボックスも作成できます。`Authorization: Bearer` または `X-API-Key` として送ります。プロジェクトトークンは作成のみです。
- ウェブサイト上での作成にはキーが不要で、IP ごとにレート制限されます。

### API 作成の総スイッチ

- `integration.allow_creation`（既定 true）：オフにすると、API キーによる一時アドレスの作成はすべて止まります。
- オフの間もウェブサイトはそのまま使えます。同梱のページは自分を示し、直接の API 呼び出しは示しません。スクリプトを締め出しながらサイトを使える状態に保つためのもので、セキュリティの境界ではありません。

## 短期ドメインメールボックス

多数のドメイン（何千もの）をプールとして管理する独立したモジュールです。上の一時・永続メールボックスから独立しており、独自のテーブルと設定（config.yaml の `shortmail`、専用ページで編集）を持ち、他のエンドポイントはこのモジュールの一覧を返したり提供したりしません。

プールの各ドメインはそれぞれ独立した登録可能ドメインで、そのサフィックスは Public Suffix List（PSL）に掲載されています。そのため、ここでのメールボックスはどれも独立したドメイン上のアドレスであり、全ユーザーが共有するドメイン上の、また一つのアドレスではありません。

- インポートは反映の約 1 秒後にチェックされ、チェックが終わったバッチ全体がまとめてプールに入ります。
- **ドメイン**は `/admin/short-domains` で追加するか、`short.domains.manage` スコープを持つトークンで `POST /api/v1/short/domains`（本文 `{"domains": ["a.com", "b.com"]}`、1 回につき最大 5,000 件）で追加します。プールには最大 50 万件のドメインを入れられます。
- **カテゴリ**: `shortmail.categories` はサフィックスでドメインを分類します。ドメイン名がカテゴリのサフィックスのどれかで終わっていれば（ドットの境界で。名前の途中に同じ文字列があっても数えません）そのカテゴリに入り、複数該当する場合は一覧の先頭側を優先します。`/admin/short-domains` の一覧は、カテゴリ、サフィックス単位、状態、名前の一部による検索で絞り込め、行からそのドメインだけを表示することもできます。メールボックスの作成時も同じように範囲を指定できます。`POST /api/v1/short/addresses` の本文には `category`、`suffix`、`uncategorized` のいずれか一方を入れます。保存するとすぐに反映されます。モジュールがプール全体を新しい一覧で分類し直し、各ドメインが属するカテゴリをドメインとともに保存する（マイグレーション 011）ため、プールの大きさにかかわらずカテゴリ別の集計や絞り込みはインデックスで行われます。ユーザーページ `/short` でも同じ選択ができます。利用可能なドメインがあるカテゴリとサフィックス、分類に属さないドメイン（`GET /api/v1/short/status`）か、おまかせです。
- **MX チェック**：各ドメインは `shortmail.mx_check_minutes`（既定 480 分）ごとにチェックされ、MX レコードがすべてこのサーバーを指している間だけ使われます（`server.hostname`）。チェックはスイッチそのものを操作します。レコードがこのサーバーを指さなくなったドメインは直ちに停止され、3 分後に再確認されます。その時点で再び指すようになっていれば直ちに戻り、そうでなければ停止したまま、以後は通常の定期チェックでのみ確認されます。手動で停止したドメインがチェックによって自動的に戻ることはありません。期限の来たドメインが大量にあるときは 5,000 件ずつに分けてチェックし、未チェックのドメインを先にするので、インポートしたドメインがその後ろで待つことはありません。チェックが問い合わせるリゾルバーは `shortmail.mx_nameservers` で指定します（IP アドレスを最大 3 つ。空欄ならサーバー自身のリゾルバー）。毎回コールドルックアップなので、プールが大きいときは一周にかかる時間がこれで決まり、一周が間隔より長くかかるとログに警告が出ます。応答のなかったルックアップは 2 分、8 分、32 分…と順に再試行し、通常の間隔を上限とします。ここでメールを受け取れなくなったドメインは数えられます。`shortmail.mx_gone_disable_after` 回（既定は 15 回）連続して MX レコードなし、またはドメインなしと判定されると、そのドメインは永久に無効化されます。手動で無効化したドメインと同じ一覧に表示され、手動で有効化するまで再チェックされません。別の結果（MX レコードが再び見つかった、または他を指している）が出るとカウントは最初からやり直し、応答のなかったルックアップは数えもリセットもされません。`/admin/short-domains` の一覧はあと何回で無効化されるかを示し、そこでの選択はページをまたげるので、数千のドメインを一度に有効化または削除できます。
  - 不正になったドメインが見つかるのは次のチェックの時なので、この間隔が不正なドメインが使われ続ける最長時間になります。既定では最長 8 時間です。
- **メールボックスの作成**：`POST /api/v1/short/addresses` またはページ `/short`。本文は空にするか、範囲を限定する `category`、`suffix`（「カテゴリ」参照）、`uncategorized`（`true`：未分類のドメイン）のいずれか1つを入れます。キューが最も使われていないドメインを取り出し、各ドメインは毎分 `shortmail.takes_per_domain_per_minute` 回まで割り当てられます。その分の割り当てを使い切ると `Retry-After` 付きの `429`、利用可能なドメインがない場合は `503` が返ります。受け入れは通常の作成ルートと同じで、モジュール独自のスイッチ `shortmail.allow_api_creation` に従います。
- **メールの読み取り**：`GET /api/v1/short/{token}/emails`、`GET /api/v1/short/{token}/emails/{id}`（`/raw` と `/attachments/{id}` もあります）、`GET /api/v1/short/{token}/info`、`DELETE /api/v1/short/{token}`。レスポンスの形は通常のメールボックスのエンドポイントと同じです。
- メールボックスは `shortmail.address_lifetime_hours`（既定 12）を過ぎると失効し、メールと一緒に削除されます。
- **統計**：ダッシュボードはこれらのメールボックスとメールを他と同じように数えます。ストレージには独自の上限があります（`shortmail.max_storage_mb`、既定 50 GB）。
- `db/migrations/009_short_domains.sql`, `db/migrations/010_short_domain_auto_disable.sql` と `db/migrations/011_short_domain_scale.sql` と `db/migrations/012_short_domain_retire.sql` が必要です。上の「更新」を参照してください。

## メンテナンスモード

config.yaml の `maintenance.enabled`、または管理パネルの設定ページ最上部のスイッチで、何も止めることなく訪問者に対してサイトを閉じることができます。すぐに反映され、同じ方法で戻せます。

- **ページ**はメンテナンス中の案内（`Retry-After` 付きの HTTP 503）を訪問者の言語で返します。
- **API**：訪問者のリクエストはすべて `503 {"detail": {"code": "maintenance", "message": "..."}}` を返します。`/api/v1/health` は引き続き 200 を返し、`"maintenance": true` を示します。
- **開いたまま**：管理パネル、ヘルスチェック、セットアップウィザード。そのためいつでもモードを解除できます。MX はメールを受け取り続けます。

## 管理パネルと API

- 管理トークン：`config.yaml` の `admin.token`（`setup.sh` またはセットアップウィザードが生成）
- グローバル API キー：`config.yaml` の `integration.api_key`（管理トークンと同じ完全な権限に加えてメールボックスの作成も可能。プロジェクトトークンは作成のみ）
- ワンクリックテスト付きの API リファレンス：`/api`、Swagger：`/docs`
- [docs/admin-panel.md](docs/admin-panel.md) と [docs/security.md](docs/security.md) を参照

## バックアップと復元

- **データベース**（全アドレス・メール・添付）:
  ```bash
  docker exec tempmail_db pg_dump -U tempmail tempmail | gzip > backup-$(date +%F).sql.gz
  docker exec -i tempmail_db psql -U tempmail -d tempmail < backup.sql   # 復元
  ```
- **設定**: `config.yaml`（管理トークン・DB パスワード・連携キー）と `.env`。git には含まれないため別途保管してください。
- **TLS**: `certs/`（`cert.pem`、`key.pem`）。失ってもパネルから再発行できます。

## 多言語ドキュメント

- [English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Português](README.pt.md) · [Русский](README.ru.md) · [العربية](README.ar.md) · [हिन्दी](README.hi.md) · [Italiano](README.it.md) · [Türkçe](README.tr.md) · [Bahasa Indonesia](README.id.md) · [Tiếng Việt](README.vi.md)
- [デプロイガイド](docs/deployment.md) ([简体中文](docs/deployment.zh-CN.md)) · [管理パネル](docs/admin-panel.md) · [セキュリティ](docs/security.md)

## Changelog

[CHANGELOG.md](CHANGELOG.md) を参照してください。最新のパッケージは [Releases ページ](https://github.com/weige0831/WGTemporaryEmail/releases) にあります。

## ライセンス

[MIT](LICENSE) — [Lm36/tempmail-server](https://github.com/Lm36/tempmail-server) と [Lm36/mailbucket](https://github.com/Lm36/mailbucket)（いずれも MIT）に基づきます。
