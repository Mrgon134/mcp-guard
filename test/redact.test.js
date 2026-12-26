import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { redactValue, REDACTED } from '../src/redact.js';

describe('secret redaction', () => {
  it('redacts common secret value patterns', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123signature';
    const input = {
      note: 'key sk-abc1234567890xyz and ghp_abcdefghijklmnopqrstuvwxyz1234',
      slack: 'xoxb-1234567890-abcdef',
      auth: 'Bearer abcdefghijk.token',
      jwt,
      aws: 'AKIAIOSFODNN7EXAMPLE',
    };
    const out = redactValue(input);
    const dumped = JSON.stringify(out);
    assert.equal(dumped.includes('sk-abc1234567890xyz'), false);
    assert.equal(dumped.includes('ghp_abcdefghijklmnopqrstuvwxyz1234'), false);
    assert.equal(dumped.includes('xoxb-1234567890-abcdef'), false);
    assert.equal(dumped.includes('Bearer abcdefghijk.token'), false);
    assert.equal(dumped.includes(jwt), false);
    assert.equal(dumped.includes('AKIAIOSFODNN7EXAMPLE'), false);
    assert.equal(dumped.includes(REDACTED), true);
  });

  it('redacts sensitive argument keys', () => {
    const out = redactValue({
      password: 'hunter2',
      secret: 's3cr3t',
      token: 'abc',
      api_key: 'xyz',
      apiKey: 'xyz',
      authorization: 'Basic abc',
      cookie: 'sid=1',
      private_key: '-----BEGIN-----',
      username: 'ada',
    });
    assert.equal(out.password, REDACTED);
    assert.equal(out.secret, REDACTED);
    assert.equal(out.token, REDACTED);
    assert.equal(out.api_key, REDACTED);
    assert.equal(out.apiKey, REDACTED);
    assert.equal(out.authorization, REDACTED);
    assert.equal(out.cookie, REDACTED);
    assert.equal(out.private_key, REDACTED);
    assert.equal(out.username, 'ada');
  });

  it('redacts nested values, query params, stringified JSON, PEM keys, and sk-proj tokens', () => {
    const pem = '-----BEGIN PRIVATE KEY-----\nMIIBfake\n-----END PRIVATE KEY-----';
    const out = redactValue({
      nested: { list: [{ token: 'abc' }] },
      url: 'https://example.test/v1?api_key=supersecret&ok=1',
      blob: '{"password":"hunter2","user":"ada"}',
      pem,
      proj: 'sk-proj-abcdefghijklmnopqrstuvwxyz',
    });
    assert.equal(out.nested.list[0].token, REDACTED);
    assert.equal(out.url.includes('supersecret'), false);
    assert.equal(out.blob.includes('hunter2'), false);
    assert.equal(out.pem.includes('BEGIN PRIVATE KEY'), false);
    assert.equal(out.proj, REDACTED);
  });
});
