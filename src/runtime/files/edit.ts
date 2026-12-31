/**
 * Replacing a piece of a file with what an agent wrote. Agents copy code from
 * memory, so spacing is often slightly off. Each step is a little more lenient,
 * and every step wants exactly one place: guessing would damage the file.
 */

export type EditResult = { content: string } | { error: string };

interface Match {
  start: number;
  end: number;
  text: string;
}

interface Line {
  start: number;
  /** Without the line break. */
  end: number;
  text: string;
}

function linesOf(content: string): Line[] {
  const lines: Line[] = [];
  let start = 0;
  for (const text of content.split("\n")) {
    const clean = text.endsWith("\r") ? text.slice(0, -1) : text;
    lines.push({ start, end: start + clean.length, text: clean });
    start += text.length + 1;
  }
  return lines;
}

const indentOf = (line: string): string => /^[ \t]*/.exec(line)?.[0] ?? "";

/** The indentation every line with text has in common. */
function commonIndent(lines: string[]): string {
  const indents = lines.filter((line) => line.trim()).map(indentOf);
  return indents.reduce((common, indent) => {
    let length = 0;
    while (length < common.length && common[length] === indent[length]) length += 1;
    return common.slice(0, length);
  }, indents[0] ?? "");
}

const dedent = (lines: string[], indent: string): string[] =>
  lines.map((line) => (line.trim() ? line.slice(indent.length).trimEnd() : ""));

function exact(content: string, wanted: string, replacement: string): Match[] {
  const matches: Match[] = [];
  let at = content.indexOf(wanted);
  while (at !== -1) {
    matches.push({ start: at, end: at + wanted.length, text: replacement });
    at = content.indexOf(wanted, at + wanted.length);
  }
  return matches;
}

/** Whole lines that are the same apart from trailing space and indentation. */
function byLines(content: string, wanted: string, replacement: string): Match[] {
  const trim = (text: string): string[] => text.replace(/^\r?\n|\r?\n$/g, "").split(/\r?\n/);
  const want = trim(wanted);
  const wantIndent = commonIndent(want);
  const key = dedent(want, wantIndent).join("\n");
  if (!key.trim()) return [];
  const lines = linesOf(content);
  const matches: Match[] = [];
  for (let i = 0; i + want.length <= lines.length; i += 1) {
    const window = lines.slice(i, i + want.length);
    const texts = window.map((line) => line.text);
    const indent = commonIndent(texts);
    if (dedent(texts, indent).join("\n") !== key) continue;
    matches.push({
      start: window[0].start,
      end: window[window.length - 1].end,
      text: trim(replacement)
        .map((line) => {
          if (!line.trim()) return "";
          // Moves the new code by as much as the old code was off.
          return line.startsWith(wantIndent) ? indent + line.slice(wantIndent.length) : line;
        })
        .join(content.includes("\r\n") ? "\r\n" : "\n"),
    });
    i += want.length - 1;
  }
  return matches;
}

const HINT_LINES = 3;

/** Where the text probably was meant to be, so that the next try can be exact. */
function nearest(content: string, wanted: string): string {
  const first = wanted.split("\n").map((line) => line.trim()).find((line) => line.length > 3);
  if (!first) return "";
  const lines = content.split("\n");
  const at = lines.findIndex((line) => line.includes(first));
  if (at === -1) return "";
  const shown = lines.slice(at, at + Math.max(HINT_LINES, wanted.split("\n").length));
  return ` Around line ${at + 1} the file has:\n${shown.join("\n").slice(0, 1_500)}`;
}

export function applyEdit(
  content: string,
  wanted: string,
  replacement: string,
  everywhere = false,
): EditResult {
  if (wanted === replacement) return { error: "old_str and new_str are the same" };
  for (const find of [exact, byLines]) {
    const matches = find(content, wanted, replacement);
    if (matches.length === 0) continue;
    if (matches.length > 1 && !everywhere) {
      return {
        error:
          `old_str is in the file ${matches.length} times. ` +
          "Add lines around it to name one place, or set replace_all",
      };
    }
    // From the end, so that earlier positions stay right.
    return {
      content: matches.reduceRight(
        (text, match) => text.slice(0, match.start) + match.text + text.slice(match.end),
        content,
      ),
    };
  }
  return { error: `old_str is not in the file.${nearest(content, wanted)}` };
}
