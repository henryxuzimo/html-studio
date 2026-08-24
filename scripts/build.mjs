import { mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outputDirectory = path.join(pluginRoot, "server", "dist");
await mkdir(outputDirectory, { recursive: true });

await build({
  entryPoints: [path.join(pluginRoot, "server", "src", "index.mjs")],
  outfile: path.join(outputDirectory, "index.mjs"),
  bundle: true,
  platform: "node",
  target: "node20",
  format: "esm",
  sourcemap: true,
  legalComments: "none",
  banner: {
    js: 'import { createRequire as __htmlStudioCreateRequire } from "node:module"; const require = __htmlStudioCreateRequire(import.meta.url);',
  },
});
