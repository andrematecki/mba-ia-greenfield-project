---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.7.2
target_file: test/videos-upload-complete.e2e-spec.ts
---

# POST /videos/:code/upload/complete — Test Plan

## Application Overview

`POST /videos/:code/upload/complete` conclui o multipart upload no storage a partir da lista de partes (`part_number` + `ETag`) coletada pelo cliente, confere o tamanho real do objeto contra o `size_bytes` declarado, move o vídeo de `draft` para `processing` (zerando `upload_id`) e, só após o commit, publica o job `process-video` com `jobId` = id do vídeo. É idempotente com o vídeo em `processing` (reenfileira com o mesmo `jobId`, sem duplicar) e reconcilia uma conclusão interrompida (multipart já encerrado no storage → `NoSuchUpload` → `HeadObject` do objeto final). Só o dono acessa; `ready`/`failed` respondem `409`.

## Test Scenarios

### 1. Conclusão do upload e publicação do job

**Setup:** `beforeEach` `cleanAllTables(dataSource)` e limpeza da fila `video-processing` de teste (`queue.obliterate({ force: true })` ou equivalente sob o `QUEUE_PREFIX` de teste); bootstrap `Test.createTestingModule({ imports: [AppModule] }).compile()` com `ValidationPipe` global e `DomainExceptionFilter` + `ValidationExceptionFilter` aplicados explicitamente; infra real de teste (Postgres, MinIO bucket `streamtube-test`, Valkey); `Queue` obtida do app via `getQueueToken(VIDEO_PROCESSING_QUEUE)` para inspeção; nenhum worker consumindo a fila no processo de teste; usuário dono registrado, confirmado e logado; helper que pré-cadastra via POST /videos e envia todas as partes por `PUT` às `part_urls`, coletando os `ETag`s.

#### 1.1. conclusao-retorna-202-e-publica-job

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-25T15:19:00Z

**Steps:**
  1. Pré-cadastrar via POST /videos e enviar todas as partes, coletando `{ part_number, etag }`
    - expect: cada `PUT` responde `200` com `ETag`
  2. POST /videos/{code}/upload/complete com o `access_token` do dono e body `{ parts: [...todas as partes...] }`
    - expect: status `202`
    - expect: body `{ code, processing_status: "processing" }`
  3. Consultar a linha em `videos` e a fila de teste
    - expect: `processing_status = 'processing'` e `upload_id` nulo
    - expect: `queue.getJob(videoId)` existe com `name = "process-video"` e `data = { videoId }`

#### 1.2. repeticao-em-processing-e-idempotente

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-25T15:19:00Z

**Steps:**
  1. Concluir o upload como no cenário 1.1
    - expect: status `202`
  2. Repetir POST /videos/{code}/upload/complete com o mesmo body
    - expect: status `202` com `processing_status: "processing"`
  3. Inspecionar a fila de teste
    - expect: existe um único job para esse vídeo (`jobId` = id do vídeo; contagem de jobs `waiting` = 1)

#### 1.3. conclusao-interrompida-e-reconciliada

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-25T15:19:00Z

**Steps:**
  1. Pré-cadastrar via POST /videos e enviar todas as partes
    - expect: `PUT`s com `200` + `ETag`
  2. Concluir o multipart direto no storage (`CompleteMultipartUpload` via `StorageService`/client S3 de teste, com `storage_key` e `upload_id` da linha), mantendo a linha em `draft`
    - expect: o objeto `storage_key` existe no bucket; a linha continua `draft`
  3. POST /videos/{code}/upload/complete com o `access_token` do dono e a lista de partes
    - expect: status `202` com `processing_status: "processing"`
    - expect: a linha em `videos` fica `processing` com `upload_id` nulo e há job `process-video` com `jobId` = id do vídeo

### 2. Falhas de conclusão

**Setup:** mesmo do grupo 1.

#### 2.1. lista-sem-uma-parte-retorna-422-incompleto

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-25T15:19:00Z

**Steps:**
  1. Pré-cadastrar um vídeo de 2+ partes e enviar todas as partes
    - expect: `PUT`s com `200` + `ETag`
  2. POST /videos/{code}/upload/complete com a lista omitindo uma das partes enviadas
    - expect: status `422`
    - expect: `body.error` = `"UPLOAD_INCOMPLETE"`
    - expect: a linha permanece `processing_status = 'draft'` e nenhum job foi publicado

#### 2.2. tamanho-divergente-retorna-422-e-marca-failed

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-25T15:19:00Z

**Steps:**
  1. Pré-cadastrar via POST /videos declarando `size_bytes` maior que os bytes efetivamente enviados (ex.: 1 parte de `size_bytes - 1` bytes)
    - expect: `PUT` com `200` + `ETag`
  2. POST /videos/{code}/upload/complete com a lista de partes enviada
    - expect: status `422`
    - expect: `body.error` = `"UPLOAD_SIZE_MISMATCH"`
  3. Consultar a linha e o storage
    - expect: `processing_status = 'failed'` e `failure_reason = 'SIZE_MISMATCH'`
    - expect: `HeadObject(storage_key)` responde não encontrado (objeto removido)
    - expect: nenhum job publicado para o vídeo

#### 2.3. video-ready-ou-failed-retorna-409

**Covers AC:** #6
**Source:** auto
**Last sync:** 2026-12-25T15:19:00Z

**Steps:**
  1. Pré-cadastrar um vídeo e colocá-lo em `ready` (via `DataSource`)
    - expect: linha atualizada
  2. POST /videos/{code}/upload/complete com o `access_token` do dono e uma lista de partes qualquer válida em forma
    - expect: status `409`
    - expect: `body.error` = `"UPLOAD_ALREADY_COMPLETED"`
  3. Repetir os passos 1–2 com o vídeo em `failed`
    - expect: status `409` com `body.error` = `"UPLOAD_ALREADY_COMPLETED"`

### 3. Validação de schema e acesso

**Setup:** mesmo do grupo 1, mais um segundo usuário confirmado e logado (outro canal).

#### 3.1. parts-vazio-retorna-400

**Covers AC:** #7
**Source:** auto
**Last sync:** 2026-12-25T15:19:00Z

**Steps:**
  1. Pré-cadastrar um vídeo via POST /videos
    - expect: status `201`
  2. POST /videos/{code}/upload/complete com o `access_token` do dono e body `{ parts: [] }`
    - expect: status `400`
    - expect: `body.error` = `"VALIDATION_ERROR"`

#### 3.2. outro-canal-retorna-403-e-sem-token-401

**Covers AC:** #8
**Source:** auto
**Last sync:** 2026-12-25T15:19:00Z

**Steps:**
  1. Dono pré-cadastra um vídeo via POST /videos
    - expect: status `201`
  2. POST /videos/{code}/upload/complete com o `access_token` do segundo usuário e body válido em forma
    - expect: status `403`
    - expect: `body.error` = `"VIDEO_ACCESS_DENIED"`
  3. POST /videos/{code}/upload/complete sem header `Authorization`
    - expect: status `401`
  4. Consultar a linha
    - expect: o vídeo permanece `draft`
