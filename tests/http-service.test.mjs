import assert from "node:assert/strict";
import { access, mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { HtmlStudioService } from "../server/src/http-service.mjs";

async function serviceFixture(t) {
  const sandbox = await mkdtemp(path.join(os.tmpdir(), "html-studio-http-"));
  const projectRoot = path.join(sandbox, "页面 项目");
  const entry = path.join(projectRoot, "index.html");
  const webRoot = path.join(sandbox, "web");
  await mkdir(projectRoot, { recursive: true });
  await mkdir(webRoot, { recursive: true });
  await writeFile(entry, '<!doctype html><html><body><h1>Hello</h1><p>AI affects <span class="nowrap">products</span>.</p><img src="old.png" alt="Old"></body></html>', "utf8");
  await writeFile(path.join(projectRoot, "styles.css"), "h1 { color: rebeccapurple; }", "utf8");
  await writeFile(path.join(webRoot, "index.html"), "<!doctype html><title>HTML Studio</title><main>HTML Studio shell</main>", "utf8");

  const service = new HtmlStudioService({ webRoot });
  await service.start();
  t.after(async () => {
    await service.stop();
    await import("node:fs/promises").then(({ rm }) => rm(sandbox, { recursive: true, force: true }));
  });

  const opened = await service.openHtmlProject({ entryPath: entry, projectRoot });
  const exchange = await fetch(opened.url, { redirect: "manual" });
  const cookie = exchange.headers.get("set-cookie").split(";", 1)[0];
  const cleanUrl = new URL(exchange.headers.get("location"), opened.url).href;
  return { service, opened, cookie, cleanUrl, entry };
}

test("session key exchange sets a protected cookie and serves the editor shell", async (t) => {
  const { cleanUrl, cookie } = await serviceFixture(t);

  const response = await fetch(cleanUrl, { headers: { cookie } });

  assert.equal(response.status, 200);
  assert.match(await response.text(), /HTML Studio shell/);
  assert.match(cookie, /^html_studio_session=/);
});

test("preview HTML is instrumented and isolated by a safe-mode CSP", async (t) => {
  const { cleanUrl, cookie, opened } = await serviceFixture(t);
  const preview = await fetch(new URL("index.html", opened.previewBase));
  const html = await preview.text();

  assert.equal(preview.status, 200);
  assert.match(html, /data-html-studio-id=/);
  assert.match(html, /html-studio:selection/);
  assert.match(preview.headers.get("content-security-policy"), /connect-src 'none'/);
  assert.match(preview.headers.get("content-security-policy"), /frame-ancestors http:\/\/localhost:/);

  const stylesheet = await fetch(new URL("styles.css", opened.previewBase));
  assert.equal(stylesheet.status, 200);
  assert.match(stylesheet.headers.get("content-type"), /text\/css/);
});

test("state-changing requests require the session CSRF token", async (t) => {
  const { cleanUrl, cookie } = await serviceFixture(t);

  const response = await fetch(new URL("/api/selection", cleanUrl), {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ id: "hs-1" }),
  });

  assert.equal(response.status, 403);
});

test("inline text editing writes through the mapped element and undo restores it", async (t) => {
  const { cleanUrl, cookie, opened, entry } = await serviceFixture(t);
  const sessionResponse = await fetch(new URL("/api/session", cleanUrl), { headers: { cookie } });
  const session = await sessionResponse.json();
  const preview = await fetch(new URL("index.html", opened.previewBase));
  const previewHtml = await preview.text();
  const headingId = previewHtml.match(/<h1[^>]*data-html-studio-id="([^"]+)"/)[1];

  const edit = await fetch(new URL("/api/edit", cleanUrl), {
    method: "POST",
    headers: {
      cookie,
      "content-type": "application/json",
      "x-html-studio-csrf": session.csrfToken,
    },
    body: JSON.stringify({ type: "text", id: headingId, value: "Edited together" }),
  });

  assert.equal(edit.status, 200);
  assert.match(await readFile(entry, "utf8"), /<h1>Edited together<\/h1>/);

  const undo = await fetch(new URL("/api/undo", cleanUrl), {
    method: "POST",
    headers: { cookie, "x-html-studio-csrf": session.csrfToken },
  });
  assert.equal(undo.status, 200);
  assert.match(await readFile(entry, "utf8"), /<h1>Hello<\/h1>/);
});

test("nested paragraph editing preserves safe inline markup", async (t) => {
  const { cleanUrl, cookie, opened, entry } = await serviceFixture(t);
  const session = await fetch(new URL("/api/session", cleanUrl), { headers: { cookie } }).then((response) => response.json());
  const previewHtml = await fetch(new URL("index.html", opened.previewBase)).then((response) => response.text());
  const paragraphId = previewHtml.match(/<p[^>]*data-html-studio-id="([^"]+)"/)[1];

  const response = await fetch(new URL("/api/edit", cleanUrl), {
    method: "POST",
    headers: { cookie, "content-type": "application/json", "x-html-studio-csrf": session.csrfToken },
    body: JSON.stringify({
      type: "html",
      id: paragraphId,
      value: 'AI improves <span class="nowrap">services</span>.',
    }),
  });

  assert.equal(response.status, 200);
  assert.match(await readFile(entry, "utf8"), /<p>AI improves <span class="nowrap">services<\/span>\.<\/p>/);
});

test("an inline canvas save does not advance the reload revision", async (t) => {
  const { cleanUrl, cookie, opened } = await serviceFixture(t);
  const initial = await fetch(new URL("/api/session", cleanUrl), { headers: { cookie } }).then((response) => response.json());
  const previewHtml = await fetch(new URL("index.html", opened.previewBase)).then((response) => response.text());
  const headingId = previewHtml.match(/<h1[^>]*data-html-studio-id="([^"]+)"/)[1];

  const response = await fetch(new URL("/api/edit", cleanUrl), {
    method: "POST",
    headers: { cookie, "content-type": "application/json", "x-html-studio-csrf": initial.csrfToken },
    body: JSON.stringify({ type: "html", id: headingId, value: "Saved without reload" }),
  });
  assert.equal(response.status, 200);
  await new Promise((resolve) => setTimeout(resolve, 150));

  const updated = await fetch(new URL("/api/session", cleanUrl), { headers: { cookie } }).then((result) => result.json());
  assert.equal(updated.revision, initial.revision);
  assert.equal(updated.canUndo, true);
});

test("external project file changes advance the session revision", async (t) => {
  const { cleanUrl, cookie, entry } = await serviceFixture(t);
  const initial = await fetch(new URL("/api/session", cleanUrl), { headers: { cookie } }).then((response) => response.json());

  await writeFile(entry, "<!doctype html><html><body><h1>External edit</h1></body></html>", "utf8");

  const deadline = Date.now() + 2000;
  let updated = initial;
  while (Date.now() < deadline && updated.revision === initial.revision) {
    await new Promise((resolve) => setTimeout(resolve, 25));
    updated = await fetch(new URL("/api/session", cleanUrl), { headers: { cookie } }).then((response) => response.json());
  }
  assert.ok(updated.revision > initial.revision);
});

test("image replacement stores a project asset, updates src, and can be undone", async (t) => {
  const { cleanUrl, cookie, opened, entry } = await serviceFixture(t);
  const session = await fetch(new URL("/api/session", cleanUrl), { headers: { cookie } }).then((response) => response.json());
  const previewHtml = await fetch(new URL("index.html", opened.previewBase)).then((response) => response.text());
  const imageId = previewHtml.match(/<img[^>]*data-html-studio-id="([^"]+)"/)[1];
  const imageBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

  const response = await fetch(new URL("/api/edit", cleanUrl), {
    method: "POST",
    headers: { cookie, "content-type": "application/json", "x-html-studio-csrf": session.csrfToken },
    body: JSON.stringify({ type: "image", id: imageId, fileName: "新 图片.png", mimeType: "image/png", dataBase64: imageBase64 }),
  });
  const result = await response.json();

  assert.equal(response.status, 200);
  assert.match(result.asset, /^assets\/new-image-[a-f0-9]{10}\.png$/);
  assert.match(await readFile(entry, "utf8"), new RegExp(`src="${result.asset}"`));
  assert.deepEqual(await readFile(path.join(path.dirname(entry), result.asset)), Buffer.from(imageBase64, "base64"));

  await fetch(new URL("/api/undo", cleanUrl), {
    method: "POST",
    headers: { cookie, "x-html-studio-csrf": session.csrfToken },
  });
  assert.match(await readFile(entry, "utf8"), /src="old\.png"/);
  await assert.rejects(access(path.join(path.dirname(entry), result.asset)), /ENOENT/);
});
