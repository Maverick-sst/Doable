// Runs one command inside the local sandbox, which has no network of its own.
// Two unix sockets are its only links to the host: outbound HTTPS goes to the
// host's registry-only proxy, and the preview port is offered on a socket.
import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { connect, createServer } from "node:net";

const [command, previewPort] = process.argv.slice(2);
const PROXY_SOCKET = "/run/doable/proxy.sock";
const PREVIEW_SOCKET = "/run/doable-preview/preview.sock";

function pipe(from, to) {
  from.pipe(to).pipe(from);
  from.on("error", () => to.destroy());
  to.on("error", () => from.destroy());
}

function listen(address, target) {
  return new Promise((resolve, reject) => {
    const server = createServer((socket) => pipe(socket, connect(target)));
    server.once("error", reject);
    server.listen(address, () => resolve(server));
  });
}

await listen({ host: "127.0.0.1", port: 3128 }, { path: PROXY_SOCKET });
if (previewPort) {
  rmSync(PREVIEW_SOCKET, { force: true });
  await listen(
    { path: PREVIEW_SOCKET },
    { host: "127.0.0.1", port: Number(previewPort) },
  );
}

const child = spawn("sh", ["-c", command], {
  stdio: ["ignore", "inherit", "inherit"],
});
child.on("exit", (code, signal) => process.exit(signal ? 137 : (code ?? 1)));
