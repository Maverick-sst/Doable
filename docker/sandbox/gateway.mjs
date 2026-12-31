// The stable address of one deployed project. Every connection goes to the
// release that `current` points at, so switching that link switches versions
// without dropping the address. Runs in its own sandbox: it can only see the
// project's deployment folder, whatever links an app leaves in there.
import { connect, createServer } from "node:net";

const port = Number(process.argv[2]);
const MESSAGE = "The app is not running.\n";
const UNAVAILABLE =
  "HTTP/1.1 503 Service Unavailable\r\nContent-Type: text/plain\r\n" +
  `Content-Length: ${MESSAGE.length}\r\nConnection: close\r\n\r\n${MESSAGE}`;

createServer((client) => {
  const app = connect({ path: "/deployment/current/live/preview.sock" });
  let connected = false;
  app.on("connect", () => {
    connected = true;
    client.pipe(app).pipe(client);
  });
  app.on("error", () => {
    if (connected) client.destroy();
    else client.end(UNAVAILABLE);
  });
  client.on("error", () => app.destroy());
  client.on("close", () => app.destroy());
  app.on("close", () => client.end());
}).listen(port, "127.0.0.1");
