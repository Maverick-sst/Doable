// The stable address of one deployed project. Every connection goes to the
// release that `current` points at, so switching that link switches versions
// without dropping the address. Runs in its own sandbox: it can only see the
// project's deployment folder, whatever links an app leaves in there.
//
// Clients keep connections open and reuse them, so after a switch the old ones
// have to go. They are closed when a new connection arrives, and a request on an
// old one is never passed on. That leaves no gap: a version is called live only
// after its address answered, which takes a new connection.
import { readlinkSync } from "node:fs";
import { connect, createServer } from "node:net";
import path from "node:path";
import { Transform } from "node:stream";

const port = Number(process.argv[2]);
const root = process.argv[3] ?? "/deployment";
const MESSAGE = "The app is not running.\n";
const UNAVAILABLE =
  "HTTP/1.1 503 Service Unavailable\r\nContent-Type: text/plain\r\n" +
  `Content-Length: ${MESSAGE.length}\r\nConnection: close\r\n\r\n${MESSAGE}`;

/** Open connections, with the release each one goes to. */
const open = new Map();

function currentRelease() {
  try {
    return readlinkSync(path.join(root, "current"));
  } catch {
    return null;
  }
}

/** Closes what goes to another release than the current one, and returns that. */
function closeStale() {
  const current = currentRelease();
  for (const [client, release] of open) {
    if (release !== current) client.destroy();
  }
  return current;
}

/** Answers once there is a request: a client can miss what comes before it. */
function refuse(client) {
  client.once("data", () => client.end(UNAVAILABLE));
}

createServer((client) => {
  client.on("error", () => client.destroy());
  const release = closeStale();
  if (release === null) {
    refuse(client);
    return;
  }
  open.set(client, release);
  const app = connect({ path: path.join(root, release, "live", "preview.sock") });
  const onlyCurrent = new Transform({
    transform(chunk, _encoding, done) {
      if (closeStale() === release) done(null, chunk);
      else done();
    },
  });
  let connected = false;
  app.on("connect", () => {
    connected = true;
    client.pipe(onlyCurrent).pipe(app).pipe(client);
  });
  app.on("error", () => {
    if (connected) client.destroy();
    else refuse(client);
  });
  client.on("close", () => {
    open.delete(client);
    app.destroy();
  });
  app.on("close", () => client.end());
}).listen(port, "127.0.0.1");
