import { StringDecoder } from 'node:string_decoder';

const DEFAULT_MAX_LINE_BYTES = 16 * 1024 * 1024;

export function writeMessage(stream, message) {
  if (!stream || stream.destroyed || stream.writableEnded) return false;
  return stream.write(`${JSON.stringify(message)}\n`);
}

export function writeRawLine(stream, line) {
  if (!stream || stream.destroyed || stream.writableEnded) return false;
  const payload = line.endsWith('\n') ? line : `${line}\n`;
  return stream.write(payload);
}

function toBuffer(chunk) {
  if (Buffer.isBuffer(chunk)) return chunk;
  if (chunk instanceof Uint8Array) return Buffer.from(chunk);
  return Buffer.from(String(chunk), 'utf8');
}

export function attachLineReader(stream, { onMessage, onParseError, onEnd, maxLineBytes = DEFAULT_MAX_LINE_BYTES } = {}) {
  const decoder = new StringDecoder('utf8');
  let buffer = '';
  let bufferedBytes = 0;
  let ended = false;

  const flushLine = (raw) => {
    let line = raw;
    if (line.endsWith('\r')) line = line.slice(0, -1);
    if (!line.trim()) return;
    try {
      const parsed = JSON.parse(line);
      onMessage?.(parsed, line);
    } catch (error) {
      onParseError?.(error, line);
    }
  };

  const consume = (text, byteLength) => {
    buffer += text;
    bufferedBytes += byteLength;
    if (bufferedBytes > maxLineBytes && buffer.indexOf('\n') === -1) {
      const error = new Error(`JSON-RPC line exceeded ${maxLineBytes} bytes`);
      buffer = '';
      bufferedBytes = 0;
      onParseError?.(error, '');
      return;
    }

    let index;
    while ((index = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      bufferedBytes = Buffer.byteLength(buffer, 'utf8');
      flushLine(line);
    }
  };

  stream.on('data', (chunk) => {
    if (ended) return;
    if (typeof chunk === 'string') {
      consume(chunk, Buffer.byteLength(chunk, 'utf8'));
      return;
    }
    const buf = toBuffer(chunk);
    consume(decoder.write(buf), buf.length);
  });

  const finish = () => {
    if (ended) return;
    ended = true;
    const tail = decoder.end();
    if (tail) {
      buffer += tail;
      bufferedBytes = Buffer.byteLength(buffer, 'utf8');
    }
    if (buffer.trim()) flushLine(buffer);
    buffer = '';
    bufferedBytes = 0;
    onEnd?.();
  };

  stream.on('end', finish);
  stream.on('close', finish);
  stream.on('error', (error) => {
    onParseError?.(error, '');
  });
}

export function isRequest(message) {
  return Boolean(
    message &&
      typeof message === 'object' &&
      !Array.isArray(message) &&
      typeof message.method === 'string' &&
      Object.prototype.hasOwnProperty.call(message, 'id'),
  );
}

export function isNotification(message) {
  return Boolean(
    message &&
      typeof message === 'object' &&
      !Array.isArray(message) &&
      typeof message.method === 'string' &&
      !Object.prototype.hasOwnProperty.call(message, 'id'),
  );
}

export function isResponse(message) {
  return Boolean(
    message &&
      typeof message === 'object' &&
      !Array.isArray(message) &&
      Object.prototype.hasOwnProperty.call(message, 'id') &&
      typeof message.method !== 'string' &&
      (Object.prototype.hasOwnProperty.call(message, 'result') ||
        Object.prototype.hasOwnProperty.call(message, 'error')),
  );
}

export function rpcIdKey(id) {
  return `${typeof id}:${String(id)}`;
}

export function jsonRpcResult(id, result) {
  return { jsonrpc: '2.0', id, result };
}

export function jsonRpcError(id, code, message, data) {
  const error = { code, message };
  if (data !== undefined) error.data = data;
  return { jsonrpc: '2.0', id: id ?? null, error };
}

export function toolTextResult(text, isError = false, extra = {}) {
  return {
    content: [{ type: 'text', text: String(text) }],
    isError,
    ...extra,
  };
}

export function estimateTokens(text) {
  const chars = typeof text === 'string' ? text.length : String(text ?? '').length;
  return Math.ceil(chars / 4);
}

export function byteLength(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return Buffer.byteLength(text, 'utf8');
}
