import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ListRootsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { CliName, CliOptions, CliResult } from "../src/runCli";
import { createServer } from "../src/server";

interface Call {
  cli: CliName;
  args: string[];
  options: CliOptions;
}

let base: string;
let root: string;
let outside: string;
let calls: Call[] = [];
let nextResult: CliResult;
let onRun: (() => void) | undefined;
const open: Client[] = [];

const OK: CliResult = { code: 0, stdout: "cli output", stderr: "", timedOut: false };

beforeAll(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "qa-mcp-srv-")));
  root = path.join(base, "workspace");
  outside = path.join(base, "outside");
  fs.mkdirSync(path.join(root, "selenium"), { recursive: true });
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(root, "login.feature"), "Feature: Login\n");
  fs.writeFileSync(path.join(root, "schema.sql"), "CREATE TABLE t (id INTEGER);\n");
  fs.writeFileSync(path.join(root, "plan.yaml"), "tables: {}\n");
});

afterEach(async () => {
  calls = [];
  onRun = undefined;
  await Promise.all(open.splice(0).map((client) => client.close()));
});

afterAll(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

/** Connects a client to a server whose CLI runner only records what it was asked to start. */
async function connect(
  mode: "client-roots" | "fixed-roots" = "fixed-roots",
): Promise<Client> {
  nextResult = OK;
  const server = createServer({
    run: async (cli, args, options) => {
      calls.push({ cli, args, options });
      onRun?.();
      return nextResult;
    },
    roots: mode === "fixed-roots" ? async () => [root] : undefined,
  });
  const client = new Client(
    { name: "test-client", version: "0.0.0" },
    { capabilities: mode === "client-roots" ? { roots: {} } : {} },
  );
  if (mode === "client-roots") {
    client.setRequestHandler(ListRootsRequestSchema, async () => ({
      roots: [{ uri: pathToFileURL(root).href, name: "workspace" }],
    }));
  }
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  open.push(client);
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown>) {
  const result = await client.callTool({ name, arguments: args });
  const content = result.content as Array<{ type: string; text: string }>;
  return {
    isError: result.isError === true,
    text: content.map((c) => c.text).join("\n"),
  };
}

describe("tool list", () => {
  it("offers exactly five tools", async () => {
    const { tools } = await (await connect()).listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "bdd2pw_analyze",
      "bdd2pw_scaffold",
      "sel2pw_analyze",
      "sel2pw_convert",
      "synthdata_generate",
    ]);
  });

  it("marks only the analyze tools as read-only", async () => {
    const { tools } = await (await connect()).listTools();
    const readOnly = tools
      .filter((t) => t.annotations?.readOnlyHint === true)
      .map((t) => t.name);
    expect(readOnly.sort()).toEqual(["bdd2pw_analyze", "sel2pw_analyze"]);
    for (const tool of tools.filter((t) => !readOnly.includes(t.name))) {
      expect(tool.annotations?.readOnlyHint, tool.name).toBe(false);
    }
  });

  it("has no tool that can approve anything or start an agent run", async () => {
    const { tools } = await (await connect()).listTools();
    for (const tool of tools) {
      const words = `${tool.name} ${tool.title ?? ""} ${tool.description ?? ""}`;
      expect(words, tool.name).not.toMatch(/approv|attest|\baqa\b/i);
      const fields = Object.keys((tool.inputSchema.properties ?? {}) as object).join(" ");
      expect(fields, tool.name).not.toMatch(/approv|decision/i);
    }
  });

  it("offers no option that would call a model or take an API key", async () => {
    const { tools } = await (await connect()).listTools();
    for (const tool of tools) {
      const fields = Object.keys((tool.inputSchema.properties ?? {}) as object).join(" ");
      expect(fields, tool.name).not.toMatch(/llm|model|provider|key|token/i);
    }
  });
});

describe("workspace guard through a real tool call", () => {
  const cases: Array<[string, Record<string, unknown>]> = [
    ["sel2pw_analyze", { input_dir: "../outside" }],
    ["sel2pw_convert", { input_dir: "selenium", output_dir: "../outside/pw" }],
    ["bdd2pw_analyze", { feature: "../outside/x.feature", url: "https://example.com" }],
    [
      "bdd2pw_scaffold",
      {
        feature: "login.feature",
        url: "https://example.com",
        page: "LoginPage",
        repo: "..",
      },
    ],
    [
      "bdd2pw_scaffold",
      {
        feature: "login.feature",
        url: "https://example.com",
        page: "LoginPage",
        repo: "pw",
        snapshot_file: "../outside/snap.json",
      },
    ],
    [
      "synthdata_generate",
      { schema: "schema.sql", plan: "plan.yaml", db: "../outside/x.db" },
    ],
    [
      "synthdata_generate",
      { schema: "schema.sql", plan: "plan.yaml", csv_dir: "../outside" },
    ],
  ];

  it.each(cases)("%s rejects a path outside the workspace", async (name, args) => {
    const result = await call(await connect(), name, args);
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/outside the workspace/);
    expect(calls).toHaveLength(0);
  });

  it("rejects an absolute path outside the workspace", async () => {
    const result = await call(await connect(), "sel2pw_analyze", { input_dir: outside });
    expect(result.isError).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it("uses the folders the client sends as the workspace", async () => {
    const client = await connect("client-roots");
    const inside = await call(client, "sel2pw_analyze", { input_dir: "selenium" });
    expect(inside.isError).toBe(false);
    expect(calls[0].args).toEqual(["analyze", path.join(root, "selenium")]);
    expect(calls[0].options.cwd).toBe(root);

    const escaped = await call(client, "sel2pw_analyze", { input_dir: outside });
    expect(escaped.isError).toBe(true);
    expect(calls).toHaveLength(1);
  });
});

describe("arguments passed to the CLIs", () => {
  it("sel2pw_convert maps every option", async () => {
    await call(await connect(), "sel2pw_convert", {
      input_dir: "selenium",
      output_dir: "pw",
      dry_run: true,
      lang: "csharp",
      bdd_mode: "flatten",
      pom_style: "factory",
      validate: true,
    });
    expect(calls[0].cli).toBe("sel2pw");
    expect(calls[0].args).toEqual([
      "convert",
      path.join(root, "selenium"),
      "--out",
      path.join(root, "pw"),
      "--dry-run",
      "--lang",
      "csharp",
      "--bdd-mode",
      "flatten",
      "--pom-style",
      "factory",
      "--validate",
    ]);
  });

  it("sel2pw_convert sends only the required arguments by default", async () => {
    await call(await connect(), "sel2pw_convert", {
      input_dir: "selenium",
      output_dir: "pw",
    });
    expect(calls[0].args).toEqual([
      "convert",
      path.join(root, "selenium"),
      "--out",
      path.join(root, "pw"),
    ]);
  });

  it("bdd2pw_scaffold maps every option", async () => {
    await call(await connect(), "bdd2pw_scaffold", {
      feature: "login.feature",
      url: "https://www.saucedemo.com/",
      page: "LoginPage",
      repo: "pw",
      dry_run: true,
      spec_name: "login-bdd",
      snapshot_file: "snap.json",
      storage_state: "state.json",
      force: true,
    });
    expect(calls[0].cli).toBe("bdd2pw");
    expect(calls[0].args).toEqual([
      "scaffold",
      path.join(root, "login.feature"),
      "--url",
      "https://www.saucedemo.com/",
      "--page",
      "LoginPage",
      "--repo",
      path.join(root, "pw"),
      "--dry-run",
      "--spec-name",
      "login-bdd",
      "--snapshot-file",
      path.join(root, "snap.json"),
      "--storage-state",
      path.join(root, "state.json"),
      "--force",
    ]);
  });

  it("bdd2pw_analyze maps its arguments", async () => {
    await call(await connect(), "bdd2pw_analyze", {
      feature: "login.feature",
      url: "https://www.saucedemo.com/",
    });
    expect(calls[0].args).toEqual([
      "analyze",
      path.join(root, "login.feature"),
      "--url",
      "https://www.saucedemo.com/",
    ]);
  });

  it("synthdata_generate maps every option", async () => {
    await call(await connect(), "synthdata_generate", {
      schema: "schema.sql",
      plan: "plan.yaml",
      db: "out/data.db",
      csv_dir: "out/csv",
      sql_file: "out/data.sql",
      seed: 42,
      profile: "edge",
    });
    expect(calls[0].cli).toBe("synthdata");
    expect(calls[0].args).toEqual([
      "generate",
      "-s",
      path.join(root, "schema.sql"),
      "-P",
      path.join(root, "plan.yaml"),
      "-o",
      path.join(root, "out", "data.db"),
      "--csv",
      path.join(root, "out", "csv"),
      "--sql",
      path.join(root, "out", "data.sql"),
      "--seed",
      "42",
      "--profile",
      "edge",
    ]);
  });

  it("never passes a model option, whatever the tool", async () => {
    const client = await connect();
    await call(client, "sel2pw_convert", { input_dir: "selenium", output_dir: "pw" });
    await call(client, "bdd2pw_scaffold", {
      feature: "login.feature",
      url: "https://example.com",
      page: "LoginPage",
      repo: "pw",
    });
    await call(client, "synthdata_generate", {
      schema: "schema.sql",
      plan: "plan.yaml",
      db: "d.db",
    });
    expect(calls).toHaveLength(3);
    for (const c of calls)
      expect(c.args.join(" ")).not.toMatch(/llm|--key|-k\b|provider/);
    expect(calls[2].args[0]).toBe("generate");
  });

  it.each([
    ["a url that looks like an option", { url: "--llm" }],
    ["a non-web url", { url: "file:///etc/passwd" }],
    ["a page name that looks like an option", { page: "--force" }],
    ["a spec name that looks like an option", { spec_name: "--force" }],
    ["a spec name that is a path", { spec_name: "../../outside" }],
  ])("bdd2pw_scaffold refuses %s", async (_label, override) => {
    const result = await call(await connect(), "bdd2pw_scaffold", {
      feature: "login.feature",
      url: "https://example.com",
      page: "LoginPage",
      repo: "pw",
      ...override,
    });
    expect(result.isError).toBe(true);
    expect(calls).toHaveLength(0);
  });
});

describe("result text", () => {
  it("ends with the files written and the next tool", async () => {
    const result = await call(await connect(), "sel2pw_analyze", {
      input_dir: "selenium",
    });
    const lines = result.text.trimEnd().split("\n");
    expect(result.text).toContain("cli output");
    expect(lines.at(-2)).toBe("Files written: none");
    expect(lines.at(-1)).toMatch(/^Next: sel2pw_convert/);
  });

  it("sel2pw_convert says it is a skeleton and gives the stub and TODO counts", async () => {
    const client = await connect();
    const out = path.join(root, "pw-counts");
    onRun = () => {
      fs.mkdirSync(path.join(out, "tests"), { recursive: true });
      fs.writeFileSync(
        path.join(out, "conversion-result.json"),
        JSON.stringify({
          stats: { stubbed: 3, failed: 1, manualReviewItems: 5, warningItems: 2 },
        }),
      );
      fs.writeFileSync(path.join(out, "CONVERSION_REVIEW.md"), "# Conversion Review\n");
      fs.writeFileSync(
        path.join(out, "tests", "a.spec.ts"),
        "// TODO(sel2pw): one\n// TODO(sel2pw): two\n",
      );
    };
    const result = await call(client, "sel2pw_convert", {
      input_dir: "selenium",
      output_dir: "pw-counts",
    });
    expect(result.isError).toBe(false);
    expect(result.text).toMatch(/skeleton for human cleanup, not a finished migration/);
    expect(result.text).toContain("Stubbed files: 3. Failed files: 1.");
    expect(result.text).toContain(
      "Items needing manual rewrite: 5. Warnings to double-check: 2.",
    );
    expect(result.text).toContain("TODO(sel2pw) markers in the generated code: 2.");
    expect(result.text).toContain(`- ${out}`);
    expect(result.text).toContain(`- ${path.join(out, "CONVERSION_REVIEW.md")}`);
    expect(result.text.trimEnd().split("\n").at(-1)).toMatch(/^Next: bdd2pw_scaffold/);
  });

  it("a dry run reports no converted files and points back at the same tool", async () => {
    const result = await call(await connect(), "sel2pw_convert", {
      input_dir: "selenium",
      output_dir: "pw-dry",
      dry_run: true,
    });
    expect(result.text).toContain("Files written: none");
    expect(result.text.trimEnd().split("\n").at(-1)).toMatch(
      /^Next: sel2pw_convert again/,
    );
  });

  it("a sel2pw dry run lists the local log only when that call changed it", async () => {
    const client = await connect();
    const log = path.join(root, ".sel2pw", "telemetry.db");
    fs.mkdirSync(path.dirname(log), { recursive: true });
    fs.writeFileSync(log, "old");
    const args = { input_dir: "selenium", output_dir: "pw-dry", dry_run: true };

    const untouched = await call(client, "sel2pw_convert", args);
    expect(untouched.text).toContain("Files written: none");

    onRun = () => fs.writeFileSync(log, "newer content");
    const touched = await call(client, "sel2pw_convert", args);
    expect(touched.text).toContain(`- ${log}`);
    fs.rmSync(path.dirname(log), { recursive: true, force: true });
  });

  it("a bdd2pw dry run lists exactly the files that changed on disk", async () => {
    const client = await connect();
    const repo = path.join(root, "bdd-dry");
    fs.mkdirSync(path.join(repo, "tests"), { recursive: true });
    fs.writeFileSync(path.join(repo, "tests", "login.spec.ts"), "// existing\n");
    onRun = () => {
      fs.writeFileSync(path.join(repo, "BDD_REVIEW.md"), "# Review\n");
      fs.writeFileSync(path.join(repo, "tsconfig.json"), "{}\n");
    };
    const result = await call(client, "bdd2pw_scaffold", {
      feature: "login.feature",
      url: "https://example.com",
      page: "LoginPage",
      repo: "bdd-dry",
      dry_run: true,
    });
    expect(result.isError).toBe(false);
    expect(result.text).toContain(`- ${path.join(repo, "BDD_REVIEW.md")}`);
    expect(result.text).toContain(`- ${path.join(repo, "tsconfig.json")}`);
    expect(result.text).not.toContain(`- ${path.join(repo, "tests", "login.spec.ts")}`);
    expect(result.text).toContain("No tests or page objects were written yet.");
  });

  it("reports a declined overwrite as an error although bdd2pw exits with code 0", async () => {
    const client = await connect();
    nextResult = {
      code: 0,
      stdout:
        "[bdd2pw] Refused to overwrite tests\\login.spec.ts: spec file already exists. " +
        "Pass --force to override.",
      stderr: "",
      timedOut: false,
    };
    const result = await call(client, "bdd2pw_scaffold", {
      feature: "login.feature",
      url: "https://example.com",
      page: "LoginPage",
      repo: "pw",
    });
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/^bdd2pw scaffold did not do the work/);
    expect(result.text).toContain("spec_name");
    expect(result.text).toContain("Do not choose force yourself.");
    expect(result.text).not.toMatch(/Next: synthdata_generate/);
  });

  it("synthdata_generate lists each output it was asked for", async () => {
    const result = await call(await connect(), "synthdata_generate", {
      schema: "schema.sql",
      plan: "plan.yaml",
      db: "data.db",
      csv_dir: "csv",
    });
    expect(result.text).toContain(`- ${path.join(root, "data.db")}`);
    expect(result.text).toContain(`- ${path.join(root, "csv")}`);
    expect(result.text.trimEnd().split("\n").at(-1)).not.toMatch(/attest/i);
  });

  it("reports a failed command as an error and claims no files", async () => {
    const client = await connect();
    nextResult = { code: 1, stdout: "", stderr: "error: bad plan", timedOut: false };
    const result = await call(client, "synthdata_generate", {
      schema: "schema.sql",
      plan: "plan.yaml",
      db: "data.db",
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("failed with exit code 1");
    expect(result.text).toContain("error: bad plan");
    expect(result.text).not.toContain(`- ${path.join(root, "data.db")}`);
  });
});

describe("migrate_and_test prompt", () => {
  it("is the only prompt and walks the chain in order", async () => {
    const client = await connect();
    const { prompts } = await client.listPrompts();
    expect(prompts.map((p) => p.name)).toEqual(["migrate_and_test"]);

    const prompt = await client.getPrompt({
      name: "migrate_and_test",
      arguments: {
        selenium_dir: "selenium",
        output_dir: "pw",
        feature: "login.feature",
        url: "https://www.saucedemo.com/",
        schema: "schema.sql",
      },
    });
    const text = (prompt.messages[0].content as { text: string }).text;
    const order = [
      "sel2pw_analyze",
      "sel2pw_convert",
      "bdd2pw_analyze",
      "bdd2pw_scaffold",
      "synthdata_generate",
    ].map((name) => text.indexOf(name));
    expect(order.every((position) => position >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(text).toMatch(/skeleton for human cleanup/);
    expect(text).not.toMatch(/attestqa_|approv/i);
  });

  it("works with only the two required arguments", async () => {
    const prompt = await (
      await connect()
    ).getPrompt({
      name: "migrate_and_test",
      arguments: { selenium_dir: "selenium", output_dir: "pw" },
    });
    const text = (prompt.messages[0].content as { text: string }).text;
    expect(text).toContain("Ask me for a .feature file");
  });
});
