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

<!-- SIs will be written in Phase B -->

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

#### POST /videos/:code/upload/complete (SI-03.7)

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

<!-- phase-a-complete -->

## Dependency Map

<!-- Dep Map will be written in Phase B -->

---

## Deliverables

<!-- Deliverables will be written in Phase B -->
