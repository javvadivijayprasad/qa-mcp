import fs from "node:fs";
import path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { formatResult } from "../result";
import { changedSince, stampFiles } from "./changes";
import { guarded, TIMEOUTS, type ToolContext } from "./context";

interface ConversionStats {
  stubbed?: number;
  failed?: number;
  skipped?: number;
  manualReviewItems?: number;
  warningItems?: number;
}

/** Reads the counts sel2pw records in its own result file. Null when the file is absent. */
function readStats(outputDir: string): ConversionStats | null {
  try {
    const raw = fs.readFileSync(path.join(outputDir, "conversion-result.json"), "utf8");
    return (JSON.parse(raw) as { stats?: ConversionStats }).stats ?? null;
  } catch {
    return null;
  }
}

const TODO_MARKER = "TODO(sel2pw)";
const MAX_FILES_SCANNED = 5_000;

/** Counts the TODO markers sel2pw left in the generated TypeScript. */
function countTodoMarkers(outputDir: string): number {
  let count = 0;
  let scanned = 0;
  const pending = [outputDir];
  while (pending.length && scanned < MAX_FILES_SCANNED) {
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
        if (entry.name !== "node_modules" && entry.name !== ".git") pending.push(full);
      } else if (entry.isFile() && entry.name.endsWith(".ts")) {
        scanned++;
        try {
          count += fs.readFileSync(full, "utf8").split(TODO_MARKER).length - 1;
        } catch {
          // An unreadable file is skipped.
        }
      }
    }
  }
  return count;
}

const SKELETON_NOTICE =
  "Status: this is a skeleton for human cleanup, not a finished migration. " +
  "Do not report the migration as done.";

export function registerSel2pwTools(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    "sel2pw_analyze",
    {
      title: "Analyze a Selenium project",
      description:
        "Scans a Selenium project (Java or C#) and reports what a conversion to Playwright " +
        "TypeScript would cover. Writes nothing. Use it before sel2pw_convert.",
      inputSchema: {
        input_dir: z
          .string()
          .min(1)
          .describe("Selenium project folder, inside the workspace."),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ input_dir }) =>
      guarded(ctx, async (guard) => {
        const inputDir = guard.inside(input_dir, "input_dir");
        const cli = await ctx.run("sel2pw", ["analyze", inputDir], {
          cwd: guard.cwd,
          timeoutMs: TIMEOUTS.sel2pw,
        });
        return formatResult({
          ran: "sel2pw analyze",
          cli,
          next: "sel2pw_convert with the same input_dir and an output_dir (set dry_run to preview first).",
        });
      }),
  );

  server.registerTool(
    "sel2pw_convert",
    {
      title: "Convert a Selenium project to Playwright",
      description:
        "Converts a Selenium project (Java or C#) into a Playwright TypeScript project in " +
        "output_dir. The result is a skeleton that needs human review: it comes with a review " +
        "report and may contain stubs and TODO markers. Runs locally and calls no model.",
      inputSchema: {
        input_dir: z
          .string()
          .min(1)
          .describe("Selenium project folder, inside the workspace."),
        output_dir: z
          .string()
          .min(1)
          .describe("Folder for the Playwright project, inside the workspace."),
        dry_run: z
          .boolean()
          .optional()
          .describe("Preview the conversion and write nothing."),
        lang: z
          .enum(["java", "csharp"])
          .optional()
          .describe("Source language. Detected automatically when left out."),
        bdd_mode: z
          .enum(["preserve", "flatten"])
          .optional()
          .describe(
            "preserve keeps .feature files (default); flatten turns scenarios into tests.",
          ),
        pom_style: z
          .enum(["instance", "factory"])
          .optional()
          .describe("Page Object style. Default: instance."),
        validate: z
          .boolean()
          .optional()
          .describe("Type-check the generated project with tsc after converting."),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    async ({ input_dir, output_dir, dry_run, lang, bdd_mode, pom_style, validate }) =>
      guarded(ctx, async (guard) => {
        const inputDir = guard.inside(input_dir, "input_dir");
        const outputDir = guard.inside(output_dir, "output_dir");
        const args = ["convert", inputDir, "--out", outputDir];
        if (dry_run) args.push("--dry-run");
        if (lang) args.push("--lang", lang);
        if (bdd_mode) args.push("--bdd-mode", bdd_mode);
        if (pom_style) args.push("--pom-style", pom_style);
        if (validate) args.push("--validate");

        // sel2pw keeps a local log of conversion problems in its working folder.
        // Versions before 2.2.0 also wrote it on a dry run. It is listed whenever this
        // call changed it, so the result never claims less than was written.
        const localLog = path.join(guard.cwd, ".sel2pw", "telemetry.db");
        const logBefore = stampFiles(localLog);

        const cli = await ctx.run("sel2pw", args, {
          cwd: guard.cwd,
          timeoutMs: TIMEOUTS.sel2pw,
        });
        const logWritten = changedSince(logBefore, localLog);

        if (dry_run) {
          return formatResult({
            ran: "sel2pw convert (dry run)",
            cli,
            notes: [
              "This was a preview. Nothing was converted yet." +
                (logWritten.length
                  ? " sel2pw updated its local log, which is never uploaded."
                  : ""),
            ],
            written: logWritten,
            next: "sel2pw_convert again without dry_run to write the project.",
          });
        }

        const notes = [SKELETON_NOTICE];
        const written: string[] = [];
        if (cli.code === 0) {
          const stats = readStats(outputDir);
          const todos = countTodoMarkers(outputDir);
          if (stats) {
            notes.push(
              `Stubbed files: ${stats.stubbed ?? 0}. Failed files: ${stats.failed ?? 0}. ` +
                `Skipped files: ${stats.skipped ?? 0}.`,
              `Items needing manual rewrite: ${stats.manualReviewItems ?? 0}. ` +
                `Warnings to double-check: ${stats.warningItems ?? 0}.`,
            );
          } else {
            notes.push("Stub and review counts were not found; read the review report.");
          }
          notes.push(`${TODO_MARKER} markers in the generated code: ${todos}.`);
          written.push(outputDir);
          for (const name of [
            "CONVERSION_REVIEW.md",
            "MIGRATION_NOTES.md",
            "AI_HANDOFF.md",
          ]) {
            const file = path.join(outputDir, name);
            if (fs.existsSync(file)) written.push(file);
          }
          written.push(...logWritten);
          notes.push(
            "A person should read CONVERSION_REVIEW.md and clear the stubs and TODO markers " +
              "before the suite is trusted.",
          );
        }
        return formatResult({
          ran: "sel2pw convert",
          cli,
          notes,
          written,
          next:
            "bdd2pw_scaffold to add Playwright tests from a .feature file into the converted " +
            "project (bdd2pw_analyze previews the step matching first).",
        });
      }),
  );
}
