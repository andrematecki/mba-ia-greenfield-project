---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.9
target_file: test/videos-public.e2e-spec.ts
---

# GET /videos/:code — Test Plan

## Application Overview

`GET /videos/:code` é a "URL única" pública de um vídeo processado: rota anônima (`@Public()`) que devolve `code`, `title`, `duration_seconds`, `width`, `height`, `created_at` e uma `thumbnail_url` pré-assinada de curta duração (`VIDEO_URL_TTL_SECONDS`, signer público). Só vídeos `ready` são visíveis; `draft`, `processing`, `failed`, código inexistente ou com formato inválido respondem todos `404 VIDEO_NOT_FOUND`, sem distinguir os casos — inclusive para o dono autenticado. Identificadores internos (`id`, `storage_key`, `upload_id`, `channel_id`) nunca aparecem na resposta.

## Test Scenarios

### 1. GET /videos/:code — representação pública de vídeo ready

**Setup:** `beforeEach` `cleanAllTables(dataSource)`; bootstrap `Test.createTestingModule({ imports: [AppModule] }).compile()` com `ValidationPipe` global e `DomainExceptionFilter` + `ValidationExceptionFilter` aplicados explicitamente; infra real de teste (Postgres, MinIO bucket `streamtube-test`); usuário dono registrado, confirmado e logado; helper que pré-cadastra via POST /videos e leva o vídeo a `ready` via `DataSource` (metadados `duration_seconds`, `width`, `height`, `video_codec`, `audio_codec`, `thumbnail_key = videos/{id}/thumbnail.jpg`) gravando um JPEG de teste em `thumbnail_key` com `Content-Type: image/jpeg`.

#### 1.1. video-ready-anonimo-retorna-200

**Covers AC:** #1, #5
**Source:** auto
**Last sync:** 2026-12-25T15:19:00Z

**Steps:**
  1. Preparar um vídeo `ready` com thumbnail no bucket
    - expect: linha em `ready` e objeto da thumbnail presente
  2. GET /videos/{code} sem header `Authorization`
    - expect: status `200`
    - expect: body contém `code`, `title`, `duration_seconds`, `width`, `height`, `created_at` (ISO-8601) e `thumbnail_url`
    - expect: body não contém `id`, `storage_key`, `upload_id` nem `channel_id`

#### 1.2. thumbnail-url-serve-jpeg-e-expira

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-25T15:19:00Z

**Steps:**
  1. GET /videos/{code} anônimo para um vídeo `ready`
    - expect: status `200` com `thumbnail_url`
  2. `GET` direto na `thumbnail_url`
    - expect: status `200` com `Content-Type: image/jpeg`
  3. Aguardar `VIDEO_URL_TTL_SECONDS` + 1s (o `.env.test` define `VIDEO_URL_TTL_SECONDS=2`, então ~3s; fake timer não se aplica — a expiração é do storage) e repetir o `GET` na mesma URL
    - expect: status `403`

#### 1.3. codes-distintos-devolvem-o-proprio-video

**Covers AC:** #6
**Source:** auto
**Last sync:** 2026-12-25T15:19:00Z

**Steps:**
  1. Pré-cadastrar dois vídeos em sequência via POST /videos (`filename` distintos) e levar ambos a `ready`
    - expect: os dois `code`s retornados são diferentes
  2. GET /videos/{code1} e GET /videos/{code2} anônimos
    - expect: ambos `200`
    - expect: cada resposta traz o próprio `code` e o `title` do respectivo vídeo

### 2. GET /videos/:code — não visível

**Setup:** mesmo do grupo 1.

#### 2.1. status-diferente-de-ready-retorna-404-ate-para-o-dono

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-25T15:19:00Z

**Steps:**
  1. Pré-cadastrar um vídeo (fica `draft`)
    - expect: status `201`
  2. GET /videos/{code} com o `access_token` do dono
    - expect: status `404` com `body.error` = `"VIDEO_NOT_FOUND"`
  3. Colocar o vídeo em `processing` (via `DataSource`) e repetir GET /videos/{code} anônimo e com o dono
    - expect: ambos `404` com `body.error` = `"VIDEO_NOT_FOUND"`
  4. Colocar o vídeo em `failed` e repetir
    - expect: ambos `404` com `body.error` = `"VIDEO_NOT_FOUND"`

#### 2.2. codigo-inexistente-ou-invalido-retorna-404

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-25T15:19:00Z

**Steps:**
  1. GET /videos/AAAAAAAAAAA anônimo (formato válido, inexistente)
    - expect: status `404` com `body.error` = `"VIDEO_NOT_FOUND"`
  2. GET /videos/x anônimo (formato inválido)
    - expect: status `404` com `body.error` = `"VIDEO_NOT_FOUND"`
