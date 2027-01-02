#!/usr/bin/env node
// Only Node built-ins here and in every file next to it: this runs before
// anything is installed. Old Node versions must get far enough to be told so.
const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 9)) {
  console.error(
    `Doable needs Node 22.9 or newer. This is ${process.versions.node}.\n` +
      "Get it from https://nodejs.org",
  );
  process.exit(1);
}
const { main } = await import("./main.mjs");
process.exitCode = await main(process.argv.slice(2));
