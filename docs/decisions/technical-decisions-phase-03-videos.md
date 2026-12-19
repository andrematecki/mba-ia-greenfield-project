---
scope_type: phase
related_phases: [3]
status: decided
date: 2026-12-19
scope_description: "Fase 03 — upload de vídeos de até 10GB direto ao object storage (S3/MinIO), pré-cadastro como rascunho, fila de processamento + worker FFmpeg (metadados e thumbnail), ciclo de status, URL única, streaming e download — tudo subindo no Docker Compose e testável contra infra real."
---

# Technical Decisions — Phase 03: Upload e Processamento de Vídeos

_Subprojects in scope:_

- `nestjs-project/` — recebe o módulo de vídeos (entidade ligada ao canal, endpoints de upload/streaming/download), o produtor da fila, o worker de vídeo e os novos serviços no `compose.yaml` (object storage, broker da fila, worker). Coberto por TD-01..TD-15.
- `next-frontend/` — sem decisão em aberto nesta fase: a interface de vídeo está fora do escopo da Fase 03 (desafio: "a interface de vídeo não faz parte do escopo desta fase"). Os TDs `Cross-layer` (TD-02, TD-03, TD-09, TD-10) fixam apenas o **contrato** que o frontend consumirá nas Fases 04/05; nenhum código de frontend é produzido aqui.

**Restrições de entrada (não reabrir):**

- **Object storage é S3-compatível, MinIO em dev/teste** (project-plan § Arquitetura, `docs/diagrams/software-arch.mermaid`, desafio). Este documento decide apenas *como usar* o storage (TD-11..TD-14), não *qual*.
- **Fila é a decisão de stack em aberto** (`ContainerQueue(queue, "Message Queue", "TBD", ...)`) → TD-01.
- **Tudo sobe no Docker Compose e é testável com infra real** (desafio: "Não mocke o que dá para testar de verdade com a infra do Compose") → TD-05, TD-14, TD-15.
- Decisões herdadas: `@nestjs/config` + Joi + `registerAs` (phase-01/TD-01..TD-04), guard JWT global custom (phase-02-auth/TD-02), filtro de exceções de domínio (phase-02-auth/TD-07), class-validator (phase-02-auth/TD-06), `@nestjs/throttler` (phase-02-auth/TD-08), `@nestjs/swagger` + `openapi.json` exportado (openapi-docs-nestjs/TD-01, TD-02).

**Nota de processo:** o MCP context7 não estava disponível nesta sessão. As opções foram pesquisadas em documentação oficial/primária via busca web (fontes no fim do documento). As versões exatas de cada lib nova (`@nestjs/bullmq`, `bullmq`, `@aws-sdk/*`, imagem do broker e do MinIO) **devem ser fixadas via context7 no `plan-resolve`** (`library-refs.md`) — nenhuma dessas libs está instalada hoje em `nestjs-project/package.json`.

---

## TD-01: Tecnologia da Fila de Processamento

**Scope:** Backend

**Capability:** Serviço de processamento em segundo plano (filas)

**Context:** O diagrama C4 deixa a fila como "TBD". Ela desacopla o fim do upload (API) do processamento pesado (worker FFmpeg). Requisitos derivados da fase: retry com backoff, deduplicação por vídeo (TD-04), visibilidade de jobs falhos (TD-08), subir como serviço real no Compose e ser exercitada nos testes (TD-15). Postgres 17 já está no stack.

**Options:**

### Option A: BullMQ + Redis-compatível (Redis 8 / Valkey 8) via `@nestjs/bullmq`
- Fila sobre Redis com integração oficial do NestJS (`BullModule.forRoot`, `registerQueue`, `@Processor` + `WorkerHost`). Novo serviço de broker no Compose.
- **Pros:** integração oficial e documentada (docs.nestjs.com/techniques/queues); é o padrão canônico da skill do projeto (`nestjs-best-practices/rules/micro-use-queues.md`); retry/backoff, `jobId` para deduplicação, eventos `failed`/`completed`, concorrência por worker, tudo nativo; container separado deixa a "fila" observável como infraestrutura real, como o desafio cobra.
- **Cons:** novo serviço stateful (Redis) para operar; enfileirar e mudar status no Postgres não é atômico (tratado em TD-04); persistência do Redis precisa de AOF/volume para não perder jobs em restart.

### Option B: pg-boss (fila sobre o PostgreSQL existente)
- Fila implementada em tabelas do Postgres com `SKIP LOCKED`. Sem novo serviço; o worker consome do mesmo `db`.
- **Pros:** zero infra nova; enfileiramento pode participar da mesma transação que muda o status do vídeo (consistência forte sem outbox); retry, expiração e dead-letter nativos.
- **Cons:** sem módulo oficial do NestJS (wrapper manual); compete com a carga OLTP do mesmo banco; a "fila" deixa de ser um container distinto, o que enfraquece o critério "fila, worker e storage reais subindo no Compose"; os majors mudam rápido (v10 → v12 com breaking changes de API e schema).

### Option C: RabbitMQ (AMQP) via `@nestjs/microservices` ou `@golevelup/nestjs-rabbitmq`
- Broker AMQP dedicado com filas duráveis, ack manual e DLX.
- **Pros:** broker de mensageria "de verdade", durável por padrão; DLX e roteamento flexíveis; escala para múltiplos consumidores e outros tipos de evento no futuro.
- **Cons:** retry com backoff exige topologia manual (DLX + TTL); o transporte RMQ do `@nestjs/microservices` é orientado a mensagens, não a jobs (sem estado de job, progresso ou deduplicação por id); mais configuração e mais peso para um único tipo de job.

**Recommendation:** **Option A (BullMQ + Redis-compatível)**. É a única opção com integração oficial no NestJS 11 e que já é o padrão prescrito pela skill do projeto. Cobre retry, deduplicação e eventos de falha sem código de infraestrutura próprio, e entrega um serviço de fila distinto no Compose. A perda de atomicidade com o Postgres, que é a vantagem real do pg-boss, é resolvida de forma barata em TD-04 com `jobId` determinístico. Entre Redis 8 e Valkey 8, ambos são compatíveis com o BullMQ; a imagem é fixada no `plan-resolve`.

**Decision:** A (BullMQ + Redis-compatível via @nestjs/bullmq)
**Libraries:** `@nestjs/bullmq`, `bullmq`

**Revisions:**

- 2026-12-19 — Imagem do serviço de fila fixada em `valkey/valkey:9.2-alpine` (tag de minor fixa; Valkey 9 é a linha atual, não 8 como previsto na recomendação), iniciada com `--maxmemory-policy noeviction` — requisito obrigatório do BullMQ, que também aceita Redis ≥ 6.2 ou servidores compatíveis (confirmado via context7, docs.bullmq.io). _Rationale:_ OQ-16 — licença BSD e mesma família do ElastiCache Valkey; resolve a escolha que a recomendação deixou para o `plan-resolve`.

---

## TD-02: Estratégia de Upload de Arquivos de até 10GB

**Scope:** Cross-layer

**Capability:** Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance; Pré-cadastro automático do vídeo como rascunho ao iniciar o upload

**Context:** Passar o arquivo pela API é critério de reprovação automática do desafio. Upload por PUT único pré-assinado também não serve, porque o S3 limita PUT único a 5GB. O project-plan (§4) ainda exige que o upload "permita retomar em caso de falha de conexão". O protocolo define o handshake dos dois lados: a API agora e o cliente Next.js na Fase 04/05.

**Options:**

### Option A: S3 Multipart Upload com URLs pré-assinadas por parte, orquestrado pela API
- `POST /videos` cria o vídeo `draft` + `CreateMultipartUpload` e devolve `videoId`/`uploadId`. O cliente pede URLs pré-assinadas de `UploadPart` (em lotes) e envia as partes **direto ao storage**. No fim, chama a API para `CompleteMultipartUpload` (TD-04). Retomada via `ListParts`.
- **Pros:** zero bytes do vídeo passam pela API; protocolo nativo do S3 (funciona igual em MinIO e AWS); até 10.000 partes por upload (limite máximo de 5TB); retomável; partes em paralelo; o pré-cadastro cai naturalmente no passo de início.
- **Cons:** 3 a 4 endpoints de orquestração; o cliente precisa gerenciar partes e ETags; o storage precisa expor CORS com `ETag` em `Access-Control-Expose-Headers` para o browser; URLs assinadas precisam de host alcançável pelo cliente (TD-13).

### Option B: Protocolo tus (`@tus/server` + `@tus/s3-store`) em serviço dedicado
- Um servidor tus recebe chunks via `PATCH` e os repassa ao S3 como multipart. Cliente padrão (`tus-js-client`/Uppy).
- **Pros:** protocolo aberto de upload retomável com cliente pronto; retomada transparente (`HEAD` + offset); lógica de partes fica escondida do cliente.
- **Cons:** **todos os bytes passam por um processo Node** (mesmo em container separado é um hop extra e consome banda/CPU do backend); mais um serviço no Compose; integração com o guard JWT e o pré-cadastro é manual (hooks `onUploadCreate`/`onUploadFinish`); o tus-s3-store guarda estado de upload em `.info` no bucket.

**Recommendation:** **Option A (S3 Multipart + presigned parts)**. É a única opção em que a API não toca nos bytes, o que atende de forma direta o critério "sem segurar a API durante o envio". O protocolo é o mesmo do S3 real que substitui o MinIO em produção, e a retomada exigida pelo project-plan vem de `ListParts`, sem servidor de estado adicional. O custo de orquestração no cliente fica para a fase de UI, e o Uppy (plugin `AwsS3`) já implementa esse lado se a Fase 04/05 quiser.

**Decision:** A (S3 Multipart Upload com URLs pré-assinadas por parte)

---

## TD-03: Limites e Políticas do Upload (tamanho, partes, expiração, formatos)

**Scope:** Cross-layer

**Capability:** Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance

**Context:** Depende de TD-02. Os valores são contrato entre API (validação no início do upload, assinatura de partes), cliente (fatiamento) e env (`.env.example` + Joi). Restrições do S3: parte mínima de 5MiB (exceto a última), máximo de 10.000 partes, máximo de 5GiB por parte.

**Options:**

### Option A: Tamanho de parte fixo definido pelo servidor + validação declarada e verificada
- Cliente declara `fileSize`/`contentType` no início; API rejeita > 10GiB e tipos fora da allowlist (`video/mp4`, `video/webm`, `video/quicktime`, `video/x-matroska`); API fixa `partSize` (ex.: 64MiB → no máximo 160 partes) e devolve `partCount`. URLs de parte expiram em curto prazo (ex.: 1h) e podem ser renovadas. Após o `Complete`, `HeadObject` confere o tamanho real.
- **Pros:** servidor controla o número de partes (nenhum cliente estoura o limite de 10.000); a checagem pós-upload impede burlar o limite declarado; valores em env (Joi) permitem ajuste sem código.
- **Cons:** parte fixa não se adapta à rede do cliente (64MiB é pesado em conexões ruins; partes menores mais que dobram as requisições de assinatura).

### Option B: Tamanho de parte escolhido pelo cliente, com limites mínimo e máximo validados
- Cliente escolhe `partSize` dentro de [5MiB, 512MiB]; API valida `ceil(fileSize/partSize) ≤ 10000` e a mesma allowlist e `HeadObject`.
- **Pros:** cliente pode adaptar o tamanho à conexão.
- **Cons:** mais superfície de validação; contrato mais complexo para um único cliente (Next.js) que ainda nem existe para vídeo.

**Recommendation:** **Option A**. Um único valor de parte controlado pelo servidor simplifica o contrato e os testes. A dupla checagem (declarado no início, `HeadObject` no fim) fecha o limite de 10GB sem depender do cliente. Os valores exatos (`UPLOAD_MAX_BYTES`, `UPLOAD_PART_SIZE_BYTES`, `UPLOAD_URL_TTL_SECONDS`) ficam em env com validação Joi.

**Decision:** A (Tamanho de parte fixo do servidor + validação declarada e verificada)

**Revisions:**

- 2026-12-19 — Formatos aceitos (lista fechada): MP4 (vídeo H.264 + áudio AAC) e WebM (vídeo VP8/VP9 + áudio Opus/Vorbis). Validação em dois pontos: (1) no pré-cadastro, o MIME/extensão declarados fora da lista são rejeitados de forma síncrona (4xx, código de domínio no envelope de phase-02-auth/TD-07); (2) no worker, o ffprobe confirma container e codecs reais — divergência grava `failed` + `failure_reason` (TD-08). _Rationale:_ AMB-6 — fecha a lista exemplificativa da resolução de AMB-5 e define onde a regra é aplicada.

---

## TD-04: Gatilho de Fim de Upload e Publicação do Job (consistência DB ↔ fila)

**Scope:** Backend

**Capability:** Processamento automático do vídeo após upload (extração de duração e metadados)

**Context:** Depende de TD-01 e TD-02. Alguém precisa detectar que o upload terminou, mudar o status para `processing` e publicar o job. Postgres e Redis são dois sistemas, então "atualizar status + enfileirar" é um dual-write. A solução precisa funcionar igual em MinIO (dev/teste) e S3 (produção).

**Options:**

### Option A: Endpoint explícito de conclusão + enfileirar após commit com `jobId` determinístico
- `POST /videos/:id/upload/complete` faz `CompleteMultipartUpload`, `HeadObject` (TD-03), transação `draft → processing`, e depois `queue.add('process-video', {videoId}, { jobId: videoId })`. Se enfileirar falhar, retorna erro e a chamada é **idempotente**: repetir reconcilia o estado e reenfileira sem duplicar, porque o BullMQ ignora `jobId` já existente.
- **Pros:** síncrono e determinístico (o cliente sabe na resposta que o processamento começou); portável MinIO ↔ S3; simples de testar em e2e; deduplicação nativa.
- **Cons:** janela de inconsistência se o processo morrer entre commit e `add` (vídeo preso em `processing` sem job). Mitigação: idempotência do endpoint, ou uma varredura de reconciliação (fora do escopo desta fase).

### Option B: Endpoint explícito de conclusão + Transactional Outbox
- Mesmo endpoint, mas a transação grava `video.status = processing` **e** uma linha em `outbox`. Um relay (no worker) publica no BullMQ e marca como enviado.
- **Pros:** consistência garantida (job nunca se perde nem fica órfão); padrão robusto e reaproveitável para eventos futuros.
- **Cons:** nova tabela, relay com polling e testes do relay; complexidade alta para um único evento, no primeiro uso de fila do projeto.

### Option C: Notificação de evento do bucket (MinIO `s3:ObjectCreated:CompleteMultipartUpload`)
- O cliente completa o multipart direto no storage. O MinIO publica o evento (webhook/Redis/AMQP) e um consumidor muda o status e enfileira.
- **Pros:** o cliente não precisa de um passo final na API; reage a qualquer objeto criado.
- **Cons:** **não portável**: no AWS S3 as notificações vão para SQS/SNS/Lambda/EventBridge, não para webhook ou Redis, então dev e prod divergem; configuração de notificação do MinIO via `mc`/env no Compose; o `CompleteMultipartUpload` fica com o cliente, que perde a validação de tamanho no servidor (TD-03); assíncrono, mais difícil de testar.

**Recommendation:** **Option A**. Mantém o fluxo síncrono, portável e testável, e o `jobId = videoId` do BullMQ torna o reenvio idempotente. O risco residual (crash entre commit e enqueue) é estreito e recuperável chamando o endpoint de novo. O outbox (B) é a evolução natural se surgirem mais eventos de domínio nas próximas fases, mas é desproporcional para o primeiro job. A opção C é descartada pela divergência MinIO ↔ S3.

**Decision:** A (Endpoint explícito de conclusão + enqueue após commit com jobId determinístico)

---

## TD-05: Forma de Execução do Worker de Vídeo

**Scope:** Repo-wide

**Capability:** Transversal — covers: Serviço de processamento em segundo plano (filas); Processamento automático do vídeo após upload (extração de duração e metadados); Geração automática de thumbnail a partir de um frame do vídeo

**Context:** O C4 define o Video Worker como **container separado** que lê do storage e atualiza o DB. O worker precisa da entidade `Video`, do `DataSource` TypeORM, da config (Joi/`registerAs`) e do cliente S3, todos do `nestjs-project`. Afeta `compose.yaml`, Dockerfile(s), entrypoints e scripts npm.

**Options:**

### Option A: Mesmo codebase `nestjs-project/`, segundo entrypoint, container `video-worker` separado
- `src/worker.ts` sobe `NestFactory.createApplicationContext(WorkerModule)` (sem HTTP) e registra o `@Processor`. O Compose ganha o serviço `video-worker` com a mesma imagem base + `ffmpeg`, com outro `command`.
- **Pros:** reaproveita entidades, config, migrations e cliente S3 sem duplicar; um só `package.json`/lint/tsc/DoD; respeita o C4 (processo e container separados, escala independente); a API nunca roda FFmpeg.
- **Cons:** a imagem da API também carrega o `ffmpeg` se for a mesma imagem (pode-se separar por *stage*); o `WorkerModule` precisa importar só o necessário para não subir controllers e guards por acidente.

### Option B: Subprojeto separado `video-worker/` (package.json próprio)
- Novo app Node/Nest no monorepo, com dependências, lint e testes próprios, comunicando apenas via fila + DB + storage.
- **Pros:** isolamento total de dependências e deploy; fronteira explícita.
- **Cons:** duplica entidade `Video`, config e acesso a dados (ou exige `packages/*` compartilhado, uma decisão de monorepo não tomada); dobra a manutenção de DoD (tsc/lint/test em dois lugares).

### Option C: Processor in-process na própria API
- `@Processor` registrado no `AppModule`; o mesmo processo serve HTTP e roda FFmpeg.
- **Pros:** zero infra adicional; mais simples de testar.
- **Cons:** contradiz o C4 (worker separado); FFmpeg disputa CPU e memória com as requisições HTTP, que é exatamente o "impacto na performance" que a fase deve evitar.

**Recommendation:** **Option A**. Atende o C4 com container dedicado e mantém um único codebase e uma única DoD, evitando a decisão de monorepo (`packages/*`) que a Opção B forçaria. O isolamento de CPU vem do container separado, não de um repositório separado.

**Decision:** A (Mesmo codebase nestjs-project/, segundo entrypoint, container video-worker)

---

## TD-06: Invocação do FFmpeg/ffprobe e Acesso ao Arquivo de Origem

**Scope:** Backend

**Capability:** Transversal — covers: Processamento automático do vídeo após upload (extração de duração e metadados); Geração automática de thumbnail a partir de um frame do vídeo

**Context:** Depende de TD-05. O original pode ter 10GB, e baixá-lo inteiro só para ler metadados e um frame é caro em disco e tempo. Também é preciso escolher como chamar o FFmpeg do Node. O `fluent-ffmpeg`, wrapper mais conhecido, teve o repositório arquivado em 2025. Afeta o Dockerfile (binário) e o código do worker.

**Options:**

### Option A: `ffprobe`/`ffmpeg` via `child_process.spawn` lendo de URL pré-assinada (HTTP Range)
- O worker gera uma URL GET pré-assinada interna e roda `ffprobe -print_format json -show_format -show_streams <url>` e `ffmpeg -ss <t> -i <url> -frames:v 1 ...`. O FFmpeg faz requisições Range e lê só os bytes necessários. Binário instalado via `apt` na imagem.
- **Pros:** não copia 10GB para o disco do worker; sem dependência npm (spawn com array de args, sem shell); saída JSON do ffprobe tipável.
- **Cons:** MP4 sem *faststart* (átomo `moov` no fim) obriga o FFmpeg a fazer seek ao final via Range, o que funciona mas gera mais round-trips; a URL precisa de TTL suficiente para o job; erros de rede viram erros do FFmpeg (exit code + stderr).

### Option B: Baixar o original para volume temporário do worker e processar localmente
- `GetObject` em stream → arquivo em `/tmp` (ou volume) → `ffprobe`/`ffmpeg` locais → apaga o arquivo.
- **Pros:** I/O local previsível; sem dependência de rede durante o FFmpeg; base natural para transcodificação futura.
- **Cons:** até 10GB de disco e tempo de download por job; precisa de volume dimensionado e limpeza garantida em falhas.

### Option C: Wrapper npm (`fluent-ffmpeg`) + binários `ffmpeg-static`/`ffprobe-static`
- API fluente para montar comandos; binários estáticos vindos do npm.
- **Pros:** API ergonômica; binário independente da distro.
- **Cons:** `fluent-ffmpeg` arquivado (sem manutenção); binários npm grandes e específicos de arquitetura (arm64 vs amd64 em Docker no macOS); pouca vantagem sobre `spawn` para dois comandos fixos.

**Recommendation:** **Option A**. A fase só exige metadados e um frame, sem transcodificar, e ler por Range evita mover 10GB por job. `spawn` sem shell com argumentos fixos é suficiente, seguro e dispensa uma lib sem manutenção. Se uma fase futura exigir transcodificação (HLS/DASH), a Opção B vira o caminho natural.

**Decision:** A (ffprobe/ffmpeg via child_process.spawn lendo de URL pré-assinada)

---

## TD-07: Política de Seleção do Frame da Thumbnail

**Scope:** Backend

**Capability:** Geração automática de thumbnail a partir de um frame do vídeo

**Context:** Depende de TD-06. Frames do início costumam ser pretos ou de transição. A política afeta a qualidade percebida e o custo do job. Thumbnail customizada pelo usuário é Fase 04 e fica fora daqui.

**Options:**

### Option A: Frame em timestamp fixo relativo (ex.: 10% da duração, mínimo 1s, limitado à duração)
- `ffmpeg -ss <t> -i <src> -frames:v 1 -vf scale=1280:-2 thumbnail.jpg`, com `t` derivado da duração extraída pelo ffprobe.
- **Pros:** determinístico (fácil de testar com vídeo sintético); um seek, um decode; custo mínimo.
- **Cons:** pode cair em frame preto ou borrado.

### Option B: Filtro `thumbnail` do FFmpeg a partir de um offset (ex.: 10% da duração, janela de N frames)
- Seek até o offset e `-vf thumbnail=N,scale=1280:-2 -frames:v 1`: o FFmpeg escolhe o frame mais representativo entre N consecutivos.
- **Pros:** evita frames pretos ou de transição com custo ainda baixo (decodifica só N frames); continua determinístico para um mesmo arquivo.
- **Cons:** decodifica mais frames que A (custo proporcional a N); para vídeos muito curtos a janela precisa ser limitada.

**Recommendation:** **Option B**. Custo marginal pequeno sobre A e qualidade visivelmente melhor, e o resultado continua reprodutível para testes. Formato JPEG com largura de 1280 px e aspecto preservado. Os valores (offset, N) ficam como constantes do worker.

**Decision:** B (Filtro thumbnail do FFmpeg a partir de offset)

---

## TD-08: Ciclo de Status do Vídeo e Tratamento de Falhas

**Scope:** Backend

**Capability:** Transversal — covers: Pré-cadastro automático do vídeo como rascunho ao iniciar o upload; Processamento automático do vídeo após upload (extração de duração e metadados); Geração automática de thumbnail a partir de um frame do vídeo

**Context:** Depende de TD-01, TD-04 e TD-06. O desafio fixa "rascunho → processando → pronto/erro" refletido no banco. Atenção ao conflito de nomes: a Fase 04 introduz "fluxo de rascunho → publicação" e visibilidade. O status desta fase é de **ciclo técnico** (upload/processamento), não de publicação, e as duas dimensões precisam ser ortogonais para a Fase 04 não ter de reabrir este modelo.

**Options:**

### Option A: Um campo `status` com 4 estados (`draft → processing → ready | failed`) + `failure_reason`
- `draft` = pré-cadastrado, upload em andamento; `processing` = upload concluído e job enfileirado; `ready` = metadados + thumbnail persistidos; `failed` = esgotou as tentativas. O worker usa retry do BullMQ (ex.: 3 tentativas, backoff exponencial) e marca `failed` + motivo somente na **última** tentativa. Cada tentativa é idempotente (mesmas chaves de storage, update por `videoId`). Visibilidade/publicação fica para a Fase 04 em outra coluna.
- **Pros:** casa exatamente com o enunciado; poucos estados, transições simples de validar; falhas transitórias não viram `failed`.
- **Cons:** `draft` mistura "aguardando upload" e "upload em andamento" (aceitável: a fase não distingue os dois).

### Option B: Estados finos (`draft`, `uploading`, `uploaded`, `processing`, `ready`, `failed`)
- Separa o início do upload, a conclusão do upload e o processamento.
- **Pros:** mais diagnóstico (ex.: identificar `uploaded` sem job).
- **Cons:** mais transições a manter; `uploaded` só existiria na janela curta de TD-04; diverge do vocabulário do enunciado.

### Option C: Duas colunas — `upload_status` e `processing_status`
- Cada dimensão com seu ciclo.
- **Pros:** dimensões independentes.
- **Cons:** combinações inválidas possíveis (ex.: `processing_status=ready` com `upload_status=pending`); mais complexidade em queries e na Authorization Matrix.

**Recommendation:** **Option A**, com o enum nomeado como status de **processamento** (não de publicação) para que a Fase 04 adicione visibilidade em coluna própria. Também na recomendação: falha final grava `failed` + `failure_reason` e mantém o original no storage, permitindo reprocessamento futuro. Reprocessamento manual fica fora do escopo. **Upload abandonado** (o cliente desiste antes de chamar o endpoint de conclusão de TD-04) deixa dois resíduos, tratados assim:
- **Partes órfãs no storage** (multipart iniciado e nunca completado): não viram objeto visível, mas ocupam espaço (e no AWS S3 são cobradas). Em dev/teste, o MinIO expira uploads multipart parados por conta própria; o comportamento e o prazo padrão são confirmados via context7 no `plan-resolve`. **Em produção (AWS S3) isso não é automático:** o bucket precisa de uma regra de lifecycle `AbortIncompleteMultipartUpload` (ex.: após 1 dia). Essa diferença dev ↔ prod é registrada como requisito de deploy, sem código nesta fase.
- **Vídeo preso em `draft` no banco**: sem limpeza nesta fase; registrado como dívida conhecida para uma fase futura (ex.: job periódico que aborta o multipart e descarta rascunhos antigos).

**Decision:** A (status de processamento draft → processing → ready | failed + failure_reason)

**Revisions:**

- 2026-12-19 — Confirmado via context7 (minio/minio docs/config): o MinIO expira uploads multipart incompletos por padrão após 24h (`MINIO_API_STALE_UPLOADS_EXPIRY`, default `24h`), com limpeza a cada 6h (`MINIO_API_STALE_UPLOADS_CLEANUP_INTERVAL`, default `6h`). O padrão é mantido; nada é configurado no compose. Em produção (AWS S3) segue valendo a regra de lifecycle `AbortIncompleteMultipartUpload` como requisito de deploy. _Rationale:_ OQ-19 — confirmação prevista na recomendação; vale para qualquer distribuição do MinIO escolhida em TD-14.

---

## TD-09: Estratégia de Identificador da URL Única

**Scope:** Cross-layer

**Capability:** URL única por vídeo, sem conflito com outros vídeos

**Context:** O project-plan (§4) pede "URL curta e única que nunca conflite". O identificador aparece nas rotas da API (streaming/download) e nas futuras rotas do frontend (`/watch/<id>`, Fase 05). Ele é público e não deve vazar contagem nem ordem de criação.

**Options:**

### Option A: Reutilizar a PK UUID do vídeo na URL
- `/videos/3f2c...-...` usa o próprio `id`.
- **Pros:** zero código extra; unicidade garantida pela PK.
- **Cons:** 36 caracteres, longe de uma "URL curta"; acopla a chave interna à URL pública.

### Option B: Código público curto aleatório (11 chars base64url, estilo YouTube) em coluna `UNIQUE`
- Gerado com `crypto.randomBytes` (sem lib nova), 64^11 ≈ 7,4·10^19 combinações; índice único + retry em caso de colisão (`23505`). A PK UUID continua interna.
- **Pros:** curto, não sequencial, não reversível; garantia de unicidade no banco, não só probabilística; sem dependência (o `nanoid` v5 é ESM-only, um atrito com o build CommonJS atual).
- **Cons:** coluna e índice extras; lógica de retry (raríssima na prática).

### Option C: Sqids/Hashids derivados de um ID sequencial
- Codifica um `bigserial` em string curta.
- **Pros:** curto e sem colisão por construção.
- **Cons:** reversível com o alfabeto (vaza contagem e ordem de vídeos); exige coluna sequencial adicional; segurança por obscuridade.

**Recommendation:** **Option B**. Atende "curta" e "nunca conflite" com garantia no banco (índice único), mantém a PK interna desacoplada da URL pública e não adiciona dependência. Gerar o código no pré-cadastro (TD-02) deixa a URL conhecida desde o início do upload.

**Decision:** B (Código público curto aleatório base64url de 11 chars, UNIQUE)

---

## TD-10: Entrega de Streaming e Download

**Scope:** Cross-layer

**Capability:** Reprodução via streaming (sem necessidade de download completo); Download do vídeo pelo usuário

**Context:** Depende de TD-09 e TD-13. Streaming progressivo exige `Range` → `206 Partial Content`. O C4 já indica `frontend → storage: Streams`, ou seja, bytes servidos pelo storage, não pela API. Download é o mesmo objeto com `Content-Disposition: attachment`. A política de acesso fica na Authorization Matrix do plano: com o project-plan prevendo acesso anônimo e visibilidade só na Fase 04, a sugestão é endpoints públicos para vídeos `ready`.

**Options:**

### Option A: API resolve o código e redireciona (`302`) para URL GET pré-assinada de curta duração
- `GET /videos/:code/stream` → 302 para a URL assinada do original (o storage atende `Range`/`206` nativamente). `GET /videos/:code/download` → 302 para a URL assinada com `response-content-disposition=attachment; filename=...`. Thumbnail pelo mesmo mecanismo.
- **Pros:** zero bytes pela API, alinhado ao C4; Range/206 implementados pelo storage (MinIO/S3), sem código próprio; mesma lógica para stream, download e thumbnail; bucket continua privado.
- **Cons:** a URL assinada expira (o player precisa obter outra se a sessão passar do TTL); depende do host público de assinatura (TD-13).

### Option B: API faz proxy com Range (`GetObject` com `Range` → `206` repassado)
- A API lê o header `Range`, chama `GetObject({ Range })` e faz *pipe* do stream com `Content-Range`/`206`.
- **Pros:** URL estável sem expiração; controle total de headers e autorização a cada requisição.
- **Cons:** todo o tráfego de vídeo passa pela API (o "impacto na performance" que a fase quer evitar); implementação manual de parsing de Range e de erros 416; contradiz o C4.

### Option C: Bucket/prefixo público + URL direta do objeto
- Objetos `ready` são de leitura pública; a API só devolve a URL.
- **Pros:** mais simples; cacheável por CDN.
- **Cons:** expõe o storage sem controle (inviabiliza unlisted/privado na Fase 04 sem migração); exige outra solução para `Content-Disposition` do download.

**Recommendation:** **Option A**. Entrega streaming com Range/206 e download pelo próprio storage, segue o C4 e não onera a API, além de manter o bucket privado, o que preserva espaço para a visibilidade da Fase 04. HLS/DASH (bitrate adaptativo) não está nas capabilities da fase e fica fora.

**Decision:** A (302 para URL GET pré-assinada de curta duração)

---

## TD-11: Cliente S3 no Node

**Scope:** Backend

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** API (multipart, presign, `HeadObject`) e worker (presign GET, `PutObject` da thumbnail) precisam de um cliente S3. O desafio exige que o código rode igual em MinIO (dev/teste) e S3 (produção).

**Options:**

### Option A: AWS SDK v3 (`@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner`)
- Cliente oficial modular; com `endpoint` + `forcePathStyle: true` fala com MinIO.
- **Pros:** é o cliente de produção (S3 real) sem trocar código; cobre todo o multipart e o presign de qualquer comando (incluindo `UploadPart` e `GetObject` com `ResponseContentDisposition`); tipagem forte; muito usado.
- **Cons:** API verbosa (comando por operação); atenção ao checksum padrão (CRC32) dos SDKs recentes, que pode exigir `requestChecksumCalculation: 'WHEN_REQUIRED'` com storages compatíveis.

### Option B: Cliente `minio` (minio-js)
- SDK do MinIO, compatível com S3.
- **Pros:** API mais enxuta; `presignedUrl` genérico.
- **Cons:** cliente de um projeto cujo lado community entrou em manutenção (fim de 2025); menos alinhado ao "trocar por S3 em produção"; presign de `UploadPart` menos direto.

**Recommendation:** **Option A (AWS SDK v3)**. É o cliente do ambiente-alvo de produção, cobre todas as operações exigidas por TD-02, TD-04, TD-06 e TD-10, e não depende do futuro incerto do ecossistema MinIO community. As versões e o ajuste de checksum são confirmados via context7 no `plan-resolve`.

**Decision:** A (AWS SDK v3)
**Libraries:** `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`

**Revisions:**

- 2026-12-19 — `S3Client` configurado com `requestChecksumCalculation: 'WHEN_REQUIRED'` e `responseChecksumValidation: 'WHEN_REQUIRED'`. Desde a v3.729.0 o padrão é `WHEN_SUPPORTED` (CRC32 automático), que serviços S3-compatíveis podem não aceitar e que pode acrescentar parâmetros de checksum às URLs pré-assinadas das partes que o navegador não consegue satisfazer (confirmado via context7, aws-sdk-js-v3 supplemental-docs). Versões: `@aws-sdk/client-s3` e `@aws-sdk/s3-request-presigner` `^3.1194.0` (mesma versão nos dois). _Rationale:_ OQ-18 — compatibilidade com MinIO e com o cliente do navegador; os testes de integração (TD-15) cobrem o fluxo de partes.

---

## TD-12: Organização de Buckets e Chaves no Object Storage

**Scope:** Backend

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** Define onde ficam o original e a thumbnail e o que vai para as colunas `*_key` da entidade. Afeta env (`S3_BUCKET*`), criação de bucket no Compose/testes, API e worker. O project-plan (§4) pede planejar crescimento e custo de armazenamento desde o início.

**Options:**

### Option A: Um bucket, prefixo por vídeo usando a PK interna
- `videos/<videoId>/original<.ext>` e `videos/<videoId>/thumbnail.jpg` num único bucket privado (`S3_BUCKET`).
- **Pros:** uma variável de env, uma política, um bucket para criar; apagar um vídeo é apagar um prefixo; usa o UUID interno (não o código público de TD-09); permite lifecycle por prefixo no futuro.
- **Cons:** políticas diferentes por tipo (ex.: thumbnails com cache público) exigem regra por prefixo.

### Option B: Dois buckets (`videos` e `thumbnails`)
- Original num bucket, thumbnails em outro.
- **Pros:** políticas, lifecycle e classes de armazenamento independentes por tipo.
- **Cons:** duas variáveis, duas criações de bucket e dois lugares para limpar por vídeo; ganho só aparece se as políticas divergirem, o que nenhuma capability da fase exige.

### Option C: Prefixo por canal (`channels/<channelId>/videos/<videoId>/...`)
- Agrupa por dono.
- **Pros:** facilita medir uso de storage por canal.
- **Cons:** a chave muda se um vídeo mudar de canal; quota por canal não é capability de nenhuma fase.

**Recommendation:** **Option A**. É a forma mais simples que atende a fase, mantém o bucket privado (coerente com TD-10) e deixa a porta aberta para lifecycle por prefixo quando houver necessidade de custo. As chaves gravadas no banco são relativas ao bucket, não URLs.

**Decision:** A (Um bucket, prefixo por vídeo com a PK interna)

---

## TD-13: Endpoint Público vs Interno para Assinatura de URLs Pré-assinadas

**Scope:** Cross-layer

**Capability:** Transversal — covers: Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance; Reprodução via streaming (sem necessidade de download completo); Download do vídeo pelo usuário

**Context:** Depende de TD-02, TD-10 e TD-11. Pela regra do `CLAUDE.md`, a API fala com o storage pelo nome do serviço (`http://minio:9000`). Mas URLs pré-assinadas são usadas **pelo browser no host**, que não resolve `minio`, e o host faz parte da assinatura SigV4: não dá para reescrever a URL depois de assinada. Esta é a única exceção legítima à regra "nunca localhost": um endereço voltado ao cliente, não uma conexão entre containers. Afeta env, Joi, `compose.yaml` e as duas instâncias de cliente.

**Options:**

### Option A: Dois endpoints em env — `S3_ENDPOINT` (interno) e `S3_PUBLIC_ENDPOINT` (voltado ao cliente)
- Operações servidor→storage usam um cliente com `S3_ENDPOINT=http://minio:9000`; presign de URLs entregues ao cliente usa outro cliente com `S3_PUBLIC_ENDPOINT=http://localhost:9000` em dev (em produção, o domínio público do S3/CDN). O worker usa o endpoint interno até nas URLs que entrega ao FFmpeg (TD-06).
- **Pros:** sem mudança no host do desenvolvedor; espelha produção (endpoint interno de VPC vs público); explícito e testável.
- **Cons:** duas instâncias de cliente; o e2e precisa usar URLs assinadas com o endpoint que o container de teste alcança (TD-15).

### Option B: Hostname único resolvível dos dois lados
- Um nome (ex.: `minio.local`) que aponta para o MinIO dentro da rede do Compose (alias de rede) e para `127.0.0.1` no host (`/etc/hosts`).
- **Pros:** um só cliente, uma só URL.
- **Cons:** exige editar `/etc/hosts` em cada máquina (setup frágil, não versionado); não espelha produção.

**Recommendation:** **Option A**. É a única que funciona com `docker compose up` sem configuração manual no host e que mantém a mesma forma em produção. As chaves `S3_ENDPOINT`/`S3_PUBLIC_ENDPOINT` (mais `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_BUCKET`, `S3_FORCE_PATH_STYLE`) formam o contrato canônico de env entre Joi, `.env.example` e `compose.yaml`.

**Decision:** A (S3_ENDPOINT interno + S3_PUBLIC_ENDPOINT)

---

## TD-14: Imagem do MinIO e Provisionamento do Bucket no Compose

**Scope:** Repo-wide

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** O storage é MinIO (decisão dada), mas **como subi-lo mudou**: o projeto MinIO parou de publicar a imagem Docker community em 23/10/2025 e declarou o repositório em modo de manutenção em 03/12/2025, sem novas features e com correções de segurança avaliadas caso a caso. Uma imagem sem manutenção ou sem tag fixa pode quebrar o `docker compose up` de quem clonar o fork. O bucket também precisa existir (e ter CORS para TD-02) antes da API e dos testes.

**Options:**

### Option A: Última imagem oficial `minio/minio` com tag `RELEASE.*` fixa + serviço init com `mc`
- Fixa a última release publicada (sem `latest`); um serviço one-shot (`minio/mc`, tag fixa) cria o bucket e sai; API e worker dependem dele com `service_completed_successfully`.
- **Pros:** imagem "original", sem terceiros; comportamento conhecido e documentado; bom para dev/teste local.
- **Cons:** congelada, sem correções futuras (CVEs conhecidas não corrigidas); risco de a tag ser removida do registry.

### Option B: Imagem mantida por terceiros (ex.: Chainguard `cgr.dev/chainguard/minio`, ou fork community) + serviço init
- Mesmo arranjo, com build mantido externamente a partir do código-fonte.
- **Pros:** recebe correções; continua sendo MinIO (mesma API).
- **Cons:** dependência de terceiro (política de tags e de gratuidade pode mudar, ex.: Chainguard só garante a tag `latest` grátis, sem pin de versão); menos material de referência.

### Option C: Bucket criado pela própria aplicação no bootstrap (sem serviço init)
- A API/worker chamam `CreateBucket` se não existir (qualquer que seja a imagem).
- **Pros:** sem serviço extra no Compose.
- **Cons:** a aplicação ganha uma responsabilidade de infra que não existe em produção (lá o bucket é provisionado fora); credenciais da app precisariam de permissão de criar bucket.

**Recommendation:** **Option A** (imagem oficial com tag `RELEASE.*` fixa + init `mc`). É uma escolha deliberada para **dev/teste local**, onde o risco de CVE é baixo e a reprodutibilidade importa mais, e isso deve ficar registrado no `CLAUDE.md` como limitação conhecida. A troca para uma imagem mantida (Opção B) fica isolada no `compose.yaml`, e em produção o alvo é o S3. A tag exata é fixada no `plan-resolve`.

**Decision:** B (cgr.dev/chainguard/minio + cgr.dev/chainguard/minio-client, pin por digest + serviço init mc)

**Revisions:**

- 2026-12-19 — **Opção A deixou de ser viável:** em 2026-12-19 nenhuma tag `minio/minio` nem `minio/mc` (nem `RELEASE.*`, nem `latest`) pode ser baixada do Docker Hub ou do quay.io (`docker manifest inspect` falha; a API do Docker Hub retorna 404 para o repositório). `cgr.dev/chainguard/minio:latest` e `cgr.dev/chainguard/minio-client:latest` respondem. A decisão não foi trocada aqui: a substituição pela Opção B (com pin por digest, já que a Chainguard só garante `latest` gratuita) será feita via `/decide`. _Rationale:_ OQ-17 — premissa da opção escolhida invalidada pelo registry; OQ-17 permanece aberta até a substituição.
- 2026-12-19 — **Decisão trocada de A para B:** `cgr.dev/chainguard/minio@sha256:e4d7e793dd1057d6b5c1157100022f00b3f78ca562aded06e88a6c32f75cb9a6` e `cgr.dev/chainguard/minio-client@sha256:539c8423e32b186cacfb5d02730337a8ad1aa1b2af32db23bbbc5b68d4692a78` (digests de `latest` em 2026-12-19). O arranjo do serviço init continua o mesmo. O digest é atualizado de forma deliberada, nunca por `latest` flutuante. _Rationale:_ a Opção A ficou inviável (revisão anterior). Fecha a OQ-17.
- 2026-12-19 — **Nota no `CLAUDE.md` reescrita para a Opção B:** a nota de "limitação conhecida" do Recommendation (imagem oficial congelada, risco de CVE) deixa de valer. O `CLAUDE.md` registra que a imagem do MinIO e a do cliente do serviço init são de terceiro (Chainguard: `cgr.dev/chainguard/minio` e `cgr.dev/chainguard/minio-client`), fixadas por digest no `compose.yaml`, e como atualizar o digest (`docker buildx imagetools inspect cgr.dev/chainguard/<imagem>:latest`, trocar o `@sha256:` no `compose.yaml`, subir o Compose e rodar a suíte). _Rationale:_ IC-2 — o Recommendation ainda justificava a Opção A; o `/plan-build` consome essa prosa ao pé da letra.

---

## TD-15: Estratégia de Testes com Infra Real (storage, fila, worker)

**Scope:** Backend

**Capability:** Transversal — covers: Serviço de armazenamento de arquivos (vídeos e thumbnails); Serviço de processamento em segundo plano (filas); Processamento automático do vídeo após upload (extração de duração e metadados); Geração automática de thumbnail a partir de um frame do vídeo

**Context:** O desafio exige que fila, worker e storage sejam exercitados de verdade pelos testes. **Conflito com o guia existente:** `.claude/skills/testing-guide-nestjs-project/references/external-systems.md` prescreve *filesystem local* para object storage em testes. Esta decisão substitui esse trecho para a Fase 03, e o guia precisa ser atualizado no plano. Um risco concreto: o container `video-worker` (TD-05) que roda em dev consumiria os jobs enfileirados pelos testes se compartilhassem fila e Redis.

**Options:**

### Option A: Serviços do Compose (MinIO + Redis) com isolamento lógico + processor in-process nos testes
- Integração e e2e usam `minio` e `redis` reais do Compose, com bucket de teste dedicado (`S3_BUCKET` do env de teste) e prefixo/DB de Redis de teste (ex.: `QUEUE_PREFIX=test`), para que o `video-worker` de dev **não** consuma jobs de teste. O e2e registra o processor no próprio módulo de teste e espera o vídeo chegar a `ready`, com um vídeo sintético curto gerado por `ffmpeg -f lavfi testsrc` no setup. O `ffmpeg` também é instalado na imagem da API (para o processor rodar no runner de testes).
- **Pros:** segue o padrão já usado com Postgres (serviços do Compose, `--runInBand`); exercita S3, BullMQ e FFmpeg de verdade; sem dependência nova; rápido.
- **Cons:** isolamento por convenção (bucket e prefixo), não por instância; o e2e não testa o container `video-worker` em si (só o mesmo código); exige limpeza de bucket e fila entre suítes.

### Option B: Testcontainers (MinIO e Redis efêmeros por suíte)
- Cada suíte sobe seus containers via Testcontainers.
- **Pros:** isolamento total por instância; sem colisão com serviços de dev.
- **Cons:** os testes rodam **dentro** do container `nestjs-api`, então Testcontainers exigiria montar o socket do Docker no container (Docker-in-Docker ou acesso ao daemon do host), quebrando o modelo atual; startup mais lento; diverge do padrão do Postgres.

### Option C: Compose de teste dedicado (`compose.test.yaml` ou profile `test`) com instâncias separadas
- Serviços `minio-test`/`redis-test` separados, ativados por profile.
- **Pros:** isolamento físico sem Testcontainers; o worker de dev não enxerga a fila de teste.
- **Cons:** dobra a definição de serviços e o env; mais containers rodando localmente; o Postgres atual não segue esse padrão (inconsistência).

**Recommendation:** **Option A**. É a evolução direta do padrão já adotado para o Postgres (serviços do Compose, banco compartilhado, `--runInBand`) e cumpre "infra real" sem Docker-in-Docker. O isolamento por bucket e prefixo de fila próprios resolve o risco do worker de dev consumir jobs de teste. O `plan-build` deve incluir a atualização de `external-systems.md` (storage real em vez de filesystem local) como entregável.

**Decision:** A (Serviços do Compose + isolamento lógico + processor in-process nos testes)

**Revisions:**

- 2026-12-19 — Endpoint público no ambiente de teste: os testes rodam dentro do container `nestjs-api`, onde `localhost:9000` não alcança o MinIO; no ambiente de teste `S3_PUBLIC_ENDPOINT` = `S3_ENDPOINT` = `http://minio:9000` (nome do serviço do Compose), e os testes seguem as URLs pré-assinadas de verdade (PUT das partes, GET do 302). O dev mantém `localhost:9000` para o navegador (TD-13). _Rationale:_ ponto levantado pelo usuário no `plan-resolve` — URL assinada para o host não é alcançável de dentro do container.
- 2026-12-19 — Mecanismo de env de teste: hoje o Jest usa `setupFiles: ["dotenv/config"]` (package.json e test/jest-e2e.json) e carrega o mesmo `.env` do dev. Um setup próprio (ex.: `test/setup-env.ts`) carrega o `.env` e em seguida o `.env.test` com override, e substitui `dotenv/config` nas duas configs do Jest. O `.env.test` é versionado e contém só os overrides de teste (`S3_BUCKET`, `S3_PUBLIC_ENDPOINT`, prefixo da fila BullMQ, demais que o plano exigir); o bucket de teste é provisionado pelo mesmo serviço init de TD-14. _Rationale:_ ponto levantado pelo usuário no `plan-resolve` — sem env de teste, o isolamento por bucket/prefixo da recomendação não tem como acontecer.
- 2026-12-19 — Atualização do guia de testes como entregável do `plan-build`: além de `references/external-systems.md` (já previsto), o plano deve corrigir em `.claude/skills/testing-guide-nestjs-project/` a linha "Service with side-effect dep (email, storage) → … or local adapter" (`SKILL.md:70`), `artifacts/services.md:23` e `:168` e a seção "Object Storage — Local Filesystem" de `references/external-systems.md`, trocando para MinIO real com isolamento por bucket/prefixo. _Rationale:_ ponto levantado pelo usuário no `plan-resolve` — o guia contradiz TD-15 e é herdado pelo `context.md` (`## Testing Requirements`).

---

## Decisions Summary

| ID | Scope | Decision | Recommendation | Choice |
|----|-------|----------|---------------|--------|
| TD-01 | Backend | Tecnologia da fila | A — BullMQ + Redis-compatível (`@nestjs/bullmq`) | A |
| TD-02 | Cross-layer | Estratégia de upload 10GB | A — S3 Multipart + URLs pré-assinadas por parte | A |
| TD-03 | Cross-layer | Limites e políticas do upload | A — parte fixa do servidor + validação declarada e `HeadObject` | A |
| TD-04 | Backend | Gatilho de fim de upload / consistência DB ↔ fila | A — endpoint `complete` idempotente + `jobId = videoId` | A |
| TD-05 | Repo-wide | Execução do worker | A — mesmo codebase, entrypoint próprio, container `video-worker` | A |
| TD-06 | Backend | Invocação FFmpeg e acesso ao original | A — `spawn` de ffprobe/ffmpeg via URL pré-assinada (Range) | A |
| TD-07 | Backend | Seleção do frame da thumbnail | B — filtro `thumbnail` a partir de offset de 10% | B |
| TD-08 | Backend | Ciclo de status e falhas | A — `draft → processing → ready \| failed` + retry BullMQ | A |
| TD-09 | Cross-layer | Identificador da URL única | B — código curto base64url de 11 chars, `UNIQUE` + retry | B |
| TD-10 | Cross-layer | Streaming e download | A — 302 para URL GET pré-assinada (Range/206 no storage) | A |
| TD-11 | Backend | Cliente S3 | A — AWS SDK v3 | A |
| TD-12 | Backend | Buckets e chaves | A — bucket único, `videos/<videoId>/...` | A |
| TD-13 | Cross-layer | Endpoint de assinatura | A — `S3_ENDPOINT` interno + `S3_PUBLIC_ENDPOINT` | A |
| TD-14 | Repo-wide | Imagem do MinIO e provisionamento | A — `minio/minio` com tag fixa + init `mc` | B |
| TD-15 | Backend | Testes com infra real | A — serviços do Compose + isolamento por bucket/prefixo + processor in-process | A |

**Dependências entre decisões:** TD-01 → TD-04, TD-08, TD-15 · TD-02 → TD-03, TD-04, TD-13 · TD-05 → TD-06, TD-15 · TD-06 → TD-07 · TD-09 → TD-10 · TD-11 → TD-13 · TD-13 → TD-10.

**Fora de escopo (sem TD, por não ter capability na Fase 03):** transcodificação/HLS/DASH, thumbnail customizada e visibilidade/publicação (Fase 04), player (Fase 05), reprocessamento manual e varredura de reconciliação, quota de storage por canal.

## Fontes consultadas

- NestJS — Queues (`@nestjs/bullmq`): https://docs.nestjs.com/techniques/queues
- pg-boss (README/releases): https://github.com/timgit/pg-boss
- MinIO — Bucket Notifications: https://docs.min.io/community/minio-object-store/administration/monitoring/bucket-notifications.html
- Docker — MinIO End of Life: https://www.docker.com/blog/minio-end-of-life-how-to-stay-patched-and-audit-ready-with-docker-els/
- InfoQ — MinIO S3 API alternatives (dez/2025): https://infoq.com/news/2025/12/minio-s3-api-alternatives/
- Chainguard — MinIO containers: https://www.chainguard.dev/fr-FR/unchained/secure-and-free-minio-chainguard-containers
- Skill do projeto: `.claude/skills/nestjs-best-practices/rules/micro-use-queues.md`; guia de testes: `.claude/skills/testing-guide-nestjs-project/references/external-systems.md`
