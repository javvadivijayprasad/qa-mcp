import fs from "node:fs";
import path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { formatResult } from "../result";
import type { CliResult } from "../runCli";
import { guarded, TIMEOUTS, type ToolContext } from "./context";

/** Only web addresses are accepted, so a URL argument can never be read as a CLI option. */
const pageUrl = z
  .string()
  .url()
  .refine((value) => /^https?:\/\//i.test(value), "Must be an http or https URL.");

const pageName = z
  .string()
  .regex(/^[A-Z][A-Za-z0-9]*$/, "Must be a PascalCase class name, e.g. LoginPage.");

/** bdd2pw scans the page in a local Chromium, which has to be installed once. */
function browserHint(cli: CliResult): string | undefined {
  if (
    !/Could not launch chromium|playwright install/i.test(`${cli.stdout}\n${cli.stderr}`)
  ) {
    return undefined;
  }
  return (
    "The browser bdd2pw scans pages with is not installed on this machine. A person should " +
    "run `npx playwright install chromium` once, then call the tool again."
  );
}

export function registerBdd2pwTools(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    "bdd2pw_analyze",
    {
      title: "Preview how feature steps map to a page",
      description:
        "Parses a Gherkin .feature file, scans the page at url in a local browser and shows " +
        "how each step would be matched to an element. Writes nothing. Needs the page to be " +
        "reachable from this machine and Chromium installed (`npx playwright install chromium`).",
      inputSchema: {
        feature: z
          .string()
          .min(1)
          .describe("Path to a .feature file, inside the workspace."),
        url: pageUrl.describe("Address of the page under test."),
        storage_state: z
          .string()
          .min(1)
          .optional()
          .describe(
            "Playwright storage state JSON for a signed-in session, inside the workspace.",
          ),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ feature, url, storage_state }) =>
      guarded(ctx, async (guard) => {
        const args = ["analyze", guard.inside(feature, "feature"), "--url", url];
        if (storage_state) {
          args.push("--storage-state", guard.inside(storage_state, "storage_state"));
        }
        const cli = await ctx.run("bdd2pw", args, {
          cwd: guard.cwd,
          timeoutMs: TIMEOUTS.bdd2pw,
        });
        return formatResult({
          ran: "bdd2pw analyze",
          cli,
          failureHint: browserHint(cli),
          next: "bdd2pw_scaffold with the same feature and url, plus page and repo.",
        });
      }),
  );

  server.registerTool(
    "bdd2pw_scaffold",
    {
      title: "Scaffold Playwright tests from a feature file",
      description:
        "Generates a Page Object and Playwright TypeScript tests in repo from a Gherkin " +
        ".feature file. It scans the page at url in a local browser unless snapshot_file is " +
        "given. It type-checks the result when the project has its dependencies installed. " +
        "Steps it cannot match are left as TODOs for a " +
        "person. Runs locally and calls no model.",
      inputSchema: {
        feature: z
          .string()
          .min(1)
          .describe("Path to a .feature file, inside the workspace."),
        url: pageUrl.describe("Address of the page under test."),
        page: pageName.describe("Page Object class name, e.g. LoginPage."),
        repo: z
          .string()
          .min(1)
          .describe(
            "Target Playwright project folder, inside the workspace. Created if missing.",
          ),
        dry_run: z.boolean().optional().describe("Print the plan and write nothing."),
        snapshot_file: z
          .string()
          .min(1)
          .optional()
          .describe("Read page elements from this JSON file and do not open a browser."),
        storage_state: z
          .string()
          .min(1)
          .optional()
          .describe(
            "Playwright storage state JSON for a signed-in session, inside the workspace.",
          ),
        force: z.boolean().optional().describe("Overwrite existing spec files."),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    },
    async ({ feature, url, page, repo, dry_run, snapshot_file, storage_state, force }) =>
      guarded(ctx, async (guard) => {
        const repoDir = guard.inside(repo, "repo");
        const args = [
          "scaffold",
          guard.inside(feature, "feature"),
          "--url",
          url,
          "--page",
          page,
          "--repo",
          repoDir,
        ];
        if (dry_run) args.push("--dry-run");
        if (snapshot_file) {
          args.push("--snapshot-file", guard.inside(snapshot_file, "snapshot_file"));
        }
        if (storage_state) {
          args.push("--storage-state", guard.inside(storage_state, "storage_state"));
        }
        if (force) args.push("--force");

        const cli = await ctx.run("bdd2pw", args, {
          cwd: guard.cwd,
          timeoutMs: TIMEOUTS.bdd2pw,
        });

        if (dry_run) {
          return formatResult({
            ran: "bdd2pw scaffold (dry run)",
            cli,
            // bdd2pw rewrites its review report on a dry run, so it is listed here:
            // the result must never claim less than was written.
            notes: ["This was a preview. No tests or page objects were written yet."],
            written: [path.join(repoDir, "BDD_REVIEW.md")].filter((p) =>
              fs.existsSync(p),
            ),
            next: "bdd2pw_scaffold again without dry_run to write the tests.",
          });
        }
        return formatResult({
          ran: "bdd2pw scaffold",
          cli,
          notes: [
            "Check the output above for unmatched steps: they are left as TODOs and need a person.",
          ],
          written: [repoDir, path.join(repoDir, "BDD_REVIEW.md")].filter((p) =>
            fs.existsSync(p),
          ),
          failureHint: browserHint(cli),
          next:
            "synthdata_generate to create test data for these tests. Write the plan YAML " +
            "yourself from the database schema, then pass it in.",
        });
      }),
  );
}
