import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { matchGlob } from '../src/glob.js';
import {
  evaluateToolCall,
  isReadOnlyBlocked,
  shouldDryRun,
} from '../src/policy.js';
import { DEFAULT_POLICY } from '../src/config.js';

function policy(overrides = {}) {
  return { ...DEFAULT_POLICY, allow: [], deny: [], ...overrides };
}

describe('glob matching', () => {
  it('matches * and ?', () => {
    assert.equal(matchGlob('delete_database', 'delete*'), true);
    assert.equal(matchGlob('drop_table', 'drop?table'), true);
    assert.equal(matchGlob('list_tables', 'delete*'), false);
    assert.equal(matchGlob('Get_User', 'get_*'), true);
  });
});

describe('read-only policy', () => {
  it('blocks destructive and write tools', () => {
    for (const name of [
      'delete_database',
      'drop_table',
      'send_email',
      'exec_shell',
      'create_user',
      'remove_item',
      'write_file',
      'update_record',
      'run_command',
      'rm_rf',
      'kill_process',
      'eval_js',
    ]) {
      assert.equal(isReadOnlyBlocked(name), true, name);
    }
  });

  it('allows read/list/get/search/inspect tools', () => {
    for (const name of [
      'list_tables',
      'get_user',
      'search_docs',
      'inspect_schema',
      'read_config',
      'read_production_logs',
      'echo_secrets',
      'postgres_query',
      'get_deleted_items',
      'get-sum',
    ]) {
      assert.equal(isReadOnlyBlocked(name), false, name);
    }
  });

  it('matches case-insensitive and nested write names', () => {
    for (const name of [
      'DELETE_DATABASE',
      'deleteDatabase',
      'sendEmail',
      'db.delete_user',
      'github_delete_repo',
      'rm-rf',
      'read_and_delete',
    ]) {
      assert.equal(isReadOnlyBlocked(name), true, name);
    }
  });
});

describe('allow/deny precedence', () => {
  it('deny always wins over allow', () => {
    const result = evaluateToolCall('delete_database', policy({
      allow: ['delete_*'],
      deny: ['delete_database'],
    }));
    assert.equal(result.allowed, false);
    assert.match(result.reason, /deny/);
  });

  it('allow restricts callable tools', () => {
    const p = policy({ allow: ['list_*', 'get_*'] });
    assert.equal(evaluateToolCall('list_tables', p).allowed, true);
    assert.equal(evaluateToolCall('drop_table', p).allowed, false);
  });

  it('read-only blocks writes even without deny', () => {
    const p = policy({ readOnly: true });
    assert.equal(evaluateToolCall('delete_database', p).allowed, false);
    assert.equal(evaluateToolCall('list_tables', p).allowed, true);
  });
});

describe('dry-run decisions', () => {
  it('dry-runs blocked calls', () => {
    const p = policy({ deny: ['drop_*'], dryRun: true });
    const evaluation = evaluateToolCall('drop_table', p);
    assert.equal(shouldDryRun(evaluation, p, 'drop_table'), true);
  });

  it('dry-runs write calls when paired with read-only', () => {
    const p = policy({ readOnly: true, dryRun: true });
    const evaluation = evaluateToolCall('send_email', p);
    assert.equal(shouldDryRun(evaluation, p, 'send_email'), true);
    const readEval = evaluateToolCall('list_tables', p);
    assert.equal(shouldDryRun(readEval, p, 'list_tables'), false);
  });
});
