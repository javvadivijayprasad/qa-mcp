import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerMigrateAndTestPrompt } from "./prompts/migrateAndTest";
import { runCli, type CliRunner } from "./runCli";
import { registerBdd2pwTools } from "./tools/bdd2pw";
import type { ToolContext } from "./tools/context";
import { registerSel2pwTools } from "./tools/sel2pw";
import { registerSynthdataTools } from "./tools/synthdata";
import { fallbackRoot, rootsFromUris, type RootsProvider } from "./workspace";

export const SERVER_NAME = "qa-mcp";
export const SERVER_VERSION = "0.1.0";

const INSTRUCTIONS =
  "Local QA tools that work alone or as a chain: sel2pw_analyze -> sel2pw_convert -> " +
  "bdd2pw_scaffold -> synthdata_generate. Every result ends with the files written and the " +
  "next tool to call. All paths must be inside the workspace: if a path is refused, tell the " +
  "user and stop; do not write inside the workspace and move the files out afterwards. " +
  "No tool calls a model. " +
  "sel2pw_convert produces a skeleton for human cleanup, never a finished migration.";

export interface ServerOptions {
  /** Starts a CLI. Replaced in tests. */
  run?: CliRunner;
  /** Supplies the workspace folders. Defaults to the folders the client sends. */
  roots?: RootsProvider;
}

/**
 * Asks the client for its workspace folders on every call, so a folder the user
 * adds or removes takes effect at once. Falls back to the folder the server was
 * started in when the client sends none.
 */
function clientRoots(server: McpServer): RootsProvider {
  return async () => {
    if (server.server.getClientCapabilities()?.roots) {
      const { roots } = await server.server.listRoots();
      const folders = rootsFromUris(roots.map((root) => root.uri));
      if (folders.length) return folders;
    }
    return [fallbackRoot()];
  };
}

export function createServer(options: ServerOptions = {}): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    { instructions: INSTRUCTIONS },
  );
  const ctx: ToolContext = {
    run: options.run ?? runCli,
    roots: options.roots ?? clientRoots(server),
  };
  registerSel2pwTools(server, ctx);
  registerBdd2pwTools(server, ctx);
  registerSynthdataTools(server, ctx);
  registerMigrateAndTestPrompt(server);
  return server;
}
