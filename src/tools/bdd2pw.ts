import fs from "node:fs";
import path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { formatResult } from "../result";
import type { CliResult } from "../runCli";
import { changedSince, stampFiles } from "./changes";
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

/**
 * bdd2pw declines to replace an existing spec file unless told to, and still exits
 * with code 0. Without this check the call would be reported as a success.
 */
function refusedOverwrite(cli: CliResult): boolean {
  return /Refus(ed|ing) to overwrite/i.test(`${cli.stdout}\n${cli.stderr}`);
}

const OVERWRITE_HINT =
  "bdd2pw kept the existing spec file and wrote no tests. Ask the user which they want: " +
  "spec_name, to write the new tests to a different file (for example login-bdd), or " +
  "force, which replaces the existing file and deletes the tests in it. Do not choose " +
  "force yourself.";

const specName = z
  .string()
  .regex(
    /^[A-Za-z0-9][A-Za-z0-9_-]*$/,
    "Letters, digits, hyphens and underscores only, with no folder or file extension.",
  );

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
        "Steps it cannot match are left as TODOs for a person. It will not replace an " +
        "existing spec file unless force is set; use spec_name to write beside it. " +
        "Runs locally and calls no model.",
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
        dry_run: z
          .boolean()
          .optional()
          .describe(
            "Preview the plan without writing tests or page objects. bdd2pw may still " +
              "write its review report and project setup files; the result lists them.",
          ),
        spec_name: specName
          .optional()
          .describe(
            "Name for the spec file, without extension: writes tests/<spec_name>.spec.ts. " +
              "Use it when a spec with the default name already exists.",
          ),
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
        force: z
          .boolean()
          .optional()
          .describe(
            "Replace an existing spec file. The tests in it are lost. Only on the user's say-so.",
          ),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    },
    async ({
      feature,
      url,
      page,
      repo,
      dry_run,
      spec_name,
      snapshot_file,
      storage_state,
      force,
    }) =>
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
        if (spec_name) args.push("--spec-name", spec_name);
        if (snapshot_file) {
          args.push("--snapshot-file", guard.inside(snapshot_file, "snapshot_file"));
        }
        if (storage_state) {
          args.push("--storage-state", guard.inside(storage_state, "storage_state"));
        }
        if (force) args.push("--force");

        const before = stampFiles(repoDir);
        const cli = await ctx.run("bdd2pw", args, {
          cwd: guard.cwd,
          timeoutMs: TIMEOUTS.bdd2pw,
        });

        if (dry_run) {
          // bdd2pw writes its review report, and in a new folder the project setup
          // files, on a dry run. What changed on disk is listed, so the result never
          // claims less than was written.
          const changed = changedSince(before, repoDir);
          return formatResult({
            ran: "bdd2pw scaffold (dry run)",
            cli,
            notes: [
              "This was a preview. No tests or page objects were written yet." +
                (changed.length
                  ? " bdd2pw did write the report and setup files listed below."
                  : ""),
            ],
            written: changed,
            next: "bdd2pw_scaffold again without dry_run to write the tests.",
          });
        }
        if (refusedOverwrite(cli)) {
          return formatResult({
            ran: "bdd2pw scaffold",
            cli,
            problem:
              "a spec file with that name already exists, and it was not replaced.",
            failureHint: OVERWRITE_HINT,
            next: "",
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
