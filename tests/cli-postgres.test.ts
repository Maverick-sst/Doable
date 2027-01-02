import { afterAll, afterEach, describe, expect, test } from "bun:test";
import type { AddressInfo, Server } from "node:net";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite/vector";
import { Client } from "pg";
import { createPostgresServer } from "../cli/postgres.mjs";

/** Hundreds of queries, one at a time: a busy machine needs longer than 5 s. */
const SLOW_TEST_MS = 30_000;

// One server for all tests: starting PGlite takes seconds.
const db = await PGlite.create({ extensions: { vector } });
const server: Server = createPostgresServer(db);
server.unref();
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
await db.exec("CREATE TABLE note (writer text, step int)");
const clients: Client[] = [];

async function connect(): Promise<Client> {
  const { port } = server.address() as AddressInfo;
  const client = new Client(`postgresql://postgres@127.0.0.1:${port}/postgres`);
  client.on("error", () => {});
  await client.connect();
  clients.push(client);
  return client;
}

afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.end().catch(() => {})));
  await db.exec("TRUNCATE note");
});

// PGlite leaves its own exit code behind until it is closed, which fails the run.
afterAll(async () => {
  server.close();
  await db.close();
});

describe("Postgres without Docker", () => {
  test("transactions of two clients do not mix", async () => {
    const [one, two] = [await connect(), await connect()];
    await one.query("BEGIN");
    await one.query("INSERT INTO note VALUES ('one', 1)");
    // Without turns, this would land inside the open transaction and be undone.
    const other = two.query("INSERT INTO note VALUES ('two', 1)");
    await one.query("INSERT INTO note VALUES ('one', 2)");
    await one.query("ROLLBACK");
    await other;
    const { rows } = await two.query("SELECT writer, step FROM note");
    expect(rows).toEqual([{ writer: "two", step: 1 }]);
  });

  test("many clients with parameters and transactions get their own answers", async () => {
    const writers = await Promise.all(Array.from({ length: 8 }, connect));
    await Promise.all(
      writers.map(async (client, writer) => {
        for (let step = 0; step < 10; step++) {
          const keep = step % 2 === 0;
          await client.query("BEGIN");
          await client.query("INSERT INTO note VALUES ($1, $2)", [String(writer), step]);
          const { rows } = await client.query(
            "SELECT count(*)::int AS n FROM note WHERE writer = $1 AND step = $2",
            [String(writer), step],
          );
          expect(rows[0].n).toBe(1);
          await client.query(keep ? "COMMIT" : "ROLLBACK");
          const echo = await client.query("SELECT $1::text AS mine", [`${writer}-${step}`]);
          expect(echo.rows[0].mine).toBe(`${writer}-${step}`);
        }
      }),
    );
    const { rows } = await writers[0].query("SELECT count(*)::int AS n FROM note");
    expect(rows[0].n).toBe(8 * 5);
  }, SLOW_TEST_MS);

  test("a failed transaction holds its turn until it is rolled back", async () => {
    const [one, two] = [await connect(), await connect()];
    await one.query("BEGIN");
    await one.query("SELECT 1 / 0").catch(() => {});
    const other = two.query("INSERT INTO note VALUES ('two', 1)");
    await one.query("ROLLBACK");
    await other;
    expect((await one.query("SELECT writer FROM note")).rows).toEqual([{ writer: "two" }]);
  });

  test("a client that disappears does not block the others", async () => {
    const [one, two] = [await connect(), await connect()];
    await one.query("BEGIN");
    await one.query("INSERT INTO note VALUES ('one', 1)");
    (one as unknown as { connection: { stream: { destroy(): void } } }).connection.stream.destroy();
    const { rows } = await two.query("SELECT count(*)::int AS n FROM note");
    expect(rows[0].n).toBe(0);
  });

  test("vectors work", async () => {
    const client = await connect();
    await client.query("CREATE EXTENSION vector");
    const { rows } = await client.query("SELECT $1::vector <-> $2::vector AS distance", ["[0,0]", "[3,4]"]);
    expect(rows[0].distance).toBe(5);
  });
});
