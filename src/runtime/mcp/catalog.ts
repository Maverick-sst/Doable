/** Public MCP servers that work without an account, for one click. */
export interface McpPreset {
  id: string;
  label: string;
  about: string;
  url: string;
  /** Tools that only read, although the server does not say so. */
  allow?: string[];
}

export const MCP_PRESETS: McpPreset[] = [
  {
    id: "context7",
    label: "Context7",
    about: "Current docs for thousands of libraries",
    url: "https://mcp.context7.com/mcp",
  },
  {
    id: "exa",
    label: "Exa",
    about: "Search the web and read pages",
    url: "https://mcp.exa.ai/mcp",
  },
  {
    id: "deepwiki",
    label: "DeepWiki",
    about: "Ask about any public GitHub repository",
    url: "https://mcp.deepwiki.com/mcp",
    allow: ["ask_wiki_question", "read_wiki_contents", "read_wiki_structure"],
  },
  {
    id: "cloudflare-docs",
    label: "Cloudflare",
    about: "Cloudflare's developer docs",
    url: "https://docs.mcp.cloudflare.com/mcp",
  },
  {
    id: "aws-docs",
    label: "AWS",
    about: "AWS docs and regional availability",
    url: "https://knowledge-mcp.global.api.aws",
  },
  {
    id: "microsoft-learn",
    label: "Microsoft Learn",
    about: "Docs and samples for Azure and .NET",
    url: "https://learn.microsoft.com/api/mcp",
  },
];
