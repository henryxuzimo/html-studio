import path from "node:path";
import { fileURLToPath } from "node:url";

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { createHtmlStudioMcp } from "./mcp-server.mjs";

const currentDirectory = path.dirname(fileURLToPath(import.meta.url));
const pluginRoot = path.resolve(currentDirectory, "../..");
const { server, service } = createHtmlStudioMcp({ webRoot: path.join(pluginRoot, "web") });
const transport = new StdioServerTransport();

async function shutdown() {
  await service.stop().catch(() => {});
  await server.close().catch(() => {});
}

process.once("SIGINT", () => shutdown().finally(() => process.exit(0)));
process.once("SIGTERM", () => shutdown().finally(() => process.exit(0)));

await server.connect(transport);
