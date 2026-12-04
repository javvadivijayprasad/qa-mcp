import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

export interface MigrateArgs {
  selenium_dir: string;
  output_dir: string;
  feature?: string;
  url?: string;
  schema?: string;
}

/** The instructions an assistant follows to walk the chain from start to finish. */
export function migrateAndTestText(args: MigrateArgs): string {
  const feature = args.feature?.trim();
  const url = args.url?.trim();
  const schema = args.schema?.trim();
  const steps: string[] = [
    `1. Call sel2pw_analyze with input_dir "${args.selenium_dir}". Tell me in a few lines what it found.`,
    `2. Call sel2pw_convert with input_dir "${args.selenium_dir}" and output_dir "${args.output_dir}". ` +
      "Report the stub, manual-review and TODO counts exactly as the tool gives them, and the " +
      "path of the review report. The output is a skeleton for human cleanup: do not call the " +
      "migration finished.",
  ];

  if (feature && url) {
    steps.push(
      `3. Call bdd2pw_analyze with feature "${feature}" and url "${url}" to see how the steps match the page.`,
      `4. Call bdd2pw_scaffold with the same feature and url, repo "${args.output_dir}", and a ` +
        "PascalCase page name that fits the page. List any steps left as TODOs.",
    );
  } else {
    steps.push(
      "3. Ask me for a .feature file and the address of the page under test. When I give " +
        "them, call bdd2pw_analyze and then bdd2pw_scaffold into the converted project. If I " +
        "have none, skip this step and say so.",
    );
  }

  const n = steps.length + 1;
  if (schema) {
    steps.push(
      `${n}. Read the schema file "${schema}". Write a plan YAML file next to it yourself, ` +
        "following the format in the synthdata_generate description, then call " +
        "synthdata_generate with seed 42. Do not ask a model service to write the plan.",
    );
  } else {
    steps.push(
      `${n}. If the tests need database data, ask me for the SQL schema file. Write the plan ` +
        "YAML yourself, following the format in the synthdata_generate description, then call " +
        "synthdata_generate with seed 42. If no data is needed, skip this step and say so.",
    );
  }

  return [
    "Move my Selenium suite to Playwright and get it ready to test, using the qa tools in this order.",
    "",
    ...steps,
    "",
    "Rules:",
    "- Every path must be inside the workspace. If a tool rejects a path, tell me; do not look for another way to write the file.",
    "- After each tool, read its last line: it names the next tool.",
    "- Stop and tell me if a tool fails. Do not carry on with the later steps.",
    "- Finish by telling me what was written, " +
      "what a person still has to clean up, and how to run the tests with `npx playwright test`.",
  ].join("\n");
}

export function registerMigrateAndTestPrompt(server: McpServer): void {
  server.registerPrompt(
    "migrate_and_test",
    {
      title: "Move a Selenium suite to Playwright and test a story",
      description:
        "Walks through the chain: analyze and convert a Selenium suite, scaffold tests from a " +
        "feature file, and generate test data.",
      argsSchema: {
        selenium_dir: z
          .string()
          .describe("Selenium project folder, inside the workspace."),
        output_dir: z.string().describe("Folder for the new Playwright project."),
        feature: z.string().optional().describe("A .feature file for the story to test."),
        url: z.string().optional().describe("Address of the page under test."),
        schema: z
          .string()
          .optional()
          .describe("SQL schema file, if test data is needed."),
      },
    },
    (args) => ({
      messages: [
        { role: "user", content: { type: "text", text: migrateAndTestText(args) } },
      ],
    }),
  );
}
