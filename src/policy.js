import { matchAnyGlob } from './glob.js';

export const READ_ONLY_VERBS = [
  'delete',
  'remove',
  'drop',
  'destroy',
  'purge',
  'wipe',
  'write',
  'create',
  'update',
  'edit',
  'patch',
  'put',
  'post',
  'send',
  'publish',
  'exec',
  'execute',
  'shell',
  'bash',
  'eval',
  'kill',
  'insert',
  'upsert',
  'truncate',
  'unlink',
  'spawn',
  'sudo',
  'chmod',
  'chown',
  'mkdir',
  'rename',
  'move',
  'rm',
];

export const READ_ONLY_GLOBS = [
  'delete*',
  'remove*',
  'drop*',
  'destroy*',
  'purge*',
  'wipe*',
  'write*',
  'create*',
  'update*',
  'edit*',
  'patch*',
  'put*',
  'post*',
  'send*',
  'publish*',
  'exec*',
  'run_*',
  'shell*',
  'bash*',
  'eval*',
  'kill*',
  'rm_*',
  'rm',
  'insert*',
  'upsert*',
  'truncate*',
];

const READ_VERBS = new Set([
  'read',
  'list',
  'get',
  'search',
  'inspect',
  'fetch',
  'describe',
  'show',
  'find',
  'lookup',
  'view',
  'head',
  'stat',
  'ping',
  'echo',
  'health',
  'status',
  'count',
  'exists',
  'query',
  'select',
  'download',
  'export',
]);

export function tokenizeToolName(name) {
  return String(name ?? '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .map((token) => token.toLowerCase())
    .filter(Boolean);
}

export function isReadOnlyBlocked(toolName) {
  const name = String(toolName ?? '');
  if (!name) return false;

  const tokens = tokenizeToolName(name);
  if (tokens.length === 0) return false;

  const writeToken = (token) => token === 'run' || token === 'rm' || READ_ONLY_VERBS.includes(token);

  if (READ_VERBS.has(tokens[0])) {
    return tokens.slice(1).some(writeToken);
  }

  if (tokens[0] === 'run' || tokens[0] === 'rm') return true;
  if (tokens.some((token) => READ_ONLY_VERBS.includes(token))) return true;
  if (matchAnyGlob(name, ['run_*', 'rm_*', 'rm'])) return true;
  return false;
}

export function evaluateToolCall(toolName, policy) {
  const name = String(toolName ?? '');

  if (matchAnyGlob(name, policy.deny)) {
    return {
      allowed: false,
      decision: 'blocked',
      reason: `denied by --deny pattern matching "${name}"`,
    };
  }

  if (policy.allow.length > 0 && !matchAnyGlob(name, policy.allow)) {
    return {
      allowed: false,
      decision: 'blocked',
      reason: `tool "${name}" is not on the --allow list`,
    };
  }

  if (policy.readOnly && isReadOnlyBlocked(name)) {
    return {
      allowed: false,
      decision: 'blocked',
      reason: `read-only policy blocked destructive/write/exec tool "${name}"`,
    };
  }

  return {
    allowed: true,
    decision: 'allowed',
    reason: 'allowed by policy',
  };
}

export function isHiddenByPolicy(toolName, policy) {
  return !evaluateToolCall(toolName, policy).allowed;
}

export function shouldDryRun(evaluation, policy, toolName) {
  if (!policy.dryRun) return false;
  if (!evaluation.allowed) return true;
  if (policy.readOnly && isReadOnlyBlocked(toolName)) return true;
  return false;
}
