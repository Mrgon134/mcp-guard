const SENSITIVE_KEY = /^(password|passwd|secret|token|api[_-]?key|authorization|cookie|private[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret)$/i;

const VALUE_PATTERNS = [
  { name: 'openai', regex: /\bsk-(?:proj-)?[A-Za-z0-9_-]{8,}\b/g },
  { name: 'github', regex: /\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g },
  { name: 'github-pat', regex: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g },
  { name: 'slack', regex: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g },
  { name: 'bearer', regex: /\bBearer\s+[A-Za-z0-9._\-+=\/]{8,}\b/gi },
  { name: 'jwt', regex: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g },
  { name: 'aws-access', regex: /\b(AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { name: 'aws-secret', regex: /\b(?:aws_secret_access_key|secretAccessKey)\s*[:=]\s*['"]?[A-Za-z0-9/+=]{40}['"]?/gi },
  { name: 'pem', regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g },
  { name: 'query', regex: /([?&](?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|password|passwd|secret|authorization|auth|private[_-]?key)=)([^&\s#]+)/gi },
];

export const REDACTED = '[REDACTED]';

function redactQueryOrPem(text) {
  const pem = VALUE_PATTERNS.find((item) => item.name === 'pem').regex;
  const query = VALUE_PATTERNS.find((item) => item.name === 'query').regex;
  return text
    .replace(new RegExp(pem.source, pem.flags), REDACTED)
    .replace(new RegExp(query.source, query.flags), `$1${REDACTED}`);
}

export function redactString(value) {
  let text = String(value);
  text = redactQueryOrPem(text);
  for (const { name, regex } of VALUE_PATTERNS) {
    if (name === 'pem' || name === 'query') continue;
    const fresh = new RegExp(regex.source, regex.flags);
    text = text.replace(fresh, REDACTED);
  }

  const trimmed = text.trim();
  if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    try {
      const parsed = JSON.parse(trimmed);
      const redacted = redactValue(parsed);
      const encoded = JSON.stringify(redacted);
      if (text === trimmed) return encoded;
      return text.replace(trimmed, encoded);
    } catch {
      // keep pattern-redacted text
    }
  }

  return text;
}

export function redactValue(value, keyHint = '') {
  if (value == null) return value;

  if (typeof keyHint === 'string' && SENSITIVE_KEY.test(keyHint)) {
    return REDACTED;
  }

  if (typeof value === 'string') return redactString(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;

  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item));
  }

  if (typeof value === 'object') {
    const out = {};
    for (const [key, nested] of Object.entries(value)) {
      out[key] = redactValue(nested, key);
    }
    return out;
  }

  return value;
}

export function maybeRedact(value, enabled) {
  if (!enabled) return value;
  return redactValue(value);
}
