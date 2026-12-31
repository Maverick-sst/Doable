import type { LLmMessage } from "@/src/shared/types";
import type { ChatResult } from "@/src/providers";
import { estimateUsageCost } from "@/src/providers/cost";
import { repairArguments } from "./arguments";
import {
  AgentTurnOutputError,
  type AgentToolHistoryEntry,
  type AgentTurnOutcome,
  type RunAgentTurnInput,
} from "./types";

/** A mis-shaped structured reply is retried, then reported as a failure. */
const MAX_STRUCTURED_ATTEMPTS = 3;

/** The same call with the same answer, in a row: say so, then give up. */
const REPEATS_TO_WARN = 3;
const REPEATS_TO_STOP = 6;
/** Replies without a tool call that get a reminder before the turn stops. */
const MAX_REMINDERS = 2;
const LAST_STEPS = 5;

const REMINDER =
  "Your last reply used no tool, so nothing happened. If the work is done, call " +
  "mark_complete. Otherwise go on with the next tool call.";

async function emitUsage(
  input: RunAgentTurnInput,
  response: ChatResult,
  latencyMs: number,
): Promise<void> {
  const cost = estimateUsageCost(response.usage);
  await input.onEvent?.({
    type: "model.usage",
    payload: {
      provider: response.provider,
      model: response.model,
      promptTokens: response.usage?.promptTokens ?? null,
      completionTokens: response.usage?.completionTokens ?? null,
      totalTokens: response.usage?.totalTokens ?? null,
      cachedPromptTokens: response.usage?.cachedPromptTokens ?? null,
      promptCacheSource:
        response.usage?.cachedPromptTokens !== undefined
          ? "provider"
          : "unsupported",
      latencyMs,
      usageSource: response.usage ? "provider" : "unavailable",
      estimatedCostUsd: cost.totalCostUsd,
      costSource: cost.configured ? "configured_flat_rate" : "unconfigured",
    },
  });
}

/**
 * Structured-output turn: model → schema validation → retry with the error,
 * bounded at three attempts. No tools, no partial success; the caller decides
 * what to persist once the output is valid.
 */
async function runStructuredTurn(
  input: RunAgentTurnInput,
  startedAt: number,
): Promise<AgentTurnOutcome> {
  if (!input.validateOutput) {
    throw new Error("structured_json turn requires a validateOutput adapter");
  }
  const now = input.now ?? Date.now;
  const messages: LLmMessage[] = [...input.messages];
  let failures = 0;

  while (failures < MAX_STRUCTURED_ATTEMPTS) {
    const callStarted = now();
    const response = await input.model.call({
      messages,
      tools: [],
      responseFormat: "json",
    });
    await emitUsage(input, response, now() - callStarted);

    const content = response.content ?? "";
    try {
      if (!content.trim()) throw new Error("LLM returned an empty response");
      const output = input.validateOutput(content);
      return {
        status: "completed",
        output,
        iterations: failures + 1,
        elapsedMs: now() - startedAt,
        toolHistory: [],
      };
    } catch (error) {
      failures++;
      if (failures >= MAX_STRUCTURED_ATTEMPTS) {
        throw new AgentTurnOutputError(
          "structured_json",
          MAX_STRUCTURED_ATTEMPTS,
          error instanceof Error ? error.message : String(error),
        );
      }
      // Show the model its own answer, so it corrects it rather than
      // starting over and introducing different mistakes.
      if (content.trim()) messages.push({ role: "assistant", content });
      messages.push({
        role: "user",
        content: `Your previous response was not valid JSON or did not match the required schema. Error: ${
          error instanceof Error ? error.message : String(error)
        }. Return ONLY the valid JSON object with no surrounding text.`,
      });
    }
  }

  // The loop either returns or throws; this guards future edits.
  throw new AgentTurnOutputError(
    "structured_json",
    MAX_STRUCTURED_ATTEMPTS,
    "no output",
  );
}

function parseToolArguments(raw: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function shortLog(content: string): string {
  return content.length > 100 ? `${content.substring(0, 100)}...` : content;
}

interface PendingToolCall {
  id: string;
  name: string;
  arguments: string;
}

/**
 * Calls in the last saved turn that have no result. The process died before
 * finishing them; the tool layer's idempotency key makes a repeat safe.
 */
function unansweredCalls(history: AgentToolHistoryEntry[]): PendingToolCall[] {
  const last = history.findLastIndex((entry) => entry.role === "assistant");
  const turn = history[last];
  if (!turn || turn.role !== "assistant") return [];
  const answered = new Set(
    history
      .slice(last + 1)
      .map((entry) => (entry.role === "tool" ? entry.tool_call_id : null)),
  );
  return ((turn.tool_calls ?? []) as {
    id: string;
    function: { name: string; arguments: string };
  }[])
    .filter((call) => !answered.has(call.id))
    .map((call) => ({ id: call.id, ...call.function }));
}

/** How often the newest call was made in a row with the same answer. */
function repeatsAtEnd(history: AgentToolHistoryEntry[]): number {
  const answers = new Map<string, string>();
  const steps: string[] = [];
  for (const entry of history) {
    if (entry.role === "tool") answers.set(entry.tool_call_id, entry.content);
  }
  for (const entry of history) {
    if (entry.role !== "assistant") continue;
    for (const call of (entry.tool_calls ?? []) as {
      id: string;
      function: { name: string; arguments: string };
    }[]) {
      const { name, arguments: args } = call.function;
      steps.push(JSON.stringify([name, args, answers.get(call.id) ?? null]));
    }
  }
  const last = steps.at(-1);
  const different = steps.findLastIndex((step) => step !== last);
  return steps.length - 1 - different;
}

/** Rebuilds the short step log from saved results. */
function scratchpadFrom(history: AgentToolHistoryEntry[]): string[] {
  const steps: string[] = [];
  const names = new Map<string, string>();
  let iteration = 0;
  for (const entry of history) {
    if (entry.role === "assistant") {
      iteration++;
      for (const call of (entry.tool_calls ?? []) as {
        id: string;
        function: { name: string };
      }[]) {
        names.set(call.id, call.function.name);
      }
    } else {
      const name = names.get(entry.tool_call_id) ?? "tool";
      steps.push(`[${iteration}]: ${name}() -> ${shortLog(entry.content)}`);
    }
  }
  return steps;
}

/**
 * Tool turn: model → tool authorization → execution → persistence hooks →
 * continue. The model only ever sees tools the configuration allows, and an
 * unlisted call is denied even if the model emits it anyway.
 */
async function runToolTurn(
  input: RunAgentTurnInput,
  now: () => number,
  startedAt: number,
): Promise<AgentTurnOutcome> {
  const maxIterations = Math.max(1, input.maxIterations ?? 1);
  const wallClockMs = input.wallClockMs ?? Number.POSITIVE_INFINITY;
  const eligible = new Set(input.config.toolPolicy.eligibleTools);
  const allowedTools = (input.tools ?? []).filter((tool) =>
    eligible.has(tool.function.name),
  );
  const toolHistory: AgentToolHistoryEntry[] = [
    ...(input.resumeFrom?.toolHistory ?? []),
  ];
  const scratchpad = scratchpadFrom(toolHistory);
  let iterations = input.resumeFrom?.iterations ?? 0;

  const settle = () => ({
    iterations,
    elapsedMs: now() - startedAt,
    toolHistory,
  });

  async function save(): Promise<void> {
    const start = toolHistory.findLastIndex(
      (entry) => entry.role === "assistant",
    );
    await input.saveTurn?.({
      iteration: iterations,
      entries: toolHistory.slice(start),
      elapsedMs: now() - startedAt,
    });
  }

  async function answer(call: PendingToolCall, content: string): Promise<void> {
    toolHistory.push({ role: "tool", content, tool_call_id: call.id });
    await save();
  }

  /** Runs the calls in order; true when one of them completed the turn. */
  async function runCalls(calls: PendingToolCall[]): Promise<boolean> {
    for (const toolCall of calls) {
      if (!eligible.has(toolCall.name)) {
        // Authorization is server-side: a model cannot widen its own policy.
        await input.onEvent?.({
          type: "tool.denied",
          payload: {
            tool: toolCall.name,
            iteration: iterations,
            reason: "not_eligible",
          },
        });
        await answer(
          toolCall,
          `Error: tool "${toolCall.name}" is not permitted for this agent`,
        );
        continue;
      }

      const args = parseToolArguments(toolCall.arguments);
      if (!args) {
        await answer(toolCall, "Error: tool arguments were not valid JSON");
        continue;
      }

      await input.onEvent?.({
        type: "tool.called",
        payload: { tool: toolCall.name, iteration: iterations },
      });

      if (!input.toolRunner) {
        throw new Error("tool_calls turn requires a toolRunner adapter");
      }
      const result = await input.toolRunner.execute({
        name: toolCall.name,
        arguments: repairArguments(
          args,
          allowedTools.find((tool) => tool.function.name === toolCall.name),
        ),
        iteration: iterations,
      });
      scratchpad.push(
        `[${iterations}]: ${toolCall.name}() -> ${shortLog(result.content)}`,
      );

      if (result.completesTurn) {
        // Left unsaved on purpose: after a crash here the call is still
        // unanswered, so the next attempt repeats it and completes.
        toolHistory.push({
          role: "tool",
          content: result.content,
          tool_call_id: toolCall.id,
        });
        return true;
      }
      await answer(toolCall, result.content);
    }
    return false;
  }

  const hold = async (): Promise<boolean> => (await input.shouldHold?.()) ?? false;

  if (await runCalls(unansweredCalls(toolHistory))) {
    return { status: "completed", output: null, ...settle() };
  }

  let reminders = 0;
  let reminded = false;

  /** At most one, the most pressing first. */
  function noticeFor(repeats: number): string | null {
    const left = maxIterations - iterations + 1;
    if (left <= LAST_STEPS && maxIterations > LAST_STEPS) {
      return (
        `You have ${left} step${left === 1 ? "" : "s"} left. Leave the project in a ` +
        "working state, then call mark_complete and say what is missing."
      );
    }
    if (repeats >= REPEATS_TO_WARN) {
      return (
        `You made the same call ${repeats} times and got the same answer. ` +
        "Repeating it will not help. Try something else."
      );
    }
    return reminded ? REMINDER : null;
  }

  while (iterations < maxIterations) {
    const repeats = repeatsAtEnd(toolHistory);
    if (repeats >= REPEATS_TO_STOP) {
      return { status: "incomplete", reason: "repeating", ...settle() };
    }
    if (now() - startedAt >= wallClockMs) {
      return { status: "incomplete", reason: "wall_clock", ...settle() };
    }
    if (await hold()) return { status: "held", ...settle() };
    iterations++;

    const messages = input.nextMessages
      ? await input.nextMessages({
          toolHistory,
          iteration: iterations,
          scratchpad,
          notice: noticeFor(repeats),
        })
      : input.messages;

    const callStarted = now();
    const response = await input.model.call({ messages, tools: allowedTools });
    await emitUsage(input, response, now() - callStarted);

    if (response.toolCalls.length === 0) {
      if (response.content) {
        toolHistory.push({ role: "assistant", content: response.content, tool_calls: [] });
      }
      // Not saved: a retry should ask again rather than replay the stop.
      if (reminders >= MAX_REMINDERS) return { status: "stopped", ...settle() };
      reminders++;
      reminded = true;
      continue;
    }
    reminded = false;

    toolHistory.push({
      role: "assistant",
      content: response.content,
      tool_calls: response.toolCalls.map((call) => ({
        id: call.id,
        type: "function" as const,
        function: { name: call.name, arguments: call.arguments },
      })),
    });

    await save();
    if (await hold()) return { status: "held", ...settle() };
    if (await runCalls(response.toolCalls)) {
      return { status: "completed", output: null, ...settle() };
    }
  }

  return { status: "incomplete", reason: "iterations", ...settle() };
}

/**
 * The single reusable agent turn. Callers supply adapters; the turn owns
 * output validation, tool authorization, iteration/wall-clock bounds, and the
 * continue/ask/finish decision. Trusted identity is never an input here — it
 * is injected by the adapters that execute model and tool calls.
 */
export async function runAgentTurn(
  input: RunAgentTurnInput,
): Promise<AgentTurnOutcome> {
  const now = input.now ?? Date.now;
  // Time spent before a crash still counts against the wall-clock budget.
  const startedAt = now() - (input.resumeFrom?.elapsedMs ?? 0);

  return input.mode === "structured_json"
    ? runStructuredTurn(input, startedAt)
    : runToolTurn(input, now, startedAt);
}
