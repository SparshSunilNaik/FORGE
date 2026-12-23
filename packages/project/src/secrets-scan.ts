import { readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';

export interface SecretFinding {
  path: string;
  line: number;
  rule: string;
}

const RULES: Array<[string, RegExp]> = [
  ['private key', /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY/],
  ['AWS access key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})\b/],
  ['OpenAI or Anthropic key', /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{32,}\b/],
  ['Slack token', /\bxox[abeoprs]-[A-Za-z0-9-]{20,}\b/],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['npm token', /\bnpm_[A-Za-z0-9]{36}\b/],
  ['FORGE API token', /\bfgt_[0-9a-f]{12}_[A-Za-z0-9_-]{43}\b/],
  ['password in a URL', /\b[a-z][a-z0-9+.-]*:\/\/[^\s/@:'"`$<{]+:[^\s/@'"`$<{]{6,}@[a-z0-9]/i],
];

/** Files that should not be shared whatever they contain. */
const FORBIDDEN = /^(\.env(\..+)?|.*\.(pem|key|p12|pfx|keystore)|id_(rsa|ed25519|ecdsa)|\.npmrc\.local|.*\.(db|sqlite)(-wal|-shm)?)$/i;
const ALLOWED = /^\.env\.example$/i;

/**
 * Look for likely secrets. Add `forge:allow-secret` to a line that only looks like one.
 * Findings give a place and a rule, never the text. A clean result is not proof.
 */
export function scanForSecrets(root: string, paths: readonly string[]): SecretFinding[] {
  const findings: SecretFinding[] = [];
  for (const path of paths) {
    const name = basename(path);
    if (FORBIDDEN.test(name) && !ALLOWED.test(name)) {
      findings.push({ path, line: 0, rule: 'file type that must not be shared' });
      continue;
    }
    let content: Buffer;
    try {
      if (statSync(join(root, path)).size > 5_000_000) continue;
      content = readFileSync(join(root, path));
    } catch {
      continue;
    }
    if (content.subarray(0, 8000).includes(0)) continue;
    content.toString('utf8').split('\n').forEach((text, i) => {
      if (text.includes('forge:allow-secret')) return;
      for (const [rule, pattern] of RULES) if (pattern.test(text)) findings.push({ path, line: i + 1, rule });
    });
  }
  return findings;
}
