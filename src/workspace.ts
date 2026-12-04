import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Returns the folders the server may read and write. The first one anchors relative paths. */
export type RootsProvider = () => Promise<string[]>;

export class WorkspaceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkspaceError";
  }
}

/** Turns the `file://` roots an MCP client sends into local folder paths. */
export function rootsFromUris(uris: string[]): string[] {
  const roots: string[] = [];
  for (const uri of uris) {
    if (!uri.startsWith("file:")) continue;
    try {
      roots.push(fileURLToPath(uri));
    } catch {
      // A root that is not a usable local path is ignored.
    }
  }
  return roots;
}

/** The folder used when the client sends no roots. */
export function fallbackRoot(): string {
  return path.resolve(process.env.QA_MCP_WORKSPACE || process.cwd());
}

/**
 * Follows symlinks on the part of the path that exists and re-attaches the part
 * that does not exist yet, so an output folder that is still to be created can be
 * checked the same way as an existing one.
 */
function realpathOfNearestExisting(target: string): string {
  let existing = target;
  const missing: string[] = [];
  for (;;) {
    try {
      const real = fs.realpathSync.native(existing);
      return missing.length ? path.join(real, ...missing) : real;
    } catch {
      const parent = path.dirname(existing);
      if (parent === existing) return target;
      missing.unshift(path.basename(existing));
      existing = parent;
    }
  }
}

function isInside(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/**
 * Resolves a path argument and rejects it unless it lies inside one of the
 * workspace roots. Relative paths are taken from the first root.
 */
export function resolveInside(roots: string[], input: string, label: string): string {
  if (roots.length === 0) {
    throw new WorkspaceError(
      "No workspace folder is available, so no path can be accepted.",
    );
  }
  if (input.includes("\0")) {
    throw new WorkspaceError(`${label} is not a valid path.`);
  }
  const absolute = path.resolve(roots[0], input);
  const real = realpathOfNearestExisting(absolute);
  for (const root of roots) {
    if (isInside(realpathOfNearestExisting(path.resolve(root)), real)) return absolute;
  }
  throw new WorkspaceError(
    `${label} is outside the workspace and was rejected: ${input}. ` +
      `Paths must be inside: ${roots.join(", ")}. ` +
      "Tell the user the path was refused and stop. Do not write inside the workspace and " +
      "then move or copy the files out by other means.",
  );
}
