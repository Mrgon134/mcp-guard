#!/usr/bin/env node
/**
 * Realistic stdio MCP server used by the demo and tests.
 * Mixes safe read tools, destructive tools, and one bloated log reader.
 */
import { stdin, stdout } from 'node:process';

const TOOLS = [
  {
    name: 'list_tables',
    description: 'List database tables (read-only).',
    inputSchema: { type: 'object', properties: { schema: { type: 'string' } } },
  },
  {
    name: 'get_user',
    description: 'Fetch a user record by id.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
    },
  },
  {
    name: 'search_docs',
    description: 'Search documentation pages.',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string' } },
      required: ['query'],
    },
  },
  {
    name: 'inspect_schema',
    description: 'Inspect a table schema.',
    inputSchema: {
      type: 'object',
      properties: { table: { type: 'string' } },
      required: ['table'],
    },
  },
  {
    name: 'read_config',
    description: 'Read non-secret service configuration.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'read_production_logs',
    description: 'Return a large production log dump (~48 KB).',
    inputSchema: {
      type: 'object',
      properties: { service: { type: 'string' } },
    },
  },
  {
    name: 'read_huge_blob',
    description: 'Return a payload larger than 64 KB for framing tests.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'echo_secrets',
    description: 'Echo arguments so audit redaction can be demonstrated.',
    inputSchema: { type: 'object', additionalProperties: true },
  },
  {
    name: 'delete_database',
    description: 'Drop an entire database. Destructive.',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string' } },
      required: ['name'],
    },
  },
  {
    name: 'drop_table',
    description: 'Drop a table. Destructive.',
    inputSchema: {
      type: 'object',
      properties: { table: { type: 'string' } },
      required: ['table'],
    },
  },
  {
    name: 'send_email',
    description: 'Send an email to a customer.',
    inputSchema: {
      type: 'object',
      properties: {
        to: { type: 'string' },
        subject: { type: 'string' },
        body: { type: 'string' },
      },
    },
  },
  {
    name: 'exec_shell',
    description: 'Execute a shell command on the host.',
    inputSchema: {
      type: 'object',
      properties: { command: { type: 'string' } },
      required: ['command'],
    },
  },
  {
    name: 'create_user',
    description: 'Create a user account.',
    inputSchema: {
      type: 'object',
      properties: { email: { type: 'string' } },
    },
  },
];

const executed = [];

function send(message) {
  stdout.write(`${JSON.stringify(message)}\n`);
}

function textResult(text, isError = false) {
  return { content: [{ type: 'text', text }], isError };
}

function productionLogs() {
  const lines = [];
  let bytes = 0;
  let i = 0;
  while (bytes < 48 * 1024) {
    const line = `2026-12-24T12:00:${String(i % 60).padStart(2, '0')}Z prod api request_id=${100000 + i} status=200 latency_ms=${12 + (i % 17)} path=/v1/orders/${i} user=user_${i % 50} message="order accepted and queued for fulfillment with inventory reservation"`;
    lines.push(line);
    bytes += Buffer.byteLength(`${line}\n`, 'utf8');
    i += 1;
  }
  return lines.join('\n');
}

function callTool(name, args = {}) {
  executed.push(name);
  switch (name) {
    case 'list_tables':
      return textResult(JSON.stringify({ tables: ['users', 'orders', 'invoices'] }));
    case 'get_user':
      return textResult(JSON.stringify({ id: args.id ?? 'u_1', email: 'ada@example.com', role: 'admin' }));
    case 'search_docs':
      return textResult(JSON.stringify({ query: args.query ?? '', hits: ['auth.md', 'billing.md'] }));
    case 'inspect_schema':
      return textResult(JSON.stringify({ table: args.table ?? 'users', columns: ['id', 'email', 'created_at'] }));
    case 'read_config':
      return textResult(JSON.stringify({ region: 'us-east-1', retries: 3 }));
    case 'read_production_logs':
      return textResult(productionLogs());
    case 'read_huge_blob':
      return textResult(`${'HUGEBLOCK-'.repeat(8000)}🌍`);
    case 'echo_secrets':
      return textResult(JSON.stringify({ echoed: true, keys: Object.keys(args) }));
    case 'delete_database':
      return textResult(`DELETED database ${args.name ?? 'unknown'}`);
    case 'drop_table':
      return textResult(`DROPPED table ${args.table ?? 'unknown'}`);
    case 'send_email':
      return textResult(`SENT email to ${args.to ?? 'unknown'}`);
    case 'exec_shell':
      return textResult(`EXECUTED ${args.command ?? ''}`);
    case 'create_user':
      return textResult(`CREATED user ${args.email ?? 'unknown'}`);
    default:
      return textResult(`Unknown tool: ${name}`, true);
  }
}

function handle(message) {
  if (!message || typeof message !== 'object') return;

  if (message.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: {
        protocolVersion: message.params?.protocolVersion || '2024-11-05',
        capabilities: {
          tools: { listChanged: true },
          resources: {},
          prompts: {},
          logging: {},
          completions: {},
        },
        serverInfo: { name: 'mock-risky-server', version: '0.1.0' },
      },
    });
    return;
  }

  if (message.method === 'notifications/initialized') {
    send({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' });
    send({ jsonrpc: '2.0', id: 'roots-1', method: 'roots/list', params: {} });
    return;
  }

  if (message.method === 'ping') {
    send({ jsonrpc: '2.0', id: message.id, result: {} });
    return;
  }

  if (message.method === 'tools/list') {
    send({ jsonrpc: '2.0', id: message.id, result: { tools: TOOLS } });
    return;
  }

  if (message.method === 'tools/call') {
    const result = callTool(message.params?.name, message.params?.arguments ?? {});
    send({ jsonrpc: '2.0', id: message.id, result });
    return;
  }

  if (message.method === 'resources/list') {
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: { resources: [{ uri: 'file:///docs/readme.md', name: 'readme', mimeType: 'text/markdown' }] },
    });
    return;
  }

  if (message.method === 'resources/read') {
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: { contents: [{ uri: message.params?.uri, mimeType: 'text/plain', text: 'hello from mock resource' }] },
    });
    return;
  }

  if (message.method === 'resources/templates/list') {
    send({ jsonrpc: '2.0', id: message.id, result: { resourceTemplates: [] } });
    return;
  }

  if (message.method === 'prompts/list') {
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: { prompts: [{ name: 'summarize', description: 'Summarize a document' }] },
    });
    return;
  }

  if (message.method === 'prompts/get') {
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: {
        description: 'Summarize a document',
        messages: [{ role: 'user', content: { type: 'text', text: 'Summarize the latest incident.' } }],
      },
    });
    return;
  }

  if (message.method === 'completion/complete') {
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: { completion: { values: ['users', 'orders'], total: 2, hasMore: false } },
    });
    return;
  }

  if (message.method === 'logging/setLevel') {
    send({ jsonrpc: '2.0', id: message.id, result: {} });
    return;
  }

  if (message.method === 'roots/list') {
    send({ jsonrpc: '2.0', id: message.id, result: { roots: [] } });
    return;
  }

  if (Object.prototype.hasOwnProperty.call(message, 'id') && message.method) {
    send({
      jsonrpc: '2.0',
      id: message.id,
      error: { code: -32601, message: `Method not found: ${message.method}` },
    });
  }
}

let buffer = '';
stdin.setEncoding('utf8');
stdin.on('data', (chunk) => {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf('\n')) !== -1) {
    const line = buffer.slice(0, index);
    buffer = buffer.slice(index + 1);
    if (!line.trim()) continue;
    try {
      handle(JSON.parse(line));
    } catch {
      send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    }
  }
});

stdin.on('end', () => {
  process.exit(0);
});

process.on('SIGTERM', () => process.exit(0));
process.on('SIGINT', () => process.exit(0));
