# Entregável — Fase 03: Upload e Processamento de Vídeos

Material de apoio do desafio da Fase 03 do StreamTube ([enunciado](../../../desafio-fase-03-videos.md)).

O plano técnico e o registro da implementação ficam na pasta da fase:

- [`../phase-03-videos.md`](../phase-03-videos.md): o plano, com os 14 SIs, as Tech Specs e o mapa de dependências.
- [`../progress.md`](../progress.md): o registro da implementação, SI por SI, com os ajustes de revisão.

## O que tem nesta pasta

| Arquivo | O que é |
|---|---|
| [`mapa-visual-fase-03.html`](mapa-visual-fase-03.html) | Página visual para leigos. Mostra o fluxo das chamadas entre navegador, API, MinIO, Postgres, fila e worker (7 faixas), os 4 estados do vídeo e os 14 SIs. Abra direto no navegador |
| [`teste-humano-fase-03.http`](teste-humano-fase-03.http) | Roteiro do teste humano no REST Client (VS Code). Percorre as 7 faixas do mapa em ordem e inclui um caminho de falha e um teste extra de TTL |
| [`teste-humano.sh`](teste-humano.sh) | Ajudante de terminal do teste. Gera os vídeos de teste, envia os bytes exatos das partes ao MinIO, segue os redirecionamentos `302` com `Range` e consulta o banco |
| [`roteiro-desafio-fase-03.md`](roteiro-desafio-fase-03.md) | Diário de bordo do desafio, do `/research` ao fechamento. Traz as decisões, os commits por SI, os achados das revisões, as lições e as dívidas fora do escopo |
| `fixtures/` | Vídeos gerados pelo `./teste-humano.sh video`. São git-ignorados e não ficam versionados |

## Como rodar o teste humano

As instruções completas estão no topo do [`teste-humano-fase-03.http`](teste-humano-fase-03.http). Em resumo:

1. Rode a suíte **antes**, se for rodar: ela apaga o banco de dev.
2. Suba a API em `nestjs-project/`, num terminal só para ela:
   ```bash
   docker compose exec nestjs-api npm run start:dev
   ```
3. Em outro terminal, deixe os logs do worker abertos:
   ```bash
   docker compose logs -f video-worker
   ```
4. Num terceiro terminal, dentro desta pasta:
   ```bash
   ./teste-humano.sh video
   ```
5. Siga o `.http` de cima para baixo. Os passos marcados com `TERMINAL ▶` rodam com `./teste-humano.sh …`, a partir desta pasta.

| Faixa do mapa | O que o teste comprova |
|---|---|
| 1 · Iniciar o upload | Formato e tamanho inválidos dão `422`. O pré-cadastro dá `201` em `draft`, com 3 links de parte. Enquanto está em `draft`, o vídeo não é público |
| 2 · Enviar os pedaços | As partes vão **direto ao MinIO**, sem passar pela API |
| 3 · Retomar | Depois de uma queda simulada, o estado traz só o link da parte que falta. Concluir incompleto dá `422 UPLOAD_INCOMPLETE` |
| 4 · Concluir | Dá `202 processing`. Repetir dá `409` |
| 5 · Processar | O worker leva o vídeo a `ready`, com duração, dimensões e miniatura no MinIO |
| 6 · Assistir | `GET /videos/:code` é anônimo e não expõe campos internos. O stream dá `302` com `no-store`, e o MinIO responde `206` ao `Range` |
| 7 · Baixar | Sem token dá `401`. O dono recebe `302` com `attachment; filename="…"` e o arquivo idêntico ao enviado |
| Caminho B | Um AVI disfarçado de MP4 passa pela API e é barrado pelo worker com `UNSUPPORTED_FORMAT` |

**Resultado:** teste humano executado e aprovado em 29/12/2026.
