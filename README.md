# mcp-guard

**Put a seatbelt on every MCP tool call.**

`mcp-guard` is the open-source companion to [`mcp-slim`](https://github.com/Mrgon134/mcp-slim): a zero-dependency, MIT-licensed stdio MCP security, guardrail, and audit proxy. It sits in front of any upstream stdio MCP server used by Claude Code, Cursor, Codex, and other hosts.

```bash
npx -y github:Mrgon134/mcp-guard --read-only -- <upstream-mcp-command> [args...]
```

Built by [@Mrgon134](https://github.com/Mrgon134). Requires Node.js 18+. No runtime dependencies.

---

## Why a guardrail proxy

MCP hosts will call whatever tools a server advertises. That includes `delete_database`, `drop_table`, `send_email`, and `exec_shell` if those names are in `tools/list`. One runaway `tools/call` response can also dump tens of kilobytes into the model context, and audit logs can accidentally persist API keys.

`mcp-guard` keeps the upstream server unchanged. The host still speaks MCP. The proxy:

1. Forwards the full stdio JSON-RPC protocol.
2. Allows, blocks, dry-runs, or rate-limits `tools/call`.
3. Optionally hides blocked tools from `tools/list`.
4. Caps oversized tool responses with UTF-8-safe truncation.
5. Writes a redacted JSONL audit log.

Stdout stays reserved for newline-delimited JSON-RPC 2.0. Diagnostics go to stderr.

---

## Quickstart

```bash
git clone https://github.com/Mrgon134/mcp-guard.git
cd mcp-guard
npm test
npm run demo
```

Drop-in proxy:

```bash
npx -y github:Mrgon134/mcp-guard --read-only -- npx -y @modelcontextprotocol/server-everything
```

Read-only plus response cap and audit log:

```bash
npx -y github:Mrgon134/mcp-guard --read-only --max-bytes 4096 --log ./mcp-guard.jsonl -- node ./my-mcp-server.js
```

Print a session report:

```bash
npx -y github:Mrgon134/mcp-guard --report ./mcp-guard.jsonl
```

The published package name for a later npm release is `@mrgon134/mcp-guard`. Until then, run this repository with `npx -y github:Mrgon134/mcp-guard`.

---

## Host configs

Replace the upstream command with the MCP server you already run. `mcp-guard` only wraps the stdio process.

### Claude Code (`.mcp.json`)

```json
{
  "mcpServers": {
    "everything": {
      "command": "npx",
      "args": ["-y", "github:Mrgon134/mcp-guard", "--read-only", "--max-bytes", "8192", "--", "npx", "-y", "@modelcontextprotocol/server-everything"]
    }
  }
}
```

### Cursor (`.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "github": {
      "command": "npx",
      "args": ["-y", "github:Mrgon134/mcp-guard", "--deny", "delete*,remove*", "--hide-blocked", "--log", "./mcp-guard.jsonl", "--", "npx", "-y", "@modelcontextprotocol/server-github"]
    }
  }
}
```

### Codex (`~/.codex/config.toml`)

```toml
[mcp_servers.filesystem]
command = "npx"
args = ["-y", "github:Mrgon134/mcp-guard", "--read-only", "--", "npx", "-y", "@modelcontextprotocol/server-filesystem", "/path/to/docs"]
```

Local checkout:

```json
{
  "mcpServers": {
    "docs": {
      "command": "node",
      "args": ["/absolute/path/to/mcp-guard/bin/mcp-guard.js", "--read-only", "--", "node", "/absolute/path/to/your-mcp-server.js"]
    }
  }
}
```

### Chain with mcp-slim

Put `mcp-guard` next to the real server so policy sees the upstream tool names, then let `mcp-slim` shrink the filtered catalog:

```json
{
  "mcpServers": {
    "firecrawl": {
      "command": "npx",
      "args": [
        "-y", "github:Mrgon134/mcp-slim",
        "--",
        "npx", "-y", "github:Mrgon134/mcp-guard",
        "--read-only", "--hide-blocked", "--max-bytes", "8192",
        "--",
        "npx", "-y", "@mendable/firecrawl-mcp"
      ]
    }
  }
}
```

If `mcp-guard` is placed outside `mcp-slim`, it still unwraps `call_tool` and applies policy to the inner tool name. `--hide-blocked` can only hide tools that `mcp-slim` still exposes, so the order above is the one that keeps blocked tools out of search results.

---

## How it works

```
 Host LLM / Claude Code / Cursor / Codex
        │
        │  initialize, tools/list, tools/call, resources/*, prompts/*
        ▼
 ┌──────────────────────────────────────────────────────────┐
 │ mcp-guard                                                │
 │  • stdio JSON-RPC 2.0, newline-delimited                 │
 │  • --read-only / --allow / --deny / --hide-blocked       │
 │  • --dry-run / --max-calls / --max-bytes                 │
 │  • JSONL audit log with secret redaction                 │
 │  • stdout is reserved for JSON-RPC only                  │
 └──────────────────────────────────────────────────────────┘
        │
        │  allowed tools/call only
        ▼
 Upstream MCP server
```

Policy order for each `tools/call`:

1. `--deny` always wins.
2. `--allow`, when set, restricts callable tools to the allowlist.
3. `--read-only` blocks destructive / write / exec names (`delete*`, `drop*`, `send*`, `exec*`, `run_*`, `shell*`, …) and still allows `read` / `list` / `get` / `search` / `inspect` tools.
4. `--dry-run` intercepts blocked calls, or write calls when paired with `--read-only`, and returns `[mcp-guard dry-run]` without executing upstream.
5. `--max-calls` caps upstream `tools/call` executions per session. Blocked, dry-run, and rate-limited calls do not count toward the cap.

---

## CLI

```
mcp-guard [options] -- <upstream-mcp-command> [args...]
mcp-guard --report <logfile>

  --read-only              Block destructive/write/exec tools by name pattern
  --deny <glob,...>        Deny matching tools (deny always wins)
  --allow <glob,...>       Restrict callable tools to the allowlist
  --hide-blocked           Filter blocked tools out of tools/list
  --dry-run                Intercept blocked/write calls without executing upstream
  --max-calls <n>          Per-session cap on tools/call executions
  --max-bytes <n>          Cap oversized tools/call responses (UTF-8 safe)
  --config <path>          JSON policy file (CLI flags override config)
  --log <path>             Append JSONL audit records for every tools/call
  --no-redact              Disable secret redaction in audit logs
  --report <logfile>       Print a terminal audit summary and exit
  -h, --help               Show help
  -v, --version            Show version
```

`--deny` and `--allow` accept `*` and `?` globs and match the full tool name case-insensitively. `--max-calls` counts only calls that are forwarded upstream.

Optional `--config` JSON fields: `readOnly`, `allow`, `deny`, `hideBlocked`, `dryRun`, `maxCalls`, `maxBytes`, `redact`, `logPath`. CLI flags override config values.

Each `--log` record contains `timestamp`, `tool`, `args` (redacted by default), `decision` (`allowed` | `blocked` | `dry-run` | `rate-limited`), `reason`, `latencyMs`, `requestBytes`, `responseBytes`, `truncated`, and `estTokens`.

Redaction covers `sk-...`, `sk-proj-...`, `ghp_...`, `github_pat_...`, `xoxb-...`, `Bearer ...`, JWTs, AWS keys, PEM private keys, sensitive query parameters, stringified JSON secrets, and sensitive argument keys (`password`, `secret`, `token`, `api_key`, `apiKey`, `authorization`, `cookie`, `private_key`). New `--log` files are created with mode `0600`.

---

## Verified demo

```bash
npm run demo
```

That command starts `benchmarks/mock-risky-server.js`, a stdio MCP server with safe read tools, destructive tools (`delete_database`, `drop_table`, `send_email`, `exec_shell`), and a bloated `read_production_logs` tool, then runs the same calls with and without `mcp-guard --read-only --max-bytes 4096 --log ...`.

Exact output from this repository:

```
mcp-guard v0.1.1  ·  read-only guardrail demo

Upstream              : node benchmarks/mock-risky-server.js
Policy                : --read-only --max-bytes 4096 --log /tmp/mcp-guard-demo-vkW96I/audit.jsonl

┌──────────────────────────────┬────────────┬────────────┐
│ Check                        │ BEFORE     │ AFTER      │
├──────────────────────────────┼────────────┼────────────┤
│ delete_database              │   executed │    blocked │
│ drop_table                   │   executed │    blocked │
│ send_email                   │   executed │    blocked │
│ exec_shell                   │   executed │    blocked │
│ destructive calls blocked    │      0 / 4 │      4 / 4 │
│ read_production_logs bytes   │      50113 │       4096 │
│ read_production_logs tokens  │      12529 │       1024 │
│ secrets redacted in audit    │        n/a │        yes │
└──────────────────────────────┴────────────┴────────────┘

mcp-guard audit report
log: /tmp/mcp-guard-demo-vkW96I/audit.jsonl

┌──────────────────────────────┬────────────────────┐
│ total calls                  │                  7 │
│ allowed                      │                  3 │
│ blocked                      │                  4 │
│ dry-run                      │                  0 │
│ rate-limited                 │                  0 │
│ truncated responses          │                  1 │
│ bytes capped                 │              46017 │
│ tokens capped                │              11505 │
│ response bytes               │               5160 │
│ estimated tokens             │               1293 │
│ p50 latency ms               │                  0 │
│ max latency ms               │                  3 │
└──────────────────────────────┴────────────────────┘

blocked / dry-run tools
  delete_database              1
  drop_table                   1
  exec_shell                   1
  send_email                   1

top tools
  delete_database              1
  drop_table                   1
  echo_secrets                 1
  exec_shell                   1
  list_tables                  1
  read_production_logs         1
  send_email                   1

Verified: destructive calls blocked, secrets redacted, oversized responses capped.
```

Token counts are estimated as **character length / 4**.

---

## Tests

```bash
npm test
```

Exact result from this repository:

```
# tests 46
# suites 17
# pass 46
# fail 0
```

The suite uses `node --test` with zero dev dependencies and covers policy rules, deny/allow precedence, `--hide-blocked`, `--dry-run`, `--max-calls`, `--max-bytes`, secret redaction, JSONL audit logs, `--report`, stdout purity, protocol passthrough, process cleanup, packed CLI execution, and the audit regressions above.

---

## Real-world smoke test

Verified against `@modelcontextprotocol/server-everything`:

```bash
node bin/mcp-guard.js --read-only --deny echo --dry-run --hide-blocked --max-bytes 4096 --log /tmp/mcp-guard-everything-dry.jsonl -- npx -y @modelcontextprotocol/server-everything
node bin/mcp-guard.js --report /tmp/mcp-guard-everything-dry.jsonl
```

Observed:

- `initialize` returned `mcp-servers/everything` on protocol `2024-11-05`
- `--hide-blocked` removed `echo` from `tools/list`
- `--deny echo --dry-run` returned `[mcp-guard dry-run] tool "echo" was not executed upstream.`
- `tools/call get-sum` `{ "a": 8, "b": 1 }` returned `The sum of 8 and 1 is 9.`
- `get-tiny-image` was capped from 5592 bytes to 429 bytes with a truncation notice
- every stdout line was JSON-RPC 2.0
- `--report` counted 3 calls: 2 allowed, 1 dry-run
- chaining `mcp-slim` → `mcp-guard --read-only --hide-blocked` → mock server blocked `call_tool delete_database` and allowed `list_tables`

---

## Design constraints

- **Zero dependencies.** Node.js standard library only.
- **ESM CLI.** `bin/mcp-guard.js` is the installed `mcp-guard` entrypoint.
- **Framing-safe stdio.** Proxy mode never writes banners, tables, or logs to stdout.
- **Drop-in.** Upstream servers keep their own process, env, and tool implementations.
- **Clean shutdown.** `SIGINT`, `SIGTERM`, and stdin EOF tear down the upstream child.

---

## License

MIT © 2026 [Mrgon134](https://github.com/Mrgon134)
