/**
 * The user's MCP servers, in the `mcpServers` format other tools use, from
 * `mcp.json` in Doable's home folder. It may hold tokens, so only its owner can
 * read it, and nothing here returns values from it to a page.
 */
import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { getDoableHome } from "@/src/runtime/workspace";

const NAME = /^[a-zA-Z0-9-]{1,24}$/;

const Shared = {
  disabled: z.boolean().optional(),
  /** Tools that may change something and are allowed anyway. */
  allow: z.array(z.string().max(200)).max(100).optional(),
};
const Strings = z.record(z.string(), z.string());
const ServerSchema = z.union([
  z.object({
    ...Shared,
    command: z.string().min(1),
    args: z.array(z.string()).default([]),
    env: Strings.default({}),
  }),
  z.object({ ...Shared, url: z.url({ protocol: /^https?$/ }), headers: Strings.default({}) }),
]);

export type McpServer = z.infer<typeof ServerSchema> & { name: string };

export interface McpConfig {
  servers: McpServer[];
  /** Entries that cannot be used, with a reason that names no values. */
  invalid: { name: string; error: string }[];
}

export function mcpConfigPath(): string {
  return path.join(getDoableHome(), "mcp.json");
}

class UnsetVariableError extends Error {}

/** `${NAME}` and `${NAME:-default}`, so that a token can stay in `.env`. */
function expand(value: string): string {
  return value.replace(/\$\{(\w+)(?::-([^}]*))?\}/g, (_, name: string, fallback?: string) => {
    const found = process.env[name] || fallback;
    if (found === undefined) throw new UnsetVariableError(`${name} is not set`);
    return found;
  });
}

function expandAll(values: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(values).map(([key, value]) => [key, expand(value)]));
}

export function parseMcpServer(name: string, value: unknown): McpServer {
  if (!NAME.test(name)) throw new Error("Use up to 24 letters, digits and hyphens as the name");
  const parsed = ServerSchema.safeParse(value);
  if (!parsed.success) throw new Error("Needs a command, or an http(s) url");
  const server = parsed.data;
  return "url" in server
    ? { ...server, name, url: expand(server.url), headers: expandAll(server.headers) }
    : {
        ...server,
        name,
        command: expand(server.command),
        args: server.args.map(expand),
        env: expandAll(server.env),
      };
}

async function readRaw(): Promise<Record<string, unknown>> {
  let content: string;
  try {
    content = await readFile(mcpConfigPath(), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
  const parsed: unknown = JSON.parse(content);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("not an object");
  }
  return parsed as Record<string, unknown>;
}

function entries(raw: Record<string, unknown>): Record<string, unknown> {
  const servers = raw.mcpServers;
  return servers && typeof servers === "object" && !Array.isArray(servers)
    ? (servers as Record<string, unknown>)
    : {};
}

export async function readMcpConfig(): Promise<McpConfig> {
  let raw: Record<string, unknown>;
  try {
    raw = await readRaw();
  } catch {
    return { servers: [], invalid: [{ name: "mcp.json", error: "The file is not valid JSON" }] };
  }
  const config: McpConfig = { servers: [], invalid: [] };
  for (const [name, value] of Object.entries(entries(raw))) {
    try {
      config.servers.push(parseMcpServer(name, value));
    } catch (error) {
      config.invalid.push({ name, error: error instanceof Error ? error.message : "Invalid" });
    }
  }
  return config;
}

/** Changes one entry and keeps the rest of the file as the user wrote it. */
export async function updateMcpServer(
  name: string,
  change: (current: Record<string, unknown> | null) => Record<string, unknown> | null,
): Promise<void> {
  const raw = await readRaw();
  const servers = { ...entries(raw) };
  const current = Object.hasOwn(servers, name) ? servers[name] : null;
  const next = change(current as Record<string, unknown> | null);
  if (next) servers[name] = next;
  else delete servers[name];
  const file = mcpConfigPath();
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}`;
  await writeFile(temporary, `${JSON.stringify({ ...raw, mcpServers: servers }, null, 2)}\n`, {
    mode: 0o600,
  });
  await chmod(temporary, 0o600);
  await rename(temporary, file);
}
