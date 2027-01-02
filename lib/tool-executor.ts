import { createHash } from "node:crypto";
import { NodeStatus, NodeType, Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "./prisma";
import { ContentSchema, PathSchema } from "@/src/shared/validations/file";
import {
  createProjectFile,
  deleteProjectFile,
  FileConflictError,
  FileNotFoundError,
  readProjectFile,
  updateProjectFile,
} from "@/src/runtime/files";
import { CRITERION_OUTCOMES } from "@/src/runtime/acceptance";
import { changeScopeViolation } from "@/src/runtime/workflows/hcr/change-run";
import { setupDoneNote, setupScopeViolation } from "@/src/runtime/workflows/hcr/setup-scope";
import { PROJECT_CHECKS, runProjectCheck } from "@/src/runtime/checks";
import { qaAct, qaOpen, qaRecord, uncheckedLabels } from "@/src/runtime/qa/session";
import {
  executeGitHubReadTool,
  isGitHubReadTool,
} from "@/src/runtime/github/tools";
import { applyEdit } from "@/src/runtime/files/edit";
import { readPart, searchProjectFiles } from "@/src/runtime/files/search";
import { callMcpTool, isMcpTool } from "@/src/runtime/mcp/tools";
import { loadSkill, SKILL_TOOL } from "@/src/runtime/skills";
import { FIND_TOOL, findTools } from "@/src/runtime/catalog";

const CreateFileArgs = z.object({
  path: PathSchema,
  content: ContentSchema,
});

const EditFileArgs = z.object({
  path: PathSchema,
  old_str: z.string().max(2_000_000),
  new_str: ContentSchema,
  replace_all: z.boolean().default(false),
});

const RunCheckArgs = z.object({ check: z.enum(PROJECT_CHECKS) });

const BrowserOpenArgs = z.object({
  path: z.string().min(1).max(2_000).startsWith("/"),
});

const BrowserActArgs = z.object({
  action: z.enum(["click", "fill", "select", "press"]),
  control: z.coerce.number().int().min(1).max(1_000),
  value: z.string().max(5_000).optional(),
});

const RecordResultArgs = z.object({
  criterion: z.string().min(2).max(10),
  outcome: z.enum(CRITERION_OUTCOMES),
  observed: z.string().trim().min(10).max(4_000),
});

const FindToolsArgs = z.object({ query: z.string().trim().min(2).max(200) });

const LoadSkillArgs = z.object({
  name: z.string().min(1).max(64),
  file: z.string().min(1).max(500).optional(),
});

const PathArgs = z.object({ path: PathSchema });

const ReadFileArgs = PathArgs.extend({
  from_line: z.coerce.number().int().min(1).default(1),
});

const SearchFilesArgs = z.object({
  query: z.string().trim().min(2).max(200),
  folder: z.string().max(500).optional(),
});

const MAX_SUMMARY_CHARS = 4000;
const MarkCompleteArgs = z.object({
  summary: z.string().min(1).max(MAX_SUMMARY_CHARS),
});

type ToolArgs = Record<string, unknown>;

function parseArgs<T extends z.ZodTypeAny>(
  schema: T,
  args: unknown,
): z.infer<T> | string {
  const parsed = schema.safeParse(args);
  if (!parsed.success) {
    return `Error: Invalid tool arguments: ${parsed.error.issues
      .map((issue) => issue.message)
      .join("; ")}`;
  }
  return parsed.data;
}

const MAX_STORED_RESULT_CHARS = 4000;
const MAX_SUBJECT_CHARS = 600;

/** Cuts between words, and shows that something is missing. */
function shorten(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const cut = text.slice(0, limit - 1);
  const space = cut.search(/\s\S*$/);
  return `${(space > 0 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/**
 * What a call is about, in words the user can be shown. Never file content:
 * only fields that name something, or a summary written for the user.
 */
export function toolCallSubject(toolName: string, args: ToolArgs): string | null {
  const text = (key: string): string =>
    typeof args[key] === "string" ? (args[key] as string).trim() : "";
  const subject = {
    create_file: text("path"),
    edit_file: text("path"),
    read_file: text("path"),
    delete_file: text("path"),
    search_files: text("query"),
    run_check: text("check"),
    browser_open: text("path"),
    browser_act: [text("action"), text("value")].filter(Boolean).join(" "),
    record_result: [text("criterion"), text("outcome")].filter(Boolean).join(" "),
    mark_complete: text("summary"),
    [SKILL_TOOL]: text("name"),
    [FIND_TOOL]: text("query"),
  }[toolName];
  // A summary is shown as the agent's answer, so it is kept whole.
  const limit = toolName === "mark_complete" ? MAX_SUMMARY_CHARS : MAX_SUBJECT_CHARS;
  return subject ? shorten(subject, limit) : null;
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
    .join(",")}}`;
}

/**
 * Stable key for one tool call.
 *
 * Derived from execution, node, turn, tool and argument hash, so an activity
 * retry that replays the same turn does not execute the tool twice.
 */
export function createToolCallKey(input: {
  executionId: string;
  nodeId: string;
  turn: number;
  toolName: string;
  args: unknown;
}): string {
  return createHash("sha256")
    .update(
      [
        input.executionId,
        input.nodeId,
        String(input.turn),
        input.toolName,
        stableStringify(input.args),
      ].join("|"),
    )
    .digest("hex");
}

export type ToolAudit = Record<string, string | number | boolean>;

export type ToolExecutionResult = {
  content: string;
  audit: ToolAudit;
};

function builtinResult(
  toolName: string,
  content: string,
): ToolExecutionResult {
  return {
    content,
    audit: {
      tool: toolName,
      status: content.startsWith("Error:") ? "error" : "ok",
      bytes: Buffer.byteLength(content, "utf8"),
    },
  };
}

export async function executeTool(
  toolName: string,
  args: ToolArgs,
  projectId: string,
  userId: string,
  executionId: string,
  nodeId: string,
  turn = 0,
): Promise<string> {
  const result = await executeToolWithAudit(
    toolName,
    args,
    projectId,
    userId,
    executionId,
    nodeId,
    turn,
  );
  return result.content;
}

export async function executeToolWithAudit(
  toolName: string,
  args: ToolArgs,
  projectId: string,
  userId: string,
  executionId: string,
  nodeId: string,
  turn = 0,
): Promise<ToolExecutionResult> {
  await validateProjectAccess(projectId, userId);

  const idempotencyKey = createToolCallKey({
    executionId,
    nodeId,
    turn,
    toolName,
    args,
  });

  const previous = await prisma.toolCall.findUnique({
    where: { idempotencyKey },
  });

  // What these return belongs to someone else: only its size is stored.
  const outsideTool = isGitHubReadTool(toolName) || isMcpTool(toolName);
  // Stored results are truncated, and these change nothing: run them again.
  const readOnly =
    isGitHubReadTool(toolName) ||
    toolName === "read_file" ||
    toolName === "search_files" ||
    toolName === "run_check" ||
    toolName === SKILL_TOOL ||
    toolName === FIND_TOOL;
  const replayedSuccess = previous?.status === "SUCCEEDED" && readOnly;

  if (previous?.status === "SUCCEEDED" && !readOnly) {
    return {
      content: outsideTool
        ? "This call already succeeded. Its answer was not kept."
        : (previous.result ?? ""),
      audit: { tool: toolName, status: "ok", replayed: true },
    };
  }

  if (!previous) {
    try {
      await prisma.toolCall.create({
        data: {
          executionId,
          nodeId,
          idempotencyKey,
          tool: toolName,
          subject: toolCallSubject(toolName, args),
          argumentsHash: createHash("sha256")
            .update(stableStringify(args))
            .digest("hex"),
          status: "STARTED",
        },
      });
    } catch (error) {
      if (
        !(
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === "P2002"
        )
      ) {
        throw error;
      }
    }
  }

  try {
    const result = await dispatchTool({
      toolName,
      args,
      projectId,
      userId,
      executionId,
      nodeId,
      idempotencyKey,
      cutOff: previous?.status === "STARTED",
    });

    const failed = result.audit.status === "error";
    const auditJson = JSON.stringify(result.audit);
    if (!replayedSuccess) {
      await prisma.toolCall.updateMany({
        where: { idempotencyKey },
        data: {
          status: failed ? "FAILED" : "SUCCEEDED",
          result: (outsideTool ? auditJson : result.content).slice(
            0,
            MAX_STORED_RESULT_CHARS,
          ),
          errorCode: failed
            ? typeof result.audit.errorCode === "string"
              ? result.audit.errorCode
              : "tool_error"
            : null,
          finishedAt: new Date(),
        },
      });
    }

    return result;
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    if (!replayedSuccess) {
      await prisma.toolCall.updateMany({
        where: { idempotencyKey },
        data: {
          status: "FAILED",
          errorCode: "exception",
          finishedAt: new Date(),
        },
      });
    }
    return builtinResult(
      toolName,
      `Error: Tool execution failed: ${message}`,
    );
  }
}

async function dispatchTool(input: {
  toolName: string;
  args: ToolArgs;
  projectId: string;
  userId: string;
  executionId: string;
  nodeId: string;
  idempotencyKey: string;
  /** An earlier attempt began this call and never reported back. */
  cutOff: boolean;
}): Promise<ToolExecutionResult> {
  const { toolName, args, projectId, userId, executionId, nodeId, idempotencyKey } =
    input;

  if (isGitHubReadTool(toolName)) {
    const result = await executeGitHubReadTool({
      toolName,
      args,
      projectId,
      userId,
    });
    return {
      content: result.content,
      audit: result.audit as ToolAudit,
    };
  }

  if (isMcpTool(toolName)) return callMcpTool(toolName, args, !input.cutOff);

  switch (toolName) {
    case FIND_TOOL: {
      const parsed = parseArgs(FindToolsArgs, args);
      if (typeof parsed === "string") return builtinResult(toolName, parsed);
      return builtinResult(toolName, await findTools(parsed.query));
    }
    case SKILL_TOOL: {
      const parsed = parseArgs(LoadSkillArgs, args);
      if (typeof parsed === "string") return builtinResult(toolName, parsed);
      return builtinResult(toolName, await loadSkill(parsed.name, parsed.file));
    }
    case "create_file": {
      const parsed = parseArgs(CreateFileArgs, args);
      if (typeof parsed === "string") return builtinResult(toolName, parsed);
      return builtinResult(
        toolName,
        (await setupScopeViolation(nodeId, parsed.path, parsed.content)) ??
          (await createFile(parsed.path, parsed.content, projectId, idempotencyKey)),
      );
    }
    case "edit_file": {
      const parsed = parseArgs(EditFileArgs, args);
      if (typeof parsed === "string") return builtinResult(toolName, parsed);
      return builtinResult(toolName, (await changeScopeViolation(executionId, projectId, parsed.path)) ??
          (await editFile(parsed, projectId, nodeId)));
    }
    case "read_file": {
      const parsed = parseArgs(ReadFileArgs, args);
      if (typeof parsed === "string") return builtinResult(toolName, parsed);
      return builtinResult(
        toolName,
        await readFile(parsed.path, projectId, parsed.from_line),
      );
    }
    case "search_files": {
      const parsed = parseArgs(SearchFilesArgs, args);
      if (typeof parsed === "string") return builtinResult(toolName, parsed);
      return builtinResult(
        toolName,
        await searchProjectFiles(projectId, parsed.query, parsed.folder),
      );
    }
    case "delete_file": {
      const parsed = parseArgs(PathArgs, args);
      if (typeof parsed === "string") return builtinResult(toolName, parsed);
      return builtinResult(toolName, (await changeScopeViolation(executionId, projectId, parsed.path)) ??
          (await deleteFile(parsed.path, projectId)));
    }
    case "run_check": {
      const parsed = parseArgs(RunCheckArgs, args);
      if (typeof parsed === "string") return builtinResult(toolName, parsed);
      const content = await runProjectCheck({
        projectId,
        runId: executionId,
        check: parsed.check,
      });
      const passed = content.startsWith(`${parsed.check}: PASSED`);
      const note = passed && parsed.check === "build" ? await setupDoneNote(nodeId) : "";
      const result = builtinResult(toolName, content + note);
      return {
        ...result,
        audit: {
          ...result.audit,
          check: parsed.check,
          passed,
        },
      };
    }
    case "browser_open": {
      const parsed = parseArgs(BrowserOpenArgs, args);
      if (typeof parsed === "string") return builtinResult(toolName, parsed);
      return builtinResult(toolName, await qaOpen(executionId, parsed.path));
    }
    case "browser_act": {
      const parsed = parseArgs(BrowserActArgs, args);
      if (typeof parsed === "string") return builtinResult(toolName, parsed);
      return builtinResult(toolName, await qaAct(executionId, parsed));
    }
    case "record_result": {
      const parsed = parseArgs(RecordResultArgs, args);
      if (typeof parsed === "string") return builtinResult(toolName, parsed);
      return builtinResult(toolName, await qaRecord(executionId, nodeId, parsed));
    }
    case "mark_complete": {
      const parsed = parseArgs(MarkCompleteArgs, args);
      if (typeof parsed === "string") return builtinResult(toolName, parsed);
      return builtinResult(
        toolName,
        await markComplete(parsed.summary, projectId, executionId, nodeId),
      );
    }
    default:
      return builtinResult(toolName, `Error: Invalid tool name: ${toolName}`);
  }
}

async function validateProjectAccess(
  projectId: string,
  userId: string,
): Promise<void> {
  const project = await prisma.project.count({
    where: { id: projectId, userId },
  });
  if (project === 0) {
    throw new Error("Project not found or access denied");
  }
}

async function createFile(
  path: string,
  content: string,
  projectId: string,
  toolCallKey: string,
): Promise<string> {
  try {
    const file = await createProjectFile({
      projectId,
      path,
      content,
      toolCallKey,
    });
    return `File created successfully with id: ${file.id} and path: ${file.path}`;
  } catch (error) {
    if (error instanceof FileConflictError) {
      return `Error: ${error.message}. Use edit_file or read_file.`;
    }
    throw error;
  }
}

async function editFile(
  args: z.infer<typeof EditFileArgs>,
  projectId: string,
  nodeId: string,
): Promise<string> {
  const { path, old_str, new_str, replace_all } = args;
  let existing;
  try {
    existing = await readProjectFile({ projectId, path });
  } catch (error) {
    if (error instanceof FileNotFoundError) {
      return `Error: File not found at path: ${path}`;
    }
    throw error;
  }

  let newContent = existing.content;
  if (!old_str) {
    newContent = new_str;
  } else {
    const edited = applyEdit(existing.content, old_str, new_str, replace_all);
    if ("error" in edited) return `Error: ${edited.error}`;
    newContent = edited.content;
  }

  const violation = await setupScopeViolation(nodeId, path, newContent);
  if (violation) return violation;
  const updated = await updateProjectFile({ projectId, path, content: newContent });
  return `File updated successfully at path: ${updated.path}`;
}

async function readFile(
  path: string,
  projectId: string,
  fromLine: number,
): Promise<string> {
  try {
    const file = await readProjectFile({ projectId, path });
    return readPart(file.content, fromLine);
  } catch (error) {
    if (error instanceof FileNotFoundError) {
      return `Error: File not found at path: ${path}`;
    }
    throw error;
  }
}

async function deleteFile(path: string, projectId: string): Promise<string> {
  try {
    await deleteProjectFile({ projectId, path });
    return `File at path ${path} deleted successfully.`;
  } catch (error) {
    if (error instanceof FileNotFoundError) {
      return `Error: File not found at path: ${path}`;
    }
    throw error;
  }
}

async function markComplete(
  summary: string,
  projectId: string,
  executionId: string,
  nodeId: string,
): Promise<string> {
  const { type } = await prisma.node.findUniqueOrThrow({
    where: { id: nodeId },
    select: { type: true },
  });
  if (type === NodeType.QA) {
    const unchecked = await uncheckedLabels(projectId);
    if (unchecked.length > 0) {
      return `Error: record a result for ${unchecked.join(", ")} first`;
    }
  }
  // The summary describes what was built, not the last check or fix.
  if (type !== NodeType.QA && type !== NodeType.REPAIR) {
    await prisma.projectMemory.update({
      where: { projectId },
      data: { summary },
    });
  }

  const changed = await prisma.node.updateMany({
    where: { id: nodeId, status: { not: NodeStatus.COMPLETED } },
    data: { status: NodeStatus.COMPLETED, finishedAt: new Date() },
  });

  if (changed.count > 0) {
    await prisma.runtimeEvent.create({
      data: {
        executionId,
        nodeId,
        type: "node.completed",
        payload: { nodeId, summary },
      },
    });
  }

  return "Work marked complete with summary.";
}