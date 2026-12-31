import { NextResponse } from "next/server";
import { z } from "zod";
import { requireDbUser } from "@/lib/auth-user";
import { getAuthMode } from "@/src/auth";
import { mcpConfigPath, parseMcpServer, updateMcpServer } from "@/src/runtime/mcp/config";
import { MCP_PRESETS } from "@/src/runtime/mcp/catalog";
import { mcpServerStatus } from "@/src/runtime/mcp/tools";

const Name = z.string().min(1).max(24);
/**
 * Only addresses. A server that is a command would let anything that reaches
 * this page run programs, so those are added in the file itself.
 */
const AddSchema = z.object({
  name: Name,
  url: z.url({ protocol: /^https?$/ }),
  token: z.string().trim().max(4_000).optional(),
});
const PresetSchema = z.object({ preset: z.enum(MCP_PRESETS.map((item) => item.id)) });
const ToggleSchema = z.object({ name: Name, disabled: z.boolean() });
const RemoveSchema = z.object({ name: Name });

async function handle<T>(
  schema: z.ZodType<T> | null,
  request: Request | null,
  act: (body: T) => Promise<void>,
): Promise<Response> {
  const { error } = await requireDbUser();
  if (error) return error;
  if (getAuthMode() !== "local") {
    return NextResponse.json({ error: "Only available in local mode" }, { status: 403 });
  }
  if (schema && request) {
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: "Check the name and address" }, { status: 400 });
    }
    try {
      await act(parsed.data);
    } catch (cause) {
      const message = cause instanceof SyntaxError ? "mcp.json is not valid JSON" : null;
      return NextResponse.json(
        { error: message ?? (cause instanceof Error ? cause.message : "Not saved") },
        { status: 400 },
      );
    }
  }
  return NextResponse.json({
    file: mcpConfigPath(),
    servers: await mcpServerStatus(),
    presets: MCP_PRESETS.map(({ id, label, about }) => ({ id, label, about })),
  });
}

export async function GET() {
  return handle(null, null, async () => undefined);
}

export async function POST(request: Request) {
  return handle(z.union([PresetSchema, AddSchema]), request, async (body) => {
    const preset = "preset" in body && MCP_PRESETS.find((item) => item.id === body.preset);
    if (preset) {
      const { id, url, allow } = preset;
      return updateMcpServer(id, (current) => current ?? { url, ...(allow ? { allow } : {}) });
    }
    const { name, url, token } = body as z.infer<typeof AddSchema>;
    const server = {
      url,
      ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {}),
    };
    parseMcpServer(name, server);
    await updateMcpServer(name, (current) => {
      if (current) throw new Error("There is already a server with this name");
      return server;
    });
  });
}

export async function PATCH(request: Request) {
  return handle(ToggleSchema, request, ({ name, disabled }) =>
    updateMcpServer(name, (current) => {
      if (!current) throw new Error("There is no server with this name");
      return { ...current, disabled };
    }),
  );
}

export async function DELETE(request: Request) {
  return handle(RemoveSchema, request, ({ name }) => updateMcpServer(name, () => null));
}
