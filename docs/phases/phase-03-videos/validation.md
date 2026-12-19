---
kind: phase
name: phase-03-videos
status: dirty
issue_count: 5
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-19T16:36:11-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-19T16:34:58-03:00"
issues:
  - id: AMB-1
    status: resolved
    summary: "Upload 'sem impacto na performance' não tem critério mensurável"
    resolved_by: clarification
  - id: AMB-2
    status: resolved
    summary: "Quem pode fazer streaming de um vídeo em rascunho (fronteira com Fase 04)"
    resolved_by: clarification
  - id: AMB-3
    status: resolved
    summary: "Download 'pelo usuário': público, autenticado ou só dono; original ou processado"
    resolved_by: clarification
  - id: AMB-4
    status: resolved
    summary: "Dono do vídeo (usuário vs canal) e exigência de autenticação no upload"
    resolved_by: clarification
  - id: AMB-5
    status: resolved
    summary: "Quais metadados extrair e se transcodificação/formatos aceitos estão no escopo"
    resolved_by: clarification
  - id: DG-1
    status: resolved
    summary: "Video Worker sem testing-guide; requisitos de teste dependem de TD-05"
    resolved_by: clarification
  - id: OQ-1
    status: resolved
    summary: "TD-01 pendente — Tecnologia da Fila de Processamento"
    resolved_by: phase-03-videos/TD-01
  - id: OQ-2
    status: resolved
    summary: "TD-02 pendente — Estratégia de Upload de Arquivos de até 10GB"
    resolved_by: phase-03-videos/TD-02
  - id: OQ-3
    status: resolved
    summary: "TD-03 pendente — Limites e Políticas do Upload"
    resolved_by: phase-03-videos/TD-03
  - id: OQ-4
    status: resolved
    summary: "TD-04 pendente — Gatilho de Fim de Upload e Publicação do Job"
    resolved_by: phase-03-videos/TD-04
  - id: OQ-5
    status: resolved
    summary: "TD-05 pendente — Forma de Execução do Worker de Vídeo"
    resolved_by: phase-03-videos/TD-05
  - id: OQ-6
    status: resolved
    summary: "TD-06 pendente — Invocação do FFmpeg/ffprobe e Acesso ao Arquivo"
    resolved_by: phase-03-videos/TD-06
  - id: OQ-7
    status: resolved
    summary: "TD-07 pendente — Política de Seleção do Frame da Thumbnail"
    resolved_by: phase-03-videos/TD-07
  - id: OQ-8
    status: resolved
    summary: "TD-08 pendente — Ciclo de Status do Vídeo e Tratamento de Falhas"
    resolved_by: phase-03-videos/TD-08
  - id: OQ-9
    status: resolved
    summary: "TD-09 pendente — Estratégia de Identificador da URL Única"
    resolved_by: phase-03-videos/TD-09
  - id: OQ-10
    status: resolved
    summary: "TD-10 pendente — Entrega de Streaming e Download"
    resolved_by: phase-03-videos/TD-10
  - id: OQ-11
    status: resolved
    summary: "TD-11 pendente — Cliente S3 no Node"
    resolved_by: phase-03-videos/TD-11
  - id: OQ-12
    status: resolved
    summary: "TD-12 pendente — Organização de Buckets e Chaves no Object Storage"
    resolved_by: phase-03-videos/TD-12
  - id: OQ-13
    status: resolved
    summary: "TD-13 pendente — Endpoint Público vs Interno para URLs Pré-assinadas"
    resolved_by: phase-03-videos/TD-13
  - id: OQ-14
    status: resolved
    summary: "TD-14 pendente — Imagem do MinIO e Provisionamento do Bucket no Compose"
    resolved_by: phase-03-videos/TD-14
  - id: OQ-15
    status: resolved
    summary: "TD-15 pendente — Estratégia de Testes com Infra Real"
    resolved_by: phase-03-videos/TD-15
  - id: AMB-6
    status: open
    summary: "Lista exata de formatos aceitos e ponto de validação (início vs worker) indefinidos"
  - id: OQ-16
    status: open
    summary: "TD-01 — imagem do serviço de fila (Redis 8 vs Valkey 8) não fixada"
  - id: OQ-17
    status: open
    summary: "TD-14 — tag RELEASE.* do MinIO (e do init mc) não fixada"
  - id: OQ-18
    status: open
    summary: "TD-11 — versões do AWS SDK v3 e ajuste de checksum p/ MinIO não confirmados"
  - id: OQ-19
    status: open
    summary: "TD-08 — expiração padrão de multipart incompleto no MinIO não confirmada"
advisories: []
---

# phase-03-videos — Validation

## Findings

### Inconsistencies

_None._

### Ambiguities

- **AMB-6** — A resolução de AMB-5 diz "aceitar apenas formatos que o navegador reproduz (ex.: MP4/H.264, WebM), validados via TD-03", mas (a) a lista é exemplificativa ("ex."), e (b) a recomendação de TD-03 em `## Decisions Detail` trata só de tamanho, tamanho de parte e TTL das URLs, sem citar formato. Um implementador precisaria perguntar: quais containers/codecs exatos são aceitos, e onde a regra é aplicada — no pré-cadastro (MIME/extensão declarados, rejeição síncrona), no worker (codec real via ffprobe → `failed` + `failure_reason` de TD-08), ou em ambos? Explicit choice: fixar a lista fechada (container + codec de vídeo/áudio) e o(s) ponto(s) de validação, registrando como revisão de TD-03 (ou de TD-08 para a parte do worker).

### Missing Decisions

_None._

### Dependency Gaps

_None._

### Inherited Constraint Conflicts

_None._

### Unresolved Open Questions

- **OQ-16** — TD-01 decidiu BullMQ sobre "Redis-compatível", mas a recomendação deixa em aberto: "Entre Redis 8 e Valkey 8 [...] a imagem é fixada no `plan-resolve`". Não há revisão registrada. Resolution: resolve via /plan-resolve 03 (escolher Redis 8 ou Valkey 8 e a tag exata da imagem, registrando como `**Revisions:**` em TD-01).
- **OQ-17** — TD-14: "A tag exata é fixada no `plan-resolve`" (imagem `minio/minio` `RELEASE.*` e cliente `mc` do serviço init). Não há revisão registrada. Resolution: resolve via /plan-resolve 03 (fixar as duas tags como revisão de TD-14).
- **OQ-18** — TD-11: "As versões e o ajuste de checksum são confirmados via context7 no `plan-resolve`" (`@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`; comportamento padrão de checksums do SDK v3 recente frente ao MinIO fixado em TD-14). Resolution: resolve via /plan-resolve 03 (confirmar via context7 e registrar a configuração de checksum como revisão de TD-11; as versões entram em `library-refs.md`).
- **OQ-19** — TD-08: "o MinIO expira uploads multipart parados por conta própria; o comportamento e o prazo padrão são confirmados via context7 no `plan-resolve`". Não há revisão registrada. Resolution: resolve via /plan-resolve 03 (confirmar o comportamento/prazo para a tag escolhida em OQ-17 e registrar como revisão de TD-08; se não houver expiração automática, decidir o tratamento em dev).

### UI Coverage Gaps

_None._ _(UI Inventory com placeholder deferred — Check 7 não se aplica.)_

## Resolved Issues

- **AMB-1** _(resolved_by clarification)_ — Upload 'sem impacto na performance' não tem critério mensurável. Critério: o arquivo nunca passa pela API (upload direto ao storage); memória da API constante qualquer que seja o tamanho. Alinhado a TD-02 A.
- **AMB-2** _(resolved_by clarification)_ — Quem pode fazer streaming de um vídeo em rascunho (fronteira com Fase 04). Streaming: qualquer pessoa com a URL única assiste a um vídeo já processado (`ready`); a regra de visibilidade/publicação fica para a Fase 04.
- **AMB-3** _(resolved_by clarification)_ — Download 'pelo usuário': público, autenticado ou só dono; original ou processado. Download: somente o dono autenticado; o artefato é o arquivo original enviado (sem transcodificação). Nota para o /plan-build: como o streaming (TD-10 A) entrega URL pré-assinada a qualquer um, o controle do download diz respeito ao endpoint de download (Content-Disposition: attachment), não a impedir a obtenção dos bytes.
- **AMB-4** _(resolved_by clarification)_ — Dono do vídeo (usuário vs canal) e exigência de autenticação no upload. Posse: `Video → Channel` (canal do usuário autenticado, criado na Fase 02); iniciar o upload exige autenticação.
- **AMB-5** _(resolved_by clarification)_ — Quais metadados extrair e se transcodificação/formatos aceitos estão no escopo. Sem transcodificação: aceitar apenas formatos que o navegador reproduz (ex.: MP4/H.264, WebM), validados via TD-03. Metadados persistidos: duração, largura, altura, codec, tamanho.
- **DG-1** _(resolved_by clarification)_ — Video Worker sem testing-guide; requisitos de teste dependem de TD-05. Com TD-05 A (worker no mesmo codebase `nestjs-project/`), o `testing-guide-nestjs-project` cobre o worker; TD-15 A define as camadas com infra real.
- **OQ-1** _(resolved_by phase-03-videos/TD-01)_ — TD-01 pendente — Tecnologia da Fila de Processamento.
- **OQ-2** _(resolved_by phase-03-videos/TD-02)_ — TD-02 pendente — Estratégia de Upload de Arquivos de até 10GB.
- **OQ-3** _(resolved_by phase-03-videos/TD-03)_ — TD-03 pendente — Limites e Políticas do Upload.
- **OQ-4** _(resolved_by phase-03-videos/TD-04)_ — TD-04 pendente — Gatilho de Fim de Upload e Publicação do Job.
- **OQ-5** _(resolved_by phase-03-videos/TD-05)_ — TD-05 pendente — Forma de Execução do Worker de Vídeo.
- **OQ-6** _(resolved_by phase-03-videos/TD-06)_ — TD-06 pendente — Invocação do FFmpeg/ffprobe e Acesso ao Arquivo.
- **OQ-7** _(resolved_by phase-03-videos/TD-07)_ — TD-07 pendente — Política de Seleção do Frame da Thumbnail.
- **OQ-8** _(resolved_by phase-03-videos/TD-08)_ — TD-08 pendente — Ciclo de Status do Vídeo e Tratamento de Falhas.
- **OQ-9** _(resolved_by phase-03-videos/TD-09)_ — TD-09 pendente — Estratégia de Identificador da URL Única.
- **OQ-10** _(resolved_by phase-03-videos/TD-10)_ — TD-10 pendente — Entrega de Streaming e Download.
- **OQ-11** _(resolved_by phase-03-videos/TD-11)_ — TD-11 pendente — Cliente S3 no Node.
- **OQ-12** _(resolved_by phase-03-videos/TD-12)_ — TD-12 pendente — Organização de Buckets e Chaves no Object Storage.
- **OQ-13** _(resolved_by phase-03-videos/TD-13)_ — TD-13 pendente — Endpoint Público vs Interno para URLs Pré-assinadas.
- **OQ-14** _(resolved_by phase-03-videos/TD-14)_ — TD-14 pendente — Imagem do MinIO e Provisionamento do Bucket no Compose.
- **OQ-15** _(resolved_by phase-03-videos/TD-15)_ — TD-15 pendente — Estratégia de Testes com Infra Real.
