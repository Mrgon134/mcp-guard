export function globToRegExp(glob) {
  const source = String(glob ?? '');
  let pattern = '^';
  for (const char of source) {
    if (char === '*') pattern += '.*';
    else if (char === '?') pattern += '.';
    else pattern += char.replace(/[|\\{}()[\]^$+?.]/g, '\\$&');
  }
  pattern += '$';
  return new RegExp(pattern, 'i');
}

export function matchGlob(name, glob) {
  if (typeof name !== 'string' || typeof glob !== 'string' || !glob) return false;
  return globToRegExp(glob).test(name);
}

export function matchAnyGlob(name, globs) {
  if (!Array.isArray(globs) || globs.length === 0) return false;
  return globs.some((glob) => matchGlob(name, glob));
}

export function parseGlobList(value) {
  if (Array.isArray(value)) {
    return value.map((item) => String(item).trim()).filter(Boolean);
  }
  if (typeof value !== 'string' || !value.trim()) return [];
  return value.split(',').map((item) => item.trim()).filter(Boolean);
}
