import { byteLength, estimateTokens } from './jsonrpc.js';

export function truncateUtf8(text, maxBytes) {
  const input = String(text ?? '');
  const buf = Buffer.from(input, 'utf8');
  if (buf.length <= maxBytes) return input;
  if (maxBytes <= 0) return '';

  let end = Math.min(maxBytes, buf.length);
  while (end > 0 && end < buf.length && (buf[end] & 0xc0) === 0x80) end -= 1;
  return buf.subarray(0, end).toString('utf8');
}

function collectText(payload) {
  if (!payload || typeof payload !== 'object') return payload == null ? '' : String(payload);
  if (Array.isArray(payload.content)) {
    const parts = [];
    for (const part of payload.content) {
      if (!part || typeof part !== 'object') continue;
      if (typeof part.text === 'string' && part.text) parts.push(part.text);
      else if (part.type && part.type !== 'text') {
        parts.push(`[mcp-guard] omitted ${part.type} content while truncating`);
      }
    }
    if (parts.length) return parts.join('\n');
  }
  if (typeof payload.message === 'string') return payload.message;
  try {
    return JSON.stringify(payload);
  } catch {
    return String(payload);
  }
}

function noticeText(originalBytes, maxBytes, originalTokens) {
  return (
    `[mcp-guard] truncated response: original ${originalBytes} bytes ` +
    `(~${originalTokens} tokens) exceeded --max-bytes ${maxBytes}.`
  );
}

function buildCappedMessage(message, text, originalBytes, maxBytes, originalTokens) {
  const isError = Boolean(message.result?.isError || message.error);
  return {
    jsonrpc: '2.0',
    id: message.id,
    result: {
      content: [{ type: 'text', text }],
      isError,
      _meta: {
        'mcp-guard/truncated': true,
        'mcp-guard/originalBytes': originalBytes,
        'mcp-guard/maxBytes': maxBytes,
        'mcp-guard/originalTokens': originalTokens,
      },
    },
  };
}

function encodedSize(message) {
  return byteLength(JSON.stringify(message));
}

export function capToolResponse(message, maxBytes) {
  const serialized = JSON.stringify(message);
  const originalBytes = byteLength(serialized);
  const originalTokens = estimateTokens(serialized);

  if (!Number.isInteger(maxBytes) || maxBytes <= 0 || originalBytes <= maxBytes) {
    return {
      message,
      truncated: false,
      originalBytes,
      responseBytes: originalBytes,
      originalTokens,
      responseTokens: originalTokens,
    };
  }

  const notice = noticeText(originalBytes, maxBytes, originalTokens);
  const originalText = collectText(message.result ?? message.error ?? {});

  let lo = 0;
  let hi = Buffer.byteLength(originalText, 'utf8');
  let bestText = notice;
  let bestMessage = buildCappedMessage(message, notice, originalBytes, maxBytes, originalTokens);

  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const prefix = truncateUtf8(originalText, mid);
    const text = prefix ? `${prefix}\n\n${notice}` : notice;
    const candidate = buildCappedMessage(message, text, originalBytes, maxBytes, originalTokens);
    if (encodedSize(candidate) <= maxBytes) {
      bestText = text;
      bestMessage = candidate;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  if (encodedSize(bestMessage) > maxBytes) {
    const compact = {
      jsonrpc: '2.0',
      id: message.id,
      result: {
        content: [{ type: 'text', text: truncateUtf8(notice, Math.max(16, maxBytes - 64)) || '[mcp-guard] truncated' }],
        isError: Boolean(message.result?.isError || message.error),
        _meta: { 'mcp-guard/truncated': true, 'mcp-guard/originalBytes': originalBytes },
      },
    };
    bestMessage = compact;
    bestText = compact.result.content[0].text;
  }

  const encoded = JSON.stringify(bestMessage);
  return {
    message: bestMessage,
    truncated: true,
    originalBytes,
    responseBytes: byteLength(encoded),
    originalTokens,
    responseTokens: estimateTokens(encoded),
    keptText: bestText,
  };
}
