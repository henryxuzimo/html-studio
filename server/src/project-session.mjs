import { createHash, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

import { applyPatch, parsePatch } from "diff";

import { resolveInsideRoot } from "./path-policy.mjs";

const MAX_PATCH_BYTES = 2 * 1024 * 1024;
const MAX_PATCH_FILES = 40;

function hash(value) {
  return createHash("sha256").update(value).digest("hex");
}

function normalizePatchPath(value) {
  if (!value || value === "/dev/null") {
    return value;
  }
  return value.replace(/^[ab]\//, "").replaceAll("\\", "/");
}

async function readOptional(file) {
  try {
    return { exists: true, content: await readFile(file, "utf8") };
  } catch (error) {
    if (error?.code === "ENOENT") {
      return { exists: false, content: "" };
    }
    throw error;
  }
}

async function readOptionalBuffer(file) {
  try {
    return { exists: true, content: await readFile(file) };
  } catch (error) {
    if (error?.code === "ENOENT") {
      return { exists: false, content: Buffer.alloc(0) };
    }
    throw error;
  }
}

export class ProjectSession extends EventEmitter {
  constructor({ root, entry }) {
    super();
    this.id = randomUUID();
    this.root = path.resolve(root);
    this.entry = path.resolve(entry);
    this.relativeEntry = path.relative(this.root, this.entry).split(path.sep).join("/");
    this.staged = null;
    this.history = [];
    this.selection = null;
    this.safeMode = true;
    this.revision = 0;
  }

  async resolve(relativePath) {
    return resolveInsideRoot(this.root, relativePath);
  }

  async readText(relativePath, { overlay = false } = {}) {
    const normalized = relativePath.replaceAll("\\", "/");
    if (overlay && this.staged?.overlay.has(normalized)) {
      return this.staged.overlay.get(normalized);
    }
    return readFile(await this.resolve(normalized), "utf8");
  }

  async stagePatch(patchText, summary = "AI change") {
    if (this.staged) {
      throw new Error("Accept or reject the pending AI preview before staging another change");
    }
    if (Buffer.byteLength(patchText, "utf8") > MAX_PATCH_BYTES) {
      throw new Error("Patch exceeds the 2 MB limit");
    }

    const parsed = parsePatch(patchText);
    if (parsed.length === 0) {
      throw new Error("Patch does not contain any file changes");
    }
    if (parsed.length > MAX_PATCH_FILES) {
      throw new Error(`Patch changes more than ${MAX_PATCH_FILES} files`);
    }

    const records = [];
    const overlay = new Map();
    for (const filePatch of parsed) {
      const oldName = normalizePatchPath(filePatch.oldFileName);
      const newName = normalizePatchPath(filePatch.newFileName);
      if (newName === "/dev/null") {
        throw new Error("File deletion is not supported in the first HTML Studio release");
      }
      const relative = newName || oldName;
      if (!relative || path.isAbsolute(relative)) {
        throw new Error(`Invalid patch path: ${relative ?? "missing"}`);
      }

      const absolute = await this.resolve(relative);
      const before = await readOptional(absolute);
      if (oldName === "/dev/null" && before.exists) {
        throw new Error(`Patch creates a file that already exists: ${relative}`);
      }
      if (oldName !== "/dev/null" && !before.exists) {
        throw new Error(`Patch targets a missing file: ${relative}`);
      }

      const after = applyPatch(before.content, filePatch);
      if (after === false) {
        throw new Error(`Patch does not apply cleanly: ${relative}`);
      }

      const normalized = relative.replaceAll("\\", "/");
      records.push({
        relative: normalized,
        absolute,
        before: before.content,
        after,
        existed: before.exists,
        beforeHash: hash(before.content),
        afterHash: hash(after),
      });
      overlay.set(normalized, after);
    }

    this.staged = {
      id: randomUUID(),
      state: "pending",
      summary,
      createdAt: new Date().toISOString(),
      records,
      overlay,
    };
    this.emit("change", { type: "staged", change: this.getChangeStatus() });
    return this.getChangeStatus();
  }

  getChangeStatus() {
    if (!this.staged) {
      return { state: "idle", files: [], summary: null };
    }
    return {
      id: this.staged.id,
      state: this.staged.state,
      files: this.staged.records.map((record) => record.relative),
      summary: this.staged.summary,
      createdAt: this.staged.createdAt,
    };
  }

  rejectStagedChange() {
    this.staged = null;
    this.emit("change", { type: "staged-rejected", change: this.getChangeStatus() });
  }

  async acceptStagedChange() {
    if (!this.staged) {
      throw new Error("There is no staged change to accept");
    }

    for (const record of this.staged.records) {
      const current = await readOptional(record.absolute);
      if (current.exists !== record.existed || hash(current.content) !== record.beforeHash) {
        this.staged.state = "conflicted";
        this.emit("change", { type: "conflict", change: this.getChangeStatus() });
        throw new Error(`${record.relative} changed after the preview was created`);
      }
    }

    const applied = [];
    try {
      for (const record of this.staged.records) {
        await mkdir(path.dirname(record.absolute), { recursive: true });
        await writeFile(record.absolute, record.after, "utf8");
        applied.push(record);
      }
    } catch (error) {
      for (const record of applied.reverse()) {
        if (record.existed) {
          await writeFile(record.absolute, record.before, "utf8");
        } else {
          await unlink(record.absolute).catch(() => {});
        }
      }
      throw new Error(`Failed to apply all project changes; completed writes were rolled back: ${error.message}`);
    }

    const accepted = this.staged;
    this.history.push({ records: accepted.records, summary: accepted.summary });
    this.staged = null;
    this.emit("change", { type: "accepted", change: this.getChangeStatus() });
    return { state: "applied", files: accepted.records.map((record) => record.relative) };
  }

  async applyPatchDirect(patchText, summary = "AI change") {
    await this.stagePatch(patchText, summary);
    const result = await this.acceptStagedChange();
    return { ...result, summary };
  }

  async undo() {
    const change = this.history.at(-1);
    if (!change) {
      throw new Error("There is no accepted change to undo");
    }

    for (const record of change.records) {
      const current = record.binary
        ? await readOptionalBuffer(record.absolute)
        : await readOptional(record.absolute);
      if (!current.exists || hash(current.content) !== record.afterHash) {
        throw new Error(`${record.relative} changed after the accepted change and cannot be safely undone`);
      }
    }

    for (const record of [...change.records].reverse()) {
      if (record.existed) {
        await writeFile(record.absolute, record.before, record.binary ? undefined : "utf8");
      } else {
        await unlink(record.absolute);
      }
    }
    this.history.pop();
    this.emit("change", { type: "undo", change: this.getChangeStatus() });
    return { state: "undone", files: change.records.map((record) => record.relative) };
  }

  async applyManualChange(relativePath, before, after, summary = "Visual edit") {
    return this.applyManualFileSet([{ relative: relativePath, before, after, existed: true }], summary);
  }

  async applyManualFileSet(changes, summary = "Visual edit") {
    if (this.staged) {
      throw new Error("Resolve the pending AI change before making a visual edit");
    }
    const records = [];
    for (const change of changes) {
      const relative = change.relative.replaceAll("\\", "/");
      const absolute = await this.resolve(relative);
      const binary = change.binary === true;
      const current = binary ? await readOptionalBuffer(absolute) : await readOptional(absolute);
      if (current.exists !== change.existed || hash(current.content) !== hash(change.before)) {
        throw new Error(`${relative} changed before the visual edit could be saved`);
      }
      records.push({
        relative,
        absolute,
        before: change.before,
        after: change.after,
        existed: change.existed,
        binary,
        beforeHash: hash(change.before),
        afterHash: hash(change.after),
      });
    }

    const applied = [];
    try {
      for (const record of records) {
        await mkdir(path.dirname(record.absolute), { recursive: true });
        await writeFile(record.absolute, record.after, record.binary ? undefined : "utf8");
        applied.push(record);
      }
    } catch (error) {
      for (const record of applied.reverse()) {
        if (record.existed) {
          await writeFile(record.absolute, record.before, record.binary ? undefined : "utf8");
        } else {
          await unlink(record.absolute).catch(() => {});
        }
      }
      throw new Error(`Failed to apply the visual edit; completed writes were rolled back: ${error.message}`);
    }
    this.history.push({ records, summary });
    this.emit("change", { type: "manual-edit", files: records.map((record) => record.relative) });
    return { state: "applied", files: records.map((record) => record.relative) };
  }

  setSelection(selection) {
    this.selection = selection;
    this.emit("change", { type: "selection", selection });
  }

  advanceRevision() {
    this.revision += 1;
    this.emit("change", { type: "revision", revision: this.revision });
    return this.revision;
  }
}
