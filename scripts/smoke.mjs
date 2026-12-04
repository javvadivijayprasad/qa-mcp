// Smoke checks against the real CLIs, through the built server over stdio.
//
//   node scripts/smoke.mjs                 offline checks (sel2pw, synthdata)
//   node scripts/smoke.mjs --online        also scaffolds against SauceDemo (needs network and a browser)
//
// The sel2pw sample is not in the npm package. Point SEL2PW_EXAMPLE at a checkout of
// sel2pw's examples/functional-equivalence-target, or keep the sel2pw repository in
// ../Converter beside this one.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ListRootsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const work = path.join(repo, ".smoke");
const online = process.argv.includes("--online");
const example =
  process.env.SEL2PW_EXAMPLE ??
  path.resolve(repo, "..", "Converter", "examples", "functional-equivalence-target");

let failures = 0;
function check(label, ok, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${ok || !detail ? "" : `\n      ${detail}`}`);
  if (!ok) failures++;
}

fs.rmSync(work, { recursive: true, force: true });
fs.mkdirSync(work, { recursive: true });

const client = new Client({ name: "qa-mcp-smoke", version: "0.0.0" }, { capabilities: { roots: {} } });
client.setRequestHandler(ListRootsRequestSchema, async () => ({
  roots: [{ uri: pathToFileURL(work).href, name: "smoke" }],
}));
await client.connect(
  new StdioClientTransport({
    command: process.execPath,
    args: [path.join(repo, "dist", "index.js")],
    cwd: repo,
    stderr: "inherit",
  }),
);

async function call(name, args) {
  const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 15 * 60_000 });
  return { isError: result.isError === true, text: result.content.map((c) => c.text).join("\n") };
}

try {
  // --- the server itself -------------------------------------------------------
  const { tools } = await client.listTools();
  check(
    "server starts over stdio and lists five tools",
    tools.length === 5,
    tools.map((t) => t.name).join(", "),
  );

  const escape = await call("sel2pw_analyze", { input_dir: repo });
  check("a path outside the workspace is rejected", escape.isError && /outside the workspace/.test(escape.text));

  // --- sel2pw ------------------------------------------------------------------
  if (!fs.existsSync(example)) {
    check("sel2pw sample found", false, `not found: ${example} (set SEL2PW_EXAMPLE)`);
  } else {
    fs.cpSync(example, path.join(work, "selenium"), { recursive: true });

    const analyze = await call("sel2pw_analyze", { input_dir: "selenium" });
    check("sel2pw_analyze reports the scan", !analyze.isError && /Files scanned/.test(analyze.text), analyze.text);
    check("sel2pw_analyze writes nothing", !fs.existsSync(path.join(work, "playwright")));

    const dry = await call("sel2pw_convert", { input_dir: "selenium", output_dir: "playwright", dry_run: true });
    check("sel2pw_convert dry run converts nothing", !dry.isError && !fs.existsSync(path.join(work, "playwright")), dry.text);
    // sel2pw before 2.2.0 wrote .sel2pw/telemetry.db on a dry run; the result must match the disk either way.
    const logOnDisk = fs.existsSync(path.join(work, ".sel2pw", "telemetry.db"));
    check(
      "the dry run result matches what is on disk",
      logOnDisk ? /\.sel2pw[\\/]telemetry\.db/.test(dry.text) : /Files written: none/.test(dry.text),
      dry.text,
    );

    const convert = await call("sel2pw_convert", { input_dir: "selenium", output_dir: "playwright" });
    check("sel2pw_convert succeeds", !convert.isError, convert.text);
    check(
      "the output folder exists with its review report",
      fs.existsSync(path.join(work, "playwright", "CONVERSION_REVIEW.md")),
    );
    check(
      "the result says skeleton and gives stub and TODO counts",
      /skeleton for human cleanup/.test(convert.text) &&
        /Stubbed files: \d+/.test(convert.text) &&
        /TODO\(sel2pw\) markers in the generated code: \d+/.test(convert.text),
      convert.text,
    );
    check("the result ends by naming the next tool", /\nNext: bdd2pw_scaffold[^\n]*$/.test(convert.text.trimEnd()));
  }

  // --- synthdata ---------------------------------------------------------------
  fs.mkdirSync(path.join(work, "data"));
  fs.writeFileSync(
    path.join(work, "data", "schema.sql"),
    [
      "CREATE TABLE customers (",
      "  customer_id INTEGER PRIMARY KEY,",
      "  email TEXT NOT NULL UNIQUE,",
      "  tier TEXT NOT NULL CHECK (tier IN ('STANDARD', 'GOLD'))",
      ");",
      "CREATE TABLE orders (",
      "  order_id INTEGER PRIMARY KEY,",
      "  customer_id INTEGER NOT NULL REFERENCES customers(customer_id),",
      "  order_total REAL NOT NULL,",
      "  ordered_on TEXT NOT NULL",
      ");",
      "",
    ].join("\n"),
  );
  fs.writeFileSync(
    path.join(work, "data", "plan.yaml"),
    [
      "tables:",
      "  customers:",
      "    rows: 50",
      "    columns:",
      "      customer_id: {gen: sequence}",
      '      email: {gen: template, format: "user{seq}@example.com", unique: true}',
      "      tier: {gen: choice, values: [STANDARD, GOLD], weights: [80, 20]}",
      "  orders:",
      "    rows: 200",
      "    columns:",
      "      order_id: {gen: sequence}",
      "      customer_id: {gen: fk, distribution: zipf}",
      "      order_total: {gen: float, min: 5, max: 500, round: 2}",
      "      ordered_on: {gen: date, start: 2026-01-01, end: 2026-06-30}",
      "",
    ].join("\n"),
  );

  const outputs = (run) => ({
    schema: "data/schema.sql",
    plan: "data/plan.yaml",
    db: `data/${run}/data.db`,
    csv_dir: `data/${run}/csv`,
    sql_file: `data/${run}/data.sql`,
    seed: 42,
  });
  fs.mkdirSync(path.join(work, "data", "run1"));
  fs.mkdirSync(path.join(work, "data", "run2"));
  const first = await call("synthdata_generate", outputs("run1"));
  const second = await call("synthdata_generate", outputs("run2"));
  check("synthdata_generate succeeds twice", !first.isError && !second.isError, first.text + second.text);

  if (!first.isError && !second.isError) {
    const files = (run) => {
      const dir = path.join(work, "data", run);
      return fs
        .readdirSync(dir, { recursive: true })
        .map(String)
        .filter((rel) => fs.statSync(path.join(dir, rel)).isFile())
        .sort();
    };
    const a = files("run1");
    const b = files("run2");
    const differing = a.filter(
      (rel) =>
        !b.includes(rel) ||
        !fs.readFileSync(path.join(work, "data", "run1", rel)).equals(fs.readFileSync(path.join(work, "data", "run2", rel))),
    );
    check(
      `seed 42 gives byte-identical output on two runs (${a.length} files)`,
      a.length >= 4 && a.length === b.length && differing.length === 0,
      `differing: ${differing.join(", ") || "file lists differ"}`,
    );
  }

  const negative = await call("synthdata_generate", {
    schema: "data/schema.sql",
    plan: "data/plan.yaml",
    csv_dir: "data/negative",
    profile: "negative",
  });
  check("the negative profile works without a database output", !negative.isError, negative.text);

  // --- bdd2pw (online) ---------------------------------------------------------
  if (online) {
    fs.writeFileSync(
      path.join(work, "login.feature"),
      [
        "Feature: Login",
        "",
        "  Scenario: Standard user signs in",
        '    Given I am on the login page',
        '    When I enter "standard_user" in the username field',
        '    And I enter "secret_sauce" in the password field',
        "    And I click the login button",
        '    Then I should see "Products"',
        "",
      ].join("\n"),
    );
    const url = "https://www.saucedemo.com/";
    const preview = await call("bdd2pw_analyze", { feature: "login.feature", url });
    check("bdd2pw_analyze previews the step matching", !preview.isError, preview.text);

    const scaffold = await call("bdd2pw_scaffold", { feature: "login.feature", url, page: "LoginPage", repo: "bdd" });
    check("bdd2pw_scaffold succeeds against SauceDemo", !scaffold.isError, scaffold.text);
    if (!scaffold.isError) {
      console.log(scaffold.text);
      const bdd = path.join(work, "bdd");

      const specs = () =>
        Object.fromEntries(
          fs.readdirSync(path.join(bdd, "tests")).map((n) => [n, fs.readFileSync(path.join(bdd, "tests", n), "utf8")]),
        );
      const firstSpecs = specs();
      const again = await call("bdd2pw_scaffold", { feature: "login.feature", url, page: "LoginPage", repo: "bdd" });
      check(
        "a second scaffold over the same spec is reported as an error and changes no spec",
        again.isError && JSON.stringify(specs()) === JSON.stringify(firstSpecs),
        again.text,
      );
      const beside = await call("bdd2pw_scaffold", {
        feature: "login.feature",
        url,
        page: "LoginPage",
        repo: "bdd",
        spec_name: "login-second",
      });
      check(
        "spec_name writes a second spec beside the first",
        !beside.isError && fs.existsSync(path.join(bdd, "tests", "login-second.spec.ts")),
        beside.text,
      );

      try {
        execFileSync("npm", ["install", "--no-audit", "--no-fund"], { cwd: bdd, stdio: "inherit", shell: true });
        execFileSync("npx", ["tsc", "--noEmit"], { cwd: bdd, stdio: "inherit", shell: true });
        check("the scaffolded project passes npx tsc --noEmit", true);
      } catch (err) {
        check("the scaffolded project passes npx tsc --noEmit", false, String(err.message));
      }
    }
  } else {
    console.log("SKIP  bdd2pw against SauceDemo (run with --online)");
  }
} finally {
  await client.close();
}

console.log(failures ? `\n${failures} check(s) failed.` : "\nAll checks passed.");
process.exit(failures ? 1 : 0);
