/** Finding text in a project, and reading long files in parts. */
import { prisma } from "@/lib/prisma";

const MAX_MATCHES = 80;
const MAX_LINE_CHARS = 200;
const MAX_READ_CHARS = 40_000;

/** Plain text, not a pattern: a pattern from a model can take forever to match. */
export function searchContent(
  files: { path: string; content: string }[],
  query: string,
): string {
  const wanted = query.toLowerCase();
  const found: string[] = [];
  let total = 0;
  for (const { path, content } of files) {
    content.split("\n").forEach((line, index) => {
      if (!line.toLowerCase().includes(wanted)) return;
      total += 1;
      if (found.length < MAX_MATCHES) {
        found.push(`${path}:${index + 1}: ${line.trim().slice(0, MAX_LINE_CHARS)}`);
      }
    });
  }
  if (total === 0) return "Nothing found";
  const rest = total - found.length;
  return found.join("\n") + (rest > 0 ? `\n…and ${rest} more. Search for something longer` : "");
}

export async function searchProjectFiles(
  projectId: string,
  query: string,
  folder = "",
): Promise<string> {
  const files = await prisma.file.findMany({
    where: { projectId, path: { startsWith: folder.replace(/^\.?\/+/, "") } },
    orderBy: { path: "asc" },
    select: { path: true, content: true },
  });
  return searchContent(files, query);
}

/** The whole file when it is short; otherwise a part, and how to get the next. */
export function readPart(content: string, fromLine = 1): string {
  if (fromLine === 1 && content.length <= MAX_READ_CHARS) return content;
  const lines = content.split("\n");
  if (fromLine > lines.length) return `Error: The file has ${lines.length} lines`;
  const shown: string[] = [];
  let left = MAX_READ_CHARS;
  for (const line of lines.slice(fromLine - 1)) {
    if (shown.length > 0 && left < line.length) break;
    shown.push(line.slice(0, MAX_READ_CHARS));
    left -= line.length + 1;
  }
  const last = fromLine + shown.length - 1;
  const note =
    last < lines.length
      ? `…(lines ${fromLine} to ${last} of ${lines.length}; read on with from_line ${last + 1})`
      : `(lines ${fromLine} to ${last}, the end)`;
  return `${shown.join("\n")}\n${note}`;
}
