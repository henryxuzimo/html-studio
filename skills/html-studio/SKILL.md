---
name: html-studio
description: Open and visually co-edit local HTML page projects in Codex's in-app Browser. Use when the user says “编辑这个页面”, “编辑这个 HTML”, asks to open an HTML as a canvas, wants WYSIWYG page editing, or wants human and AI edits applied together with one-click Undo.
---

# HTML Studio

Open local HTML page projects as a canvas-first editor inside Codex. Keep ordinary controls contextual on the canvas; do not expose a persistent property panel.

## Open a page

1. Resolve the requested `.html` or `.htm` entry file and its page-project root. If the user does not name a file, prefer the workspace's obvious `index.html`; only ask when multiple plausible entries would materially change the result.
2. Call `open_html_project` with absolute paths. Treat its returned session ID as the active editing session.
3. Use Codex's in-app Browser control capability to navigate the current in-app Browser tab to the returned localhost URL. Never launch or hand off to an external system browser.
4. Keep the in-app Browser visible beside the conversation so the user can select elements, double-click text at the intended caret position, use the floating formatting controls, replace images, switch viewport widths, and undo edits.

## Make an AI edit

1. Interpret the request from project source. Use browser selection only when the user explicitly refers to “这个”, “当前选中的”, or otherwise makes the selection part of the request.
2. Call `get_editor_context` immediately before editing to obtain the active page source and project root. Treat its selection as optional context, not a required locator.
3. Prepare a unified diff whose paths are relative to the returned project root. Include all related HTML, CSS, and JavaScript changes in one coherent patch.
4. Call `apply_patch` with a short user-facing summary. It writes immediately, refreshes the canvas, and records the complete AI change in the same Undo history as visual edits.
5. Do not ask the user to accept or reject a change. Report the applied result and remind them that the canvas Undo button can restore it.

## Boundaries

- First-class support is for file-based page projects: HTML, linked CSS/JS, images, and multiple HTML pages.
- Safe preview is the default. Switch to compatibility preview only when the page genuinely requires external network assets or scripts.
- Direct text editing supports paragraphs and headings containing safe inline markup such as spans, emphasis, links, and line breaks. Structural changes still use `apply_patch`.
- Natural-language edits are source-first and do not require the user to select an element beforehand.
- Close unused sessions with `close_html_project`.
