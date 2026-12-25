---
kind: phase
name: phase-03-videos
test_specs_aware: true
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-19T17:10:43-03:00"
  docs/phases/phase-03-videos/library-refs.md: "2026-12-19T17:10:37-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-19T17:09:35-03:00"
  docs/decisions/technical-decisions-openapi-docs-nestjs.md: "2026-12-19T11:34:56-03:00"
---

# Phase 03 — Upload e Processamento de Vídeos

## Objective

Entregar o serviço de armazenamento de arquivos (vídeos e thumbnails) e o serviço de processamento em segundo plano (filas), permitindo o upload de vídeos de até 10GB sem impacto na performance, com pré-cadastro automático do vídeo como rascunho ao iniciar o upload, processamento automático após o upload (extração de duração e metadados), geração automática de thumbnail a partir de um frame do vídeo, URL única por vídeo sem conflito com outros vídeos, reprodução via streaming e download do vídeo pelo usuário.

---

## Step Implementations

### SI-03.1 — Infra: serviços de fila e object storage no Compose

**Description:** Sobe a fila (Valkey) e o object storage (MinIO + provisionamento de buckets) no `compose.yaml` e instala o FFmpeg na imagem de desenvolvimento — infraestrutura de que todos os SIs seguintes dependem.

**Technical actions:**

1. Adicionar o serviço `valkey` em `nestjs-project/compose.yaml` — imagem `valkey/valkey:9.2-alpine`, `command: ["valkey-server", "--maxmemory-policy", "noeviction"]` (obrigatório para o BullMQ), porta `6379`, healthcheck `valkey-cli ping` (per `phase-03-videos/TD-01`)
2. Adicionar o serviço `minio` — imagem `cgr.dev/chainguard/minio@sha256:e4d7e793dd1057d6b5c1157100022f00b3f78ca562aded06e88a6c32f75cb9a6`, `server /data --console-address :9001`, portas `9000`/`9001`, volume nomeado para `/data`, `MINIO_ROOT_USER`/`MINIO_ROOT_PASSWORD`, healthcheck em `/minio/health/live` usando um binário presente na imagem Chainguard (não assumir `curl`); sem configurar `MINIO_API_STALE_UPLOADS_*` — o padrão de 24h é mantido (per `phase-03-videos/TD-14`, `phase-03-videos/TD-08`)
3. Adicionar o serviço one-shot `minio-init` — imagem `cgr.dev/chainguard/minio-client@sha256:539c8423e32b186cacfb5d02730337a8ad1aa1b2af32db23bbbc5b68d4692a78`, `depends_on: minio: service_healthy`; executa `mc alias set`, `mc mb --ignore-existing` para o bucket de dev (`streamtube`) e o de teste (`streamtube-test`), mantém os dois privados (sem política anônima) e configura CORS que exponha o header `ETag` às respostas `PUT` do navegador (confirmar via context7 o mecanismo suportado pela distribuição — config de CORS do bucket ou do servidor) (per `phase-03-videos/TD-14`, `phase-03-videos/TD-12`, `phase-03-videos/TD-15`). `nestjs-api` passa a depender de `valkey: service_healthy` e `minio-init: service_completed_successfully`
4. Instalar `ffmpeg` (que traz `ffprobe`) em `nestjs-project/Dockerfile.dev` via `apt` — a mesma imagem serve ao `nestjs-api` (onde o processor roda in-process nos testes) e ao futuro `video-worker` (per `phase-03-videos/TD-06`, `phase-03-videos/TD-15`, `phase-03-videos/TD-05`)
5. Atualizar `nestjs-project/CLAUDE.md` — lista de serviços (`valkey`, `minio`, `minio-init`), verificações de prontidão (`valkey-cli ping`, health do MinIO, saída 0 do `minio-init`) e a nota de que as imagens do MinIO e do cliente do serviço init são de terceiro (Chainguard), fixadas por digest no `compose.yaml`, com o procedimento de atualização: `docker buildx imagetools inspect cgr.dev/chainguard/<imagem>:latest`, trocar o `@sha256:` no `compose.yaml`, subir o Compose e rodar a suíte (per `phase-03-videos/TD-14`)

**Tests:** _(empty — Infra)_

**Dependencies:** none

**Acceptance criteria:**

- `docker compose up -d` deixa `valkey` e `minio` com status `healthy` e `minio-init` encerrado com código 0
- `docker compose exec valkey valkey-cli CONFIG GET maxmemory-policy` retorna `noeviction`
- Os buckets `streamtube` e `streamtube-test` existem após o `minio-init`; rodar `docker compose up -d` de novo não falha (provisionamento idempotente)
- `GET http://localhost:9000/streamtube/<qualquer-chave>` sem assinatura retorna `403` (bucket privado)
- `docker compose exec nestjs-api ffprobe -version` e `ffmpeg -version` saem com código 0
- O `compose.yaml` referencia as duas imagens Chainguard por `@sha256:` e nenhuma por tag flutuante

---

### SI-03.2 — Configurar namespaces `storage`, `upload` e `queue` + env de teste

**Description:** Materializa o contrato canônico de env da fase (Joi + `registerAs`) e cria o mecanismo de env de teste que isola bucket e prefixo de fila dos testes.

**Technical actions:**

1. Criar `src/config/storage.config.ts`, `src/config/upload.config.ts` e `src/config/queue.config.ts` com `registerAs('storage' | 'upload' | 'queue', ...)`, mapeando as variáveis da tabela `### Data Model → Environment contract`; `S3_FORCE_PATH_STYLE` convertido para `boolean` (per `phase-03-videos/TD-13`, `phase-01-configuracao-base/TD-03`)
2. Estender `src/config/env.validation.ts` — `S3_ENDPOINT`/`S3_PUBLIC_ENDPOINT` URI obrigatórios; `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_BUCKET` obrigatórios; `S3_FORCE_PATH_STYLE` `'true' | 'false'`; `UPLOAD_MAX_BYTES` inteiro positivo com default `10737418240` (10 GiB); `UPLOAD_PART_SIZE_BYTES` inteiro `≥ 5242880` (mínimo do multipart S3); `UPLOAD_URL_TTL_SECONDS` inteiro positivo; `VIDEO_URL_TTL_SECONDS` inteiro positivo com default `300`; `QUEUE_HOST` default `valkey`, `QUEUE_PORT` porta default `6379`, `QUEUE_PREFIX` string não vazia (per `phase-03-videos/TD-03`, `phase-03-videos/TD-13`, `phase-01-configuracao-base/TD-02`)
3. Adicionar `storageConfig`, `uploadConfig` e `queueConfig` ao `load` do `ConfigModule.forRoot` em `src/app.module.ts`; acrescentar as chaves a `.env.example` e `.env` com valores de dev (`S3_ENDPOINT=http://minio:9000`, `S3_PUBLIC_ENDPOINT=http://localhost:9000`, `S3_BUCKET=streamtube`, `S3_FORCE_PATH_STYLE=true`, credenciais do `minio`, `QUEUE_HOST=valkey`) e espelhar o que o Compose precisar (per `phase-03-videos/TD-13`)
4. Criar `.env.test` versionado só com overrides de teste (`S3_BUCKET=streamtube-test`, `S3_PUBLIC_ENDPOINT=http://minio:9000`, `QUEUE_PREFIX` próprio de teste, `VIDEO_URL_TTL_SECONDS=2`) e `test/setup-env.ts`, que carrega `.env` e em seguida `.env.test` com `override: true`; trocar `setupFiles: ["dotenv/config"]` por esse setup no `jest` do `package.json` (`<rootDir>/../test/setup-env.ts`) e em `test/jest-e2e.json` (per `phase-03-videos/TD-15`)
5. Atualizar a seção "Jest Configuration" de `nestjs-project/CLAUDE.md` — `setupFiles` agora aponta para `test/setup-env.ts` (`.env` + `.env.test` com override), e por que o bucket/prefixo de teste não pode vir do `.env` (per `phase-03-videos/TD-15`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `envValidationSchema` | Integration: novas regras (obrigatórios ausentes, `UPLOAD_PART_SIZE_BYTES` abaixo de 5 MiB, defaults de `UPLOAD_MAX_BYTES`/`QUEUE_*`) | `src/config/env.validation.integration-spec.ts` |
| `test/setup-env.ts` | Integration: dentro do processo Jest os overrides de `.env.test` prevalecem sobre `.env` | `src/config/test-env.integration-spec.ts` |

**Dependencies:** SI-03.1 — os valores de dev/teste apontam para os serviços `minio`/`valkey` e para o bucket de teste provisionados lá.

**Acceptance criteria:**

- A aplicação não sobe com `S3_BUCKET` ausente: a validação do Joi falha citando `S3_BUCKET`
- `UPLOAD_PART_SIZE_BYTES=1048576` é rejeitado na inicialização; `UPLOAD_MAX_BYTES` ausente resolve para `10737418240`
- Dentro do processo Jest (unit/integration e e2e), `S3_BUCKET` resolve para `streamtube-test`, `S3_PUBLIC_ENDPOINT` para `http://minio:9000` e `QUEUE_PREFIX` para o prefixo de teste; `VIDEO_URL_TTL_SECONDS` resolve para `2`
- Fora do Jest (`npm run start:dev`), as mesmas variáveis resolvem para os valores de dev do `.env`
- `ConfigType<typeof storageConfig>` expõe `forcePathStyle` como `boolean`, não string

---

### SI-03.3 — Criar `StorageModule` (cliente S3 interno + público)

**Description:** Encapsula todo acesso ao object storage num módulo próprio, com dois clients (assinatura interna e pública) e as operações de multipart, consulta, escrita e URLs pré-assinadas que upload, worker e entrega consomem.

**Technical actions:**

1. Instalar `@aws-sdk/client-s3@^3.1194.0` e `@aws-sdk/s3-request-presigner@^3.1194.0` (mesma versão nos dois) (per `phase-03-videos/TD-11`)
2. Criar `src/storage/storage.module.ts` — providers de dois `S3Client` por token: interno (`S3_ENDPOINT`) e público (`S3_PUBLIC_ENDPOINT`), ambos com `region`, `credentials`, `forcePathStyle` da config `storage`, `requestChecksumCalculation: 'WHEN_REQUIRED'` e `responseChecksumValidation: 'WHEN_REQUIRED'`; exporta `StorageService` (per `phase-03-videos/TD-11`, `phase-03-videos/TD-13`)
3. Criar `src/storage/storage.service.ts` — operações sobre o bucket `S3_BUCKET`: `createMultipartUpload(key, contentType)`, `presignUploadParts(key, uploadId, partNumbers, ttlSeconds)` (client público), `listParts(key, uploadId)` (com paginação), `completeMultipartUpload(key, uploadId, parts)` (partes ordenadas por `PartNumber`), `abortMultipartUpload`, `headObject(key)` (`NotFound` → `null`), `putObject(key, body, contentType)`, `deleteObject(key)` e `presignGetObject(key, { ttlSeconds, signer: 'public' | 'internal', contentDisposition? })` (`ResponseContentDisposition`) (per `phase-03-videos/TD-02`, `phase-03-videos/TD-03`, `phase-03-videos/TD-06`, `phase-03-videos/TD-10`)
4. Criar `src/storage/storage.errors.ts` — traduz erros do SDK em erros do módulo: `NoSuchUpload` → `StorageNoSuchUploadError`; `InvalidPart`/`InvalidPartOrder`/`EntityTooSmall` → `StorageInvalidPartsError` (consumidos pelo `VideosService` em SI-03.7.2); demais erros propagam como estão. Criar `src/storage/storage.keys.ts` com `videoOriginalKey(id, ext)` e `videoThumbnailKey(id)` (`videos/{id}/original.{ext}`, `videos/{id}/thumbnail.jpg`) (per `phase-03-videos/TD-12`)
5. Criar `src/test/minio.ts` — helper de teste que lista e remove, objeto a objeto (`DeleteObject`, evitando o `DeleteObjects` afetado pelo ajuste de checksum), as chaves de um prefixo no bucket de teste e aborta multiparts pendentes (per `phase-03-videos/TD-15`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `StorageService` | Integration (MinIO real, bucket de teste): multipart via `PUT` nas URLs pré-assinadas, `listParts`, `complete`, `headObject`, `GET` com `Range`, `ContentDisposition`, tradução de `NoSuchUpload`/`InvalidPart` | `src/storage/storage.service.integration-spec.ts` |
| `StorageModule` | Unit: compilation test | `src/storage/storage.module.spec.ts` |

**Dependencies:** SI-03.2 — consome a config `storage` e o bucket de teste do `.env.test`.

**Acceptance criteria:**

- A URL de parte devolvida por `presignUploadParts` tem o host de `S3_PUBLIC_ENDPOINT` e não carrega parâmetros `x-amz-checksum-*` nem `x-amz-sdk-checksum-algorithm`
- `PUT` do corpo de uma parte na URL pré-assinada retorna `200` com header `ETag`
- `completeMultipartUpload` com as partes enviadas produz um objeto cujo `headObject` devolve tamanho igual à soma das partes
- `GET` na URL de `presignGetObject` com `Range: bytes=0-99` retorna `206` com exatamente 100 bytes
- A URL de `presignGetObject` com `contentDisposition` faz o storage responder `Content-Disposition: attachment; filename="..."`
- `completeMultipartUpload` repetido sobre um upload já concluído lança `StorageNoSuchUploadError`; lista com `ETag` inválido lança `StorageInvalidPartsError`
- `headObject` de chave inexistente retorna `null`

---

### SI-03.4 — Criar entidade `Video`, migration e `VideosModule`

**Description:** Cria o domínio de vídeos no banco (tabela, enum de status de processamento, código público único) e o módulo que os endpoints e o worker vão compartilhar.

**Technical actions:**

1. Criar `src/videos/entities/video.entity.ts` conforme `### Data Model → Video` — enum `VideoProcessingStatus` (`draft`, `processing`, `ready`, `failed`, default `draft`), `size_bytes` `bigint` com transformer para `number`, `@ManyToOne(() => Channel)` via `channel_id`, índice único em `code` e índice em `channel_id`; `id` gerado pela aplicação (`randomUUID`) para compor `storage_key` antes do insert (per `phase-03-videos/TD-08`, `phase-03-videos/TD-09`, `phase-03-videos/TD-12`)
2. Gerar `src/database/migrations/{timestamp}-CreateVideos.ts` via `npm run migration:generate` — tipo `videos_processing_status_enum`, tabela `videos`, `UNIQUE (code)`, índice em `channel_id`, FK para `channels.id` `ON DELETE NO ACTION`; `down` remove tabela e tipo
3. Criar `src/videos/video-code.util.ts` — `generateVideoCode()` (`crypto.randomBytes(8)` → base64url → 11 chars) e `VIDEO_CODE_PATTERN = /^[A-Za-z0-9_-]{11}$/` (per `phase-03-videos/TD-09`)
4. Adicionar `ChannelsService.findByUserId(userId)` em `src/channels/channels.service.ts` — a resolução "usuário → canal" pertence ao módulo de canais, não ao de vídeos (AMB-4)
5. Criar `src/videos/videos.module.ts` (`TypeOrmModule.forFeature([Video])`, imports `ChannelsModule` e `StorageModule`, exporta `VideosService`) e registrá-lo em `AppModule`; incluir `DELETE FROM "videos"` antes de `channels` em `cleanAllTables` (`src/test/create-test-data-source.ts`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `Video` | Integration: `code` único, default `draft`, enum rejeita valor fora da lista, `size_bytes` > 2^31 volta como `number`, FK de `channel_id` | `src/videos/entities/video.entity.integration-spec.ts` |
| `CreateVideos` migration | Integration: `up`/`down` sobre o schema real | `src/database/migrations.integration-spec.ts` |
| `generateVideoCode` | Unit: 11 chars, alfabeto base64url, códigos distintos | `src/videos/video-code.util.spec.ts` |
| `ChannelsService.findByUserId` | Integration: canal do usuário / `null` para usuário sem canal | `src/channels/channels.service.integration-spec.ts` |
| `VideosModule` | Unit: compilation test | `src/videos/videos.module.spec.ts` |

**Dependencies:** SI-03.3 — `VideosModule` importa `StorageModule`.

**Acceptance criteria:**

- Inserir dois vídeos com o mesmo `code` viola a constraint única
- Vídeo inserido sem `processing_status` é persistido como `draft`
- Vídeo com `size_bytes = 10737418240` é lido de volta como o `number` `10737418240`
- Inserir vídeo com `channel_id` inexistente viola a FK
- `npm run migration:run` seguido de `npm run migration:revert` deixa o schema sem a tabela `videos` e sem o tipo `videos_processing_status_enum`
- `generateVideoCode()` devolve sempre uma string que casa com `VIDEO_CODE_PATTERN`

---

### SI-03.5 — Endpoint POST /videos (pré-cadastro + início do multipart)

**Route:** POST /videos
**Test Specs:** see `nestjs-project/specs/videos-create.plan.md`
**Authorization:** Authenticated (per `### Authorization Matrix`)

**Description:** Pré-cadastra o vídeo como rascunho no canal do usuário, inicia o multipart no storage e devolve as URLs pré-assinadas das partes — a API nunca recebe os bytes do vídeo.

**Technical actions:**

1. Criar `src/videos/dto/create-video.dto.ts` (`filename` string 1..255, `content_type` string, `size_bytes` inteiro ≥ 1 — `VALIDATION_ERROR` só para forma; formato e limite são regras de domínio no service) e `src/videos/dto/create-video-response.dto.ts` com a forma de `### API Contracts → POST /videos → Response 201` (per `phase-02-auth/TD-06`)
2. Adicionar `UnsupportedVideoFormatException` (`UNSUPPORTED_VIDEO_FORMAT`, 422) e `UploadTooLargeException` (`UPLOAD_TOO_LARGE`, 422) em `src/common/exceptions/domain.exception.ts` (per `### Error Catalog`, `phase-02-auth/TD-07`)
3. Criar `src/videos/videos.service.ts` com `createDraft(userId, dto)` — valida extensão (case-insensitive) e MIME contra a lista fechada e a coerência `.mp4 ↔ video/mp4`, `.webm ↔ video/webm`; valida `size_bytes ≤ UPLOAD_MAX_BYTES`; resolve o canal via `ChannelsService.findByUserId`; gera `id` e `code` (nova tentativa, limitada, em violação da unique de `code`); deriva `title` do nome sem extensão truncado em 100 chars; inicia o multipart em `videoOriginalKey(id, ext)` e persiste o vídeo `draft` com `upload_id` (se o insert falhar, aborta o multipart) (per `phase-03-videos/TD-02`, `phase-03-videos/TD-03`, `phase-03-videos/TD-09`, `phase-03-videos/TD-12`)
4. Completar `createDraft` com o bloco `upload`: `part_size_bytes = UPLOAD_PART_SIZE_BYTES`, `part_count = ceil(size_bytes / part_size_bytes)`, `part_urls` de 1..`part_count` via `presignUploadParts` com `UPLOAD_URL_TTL_SECONDS` e `expires_at` correspondente (per `phase-03-videos/TD-03`, `phase-03-videos/TD-13`)
5. Criar `src/videos/videos.controller.ts` (`@Controller('videos')`) com `POST /videos` → `201`, `@CurrentUser()`, e decoradores `@ApiOperation`, `@ApiBearerAuth`, `@ApiResponse` para 201/400/401/422 com o envelope `ApiErrorEnvelope`; registrar o controller em `VideosModule` (per `openapi-docs-nestjs/TD-01`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService.createDraft` | Unit (mock repo, `StorageService`, `ChannelsService`): formato/coerência, limite de tamanho, cálculo de `part_count`, nova tentativa em colisão de `code`, abort do multipart quando o insert falha | `src/videos/videos.service.spec.ts` |
| `VideosService.createDraft` | Integration (Postgres + MinIO reais): linha `draft` com `upload_id` e `storage_key`; URLs de parte aceitam `PUT` | `src/videos/videos.service.integration-spec.ts` |

**Dependencies:** SI-03.4 — entidade `Video`, `VideosModule`, `generateVideoCode` e `ChannelsService.findByUserId`.

**Acceptance criteria:**

- `POST /videos` com `{ filename: "clip.mp4", content_type: "video/mp4", size_bytes: 20971520 }` retorna `201` com `code` de 11 chars, `processing_status: "draft"`, `upload.part_count = ceil(20971520 / part_size_bytes)` e `part_urls` com esse mesmo número de itens
- Após o `201`, a linha em `videos` tem `processing_status = draft`, `upload_id` não nulo, `storage_key = videos/{id}/original.mp4` e `channel_id` do canal do usuário autenticado
- `POST /videos` com `content_type: "video/x-msvideo"` retorna `422` com `errorCode: "UNSUPPORTED_VIDEO_FORMAT"`
- `POST /videos` com `filename: "clip.mp4"` e `content_type: "video/webm"` retorna `422` com `errorCode: "UNSUPPORTED_VIDEO_FORMAT"`
- `POST /videos` com `size_bytes` = `UPLOAD_MAX_BYTES + 1` retorna `422` com `errorCode: "UPLOAD_TOO_LARGE"`
- `POST /videos` sem `size_bytes` retorna `400` com `errorCode: "VALIDATION_ERROR"`
- `POST /videos` sem access token retorna `401`
- Um `PUT` de 5 MiB em `part_urls[0].url` é aceito pelo storage e devolve `ETag`

---

### SI-03.6 — Endpoint GET /videos/:code/upload (estado para retomada)

**Route:** GET /videos/:code/upload
**Test Specs:** see `nestjs-project/specs/videos-upload-state.plan.md`
**Authorization:** Owner (per `### Authorization Matrix`)

**Description:** Permite ao dono retomar um upload interrompido: devolve as partes já recebidas pelo storage (`ListParts`) e URLs novas só para as que faltam, sem servidor de estado adicional.

**Technical actions:**

1. Adicionar `VideoNotFoundException` (`VIDEO_NOT_FOUND`, 404) e `VideoAccessDeniedException` (`VIDEO_ACCESS_DENIED`, 403) em `src/common/exceptions/domain.exception.ts` (per `### Error Catalog`)
2. Adicionar `VideosService.findOwnedByCode(code, userId)` — `code` fora de `VIDEO_CODE_PATTERN` ou inexistente → `VideoNotFoundException`; canal do vídeo ≠ canal do usuário → `VideoAccessDeniedException`; reutilizado por SI-03.7.2 e SI-03.10 (per `phase-03-videos/TD-09`, AMB-4)
3. Adicionar `VideosService.getUploadState(code, userId)` — `upload: null` quando `processing_status ≠ draft`; em `draft`, `uploaded_parts` via `StorageService.listParts` (`part_number`, `etag`, `size_bytes`) e `part_urls` pré-assinadas só para os números de 1..`part_count` ausentes, com novo `expires_at` (per `phase-03-videos/TD-02`, `phase-03-videos/TD-03`)
4. Criar `src/videos/dto/upload-state-response.dto.ts` e a rota `GET /videos/:code/upload` no `VideosController` com `@ApiOperation`, `@ApiBearerAuth`, `@ApiParam('code')` e `@ApiResponse` 200/401/403/404 (per `openapi-docs-nestjs/TD-01`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService.findOwnedByCode` / `getUploadState` | Unit (mocks): formato inválido, inexistente, outro canal, `upload: null` fora de `draft`, cálculo das partes ausentes | `src/videos/videos.service.spec.ts` |
| `VideosService.getUploadState` | Integration (Postgres + MinIO reais): após enviar a parte 1 de 3, `uploaded_parts` traz a parte 1 e `part_urls` só 2 e 3 | `src/videos/videos.service.integration-spec.ts` |

**Dependencies:** SI-03.5 — vídeo `draft` com `upload_id` criado pelo pré-cadastro e `VideosController` existente.

**Acceptance criteria:**

- Com a parte 1 de 3 já enviada, `GET /videos/:code/upload` pelo dono retorna `200` com `uploaded_parts` = `[{ part_number: 1, etag, size_bytes }]` e `part_urls` apenas para as partes 2 e 3
- Para um vídeo em `processing`, `GET /videos/:code/upload` pelo dono retorna `200` com `processing_status: "processing"` e `upload: null`
- `GET /videos/:code/upload` por usuário de outro canal retorna `403` com `errorCode: "VIDEO_ACCESS_DENIED"`
- `GET /videos/AAAAAAAAAAA/upload` (código válido inexistente) e `GET /videos/curto/upload` (formato inválido) retornam ambos `404` com `errorCode: "VIDEO_NOT_FOUND"`
- `GET /videos/:code/upload` sem access token retorna `401`

---

### SI-03.7.1 — Infra: `QueueModule` e fila `video-processing` (auto-split from SI-03.7 by /plan-build)

_Auto-split rationale: original SI would have 8 Technical actions; split per "infrastructure vs behavior"._

**Description:** Instala o BullMQ, configura a conexão com o Valkey e o prefixo de chaves por ambiente e registra a fila `video-processing` no domínio de vídeos.

**Technical actions:**

1. Instalar `@nestjs/bullmq@^12.0.2` e `bullmq@^6.9.0` (per `phase-03-videos/TD-01`)
2. Criar `src/queue/queue.module.ts` — `BullModule.forRootAsync({ imports: [ConfigModule], inject: [queueConfig.KEY], useFactory })` com `connection: { host, port }` e `prefix: QUEUE_PREFIX` (convenção `registerAs` + `ConfigType` da fase 01, não `ConfigService.get`); importar em `AppModule` (per `phase-03-videos/TD-01`, `phase-03-videos/TD-15`, `phase-01-configuracao-base/TD-03`)
3. Criar `src/videos/video-processing.constants.ts` — `VIDEO_PROCESSING_QUEUE = 'video-processing'`, `PROCESS_VIDEO_JOB = 'process-video'`, tipo `ProcessVideoJobData = { videoId: string }` e `PROCESS_VIDEO_JOB_OPTIONS` (`attempts: 3`, `backoff: { type: 'exponential', delay: 1000 }`, `removeOnComplete: true`, `removeOnFail: false`) conforme `### Events/Messages → process-video` (per `phase-03-videos/TD-04`, `phase-03-videos/TD-08`)
4. Registrar `BullModule.registerQueue({ name: VIDEO_PROCESSING_QUEUE })` em `VideosModule` (per `phase-03-videos/TD-01`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `QueueModule` | Integration (Valkey real): job adicionado na fila grava chaves sob o `QUEUE_PREFIX` de teste; `jobId` repetido não duplica | `src/queue/queue.module.integration-spec.ts` |
| `VideosModule` | Unit: compilation test com a fila registrada | `src/videos/videos.module.spec.ts` |

**Dependencies:** SI-03.4 — `VideosModule` recebe o registro da fila; SI-03.2 — config `queue`.

**Acceptance criteria:**

- Adicionar um job em `video-processing` durante os testes cria chaves `{QUEUE_PREFIX de teste}:video-processing:*` no Valkey e nenhuma sob o prefixo de dev
- Adicionar duas vezes um job com o mesmo `jobId` deixa um único job na fila
- `docker compose exec valkey valkey-cli KEYS '*'` não mostra chaves de teste com o prefixo de dev após a suíte

---

### SI-03.7.2 — Endpoint POST /videos/:code/upload/complete (conclusão + enqueue) (auto-split from SI-03.7 by /plan-build)

_Auto-split rationale: original SI would have 8 Technical actions; split per "infrastructure vs behavior"._

**Route:** POST /videos/:code/upload/complete
**Test Specs:** see `nestjs-project/specs/videos-upload-complete.plan.md`
**Authorization:** Owner (per `### Authorization Matrix`)

**Description:** Conclui o multipart, confere o tamanho real, move o vídeo para `processing` e publica o job após o commit com `jobId` determinístico — idempotente e capaz de reconciliar uma conclusão interrompida.

**Technical actions:**

1. Criar `src/videos/dto/complete-upload.dto.ts` (`parts` array 1..10000, `@ValidateNested`, `part_number` inteiro 1..10000 único na lista, `etag` string não vazia) e `src/videos/dto/complete-upload-response.dto.ts` (`code`, `processing_status: "processing"`) (per `### API Contracts → Validation Rules — videos`)
2. Adicionar `UploadAlreadyCompletedException` (`UPLOAD_ALREADY_COMPLETED`, 409), `UploadIncompleteException` (`UPLOAD_INCOMPLETE`, 422) e `UploadSizeMismatchException` (`UPLOAD_SIZE_MISMATCH`, 422) em `src/common/exceptions/domain.exception.ts` (per `### Error Catalog`)
3. Adicionar `VideosService.completeUpload(code, userId, dto)` — via `findOwnedByCode`; `ready`/`failed` → 409; `processing` → só reenfileira (idempotente); `draft` → `completeMultipartUpload`: `StorageInvalidPartsError` → 422 `UPLOAD_INCOMPLETE`; `StorageNoSuchUploadError` → `headObject(storage_key)`: objeto existe segue o fluxo, não existe → 422 `UPLOAD_INCOMPLETE` (recuperação de conclusão interrompida); `headObject` ≠ `size_bytes` → `deleteObject`, grava `failed` + `failure_reason = SIZE_MISMATCH` e lança 422 `UPLOAD_SIZE_MISMATCH` (per `phase-03-videos/TD-02`, `phase-03-videos/TD-03`, `phase-03-videos/TD-04`, `phase-03-videos/TD-08`)
4. No caminho feliz, `UPDATE ... SET processing_status = 'processing', upload_id = NULL WHERE id = :id AND processing_status = 'draft'` e, **só após o commit**, `queue.add(PROCESS_VIDEO_JOB, { videoId }, { ...PROCESS_VIDEO_JOB_OPTIONS, jobId: videoId })` via `@InjectQueue(VIDEO_PROCESSING_QUEUE)` (per `phase-03-videos/TD-04`, `phase-03-videos/TD-01`)
5. Adicionar a rota `POST /videos/:code/upload/complete` no `VideosController` com `@HttpCode(202)`, `@ApiOperation`, `@ApiBearerAuth`, `@ApiParam('code')` e `@ApiResponse` 202/400/401/403/404/409/422 (per `openapi-docs-nestjs/TD-01`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService.completeUpload` | Unit (mocks de repo, `StorageService`, `Queue`): cada ramo de status, partes inválidas, `NoSuchUpload` com e sem objeto, divergência de tamanho, enqueue só após o commit | `src/videos/videos.service.spec.ts` |
| `VideosService.completeUpload` | Integration (Postgres + MinIO + Valkey reais): job `process-video` com `jobId = videoId`; recuperação via `HeadObject` após multipart já concluído; objeto removido na divergência de tamanho | `src/videos/videos.service.integration-spec.ts` |

**Dependencies:** SI-03.6 — `findOwnedByCode` e as exceções de acesso; SI-03.7.1 — fila `video-processing` registrada.

**Acceptance criteria:**

- `POST /videos/:code/upload/complete` com todas as partes e `ETag`s corretos retorna `202` com `processing_status: "processing"`; o vídeo fica em `processing` com `upload_id` nulo e existe um job `process-video` com `jobId` = id do vídeo e payload `{ videoId }`
- Repetir a mesma chamada com o vídeo em `processing` retorna `202` e a fila continua com um único job para esse vídeo
- Com o multipart já concluído no storage e o vídeo ainda em `draft` (conclusão interrompida), a chamada retorna `202` e o vídeo vai para `processing`
- Lista de partes sem uma das partes enviadas retorna `422` com `errorCode: "UPLOAD_INCOMPLETE"` e o vídeo permanece `draft`
- Objeto montado com tamanho diferente de `size_bytes` retorna `422` com `errorCode: "UPLOAD_SIZE_MISMATCH"`; o vídeo fica `failed` com `failure_reason = SIZE_MISMATCH` e o objeto não existe mais no storage
- A chamada com o vídeo em `ready` ou `failed` retorna `409` com `errorCode: "UPLOAD_ALREADY_COMPLETED"`
- `parts: []` retorna `400` com `errorCode: "VALIDATION_ERROR"`
- Chamada por usuário de outro canal retorna `403` com `errorCode: "VIDEO_ACCESS_DENIED"`; sem token retorna `401`

---

### SI-03.8.1 — Criar `MediaService` (ffprobe + thumbnail via ffmpeg) (auto-split from SI-03.8 by /plan-build)

_Auto-split rationale: original SI would have 12 Technical actions; split per "artifact type" (invocação de mídia → processor → entrypoint/container)._

**Description:** Encapsula a invocação de `ffprobe`/`ffmpeg` por `child_process.spawn` lendo da URL pré-assinada por Range, e a verificação de formato real contra a lista fechada.

**Technical actions:**

1. Criar `src/video-processing/media.service.ts` com `probe(url)` — `spawn('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', url])` sem shell e com argumentos fixos; devolve `{ formatName, durationSeconds, video: { codec, width, height }, audio: { codec } | null }`; saída ≠ 0, JSON inválido ou ausência de stream de vídeo → `MediaProbeError` (per `phase-03-videos/TD-06`)
2. Adicionar `MediaService.extractThumbnail(url, durationSeconds)` — `spawn('ffmpeg', ['-ss', offset, '-i', url, '-vf', 'thumbnail=N,scale=1280:-2', '-frames:v', '1', '-f', 'image2pipe', '-c:v', 'mjpeg', 'pipe:1'])` coletando o JPEG do stdout; `offset` = constante limitada à duração para que vídeos curtos ainda gerem frame; saída ≠ 0 ou stdout vazio → `MediaThumbnailError`. Constantes `THUMBNAIL_OFFSET_SECONDS` e `THUMBNAIL_CANDIDATE_FRAMES` em `src/video-processing/video-processing.constants.ts` (per `phase-03-videos/TD-07`)
3. Criar `src/video-processing/media-format.ts` — `isSupportedMedia(probe)`: MP4 (container `mp4`, vídeo `h264`, áudio `aac`) ou WebM (container `webm`, vídeo `vp8`/`vp9`, áudio `opus`/`vorbis`); vídeo sem trilha de áudio é aceito (`audio_codec` nullable no Data Model), trilha de áudio fora da lista não (per `phase-03-videos/TD-03`)
4. Criar `src/test/video-fixtures.ts` — gera fixtures em diretório temporário com `ffmpeg -f lavfi` (MP4 H.264+AAC, WebM VP9+Opus, MP4 com vídeo `mpeg4` fora da lista, arquivo corrompido) e as envia ao bucket de teste para obter URLs pré-assinadas internas; nenhum binário de vídeo versionado (per `phase-03-videos/TD-15`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `MediaService` | Integration (ffmpeg real + MinIO real, URL pré-assinada interna): metadados das fixtures MP4/WebM, JPEG de 1280 px de largura, `MediaProbeError` no arquivo corrompido | `src/video-processing/media.service.integration-spec.ts` |
| `isSupportedMedia` | Unit: combinações aceitas, codec de vídeo/áudio fora da lista, ausência de áudio | `src/video-processing/media-format.spec.ts` |

**Dependencies:** SI-03.3 — URLs pré-assinadas internas do `StorageService`; SI-03.1 — `ffmpeg`/`ffprobe` na imagem.

**Acceptance criteria:**

- `probe` da fixture MP4 H.264+AAC de 3 s em 640×360 devolve `durationSeconds` ≈ 3, `width = 640`, `height = 360`, `video.codec = "h264"`, `audio.codec = "aac"`
- `probe` da fixture WebM devolve `video.codec = "vp9"` e `audio.codec = "opus"`
- `extractThumbnail` devolve um buffer JPEG válido com largura de 1280 px e altura proporcional ao vídeo de origem
- `probe` do arquivo corrompido lança `MediaProbeError`
- `isSupportedMedia` rejeita a fixture `mpeg4` e aceita as fixtures MP4 H.264+AAC e WebM VP9+Opus
- Nenhum argumento de `spawn` é montado a partir de shell ou interpolação de string de comando (`shell` não habilitado)

---

### SI-03.8.2 — Criar `VideoProcessingProcessor` (consumer do `process-video`) (auto-split from SI-03.8 by /plan-build)

_Auto-split rationale: original SI would have 12 Technical actions; split per "artifact type" (invocação de mídia → processor → entrypoint/container)._

**Description:** Consome o job `process-video`: extrai metadados, valida o formato real, gera e grava a thumbnail e fecha o ciclo de status em `ready` ou `failed` com retry só para erros transitórios.

**Technical actions:**

1. Adicionar ao `VideosService` `findById(id)`, `markReady(id, metadata)` (grava `duration_seconds`, `width`, `height`, `video_codec`, `audio_codec`, `thumbnail_key` e `ready` numa única atualização) e `markFailed(id, reason)` — ambas condicionadas a `WHERE processing_status = 'processing'` e devolvendo se houve efeito; a escrita na entidade `Video` continua no domínio de vídeos (per `phase-03-videos/TD-08`)
2. Criar `src/video-processing/video-processing.processor.ts` — `@Processor(VIDEO_PROCESSING_QUEUE)` estendendo `WorkerHost`; `process(job)` segue os passos 1–5 de `### Events/Messages → process-video`: guarda de status, URL `GET` pré-assinada com `signer: 'internal'`, `probe`, `isSupportedMedia`, `extractThumbnail` + `putObject(videoThumbnailKey(id), jpeg, 'image/jpeg')`, `markReady` (per `phase-03-videos/TD-01`, `phase-03-videos/TD-06`, `phase-03-videos/TD-07`, `phase-03-videos/TD-12`)
3. Tratar falhas não-retentáveis no `process` — formato fora da lista → `markFailed(UNSUPPORTED_FORMAT)`, `MediaProbeError` → `markFailed(PROBE_FAILED)`, `MediaThumbnailError` → `markFailed(THUMBNAIL_FAILED)`, cada um seguido de `throw new UnrecoverableError(...)` (de `bullmq`); demais erros propagam e disparam retry (per `phase-03-videos/TD-08`, `### Error Catalog → failure_reason`)
4. Adicionar `@OnWorkerEvent('failed')` — quando `job.attemptsMade >= job.opts.attempts`, chama `markFailed(PROCESSING_ERROR)`; a guarda de `processing` impede sobrescrever o `failure_reason` específico já gravado; o original nunca é removido (per `phase-03-videos/TD-08`)
5. Criar `src/video-processing/video-processing.module.ts` — imports `VideosModule`, `StorageModule` e `BullModule.registerQueue({ name: VIDEO_PROCESSING_QUEUE })`; providers `MediaService` e `VideoProcessingProcessor`; **não** importado pelo `AppModule` (a API não consome jobs) (per `phase-03-videos/TD-05`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoProcessingProcessor` | Unit (mocks de `VideosService`, `StorageService`, `MediaService`): guarda de status, cada `failure_reason`, `UnrecoverableError` vs erro comum, evento `failed` só na última tentativa | `src/video-processing/video-processing.processor.spec.ts` |
| `VideoProcessingProcessor` | Integration (processor in-process contra a fila de teste; Postgres, Valkey, MinIO e ffmpeg reais): fixture válida → `ready` + thumbnail no bucket; fixture `mpeg4` → `failed`/`UNSUPPORTED_FORMAT` sem retry | `src/video-processing/video-processing.processor.integration-spec.ts` |
| `VideosService.markReady` / `markFailed` | Integration: só têm efeito com o vídeo em `processing` | `src/videos/videos.service.integration-spec.ts` |
| `VideoProcessingModule` | Unit: compilation test | `src/video-processing/video-processing.module.spec.ts` |

**Dependencies:** SI-03.8.1 — `MediaService` e `isSupportedMedia`; SI-03.7.2 — vídeos chegam em `processing` com job publicado.

**Acceptance criteria:**

- Após concluir o upload de uma fixture MP4 H.264+AAC, o vídeo chega a `ready` com `duration_seconds`, `width`, `height`, `video_codec`, `audio_codec` e `thumbnail_key = videos/{id}/thumbnail.jpg` preenchidos, e o objeto da thumbnail existe no bucket com `Content-Type: image/jpeg`
- Uma fixture com vídeo `mpeg4` deixa o vídeo `failed` com `failure_reason = UNSUPPORTED_FORMAT` após uma única tentativa (`attemptsMade = 1`)
- Um arquivo corrompido deixa o vídeo `failed` com `failure_reason = PROBE_FAILED`
- Um erro transitório persistente (storage indisponível) faz o job ser tentado 3 vezes e o vídeo terminar `failed` com `failure_reason = PROCESSING_ERROR`
- Um job para vídeo que não está em `processing` termina sem alterar a linha
- Em todos os casos de `failed`, o objeto original `videos/{id}/original.{ext}` continua no bucket
- O `AppModule` compilado não contém `VideoProcessingProcessor`

---

### SI-03.8.3 — Infra: entrypoint do worker e container `video-worker` (auto-split from SI-03.8 by /plan-build)

_Auto-split rationale: original SI would have 12 Technical actions; split per "artifact type" (invocação de mídia → processor → entrypoint/container)._

**Description:** Executa o processor num segundo entrypoint do mesmo codebase, num container dedicado, isolando a CPU do FFmpeg da API.

**Technical actions:**

1. Extrair a factory de opções do TypeORM de `AppModule` para `src/database/typeorm-options.ts` (consome `databaseConfig`), reutilizada por `AppModule` e pelo `WorkerModule` — parâmetros de conexão continuam numa única fonte (convenção da fase 01) (per `phase-01-configuracao-base/TD-04`)
2. Criar `src/worker/worker.module.ts` — mesmo `ConfigModule.forRoot` (load + `envValidationSchema`), `TypeOrmModule.forRootAsync` com a factory compartilhada, `QueueModule` e `VideoProcessingModule`; sem controllers (per `phase-03-videos/TD-05`)
3. Criar `src/worker.ts` — `NestFactory.createApplicationContext(WorkerModule)` + `enableShutdownHooks()` (encerra o worker do BullMQ no `SIGTERM`); scripts `start:worker:dev` (`nest start --watch --entryFile worker`) e `start:worker:prod` (`node dist/worker`) no `package.json` (per `phase-03-videos/TD-05`)
4. Adicionar o serviço `video-worker` em `compose.yaml` — mesmo `build` (`Dockerfile.dev`) e volume do `nestjs-api`, `command` que roda `npm run start:worker:dev`, `depends_on` de `db` (healthy), `valkey` (healthy) e `minio-init` (completed) (per `phase-03-videos/TD-05`, `phase-03-videos/TD-14`)
5. Documentar em `nestjs-project/CLAUDE.md` o serviço `video-worker`, como ver seus logs e que ele não consome jobs dos testes (prefixo de fila distinto) (per `phase-03-videos/TD-15`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `WorkerModule` | Integration (Postgres + Valkey reais): o contexto compila e resolve `VideoProcessingProcessor` | `src/worker/worker.module.integration-spec.ts` |

**Dependencies:** SI-03.8.2 — `VideoProcessingModule` com o processor.

**Acceptance criteria:**

- `docker compose up -d` sobe `video-worker` junto com `nestjs-api` e o worker permanece em execução sem expor porta HTTP
- Com o Compose de dev no ar, concluir um upload de vídeo MP4 válido pela API faz o vídeo chegar a `ready` sem nenhum processo extra no `nestjs-api` (o job é consumido pelo `video-worker`)
- `docker compose stop video-worker` encerra o processo de forma limpa (sem job deixado em `active` indefinidamente)
- Jobs publicados pela suíte de testes não aparecem nos logs do `video-worker`

---

### SI-03.9 — Endpoint GET /videos/:code (URL única pública)

**Route:** GET /videos/:code
**Test Specs:** see `nestjs-project/specs/videos-public.plan.md`
**Authorization:** Anonymous (`@Public()`), só vídeos `ready` (per `### Authorization Matrix`)

**Description:** Expõe a representação pública de um vídeo processado pelo seu código único, com a thumbnail por URL pré-assinada de curta duração.

**Technical actions:**

1. Ler `VIDEO_URL_TTL_SECONDS` da config `storage` (`ConfigType<typeof storageConfig>`, chave `videoUrlTtlSeconds`, definida em SI-03.2) no `VideosService` — usada para thumbnail, streaming e download; nada de constante fixa, para o teste usar TTL curto (per `phase-03-videos/TD-10`, `phase-03-videos/TD-15`)
2. Adicionar `VideosService.findPublicByCode(code)` — formato inválido, inexistente ou `processing_status ≠ ready` → `VideoNotFoundException` (não revela a diferença entre os casos) (per `phase-03-videos/TD-09`, AMB-2)
3. Adicionar `VideosService.getPublicVideo(code)` — monta `code`, `title`, `duration_seconds`, `width`, `height`, `created_at` e `thumbnail_url` via `presignGetObject(thumbnail_key, { signer: 'public', ttlSeconds: VIDEO_URL_TTL_SECONDS })` (per `phase-03-videos/TD-10`, `phase-03-videos/TD-13`)
4. Criar `src/videos/dto/video-response.dto.ts` e a rota `GET /videos/:code` com `@Public()`, `@ApiOperation`, `@ApiParam('code')` e `@ApiResponse` 200/404 (per `openapi-docs-nestjs/TD-01`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService.findPublicByCode` / `getPublicVideo` | Unit (mocks): formato inválido, inexistente, cada status ≠ `ready` | `src/videos/videos.service.spec.ts` |
| `VideosService.getPublicVideo` | Integration (Postgres + MinIO reais): `thumbnail_url` responde `200` `image/jpeg` | `src/videos/videos.service.integration-spec.ts` |

**Dependencies:** SI-03.8.2 — vídeos `ready` com `thumbnail_key` e metadados; SI-03.6 — `VideoNotFoundException`.

**Acceptance criteria:**

- `GET /videos/:code` anônimo para um vídeo `ready` retorna `200` com `code`, `title`, `duration_seconds`, `width`, `height`, `created_at` e `thumbnail_url`
- `GET` na `thumbnail_url` retorna `200` com `Content-Type: image/jpeg`; depois de `VIDEO_URL_TTL_SECONDS` a mesma URL retorna `403`
- `GET /videos/:code` para vídeo em `draft`, `processing` ou `failed` retorna `404` com `errorCode: "VIDEO_NOT_FOUND"`, inclusive para o dono autenticado
- `GET /videos/AAAAAAAAAAA` (inexistente) e `GET /videos/x` (formato inválido) retornam `404` com `errorCode: "VIDEO_NOT_FOUND"`
- A resposta não contém `id`, `storage_key`, `upload_id` nem `channel_id`
- Dois vídeos pré-cadastrados em sequência recebem `code`s diferentes, e cada `GET /videos/:code` devolve o próprio vídeo

---

### SI-03.10 — Endpoints GET /videos/:code/stream e GET /videos/:code/download

**Route:** GET /videos/:code/stream, GET /videos/:code/download
**Test Specs:** see `nestjs-project/specs/videos-stream-download.plan.md`
**Authorization:** stream — Anonymous (`@Public()`), só `ready`; download — Owner, `processing_status ≠ draft` (per `### Authorization Matrix`)

**Description:** Entrega streaming e download por redirecionamento `302` para URLs `GET` pré-assinadas de curta duração, deixando `Range`/`206` e a transferência dos bytes com o storage.

**Technical actions:**

1. Adicionar `UploadNotCompletedException` (`UPLOAD_NOT_COMPLETED`, 409) em `src/common/exceptions/domain.exception.ts` (per `### Error Catalog`)
2. Adicionar `VideosService.getStreamUrl(code)` — via `findPublicByCode`; `presignGetObject(storage_key, { signer: 'public', ttlSeconds: VIDEO_URL_TTL_SECONDS })` (per `phase-03-videos/TD-10`, `phase-03-videos/TD-13`)
3. Adicionar `VideosService.getDownloadUrl(code, userId)` — via `findOwnedByCode`; `draft` → `UploadNotCompletedException`; senão URL pré-assinada com `contentDisposition: attachment; filename="{original_filename}"` (aspas e caracteres de controle do nome escapados/removidos) (per `phase-03-videos/TD-10`, AMB-3)
4. Adicionar as rotas `GET /videos/:code/stream` (`@Public()`) e `GET /videos/:code/download` no `VideosController` respondendo `302` com `Location` e `Cache-Control: no-store`, com `@ApiOperation`, `@ApiParam('code')`, `@ApiBearerAuth` (download) e `@ApiResponse` 302/401/403/404/409 (per `openapi-docs-nestjs/TD-01`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService.getStreamUrl` / `getDownloadUrl` | Unit (mocks): status ≠ `ready` no stream, `draft` no download, outro canal, montagem do `Content-Disposition` com nome contendo aspas | `src/videos/videos.service.spec.ts` |
| `VideosService.getStreamUrl` / `getDownloadUrl` | Integration (Postgres + MinIO reais): a URL do stream atende `Range` com `206`; a do download responde `Content-Disposition: attachment` | `src/videos/videos.service.integration-spec.ts` |

**Dependencies:** SI-03.9 — `findPublicByCode` e a leitura de `VIDEO_URL_TTL_SECONDS` da config; SI-03.6 — `findOwnedByCode`.

**Acceptance criteria:**

- `GET /videos/:code/stream` anônimo para vídeo `ready` retorna `302` com `Location` para o host de `S3_PUBLIC_ENDPOINT` e `Cache-Control: no-store`
- Seguir o `Location` do stream com `Range: bytes=0-1023` retorna `206` com 1024 bytes do original
- `GET /videos/:code/stream` para vídeo fora de `ready` retorna `404` com `errorCode: "VIDEO_NOT_FOUND"`
- `GET /videos/:code/download` pelo dono de um vídeo `ready` (ou `processing`/`failed`) retorna `302`; seguir o `Location` retorna `200` com `Content-Disposition: attachment; filename="{original_filename}"`
- `GET /videos/:code/download` pelo dono de um vídeo `draft` retorna `409` com `errorCode: "UPLOAD_NOT_COMPLETED"`
- `GET /videos/:code/download` por usuário de outro canal retorna `403` com `errorCode: "VIDEO_ACCESS_DENIED"`; sem token retorna `401`

---

### SI-03.11 — Docs: guia de testes com infra real e `openapi.json` atualizado

**Description:** Alinha o guia de testes herdado com a estratégia de infra real da fase (MinIO e Valkey com isolamento por bucket/prefixo) e publica o contrato OpenAPI dos novos endpoints.

**Technical actions:**

1. Corrigir em `.claude/skills/testing-guide-nestjs-project/SKILL.md` (linha "Service with side-effect dep (email, storage) → … or local adapter", `:70`) e em `artifacts/services.md` (`:23` e `:168`) a prescrição de storage local, trocando por MinIO real com bucket de teste (per `phase-03-videos/TD-15`)
2. Substituir a seção "Object Storage — Local Filesystem" de `.claude/skills/testing-guide-nestjs-project/references/external-systems.md` por "Object Storage — MinIO (Real, Docker)": bucket de teste do `.env.test`, `S3_PUBLIC_ENDPOINT = S3_ENDPOINT = http://minio:9000` nos testes, limpeza por prefixo via `src/test/minio.ts`, uso das URLs pré-assinadas de verdade (per `phase-03-videos/TD-15`)
3. Atualizar a seção "Message Queue — Real (Docker)" do mesmo arquivo com o `QUEUE_PREFIX` de teste, o processor in-process contra a fila de teste e a geração de fixtures com `ffmpeg -f lavfi` (`src/test/video-fixtures.ts`); registrar que artefatos do worker (processor, `MediaService`) seguem as camadas de services (Unit com mocks + Integration com infra real) (per `phase-03-videos/TD-15`, `phase-03-videos/TD-05`)
4. Regenerar `nestjs-project/openapi.json` via `npm run openapi:export` (e o `src/metadata.ts` do plugin do Swagger, se alterado) (per `openapi-docs-nestjs/TD-02`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `exportSpec` | Integration: as rotas de `/videos` têm `summary` não vazio; as autenticadas exigem `access-token`; respostas de erro referenciam `ApiErrorEnvelope` | `src/openapi-export.integration-spec.ts` |

**Dependencies:** SI-03.10 — todos os endpoints de `/videos` já existem; SI-03.8.3 — estratégia de testes do worker estabilizada.

**Acceptance criteria:**

- O guia de testes não menciona mais "local adapter" nem "Local Filesystem" para object storage
- `references/external-systems.md` descreve o bucket de teste, o `QUEUE_PREFIX` de teste e o processor in-process
- `openapi.json` versionado contém as seis operações de `/videos` (`POST /videos`, `GET /videos/{code}/upload`, `POST /videos/{code}/upload/complete`, `GET /videos/{code}`, `GET /videos/{code}/stream`, `GET /videos/{code}/download`)
- Em `openapi.json`, `GET /videos/{code}` e `GET /videos/{code}/stream` não exigem segurança e as outras quatro exigem `access-token`

---

## Technical Specifications

### Data Model

#### Video

Tabela `videos`. Entidade nova no módulo `videos/` (per phase-03-videos/TD-08, TD-09, TD-12; posse per AMB-4; metadados per AMB-5).

| Field | Type | Constraints |
|-------|------|-------------|
| id | uuid | PK, generated — chave interna; nunca exposta na URL pública (per phase-03-videos/TD-09) e usada no prefixo do storage (per phase-03-videos/TD-12) |
| code | varchar(11) | unique, not null — código público aleatório base64url de 11 chars, gerado no pré-cadastro (per phase-03-videos/TD-09) |
| channel_id | uuid | FK → `channels.id`, not null — dono do vídeo é o canal do usuário autenticado (AMB-4) |
| title | varchar(100) | not null — derivado do `original_filename` sem extensão, truncado em 100 chars (edição de metadados é da Fase 04) |
| original_filename | varchar(255) | not null — nome declarado no pré-cadastro; usado no `Content-Disposition` do download |
| content_type | varchar(100) | not null — MIME declarado no pré-cadastro (`video/mp4` \| `video/webm`, per phase-03-videos/TD-03) |
| size_bytes | bigint | not null — tamanho declarado no pré-cadastro, conferido por `HeadObject` na conclusão (per phase-03-videos/TD-03). Mapeado para `number` via transformer (o driver `pg` devolve `bigint` como string) |
| processing_status | enum `videos_processing_status_enum` (`draft`, `processing`, `ready`, `failed`) | not null, default `draft` — status de **processamento**, não de publicação (per phase-03-videos/TD-08) |
| failure_reason | text | nullable — preenchido só quando `processing_status = failed` (per phase-03-videos/TD-08) |
| storage_key | varchar(255) | not null — chave do original relativa ao bucket: `videos/{id}/original.{ext}` (per phase-03-videos/TD-12) |
| upload_id | varchar(255) | nullable — `UploadId` do multipart; preenchido no pré-cadastro, anulado após `CompleteMultipartUpload` (per phase-03-videos/TD-02) |
| thumbnail_key | varchar(255) | nullable — `videos/{id}/thumbnail.jpg`, preenchido pelo worker (per phase-03-videos/TD-07, TD-12) |
| duration_seconds | double precision | nullable — extraído por ffprobe (AMB-5) |
| width | integer | nullable — extraído por ffprobe (AMB-5) |
| height | integer | nullable — extraído por ffprobe (AMB-5) |
| video_codec | varchar(50) | nullable — `codec_name` do stream de vídeo (AMB-5, verificado contra phase-03-videos/TD-03) |
| audio_codec | varchar(50) | nullable — `codec_name` do stream de áudio (verificado contra phase-03-videos/TD-03) |
| created_at | timestamptz | default now() |
| updated_at | timestamptz | default now(), atualizado em cada save |

**Relations:** `Video` belongs to `Channel` (many-to-one via `channel_id`, `ON DELETE NO ACTION` — mesma política das FKs existentes). O lado inverso (`Channel.videos`) não é adicionado nesta fase.
**Indexes:** unique on `code`; index on `channel_id`.
**Transições de `processing_status`** (per phase-03-videos/TD-08): `draft` → `processing` (endpoint de conclusão, per phase-03-videos/TD-04) → `ready` (worker concluiu) | `failed` (falha final do job ou validação ffprobe/tamanho). Nenhuma outra transição nesta fase; reprocessamento manual fora do escopo.

#### Object Storage (não relacional)

Um bucket privado (`S3_BUCKET`), prefixo por vídeo com a PK interna (per phase-03-videos/TD-12). As chaves gravadas no banco são relativas ao bucket, nunca URLs.

| Key | Conteúdo | Escrito por |
|-----|----------|-------------|
| `videos/{id}/original.{ext}` (`ext` ∈ `mp4`, `webm`) | Arquivo original enviado (sem transcodificação) | Navegador, via multipart com URLs pré-assinadas (per phase-03-videos/TD-02) |
| `videos/{id}/thumbnail.jpg` | Thumbnail JPEG, largura 1280 px, aspecto preservado | Worker (per phase-03-videos/TD-07) |

#### Environment contract

Novas variáveis validadas pelo Joi em `src/config/env.validation.ts` e espelhadas em `.env.example` e `compose.yaml` (per phase-03-videos/TD-13; contrato canônico de env):

| Var | Namespace (`registerAs`) | Notas |
|-----|--------------------------|-------|
| `S3_ENDPOINT` | `storage` | Endpoint interno (`http://minio:9000`) — operações servidor-a-servidor e worker (per phase-03-videos/TD-13) |
| `S3_PUBLIC_ENDPOINT` | `storage` | Endpoint usado para assinar URLs entregues ao navegador (`http://localhost:9000` em dev; `http://minio:9000` em teste, per phase-03-videos/TD-15) |
| `S3_REGION` | `storage` | Região de assinatura |
| `S3_ACCESS_KEY_ID` | `storage` | Credencial |
| `S3_SECRET_ACCESS_KEY` | `storage` | Credencial |
| `S3_BUCKET` | `storage` | Bucket único (per phase-03-videos/TD-12); bucket de teste próprio em `.env.test` (per phase-03-videos/TD-15) |
| `S3_FORCE_PATH_STYLE` | `storage` | `true` para MinIO (default do SDK é `false`) |
| `UPLOAD_MAX_BYTES` | `upload` | Limite de 10GB (per phase-03-videos/TD-03) |
| `UPLOAD_PART_SIZE_BYTES` | `upload` | Tamanho de parte fixo do servidor (per phase-03-videos/TD-03); mínimo de 5 MiB exigido pelo multipart S3 |
| `UPLOAD_URL_TTL_SECONDS` | `upload` | TTL das URLs pré-assinadas de upload de parte (per phase-03-videos/TD-03) |
| `VIDEO_URL_TTL_SECONDS` | `storage` | TTL das URLs `GET` pré-assinadas de thumbnail, streaming e download; default `300`; `.env.test` usa valor curto (`2`) para o e2e verificar a expiração sem espera longa (per phase-03-videos/TD-10, TD-15) |
| `QUEUE_HOST` | `queue` | Nome do serviço de fila no Compose (`valkey`) (per phase-03-videos/TD-01) |
| `QUEUE_PORT` | `queue` | Porta do Valkey |
| `QUEUE_PREFIX` | `queue` | Prefixo das chaves BullMQ; prefixo de teste próprio em `.env.test` (per phase-03-videos/TD-15) |

O TTL das URLs de streaming/download e de thumbnail é constante de código, curto (per phase-03-videos/TD-10 — "URL GET pré-assinada de curta duração").

### API Contracts

Todas as rotas no `VideosController` (`@Controller('videos')`). O identificador de rota é sempre o `code` público (per phase-03-videos/TD-09); a PK interna nunca aparece em URL. Erros seguem o envelope `{ statusCode, error, message }` (per phase-02-auth/TD-07). Todas as operações documentadas com decoradores explícitos do `@nestjs/swagger` (`@ApiOperation`, `@ApiResponse` por status, envelope de erro), per openapi-docs-nestjs/TD-01.

#### POST /videos (SI-03.5)

Pré-cadastro do vídeo como rascunho + início do multipart (per phase-03-videos/TD-02, TD-03, TD-09). Exige autenticação (AMB-4). A API nunca recebe os bytes do vídeo (AMB-1).

**Request headers:**
- Authorization: Bearer {access_token}
- Content-Type: application/json

**Request body:**
- filename: string, required — 1..255 chars; extensão `.mp4` ou `.webm`
- content_type: string, required — `video/mp4` ou `video/webm`, coerente com a extensão (per phase-03-videos/TD-03)
- size_bytes: integer, required — ≥ 1 e ≤ `UPLOAD_MAX_BYTES` (per phase-03-videos/TD-03)

**Response 201:**
- code: string — código público de 11 chars (per phase-03-videos/TD-09)
- title: string
- processing_status: `"draft"`
- upload: object
  - part_size_bytes: integer — `UPLOAD_PART_SIZE_BYTES` (per phase-03-videos/TD-03)
  - part_count: integer — `ceil(size_bytes / part_size_bytes)`
  - expires_at: string (ISO-8601) — expiração das URLs abaixo (`UPLOAD_URL_TTL_SECONDS`)
  - part_urls: array of `{ part_number: integer, url: string }` — uma URL `PUT` pré-assinada por parte (1..part_count), assinada com o client de `S3_PUBLIC_ENDPOINT` (per phase-03-videos/TD-13)

**Error responses:**
- 401: sem access token válido (`JwtAuthGuard` global)
- 400 VALIDATION_ERROR: body falha a validação de schema
- 422 UNSUPPORTED_VIDEO_FORMAT: `content_type`/extensão fora da lista fechada (per phase-03-videos/TD-03)
- 422 UPLOAD_TOO_LARGE: `size_bytes` > `UPLOAD_MAX_BYTES` (per phase-03-videos/TD-03)

---

#### GET /videos/:code/upload (SI-03.6)

Estado do upload para retomada (per phase-03-videos/TD-02 — retomada via `ListParts`, sem servidor de estado adicional). Só o dono.

**Request headers:**
- Authorization: Bearer {access_token}

**Response 200:**
- code: string
- processing_status: `"draft" | "processing" | "ready" | "failed"`
- upload: object | null — `null` quando `processing_status ≠ draft`
  - part_size_bytes: integer
  - part_count: integer
  - expires_at: string (ISO-8601)
  - uploaded_parts: array of `{ part_number: integer, etag: string, size_bytes: integer }` — via `ListParts`
  - part_urls: array of `{ part_number: integer, url: string }` — URLs `PUT` novas só para as partes ainda não enviadas

**Error responses:**
- 401: sem access token válido
- 404 VIDEO_NOT_FOUND: `code` inexistente
- 403 VIDEO_ACCESS_DENIED: vídeo de outro canal

---

#### POST /videos/:code/upload/complete (SI-03.7.2)

Conclusão explícita do upload + enqueue do job após o commit, com `jobId` determinístico (per phase-03-videos/TD-04). Idempotente enquanto `processing_status = processing` (reenvio reenfileira com o mesmo `jobId`).

**Recuperação de conclusão interrompida** (per phase-03-videos/TD-04 — "repetir reconcilia o estado"): se o processo cair depois do `CompleteMultipartUpload` e antes do commit `draft → processing`, o vídeo fica em `draft` com o multipart já encerrado no storage. No reenvio, o storage responde `NoSuchUpload` (404 — "the multipart upload might have been aborted or completed", AWS `CompleteMultipartUpload`). Nesse caso a API **não** responde `UPLOAD_INCOMPLETE` direto: faz `HeadObject` em `storage_key`; se o objeto existe, trata o upload como concluído e segue o fluxo normal (conferência de tamanho, transição para `processing`, enqueue). Só sem objeto o erro vira 422 `UPLOAD_INCOMPLETE`.

**Request headers:**
- Authorization: Bearer {access_token}
- Content-Type: application/json

**Request body:**
- parts: array, required, 1..10000 itens — `{ part_number: integer ≥ 1, etag: string }` coletados pelo cliente nas respostas `PUT` (header `ETag`)

**Response 202:**
- code: string
- processing_status: `"processing"`

**Error responses:**
- 401: sem access token válido
- 400 VALIDATION_ERROR: body falha a validação de schema
- 404 VIDEO_NOT_FOUND: `code` inexistente
- 403 VIDEO_ACCESS_DENIED: vídeo de outro canal
- 409 UPLOAD_ALREADY_COMPLETED: `processing_status` ∈ {`ready`, `failed`}
- 422 UPLOAD_INCOMPLETE: o storage rejeita a lista de partes (parte ausente, `ETag` inválido, parte menor que o mínimo)
- 422 UPLOAD_SIZE_MISMATCH: `HeadObject` difere de `size_bytes` declarado; o objeto é removido e o vídeo vai para `failed` + `failure_reason` (per phase-03-videos/TD-03, TD-08)

---

#### GET /videos/:code (SI-03.9)

Representação pública de um vídeo processado — a "URL única" (per phase-03-videos/TD-09). Anônimo pode acessar (AMB-2). Só vídeos com `processing_status = ready` são visíveis; a regra de visibilidade/publicação é da Fase 04.

**Response 200:**
- code: string
- title: string
- duration_seconds: number
- width: integer
- height: integer
- thumbnail_url: string — URL `GET` pré-assinada de curta duração para `thumbnail_key` (per phase-03-videos/TD-10, TD-13)
- created_at: string (ISO-8601)

**Error responses:**
- 404 VIDEO_NOT_FOUND: `code` inexistente ou `processing_status ≠ ready`

---

#### GET /videos/:code/stream (SI-03.10)

Streaming por redirecionamento ao storage (per phase-03-videos/TD-10): o navegador segue o 302 e o storage atende `Range`/206. Anônimo pode acessar vídeos `ready` (AMB-2).

**Response 302:**
- Header `Location`: URL `GET` pré-assinada de curta duração para `storage_key`, assinada com o client de `S3_PUBLIC_ENDPOINT` (per phase-03-videos/TD-13)
- Header `Cache-Control: no-store`

**Error responses:**
- 404 VIDEO_NOT_FOUND: `code` inexistente ou `processing_status ≠ ready`

---

#### GET /videos/:code/download (SI-03.10)

Download do arquivo original, só pelo dono autenticado (AMB-3). O controle é deste endpoint (`Content-Disposition: attachment`), não um bloqueio aos bytes (AMB-3).

**Request headers:**
- Authorization: Bearer {access_token}

**Response 302:**
- Header `Location`: URL `GET` pré-assinada de curta duração para `storage_key`, com `ResponseContentDisposition: attachment; filename="{original_filename}"` (per phase-03-videos/TD-10)
- Header `Cache-Control: no-store`

**Error responses:**
- 401: sem access token válido
- 404 VIDEO_NOT_FOUND: `code` inexistente
- 403 VIDEO_ACCESS_DENIED: vídeo de outro canal
- 409 UPLOAD_NOT_COMPLETED: `processing_status = draft` (o original ainda não existe como objeto)

---

#### Validation Rules — videos

- `filename`: required, string, 1..255 chars, extensão (case-insensitive) `.mp4` ou `.webm` — violação de extensão → `UNSUPPORTED_VIDEO_FORMAT` (domínio), não `VALIDATION_ERROR`
- `content_type`: required, string; valor fora de {`video/mp4`, `video/webm`} ou incoerente com a extensão → `UNSUPPORTED_VIDEO_FORMAT` (per phase-03-videos/TD-03 — código de domínio no envelope)
- `size_bytes`: required, integer ≥ 1 (`VALIDATION_ERROR`); > `UPLOAD_MAX_BYTES` → `UPLOAD_TOO_LARGE`
- `parts`: required, array não vazio, ≤ 10000 itens; `part_number` inteiro 1..10000 e único na lista; `etag` string não vazia
- `:code`: string de 11 chars no alfabeto base64url (`[A-Za-z0-9_-]{11}`); formato inválido → 404 `VIDEO_NOT_FOUND` (não vaza diferença entre formato e inexistência)

### Authorization Matrix

"Owner" = usuário autenticado cujo canal é o `channel_id` do vídeo (AMB-4). Rotas anônimas usam `@Public()` sobre o `JwtAuthGuard` global (convenção da fase 02).

| Endpoint | Anonymous | Authenticated | Owner |
|----------|-----------|---------------|-------|
| POST /videos | ✗ | ✓ | n/a (cria vídeo no próprio canal) |
| GET /videos/:code/upload | ✗ | ✗ | ✓ |
| POST /videos/:code/upload/complete | ✗ | ✗ | ✓ |
| GET /videos/:code | ✓ (só `ready`) | ✓ (só `ready`) | ✓ (só `ready`) |
| GET /videos/:code/stream | ✓ (só `ready`) | ✓ (só `ready`) | ✓ (só `ready`) |
| GET /videos/:code/download | ✗ | ✗ | ✓ (`processing_status ≠ draft`) |

### Error Catalog

Envelope herdado: `{ statusCode, error, message }` via `DomainExceptionFilter` (per phase-02-auth/TD-07). Novas exceções estendem `DomainException` em `src/common/exceptions/domain.exception.ts`.

| errorCode | HTTP | Trigger |
|-----------|------|---------|
| UNSUPPORTED_VIDEO_FORMAT | 422 | Pré-cadastro com `content_type`/extensão fora de MP4/WebM ou incoerentes entre si (per phase-03-videos/TD-03) |
| UPLOAD_TOO_LARGE | 422 | Pré-cadastro com `size_bytes` > `UPLOAD_MAX_BYTES` (per phase-03-videos/TD-03) |
| VIDEO_NOT_FOUND | 404 | `code` inexistente ou com formato inválido; nas rotas públicas, também vídeo com `processing_status ≠ ready` |
| VIDEO_ACCESS_DENIED | 403 | Rota de dono acessada por usuário cujo canal não é o do vídeo (AMB-4, AMB-3) |
| UPLOAD_ALREADY_COMPLETED | 409 | Conclusão chamada com `processing_status` ∈ {`ready`, `failed`} (per phase-03-videos/TD-04, TD-08) |
| UPLOAD_INCOMPLETE | 422 | `CompleteMultipartUpload` rejeitado pelo storage (parte ausente, `ETag` inválido, parte pequena), ou `NoSuchUpload` sem objeto final no storage (per phase-03-videos/TD-02, TD-04) |
| UPLOAD_SIZE_MISMATCH | 422 | `HeadObject` do objeto montado difere do `size_bytes` declarado (per phase-03-videos/TD-03) |
| UPLOAD_NOT_COMPLETED | 409 | Download com `processing_status = draft` |
| VALIDATION_ERROR | 400 | Herdado — body/params falham a validação do `ValidationPipe` |

**Valores de `failure_reason`** (texto gravado pelo worker ou pela conclusão; não é errorCode HTTP, per phase-03-videos/TD-08):

| failure_reason | Origem |
|----------------|--------|
| `SIZE_MISMATCH` | Conclusão — `HeadObject` ≠ `size_bytes` |
| `UNSUPPORTED_FORMAT` | Worker — ffprobe encontrou container/codec fora da lista fechada (per phase-03-videos/TD-03) |
| `PROBE_FAILED` | Worker — ffprobe falhou ou não encontrou stream de vídeo |
| `THUMBNAIL_FAILED` | Worker — ffmpeg não gerou o frame |
| `PROCESSING_ERROR` | Worker — falha final após esgotar tentativas por erro transitório (storage, I/O) |

### Events/Messages

#### process-video (fila `video-processing`)

**Payload:**

```json
{ "videoId": "uuid" }
```

**Producer:** `VideosService` no endpoint `POST /videos/:code/upload/complete`, **após o commit** da transição `draft → processing`, com `jobId = videoId` (per phase-03-videos/TD-04). Fila registrada via `BullModule.registerQueue({ name: 'video-processing' })` e injetada com `@InjectQueue` (per phase-03-videos/TD-01). Conexão via `BullModule.forRootAsync` com a factory `queue` (`registerAs` + `ConfigType`, convenção da fase 01) e `prefix` = `QUEUE_PREFIX` (per phase-03-videos/TD-15).
**Consumer:** `VideoProcessingProcessor` (`@Processor('video-processing')` estendendo `WorkerHost`), carregado só pelo segundo entrypoint do worker (`src/worker.ts`), executado no container `video-worker` a partir do mesmo codebase `nestjs-project/` (per phase-03-videos/TD-05). Nos testes, o processor roda in-process contra a fila de teste (per phase-03-videos/TD-15).
**Trigger:** conclusão do upload multipart (per phase-03-videos/TD-04).
**Processamento** (per phase-03-videos/TD-06, TD-07, TD-08):
1. Carrega o vídeo; se `processing_status ≠ processing`, encerra sem efeito (segunda barreira de idempotência, complementar ao `jobId`).
2. Gera URL `GET` pré-assinada com o client de `S3_ENDPOINT` (interno) e executa `ffprobe` via `child_process.spawn` sem shell, argumentos fixos, lendo por Range da URL.
3. Valida container e codecs reais contra a lista fechada (MP4: H.264 + AAC; WebM: VP8/VP9 + Opus/Vorbis); divergência → `failed` + `UNSUPPORTED_FORMAT`, sem retry.
4. Executa `ffmpeg` com o filtro `thumbnail` a partir de um offset (constantes do worker: offset, N), saída JPEG com largura 1280 px e aspecto preservado, via stdout; grava `videos/{id}/thumbnail.jpg` (`PutObject`).
5. Persiste `duration_seconds`, `width`, `height`, `video_codec`, `audio_codec`, `thumbnail_key` e `processing_status = ready` em uma única atualização.

**Job options:** `jobId: videoId`, `attempts: 3`, `backoff: { type: 'exponential', delay: 1000 }`, `removeOnComplete: true`, `removeOnFail: false` (jobs removidos deixam de contar como duplicados — a guarda de status do passo 1 cobre o reenfileiramento após remoção).
**Falhas:** erros de validação de conteúdo (passo 3, `PROBE_FAILED` sem stream de vídeo, `THUMBNAIL_FAILED`) são não-retentáveis: o processor grava `failed` + `failure_reason` específico e em seguida lança `UnrecoverableError` (de `bullmq`), que move o job para o conjunto de falhos sem novas tentativas, ignorando `attempts` (BullMQ docs, "Stop retrying jobs"). Lançar qualquer outro erro dispara retry. Erros transitórios lançam erro comum e são retentados; na falha final (`@OnWorkerEvent('failed')` com tentativas esgotadas), grava `failed` + `PROCESSING_ERROR` **somente se o vídeo ainda estiver em `processing`** — guarda que impede sobrescrever o `failure_reason` específico já gravado, qualquer que seja o comportamento do evento `failed` para `UnrecoverableError`. O original permanece no storage em todos os casos (per phase-03-videos/TD-08).
**Delivery semantics:** at-least-once (per phase-03-videos/TD-01, TD-04) — idempotência garantida por `jobId` determinístico + guarda de `processing_status`.

---

## Dependency Map

```
SI-03.1 (root — Compose: valkey, minio, minio-init, ffmpeg)
└── SI-03.2 — depends on SI-03.1 (env de dev/teste aponta para os serviços e o bucket de teste)
    ├── SI-03.3 — depends on SI-03.2 (StorageModule consome a config storage)
    │   ├── SI-03.4 — depends on SI-03.3 (VideosModule importa StorageModule)
    │   │   ├── SI-03.5 — depends on SI-03.4 (POST /videos persiste Video e usa findByUserId)
    │   │   │   └── SI-03.6 — depends on SI-03.5 (retomada sobre o draft criado)
    │   │   │       ├── SI-03.7.2 — depends on SI-03.6 + SI-03.7.1 (conclusão usa findOwnedByCode e a fila)
    │   │   │       │   └── SI-03.8.2 — depends on SI-03.7.2 + SI-03.8.1 (processor consome o job publicado)
    │   │   │       │       ├── SI-03.8.3 — depends on SI-03.8.2 (worker carrega VideoProcessingModule)
    │   │   │       │       └── SI-03.9 — depends on SI-03.8.2 + SI-03.6 (só vídeos ready, com thumbnail)
    │   │   │       │           └── SI-03.10 — depends on SI-03.9 + SI-03.6 (stream/download por 302)
    │   │   │       │               └── SI-03.11 — depends on SI-03.10 + SI-03.8.3 (docs e openapi.json finais)
    │   │   └── SI-03.7.1 — depends on SI-03.4 + SI-03.2 (fila registrada no VideosModule)
    │   └── SI-03.8.1 — depends on SI-03.3 + SI-03.1 (ffprobe/ffmpeg lendo URL pré-assinada interna)
```

---

## Deliverables

- [ ] SI-03.1 — Infra: serviços de fila e object storage no Compose
- [ ] SI-03.2 — Configurar namespaces `storage`, `upload` e `queue` + env de teste
- [ ] SI-03.3 — Criar `StorageModule` (cliente S3 interno + público)
- [ ] SI-03.4 — Criar entidade `Video`, migration e `VideosModule`
- [ ] SI-03.5 — Endpoint POST /videos (pré-cadastro + início do multipart)
- [ ] SI-03.6 — Endpoint GET /videos/:code/upload (estado para retomada)
- [ ] SI-03.7.1 — Infra: `QueueModule` e fila `video-processing`
- [ ] SI-03.7.2 — Endpoint POST /videos/:code/upload/complete (conclusão + enqueue)
- [ ] SI-03.8.1 — Criar `MediaService` (ffprobe + thumbnail via ffmpeg)
- [ ] SI-03.8.2 — Criar `VideoProcessingProcessor` (consumer do `process-video`)
- [ ] SI-03.8.3 — Infra: entrypoint do worker e container `video-worker`
- [ ] SI-03.9 — Endpoint GET /videos/:code (URL única pública)
- [ ] SI-03.10 — Endpoints GET /videos/:code/stream e GET /videos/:code/download
- [ ] SI-03.11 — Docs: guia de testes com infra real e `openapi.json` atualizado

**Full test suites:**

- [ ] Backend tests pass (`cd nestjs-project && docker compose exec nestjs-api npm test -- --runInBand`)
- [ ] E2E tests pass (`cd nestjs-project && docker compose exec nestjs-api npm run test:e2e -- --runInBand`)
- [ ] Type/compilation checks pass (`cd nestjs-project && docker compose exec nestjs-api npx tsc --noEmit`)
- [ ] Lint passes (`cd nestjs-project && docker compose exec nestjs-api npm run lint`)
- [ ] Project builds successfully, com os dois entrypoints `dist/main.js` e `dist/worker.js` (`cd nestjs-project && docker compose exec nestjs-api npm run build`)
