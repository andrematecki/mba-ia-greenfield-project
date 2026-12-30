---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.6
target_file: test/videos-upload-state.e2e-spec.ts
---

# GET /videos/:code/upload — Test Plan

## Application Overview

`GET /videos/:code/upload` permite ao dono retomar um upload interrompido sem servidor de estado adicional: em `draft`, devolve as partes já recebidas pelo storage (via `ListParts`) e URLs `PUT` pré-assinadas novas só para as partes que faltam, com novo `expires_at`; fora de `draft`, devolve `upload: null`. A rota é só do dono (canal do usuário = `channel_id` do vídeo); `code` com formato inválido ou inexistente responde `404 VIDEO_NOT_FOUND` sem distinguir os casos.

## Test Scenarios

### 1. GET /videos/:code/upload — estado para retomada pelo dono

**Setup:** `beforeEach` `cleanAllTables(dataSource)`; bootstrap `Test.createTestingModule({ imports: [AppModule] }).compile()` com `ValidationPipe` global e `DomainExceptionFilter` + `ValidationExceptionFilter` aplicados explicitamente; infra real de teste (Postgres, MinIO bucket `streamtube-test`); usuário dono registrado, confirmado e logado (`access_token`); vídeo pré-cadastrado via `POST /videos` com `size_bytes` que gere 3 partes (`2 * part_size_bytes + 1`).

#### 1.1. retomada-lista-parte-enviada-e-urls-das-faltantes

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-25T15:19:00Z

**Steps:**
  1. POST /videos autenticado com `{ filename: "clip.mp4", content_type: "video/mp4", size_bytes: 2 * part_size_bytes + 1 }`
    - expect: status `201` com `upload.part_count = 3`
  2. `PUT` de `part_size_bytes` bytes em `part_urls[0].url` (parte 1) direto no storage
    - expect: status `200` com header `ETag`
  3. GET /videos/{code}/upload com `Authorization: Bearer {access_token}` do dono
    - expect: status `200`
    - expect: `processing_status` = `"draft"`
    - expect: `upload.uploaded_parts` = `[{ part_number: 1, etag: <ETag do passo 2>, size_bytes: part_size_bytes }]`
    - expect: `upload.part_urls` tem exatamente 2 itens, com `part_number` 2 e 3
    - expect: `upload.part_size_bytes`, `upload.part_count = 3` e `upload.expires_at` (ISO-8601 no futuro) presentes

#### 1.2. video-em-processing-retorna-upload-null

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-25T15:19:00Z

**Steps:**
  1. Pré-cadastrar um vídeo via POST /videos e colocá-lo em `processing` (via `DataSource`: `processing_status = 'processing'`, `upload_id = NULL`)
    - expect: linha atualizada
  2. GET /videos/{code}/upload com o `access_token` do dono
    - expect: status `200`
    - expect: `processing_status` = `"processing"`
    - expect: `upload` = `null`

### 2. GET /videos/:code/upload — acesso e identificador

**Setup:** mesmo do grupo 1, mais um segundo usuário confirmado e logado (outro canal).

#### 2.1. usuario-de-outro-canal-retorna-403

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-25T15:19:00Z

**Steps:**
  1. Dono pré-cadastra um vídeo via POST /videos
    - expect: status `201`
  2. GET /videos/{code}/upload com o `access_token` do segundo usuário
    - expect: status `403`
    - expect: `body.error` = `"VIDEO_ACCESS_DENIED"`

#### 2.2. codigo-inexistente-ou-invalido-retorna-404

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-25T15:19:00Z

**Steps:**
  1. GET /videos/AAAAAAAAAAA/upload autenticado (código com formato válido, inexistente)
    - expect: status `404`
    - expect: `body.error` = `"VIDEO_NOT_FOUND"`
  2. GET /videos/curto/upload autenticado (formato inválido)
    - expect: status `404`
    - expect: `body.error` = `"VIDEO_NOT_FOUND"`

#### 2.3. sem-access-token-retorna-401

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-25T15:19:00Z

**Steps:**
  1. Dono pré-cadastra um vídeo via POST /videos
    - expect: status `201`
  2. GET /videos/{code}/upload sem header `Authorization`
    - expect: status `401`
