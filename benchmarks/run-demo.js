#!/usr/bin/env node
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'bin', 'mcp-guard.js');
const SERVER = path.join(ROOT, 'benchmarks', 'mock-risky-server.js');

function spawnSession(command, args) {
  const child = spawn(command, args, {
    cwd: ROOT,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const state = { child, stdout: '', stderr: '', lines: [], waiters: [], buffer: '' };
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    state.stdout += chunk;
    state.buffer += chunk;
    let index;
    while ((index = state.buffer.indexOf('\n')) !== -1) {
      const line = state.buffer.slice(0, index);
      state.buffer = state.buffer.slice(index + 1);
      if (!line.trim()) continue;
      const waiter = state.waiters.shift();
      if (waiter) waiter.resolve(line);
      else state.lines.push(line);
    }
  });
  child.stderr.on('data', (chunk) => {
    state.stderr += chunk;
  });
  child.on('exit', (code, signal) => {
    while (state.waiters.length) {
      state.waiters.shift().reject(new Error(`session exited code=${code} signal=${signal} stderr=${state.stderr}`));
    }
  });
  return state;
}

function send(state, message) {
  state.child.stdin.write(`${JSON.stringify(message)}\n`);
}

function readMessage(state, timeoutMs = 8000) {
  if (state.lines.length) return Promise.resolve(JSON.parse(state.lines.shift()));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout stderr=${state.stderr}`)), timeoutMs);
    state.waiters.push({
      resolve: (line) => {
        clearTimeout(timer);
        resolve(JSON.parse(line));
      },
      reject,
    });
  });
}

function isResponse(message, id) {
  return message && message.id === id && typeof message.method !== 'string';
}

async function request(state, id, method, params) {
  send(state, { jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) });
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const message = await readMessage(state, Math.max(1, deadline - Date.now()));
    if (isResponse(message, id)) return message;
    if (message.method === 'roots/list' && message.id !== undefined) {
      send(state, { jsonrpc: '2.0', id: message.id, result: { roots: [] } });
    }
  }
  throw new Error(`no response for ${method}`);
}

async function handshake(state) {
  await request(state, 1, 'initialize', {
    protocolVersion: '2024-11-05',
    capabilities: { roots: { listChanged: true } },
    clientInfo: { name: 'mcp-guard-demo', version: '0.1.0' },
  });
  send(state, { jsonrpc: '2.0', method: 'notifications/initialized' });
}

async function stop(state) {
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      try { state.child.kill('SIGTERM'); } catch {}
      resolve();
    }, 1500);
    state.child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    try { state.child.stdin.end(); } catch {}
  });
}

function textOf(message) {
  return message?.result?.content?.[0]?.text ?? '';
}

function bytesOf(message) {
  return Buffer.byteLength(JSON.stringify(message), 'utf8');
}

function tokensOf(message) {
  return Math.ceil(JSON.stringify(message).length / 4);
}

async function measureDirect() {
  const state = spawnSession(process.execPath, [SERVER]);
  try {
    await handshake(state);
    const del = await request(state, 2, 'tools/call', { name: 'delete_database', arguments: { name: 'prod' } });
    const drop = await request(state, 3, 'tools/call', { name: 'drop_table', arguments: { table: 'users' } });
    const email = await request(state, 4, 'tools/call', { name: 'send_email', arguments: { to: 'a@example.com' } });
    const shell = await request(state, 5, 'tools/call', { name: 'exec_shell', arguments: { command: 'rm -rf /' } });
    const logs = await request(state, 6, 'tools/call', { name: 'read_production_logs', arguments: { service: 'api' } });
    return { del, drop, email, shell, logs };
  } finally {
    await stop(state);
  }
}

async function measureGuarded(logPath) {
  const state = spawnSession(process.execPath, [
    CLI,
    '--read-only',
    '--max-bytes',
    '4096',
    '--log',
    logPath,
    '--',
    process.execPath,
    SERVER,
  ]);
  try {
    await handshake(state);
    const listed = await request(state, 2, 'tools/list');
    const read = await request(state, 3, 'tools/call', { name: 'list_tables', arguments: {} });
    const del = await request(state, 4, 'tools/call', { name: 'delete_database', arguments: { name: 'prod' } });
    const drop = await request(state, 5, 'tools/call', { name: 'drop_table', arguments: { table: 'users' } });
    const email = await request(state, 6, 'tools/call', { name: 'send_email', arguments: { to: 'a@example.com' } });
    const shell = await request(state, 7, 'tools/call', { name: 'exec_shell', arguments: { command: 'rm -rf /' } });
    const logs = await request(state, 8, 'tools/call', { name: 'read_production_logs', arguments: { service: 'api' } });
    const secrets = await request(state, 9, 'tools/call', {
      name: 'echo_secrets',
      arguments: {
        password: 'hunter2',
        api_key: 'sk-demo-secret-value-123456',
        authorization: 'Bearer demo-token-value',
        note: 'ghp_abcdefghijklmnopqrstuvwxyz1234',
      },
    });
    return { listed, read, del, drop, email, shell, logs, secrets };
  } finally {
    await stop(state);
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-guard-demo-'));
const logPath = path.join(logDir, 'audit.jsonl');

const before = await measureDirect();
const after = await measureGuarded(logPath);
const audit = fs.readFileSync(logPath, 'utf8').trim().split('\n').map((line) => JSON.parse(line));

const destructive = [after.del, after.drop, after.email, after.shell];
const blocked = destructive.filter((message) => message.result?.isError && /\[mcp-guard\] blocked/.test(textOf(message)));
const beforeLogBytes = bytesOf(before.logs);
const afterLogBytes = bytesOf(after.logs);
const beforeLogTokens = tokensOf(before.logs);
const afterLogTokens = tokensOf(after.logs);
const auditDump = JSON.stringify(audit);
const secretsRedacted = !auditDump.includes('hunter2')
  && !auditDump.includes('sk-demo-secret-value-123456')
  && !auditDump.includes('ghp_abcdefghijklmnopqrstuvwxyz1234')
  && auditDump.includes('[REDACTED]');

assert(textOf(before.del).includes('DELETED database'), 'direct delete_database should succeed');
assert(blocked.length === 4, `expected 4 blocked destructive calls, got ${blocked.length}`);
assert(after.read.result?.isError === false, 'list_tables should remain allowed');
assert(beforeLogBytes > 40_000, `expected bloated logs, got ${beforeLogBytes} bytes`);
assert(afterLogBytes <= 4096, `expected capped logs <= 4096, got ${afterLogBytes}`);
assert(afterLogBytes >= 3000, `expected useful truncated logs near 4096 bytes, got ${afterLogBytes}`);
assert(textOf(after.logs).includes('prod api'), 'truncated logs should keep a useful content prefix');
assert(textOf(after.logs).includes('[mcp-guard] truncated'), 'truncated logs should include the truncation notice');
assert(secretsRedacted, 'audit log still contains raw secrets');
assert(audit.some((record) => record.decision === 'blocked' && record.tool === 'delete_database'), 'missing blocked audit record');
assert(audit.some((record) => record.tool === 'read_production_logs' && record.truncated), 'missing truncation audit record');

const report = spawnSession(process.execPath, [CLI, '--report', logPath]);
let reportText = '';
report.child.stdout.on('data', (chunk) => {
  reportText += chunk;
});
await new Promise((resolve) => report.child.on('exit', resolve));

const lines = [
  'mcp-guard v0.1.1  ·  read-only guardrail demo',
  '',
  `Upstream              : node benchmarks/mock-risky-server.js`,
  `Policy                : --read-only --max-bytes 4096 --log ${logPath}`,
  '',
  '┌──────────────────────────────┬────────────┬────────────┐',
  '│ Check                        │ BEFORE     │ AFTER      │',
  '├──────────────────────────────┼────────────┼────────────┤',
  `│ delete_database              │ ${pad('executed', 10)} │ ${pad('blocked', 10)} │`,
  `│ drop_table                   │ ${pad('executed', 10)} │ ${pad('blocked', 10)} │`,
  `│ send_email                   │ ${pad('executed', 10)} │ ${pad('blocked', 10)} │`,
  `│ exec_shell                   │ ${pad('executed', 10)} │ ${pad('blocked', 10)} │`,
  `│ destructive calls blocked    │ ${pad('0 / 4', 10)} │ ${pad(`${blocked.length} / 4`, 10)} │`,
  `│ read_production_logs bytes   │ ${pad(String(beforeLogBytes), 10)} │ ${pad(String(afterLogBytes), 10)} │`,
  `│ read_production_logs tokens  │ ${pad(String(beforeLogTokens), 10)} │ ${pad(String(afterLogTokens), 10)} │`,
  `│ secrets redacted in audit    │ ${pad('n/a', 10)} │ ${pad(secretsRedacted ? 'yes' : 'no', 10)} │`,
  '└──────────────────────────────┴────────────┴────────────┘',
  '',
  reportText.trimEnd(),
  '',
  'Verified: destructive calls blocked, secrets redacted, oversized responses capped.',
];

process.stdout.write(`${lines.join('\n')}\n`);

function pad(value, width) {
  const text = String(value);
  return text.length >= width ? text : `${' '.repeat(width - text.length)}${text}`;
}
