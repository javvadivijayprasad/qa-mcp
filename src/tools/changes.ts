import fs from "node:fs";
import path from "node:path";

/** A file's path mapped to a stamp that changes when the file is rewritten. */
export type FileStamps = Map<string, string>;

const MAX_FILES = 5_000;
const SKIPPED_FOLDERS = new Set(["node_modules", ".git"]);

function stamp(file: string): string | null {
  try {
    const stat = fs.statSync(file);
    return `${stat.mtimeMs}:${stat.size}`;
  } catch {
    return null;
  }
}

/** Records every file under dir (or the one file, if it is a file). Empty when it is missing. */
export function stampFiles(target: string): FileStamps {
  const stamps: FileStamps = new Map();
  let isFile = false;
  try {
    isFile = fs.statSync(target).isFile();
  } catch {
    return stamps;
  }
  if (isFile) {
    const own = stamp(target);
    if (own) stamps.set(target, own);
    return stamps;
  }
  const pending = [target];
  while (pending.length && stamps.size < MAX_FILES) {
    const dir = pending.pop() as string;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED_FOLDERS.has(entry.name)) pending.push(full);
      } else if (entry.isFile()) {
        const own = stamp(full);
        if (own) stamps.set(full, own);
      }
    }
  }
  return stamps;
}

/**
 * The files created or rewritten since `before` was taken. Used where a CLI's
 * own account of what it wrote cannot be relied on, such as a dry run.
 */
export function changedSince(before: FileStamps, target: string): string[] {
  const changed: string[] = [];
  for (const [file, now] of stampFiles(target)) {
    if (before.get(file) !== now) changed.push(file);
  }
  return changed.sort();
}
