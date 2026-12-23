import { inspect } from 'node:util';

export const REDACTED = '[redacted]';

/** Holds a sensitive string so that logging, JSON and string conversion never print it. */
export class Secret {
  readonly #value: string;

  constructor(value: string) {
    this.#value = value;
  }

  /** The only way to read the value. Call it at the point of use. */
  reveal(): string {
    return this.#value;
  }

  toString(): string {
    return REDACTED;
  }

  toJSON(): string {
    return REDACTED;
  }

  [inspect.custom](): string {
    return `Secret(${REDACTED})`;
  }
}

const SENSITIVE_KEY =
  /(^|[_\-.])(pass(word|wd|phrase)?|secret|token|api[_-]?key|authorization|cookie|credential|private[_-]?key|csrf|session[_-]?id)s?($|[_\-.])/i;

const SENSITIVE_VALUE: RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bxox[abeoprs]-[A-Za-z0-9-]{10,}/g,
  /\bfgt_[a-z0-9]+_[A-Za-z0-9_-]{20,}/g,
  /\beyJ[A-Za-z0-9_-]{8,2000}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
];

/** `accessToken` and `access_token` should be treated alike. */
function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY.test(key.replace(/([a-z0-9])([A-Z])/g, '$1_$2'));
}

export interface RedactOptions {
  /** Additional key names to hide, compared case-insensitively. */
  keys?: string[];
  maxDepth?: number;
  maxString?: number;
  maxItems?: number;
}

export function redactString(text: string): string {
  let out = text;
  for (const pattern of SENSITIVE_VALUE) out = out.replace(pattern, REDACTED);
  // Credentials embedded in URLs. Every open-ended run above and here has to end soon or match,
  // or a long hostile text would take time in proportion to its length squared.
  return out.replace(/\b([a-z][a-z0-9+.-]{0,30}:\/\/)[^\s/@:]*:[^\s/@]+@/gi, `$1${REDACTED}@`);
}

/**
 * Produce a bounded, JSON-safe copy with likely secrets removed.
 * Pattern matching is a safety net, not a guarantee: wrap known secrets in `Secret`.
 */
export function redact(value: unknown, options: RedactOptions = {}): unknown {
  const maxDepth = options.maxDepth ?? 8;
  const maxString = options.maxString ?? 4096;
  const maxItems = options.maxItems ?? 200;
  const extra = new Set((options.keys ?? []).map((k) => k.toLowerCase()));
  const seen = new WeakSet<object>();

  const walk = (input: unknown, depth: number): unknown => {
    if (input === null || typeof input === 'boolean' || typeof input === 'number') return input;
    if (typeof input === 'string') {
      const safe = redactString(input.length > maxString * 4 ? input.slice(0, maxString * 4) : input);
      return safe.length > maxString || input.length > maxString * 4 ? `${safe.slice(0, maxString)}… (${input.length} chars)` : safe;
    }
    if (typeof input === 'bigint') return input.toString();
    if (typeof input !== 'object') return undefined;
    if (input instanceof Secret) return REDACTED;
    if (input instanceof Date) return input.toISOString();
    if (input instanceof Error) {
      const code = (input as { code?: unknown }).code;
      return { name: input.name, message: redactString(input.message), ...(typeof code === 'string' ? { code } : {}) };
    }
    if (ArrayBuffer.isView(input)) return `[${input.byteLength} bytes]`;
    if (depth >= maxDepth) return '[truncated]';
    if (seen.has(input)) return '[circular]';
    seen.add(input);
    try {
      if (Array.isArray(input)) {
        const items = input.slice(0, maxItems).map((item) => walk(item, depth + 1));
        if (input.length > maxItems) items.push(`… ${input.length - maxItems} more`);
        return items;
      }
      const entries = Object.entries(input);
      const out = entries.slice(0, maxItems).map(([key, item]): [string, unknown] => [key, isSensitiveKey(key) || extra.has(key.toLowerCase()) ? REDACTED : walk(item, depth + 1)]);
      if (entries.length > maxItems) out.push(['…', `${entries.length - maxItems} more`]);
      // Unlike assignment, this keeps a key named `__proto__`.
      return Object.fromEntries(out);
    } finally {
      seen.delete(input);
    }
  };
  return walk(value, 0);
}
