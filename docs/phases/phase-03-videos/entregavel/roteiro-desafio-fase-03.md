# Roteiro — Desafio Fase 03 (Upload e Processamento de Vídeos)

> Diário de bordo para pausar e retomar. Última atualização: 2026-12-29.
> Repositório: raiz deste repositório
> Fork: https://github.com/andrematecki/mba-ia-greenfield-project
> Enunciado: `docs/desafio-fase-03-videos.md`
> Mapa visual do fluxo: [`mapa-visual-fase-03.html`](mapa-visual-fase-03.html) (nesta pasta)

---

## 📍 ONDE PAREI

**Etapa atual:** ✅ `/implement` **concluído** (14/14 SIs + verificação final, `0181046`) · ✅ **teste humano aprovado** (29/12) · 🔄 **Fechamento**: commit do entregável → PR para a `dev`.

**🚨 Teste manual:** os testes **apagam o banco de dev** (`cleanAllTables` em `videos`/`channels`/`users`). Fazer o teste manual **depois** de rodar a suíte e recadastrar/confirmar/logar o usuário do `api.http` antes. O `video-worker` já processa de verdade: com `size_bytes` = tamanho real, o vídeo vai `processing → ready` com thumbnail no MinIO (logs: `docker compose logs -f video-worker`).

**Branch:** `feature/phase-03-videos` (sincronizada com o fork).

**Próxima ação exata:**
1. ✅ ~~**Verificação final:**~~ feita (só mudou o status do `progress.md`). Na sessão do `/implement` (ou `/clear` → `/implement fase 03`, que vai direto para ela): suíte completa, tsc, lint, build e relatório de conclusão; `progress.md` → `Status: completed`. Trazer aqui para revisar e commitar.
2. ✅ ~~**Teste humano:**~~ aprovado — roteiro em `docs/phases/phase-03-videos/entregavel/teste-humano-fase-03.http` (7 faixas do mapa + caminho B + extra TTL).
3. ✅ ~~**`CLAUDE.md` da raiz:**~~ feito em `0181046` (3 linhas da Architecture: API emite URLs assinadas, `video-worker`, fila Valkey + BullMQ). fila deixa de ser `TBD` (Valkey + BullMQ) + seção de vídeos coerente com o código.
4. **Entregável:** `docs/phases/phase-03-videos/entregavel/` — `README.md`, `teste-humano-fase-03.http`, `teste-humano.sh`, `roteiro-desafio-fase-03.md` (cópia deste diário), `mapa-visual-fase-03.html`; `fixtures/` git-ignorado. `api.http` segue na versão da fase 02. Falta commitar.
5. **PR** `feature/phase-03-videos` → `dev` (`gh pr create --repo andrematecki/mba-ia-greenfield-project --base dev`).

---

## 🧭 O workflow (visão geral)

```
/research → /plan-context → /plan-validate ⇄ /plan-resolve → /plan-build → [/plan-test-specs] → /implement → fechamento
   ✅            ✅               ✅ clean                          ✅            ✅                 ✅ 14/14     ⬜ próximo
```

| Etapa | Skill | Artefato | Status |
|---|---|---|---|
| Pesquisar e decidir | `/research` | `docs/decisions/technical-decisions-phase-03-videos.md` | ✅ |
| Consolidar contexto | `/plan-context` | `docs/phases/phase-03-videos/context.md` | ✅ |
| Validar | `/plan-validate` | `validation.md` (precisa fechar **clean**) | ✅ clean |
| Resolver + fixar libs | `/plan-resolve` | atualiza decisões/contexto + `library-refs.md` | ✅ 2 rodadas + `/decide` (TD-14); `library-refs.md` gerado |
| Gerar o plano | `/plan-build` | `phase-03-videos.md` (SIs + Technical Specs + Dependency Map + Deliverables) | ✅ Phase A (specs) + Phase B (14 SIs) |
| Specs de teste | `/plan-test-specs` | specs e2e — **necessária nesta fase** (sem ela não há e2e dos endpoints) | ✅ 5 specs |
| Implementar | `/implement` | código + `progress.md` | ✅ 14/14 SIs + verificação final |
| Fechamento | — | DoD + `CLAUDE.md` atualizado + PR para `dev` | ⬜ |

**Regras de ouro:**
- Rodar `/clear` entre etapas (os arquivos guardam a memória, não a conversa).
- **Commitar ao fim de cada etapa** (o `git log` prova que o workflow foi seguido).
- As skills do workflow só rodam se **você** digitar o comando (têm `disable-model-invocation`).
- Revisar criticamente cada saída — o validate **não é infalível** (ver lacunas abaixo).

---

## ✅ O que já foi feito

### Etapa 0 — Setup e base verde

1. **Git Flow montado no fork**
   - O fork só tinha `main`. Todas as branches do original (`dev`, `ia-crua`, `feature/*`) foram enviadas ao fork. Remote `upstream` aponta para `devfullcycle/mba-ia-greenfield-project`.
   - A `dev` do original estava 41 commits **atrás** da `main` → avançada por fast-forward até a `main`.
   - Criada `feature/phase-03-videos` a partir da `dev`.
2. **Ferramentas**
   - `gh` (GitHub CLI) instalado pelo binário oficial em `~/.local/bin/gh` (Homebrew não tem mais binário para Mac Intel) e autenticado.
3. **Baseline herdada estava quebrada → 2 bugfixes em branches separadas (`bugfix/*` a partir da `dev`)**
   - **PR #1 — `bugfix/migrations-integration-spec`** (merged): o teste de migrations apagava só as tabelas, sobrava o enum `verification_tokens_type_enum` e o Jest travava. Correção: `dataSource.dropDatabase()` no `beforeAll` + `try/finally` no `afterAll`.
   - **PR #2 — `bugfix/lint-baseline`** (merged): 150 erros de lint herdados. Correção **mínima** (decisão sua): regras type-checked viram *warning* só em arquivos de teste (`eslint.config.mjs`), e `channels.service.ts` (produção) ganhou tipo no lugar do `any`. Dívida registrada no PR.
   - `dev` trazida para a feature; **DoD verde na feature**: lint exit 0 · `tsc` OK · 144/144 unit+integration · 52/52 e2e.

### Etapa 1 — Research
- Doc gerado por você com 15 TDs. Revisado; **TD-08 ajustado** para explicitar upload abandonado (partes órfãs expiram no MinIO; no **S3 de produção exige regra de lifecycle** `AbortIncompleteMultipartUpload`; rascunhos órfãos = dívida).

### Etapa 2 — Plan context
- `context.md` gerado: 9/9 capacidades cobertas por TDs; decisões e convenções herdadas das fases 01–02.

### Etapa 3 — Validate ⇄ Resolve ✅
- **Validate #1:** dirty, 21 pendências (15 TDs pendentes + AMB-1..5 + DG-1).
- **Resolve #1:** 15 TDs decididos (todos na opção recomendada) + 5 ambiguidades respondidas. ⚠️ `library-refs.md` **não foi gerado** (context7 não estava configurado).
- **Validate #2:** dirty, 5 pendências (AMB-6, OQ-16..19 — ver abaixo).
- **context7 adicionado ao `.mcp.json`** (commit próprio).
- **Resolve #2 (com context7):** `library-refs.md` gerado (`@nestjs/bullmq ^12`, `bullmq ^6.9`, `@aws-sdk/client-s3` e presigner `^3.1194`); fila `valkey/valkey:9.2-alpine` + `noeviction`; formatos MP4 (H.264/AAC) e WebM validados no início e no worker; MinIO expira multipart em 24h (confirmado); SDK com checksum `WHEN_REQUIRED`; **as 3 lacunas de teste foram tratadas** como revisões do TD-15. Sobrou **OQ-17** (TD-14 inviável).
- **`/decide` no TD-14:** imagens oficiais do MinIO não são mais baixáveis → TD-14 trocado de A para **B**: `cgr.dev/chainguard/minio` + `cgr.dev/chainguard/minio-client` fixadas por **digest** (digests conferidos no registry: existem). Obs.: o `/decide` trocou a letra no próprio TD e registrou em *Revisions*, em vez de marcador de *Supersede* — rastreável, aceito pelo validate.
- **Validate #3:** ✅ **clean**, 0 pendências.

### Etapa 4 — Plan build ✅
- **Phase A** (Technical Specs): Data Model (`videos`, 18 colunas), Environment contract (13 vars), 6 API Contracts, Authorization Matrix, Error Catalog (9 códigos + 5 `failure_reason`), Events/Messages (`process-video`). Pausado para revisão.
- **Revisão (ajustes aplicados, conferidos na doc oficial):**
  1. `complete` interrompido entre `CompleteMultipartUpload` e o commit → reenvio recebe `NoSuchUpload`; a API confere com `HeadObject` e segue (antes ficaria preso em `draft`).
  2. Falhas definitivas do worker usam `UnrecoverableError` do BullMQ (sem retry); handler de falha final só grava `PROCESSING_ERROR` se ainda estiver em `processing`.
- **Phase B** (14 SIs): 03.1 infra Compose · 03.2 env + `.env.test` · 03.3 StorageModule · 03.4 entidade/migration/módulo · 03.5 POST /videos · 03.6 retomada · 03.7.1 fila · 03.7.2 complete · 03.8.1 MediaService · 03.8.2 processor · 03.8.3 worker/container · 03.9 GET /videos/:code · 03.10 stream/download · 03.11 guia de testes + openapi. Os dois ajustes da revisão foram incorporados (03.7.2 e 03.8.2).
- Revisão: ✅ aprovado. Testes unit/integration por SI; **e2e delegados ao `/plan-test-specs`**; `progress.md` é criado pelo `/implement`.

### Etapa 5 — Plan test specs ✅
- 5 specs e2e em `nestjs-project/specs/` (um por SI de endpoint), todos os ACs cobertos; usam `body.error` (padrão real do código).
- Ajuste: `VIDEO_URL_TTL_SECONDS` virou variável de ambiente (300s; `2` no `.env.test`) para o e2e de expiração não esperar minutos.

### Etapa 6 — Implement (em andamento)
Rotina por SI: `/implement` para → análise aqui (conferindo os ACs nos containers) → commit → "sim".

| SI | O que entrou | Verificação | Commit |
|---|---|---|---|
| 03.1 | Valkey (`noeviction`), MinIO Chainguard + `minio-init` (buckets `streamtube`/`streamtube-test`), ffmpeg na imagem | todos os ACs ✅ · 144/144 | `e4ce64b` |
| 03.2 | Namespaces `storage`/`upload`/`queue` + Joi; `.env.test` (4 overrides); `test/setup-env.ts` no Jest unit e e2e | 165/165 · e2e 52/52 · tsc ✅ · lint 0 erros | `cc5200b` |
| 03.3 | `StorageModule`: 2 clients S3 (interno/público, `WHEN_REQUIRED`), 9 operações, tradução de erros, chaves `videos/{id}/…`, helper `src/test/minio.ts` | 7 ACs ✅ (sem `x-amz-checksum-*`, `206`, `attachment`) · 175/175 · e2e 52/52 · buckets limpos | `045e6bc` |
| 03.4 | Entidade `Video` (enum de status, `bigint`→`number`), migration `CreateVideos` (down remove o enum), código de 11 chars, `ChannelsService.findByUserId`, `VideosModule` | 6 ACs ✅ · 186/186 · e2e 52/52 · `migration:generate --dryrun` = No changes | `9b52e08` |
| 03.5 | `POST /videos`: valida formato/tamanho (422), rascunho no canal, multipart + URLs por parte; abort se o insert falhar; até 5 tentativas em colisão de `code` | 8 cenários e2e do spec ✅ · 203/203 · e2e 60/60 · lint 0 erros (225 warnings) | `f55c3fc` |
| fix | `src/test/minio.ts`: MinIO ignora `Prefix` parcial no `ListMultipartUploads` → lista tudo e filtra no código | bucket de teste vazio após a suíte (0 objetos, 0 incompletos) | `08a6a01` |
| 03.6 | `GET /videos/:code/upload`: partes recebidas (`listParts`) + URLs só das faltantes; `upload: null` fora de draft; `findOwnedByCode` (404 igual p/ inexistente e mal formado, 403 outro canal) | 5 cenários e2e ✅ · 211/211 · e2e 65/65 · bucket limpo | `2967ebc` |
| 03.7.1 | `QueueModule` (BullMQ + Valkey, prefixo via `queueConfig`), fila `video-processing` + opções do job, helper `src/test/queue.ts` (só limpa prefixo `-test`) | prefixo de teste isolado ✅ · `jobId` repetido = 1 job ✅ · 214/214 · e2e 65/65 · build + `node dist/main` sobe ✅ | `960b739` |
| 03.7.2 | `POST …/upload/complete`: junta partes, confere tamanho (divergência apaga + `failed`), `draft→processing` e só depois enfileira (`jobId=videoId`); idempotente em `processing`; reconcilia `NoSuchUpload` via `HeadObject`; exige partes 1..N | 8 cenários e2e ✅ · 230/230 · e2e 73/73 · bucket e fila limpos | `de01de2` |
| 03.8.1 | `MediaService`: `probe` (ffprobe → container, duração, codecs, dimensões) e `extractThumbnail` (filtro `thumbnail`, JPEG 1280 px); `isSupportedMedia` (lista fechada, sem áudio OK); fixtures geradas por `ffmpeg -f lavfi` | `shell: false` ✅ · JPEG validado pelo cabeçalho ✅ · 255/255 · bucket limpo | `c883aad` |
| 03.8.2 | `VideoProcessingProcessor`: guarda de status → `headObject` → probe → formato → thumbnail → `ready`; falha de conteúdo = motivo + `UnrecoverableError`; resto retenta e a última grava `PROCESSING_ERROR` (só se ainda `processing`); `markReady`/`markFailed` condicionados; `VideoFailureReason` | ffmpeg real → `ready` ✅ · `mpeg4` 1 tentativa ✅ · retry 3× ✅ · 297/297 · e2e 73/73 | `7433222` |
| 03.8.3 | `src/worker.ts` (contexto sem HTTP) + `WorkerModule`; serviço `video-worker` no Compose (sem portas, `init: true`); config e TypeORM numa fonte única p/ API e worker; `dist-worker/` em dev | sem porta ✅ · upload → `ready` pelo worker ✅ · suíte com worker ligado = 0 linhas no log dele ✅ · 300/300 · e2e 73/73 · build com `main.js` + `worker.js` | `bad5ee0` |
| 03.9 | `GET /videos/:code` (`@Public()`): só `ready`, 404 igual p/ inválido/inexistente/não pronto (até p/ o dono); resposta campo a campo; `thumbnail_url` assinada pública com TTL configurável | 5 cenários e2e ✅ (expiração real em 3 s) · 310/310 · e2e 78/78 | `e557843` |
| 03.10 | `GET …/stream` (anônimo, `ready`) e `GET …/download` (dono, ≠ `draft`): `302` + `Cache-Control: no-store` para URL assinada; `attachmentDisposition` (remove controle, escapa aspas, `filename*` UTF-8 p/ acento) | 6 cenários e2e ✅ (Range 206 com bytes iguais ao original) · 326/326 · e2e 84/84 | `a6dd958` |
| 03.11 | Guia de testes: MinIO real + bucket/prefixo de teste, processor in-process, fixtures lavfi (sem "local adapter"); `openapi.json` com as 6 rotas; **+ correção minha:** `openapi:export` via `nest build` (schemas deixam de sair vazios) + teste que trava a regressão | 353/353 · e2e 84/84 · tsc · lint 0 erros · build `main.js`+`worker.js` | `ca47395` |

**Adaptações do 03.1** (imagens Chainguard): `mc` sem shell → alias via `MC_HOST_local`; CORS do MinIO é global → `MINIO_API_CORS_ALLOW_ORIGIN` no serviço `minio` (ETag já exposto); healthcheck só com bash (`/dev/tcp`).
**Ajuste da revisão do 03.11 (feito por mim):** a cobrança do export com plugin foi ignorada pelo `/implement` de novo — schemas vazios. Corrigido: `openapi:export` = `nest build && node dist/openapi-export` → 18 schemas com propriedades (incl. fase 02 e DTOs aninhados); teste lê o `openapi.json` versionado. **Lição reforçada:** cobranças fora do plano precisam ser verificadas na análise, não só pedidas.
**Nota do 03.10:** nomes com acento ganham `filename*=UTF-8''…` (sem isso o navegador mostraria `fÃ©rias.mp4`) — fora do plano, bom acerto. **Risco a testar:** TTL do stream (300 s) × player reaproveitando a URL do MinIO em vídeos longos (ver teste humano).
**Achados da revisão do 03.9:** (1) o Swagger da API **está correto** — o plugin infere os DTOs de resposta pelos tipos TS + comentários (ex.: `duration_seconds` nullable), então a regra `.claude/rules/nestjs-dtos.md` ("response DTO exige `@ApiProperty`") parte de premissa errada → ajuste futuro no texto da regra; (2) **bug antigo (fase 02):** `openapi:export` via ts-node não aplica o plugin e o `openapi.json` versionado tem schemas vazios → cobrar no SI-03.11 (texto pronto acima). `duration_seconds` pode ser `null` (WebM sem duração) — desvio justificado do contrato.
**Notas do 03.8.3 (fora do plano, justificados):** `dist-worker/` (o watch de um container apagava o `dist/` do outro); `UsersModule` no worker (relação `Channel#user`); tini para o SIGTERM chegar ao worker. **Ressalva:** em dev o log `Video worker stopped (SIGTERM)` não aparece na maioria das paradas (tini sai antes) — corrigido o texto do `CLAUDE.md`; em produção não ocorre e nenhum job se perde (stalled check).
**Bug achado na revisão do 03.8.2 (corrigido por mim no mesmo commit):** com o MinIO fora do ar o ffprobe sai com erro e o vídeo virava `PROBE_FAILED` **definitivo** (vídeo válido perdido). Correção: `headObject` antes do ffprobe (storage fora → retry) + **timeout** de 5 min em ffprobe/ffmpeg com `MediaTimeoutError` retentável. O `/implement` não fez o timeout pedido — **lição: ajustes fora do plano precisam ser pedidos explicitamente e conferidos na análise**.
**Notas do 03.8.1:** offset da thumbnail = `min(5 s, duração/2)` (TD-07 deixa como constante); `format_name` é família de demuxers → `.mov` H.264/AAC passa como MP4 e `.mkv` VP9/Opus como WebM (codecs seguem fechados; upload já exige `.mp4`/`.webm`); WebM sem duração tratado como `null`.
**Fora do plano no 03.7.2 (bom achado):** o S3 aceita juntar um subconjunto de partes → uma parte esquecida viraria `failed`/`SIZE_MISMATCH`; o service exige a lista exata 1..N e responde `422 UPLOAD_INCOMPLETE` mantendo o rascunho.
**Fora do plano no 03.7.1 (justificado):** `ioredis` instalado (no BullMQ 6 virou peer opcional) e Jest transformando `@nestjs/bullmq`/`bull-shared` (pacotes ESM-only; o Node 25 roda, o Jest não). Sobra a chave `streamtube-test:video-processing:meta` após o e2e (só metadado; o spec do 03.7.2 faz `obliterate`).
**🧪 Teste humano — ✅ aprovado (29/12).** Arquivos antigos (`api.http` com token real, `sample.mp4`, `http/upload-happy-path.http`) foram descartados; o teste foi regerado e movido para o entregável `docs/phases/phase-03-videos/entregavel/`:
- `teste-humano-fase-03.http` — REST Client, passo a passo pelas 7 faixas do mapa visual + caminho B + extra TTL.
- `teste-humano.sh` — ajudante de terminal (roda de dentro da pasta): `video` (gera fixtures com ffmpeg no container: `video-teste.mp4` 12275753 B, 60 s 1280×720, e `disfarcado.mp4` 130086 B, AVI), `partes <code> [N]`, `falso`, `stream` (302 + Range 206), `download` (302 + `Content-Disposition` + compara bytes), `banco`.
- `fixtures/` — gerado, git-ignorado pelo `.gitignore` da pasta.

### Commits na `feature/phase-03-videos`
```
0181046  encerrando a implementação da fase 03 e atualizando a arquitetura
ca47395  alinhando o guia de testes e o contrato OpenAPI à fase 03 (SI-03.11)
a6dd958  entregando streaming e download por redirecionamento (SI-03.10)
e557843  expondo a URL única pública do vídeo processado (SI-03.9)
bad5ee0  rodando o processamento num worker próprio (SI-03.8.3)
7433222  processando vídeos da fila até ready ou failed (SI-03.8.2 + ajustes)
c883aad  extraindo metadados e thumbnail com ffprobe/ffmpeg (SI-03.8.1)
de01de2  concluindo o upload e enfileirando o processamento (SI-03.7.2)
960b739  conectando a API à fila de processamento de vídeos (SI-03.7.1)
2967ebc  permitindo retomar upload interrompido (SI-03.6)
08a6a01  corrigindo a limpeza de multiparts pendentes (fix do helper de teste)
f55c3fc  pré-cadastrando vídeos e iniciando o upload multipart (SI-03.5)
9b52e08  criando a entidade Video, a migration e o VideosModule (SI-03.4)
045e6bc  encapsulando o object storage num StorageModule (SI-03.3)
cc5200b  configurando storage, upload e fila com env de teste (SI-03.2)
e4ce64b  subindo fila, object storage e ffmpeg no ambiente (SI-03.1)
90cf58b  tornando configurável o TTL das URLs de entrega    ← ajuste specs
7bad57c  especificando os cenários e2e (plan-test-specs)
5af6de2  fatiando a fase 03 em SIs (plan-build, fase B)     ← plan-build B
0948906  cobrindo conclusão interrompida e falhas definitivas ← revisão das specs
c78d9ab  escrevendo as Technical Specifications (fase A)    ← plan-build A
b3aeccc  trocando a imagem do MinIO; validação clean        ← decide + validate #3
753091d  fixando libs e versões e fechando lacunas de teste ← resolve #2
d8d6ee2  configurando o MCP do context7 no projeto          ← fundação de IA
7b1bb5f  registrando a segunda validação da fase 03 (dirty)  ← validate #2
0b6d874  decidindo os 15 TDs e esclarecendo o escopo         ← resolve #1
9dadf0c  registrando a primeira validação (dirty)            ← validate #1
03f7688  consolidando o contexto da fase 03                  ← context
10c66e8  registrando o research da fase 03                   ← research
10bf10e  (merge do PR #2 na dev — base da feature)
```

---

## 🧠 Decisões tomadas (resumo)

| TD | Tema | Decisão |
|---|---|---|
| 01 | Fila | BullMQ + Valkey (`valkey/valkey:9.2-alpine`, `noeviction`) via `@nestjs/bullmq` |
| 02 | Upload 10GB | S3 Multipart com URLs pré-assinadas por parte (bytes **nunca** passam pela API) |
| 03 | Limites | Parte fixa definida pelo servidor + validação declarada no início e `HeadObject` no fim |
| 04 | Gatilho | `POST /videos/:id/upload/complete` idempotente + `jobId = videoId` |
| 05 | Worker | Mesmo codebase `nestjs-project/`, entrypoint próprio, container `video-worker` |
| 06 | FFmpeg | `spawn` de ffprobe/ffmpeg lendo de URL pré-assinada (Range) |
| 07 | Thumbnail | Filtro `thumbnail` do FFmpeg a partir de offset de 10% |
| 08 | Status | `draft → processing → ready \| failed` + `failure_reason` + retry do BullMQ |
| 09 | URL única | Código curto aleatório base64url de 11 chars, `UNIQUE` + retry |
| 10 | Streaming/download | API responde 302 para URL GET pré-assinada (Range/206 servido pelo storage) |
| 11 | Cliente S3 | AWS SDK v3 |
| 12 | Buckets | Bucket único, chaves `videos/<videoId>/...` |
| 13 | Endpoints | `S3_ENDPOINT` (interno, `minio:9000`) + `S3_PUBLIC_ENDPOINT` (navegador, `localhost:9000`) |
| 14 | MinIO | **B** — Chainguard `minio` + `minio-client` pin por digest + serviço init `mc` (a opção A ficou inviável) |
| 15 | Testes | Serviços reais do Compose + isolamento por bucket/prefixo + processor in-process |

**Ambiguidades respondidas:** performance = arquivo nunca passa pela API (memória constante) · streaming público de vídeos `ready` · download só pelo dono autenticado, arquivo original · vídeo pertence ao **canal**, upload exige login · sem transcodificação (só formatos que o navegador reproduz).

---

## ⚠️ Pendências conhecidas

### Em aberto
- _Nenhuma no planejamento — validate clean._

### Resolvidas
- Resolve #2: AMB-6 (formatos), OQ-16 (Valkey 9.2), OQ-18 (AWS SDK + checksum), OQ-19 (expiração 24h do MinIO).
- As 3 lacunas de teste (endpoint de teste `minio:9000`, `.env.test` com setup próprio do Jest, correção do guia de testes como entregável do plan-build) — revisões do TD-15.
- OQ-17 (imagem do MinIO) — `/decide` → TD-14 opção B.

### Para cobrar no fechamento (não está nos SIs)
- **`CLAUDE.md` da raiz:** ainda diz `Message Queue (TBD)` → trocar por Valkey + BullMQ e adicionar a **seção de vídeos** (módulo, endpoints, fila/worker, storage) refletindo o código real. Os SIs só atualizam partes do `nestjs-project/CLAUDE.md` (serviços, Jest, worker).

### Para cobrar no `/plan-build` (✅ atendidos)
- ✅ Contrato do `complete` (TD-04): idempotente em `processing` — já está nas specs, e a recuperação via `HeadObject` foi adicionada.
- ✅ Atualização do guia de testes como entregável (SI-03.11): `external-systems.md`, `SKILL.md:70` (linha do "local adapter") e `artifacts/services.md` (revisões do TD-15).

### Dívidas fora do escopo (tarefas futuras, não fazer agora)
- Testes compartilham o banco de dev (`npm test` apaga dados do dev).
- `npm test` sem `--runInBand` gera falhas falsas.
- 184 warnings de lint nos testes (bloco temporário no `eslint.config.mjs` deve ser removido após corrigir).
- Limpeza de vídeos `draft` abandonados.
- **Vídeo preso em `processing` sem job:** se a API cair entre o `UPDATE → processing` e o `queue.add` e o cliente não repetir o `complete`, o vídeo fica parado (repetir resolve — endpoint idempotente). Solução completa: padrão *outbox* (job registrado no banco na mesma transação) ou reconciliador periódico. Mesma família dos rascunhos órfãos.
- `part_count` usa o `UPLOAD_PART_SIZE_BYTES` atual: mudar essa env com uploads em andamento quebra a conclusão deles (guardar o part size por vídeo resolveria).
- `.claude/rules/nestjs-dtos.md` diz que DTO de resposta exige `@ApiProperty`, mas o plugin infere pelos tipos TS — corrigir o texto da regra (os DTOs de vídeo seguem sem `@ApiProperty` e funcionam).
- Warnings de lint subindo com cada e2e (`res.body` sem tipo): 184 → 282 até o 03.7.2.
- `next-frontend/package-lock.json` modificado localmente — **não commitar** (fora do escopo).

---

## ⏭️ Próximos passos até concluir

### 1. Fechar o planejamento
- [x] `/mcp` → context7 conectado
- [x] `/plan-resolve fase 03` (+ colar as 3 lacunas)
- [x] Conferir se `docs/phases/phase-03-videos/library-refs.md` foi criado
- [x] `/decide` para substituir o TD-14 (Chainguard + digest) → `/plan-context fase 03`
- [x] `/plan-validate fase 03` → repetir resolve/validate até **`status: clean`**
- [x] Commit de cada rodada

### 2. Gerar o plano
- [x] `/clear` → `/plan-build fase 03` (Phase A + revisão das specs)
- [x] `/clear` → `/plan-build fase 03` de novo → **Phase B** (SIs)
- [x] Revisar `phase-03-videos.md`: SIs `SI-03.x`, Technical Specs (**Data Model, API Contracts, Authorization Matrix, Error Catalog, Events/Messages**), Dependency Map, Deliverables
- [x] Conferir os 2 itens de "Para cobrar no `/plan-build`"
- [x] `/plan-test-specs fase 03` (**necessário**: cria os e2e dos endpoints)
- [x] Commit

### 3. Implementar
- [x] `/clear` → `/implement fase 03`
- [x] SI por SI: só avançar com a suíte do SI verde; `progress.md` atualizado
- [~] Infra nova no `nestjs-project/compose.yaml`: MinIO (+ init) ✅, Valkey ✅ + fila conectada ✅, `video-worker` ✅
- [x] Migration `1798251770215-CreateVideos.ts`, entidade ligada ao canal
- [~] Commits por SI (03.1 ✅, 03.2 ✅, 03.3 ✅, 03.4 ✅, 03.5 ✅, 03.6 ✅, 03.7.1 ✅, 03.7.2 ✅, 03.8.1 ✅, 03.8.2 ✅, 03.8.3 ✅, 03.9 ✅, 03.10 ✅, 03.11 ✅)

### 4. Teste humano (não confiar só na IA)
✅ **Aprovado pelo usuário em 29/12.** Roteiro: `docs/phases/phase-03-videos/entregavel/teste-humano-fase-03.http` (preparação no topo: API em `start:dev`, logs do worker, `./teste-humano.sh video`).
- [x] Faixa 1 — formato/tamanho recusados (422) e pré-cadastro (201 draft, 3 partes); draft não é público (404)
- [x] Faixa 2 — 2 partes direto ao MinIO (`partes <code> 2`)
- [x] Faixa 3 — retomada: estado mostra 2 partes + link só da 3ª; concluir faltando → 422 `UPLOAD_INCOMPLETE`; envia a 3ª
- [x] Faixa 4 — `complete` 202 `processing`; repetir → 409
- [x] Faixa 5 — worker nos logs; `banco` → `ready`, ~60 s, 1280×720, thumb; MinIO com `original.mp4` + `thumbnail.jpg`
- [x] Faixa 6 — `GET /videos/:code` anônimo 200 sem campos internos; miniatura abre; `stream` → 302 no-store + 206; assistir e pular no navegador
- [x] Faixa 7 — download sem token 401; com token 302 + `attachment; filename="video-teste.mp4"` + arquivo idêntico
- [x] Caminho B — AVI disfarçado: API aceita (202), worker barra → `failed` / `UNSUPPORTED_FORMAT`, 404 público, dono ainda baixa
- [x] Extra — TTL do stream com `VIDEO_URL_TTL_SECONDS=30` (voltar para 300 depois)

### 5. Fechamento
- [ ] DoD completa (dentro do container):
  ```
  docker compose exec nestjs-api npm run lint
  docker compose exec nestjs-api npx tsc --noEmit
  docker compose exec nestjs-api npm test -- --runInBand
  docker compose exec nestjs-api npm run test:e2e
  ```
- [ ] `CLAUDE.md` (raiz e `nestjs-project/`) atualizado com a seção de vídeos, **coerente com o código**
- [ ] Revisar os Critérios de Aceite do enunciado item a item
- [ ] PR `feature/phase-03-videos` → `dev` no fork (`gh pr create --repo andrematecki/mba-ia-greenfield-project --base dev`)
- [ ] Merge `dev` → `main` quando estável
- [ ] Entregar a URL do fork

---

## 🛠️ Comandos e pegadinhas úteis

- **Tudo roda dentro do container**: `cd nestjs-project && docker compose exec nestjs-api <comando>`.
- Testes de integração/e2e: **sempre `--runInBand`** (`npm test -- --runInBand`).
- `npm run lint` usa `--fix` e pode alterar arquivos; para só olhar: `npx eslint "{src,apps,libs,test}/**/*.ts"`.
- Rodar a suíte **apaga o banco de dev** (compartilhado). Se o banco ficar estranho: `docker compose down -v && docker compose up -d && docker compose exec nestjs-api npm run migration:run`.
- PRs: sempre com `--repo andrematecki/mba-ia-greenfield-project --base dev` (senão o `gh` aponta para o repo do professor).
- No zsh, use `${var}` em vez de `$var:...` (o `:r` vira modificador).
- `gh` está em `~/.local/bin/gh`.

## 📚 Aulas de apoio (`mba-ia-materiais/desenvolvimento-aplicacoes-ia/`)
- Workflow RPI: `007-002`, `007-003`, `007-004`
- Pipeline expandido (context/validate/resolve/build): `009-002`, `009-003`
- Plano e specs de teste: `009-021`, `009-022`
- Implementação: `007-019`, `007-020`, `009-023`
- Revisão e teste humano: `007-021` a `007-025`, `009-024`, `009-025`
- Janela de contexto: `007-017`
