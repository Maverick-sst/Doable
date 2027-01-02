// @ts-check
import { createHash } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { findExecutable, run, runOrFail } from "./processes.mjs";
import { CliError } from "./ui.mjs";

/** @typedef {{ url: string, bytes: number, checksum: string, member: string }} Archive */

const BUN_VERSION = "1.3.11";
const TEMPORAL_VERSION = "1.11.0";
const IDLE_TIMEOUT_MS = 60_000;

/** @param {string} target @param {number} bytes @param {string} sha512 @returns {Archive} */
const bun = (target, bytes, sha512) => ({
  url: `https://registry.npmjs.org/@oven/bun-${target}/-/bun-${target}-${BUN_VERSION}.tgz`,
  bytes,
  checksum: `sha512-${sha512}`,
  member: "package/bin/bun",
});

/** @param {string} target @param {number} bytes @param {string} sha256 in hex @returns {Archive} */
const temporal = (target, bytes, sha256) => ({
  url:
    `https://github.com/temporalio/cli/releases/download/v${TEMPORAL_VERSION}/` +
    `temporal_cli_${TEMPORAL_VERSION}_${target}.tar.gz`,
  bytes,
  checksum: `sha256-${Buffer.from(sha256, "hex").toString("base64")}`,
  member: "temporal",
});

// Checksums from the npm registry and from Temporal's release page. Change them
// together with the version; a download that does not match is never run.
/** @type {Record<"bun" | "temporal", Record<string, Archive>>} */
export const ARCHIVES = {
  bun: {
    "linux-x64": bun("linux-x64", 39_103_557, "z3GFCk1UBzDOOiEBHL32lVP7Edi26BhOjKb6bIc0nRyabbRiyON4++GR0zmd/H5zM5S0+UcXFgCGnD+b8avTLw=="),
    "linux-x64-baseline": bun("linux-x64-baseline", 38_809_081, "KZlf1jKtf4jai8xiQv/0XRjxVVhHnw/HtUKtLdOeQpTOQ1fQFhLoz2FGGtVRd0LVa/yiRbSz9HlWIzWlmJClng=="),
    "linux-arm64": bun("linux-aarch64", 39_250_588, "8XMLyRNxHF4jfLajkWt+F8UDxsWbzysyxQVMZKUXwoeGvaxB0rVd07r3YbgDtG8U6khhRFM3oaGp+CQ0whwmdA=="),
    "darwin-x64": bun("darwin-x64", 24_943_844, "TT7eUihnAzxM2tlZesusuC75PAOYKvUBgVU/Nm/lakZ/DpyuqhNkzUfcxSgmmK9IjVWzMmezLIGZl16XGCGJng=="),
    "darwin-arm64": bun("darwin-aarch64", 22_994_411, "/8IzqSu4/OWGRs7Fs2ROzGVwJMFTBQkgAp6sAthkBYoN7OiM4rY/CpPVs2X9w9N1W61CHSkEdNKi8HrLZKfK3g=="),
  },
  temporal: {
    "linux-x64": temporal("linux_amd64", 37_655_452, "aa4f18975ef08c367052549568e06f94038a6c3755c4581fa1556f5eb62fa24f"),
    "linux-arm64": temporal("linux_arm64", 34_400_692, "5d95ec183531597b140f330c6b0ad8be711936fec8e83cc0b4334f4a454f7bd3"),
    "darwin-x64": temporal("darwin_amd64", 38_541_839, "37104a50e2bfac436ae0f618720e351639e968f1dc961050a4bcf80ed3e562d4"),
    "darwin-arm64": temporal("darwin_arm64", 36_207_802, "ee09e808724092234551f530452f578e26622813b69815bb6af202f3dd7f31c2"),
  },
};

/** @param {number} bytes */
export const megabytes = (bytes) => `${Math.round(bytes / 1e6)} MB`;

/** Bun's usual build needs AVX2, which older processors do not have. */
function bunTarget() {
  const target = `${process.platform}-${process.arch}`;
  if (target !== "linux-x64") return target;
  const avx2 = existsSync("/proc/cpuinfo") && /\bavx2\b/.test(readFileSync("/proc/cpuinfo", "utf8"));
  return avx2 ? target : `${target}-baseline`;
}

/**
 * Downloads one file and moves it into place only if its checksum is right.
 * @param {Archive} archive
 * @param {string} destination
 * @param {(text: string) => void} progress
 * @param {typeof fetch} [request]
 */
export async function download(archive, destination, progress, request = fetch) {
  const separator = archive.checksum.indexOf("-");
  const hash = createHash(archive.checksum.slice(0, separator));
  const partial = `${destination}.part`;
  const idle = new AbortController();
  let timer = setTimeout(() => idle.abort(), IDLE_TIMEOUT_MS);
  try {
    const response = await request(archive.url, { signal: idle.signal });
    if (!response.ok || !response.body) throw new Error(`the server answered ${response.status}`);
    if (new URL(response.url || archive.url).protocol !== "https:") {
      throw new Error("the server redirected to an address without HTTPS");
    }
    let received = 0;
    await pipeline(
      Readable.fromWeb(/** @type {any} */ (response.body)),
      async function* (source) {
        for await (const chunk of source) {
          clearTimeout(timer);
          timer = setTimeout(() => idle.abort(), IDLE_TIMEOUT_MS);
          hash.update(chunk);
          received += chunk.length;
          progress(`${megabytes(received)} of ${megabytes(archive.bytes)}`);
          yield chunk;
        }
      },
      createWriteStream(partial, { mode: 0o600 }),
    );
    if (hash.digest("base64") !== archive.checksum.slice(separator + 1)) {
      throw new Error("its checksum is wrong, so it was thrown away");
    }
    renameSync(partial, destination);
  } catch (error) {
    const reason = idle.signal.aborted
      ? "no data came for a minute"
      : error instanceof Error
        ? error.message
        : String(error);
    throw new CliError(
      `Could not download ${path.basename(archive.url)}: ${reason}.`,
      "Check the connection and run the command again.",
    );
  } finally {
    clearTimeout(timer);
    rmSync(partial, { force: true });
  }
}

/**
 * The path of a tool: the user's own when it will do, else our pinned copy.
 * @param {"bun" | "temporal"} name
 * @param {string} tools
 * @param {import("./ui.mjs").Ui} ui
 */
export async function ensureTool(name, tools, ui) {
  const own = findExecutable(name);
  if (own && (await run(own, ["--version"], { timeoutMs: 10_000 })).code === 0) return own;

  const version = name === "bun" ? BUN_VERSION : TEMPORAL_VERSION;
  const file = path.join(tools, `${name}-${version}`, name);
  if (existsSync(file)) return file;

  const archive = ARCHIVES[name][name === "bun" ? bunTarget() : `${process.platform}-${process.arch}`];
  const title = name === "bun" ? "Bun" : "Temporal";
  if (!archive) {
    throw new CliError(`There is no ${title} download for this machine.`, `Install ${title} yourself, then try again.`);
  }
  const folder = path.dirname(file);
  const packed = path.join(folder, "download.tgz");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  ui.line("info", title, `not installed; downloading ${version}, ${megabytes(archive.bytes)}, to ${tools}`);
  await ui.step(
    `${title} download`,
    async (progress) => {
      await download(archive, packed, progress);
      const unpacked = path.join(folder, archive.member);
      await runOrFail(`Unpacking ${title}`, "tar", ["-xzf", packed, "-C", folder, archive.member]);
      if (unpacked !== file) renameSync(unpacked, file);
      rmSync(packed);
      const check = await run(file, ["--version"], { timeoutMs: 20_000 });
      if (check.code !== 0) {
        rmSync(file);
        throw new CliError(`${title} does not run on this machine.`, `Install ${title} yourself, then try again.`);
      }
    },
    () => "checksum matches",
  );
  return file;
}
