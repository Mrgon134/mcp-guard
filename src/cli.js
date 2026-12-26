import { loadConfigFile, mergePolicy, policyFromConfig, DEFAULT_POLICY } from './config.js';
import { parseGlobList } from './glob.js';
import { GuardProxy } from './proxy.js';
import { renderReportFile } from './report.js';
import { NAME, VERSION } from './version.js';

const HELP = `${NAME} v${VERSION}

Zero-dependency stdio MCP security, guardrail, and audit proxy.

Usage:
  mcp-guard [options] -- <upstream-mcp-command> [args...]
  mcp-guard --report <logfile>

Options:
  --read-only              Block destructive/write/exec tools by name pattern
  --deny <glob,...>        Deny matching tools (deny always wins)
  --allow <glob,...>       Restrict callable tools to the allowlist
  --hide-blocked           Filter blocked tools out of tools/list
  --dry-run                Intercept blocked/write calls without executing upstream
  --max-calls <n>          Cap upstream tools/call executions (blocked/dry-run do not count)
  --max-bytes <n>          Cap oversized tools/call responses (UTF-8 safe)
  --config <path>          JSON policy file (CLI flags override config)
  --log <path>             Append JSONL audit records for every tools/call
  --no-redact              Disable secret redaction in audit logs
  --report <logfile>       Print a terminal audit summary and exit
  -h, --help               Show this help
  -v, --version            Show version

Examples:
  npx -y github:Mrgon134/mcp-guard --read-only -- npx -y @modelcontextprotocol/server-everything
  mcp-guard --deny 'delete*,drop*' --log ./guard.jsonl -- node ./my-server.js
  mcp-guard --report ./guard.jsonl

Flags after -- are passed unchanged to the upstream command.
`;

function takeValue(flags, index, flag) {
  const current = flags[index];
  if (current.startsWith(`${flag}=`)) return { value: current.slice(flag.length + 1), next: index };
  const value = flags[index + 1];
  if (value == null || value.startsWith('-')) {
    throw new Error(`${flag} requires a value`);
  }
  return { value, next: index + 1 };
}

function parsePositiveInt(value, flag) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`${flag} must be a positive integer`);
  }
  return parsed;
}

export function parseArgs(argv) {
  const options = {
    help: false,
    version: false,
    report: null,
    configPath: null,
    command: null,
    args: [],
    overrides: {},
  };

  const args = [...argv];
  if (args[0] === '--' && typeof args[1] === 'string' && args[1].startsWith('-')) {
    args.shift();
  }
  const dash = args.indexOf('--');
  let upstream = [];
  let flags = args;

  if (dash !== -1) {
    flags = args.slice(0, dash);
    upstream = args.slice(dash + 1);
  }

  for (let i = 0; i < flags.length; i += 1) {
    const flag = flags[i];
    if (flag === '--help' || flag === '-h') {
      options.help = true;
      continue;
    }
    if (flag === '--version' || flag === '-v') {
      options.version = true;
      continue;
    }
    if (flag === '--read-only') {
      options.overrides.readOnly = true;
      continue;
    }
    if (flag === '--hide-blocked') {
      options.overrides.hideBlocked = true;
      continue;
    }
    if (flag === '--dry-run') {
      options.overrides.dryRun = true;
      continue;
    }
    if (flag === '--no-redact') {
      options.overrides.redact = false;
      continue;
    }
    if (flag === '--redact') {
      options.overrides.redact = true;
      continue;
    }
    if (flag === '--deny' || flag.startsWith('--deny=')) {
      const taken = takeValue(flags, i, '--deny');
      options.overrides.deny = parseGlobList(taken.value);
      i = taken.next;
      continue;
    }
    if (flag === '--allow' || flag.startsWith('--allow=')) {
      const taken = takeValue(flags, i, '--allow');
      options.overrides.allow = parseGlobList(taken.value);
      i = taken.next;
      continue;
    }
    if (flag === '--max-calls' || flag.startsWith('--max-calls=')) {
      const taken = takeValue(flags, i, '--max-calls');
      options.overrides.maxCalls = parsePositiveInt(taken.value, '--max-calls');
      i = taken.next;
      continue;
    }
    if (flag === '--max-bytes' || flag.startsWith('--max-bytes=')) {
      const taken = takeValue(flags, i, '--max-bytes');
      options.overrides.maxBytes = parsePositiveInt(taken.value, '--max-bytes');
      i = taken.next;
      continue;
    }
    if (flag === '--config' || flag.startsWith('--config=')) {
      const taken = takeValue(flags, i, '--config');
      options.configPath = taken.value;
      i = taken.next;
      continue;
    }
    if (flag === '--log' || flag.startsWith('--log=')) {
      const taken = takeValue(flags, i, '--log');
      options.overrides.logPath = taken.value;
      i = taken.next;
      continue;
    }
    if (flag === '--report' || flag.startsWith('--report=')) {
      const taken = takeValue(flags, i, '--report');
      options.report = taken.value;
      i = taken.next;
      continue;
    }
    if (flag.startsWith('-')) {
      throw new Error(`Unknown option: ${flag}`);
    }
    if (dash === -1) {
      upstream = flags.slice(i);
      break;
    }
    throw new Error(`Unexpected argument: ${flag}`);
  }

  if (upstream.length > 0) {
    options.command = upstream[0];
    options.args = upstream.slice(1);
  }

  return options;
}

export function resolvePolicy(options) {
  let policy = { ...DEFAULT_POLICY };
  if (options.configPath) {
    policy = policyFromConfig(loadConfigFile(options.configPath));
  }
  return mergePolicy(policy, options.overrides);
}

export async function main(argv) {
  const options = parseArgs(argv);

  if (options.help) {
    process.stdout.write(HELP);
    return;
  }
  if (options.version) {
    process.stdout.write(`${VERSION}\n`);
    return;
  }
  if (options.report) {
    try {
      const report = renderReportFile(options.report);
      process.stdout.write(report.text);
    } catch (error) {
      throw new Error(`Failed to read audit log ${options.report}: ${error.message}`);
    }
    return;
  }
  if (!options.command) {
    process.stderr.write(HELP);
    throw new Error('Missing upstream MCP command. Use: mcp-guard -- <command> [args...]');
  }

  const policy = resolvePolicy(options);
  const proxy = new GuardProxy({
    command: options.command,
    args: options.args,
    policy,
  });
  await proxy.start();
}
