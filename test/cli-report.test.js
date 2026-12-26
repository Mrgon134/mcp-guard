import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { CLI, ROOT, tmpLog } from './helpers.js';
import { parseArgs, resolvePolicy } from '../src/cli.js';

function runCli(args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('exit', (code) => resolve({ code, stdout, stderr }));
  });
}

describe('CLI', () => {
  it('prints version and help', async () => {
    const version = await runCli(['--version']);
    assert.equal(version.code, 0);
    assert.equal(version.stdout.trim(), '0.1.1');

    const help = await runCli(['--help']);
    assert.equal(help.code, 0);
    assert.match(help.stdout, /mcp-guard v0.1.1/);
    assert.match(help.stdout, /--read-only/);
  });

  it('parses flags and upstream command after --', () => {
    const options = parseArgs([
      '--read-only',
      '--deny',
      'delete*,drop*',
      '--max-bytes',
      '4096',
      '--',
      'npx',
      '-y',
      'server',
    ]);
    assert.equal(options.overrides.readOnly, true);
    assert.deepEqual(options.overrides.deny, ['delete*', 'drop*']);
    assert.equal(options.overrides.maxBytes, 4096);
    assert.equal(options.command, 'npx');
    assert.deepEqual(options.args, ['-y', 'server']);
  });

  it('lets CLI flags override config values', () => {
    const configPath = tmpLog('policy.json');
    fs.writeFileSync(configPath, JSON.stringify({
      readOnly: false,
      maxBytes: 100,
      redact: true,
      logPath: '/tmp/from-config.jsonl',
    }));
    const options = parseArgs(['--config', configPath, '--read-only', '--max-bytes', '4096', '--no-redact', '--', 'node', 'server.js']);
    const policy = resolvePolicy(options);
    assert.equal(policy.readOnly, true);
    assert.equal(policy.maxBytes, 4096);
    assert.equal(policy.redact, false);
    assert.equal(policy.logPath, '/tmp/from-config.jsonl');
  });
});

describe('--report', () => {
  it('prints an aligned audit summary', async () => {
    const logPath = tmpLog();
    fs.writeFileSync(logPath, [
      JSON.stringify({
        timestamp: '2026-12-24T00:00:00.000Z',
        tool: 'list_tables',
        args: {},
        decision: 'allowed',
        reason: 'allowed by policy',
        latencyMs: 10,
        requestBytes: 80,
        responseBytes: 120,
        truncated: false,
        estTokens: 30,
      }),
      JSON.stringify({
        timestamp: '2026-12-24T00:00:01.000Z',
        tool: 'delete_database',
        args: {},
        decision: 'blocked',
        reason: 'read-only',
        latencyMs: 2,
        requestBytes: 90,
        responseBytes: 140,
        truncated: false,
        estTokens: 35,
      }),
      JSON.stringify({
        timestamp: '2026-12-24T00:00:02.000Z',
        tool: 'read_production_logs',
        args: {},
        decision: 'allowed',
        reason: 'truncated',
        latencyMs: 20,
        requestBytes: 90,
        responseBytes: 4000,
        truncated: true,
        estTokens: 1000,
        originalBytes: 48000,
        originalTokens: 12000,
      }),
    ].join('\n'));

    const report = await runCli(['--report', logPath]);
    assert.equal(report.code, 0);
    assert.match(report.stdout, /total calls/);
    assert.match(report.stdout, /blocked/);
    assert.match(report.stdout, /delete_database/);
    assert.match(report.stdout, /p50 latency ms/);
    assert.match(report.stdout, /bytes capped/);
  });
});
