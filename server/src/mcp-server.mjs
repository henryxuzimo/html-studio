import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { HtmlStudioService } from "./http-service.mjs";

function toolResult(data) {
  return {
    content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
    structuredContent: data,
  };
}

export function createHtmlStudioMcp({ webRoot }) {
  const service = new HtmlStudioService({ webRoot });
  const server = new McpServer(
    { name: "html-studio", version: "0.1.0" },
    {
      instructions:
        "Open local HTML projects in Codex's in-app Browser. Apply natural-language AI changes directly to project source with apply_patch; every applied patch is added to the browser Undo history. Use browser selection only when the user refers to the selected element.",
    },
  );

  server.registerTool(
    "open_html_project",
    {
      title: "Open HTML project",
      description: "Start or reuse a visual editing session for a local HTML entry file and return the secure localhost editor URL.",
      inputSchema: {
        entryPath: z.string().min(1).describe("Absolute path to the .html or .htm entry file"),
        projectRoot: z.string().min(1).optional().describe("Absolute project root; defaults to the entry file directory"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (input) => toolResult(await service.openHtmlProject(input)),
  );

  server.registerTool(
    "get_editor_context",
    {
      title: "Get editor context",
      description: "Read the active page source and optional selected element. Selection is contextual and should only constrain edits when the user refers to it.",
      inputSchema: {
        sessionId: z.string().uuid(),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async ({ sessionId }) => toolResult(await service.getEditorContext(sessionId)),
  );

  server.registerTool(
    "apply_patch",
    {
      title: "Apply HTML project patch",
      description: "Write a unified diff directly to the HTML project and add the complete change to the browser's Undo history.",
      inputSchema: {
        sessionId: z.string().uuid(),
        patch: z.string().min(1).describe("Unified diff with paths relative to the project root"),
        summary: z.string().min(1).max(500),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async ({ sessionId, patch, summary }) => {
      const record = service.getSessionRecord(sessionId);
      return toolResult(await record.session.applyPatchDirect(patch, summary));
    },
  );

  server.registerTool(
    "close_html_project",
    {
      title: "Close HTML project",
      description: "Close an HTML Studio editing session and release its transient state.",
      inputSchema: { sessionId: z.string().uuid() },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async ({ sessionId }) => toolResult(service.closeHtmlProject(sessionId)),
  );

  return { server, service };
}
