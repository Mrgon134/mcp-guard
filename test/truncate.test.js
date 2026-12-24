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
    assert.match(capped.message.result.content[0].text, /\[mcp-guard\] truncated/);
    JSON.parse(JSON.stringify(capped.message));
  });
});
