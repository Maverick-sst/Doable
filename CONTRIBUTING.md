# Contributing

1. Fork the repository and create a branch from `main`.
2. [Run it from the source](#running-the-parts-yourself), with reloading.
3. Make the change, with tests. [AGENTS.md](AGENTS.md) lists the rules the code
   follows; they apply to people as well as coding agents.
4. Run the checks:

   ```bash
   bun run typecheck
   bun test
   bun run lint
   bun run build
   ```

5. Open a pull request that says what changed and how you checked it.

## Running the parts yourself

`./doable start` runs the production build. To work on the code you need
[Bun](https://bun.sh) 1.3+, Node 22.9+ and Docker:

```bash
cp .env.example .env
bun install
bun run temporal:up            # Postgres, Temporal and Redis, on 127.0.0.1 only
bunx prisma generate
bunx prisma migrate deploy
```

Then, in two terminals:

```bash
bun run temporal:worker
```

```bash
bun run dev
```

Open <http://127.0.0.1:3000>. For local models, first run `ollama pull qwen3:8b`
and `ollama pull nomic-embed-text`.

## What CI does

CI also runs the drills in `scripts/`: full builds, crashes, checks, changes and
deployments against real Postgres and Temporal with a scripted model.

Working notes and plans belong in the pull request or an issue, not in the
repository. `docs/` describes how Doable works today.

Found a security problem? Please leave the details out of public issues. Open one
that only asks for a private contact.
