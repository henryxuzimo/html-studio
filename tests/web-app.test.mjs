import assert from "node:assert/strict";
import test from "node:test";

import { Window } from "happy-dom";

import { bootstrapStudio } from "../web/app.js";

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function createUi() {
  const window = new Window({ url: "http://localhost:4567/?session=session-1" });
  window.document.body.innerHTML = `
    <header>
      <strong id="project-name"></strong>
      <span id="page-name"></span>
      <button id="safe-mode" type="button"></button>
      <button id="undo" type="button">Undo</button>
    </header>
    <main id="canvas"><iframe id="preview"></iframe></main>
    <div id="selection-toolbar" hidden>
      <span id="selection-tag"></span>
      <button type="button" data-style-property="font-weight" data-style-value="700">Bold</button>
      <button id="replace-image" type="button" hidden>Replace image</button>
      <input id="image-file" type="file" accept="image/png,image/jpeg,image/gif,image/webp" hidden>
    </div>
    <div id="toast" hidden></div>
  `;
  return window;
}

test("bootstrapStudio renders the project as a canvas without a property panel", async () => {
  const window = createUi();
  const fetchImpl = async () => jsonResponse({
    sessionId: "session-1",
    projectName: "页面 项目",
    entry: "index.html",
    safeMode: true,
    csrfToken: "csrf-1",
    change: { state: "idle", files: [], summary: null },
    canUndo: false,
    selection: null,
  });

  const app = await bootstrapStudio({ window, document: window.document, fetchImpl, pollIntervalMs: 0 });

  assert.equal(window.document.querySelector("#project-name").textContent, "页面 项目");
  assert.equal(window.document.querySelector("#page-name").textContent, "index.html");
  assert.equal(window.document.querySelector("#preview").getAttribute("src"), "/preview/session-1/index.html");
  assert.equal(window.document.querySelector("#selection-toolbar").hidden, true);
  assert.equal(window.document.querySelector("[data-property-panel]"), null);
  assert.equal(window.document.querySelector("#ai-review"), null);
  app.destroy();
});

test("selection reveals a contextual toolbar and nested HTML edits call the edit endpoint", async () => {
  const window = createUi();
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    if (String(url) === "/api/session") {
      return jsonResponse({
        sessionId: "session-1",
        projectName: "Project",
        entry: "index.html",
        safeMode: true,
        csrfToken: "csrf-1",
        change: { state: "idle", files: [], summary: null },
        canUndo: false,
        selection: null,
      });
    }
    return jsonResponse({ state: "applied" });
  };
  const app = await bootstrapStudio({ window, document: window.document, fetchImpl, pollIntervalMs: 0 });
  const frame = window.document.querySelector("#preview");

  window.dispatchEvent(new window.MessageEvent("message", {
    source: frame.contentWindow,
    data: {
      source: "html-studio",
      type: "html-studio:selection",
      id: "hs-heading",
      tagName: "h1",
      text: "Hello",
      rect: { left: 20, top: 30, width: 200, height: 60 },
      page: "pages/about.html",
    },
  }));
  assert.equal(window.document.querySelector("#selection-toolbar").hidden, false);
  assert.equal(window.document.querySelector("#selection-tag").textContent, "h1");

  window.dispatchEvent(new window.MessageEvent("message", {
    source: frame.contentWindow,
    data: {
      source: "html-studio",
      type: "html-studio:edit-html",
      id: "hs-heading",
      value: "Edited <span>together</span>",
      page: "pages/about.html",
    },
  }));
  await new Promise((resolve) => window.setTimeout(resolve, 0));

  const editCall = calls.find((call) => call.url === "/api/edit");
  assert.ok(editCall);
  assert.equal(editCall.options.headers["x-html-studio-csrf"], "csrf-1");
  assert.deepEqual(JSON.parse(editCall.options.body), {
    type: "html",
    id: "hs-heading",
    value: "Edited <span>together</span>",
    page: "pages/about.html",
  });
  app.destroy();
});

test("selecting an image reveals the contextual replace-image action", async () => {
  const window = createUi();
  const fetchImpl = async () => jsonResponse({
    sessionId: "session-1", projectName: "Project", entry: "index.html", safeMode: true,
    csrfToken: "csrf-1", revision: 0, change: { state: "idle", files: [] }, canUndo: false,
  });
  const app = await bootstrapStudio({ window, document: window.document, fetchImpl, pollIntervalMs: 0 });
  const frame = window.document.querySelector("#preview");

  window.dispatchEvent(new window.MessageEvent("message", {
    source: frame.contentWindow,
    data: { source: "html-studio", type: "html-studio:selection", id: "hs-image", tagName: "img", page: "index.html", rect: { left: 1, top: 1, width: 10, height: 10 } },
  }));

  assert.equal(window.document.querySelector("#replace-image").hidden, false);
  app.destroy();
});

test("a project revision change keeps the current canvas visible until a restored standby canvas is ready", async () => {
  const window = createUi();
  let requestCount = 0;
  const fetchImpl = async () => {
    requestCount += 1;
    return jsonResponse({
      sessionId: "session-1",
      projectName: "Project",
      entry: "index.html",
      safeMode: true,
      csrfToken: "csrf-1",
      revision: requestCount === 1 ? 0 : 1,
      change: { state: "idle", files: [], summary: null },
      canUndo: false,
      selection: null,
    });
  };

  const app = await bootstrapStudio({ window, document: window.document, fetchImpl, pollIntervalMs: 5 });
  const initialFrame = window.document.querySelector("#preview");
  window.dispatchEvent(new window.MessageEvent("message", {
    source: initialFrame.contentWindow,
    data: { source: "html-studio", type: "html-studio:viewport", scroll: { x: 4, y: 680 } },
  }));
  await new Promise((resolve) => window.setTimeout(resolve, 20));
  const frames = [...window.document.querySelectorAll("iframe")];
  const standbyFrame = frames.find((frame) => frame !== initialFrame);

  assert.equal(window.document.querySelector("#preview"), initialFrame);
  assert.ok(standbyFrame);
  assert.match(standbyFrame.getAttribute("src"), /revision=/);
  const hostMessages = [];
  standbyFrame.contentWindow.postMessage = (message) => hostMessages.push(message);
  standbyFrame.dispatchEvent(new window.Event("load"));
  await new Promise((resolve) => window.setTimeout(resolve, 0));

  assert.equal(window.document.querySelector("#preview"), initialFrame);
  assert.deepEqual(hostMessages, [{ source: "html-studio-host", type: "restore-scroll", x: 4, y: 680 }]);
  window.dispatchEvent(new window.MessageEvent("message", {
    source: standbyFrame.contentWindow,
    data: { source: "html-studio", type: "html-studio:scroll-restored", scroll: { x: 4, y: 680 } },
  }));
  await new Promise((resolve) => window.setTimeout(resolve, 0));

  assert.equal(window.document.querySelector("#preview"), standbyFrame);
  assert.equal(initialFrame.isConnected, false);
  app.destroy();
});

test("an inline edit saves without reloading the current canvas", async () => {
  const window = createUi();
  let revision = 0;
  const fetchImpl = async (url) => {
    if (String(url) === "/api/edit") {
      revision = 1;
      return jsonResponse({ state: "applied" });
    }
    return jsonResponse({
      sessionId: "session-1",
      projectName: "Project",
      entry: "index.html",
      safeMode: true,
      csrfToken: "csrf-1",
      revision,
      change: { state: "idle", files: [], summary: null },
      canUndo: revision > 0,
      selection: null,
    });
  };
  const app = await bootstrapStudio({ window, document: window.document, fetchImpl, pollIntervalMs: 0 });
  const frame = window.document.querySelector("#preview");
  const frameWindow = frame.contentWindow;
  Object.defineProperty(frame, "contentWindow", { value: frameWindow, configurable: true });
  const initialSrc = frame.getAttribute("src");

  window.dispatchEvent(new window.MessageEvent("message", {
    source: frameWindow,
    data: {
      source: "html-studio",
      type: "html-studio:edit-html",
      id: "hs-heading",
      value: "Changed text",
      before: "Original text",
      page: "index.html",
      scroll: { x: 12, y: 720 },
    },
  }));
  await new Promise((resolve) => window.setTimeout(resolve, 0));

  assert.equal(frame.getAttribute("src"), initialSrc);
  assert.equal(window.document.querySelector("#undo").disabled, false);
  app.destroy();
});

test("a failed inline save asks the preview to roll back that edit", async () => {
  const window = createUi();
  const fetchImpl = async (url) => {
    if (String(url) === "/api/edit") {
      return jsonResponse({ error: "Save failed" }, 409);
    }
    return jsonResponse({
      sessionId: "session-1", projectName: "Project", entry: "index.html", safeMode: true,
      csrfToken: "csrf-1", revision: 0, change: { state: "idle", files: [] }, canUndo: false,
    });
  };
  const app = await bootstrapStudio({ window, document: window.document, fetchImpl, pollIntervalMs: 0 });
  const frame = window.document.querySelector("#preview");
  const frameWindow = frame.contentWindow;
  const hostMessages = [];
  frameWindow.postMessage = (message) => hostMessages.push(message);
  Object.defineProperty(frame, "contentWindow", { value: frameWindow, configurable: true });

  window.dispatchEvent(new window.MessageEvent("message", {
    source: frameWindow,
    data: {
      source: "html-studio",
      type: "html-studio:edit-html",
      id: "hs-heading",
      value: "Failed edit",
      before: "Original text",
      page: "index.html",
    },
  }));
  await new Promise((resolve) => window.setTimeout(resolve, 0));

  assert.deepEqual(hostMessages, [{
    source: "html-studio-host",
    type: "revert-html",
    id: "hs-heading",
    expected: "Failed edit",
    value: "Original text",
  }]);
  app.destroy();
});

test("rapid inline edits are saved in order instead of racing", async () => {
  const window = createUi();
  const editBodies = [];
  let finishFirstEdit;
  const fetchImpl = async (url, options = {}) => {
    if (String(url) === "/api/edit") {
      editBodies.push(JSON.parse(options.body));
      if (editBodies.length === 1) {
        return new Promise((resolve) => { finishFirstEdit = () => resolve(jsonResponse({ state: "applied" })); });
      }
      return jsonResponse({ state: "applied" });
    }
    return jsonResponse({
      sessionId: "session-1", projectName: "Project", entry: "index.html", safeMode: true,
      csrfToken: "csrf-1", revision: 0, change: { state: "idle", files: [] }, canUndo: editBodies.length > 0,
    });
  };
  const app = await bootstrapStudio({ window, document: window.document, fetchImpl, pollIntervalMs: 0 });
  const frame = window.document.querySelector("#preview");
  const frameWindow = frame.contentWindow;
  Object.defineProperty(frame, "contentWindow", { value: frameWindow, configurable: true });

  for (const edit of [
    { id: "hs-first", value: "First changed", before: "First" },
    { id: "hs-second", value: "Second changed", before: "Second" },
  ]) {
    window.dispatchEvent(new window.MessageEvent("message", {
      source: frameWindow,
      data: { source: "html-studio", type: "html-studio:edit-html", page: "index.html", ...edit },
    }));
  }
  await new Promise((resolve) => window.setTimeout(resolve, 0));
  assert.deepEqual(editBodies.map((body) => body.id), ["hs-first"]);

  finishFirstEdit();
  await new Promise((resolve) => window.setTimeout(resolve, 0));
  await new Promise((resolve) => window.setTimeout(resolve, 0));
  assert.deepEqual(editBodies.map((body) => body.id), ["hs-first", "hs-second"]);
  app.destroy();
});
