import { describe, expect, test } from "bun:test";
import { applyEdit } from "@/src/runtime/files/edit";
import { readPart, searchContent } from "@/src/runtime/files/search";

const contentOf = (result: ReturnType<typeof applyEdit>): string =>
  "content" in result ? result.content : `ERROR ${result.error}`;

describe("editing a file", () => {
  test("writes dollar signs as they are", () => {
    // String.replace reads these as instructions and corrupts the code.
    const code = "const price = `$${amount}`; re.replace(x, \"$&$'$$\");";
    expect(contentOf(applyEdit("a OLD b", "OLD", code))).toBe(`a ${code} b`);
  });

  test("never guesses between several places", () => {
    const twice = "x = 1;\nx = 1;\n";
    expect(contentOf(applyEdit(twice, "x = 1;", "x = 2;"))).toContain("2 times");
    expect(contentOf(applyEdit(twice, "x = 1;", "x = 2;", true))).toBe("x = 2;\nx = 2;\n");
  });

  test("forgives indentation and moves the new code along", () => {
    const file = "class A {\n    run() {\n        go();\n    }\n}\n";
    const wanted = "run() {\n    go();\n}";
    const next = "run() {\n    stop();\n\n    go();\n}";
    expect(contentOf(applyEdit(file, wanted, next))).toBe(
      "class A {\n    run() {\n        stop();\n\n        go();\n    }\n}\n",
    );
  });

  test("forgives trailing space and Windows line ends, and keeps them", () => {
    expect(contentOf(applyEdit("a();  \r\nb();\r\nc();", "a();\nb();", "a();\nz();"))).toBe(
      "a();\r\nz();\r\nc();",
    );
  });

  test("does not match code that is nested differently", () => {
    const file = "if (a) {\n  b();\n}\n";
    expect(contentOf(applyEdit(file, "if (a) {\nb();\n}", "x"))).toContain("not in the file");
  });

  test("shows what is there when nothing fits", () => {
    const file = "one\nfunction add(a, b) {\n  return a + b;\n}\n";
    const result = contentOf(applyEdit(file, "function add(a, b) {\n  return b + a;\n}", "x"));
    expect(result).toContain("line 2");
    expect(result).toContain("return a + b;");
  });
});

test("search names the place and says when there is more", () => {
  const files = [
    { path: "a.ts", content: "one\n  const Total = 1;" },
    { path: "b.ts", content: Array(100).fill("total").join("\n") },
  ];
  const lines = searchContent(files, "total").split("\n");
  expect(lines[0]).toBe("a.ts:2: const Total = 1;");
  expect(lines.at(-1)).toContain("21 more");
  expect(searchContent(files, "(a+)+$")).toBe("Nothing found");
});

test("a long file is read in parts that join up", () => {
  const lines = Array.from({ length: 3_000 }, (_, i) => `line ${i + 1} ${"x".repeat(20)}`);
  const first = readPart(lines.join("\n"));
  const next = Number(/from_line (\d+)/.exec(first)?.[1]);
  expect(first).toContain(`line ${next - 1} `);
  expect(readPart(lines.join("\n"), next)).toContain(`line ${next} `);
  expect(readPart("short")).toBe("short");
  expect(readPart("short", 9)).toContain("Error: The file has 1 lines");
});
