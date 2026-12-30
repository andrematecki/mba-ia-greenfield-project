# phase-03-videos — Progress

**Status:** in_progress
**SIs:** 14/14 completed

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
- **Status:** completed
- **Tests:** 10 passing (`storage.module.spec.ts` + `storage.service.integration-spec.ts`); `tsc --noEmit` exit 0; eslint nos arquivos novos limpo
- **Observations:**
  - O `npm install` gravou `^3.1197.0` no `package.json`; ajustado para o range do plano (`^3.1194.0`), e o lock resolve 3.1197.0 nos dois pacotes.
  - `listParts` pagina manualmente por `IsTruncated` em vez de usar `paginateListParts`. O paginador do SDK só para quando `NextPartNumberMarker` vem ausente, e o MinIO devolve esse marcador também na última página, o que fazia o laço não terminar (o teste travava).
  - Os tokens dos dois clients (`S3_INTERNAL_CLIENT`, `S3_PUBLIC_CLIENT`) ficam em `src/storage/storage.constants.ts`. `storage.errors.ts` também exporta `translateStorageError` e `isNotFoundError` (`NotFound`/`NoSuchKey` → `headObject` devolve `null`).
  - Os erros do módulo (`StorageNoSuchUploadError`, `StorageInvalidPartsError`) estendem `Error`, e não `DomainException`: o `VideosService` (SI-03.7.2) os traduz nos errorCodes HTTP.
  - `src/test/minio.ts` recusa limpar um bucket cujo nome não termine em `-test`, para não apagar o bucket de dev se o `.env.test` não for carregado. Também exporta `createTestS3Client()`.
  - No `.env.test` os dois endpoints são `minio:9000`. Por isso o teste de host do `presignUploadParts` sobrescreve `storage.publicEndpoint` com um host distinto, para provar que a URL usa o client público.
  - `presignUploadParts` devolve `{ partNumber, url }[]` e `listParts` devolve `{ partNumber, etag, sizeBytes }[]`; o mapeamento para snake_case do contrato HTTP fica com o SI-03.5/03.6.

### SI-03.4 — Criar entidade `Video`, migration e `VideosModule`
- **Status:** completed
- **Tests:** 16 passing (`video.entity.integration-spec.ts`, `migrations.integration-spec.ts`, `video-code.util.spec.ts`, `channels.service.integration-spec.ts`, `videos.module.spec.ts`); `tsc --noEmit` exit 0; eslint sem erros
- **Observations:**
  - `id` continua `@PrimaryGeneratedColumn('uuid')` (DEFAULT `uuid_generate_v4()` no banco), mas o valor atribuído pela aplicação antes do `save` é respeitado. O teste de entidade prova isso com `randomUUID()` + `storage_key` composto.
  - `VideosService` foi criado vazio (stub) porque o módulo precisa exportá-lo. A lógica entra a partir do SI-03.5.
  - Migration gerada: `1798251770215-CreateVideos.ts`, formatada com prettier e aplicada no banco de dev/teste com `migration:run`.
  - O teste de revert do `migrations.integration-spec.ts` agora desfaz a `CreateVideos` (antes desfazia a `CreateAuthTokens`). Ele verifica a ausência da tabela `videos` e do tipo `videos_processing_status_enum`, e que as tabelas de token continuam no banco.
  - `cleanAllTables` passou a fazer `DELETE FROM "videos"`, então toda suíte que o usa depende de a tabela existir (migration aplicada). As suítes que sobem DataSource com `synchronize: true` sem `Video` nas entidades não criam a tabela.
  - Revisão: removido `enumName` explícito da coluna `processing_status` — com ele o `migration:generate --dryrun` acusava recriar o enum com os mesmos valores (falso positivo do TypeORM 0.3); sem ele o nome padrão é idêntico (`videos_processing_status_enum`), a migration não muda e o dry-run retorna "No changes", alinhado ao padrão da `verification_tokens` (fase 02).
  - Warnings de lint já existentes em `channels.service.spec.ts` e `create-test-data-source.ts` (`no-unsafe-*`, `Function` type) ficaram fora de escopo.

### SI-03.5 — Endpoint POST /videos (pré-cadastro + início do multipart)
- **Status:** completed
- **Tests:** 26 passing (`videos.service.spec.ts`, `videos.service.integration-spec.ts`, `videos.module.spec.ts` + e2e `test/videos-create.e2e-spec.ts` com 8 cenários do spec); `tsc --noEmit` exit 0; eslint sem erros
- **Observations:**
  - O insert usa `repository.insert` (e não `save`), porque o `id` vem atribuído pela aplicação e o `save` faria um SELECT antes. Quando a unique de `code` é violada (`23505` com `(code)` no `detail`), o código é gerado de novo, até 5 tentativas. O multipart é iniciado uma única vez, já que a key depende só do `id`.
  - Se o insert falhar, o multipart é abortado e o erro original é relançado. Se o abort também falhar, sobe um `AggregateError` com os dois erros, para não engolir nenhum (regra de services).
  - O `content_type` persistido é o MIME canônico da extensão; a comparação com o valor recebido ignora maiúsculas/minúsculas, assim como a extensão.
  - Usuário sem canal lança um `Error` genérico (500). Pelo fluxo de cadastro isso não acontece, e o plano não define errorCode para o caso.
  - `videos.module.spec.ts` passou a carregar `uploadConfig`, porque o `VideosService` agora injeta essa config.
  - Os warnings `no-unsafe-*` sobre `res.body` no e2e seguem o mesmo padrão de `auth.e2e-spec.ts`.
  - A lista persistente de tasks não foi criada: as ferramentas `TaskCreate`/`TaskUpdate` não estão disponíveis nesta sessão. O acompanhamento fica no `progress.md`.

### SI-03.6 — Endpoint GET /videos/:code/upload (estado para retomada)
- **Status:** completed
- **Tests:** 30 passing (`videos.service.spec.ts` 22, `videos.service.integration-spec.ts` 3 + e2e `test/videos-upload-state.e2e-spec.ts` com os 5 cenários do spec); `tsc --noEmit` exit 0; eslint sem erros
- **Observations:**
  - `findOwnedByCode` valida o formato com `VIDEO_CODE_PATTERN` antes de consultar o banco. Usuário sem canal recebe `VIDEO_ACCESS_DENIED`, assim como o de outro canal.
  - `getUploadState` devolve `upload: null` quando o status não é `draft` e também quando `upload_id` é nulo (guarda defensiva). Se todas as partes já chegaram, `part_urls` sai vazio e o presign não é chamado.
  - O cálculo de `part_count` foi extraído para um helper privado `partCountFor`, usado por `createDraft` e `getUploadState`.
  - O teste de integração e o e2e sobrescrevem `uploadConfig.KEY` com partes de 5 MiB (o mínimo do S3 para partes não finais) em vez dos 64 MiB do `.env`, para não subir 64 MiB por cenário.
  - `next-frontend/package-lock.json` tinha uma mudança não commitada fora do subprojeto (flag `dev: true` do `fsevents`), já presente antes deste SI e não tocada aqui.
  - `TaskCreate`/`TaskUpdate` continuam indisponíveis nesta sessão; o acompanhamento fica no `progress.md`.

### SI-03.7.1 — Infra: `QueueModule` e fila `video-processing`
- **Status:** completed
- **Tests:** 7 passing (`queue.module.integration-spec.ts` 3, `videos.module.spec.ts` 1, `videos.service.integration-spec.ts` 3); `tsc --noEmit` exit 0; eslint sem erros nos arquivos do SI. Nenhuma chave sob `streamtube-test:*` sobra após a suíte, e as chaves sob `streamtube:*` são as mesmas antes e depois
- **Observations:**
  - **Dependência fora do plano:** no BullMQ 6, o `ioredis` passou a ser peer opcional e não vem mais instalado junto (per context7 /taskforcesh/bullmq). Com `connection: { host, port }`, o BullMQ usa o ioredis por padrão, então instalei `ioredis@^6.2.0`, a versão atual (o peer pede `>=5`). O teste de integração também usa esse client para listar as chaves no Valkey: no v6, `Queue.client` saiu da API pública da `Queue`.
  - **Jest e ESM:** o `@nestjs/bullmq` 12 (e o `@nestjs/bull-shared`) é distribuído só como ESM (`"type": "module"`). Em runtime funciona, porque o Node 25 do container faz `require(esm)` (verificado). O runtime CommonJS do Jest, porém, não carrega o pacote. Por isso, `package.json` (jest) e `test/jest-e2e.json` passaram a ter `transformIgnorePatterns` liberando os dois pacotes e `allowJs` no transform do ts-jest, seguindo o padrão documentado pelo ts-jest para pacotes ESM-only. Assim o plano continua em `@nestjs/bullmq@^12.0.2`.
  - Os ranges que o `npm install` gravou (`^12.1.0`, `^6.9.3`) foram ajustados para os do plano (`^12.0.2`, `^6.9.0`). O lock resolve 12.1.0 e 6.9.3.
  - `BullModule.registerQueue` depende da config compartilhada do `forRootAsync`. Por isso o `videos.service.integration-spec.ts` (SI-03.5/03.6) passou a importar `QueueModule` e carregar `queueConfig` no setup do módulo de teste. Nenhuma asserção mudou.
  - Novo helper `src/test/queue.ts` (`obliterateTestQueue`): recusa limpar uma fila cujo prefixo não termine em `-test`, como o `clearTestBucket` faz com o bucket do MinIO.
  - O `QueueModule` não exporta nada: o `forRootAsync` do `@nestjs/bullmq` já é global. O módulo foi importado no `AppModule` antes do `AuthModule` e do `VideosModule`.
  - A chave de dev `streamtube:video-processing:meta` já existia antes da primeira execução dos testes, que falhou no carregamento sem rodar nenhum teste. Provavelmente veio do `nestjs-api` em dev recarregando o `AppModule` com a fila. Ela não é criada pelos testes, já que a contagem antes e depois da suíte não muda.

### SI-03.7.2 — Endpoint POST /videos/:code/upload/complete (conclusão + enqueue)
- **Status:** completed
- **Tests:** 49 passing (`videos.service.spec.ts` + `videos.service.integration-spec.ts` 41, com os casos antigos; e2e `test/videos-upload-complete.e2e-spec.ts` com os 8 cenários do spec); `tsc --noEmit` exit 0; eslint sem erros
- **Observations:**
  - **Checagem de domínio fora do plano:** o S3 e o MinIO aceitam `CompleteMultipartUpload` com qualquer subconjunto crescente de partes. Omitir uma parte geraria um objeto menor e cairia em `UPLOAD_SIZE_MISMATCH` (com o objeto removido e o vídeo em `failed`), e não em `UPLOAD_INCOMPLETE` com o vídeo em `draft`, como pedem o AC #4 e o Error Catalog ("parte ausente"). Por isso o `completeUpload` exige que a lista cubra exatamente `1..part_count` antes de chamar o storage. O `part_count` é calculado com o `UPLOAD_PART_SIZE_BYTES` atual, então uma mudança dessa env entre o pré-cadastro e a conclusão quebraria uploads em andamento.
  - Se o `UPDATE ... WHERE processing_status = 'draft'` não afetar linha (conclusão concorrente), o service relê o vídeo: em `processing`, reenfileira (o `jobId` deduplica); em outro status, lança `UPLOAD_ALREADY_COMPLETED`.
  - Um `draft` com `upload_id` nulo (estado que não deveria existir) pula o `CompleteMultipartUpload` e vai direto ao `HeadObject`.
  - A divergência de tamanho também zera `upload_id` ao gravar `failed` + `SIZE_MISMATCH`.
  - As duas `describe` unitárias já existentes ganharam o provider `getQueueToken(VIDEO_PROCESSING_QUEUE)`, porque o `VideosService` agora injeta a fila.
  - Os DTOs de resposta seguem o padrão dos irmãos (`create-video-response.dto.ts`): sem `@ApiProperty`, com o schema inferido pelo plugin do Swagger (o `dtoFileNameSuffix` inclui `.dto.ts`).
  - Os warnings `no-unsafe-*` sobre `res.body` no e2e seguem o padrão dos outros e2e.
  - `TaskCreate`/`TaskUpdate` continuam indisponíveis nesta sessão; o acompanhamento fica no `progress.md`.

### SI-03.8.1 — Criar `MediaService` (ffprobe + thumbnail via ffmpeg)
- **Status:** completed
- **Tests:** 25 passing (`media-format.spec.ts` + `media.service.integration-spec.ts`, ffmpeg real + MinIO real); `tsc --noEmit` exit 0; eslint sem erros nos arquivos do SI
- **Observations:**
  - O ffprobe informa a família de demuxers em `format_name` (`mov,mp4,m4a,3gp,3g2,mj2` para MP4, `matroska,webm` para WebM). Por isso `isSupportedMedia` testa se `mp4`/`webm` está nessa lista. Na prática, um `.mov` com H.264+AAC passa como MP4, e um `.mkv` com VP9+Opus passa como WebM. A lista fechada de codecs continua valendo.
  - `durationSeconds` é `number | null`: vem do `format.duration`, ou da duração do stream de vídeo quando ela falta. WebM gravado por `MediaRecorder` não declara duração, e a coluna `duration_seconds` já é nullable. `extractThumbnail` aceita `null`; nesse caso o offset é 0.
  - O offset do thumbnail é `min(THUMBNAIL_OFFSET_SECONDS = 5, duração / 2)`. `THUMBNAIL_CANDIDATE_FRAMES = 30`: o filtro `thumbnail` guarda os frames antes do `scale`, então N limita a memória. Também adicionei `THUMBNAIL_WIDTH = 1280` às constantes. Num vídeo curto, o filtro devolve o melhor frame do lote parcial quando o vídeo acaba (verificado com a fixture de 3 s).
  - `MediaProbeError`/`MediaThumbnailError` ficam em `src/video-processing/media.errors.ts` e estendem `Error`, seguindo o padrão de `storage.errors.ts`. A falha ao iniciar o processo (`spawn` com `ENOENT`) também é convertida nesses erros, com o erro original em `cause`. O stderr entra na mensagem, truncado em 2000 caracteres.
  - Já existe um `src/videos/video-processing.constants.ts` (nome da fila e opções do job). As constantes de thumbnail ficaram no novo `src/video-processing/video-processing.constants.ts`, como pede o plano. Os dois arquivos têm o mesmo nome em pastas diferentes.
  - `createVideoFixtures` gera as 4 fixtures em paralelo (3 s, 640×360, a partir de `testsrc2` + `sine`) e as envia ao bucket sob um prefixo por suíte, que o `afterAll` remove. O arquivo corrompido é texto repetido salvo como `.mp4`.

### SI-03.8.2 — Criar `VideoProcessingProcessor` (consumer do `process-video`)
- **Status:** completed
- **Tests:** 41 passing (`video-processing.processor.spec.ts` 20, `video-processing.processor.integration-spec.ts` 6, `videos.service.integration-spec.ts` 14, `video-processing.module.spec.ts` 1); `tsc --noEmit` exit 0; eslint sem erros nos arquivos do SI
- **Observations:**
  - Os valores de `failure_reason` viraram o enum `VideoFailureReason` em `src/videos/video-failure-reason.ts`. A assinatura de `markFailed` usa esse enum. A constante local `SIZE_MISMATCH_FAILURE_REASON` do `VideosService` continua como estava. Trocá-la pelo enum é uma limpeza separada, fora do escopo.
  - Novas constantes em `src/video-processing/video-processing.constants.ts`: `SOURCE_URL_TTL_SECONDS = 3600` (TTL da URL interna lida pelo ffprobe e pelo ffmpeg) e `THUMBNAIL_CONTENT_TYPE`.
  - O worker in-process só sobe com `module.init()`; `compile()` sozinho não inicia o `@Processor`. No teardown, `obliterate` da fila precisa rodar antes de `module.close()`, senão a conexão já está fechada.
  - No teste de integração, cada vídeo aponta o `storage_key` direto para a chave da fixture, em `videos/processor-fixtures-<uuid>/`. O erro transitório é simulado com `jest.spyOn(storage, 'putObject')`. O BullMQ confirmou `attemptsMade = 3` no último evento `failed` e `attemptsMade = 1` após `UnrecoverableError`.
  - `onFailed` captura e loga o erro de `markFailed` sem relançar, porque roda como event handler (regra `nestjs-services.md` → background tasks).
  - **Ajuste na revisão (fora do plano):** com o storage inacessível o ffprobe sai com código ≠ 0 (`Connection refused`, verificado) e virava `MediaProbeError` → `PROBE_FAILED` definitivo, contrariando o AC de storage indisponível → retry → `PROCESSING_ERROR`. O processor agora faz `headObject(storage_key)` antes do ffprobe: storage fora do ar lança erro comum (retry); original ausente → `PROBE_FAILED`. Resta a janela pequena de o storage cair entre o `headObject` e o ffprobe (aceita; distinguir pela stderr do ffmpeg seria frágil).
  - **Timeout (fora do plano):** `runMediaCommand` (antes `run`, agora exportado) encerra o processo com `SIGKILL` após `MEDIA_COMMAND_TIMEOUT_MS` (5 min) e rejeita com `MediaTimeoutError`, que não é erro de conteúdo: o processor o propaga e o BullMQ retenta. Sem isso, uma leitura travada deixava o job eterno em `active`. Testes: unit do processor (headObject indisponível/ausente, timeout no probe e no thumbnail) e integração do `runMediaCommand` com `sleep` real.
  - O `AppModule` não importa o `VideoProcessingModule` (verificado por grep). A compilação do `AppModule` sem o processor é garantida por construção; não há teste dedicado.

### SI-03.8.3 — Infra: entrypoint do worker e container `video-worker`
- **Status:** completed
- **Tests:** 3 passing (`worker.module.integration-spec.ts`); `tsc --noEmit` exit 0; eslint sem erros nos arquivos do SI. ACs verificados à mão: `video-worker` no ar sem porta; upload MP4 concluído pelo `VideosService` (contexto do `AppModule` no `nestjs-api`) chegou a `ready` (10 s, 1280×720, thumbnail), consumido só pelo `video-worker`; `docker compose stop video-worker` loga `Video worker stopped (SIGTERM)` e sai com 143; rodar `video-processing.processor.integration-spec.ts` com o worker no ar não acrescenta nenhuma linha ao log dele. `npm run build` gera `dist/main.js` e `dist/worker.js`
- **Observations:**
  - **`dist-worker/` em dev (fora do plano):** o `nest start --watch` apaga e recompila o `outDir` a cada start, então o worker e o `nestjs-api`, que compartilham o volume, apagariam o `dist/` um do outro. O `start:worker:dev` usa `--path tsconfig.worker.json` (estende o `tsconfig.build.json`, `outDir: ./dist-worker`, `declaration: false`), e `/dist-worker` foi adicionado ao `.gitignore`. Montar um volume anônimo em `dist/` não funciona: o `rmdir` do ponto de montagem falha com `EBUSY`. O `npm run build` e o `start:worker:prod` continuam em `dist/`.
  - **Sinais (fora do plano):** o `nest start --watch` morre no SIGTERM sem repassá-lo ao node do worker, que era morto com SIGKILL quando o container caía (exit 1, sem shutdown hooks). O serviço passou a usar `init: true` + `TINI_KILL_PROCESS_GROUP=1`, para que o SIGTERM chegue ao grupo de processos inteiro. Resta uma corrida: o tini sai quando o `npm` sai, então um job longo ainda em execução pode ser cortado no meio do `close`. Nesse caso o job não fica em `active` indefinidamente, porque a checagem de jobs travados do BullMQ o devolve a `wait` quando o worker volta (não exercitado: o processamento da fixture leva cerca de 1 s). Em produção (`node dist/worker`, sem o CLI), o problema não existe.
  - `WorkerModule` importa `UsersModule` (fora do plano): o `autoLoadEntities` só registra entidades com `forFeature`, e a relação inversa `Channel#user` exige a metadata de `User`. Sem isso o worker não sobe (`Entity metadata for Channel#user was not found`). Na API, o `User` chega pelo `AuthModule`. O `video-processing.module.spec.ts` não pegava o problema porque passa a lista explícita de entidades.
  - Além da factory do TypeORM (`src/database/typeorm-options.ts`), as opções do `ConfigModule.forRoot` foram extraídas para `src/config/config-module.options.ts`, compartilhadas pelo `AppModule` e pelo `WorkerModule`, para que os dois entrypoints validem o mesmo contrato de env.
  - `WorkerModule` implementa `OnApplicationShutdown` só para logar `Video worker stopped (<signal>)`, o que torna o encerramento observável no log.
  - Incidente durante o SI: um `tsconfig.worker.json` truncado (sem `outDir`) fez o watcher emitir 129 `.js`/`.map`/`.d.ts` dentro de `src/` e `test/` e apagar o `dist/` da API. Os arquivos gerados (todos não versionados) foram removidos e o `dist/` foi reconstruído com `npm run build`.
  - A verificação manual criou 2 vídeos `ready` no banco/bucket de dev (`CxCA44dlahQ`, `G8HUNZEpMjE`) no canal do primeiro usuário de `channels`.
  - `nestjs-project/http/` (fixtures + `upload-happy-path.http`) apareceu como não versionado durante a sessão; não foi criado nem tocado por este SI.
  - `TaskCreate`/`TaskUpdate` continuam indisponíveis nesta sessão; o acompanhamento fica no `progress.md`.

### SI-03.9 — Endpoint GET /videos/:code (URL única pública)
- **Status:** completed
- **Tests:** 65 passing (`videos.service.spec.ts` + `videos.service.integration-spec.ts` + `videos.module.spec.ts` 60, com os casos antigos; e2e `test/videos-public.e2e-spec.ts` com os 5 cenários do spec); `tsc --noEmit` exit 0; eslint sem erros
- **Observations:**
  - `findPublicByCode` busca só por `code` e checa `processing_status !== ready` no código, em vez de filtrar no `WHERE`. O resultado é o mesmo, mas assim o teste unitário cobre cada status ≠ `ready`, como pede a tabela de testes do SI.
  - `duration_seconds` sai como `number | null` no `VideoResponseDto` (o contrato diz `number`). A coluna é nullable e um WebM sem duração declarada chega a `ready` com `null` (SI-03.8.1).
  - Um vídeo `ready` sem `thumbnail_key`, `width` ou `height` lança um `Error` genérico (500). O `markReady` grava esses campos junto com o status, então esse estado não deveria existir.
  - O `VideosService` passou a injetar `storageConfig.KEY`. Os três `describe` unitários já existentes ganharam esse provider; nenhuma asserção mudou.
  - O `VideoResponseDto` não tem `@ApiProperty`, seguindo os DTOs de resposta irmãos (schema inferido pelo plugin do Swagger), embora `.claude/rules/nestjs-dtos.md` peça `@ApiProperty` em DTOs de resposta. Alinhar esses DTOs com a regra é um follow-up fora de escopo.
  - O e2e leva o vídeo a `ready` via `DataSource` e grava um JPEG mínimo no bucket de teste (não roda o worker). O cenário de expiração espera `VIDEO_URL_TTL_SECONDS + 1` s (3 s) contra o MinIO real.
  - `TaskCreate`/`TaskUpdate` continuam indisponíveis nesta sessão; o acompanhamento fica no `progress.md`.

### SI-03.10 — Endpoints GET /videos/:code/stream e GET /videos/:code/download
- **Status:** completed
- **Tests:** 81 passing (`videos.service.spec.ts` + `videos.service.integration-spec.ts` 75, com os casos antigos; e2e `test/videos-stream-download.e2e-spec.ts` com os 6 cenários do spec); `tsc --noEmit` exit 0; eslint sem erros
- **Observations:**
  - As rotas usam `@Redirect()` + `@Header('Cache-Control', 'no-store')` e devolvem `HttpRedirectResponse` (`HttpStatus.FOUND`). No `@nestjs/core` 11.1.16, os headers de `@Header` são aplicados antes do redirect (verificado no `router-execution-context`).
  - Escape do nome (`attachmentDisposition`, exportada do `videos.service.ts`): remove caracteres de controle (o que impede header injection) e escapa `"` e `\`. **Fora do plano:** um nome com caracteres não ASCII ganha também a forma RFC 6266 `filename*=UTF-8''…`, com fallback ASCII (`_`) em `filename`. Sem isso, o MinIO devolveria bytes UTF-8 crus no header e o navegador os leria como latin1. Nomes ASCII seguem o formato exato do contrato (`attachment; filename="…"`).
  - O download assina com o client público, como o stream: o `Location` vai para o navegador.
  - O e2e sobe o original pelo fluxo real (POST /videos → PUT da parte pré-assinada → POST /complete) e depois ajusta o status via `DataSource`. Como a conclusão enfileira um job na fila de teste, a suíte faz `obliterateTestQueue` no `beforeEach`/`afterAll`.
  - `TaskCreate`/`TaskUpdate` continuam indisponíveis nesta sessão; o acompanhamento fica no `progress.md`.

### SI-03.11 — Docs: guia de testes com infra real e `openapi.json` atualizado
- **Status:** completed
- **Tests:** 28 passing (`src/openapi-export.integration-spec.ts`, 20 novos para `/videos`)
- **Observations:**
  - Além das linhas citadas (`SKILL.md:70`, `services.md:23` e `:168`), `SKILL.md:40` ("Worth testing" citava "local storage uploads") também foi trocado para MinIO, para cumprir o critério de que o guia não prescreva mais storage local.
  - `npm run openapi:export` alterou apenas `openapi.json`; `src/metadata.ts` não mudou.
  - **Ajuste na revisão (fora do plano):** o `openapi:export` rodava via `ts-node`, que não aplica o plugin do Swagger, e o `openapi.json` saía com **todos os schemas de DTO vazios** (inclusive os da fase 02). O script passou a `nest build && node dist/openapi-export`: o build aplica o plugin e o documento traz as propriedades de todos os DTOs (18 schemas, incluindo os aninhados). Novo teste no `openapi-export.integration-spec.ts` lê o `openapi.json` versionado e falha se `RegisterDto`, `LoginDto` ou os DTOs de vídeo vierem sem propriedades (o ts-jest também não aplica o plugin, por isso a checagem é no arquivo).
  - Há mudanças não commitadas fora do escopo do SI (`next-frontend/package-lock.json`, `.DS_Store`, `nestjs-project/api.http`, `nestjs-project/http/`, `nestjs-project/sample.mp4`), que não foram tocadas.
