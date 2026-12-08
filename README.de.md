# WGTemporaryEmail

Ein datenschutzorientierter, selbst gehosteter Wegwerf-E-Mail-Dienst.

**Live-Demo: [https://mail.minecraft.fashion](https://mail.minecraft.fashion/)** · API-Referenz: [https://mail.minecraft.fashion/api](https://mail.minecraft.fashion/api) · Admin-Panel: `https://mail.minecraft.fashion/admin`

WGTemporaryEmail ist aus zwei hervorragenden Open-Source-Projekten integriert und zu einem vollständigen, produktionsreifen Paket erweitert worden:

| Ausgangsprojekt | Rolle | Erweiterungen in diesem Projekt |
|---|---|---|
| [Lm36/tempmail-server](https://github.com/Lm36/tempmail-server) | Backend (FastAPI-API + Go-MX-Server + PostgreSQL) | Admin-API (`/api/v1/admin/*`), Erststart-Assistent, Hot-Reload der Konfiguration, dauerhafte und Kurzdomain-Postfächer, API-Token, Wildcard- und private Domains, Rate-Limits mit CPU-gesteuerter Zulassung, Wartungsmodus, Speicherlimit mit automatischer Bereinigung, Sicherheitshärtung |
| [Lm36/mailbucket](https://github.com/Lm36/mailbucket) | Nutzer-Frontend (Next.js 15) | In `web/` integriert, API-Aufrufe über denselben Ursprung, statischer Export, von nginx ausgeliefert, Admin-Panel `/admin` in 16 Sprachen, Erststart-Assistent `/setup`, XSS-Bereinigung (DOMPurify), i18n in 16 Sprachen |

Alle Projekte stehen unter der MIT-Lizenz; die ursprünglichen Urheberrechtshinweise bleiben erhalten. Danke an [Lm36](https://github.com/Lm36) für die großartige Arbeit.

## Funktionen

- **RFC-konformer MX-Server** - empfängt Post von jedem Anbieter auf Port 25
- **Temporäre Postfächer** - eine Adresse ohne Registrierung, eigene Benutzernamen, Posteingang mit Anhängen, Download der Original-Mail, DKIM/SPF/DMARC-Badges, Dark Mode
- **Dauerhafte Postfächer** - eine Adresse, die bleibt; Anmeldung mit ihrem Token von jedem Gerät
- **Pool Kurzdomain-Postfächer** - bis zu eine halbe Million Domains in einem Pool; eine Warteschlange gibt jedem neuen Postfach die am längsten ungenutzte Domain, und die automatische MX-Prüfung schaltet ausgefallene Domains ab und wieder zu
- **Domains** - exakt, Wildcard (`*.example.com`) und privat; eine Domain abschalten, ohne bestehende Adressen zu beeinträchtigen; Massenimport; MX-Record-Prüfung
- **API und Token** - projektbezogene Token mit eingeschränkten Rechten, ein globaler API-Schlüssel und eine API-Referenz mit One-Click-Tests
- **Admin-Panel** (16 Sprachen) - Live- und Zeitraum-Statistiken, Serverlast, E-Mail-/Adress-/Domain-Verwaltung, Rate-Limits, Hot-Konfigurationsupdates, manuelle Bereinigung
- **Rate-Limiting und Lastschutz** - Per-IP-Limits auf einer eigenen Seite, CPU-gesteuerte Zulassung und eine Multi-Worker-API halten die Seite unter Last reagierend
- **Erststart-Assistent** - Domains, Hostname, Admin-Token und Panel-Domain direkt im Browser einrichten
- **Let's-Encrypt-Automatisierung** - Ein-Klick-Ausstellung im Admin-Panel, automatische Erneuerung; MX und Panel-HTTPS teilen sich ein Zertifikat, Erneuerungen erfordern keinen MX-Neustart
- **Speicherkontrolle** - Limit `max_storage_mb`, älteste E-Mails werden automatisch gelöscht; E-Mail-Limit pro Adresse; der Kurzdomain-Pool hat ein eigenes Limit
- **Zugriffskontrolle** - Panel-Domain binden und IP-/Fremddomänen-Zugriff auf die Nutzerseite sperren; Admin-Panel und API bleiben immer erreichbar
- **Wartungsmodus** - ein Schalter schließt alle Seiten und API-Routen für Besucher mit einem Hinweis in ihrer Sprache, während Admin-Panel und Mailempfang weiterlaufen
- **Sicherheit** - Rate-Limiting, XSS-Bereinigung, SQL über ORM, Token-Vergleich in konstanter Zeit, Nicht-root-Container, DB-Passwort obligatorisch, keine schwachen Standardwerte
- **16 Sprachen** - English, 简体中文, 繁體中文, 日本語, 한국어, Español, Français, Deutsch, Português, Русский, العربية (RTL), हिन्दी, Italiano, Türkçe, Bahasa Indonesia, Tiếng Việt

## Architektur

```
Internet
  │
  ├─ :25  ───────────────► mx     (Go SMTP, lädt config.yaml alle 5 s neu)
  │
  └─ :80 / :443 ────────► web    (nginx: statisches Frontend + Reverse-Proxy)
       ├─ /                  Nutzer-Panel (16 Sprachen)
       ├─ /short             Kurzdomain-Postfächer
       ├─ /admin             Admin-Panel (16 Sprachen)
       ├─ /setup             Erststart-Assistent
       ├─ /api/* ──────────► api    (FastAPI, nur internes Netz)
       ├─ /docs, /openapi.json ──► api    (Swagger)
       └─ /.well-known/acme-challenge/  (für den certbot-Sidecar)
            │
            └──► postgres (nur intern)
```

- `api` und `postgres` veröffentlichen keine Host-Ports; alles läuft über nginx.
- Der `certbot`-Sidecar stellt Zertifikate per HTTP-01-Webroot aus und erneuert sie; `web` lädt nginx bei Zertifikats- oder Konfigurationsänderungen automatisch neu.

## Deployment

### Voraussetzungen

- Eine Domain mit DNS-Zugriff (MX-Record ist für den Empfang erforderlich)
- Ein VPS mit öffentlicher IP; Ports **25** und **80** erreichbar (443 für Panel-HTTPS)
- Docker + Docker Compose, ca. 1 GB RAM (bei kleinen VPS Swap ergänzen), einige GB Festplatte

### Option A: interaktives Setup-Skript

```bash
git clone https://github.com/weige0831/WGTemporaryEmail.git
cd WGTemporaryEmail
./setup.sh
```

Das Skript fragt Empfangsdomains, Mail-Hostname, Web-Port, CORS und TLS-Optionen ab, erzeugt `config.yaml` (mit zufälligem Admin-Token) und `.env`, zeigt die DNS-Records und führt `docker compose up -d --build` aus.

### Option B: manuelle Einrichtung

```bash
git clone https://github.com/weige0831/WGTemporaryEmail.git
cd WGTemporaryEmail
cp config.yaml.example config.yaml
cp .env.example .env
# 1) config.yaml bearbeiten: domains, server.hostname, admin.token, DB-Passwort
# 2) .env bearbeiten: DB_PASSWORD (Pflicht), WEB_PORT (Standard 80)
mkdir -p certs
docker compose up -d --build
```

Beim ersten Besuch öffnet sich der **Assistent /setup** (im Beispiel ist `setup.initialized: false`) – dort dieselben Werte im Browser eintragen.

### DNS-Records

```
mail.deine-domain.  IN  A    <Server-IP>      # Mail-Hostname
deine-domain.       IN  MX  10 mail.deine-domain.
```

Bitte auch den VPS-Anbieter bitten, das Reverse-DNS (PTR) der Server-IP auf `mail.deine-domain` zu setzen.

### TLS / Panel-HTTPS aktivieren

1. Admin-Panel → Systemkonfiguration → Panel-Zugriffsdomain: z. B. `mail.deine-domain` eintragen und deren A-Record im DNS auf den Server zeigen lassen
2. TLS-Zertifikatskarte → E-Mail eintragen → **Zertifikat ausstellen / erneuern** (das SAN-Zertifikat deckt Mail-Hostname und Panel-Domain ab)
3. `tls.enabled` einschalten. Das Panel weist dann darauf hin, dass der MX-Container zur Anwendung neu gestartet werden muss; das Zertifikat selbst wird ohne Neustart übernommen.
4. Panel-HTTPS wird automatisch auf 443 bereitgestellt; Erneuerung erfolgt vollautomatisch

### Zugriffskontrolle

Admin-Panel → Funktionsschalter → **Zugriff auf den Nutzerbereich per IP / anderen Domains erlauben**:

- AN (Standard): jede Adresse kann den Nutzerbereich erreichen
- AUS: Zugriffe über fremde Domains oder IPs werden auf die offizielle Panel-Domain umgeleitet; `/admin`, `/api/*`, `/docs` und der ACME-Challenge-Pfad bleiben von jeder Adresse erreichbar, sodass man sich nie aussperrt

### Hinter einer Portweiterleitung (NAT, frp)

Wenn die Ports 25, 80 und 443 über eine Portweiterleitung den Server erreichen, scheinen alle Verbindungen von der Adresse des Weiterleiters zu kommen: Im Log gibt es für alle Mails nur einen Absender, und die Grenzen pro IP (`max_messages_per_hour_per_ip`, `max_connections_per_ip` und die nginx-Buckets) zählen alle als einen einzigen Client. Kann der Weiterleiter den **PROXY-protocol**-Header senden (frp: `transport.proxyProtocolVersion = "v1"`), setze in `.env` `PROXY_PROTOCOL=1`; die Container `mx` und `web` entnehmen dann jedem Header die eigene Adresse des Clients. Nur zusammen mit dem Weiterleiter einschalten: Eine Verbindung ohne den Header wird geschlossen. `server.max_connections_per_ip` (Standard 0 = aus) ist genau für diesen Fall gedacht.

### Bilder in einer Mail

Beim Anzeigen einer Mail bleiben Bilder von anderen Servern ungeladen, weil das Laden eines Bildes dem Absender verrät, dass die Mail geöffnet wurde. Der Leser kann sie für eine einzelne Mail einblenden („Bilder anzeigen“ über der Mail). Damit sie in allen Mails von vornherein geladen werden, setze in `.env` für den `web`-Container `REMOTE_IMAGES=true`.

### Automatische Log- und Datenträgerbereinigung

- Mail-Daten: abgelaufene Adressen werden automatisch gelöscht, das Gesamtvolumen ist über `max_storage_mb` (Standard 1 GB) begrenzt - älteste zuerst
- Container-Logs: jeder Dienst rotiert 10 MB x 3 Dateien (max. 30 MB pro Container)
- Build-Cache: `docker system prune` + `docker builder prune` wöchentlich (cron)
- apt-Cache: `apt-get autoclean` monatlich (cron)
- journald auf 200 MB begrenzt; `setup.sh` richtet all dies automatisch ein

### Aktualisieren

```bash
cd WGTemporaryEmail
git pull
# Datenbank-Migrationen der Reihe nach anwenden (alle ist in Ordnung: jede ist idempotent;
# 006 und 007 nutzen CONCURRENTLY / VACUUM, also NICHT psql -1)
for f in db/migrations/*.sql; do
  docker compose exec -T postgres psql -U tempmail -d tempmail < "$f"
done
docker compose build
docker compose up -d --force-recreate
```

Die Migrationen liegen in `db/migrations/`, sind idempotent (gefahrlos wiederholbar) und nur nötig, wenn eine Installation aktualisiert wird, die vor der jeweiligen Funktion angelegt wurde; eine Neuinstallation bekommt das vollständige Schema aus `db/init/schema.sql`. Zwei Dinge gibt es zu wissen:

- Die API startet nicht, wenn die Spalten `domain`/`domain_rev` der Version 1.6 fehlen (Migration 007), statt Mails anzunehmen, die nicht gespeichert werden können.
- Das Kurzdomain-Modul braucht die Migrationen 009, 010, 011 und 012. Ohne sie antwortet dieses Modul mit 503, alles andere funktioniert weiter; wenden Sie 010 vor den 1.6.16-Images und 011 vor den 1.6.29-Images an, da die Endpunkte des Moduls die dadurch hinzukommenden Spalten lesen. Wenden Sie außerdem 012 vor den 1.10.0-Images an.

Auf einem kleinen VPS bauen Sie das Frontend auf Ihrem Rechner (`cd web && npm run build`) und stellen `web/out` mit dem Prebuilt-Override (`docker-compose.prebuilt.yml`) bereit; siehe [docs/deployment.md](docs/deployment.md#low-disk-deployments-prebuilt-frontend).

### Deinstallieren

```bash
docker compose down -v   # -v löscht auch alle Maildaten
```

## Domains

Domains werden in `config.yaml` konfiguriert und auf der Domain-Seite des Admin-Panels verwaltet (einzeln hinzufügen oder per Massenimport, eine pro Zeile).

- **Exakt**: `your-domain.com` empfängt Mail für `user@your-domain.com`.
- **Wildcard**: `*.example.com` empfängt Mail für jede Subdomain; die Adresse wird auf der konkreten Subdomain angelegt. Sie braucht einen eigenen MX-Record: `*.example.com. IN MX 10 <mail host>`.
- **Privat**: eine private Domain wird von `GET /api/v1/domains` nicht aufgelistet, und nur ein Token mit passendem Scope kann darauf Adressen anlegen.
- **Deaktiviert** (`disabled_domains`): verhindert nur das Anlegen neuer Adressen; bestehende empfangen weiter Mail, sodass eine Domain nach und nach außer Betrieb gehen kann.
- **MX-Prüfung**: das Panel fragt den MX-Record jeder Domain über den Resolver des Servers selbst ab und vergleicht ihn mit `server.hostname`; eine Domain ohne eingerichtetes DNS fällt sofort auf.

## Statistiken, Rate-Limits und Lastschutz

- **Statistiken**: das Dashboard zeigt Live-Zahlen (aktive Adressen, gespeicherte Mails, Mails der letzten 24 Stunden) und Zeitraum-Statistiken für 1 Tag, 7 Tage, 30 Tage, ein Jahr oder alles (`GET /api/v1/admin/stats/overview?window=7d`). Die Zähler werden beim Ereignis geschrieben, die Zahlen überleben also die Bereinigung.
- **Serverlast**: das Dashboard zeigt CPU- und Speicherauslastung des Servers.
- **Rate-Limits**: sechs Per-IP-Limits auf einer eigenen Seite, `/admin/rate-limits` - Adresserstellung, Erstellung dauerhafter Adressen, API-Erstellung, Setup, Admin und Mail-Lesen; 0 schaltet ein Limit ab.
- **Lastschutz**: ein Hintergrundprozess liest die Server-CPU und passt an, wie viele Skript-Anfragen die API zulässt (`adaptive.enabled`, `adaptive.start_cpu_percent`); Browser bekommen also weiter Antworten, wenn Skripte viel zu tun haben. Die API läuft standardmäßig mit zwei Workern (`API_WORKERS`).

## Dauerhafte Postfächer und Integrations-API

Neben automatisch ablaufenden temporären Adressen gibt es **dauerhafte Postfächer**: Die Adresse bleibt dauerhaft erhalten, ihre E-Mails werden nach der Aufbewahrungsfrist (`tempmail.permanent_email_retention_days`, standardmäßig 30 Tage) gelöscht. Die Anzahl dauerhafter Postfächer lässt sich mit `tempmail.max_permanent_addresses` begrenzen (0 = unbegrenzt).

- **Web**: `/mailbox` - Benutzernamen wählen, Zugriffstoken speichern und sich damit von jedem Gerät anmelden. Der Posteingang verhält sich wie der temporäre (Suche, Auto-Aktualisierung, HTML/Text, Anhänge, Rohmail-Download).
- **API (authentifiziert)**: legen Sie ein Token mit eingeschränktem Scope unter Admin-Panel -> **API-Token** an (`temp.create` / `permanent.create`) und senden Sie es als `X-API-Key`.
  - temporär: `POST /api/v1/api/temp-addresses`
  - dauerhaft: `POST /api/v1/api/addresses` mit dem Body `{"username": "...", "domain": "..."}`
- **Globaler API-Schlüssel**: `integration.api_key` in config.yaml hat vollen Admin-Zugriff (Einstellungen, Domains, Bereinigung, ...) und kann beide Postfach-Typen anlegen. Als `Authorization: Bearer` oder `X-API-Key` senden. Projekt-Token können nur erstellen.
- Das Anlegen über die Webseite braucht keinen Schlüssel und ist pro IP begrenzt.

### API-Erstellungsschalter

- `integration.allow_creation` (standardmäßig true): schalten Sie es aus, um jede Erstellung temporärer Adressen per API-Schlüssel zu stoppen.
- Bei ausgeschaltetem Schalter funktioniert die Webseite weiter: die mitgelieferten Seiten identifizieren sich, direkte API-Aufrufe nicht. So bleibt die Seite nutzbar, während Skripte draußen bleiben; es ist keine Sicherheitsgrenze.

## Kurzdomain-Postfächer (短期域名邮箱)

Ein eigenes Modul für einen Pool aus vielen Domains (Tausende). Es ist von den temporären und dauerhaften Postfächern unabhängig: eigene Tabellen, eigene Einstellungen (`shortmail` in config.yaml, auf einer eigenen Seite bearbeitet), und keines ihrer Endpunkte listet oder bedient es.

Jede Domain des Pools ist eine eigenständige, registrierbare Domain, deren Suffix in der Public Suffix List (PSL) steht. Ein Postfach hier ist daher eine Adresse auf einer eigenständigen Domain, nicht eine weitere Adresse auf einer Domain, die alle Nutzer teilen.

- Ein Import wird etwa eine Sekunde nach dem Eintreffen geprüft, und der ganze Stapel kommt nach der Prüfung gemeinsam in den Pool.
- **Domains** werden unter `/admin/short-domains` oder mit `POST /api/v1/short/domains` hinzugefügt (Body `{"domains": ["a.com", "b.com"]}`, bis zu 5.000 pro Anfrage), mit einem Token mit dem Scope `short.domains.manage`. Der Pool fasst bis zu 500.000 Domains.
- **Kategorien**: `shortmail.categories` fasst Domains nach Suffixen zusammen: Eine Domain, deren Name auf eines der Suffixe einer Kategorie endet, gehört zu ihr (an einem Punkt, dieselben Buchstaben mitten im Namen zählen also nicht), und passen mehrere, gewinnt die zuerst aufgeführte. Die Liste unter `/admin/short-domains` lässt sich nach Kategorie, nach einem einzelnen Suffix, nach Status oder über die Suche nach einem Teil des Namens filtern, und aus einer Zeile lässt sich nur diese Domain anzeigen. Beim Anlegen eines Postfachs lässt sich die Wahl genauso eingrenzen: `POST /api/v1/short/addresses` nimmt `category`, `suffix` oder `uncategorized` im Body, eines von dreien. Eine gespeicherte Liste gilt sofort: Das Modul ordnet den ganzen Pool neu zu und speichert bei jeder Domain, wo sie hingehört (Migration 011), sodass Zählen und Filtern nach Kategorie auch bei großem Pool ein Index-Zugriff ist. Die Seite `/short` bietet dieselbe Wahl: die Kategorien und Suffixe mit einer verfügbaren Domain, die Domains ohne Kategorie (`GET /api/v1/short/status`) oder eine beliebige.
- **MX-Prüfung**: jede Domain wird alle `shortmail.mx_check_minutes` geprüft (standardmäßig 480 Minuten) und nur verwendet, solange alle ihre MX-Records auf diesen Server zeigen (`server.hostname`). Die Prüfung bedient den Schalter selbst: Eine Domain, deren Records nicht mehr hierher zeigen, wird sofort abgeschaltet und drei Minuten später erneut geprüft; zeigen sie dann wieder hierher, wird sie sofort zugeschaltet, sonst bleibt sie abgeschaltet und wird erst wieder bei ihrer nächsten regulären Prüfung angesehen. Eine von Hand abgeschaltete Domain wird von der Prüfung nie wieder zugeschaltet. Ein großer Rückstand wird in Scheiben von 5.000 geprüft, noch nie geprüfte Domains zuerst, sodass ein Import nicht dahinter warten muss. Welche Resolver die Prüfung fragt, steht in `shortmail.mx_nameservers` (bis zu drei IP-Adressen; leer für die des Servers selbst): Jede Prüfung ist eine kalte Anfrage, bei großem Pool entscheidet das also, wie lange ein Durchlauf dauert, und das Protokoll warnt, wenn ein Durchlauf länger dauert als das Intervall. Eine unbeantwortete Anfrage wird nach 2, 8, 32 Minuten usw. erneut versucht, höchstens im regulären Intervall. Eine Domain, die hier keine E-Mails mehr empfangen kann, wird gezählt: Sobald `shortmail.mx_gone_disable_after` Prüfungen in Folge (standardmäßig 15) weder einen MX-Eintrag noch eine solche Domain gefunden haben, wird die Domain endgültig abgeschaltet; sie erscheint bei den von Hand abgeschalteten Domains und wird erst wieder geprüft, wenn Sie sie von Hand einschalten. Eine Prüfung mit einem anderen Ergebnis (ihre Einträge zeigen wieder hierher oder woanders hin) lässt die Zählung von vorn beginnen; eine unbeantwortete Anfrage wird weder gezählt noch setzt sie die Zählung zurück. Die Liste unter `/admin/short-domains` zeigt, wie weit eine Domain gekommen ist, und eine Auswahl kann dort mehrere Seiten umfassen, sodass sich Tausende von Domains auf einmal ein- oder ausschalten oder löschen lassen.
  - Eine ausgefallene Domain fällt erst bei ihrer nächsten Prüfung auf, das Intervall ist also die Zeit, die sie höchstens weiter in Gebrauch bleibt: mit dem Standard bis zu 8 Stunden.
- **Postfach anlegen**: `POST /api/v1/short/addresses` oder die Seite `/short`. Der Body ist leer oder nennt eines von `category`, `suffix` (siehe Kategorien) und `uncategorized` (`true`: die Domains ohne Kategorie), um die Wahl einzugrenzen: eine Warteschlange wählt die am längsten ungenutzte Domain, und jede Domain wird höchstens `shortmail.takes_per_domain_per_minute` Mal pro Minute vergeben. `429` mit `Retry-After`, sobald das Kontingent der Minute aufgebraucht ist; `503`, wenn keine Domain bereit ist. Die Zulassung folgt den üblichen Erstellungsrouten, mit dem eigenen Schalter des Moduls `shortmail.allow_api_creation`.
- **Mail lesen**: `GET /api/v1/short/{token}/emails`, `GET /api/v1/short/{token}/emails/{id}` (auch `/raw` und `/attachments/{id}`), `GET /api/v1/short/{token}/info`, `DELETE /api/v1/short/{token}`. Die Antworten haben dieselbe Form wie die üblichen Postfach-Endpunkte.
- Postfächer laufen nach `shortmail.address_lifetime_hours` ab (standardmäßig 12) und werden mit ihren Mails gelöscht.
- **Statistiken**: das Dashboard zählt diese Postfächer und ihre Mails wie alle anderen. Ihr Speicher hat ein eigenes Limit (`shortmail.max_storage_mb`, standardmäßig 50 GB).
- Benötigt `db/migrations/009_short_domains.sql`, `db/migrations/010_short_domain_auto_disable.sql` und `db/migrations/011_short_domain_scale.sql` und `db/migrations/012_short_domain_retire.sql`; siehe Abschnitt Aktualisieren oben.

## Wartungsmodus

`maintenance.enabled` in config.yaml oder der Schalter oben auf der Einstellungsseite des Admin-Panels schließt die Seite für Besucher, ohne irgendetwas anzuhalten. Es wirkt sofort und lässt sich auf demselben Weg ausschalten.

- **Seiten** antworten mit einem Wartungshinweis (HTTP 503 mit `Retry-After`) in der Sprache des Besuchers.
- **API**: jede Anfrage eines Besuchers erhält `503 {"detail": {"code": "maintenance", "message": "..."}}`; `/api/v1/health` antwortet weiter mit 200 und meldet `"maintenance": true`.
- **Bleiben offen**: Admin-Panel, Health-Checks und Setup-Assistent, damit der Modus immer ausgeschaltet werden kann. Der MX nimmt weiter Mail an.

## Admin-Panel und API

- Admin-Token: `admin.token` in `config.yaml` (von `setup.sh` bzw. dem Setup-Assistenten erzeugt)
- Globaler API-Schlüssel: `integration.api_key` in `config.yaml` (derselbe volle Zugriff wie das Admin-Token, zusätzlich Postfach-Erstellung; Projekt-Token können nur erstellen)
- API-Referenz mit One-Click-Tests: `/api` (Dokumentationsseite), Swagger: `/docs`
- Siehe [docs/admin-panel.md](docs/admin-panel.md) und [docs/security.md](docs/security.md)

## Sicherung und Wiederherstellung

- **Datenbank** (alle Adressen, E-Mails und Anhänge):
  ```bash
  docker exec tempmail_db pg_dump -U tempmail tempmail | gzip > backup-$(date +%F).sql.gz
  docker exec -i tempmail_db psql -U tempmail -d tempmail < backup.sql   # wiederherstellen
  ```
- **Konfiguration**: `config.yaml` (Admin-Token, DB-Passwort, Integrationsschlüssel) und `.env`; Kopien sicher aufbewahren - sie liegen nicht in git.
- **TLS**: `certs/` (`cert.pem`, `key.pem`); bei Verlust im Panel neu ausstellbar.

## Mehrsprachige Dokumentation

- [English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Português](README.pt.md) · [Русский](README.ru.md) · [العربية](README.ar.md) · [हिन्दी](README.hi.md) · [Italiano](README.it.md) · [Türkçe](README.tr.md) · [Bahasa Indonesia](README.id.md) · [Tiếng Việt](README.vi.md)
- [Deployment-Guide](docs/deployment.md) ([简体中文](docs/deployment.zh-CN.md)) · [Admin-Panel](docs/admin-panel.md) · [Sicherheit](docs/security.md)

## Changelog

Siehe [CHANGELOG.md](CHANGELOG.md). Die neuesten Pakete stehen auf der [Releases-Seite](https://github.com/weige0831/WGTemporaryEmail/releases).

## Lizenz

[MIT](LICENSE) – basierend auf [Lm36/tempmail-server](https://github.com/Lm36/tempmail-server) und [Lm36/mailbucket](https://github.com/Lm36/mailbucket) (beide MIT).
