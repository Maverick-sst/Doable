// @ts-check
/**
 * A Postgres server without Docker: PGlite, which is Postgres with pgvector
 * compiled to WebAssembly, behind the normal network protocol.
 *
 *   node cli/postgres.mjs <app folder> <data folder> <port>
 *
 * PGlite has one session and every client shares it, so this takes turns:
 *
 * - a client keeps its turn until the end of its batch (Sync), because a batch
 *   prepares an unnamed statement that the next client would replace;
 * - a client inside a transaction keeps its turn until the transaction ends.
 */
import { createServer } from "node:net";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

/** @typedef {import("@electric-sql/pglite").PGlite} PGlite */
/** @typedef {{ bytes: Buffer, resolve: () => void }} Batch */

const SSL_REQUEST = 80877103;
const GSS_REQUEST = 80877104;
const CANCEL_REQUEST = 80877102;
const HEADER = 5;
const QUERY = "Q".charCodeAt(0);
const SYNC = "S".charCodeAt(0);
const TERMINATE = "X".charCodeAt(0);

/** @param {string} type @param {Buffer} body */
function message(type, body) {
  const head = Buffer.alloc(HEADER);
  head.write(type);
  head.writeInt32BE(4 + body.length, 1);
  return Buffer.concat([head, body]);
}

const parameter = (/** @type {string} */ name, /** @type {string} */ value) =>
  message("S", Buffer.from(`${name}\0${value}\0`));

// There is no password: the port is only open on this machine, as with the
// well-known one in docker-compose.local.yml.
const WELCOME = Buffer.concat([
  message("R", Buffer.alloc(4)),
  parameter("server_version", "17.0"),
  parameter("server_encoding", "UTF8"),
  parameter("client_encoding", "UTF8"),
  parameter("DateStyle", "ISO, MDY"),
  parameter("TimeZone", "UTC"),
  parameter("integer_datetimes", "on"),
  parameter("standard_conforming_strings", "on"),
  message("K", Buffer.alloc(8)),
  message("Z", Buffer.from("I")),
]);

/** Decides whose batch runs next. Exported for its test. */
export class Turns {
  /** @param {Pick<PGlite, "execProtocolRaw" | "isInTransaction" | "exec">} db */
  constructor(db) {
    this.db = db;
    /** @type {{ client: object, work: () => Promise<void> }[]} */
    this.queue = [];
    /** @type {object | null} */
    this.owner = null;
    this.busy = false;
  }

  /** @param {object} client @param {() => Promise<void>} work */
  add(client, work) {
    this.queue.push({ client, work });
    void this.next();
  }

  async next() {
    if (this.busy) return;
    const index = this.owner
      ? this.queue.findIndex((entry) => entry.client === this.owner)
      : 0;
    const [entry] = index >= 0 ? this.queue.splice(index, 1) : [];
    if (!entry) return;
    this.busy = true;
    try {
      await entry.work();
    } finally {
      this.owner = this.db.isInTransaction() ? entry.client : null;
      this.busy = false;
      void this.next();
    }
  }

  /** A client that leaves in the middle of a transaction loses it. @param {object} client */
  leave(client) {
    this.queue = this.queue.filter((entry) => entry.client !== client);
    this.queue.unshift({
      client,
      work: async () => {
        if (this.owner === client) await this.db.exec("ROLLBACK");
      },
    });
    void this.next();
  }
}

/** @param {PGlite} db */
export function createPostgresServer(db) {
  const turns = new Turns(db);
  return createServer((socket) => {
    let buffer = Buffer.alloc(0);
    let welcomed = false;

    const run = (/** @type {Buffer} */ bytes) =>
      turns.add(socket, async () => {
        try {
          const answer = await db.execProtocolRaw(bytes);
          if (!socket.destroyed) socket.write(answer);
        } catch (error) {
          console.error("A query could not be run:", error instanceof Error ? error.name : "error");
          socket.destroy();
        }
      });

    /** @returns {boolean} whether the greeting is over */
    const greet = () => {
      while (!welcomed && buffer.length >= 8) {
        const length = buffer.readInt32BE(0);
        if (buffer.length < length) return false;
        const code = buffer.readInt32BE(4);
        buffer = buffer.subarray(length);
        if (code === CANCEL_REQUEST) socket.end();
        else if (code === SSL_REQUEST || code === GSS_REQUEST) socket.write("N");
        else {
          welcomed = true;
          socket.write(WELCOME);
        }
      }
      return welcomed;
    };

    socket.setNoDelay(true);
    socket.on("error", () => socket.destroy());
    socket.on("close", () => turns.leave(socket));
    socket.on("data", (data) => {
      buffer = Buffer.concat([buffer, data]);
      if (!greet()) return;
      let batchStart = 0;
      let at = 0;
      while (at + HEADER <= buffer.length) {
        const end = at + 1 + buffer.readInt32BE(at + 1);
        if (end > buffer.length) break;
        const type = buffer[at];
        at = end;
        if (type === TERMINATE) {
          socket.end();
          return;
        }
        if (type === SYNC || type === QUERY) {
          run(Buffer.from(buffer.subarray(batchStart, at)));
          batchStart = at;
        }
      }
      buffer = Buffer.from(buffer.subarray(batchStart));
    });
  });
}

/** @param {string} app @param {string} data @param {number} port */
async function serve(app, data, port) {
  const resolve = createRequire(path.join(app, "package.json")).resolve;
  const load = (/** @type {string} */ name) => import(pathToFileURL(resolve(name)).href);
  const { PGlite } = await load("@electric-sql/pglite");
  const { vector } = await load("@electric-sql/pglite/vector");
  const db = await PGlite.create({ dataDir: data, extensions: { vector } });
  const server = createPostgresServer(db);
  const stop = async () => {
    server.close();
    await db.close();
    process.exit(0);
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  server.listen(port, "127.0.0.1", () => console.log("Postgres is ready"));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [app, data, port] = process.argv.slice(2);
  await serve(app, data, Number(port));
}
