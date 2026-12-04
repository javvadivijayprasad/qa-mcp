import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { CliResult } from "./runCli";

export interface ResultParts {
  /** What ran, in plain words, e.g. "sel2pw analyze". */
  ran: string;
  cli: CliResult;
  /** Lines placed after the CLI output and before the file list. */
  notes?: string[];
  /** Paths this call wrote. Ignored when the CLI failed. */
  written?: string[];
  /** Plain advice shown when the CLI failed, e.g. how to install a missing browser. */
  failureHint?: string;
  /**
   * Set when the CLI exited with code 0 but did not do the work, e.g. it declined to
   * overwrite a file. The result is then reported as an error with this as its reason.
   */
  problem?: string;
  /** The sensible next tool when the call succeeded. */
  next: string;
}

/**
 * Builds the text every tool returns. It always ends with the paths written and
 * one line naming the next tool, so an assistant can follow the chain.
 */
export function formatResult(parts: ResultParts): CallToolResult {
  const { ran, cli } = parts;
  const ok = cli.code === 0 && !cli.timedOut && !parts.problem;
  const lines: string[] = [];

  if (ok) lines.push(`${ran} finished.`);
  else if (parts.problem && cli.code === 0 && !cli.timedOut)
    lines.push(`${ran} did not do the work: ${parts.problem}`);
  else if (cli.timedOut)
    lines.push(`${ran} was stopped because it ran past its time limit.`);
  else lines.push(`${ran} failed with exit code ${cli.code ?? "unknown"}.`);

  if (cli.stdout) lines.push("", cli.stdout);
  if (cli.stderr) lines.push("", ok ? "Messages:" : "Error output:", cli.stderr);

  if (ok && parts.notes?.length) lines.push("", ...parts.notes);
  if (!ok && parts.failureHint) lines.push("", parts.failureHint);

  const written = ok ? (parts.written ?? []) : [];
  lines.push("");
  if (ok) {
    lines.push(written.length ? "Files written:" : "Files written: none");
    for (const p of written) lines.push(`- ${p}`);
    lines.push(`Next: ${parts.next}`);
  } else {
    lines.push(
      "Files written: not confirmed, because the command did not finish cleanly.",
    );
    lines.push("Next: fix the problem reported above, then call the same tool again.");
  }

  return { content: [{ type: "text", text: lines.join("\n") }], isError: !ok };
}

/** A refusal that happens before any CLI starts, such as a path outside the workspace. */
export function refusal(message: string): CallToolResult {
  return { content: [{ type: "text", text: message }], isError: true };
}
