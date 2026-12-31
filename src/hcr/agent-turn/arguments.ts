import type { ToolDefinition } from "@/src/providers";

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function fix(value: unknown, type: unknown): unknown {
  if (typeof value === "string") {
    const text = value.trim();
    if (type === "boolean" && /^(true|false)$/i.test(text)) return text.toLowerCase() === "true";
    if ((type === "integer" || type === "number") && text !== "" && Number.isFinite(Number(text))) {
      return Number(text);
    }
    if (type === "object" || type === "array") {
      try {
        const parsed: unknown = JSON.parse(text);
        if (type === "array" ? Array.isArray(parsed) : isObject(parsed)) return parsed;
      } catch {
        // Not JSON: the tool explains what it wants.
      }
    }
  }
  if (type === "array" && !Array.isArray(value) && value !== null) return [value];
  return value;
}

/**
 * Smaller models send "true" for true, or null for something left out. Only
 * what the tool's own description settles is changed; the tool still checks it.
 */
export function repairArguments(args: Json, tool: ToolDefinition | undefined): Json {
  const { properties, required } = (tool?.function.parameters ?? {}) as {
    properties?: Record<string, { type?: unknown }>;
    required?: string[];
  };
  if (!properties) return args;
  return Object.fromEntries(
    Object.entries(args)
      .filter(([key, value]) => value !== null || required?.includes(key))
      .map(([key, value]) => [key, fix(value, properties[key]?.type)]),
  );
}
