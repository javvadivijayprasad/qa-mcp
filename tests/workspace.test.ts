import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resolveInside, rootsFromUris, WorkspaceError } from "../src/workspace";

let base: string;
let root: string;
let outside: string;

beforeAll(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "qa-mcp-ws-")));
  root = path.join(base, "workspace");
  outside = path.join(base, "outside");
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.mkdirSync(outside);
  // A junction needs no special rights on Windows; elsewhere this is a plain symlink.
  fs.symlinkSync(outside, path.join(root, "link-out"), "junction");
});

afterAll(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

describe("resolveInside", () => {
  it("accepts a relative path and anchors it at the first root", () => {
    expect(resolveInside([root], "src", "input_dir")).toBe(path.join(root, "src"));
  });

  it("accepts an absolute path inside the root", () => {
    const target = path.join(root, "src");
    expect(resolveInside([root], target, "input_dir")).toBe(target);
  });

  it("accepts the root itself", () => {
    expect(resolveInside([root], ".", "repo")).toBe(root);
  });

  it("accepts a folder that does not exist yet", () => {
    const target = path.join(root, "new", "deep", "out");
    expect(resolveInside([root], "new/deep/out", "output_dir")).toBe(target);
  });

  it("rejects an absolute path outside the root", () => {
    expect(() => resolveInside([root], outside, "output_dir")).toThrow(WorkspaceError);
  });

  it("rejects a relative path that climbs out", () => {
    expect(() => resolveInside([root], "../outside", "output_dir")).toThrow(
      /outside the workspace/,
    );
    expect(() => resolveInside([root], "src/../../outside/x", "db")).toThrow(
      WorkspaceError,
    );
  });

  it("rejects a sibling folder whose name starts with the root's name", () => {
    expect(() => resolveInside([root], `${root}-other`, "repo")).toThrow(WorkspaceError);
  });

  it("rejects a link inside the root that points outside it", () => {
    expect(() => resolveInside([root], "link-out", "output_dir")).toThrow(WorkspaceError);
    expect(() => resolveInside([root], "link-out/new/file.db", "db")).toThrow(
      WorkspaceError,
    );
  });

  it("accepts a path inside a second root", () => {
    expect(resolveInside([root, outside], outside, "repo")).toBe(outside);
  });

  it("rejects every path when there is no root", () => {
    expect(() => resolveInside([], "src", "input_dir")).toThrow(WorkspaceError);
  });

  it("names the argument in the message", () => {
    expect(() => resolveInside([root], outside, "csv_dir")).toThrow(/csv_dir/);
  });
});

describe("rootsFromUris", () => {
  it("keeps file roots and drops the rest", () => {
    const uri = pathToFileURL(root).href;
    expect(rootsFromUris([uri, "https://example.com/x", "not a uri"])).toEqual([root]);
  });
});
