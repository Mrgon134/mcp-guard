import fs from 'node:fs';
import path from 'node:path';
import { maybeRedact } from './redact.js';

export function ensureLogDir(logPath) {
  const dir = path.dirname(path.resolve(logPath));
  fs.mkdirSync(dir, { recursive: true });
}

export function appendAuditRecord(logPath, record) {
  if (!logPath) return;
  ensureLogDir(logPath);
  const existed = fs.existsSync(logPath);
  fs.appendFileSync(logPath, `${JSON.stringify(record)}\n`, { encoding: 'utf8', mode: 0o600 });
  if (!existed) {
    try {
      fs.chmodSync(logPath, 0o600);
    } catch {
      // chmod is best-effort on platforms that ignore POSIX modes
    }
  }
}

export function buildAuditRecord({
  tool,
  args,
  decision,
  reason,
  latencyMs,
  requestBytes,
  responseBytes,
  truncated,
  estTokens,
  originalBytes,
  originalTokens,
  redact,
}) {
  const record = {
    timestamp: new Date().toISOString(),
    tool: tool ?? null,
    args: maybeRedact(args ?? {}, redact !== false),
    decision,
    reason: reason ?? '',
    latencyMs: Number.isFinite(latencyMs) ? Math.max(0, Math.round(latencyMs)) : 0,
    requestBytes: requestBytes ?? 0,
    responseBytes: responseBytes ?? 0,
    truncated: Boolean(truncated),
    estTokens: estTokens ?? 0,
  };
  if (truncated) {
    record.originalBytes = originalBytes ?? responseBytes ?? 0;
    record.originalTokens = originalTokens ?? estTokens ?? 0;
  }
  return record;
}

export function readAuditLog(logPath) {
  const raw = fs.readFileSync(logPath, 'utf8');
  const records = [];
  const skipped = [];
  const lines = raw.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.trim()) continue;
    try {
      records.push(JSON.parse(line));
    } catch (error) {
      skipped.push({ line: i + 1, error: error.message, preview: line.slice(0, 80) });
    }
  }
  records.skipped = skipped;
  return records;
}
