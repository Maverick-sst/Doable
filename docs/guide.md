# Using Doable

How the main features behave, and what to check when one does not work.

## The `doable` command

Run it as `./doable` from your clone.

| Command | What it does |
|---|---|
| `doable start` | Sets up on the first run, then starts everything and opens the browser. |
| `doable stop` | Stops what `start` started. Ctrl+C in its terminal does the same. Apps you deployed [keep running](#deploying). |
| `doable status` | What is running. Exits with 3 when nothing is. |
| `doable logs [name]` | Logs of `app`, `worker`, `database` or `temporal`; `-f` follows. |
| `doable doctor` | Checks the machine and the setup. Changes nothing. |

Options for `start`:

| Option | What it does |
|---|---|
| `--yes` | Asks nothing and takes the defaults. |
| `--provider`, `--model` | Chooses the model: `ollama`, `openrouter` or `runanywhere`. |
| `--services docker` or `local` | Containers, or plain programs. Docker is the default when it works. |
| `--detach` | Keeps running in the background. |
| `--port`, `--no-open` | The app's port; do not open a browser. |
| `--no-backup` | Updates the database without a backup. |
| `--json` | One JSON object per line, for scripts. |

Good to know:

- Everything listens on `127.0.0.1` only. When a usual port is taken, the next
  free one is used, and kept for later starts.
- Settings, projects, logs and backups are in `~/.doable`, or in `DOABLE_HOME`. A
  clone that has its own `.env` keeps using that file and its `.doable` folder.
- Keys are saved in `config.env` there, which only you can read.
- An existing database is backed up to `backups/` before an update changes it.
  See [restoring a backup](#restoring-a-backup).
- Without Docker, Bun and Temporal are downloaded if you do not have them. The
  versions are fixed and their checksums are verified.
- The two kinds of services have separate databases. Projects do not move when you
  switch, so Doable stays with your first choice until you pass `--services`.

Without Docker, Postgres is [PGlite](https://pglite.dev), which does one thing at a
time. That is fine for one person. For several builds at once, prefer Docker.

### Restoring a backup

A backup holds the database: projects, messages and plans. Project files are not
in it. Go back to the version of Doable that made the backup first, or the next
start updates the database again.

With Docker, a backup is a `.dump` file. This keeps the current database as
`doable_old`:

```bash
./doable stop
docker ps -a --filter name=doable-postgres --format '{{.Names}}'
```

With the name that prints, and your file:

```bash
docker start NAME
docker exec NAME psql -U doable -d postgres -c 'ALTER DATABASE doable RENAME TO doable_old'
docker exec NAME createdb -U doable doable
docker exec -i NAME pg_restore -U doable -d doable --exit-on-error < FILE.dump
docker stop NAME
```

Without Docker, a backup is a folder. In `~/.doable`, or your `DOABLE_HOME`:

```bash
./doable stop
mv ~/.doable/data/postgres ~/.doable/data/postgres-old
cp -a ~/.doable/backups/FOLDER ~/.doable/data/postgres
```

## The workspace

Describe an app on the home page. With **Plan first** the agents ask what they
need and show a plan to approve; **Build** goes ahead as soon as the plan is
ready.

A project has the conversation on the left and the app on the right:

- **Preview** is the last checked version. While the agents build, it shows
  particles; the app replaces them once it runs.
- **Live** is the deployed version.
- **Code** (`</>`) lists files as they are written, with an editor. Its menu opens
  the folder in VS Code, or copies a command for
  [px0](https://github.com/px0-ai/px0), a fast reader for large projects. Neither
  is included.
- **Under the hood** draws a run as a graph of agents. Click one for its model,
  tokens, context, steps and results; drag the bar, or press Replay, to see an
  earlier moment. It links to the same run in Temporal's dashboard when that is
  running (`TEMPORAL_UI_URL`).
- **Details** holds deployments, checks, GitHub and the agents' documents.
- The **GitHub** menu pushes the code. After a push it also opens Codespaces,
  github.dev and the fork page.

Light and dark follow your system setting.

## Sandbox and checks

The workspace check runs in a disposable sandbox: install, build, tests, preview
server, and a browser probe. Commands come only from `package.json` and
lockfiles, never from model output. The browser step fails on uncaught errors, a
blank page, an HTTP error page, or missing scripts and styles.

`SANDBOX_ADAPTER` picks the sandbox. `auto` (default) uses a reachable cluster,
else the local one.

| Adapter | Needs | Isolation |
|---|---|---|
| `local` | Linux and `bwrap` | Own namespaces, no network except HTTPS to package registries, memory/CPU limits through systemd. Shares the host kernel; disk use is not capped. |
| `kubernetes` | Cluster and image | Pod with default-deny network policy and disk limits. |

Agents call the same sandbox through the `run_check` tool (`install`, `build` or
`test`) before they finish. It is hidden from them when no sandbox can run.

For the Kubernetes adapter, build the image:

```bash
docker build -f docker/sandbox/Dockerfile -t doable-sandbox:latest .
minikube image load doable-sandbox:latest
```

For a Docker-backed minikube:

```bash
eval "$(minikube docker-env)"
docker build -f docker/sandbox/Dockerfile -t doable-sandbox:latest .
```

Verification only uses the context named by `SANDBOX_KUBE_CONTEXT` (default
`minikube`), never kubectl's current context. Remote clusters are refused unless
`SANDBOX_ALLOW_REMOTE_CLUSTER=true`.

Set `SANDBOX_IMAGE` for another tag. The cluster must enforce NetworkPolicy;
kindnet and other non-enforcing CNIs are not sufficient. If `kubectl`, the
cluster, or the image is unavailable, verification returns an honest `BLOCKED`
report instead of claiming success.

When the app opens cleanly, a separate QA agent uses it in the browser and
records a result for every acceptance criterion in the approved PRD. Criteria
start as failing and only QA can mark one passing; engineers do not have the
tool. A failed must-have fails the check and goes to repair.

Repair is verify → repair → verify, bounded by `REPAIR_MAX_ATTEMPTS` (1–3,
default 2). Only a fresh `PASSED` report marks the workspace verified.

## Pausing and steering a build

**Pause** holds a build before its next model call. A step that is a single
model call finishes first. The work is kept, no worker is occupied, and the
build can continue after a restart. **Stop** ends it at the same point.

Messages sent while a build runs are notes to the agents. They reach the next
model call and every later step, including checks and repairs, and the
conversation shows who read them. An agent cannot finish while a note is unread.
Notes cannot widen a change: files outside its plan stay read-only.

## Commands in the chat

Type `/` in the chat box. The list only shows what makes sense right now.

| Command | What it does |
|---|---|
| `/model` | Switch the model for this project. The next agent uses it. |
| `/plugins` (`/mcp`) | Turn plug-ins on or off. |
| `/skills` | Turn skills on or off. |
| `/build`, `/pause`, `/continue`, `/resume`, `/stop` | Control the build. |
| `/check` | Run the app and test it. |
| `/compare` | Let a second model do the same work, side by side. |
| `/fork` | Copy the project to try something else. |
| `/compact` | Give agents a summary in place of the older messages. The chat keeps them. |
| `/preview`, `/code`, `/agents`, `/deploy`, `/github` | Open that view. |
| `/download`, `/rename <name>`, `/new`, `/settings` | The rest. |
| `/<skill> <message>` | Ask for a skill by name. |

## Comparing two models

`/compare` copies the project and gives the copy the model you pick. With a plan
that is not built yet, both start building. With a finished app, ask both for the
same change from the comparison page. It shows what works, time at work, tokens,
cost and size since the two parted; `/results` opens it again.

The copy has the conversation, plan, criteria and files. Deployments, checks,
the GitHub link and what agents remembered stay with the original. Cost needs a
price in `.env`; without one it says so.

## Plug-ins (MCP servers)

Engineers can use tools from [MCP](https://modelcontextprotocol.io) servers.
Settings and `/plugins` offer public ones that need no account; one switch turns
them on. What agents ask them leaves your machine.

Add any other server by its address in Settings, or in `$DOABLE_HOME/mcp.json`,
which uses the format other tools use:

```json
{
  "mcpServers": {
    "docs": { "url": "https://example.com/mcp", "headers": { "Authorization": "Bearer ${DOCS_TOKEN}" } },
    "issues": { "command": "npx", "args": ["-y", "some-mcp-server"], "allow": ["create_issue"] }
  }
}
```

- Tools the server marks as read-only are on. Any other tool is off until its
  name is in `allow`.
- A server that is a command runs on this machine with your rights, outside the
  sandbox. It gets the environment you list, not Doable's keys.
- `${NAME}` is taken from the environment. A server that does not answer is left
  out of the run. Answers are not stored, only their size.
- Servers that need an interactive sign-in (OAuth) are not supported yet.

## Skills

A skill is a set of instructions for a kind of work. Write one in Settings, or
add a folder with a `SKILL.md` to `$DOABLE_HOME/skills`: a `name`, a
`description`, then instructions. Settings can also use the skills you already
have for Claude Code, opencode or Codex. `SKILLS_DIRS` adds more folders.

Engineers see the descriptions and load a skill, and other files in its folder,
when a task calls for it. With many skills they search the descriptions instead,
so adding more does not slow them down. Plug-in tools work the same way. A skill you call by name is loaded first.

## Changing a finished app

Once a build has finished, a new prompt is a change. A change planner reads the
source and the acceptance criteria, then only the engineers with a task run.
They can edit the existing files the plan names and add new ones; everything
else is read-only. QA then rechecks all criteria, including the ones the change
added. A change cannot start while a check or repair is running.

## Deploying

**Deploy** puts a version that passed verification live on this machine at
a fixed `http://127.0.0.1:<port>/` address. The port belongs to that project
until the project is deleted, even while its app is stopped. Approval covers the
exact files you see. A new version is built and checked next to the live one and
takes over only when it works. The last three versions can be restored without a
rebuild.

If a deployment fails, a deployer agent reads the log. It corrects deployment
settings itself; for a fault in the code it explains the cause and offers a
change request. Deployed apps keep running when the worker stops and are started
again after a reboot, once the worker runs. Deleting a project stops its app, also in
the middle of a deployment. They have no internet access and no
database server; files in `DATA_DIR` survive new versions. This needs Linux with
bubblewrap and systemd user services. Other targets (Docker, Kubernetes, AWS)
are not implemented.

## Evals

`bun run eval evals/notes.json` builds one app with the configured model, then
changes it several times. Each phase is scored half on the acceptance criteria
QA saw working in a browser, and half on code: builds the first time, passes its
own tests, needs no repair. Scores, tokens and time go to `.doable/evals`. It
needs a running worker and costs whatever your model costs.

## Troubleshooting

| Symptom | Check |
|---|---|
| Prisma client missing | `bunx prisma generate` |
| `vector` extension error | Use `pgvector/pgvector:pg16` or install the extension. |
| Build never starts | Worker running? Temporal reachable? Check `/settings` and Temporal UI. |
| No eligible model | Check `MODEL_PROVIDER`, model IDs, `MODEL_LOCAL_ONLY`, and `/settings`. |
| Semantic search skipped | Provider has no embeddings endpoint; builds continue. |
| Verification `BLOCKED` | The report names the reason per adapter: install `bubblewrap`, or check `kubectl`, the cluster and the image. |
| No screenshot evidence | Set `DOABLE_BROWSER_PATH` to a host Chrome/Chromium binary. |
| GitHub push unavailable | Configure `APP_ENCRYPTION_KEY` and a token in Settings, or `GITHUB_TOKEN`. |
