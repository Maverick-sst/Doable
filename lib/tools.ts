/**
 * Model-facing tool contracts. Project identity is never supplied by the
 * model; the server injects it into the execution seam.
 */
export const tools = [
  {
    type: "function",
    function: {
      name: "create_file",
      description: "Create a new file. Use only when the file does not exist.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          path: {
            type: "string",
            description: "File path relative to the project root",
          },
          content: { type: "string", description: "Full content of the new file" },
        },
        required: ["path", "content"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "edit_file",
      description:
        "Replace one piece of an existing file. Copy old_str from the file with enough lines to " +
        "name one place. Leave old_str empty only to rewrite the whole file.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          path: { type: "string" },
          old_str: {
            type: "string",
            description: "Exact text to replace (empty for full overwrite)",
          },
          new_str: {
            type: "string",
            description: "Replacement text or entire new file content",
          },
          replace_all: {
            type: "boolean",
            description: "Replace every place old_str occurs, such as for a rename",
          },
        },
        required: ["path", "old_str", "new_str"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_file",
      description:
        "Read a file before editing it. A very long file comes in parts and says how to go on.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          path: { type: "string" },
          from_line: { type: "integer", description: "Line to start at, 1 by default" },
        },
        required: ["path"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_files",
      description:
        "Find text in the project's files. Gives the file, line number and line. " +
        "Upper and lower case are the same, and it is plain text, not a pattern.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          query: { type: "string" },
          folder: { type: "string", description: "Only files in this folder, such as src/lib" },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "delete_file",
      description: "Delete a file that is no longer needed.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: { path: { type: "string" } },
        required: ["path"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "run_check",
      description:
        "Run the project's own install, build or test script in a sandbox and get its output. " +
        "Dependencies are installed automatically before build and test.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          check: { type: "string", enum: ["install", "build", "test"] },
        },
        required: ["check"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "browser_open",
      description: "Open a path of the running app and describe the page.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          path: { type: "string", description: 'Path in the app, such as "/"' },
        },
        required: ["path"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "browser_act",
      description:
        "Use one numbered control on the current page, then describe the page again.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          action: { type: "string", enum: ["click", "fill", "select", "press"] },
          control: {
            type: "integer",
            description: "Number of the control in the latest page description",
          },
          value: {
            type: "string",
            description:
              "Text to fill, option label to select, or key to press, such as Enter",
          },
        },
        required: ["action", "control"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "record_result",
      description: "Store the result for one acceptance criterion.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          criterion: { type: "string", description: "Criterion id, such as C1" },
          outcome: { type: "string", enum: ["pass", "fail", "cannot_check"] },
          observed: {
            type: "string",
            description: "What you did, what you expected and what happened",
          },
        },
        required: ["criterion", "outcome", "observed"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "mark_complete",
      description:
        "Call ONLY when the assigned work is fully complete and the project is runnable.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          summary: {
            type: "string",
            description: "Short summary of what was built",
          },
        },
        required: ["summary"],
      },
    },
  },
] as const;
