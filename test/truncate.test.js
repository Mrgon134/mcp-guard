import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { capToolResponse, truncateUtf8 } from '../src/truncate.js';

describe('UTF-8 truncation', () => {
  it('does not split multibyte characters', () => {
    const text = 'hello 🌍 world';
    const truncated = truncateUtf8(text, 8);
    assert.equal(Buffer.from(truncated, 'utf8').toString('utf8'), truncated);
    assert.equal(truncated.includes('\uFFFD'), false);
  });

  it('caps oversized tool responses and keeps valid JSON', () => {
    const message = {
      jsonrpc: '2.0',
      id: 7,
      result: {
        content: [{ type: 'text', text: 'x'.repeat(20_000) }],
        isError: false,
      },
    };
    const capped = capToolResponse(message, 4096);
    assert.equal(capped.truncated, true);
    assert.ok(capped.responseBytes <= 4096);
    assert.ok(capped.responseBytes >= 3000, `expected useful payload near 4096, got ${capped.responseBytes}`);
    assert.match(capped.message.result.content[0].text, /x{100,}/);
    assert.match(capped.message.result.content[0].text, /\[mcp-guard\] truncated/);
    JSON.parse(JSON.stringify(capped.message));
  });

  it('keeps a UTF-8-safe prefix when the cut lands inside a multibyte character', () => {
    const text = `${'a'.repeat(20)}🌍${'b'.repeat(20)}`;
    const truncated = truncateUtf8(text, 22);
    assert.equal(truncated.includes('\uFFFD'), false);
    assert.equal(Buffer.from(truncated, 'utf8').toString('utf8'), truncated);
    assert.equal(truncated.includes('🌍'), false);
    assert.equal(truncated.startsWith('a'.repeat(20)), true);
  });

  it('notes omitted non-text content instead of silently dropping it', () => {
    const message = {
      jsonrpc: '2.0',
      id: 9,
      result: {
        content: [
          { type: 'text', text: 'Here is the image you requested.' },
          { type: 'image', data: 'A'.repeat(8000), mimeType: 'image/png' },
        ],
        isError: false,
      },
    };
    const capped = capToolResponse(message, 4096);
    assert.equal(capped.truncated, true);
    assert.ok(capped.responseBytes <= 4096);
    assert.match(capped.message.result.content[0].text, /Here is the image you requested/);
    assert.match(capped.message.result.content[0].text, /omitted image content/);
    assert.match(capped.message.result.content[0].text, /\[mcp-guard\] truncated/);
  });
});
