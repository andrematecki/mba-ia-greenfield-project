---
kind: phase
name: phase-03-videos
sources_mtime:
  docs/project-plan.md: "2026-12-19T11:34:56-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-19T17:09:35-03:00"
  docs/decisions/technical-decisions-openapi-docs-nestjs.md: "2026-12-19T11:34:56-03:00"
  docs/phases/phase-01-configuracao-base/context.md: "2026-12-19T11:34:56-03:00"
  docs/phases/phase-02-auth/context.md: "2026-12-19T11:34:56-03:00"
  docs/phases/phase-02-auth-frontend/context.md: "2026-12-19T11:34:56-03:00"
  docs/phases/phase-03-videos/library-refs.md: "2026-12-19T17:10:37-03:00"
  .claude/skills/testing-guide-nestjs-project/SKILL.md: "2026-12-19T11:34:56-03:00"
---

# phase-03-videos — Context

## Scope

**Phase name:** Upload e Processamento de Vídeos

**Capabilities** (literal, `docs/project-plan.md`):

- Serviço de armazenamento de arquivos (vídeos e thumbnails)
- Serviço de processamento em segundo plano (filas)
- Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance
- Pré-cadastro automático do vídeo como rascunho ao iniciar o upload
- Processamento automático do vídeo após upload (extração de duração e metadados)
- Geração automática de thumbnail a partir de um frame do vídeo
- URL única por vídeo, sem conflito com outros vídeos
- Reprodução via streaming (sem necessidade de download completo)
- Download do vídeo pelo usuário

**Out of scope:** _Not specified._
**Deliverables:** upload de até 10GB funcional, processamento automático do vídeo, streaming funcionando, URLs únicas geradas.
**Affected subprojects:** _None named in the plan._
**Deferred subprojects:** _None._
**Sequencing notes:** > Depende de: Fase 01, Fase 02

**Neighbors (for boundary detection only):**

- **Phase 02:** Cadastro, Login e Gerenciamento de Conta — "> Depende de: Fase 01"
- **Phase 04:** Gerenciamento de Vídeos e Canal — "> Depende de: Fase 02, Fase 03"

## Decisions Index

| Ref | Source | Scope | Topic | Status | Decision | Libraries | Renders in |
|-----|--------|-------|-------|--------|----------|-----------|------------|
| phase-03-videos/TD-01 | phase | Backend | Tecnologia da Fila de Processamento | decided | A (BullMQ + Redis-compatível via @nestjs/bullmq) | @nestjs/bullmq, bullmq | — |
|     └─ Last revision: 2026-12-19 — Imagem do serviço de fila fixada em `valkey/valkey:9.2-alpine` (tag de minor fixa; Valk… | | | | | | | |
| phase-03-videos/TD-02 | phase | Cross-layer | Estratégia de Upload de Arquivos de até 10GB | decided | A (S3 Multipart Upload com URLs pré-assinadas por parte) | — | — |
| phase-03-videos/TD-03 | phase | Cross-layer | Limites e Políticas do Upload (tamanho, partes, expiração…) | decided | A (Tamanho de parte fixo do servidor + validação declarada e verificada) | — | — |
|     └─ Last revision: 2026-12-19 — Formatos aceitos (lista fechada): MP4 (vídeo H.264 + áudio AAC) e WebM (vídeo VP8/VP9 +… | | | | | | | |
| phase-03-videos/TD-04 | phase | Backend | Gatilho de Fim de Upload e Publicação do Job (DB ↔ fila) | decided | A (Endpoint explícito de conclusão + enqueue após commit com jobId determinístico) | — | — |
| phase-03-videos/TD-05 | phase | Repo-wide | Forma de Execução do Worker de Vídeo | decided | A (Mesmo codebase nestjs-project/, segundo entrypoint, container video-worker) | — | — |
| phase-03-videos/TD-06 | phase | Backend | Invocação do FFmpeg/ffprobe e Acesso ao Arquivo de Origem | decided | A (ffprobe/ffmpeg via child_process.spawn lendo de URL pré-assinada) | — | — |
| phase-03-videos/TD-07 | phase | Backend | Política de Seleção do Frame da Thumbnail | decided | B (Filtro thumbnail do FFmpeg a partir de offset) | — | — |
| phase-03-videos/TD-08 | phase | Backend | Ciclo de Status do Vídeo e Tratamento de Falhas | decided | A (status de processamento draft → processing → ready \| failed + failure_reason) | — | — |
|     └─ Last revision: 2026-12-19 — Confirmado via context7 (minio/minio docs/config): o MinIO expira uploads multipart inc… | | | | | | | |
| phase-03-videos/TD-09 | phase | Cross-layer | Estratégia de Identificador da URL Única | decided | B (Código público curto aleatório base64url de 11 chars, UNIQUE) | — | — |
| phase-03-videos/TD-10 | phase | Cross-layer | Entrega de Streaming e Download | decided | A (302 para URL GET pré-assinada de curta duração) | — | — |
| phase-03-videos/TD-11 | phase | Backend | Cliente S3 no Node | decided | A (AWS SDK v3) | @aws-sdk/client-s3, @aws-sdk/s3-request-presigner | — |
|     └─ Last revision: 2026-12-19 — `S3Client` configurado com `requestChecksumCalculation: 'WHEN_REQUIRED'` e `responseChe… | | | | | | | |
| phase-03-videos/TD-12 | phase | Backend | Organização de Buckets e Chaves no Object Storage | decided | A (Um bucket, prefixo por vídeo com a PK interna) | — | — |
| phase-03-videos/TD-13 | phase | Cross-layer | Endpoint Público vs Interno para Assinatura de URLs Pré-ass… | decided | A (S3_ENDPOINT interno + S3_PUBLIC_ENDPOINT) | — | — |
| phase-03-videos/TD-14 | phase | Repo-wide | Imagem do MinIO e Provisionamento do Bucket no Compose | decided | B (chainguard/minio + minio-client, pin por digest + serviço init mc) | — | — |
|     └─ Last revision: 2026-12-19 — **Nota no `CLAUDE.md` reescrita para a Opção B:** a nota de "limitação conhecida" do… | | | | | | | |
| phase-03-videos/TD-15 | phase | Backend | Estratégia de Testes com Infra Real (storage, fila, worker) | decided | A (Serviços do Compose + isolamento lógico + processor in-process nos testes) | — | — |
|     └─ Last revision: 2026-12-19 — Atualização do guia de testes como entregável do `plan-build`: além de `references/exte… | | | | | | | |

_Source files:_

- phase-03-videos — `docs/decisions/technical-decisions-phase-03-videos.md` (scope_type: phase, related_phases: [3])

## Capability Coverage

| Capability (from project-plan.md) | Covered by |
|-----------------------------------|------------|
| Serviço de armazenamento de arquivos (vídeos e thumbnails) | phase-03-videos/TD-11, phase-03-videos/TD-12, phase-03-videos/TD-14, phase-03-videos/TD-15 |
| Serviço de processamento em segundo plano (filas) | phase-03-videos/TD-01, phase-03-videos/TD-05, phase-03-videos/TD-15 |
| Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance | phase-03-videos/TD-02, phase-03-videos/TD-03, phase-03-videos/TD-13 |
| Pré-cadastro automático do vídeo como rascunho ao iniciar o upload | phase-03-videos/TD-02, phase-03-videos/TD-08 |
| Processamento automático do vídeo após upload (extração de duração e metadados) | phase-03-videos/TD-04, phase-03-videos/TD-05, phase-03-videos/TD-06, phase-03-videos/TD-08, phase-03-videos/TD-15 |
| Geração automática de thumbnail a partir de um frame do vídeo | phase-03-videos/TD-05, phase-03-videos/TD-06, phase-03-videos/TD-07, phase-03-videos/TD-08, phase-03-videos/TD-15 |
| URL única por vídeo, sem conflito com outros vídeos | phase-03-videos/TD-09 |
| Reprodução via streaming (sem necessidade de download completo) | phase-03-videos/TD-10, phase-03-videos/TD-13 |
| Download do vídeo pelo usuário | phase-03-videos/TD-10, phase-03-videos/TD-13 |

## Decisions Detail

### phase-03-videos/TD-01

**Recommendation:** É a única opção com integração oficial no NestJS 11 e que já é o padrão prescrito pela skill do projeto. Cobre retry, deduplicação e eventos de falha sem código de infraestrutura próprio, e entrega um serviço de fila distinto no Compose. A perda de atomicidade com o Postgres, que é a vantagem real do pg-boss, é resolvida de forma barata em TD-04 com `jobId` determinístico. Entre Redis 8 e Valkey 8, ambos são compatíveis com o BullMQ; a imagem é fixada no `plan-resolve`.
**Libraries:** `@nestjs/bullmq`, `bullmq`

**Revisions:**

- 2026-12-19 — Imagem do serviço de fila fixada em `valkey/valkey:9.2-alpine` (tag de minor fixa; Valkey 9 é a linha atual, não 8 como previsto na recomendação), iniciada com `--maxmemory-policy noeviction` — requisito obrigatório do BullMQ, que também aceita Redis ≥ 6.2 ou servidores compatíveis (confirmado via context7, docs.bullmq.io). _Rationale:_ OQ-16 — licença BSD e mesma família do ElastiCache Valkey; resolve a escolha que a recomendação deixou para o `plan-resolve`.

### phase-03-videos/TD-02

**Recommendation:** É a única opção em que a API não toca nos bytes, o que atende de forma direta o critério "sem segurar a API durante o envio". O protocolo é o mesmo do S3 real que substitui o MinIO em produção, e a retomada exigida pelo project-plan vem de `ListParts`, sem servidor de estado adicional. O custo de orquestração no cliente fica para a fase de UI, e o Uppy (plugin `AwsS3`) já implementa esse lado se a Fase 04/05 quiser.
**Libraries:** —

### phase-03-videos/TD-03

**Recommendation:** Um único valor de parte controlado pelo servidor simplifica o contrato e os testes. A dupla checagem (declarado no início, `HeadObject` no fim) fecha o limite de 10GB sem depender do cliente. Os valores exatos (`UPLOAD_MAX_BYTES`, `UPLOAD_PART_SIZE_BYTES`, `UPLOAD_URL_TTL_SECONDS`) ficam em env com validação Joi.
**Libraries:** —

**Revisions:**

- 2026-12-19 — Formatos aceitos (lista fechada): MP4 (vídeo H.264 + áudio AAC) e WebM (vídeo VP8/VP9 + áudio Opus/Vorbis). Validação em dois pontos: (1) no pré-cadastro, o MIME/extensão declarados fora da lista são rejeitados de forma síncrona (4xx, código de domínio no envelope de phase-02-auth/TD-07); (2) no worker, o ffprobe confirma container e codecs reais — divergência grava `failed` + `failure_reason` (TD-08). _Rationale:_ AMB-6 — fecha a lista exemplificativa da resolução de AMB-5 e define onde a regra é aplicada.

### phase-03-videos/TD-04

**Recommendation:** Mantém o fluxo síncrono, portável e testável, e o `jobId = videoId` do BullMQ torna o reenvio idempotente. O risco residual (crash entre commit e enqueue) é estreito e recuperável chamando o endpoint de novo. O outbox (B) é a evolução natural se surgirem mais eventos de domínio nas próximas fases, mas é desproporcional para o primeiro job. A opção C é descartada pela divergência MinIO ↔ S3.
**Libraries:** —

### phase-03-videos/TD-05

**Recommendation:** Atende o C4 com container dedicado e mantém um único codebase e uma única DoD, evitando a decisão de monorepo (`packages/*`) que a Opção B forçaria. O isolamento de CPU vem do container separado, não de um repositório separado.
**Libraries:** —

### phase-03-videos/TD-06

**Recommendation:** A fase só exige metadados e um frame, sem transcodificar, e ler por Range evita mover 10GB por job. `spawn` sem shell com argumentos fixos é suficiente, seguro e dispensa uma lib sem manutenção. Se uma fase futura exigir transcodificação (HLS/DASH), a Opção B vira o caminho natural.
**Libraries:** —

### phase-03-videos/TD-07

**Recommendation:** Custo marginal pequeno sobre A e qualidade visivelmente melhor, e o resultado continua reprodutível para testes. Formato JPEG com largura de 1280 px e aspecto preservado. Os valores (offset, N) ficam como constantes do worker.
**Libraries:** —

### phase-03-videos/TD-08

**Recommendation:** com o enum nomeado como status de **processamento** (não de publicação) para que a Fase 04 adicione visibilidade em coluna própria. Também na recomendação: falha final grava `failed` + `failure_reason` e mantém o original no storage, permitindo reprocessamento futuro. Reprocessamento manual fica fora do escopo. **Upload abandonado** (o cliente desiste antes de chamar o endpoint de conclusão de TD-04) deixa dois resíduos, tratados assim:
- **Partes órfãs no storage** (multipart iniciado e nunca completado): não viram objeto visível, mas ocupam espaço (e no AWS S3 são cobradas). Em dev/teste, o MinIO expira uploads multipart parados por conta própria; o comportamento e o prazo padrão são confirmados via context7 no `plan-resolve`. **Em produção (AWS S3) isso não é automático:** o bucket precisa de uma regra de lifecycle `AbortIncompleteMultipartUpload` (ex.: após 1 dia). Essa diferença dev ↔ prod é registrada como requisito de deploy, sem código nesta fase.
- **Vídeo preso em `draft` no banco**: sem limpeza nesta fase; registrado como dívida conhecida para uma fase futura (ex.: job periódico que aborta o multipart e descarta rascunhos antigos).
**Libraries:** —

**Revisions:**

- 2026-12-19 — Confirmado via context7 (minio/minio docs/config): o MinIO expira uploads multipart incompletos por padrão após 24h (`MINIO_API_STALE_UPLOADS_EXPIRY`, default `24h`), com limpeza a cada 6h (`MINIO_API_STALE_UPLOADS_CLEANUP_INTERVAL`, default `6h`). O padrão é mantido; nada é configurado no compose. Em produção (AWS S3) segue valendo a regra de lifecycle `AbortIncompleteMultipartUpload` como requisito de deploy. _Rationale:_ OQ-19 — confirmação prevista na recomendação; vale para qualquer distribuição do MinIO escolhida em TD-14.

### phase-03-videos/TD-09

**Recommendation:** Atende "curta" e "nunca conflite" com garantia no banco (índice único), mantém a PK interna desacoplada da URL pública e não adiciona dependência. Gerar o código no pré-cadastro (TD-02) deixa a URL conhecida desde o início do upload.
**Libraries:** —

### phase-03-videos/TD-10

**Recommendation:** Entrega streaming com Range/206 e download pelo próprio storage, segue o C4 e não onera a API, além de manter o bucket privado, o que preserva espaço para a visibilidade da Fase 04. HLS/DASH (bitrate adaptativo) não está nas capabilities da fase e fica fora.
**Libraries:** —

### phase-03-videos/TD-11

**Recommendation:** É o cliente do ambiente-alvo de produção, cobre todas as operações exigidas por TD-02, TD-04, TD-06 e TD-10, e não depende do futuro incerto do ecossistema MinIO community. As versões e o ajuste de checksum são confirmados via context7 no `plan-resolve`.
**Libraries:** `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`

**Revisions:**

- 2026-12-19 — `S3Client` configurado com `requestChecksumCalculation: 'WHEN_REQUIRED'` e `responseChecksumValidation: 'WHEN_REQUIRED'`. Desde a v3.729.0 o padrão é `WHEN_SUPPORTED` (CRC32 automático), que serviços S3-compatíveis podem não aceitar e que pode acrescentar parâmetros de checksum às URLs pré-assinadas das partes que o navegador não consegue satisfazer (confirmado via context7, aws-sdk-js-v3 supplemental-docs). Versões: `@aws-sdk/client-s3` e `@aws-sdk/s3-request-presigner` `^3.1194.0` (mesma versão nos dois). _Rationale:_ OQ-18 — compatibilidade com MinIO e com o cliente do navegador; os testes de integração (TD-15) cobrem o fluxo de partes.

### phase-03-videos/TD-12

**Recommendation:** É a forma mais simples que atende a fase, mantém o bucket privado (coerente com TD-10) e deixa a porta aberta para lifecycle por prefixo quando houver necessidade de custo. As chaves gravadas no banco são relativas ao bucket, não URLs.
**Libraries:** —

### phase-03-videos/TD-13

**Recommendation:** É a única que funciona com `docker compose up` sem configuração manual no host e que mantém a mesma forma em produção. As chaves `S3_ENDPOINT`/`S3_PUBLIC_ENDPOINT` (mais `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_BUCKET`, `S3_FORCE_PATH_STYLE`) formam o contrato canônico de env entre Joi, `.env.example` e `compose.yaml`.
**Libraries:** —

### phase-03-videos/TD-14

**Recommendation:** É uma escolha deliberada para **dev/teste local**, onde o risco de CVE é baixo e a reprodutibilidade importa mais, e isso deve ficar registrado no `CLAUDE.md` como limitação conhecida. A troca para uma imagem mantida (Opção B) fica isolada no `compose.yaml`, e em produção o alvo é o S3. A tag exata é fixada no `plan-resolve`.
**Libraries:** —

**Revisions:**

- 2026-12-19 — **Opção A deixou de ser viável:** em 2026-12-19 nenhuma tag `minio/minio` nem `minio/mc` (nem `RELEASE.*`, nem `latest`) pode ser baixada do Docker Hub ou do quay.io (`docker manifest inspect` falha; a API do Docker Hub retorna 404 para o repositório). `cgr.dev/chainguard/minio:latest` e `cgr.dev/chainguard/minio-client:latest` respondem. A decisão não foi trocada aqui: a substituição pela Opção B (com pin por digest, já que a Chainguard só garante `latest` gratuita) será feita via `/decide`. _Rationale:_ OQ-17 — premissa da opção escolhida invalidada pelo registry; OQ-17 permanece aberta até a substituição.
- 2026-12-19 — **Decisão trocada de A para B:** `cgr.dev/chainguard/minio@sha256:e4d7e793dd1057d6b5c1157100022f00b3f78ca562aded06e88a6c32f75cb9a6` e `cgr.dev/chainguard/minio-client@sha256:539c8423e32b186cacfb5d02730337a8ad1aa1b2af32db23bbbc5b68d4692a78` (digests de `latest` em 2026-12-19). O arranjo do serviço init continua o mesmo. O digest é atualizado de forma deliberada, nunca por `latest` flutuante. _Rationale:_ a Opção A ficou inviável (revisão anterior). Fecha a OQ-17.
- 2026-12-19 — **Nota no `CLAUDE.md` reescrita para a Opção B:** a nota de "limitação conhecida" do Recommendation (imagem oficial congelada, risco de CVE) deixa de valer. O `CLAUDE.md` registra que a imagem do MinIO e a do cliente do serviço init são de terceiro (Chainguard: `cgr.dev/chainguard/minio` e `cgr.dev/chainguard/minio-client`), fixadas por digest no `compose.yaml`, e como atualizar o digest (`docker buildx imagetools inspect cgr.dev/chainguard/<imagem>:latest`, trocar o `@sha256:` no `compose.yaml`, subir o Compose e rodar a suíte). _Rationale:_ IC-2 — o Recommendation ainda justificava a Opção A; o `/plan-build` consome essa prosa ao pé da letra.

### phase-03-videos/TD-15

**Recommendation:** É a evolução direta do padrão já adotado para o Postgres (serviços do Compose, banco compartilhado, `--runInBand`) e cumpre "infra real" sem Docker-in-Docker. O isolamento por bucket e prefixo de fila próprios resolve o risco do worker de dev consumir jobs de teste. O `plan-build` deve incluir a atualização de `external-systems.md` (storage real em vez de filesystem local) como entregável.
**Libraries:** —

**Revisions:**

- 2026-12-19 — Endpoint público no ambiente de teste: os testes rodam dentro do container `nestjs-api`, onde `localhost:9000` não alcança o MinIO; no ambiente de teste `S3_PUBLIC_ENDPOINT` = `S3_ENDPOINT` = `http://minio:9000` (nome do serviço do Compose), e os testes seguem as URLs pré-assinadas de verdade (PUT das partes, GET do 302). O dev mantém `localhost:9000` para o navegador (TD-13). _Rationale:_ ponto levantado pelo usuário no `plan-resolve` — URL assinada para o host não é alcançável de dentro do container.
- 2026-12-19 — Mecanismo de env de teste: hoje o Jest usa `setupFiles: ["dotenv/config"]` (package.json e test/jest-e2e.json) e carrega o mesmo `.env` do dev. Um setup próprio (ex.: `test/setup-env.ts`) carrega o `.env` e em seguida o `.env.test` com override, e substitui `dotenv/config` nas duas configs do Jest. O `.env.test` é versionado e contém só os overrides de teste (`S3_BUCKET`, `S3_PUBLIC_ENDPOINT`, prefixo da fila BullMQ, demais que o plano exigir); o bucket de teste é provisionado pelo mesmo serviço init de TD-14. _Rationale:_ ponto levantado pelo usuário no `plan-resolve` — sem env de teste, o isolamento por bucket/prefixo da recomendação não tem como acontecer.
- 2026-12-19 — Atualização do guia de testes como entregável do `plan-build`: além de `references/external-systems.md` (já previsto), o plano deve corrigir em `.claude/skills/testing-guide-nestjs-project/` a linha "Service with side-effect dep (email, storage) → … or local adapter" (`SKILL.md:70`), `artifacts/services.md:23` e `:168` e a seção "Object Storage — Local Filesystem" de `references/external-systems.md`, trocando para MinIO real com isolamento por bucket/prefixo. _Rationale:_ ponto levantado pelo usuário no `plan-resolve` — o guia contradiz TD-15 e é herdado pelo `context.md` (`## Testing Requirements`).

## Inherited Decisions Detail

### phase-01-configuracao-base/TD-01

**Recommendation:** Option A (@nestjs/config) — Official, core-team-maintained, guaranteed NestJS 11 compatibility. The `registerAs()` factory pattern solves the TypeORM CLI sharing problem: the factory function can be imported as a plain function by `data-source.ts` while also serving as a DI injection token inside NestJS. Building a custom module recreates solved functionality; third-party packages carry maintenance risk.

**Libraries:** `@nestjs/config@^4.x`

### phase-01-configuracao-base/TD-02

**Recommendation:** Option A (Joi) — First-class integration with `@nestjs/config` via `validationSchema`, requiring zero custom wiring. Handles string-to-number coercion natively. Using a different tool for env validation vs. request validation is reasonable — env config is validated once at startup, DTOs are validated per-request. Zod is elegant but adds a third validation paradigm to the project.

**Libraries:** `joi@^17.x`

### phase-01-configuracao-base/TD-03

**Recommendation:** Option B (Namespaced/grouped with registerAs) — The project roadmap explicitly calls for auth, email, and storage in upcoming phases. Namespaced configs provide clear file boundaries per domain, typed injection via `ConfigType<typeof databaseConfig>`, and natural scalability. The `registerAs()` factory is dual-purpose: DI token inside NestJS and plain importable function for `data-source.ts`. Initial files for Phase 01: `src/config/database.config.ts`, `src/config/app.config.ts`.

**Libraries:** —

### phase-01-configuracao-base/TD-04

**Recommendation:** Option A (Shared registerAs factory) — Natural outcome of choosing `@nestjs/config` with `registerAs`. The factory is already callable by design. `data-source.ts` imports it, calls `dotenv.config()`, then calls the factory. Zero duplication, minimal code, no extra abstraction.

**Libraries:** `dotenv` (transitive via `@nestjs/config`)

### phase-02-auth/TD-01

**Recommendation:** Argon2id — For a greenfield project in 2026, Argon2id is the OWASP-recommended choice. The native build dependency is a one-time Docker setup cost. The project has no legacy constraints favoring bcrypt. OWASP minimum: 19MiB memory, 2 iterations.

**Libraries:** `argon2@^0.41.x`

### phase-02-auth/TD-02

**Recommendation:** Option A (@nestjs/passport) — The project plan includes only email/password auth for now, but the plugin architecture costs little and future phases may add social login. Aligns with official NestJS docs, making onboarding and maintenance easier.

**Note:** Decision deliberately diverged from the Recommendation during implementation — custom guards were preferred over `@nestjs/passport` to keep the dependency surface smaller; social login is not on the near-term roadmap, so the plugin-architecture benefit did not justify the extra abstraction layer.

**Libraries:** `@nestjs/jwt@^11.0.0`

### phase-02-auth/TD-03

**Recommendation:** Option A (Refresh Token Rotation) — Provides the strongest security model with automatic theft detection. The DB write overhead is acceptable for a video platform (auth refresh is infrequent vs. video operations). PostgreSQL is already in the stack, so no new infrastructure needed. Race conditions can be mitigated with a short grace period for the old token.

**Libraries:** —

### phase-02-auth/TD-04

**Recommendation:** Option B (Random Opaque Tokens in DB) — Revocability is important: when a user requests a new password reset, previous tokens should be invalidated. The DB table is trivial to implement, and the tokens table can also serve future needs (e.g., API keys). Keeps email tokens decoupled from the JWT auth system.

**Libraries:** —

### phase-02-auth/TD-05

**Recommendation:** Option A (@nestjs-modules/mailer) — Best NestJS integration with minimal boilerplate. Supports SMTP (matching the architecture diagram), works with MailHog/Mailpit for local development without external dependencies, and scales to any SMTP provider in production. Template engine support (Handlebars) simplifies email formatting. No vendor lock-in.

**Libraries:** `@nestjs-modules/mailer@^2.x`, `handlebars@^4.x`

### phase-02-auth/TD-06

**Recommendation:** Option A (class-validator + class-transformer) — This is a backend-only project (no shared schemas with frontend), so Zod's single-source-of-truth advantage is less impactful. class-validator is the documented NestJS approach, and the project already uses decorators extensively (TypeORM entities, NestJS DI). Fewer integration surprises with NestJS 11.

**Libraries:** `class-validator@^0.14.x`, `class-transformer@^0.5.x`

### phase-02-auth/TD-07

**Recommendation:** Option A (Custom Domain Exception Filter) — Provides machine-readable error codes that the Next.js frontend can switch on, without the overhead of RFC 9457's URI-based type system. The project is single-consumer (first-party frontend), so a simple `{ statusCode, error, message }` format with domain codes balances clarity and simplicity. The custom filter cost is low — two small files.

**Libraries:** —

### phase-02-auth/TD-08

**Recommendation:** Option A (@nestjs/throttler) — Native NestJS integration is decisive: the guard system allows scoping rate limiting to `AuthModule` only via module-level `APP_GUARD`, with `@SkipThrottle()` for exemptions. The project is single-instance with no distributed requirements, so in-memory storage is sufficient. Using express-rate-limit would bypass NestJS's DI and guard lifecycle for no clear benefit.

**Libraries:** `@nestjs/throttler@^6.x`

### phase-02-auth/TD-09

**Recommendation:** Option B (Opaque) — Since DB lookup is mandatory (TD-03), JWT signature adds no security value. Opaque tokens are shorter, leak no data, and are simpler to generate.

**Note:** Decision deliberately diverged from the Recommendation — JWT was kept to reuse the access-token signing/verification infrastructure (`@nestjs/jwt`), trading token size and base64-readability for a single token format across the codebase.

**Libraries:** `@nestjs/jwt@^11.0.0`

### phase-02-auth/TD-10

**Recommendation:** Option A — The platform is a video sharing service with URL-based channel handles. A strict `[a-z0-9_]` allowlist is the simplest and most portable choice: no extra dependencies, no edge cases around hyphen positioning, and the `user_<random>` fallback provides a valid handle even for extreme email prefixes. Hyphens can always be added in a future iteration if user feedback justifies it.

**Libraries:** —

### phase-02-auth-frontend/TD-01

**Recommendation:** Three reasons. (1) **Architectural fit.** The strict-BFF model in `next-frontend-config-base/TD-03` already nominates the Route Handler as the only NestJS caller; cookie-based sessions are the natural match, and Auth.js's framework adds layers between the BFF and the cookie that buy nothing because the backend is the auth authority — Auth.js's value (DB adapters, OAuth providers, magic-link, `getServerSession` helpers) is mostly unused in this configuration. (2) **Smaller blast radius.** A ~50-LOC session helper is grep-friendly, debuggable, and test-friendly via the existing MSW+BFF integration test pattern; a misconfigured Auth.js callback is a longer fault-isolation loop. (3) **Compatibility with Next.js 16 / React 19.** Built-in `next/headers` `cookies()` is the canonical primitive both runtimes already use; Auth.js v5 versions track Next.js majors with a lag, adding compatibility risk that Option A does not have. Option C is rejected as unsafe (`localStorage` for refresh tokens) and architecturally regressive (loses RSC personalization).
**Libraries:** —

### phase-02-auth-frontend/TD-02

**Recommendation:** Three reasons. (1) **Defense in depth on the cookie content** — `httpOnly` blocks JS, encryption blocks accidental log/proxy inspection; the marginal cost is one ~3KB dep. (2) **Single cookie to manage** simplifies logout (one `session.destroy()` call) and avoids the orphan-cookie failure mode of Option A. (3) **Room to carry minimal user metadata** (`userId`, `email`, `channelSlug`) lets `app/layout.tsx` RSC render the authenticated chrome (avatar, channel name) without a per-render `/auth/me` round-trip — Phase 04+ gains compound here. Option A is a viable downgrade if the team rejects `iron-session` for any reason; the migration A→B (or B→A) is a one-Route-Handler refactor with no test changes downstream because the BFF interface is unchanged. Option C is rejected: it solves a problem (server-side revocation) the project does not have at the cost of infrastructure the project does not own.
**Libraries:** iron-session

### phase-02-auth-frontend/TD-03

**Recommendation:** The single-flight detail is non-trivial and goes in the helper from day one — tested by MSW with a "two concurrent intercepted upstream calls; one refresh expected" assertion. Option B's client-driven pattern is rejected because it doesn't replace Option A (RSC still needs server-side refresh) — adopting B means doing both. Option C's pre-emptive timer is rejected because the failure modes (multiple tabs, sleep/wake) outweigh the latency saving and force a `"use client"` shell near the root.
**Libraries:** —

### phase-02-auth-frontend/TD-04

**Recommendation:** Three reasons. (1) **Decoupled from TD-05** — works with Route Handlers OR Server Actions; the form code does not change if TD-05 is revisited later. (2) **Aligned with shadcn's canonical form primitive** — the project already commits to `radix-nova` shadcn (`components.json`); `npx shadcn@latest add form` produces react-hook-form wrappers; choosing react-hook-form means using the supported primitive instead of hand-rolling around it. (3) **Zod-first developer ergonomics match the rest of the FE foundation** — `next-frontend-config-base/TD-01` chose Zod 4 for env; the same schemas-as-source-of-truth pattern carries to forms with zero new validator paradigm. Option B is rejected for impedance with shadcn's primitive and for over-investing in progressive-enhancement that the strict-BFF model does not require. Option C is rejected for the per-field boilerplate and the loss of client-side feedback on a project that values quick, type-safe form iteration.
**Libraries:** react-hook-form, @hookform/resolvers

### phase-02-auth-frontend/TD-05

**Recommendation:** Three reasons. (1) **Strict-BFF alignment.** `next-frontend-config-base/TD-03` named Route Handlers as the BFF surface; Option A keeps every mutation visible under `app/api/**`. (2) **Test scaffold already exists** — `next-frontend/CLAUDE.md` § Testing and `next-frontend-msw-foundation` were authored for Route-Handlers-as-functions; Option A reuses them with zero invention. (3) **Single mutation surface** — Phase 02 sets the precedent for Phases 03–07; uniformity beats per-mutation idiom-picking when the cost of inconsistency compounds (Option C). Option B has real ergonomic appeal for the simplest forms but fragments the BFF surface and forces test-pattern reinvention; if the team later wants progressive enhancement for specific forms, the migration A→B is per-form and doesn't require touching unrelated routes — A is the safer default and the cheaper baseline.
**Libraries:** —

### phase-02-auth-frontend/TD-06

**Recommendation:** Two reinforcing reasons. (1) **No first-render flicker, no round-trip** — the session is delivered in the same response as the page HTML; the Client Provider hydrates with the correct initial state; users never see "Login" briefly turn into their avatar. (2) **No new BFF endpoint** — the cookie is the source of truth, RSC reads it, the Provider broadcasts it; the BFF surface stays minimal. The `router.refresh()` requirement after mid-session mutations is a small price (one line in the relevant mutation handler) for the structural benefits. Option B is rejected for the double-read-and-flicker; Option C is dominated by Option B and rejected.
**Libraries:** —

### phase-02-auth-frontend/TD-07

**Recommendation:** Three reasons. (1) **First-paint-correct** — the user sees the right outcome on the first paint, no skeleton, no flicker. (2) **Single integration pattern across both flows** — confirmation is RSC-only; reset is RSC + Client form (TD-04, TD-05 patterns reused) — both share the "RSC owns the token, Client Component owns the input" split. (3) **Email-prefetch behavior** is solved at the backend's idempotent-confirmation level (a small note for `/plan-build` to confirm; not a separate TD). Option B's Route-Handler-as-link-target adds redirects for no clean gain. Option C is dominated.
**Libraries:** —

### openapi-docs-nestjs/TD-01

**Recommendation:** é a única opção que preserva as decisões anteriores (`class-validator` em TD-06 de phase-02-auth) sem re-platform; o CLI plugin com `classValidatorShim: true` aproveita os decoradores `class-validator` existentes para inferir schemas, mantendo o boilerplate baixo. Nestia tem mérito técnico real mas o custo de migração do stack de validação inviabiliza-a sem uma decisão upstream de supersede de TD-06. Manual authoring é descartado.
**Libraries:** @nestjs/swagger
**Revisions:**

- 2026-05-12 — Esclarece que o CLI plugin (`classValidatorShim: true`) cobre apenas inferência de schemas de DTOs a partir de `class-validator`; documentação de operações, respostas tipadas por status code, contratos de erro (alinhados ao envelope de phase-02-auth/TD-07) e exemplos exigem decoradores explícitos (`@ApiOperation`, `@ApiResponse`, `@ApiBody`, `@ApiParam`, `@ApiQuery`, `@ApiExtraModels`). _Rationale:_ openapi.json gerado pelo bootstrap atual está genérico — sem detalhes de parâmetros, schemas de retorno por status, nem contratos de erro — porque a base instalada se apoiou só na introspecção automática. Esta revisão fixa que enriquecimento via decoradores explícitos faz parte da Option A escolhida, não é trabalho fora do escopo do TD.

### openapi-docs-nestjs/TD-02

**Recommendation:** o custo marginal sobre Option A é apenas um npm script (~15 linhas) e o benefício é uma fundação correta para futura integração FE (codegen offline) sem perder a UI interativa que dev/QA usam. Option B sozinho pune a experiência de desenvolvimento em dev/local; Option A sozinho compromete o pipeline de codegen futuro. Combinar é dominante.
**Libraries:** —

### openapi-docs-nestjs/TD-03

**Recommendation:** alinha com a postura defensiva já estabelecida em phase 02 e não compromete consumidores legítimos (o `openapi.json` commitado em TD-02 cumpre o papel de "spec consultável fora da UI"). Re-abrir como Option A ou C é trivial no futuro se um caso de uso de API pública aparecer.
**Libraries:** —

## Inherited Conventions

- Backend config uses `@nestjs/config` with namespaced `registerAs(name, () => ({...}))` factories — one file per domain in `src/config/`. _(from phase 01)_
- Env variables are validated by a Joi schema in `src/config/env.validation.ts`, passed to `ConfigModule.forRoot({ validationSchema, validationOptions:... _(from phase 01)_
- Config is injected into modules via `ConfigType<typeof xxxConfig>` and `@Inject(xxxConfig.KEY)`; the same factory is importable as a plain function... _(from phase 01)_
- `data-source.ts` loads `.env` via `import 'dotenv/config'` at the top, then imports `databaseConfig` and calls it as a plain function. _(from phase 01)_
- Database connection parameters (host, port, etc.) are sourced from a single `databaseConfig` factory — never duplicated between `AppModule` and... _(from phase 01)_
- `TypeOrmModule.forRootAsync` is used (not `forRoot`), with `imports: [ConfigModule]`, `inject: [databaseConfig.KEY]`, `useFactory` returning options... _(from phase 01)_

## Inherited Deferred Capabilities

| Capability | Status | Origin phase | Rationale |
|-----------|--------|--------------|-----------|
| Telas de frontend | deferred | phase-01-configuracao-base | `next-frontend/` is not initialized in this phase; UI surfaces start in a later phase. |
| Telas de cadastro, login, confirmação de conta e recuperação de senha | deferred | phase-02-auth | `next-frontend/` is not initialized in this phase; UI surfaces start in a later phase. |
| "Confirmação de conta via e-mail com link de ativação" | deferred | phase-02-auth-frontend | deferred_to_next_phase — UI landing screen de-scoped 2026-05-14; FE confirmation flow (TD-07) picked up by a future phase. BE side unchanged in `phase-02-auth`. |
| "Logout" | deferred | phase-02-auth-frontend | deferred_to_next_phase — logout button lives inside authenticated chrome (typically Phase 04). Phase 02 still implements POST `/api/auth/logout` (BFF route handler + `session.destroy()`) so the contract is ready when the chrome lands. |
| "Recuperação de senha (destination screen / set-new-password)" | deferred | phase-02-auth-frontend | deferred_to_next_phase — `/forgot-password` ships this phase sending the e-mail; the reset-password destination screen is absent from Figma → link destination remains a 404 until a later phase delivers the screen via `/screen-inventory` extension run. Documented as a known gap. |
| "Telas de cadastro, login, confirmação de conta e recuperação de senha" | deferred | phase-02-auth-frontend | a tela de confirmação da conta não será implementada nesta fase corrente, será adiada — the umbrella bullet's full coverage requires the confirmação and reset-password destination screens; both are deferred per Non-UI rows above. The 3 ship-this-phase telas (signup, login, forgot-password) are inventoried and covered by their own verbs; the umbrella bullet itself is deferred to the phase that lands the missing screens. |

## UI Inventory

_No screen inventory — UI↔API sync deferred. Run /screen-inventory 03 and then rerun /plan-context 03 to activate UI checks._

## Non-UI / Deferred Capabilities

_None._

## Testing Requirements

### nestjs-project

| Artifact type | Required layers |
|---------------|-----------------|
| Entity (`*.entity.ts`) | Integration: constraints, defaults, `select: false` |
| Service with branching + DB | Unit: branch logic (mock repo) + Integration: DB contract |
| Service with DB only (no branching) | Integration: DB contract |
| Service with configured lib (JWT, cache) | Unit: real lib with test config |
| Service with side-effect dep (email, storage) | Integration: real capture service (Mailpit) or local adapter |
| Module with configured imports | Unit: compilation test |
| Controller | E2E only — do NOT write unit tests |
| DTO | E2E: one validation wiring test per endpoint |
| Guard (delegates to service for business logic) | E2E + Unit if complex internal logic |
| Guard (simple, delegates to Passport) | E2E only |
| Strategy (Passport) | E2E via guard |
| Pipe (custom transformation/validation) | Unit |
| Interceptor (response transform, logging) | Unit and/or E2E |
| Exception Filter | Unit + E2E |
| Middleware | E2E |

### Video Worker (form pending — phase-03-videos/TD-05)

_Deferred subproject — testing requirements will be defined when the testing-guide skill is created._
