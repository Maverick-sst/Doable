// @ts-check
import { cpSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { findExecutable, runOrFail } from "./processes.mjs";
import { CliError } from "./ui.mjs";

const CONNECT_TIMEOUT_MS = 5000;

/**
 * @template T
 * @param {string} app
 * @param {string} url
 * @param {(query: (sql: string) => Promise<any[]>) => Promise<T>} work
 * @returns {Promise<T>}
 */
async function withDatabase(app, url, work) {
  const { Client } = createRequire(path.join(app, "package.json"))("pg");
  const client = new Client({ connectionString: url, connectionTimeoutMillis: CONNECT_TIMEOUT_MS });
  client.on("error", () => {});
  await client.connect();
  try {
    return await work(async (sql) => (await client.query(sql)).rows);
  } finally {
    await client.end();
  }
}

/** @param {string} app @param {string} url */
export async function canConnect(app, url) {
  return withDatabase(app, url, (query) => query("SELECT 1")).then(
    () => true,
    () => false,
  );
}

/**
 * @param {string} app
 * @param {string} url
 * @returns {Promise<{ used: boolean, pending: string[] }>} used: it has tables of ours
 */
export async function readMigrations(app, url) {
  const all = readdirSync(path.join(app, "prisma", "migrations"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  const applied = await withDatabase(app, url, async (query) => {
    const [{ found }] = await query(`SELECT to_regclass('"_prisma_migrations"') IS NOT NULL AS found`);
    if (!found) return [];
    const rows = await query(
      `SELECT migration_name FROM "_prisma_migrations"
       WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`,
    );
    return rows.map((row) => row.migration_name);
  });
  const done = new Set(applied);
  return { used: done.size > 0, pending: all.filter((name) => !done.has(name)) };
}

/** @param {Date} [now] */
export function backupName(now = new Date()) {
  return `doable-${now.toISOString().slice(0, 19).replaceAll(":", "-")}`;
}

/** The server must be stopped: these are its files. @param {string} data @param {string} target */
export function copyDatabase(data, target) {
  cpSync(data, target, { recursive: true, errorOnExist: true, force: false });
}

/** @param {string} url @param {string} file */
export async function dumpExternal(url, file) {
  if (!findExecutable("pg_dump")) {
    throw new CliError(
      "This version changes your database, and there is no pg_dump here to back it up first.",
      "Install the Postgres client tools, or back it up yourself and add --no-backup.",
    );
  }
  const address = new URL(url);
  // Not as an argument: other users can read those.
  const env = { ...process.env, PGPASSWORD: decodeURIComponent(address.password) };
  address.password = "";
  for (const name of ["schema", "connection_limit", "pgbouncer"]) address.searchParams.delete(name);
  await runOrFail("The backup", "pg_dump", ["-Fc", "-d", address.toString()], { env, toFile: file });
}
