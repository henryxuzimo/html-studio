import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { ProjectSession } from "../server/src/project-session.mjs";

const HTML_PATCH = `--- a/index.html
+++ b/index.html
@@ -1 +1 @@
-<h1>Old</h1>
+<h1>New</h1>
`;

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), "html-studio-session-"));
  const entry = path.join(root, "index.html");
  await writeFile(entry, "<h1>Old</h1>\n", "utf8");
  t.after(() => import("node:fs/promises").then(({ rm }) => rm(root, { recursive: true, force: true })));
  return { root, entry, session: new ProjectSession({ root, entry }) };
}

test("stagePatch previews a change without writing to disk", async (t) => {
  const { entry, session } = await fixture(t);

  const staged = await session.stagePatch(HTML_PATCH, "Update the hero title");

  assert.equal(await readFile(entry, "utf8"), "<h1>Old</h1>\n");
  assert.equal(await session.readText("index.html", { overlay: true }), "<h1>New</h1>\n");
  assert.deepEqual(staged.files, ["index.html"]);
  assert.equal(staged.summary, "Update the hero title");
  assert.equal(session.getChangeStatus().state, "pending");
});

test("rejectStagedChange leaves project files unchanged", async (t) => {
  const { entry, session } = await fixture(t);
  await session.stagePatch(HTML_PATCH, "Update title");

  session.rejectStagedChange();

  assert.equal(await readFile(entry, "utf8"), "<h1>Old</h1>\n");
  assert.equal(session.getChangeStatus().state, "idle");
});

test("a pending AI preview cannot be silently replaced by another patch", async (t) => {
  const { session } = await fixture(t);
  await session.stagePatch(HTML_PATCH, "First preview");

  await assert.rejects(session.stagePatch(HTML_PATCH, "Second preview"), /accept or reject/i);
  assert.equal(session.getChangeStatus().summary, "First preview");
});

test("acceptStagedChange writes the complete change and undo restores it", async (t) => {
  const { entry, session } = await fixture(t);
  await session.stagePatch(HTML_PATCH, "Update title");

  await session.acceptStagedChange();
  assert.equal(await readFile(entry, "utf8"), "<h1>New</h1>\n");

  await session.undo();
  assert.equal(await readFile(entry, "utf8"), "<h1>Old</h1>\n");
});

test("applyPatchDirect writes immediately and remains undoable", async (t) => {
  const { entry, session } = await fixture(t);

  const applied = await session.applyPatchDirect(HTML_PATCH, "Update title directly");

  assert.equal(applied.state, "applied");
  assert.equal(await readFile(entry, "utf8"), "<h1>New</h1>\n");
  assert.equal(session.getChangeStatus().state, "idle");
  await session.undo();
  assert.equal(await readFile(entry, "utf8"), "<h1>Old</h1>\n");
});

test("acceptStagedChange refuses to overwrite an external edit", async (t) => {
  const { entry, session } = await fixture(t);
  await session.stagePatch(HTML_PATCH, "Update title");
  await writeFile(entry, "<h1>Changed elsewhere</h1>\n", "utf8");

  await assert.rejects(session.acceptStagedChange(), /changed after the preview was created/i);

  assert.equal(await readFile(entry, "utf8"), "<h1>Changed elsewhere</h1>\n");
  assert.equal(session.getChangeStatus().state, "conflicted");
});

test("stagePatch applies changes across multiple project files", async (t) => {
  const { root, session } = await fixture(t);
  await writeFile(path.join(root, "styles.css"), "h1 { color: red; }\n", "utf8");
  const patch = `${HTML_PATCH}--- a/styles.css
+++ b/styles.css
@@ -1 +1 @@
-h1 { color: red; }
+h1 { color: purple; }
`;

  const staged = await session.stagePatch(patch, "Update title and color");

  assert.deepEqual(staged.files, ["index.html", "styles.css"]);
  assert.equal(await session.readText("styles.css", { overlay: true }), "h1 { color: purple; }\n");
});
