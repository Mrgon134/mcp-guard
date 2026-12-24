import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  callTool,
  childPids,
  handshake,
  pidAlive,
  request,
  spawnProxy,
  stop,
} from './helpers.js';

describe('stdout purity', () => {
  it('writes only JSON-RPC messages to stdout', async () => {
    const state = spawnProxy(['--read-only', '--max-bytes', '4096']);
    try {
      await handshake(state);
      await request(state, 2, 'tools/list');
      await callTool(state, 3, 'list_tables');
      await callTool(state, 4, 'delete_database', { name: 'prod' });
      await callTool(state, 5, 'read_production_logs');

      const lines = state.stdout.split(/\r?\n/).filter((line) => line.trim());
      assert.ok(lines.length >= 4);
      for (const line of lines) {
        const parsed = JSON.parse(line);
        assert.equal(parsed.jsonrpc, '2.0');
      }
      assert.equal(state.stdout.includes('mcp-guard v'), false);
    } finally {
      await stop(state);
    }
  });
});

describe('process cleanup', () => {
  it('does not leave an orphan upstream after stdin EOF', async () => {
    const state = spawnProxy(['--read-only']);
    await handshake(state);
    await request(state, 2, 'tools/list');
    const upstream = childPids(state.child.pid);
    assert.ok(upstream.length >= 1, `expected upstream child, stderr=${state.stderr}`);

    await stop(state);
    await new Promise((resolve) => setTimeout(resolve, 200));

    assert.equal(pidAlive(state.child.pid), false);
    for (const pid of upstream) {
      assert.equal(pidAlive(pid), false, `upstream pid ${pid} still alive`);
    }
  });

  it('propagates SIGTERM and cleans up the upstream process', async () => {
    const state = spawnProxy();
    await handshake(state);
    const upstream = childPids(state.child.pid);
    assert.ok(upstream.length >= 1);

    state.child.kill('SIGTERM');
    await new Promise((resolve) => {
      if (state.child.exitCode !== null || state.child.signalCode) resolve();
      else state.child.once('exit', resolve);
    });
    await new Promise((resolve) => setTimeout(resolve, 250));

    for (const pid of upstream) {
      assert.equal(pidAlive(pid), false, `upstream pid ${pid} still alive after SIGTERM`);
    }
  });
});
