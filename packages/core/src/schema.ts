import { z } from 'zod';
import { ForgeError } from './errors.ts';

/** One line per problem, naming the path but never echoing the rejected value. */
export function describeIssues(error: z.ZodError): string[] {
  return error.issues.map((issue) => {
    const path = issue.path.map(String).join('.');
    return path ? `${path}: ${issue.message}` : issue.message;
  });
}

export function parseWith<S extends z.ZodType>(schema: S, value: unknown, what: string, code = 'VALIDATION_FAILED'): z.output<S> {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const issues = describeIssues(result.error);
  throw new ForgeError(code, `${what} is invalid: ${issues.join('; ')}`, { category: 'validation', details: { issues } });
}
