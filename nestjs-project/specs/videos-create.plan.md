---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.5
target_file: test/videos-create.e2e-spec.ts
---

# POST /videos — Test Plan

## Application Overview

`POST /videos` pré-cadastra um vídeo como rascunho (`draft`) no canal do usuário autenticado e inicia o multipart upload no object storage, devolvendo o `code` público de 11 chars e uma URL `PUT` pré-assinada por parte (assinada com o client de `S3_PUBLIC_ENDPOINT`). A API nunca recebe os bytes do vídeo. Formato (extensão + MIME coerentes, lista fechada MP4/WebM) e limite de tamanho (`UPLOAD_MAX_BYTES`) são regras de domínio (`422`); a forma do body é validada pelo `ValidationPipe` (`400 VALIDATION_ERROR`). Erros seguem o envelope `{ statusCode, error, message }`, com o errorCode em `error`.

## Test Scenarios

### 1. POST /videos — pré-cadastro + início do multipart

**Setup:** `beforeEach` `cleanAllTables(dataSource)`; bootstrap `Test.createTestingModule({ imports: [AppModule] }).compile()` com `ValidationPipe` global (`whitelist`, `forbidNonWhitelisted`, `transform`) e `DomainExceptionFilter` + `ValidationExceptionFilter` aplicados explicitamente; infra real de teste (Postgres, MinIO bucket `streamtube-test`, Valkey com `QUEUE_PREFIX` de teste); usuário registrado, confirmado e logado via fluxo de `/auth` para obter `access_token` (o canal é criado no cadastro).

#### 1.1. pre-cadastro-retorna-201-com-part-urls

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-25T15:19:00Z

**Steps:**
  1. POST /videos com `Authorization: Bearer {access_token}` e body `{ filename: "clip.mp4", content_type: "video/mp4", size_bytes: 20971520 }`
    - expect: status `201`
    - expect: `code` é string de 11 chars casando `[A-Za-z0-9_-]{11}`
    - expect: `title` = `"clip"` e `processing_status` = `"draft"`
    - expect: `upload.part_count` = `Math.ceil(20971520 / upload.part_size_bytes)`
    - expect: `upload.part_urls` tem `part_count` itens, com `part_number` de 1..`part_count` e `url` string
    - expect: `upload.expires_at` é ISO-8601 no futuro
    - expect: a resposta não contém `id`, `storage_key` nem `upload_id`

#### 1.2. pre-cadastro-persiste-draft-no-canal-do-usuario

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-25T15:19:00Z

**Steps:**
  1. POST /videos autenticado com body válido `{ filename: "clip.mp4", content_type: "video/mp4", size_bytes: 20971520 }`
    - expect: status `201`
  2. Consultar a linha em `videos` pelo `code` devolvido (via `DataSource`)
    - expect: `processing_status = 'draft'`
    - expect: `upload_id` não nulo
    - expect: `storage_key = videos/{id}/original.mp4` (com o `id` interno da linha)
    - expect: `channel_id` = id do canal do usuário autenticado

#### 1.3. part-url-aceita-put-e-devolve-etag

**Covers AC:** #8
**Source:** auto
**Last sync:** 2026-12-25T15:19:00Z

**Steps:**
  1. POST /videos autenticado com body válido `{ filename: "clip.mp4", content_type: "video/mp4", size_bytes: 20971520 }`
    - expect: status `201`
  2. `PUT` de um buffer de 5 MiB em `upload.part_urls[0].url` (HTTP client direto ao storage; em ambiente de teste a URL pública deve ser alcançável a partir do container)
    - expect: status `200` do storage
    - expect: header `ETag` presente e não vazio

### 2. POST /videos — regras de domínio (formato e tamanho)

**Setup:** mesmo do grupo 1 (DB limpo + `AppModule` + `access_token` de usuário confirmado).

#### 2.1. mime-fora-da-lista-retorna-422

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-25T15:19:00Z

**Steps:**
  1. POST /videos autenticado com body `{ filename: "clip.mp4", content_type: "video/x-msvideo", size_bytes: 20971520 }`
    - expect: status `422`
    - expect: `body.error` = `"UNSUPPORTED_VIDEO_FORMAT"`
    - expect: nenhuma linha criada em `videos`

#### 2.2. extensao-incoerente-com-mime-retorna-422

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-25T15:19:00Z

**Steps:**
  1. POST /videos autenticado com body `{ filename: "clip.mp4", content_type: "video/webm", size_bytes: 20971520 }`
    - expect: status `422`
    - expect: `body.error` = `"UNSUPPORTED_VIDEO_FORMAT"`
    - expect: nenhuma linha criada em `videos`

#### 2.3. tamanho-acima-do-limite-retorna-422

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-25T15:19:00Z

**Steps:**
  1. POST /videos autenticado com body `{ filename: "clip.mp4", content_type: "video/mp4", size_bytes: UPLOAD_MAX_BYTES + 1 }` (valor lido da config `upload` de teste)
    - expect: status `422`
    - expect: `body.error` = `"UPLOAD_TOO_LARGE"`
    - expect: nenhuma linha criada em `videos`

### 3. POST /videos — validação de schema e autenticação

**Setup:** mesmo do grupo 1.

#### 3.1. body-sem-size-bytes-retorna-400

**Covers AC:** #6
**Source:** auto
**Last sync:** 2026-12-25T15:19:00Z

**Steps:**
  1. POST /videos autenticado com body `{ filename: "clip.mp4", content_type: "video/mp4" }`
    - expect: status `400`
    - expect: `body.error` = `"VALIDATION_ERROR"`

#### 3.2. sem-access-token-retorna-401

**Covers AC:** #7
**Source:** auto
**Last sync:** 2026-12-25T15:19:00Z

**Steps:**
  1. POST /videos sem header `Authorization`, com body válido
    - expect: status `401`
    - expect: nenhuma linha criada em `videos`
