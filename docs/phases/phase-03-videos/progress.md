# phase-03-videos — Progress

**Status:** in_progress
**SIs:** 2/14 completed

### SI-03.1 — Infra: serviços de fila e object storage no Compose
- **Status:** completed
- **Tests:** no tests (Infra) — ACs verificados manualmente: valkey/minio healthy, minio-init Exited (0) em duas execuções, `noeviction`, buckets `streamtube`/`streamtube-test` criados, GET anônimo → 403, `ffprobe`/`ffmpeg -version` OK, imagens Chainguard por `@sha256:`
- **Observations:**
  - A imagem `cgr.dev/chainguard/minio-client` não tem shell, então `minio-init` roda um único comando `mc`: o alias vem de `MC_HOST_local` (equivalente documentado de `mc alias set`) e um só `mc mb --ignore-existing local/streamtube local/streamtube-test` cria os dois buckets.
  - O CORS do MinIO community é global, não por bucket (`BucketCORS` não é suportado, per context7 /minio/minio). Configurado no serviço `minio` via `MINIO_API_CORS_ALLOW_ORIGIN=http://localhost:3001` (origem do next-frontend), e não no `minio-init`. O servidor já expõe `Etag` em `Access-Control-Expose-Headers` (verificado).
  - A imagem Chainguard do MinIO não traz `curl` nem `grep`; o healthcheck usa só bash (`/dev/tcp` + `read`) contra `/minio/health/live`.
  - Credenciais do MinIO (`streamtube` / `streamtube-secret`) ficam inline no `compose.yaml`, seguindo o padrão do serviço `db`; o SI-03.2 deve usá-las no `.env`.

### SI-03.2 — Configurar namespaces `storage`, `upload` e `queue` + env de teste
- **Status:** completed
- **Tests:** 25 passing (`env.validation.integration-spec.ts` + `test-env.integration-spec.ts`); `tsc --noEmit` exit 0
- **Observations:**
  - `UPLOAD_PART_SIZE_BYTES`, `UPLOAD_URL_TTL_SECONDS` e `QUEUE_PREFIX` ficaram como obrigatórios no Joi, porque o plano não define default para eles. Valores de dev escolhidos: parte de 64 MiB, TTL de upload de 3600 s, prefixo `streamtube`. `S3_FORCE_PATH_STYLE` usa default `'false'`, seguindo o padrão de `SWAGGER_ENABLED`; o `.env` define `true`.
  - O `compose.yaml` não precisou mudar: o `nestjs-api` lê o `.env` via `ConfigModule`/dotenv, e as credenciais do MinIO já estavam inline no Compose (SI-03.1).
  - `test/setup-env.ts` importa `dotenv`, que não é dependência direta no `package.json`: resolve para o 16.6.1 transitivo, o mesmo de que o antigo `dotenv/config` já dependia. Declarar `dotenv` como devDependency é um follow-up fora de escopo.
  - No `test/jest-e2e.json` o `setupFiles` usa `<rootDir>/setup-env.ts`, e não `<rootDir>/../test/setup-env.ts`: ali o `rootDir` já é `test/`. O caminho resolvido foi verificado (`/home/node/app/test/setup-env.ts`).
  - Os factories com valor obrigatório usam `process.env.X as string`; a presença é garantida pelo Joi, que roda antes do `load`.

### SI-03.3 — Criar `StorageModule` (cliente S3 interno + público)
- **Status:** pending
- **Tests:** —
- **Observations:** —

### SI-03.4 — Criar entidade `Video`, migration e `VideosModule`
- **Status:** pending
- **Tests:** —
- **Observations:** —

### SI-03.5 — Endpoint POST /videos (pré-cadastro + início do multipart)
- **Status:** pending
- **Tests:** —
- **Observations:** —

### SI-03.6 — Endpoint GET /videos/:code/upload (estado para retomada)
- **Status:** pending
- **Tests:** —
- **Observations:** —

### SI-03.7.1 — Infra: `QueueModule` e fila `video-processing`
- **Status:** pending
- **Tests:** —
- **Observations:** —

### SI-03.7.2 — Endpoint POST /videos/:code/upload/complete (conclusão + enqueue)
- **Status:** pending
- **Tests:** —
- **Observations:** —

### SI-03.8.1 — Criar `MediaService` (ffprobe + thumbnail via ffmpeg)
- **Status:** pending
- **Tests:** —
- **Observations:** —

### SI-03.8.2 — Criar `VideoProcessingProcessor` (consumer do `process-video`)
- **Status:** pending
- **Tests:** —
- **Observations:** —

### SI-03.8.3 — Infra: entrypoint do worker e container `video-worker`
- **Status:** pending
- **Tests:** —
- **Observations:** —

### SI-03.9 — Endpoint GET /videos/:code (URL única pública)
- **Status:** pending
- **Tests:** —
- **Observations:** —

### SI-03.10 — Endpoints GET /videos/:code/stream e GET /videos/:code/download
- **Status:** pending
- **Tests:** —
- **Observations:** —

### SI-03.11 — Docs: guia de testes com infra real e `openapi.json` atualizado
- **Status:** pending
- **Tests:** —
- **Observations:** —
