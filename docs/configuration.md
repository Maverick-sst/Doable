# Configuration

`doable start` asks for the model and saves it in `~/.doable/config.env`. Any
variable below can be added to that file. When you run the parts yourself, copy
`.env.example` to `.env` instead. A variable set in the shell wins over both.

`.env.example` documents every variable; these are the ones most people change.

| Variable | Purpose |
|---|---|
| `AUTH_MODE` | `local` by default; `hosted` enables the optional Clerk adapter. |
| `DATABASE_DRIVER` | `pg` for local Postgres, `neon` for the optional hosted adapter. |
| `DATABASE_URL` | Postgres connection string. |
| `DOABLE_HOME` | Canonical project workspace root; default `./.doable`. |
| `TEMPORAL_HOST` / `TEMPORAL_TASK_QUEUE` | Temporal endpoint and worker queue. |
| `MODEL_PROVIDER` | `ollama`, `openrouter`, or `runanywhere`. |
| `MODEL_LOCAL_ONLY` | Fail closed instead of selecting any remote candidate. |
| `MODEL_FALLBACKS` | Ordered `provider:model` fallbacks. A remote provider that is neither selected nor listed here is never used, for chat or embeddings, even if its key is set. |
| `NODE_BUDGET_*` / `NODE_MAX_ITERATIONS` | Bounded agent execution. |
| `CONTEXT_TOKEN_BUDGET` | Assembled-context ceiling. |
| `CACHE_*` | Derived-cache size, TTL, and disable switch. |
| `SANDBOX_*` | Adapter, image, resource limits, allowed hosts, timeouts, and output caps. |
| `REPAIR_MAX_ATTEMPTS` | Bounded repair attempts. |
| `DOABLE_BROWSER_PATH` | Host Chrome/Chromium used for visual evidence. |
| `APP_ENCRYPTION_KEY` | AES-256-GCM key for stored GitHub tokens. |
| `GITHUB_TOKEN` / `GITHUB_MCP_URL` | Server-side GitHub fallback and read-only MCP context. |

## Model providers

RunAnywhere (OpenAI-compatible chat + tools, no embeddings):

```env
MODEL_PROVIDER=runanywhere
RUNANYWHERE_API_KEY=...
MODEL=glm-5.3-flash
```

OpenRouter (chat + embeddings):

```env
MODEL_PROVIDER=openrouter
OPENROUTER_API_KEY=...
MODEL=<selected open-weight model>
EMBEDDING_MODEL=<selected embedding model>
```

To guarantee that no remote model is ever selected:

```env
MODEL_LOCAL_ONLY=true
```

Only the context needed for each model call is sent to the provider. When the
selected provider has no embedding endpoint, semantic file search is skipped and
recorded as `embeddings.skipped`; builds still run.

## Your own Postgres

Set `DATABASE_URL`, keep `DATABASE_DRIVER=pg`, and ensure the `vector` extension is
available. `doable start` then uses it and needs `pg_dump` for its backups. When
you run the parts yourself, apply the migrations with:

```bash
bunx prisma migrate deploy
```

Never run `prisma migrate dev` or reset a shared database without a backup.
