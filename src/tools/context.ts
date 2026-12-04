import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { refusal } from "../result";
import type { CliRunner } from "../runCli";
import { resolveInside, WorkspaceError, type RootsProvider } from "../workspace";

/** What every tool needs: a way to start a CLI and the workspace to stay inside. */
export interface ToolContext {
  run: CliRunner;
  roots: RootsProvider;
}

/** Checks path arguments against the workspace for one tool call. */
export interface PathGuard {
  /** The folder relative paths are taken from, also used as the CLI's working directory. */
  cwd: string;
  inside(input: string, label: string): string;
}

/**
 * Runs a tool body with a path guard. A path outside the workspace ends the call
 * with a refusal before any CLI is started.
 */
export async function guarded(
  ctx: ToolContext,
  body: (guard: PathGuard) => Promise<CallToolResult>,
): Promise<CallToolResult> {
  try {
    const roots = await ctx.roots();
    if (roots.length === 0) throw new WorkspaceError("No workspace folder is available.");
    return await body({
      cwd: roots[0],
      inside: (input, label) => resolveInside(roots, input, label),
    });
  } catch (err) {
    if (err instanceof WorkspaceError) return refusal(err.message);
    return refusal(
      `The tool could not run: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

const MINUTE = 60_000;
export const TIMEOUTS = {
  sel2pw: 10 * MINUTE,
  bdd2pw: 10 * MINUTE,
  synthdata: 5 * MINUTE,
} as const;
