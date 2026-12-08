# WGTemporaryEmail

Un service d'e-mail temporaire jetable, auto-hébergé et centré sur la confidentialité.

**Démo en ligne : [https://mail.minecraft.fashion](https://mail.minecraft.fashion/)** · Référence API : [https://mail.minecraft.fashion/api](https://mail.minecraft.fashion/api) · Panneau d'administration : `https://mail.minecraft.fashion/admin`

WGTemporaryEmail est intégré à partir de deux excellents projets open source et étendu en un produit complet, prêt pour la production :

| Projet d'origine | Rôle | Extensions apportées |
|---|---|---|
| [Lm36/tempmail-server](https://github.com/Lm36/tempmail-server) | Backend (API FastAPI + serveur MX en Go + PostgreSQL) | API d'administration (`/api/v1/admin/*`), assistant de première configuration, rechargement à chaud de la configuration, boîtes permanentes et à domaine court, jetons d'API, domaines génériques et privés, limites avec admission pilotée par le CPU, mode maintenance, plafond de stockage avec nettoyage automatique, durcissement de sécurité |
| [Lm36/mailbucket](https://github.com/Lm36/mailbucket) | Frontend utilisateur (Next.js 15) | Intégré dans `web/`, appels d'API de même origine, export statique servi par nginx, panneau d'administration `/admin` en 16 langues, assistant initial `/setup`, assainissement XSS (DOMPurify), i18n en 16 langues |

Tous les projets sont sous licence MIT, avec les mentions de copyright d'origine préservées. Merci à [Lm36](https://github.com/Lm36) pour l'excellent travail.

## Fonctionnalités

- **Serveur MX conforme RFC** - reçoit le courrier de n'importe quel fournisseur sur le port 25
- **Boîtes temporaires** - une adresse sans inscription, noms d'utilisateur personnalisés, boîte avec pièces jointes, téléchargement du courrier brut, badges DKIM/SPF/DMARC, mode sombre
- **Boîtes permanentes** - une adresse qui reste ; connectez-vous avec son jeton depuis n'importe quel appareil
- **Pool de boîtes à domaine court** - jusqu'à un demi-million de domaines dans un seul pool ; une file attribue à chaque nouvelle boîte le domaine utilisé le moins récemment, et la vérification MX automatique désactive les domaines défaillants et les réactive
- **Domaines** - exacts, génériques (`*.example.com`) et privés ; désactivez un domaine sans couper ses adresses existantes ; import par lot ; vérification de l'enregistrement MX
- **API et jetons** - jetons à portée par projet, une clé d'API globale et une référence d'API avec tests en un clic
- **Panneau d'administration** (16 langues) - statistiques en direct et par période, charge du serveur, gestion des e-mails/adresses/domaines, limites, mise à jour à chaud de la configuration, nettoyage manuel
- **Limites et protection de charge** - limites par IP sur leur propre page, admission pilotée par le CPU et API multi-worker gardent le site réactif en charge
- **Assistant de première configuration** - configurez domaines, nom d'hôte, jeton admin et domaine du panneau depuis le navigateur
- **Automatisation Let's Encrypt** - émission en un clic depuis le panneau, renouvellement automatique ; le MX et le HTTPS du panneau partagent un certificat et les renouvellements ne nécessitent pas de redémarrage du MX
- **Contrôle du stockage** - plafond `max_storage_mb`, les e-mails les plus anciens sont nettoyés automatiquement ; limite d'e-mails par adresse ; le pool de domaine court a son propre plafond
- **Contrôle d'accès** - liez un domaine de panneau et bloquez l'accès au site utilisateur par IP/autres domaines ; le panneau admin et l'API restent toujours joignables
- **Mode maintenance** - un seul interrupteur ferme toutes les pages et routes d'API aux visiteurs avec un avis dans leur langue, tandis que le panneau d'administration et la réception du courrier restent actifs
- **Sécurité** - limitation de débit, assainissement XSS, SQL via ORM, comparaison de jetons en temps constant, conteneurs non root, mot de passe BD obligatoire, aucune valeur par défaut faible
- **16 langues** - English, 简体中文, 繁體中文, 日本語, 한국어, Español, Français, Deutsch, Português, Русский, العربية (RTL), हिन्दी, Italiano, Türkçe, Bahasa Indonesia, Tiếng Việt

## Architecture

```
Internet
  │
  ├─ :25  ───────────────► mx     (Go SMTP, recharge config.yaml toutes les 5 s)
  │
  └─ :80 / :443 ────────► web    (nginx : frontend statique + reverse proxy)
       ├─ /                  panneau utilisateur (16 langues)
       ├─ /short             boîtes à domaine court
       ├─ /admin             panneau d'administration (16 langues)
       ├─ /setup             assistant initial
       ├─ /api/* ──────────► api    (FastAPI, réseau interne uniquement)
       ├─ /docs, /openapi.json ──► api    (Swagger)
       └─ /.well-known/acme-challenge/  (pour le sidecar certbot)
            │
            └──► postgres (interne uniquement)
```

- `api` et `postgres` ne publient aucun port sur l'hôte ; tout passe par nginx.
- Le sidecar `certbot` émet et renouvelle les certificats via HTTP-01 webroot ; `web` recharge nginx automatiquement lors des changements de certificat ou de configuration.

## Déploiement

### Prérequis

- Un domaine avec accès à son DNS (l'enregistrement MX est obligatoire pour recevoir du courrier)
- Un VPS avec IP publique ; ports **25** et **80** accessibles (443 pour le HTTPS du panneau)
- Docker + Docker Compose, ~1 Go de RAM (ajoutez du swap sur les petits VPS), quelques Go de disque

### Option A : script d'installation interactif

```bash
git clone https://github.com/weige0831/WGTemporaryEmail.git
cd WGTemporaryEmail
./setup.sh
```

Le script demande vos domaines de réception, le nom d'hôte du courrier, le port web, CORS et les options TLS, génère `config.yaml` (avec un jeton admin aléatoire) et `.env`, affiche les enregistrements DNS puis exécute `docker compose up -d --build`.

### Option B : configuration manuelle

```bash
git clone https://github.com/weige0831/WGTemporaryEmail.git
cd WGTemporaryEmail
cp config.yaml.example config.yaml
cp .env.example .env
# 1) éditez config.yaml : domains, server.hostname, admin.token, mot de passe BD
# 2) éditez .env : DB_PASSWORD (obligatoire), WEB_PORT (80 par défaut)
mkdir -p certs
docker compose up -d --build
```

À la première visite, l'**assistant /setup** s'ouvre (l'exemple a `setup.initialized: false`) : remplissez les mêmes valeurs dans le navigateur.

### Enregistrements DNS

```
mail.votre-domaine.  IN  A    <IP du serveur>      # nom d'hôte du courrier
votre-domaine.       IN  MX  10 mail.votre-domaine.
```

Demandez aussi à votre hébergeur VPS de configurer le DNS inverse (PTR) de l'IP du serveur vers `mail.votre-domaine`.

### Activer TLS / HTTPS du panneau

1. Panneau admin → Configuration → Domaine d'accès au panneau : saisissez p. ex. `mail.votre-domaine` et pointez son enregistrement A vers le serveur dans le DNS
2. Carte certificat TLS → saisissez votre e-mail → **Émettre / renouveler le certificat** (le certificat SAN couvre le nom d'hôte du courrier et le domaine du panneau)
3. Activez `tls.enabled`. Le panneau indique alors qu'il faut redémarrer le conteneur MX pour l'appliquer ; le certificat lui-même est pris en compte sans redémarrage.
4. Le HTTPS du panneau est servi automatiquement sur 443 ; le renouvellement est entièrement automatique

### Contrôle d'accès

Panneau admin → Interrupteurs → **Autoriser l'accès au panneau utilisateur par IP / autres domaines** :

- ACTIVÉ (défaut) : n'importe quelle adresse peut accéder au panneau utilisateur
- DÉSACTIVÉ : les domaines non officiels et les IP sont redirigés vers le domaine officiel du panneau ; `/admin`, `/api/*`, `/docs` et le chemin de défi ACME restent accessibles depuis n'importe quelle adresse afin de ne jamais vous enfermer dehors

### Derrière un redirecteur de ports (NAT, frp)

Quand les ports 25, 80 et 443 arrivent au serveur à travers un redirecteur de ports, toutes les connexions semblent venir de l'adresse du redirecteur : les journaux n'indiquent qu'un seul expéditeur pour tous les messages, et les limites par IP (`max_messages_per_hour_per_ip`, `max_connections_per_ip` et les buckets nginx) comptent tout le monde comme un seul client. Si le redirecteur peut envoyer l'en-tête **PROXY protocol** (frp : `transport.proxyProtocolVersion = "v1"`), définissez `PROXY_PROTOCOL=1` dans `.env` : les conteneurs `mx` et `web` prennent alors dans cet en-tête l'adresse réelle de chaque client. À n'activer qu'en même temps que côté redirecteur : une connexion sans l'en-tête est fermée. `server.max_connections_per_ip` (0 par défaut = désactivé) est prévu exactement pour ce cas.

### Images dans un message

À l'affichage d'un message, les images hébergées sur d'autres serveurs ne sont pas chargées, car en charger une indique à l'expéditeur que le message a été ouvert. Le lecteur peut les afficher pour un message donné (« Afficher les images », au-dessus du message). Pour les charger dans tous les messages, définissez `REMOTE_IMAGES=true` dans `.env` pour le conteneur `web`.

### Nettoyage automatique des logs et du disque

- Données de courrier : les adresses expirées sont supprimées automatiquement et le total est plafonné à `max_storage_mb` (1 Go par défaut) - les plus anciens sont nettoyés en premier
- Logs des conteneurs : chaque service effectue une rotation de 10 Mo x 3 fichiers (30 Mo max par conteneur)
- Cache de build : `docker system prune` + `docker builder prune` chaque semaine (cron)
- Cache apt : `apt-get autoclean` chaque mois (cron)
- journald est plafonné à 200 Mo ; `setup.sh` configure tout cela automatiquement

### Mise à jour

```bash
cd WGTemporaryEmail
git pull
# appliquez les migrations de la base de données dans l'ordre (toutes sans problème : chacune est idempotente ;
# 006 et 007 utilisent CONCURRENTLY / VACUUM, donc n'utilisez PAS psql -1)
for f in db/migrations/*.sql; do
  docker compose exec -T postgres psql -U tempmail -d tempmail < "$f"
done
docker compose build
docker compose up -d --force-recreate
```

Les migrations se trouvent dans `db/migrations/`, sont idempotentes (réutilisables) et ne servent qu'à mettre à jour une installation créée avant la fonction correspondante ; une installation neuve reçoit le schéma complet de `db/init/schema.sql`. Deux points à savoir :

- L'API refuse de démarrer si les colonnes `domain`/`domain_rev` de la 1.6 manquent (migration 007), plutôt que d'accepter du courrier impossible à stocker.
- Le module de domaine court a besoin des migrations 009, 010, 011 et 012. Sans elles, ce module répond 503 et tout le reste continue de fonctionner ; appliquez 010 avant les images 1.6.16 et 011 avant les images 1.6.29, car les endpoints du module lisent les colonnes qu'elles ajoutent. Appliquez également 012 avant les images 1.10.0.

Sur un petit VPS, compilez le frontend sur votre poste (`cd web && npm run build`) et déployez `web/out` avec la surcouche précompilée (`docker-compose.prebuilt.yml`) ; voir [docs/deployment.md](docs/deployment.md#low-disk-deployments-prebuilt-frontend).

### Désinstallation

```bash
docker compose down -v   # -v supprime aussi toutes les données de courrier
```

## Domaines

Les domaines se configurent dans `config.yaml` et se gèrent sur la page des domaines du panneau d'administration (ajout unitaire ou import par lot, un par ligne).

- **Exact** : `your-domain.com` reçoit le courrier de `user@your-domain.com`.
- **Générique** : `*.example.com` reçoit le courrier de tout sous-domaine ; l'adresse est créée sur le sous-domaine concret. Il lui faut son propre enregistrement MX : `*.example.com. IN MX 10 <mail host>`.
- **Privé** : un domaine privé n'apparaît pas dans `GET /api/v1/domains`, et seuls les jetons dotés de la portée correspondante peuvent y créer des adresses.
- **Désactivé** (`disabled_domains`) : empêche la création de nouvelles adresses ; celles qui existent continuent de recevoir du courrier, ce qui permet de retirer un domaine progressivement.
- **Vérification MX** : le panneau interroge l'enregistrement MX de chaque domaine via le résolveur du serveur lui-même et le compare à `server.hostname` ; un domaine dont le DNS n'est pas encore configuré se voit d'un coup d'œil.

## Statistiques, limites et protection de charge

- **Statistiques** : le tableau de bord affiche des chiffres en direct (adresses actives, courrier stocké, courrier des dernières 24 heures) et des statistiques par période d'un jour, 7 jours, 30 jours, un an ou tout (`GET /api/v1/admin/stats/overview?window=7d`). Les compteurs sont écrits au fil des événements, les chiffres survivent donc au nettoyage.
- **Charge du serveur** : le tableau de bord affiche l'utilisation du CPU et de la mémoire du serveur.
- **Limites** : six limites par IP sur leur propre page, `/admin/rate-limits` - création d'adresses, création d'adresses permanentes, création par API, configuration, administration et lecture des e-mails ; 0 désactive une limite.
- **Protection de charge** : un échantillonneur en arrière-plan lit le CPU du serveur et adapte le nombre de requêtes de scripts que l'API admet (`adaptive.enabled`, `adaptive.start_cpu_percent`), si bien que les navigateurs continuent de recevoir une réponse quand les scripts saturent. L'API tourne par défaut avec deux workers (`API_WORKERS`).

## Boîtes permanentes et API d'intégration

En plus des adresses temporaires qui expirent, le service propose des **boîtes permanentes** : l'adresse est conservée indéfiniment et ses messages sont supprimés après la période de rétention (`tempmail.permanent_email_retention_days`, 30 jours par défaut). Le nombre de boîtes permanentes se limite avec `tempmail.max_permanent_addresses` (0 = illimité).

- **Web** : `/mailbox` - choisissez un identifiant, conservez le jeton d'accès, puis connectez-vous avec ce jeton depuis n'importe quel appareil. La boîte se comporte comme la temporaire (recherche, actualisation auto, HTML/texte, pièces jointes, téléchargement du message brut).
- **API (authentifiée)** : créez un jeton à portée dans panneau d'administration -> **Jetons d'API** (`temp.create` / `permanent.create`) et envoyez-le comme `X-API-Key`.
  - temporaire : `POST /api/v1/api/temp-addresses`
  - permanente : `POST /api/v1/api/addresses` avec le corps `{"username": "...", "domain": "..."}`
- **Clé d'API globale** : `integration.api_key` dans config.yaml dispose de l'accès complet d'administrateur (configuration, domaines, nettoyage, ...) et peut aussi créer les deux types de boîte. Envoyez-la comme `Authorization: Bearer` ou `X-API-Key`. Les jetons de projet ne servent qu'à créer.
- Créer des boîtes depuis le site ne demande pas de clé et est limité par IP.

### Interrupteur de création par API

- `integration.allow_creation` (true par défaut) : désactivez-le pour arrêter toute création d'adresses temporaires par clé d'API.
- Interrupteur désactivé, le site continue de fonctionner : les pages intégrées s'identifient, les appels directs à l'API non. Le site reste utilisable tout en écartant les scripts ; ce n'est pas une frontière de sécurité.

## Boîtes à domaine court (短期域名邮箱)

Un module à part pour un pool de nombreux domaines (des milliers). Il est indépendant des boîtes temporaires et permanentes : ses propres tables, ses propres réglages (`shortmail` dans config.yaml, modifiés sur sa propre page), et aucun de leurs endpoints ne le liste ni ne le sert.

Chaque domaine du pool est un domaine enregistrable à part entière, avec son suffixe dans la Public Suffix List (PSL). Une boîte d'ici est donc une adresse sur un domaine indépendant, et non une adresse de plus sur un domaine que tous les utilisateurs partagent.

- Un import est vérifié environ une seconde après son arrivée, et tout le lot entre dans le pool ensemble une fois vérifié.
- Les **domaines** s'ajoutent dans `/admin/short-domains` ou avec `POST /api/v1/short/domains` (corps `{"domains": ["a.com", "b.com"]}`, jusqu'à 5 000 par requête), avec un jeton doté de la portée `short.domains.manage`. Le pool accepte jusqu'à 500 000 domaines.
- **Catégories** : `shortmail.categories` regroupe les domaines par suffixes : un domaine dont le nom se termine par l'un des suffixes d'une catégorie lui appartient (à la frontière d'un point, donc les mêmes lettres au milieu d'un nom ne comptent pas), et si plusieurs conviennent la première de la liste l'emporte. La liste de `/admin/short-domains` se filtre par catégorie, par un seul suffixe, par état ou en cherchant une partie du nom, et une ligne permet de n'afficher que ce domaine. La création d'une boîte peut limiter le choix de la même façon : `POST /api/v1/short/addresses` accepte `category`, `suffix` ou `uncategorized` dans le corps, l'un des trois. Une liste enregistrée s'applique aussitôt : le module reclasse tout le pool selon elle et stocke avec chaque domaine là où il appartient (migration 011), de sorte que compter et filtrer par catégorie passe par un index, quelle que soit la taille du pool. La page `/short` propose le même choix : les catégories et suffixes comportant un domaine disponible, les domaines sans catégorie (`GET /api/v1/short/status`), ou n'importe lequel.
- **Vérification MX** : chaque domaine est vérifié tous les `shortmail.mx_check_minutes` (480 minutes par défaut) et n'est utilisé que si tous ses enregistrements MX pointent vers ce serveur (`server.hostname`). La vérification actionne l'interrupteur : un domaine dont les enregistrements cessent de pointer ici est désactivé aussitôt et revérifié trois minutes plus tard ; s'ils pointent à nouveau ici à ce moment, il est réactivé aussitôt, sinon il reste désactivé et n'est revérifié qu'à son prochain contrôle ordinaire. Un domaine désactivé à la main n'est jamais réactivé par la vérification. Un arriéré important est vérifié par tranches de 5 000, les domaines jamais vérifiés d'abord, si bien qu'un import n'attend pas derrière lui. Les résolveurs interrogés sont `shortmail.mx_nameservers` (jusqu'à trois adresses IP ; vide pour ceux du serveur lui-même) : chaque vérification est une requête à froid, donc sur un grand pool ils déterminent la durée d'une série, et le journal avertit quand une série dure plus que l'intervalle. Une requête restée sans réponse est réessayée après 2, 8, 32 minutes, etc., jusqu'à l'intervalle ordinaire. Un domaine qui ne peut plus recevoir de courrier ici est compté : dès que `shortmail.mx_gone_disable_after` vérifications d'affilée (15 par défaut) n'ont trouvé ni enregistrement MX ni domaine, le domaine est désactivé définitivement ; il figure avec les domaines désactivés à la main et n'est plus vérifié tant que vous ne le réactivez pas à la main. Une vérification avec un autre résultat (ses enregistrements pointent à nouveau ici, ou ailleurs) remet le compte à zéro ; une requête sans réponse ne compte pas et ne remet pas le compte à zéro. La liste de `/admin/short-domains` indique où en est un domaine, et une sélection peut y couvrir plusieurs pages : des milliers de domaines peuvent ainsi être activés ou supprimés d'un coup.
  - Un domaine défaillant n'est repéré qu'à sa vérification suivante : l'intervalle est donc la durée maximale pendant laquelle il peut rester utilisé, jusqu'à 8 heures avec la valeur par défaut.
- **Créer une boîte** : `POST /api/v1/short/addresses` ou la page `/short`. Le corps est vide, ou nomme l'un de `category`, `suffix` (voir Catégories) et `uncategorized` (`true` : les domaines sans catégorie) pour limiter le choix : une file choisit le domaine utilisé le moins récemment, et chaque domaine est attribué au plus `shortmail.takes_per_domain_per_minute` fois par minute. `429` avec `Retry-After` quand le quota de la minute est épuisé ; `503` quand aucun domaine n'est prêt. L'admission suit les routes de création habituelles, avec l'interrupteur propre au module `shortmail.allow_api_creation`.
- **Lire le courrier** : `GET /api/v1/short/{token}/emails`, `GET /api/v1/short/{token}/emails/{id}` (aussi `/raw` et `/attachments/{id}`), `GET /api/v1/short/{token}/info`, `DELETE /api/v1/short/{token}`. Les réponses ont la même forme que les endpoints de boîte habituels.
- Les boîtes expirent après `shortmail.address_lifetime_hours` (12 par défaut) et sont supprimées avec leur courrier.
- **Statistiques** : le tableau de bord compte ces boîtes et leur courrier comme les autres. Leur stockage a un plafond qui lui est propre (`shortmail.max_storage_mb`, 50 Go par défaut).
- Nécessite `db/migrations/009_short_domains.sql`, `db/migrations/010_short_domain_auto_disable.sql` et `db/migrations/011_short_domain_scale.sql` et `db/migrations/012_short_domain_retire.sql` ; voir la section Mettre à jour ci-dessus.

## Mode maintenance

`maintenance.enabled` dans config.yaml, ou l'interrupteur en haut de la page de réglages du panneau d'administration, ferme le site aux visiteurs sans rien arrêter. C'est immédiat et cela se désactive de la même façon.

- Les **pages** répondent avec un avis de maintenance (HTTP 503 avec `Retry-After`) dans la langue du visiteur.
- **API** : chaque requête d'un visiteur reçoit `503 {"detail": {"code": "maintenance", "message": "..."}}` ; `/api/v1/health` répond toujours 200 et signale `"maintenance": true`.
- **Restent ouverts** : le panneau d'administration, les contrôles de santé et l'assistant de configuration, de sorte que le mode peut toujours être désactivé. Le MX continue d'accepter le courrier.

## Panneau d'administration et API

- Jeton d'administrateur : `admin.token` dans `config.yaml` (généré par `setup.sh` ou l'assistant de configuration)
- Clé d'API globale : `integration.api_key` dans `config.yaml` (même accès complet que le jeton d'administrateur, plus la création de boîtes ; les jetons de projet ne servent qu'à créer)
- Référence d'API avec tests en un clic : `/api` (page de documentation), Swagger : `/docs`
- Voir [docs/admin-panel.md](docs/admin-panel.md) et [docs/security.md](docs/security.md)

## Sauvegarde et restauration

- **Base de données** (adresses, messages et pièces jointes) :
  ```bash
  docker exec tempmail_db pg_dump -U tempmail tempmail | gzip > backup-$(date +%F).sql.gz
  docker exec -i tempmail_db psql -U tempmail -d tempmail < backup.sql   # restaurer
  ```
- **Configuration** : `config.yaml` (jeton admin, mot de passe de la base, clé d'intégration) et `.env` ; conservez-en une copie, ils ne sont pas dans git.
- **TLS** : `certs/` (`cert.pem`, `key.pem`) ; réémissibles depuis le panneau.

## Documentation multilingue

- [English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Português](README.pt.md) · [Русский](README.ru.md) · [العربية](README.ar.md) · [हिन्दी](README.hi.md) · [Italiano](README.it.md) · [Türkçe](README.tr.md) · [Bahasa Indonesia](README.id.md) · [Tiếng Việt](README.vi.md)
- [Guide de déploiement](docs/deployment.md) ([简体中文](docs/deployment.zh-CN.md)) · [Panneau d'administration](docs/admin-panel.md) · [Sécurité](docs/security.md)

## Changelog

Voir [CHANGELOG.md](CHANGELOG.md). Les derniers paquets sont sur la [page des versions](https://github.com/weige0831/WGTemporaryEmail/releases).

## Licence

[MIT](LICENSE) — basé sur [Lm36/tempmail-server](https://github.com/Lm36/tempmail-server) et [Lm36/mailbucket](https://github.com/Lm36/mailbucket) (tous deux MIT).
