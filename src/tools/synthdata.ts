import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { formatResult } from "../result";
import { guarded, TIMEOUTS, type ToolContext } from "./context";

/**
 * The plan format, summarised from synthdata's own documentation. The assistant in
 * the conversation writes the plan, so it has to be able to read the format here.
 */
export const PLAN_GUIDE = `Plan file format (YAML), which you write yourself from the schema:

seed: 42
tables:
  <table>:                 # every table in the schema, parents before children
    rows: <int>
    columns:
      <col>: {gen: sequence}                              # primary keys
      <col>: {gen: fk}                                    # foreign keys; add ref: table.col when the schema declares none
      <col>: {gen: fk, distribution: zipf}                # skewed parent choice
      <col>: {gen: choice, values: [A, B], weights: [70, 30]}
      <col>: {gen: int, min: 1, max: 10}
      <col>: {gen: float, min: 0, max: 100, round: 2}
      <col>: {gen: lognormal, mu: 6.5, sigma: 1.0, round: 2, min: 49}
      <col>: {gen: date, start: 2025-01-01, end: 2026-07-01}
      <col>: {gen: datetime, start: 2025-01-01 00:00, end: 2026-07-01 23:59}
      <col>: {gen: template, format: "SKU-{seq:06d}"}
      <col>: {gen: const, value: X}
      <col>: {gen: faker, method: email}                  # name, first_name, last_name, email, phone_number, city, state, street_address, postcode, company, word, sentence, user_name, uuid
      <col>: {gen: expr, code: "row.min_salary * 1.5"}    # JS over the same row; for dates use addDays(row.d, 7), never +

Any column may add null_prob: 0.1 or unique: true. Columns left out get defaults from the schema.
Copy CHECK enumerations exactly into choice values, and never put null_prob on a NOT NULL column.`;

export function registerSynthdataTools(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    "synthdata_generate",
    {
      title: "Generate test data from a schema and a plan",
      description:
        "Generates synthetic test data with valid foreign keys from a SQL schema file and a " +
        "plan file. Give at least one output: db, csv_dir or sql_file. The same seed always " +
        "gives the same data. Runs locally and calls no model: write the plan file yourself " +
        "before calling this tool.\n\n" +
        PLAN_GUIDE,
      inputSchema: {
        schema: z
          .string()
          .min(1)
          .describe("SQL schema (DDL) file, inside the workspace."),
        plan: z.string().min(1).describe("Plan YAML file, inside the workspace."),
        db: z
          .string()
          .min(1)
          .optional()
          .describe(
            "SQLite database file to write. Not allowed with the negative profile.",
          ),
        csv_dir: z
          .string()
          .min(1)
          .optional()
          .describe("Folder for one CSV file per table."),
        sql_file: z
          .string()
          .min(1)
          .optional()
          .describe("File for SQL INSERT statements."),
        seed: z.number().int().optional().describe("Seed for reproducible output."),
        profile: z
          .enum(["functional", "edge", "negative", "volume"])
          .optional()
          .describe(
            "functional: realistic data (default). edge: boundary values. negative: " +
              "deliberately invalid rows, csv_dir or sql_file only. volume: large data sets.",
          ),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    async ({ schema, plan, db, csv_dir, sql_file, seed, profile }) =>
      guarded(ctx, async (guard) => {
        const args = [
          "generate",
          "-s",
          guard.inside(schema, "schema"),
          "-P",
          guard.inside(plan, "plan"),
        ];
        const written: string[] = [];
        if (db) {
          const file = guard.inside(db, "db");
          args.push("-o", file);
          written.push(file);
        }
        if (csv_dir) {
          const dir = guard.inside(csv_dir, "csv_dir");
          args.push("--csv", dir);
          written.push(dir);
        }
        if (sql_file) {
          const file = guard.inside(sql_file, "sql_file");
          args.push("--sql", file);
          written.push(file);
        }
        if (seed !== undefined) args.push("--seed", String(seed));
        if (profile) args.push("--profile", profile);

        const cli = await ctx.run("synthdata", args, {
          cwd: guard.cwd,
          timeoutMs: TIMEOUTS.synthdata,
        });
        return formatResult({
          ran: "synthdata generate",
          cli,
          written,
          next:
            "none: this is the last tool in the chain. Point the Playwright " +
            "tests at this data and run them with `npx playwright test` in the test project.",
        });
      }),
  );
}
