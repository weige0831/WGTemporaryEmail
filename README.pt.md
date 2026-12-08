# WGTemporaryEmail

Um serviço de e-mail temporário descartável, auto-hospedado e focado em privacidade.

**Demo ao vivo: [https://mail.minecraft.fashion](https://mail.minecraft.fashion/)** · Referência da API: [https://mail.minecraft.fashion/api](https://mail.minecraft.fashion/api) · Painel de administração: `https://mail.minecraft.fashion/admin`

O WGTemporaryEmail é integrado a partir de dois excelentes projetos de código aberto e estendido para um produto completo e pronto para produção:

| Projeto de origem | Papel | Extensões neste projeto |
|---|---|---|
| [Lm36/tempmail-server](https://github.com/Lm36/tempmail-server) | Backend (API FastAPI + servidor MX em Go + PostgreSQL) | API de administração (`/api/v1/admin/*`), assistente de configuração inicial, atualização a quente da configuração, caixas permanentes e de domínio curto, tokens de API, domínios curinga e privados, limites com admissão orientada pela CPU, modo de manutenção, limite de armazenamento com limpeza automática, reforço de segurança |
| [Lm36/mailbucket](https://github.com/Lm36/mailbucket) | Frontend de usuário (Next.js 15) | Integrado em `web/`, chamadas de API da mesma origem, exportação estática servida pelo nginx, painel administrativo `/admin` em 16 idiomas, assistente inicial `/setup`, sanitização XSS (DOMPurify), i18n em 16 idiomas |

Todos os projetos usam a licença MIT, preservando os avisos de copyright originais. Obrigado ao [Lm36](https://github.com/Lm36) pelo excelente trabalho.

## Funcionalidades

- **Servidor MX compatível com RFC** - recebe e-mail de qualquer provedor na porta 25
- **Caixas temporárias** - um endereço sem cadastro, nomes de usuário personalizados, caixa com anexos, download do e-mail original, selos DKIM/SPF/DMARC, modo escuro
- **Caixas permanentes** - um endereço que fica; entre com o token dele de qualquer dispositivo
- **Conjunto de caixas de domínio curto** - até meio milhão de domínios em um só conjunto; uma fila entrega a cada caixa nova o domínio usado há mais tempo, e a verificação automática de MX desativa os domínios caídos e os reativa
- **Domínios** - exatos, curinga (`*.example.com`) e privados; desative um domínio sem afetar os endereços existentes; importação em lote; verificação do registro MX
- **API e tokens** - tokens com escopo por projeto, uma chave de API global e uma referência de API com testes de um clique
- **Painel administrativo** (16 idiomas) - estatísticas em tempo real e por período, carga do servidor, gestão de e-mails/endereços/domínios, limites, atualização a quente da configuração, limpeza manual
- **Limites e proteção de carga** - limites por IP em página própria, admissão orientada pela CPU e uma API com vários workers mantêm o site responsivo sob carga
- **Assistente de configuração inicial** - configure domínios, hostname, token admin e domínio do painel pelo navegador
- **Automação Let's Encrypt** - emissão com um clique pelo painel, renovação automática; o MX e o HTTPS do painel compartilham um certificado e as renovações não exigem reiniciar o MX
- **Controle de armazenamento** - limite `max_storage_mb`, os e-mails mais antigos são limpos automaticamente; limite de e-mails por endereço; o conjunto de domínio curto tem limite próprio
- **Controle de acesso** - vincule um domínio do painel e bloqueie o acesso ao site do usuário por IP/outros domínios; o painel admin e a API permanecem sempre acessíveis
- **Modo de manutenção** - um único interruptor fecha todas as páginas e rotas de API para os visitantes com um aviso no idioma deles, enquanto o painel administrativo e o recebimento de e-mail continuam ativos
- **Segurança** - limitação de taxa, sanitização XSS, SQL via ORM, comparação de token em tempo constante, contêineres sem root, senha de BD obrigatória, sem padrões fracos
- **16 idiomas** - English, 简体中文, 繁體中文, 日本語, 한국어, Español, Français, Deutsch, Português, Русский, العربية (RTL), हिन्दी, Italiano, Türkçe, Bahasa Indonesia, Tiếng Việt

## Arquitetura

```
Internet
  │
  ├─ :25  ───────────────► mx     (Go SMTP, recarrega o config.yaml a cada 5 s)
  │
  └─ :80 / :443 ────────► web    (nginx: frontend estático + proxy reverso)
       ├─ /                  painel de usuário (16 idiomas)
       ├─ /short             caixas de domínio curto
       ├─ /admin             painel de administração (16 idiomas)
       ├─ /setup             assistente inicial
       ├─ /api/* ──────────► api    (FastAPI, apenas rede interna)
       ├─ /docs, /openapi.json ──► api    (Swagger)
       └─ /.well-known/acme-challenge/  (para o sidecar certbot)
            │
            └──► postgres (apenas interno)
```

- `api` e `postgres` não publicam portas no host; tudo passa pelo nginx.
- O sidecar `certbot` emite e renova certificados via HTTP-01 webroot; o `web` recarrega o nginx automaticamente em mudanças de certificado ou configuração.

## Implantação

### Requisitos

- Um domínio com acesso ao DNS (o registro MX é obrigatório para receber e-mail)
- Um VPS com IP público; portas **25** e **80** acessíveis (443 para HTTPS do painel)
- Docker + Docker Compose, ~1 GB de RAM (adicione swap em VPS pequenos), alguns GB de disco

### Opção A: script de instalação interativo

```bash
git clone https://github.com/weige0831/WGTemporaryEmail.git
cd WGTemporaryEmail
./setup.sh
```

O script pergunta os domínios de recebimento, hostname de e-mail, porta web, CORS e opções TLS, gera `config.yaml` (com token admin aleatório) e `.env`, imprime os registros DNS e executa `docker compose up -d --build`.

### Opção B: configuração manual

```bash
git clone https://github.com/weige0831/WGTemporaryEmail.git
cd WGTemporaryEmail
cp config.yaml.example config.yaml
cp .env.example .env
# 1) edite config.yaml: domains, server.hostname, admin.token, senha do BD
# 2) edite .env: DB_PASSWORD (obrigatório), WEB_PORT (padrão 80)
mkdir -p certs
docker compose up -d --build
```

Na primeira visita, o **assistente /setup** é aberto (o exemplo vem com `setup.initialized: false`); preencha os mesmos valores no navegador.

### Registros DNS

```
mail.seu-dominio.  IN  A    <IP do servidor>      # hostname de e-mail
seu-dominio.       IN  MX  10 mail.seu-dominio.
```

Peça também ao provedor do VPS para configurar o DNS reverso (PTR) do IP do servidor como `mail.seu-dominio`.

### Ativar TLS / HTTPS do painel

1. Painel admin → Configuração → Domínio de acesso ao painel: preencha ex. `mail.seu-dominio` e aponte o registro A para o servidor no DNS
2. Cartão de certificado TLS → informe seu e-mail → **Emitir / renovar certificado** (o certificado SAN cobre o hostname de e-mail e o domínio do painel)
3. Ative `tls.enabled`. O painel avisa então que o contêiner do MX precisa reiniciar para aplicar; o certificado em si é assumido sem reinício.
4. O HTTPS do painel é servido automaticamente na porta 443; a renovação é totalmente automática

### Controle de acesso

Painel admin → Interruptores → **Permitir acesso ao painel de usuário por IP / outros domínios**:

- ATIVADO (padrão): qualquer endereço pode acessar o painel de usuário
- DESATIVADO: domínios não oficiais e IPs são redirecionados ao domínio oficial do painel; `/admin`, `/api/*`, `/docs` e o caminho de desafio ACME permanecem acessíveis de qualquer endereço para que você nunca fique trancado para fora

### Atrás de um encaminhador de portas (NAT, frp)

Quando as portas 25, 80 e 443 chegam ao servidor por meio de um encaminhador de portas, todas as conexões parecem vir do endereço do encaminhador: os registros mostram um único remetente para todos os e-mails, e os limites por IP (`max_messages_per_hour_per_ip`, `max_connections_per_ip` e os buckets do nginx) contam todos como um único cliente. Se o encaminhador puder enviar o cabeçalho **PROXY protocol** (frp: `transport.proxyProtocolVersion = "v1"`), defina `PROXY_PROTOCOL=1` no `.env` e os contêineres `mx` e `web` pegarão nele o endereço real de cada cliente. Ative apenas junto com o encaminhador: uma conexão sem o cabeçalho é fechada. `server.max_connections_per_ip` (0 por padrão = desativado) existe exatamente para esse caso.

### Imagens em um e-mail

Ao exibir um e-mail, as imagens hospedadas em outros servidores não são carregadas, porque carregar uma delas avisa ao remetente que o e-mail foi aberto. O leitor pode exibi-las em um e-mail específico ("Mostrar imagens", acima do e-mail). Para carregá-las em todos os e-mails, defina `REMOTE_IMAGES=true` no `.env` para o contêiner `web`.

### Limpeza automática de logs e disco

- Dados de e-mail: endereços expirados são removidos automaticamente e o total é limitado por `max_storage_mb` (1 GB por padrão) - os mais antigos primeiro
- Logs de contêineres: cada serviço rotaciona 10 MB x 3 arquivos (máx. 30 MB por contêiner)
- Cache de build: `docker system prune` + `docker builder prune` semanalmente (cron)
- Cache do apt: `apt-get autoclean` mensalmente (cron)
- journald limitado a 200 MB; o `setup.sh` configura tudo isso automaticamente

### Atualizar

```bash
cd WGTemporaryEmail
git pull
# aplica as migrações do banco de dados em ordem (todas sem problema: cada uma é idempotente;
# 006 e 007 usam CONCURRENTLY / VACUUM, então NÃO use psql -1)
for f in db/migrations/*.sql; do
  docker compose exec -T postgres psql -U tempmail -d tempmail < "$f"
done
docker compose build
docker compose up -d --force-recreate
```

As migrações ficam em `db/migrations/`, são idempotentes (podem ser repetidas) e só são necessárias ao atualizar uma instalação criada antes do recurso correspondente; uma instalação nova recebe o esquema completo de `db/init/schema.sql`. Dois pontos a saber:

- A API se recusa a iniciar se as colunas `domain`/`domain_rev` da 1.6 estiverem ausentes (migração 007), em vez de aceitar e-mail que não pode ser armazenado.
- O módulo de domínio curto precisa das migrações 009, 010, 011 e 012. Sem elas esse módulo responde 503 e todo o resto continua funcionando; aplique 010 antes das imagens 1.6.16 e 011 antes das 1.6.29, porque os endpoints do módulo leem as colunas que elas acrescentam. Aplique também 012 antes das imagens 1.10.0.

Em um VPS pequeno, compile o frontend na sua máquina (`cd web && npm run build`) e faça o deploy de `web/out` com o override pré-compilado (`docker-compose.prebuilt.yml`); veja [docs/deployment.md](docs/deployment.md#low-disk-deployments-prebuilt-frontend).

### Desinstalar

```bash
docker compose down -v   # -v também apaga todos os dados de e-mail
```

## Domínios

Os domínios são configurados em `config.yaml` e gerenciados na página de domínios do painel administrativo (adição individual ou importação em lote, um por linha).

- **Exato**: `your-domain.com` recebe e-mail para `user@your-domain.com`.
- **Curinga**: `*.example.com` recebe e-mail de qualquer subdomínio; o endereço é criado no subdomínio concreto. Precisa do próprio registro MX: `*.example.com. IN MX 10 <mail host>`.
- **Privado**: um domínio privado não aparece em `GET /api/v1/domains`, e só um token com o escopo correspondente pode criar endereços nele.
- **Desativado** (`disabled_domains`): impede a criação de novos endereços; os existentes continuam recebendo e-mail, então um domínio pode ser aposentado aos poucos.
- **Verificação de MX**: o painel consulta o registro MX de cada domínio pelo próprio resolvedor do servidor e o compara com `server.hostname`; um domínio sem DNS configurado fica visível à primeira vista.

## Estatísticas, limites e proteção de carga

- **Estatísticas**: o painel mostra números em tempo real (endereços ativos, e-mail armazenado, e-mail das últimas 24 horas) e estatísticas por período de 1 dia, 7 dias, 30 dias, um ano ou tudo (`GET /api/v1/admin/stats/overview?window=7d`). Os contadores são gravados conforme os eventos acontecem, então os números sobrevivem à limpeza.
- **Carga do servidor**: o painel mostra o uso de CPU e memória do servidor.
- **Limites**: seis limites por IP em página própria, `/admin/rate-limits` - criação de endereços, criação de endereços permanentes, criação por API, configuração, administração e leitura de e-mail; 0 desativa um limite.
- **Proteção de carga**: um amostrador em segundo plano lê a CPU do servidor e adapta quantas requisições de scripts a API admite (`adaptive.enabled`, `adaptive.start_cpu_percent`), então os navegadores continuam recebendo resposta quando os scripts estão ocupados. A API roda por padrão com dois workers (`API_WORKERS`).

## Caixas permanentes e API de integração

Além dos endereços temporários que expiram, o serviço oferece **caixas permanentes**: o endereço é mantido para sempre e os e-mails são excluídos após o período de retenção (`tempmail.permanent_email_retention_days`, padrão 30 dias). O número de caixas permanentes pode ser limitado com `tempmail.max_permanent_addresses` (0 = ilimitado).

- **Web**: `/mailbox` - escolha um nome, guarde o token de acesso e entre com ele em qualquer dispositivo. A caixa funciona como a temporária (busca, atualização automática, HTML/texto, anexos, download do original).
- **API (autenticada)**: crie um token com escopo em painel administrativo -> **Tokens de API** (`temp.create` / `permanent.create`) e envie-o como `X-API-Key`.
  - temporária: `POST /api/v1/api/temp-addresses`
  - permanente: `POST /api/v1/api/addresses` com o corpo `{"username": "...", "domain": "..."}`
- **Chave de API global**: `integration.api_key` no config.yaml tem acesso total de administração (configurações, domínios, limpeza, ...) e também pode criar os dois tipos de caixa. Envie como `Authorization: Bearer` ou `X-API-Key`. Tokens de projeto servem apenas para criar.
- Criar caixas pelo site não exige chave e é limitado por IP.

### Interruptor de criação por API

- `integration.allow_creation` (padrão true): desative para impedir toda criação de endereços temporários por chave de API.
- Com o interruptor desligado o site continua funcionando: as páginas integradas se identificam, as chamadas diretas à API não. Isso mantém o site utilizável enquanto os scripts ficam de fora; não é uma barreira de segurança.

## Caixas de domínio curto (短期域名邮箱)

Um módulo separado para um conjunto de muitos domínios (milhares). É independente das caixas temporárias e permanentes: tem tabelas próprias, configurações próprias (`shortmail` no config.yaml, editadas em página própria), e nenhum endpoint delas o lista ou o atende.

Cada domínio do pool é um domínio registrável por si, com o seu sufixo na Public Suffix List (PSL). Por isso, uma caixa daqui é um endereço num domínio independente, e não mais um endereço num domínio que todos os utilizadores partilham.

- Uma importação é verificada cerca de um segundo depois de chegar, e todo o lote entra no conjunto junto, quando verificado.
- Os **domínios** são adicionados em `/admin/short-domains` ou com `POST /api/v1/short/domains` (corpo `{"domains": ["a.com", "b.com"]}`, até 5.000 por requisição), usando um token com o escopo `short.domains.manage`. O conjunto comporta até 500.000 domínios.
- **Categorias**: `shortmail.categories` agrupa os domínios por sufixos: um domínio cujo nome termina em um dos sufixos de uma categoria pertence a ela (na fronteira de um ponto, então as mesmas letras no meio de um nome não contam), e quando várias correspondem prevalece a primeira da lista. A lista de `/admin/short-domains` é filtrada por categoria, por um único sufixo, por status ou buscando parte de um nome, e uma linha permite mostrar somente aquele domínio. Ao criar uma caixa, a escolha pode ser limitada do mesmo jeito: `POST /api/v1/short/addresses` aceita `category`, `suffix` ou `uncategorized` no corpo, um dos três. A lista salva entra em vigor na hora: o módulo reclassifica todo o conjunto conforme ela e guarda com cada domínio a categoria a que pertence (migração 011), de modo que contar e filtrar por categoria é uma busca por índice por maior que seja o conjunto. A página `/short` oferece a mesma escolha: as categorias e sufixos com um domínio disponível, os domínios sem categoria (`GET /api/v1/short/status`), ou qualquer um.
- **Verificação de MX**: cada domínio é verificado a cada `shortmail.mx_check_minutes` (padrão 480 minutos) e só é usado enquanto todos os seus registros MX apontam para este servidor (`server.hostname`). A verificação aciona o interruptor: um domínio cujos registros deixam de apontar para cá é desativado de imediato e verificado novamente três minutos depois; se até lá voltarem a apontar para cá, ele é reativado de imediato, e se não, permanece desativado e só volta a ser verificado na próxima verificação ordinária. Um domínio desativado manualmente nunca é reativado pela verificação. Um backlog grande é verificado em fatias de 5.000, primeiro os domínios nunca verificados, de modo que uma importação não espera atrás dele. Os resolvidores que a verificação consulta ficam em `shortmail.mx_nameservers` (até três endereços IP; vazio para os do próprio servidor): cada verificação é uma consulta a frio, então em um grupo grande eles decidem quanto tempo leva uma rodada, e o registro avisa quando uma rodada leva mais do que o intervalo. Uma consulta sem resposta é repetida após 2, 8, 32 minutos, etc., até o intervalo ordinário. Um domínio que já não pode receber correio aqui é contado: assim que `shortmail.mx_gone_disable_after` verificações seguidas (15 por padrão) não encontram registros MX ou o domínio, o domínio é desativado definitivamente; ele passa a aparecer junto aos domínios desativados manualmente e não é verificado de novo até que você o ative manualmente. Uma verificação com outro resultado (seus registros voltam a apontar para cá, ou para outro lugar) reinicia a contagem; uma consulta sem resposta nem conta nem a reinicia. A lista em `/admin/short-domains` mostra até onde um domínio já foi, e uma seleção ali pode abranger várias páginas, então milhares de domínios podem ser ativados ou excluídos de uma vez.
  - Um domínio caído só é notado na próxima verificação, então o intervalo é o tempo máximo em que ele pode continuar em uso: até 8 horas com o padrão.
- **Criar uma caixa**: `POST /api/v1/short/addresses` ou a página `/short`. O corpo pode ficar vazio ou levar um de `category`, `suffix` (ver Categorias) e `uncategorized` (`true`: os domínios sem categoria) para limitar a escolha: uma fila escolhe o domínio usado há mais tempo, e cada domínio é entregue no máximo `shortmail.takes_per_domain_per_minute` vezes por minuto. `429` com `Retry-After` quando a cota do minuto acaba; `503` quando nenhum domínio está pronto. A admissão segue as rotas de criação habituais, com o interruptor próprio do módulo `shortmail.allow_api_creation`.
- **Ler o e-mail**: `GET /api/v1/short/{token}/emails`, `GET /api/v1/short/{token}/emails/{id}` (também `/raw` e `/attachments/{id}`), `GET /api/v1/short/{token}/info`, `DELETE /api/v1/short/{token}`. As respostas têm a mesma forma dos endpoints de caixa habituais.
- As caixas expiram após `shortmail.address_lifetime_hours` (padrão 12) e são excluídas com o e-mail.
- **Estatísticas**: o painel conta essas caixas e seus e-mails como qualquer outra. O armazenamento delas tem limite próprio (`shortmail.max_storage_mb`, padrão 50 GB).
- Precisa de `db/migrations/009_short_domains.sql`, `db/migrations/010_short_domain_auto_disable.sql` e `db/migrations/011_short_domain_scale.sql` e `db/migrations/012_short_domain_retire.sql`; veja a seção Atualizar acima.

## Modo de manutenção

`maintenance.enabled` no config.yaml, ou o interruptor no topo da página de configurações do painel administrativo, fecha o site para os visitantes sem parar nada. Entra em vigor na hora e pode ser desligado do mesmo jeito.

- As **páginas** respondem com um aviso de manutenção (HTTP 503 com `Retry-After`) no idioma do visitante.
- **API**: cada requisição de um visitante recebe `503 {"detail": {"code": "maintenance", "message": "..."}}`; `/api/v1/health` continua respondendo 200 e informa `"maintenance": true`.
- **Permanecem abertos**: o painel administrativo, as verificações de saúde e o assistente de configuração, então o modo sempre pode ser desligado. O MX continua aceitando e-mail.

## Painel administrativo e API

- Token de administração: `admin.token` no `config.yaml` (gerado pelo `setup.sh` ou pelo assistente de configuração)
- Chave de API global: `integration.api_key` no `config.yaml` (o mesmo acesso total do token de administração, além da criação de caixas; tokens de projeto servem apenas para criar)
- Referência de API com testes de um clique: `/api` (página de documentação), Swagger: `/docs`
- Veja [docs/admin-panel.md](docs/admin-panel.md) e [docs/security.md](docs/security.md)

## Backup e restauração

- **Banco de dados** (todos os endereços, e-mails e anexos):
  ```bash
  docker exec tempmail_db pg_dump -U tempmail tempmail | gzip > backup-$(date +%F).sql.gz
  docker exec -i tempmail_db psql -U tempmail -d tempmail < backup.sql   # restaurar
  ```
- **Configuração**: `config.yaml` (token de admin, senha do banco, chave de integração) e `.env`; guarde cópias, eles não estão no git.
- **TLS**: `certs/` (`cert.pem`, `key.pem`); podem ser reemitidos pelo painel.

## Documentação multilíngue

- [English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Português](README.pt.md) · [Русский](README.ru.md) · [العربية](README.ar.md) · [हिन्दी](README.hi.md) · [Italiano](README.it.md) · [Türkçe](README.tr.md) · [Bahasa Indonesia](README.id.md) · [Tiếng Việt](README.vi.md)
- [Guia de implantação](docs/deployment.md) ([简体中文](docs/deployment.zh-CN.md)) · [Painel administrativo](docs/admin-panel.md) · [Segurança](docs/security.md)

## Changelog

Veja [CHANGELOG.md](CHANGELOG.md). Os pacotes mais recentes estão na [página de releases](https://github.com/weige0831/WGTemporaryEmail/releases).

## Licença

[MIT](LICENSE) — baseado em [Lm36/tempmail-server](https://github.com/Lm36/tempmail-server) e [Lm36/mailbucket](https://github.com/Lm36/mailbucket) (ambos MIT).
