---
libs:
  "@nestjs/bullmq":
    version: "^12.0.2"
    context7_id: "/nestjs/docs.nestjs.com"
    fetched_at: "2026-12-19T16:55:21-03:00"
  "bullmq":
    version: "^6.9.0"
    context7_id: "/websites/bullmq_io"
    fetched_at: "2026-12-19T16:55:21-03:00"
  "@aws-sdk/client-s3":
    version: "^3.1194.0"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-12-19T16:55:21-03:00"
  "@aws-sdk/s3-request-presigner":
    version: "^3.1194.0"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-12-19T16:55:21-03:00"
sources_mtime:
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-19T17:09:35-03:00"
---

# Library references — phase-03-videos

Trechos destilados via context7 para as superfícies usadas pelas TDs da fase. Versões = última publicada no npm em 2026-12-19.

### @nestjs/bullmq

_Usado por TD-01, TD-04, TD-05._ Peer deps: `@nestjs/common`/`@nestjs/core` `^10 || ^11 || ^12` (projeto em ^11 — compatível) e `bullmq` `^3 … ^6`.

- Configuração assíncrona com DI (seguir a convenção `registerAs` + `ConfigType` da fase 01 em vez de `ConfigService.get`):
  ```ts
  BullModule.forRootAsync({
    imports: [ConfigModule],
    useFactory: async (configService: ConfigService) => ({
      connection: { host: configService.get('QUEUE_HOST'), port: configService.get('QUEUE_PORT') },
    }),
    inject: [ConfigService],
  });
  ```
- Opções de `forRoot`: `connection`, `prefix` (prefixo de todas as chaves; default `bull` — é o mecanismo de isolamento de fila de teste de TD-15), `defaultJobOptions`, `settings`, `extraOptions`. Exceto `extraOptions`, vão direto para o construtor `Queue` do BullMQ.
- Consumer: classe `@Processor('nome')` estendendo `WorkerHost` (método `process(job)`); eventos via `@OnWorkerEvent('active' | 'completed' | 'failed' …)` no worker ou `@OnQueueEvent` em listener dedicado.
- Fila registrada por módulo com `BullModule.registerQueue({ name })`; o producer injeta com `@InjectQueue(name)`.

### bullmq

_Usado por TD-01, TD-04, TD-08._

- **Servidor:** Redis ≥ 6.2 ou compatível (Valkey, Dragonfly). **`maxmemory-policy noeviction` é obrigatório** — é a única política que garante comportamento correto das filas.
- **jobId customizado (TD-04, `jobId = videoId`):** precisa ser único na fila; adicionar um job com id existente é ignorado. **Não pode conter `:` e não pode ser só dígitos** — com PK UUID (convenção do projeto) está ok. Jobs removidos (manualmente ou por `removeOnComplete`/`removeOnFailed`) **deixam de contar como duplicados**: o mesmo id pode ser reenfileirado depois da remoção. O `plan-build` deve considerar isso ao escolher `removeOnComplete`/`removeOnFailed` e a guarda de status no banco (TD-08) como segunda barreira de idempotência.
- Alternativa `deduplication: { id, ttl? }`: ignora jobs com o mesmo id enquanto o anterior não terminou (emite evento `deduplicated`).
- Retry: `attempts` + `backoff: { type: 'exponential' | 'fixed', delay }`. Sem `attempts` o job falho não é retentado; sem `backoff` é retentado na hora. Falha final → evento `failed` (onde TD-08 grava `failed` + `failure_reason`).
  ```ts
  await queue.add('process-video', data, { jobId: videoId, attempts: 3, backoff: { type: 'exponential', delay: 1000 } });
  ```

### @aws-sdk/client-s3

_Usado por TD-02, TD-03, TD-04, TD-06, TD-10, TD-11, TD-12, TD-13._

- Endpoint S3-compatível: `new S3Client({ endpoint, forcePathStyle: true, region, credentials: { accessKeyId, secretAccessKey } })`. `forcePathStyle` vem **só** das opções do construtor (sem env/shared config); default `false` — obrigatório `true` para MinIO.
- **Checksums (revisão de TD-11):** `requestChecksumCalculation` e `responseChecksumValidation` aceitam `'WHEN_SUPPORTED'` (default desde v3.729.0, CRC32) ou `'WHEN_REQUIRED'`. A fase usa `'WHEN_REQUIRED'` nos dois. Referência: aws-sdk-js-v3 issue #6810 / `supplemental-docs/MD5_FALLBACK.md` (`DeleteObjects` é a operação afetada conhecida em serviços de terceiros).
- Multipart: `CreateMultipartUploadCommand` → `UploadPartCommand` (por parte, via URL pré-assinada) → `ListPartsCommand` (retomada, TD-02) → `CompleteMultipartUploadCommand` com `MultipartUpload.Parts = [{ PartNumber, ETag }]`; `AbortMultipartUploadCommand` para descartar. `HeadObjectCommand` confere o tamanho final (TD-03).
- **ETag e CORS:** cada `UploadPart` precisa devolver o `ETag`; para upload pelo navegador o CORS do bucket deve **expor o header `ETag`** (provisionamento de TD-14).

### @aws-sdk/s3-request-presigner

_Usado por TD-02, TD-06, TD-10, TD-13._

- `getSignedUrl(client, command, { expiresIn })` — `expiresIn` em segundos, default **900** (15 min) quando omitido; opções (`signingDate`, `expiresIn`) são repassadas ao presigner SigV4.
  ```ts
  const url = await getSignedUrl(publicClient, new UploadPartCommand({ Bucket, Key, UploadId, PartNumber }), { expiresIn: ttl });
  const play = await getSignedUrl(publicClient, new GetObjectCommand({ Bucket, Key }), { expiresIn: ttl });
  ```
- O host da URL vem do `endpoint` do client usado para assinar: URLs entregues ao navegador são assinadas com um client configurado com `S3_PUBLIC_ENDPOINT`; o worker (TD-06) e as operações servidor-a-servidor usam o client de `S3_ENDPOINT` (TD-13). No ambiente de teste os dois apontam para `http://minio:9000` (revisão de TD-15).
- Download (TD-10 + AMB-3): `GetObjectCommand` aceita `ResponseContentDisposition: 'attachment; filename="…"'` para forçar download na URL pré-assinada.
