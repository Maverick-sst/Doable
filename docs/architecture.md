# Architecture

```text
┌──────────────────────────────── Browser ─────────────────────────────────┐
│ Next.js App Router                                                       │
│ Workspace UI · project pages · settings                                  │
└───────────────────────────────┬──────────────────────────────────────────┘
                                │ same-origin fetch
┌───────────────────────────────▼──────────────────────────────────────────┐
│ API routes                                                               │
│ Zod validation · local ownership scope · thin handlers                   │
│ projects · discovery/chat · build lifecycle · files/artifacts · health   │
└───────┬──────────────────────────┬──────────────────────────┬────────────┘
        │                          │                          │
┌───────▼────────┐       ┌─────────▼─────────┐      ┌─────────▼───────────┐
│ Postgres       │       │ src/providers     │      │ src/temporal/runtime│
│ Prisma 7       │       │ catalog + router  │      │ build/cancel/retry  │
│ metadata/state │       │ retries + breaker │      │ single boundary     │
└────────────────┘       └─────────┬─────────┘      └─────────┬───────────┘
                                   │                          │
                         Ollama / OpenRouter /          Temporal workflow
                         RunAnywhere                           │
                                                    ┌──────────▼──────────┐
                                                    │ HCR node activities │
                                                    └──────────┬──────────┘
                                                               │
                          artifacts · files · state · verification seams
                                                               │
                                            Postgres + DOABLE_HOME workspace
```

## Build graph

```text
ARCHITECT → RESEARCH → PRD_REVIEWER → PLANNER → SCAFFOLD
                                                 ├─ FRONTEND_ENG
                                                 └─ BACKEND_ENG
```

- `SCAFFOLD` owns root configuration, dependencies and shared files, and must
  finish before the engineers start in parallel. Plans that give one file two
  owners, or an engineer root configuration, are rejected at `PLANNER`. So are
  plans that share files in folders when only one engineer has work. In files
  outside the root and the shared tasks, `SCAFFOLD` can write only short stubs,
  and no tests.

- `hcrWorkflow` owns the durable build and fan-out/join.
- `verificationWorkflow` runs verification, optional bounded repair, and a fresh
  re-verification.
- `memoryCurationWorkflow` runs after discovery/build finalization and cannot
  fail the parent build.
- Repair is its own execution/node and may edit source only. Changed files come
  from a workspace snapshot diff, not model claims.

## Modules

| Seam | Responsibility |
|---|---|
| `cli` | The `doable` command: sets up, starts, watches and stops the parts. Runs on plain Node before anything is installed. |
| `src/auth` | Local profile vs optional hosted identity. |
| `src/providers` | Model catalog, routing, local-only egress, retries, circuit breaker, usage. |
| `src/hcr/agent-config` | Versioned agent prompts, output contracts, and limits. |
| `src/hcr/agent-turn` | Shared model/tool loop with validation, allow-lists, and bounds. |
| `src/hcr/context-engine` | Retrieval plus pure deterministic context assembly. |
| `src/cognition/node-executor.ts` | Bounded node execution; no orchestration events. |
| `src/runtime/state` | One idempotent failure/success/cancel/retry/pause transition. |
| `src/runtime/mcp` | The user's MCP servers: settings, connections, and what agents may call. |
| `src/runtime/catalog` | Offers skills and plug-in tools; agents search when there are many. |
| `src/runtime/branch` | Copies a project with its conversation, plan, criteria and files. |
| `src/runtime/comparison` | Measures a project and its copy the same way. |
| `src/runtime/compaction` | Puts a summary in place of older messages in what agents read. |
| `src/runtime/skills` | The user's skills, listed and loaded on demand. |
| `src/runtime/control` | What agents ask between model calls: hold, stop, or a new note from the user. |
| `src/runtime/artifacts` | The only artifact write path; revisions per `(projectId, type)`. |
| `src/runtime/files` | DB metadata + workspace bytes + embeddings. |
| `src/runtime/workspace` | Path safety, atomic writes, manifest, ZIP export. |
| `src/runtime/cache` | Scoped derived-state cache; fail-open. |
| `src/runtime/memory` | Episodic, semantic, procedural, and preference memory plus curation. |
| `src/runtime/sandbox` | Sandbox contract, command planning, local and Kubernetes adapters. |
| `src/runtime/verification` | Runner, evidence, and the only manual verification start seam. |
| `src/runtime/repair` | Bounded evidence-driven source repair. |
| `src/runtime/live` | Tells open pages that a project changed, over Redis pub/sub. Optional; carries no data. |
| `src/runtime/run-graph` | Read-only: one build or change as a graph, with what followed it. No prompts or file contents. |
| `src/runtime/timeline` | Read-only: messages, agent steps, checks and deployments as one ordered list. Finished agents carry a step count; their steps are read when opened. |
| `src/runtime/github` | GitHub reads and atomic workspace pushes. |
| `src/temporal/runtime` | The only build-start/cancel/retry/pause boundary. |

## Invariants

1. **Temporal is the only orchestrator.** Inngest is not part of the runtime.
2. **Artifacts are created only through `createArtifact()`.** Revision scope is
   `(projectId, type)`.
3. **Project status is changed only through the state seam.** Routes do not
   write status directly.
4. **Trusted identity is injected server-side.** `projectId`, user ID, and
   workspace root are never accepted from model output.
5. **Filesystem access goes through the workspace/file seam.** Paths are
   relative, traversal-safe, and symlink-safe.
6. **A failed build, cancelled build, and successful build each have one
   idempotent transition.**
7. **Verification claims require a fresh `PASSED` report.** Missing browser or
   cluster evidence is reported as unavailable, never invented.

## Data and storage

- **Postgres**: projects, messages, workflows, executions, nodes, artifacts,
  runtime events, verification reports, memory, derived cache, and file
  metadata/content mirrors.
- **`DOABLE_HOME`** (default `./.doable`): canonical generated files at
  `projects/<projectId>/`.
- **`DOABLE_HOME/evidence/<projectId>/<runId>/`**: screenshots and verification
  evidence, served through an auth-scoped route. Image bytes are not stored in
  Postgres.
- **Temporal**: durable workflow histories and activity retry state.
- **Redis** (optional, `REDIS_URL`): pub/sub only. Losing it costs live updates and
  no data; pages poll instead.

`docker compose down` preserves named volumes. `down -v` deletes local database
metadata; generated workspaces under `DOABLE_HOME` are separate.

## API

| Group | Routes |
|---|---|
| Projects | `/api/projects`, `/api/projects/[id]` |
| Discovery | `/api/projects/[id]/discovery`, `/api/projects/[id]/chat` |
| Build lifecycle | `/api/projects/[id]/{status,timeline,graph,live,hcr,cancel,retry,pause,steer}`, `/timeline/[nodeId]` (every step of one agent) |
| Artifacts and files | `/api/projects/[id]/{artifacts,files,files/[fileId]}` |
| Verification | `/api/projects/[id]/verifications`, `/verifications/[reportId]` (step output and evidence), `/evidence/[...path]` |
| Export | `/api/projects/[id]/export` |
| GitHub | `/api/projects/[id]/github`, `/github/push`, `/github/push/[pushId]` |
| Platform | `/api/health`, `/api/temporal/hcr`, `/api/temporal/pilot`, `/api/github/connection` |
| Hosted adapter | `/api/webhooks/clerk` |

Every data route validates input with Zod and scopes reads/writes to the
authenticated or local user.

## How agents are kept in bounds

- **Agents cannot mark their own work as done.** Acceptance criteria start as
  failing, and only a separate QA agent, using the running app in a browser, can
  mark one passing. It cannot read or change the source.
- **Runs survive a crash.** Every agent turn is stored, so a build continues at
  the turn that was interrupted and does not repeat tool calls.
- **Edits hit one place or fail.** An edit names the text to replace. It may differ
  in indentation, but if it fits nowhere or in several places nothing changes and
  the agent sees what is there.
- **Agents that go in circles stop.** Repeating a call that gives the same answer
  earns a warning, then ends the turn. Near the last step an agent is told to
  leave the project working.
- **Long lists are searched, not sent.** With many skills or plug-in tools, agents
  get a search tool in place of the list. Ranking is by words, so it needs no
  embedding model.
- **Context is budgeted.** Sources are ranked and compacted to a token limit. Old
  tool answers are cleared in large steps, so providers can keep the rest cached.
  Each run records what was included, what was dropped and why.
- **Nothing leaves the machine silently.** A remote provider that is neither
  selected nor listed as a fallback is never used, even when its key is set.
- **Workflows are started by name.** Production builds rename functions, so
  passing a function would start a workflow that no worker knows.
- **The worker is bundled with Bun and runs on Node.** Bun 1.3 can close
  unrelated file descriptors after starting a program with extra pipes, which is
  how Playwright starts Chrome.

## Known limits

- The Kubernetes sandbox has not been run end to end on a live cluster. The local
  sandbox is what CI and daily use cover.
- Deployment targets this machine only. Docker, Kubernetes and AWS are not
  implemented.
- Real models have been measured on one small app. See the numbers below.
- Repair works from console output, page text and logs, not from screenshots.

## Measured with a real model

`evals/notes.json` with `deepseek-v4.1-flash-1017` for every agent, on the local
sandbox. One run, so an indication and not a benchmark.

| Phase | Score | Time | Tokens |
|---|---|---|---|
| Build the notes app | 100% (8 of 8 criteria) | 6.2 min | 876,254 |
| Add a live note count | 100% | 2.2 min | 126,291 |
| Add search as you type | 100% | 2.9 min | 263,510 |
