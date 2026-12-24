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
  fs.appendFileSync(logPath, `${JSON.stringify(record)}\n`, 'utf8');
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
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    records.push(JSON.parse(line));
  }
  return records;
}
