import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  resolveInsideRoot,
  resolveProject,
} from "../server/src/path-policy.mjs";

test("resolveProject accepts an entry below a root containing spaces and Chinese characters", async (t) => {
  const sandbox = await mkdtemp(path.join(os.tmpdir(), "html-studio-path-"));
  t.after(() => import("node:fs/promises").then(({ rm }) => rm(sandbox, { recursive: true, force: true })));

  const root = path.join(sandbox, "页面 项目");
  const entry = path.join(root, "pages", "首页.html");
  await mkdir(path.dirname(entry), { recursive: true });
  await writeFile(entry, "<!doctype html><title>首页</title>", "utf8");

  const project = await resolveProject(entry, root);

  assert.equal(project.root, await import("node:fs/promises").then(({ realpath }) => realpath(root)));
  assert.equal(project.entry, await import("node:fs/promises").then(({ realpath }) => realpath(entry)));
  assert.equal(project.relativeEntry, path.join("pages", "首页.html"));
});

test("resolveInsideRoot rejects a sibling whose name only shares the root prefix", async (t) => {
  const sandbox = await mkdtemp(path.join(os.tmpdir(), "html-studio-prefix-"));
  t.after(() => import("node:fs/promises").then(({ rm }) => rm(sandbox, { recursive: true, force: true })));

  const root = path.join(sandbox, "site");
  const sibling = path.join(sandbox, "site-other", "index.html");
  await mkdir(root, { recursive: true });
  await mkdir(path.dirname(sibling), { recursive: true });
  await writeFile(sibling, "outside", "utf8");

  await assert.rejects(
    resolveInsideRoot(root, sibling),
    /outside the project root/i,
  );
});

test("resolveInsideRoot resolves a relative project path", async (t) => {
  const sandbox = await mkdtemp(path.join(os.tmpdir(), "html-studio-relative-"));
  t.after(() => import("node:fs/promises").then(({ rm }) => rm(sandbox, { recursive: true, force: true })));

  const target = path.join(sandbox, "assets", "hero.png");
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, "image", "utf8");

  assert.equal(await resolveInsideRoot(sandbox, "assets/hero.png"), target);
});
