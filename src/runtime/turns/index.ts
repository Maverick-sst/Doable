import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import type {
  AgentToolHistoryEntry,
  AgentTurnProgress,
} from "@/src/hcr/agent-turn";

/** Postgres JSON cannot hold NUL, which tool output may legitimately contain. */
function toJson(entries: AgentToolHistoryEntry[]): Prisma.InputJsonValue {
  return JSON.parse(
    JSON.stringify(entries).replaceAll("\\u0000", ""),
  ) as Prisma.InputJsonValue;
}

/** Progress an earlier activity attempt saved for this node, or null. */
export async function loadTurnProgress(
  nodeId: string,
): Promise<AgentTurnProgress | null> {
  const turns = await prisma.nodeTurn.findMany({
    where: { nodeId },
    orderBy: { iteration: "asc" },
  });
  const last = turns.at(-1);
  if (!last) return null;
  return {
    iterations: last.iteration,
    elapsedMs: last.elapsedMs,
    toolHistory: turns.flatMap(
      (turn) => turn.entries as unknown as AgentToolHistoryEntry[],
    ),
  };
}

export async function saveTurn(
  nodeId: string,
  turn: { iteration: number; entries: AgentToolHistoryEntry[]; elapsedMs: number },
): Promise<void> {
  const data = {
    entries: toJson(turn.entries),
    elapsedMs: Math.round(turn.elapsedMs),
  };
  await prisma.nodeTurn.upsert({
    where: { nodeId_iteration: { nodeId, iteration: turn.iteration } },
    create: { nodeId, iteration: turn.iteration, ...data },
    update: data,
  });
}

/** Turns only serve recovery; a settled node no longer needs them. */
export async function clearTurns(nodeId: string): Promise<void> {
  await prisma.nodeTurn.deleteMany({ where: { nodeId } });
}
