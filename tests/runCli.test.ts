import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { childEnv, CLIS, resolveBin, type CliName } from "../src/runCli";

describe("childEnv", () => {
  it("withholds model-provider keys and keeps everything else", () => {
    const env = childEnv({
      PATH: "/bin",
      ANTHROPIC_API_KEY: "a",
      OPENAI_API_KEY: "b",
      GOOGLE_API_KEY: "c",
      Gemini_Api_Key: "d",
      DATABASE_URL: "postgres://x",
    });
    expect(env.PATH).toBe("/bin");
    expect(env.DATABASE_URL).toBe("postgres://x");
    expect(Object.keys(env).filter((key) => /API_KEY/i.test(key))).toEqual([]);
  });
});

describe("resolveBin", () => {
  it.each(Object.keys(CLIS) as CliName[])("finds the script behind %s", (cli) => {
    const file = resolveBin(cli);
    expect(file.endsWith(".js")).toBe(true);
    expect(fs.existsSync(file)).toBe(true);
  });

  it("covers exactly the three CLIs this server may start", () => {
    expect(Object.keys(CLIS).sort()).toEqual(["bdd2pw", "sel2pw", "synthdata"]);
  });
});
