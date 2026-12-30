# CLAUDE.md

## Environment Startup Verification

**Default behavior:** starting the environment means starting **only infrastructure services** (database, mail, etc.) — **never** start the NestJS application server unless the user explicitly asks to run/serve the project (e.g., "rode o projeto", "suba o servidor", "run the app").

After starting infrastructure, always confirm the containers are up before proceeding:

```bash
docker compose ps   # all services must show status "running"
```

Then verify each infrastructure service is actually ready to accept connections — not just running:

- **PostgreSQL:** `docker compose exec db pg_isready -U streamtube` — expect `accepting connections`
- **Valkey:** `docker compose exec valkey valkey-cli ping` — expect `PONG`
- **MinIO:** `docker compose ps minio` — expect status `healthy` (healthcheck hits `/minio/health/live`)
- **minio-init:** `docker compose ps -a minio-init` — expect `Exited (0)` (buckets provisioned)

Only start the NestJS dev server (`npm run start:dev`) when the user **explicitly** asks to run the application — never as part of "start the environment".

## Development Environment

This project runs inside Docker. Always use the container for development:

```bash
# Start containers
docker compose up -d

# Install dependencies (first time only)
docker compose exec nestjs-api npm install

# Run the dev server (watch mode)
docker compose exec nestjs-api npm run start:dev
```

Services:
- `nestjs-api` — NestJS API, port `3000`
- `db` — PostgreSQL 17, port `5432`, database `streamtube`, user/password `streamtube`
- `mailpit` — SMTP capture, ports `1025` (SMTP) / `8025` (UI)
- `valkey` — Valkey 9.2 (BullMQ queue backend), port `6379`, started with `--maxmemory-policy noeviction` (required by BullMQ)
- `minio` — S3-compatible object storage, ports `9000` (API) / `9001` (console), root user/password `streamtube` / `streamtube-secret`; CORS is server-wide (MinIO has no per-bucket CORS), restricted to the frontend origin via `MINIO_API_CORS_ALLOW_ORIGIN`, and the server already exposes `ETag`
- `minio-init` — one-shot that creates the private buckets `streamtube` (dev) and `streamtube-test` (tests) idempotently, then exits `0`; `nestjs-api` waits for it
- `video-worker` — consumer of the `video-processing` queue (ffprobe + thumbnail). Same image, source volume and codebase as `nestjs-api`, second entrypoint `src/worker.ts` (`WorkerModule`, standalone application context — no HTTP server, no ports). It starts automatically with `docker compose up -d` and runs `npm run start:worker:dev` (watch mode). In dev it compiles to `dist-worker/` (`tsconfig.worker.json`, git-ignored) so its watcher never deletes the API's `dist/`; `npm run build` still emits both `dist/main.js` and `dist/worker.js`. It waits for `db`, `valkey` and `minio-init`

### Video worker

```bash
docker compose logs -f video-worker     # follow job processing logs
docker compose restart video-worker     # restart after changing env vars
docker compose stop video-worker        # graceful stop: SIGTERM → shutdown hooks close the BullMQ worker
```

`nest start --watch` does not forward signals to the worker's node process, so the service runs with `init: true` and `TINI_KILL_PROCESS_GROUP=1`: `docker compose stop` sends SIGTERM to the whole process group. In dev the log line `Video worker stopped (SIGTERM)` is **not guaranteed**: tini exits as soon as `npm` (the watch CLI) dies, which can tear the container down before the worker finishes closing (observed in most stops). In production (`node dist/worker`, no CLI) the shutdown hooks always run. Either way a job still running when the container is torn down is not lost: BullMQ's stalled-job check moves it back to `wait` when the worker starts again, and the processor's `processing_status` guard keeps it idempotent.

The worker reads `.env`, so it only consumes jobs under the dev `QUEUE_PREFIX`. Test suites use the distinct prefix from `.env.test` (and run the processor in-process when they need it), so **jobs published by the tests never reach `video-worker`** and never show up in its logs. Conversely, the API (`AppModule`) never imports `VideoProcessingModule`: in dev, a completed upload is processed only when `video-worker` is running.

### Third-party images pinned by digest

The `minio` and `minio-init` images are third-party (Chainguard: `cgr.dev/chainguard/minio`, `cgr.dev/chainguard/minio-client`) and are pinned by `@sha256:` digest in `compose.yaml` — never by a floating tag. To update them:

1. `docker buildx imagetools inspect cgr.dev/chainguard/<image>:latest` — copy the new digest
2. Replace the `@sha256:` value in `compose.yaml`
3. `docker compose up -d` and confirm the readiness checks above
4. Run the full test suite

All verification and teardown commands run on the **host machine**:

```bash
# Verify NestJS is running (expect 200 + "Hello World!")
curl http://localhost:3000

# Verify PostgreSQL is ready (runs inside the db container)
docker compose exec db pg_isready -U streamtube

# Check container logs
docker compose logs nestjs-api
docker compose logs db

# Tear down the entire environment
docker compose down
```

## Commands

**Strict rule:** every `npm`, `npx`, `node`, `tsc`, and test command runs **inside the container**, never on the host. Running on the host causes env-var divergence (`DB_HOST` resolves to `localhost` instead of the Compose service), uses a different Node version, and produces results that do not reflect what runs in CI/prod.

### Container-only commands (always prefix with `docker compose exec nestjs-api`)

```bash
npm run start:dev                        # Dev server with hot-reload
npm run build                            # Compile to dist/
npm run start:prod                       # Run compiled build

npm test                                 # Unit tests
npm run test:watch                       # Unit tests in watch mode
npm run test:cov                         # Coverage report
npm run test:e2e                         # End-to-end tests (always with --runInBand)

npx tsc --noEmit                         # Type-check (required before declaring a task done)
npm run lint                             # ESLint with auto-fix
npm run format                           # Prettier formatting
```

### Host-only commands (Docker / connectivity probes)

```bash
docker compose ps
docker compose logs nestjs-api
docker compose exec db pg_isready -U streamtube
curl http://localhost:3000
```

### Test execution

Integration and e2e suites share a single test database. They **must** be run with `--runInBand`:

```bash
docker compose exec nestjs-api npm test -- --runInBand
docker compose exec nestjs-api npm run test:e2e   # already configured
```

Parallel execution causes FK violations, deadlocks, and cross-suite contamination because suites truncate or seed shared tables concurrently.

During active development, run only the tests related to the file being changed (`npm test -- path/to/file.spec.ts`). Before declaring a task done, run the full suite — see the global `CLAUDE.md` → "Definition of Done (Technical)".

## Long-running Processes

Commands that never exit (dev server, watch modes) must be run in background in the Bash tool — otherwise the agent blocks indefinitely waiting for the process to return.

This applies to: `start:dev`, `start:prod`, `test:watch`, and any other persistent process.

## Test Type Selection

Choose the suffix by what the test really does, not by where the code under test lives. The suffix is a contract that drives Jest config (`testRegex`, parallelism), CI steps, and reader expectations.

| Suffix                  | Purpose                                                              | DB / external I/O | Location                     |
|-------------------------|----------------------------------------------------------------------|-------------------|------------------------------|
| `*.spec.ts`             | **Unit** — pure logic, all collaborators mocked                      | Forbidden         | Next to the source file      |
| `*.integration-spec.ts` | **Integration** — exercises real DB, real repositories, real modules | Required          | Next to the source file      |
| `*.e2e-spec.ts`         | **End-to-end** — full HTTP cycle via `supertest`                     | Required          | `nestjs-project/test/`       |

A test that constructs a `TypeOrmModule.forRoot`, opens a connection, or hits the `db` service **must** be `*.integration-spec.ts`, never `*.spec.ts`. A test that boots the full Nest application and makes HTTP calls **must** be `*.e2e-spec.ts`.

Conventions for **how to write** each kind of test (mocking patterns, AAA structure, override strategies for global guards, etc.) live in `.claude/rules/nestjs-testing.md` and load when you edit a test file.

## Jest Configuration

These settings are required in `package.json` (jest config) and `test/jest-e2e.json` for the project's tests to work correctly:

- `setupFiles` points to `test/setup-env.ts` (`<rootDir>/../test/setup-env.ts` in `package.json`, `<rootDir>/setup-env.ts` in `test/jest-e2e.json`). It loads `.env` and then `.env.test` with `override: true`. Without it, `.env` is not loaded inside the Jest process: `DB_HOST`, `JWT_SECRET`, etc. fall back to undefined or to the host's `localhost`, breaking container-to-container DNS.
- `.env.test` (versioned) holds **only** test overrides: `S3_BUCKET=streamtube-test`, `S3_PUBLIC_ENDPOINT=http://minio:9000`, a dedicated `QUEUE_PREFIX` and a short `VIDEO_URL_TTL_SECONDS`. The test bucket and queue prefix cannot come from `.env`: `.env` is the dev environment, and tests that truncate the bucket or drain the queue would wipe dev videos and jobs. Inside a container the test process must also sign URLs with the internal `minio:9000` host, since `localhost:9000` is unreachable from there. `override: true` is required because dotenv never overwrites a variable already set by the first load.
- `testRegex: '.*\\.(spec|integration-spec)\\.ts$'` — covers both unit (`*.spec.ts`) and integration (`*.integration-spec.ts`) suffixes.

Do not add new test-file suffixes; if a new test type is needed, update the regex deliberately.

## Environment File Conventions

`.env` is parsed by both Docker Compose and `dotenv` — values containing shell-special characters (`<`, `>`, `|`, `&`, spaces) **must be quoted** or rewritten:

```dotenv
# Wrong — the unquoted angle brackets are shell redirection syntax and break parsing
MAIL_FROM=StreamTube <noreply@streamtube.local>

# Right — quote the value
MAIL_FROM="StreamTube <noreply@streamtube.local>"
```

Whenever possible, prefer storing only the bare address in `.env` and composing display names in code (e.g., in `mail.config.ts`) so the file stays shell-safe.

## Build Assets

`tsc` (and therefore `nest build`) only emits compiled `.ts` files to `dist/`. Any non-TypeScript runtime asset — Handlebars templates (`.hbs`), JSON fixtures, static config files, etc. — must be declared in `nest-cli.json` under `compilerOptions.assets` (with `watchAssets: true` for dev). Without that, the file exists in `src/` but is missing in `dist/` and runtime fails only after build.

## Architecture

NestJS with standard module structure. Source lives in `src/`, compiled output in `dist/`.

- Each domain feature gets its own module (e.g., `UsersModule`, `VideosModule`) registered in `AppModule`
- Controllers handle HTTP routing; Services hold business logic; both are scoped to their module

## Videos (phase 03)

Plan and specs: `docs/phases/phase-03-videos/phase-03-videos.md`; decisions: `docs/decisions/technical-decisions-phase-03-videos.md`.

**Video bytes never pass through the API.** The API issues pre-signed S3 URLs; the client uploads parts straight to MinIO (multipart) and plays/downloads straight from it. The API only records metadata and publishes a job; `video-worker` does the media work.

### Modules

| Path | Responsibility |
|---|---|
| `src/videos/` | `VideosModule`: `videos` entity (`Video`, owned by a `Channel`), controller, service (pre-registration, upload state, completion, public/stream/download URLs), public code generator (`video-code.util.ts`) |
| `src/storage/` | `StorageService` over AWS SDK v3: multipart, `headObject`, pre-signed GET/PUT with an `internal` signer (`S3_ENDPOINT`, inside Docker) and a `public` signer (`S3_PUBLIC_ENDPOINT`, URLs handed to the browser); object keys in `storage.keys.ts` (`videos/{id}/original.{ext}`, `videos/{id}/thumbnail.jpg`) |
| `src/queue/` | `QueueModule`: BullMQ connection to Valkey (`QUEUE_HOST`, `QUEUE_PORT`, `QUEUE_PREFIX`) |
| `src/video-processing/` | `VideoProcessingModule`: `process-video` processor, `MediaService` (ffprobe/ffmpeg via `spawn`, no shell, 5-min timeout), real-format check. Imported only by `WorkerModule`, never by `AppModule` |
| `src/worker/`, `src/worker.ts` | Worker entrypoint (standalone application context, no HTTP) |

Migration: `src/database/migrations/1798251770215-CreateVideos.ts`.

### Endpoints

| Route | Access | Behavior |
|---|---|---|
| `POST /videos` | owner (JWT) | Pre-registers the video as `draft` (MP4/WebM, up to `UPLOAD_MAX_BYTES`), opens the multipart upload and returns the part URLs |
| `GET /videos/:code/upload` | owner | Upload state for resuming: parts already received + new URLs only for the missing ones |
| `POST /videos/:code/upload/complete` | owner | Completes the multipart, checks the stored size, moves to `processing` and enqueues the job (`202`) |
| `GET /videos/:code` | public (`@Public()`) | Public representation, `ready` videos only, with a pre-signed `thumbnail_url` |
| `GET /videos/:code/stream` | public | `302` to a pre-signed GET of the original (`Cache-Control: no-store`); the storage serves `Range` (`206`) |
| `GET /videos/:code/download` | owner, any status but `draft` | `302` to a pre-signed GET with `Content-Disposition: attachment; filename="<original>"` |

`:code` is the 11-char public code (`[A-Za-z0-9_-]{11}`). On public routes an invalid code, an unknown code and a video that is not `ready` all return the same `404 VIDEO_NOT_FOUND`. Owner routes return `403 VIDEO_ACCESS_DENIED` for another channel's video.

### Status lifecycle

`draft` → (`complete`) → `processing` → `ready` | `failed`, stored in `processing_status`; `failed` carries `failure_reason`:

- `SIZE_MISMATCH` — set by the API on completion when the stored object size differs from the declared one (the object is removed).
- `UNSUPPORTED_FORMAT`, `PROBE_FAILED`, `THUMBNAIL_FAILED` — permanent content errors found by the worker (`UnrecoverableError`, no retries).
- `PROCESSING_ERROR` — transient errors that exhausted the retries (`attempts: 3`, exponential backoff).

Jobs use `jobId = videoId` and the processor only acts on videos still in `processing`, so redelivery is idempotent. On success the worker stores duration, dimensions, codecs and a JPEG thumbnail.

### Configuration

`S3_*` (storage endpoints, credentials, bucket), `UPLOAD_MAX_BYTES`, `UPLOAD_PART_SIZE_BYTES`, `UPLOAD_URL_TTL_SECONDS` (part URLs), `VIDEO_URL_TTL_SECONDS` (thumbnail/stream/download URLs) and `QUEUE_*`. See `.env.example`; `.env.test` overrides the bucket, the queue prefix, the public endpoint and the URL TTL for the tests.

`npm run openapi:export` builds first (`nest build`) so the Swagger CLI plugin fills the DTO schemas of `openapi.json`.

## Code Conventions

- **TypeScript:** `nodenext` module resolution, `ES2023` target, `strictNullChecks` on, `noImplicitAny` off
- **Decorators:** `emitDecoratorMetadata` + `experimentalDecorators` enabled — required for NestJS DI
- **Prettier:** single quotes, trailing commas everywhere
- **ESLint:** `no-explicit-any` allowed; `no-floating-promises` and `no-unsafe-argument` are warnings

## REST Conventions

This is a RESTful API. All endpoints must follow standard REST conventions — correct HTTP methods, proper status codes, plural resource nouns, and consistent URL structure. Details are enforced via rules on controller files.
