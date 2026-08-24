import { createHash, randomBytes } from "node:crypto";
import { createReadStream, watch } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import http from "node:http";
import path from "node:path";

import { editElementAttribute, editElementHtml, editElementStyle, editElementText, instrumentHtml } from "./html-editing.mjs";
import { resolveInsideRoot, resolveProject } from "./path-policy.mjs";
import { ProjectSession } from "./project-session.mjs";

const COOKIE_NAME = "html_studio_session";
const MAX_JSON_BYTES = 8 * 1024 * 1024;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const IMAGE_TYPES = new Map([
  ["image/gif", ".gif"],
  ["image/jpeg", ".jpg"],
  ["image/png", ".png"],
  ["image/webp", ".webp"],
]);

const MIME_TYPES = new Map([
  [".css", "text/css; charset=utf-8"],
  [".gif", "image/gif"],
  [".htm", "text/html; charset=utf-8"],
  [".html", "text/html; charset=utf-8"],
  [".ico", "image/x-icon"],
  [".jpeg", "image/jpeg"],
  [".jpg", "image/jpeg"],
  [".js", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".mjs", "text/javascript; charset=utf-8"],
  [".png", "image/png"],
  [".svg", "image/svg+xml"],
  [".webp", "image/webp"],
  [".woff", "font/woff"],
  [".woff2", "font/woff2"],
]);

function token(bytes = 32) {
  return randomBytes(bytes).toString("hex");
}

function contentHash(content) {
  return createHash("sha256").update(content).digest("hex");
}

function parseCookies(request) {
  return Object.fromEntries(
    (request.headers.cookie ?? "")
      .split(";")
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const separator = part.indexOf("=");
        return separator < 0
          ? [part, ""]
          : [decodeURIComponent(part.slice(0, separator)), decodeURIComponent(part.slice(separator + 1))];
      }),
  );
}

function sendJson(response, status, value) {
  const body = JSON.stringify(value);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
  });
  response.end(body);
}

function sendText(response, status, body, contentType = "text/plain; charset=utf-8", extraHeaders = {}) {
  response.writeHead(status, {
    "content-type": contentType,
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
    ...extraHeaders,
  });
  response.end(body);
}

async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_JSON_BYTES) {
      throw new Error("Request body exceeds the 1 MB limit");
    }
    chunks.push(chunk);
  }
  if (chunks.length === 0) {
    return {};
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function csp(safeMode, editorPort) {
  const frameAncestors = `frame-ancestors http://localhost:${editorPort}`;
  if (safeMode) {
    return `default-src 'self' data: blob:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'none'; ${frameAncestors}; base-uri 'self'; form-action 'self'`;
  }
  return `default-src 'self' data: blob: http: https:; script-src 'self' 'unsafe-inline' http: https:; style-src 'self' 'unsafe-inline' http: https:; img-src 'self' data: blob: http: https:; font-src 'self' data: http: https:; connect-src 'self' http: https: ws: wss:; ${frameAncestors}; base-uri 'self'; form-action 'self'`;
}

export class HtmlStudioService {
  constructor({ webRoot }) {
    this.webRoot = path.resolve(webRoot);
    this.sessions = new Map();
    this.httpServer = null;
    this.port = null;
  }

  async start() {
    if (this.httpServer) {
      return this.port;
    }
    this.httpServer = http.createServer((request, response) => {
      this.handle(request, response).catch((error) => {
        if (!response.headersSent) {
          sendJson(response, error.statusCode ?? 500, { error: error.message });
        } else {
          response.destroy(error);
        }
      });
    });
    await new Promise((resolve, reject) => {
      this.httpServer.once("error", reject);
      this.httpServer.listen(0, "127.0.0.1", resolve);
    });
    this.port = this.httpServer.address().port;
    return this.port;
  }

  async stop() {
    if (!this.httpServer) {
      return;
    }
    for (const record of this.sessions.values()) {
      record.watcher?.close();
    }
    await new Promise((resolve, reject) => this.httpServer.close((error) => error ? reject(error) : resolve()));
    this.httpServer = null;
    this.port = null;
  }

  async openHtmlProject({ entryPath, projectRoot }) {
    await this.start();
    const project = await resolveProject(entryPath, projectRoot);
    const existing = [...this.sessions.values()].find((record) => record.session.entry === project.entry);
    const record = existing ?? this.createSessionRecord(project);
    this.sessions.set(record.session.id, record);
    return {
      sessionId: record.session.id,
      url: `http://localhost:${this.port}/?session=${encodeURIComponent(record.session.id)}&key=${record.key}`,
      entry: record.session.entry,
      root: record.session.root,
      previewBase: this.previewBase(record),
    };
  }

  previewBase(record) {
    return `http://127.0.0.1:${this.port}/preview/${record.session.id}/${record.previewToken}/`;
  }

  createSessionRecord(project) {
    const session = new ProjectSession(project);
    const record = {
      session,
      key: token(),
      cookie: token(),
      csrf: token(),
      bridgeNonce: token(16),
      previewToken: token(),
      watcher: null,
      suppressedWrites: new Map(),
    };
    const onProjectChange = async (_eventType, filename) => {
      const relative = filename ? String(filename).replaceAll("\\", "/") : null;
      const suppression = relative ? record.suppressedWrites.get(relative) : null;
      if (suppression && suppression.expiresAt >= Date.now()) {
        try {
          const current = await readFile(await session.resolve(relative));
          if (contentHash(current) === suppression.afterHash) return;
        } catch {
          // A missing or unreadable file is a real project change and must reload.
        }
        record.suppressedWrites.delete(relative);
      }
      session.advanceRevision();
    };
    try {
      record.watcher = watch(session.root, { recursive: true }, onProjectChange);
    } catch {
      record.watcher = watch(session.root, onProjectChange);
    }
    record.watcher.on("error", () => record.watcher?.close());
    return record;
  }

  getSessionRecord(sessionId) {
    const record = this.sessions.get(sessionId);
    if (!record) {
      throw new Error(`Unknown or closed HTML Studio session: ${sessionId}`);
    }
    return record;
  }

  async getEditorContext(sessionId) {
    const record = this.getSessionRecord(sessionId);
    const session = record.session;
    const page = session.selection?.page ?? session.relativeEntry;
    const source = await session.readText(page, { overlay: true });
    const preview = instrumentHtml(source, { file: page, bridgeNonce: record.bridgeNonce });
    const mapped = session.selection
      ? preview.elements.find((element) => element.id === session.selection.id) ?? null
      : null;
    return {
      sessionId,
      entry: session.relativeEntry,
      page,
      root: session.root,
      selection: session.selection
        ? { ...session.selection, mapping: mapped }
        : null,
      source: source.slice(0, 100_000),
      sourceTruncated: source.length > 100_000,
      change: session.getChangeStatus(),
    };
  }

  closeHtmlProject(sessionId) {
    this.sessions.get(sessionId)?.watcher?.close();
    const existed = this.sessions.delete(sessionId);
    return { state: existed ? "closed" : "already-closed", sessionId };
  }

  authenticatedRecord(request) {
    const cookie = parseCookies(request)[COOKIE_NAME];
    if (!cookie) {
      return null;
    }
    return [...this.sessions.values()].find((record) => record.cookie === cookie) ?? null;
  }

  requireAuth(request) {
    const record = this.authenticatedRecord(request);
    if (!record) {
      const error = new Error("HTML Studio session authentication is required");
      error.statusCode = 401;
      throw error;
    }
    return record;
  }

  requireCsrf(request, record) {
    if (request.headers["x-html-studio-csrf"] !== record.csrf) {
      const error = new Error("Invalid HTML Studio anti-forgery token");
      error.statusCode = 403;
      throw error;
    }
  }

  async handle(request, response) {
    const requestUrl = new URL(request.url, `http://localhost:${this.port}`);
    const pathname = decodeURIComponent(requestUrl.pathname);

    if (request.method === "GET" && pathname === "/" && requestUrl.searchParams.has("key")) {
      return this.exchangeKey(requestUrl, response);
    }

    if (request.method === "GET" && pathname.startsWith("/preview/")) {
      const previewRecord = [...this.sessions.values()].find((candidate) =>
        pathname.startsWith(`/preview/${candidate.session.id}/${candidate.previewToken}/`),
      );
      if (!previewRecord) {
        return sendJson(response, 404, { error: "Unknown HTML Studio preview" });
      }
      return this.servePreview(response, pathname, previewRecord);
    }

    const record = this.requireAuth(request);
    if (request.method === "GET" && pathname === "/") {
      return this.serveWebFile(response, "index.html");
    }
    if (request.method === "GET" && ["/app.js", "/styles.css"].includes(pathname)) {
      return this.serveWebFile(response, pathname.slice(1));
    }
    if (request.method === "GET" && pathname === "/api/session") {
      return sendJson(response, 200, this.sessionPayload(record));
    }
    if (request.method === "POST" && pathname.startsWith("/api/")) {
      this.requireCsrf(request, record);
      const body = await readJson(request);
      return this.handleMutation(pathname, body, record, response);
    }

    sendJson(response, 404, { error: "Not found" });
  }

  exchangeKey(requestUrl, response) {
    const sessionId = requestUrl.searchParams.get("session");
    const record = this.sessions.get(sessionId);
    if (!record || requestUrl.searchParams.get("key") !== record.key) {
      return sendJson(response, 401, { error: "Invalid or expired HTML Studio session key" });
    }
    response.writeHead(302, {
      location: `/?session=${encodeURIComponent(sessionId)}`,
      "set-cookie": `${COOKIE_NAME}=${encodeURIComponent(record.cookie)}; HttpOnly; SameSite=Strict; Path=/`,
      "cache-control": "no-store",
    });
    response.end();
  }

  sessionPayload(record) {
    return {
      sessionId: record.session.id,
      entry: record.session.relativeEntry,
      projectName: path.basename(record.session.root),
      safeMode: record.session.safeMode,
      csrfToken: record.csrf,
      revision: record.session.revision,
      change: record.session.getChangeStatus(),
      canUndo: record.session.history.length > 0,
      selection: record.session.selection,
      previewBase: this.previewBase(record),
    };
  }

  async serveWebFile(response, relative) {
    const file = await resolveInsideRoot(this.webRoot, relative);
    const body = await readFile(file);
    sendText(response, 200, body, MIME_TYPES.get(path.extname(file)) ?? "application/octet-stream");
  }

  async servePreview(response, pathname, record) {
    const prefix = `/preview/${record.session.id}/${record.previewToken}/`;
    if (!pathname.startsWith(prefix)) {
      return sendJson(response, 403, { error: "Preview session mismatch" });
    }
    const relative = pathname.slice(prefix.length) || record.session.relativeEntry;
    const file = await record.session.resolve(relative);
    const extension = path.extname(file).toLowerCase();
    if (extension === ".html" || extension === ".htm") {
      const source = await record.session.readText(relative, { overlay: true });
      const preview = instrumentHtml(source, { file: relative, bridgeNonce: record.bridgeNonce });
      return sendText(response, 200, preview.html, MIME_TYPES.get(extension), {
        "content-security-policy": csp(record.session.safeMode, this.port),
        "x-content-type-options": "nosniff",
      });
    }
    if (record.session.staged?.overlay.has(relative.replaceAll("\\", "/"))) {
      return sendText(
        response,
        200,
        record.session.staged.overlay.get(relative.replaceAll("\\", "/")),
        MIME_TYPES.get(extension) ?? "text/plain; charset=utf-8",
        { "x-content-type-options": "nosniff" },
      );
    }
    const fileStats = await stat(file);
    response.writeHead(200, {
      "content-type": MIME_TYPES.get(extension) ?? "application/octet-stream",
      "content-length": fileStats.size,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    });
    createReadStream(file).pipe(response);
  }

  async handleMutation(pathname, body, record, response) {
    if (pathname === "/api/selection") {
      record.session.setSelection({ ...body, page: body.page ?? record.session.relativeEntry });
      return sendJson(response, 200, { ok: true });
    }
    if (pathname === "/api/edit") {
      return this.applyVisualEdit(body, record, response);
    }
    if (pathname === "/api/undo") {
      return sendJson(response, 200, await record.session.undo());
    }
    if (pathname === "/api/safe-mode") {
      record.session.safeMode = body.enabled !== false;
      return sendJson(response, 200, this.sessionPayload(record));
    }
    return sendJson(response, 404, { error: "Unknown mutation" });
  }

  async applyVisualEdit(body, record, response) {
    const relative = body.page ?? record.session.relativeEntry;
    const source = await record.session.readText(relative);
    const preview = instrumentHtml(source, { file: relative, bridgeNonce: record.bridgeNonce });
    const element = preview.elements.find((candidate) => candidate.id === body.id);
    if (!element) {
      const error = new Error("Selected element is stale; select it again before editing");
      error.statusCode = 409;
      throw error;
    }
    let after;
    if (body.type === "text") {
      after = editElementText(source, element, String(body.value ?? ""));
    } else if (body.type === "html") {
      after = editElementHtml(source, element, String(body.value ?? ""));
    } else if (body.type === "style") {
      after = editElementStyle(source, element, String(body.property ?? ""), String(body.value ?? ""));
    } else if (body.type === "image") {
      if (element.tagName !== "img") {
        const error = new Error("Only image elements can receive replacement image files");
        error.statusCode = 400;
        throw error;
      }
      const extension = IMAGE_TYPES.get(String(body.mimeType ?? "").toLowerCase());
      const bytes = Buffer.from(String(body.dataBase64 ?? ""), "base64");
      if (!extension || bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES) {
        const error = new Error("Choose a PNG, JPEG, GIF, or WebP image no larger than 5 MB");
        error.statusCode = 400;
        throw error;
      }
      const digest = createHash("sha256").update(bytes).digest("hex").slice(0, 10);
      const asset = `assets/new-image-${digest}${extension}`;
      const pageDirectory = path.posix.dirname(relative.replaceAll("\\", "/"));
      const imageSource = path.posix.relative(pageDirectory, asset) || path.posix.basename(asset);
      after = editElementAttribute(source, element, "src", imageSource);
      const assetAbsolute = await record.session.resolve(asset);
      let previousAsset = Buffer.alloc(0);
      let assetExisted = false;
      try {
        previousAsset = await readFile(assetAbsolute);
        assetExisted = true;
      } catch (error) {
        if (error?.code !== "ENOENT") throw error;
      }
      const result = await record.session.applyManualFileSet([
        { relative: asset, before: previousAsset, after: bytes, existed: assetExisted, binary: true },
        { relative, before: source, after, existed: true },
      ], "Replace image");
      return sendJson(response, 200, { ...result, asset, src: imageSource });
    } else {
      const error = new Error(`Unsupported visual edit type: ${body.type}`);
      error.statusCode = 400;
      throw error;
    }
    const normalized = relative.replaceAll("\\", "/");
    const suppressReload = body.type === "html";
    if (suppressReload) {
      record.suppressedWrites.set(normalized, {
        afterHash: contentHash(after),
        expiresAt: Date.now() + 1500,
      });
    }
    let result;
    try {
      result = await record.session.applyManualChange(relative, source, after, `Visual ${body.type} edit`);
    } catch (error) {
      if (suppressReload) record.suppressedWrites.delete(normalized);
      throw error;
    }
    return sendJson(response, 200, result);
  }
}
