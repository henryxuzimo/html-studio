export async function bootstrapStudio({
  window = globalThis.window,
  document = globalThis.document,
  fetchImpl = globalThis.fetch,
  pollIntervalMs = 1000,
} = {}) {
  const elements = {
    projectName: document.querySelector("#project-name"),
    pageName: document.querySelector("#page-name"),
    preview: document.querySelector("#preview"),
    canvas: document.querySelector("#canvas"),
    toolbar: document.querySelector("#selection-toolbar"),
    selectionTag: document.querySelector("#selection-tag"),
    replaceImage: document.querySelector("#replace-image"),
    imageFile: document.querySelector("#image-file"),
    safeMode: document.querySelector("#safe-mode"),
    undo: document.querySelector("#undo"),
    toast: document.querySelector("#toast"),
  };
  let session = null;
  let selection = null;
  let pollTimer = null;
  let toastTimer = null;
  let lastViewport = { x: 0, y: 0 };
  let previewSwap = null;
  let queuedReload = false;
  let inlineSaveQueue = Promise.resolve();

  async function api(path, { method = "GET", body } = {}) {
    const headers = {};
    if (body !== undefined) {
      headers["content-type"] = "application/json";
    }
    if (method !== "GET" && session?.csrfToken) {
      headers["x-html-studio-csrf"] = session.csrfToken;
    }
    const response = await fetchImpl(path, {
      method,
      headers,
      credentials: "same-origin",
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const payload = await response.json();
    if (!response.ok) {
      throw new Error(payload.error ?? `Request failed with status ${response.status}`);
    }
    return payload;
  }

  function showToast(message, tone = "neutral") {
    if (!elements.toast) return;
    elements.toast.textContent = message;
    elements.toast.dataset.tone = tone;
    elements.toast.hidden = false;
    if (toastTimer) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
      elements.toast.hidden = true;
    }, 2600);
  }

  function previewUrl(page = session.entry) {
    const encodedPage = page.split("/").map(encodeURIComponent).join("/");
    return session.previewBase
      ? new URL(encodedPage, session.previewBase).href
      : `/preview/${encodeURIComponent(session.sessionId)}/${encodedPage}`;
  }

  function finishPreviewSwap(standby) {
    if (!previewSwap || previewSwap.standby !== standby) return;
    const { current, fallbackTimer } = previewSwap;
    if (fallbackTimer) window.clearTimeout(fallbackTimer);
    current.remove();
    delete standby.dataset.previewStandby;
    standby.removeAttribute("aria-hidden");
    standby.removeAttribute("tabindex");
    standby.style.removeProperty("position");
    standby.style.removeProperty("inset");
    standby.style.removeProperty("visibility");
    standby.style.removeProperty("pointer-events");
    elements.preview = standby;
    previewSwap = null;
    if (elements.toolbar) elements.toolbar.hidden = true;
    selection = null;
    if (queuedReload) {
      queuedReload = false;
      reloadPreview();
    }
  }

  function reloadPreview() {
    if (!session || !elements.preview) return;
    if (previewSwap) {
      queuedReload = true;
      return;
    }
    const current = elements.preview;
    const standby = current.cloneNode(false);
    const next = `${previewUrl()}?revision=${Date.now()}`;
    const restore = { ...lastViewport };
    standby.dataset.previewStandby = "true";
    standby.setAttribute("aria-hidden", "true");
    standby.tabIndex = -1;
    Object.assign(standby.style, {
      position: "absolute",
      inset: "0",
      visibility: "hidden",
      pointerEvents: "none",
    });
    previewSwap = { current, standby };
    standby.addEventListener("load", () => {
      standby.contentWindow?.postMessage({
        source: "html-studio-host",
        type: "restore-scroll",
        x: restore.x,
        y: restore.y,
      }, "*");
      previewSwap.fallbackTimer = window.setTimeout(() => finishPreviewSwap(standby), 500);
    }, { once: true });
    current.parentNode?.appendChild(standby);
    standby.setAttribute("src", next);
  }

  function render(nextSession, { initial = false, suppressReload = false } = {}) {
    const previousRevision = session?.revision;
    session = nextSession;
    if (elements.projectName) elements.projectName.textContent = session.projectName;
    if (elements.pageName) elements.pageName.textContent = session.entry;
    if (elements.safeMode) {
      elements.safeMode.textContent = session.safeMode ? "Safe preview" : "Compatibility preview";
      elements.safeMode.dataset.enabled = String(session.safeMode);
    }
    if (elements.undo) elements.undo.disabled = !session.canUndo;
    if (initial && elements.preview) {
      elements.preview.setAttribute("src", previewUrl());
    } else if (!suppressReload && previousRevision !== session.revision) {
      reloadPreview();
    }
  }

  async function refreshSession(options) {
    render(await api("/api/session"), options);
  }

  async function mutate(path, body, successMessage, { suppressReload = false } = {}) {
    try {
      await api(path, { method: "POST", body });
      await refreshSession({ suppressReload });
      if (successMessage) showToast(successMessage, "success");
    } catch (error) {
      showToast(error.message, "error");
      throw error;
    }
  }

  function positionToolbar(rect) {
    if (!elements.toolbar || !elements.preview || !elements.canvas) return;
    const frameRect = elements.preview.getBoundingClientRect();
    const canvasRect = elements.canvas.getBoundingClientRect();
    const left = frameRect.left - canvasRect.left + rect.left;
    const top = frameRect.top - canvasRect.top + rect.top;
    elements.toolbar.style.left = `${Math.max(12, left)}px`;
    elements.toolbar.style.top = `${Math.max(12, top - 44)}px`;
  }

  async function onMessage(event) {
    if (event.data?.source !== "html-studio") {
      return;
    }
    if (
      previewSwap &&
      event.source === previewSwap.standby.contentWindow &&
      event.data.type === "html-studio:scroll-restored"
    ) {
      finishPreviewSwap(previewSwap.standby);
      return;
    }
    if (event.source !== elements.preview?.contentWindow) return;
    if (event.data.type === "html-studio:selection") {
      selection = {
        id: event.data.id,
        tagName: event.data.tagName,
        text: event.data.text,
        rect: event.data.rect,
        page: event.data.page ?? session.entry,
      };
      if (elements.pageName) elements.pageName.textContent = selection.page;
      if (elements.selectionTag) elements.selectionTag.textContent = selection.tagName;
      if (elements.replaceImage) elements.replaceImage.hidden = selection.tagName !== "img";
      if (elements.toolbar) elements.toolbar.hidden = false;
      positionToolbar(selection.rect);
      api("/api/selection", { method: "POST", body: selection }).catch((error) => showToast(error.message, "error"));
      return;
    }
    if (event.data.type === "html-studio:viewport") {
      const scroll = event.data.scroll;
      if (scroll && Number.isFinite(scroll.x) && Number.isFinite(scroll.y)) {
        lastViewport = { x: scroll.x, y: scroll.y };
      }
      return;
    }
    if (event.data.type === "html-studio:edit-html") {
      const edit = { ...event.data };
      const scroll = edit.scroll;
      if (scroll && Number.isFinite(scroll.x) && Number.isFinite(scroll.y)) {
        lastViewport = { x: scroll.x, y: scroll.y };
      }
      inlineSaveQueue = inlineSaveQueue.then(async () => {
        try {
          await mutate(
            "/api/edit",
            { type: "html", id: edit.id, value: edit.value, page: edit.page ?? selection?.page ?? session.entry },
            "Text updated",
            { suppressReload: true },
          );
        } catch {
          elements.preview.contentWindow?.postMessage({
            source: "html-studio-host",
            type: "revert-html",
            id: edit.id,
            expected: edit.value,
            value: edit.before,
          }, "*");
        }
      });
      await inlineSaveQueue;
    }
  }

  window.addEventListener("message", onMessage);

  for (const control of document.querySelectorAll("[data-style-property]")) {
    control.addEventListener("click", async () => {
      if (!selection) return;
      const value = control.dataset.styleValue ?? control.value;
      await mutate(
        "/api/edit",
        {
          type: "style",
          id: selection.id,
          property: control.dataset.styleProperty,
          value,
          page: selection.page,
        },
        "Style updated",
      );
    });
  }

  document.querySelector("#text-color")?.addEventListener("change", async (event) => {
    if (!selection) return;
    await mutate(
      "/api/edit",
      { type: "style", id: selection.id, property: "color", value: event.target.value, page: selection.page },
      "Color updated",
    );
  });

  elements.replaceImage?.addEventListener("click", () => elements.imageFile?.click());
  elements.imageFile?.addEventListener("change", async (event) => {
    const file = event.target.files?.[0];
    if (!file || !selection) return;
    if (file.size > 5 * 1024 * 1024) {
      showToast("Choose an image no larger than 5 MB", "error");
      event.target.value = "";
      return;
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    let binary = "";
    for (let offset = 0; offset < bytes.length; offset += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
    }
    try {
      await mutate("/api/edit", {
        type: "image",
        id: selection.id,
        page: selection.page,
        fileName: file.name,
        mimeType: file.type,
        dataBase64: window.btoa(binary),
      }, "Image replaced");
    } finally {
      event.target.value = "";
    }
  });

  elements.undo?.addEventListener("click", () => mutate("/api/undo", undefined, "Change undone"));
  elements.safeMode?.addEventListener("click", () => mutate("/api/safe-mode", { enabled: !session.safeMode }));

  for (const button of document.querySelectorAll("[data-viewport]")) {
    button.addEventListener("click", () => {
      document.querySelectorAll("[data-viewport]").forEach((candidate) => candidate.removeAttribute("aria-pressed"));
      button.setAttribute("aria-pressed", "true");
      if (elements.preview) elements.preview.style.maxWidth = button.dataset.viewport;
    });
  }

  await refreshSession({ initial: true });
  if (pollIntervalMs > 0) {
    pollTimer = window.setInterval(() => refreshSession().catch(() => {}), pollIntervalMs);
  }

  return {
    destroy() {
      window.removeEventListener("message", onMessage);
      if (pollTimer) window.clearInterval(pollTimer);
      if (toastTimer) window.clearTimeout(toastTimer);
    },
  };
}

if (typeof window !== "undefined" && typeof document !== "undefined" && !globalThis.__HTML_STUDIO_TEST__) {
  bootstrapStudio().catch((error) => {
    const target = document.querySelector("#startup-error");
    if (target) {
      target.hidden = false;
      target.textContent = error.message;
    }
  });
}
