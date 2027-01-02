#!/usr/bin/env bash
# Builds the Temporal worker with Bun and runs it on Node.
#
# Not on Bun: when Bun starts a program with extra pipes, as Playwright starts
# Chrome, it later closes file descriptors that belong to someone else. In a
# long-lived worker that cuts previews and hangs browser checks at random.
set -euo pipefail
cd "$(dirname "$0")/.."

out=node_modules/.cache/doable-worker
mkdir -p "$out"
set -f # keep the /* of the package patterns
externals=$(node -p 'Object.keys(require("./package.json").dependencies)
  .map((name) => `--external ${name} --external ${name}/*`).join(" ")')
# shellcheck disable=SC2086
bun build src/temporal/worker.ts --target=node --format=esm --sourcemap=inline \
  $externals --outfile="$out/build-$$.mjs" >/dev/null
# Named by content and moved into place, so workers can start side by side.
hash=$(node -p 'require("crypto").createHash("sha256")
  .update(require("fs").readFileSync(process.argv[1])).digest("hex").slice(0, 16)' "$out/build-$$.mjs")
worker="$out/worker-$hash.mjs"
mv "$out/build-$$.mjs" "$worker"

# Same precedence as Bun: the shell, then .env.local, then .env.
exec node --enable-source-maps --env-file-if-exists=.env \
  --env-file-if-exists=.env.local "$worker"
