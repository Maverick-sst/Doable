import { expect, test } from "bun:test";
import { commandWithText, matchCommands, type Command } from "@/components/commands/match";

const commands: Command[] = [
  { name: "compact", hint: "Shorten the conversation", run: () => undefined },
  { name: "code", hint: "Show the files", aliases: ["files"], run: () => undefined },
  { name: "plugins", hint: "Connect tools", aliases: ["mcp"], run: () => undefined },
  { name: "rename", hint: "Give it a new name", withText: () => undefined },
  { name: "house-style", hint: "How pages look", skill: true },
];
const names = (text: string): string[] | undefined =>
  matchCommands(text, commands)?.map((command) => command.name);

test("the menu opens on a slash at the start and closes after the first word", () => {
  expect(names("/")).toHaveLength(commands.length);
  expect(matchCommands("hello /co", commands)).toBeNull();
  expect(matchCommands("/house-style make it calm", commands)).toBeNull();
});

test("exact names and aliases come before parts of words", () => {
  expect(names("/co")?.slice(0, 2)).toEqual(["compact", "code"]);
  expect(names("/mcp")?.[0]).toBe("plugins");
  expect(names("/files")?.[0]).toBe("code");
  expect(names("/style")?.[0]).toBe("house-style");
  expect(names("/nothing-like-it")).toEqual([]);
});

test("only commands that take words run with them; a skill stays a message", () => {
  expect(commandWithText("/rename  My app ", commands)?.text).toBe("My app");
  expect(commandWithText("/rename", commands)).toBeNull();
  expect(commandWithText("/house-style make it calm", commands)).toBeNull();
});
