import assert from "node:assert/strict";
import test from "node:test";

import { Window } from "happy-dom";

import {
  editElementAttribute,
  editElementHtml,
  editElementStyle,
  editElementText,
  instrumentHtml,
} from "../server/src/html-editing.mjs";

test("instrumentHtml adds transient element IDs and a selection bridge", () => {
  const source = "<!doctype html><html><body><h1 class=\"hero\">Hello</h1><img src=\"hero.png\"></body></html>";

  const result = instrumentHtml(source, { file: "index.html", bridgeNonce: "nonce-123" });

  assert.match(result.html, /<h1 class="hero" data-html-studio-id="[^"]+"[^>]*>Hello<\/h1>/);
  assert.match(result.html, /<img src="hero\.png" data-html-studio-id="[^"]+">/);
  assert.match(result.html, /html-studio:selection/);
  assert.match(result.html, /nonce-123/);
  assert.match(result.html, /const page=["']index\.html["']/);
  assert.equal(result.elements.length, 4);
  assert.equal(result.elements.find((element) => element.tagName === "h1").textEditable, true);
  assert.equal(source.includes("data-html-studio-id"), false);
});

test("element IDs remain stable when earlier text changes length", () => {
  const before = instrumentHtml(
    "<main><p>Short</p><p>Second paragraph</p></main>",
    { file: "index.html", bridgeNonce: "nonce" },
  );
  const after = instrumentHtml(
    "<main><p>A much longer first paragraph</p><p>Second paragraph</p></main>",
    { file: "index.html", bridgeNonce: "nonce" },
  );

  const beforeParagraphs = before.elements.filter((element) => element.tagName === "p");
  const afterParagraphs = after.elements.filter((element) => element.tagName === "p");
  assert.deepEqual(afterParagraphs.map((element) => element.id), beforeParagraphs.map((element) => element.id));
});

test("editElementAttribute replaces and adds safe element attributes", () => {
  const source = '<main><img src="old.png" alt="Old"><a href="/old">Link</a></main>';
  const { elements } = instrumentHtml(source, { file: "pages/about.html", bridgeNonce: "nonce" });
  const image = elements.find((element) => element.tagName === "img");

  const replaced = editElementAttribute(source, image, "src", "../assets/new image.png");
  const remapped = instrumentHtml(replaced, { file: "pages/about.html", bridgeNonce: "nonce" });
  const link = remapped.elements.find((element) => element.tagName === "a");
  const added = editElementAttribute(replaced, link, "title", 'Read "more"');

  assert.equal(added, '<main><img src="../assets/new image.png" alt="Old"><a href="/old" title="Read &quot;more&quot;">Link</a></main>');
});

test("editElementAttribute rejects event handlers", () => {
  const source = "<img src=\"old.png\">";
  const { elements } = instrumentHtml(source, { file: "index.html", bridgeNonce: "nonce" });
  assert.throws(() => editElementAttribute(source, elements[0], "onclick", "alert(1)"), /attribute/i);
});

test("editElementText replaces simple text and escapes markup", () => {
  const source = "<main><h1>Hello world</h1></main>";
  const { elements } = instrumentHtml(source, { file: "index.html", bridgeNonce: "nonce" });
  const heading = elements.find((element) => element.tagName === "h1");

  const edited = editElementText(source, heading, "New <copy> & details");

  assert.equal(edited, "<main><h1>New &lt;copy&gt; &amp; details</h1></main>");
});

test("editElementText rejects elements containing child elements", () => {
  const source = "<h1>Hello <em>important</em> world</h1>";
  const { elements } = instrumentHtml(source, { file: "index.html", bridgeNonce: "nonce" });
  const heading = elements.find((element) => element.tagName === "h1");

  assert.equal(heading.textEditable, false);
  assert.equal(heading.htmlEditable, true);
  assert.throws(() => editElementText(source, heading, "Replacement"), /not directly text-editable/i);
});

test("editElementHtml preserves safe inline structure in a nested paragraph", () => {
  const source = '<p class="lede">AI influences <span class="nowrap">products</span>.</p>';
  const { elements } = instrumentHtml(source, { file: "index.html", bridgeNonce: "nonce" });
  const paragraph = elements.find((element) => element.tagName === "p");

  const edited = editElementHtml(source, paragraph, 'AI improves <span class="nowrap">services</span>.');

  assert.equal(paragraph.htmlEditable, true);
  assert.equal(edited, '<p class="lede">AI improves <span class="nowrap">services</span>.</p>');
});

test("editElementHtml rejects active content from pasted markup", () => {
  const source = "<p>Safe text</p>";
  const { elements } = instrumentHtml(source, { file: "index.html", bridgeNonce: "nonce" });

  assert.throws(() => editElementHtml(source, elements[0], 'Unsafe<script>alert(1)</script>'), /unsafe inline markup/i);
});

test("the editing bridge positions the caret from the double-click point", () => {
  const source = "<p>Place the caret here</p>";
  const { html } = instrumentHtml(source, { file: "index.html", bridgeNonce: "nonce" });

  assert.match(html, /caretPositionFromPoint|caretRangeFromPoint/);
  assert.doesNotMatch(html, /selectAllChildren/);
  assert.match(html, /html-studio:edit-html/);
});

test("double-click editing preserves the viewport while placing the caret", () => {
  const source = "<html><body><p>Place the caret here</p></body></html>";
  const { html } = instrumentHtml(source, { file: "index.html", bridgeNonce: "nonce" });
  const window = new Window({ settings: { disableJavaScriptEvaluation: false } });
  window.document.write(html);
  window.eval(window.document.querySelector("[data-html-studio-bridge]").textContent);

  const paragraph = window.document.querySelector("p");
  let simulatedScrollY = 640;
  paragraph.focus = (options) => {
    if (!options?.preventScroll) simulatedScrollY = 0;
  };
  window.document.caretPositionFromPoint = () => ({ offsetNode: paragraph.firstChild, offset: 10 });
  const event = new window.MouseEvent("dblclick", { bubbles: true, clientX: 80, clientY: 40 });
  Object.defineProperty(event, "isTrusted", { value: true });

  paragraph.dispatchEvent(event);

  assert.equal(simulatedScrollY, 640);
  assert.equal(window.getSelection().getRangeAt(0).startOffset, 10);
  window.close();
});

test("leaving an unchanged inline editor does not submit a visual edit", () => {
  const source = "<html><body><p>Unchanged text</p></body></html>";
  const { html } = instrumentHtml(source, { file: "index.html", bridgeNonce: "nonce" });
  const window = new Window({ settings: { disableJavaScriptEvaluation: false } });
  const messages = [];
  window.postMessage = (message) => messages.push(message);
  window.document.write(html);
  window.eval(window.document.querySelector("[data-html-studio-bridge]").textContent);

  const paragraph = window.document.querySelector("p");
  window.document.caretPositionFromPoint = () => ({ offsetNode: paragraph.firstChild, offset: 5 });
  const event = new window.MouseEvent("dblclick", { bubbles: true, clientX: 40, clientY: 20 });
  Object.defineProperty(event, "isTrusted", { value: true });
  paragraph.dispatchEvent(event);
  paragraph.dispatchEvent(new window.FocusEvent("blur"));

  assert.equal(messages.some((message) => message.type === "html-studio:edit-html"), false);
  window.close();
});

test("a changed inline edit reports the viewport position for reload restoration", () => {
  const source = "<html><body><p>Original text</p></body></html>";
  const { html } = instrumentHtml(source, { file: "index.html", bridgeNonce: "nonce" });
  const window = new Window({ settings: { disableJavaScriptEvaluation: false } });
  const messages = [];
  window.postMessage = (message) => messages.push(message);
  Object.defineProperty(window, "scrollX", { value: 12, configurable: true });
  Object.defineProperty(window, "scrollY", { value: 720, configurable: true });
  window.document.write(html);
  window.eval(window.document.querySelector("[data-html-studio-bridge]").textContent);

  const paragraph = window.document.querySelector("p");
  window.document.caretPositionFromPoint = () => ({ offsetNode: paragraph.firstChild, offset: 5 });
  const event = new window.MouseEvent("dblclick", { bubbles: true, clientX: 40, clientY: 20 });
  Object.defineProperty(event, "isTrusted", { value: true });
  paragraph.dispatchEvent(event);
  paragraph.innerHTML = "Changed text";
  paragraph.dispatchEvent(new window.FocusEvent("blur"));

  const editMessage = messages.find((message) => message.type === "html-studio:edit-html");
  assert.equal(editMessage.scroll.x, 12);
  assert.equal(editMessage.scroll.y, 720);
  assert.equal(editMessage.before, "Original text");
  window.close();
});

test("the preview bridge rolls back only the matching failed inline edit", () => {
  const { html } = instrumentHtml("<html><body><p>Original text</p></body></html>", { file: "index.html", bridgeNonce: "nonce" });
  const window = new Window({ settings: { disableJavaScriptEvaluation: false } });
  window.document.write(html);
  window.eval(window.document.querySelector("[data-html-studio-bridge]").textContent);
  const paragraph = window.document.querySelector("p");
  const id = paragraph.dataset.htmlStudioId;
  paragraph.innerHTML = "Failed edit";

  window.dispatchEvent(new window.MessageEvent("message", {
    data: {
      source: "html-studio-host",
      type: "revert-html",
      id,
      expected: "Failed edit",
      value: "Original text",
    },
  }));
  assert.equal(paragraph.innerHTML, "Original text");

  paragraph.innerHTML = "Newer edit";
  window.dispatchEvent(new window.MessageEvent("message", {
    data: {
      source: "html-studio-host",
      type: "revert-html",
      id,
      expected: "Failed edit",
      value: "Original text",
    },
  }));
  assert.equal(paragraph.innerHTML, "Newer edit");
  window.close();
});

test("the preview bridge restores scroll requested by the editor host", () => {
  const { html } = instrumentHtml("<html><body><p>Text</p></body></html>", { file: "index.html", bridgeNonce: "nonce" });
  const window = new Window({ settings: { disableJavaScriptEvaluation: false } });
  let restored = null;
  const messages = [];
  window.postMessage = (message) => messages.push(message);
  window.scrollTo = (x, y) => { restored = { x, y }; };
  window.document.write(html);
  window.eval(window.document.querySelector("[data-html-studio-bridge]").textContent);

  const message = new window.MessageEvent("message", {
    source: window.parent,
    data: { source: "html-studio-host", type: "restore-scroll", x: 12, y: 720 },
  });
  Object.defineProperty(message, "source", { value: window.parent });
  window.dispatchEvent(message);

  assert.deepEqual(restored, { x: 12, y: 720 });
  const acknowledgement = messages.find((candidate) => candidate.type === "html-studio:scroll-restored");
  assert.equal(acknowledgement.scroll.x, 12);
  assert.equal(acknowledgement.scroll.y, 720);
  window.close();
});

test("the preview bridge reports viewport changes to the editor host", async () => {
  const { html } = instrumentHtml("<html><body><p>Text</p></body></html>", { file: "index.html", bridgeNonce: "nonce" });
  const window = new Window({ settings: { disableJavaScriptEvaluation: false } });
  const messages = [];
  window.postMessage = (message) => messages.push(message);
  Object.defineProperty(window, "scrollX", { value: 8, configurable: true });
  Object.defineProperty(window, "scrollY", { value: 540, configurable: true });
  window.document.write(html);
  window.eval(window.document.querySelector("[data-html-studio-bridge]").textContent);

  window.dispatchEvent(new window.Event("scroll"));
  await new Promise((resolve) => window.setTimeout(resolve, 20));

  const viewport = messages.find((message) => message.type === "html-studio:viewport");
  assert.equal(viewport.scroll.x, 8);
  assert.equal(viewport.scroll.y, 540);
  window.close();
});

test("editElementStyle updates an existing declaration without duplicating it", () => {
  const source = "<p style=\"color: red; font-weight: 400\">Text</p>";
  const { elements } = instrumentHtml(source, { file: "index.html", bridgeNonce: "nonce" });
  const paragraph = elements.find((element) => element.tagName === "p");

  const edited = editElementStyle(source, paragraph, "color", "#6857f5");

  assert.equal(edited, "<p style=\"color: #6857f5; font-weight: 400\">Text</p>");
});

test("editElementStyle adds an inline style when the element has none", () => {
  const source = "<p class=\"lede\">Text</p>";
  const { elements } = instrumentHtml(source, { file: "index.html", bridgeNonce: "nonce" });
  const paragraph = elements.find((element) => element.tagName === "p");

  const edited = editElementStyle(source, paragraph, "text-align", "center");

  assert.equal(edited, "<p class=\"lede\" style=\"text-align: center\">Text</p>");
});
