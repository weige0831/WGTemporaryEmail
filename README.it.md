# WGTemporaryEmail

Un servizio di e-mail temporanee usa e getta, self-hosted e incentrato sulla privacy.

**Demo live: [https://mail.minecraft.fashion](https://mail.minecraft.fashion/)** · Riferimento API: [https://mail.minecraft.fashion/api](https://mail.minecraft.fashion/api) · Pannello di amministrazione: `https://mail.minecraft.fashion/admin`

WGTemporaryEmail è integrato a partire da due eccellenti progetti open source ed esteso fino a diventare un prodotto completo e pronto per la produzione:

| Progetto di origine | Ruolo | Estensioni in questo progetto |
|---|---|---|
| [Lm36/tempmail-server](https://github.com/Lm36/tempmail-server) | Backend (API FastAPI + server MX in Go + PostgreSQL) | API di amministrazione (`/api/v1/admin/*`), procedura guidata di primo avvio, aggiornamento a caldo della configurazione, caselle permanenti e a dominio breve, token API, domini wildcard e privati, limiti con ammissione guidata dalla CPU, modalità di manutenzione, limite di archiviazione con pulizia automatica, rafforzamento della sicurezza |
| [Lm36/mailbucket](https://github.com/Lm36/mailbucket) | Frontend utente (Next.js 15) | Integrato in `web/`, chiamate API dalla stessa origine, esportazione statica servita da nginx, pannello di amministrazione `/admin` in 16 lingue, procedura guidata iniziale `/setup`, sanitizzazione XSS (DOMPurify), i18n in 16 lingue |

Tutti i progetti sono sotto licenza MIT, con le note di copyright originali preservate. Grazie a [Lm36](https://github.com/Lm36) per l'ottimo lavoro.

## Funzionalità

- **Server MX conforme a RFC** - riceve posta da qualsiasi provider sulla porta 25
- **Caselle temporanee** - un indirizzo senza registrazione, nomi utente personalizzati, casella con allegati, download dell'e-mail originale, badge DKIM/SPF/DMARC, modalità scura
- **Caselle permanenti** - un indirizzo che resta; accedi con il suo token da qualsiasi dispositivo
- **Insieme di caselle a dominio breve** - fino a mezzo milione di domini in un solo insieme; una coda assegna a ogni nuova casella il dominio inutilizzato da più tempo, e il controllo MX automatico disattiva i domini guasti e li riattiva
- **Domini** - esatti, wildcard (`*.example.com`) e privati; disattiva un dominio senza penalizzare gli indirizzi esistenti; importazione in blocco; controllo del record MX
- **API e token** - token con permessi per progetto, una chiave API globale e un riferimento API con prove con un clic
- **Pannello di amministrazione** (16 lingue) - statistiche in tempo reale e per periodo, carico del server, gestione di e-mail/indirizzi/domini, limiti, aggiornamento a caldo della configurazione, pulizia manuale
- **Limiti e protezione dal carico** - limiti per IP in una pagina dedicata, ammissione guidata dalla CPU e una API multi-worker mantengono il sito reattivo sotto carico
- **Procedura guidata di primo avvio** - configura domini, hostname, token admin e dominio del pannello dal browser
- **Automazione Let's Encrypt** - emissione con un clic dal pannello, rinnovo automatico; MX e HTTPS del pannello condividono un certificato e i rinnovi non richiedono il riavvio del MX
- **Controllo dell'archiviazione** - limite `max_storage_mb`, le e-mail più vecchie vengono ripulite automaticamente; limite di e-mail per indirizzo; l'insieme a dominio breve ha un limite proprio
- **Controllo degli accessi** - associa un dominio del pannello e blocca l'accesso al sito utente da IP/altri domini; pannello admin e API restano sempre raggiungibili
- **Modalità di manutenzione** - un solo interruttore chiude tutte le pagine e le route API ai visitatori con un avviso nella loro lingua, mentre il pannello di amministrazione e la ricezione della posta restano attivi
- **Sicurezza** - rate limiting, sanitizzazione XSS, SQL tramite ORM, confronto di token a tempo costante, container non root, password DB obbligatoria, nessun default debole
- **16 lingue** - English, 简体中文, 繁體中文, 日本語, 한국어, Español, Français, Deutsch, Português, Русский, العربية (RTL), हिन्दी, Italiano, Türkçe, Bahasa Indonesia, Tiếng Việt

## Architettura

```
Internet
  │
  ├─ :25  ───────────────► mx     (Go SMTP, ricarica config.yaml ogni 5 s)
  │
  └─ :80 / :443 ────────► web    (nginx: frontend statico + reverse proxy)
       ├─ /                  pannello utente (16 lingue)
       ├─ /short             caselle a dominio breve
       ├─ /admin             pannello di amministrazione (16 lingue)
       ├─ /setup             wizard iniziale
       ├─ /api/* ──────────► api    (FastAPI, solo rete interna)
       ├─ /docs, /openapi.json ──► api    (Swagger)
       └─ /.well-known/acme-challenge/  (per il sidecar certbot)
            │
            └──► postgres (solo interno)
```

- `api` e `postgres` non pubblicano porte sull'host; tutto passa da nginx.
- Il sidecar `certbot` emette e rinnova i certificati via HTTP-01 webroot; `web` ricarica nginx automaticamente al variare di certificato o configurazione.

## Distribuzione

### Requisiti

- Un dominio con accesso al DNS (il record MX è obbligatorio per ricevere posta)
- Un VPS con IP pubblico; porte **25** e **80** raggiungibili (443 per HTTPS del pannello)
- Docker + Docker Compose, ~1 GB di RAM (aggiungi swap sui VPS piccoli), qualche GB di disco

### Opzione A: script di installazione interattivo

```bash
git clone https://github.com/weige0831/WGTemporaryEmail.git
cd WGTemporaryEmail
./setup.sh
```

Lo script chiede i domini di ricezione, l'hostname di posta, la porta web, CORS e le opzioni TLS, genera `config.yaml` (con token admin casuale) e `.env`, stampa i record DNS ed esegue `docker compose up -d --build`.

### Opzione B: configurazione manuale

```bash
git clone https://github.com/weige0831/WGTemporaryEmail.git
cd WGTemporaryEmail
cp config.yaml.example config.yaml
cp .env.example .env
# 1) modifica config.yaml: domains, server.hostname, admin.token, password DB
# 2) modifica .env: DB_PASSWORD (obbligatoria), WEB_PORT (predefinita 80)
mkdir -p certs
docker compose up -d --build
```

Alla prima visita si apre il **wizard /setup** (l'esempio ha `setup.initialized: false`): inserisci gli stessi valori nel browser.

### Record DNS

```
mail.tuo-dominio.  IN  A    <IP del server>      # hostname di posta
tuo-dominio.       IN  MX  10 mail.tuo-dominio.
```

Chiedi anche al provider VPS di impostare il DNS inverso (PTR) dell'IP del server su `mail.tuo-dominio`.

### Attivare TLS / HTTPS del pannello

1. Pannello admin → Configurazione → Dominio di accesso al pannello: inserisci es. `mail.tuo-dominio` e punta il suo record A al server nel DNS
2. Scheda certificato TLS → inserisci la tua email → **Emetti / rinnova certificato** (il certificato SAN copre l'hostname di posta e il dominio del pannello)
3. Attiva `tls.enabled`. Il pannello indica allora che per applicarlo serve riavviare il contenitore MX; il certificato in sé viene recepito senza riavvio.
4. L'HTTPS del pannello è servito automaticamente sulla porta 443; il rinnovo è completamente automatico

### Controllo degli accessi

Pannello admin → Interruttori → **Consenti l'accesso al pannello utente da IP / altri domini**:

- ATTIVO (predefinito): qualsiasi indirizzo può accedere al pannello utente
- DISATTIVATO: i domini non ufficiali e gli IP vengono reindirizzati al dominio ufficiale del pannello; `/admin`, `/api/*`, `/docs` e il percorso di sfida ACME restano raggiungibili da qualsiasi indirizzo per non restare mai chiusi fuori

### Dietro un inoltratore di porte (NAT, frp)

Quando le porte 25, 80 e 443 raggiungono il server attraverso un inoltratore di porte, tutte le connessioni sembrano provenire dall'indirizzo dell'inoltratore: nei log c'è un solo mittente per tutta la posta, e i limiti per IP (`max_messages_per_hour_per_ip`, `max_connections_per_ip` e i bucket di nginx) contano tutti come un unico client. Se l'inoltratore può inviare l'intestazione **PROXY protocol** (frp: `transport.proxyProtocolVersion = "v1"`), imposta `PROXY_PROTOCOL=1` in `.env` e i container `mx` e `web` ricaveranno da essa l'indirizzo reale di ogni client. Attivalo solo insieme all'inoltratore: una connessione senza l'intestazione viene chiusa. `server.max_connections_per_ip` (0 per impostazione predefinita = disattivato) serve esattamente a questo caso.

### Immagini in una mail

Quando viene mostrata, una mail non carica le immagini ospitate su altri server, perché caricarne una avvisa il mittente che la mail è stata aperta. Il lettore può mostrarle per una singola mail ("Mostra immagini", sopra la mail). Per caricarle in tutte le mail, imposta `REMOTE_IMAGES=true` in `.env` per il container `web`.

### Pulizia automatica di log e disco

- Dati di posta: gli indirizzi scaduti vengono rimossi automaticamente e il totale è limitato da `max_storage_mb` (1 GB predefinito) - prima i più vecchi
- Log dei container: ogni servizio ruota log da 10 MB x 3 file (max 30 MB per container)
- Cache di build: `docker system prune` + `docker builder prune` settimanalmente (cron)
- Cache apt: `apt-get autoclean` mensilmente (cron)
- journald limitato a 200 MB; `setup.sh` configura tutto automaticamente

### Aggiornamento

```bash
cd WGTemporaryEmail
git pull
# applica le migrazioni del database in ordine (anche tutte: ognuna è idempotente;
# 006 e 007 usano CONCURRENTLY / VACUUM, quindi NON usare psql -1)
for f in db/migrations/*.sql; do
  docker compose exec -T postgres psql -U tempmail -d tempmail < "$f"
done
docker compose build
docker compose up -d --force-recreate
```

Le migrazioni stanno in `db/migrations/`, sono idempotenti (ripetibili) e servono solo per aggiornare un'installazione creata prima della funzione corrispondente; un'installazione nuova riceve lo schema completo da `db/init/schema.sql`. Due cose da sapere:

- L'API si rifiuta di avviare se mancano le colonne `domain`/`domain_rev` della 1.6 (migrazione 007), invece di accettare posta che non può essere salvata.
- Il modulo a dominio breve richiede le migrazioni 009, 010, 011 e 012. Senza di esse quel modulo risponde 503 e tutto il resto continua a funzionare; applica 010 prima delle immagini 1.6.16 e 011 prima delle 1.6.29, perché gli endpoint del modulo leggono le colonne che aggiungono. Applica anche 012 prima delle immagini 1.10.0.

Su un VPS piccolo, compila il frontend sul tuo computer (`cd web && npm run build`) e distribuisci `web/out` con l'override precompilato (`docker-compose.prebuilt.yml`); vedi [docs/deployment.md](docs/deployment.md#low-disk-deployments-prebuilt-frontend).

### Disinstallazione

```bash
docker compose down -v   # -v elimina anche tutti i dati di posta
```

## Domini

I domini si configurano in `config.yaml` e si gestiscono nella pagina dei domini del pannello di amministrazione (aggiunta singola o importazione in blocco, uno per riga).

- **Esatto**: `your-domain.com` riceve la posta per `user@your-domain.com`.
- **Wildcard**: `*.example.com` riceve la posta di qualsiasi sottodominio; l'indirizzo viene creato sul sottodominio concreto. Serve un record MX dedicato: `*.example.com. IN MX 10 <mail host>`.
- **Privato**: un dominio privato non compare in `GET /api/v1/domains` e solo un token con il permesso corrispondente può crearvi indirizzi.
- **Disattivato** (`disabled_domains`): impedisce solo di creare nuovi indirizzi; quelli esistenti continuano a ricevere posta, così un dominio può essere ritirato gradualmente.
- **Controllo MX**: il pannello interroga il record MX di ogni dominio tramite il resolver del server stesso e lo confronta con `server.hostname`; un dominio senza DNS configurato si vede a colpo d'occhio.

## Statistiche, limiti e protezione dal carico

- **Statistiche**: la dashboard mostra numeri in tempo reale (indirizzi attivi, posta archiviata, posta delle ultime 24 ore) e statistiche per periodo di 1 giorno, 7 giorni, 30 giorni, un anno o sempre (`GET /api/v1/admin/stats/overview?window=7d`). I contatori vengono scritti quando avvengono gli eventi, quindi i numeri sopravvivono alla pulizia.
- **Carico del server**: la dashboard mostra l'uso di CPU e memoria del server.
- **Limiti**: sei limiti per IP in una pagina dedicata, `/admin/rate-limits` - creazione indirizzi, creazione indirizzi permanenti, creazione tramite API, configurazione, amministrazione e lettura e-mail; 0 disattiva un limite.
- **Protezione dal carico**: un campionatore in background legge la CPU del server e adatta quante richieste di script l'API ammette (`adaptive.enabled`, `adaptive.start_cpu_percent`), così i browser continuano a ricevere risposta quando gli script sono occupati. L'API gira con due worker per impostazione predefinita (`API_WORKERS`).

## Caselle permanenti e API di integrazione

Oltre agli indirizzi temporanei che scadono, il servizio offre **caselle permanenti**: l'indirizzo è conservato per sempre e le email vengono eliminate dopo il periodo di conservazione (`tempmail.permanent_email_retention_days`, 30 giorni per impostazione predefinita). Il numero di caselle permanenti si limita con `tempmail.max_permanent_addresses` (0 = illimitato).

- **Web**: `/mailbox` - scegli un nome, salva il token di accesso e accedi con esso da qualsiasi dispositivo. La casella si comporta come quella temporanea (ricerca, aggiornamento automatico, HTML/testo, allegati, download del messaggio originale).
- **API (autenticata)**: crea un token con permessi in pannello di amministrazione -> **Token API** (`temp.create` / `permanent.create`) e invialo come `X-API-Key`.
  - temporanea: `POST /api/v1/api/temp-addresses`
  - permanente: `POST /api/v1/api/addresses` con il corpo `{"username": "...", "domain": "..."}`
- **Chiave API globale**: `integration.api_key` in config.yaml ha accesso completo da amministratore (impostazioni, domini, pulizia, ...) e può anche creare entrambi i tipi di casella. Inviala come `Authorization: Bearer` o `X-API-Key`. I token di progetto servono solo a creare.
- Creare caselle dal sito non richiede chiave ed è limitato per IP.

### Interruttore di creazione tramite API

- `integration.allow_creation` (true per impostazione predefinita): disattivalo per bloccare ogni creazione di indirizzi temporanei con chiave API.
- Con l'interruttore disattivato il sito continua a funzionare: le pagine integrate si identificano, le chiamate API dirette no. Così il sito resta utilizzabile tenendo fuori gli script; non è un confine di sicurezza.

## Caselle a dominio breve (短期域名邮箱)

Un modulo separato per un insieme di molti domini (migliaia). È indipendente dalle caselle temporanee e permanenti: tabelle proprie, impostazioni proprie (`shortmail` in config.yaml, modificate in una pagina dedicata), e nessuno dei loro endpoint lo elenca o lo serve.

Ogni dominio del pool è un dominio registrabile a sé, con il suo suffisso nella Public Suffix List (PSL). Una casella di qui è quindi un indirizzo su un dominio indipendente, non un indirizzo in più su un dominio che tutti gli utenti condividono.

- Un'importazione viene controllata circa un secondo dopo il suo arrivo, e tutto il blocco entra nell'insieme insieme una volta controllato.
- I **domini** si aggiungono in `/admin/short-domains` o con `POST /api/v1/short/domains` (corpo `{"domains": ["a.com", "b.com"]}`, fino a 5.000 per richiesta), usando un token con il permesso `short.domains.manage`. L'insieme può contenere fino a 500.000 domini.
- **Categorie**: `shortmail.categories` raggruppa i domini per suffissi: un dominio il cui nome termina con uno dei suffissi di una categoria vi appartiene (sul confine di un punto, quindi le stesse lettere a metà del nome non contano) e se ne corrispondono più d'una vale la prima dell'elenco. L'elenco di `/admin/short-domains` si filtra per categoria, per un singolo suffisso, per stato o cercando parte di un nome, e da una riga si può mostrare solo quel dominio. Anche alla creazione di una casella la scelta può essere limitata allo stesso modo: `POST /api/v1/short/addresses` accetta `category`, `suffix` o `uncategorized` nel corpo, uno dei tre. L'elenco salvato ha effetto subito: il modulo riclassifica tutto l'insieme secondo esso e salva con ogni dominio la sua categoria (migrazione 011), così contare e filtrare per categoria è una ricerca su indice per quanto grande sia l'insieme. La pagina `/short` offre la stessa scelta: le categorie e i suffissi con un dominio disponibile, i domini senza categoria (`GET /api/v1/short/status`), oppure qualsiasi.
- **Controllo MX**: ogni dominio viene controllato ogni `shortmail.mx_check_minutes` (480 minuti per impostazione predefinita) ed è usato solo finché tutti i suoi record MX puntano a questo server (`server.hostname`). Il controllo muove l'interruttore: un dominio i cui record smettono di puntare qui viene disattivato subito e ricontrollato tre minuti dopo; se entro allora tornano a puntare qui viene riattivato subito, altrimenti resta disattivato e viene ricontrollato solo al prossimo controllo ordinario. Un dominio disattivato a mano non viene mai riattivato dal controllo. Un arretrato grande viene controllato a fette di 5.000, prima i domini mai controllati, così che un'importazione non aspetti dietro di esso. I resolver a cui chiede il controllo si impostano con `shortmail.mx_nameservers` (fino a tre indirizzi IP; vuoto per quelli del server stesso): ogni controllo è una richiesta a freddo, quindi con un pool grande sono loro a decidere quanto dura un giro, e il registro avvisa quando un giro dura più dell'intervallo. Una richiesta rimasta senza risposta viene riprovata dopo 2, 8, 32 minuti e così via, fino all'intervallo ordinario. Un dominio che non può più ricevere posta qui viene contato: una volta che `shortmail.mx_gone_disable_after` verifiche di fila (15 per impostazione predefinita) non hanno trovato record MX o il dominio, il dominio viene disattivato definitivamente; compare insieme ai domini disattivati a mano e non viene più verificato finché non lo attivi a mano. Una verifica con un altro risultato (i suoi record tornano a puntare qui, o altrove) riporta il conteggio a zero; una richiesta senza risposta non conta e non lo azzera. L'elenco in `/admin/short-domains` indica a che punto è un dominio, e una selezione può abbracciare più pagine, così migliaia di domini possono essere attivati o eliminati in un colpo solo.
  - Un dominio guasto si nota solo al controllo successivo, quindi l'intervallo è il tempo massimo per cui può restare in uso: fino a 8 ore con l'impostazione predefinita.
- **Creare una casella**: `POST /api/v1/short/addresses` o la pagina `/short`. Il corpo può essere vuoto o contenere uno tra `category`, `suffix` (vedi Categorie) e `uncategorized` (`true`: i domini senza categoria) per limitare la scelta: una coda sceglie il dominio inutilizzato da più tempo, e ogni dominio viene assegnato al massimo `shortmail.takes_per_domain_per_minute` volte al minuto. `429` con `Retry-After` quando la quota del minuto è esaurita; `503` quando nessun dominio è pronto. L'ammissione segue le normali rotte di creazione, con l'interruttore proprio del modulo `shortmail.allow_api_creation`.
- **Leggere la posta**: `GET /api/v1/short/{token}/emails`, `GET /api/v1/short/{token}/emails/{id}` (anche `/raw` e `/attachments/{id}`), `GET /api/v1/short/{token}/info`, `DELETE /api/v1/short/{token}`. Le risposte hanno la stessa forma degli endpoint delle caselle normali.
- Le caselle scadono dopo `shortmail.address_lifetime_hours` (12 per impostazione predefinita) e vengono eliminate con la loro posta.
- **Statistiche**: la dashboard conta queste caselle e la loro posta come tutte le altre. Il loro archivio ha un limite proprio (`shortmail.max_storage_mb`, 50 GB per impostazione predefinita).
- Richiede `db/migrations/009_short_domains.sql`, `db/migrations/010_short_domain_auto_disable.sql` e `db/migrations/011_short_domain_scale.sql` e `db/migrations/012_short_domain_retire.sql`; vedi la sezione Aggiornamento qui sopra.

## Modalità di manutenzione

`maintenance.enabled` in config.yaml, oppure l'interruttore in cima alla pagina delle impostazioni del pannello di amministrazione, chiude il sito ai visitatori senza fermare nulla. Ha effetto subito e si può disattivare allo stesso modo.

- Le **pagine** rispondono con un avviso di manutenzione (HTTP 503 con `Retry-After`) nella lingua del visitatore.
- **API**: ogni richiesta di un visitatore riceve `503 {"detail": {"code": "maintenance", "message": "..."}}`; `/api/v1/health` continua a rispondere 200 e segnala `"maintenance": true`.
- **Restano aperti**: il pannello di amministrazione, i controlli di integrità e la procedura guidata, così la modalità si può sempre disattivare. L'MX continua ad accettare posta.

## Pannello di amministrazione e API

- Token di amministrazione: `admin.token` in `config.yaml` (generato da `setup.sh` o dalla procedura guidata)
- Chiave API globale: `integration.api_key` in `config.yaml` (stesso accesso completo del token di amministrazione, più la creazione di caselle; i token di progetto servono solo a creare)
- Riferimento API con prove con un clic: `/api` (pagina della documentazione), Swagger: `/docs`
- Vedi [docs/admin-panel.md](docs/admin-panel.md) e [docs/security.md](docs/security.md)

## Backup e ripristino

- **Database** (tutti gli indirizzi, le email e gli allegati):
  ```bash
  docker exec tempmail_db pg_dump -U tempmail tempmail | gzip > backup-$(date +%F).sql.gz
  docker exec -i tempmail_db psql -U tempmail -d tempmail < backup.sql   # ripristino
  ```
- **Configurazione**: `config.yaml` (token admin, password del database, chiave di integrazione) e `.env`; conservane una copia, non sono in git.
- **TLS**: `certs/` (`cert.pem`, `key.pem`); riemissibili dal pannello.

## Documentazione multilingue

- [English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Português](README.pt.md) · [Русский](README.ru.md) · [العربية](README.ar.md) · [हिन्दी](README.hi.md) · [Italiano](README.it.md) · [Türkçe](README.tr.md) · [Bahasa Indonesia](README.id.md) · [Tiếng Việt](README.vi.md)
- [Guida al deployment](docs/deployment.md) ([简体中文](docs/deployment.zh-CN.md)) · [Pannello di amministrazione](docs/admin-panel.md) · [Sicurezza](docs/security.md)

## Changelog

Vedi [CHANGELOG.md](CHANGELOG.md). I pacchetti più recenti sono nella [pagina delle release](https://github.com/weige0831/WGTemporaryEmail/releases).

## Licenza

[MIT](LICENSE) — basato su [Lm36/tempmail-server](https://github.com/Lm36/tempmail-server) e [Lm36/mailbucket](https://github.com/Lm36/mailbucket) (entrambi MIT).
