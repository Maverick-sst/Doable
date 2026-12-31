import { connect, createServer, type Server, type Socket } from "node:net";

const HEADER_LIMIT = 16_384;
const HANDSHAKE_TIMEOUT_MS = 10_000;

/** Hosts a package install or a font-using build legitimately needs. */
const DEFAULT_HOSTS = [
  "registry.npmjs.org",
  "registry.yarnpkg.com",
  "repo.yarnpkg.com",
  "binaries.prisma.sh",
  "fonts.googleapis.com",
  "fonts.gstatic.com",
];

export function allowedSandboxHosts(): Set<string> {
  const extra = (process.env.SANDBOX_ALLOWED_HOSTS ?? "")
    .split(",")
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean);
  return new Set([...DEFAULT_HOSTS, ...extra]);
}

/** The host a CONNECT request may reach, or null when it is refused. */
export function proxyTarget(
  header: string,
  allowed: ReadonlySet<string>,
): string | null {
  const match = /^CONNECT ([a-z0-9.-]+):443 HTTP\/1\.[01]\r\n/i.exec(header);
  const host = match?.[1].toLowerCase();
  return host && allowed.has(host) ? host : null;
}

function handle(client: Socket, allowed: ReadonlySet<string>): void {
  let buffered = Buffer.alloc(0);
  client.setTimeout(HANDSHAKE_TIMEOUT_MS, () => client.destroy());
  client.on("error", () => client.destroy());

  const onData = (chunk: Buffer): void => {
    buffered = Buffer.concat([buffered, chunk]);
    const end = buffered.indexOf("\r\n\r\n");
    if (end === -1) {
      if (buffered.length > HEADER_LIMIT) client.destroy();
      return;
    }
    client.off("data", onData);
    client.pause();
    client.setTimeout(0);

    const host = proxyTarget(buffered.toString("latin1"), allowed);
    if (!host) {
      client.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    const rest = buffered.subarray(end + 4);
    const upstream = connect({ host, port: 443 }, () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (rest.length > 0) upstream.write(rest);
      client.pipe(upstream).pipe(client);
      client.resume();
    });
    upstream.on("error", () => client.destroy());
    client.on("close", () => upstream.destroy());
    upstream.on("close", () => client.destroy());
  };
  client.on("data", onData);
}

/**
 * The local sandbox's only way out: HTTPS to an allowlist of registries. The
 * sandbox has no network interface, so nothing can go around it.
 */
export function startRegistryProxy(socketPath: string): Promise<Server> {
  const allowed = allowedSandboxHosts();
  return new Promise((resolve, reject) => {
    const server = createServer((client) => handle(client, allowed));
    server.once("error", reject);
    server.listen(socketPath, () => resolve(server));
  });
}
