import { spawn } from 'node:child_process';
import { appendAuditRecord, buildAuditRecord } from './audit.js';
import { evaluateToolCall, isHiddenByPolicy, shouldDryRun } from './policy.js';
import { maybeRedact } from './redact.js';
import { capToolResponse } from './truncate.js';
import {
  attachLineReader,
  byteLength,
  estimateTokens,
  isRequest,
  isResponse,
  jsonRpcError,
  jsonRpcResult,
  rpcIdKey,
  toolTextResult,
  writeMessage,
  writeRawLine,
} from './jsonrpc.js';

const CLOSE_GRACE_MS = 1000;

function wrapSpawnError(command, error) {
  const detail = error?.code ? `${error.code}: ${error.message}` : error?.message || String(error);
  return new Error(`Failed to spawn upstream MCP server "${command}": ${detail}`);
}

function killChild(child, signal) {
  if (!child || child.exitCode !== null || child.signalCode) return;
  try {
    if (process.platform !== 'win32' && child.pid) {
      process.kill(-child.pid, signal);
      return;
    }
  } catch {
    // fall through to child.kill
  }
  try {
    child.kill(signal);
  } catch {
    // ignore
  }
}

export class GuardProxy {
  constructor({
    command,
    args = [],
    policy,
    stdin = process.stdin,
    stdout = process.stdout,
    stderr = process.stderr,
    env = process.env,
  }) {
    this.command = command;
    this.args = args;
    this.policy = policy;
    this.stdin = stdin;
    this.stdout = stdout;
    this.stderr = stderr;
    this.env = env;
    this.child = null;
    this.closing = false;
    this.executedCalls = 0;
    this.pending = new Map();
    this.exitPromise = null;
  }

  log(message) {
    this.stderr.write(`mcp-guard: ${message}\n`);
  }

  async start() {
    try {
      this.child = spawn(this.command, this.args, {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: this.env,
        shell: false,
        detached: process.platform !== 'win32',
      });
    } catch (error) {
      throw wrapSpawnError(this.command, error);
    }

    this.exitPromise = new Promise((resolve) => {
      this.child.on('exit', (code, signal) => resolve({ code, signal }));
    });

    const spawnError = new Promise((_, reject) => {
      this.child.on('error', (error) => reject(wrapSpawnError(this.command, error)));
    });
    spawnError.catch((error) => {
      if (this.closing) return;
      this.log(error.message);
      process.exit(1);
    });

    this.child.stderr.on('data', (chunk) => {
      this.stderr.write(chunk);
    });

    attachLineReader(this.stdin, {
      onMessage: (message, line) => this.#fromClient(message, line),
      onParseError: (error) => {
        this.log(`invalid JSON-RPC from host: ${error.message}`);
        writeMessage(this.stdout, jsonRpcError(null, -32700, 'Parse error'));
      },
      onEnd: () => {
        this.shutdown('stdin').catch((error) => {
          this.log(`shutdown failed: ${error.message}`);
          process.exit(1);
        });
      },
    });

    attachLineReader(this.child.stdout, {
      onMessage: (message, line) => this.#fromUpstream(message, line),
      onParseError: (error, line) => {
        this.log(
          `ignoring non-JSON stdout from upstream: ${error.message}${line ? ` (${line.slice(0, 120)})` : ''}`,
        );
      },
    });

    const shutdown = (signal) => {
      this.shutdown(signal).catch((error) => {
        this.log(`shutdown failed: ${error.message}`);
        process.exit(1);
      });
    };

    process.on('SIGINT', () => shutdown('SIGINT'));
    process.on('SIGTERM', () => shutdown('SIGTERM'));

    this.child.on('exit', (code, signal) => {
      if (this.closing) return;
      this.log(`upstream MCP server exited unexpectedly (code=${code}, signal=${signal})`);
      process.exit(code ?? 1);
    });

    await Promise.race([
      spawnError,
      new Promise((resolve) => setImmediate(resolve)),
    ]);
  }

  async shutdown(reason = 'shutdown') {
    if (this.closing) return;
    this.closing = true;

    const child = this.child;
    if (!child) {
      process.exit(0);
      return;
    }

    try {
      child.stdin.end();
    } catch {
      // ignore
    }

    if (reason === 'SIGINT' || reason === 'SIGTERM') {
      killChild(child, reason);
    }

    const timedOut = await Promise.race([
      this.exitPromise.then(() => false),
      new Promise((resolve) => setTimeout(() => resolve(true), CLOSE_GRACE_MS)),
    ]);

    if (timedOut && child.exitCode === null && !child.signalCode) {
      killChild(child, 'SIGTERM');
      const stillRunning = await Promise.race([
        this.exitPromise.then(() => false),
        new Promise((resolve) => setTimeout(() => resolve(true), CLOSE_GRACE_MS)),
      ]);
      if (stillRunning && child.exitCode === null && !child.signalCode) {
        killChild(child, 'SIGKILL');
        await Promise.race([
          this.exitPromise,
          new Promise((resolve) => setTimeout(resolve, 500)),
        ]);
      }
    }

    process.exit(0);
  }

  #fromClient(message, line) {
    if (Array.isArray(message)) {
      for (const item of message) this.#fromClient(item, JSON.stringify(item));
      return;
    }

    if (isRequest(message) && message.method === 'tools/call') {
      this.#handleToolCall(message);
      return;
    }

    if (isRequest(message) && message.method === 'tools/list') {
      this.pending.set(rpcIdKey(message.id), { kind: 'tools/list' });
      writeRawLine(this.child.stdin, line);
      return;
    }

    writeRawLine(this.child.stdin, line);
  }

  #fromUpstream(message, line) {
    if (Array.isArray(message)) {
      for (const item of message) this.#fromUpstream(item, JSON.stringify(item));
      return;
    }

    if (isResponse(message)) {
      const pending = this.pending.get(rpcIdKey(message.id));
      if (pending) this.pending.delete(rpcIdKey(message.id));

      if (pending?.kind === 'tools/list' && this.policy.hideBlocked) {
        const filtered = this.#filterToolsList(message);
        writeMessage(this.stdout, filtered);
        return;
      }

      if (pending?.kind === 'tools/call') {
        this.#finishAllowedCall(pending, message);
        return;
      }
    }

    writeRawLine(this.stdout, line);
  }

  #filterToolsList(message) {
    if (!message?.result || !Array.isArray(message.result.tools)) return message;
    return {
      ...message,
      result: {
        ...message.result,
        tools: message.result.tools.filter((tool) => !isHiddenByPolicy(tool?.name, this.policy)),
      },
    };
  }

  #handleToolCall(message) {
    const started = Date.now();
    const requestedTool = message.params?.name;
    const requestedArgs = message.params?.arguments ?? {};
    const unwrapped = unwrapSlimCall(requestedTool, requestedArgs);
    const tool = unwrapped.tool;
    const args = unwrapped.args;
    const requestBytes = byteLength(message);

    if (typeof requestedTool !== 'string' || !requestedTool) {
      const result = toolTextResult('[mcp-guard] tools/call requires a string "name".', true);
      const response = jsonRpcResult(message.id, result);
      this.#audit({
        tool: requestedTool ?? null,
        args,
        decision: 'blocked',
        reason: 'tools/call requires a string name',
        started,
        requestBytes,
        response,
        truncated: false,
      });
      writeMessage(this.stdout, response);
      return;
    }

    const evaluation = evaluateToolCall(tool, this.policy);
    const dryRun = shouldDryRun(evaluation, this.policy, tool);

    if (!evaluation.allowed && !dryRun) {
      const result = toolTextResult(`[mcp-guard] blocked ${tool}: ${evaluation.reason}`, true);
      const response = jsonRpcResult(message.id, result);
      this.#audit({
        tool,
        args,
        decision: 'blocked',
        reason: evaluation.reason,
        started,
        requestBytes,
        response,
        truncated: false,
      });
      writeMessage(this.stdout, response);
      return;
    }

    if (dryRun) {
      const preview = maybeRedact(args, this.policy.redact !== false);
      const text = [
        `[mcp-guard dry-run] tool "${tool}" was not executed upstream.`,
        `reason: ${evaluation.allowed ? 'read-only write call intercepted by --dry-run' : evaluation.reason}`,
        `arguments: ${JSON.stringify(preview)}`,
      ].join('\n');
      const result = toolTextResult(text, false);
      const response = jsonRpcResult(message.id, result);
      this.#audit({
        tool,
        args,
        decision: 'dry-run',
        reason: evaluation.allowed ? 'dry-run intercepted write call' : evaluation.reason,
        started,
        requestBytes,
        response,
        truncated: false,
      });
      writeMessage(this.stdout, response);
      return;
    }

    if (this.policy.maxCalls != null && this.executedCalls >= this.policy.maxCalls) {
      const reason = `per-session --max-calls ${this.policy.maxCalls} exceeded`;
      const result = toolTextResult(`[mcp-guard] rate-limited ${tool}: ${reason}`, true);
      const response = jsonRpcResult(message.id, result);
      this.#audit({
        tool,
        args,
        decision: 'rate-limited',
        reason,
        started,
        requestBytes,
        response,
        truncated: false,
      });
      writeMessage(this.stdout, response);
      return;
    }

    this.executedCalls += 1;
    this.pending.set(rpcIdKey(message.id), {
      kind: 'tools/call',
      tool,
      args,
      started,
      requestBytes,
      reason: evaluation.reason,
    });
    writeMessage(this.child.stdin, message);
  }

  #finishAllowedCall(pending, message) {
    let outbound = message;
    let truncated = false;
    let originalBytes;
    let originalTokens;

    if (this.policy.maxBytes != null && (message.result !== undefined || message.error !== undefined)) {
      const capped = capToolResponse(message, this.policy.maxBytes);
      outbound = capped.message;
      truncated = capped.truncated;
      originalBytes = capped.originalBytes;
      originalTokens = capped.originalTokens;
    }

    this.#audit({
      tool: pending.tool,
      args: pending.args,
      decision: 'allowed',
      reason: truncated ? `${pending.reason}; response truncated by --max-bytes` : pending.reason,
      started: pending.started,
      requestBytes: pending.requestBytes,
      response: outbound,
      truncated,
      originalBytes,
      originalTokens,
    });
    writeMessage(this.stdout, outbound);
  }

  #audit({
    tool,
    args,
    decision,
    reason,
    started,
    requestBytes,
    response,
    truncated,
    originalBytes,
    originalTokens,
  }) {
    if (!this.policy.logPath) return;
    const encoded = JSON.stringify(response);
    const record = buildAuditRecord({
      tool,
      args,
      decision,
      reason,
      latencyMs: Date.now() - started,
      requestBytes,
      responseBytes: byteLength(encoded),
      truncated,
      estTokens: estimateTokens(encoded),
      originalBytes,
      originalTokens,
      redact: this.policy.redact !== false,
    });
    try {
      appendAuditRecord(this.policy.logPath, record);
    } catch (error) {
      this.log(`failed to write audit log: ${error.message}`);
    }
  }
}

function unwrapSlimCall(tool, args) {
  if (tool === 'call_tool' && args && typeof args === 'object' && typeof args.name === 'string' && args.name) {
    return {
      tool: args.name,
      args: args.arguments && typeof args.arguments === 'object' ? args.arguments : {},
    };
  }
  return { tool, args };
}
