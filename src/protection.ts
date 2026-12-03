import { createHash } from 'node:crypto';

export class Fault extends Error {
  constructor(readonly code: string, message: string, readonly field?: string, readonly rule?: string) { super(message); }
}

const rules: [string, RegExp][] = [
  ['private_key', /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/i],
  ['provider_token', /(?:\b(?:sk-|(?:oc|lc)_sk_)[\w-]{12,}|\b(?:gh[pousr]_|github_pat_|xox[baprs]-)[\w-]{10,}|\b(?:AKIA|ASIA)[0-9A-Z]{16}\b)/],
  ['auth_header', /(?:\bBearer[ \t]+[A-Za-z0-9_+/.=~-]{6,}|\b(?:Proxy-)?Authorization["']?[ \t]*:[ \t]*["']?Basic[ \t]+[A-Za-z0-9+/=]{6,})/i],
  ['credential_assignment', /(?:["']?\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|password|passwd|client[_-]?secret|secret[_-]?key|authorization|cookie|set-cookie)\b["']?\s*[:=]\s*["']?)(?!\[REDACTED\](?:["'\s,;}]|$))[^\s"',;}{]+/i],
  ['url_credentials', /[a-z][a-z+.-]*:\/\/[^\s/@]+:[^\s/@]+@/i],
  ['signed_token', /\beyJ[\w-]+\.eyJ[\w-]+\.[\w-]+/]
];

export function guard(value: unknown, field = 'input', extra: string[] = []): void {
  const known = [...extra, ...Object.entries(process.env)
    .filter(([name]) => /(?:KEY|TOKEN|PASSWORD|SECRET)$/i.test(name)).map(([, v]) => v ?? '')]
    .filter(v => v.length >= 6);
  function visit(item: unknown, path: string) {
    if (typeof item === 'string') {
      const rule = rules.find(([, pattern]) => pattern.test(item))?.[0]
        ?? (known.some(v => item.includes(v)) ? 'configured_secret' : undefined);
      if (rule) throw new Fault('sensitive_data', 'Remove the credential or replace it with [REDACTED], then retry.', path, rule);
    } else if (Array.isArray(item)) item.forEach((v, i) => visit(v, `${path}[${i}]`));
    else if (item && typeof item === 'object') {
      for (const [k, v] of Object.entries(item)) visit(v, `${path}.${k}`);
    }
  }
  visit(value, field);
}

export function fingerprint(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

// Local read-only surfaces (for example the monitor page) reuse the same rules as guard
// without throwing: stored text is redacted before it leaves the process.
export function redact(text: string, extra: string[] = []): string {
  let output = text;
  const known = [...extra, ...Object.entries(process.env)
    .filter(([name]) => /(?:KEY|TOKEN|PASSWORD|SECRET)$/i.test(name)).map(([, value]) => value ?? '')]
    .filter(value => value.length >= 6);
  for (const secret of known) if (secret && output.includes(secret)) output = output.split(secret).join('[REDACTED]');
  for (const [, pattern] of rules) output = output.replace(new RegExp(pattern.source, `${pattern.flags}g`), '[REDACTED]');
  return output;
}
