import fs from 'node:fs';
import { parseGlobList } from './glob.js';

export const DEFAULT_POLICY = {
  readOnly: false,
  allow: [],
  deny: [],
  hideBlocked: false,
  dryRun: false,
  maxCalls: null,
  maxBytes: null,
  redact: true,
  logPath: null,
};

function asBoolean(value, fallback) {
  if (typeof value === 'boolean') return value;
  if (value === 'true' || value === '1') return true;
  if (value === 'false' || value === '0') return false;
  return fallback;
}

function asPositiveInt(value, label) {
  if (value == null || value === '') return null;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`${label} must be a positive integer`);
  }
  return parsed;
}

export function loadConfigFile(configPath) {
  const raw = fs.readFileSync(configPath, 'utf8');
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`Failed to parse config ${configPath}: ${error.message}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Config ${configPath} must be a JSON object`);
  }
  return parsed;
}

export function policyFromConfig(config = {}) {
  return {
    readOnly: asBoolean(config.readOnly, false),
    allow: parseGlobList(config.allow ?? []),
    deny: parseGlobList(config.deny ?? []),
    hideBlocked: asBoolean(config.hideBlocked, false),
    dryRun: asBoolean(config.dryRun, false),
    maxCalls: asPositiveInt(config.maxCalls, 'maxCalls'),
    maxBytes: asPositiveInt(config.maxBytes, 'maxBytes'),
    redact: asBoolean(config.redact, true),
    logPath: typeof config.logPath === 'string' && config.logPath ? config.logPath : null,
  };
}

export function mergePolicy(base, overrides) {
  const merged = { ...base };
  for (const [key, value] of Object.entries(overrides)) {
    if (value !== undefined) merged[key] = value;
  }
  return merged;
}
