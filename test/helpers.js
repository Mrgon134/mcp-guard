import { execSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const CLI = path.join(ROOT, 'bin', 'mcp-guard.js');
export const MOCK_SERVER = path.join(ROOT, 'benchmarks', 'mock-risky-server.js');

export function tmpLog(name = 'audit.jsonl') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-guard-'));
  return path.join(dir, name);
}

export function spawnProxy(extraArgs = [], options = {}) {
  return spawnProxyWith({
    extraArgs,
    command: process.execPath,
    args: [options.server ?? MOCK_SERVER, ...(options.serverArgs ?? [])],
    env: options.env,
  });
}

export function spawnProxyWith({ extraArgs = [], command, args = [], env } = {}) {
  const child = spawn(
    process.execPath,
    [CLI, ...extraArgs, '--', command, ...args],
    {
      cwd: ROOT,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: env ? { ...process.env, ...env } : process.env,
    },
  );

  const state = {
    child,
    stdout: '',
    stderr: '',
    lines: [],
    waiters: [],
  };

  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');

  let buffer = '';
  child.stdout.on('data', (chunk) => {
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

  child.stderr.on('data', (chunk) => {
    state.stderr += chunk;
  });

  child.on('exit', (code, signal) => {
    state.exit = { code, signal };
    while (state.waiters.length) {
      state.waiters.shift().reject(new Error(`proxy exited code=${code} signal=${signal} stderr=${state.stderr}`));
    }
  });

  return state;
}

export function send(state, message) {
  state.child.stdin.write(`${JSON.stringify(message)}\n`);
}

export function readLine(state, timeoutMs = 8000) {
  if (state.lines.length) return Promise.resolve(state.lines.shift());
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for JSON-RPC line. stderr=${state.stderr}`));
    }, timeoutMs);
    state.waiters.push({
      resolve: (line) => {
        clearTimeout(timer);
        resolve(line);
      },
      reject: (error) => {
        clearTimeout(timer);
        reject(error);
      },
    });
  });
}

export async function readMessage(state, timeoutMs = 8000) {
  const line = await readLine(state, timeoutMs);
  return JSON.parse(line);
}

export function isRpcResponse(message, id) {
  return Boolean(
    message &&
      message.id === id &&
      typeof message.method !== 'string' &&
      (Object.prototype.hasOwnProperty.call(message, 'result') ||
        Object.prototype.hasOwnProperty.call(message, 'error')),
  );
}

export async function request(state, id, method, params, timeoutMs = 8000) {
  send(state, { jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) });
  const deadline = Date.now() + timeoutMs;
  const skipped = [];
  while (Date.now() < deadline) {
    const remaining = Math.max(1, deadline - Date.now());
    const message = await readMessage(state, remaining);
    if (isRpcResponse(message, id)) {
      message._skipped = skipped;
      return message;
    }
    skipped.push(message);
    if (message.method === 'roots/list' && message.id !== undefined) {
      send(state, { jsonrpc: '2.0', id: message.id, result: { roots: [] } });
    }
  }
  throw new Error(`Timed out waiting for response id ${id}. stderr=${state.stderr}`);
}

export async function handshake(state) {
  const init = await request(state, 1, 'initialize', {
    protocolVersion: '2024-11-05',
    capabilities: { roots: { listChanged: true } },
    clientInfo: { name: 'mcp-guard-test', version: '0.0.0' },
  });
  send(state, { jsonrpc: '2.0', method: 'notifications/initialized' });
  return init;
}

export async function callTool(state, id, name, args = {}) {
  return request(state, id, 'tools/call', { name, arguments: args });
}

export async function stop(state) {
  if (!state?.child) return;
  if (state.child.exitCode !== null || state.child.signalCode) return;

  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      try {
        state.child.kill('SIGTERM');
      } catch {
        // ignore
      }
      resolve();
    }, 2000);
    state.child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    try {
      state.child.stdin.end();
    } catch {
      // ignore
    }
  });
}

export function toolText(message) {
  return message?.result?.content?.[0]?.text ?? '';
}

export function readJsonl(file) {
  return fs.readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

export function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function childPids(ppid) {
  try {
    const out = execSync(`ps -o pid= --ppid ${ppid}`, { encoding: 'utf8' });
    return out.split(/\s+/).map((value) => Number.parseInt(value, 10)).filter(Boolean);
  } catch {
    return [];
  }
}
