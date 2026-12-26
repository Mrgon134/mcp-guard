import { readAuditLog } from './audit.js';

function pad(value, width, align = 'left') {
  const text = String(value);
  if (text.length >= width) return text;
  const fill = ' '.repeat(width - text.length);
  return align === 'right' ? `${fill}${text}` : `${text}${fill}`;
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
}

function median(sorted) {
  if (sorted.length === 0) return 0;
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

export function summarizeAudit(records) {
  const counts = {
    total: records.length,
    allowed: 0,
    blocked: 0,
    'dry-run': 0,
    'rate-limited': 0,
  };
  const blockedTools = new Map();
  const toolCounts = new Map();
  const latencies = [];
  let bytesCapped = 0;
  let tokensCapped = 0;
  let truncatedCalls = 0;
  let responseBytes = 0;
  let estTokens = 0;

  for (const record of records) {
    const decision = record.decision;
    if (counts[decision] !== undefined) counts[decision] += 1;
    const tool = record.tool || '(unknown)';
    toolCounts.set(tool, (toolCounts.get(tool) || 0) + 1);
    if (decision === 'blocked' || decision === 'dry-run') {
      blockedTools.set(tool, (blockedTools.get(tool) || 0) + 1);
    }
    if (Number.isFinite(record.latencyMs)) latencies.push(record.latencyMs);
    responseBytes += record.responseBytes || 0;
    estTokens += record.estTokens || 0;
    if (record.truncated) {
      truncatedCalls += 1;
      const originalBytes = record.originalBytes || record.responseBytes || 0;
      const originalTokens = record.originalTokens || record.estTokens || 0;
      bytesCapped += Math.max(0, originalBytes - (record.responseBytes || 0));
      tokensCapped += Math.max(0, originalTokens - (record.estTokens || 0));
    }
  }

  latencies.sort((a, b) => a - b);

  const topTools = [...toolCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 8);

  const blockedBreakdown = [...blockedTools.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));

  return {
    counts,
    blockedBreakdown,
    topTools,
    truncatedCalls,
    bytesCapped,
    tokensCapped,
    responseBytes,
    estTokens,
    p50: median(latencies),
    p95: percentile(latencies, 95),
    maxLatency: latencies.length ? latencies[latencies.length - 1] : 0,
  };
}

function row(label, value) {
  return `│ ${pad(label, 28)} │ ${pad(value, 18, 'right')} │`;
}

export function formatReport(records, logPath) {
  const summary = summarizeAudit(records);
  const skipped = Array.isArray(records.skipped) ? records.skipped : [];
  const lines = [
    'mcp-guard audit report',
    `log: ${logPath}`,
    '',
    '┌──────────────────────────────┬────────────────────┐',
    row('total calls', summary.counts.total),
    row('allowed', summary.counts.allowed),
    row('blocked', summary.counts.blocked),
    row('dry-run', summary.counts['dry-run']),
    row('rate-limited', summary.counts['rate-limited']),
    row('truncated responses', summary.truncatedCalls),
    row('bytes capped', summary.bytesCapped),
    row('tokens capped', summary.tokensCapped),
    row('response bytes', summary.responseBytes),
    row('estimated tokens', summary.estTokens),
    row('p50 latency ms', summary.p50),
    row('max latency ms', summary.maxLatency),
    '└──────────────────────────────┴────────────────────┘',
    '',
    'blocked / dry-run tools',
  ];

  if (summary.blockedBreakdown.length === 0) {
    lines.push('  (none)');
  } else {
    for (const [tool, count] of summary.blockedBreakdown) {
      lines.push(`  ${pad(tool, 28)} ${count}`);
    }
  }

  lines.push('', 'top tools');
  if (summary.topTools.length === 0) {
    lines.push('  (none)');
  } else {
    for (const [tool, count] of summary.topTools) {
      lines.push(`  ${pad(tool, 28)} ${count}`);
    }
  }

  if (skipped.length > 0) {
    lines.push('', `skipped malformed JSONL lines: ${skipped.length}`);
    for (const item of skipped.slice(0, 8)) {
      lines.push(`  line ${item.line}: ${item.error}`);
    }
  }

  lines.push('');
  return { text: `${lines.join('\n')}\n`, summary: { ...summary, skipped: skipped.length } };
}

export function renderReportFile(logPath) {
  const records = readAuditLog(logPath);
  return formatReport(records, logPath);
}
