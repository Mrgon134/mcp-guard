import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  callTool,
  handshake,
  readJsonl,
  request,
  send,
  spawnProxy,
  stop,
  tmpLog,
  toolText,
} from './helpers.js';

const sessions = [];

afterEach(async () => {
  while (sessions.length) {
    await stop(sessions.pop());
  }
});

async function start(args = []) {
  const state = spawnProxy(args);
  sessions.push(state);
  await handshake(state);
  return state;
}

describe('transparent proxy', () => {
  it('passes initialize, tools/list, and safe tools/call through', async () => {
    const state = spawnProxy();
    sessions.push(state);
    const init = await handshake(state);
    assert.equal(init.result.serverInfo.name, 'mock-risky-server');

    const listed = await request(state, 2, 'tools/list');
    const names = listed.result.tools.map((tool) => tool.name);
    assert.ok(names.includes('list_tables'));
    assert.ok(names.includes('delete_database'));

    const called = await callTool(state, 3, 'list_tables');
    assert.equal(called.result.isError, false);
    assert.match(toolText(called), /users/);
  });

  it('passes resources, prompts, completion, logging, and ping', async () => {
    const state = await start();
    const ping = await request(state, 10, 'ping');
    assert.deepEqual(ping.result, {});

    const resources = await request(state, 11, 'resources/list');
    assert.equal(resources.result.resources[0].name, 'readme');

    const read = await request(state, 12, 'resources/read', { uri: 'file:///docs/readme.md' });
    assert.match(read.result.contents[0].text, /hello from mock resource/);

    const prompts = await request(state, 13, 'prompts/list');
    assert.equal(prompts.result.prompts[0].name, 'summarize');

    const prompt = await request(state, 14, 'prompts/get', { name: 'summarize' });
    assert.equal(prompt.result.messages[0].role, 'user');

    const completion = await request(state, 15, 'completion/complete', {
      ref: { type: 'ref/prompt', name: 'summarize' },
      argument: { name: 'topic', value: 'in' },
    });
    assert.deepEqual(completion.result.completion.values, ['users', 'orders']);

    const logging = await request(state, 16, 'logging/setLevel', { level: 'info' });
    assert.deepEqual(logging.result, {});
  });

  it('forwards bidirectional notifications and roots/list', async () => {
    const state = spawnProxy();
    sessions.push(state);
    await handshake(state);
    const listed = await request(state, 2, 'tools/list');
    const skipped = listed._skipped ?? [];
    assert.ok(skipped.some((message) => message.method === 'notifications/tools/list_changed'));
    assert.ok(skipped.some((message) => message.method === 'roots/list'));
  });
});

describe('guardrails', () => {
  it('blocks destructive tools in read-only mode', async () => {
    const state = await start(['--read-only']);
    const blocked = await callTool(state, 3, 'delete_database', { name: 'prod' });
    assert.equal(blocked.result.isError, true);
    assert.match(toolText(blocked), /\[mcp-guard\] blocked/);

    const allowed = await callTool(state, 4, 'get_user', { id: 'u_1' });
    assert.equal(allowed.result.isError, false);
    assert.match(toolText(allowed), /ada@example.com/);
  });

  it('honors deny over allow', async () => {
    const state = await start(['--allow', 'delete_*,list_*', '--deny', 'delete_database']);
    const denied = await callTool(state, 3, 'delete_database', { name: 'prod' });
    assert.equal(denied.result.isError, true);
    const allowed = await callTool(state, 4, 'list_tables');
    assert.equal(allowed.result.isError, false);
    const notAllowed = await callTool(state, 5, 'get_user', { id: 'u_1' });
    assert.equal(notAllowed.result.isError, true);
  });

  it('hides blocked tools from tools/list', async () => {
    const state = await start(['--read-only', '--hide-blocked']);
    const listed = await request(state, 2, 'tools/list');
    const names = listed.result.tools.map((tool) => tool.name);
    assert.ok(names.includes('list_tables'));
    assert.equal(names.includes('delete_database'), false);
    assert.equal(names.includes('exec_shell'), false);
  });

  it('returns a labeled dry-run result without executing upstream', async () => {
    const state = await start(['--read-only', '--dry-run']);
    const dry = await callTool(state, 3, 'drop_table', { table: 'users' });
    assert.equal(dry.result.isError, false);
    assert.match(toolText(dry), /\[mcp-guard dry-run\]/);
    assert.doesNotMatch(toolText(dry), /DROPPED table/);
  });

  it('enforces --max-calls', async () => {
    const state = await start(['--max-calls', '1']);
    const first = await callTool(state, 3, 'list_tables');
    assert.equal(first.result.isError, false);
    const second = await callTool(state, 4, 'get_user', { id: 'u_1' });
    assert.equal(second.result.isError, true);
    assert.match(toolText(second), /rate-limited/);
  });

  it('caps oversized tools/call responses', async () => {
    const state = await start(['--max-bytes', '4096']);
    const called = await callTool(state, 3, 'read_production_logs', { service: 'api' });
    const { _skipped, ...rpc } = called;
    const encoded = JSON.stringify(rpc);
    assert.ok(Buffer.byteLength(encoded, 'utf8') <= 4096);
    assert.ok(Buffer.byteLength(encoded, 'utf8') >= 3000);
    assert.match(toolText(called), /prod api/);
    assert.match(toolText(called), /\[mcp-guard\] truncated/);
    assert.equal(called.result._meta['mcp-guard/truncated'], true);
  });
});

describe('audit log', () => {
  it('writes JSONL records and redacts secrets by default', async () => {
    const logPath = tmpLog();
    const state = await start(['--read-only', '--log', logPath]);
    await callTool(state, 3, 'echo_secrets', {
      password: 'hunter2',
      api_key: 'sk-live-secret-value-123456',
      note: 'token ghp_abcdefghijklmnopqrstuvwxyz1234',
    });
    await callTool(state, 4, 'delete_database', { name: 'prod' });

    const records = readJsonl(logPath);
    assert.equal(records.length, 2);
    assert.equal(records[0].decision, 'allowed');
    assert.equal(records[1].decision, 'blocked');
    assert.equal(records[0].args.password, '[REDACTED]');
    assert.equal(records[0].args.api_key, '[REDACTED]');
    assert.equal(JSON.stringify(records[0]).includes('ghp_abcdefghijklmnopqrstuvwxyz1234'), false);
    for (const key of ['timestamp', 'tool', 'args', 'decision', 'reason', 'latencyMs', 'requestBytes', 'responseBytes', 'truncated', 'estTokens']) {
      assert.ok(key in records[0], key);
    }
  });

  it('can disable redaction', async () => {
    const logPath = tmpLog();
    const state = await start(['--no-redact', '--log', logPath]);
    await callTool(state, 3, 'echo_secrets', { password: 'hunter2' });
    const records = readJsonl(logPath);
    assert.equal(records[0].args.password, 'hunter2');
  });
});

describe('config file', () => {
  it('loads policy from --config and lets CLI override', async () => {
    const configPath = tmpLog('policy.json');
    fs.writeFileSync(configPath, JSON.stringify({
      readOnly: true,
      hideBlocked: true,
      deny: ['list_tables'],
    }));
    const state = await start(['--config', configPath, '--hide-blocked']);
    const listed = await request(state, 2, 'tools/list');
    const names = listed.result.tools.map((tool) => tool.name);
    assert.equal(names.includes('delete_database'), false);
    assert.equal(names.includes('list_tables'), false);

    const blocked = await callTool(state, 3, 'drop_table', { table: 'users' });
    assert.equal(blocked.result.isError, true);
  });
});
