import { realpath, stat } from "node:fs/promises";
import path from "node:path";

async function canonicalizeCandidate(candidate) {
  try {
    return await realpath(candidate);
  } catch (error) {
    if (error?.code !== "ENOENT") {
      throw error;
    }

    const missing = [];
    let cursor = candidate;
    while (true) {
      const parent = path.dirname(cursor);
      if (parent === cursor) {
        throw error;
      }
      missing.unshift(path.basename(cursor));
      cursor = parent;
      try {
        const existingParent = await realpath(cursor);
        return path.join(existingParent, ...missing);
      } catch (parentError) {
        if (parentError?.code !== "ENOENT") {
          throw parentError;
        }
      }
    }
  }
}

function isInside(root, candidate) {
  const relative = path.relative(root, candidate);
  return (
    relative === "" ||
    (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`))
  );
}

export async function resolveInsideRoot(root, candidate) {
  const canonicalRoot = await realpath(root);
  const absoluteCandidate = path.isAbsolute(candidate)
    ? path.resolve(candidate)
    : path.resolve(canonicalRoot, candidate);
  const canonicalCandidate = await canonicalizeCandidate(absoluteCandidate);

  if (!isInside(canonicalRoot, canonicalCandidate)) {
    throw new Error(`Path is outside the project root: ${candidate}`);
  }

  return canonicalCandidate;
}

export async function resolveProject(entryPath, requestedRoot) {
  const absoluteEntry = path.resolve(entryPath);
  const root = requestedRoot ? path.resolve(requestedRoot) : path.dirname(absoluteEntry);
  const canonicalRoot = await realpath(root);
  const entry = await resolveInsideRoot(canonicalRoot, absoluteEntry);
  const entryStats = await stat(entry);

  if (!entryStats.isFile()) {
    throw new Error(`HTML entry is not a file: ${entryPath}`);
  }

  if (!/\.html?$/i.test(entry)) {
    throw new Error(`HTML Studio requires an .html or .htm entry file: ${entryPath}`);
  }

  return {
    root: canonicalRoot,
    entry,
    relativeEntry: path.relative(canonicalRoot, entry),
  };
}
