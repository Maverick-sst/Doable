# Doable v1.3 — Completion Spec

Status: **draft for maintainer review** (2026-12-31). Baseline: `c81c86c`.
Supersedes the remaining D10–D12 ordering in `NEXT_PHASE_PLAN.md`; delivery
records there stay valid.

## Goal

A user goes from an idea to a deployed, working MVP, and can keep changing it.
"Working" means a separate check used the running app, not that an agent said so.

## Reference architecture

Inputs: Emergent team slides supplied by the maintainer, plus public posts by
[Temporal on Emergent][1], [Emergent][2], and Anthropic ([harnesses][3],
[harness design][4]). Slide text that was too blurred to read is not relied on.

| Idea | Source | Doable today |
|---|---|---|
| Agent loop outside the sandbox; sandbox is a tool | Slides, [1] | Loop is outside. Agents cannot run commands. |
| Durable loop: each model/tool step recoverable | Slides | One activity per node; a crash loses the turn history |
| Router, failover, health checks | Slides | Done (D5) |
| Stable prompt prefix for caching | Slides | Broken: see G6 |
| Episodic / semantic / procedural memory | Slides | Stored (D4); no build agent reads it |
| Separate evaluator uses the running app | [4] | Missing |
| Feature list with pass/fail state | [3] | Missing |
| Source → Build → Provision → Deploy → Verify → Publish | Slides | Missing |
| Deployer agent hands code faults to coding agent | Slides | Missing |
| Phased eval harness, browser + code-quality score | Slides | Missing |

Out of scope: multi-cluster fleets, KEDA/VPA autoscaling, billing tiers and
custom domains. They answer Emergent's scale, not a local-first product.

## Confirmed gaps

| # | Gap | Evidence |
|---|---|---|
| G1 | `sharedTasks` is produced but never consumed. Frontend and backend run in parallel with no owner for `package.json` or config. | `transition-map.ts`, engineer prompts |
| G2 | An iteration restarts at ARCHITECT, which sees neither the change's context nor existing files. | `start-hcr-workflow.ts`, `agent-registry.ts` |
| G3 | Verification can pass on a blank or crashing page: the browser step is `required: false` and only HTTP 5xx fails it. | `verification/runner.ts` |
| G4 | `INCOMPLETE` projects render as "Build is running" with no retry. | `components/project-workspace.tsx`; the retry route already supports it |
| G5 | Engineers have file tools only, so they cannot install, build or test before `mark_complete`. | `lib/tools.ts` |
| G6 | File tree and scratchpad sit in the first user message and change every turn, so the cacheable prefix ends there. | `context-engine/assembler.ts` |
| G7 | Tool history lives in memory; a worker crash restarts the node's loop. | `run-agent-turn.ts` |
| G8 | Each planning agent sees only its predecessor's artifact, so requirements can be lost before PLANNER. | `agent-registry.ts` |
| G9 | No deployment path. | no code |
| G10 | No evals. | no code |
| G11 | `temporal:up` publishes port 7233 and fails if another Temporal server uses it. | `docker-compose.local.yml` |

## Phases

Each phase is its own branch and PR, and lands only when its acceptance passes.

### P1 — Correct build graph (G1, G4, G8)
- Add a `SCAFFOLD` node between PLANNER and the engineers. It owns root files,
  shared tasks and dependencies; engineers may not edit root config.
- Give PRD_REVIEWER and PLANNER the original requirements as well.
- Reject plans with unknown dependencies, cycles, or two owners for one file.
- Show `INCOMPLETE` honestly, with Resume.

**Accept:** plan-validation unit tests; mock graph drill runs seven nodes in
order; resume works at `SCAFFOLD`.

### P2 — Sandbox as a tool (G5, G3)
- `run_check(install|build|test)` for engineers. The model picks a name; commands
  still come from `package.json`, never from the model.
- One sandbox per build, reused across calls, destroyed at the end.
- Browser step becomes required when Chrome is present. It fails on uncaught
  page errors, an empty body, or failed same-origin requests.

**Accept:** a fixture with a type error and one with a blank page both fail, are
repaired, and pass; a healthy fixture passes first time.

### P3 — Separate QA (feature list)
- Turn PRD acceptance criteria into a stored feature list; all start `failing`.
- A QA agent that did not write the code drives the preview and records
  evidence per criterion. Only QA may mark one `passing`.
- Failures feed the existing bounded repair loop.

**Accept:** a seeded broken feature is caught; engineers cannot change status.

### P4 — Iteration (G2)
- A follow-up request runs a CHANGE_PLANNER that reads the file tree and prior
  artifacts, then only the engineers it needs, then QA on affected criteria.

**Accept:** a text change leaves unrelated files byte-identical.

### P5 — Durable, cheaper loop (G6, G7)
- Order context stable-first; move changing state to the end.
- Persist each turn, and resume from the last completed turn.

**Accept:** kill the worker mid-node and it continues without repeating
completed tool calls; the prefix is byte-identical between turns.

### P6 — Deploy (G9)
- `deployWorkflow`: source snapshot → build → provision → deploy → verify →
  publish, with step logs and rollback to the last healthy version.
- A deployer agent reads evidence. It fixes deploy config itself and hands code
  faults to repair with a root cause.
- Approval is bound to the exact snapshot hash.

**Accept:** deploy a passing app and open its URL; a failing health check leaves
the previous version live.

### P7 — Evals and hardening (G10, G11)
- Phased prompts on one app; score = browser checks and code quality, plus cost.
- Extend CI (today: typecheck, unit tests, lint, build) with a Postgres service
  and the mock-provider drills. Configurable Temporal port.
- Full golden path in a real browser, with a real model.

## Decisions needed

1. **Deploy target for P6.** Recommended: the local Kubernetes cluster first,
   behind a deploy adapter, so no account or cost is involved. A hosted target
   can follow as a second adapter.
2. **Docker access.** Postgres, the sandbox and every live acceptance check need
   the Docker daemon, which needs the maintainer's password to start.

[1]: https://temporal.io/resources/case-studies/emergent
[2]: https://emergent.sh/blog/real-environments-for-ai-agents-and-why-we-bet-on-kubernetes
[3]: https://anthropic.com/engineering/effective-harnesses-for-long-running-agents
[4]: https://anthropic.com/engineering/harness-design-long-running-apps
