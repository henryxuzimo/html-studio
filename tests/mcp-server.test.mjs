import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { createHtmlStudioMcp } from "../server/src/mcp-server.mjs";

async function mcpFixture(t) {
  const sandbox = await mkdtemp(path.join(os.tmpdir(), "html-studio-mcp-"));
  const webRoot = path.join(sandbox, "web");
  const projectRoot = path.join(sandbox, "project");
  const entry = path.join(projectRoot, "index.html");
  await mkdir(webRoot, { recursive: true });
  await mkdir(projectRoot, { recursive: true });
  await writeFile(path.join(webRoot, "index.html"), "<!doctype html><title>HTML Studio</title>", "utf8");
  await writeFile(entry, "<h1>Hello</h1>\n", "utf8");

  const { server, service } = createHtmlStudioMcp({ webRoot });
  const client = new Client({ name: "html-studio-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  t.after(async () => {
    await client.close();
    await server.close();
    await service.stop();
    await import("node:fs/promises").then(({ rm }) => rm(sandbox, { recursive: true, force: true }));
  });
  return { client, projectRoot, entry };
}

test("MCP exposes a direct undoable patch tool without staged-review tools", async (t) => {
  const { client } = await mcpFixture(t);

  const tools = await client.listTools();
  const names = tools.tools.map((tool) => tool.name).sort();

  assert.deepEqual(names, [
    "apply_patch",
    "close_html_project",
    "get_editor_context",
    "open_html_project",
  ]);
});

test("MCP opens a project and returns source context for Codex", async (t) => {
  const { client, projectRoot, entry } = await mcpFixture(t);

  const opened = await client.callTool({
    name: "open_html_project",
    arguments: { entryPath: entry, projectRoot },
  });
  const sessionId = opened.structuredContent.sessionId;
  const context = await client.callTool({
    name: "get_editor_context",
    arguments: { sessionId },
  });

  assert.match(opened.structuredContent.url, /^http:\/\/localhost:\d+\/\?session=/);
  assert.equal(context.structuredContent.entry, "index.html");
  assert.equal(context.structuredContent.selection, null);
  assert.equal(context.structuredContent.source, "<h1>Hello</h1>\n");
});

test("MCP applies an AI patch immediately and the browser session can undo it", async (t) => {
  const { client, projectRoot, entry } = await mcpFixture(t);
  const opened = await client.callTool({
    name: "open_html_project",
    arguments: { entryPath: entry, projectRoot },
  });
  const sessionId = opened.structuredContent.sessionId;
  const patch = "--- a/index.html\n+++ b/index.html\n@@ -1 +1 @@\n-<h1>Hello</h1>\n+<h1>Hello together</h1>\n";

  const applied = await client.callTool({
    name: "apply_patch",
    arguments: { sessionId, patch, summary: "Update heading" },
  });
  assert.equal(applied.structuredContent.state, "applied");
  assert.equal(await import("node:fs/promises").then(({ readFile }) => readFile(entry, "utf8")), "<h1>Hello together</h1>\n");
});
