import { byteLength, estimateTokens } from './jsonrpc.js';

export function truncateUtf8(text, maxBytes) {
  const input = String(text ?? '');
  const buf = Buffer.from(input, 'utf8');
  if (buf.length <= maxBytes) return input;
  if (maxBytes <= 0) return '';

  let end = maxBytes;
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end -= 1;
  return buf.subarray(0, end).toString('utf8');
}

function collectText(result) {
  if (!result || typeof result !== 'object') return '';
  if (Array.isArray(result.content)) {
    return result.content
      .map((part) => (part && typeof part.text === 'string' ? part.text : ''))
      .filter(Boolean)
      .join('\n');
  }
  try {
    return JSON.stringify(result);
  } catch {
    return String(result);
  }
}

function noticeText(originalBytes, maxBytes, originalTokens) {
  return (
    `[mcp-guard] truncated response: original ${originalBytes} bytes ` +
    `(~${originalTokens} tokens) exceeded --max-bytes ${maxBytes}.`
  );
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
  const budget = Math.max(0, maxBytes - byteLength(notice) - 96);
  const kept = truncateUtf8(originalText, budget);
  const text = kept ? `${kept}\n\n${notice}` : notice;

  const capped = {
    jsonrpc: '2.0',
    id: message.id,
    result: {
      content: [{ type: 'text', text }],
      isError: Boolean(message.result?.isError),
      _meta: {
        'mcp-guard/truncated': true,
        'mcp-guard/originalBytes': originalBytes,
        'mcp-guard/maxBytes': maxBytes,
        'mcp-guard/originalTokens': originalTokens,
      },
    },
  };

  let encoded = JSON.stringify(capped);
  if (byteLength(encoded) > maxBytes) {
    const fallbackNotice = truncateUtf8(notice, Math.max(16, maxBytes - 80));
    capped.result.content[0].text = fallbackNotice;
    encoded = JSON.stringify(capped);
  }

  if (byteLength(encoded) > maxBytes) {
    capped.result = {
      content: [{ type: 'text', text: '[mcp-guard] truncated' }],
      isError: false,
      _meta: { 'mcp-guard/truncated': true, 'mcp-guard/originalBytes': originalBytes },
    };
    encoded = JSON.stringify(capped);
  }

  return {
    message: capped,
    truncated: true,
    originalBytes,
    responseBytes: byteLength(encoded),
    originalTokens,
    responseTokens: estimateTokens(encoded),
  };
}
