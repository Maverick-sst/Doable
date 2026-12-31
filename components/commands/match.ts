/** Something the chat box can do when the user types "/". */
export interface Command {
  name: string;
  hint: string;
  aliases?: string[];
  /** Skills are part of the message, so choosing one only writes its name. */
  skill?: boolean;
  run?: () => void;
  /** Runs with the words after the name, as in "/rename My app". */
  withText?: (text: string) => void;
}

function rank(query: string, command: Command): number {
  const aliases = command.aliases ?? [];
  if (command.name === query) return 0;
  if (aliases.includes(query)) return 1;
  if (command.name.startsWith(query)) return 2;
  if (aliases.some((alias) => alias.startsWith(query))) return 3;
  if (command.name.includes(query)) return 4;
  if (command.hint.toLowerCase().includes(query)) return 5;
  return -1;
}

/** Commands for what is typed after "/", best first; null when it is a message. */
export function matchCommands(text: string, commands: Command[]): Command[] | null {
  const query = /^\/(\S*)$/.exec(text)?.[1].toLowerCase();
  if (query === undefined) return null;
  return commands
    .map((command) => ({ command, score: rank(query, command) }))
    .filter((item) => item.score >= 0)
    .sort((a, b) => a.score - b.score)
    .map((item) => item.command);
}

/** The command and its words, when a finished text is one that takes words. */
export function commandWithText(
  text: string,
  commands: Command[],
): { command: Command; text: string } | null {
  const [, name, rest] = /^\/(\S+)\s+([\s\S]+)$/.exec(text.trim()) ?? [];
  const command = commands.find(
    (item) => item.withText && (item.name === name || item.aliases?.includes(name)),
  );
  return command ? { command, text: rest.trim() } : null;
}
