# WGTemporaryEmail

Un servicio de correo temporal desechable, autohospedado y centrado en la privacidad.

**Demo en vivo: [https://mail.minecraft.fashion](https://mail.minecraft.fashion/)** · Referencia API: [https://mail.minecraft.fashion/api](https://mail.minecraft.fashion/api) · Panel de administración: `https://mail.minecraft.fashion/admin`

WGTemporaryEmail está integrado a partir de dos excelentes proyectos de código abierto y ampliado hasta formar un producto completo y listo para producción:

| Proyecto de origen | Rol | Extensiones en este proyecto |
|---|---|---|
| [Lm36/tempmail-server](https://github.com/Lm36/tempmail-server) | Backend (API FastAPI + servidor MX en Go + PostgreSQL) | API de administración (`/api/v1/admin/*`), asistente de configuración inicial, recarga en caliente de la configuración, buzones permanentes y de dominio corto, tokens de API, dominios comodín y privados, límites con admisión según la CPU, modo de mantenimiento, límite de almacenamiento con limpieza automática, refuerzo de seguridad |
| [Lm36/mailbucket](https://github.com/Lm36/mailbucket) | Frontend de usuario (Next.js 15) | Integrado en `web/`, llamadas a la API de mismo origen, exportación estática servida por nginx, panel de administración `/admin` en 16 idiomas, asistente inicial `/setup`, saneamiento XSS (DOMPurify), i18n en 16 idiomas |

Todos los proyectos usan la licencia MIT y conservan los avisos de copyright originales. Gracias a [Lm36](https://github.com/Lm36) por el gran trabajo.

## Características

- **Servidor MX conforme a RFC** - recibe correo de cualquier proveedor en el puerto 25
- **Buzones temporales** - una dirección sin registro, nombres de usuario personalizados, bandeja con adjuntos, descarga del correo original, insignias DKIM/SPF/DMARC, modo oscuro
- **Buzones permanentes** - una dirección que se conserva; inicia sesión con su token desde cualquier dispositivo
- **Grupo de buzones de dominio corto** - hasta medio millón de dominios en un solo grupo; una cola asigna a cada buzón nuevo el dominio usado menos recientemente, y la comprobación automática de MX desactiva los dominios caídos y los reactiva
- **Dominios** - exactos, comodín (`*.example.com`) y privados; desactiva un dominio sin afectar a sus direcciones existentes; importación por lotes; comprobación del registro MX
- **API y tokens** - tokens con permisos por proyecto, una clave de API global y una referencia de API con pruebas de un clic
- **Panel de administración** (16 idiomas) - estadísticas en vivo y por periodo, carga del servidor, gestión de correos/direcciones/dominios, límites, actualización en caliente de la configuración, limpieza manual
- **Límites y protección de carga** - límites por IP en su propia página, admisión según la CPU y una API con varios workers mantienen el sitio respondiendo bajo carga
- **Asistente de configuración inicial** - configura dominios, hostname, token de admin y dominio del panel desde el navegador
- **Automatización Let's Encrypt** - emisión con un clic desde el panel, renovación automática; el MX y el HTTPS del panel comparten un certificado y las renovaciones no requieren reiniciar el MX
- **Control de almacenamiento** - límite `max_storage_mb`, los correos más antiguos se limpian automáticamente; límite de correos por dirección; el grupo de dominio corto tiene un límite propio
- **Control de acceso** - vincula un dominio del panel y bloquea el acceso al sitio de usuario por IP/otros dominios; el panel admin y la API siempre quedan accesibles
- **Modo de mantenimiento** - un solo interruptor cierra todas las páginas y rutas de API para los visitantes con un aviso en su idioma, mientras el panel de administración y la recepción de correo siguen activos
- **Seguridad** - limitación de velocidad, saneamiento XSS, SQL mediante ORM, comparación de tokens en tiempo constante, contenedores sin root, contraseña de BD obligatoria, sin valores por defecto débiles
- **16 idiomas** - English, 简体中文, 繁體中文, 日本語, 한국어, Español, Français, Deutsch, Português, Русский, العربية (RTL), हिन्दी, Italiano, Türkçe, Bahasa Indonesia, Tiếng Việt

## Arquitectura

```
Internet
  │
  ├─ :25  ───────────────► mx     (Go SMTP, recarga config.yaml cada 5 s)
  │
  └─ :80 / :443 ────────► web    (nginx: frontend estático + proxy inverso)
       ├─ /                  panel de usuario (16 idiomas)
       ├─ /short             buzones de dominio corto
       ├─ /admin             panel de administración (16 idiomas)
       ├─ /setup             asistente inicial
       ├─ /api/* ──────────► api    (FastAPI, solo red interna)
       ├─ /docs, /openapi.json ──► api    (Swagger)
       └─ /.well-known/acme-challenge/  (para el sidecar certbot)
            │
            └──► postgres (solo interno)
```

- `api` y `postgres` no publican puertos en el host; todo pasa por nginx.
- El sidecar `certbot` emite y renueva certificados mediante HTTP-01 webroot; `web` recarga nginx automáticamente ante cambios de certificado o configuración.

## Despliegue

### Requisitos

- Un dominio con acceso a su DNS (el registro MX es obligatorio para recibir correo)
- Un VPS con IP pública; puertos **25** y **80** accesibles (443 para HTTPS del panel)
- Docker + Docker Compose, ~1 GB de RAM (añade swap en VPS pequeños), varios GB de disco

### Opción A: script de instalación interactivo

```bash
git clone https://github.com/weige0831/WGTemporaryEmail.git
cd WGTemporaryEmail
./setup.sh
```

El script pregunta por tus dominios de recepción, hostname de correo, puerto web, CORS y opciones TLS; genera `config.yaml` (con token de admin aleatorio) y `.env`, imprime los registros DNS y ejecuta `docker compose up -d --build`.

### Opción B: configuración manual

```bash
git clone https://github.com/weige0831/WGTemporaryEmail.git
cd WGTemporaryEmail
cp config.yaml.example config.yaml
cp .env.example .env
# 1) edita config.yaml: domains, server.hostname, admin.token, contraseña de BD
# 2) edita .env: DB_PASSWORD (obligatorio), WEB_PORT (por defecto 80)
mkdir -p certs
docker compose up -d --build
```

En la primera visita se abre el **asistente /setup** (el ejemplo trae `setup.initialized: false`), donde rellenas los mismos valores en el navegador.

### Registros DNS

```
mail.tu-dominio.  IN  A    <IP del servidor>      # hostname de correo
tu-dominio.       IN  MX  10 mail.tu-dominio.
```

Pide también a tu proveedor de VPS que configure el DNS inverso (PTR) de la IP del servidor como `mail.tu-dominio`.

### Activar TLS / HTTPS del panel

1. Panel admin → Configuración → Dominio de acceso al panel: rellena p. ej. `mail.tu-dominio` y apunta su registro A al servidor en el DNS
2. Tarjeta de certificado TLS → introduce tu email → **Emitir / renovar certificado** (el certificado SAN cubre el hostname de correo y el dominio del panel)
3. Activa `tls.enabled`. El panel indica entonces que hace falta reiniciar el contenedor MX para aplicarlo; el certificado en sí se aplica sin reinicio.
4. El HTTPS del panel se sirve automáticamente en 443; la renovación es totalmente automática

### Control de acceso

Panel admin → Interruptores → **Permitir acceso al panel de usuario por IP / otros dominios**:

- ACTIVADO (por defecto): cualquier dirección puede acceder al panel de usuario
- DESACTIVADO: los dominios no oficiales y las IP se redirigen al dominio oficial del panel; `/admin`, `/api/*`, `/docs` y la ruta de desafío ACME siguen accesibles desde cualquier dirección para que nunca te quedes fuera

### Detrás de un reenviador de puertos (NAT, frp)

Cuando los puertos 25, 80 y 443 llegan al servidor a través de un reenviador de puertos, todas las conexiones proceden de la dirección del reenviador: los registros muestran un único remitente para todo el correo, y los límites por IP (`max_messages_per_hour_per_ip`, `max_connections_per_ip` y los cubos de nginx) cuentan a todos como un solo cliente. Si el reenviador puede enviar la cabecera **PROXY protocol** (frp: `transport.proxyProtocolVersion = "v1"`), define `PROXY_PROTOCOL=1` en `.env` y los contenedores `mx` y `web` tomarán de ella la dirección real de cada cliente. Actívalo solo junto con el reenviador: una conexión sin la cabecera se cierra. `server.max_connections_per_ip` (0 por defecto = desactivado) está pensado precisamente para este caso.

### Imágenes en un correo

Al mostrar un correo, las imágenes alojadas en otros servidores no se cargan, porque cargar una de ellas avisa al remitente de que el correo se ha abierto. El lector puede mostrarlas en un correo concreto ("Mostrar imágenes", sobre el correo). Para cargarlas en todos los correos, define `REMOTE_IMAGES=true` en `.env` para el contenedor `web`.

### Limpieza automática de logs y disco

- Datos de correo: las direcciones caducadas se eliminan automáticamente y el total se limita con `max_storage_mb` (1 GB por defecto); se limpian primero los más antiguos
- Logs de contenedores: cada servicio rota logs en 10 MB x 3 archivos (30 MB máx. por contenedor)
- Caché de build: `docker system prune` + `docker builder prune` semanal (cron)
- Caché de apt: `apt-get autoclean` mensual (cron)
- journald limitado a 200 MB; `setup.sh` configura todo lo anterior automáticamente

### Actualizar

```bash
cd WGTemporaryEmail
git pull
# aplica las migraciones de la base de datos en orden (todas sin problema: cada una es idempotente;
# 006 y 007 usan CONCURRENTLY / VACUUM, así que NO uses psql -1)
for f in db/migrations/*.sql; do
  docker compose exec -T postgres psql -U tempmail -d tempmail < "$f"
done
docker compose build
docker compose up -d --force-recreate
```

Las migraciones están en `db/migrations/`, son idempotentes (se pueden repetir) y solo hacen falta al actualizar una instalación creada antes de la función correspondiente; una instalación nueva obtiene el esquema completo de `db/init/schema.sql`. Hay dos cosas que conviene saber:

- La API se niega a arrancar si faltan las columnas `domain`/`domain_rev` de la 1.6 (migración 007), en lugar de aceptar correo que no se puede guardar.
- El módulo de dominio corto necesita las migraciones 009, 010, 011 y 012. Sin ellas ese módulo responde 503 y todo lo demás sigue funcionando; aplica 010 antes de las imágenes 1.6.16 y 011 antes de las 1.6.29, porque los endpoints del módulo leen las columnas que añaden. Aplica también 012 antes de las imágenes 1.10.0.

En un VPS pequeño, compila el frontend en tu equipo (`cd web && npm run build`) y despliega `web/out` con el archivo de sobrescritura precompilado (`docker-compose.prebuilt.yml`); consulta [docs/deployment.md](docs/deployment.md#low-disk-deployments-prebuilt-frontend).

### Desinstalar

```bash
docker compose down -v   # -v también borra todos los datos de correo
```

## Dominios

Los dominios se configuran en `config.yaml` y se gestionan en la página de dominios del panel de administración (añadir uno o importar por lotes, uno por línea).

- **Exacto**: `your-domain.com` recibe el correo de `user@your-domain.com`.
- **Comodín**: `*.example.com` recibe el correo de cualquier subdominio; la dirección se crea en el subdominio concreto. Necesita su propio registro MX: `*.example.com. IN MX 10 <mail host>`.
- **Privado**: un dominio privado no aparece en `GET /api/v1/domains` y solo un token con el permiso correspondiente puede crear direcciones en él.
- **Desactivado** (`disabled_domains`): impide crear direcciones nuevas; las existentes siguen recibiendo correo, así que un dominio se puede retirar poco a poco.
- **Comprobación de MX**: el panel consulta el registro MX de cada dominio a través del propio resolutor del servidor y lo compara con `server.hostname`, así que un dominio sin DNS configurar se ve de un vistazo.

## Estadísticas, límites y protección de carga

- **Estadísticas**: el panel muestra cifras en vivo (direcciones activas, correo almacenado, correo de las últimas 24 horas) y estadísticas por periodo de 1 día, 7 días, 30 días, un año o todo el tiempo (`GET /api/v1/admin/stats/overview?window=7d`). Los contadores se escriben cuando ocurren los eventos, así que las cifras sobreviven a la limpieza.
- **Carga del servidor**: el panel muestra el uso de CPU y memoria del servidor.
- **Límites**: seis límites por IP en su propia página, `/admin/rate-limits` - creación de direcciones, creación de direcciones permanentes, creación por API, configuración, administración y lectura de correo; 0 desactiva un límite.
- **Protección de carga**: un proceso en segundo plano lee la CPU del servidor y adapta cuántas peticiones de scripts admite la API (`adaptive.enabled`, `adaptive.start_cpu_percent`), de modo que los navegadores siguen recibiendo respuesta cuando los scripts van a tope. La API ejecuta dos workers por defecto (`API_WORKERS`).

## Buzones permanentes y API de integración

Además de las direcciones temporales que caducan, el servicio ofrece **buzones permanentes**: la dirección se conserva siempre y sus correos se eliminan tras el periodo de retención (`tempmail.permanent_email_retention_days`, 30 días por defecto). El número de buzones permanentes se puede limitar con `tempmail.max_permanent_addresses` (0 = sin límite).

- **Web**: `/mailbox` - elige un nombre, guarda el token de acceso y entra con él desde cualquier dispositivo. La bandeja funciona como la temporal (búsqueda, autoactualización, HTML/texto, adjuntos, descarga del original).
- **API (autenticada)**: crea un token con permisos en panel de administración -> **Tokens de API** (`temp.create` / `permanent.create`) y envíalo como `X-API-Key`.
  - temporal: `POST /api/v1/api/temp-addresses`
  - permanente: `POST /api/v1/api/addresses` con el cuerpo `{"username": "...", "domain": "..."}`
- **Clave de API global**: `integration.api_key` en config.yaml tiene acceso completo de administrador (configuración, dominios, limpieza, ...) y también puede crear ambos tipos de buzón. Envíala como `Authorization: Bearer` o `X-API-Key`. Los tokens de proyecto solo sirven para crear.
- Crear buzones desde la web no requiere clave y está limitado por IP.

### Interruptor de creación por API

- `integration.allow_creation` (true por defecto): desactívalo para detener toda creación de direcciones temporales con clave de API.
- Con el interruptor apagado la web sigue funcionando: las páginas integradas se identifican, las llamadas directas a la API no. Así el sitio se puede usar mientras se deja fuera a los scripts; no es una barrera de seguridad.

## Buzones de dominio corto (短期域名邮箱)

Un módulo aparte para un grupo de muchos dominios (miles). Es independiente de los buzones temporales y permanentes: tiene sus propias tablas, su propia configuración (`shortmail` en config.yaml, que se edita en su propia página) y ninguno de sus endpoints lo lista ni lo sirve.

Cada dominio del grupo es un dominio registrable por sí mismo, con su sufijo en la Public Suffix List (PSL). Por eso, un buzón de aquí es una dirección en un dominio independiente, no una dirección más en un dominio que todos los usuarios comparten.

- Una importación se comprueba aproximadamente un segundo después de llegar, y todo el lote entra en el grupo junto cuando se ha comprobado.
- Los **dominios** se añaden en `/admin/short-domains` o con `POST /api/v1/short/domains` (cuerpo `{"domains": ["a.com", "b.com"]}`, hasta 5.000 por petición), usando un token con el permiso `short.domains.manage`. El grupo admite hasta 500 000 dominios.
- **Categorías**: `shortmail.categories` agrupa los dominios por sufijos: un dominio cuyo nombre termina en uno de los sufijos de una categoría le pertenece (sobre un punto, así que las mismas letras en medio de un nombre no cuentan), y si coinciden varias gana la primera de la lista. La lista de `/admin/short-domains` se filtra por categoría, por un solo sufijo, por estado o buscando parte de un nombre, y desde una fila se puede mostrar solo ese dominio. Al crear un buzón se puede acotar la elección igual: `POST /api/v1/short/addresses` admite `category`, `suffix` o `uncategorized` en el cuerpo, uno de los tres. La lista guardada se aplica de inmediato: el módulo vuelve a clasificar todo el grupo según ella y guarda con cada dominio a qué categoría pertenece (migración 011), de modo que contar y filtrar por categoría es una búsqueda por índice por grande que sea el grupo. La página `/short` ofrece la misma elección: las categorías y sufijos con un dominio disponible, los dominios sin categoría (`GET /api/v1/short/status`), o cualquiera.
- **Comprobación de MX**: cada dominio se comprueba cada `shortmail.mx_check_minutes` (480 minutos por defecto) y solo se usa mientras todos sus registros MX apuntan a este servidor (`server.hostname`). La comprobación mueve el interruptor: un dominio cuyos registros dejan de apuntar aquí se desactiva de inmediato y se vuelve a mirar tres minutos después; si para entonces vuelven a apuntar aquí se reactiva de inmediato, y si no, permanece desactivado y solo se vuelve a mirar en su siguiente comprobación ordinaria. Un dominio desactivado a mano nunca lo reactiva la comprobación. Un backlog grande se comprueba en porciones de 5 000, primero los dominios nunca comprobados, de modo que una importación no espera detrás de él. Los resolutores a los que pregunta la comprobación se configuran en `shortmail.mx_nameservers` (hasta tres direcciones IP; vacío para los del propio servidor): cada comprobación es una consulta en frío, así que con un grupo grande deciden cuánto dura una ronda, y el registro avisa cuando una ronda tarda más que el intervalo. Una consulta sin respuesta se reintenta a los 2, 8, 32 minutos, etc., hasta el intervalo ordinario. Un dominio que ya no puede recibir correo aquí se cuenta: en cuanto `shortmail.mx_gone_disable_after` comprobaciones seguidas (15 por defecto) no encuentran registros MX o el dominio, el dominio se desactiva definitivamente: aparece junto a los dominios desactivados a mano y no se vuelve a comprobar hasta que lo actives a mano. Una comprobación con otro resultado (sus registros vuelven a apuntar aquí, o a otro sitio) reinicia la cuenta; una consulta sin respuesta ni cuenta ni la reinicia. La lista de `/admin/short-domains` muestra hasta dónde ha llegado un dominio, y ahí una selección puede abarcar varias páginas, así que miles de dominios pueden activarse o borrarse de una vez.
  - Un dominio caído solo se detecta en su siguiente comprobación, así que el intervalo es el tiempo máximo que puede seguir usándose: hasta 8 horas con el valor por defecto.
- **Crear un buzón**: `POST /api/v1/short/addresses` o la página `/short`. El cuerpo puede ir vacío o llevar uno de `category`, `suffix` (véase Categorías) y `uncategorized` (`true`: los dominios sin categoría) para acotar la elección: una cola elige el dominio usado menos recientemente y cada dominio se entrega como máximo `shortmail.takes_per_domain_per_minute` veces por minuto. `429` con `Retry-After` cuando se agota la cuota del minuto; `503` cuando no hay ningún dominio listo. La admisión sigue las rutas de creación habituales, con el interruptor propio del módulo `shortmail.allow_api_creation`.
- **Leer el correo**: `GET /api/v1/short/{token}/emails`, `GET /api/v1/short/{token}/emails/{id}` (también `/raw` y `/attachments/{id}`), `GET /api/v1/short/{token}/info`, `DELETE /api/v1/short/{token}`. Las respuestas tienen la misma forma que los endpoints de buzón habituales.
- Los buzones caducan tras `shortmail.address_lifetime_hours` (12 por defecto) y se borran con su correo.
- **Estadísticas**: el panel cuenta estos buzones y su correo como cualquier otro. Su almacenamiento tiene un límite propio (`shortmail.max_storage_mb`, 50 GB por defecto).
- Necesita `db/migrations/009_short_domains.sql`, `db/migrations/010_short_domain_auto_disable.sql` y `db/migrations/011_short_domain_scale.sql` y `db/migrations/012_short_domain_retire.sql`; consulta la sección Actualizar de arriba.

## Modo de mantenimiento

`maintenance.enabled` en config.yaml, o el interruptor en la parte superior de la página de configuración del panel, cierra el sitio a los visitantes sin detener nada. Surte efecto al instante y se puede desactivar de la misma forma.

- Las **páginas** responden con un aviso de mantenimiento (HTTP 503 con `Retry-After`) en el idioma del visitante.
- **API**: cada petición de un visitante recibe `503 {"detail": {"code": "maintenance", "message": "..."}}`; `/api/v1/health` sigue respondiendo 200 e informa `"maintenance": true`.
- **Siguen abiertos**: el panel de administración, las comprobaciones de estado y el asistente de configuración, de modo que el modo siempre se puede desactivar. El MX sigue aceptando correo.

## Panel de administración y API

- Token de administrador: `admin.token` en `config.yaml` (generado por `setup.sh` o el asistente de configuración)
- Clave de API global: `integration.api_key` en `config.yaml` (el mismo acceso completo que el token de administrador, más la creación de buzones; los tokens de proyecto solo sirven para crear)
- Referencia de API con pruebas de un clic: `/api` (página de documentación), Swagger: `/docs`
- Consulta [docs/admin-panel.md](docs/admin-panel.md) y [docs/security.md](docs/security.md)

## Copia de seguridad y restauración

- **Base de datos** (todas las direcciones, correos y adjuntos):
  ```bash
  docker exec tempmail_db pg_dump -U tempmail tempmail | gzip > backup-$(date +%F).sql.gz
  docker exec -i tempmail_db psql -U tempmail -d tempmail < backup.sql   # restaurar
  ```
- **Configuración**: `config.yaml` (token de admin, contraseña de la base, clave de integración) y `.env`; guárdalos aparte, no están en git.
- **TLS**: `certs/` (`cert.pem`, `key.pem`); se pueden reemitir desde el panel.

## Documentación multilingüe

- [English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Português](README.pt.md) · [Русский](README.ru.md) · [العربية](README.ar.md) · [हिन्दी](README.hi.md) · [Italiano](README.it.md) · [Türkçe](README.tr.md) · [Bahasa Indonesia](README.id.md) · [Tiếng Việt](README.vi.md)
- [Guía de despliegue](docs/deployment.md) ([简体中文](docs/deployment.zh-CN.md)) · [Panel de administración](docs/admin-panel.md) · [Seguridad](docs/security.md)

## Changelog

Consulta [CHANGELOG.md](CHANGELOG.md). Los últimos paquetes están en la [página de versiones](https://github.com/weige0831/WGTemporaryEmail/releases).

## Licencia

[MIT](LICENSE) — basado en [Lm36/tempmail-server](https://github.com/Lm36/tempmail-server) y [Lm36/mailbucket](https://github.com/Lm36/mailbucket) (ambos MIT).
