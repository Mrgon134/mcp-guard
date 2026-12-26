import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CLI,
  MOCK_SERVER,
  ROOT,
  callTool,
  childPids,
  handshake,
  pidAlive,
  request,
  send,
  spawnProxy,
  stop,
  tmpLog,
  toolText,
} from './helpers.js';

const sessions = [];

afterEach(async () => {
  while (sessions.length) await stop(sessions.pop());
});

async function start(args = []) {
  const state = spawnProxy(args);
  sessions.push(state);
  await handshake(state);
  return state;
}

function runCli(args, cwd = ROOT) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      cwd,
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

describe('audit regressions', () => {
  it('creates nested log dirs and writes new logs as 0600', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-guard-log-'));
    const logPath = path.join(dir, 'nested', 'deep', 'audit.jsonl');
    const state = await start(['--log', logPath]);
    await callTool(state, 3, 'list_tables');
    assert.equal(fs.existsSync(logPath), true);
    const mode = fs.statSync(logPath).mode & 0o777;
    assert.equal(mode, 0o600);
  });

  it('reports empty and malformed JSONL without crashing', async () => {
    const empty = tmpLog('empty.jsonl');
    fs.writeFileSync(empty, '');
    const emptyReport = await runCli(['--report', empty]);
    assert.equal(emptyReport.code, 0);
    assert.match(emptyReport.stdout, /total calls/);

    const bad = tmpLog('bad.jsonl');
    fs.writeFileSync(bad, '{"timestamp":"t","tool":"list_tables","args":{},"decision":"allowed","reason":"ok","latencyMs":1,"requestBytes":1,"responseBytes":1,"truncated":false,"estTokens":1}\nNOT JSON\n{"partial":');
    const badReport = await runCli(['--report', bad]);
    assert.equal(badReport.code, 0);
    assert.match(badReport.stdout, /total calls/);
    assert.match(badReport.stdout, /skipped malformed JSONL lines: 2/);
  });

  it('does not count blocked calls against --max-calls', async () => {
    const state = await start(['--read-only', '--max-calls', '1']);
    const blocked = await callTool(state, 3, 'delete_database', { name: 'prod' });
    assert.equal(blocked.result.isError, true);
    const allowed = await callTool(state, 4, 'list_tables');
    assert.equal(allowed.result.isError, false);
    const limited = await callTool(state, 5, 'get_user', { id: 'u_1' });
    assert.equal(limited.result.isError, true);
    assert.match(toolText(limited), /rate-limited/);
  });

  it('preserves string JSON-RPC ids on blocked calls', async () => {
    const state = await start(['--read-only']);
    const blocked = await callTool(state, 'call-xyz', 'drop_table', { table: 'users' });
    assert.equal(blocked.id, 'call-xyz');
    assert.equal(blocked.result.isError, true);
  });

  it('unwraps mcp-slim call_tool and blocks the inner destructive name', async () => {
    const state = await start(['--read-only']);
    const blocked = await request(state, 3, 'tools/call', {
      name: 'call_tool',
      arguments: { name: 'delete_database', arguments: { name: 'prod' } },
    });
    assert.equal(blocked.result.isError, true);
    assert.match(toolText(blocked), /delete_database/);
  });

  it('dry-runs deny and read-only write calls', async () => {
    const denied = await start(['--deny', 'drop_*', '--dry-run']);
    const dryDeny = await callTool(denied, 3, 'drop_table', { table: 'users' });
    assert.equal(dryDeny.result.isError, false);
    assert.match(toolText(dryDeny), /\[mcp-guard dry-run\]/);

    const readonly = await start(['--read-only', '--dry-run']);
    const dryWrite = await callTool(readonly, 3, 'send_email', { to: 'a@example.com' });
    assert.equal(dryWrite.result.isError, false);
    assert.match(toolText(dryWrite), /\[mcp-guard dry-run\]/);
    const read = await callTool(readonly, 4, 'list_tables');
    assert.equal(read.result.isError, false);
  });

  it('keeps hide-blocked consistent with tools/call decisions', async () => {
    const state = await start(['--deny', 'DELETE*', '--hide-blocked']);
    const listed = await request(state, 2, 'tools/list');
    const names = listed.result.tools.map((tool) => tool.name);
    assert.equal(names.includes('delete_database'), false);
    const blocked = await callTool(state, 3, 'delete_database', { name: 'prod' });
    assert.equal(blocked.result.isError, true);
  });
});

describe('framing and lifecycle', () => {
  it('accepts partial chunks, split UTF-8, and payloads larger than 64KB', async () => {
    const state = spawnProxy();
    sessions.push(state);

    const init = `${JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'mcp-guard-🌍', version: '0.0.0' },
      },
    })}\n`;
    const buf = Buffer.from(init, 'utf8');
    const globe = Buffer.from('🌍', 'utf8');
    const splitAt = buf.indexOf(globe) + 1;
    state.child.stdin.write(buf.subarray(0, splitAt));
    await new Promise((resolve) => setTimeout(resolve, 20));
    state.child.stdin.write(buf.subarray(splitAt));
    const initResponse = await requestWait(state, 1);
    assert.equal(initResponse.result.serverInfo.name, 'mock-risky-server');

    send(state, { jsonrpc: '2.0', method: 'notifications/initialized' });
    const huge = await callTool(state, 2, 'read_huge_blob');
    const encoded = JSON.stringify(huge);
    assert.ok(Buffer.byteLength(encoded, 'utf8') > 64 * 1024);
    assert.match(toolText(huge), /HUGEBLOCK-/);
    assert.equal(toolText(huge).includes('🌍'), true);

    for (const line of state.stdout.split(/\r?\n/).filter((item) => item.trim())) {
      assert.equal(JSON.parse(line).jsonrpc, '2.0');
    }
  });

  it('returns JSON-RPC parse errors with a null id', async () => {
    const state = spawnProxy();
    sessions.push(state);
    state.child.stdin.write('{not json\n');
    const message = await readRaw(state);
    assert.equal(message.jsonrpc, '2.0');
    assert.equal(message.id, null);
    assert.equal(message.error.code, -32700);
  });

  it('cleans up the upstream process on SIGINT', async () => {
    const state = spawnProxy();
    sessions.push(state);
    await handshake(state);
    const upstream = childPids(state.child.pid);
    assert.ok(upstream.length >= 1);
    state.child.kill('SIGINT');
    await new Promise((resolve) => {
      if (state.child.exitCode !== null || state.child.signalCode) resolve();
      else state.child.once('exit', resolve);
    });
    await new Promise((resolve) => setTimeout(resolve, 250));
    for (const pid of upstream) {
      assert.equal(pidAlive(pid), false, `upstream pid ${pid} still alive after SIGINT`);
    }
  });
});

describe('packed CLI', () => {
  it('runs from a clean temp install directory', async () => {
    const packDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-guard-pack-'));
    const pack = await new Promise((resolve, reject) => {
      const child = spawn('npm', ['pack', '--silent'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk) => {
        stdout += chunk;
      });
      child.stderr.on('data', (chunk) => {
        stderr += chunk;
      });
      child.on('exit', (code) => {
        if (code !== 0) reject(new Error(stderr || 'npm pack failed'));
        else resolve(stdout.trim().split('\n').pop());
      });
    });
    const tarball = path.join(ROOT, pack);
    await new Promise((resolve, reject) => {
      const child = spawn('tar', ['-xzf', tarball, '-C', packDir], { stdio: 'ignore' });
      child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error('tar failed'))));
    });
    fs.unlinkSync(tarball);

    const bin = path.join(packDir, 'package', 'bin', 'mcp-guard.js');
    const version = await new Promise((resolve) => {
      const child = spawn(process.execPath, [bin, '--version'], { cwd: packDir, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      child.stdout.on('data', (chunk) => {
        stdout += chunk;
      });
      child.on('exit', (code) => resolve({ code, stdout }));
    });
    assert.equal(version.code, 0);
    assert.equal(version.stdout.trim(), '0.1.1');

    const proxy = spawn(process.execPath, [bin, '--read-only', '--', process.execPath, MOCK_SERVER], {
      cwd: packDir,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const state = { child: proxy, stdout: '', stderr: '', lines: [], waiters: [] };
    proxy.stdout.setEncoding('utf8');
    proxy.stderr.setEncoding('utf8');
    let buffer = '';
    proxy.stdout.on('data', (chunk) => {
      state.stdout += chunk;
      buffer += chunk;
      let index;
      while ((index = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        if (!line.trim()) continue;
        const waiter = state.waiters.shift();
        if (waiter) waiter.resolve(line);
        else state.lines.push(line);
      }
    });
    proxy.stderr.on('data', (chunk) => {
      state.stderr += chunk;
    });
    sessions.push(state);
    await handshake(state);
    const blocked = await callTool(state, 3, 'exec_shell', { command: 'id' });
    assert.equal(blocked.result.isError, true);
    const allowed = await callTool(state, 4, 'list_tables');
    assert.equal(allowed.result.isError, false);
  });
});

async function readRaw(state, timeoutMs = 8000) {
  if (state.lines.length) return JSON.parse(state.lines.shift());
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

async function requestWait(state, id, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const message = await readRaw(state, Math.max(1, deadline - Date.now()));
    if (message.id === id && typeof message.method !== 'string') return message;
  }
  throw new Error(`no response ${id}`);
}
