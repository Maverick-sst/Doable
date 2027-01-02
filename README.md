<div align="center">

<img src="docs/assets/logo.svg" width="112" height="112" alt="Doable logo">

# Doable

**Describe an app. A team of agents plans it, builds it, tests it in a real browser<br>
and puts it live, all on your own machine.**

[Quick start](#quick-start) · [How it works](#how-a-build-works) · [Documentation](#documentation) · [Contributing](#contributing)

[![CI](https://github.com/Maverick-sst/Doable/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Maverick-sst/Doable/actions/workflows/ci.yml)

<!-- Demo: put a video or GIF here, for example:
<img src="docs/assets/demo.gif" width="820" alt="Doable building an app">
-->

</div>

Doable is a local-first AI software engineering workspace. The app, the database,
the agents' sandbox and your code run on your computer. Use a local model, or
bring a key for a hosted one.

```text
Describe → Agree on a plan → Build → Check in a browser → Deploy → Change
```

## Why it is different

- **You approve the plan first.** Nothing is built until you agree on what it is.
- **The builder does not grade itself.** A separate QA agent opens the app in a
  browser and has to see every requirement work.
- **It keeps going.** Builds run on [Temporal](https://temporal.io). If the
  worker crashes, the run continues where it stopped.
- **Generated code is sandboxed.** It runs without access to your files or your
  local network.
- **You own the result.** Plain files in a folder. Edit them, export a ZIP, or
  push to GitHub.

## Quick start

You need Linux, [Node](https://nodejs.org) 22.9+, and [Ollama](https://ollama.com)
or an API key for a hosted model. macOS is not tested yet, and checks and
deployment need Linux.

```bash
git clone https://github.com/Maverick-sst/Doable.git
Doable/doable start
```

The first start checks your machine, asks which model to use, sets everything up
and opens Doable in your browser. After that it takes seconds. Press Ctrl+C to
stop; your projects are kept.

With Docker, Postgres, Temporal and Redis run in containers. Without it they run
as plain programs, except Redis, which is optional. Checks also need
`bubblewrap` and Chrome or Chromium, and deployment needs systemd user services;
`doable doctor` says what is missing and how to install it.

More: [the `doable` command](docs/guide.md#the-doable-command) ·
[running the parts yourself](CONTRIBUTING.md)

## How a build works

```text
Architect → Research → PRD review → Planner → Scaffold ─┬─ Frontend engineer ─┐
                                                        └─ Backend engineer ──┴─ Checks → QA
```

Each agent hands the next one a validated, versioned document. Engineers write
real files and can run the build and the tests while they work. When a check
fails, a repair agent gets the evidence and a limited number of attempts.

A finished app can be changed with another prompt: only the files the change
needs are edited, and QA checks every requirement again.

## Built with

<p>
  <img alt="Next.js 16" src="https://img.shields.io/badge/Next.js-16-1b1f1d?logo=nextdotjs&logoColor=white">
  <img alt="React 19" src="https://img.shields.io/badge/React-19-1b1f1d?logo=react&logoColor=61DAFB">
  <img alt="Tailwind CSS 4" src="https://img.shields.io/badge/Tailwind_CSS-4-1b1f1d?logo=tailwindcss&logoColor=06B6D4">
  <img alt="TypeScript strict" src="https://img.shields.io/badge/TypeScript-strict-1b1f1d?logo=typescript&logoColor=3178C6">
  <img alt="PostgreSQL 16" src="https://img.shields.io/badge/PostgreSQL-16-1b1f1d?logo=postgresql&logoColor=6BA4E0">
  <img alt="Prisma 7" src="https://img.shields.io/badge/Prisma-7-1b1f1d?logo=prisma&logoColor=white">
  <br>
  <img alt="Temporal durable runs" src="https://img.shields.io/badge/Temporal-durable_runs-1b1f1d?logo=temporal&logoColor=white">
  <img alt="Bun 1.3" src="https://img.shields.io/badge/Bun-1.3-1b1f1d?logo=bun&logoColor=white">
  <img alt="Node.js 22.9+" src="https://img.shields.io/badge/Node.js-22.9+-1b1f1d?logo=nodedotjs&logoColor=5FA04E">
  <img alt="Ollama local models" src="https://img.shields.io/badge/Ollama-local_models-1b1f1d?logo=ollama&logoColor=white">
  <img alt="OpenRouter hosted models" src="https://img.shields.io/badge/OpenRouter-hosted_models-1b1f1d?logo=openrouter&logoColor=white">
</p>

## Documentation

- [Using Doable](docs/guide.md): checks, changes, deployment, evals, troubleshooting
- [Configuration](docs/configuration.md): models, database, limits
- [Architecture](docs/architecture.md): modules, invariants, known limits
- [GitHub integration](docs/github.md)
- [Glossary](docs/glossary.md) and [decision records](docs/adr)

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).
