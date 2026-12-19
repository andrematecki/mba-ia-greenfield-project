---
kind: phase
name: phase-03-videos
status: dirty
issue_count: 21
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-19T16:17:34-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-19T15:57:46-03:00"
issues:
  - id: AMB-1
    status: open
    summary: "Upload 'sem impacto na performance' não tem critério mensurável"
  - id: AMB-2
    status: open
    summary: "Quem pode fazer streaming de um vídeo em rascunho (fronteira com Fase 04)"
  - id: AMB-3
    status: open
    summary: "Download 'pelo usuário': público, autenticado ou só dono; original ou processado"
  - id: AMB-4
    status: open
    summary: "Dono do vídeo (usuário vs canal) e exigência de autenticação no upload"
  - id: AMB-5
    status: open
    summary: "Quais metadados extrair e se transcodificação/formatos aceitos estão no escopo"
  - id: DG-1
    status: open
    summary: "Video Worker sem testing-guide; requisitos de teste dependem de TD-05"
  - id: OQ-1
    status: open
    summary: "TD-01 pendente — Tecnologia da Fila de Processamento"
  - id: OQ-2
    status: open
    summary: "TD-02 pendente — Estratégia de Upload de Arquivos de até 10GB"
  - id: OQ-3
    status: open
    summary: "TD-03 pendente — Limites e Políticas do Upload"
  - id: OQ-4
    status: open
    summary: "TD-04 pendente — Gatilho de Fim de Upload e Publicação do Job"
  - id: OQ-5
    status: open
    summary: "TD-05 pendente — Forma de Execução do Worker de Vídeo"
  - id: OQ-6
    status: open
    summary: "TD-06 pendente — Invocação do FFmpeg/ffprobe e Acesso ao Arquivo"
  - id: OQ-7
    status: open
    summary: "TD-07 pendente — Política de Seleção do Frame da Thumbnail"
  - id: OQ-8
    status: open
    summary: "TD-08 pendente — Ciclo de Status do Vídeo e Tratamento de Falhas"
  - id: OQ-9
    status: open
    summary: "TD-09 pendente — Estratégia de Identificador da URL Única"
  - id: OQ-10
    status: open
    summary: "TD-10 pendente — Entrega de Streaming e Download"
  - id: OQ-11
    status: open
    summary: "TD-11 pendente — Cliente S3 no Node"
  - id: OQ-12
    status: open
    summary: "TD-12 pendente — Organização de Buckets e Chaves no Object Storage"
  - id: OQ-13
    status: open
    summary: "TD-13 pendente — Endpoint Público vs Interno para URLs Pré-assinadas"
  - id: OQ-14
    status: open
    summary: "TD-14 pendente — Imagem do MinIO e Provisionamento do Bucket no Compose"
  - id: OQ-15
    status: open
    summary: "TD-15 pendente — Estratégia de Testes com Infra Real"
advisories: []
---

# phase-03-videos — Validation

## Findings

### Inconsistencies

_None._

### Ambiguities

- **AMB-1** — A capability "Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance" não define o que é "sem impacto na performance" (memória/CPU da API? latência das demais rotas? uploads concorrentes por usuário?). Sem um critério verificável não há como derivar um teste de aceitação para o SI. Explicit choice: fixar o critério (ex.: "o arquivo não trafega pela API / memória da API constante independente do tamanho" ou um limite de concorrência) — via TD-02/TD-03 ou nota na capability em `project-plan.md`.
- **AMB-2** — "Reprodução via streaming" convive com "Pré-cadastro automático do vídeo como rascunho": na Fase 03 todo vídeo nasce rascunho e a publicação/visibilidade aparenta pertencer à Fase 04 (Gerenciamento de Vídeos e Canal). Não está definido quem pode fazer streaming de um vídeo em rascunho/processado (só o dono? qualquer anônimo com a URL única?), nem de que lado da fronteira 03↔04 fica o controle de acesso. Explicit choice: definir a regra de acesso ao streaming nesta fase (ex.: dono-only até a Fase 04 introduzir publicação) ou declarar explicitamente que o controle de visibilidade fica na Fase 04.
- **AMB-3** — "Download do vídeo pelo usuário" não especifica qual usuário (anônimo, autenticado ou apenas o dono) nem qual artefato é baixado (arquivo original enviado vs versão processada). Explicit choice: definir público-alvo e artefato do download (impacta TD-10 e TD-13).
- **AMB-4** — O escopo não define a quem o vídeo pertence (usuário ou canal criado na Fase 02 — ver `phase-02-auth/TD-10`) nem explicita que iniciar o upload exige autenticação. Ambos afetam o modelo de dados do pré-cadastro e os guards do endpoint. Explicit choice: fixar a relação de posse (`Video → Channel` ou `Video → User`) e a exigência de autenticação no início do upload.
- **AMB-5** — "Processamento automático ... (extração de duração e metadados)" não lista quais metadados (resolução, codec, bitrate, tamanho, formato) nem esclarece se transcodificação/normalização de formato está no escopo. Isso condiciona "Reprodução via streaming": um arquivo enviado em contêiner/codec não suportado pelo navegador não será reproduzível sem transcodificação. Explicit choice: listar os metadados persistidos e decidir entre (a) restringir formatos aceitos (via TD-03), (b) incluir transcodificação no escopo, ou (c) declarar transcodificação fora de escopo como risco aceito.

### Missing Decisions

_None._

### Dependency Gaps

- **DG-1** — O `## Testing Requirements` registra "Video Worker (form pending — phase-03-videos/TD-05) — Deferred subproject — testing requirements will be defined when the testing-guide skill is created". Se TD-05 decidir o worker como container/subprojeto separado, não existe testing-guide para ele, e o `/plan-build` não terá camadas de teste obrigatórias para os SIs do worker. Explicit choice: após decidir TD-05, (a) criar a skill testing-guide do worker antes do `/plan-build`, ou (b) se o worker rodar dentro de `nestjs-project`, registrar que `testing-guide-nestjs-project` o cobre (com a TD-15 definindo as camadas com infra real).

### Inherited Constraint Conflicts

_None._

### Unresolved Open Questions

- **OQ-1** — TD-01 pendente — Tecnologia da Fila de Processamento. Resolution: fill the **Decision:** field of TD-01 in `docs/decisions/technical-decisions-phase-03-videos.md`, then re-run /plan-validate 03.
- **OQ-2** — TD-02 pendente — Estratégia de Upload de Arquivos de até 10GB. Resolution: fill the **Decision:** field of TD-02 in `docs/decisions/technical-decisions-phase-03-videos.md`, then re-run /plan-validate 03.
- **OQ-3** — TD-03 pendente — Limites e Políticas do Upload (tamanho, partes, expiração…). Resolution: fill the **Decision:** field of TD-03 in `docs/decisions/technical-decisions-phase-03-videos.md`, then re-run /plan-validate 03.
- **OQ-4** — TD-04 pendente — Gatilho de Fim de Upload e Publicação do Job (DB ↔ fila). Resolution: fill the **Decision:** field of TD-04 in `docs/decisions/technical-decisions-phase-03-videos.md`, then re-run /plan-validate 03.
- **OQ-5** — TD-05 pendente — Forma de Execução do Worker de Vídeo. Resolution: fill the **Decision:** field of TD-05 in `docs/decisions/technical-decisions-phase-03-videos.md`, then re-run /plan-validate 03.
- **OQ-6** — TD-06 pendente — Invocação do FFmpeg/ffprobe e Acesso ao Arquivo de Origem. Resolution: fill the **Decision:** field of TD-06 in `docs/decisions/technical-decisions-phase-03-videos.md`, then re-run /plan-validate 03.
- **OQ-7** — TD-07 pendente — Política de Seleção do Frame da Thumbnail. Resolution: fill the **Decision:** field of TD-07 in `docs/decisions/technical-decisions-phase-03-videos.md`, then re-run /plan-validate 03.
- **OQ-8** — TD-08 pendente — Ciclo de Status do Vídeo e Tratamento de Falhas. Resolution: fill the **Decision:** field of TD-08 in `docs/decisions/technical-decisions-phase-03-videos.md`, then re-run /plan-validate 03.
- **OQ-9** — TD-09 pendente — Estratégia de Identificador da URL Única. Resolution: fill the **Decision:** field of TD-09 in `docs/decisions/technical-decisions-phase-03-videos.md`, then re-run /plan-validate 03.
- **OQ-10** — TD-10 pendente — Entrega de Streaming e Download. Resolution: fill the **Decision:** field of TD-10 in `docs/decisions/technical-decisions-phase-03-videos.md`, then re-run /plan-validate 03.
- **OQ-11** — TD-11 pendente — Cliente S3 no Node. Resolution: fill the **Decision:** field of TD-11 in `docs/decisions/technical-decisions-phase-03-videos.md`, then re-run /plan-validate 03.
- **OQ-12** — TD-12 pendente — Organização de Buckets e Chaves no Object Storage. Resolution: fill the **Decision:** field of TD-12 in `docs/decisions/technical-decisions-phase-03-videos.md`, then re-run /plan-validate 03.
- **OQ-13** — TD-13 pendente — Endpoint Público vs Interno para Assinatura de URLs Pré-assinadas. Resolution: fill the **Decision:** field of TD-13 in `docs/decisions/technical-decisions-phase-03-videos.md`, then re-run /plan-validate 03.
- **OQ-14** — TD-14 pendente — Imagem do MinIO e Provisionamento do Bucket no Compose. Resolution: fill the **Decision:** field of TD-14 in `docs/decisions/technical-decisions-phase-03-videos.md`, then re-run /plan-validate 03.
- **OQ-15** — TD-15 pendente — Estratégia de Testes com Infra Real (storage, fila, worker). Resolution: fill the **Decision:** field of TD-15 in `docs/decisions/technical-decisions-phase-03-videos.md`, then re-run /plan-validate 03.

### UI Coverage Gaps

_None._ _(UI Inventory com placeholder deferred — Check 7 não se aplica.)_

## Resolved Issues

_No issues resolved yet._
