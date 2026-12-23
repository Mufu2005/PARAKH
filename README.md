# PARAKH monorepo

Development scaffold for the Automated Software Quality, Security & SEO Assessment Platform. Existing architecture documents are preserved under [docs](docs/README.md). FYP-I is 45% of planned scope; FYP-II is 55%. This scaffold does not implement assessment features.

## Requirements

Use Node 24.x, npm 11.x, Python 3.12.x and Docker Engine/Desktop with Compose v2. Node and Python versions are recorded in `.nvmrc` and `.python-version`. Commands below run from the repository root using Bash (Linux, macOS or Windows WSL2). On native Windows, use the PowerShell substitutions below. No model, scanner, PostgreSQL server or unrelated service is required.

## Layout

| Path                  | Current behavior                                            |
| --------------------- | ----------------------------------------------------------- |
| apps/web              | React, Vite and TypeScript starter page                     |
| apps/api              | Express TypeScript `/health` endpoint                       |
| apps/worker           | Prints scaffold status and exits; no queue consumption      |
| services/agent        | FastAPI `/health`; no agents/models loaded                  |
| services/local-runner | Node TypeScript placeholder; no enrollment or target access |
| packages/contracts    | Bootstrap health JSON Schema and TypeScript shape           |
| packages/tool-sdk     | Disabled tool manifest type; no adapter execution           |
| packages/ui           | Shared React Page component                                 |
| docs                  | Architecture, setup decisions and validation record         |
| test-targets          | Reserved fixture documentation; no targets installed        |

## Install

```bash
node --version
npm --version
python3 --version
docker --version
docker compose version
npm ci
cp .env.example .env
python3 -m venv services/agent/.venv
source services/agent/.venv/bin/activate
python -m pip install -r services/agent/requirements-dev.lock.txt
python -m pip install --no-deps -e services/agent
```

Do not overwrite an existing `.env`. Its example contains only local addresses and non-secret settings. No passwords, API keys or generated secrets are provided. The API loads the root `.env`; existing process variables take precedence. MongoDB and Redis URLs are reserved for a later persistence slice and are not consumed by the health-only API. The current frontend requires no environment variables.

The npm lockfile fixes the resolved Node dependency graph. The Python development lock fixes the installed Python dependency versions used in validation. To intentionally update it, install the `dev` extra in a clean Python 3.12 virtual environment, validate, then regenerate the lock with `python -m pip freeze --exclude-editable > services/agent/requirements-dev.lock.txt`. Review dependency changes before committing.

Native Windows PowerShell substitutions:

```powershell
Copy-Item .env.example .env
py -3.12 -m venv services/agent/.venv
.\services\agent\.venv\Scripts\Activate.ps1
python -m pip install -r services/agent/requirements-dev.lock.txt
python -m pip install --no-deps -e services/agent
```

## Start MongoDB and Redis

```bash
npm run infra:config
npm run infra:up
npm run infra:init
docker compose exec -T mongo mongosh --quiet --eval 'db.hello().isWritablePrimary'
docker compose exec -T redis redis-cli ping
docker compose ps
```

Expect `true` (MongoDB primary; election can take several seconds) and `PONG` (Redis). MongoDB healthcheck checks ping only; `infra:init` initializes the single-node replica set idempotently and the explicit primary check verifies initialization. Host clients use `directConnection=true` because the replica-set member hostname `mongo` resolves inside Compose, not on the host. Redis uses persistence and noeviction in preparation for later BullMQ integration; no queue worker is implemented yet.

Compose exposes only MongoDB 27017 and Redis 6379 on `127.0.0.1`. It uses named volumes and no credentials, suitable only for trusted local development. Do not deploy this configuration to production or an untrusted shared host. Image tags `mongo:8.0` and `redis:7.4` select version families, not immutable digests; pin verified digests before reproducibility-sensitive deployment.

Stop without deleting data:

```bash
npm run infra:down
```

## Run applications

Use separate terminals from the repository root:

```bash
# Terminal 1: http://127.0.0.1:5173
npm run dev:web
```

```bash
# Terminal 2: http://127.0.0.1:3001/health
npm run dev:api
```

```bash
# Terminal 3: http://127.0.0.1:8000/health and /docs
source services/agent/.venv/bin/activate
python -m uvicorn parakh_agent.main:app --host 127.0.0.1 --port 8000 --reload --reload-dir services/agent/src
```

```bash
# These placeholders print their disabled status and exit successfully.
npm run dev:worker
npm run dev:runner
```

Web and API predev scripts build shared packages first. When editing shared packages, rerun `npm run build:packages` and restart the consuming service. No concurrent service launcher is required. The web starter is static and makes no API calls; CORS/proxy/authentication integration is intentionally deferred. Health responses identify liveness only and expose an empty capability list; they do not confirm database, Redis or model readiness.

## Validate

```bash
npm run check
source services/agent/.venv/bin/activate
python -m pytest services/agent
python -m ruff check services/agent
python -m ruff format --check services/agent
python -m compileall -q services/agent/src
```

`npm run check` checks Prettier, ESLint, TypeScript, API contract smoke tests and builds all Node workspaces/web. Python tests validate FastAPI responses against the same JSON Schema. Python lint/format are separate so npm does not select an arbitrary Python interpreter. API tests also confirm the assessment endpoint is absent. No scanner, penetration test, real target test or model evaluation runs.

Formatting:

```bash
npm run format
python -m ruff check --fix services/agent
python -m ruff format services/agent
```

Compiled Node smoke commands after `npm run build`:

```bash
npm run start -w @parakh/api
npm run start -w @parakh/worker
npm run start -w @parakh/local-runner
npm run preview -w @parakh/web
```

See [validation](docs/12-scaffold-validation.md) for checks actually performed in the authoring environment and known limitations. See [scaffold decisions](docs/11-scaffold-decisions.md) for deviations from planned architecture. Follow [AGENTS.md](AGENTS.md) before future changes.
