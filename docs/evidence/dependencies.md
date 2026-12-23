# Dependencies

From `package-lock.json` on 2026-12-23. `npm audit` reported no known vulnerabilities on that day, and
CI repeats it at every push.

**In generated applications.** All have `zod`. Only applications with the `mcp` capability also have
the others.

| Package | Version | License | For |
| --- | --- | --- | --- |
| zod | 4.6.7 | MIT | Checking data and settings |
| @modelcontextprotocol/client, server, core | 2.6.0 | Apache-2.0 | The `mcp` capability |
| cross-spawn, eventsource, eventsource-parser, jose, pkce-challenge, @opentelemetry/api and five small packages | See the lockfile | MIT, ISC, Apache-2.0 | Required by the MCP packages |

**Inside the CLI archive.** Also node-diff3 (MIT), react, react-dom and scheduler (MIT), and the fonts
Archivo and Martian Mono (OFL-1.1). `THIRD_PARTY_NOTICES.txt` in the archive has every license text.

**For development only.** TypeScript, esbuild, type definitions, playwright-core, axe-core and the MCP
reference server. The lockfile has 174 packages in total, of which 158 are for development only.

`.npmrc` turns install scripts off. Only esbuild has one, and it works without it. Nothing in the
repository needs a paid service.
