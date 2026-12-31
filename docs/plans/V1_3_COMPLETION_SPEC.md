# Doable v1.3 — Completion Spec

Status: **delivered on the local target** (2026-12-31); see P6 and P7 for what is not. Baseline: `c81c86c`.
Supersedes the remaining D10–D12 ordering in `NEXT_PHASE_PLAN.md`; delivery
records there stay valid.

## Goal

A user goes from an idea to a deployed, working MVP, and can keep changing it.
"Working" means a separate check used the running app, not that an agent said so.

## Reference architecture

Inputs: the maintainer's talk material (upscaled slides, cleaned transcript,
architecture PDF, playbook and 14-day plan), plus public posts by
[Temporal on Emergent][1], [Emergent][2], and Anthropic ([harnesses][3],
[harness design][4]). Slide text that was too blurred to read is not relied on.
The maintainer's documents set the principles below; where they describe Inngest
or a five-tool loop they predate v1.1 and the code wins.

- Make the work durable, not the machine.
- Every failure produces structured evidence before anything retries. An unknown
  outcome is reconciled against stored state, not blindly retried.
- "Pod running" and "HTTP 200" are necessary, not sufficient.
- Keep the toolset small. Add an agent only when a concrete failure needs one.
- If time slips, cut scale and polish before cutting a boundary.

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
| Deployer agent reads logs and source, fixes manifests itself, hands code faults back with a root cause | Slides | Missing |
| Evals extend one app over several phases; score is 50% browser, 50% code quality, weights per dataset | Slides | Missing |

Out of scope: multi-cluster fleets, KEDA/VPA autoscaling, billing tiers, custom
domains, agent swarms, and a general tool universe. They answer Emergent's
scale, not a local-first product.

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
| G11 | `temporal:up` publishes port 7233 and fails if another Temporal server uses it. The worker ignored `TEMPORAL_HOST`. | `docker-compose.local.yml`, `src/temporal/worker.ts` |
| G12 | When both engineers stopped unfinished, resume restarted one and reported the build complete. | `resume-hcr-run.ts` |

## Phases

Each phase is its own branch and PR, and lands only when its acceptance passes.

### P1 — Correct build graph (G1, G4, G8, G11, G12) — delivered 2026-12-31
- Add a `SCAFFOLD` node between PLANNER and the engineers. It owns root files,
  shared tasks and dependencies. A plan may not assign root config to an
  engineer; the prompt allows only adding a missing dependency.
- Give PRD_REVIEWER and PLANNER the original requirements as well.
- Reject plans with unknown dependencies, cycles, or two owners for one file.
- An unfinished scaffold stops the attempt; engineers do not build on it.
- Show `INCOMPLETE` honestly, with Resume, and resume every unfinished node.
- The worker uses the client's Temporal address; the Compose port is configurable.

**Accept:** plan-validation unit tests; mock graph drill runs seven nodes in
order; resume works at `SCAFFOLD` and at both engineers. **Met with the mock
provider.** Not yet run with a real model, so how often one needs a retry to
satisfy the stricter plan rules is unmeasured.

### P2 — Sandbox as a tool (G5, G3) — delivered 2026-12-31
- `run_check(install|build|test)` for engineers. The model picks a name; commands
  still come from `package.json`, never from the model.
- One sandbox per build, reused across calls, destroyed at the end.
- Browser step becomes required when Chrome is present. It fails on uncaught
  page errors, an empty body, or failed same-origin requests.

**Accept:** a fixture with a type error and one with a blank page both fail, are
repaired, and pass; a healthy fixture passes first time. **Met** on the local
bubblewrap adapter by `scripts/verify-sandbox.ts`. The Kubernetes adapter was
changed to match but has not run on a cluster.

### P3 — Separate QA (feature list) — delivered 2026-12-31
- Turn PRD acceptance criteria into a stored feature list; all start `failing`.
- A QA agent that did not write the code drives the preview and records
  evidence per criterion. Only QA may mark one `passing`.
- Failures feed the existing bounded repair loop.

**Accept:** a seeded broken feature is caught; engineers cannot change status.
**Met** with the mock model by `scripts/verify-qa.ts`: a button that does nothing
passes every other check, QA fails it, repair fixes it, QA confirms. Only
must-have criteria decide the verdict; an unchecked one blocks it.

### P4 — Iteration (G2) — delivered 2026-12-31
- A follow-up request runs a CHANGE_PLANNER that reads the file tree and prior
  artifacts, then only the engineers it needs, then QA on affected criteria.

**Accept:** a text change leaves unrelated files byte-identical. **Met** with the
mock model by `scripts/verify-change.ts`. Existing files outside the plan are
read-only for the engineers, so this does not depend on the model's restraint.
QA rechecks every criterion, not only the affected ones.

### P5 — Durable, cheaper loop (G6, G7) — delivered 2026-12-31
- Order context stable-first; move changing state to the end.
- Persist each turn, and resume from the last completed turn.

**Accept:** kill the worker mid-node and it continues without repeating
completed tool calls; the prefix is byte-identical between turns. **Met:**
`scripts/verify-crash.ts` kills a worker with SIGKILL and each tool call still
runs once. A dead worker is noticed after 2 minutes (was 10). Actual cache hit
rates need a real provider.

### P6 — Deploy (G9) — local target delivered 2026-12-31
- `deployWorkflow`: source snapshot → build → provision → deploy → verify →
  publish, with step logs and rollback to the last healthy version.
- A deployer agent reads evidence. It fixes deploy config itself and hands code
  faults back with a root cause. The user can turn that into a change request:
  the approval covers exact bytes, so the source is never patched mid-deploy.
- Approval is bound to the exact snapshot hash.

**Accept:** deploy a passing app and open its URL; a failing health check leaves
the previous version live. **Met** on the local target by
`scripts/verify-deploy.ts`. The target is bubblewrap plus systemd user services,
because this machine has no running Docker daemon. Docker, Kubernetes and
ECR/EKS targets are **not built**: none could be verified here, and AWS needs
the maintainer's approval.

### P7 — Evals and hardening (G10, G11) — delivered 2026-12-31
- Phased prompts on one app; score = browser checks and code quality, plus cost.
- Extend CI (today: typecheck, unit tests, lint, build) with a Postgres service
  and the mock-provider drills.
- Full golden path in a real browser, with a real model.

**Met** in two halves: the UI was driven in a browser with the mock model, and a
real model (DeepSeek V4.1 Flash) built and changed an app through the runtime,
with real browser QA. Results are in `docs/architecture/current-state.md`.

## Decisions

1. **Deploy target for P6: settled by the maintainer's architecture document.**
   Local Docker, then local Kubernetes, then ECR and EKS with the same image and
   workflow contracts. The AWS step creates billable resources, so it needs
   explicit approval when reached.
2. **Docker access: no longer blocks the sandbox**, which runs on bubblewrap.
   Docker is only needed for the Kubernetes adapter and image-based deploys. The
   daemon needs the maintainer's password to start. Database and Temporal drills
   do not need it either: they pass on embedded Postgres (PGlite) and a separate
   `temporal server start-dev`.

[1]: https://temporal.io/resources/case-studies/emergent
[2]: https://emergent.sh/blog/real-environments-for-ai-agents-and-why-we-bet-on-kubernetes
[3]: https://anthropic.com/engineering/effective-harnesses-for-long-running-agents
[4]: https://anthropic.com/engineering/harness-design-long-running-apps
