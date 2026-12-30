#!/usr/bin/env bash
# Ajudante do teste humano da fase 03 (teste-humano-fase-03.http, nesta pasta).
#
# Faz no terminal o que o REST Client não consegue fazer com fidelidade:
# gerar o vídeo de teste, enviar os bytes exatos de cada parte ao MinIO e
# seguir os redirecionamentos 302 com Range.
#
# Rode de dentro desta pasta (docs/phases/phase-03-videos/entregavel/):
#   ./teste-humano.sh video                 gera fixtures/ (vídeo real + AVI disfarçado)
#   ./teste-humano.sh partes <code> [N]     envia as partes que faltam (no máximo N)
#   ./teste-humano.sh falso <code>          envia o AVI disfarçado de MP4 (caminho B)
#   ./teste-humano.sh stream <code>         302 do /stream + Range no MinIO (espera 206)
#   ./teste-humano.sh download <code>       302 do /download + headers do arquivo
#   ./teste-humano.sh banco                 status e failure_reason dos vídeos no Postgres
#
# Env: EMAIL e PASSWORD (padrão: o usuário do .http), BASE_URL (padrão: http://localhost:3000)
#
# Por que as partes saem por script: o REST Client acrescenta um "\n" a cada
# arquivo enviado com "< ./arquivo". Cada parte chegaria com 1 byte a mais e a
# conclusão falharia com UPLOAD_SIZE_MISMATCH.
set -euo pipefail

base_url="${BASE_URL:-http://localhost:3000}"
email="${EMAIL:-teste-humano@example.com}"
password="${PASSWORD:-password123}"
here="$(cd "$(dirname "$0")" && pwd)"
fixtures="$here/fixtures"
# Os comandos docker compose precisam do compose.yaml do nestjs-project.
cd "$here/../../../../nestjs-project"
video="$fixtures/video-teste.mp4"
fake="$fixtures/disfarcado.mp4"

json() { python3 -c "import sys, json; d = json.load(sys.stdin); print($1)"; }

login() {
  curl -sf -X POST "$base_url/auth/login" \
    -H 'Content-Type: application/json' \
    -d "{\"email\":\"$email\",\"password\":\"$password\"}" | json 'd["access_token"]' \
    || { echo "Login falhou para $email (fez os passos 1 a 3 do .http?)" >&2; exit 1; }
}

size_of() { wc -c < "$1" | tr -d ' '; }

# Envia ao MinIO as partes que ainda faltam de um vídeo em draft.
send_parts() {
  local code="$1" file="$2" max="${3:-0}"
  local token state part_size parts sent=0 tmp
  token="$(login)"
  state="$(curl -sf "$base_url/videos/$code/upload" -H "Authorization: Bearer $token")"
  part_size="$(echo "$state" | json '(d["upload"] or {}).get("part_size_bytes", 0)')"
  parts="$(echo "$state" | json '"\n".join("%d %s" % (p["part_number"], p["url"]) for p in (d["upload"] or {}).get("part_urls", []))')"
  if [ -z "$parts" ]; then
    echo "Nenhuma parte faltando para $code (status: $(echo "$state" | json 'd["processing_status"]'))."
    return
  fi
  tmp="$(mktemp)"
  while read -r number url; do
    if [ "$max" -gt 0 ] && [ "$sent" -ge "$max" ]; then
      echo "Parei depois de $max parte(s), simulando a queda da conexão."
      break
    fi
    dd if="$file" of="$tmp" bs="$part_size" skip=$((number - 1)) count=1 2>/dev/null
    etag="$(curl -sf -X PUT --upload-file "$tmp" "$url" -D - -o /dev/null \
      | tr -d '\r' | sed -n 's/^[Ee][Tt]ag: //p')"
    echo "parte $number: $(size_of "$tmp") bytes enviados direto ao MinIO, ETag $etag"
    sent=$((sent + 1))
  done <<< "$parts"
  rm -f "$tmp"
}

cmd="${1:-}"
case "$cmd" in
  video)
    mkdir -p "$fixtures"
    # O ffmpeg roda no container (mesma versão do worker); os arquivos são gerados
    # em /tmp do container e copiados para fixtures/ com docker compose cp.
    # 60 s, 1280x720, com áudio: ~12 MB, dá 3 partes de 5 MiB.
    # +faststart deixa o índice no começo do arquivo (o player começa a tocar logo).
    docker compose exec -T nestjs-api ffmpeg -y -loglevel error \
      -f lavfi -i testsrc2=size=1280x720:rate=30 \
      -f lavfi -i sine=frequency=440:sample_rate=48000 \
      -t 60 -c:v libx264 -pix_fmt yuv420p -b:v 1500k -c:a aac -b:a 128k \
      -movflags +faststart /tmp/video-teste.mp4
    docker compose cp nestjs-api:/tmp/video-teste.mp4 "$video" >/dev/null 2>&1
    # Um AVI de 2 s com nome .mp4: só o worker (ffprobe) descobre o formato real.
    docker compose exec -T nestjs-api ffmpeg -y -loglevel error \
      -f lavfi -i testsrc2=size=320x240:rate=15 -t 2 -c:v mpeg4 -f avi \
      /tmp/disfarcado.mp4
    docker compose cp nestjs-api:/tmp/disfarcado.mp4 "$fake" >/dev/null 2>&1
    echo "Vídeo real:     fixtures/video-teste.mp4 → size_bytes = $(size_of "$video")"
    echo "AVI disfarçado: fixtures/disfarcado.mp4  → size_bytes = $(size_of "$fake")"
    ;;
  partes)
    send_parts "${2:?uso: $0 partes <code> [N]}" "$video" "${3:-0}"
    ;;
  falso)
    send_parts "${2:?uso: $0 falso <code>}" "$fake"
    ;;
  stream)
    code="${2:?uso: $0 stream <code>}"
    echo "── GET /videos/$code/stream (anônimo)"
    headers="$(curl -s -o /dev/null -D - "$base_url/videos/$code/stream" | tr -d '\r')"
    echo "$headers" | grep -iE '^(HTTP|location|cache-control)' | cut -c1-140
    location="$(echo "$headers" | sed -n 's/^[Ll]ocation: //p')"
    [ -n "$location" ] || exit 1
    echo "── GET <location> com Range: bytes=0-1023 (direto no MinIO)"
    curl -s -o /dev/null -D - -H 'Range: bytes=0-1023' "$location" | tr -d '\r' \
      | grep -iE '^(HTTP|content-range|content-length|content-type)'
    echo
    echo "Para assistir, abra no navegador: $base_url/videos/$code/stream"
    ;;
  download)
    code="${2:?uso: $0 download <code>}"
    token="$(login)"
    echo "── GET /videos/$code/download (com token)"
    headers="$(curl -s -o /dev/null -D - "$base_url/videos/$code/download" \
      -H "Authorization: Bearer $token" | tr -d '\r')"
    echo "$headers" | grep -iE '^(HTTP|location|cache-control)' | cut -c1-140
    location="$(echo "$headers" | sed -n 's/^[Ll]ocation: //p')"
    [ -n "$location" ] || exit 1
    echo "── GET <location> (direto no MinIO)"
    out="$fixtures/baixado.mp4"
    curl -s -o "$out" -D - "$location" | tr -d '\r' \
      | grep -iE '^(HTTP|content-disposition|content-length)'
    if cmp -s "$out" "$video"; then
      echo "✅ arquivo baixado é idêntico ao enviado ($(size_of "$out") bytes)"
    else
      echo "❌ arquivo baixado difere do enviado"
    fi
    ;;
  banco)
    docker compose exec -T db psql -U streamtube -d streamtube -c \
      "SELECT code, title, processing_status, failure_reason, duration_seconds, width, height, thumbnail_key IS NOT NULL AS tem_thumb FROM videos ORDER BY created_at"
    ;;
  *)
    sed -n '2,17p' "$0" | sed 's/^# \{0,1\}//'
    exit 1
    ;;
esac
