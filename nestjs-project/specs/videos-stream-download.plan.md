---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.10
target_file: test/videos-stream-download.e2e-spec.ts
---

# GET /videos/:code/stream e GET /videos/:code/download — Test Plan

## Application Overview

Streaming e download são entregues por redirecionamento `302` para URLs `GET` pré-assinadas de curta duração (`VIDEO_URL_TTL_SECONDS`, signer de `S3_PUBLIC_ENDPOINT`), com `Cache-Control: no-store`; `Range`/`206` e a transferência dos bytes ficam com o storage. `GET /videos/:code/stream` é anônimo e só atende vídeos `ready` (`404 VIDEO_NOT_FOUND` caso contrário). `GET /videos/:code/download` é só do dono, para qualquer status ≠ `draft` (`409 UPLOAD_NOT_COMPLETED` em `draft`), e a URL carrega `Content-Disposition: attachment; filename="{original_filename}"`.

## Test Scenarios

### 1. GET /videos/:code/stream

**Setup:** `beforeEach` `cleanAllTables(dataSource)`; bootstrap `Test.createTestingModule({ imports: [AppModule] }).compile()` com `ValidationPipe` global e `DomainExceptionFilter` + `ValidationExceptionFilter` aplicados explicitamente; infra real de teste (Postgres, MinIO bucket `streamtube-test`); usuário dono registrado, confirmado e logado; helper que pré-cadastra via POST /videos, envia e conclui o multipart (objeto original em `storage_key` com bytes conhecidos ≥ 1024) e ajusta o status via `DataSource`; supertest **sem** seguir redirects (inspeciona o `302`), e HTTP client direto para seguir o `Location`.

#### 1.1. stream-de-video-ready-redireciona-302

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-25T15:19:00Z

**Steps:**
  1. Preparar um vídeo `ready` com o original no bucket
    - expect: linha em `ready`
  2. GET /videos/{code}/stream sem header `Authorization`
    - expect: status `302`
    - expect: header `Location` com host igual ao de `S3_PUBLIC_ENDPOINT`
    - expect: header `Cache-Control: no-store`

#### 1.2. location-do-stream-atende-range-206

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-25T15:19:00Z

**Steps:**
  1. GET /videos/{code}/stream anônimo para um vídeo `ready`
    - expect: status `302` com `Location`
  2. `GET` no `Location` com header `Range: bytes=0-1023`
    - expect: status `206`
    - expect: corpo com exatamente 1024 bytes, iguais aos primeiros 1024 bytes do original enviado

#### 1.3. stream-fora-de-ready-retorna-404

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-25T15:19:00Z

**Steps:**
  1. Para cada status `draft`, `processing` e `failed`: preparar o vídeo nesse status e chamar GET /videos/{code}/stream anônimo
    - expect: status `404`
    - expect: `body.error` = `"VIDEO_NOT_FOUND"`

### 2. GET /videos/:code/download

**Setup:** mesmo do grupo 1, mais um segundo usuário confirmado e logado (outro canal); pré-cadastro com `filename: "meu clip.mp4"` para verificar o `original_filename` no `Content-Disposition`.

#### 2.1. download-pelo-dono-redireciona-com-attachment

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-25T15:19:00Z

**Steps:**
  1. Preparar um vídeo `ready` com o original no bucket
    - expect: linha em `ready`
  2. GET /videos/{code}/download com o `access_token` do dono
    - expect: status `302` com `Location` e `Cache-Control: no-store`
  3. `GET` no `Location`
    - expect: status `200`
    - expect: header `Content-Disposition` = `attachment; filename="meu clip.mp4"`
  4. Repetir os passos 2–3 com o vídeo em `processing` e em `failed`
    - expect: `302` e, seguindo o `Location`, `200` com o mesmo `Content-Disposition`

#### 2.2. download-de-draft-retorna-409

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-25T15:19:00Z

**Steps:**
  1. Pré-cadastrar um vídeo via POST /videos (fica `draft`)
    - expect: status `201`
  2. GET /videos/{code}/download com o `access_token` do dono
    - expect: status `409`
    - expect: `body.error` = `"UPLOAD_NOT_COMPLETED"`

#### 2.3. download-por-outro-canal-403-e-sem-token-401

**Covers AC:** #6
**Source:** auto
**Last sync:** 2026-12-25T15:19:00Z

**Steps:**
  1. Preparar um vídeo `ready` do dono
    - expect: linha em `ready`
  2. GET /videos/{code}/download com o `access_token` do segundo usuário
    - expect: status `403`
    - expect: `body.error` = `"VIDEO_ACCESS_DENIED"`
  3. GET /videos/{code}/download sem header `Authorization`
    - expect: status `401`
