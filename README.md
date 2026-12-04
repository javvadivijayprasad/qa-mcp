# qa-mcp

One MCP server that puts QA tools in front of an AI assistant (Claude Code, VS Code Copilot,
Cursor). The assistant can convert a Selenium suite to Playwright, scaffold Playwright tests from
feature files and generate test data, one after another in the same conversation.

Everything runs on your machine. No tool in this server calls a model or needs an API key.

> Status: in development, not yet published to npm.

## Tools

| Tool | What it does | Writes files |
| --- | --- | --- |
| `sel2pw_analyze` | Reports what converting a Selenium project (Java or C#) would cover | No |
| `sel2pw_convert` | Converts the project to Playwright TypeScript, with a review report | Yes |
| `bdd2pw_analyze` | Shows how the steps of a `.feature` file match a live page | No |
| `bdd2pw_scaffold` | Generates a Page Object and Playwright tests from a `.feature` file | Yes |
| `synthdata_generate` | Generates test data from a SQL schema and a plan file | Yes |

The tools work alone, and in this order as a chain:

```
sel2pw_analyze -> sel2pw_convert -> bdd2pw_scaffold -> synthdata_generate
```

Every result ends with the files it wrote and one line naming the next tool. The
`migrate_and_test` prompt walks an assistant through the whole chain.

## What to expect

- **sel2pw gives you a skeleton, not a finished suite.** Each conversion comes with
  `CONVERSION_REVIEW.md` and counts of stubs and `TODO(sel2pw)` markers. A person has to work
  through them before the suite is trusted.
- **bdd2pw needs a browser.** It scans the page under test in a local Chromium. Install it once
  with `npx playwright install chromium`. Pass `snapshot_file` to work from a saved scan instead.
- **synthdata needs a plan file.** The assistant writes the plan YAML itself from your schema;
  the tool description carries the format. The same `seed` always gives the same data.
- **Paths stay in the workspace.** Every path argument must be inside the folder your client
  opened. Anything outside it is rejected before a command starts. If the client sends no
  folder, the server uses the folder it was started in, or `QA_MCP_WORKSPACE` if set.

## Requirements

Node.js 20 or newer.

## Development

```
npm install
npm run build
npm test                          # unit tests and an in-memory MCP client test
npm run smoke                     # real CLIs through the built server
node scripts/smoke.mjs --online   # also scaffolds against SauceDemo (network and Chromium)
```

The smoke script needs the sel2pw sample project, which is not in the npm package. Set
`SEL2PW_EXAMPLE` to a checkout of `examples/functional-equivalence-target` from the sel2pw
repository, or keep that repository in `../Converter`.

Each tool starts the matching CLI as a child process with an argument array, never through a
shell, and returns its output. The CLIs are ordinary npm dependencies; no code is copied in.

## Licence

MIT
