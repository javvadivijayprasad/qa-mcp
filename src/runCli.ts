import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/** The CLIs this server may start. Each is an ordinary npm dependency. */
export const CLIS = {
  sel2pw: { pkg: "@vijaypjavvadi/sel2pw", bin: "sel2pw" },
  bdd2pw: { pkg: "@vijaypjavvadi/bdd2pw", bin: "bdd2pw" },
  synthdata: { pkg: "@vijaypjavvadi/synthdata", bin: "synthdata" },
} as const;

export type CliName = keyof typeof CLIS;

export interface CliResult {
  /** Exit code, or null when the process was stopped or never started. */
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export interface CliOptions {
  cwd: string;
  timeoutMs: number;
}

export type CliRunner = (
  cli: CliName,
  args: string[],
  options: CliOptions,
) => Promise<CliResult>;

/** Model-provider keys are never passed on: no tool here may call a model. */
const WITHHELD_ENV = [
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "GOOGLE_API_KEY",
  "GEMINI_API_KEY",
];

const MAX_OUTPUT_CHARS = 20_000;

/** Environment for a child CLI: the server's own, minus model-provider keys. */
export function childEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...source, NO_COLOR: "1", FORCE_COLOR: "0" };
  for (const key of Object.keys(env)) {
    if (WITHHELD_ENV.includes(key.toUpperCase())) delete env[key];
  }
  return env;
}

/** Finds the JavaScript file behind a dependency's command, without using a shell shim. */
export function resolveBin(cli: CliName): string {
  const { pkg, bin } = CLIS[cli];
  for (const base of require.resolve.paths(pkg) ?? []) {
    const pkgDir = path.join(base, pkg);
    const manifestPath = path.join(pkgDir, "package.json");
    if (!fs.existsSync(manifestPath)) continue;
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as {
      bin?: string | Record<string, string>;
    };
    const rel = typeof manifest.bin === "string" ? manifest.bin : manifest.bin?.[bin];
    if (!rel) throw new Error(`${pkg} does not declare a "${bin}" command.`);
    return path.join(pkgDir, rel);
  }
  throw new Error(`${pkg} is not installed. Reinstall @testforge-ai/qa-mcp.`);
}

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;

class Tail {
  private text = "";
  private dropped = false;

  push(chunk: Buffer): void {
    this.text += chunk.toString("utf8");
    if (this.text.length > MAX_OUTPUT_CHARS * 2) {
      this.text = this.text.slice(-MAX_OUTPUT_CHARS);
      this.dropped = true;
    }
  }

  toString(): string {
    let out = this.text.replace(ANSI, "");
    if (out.length > MAX_OUTPUT_CHARS) {
      out = out.slice(-MAX_OUTPUT_CHARS);
      this.dropped = true;
    }
    return (this.dropped ? "[earlier output left out]\n" : "") + out.trim();
  }
}

/**
 * Starts a CLI with an argument array. No shell is involved, so no argument is
 * ever interpreted as a command.
 */
export const runCli: CliRunner = (cli, args, options) =>
  new Promise<CliResult>((resolve, reject) => {
    let binFile: string;
    try {
      binFile = resolveBin(cli);
    } catch (err) {
      reject(err);
      return;
    }
    const child = spawn(process.execPath, [binFile, ...args], {
      cwd: options.cwd,
      env: childEnv(),
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdout = new Tail();
    const stderr = new Tail();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, options.timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout: stdout.toString(), stderr: stderr.toString(), timedOut });
    });
  });
