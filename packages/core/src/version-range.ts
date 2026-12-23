import { ForgeError } from './errors.ts';

export interface SemVer {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

const PATTERN = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

export function parseVersion(text: string): SemVer {
  const match = PATTERN.exec(text);
  if (!match) throw new ForgeError('VERSION_INVALID', `"${text}" is not a semantic version.`, { category: 'validation' });
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4]?.split('.') ?? [],
  };
}

export function compareVersions(a: string, b: string): number {
  const x = parseVersion(a);
  const y = parseVersion(b);
  const core = x.major - y.major || x.minor - y.minor || x.patch - y.patch;
  if (core !== 0) return Math.sign(core);
  if (x.prerelease.length === 0 || y.prerelease.length === 0) {
    return Math.sign(y.prerelease.length - x.prerelease.length);
  }
  for (let i = 0; i < Math.max(x.prerelease.length, y.prerelease.length); i++) {
    const p = x.prerelease[i];
    const q = y.prerelease[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    if (p === q) continue;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn) return Math.sign(Number(p) - Number(q));
    if (pn !== qn) return pn ? -1 : 1;
    return p < q ? -1 : 1;
  }
  return 0;
}

/**
 * Supports the forms FORGE manifests use: `*`, exact, `>=x`, `<x`, `^x`, `~x`,
 * and space-separated combinations. Anything else is rejected rather than guessed.
 */
export function satisfies(version: string, range: string): boolean {
  parseVersion(version);
  return range
    .trim()
    .split(/\s+/)
    .every((part) => {
      if (part === '*') return true;
      const match = /^(>=|<|\^|~)?(.+)$/.exec(part)!;
      const operator = match[1];
      const base = match[2]!;
      const v = parseVersion(base);
      const order = compareVersions(version, base);
      if (operator === undefined) return order === 0;
      if (operator === '>=') return order >= 0;
      if (operator === '<') return order < 0;
      const upper =
        operator === '~'
          ? `${v.major}.${v.minor + 1}.0-0`
          : v.major > 0
            ? `${v.major + 1}.0.0-0`
            : v.minor > 0
              ? `0.${v.minor + 1}.0-0`
              : `0.0.${v.patch + 1}-0`;
      return order >= 0 && compareVersions(version, upper) < 0;
    });
}
