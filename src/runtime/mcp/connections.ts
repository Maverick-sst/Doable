/** Open connections to the user's MCP servers, shared by the agents of a process. */
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { getDoableHome } from "@/src/runtime/workspace";
import type { McpServer } from "./config";

/** Long enough for `npx` to download a server the first time. */
const CONNECT_MS = 30_000;
const IDLE_MS = 5 * 60_000;

interface Connection {
  /** The settings it was opened with; a change opens a new one. */
  settings: string;
  client: Promise<Client>;
  idle?: ReturnType<typeof setTimeout>;
}

const open = new Map<string, Connection>();

async function connect(server: McpServer): Promise<Client> {
  const client = new Client({ name: "doable", version: "1.0.0" });
  const transport =
    "url" in server
      ? new StreamableHTTPClientTransport(new URL(server.url), {
          requestInit: { headers: server.headers },
        })
      : new StdioClientTransport({
          command: server.command,
          args: server.args,
          // Only basics such as PATH: Doable's own keys are not passed on.
          env: { ...getDefaultEnvironment(), ...server.env },
          cwd: getDoableHome(),
          stderr: "ignore",
        });
  try {
    await client.connect(transport, { timeout: CONNECT_MS });
    return client;
  } catch (error) {
    await transport.close().catch(() => undefined);
    throw error;
  }
}

function drop(name: string, connection: Connection): void {
  if (open.get(name) === connection) open.delete(name);
  clearTimeout(connection.idle);
  void connection.client.then((client) => client.close()).catch(() => undefined);
}

export async function mcpClient(server: McpServer): Promise<Client> {
  const settings = JSON.stringify(server);
  let connection = open.get(server.name);
  if (connection && connection.settings !== settings) {
    drop(server.name, connection);
    connection = undefined;
  }
  if (!connection) {
    const created: Connection = { settings, client: connect(server) };
    open.set(server.name, created);
    created.client.then(
      (client) => {
        client.onclose = () => drop(server.name, created);
      },
      () => drop(server.name, created),
    );
    connection = created;
  }
  clearTimeout(connection.idle);
  const used = connection;
  used.idle = setTimeout(() => drop(server.name, used), IDLE_MS);
  used.idle.unref();
  return used.client;
}

export async function closeMcpConnections(): Promise<void> {
  const clients = [...open.values()].map((connection) => connection.client);
  for (const [name, connection] of [...open]) drop(name, connection);
  await Promise.allSettled(clients.map(async (client) => (await client).close()));
}
