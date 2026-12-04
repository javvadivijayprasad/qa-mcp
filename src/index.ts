#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createServer } from "./server";

async function main(): Promise<void> {
  // stdout carries the protocol, so anything for a person goes to stderr.
  await createServer().connect(new StdioServerTransport());
}

main().catch((err) => {
  console.error(
    `qa-mcp could not start: ${err instanceof Error ? err.message : String(err)}`,
  );
  process.exit(1);
});
