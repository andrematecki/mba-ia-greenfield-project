---
kind: phase
name: phase-03-videos
status: clean
issue_count: 0
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-19T17:10:43-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-19T17:09:35-03:00"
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
    status: resolved
    summary: "Lista exata de formatos aceitos e ponto de validação (início vs worker) indefinidos"
    resolved_by: phase-03-videos/TD-03
  - id: OQ-16
    status: resolved
    summary: "TD-01 — imagem do serviço de fila (Redis 8 vs Valkey 8) não fixada"
    resolved_by: phase-03-videos/TD-01
  - id: OQ-17
    status: resolved
    summary: "TD-14 — tag RELEASE.* do MinIO (e do init mc) não fixada"
    resolved_by: phase-03-videos/TD-14
  - id: OQ-18
    status: resolved
    summary: "TD-11 — versões do AWS SDK v3 e ajuste de checksum p/ MinIO não confirmados"
    resolved_by: phase-03-videos/TD-11
  - id: OQ-19
    status: resolved
    summary: "TD-08 — expiração padrão de multipart incompleto no MinIO não confirmada"
    resolved_by: phase-03-videos/TD-08
  - id: IC-1
    status: resolved
    summary: "URL assinada com S3_PUBLIC_ENDPOINT=localhost inalcançável nos testes em container"
    resolved_by: phase-03-videos/TD-15
  - id: AMB-7
    status: resolved
    summary: "Sem env de teste: Jest carrega o .env do dev; bucket/prefixo de teste sem mecanismo"
    resolved_by: phase-03-videos/TD-15
  - id: ICC-1
    status: resolved
    summary: "Guia de testes herdado prescreve storage em filesystem local, contra TD-15"
    resolved_by: phase-03-videos/TD-15
  - id: IC-2
    status: resolved
    summary: "Recommendation de TD-14 ainda defende a Opção A; Decision agora é B"
    resolved_by: phase-03-videos/TD-14
advisories: []
---

# phase-03-videos — Validation

## Findings

### Inconsistencies

_None._

### Ambiguities

_None._

### Missing Decisions

_None._

### Dependency Gaps

_None._

### Inherited Constraint Conflicts

_None._

### Unresolved Open Questions

_None._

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
- **AMB-6** _(resolved_by phase-03-videos/TD-03)_ — Lista exata de formatos aceitos e ponto de validação. Revisão de TD-03: MP4 (H.264 + AAC) e WebM (VP8/VP9 + Opus/Vorbis); rejeição síncrona no pré-cadastro pelo MIME/extensão declarados + confirmação por ffprobe no worker (`failed` + `failure_reason`).
- **OQ-16** _(resolved_by phase-03-videos/TD-01)_ — Imagem do serviço de fila. Revisão de TD-01: `valkey/valkey:9.2-alpine` com `--maxmemory-policy noeviction`.
- **OQ-17** _(resolved_by phase-03-videos/TD-14)_ — Imagem do MinIO e do init. A Opção A ficou inviável (nenhuma tag `minio/minio`/`minio/mc` pode ser baixada); TD-14 trocado para a Opção B via `/decide`: `cgr.dev/chainguard/minio@sha256:e4d7e793…` e `cgr.dev/chainguard/minio-client@sha256:539c8423…` (digests de `latest` em 2026-12-19), atualizados de forma deliberada.
- **OQ-18** _(resolved_by phase-03-videos/TD-11)_ — Versões do AWS SDK v3 e checksum. Revisão de TD-11: `^3.1194.0` nos dois pacotes; `requestChecksumCalculation`/`responseChecksumValidation` = `WHEN_REQUIRED`.
- **OQ-19** _(resolved_by phase-03-videos/TD-08)_ — Expiração de multipart incompleto no MinIO. Revisão de TD-08: padrão confirmado (24h, limpeza a cada 6h), mantido sem configuração.
- **IC-1** _(resolved_by phase-03-videos/TD-15)_ — Levantado pelo usuário no /plan-resolve: testes rodam no container `nestjs-api`, onde URLs assinadas para `localhost:9000` não alcançam o MinIO. Revisão de TD-15: no ambiente de teste `S3_PUBLIC_ENDPOINT` = `S3_ENDPOINT` = `http://minio:9000`; os testes seguem as URLs pré-assinadas de verdade.
- **AMB-7** _(resolved_by phase-03-videos/TD-15)_ — Levantado pelo usuário no /plan-resolve: o Jest (`setupFiles: dotenv/config`) carrega o `.env` do dev. Revisão de TD-15: setup próprio carrega `.env` + `.env.test` (override, versionado, só overrides de teste) e substitui `dotenv/config` no package.json e no jest-e2e.json.
- **ICC-1** _(resolved_by phase-03-videos/TD-15)_ — Levantado pelo usuário no /plan-resolve: o guia de testes (`SKILL.md:70`, `artifacts/services.md:23,168`, `references/external-systems.md` §Object Storage) prescreve storage em filesystem local. Revisão de TD-15: a correção desses trechos para MinIO real é entregável do `plan-build`.
- **IC-2** _(resolved_by phase-03-videos/TD-14)_ — Recommendation de TD-14 ainda defendia a Opção A (nota de imagem congelada no `CLAUDE.md`). Revisão de TD-14: o `CLAUDE.md` registra que as imagens do MinIO e do cliente do init são da Chainguard, fixadas por digest no `compose.yaml`, e como atualizar o digest.
