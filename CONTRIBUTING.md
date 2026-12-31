# Contributing

1. Fork the repository and create a branch from `main`.
2. Follow the [quick start](README.md#quick-start) to get it running.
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

CI also runs the drills in `scripts/`: full builds, crashes, checks, changes and
deployments against real Postgres and Temporal with a scripted model.

Working notes and plans belong in the pull request or an issue, not in the
repository. `docs/` describes how Doable works today.

Found a security problem? Please leave the details out of public issues. Open one
that only asks for a private contact.
