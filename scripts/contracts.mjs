// Writes the JSON Schemas that other languages rely on. With --check, fails if they are out of date.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { ApprovalSchema } from '../packages/approvals/dist/index.js';
import { AuditEventSchema } from '../packages/audit/dist/index.js';
import { JobSchema } from '../packages/jobs/dist/index.js';
import { ManifestSchema } from '../packages/project/dist/index.js';
import { ToolDescriptorSchema } from '../packages/tools/dist/index.js';

const dir = join(import.meta.dirname, '../contracts');
const schemas = { approval: ApprovalSchema, 'audit-event': AuditEventSchema, job: JobSchema, 'project-manifest': ManifestSchema, 'tool-descriptor': ToolDescriptorSchema };
mkdirSync(dir, { recursive: true });
let stale = 0;
for (const [name, schema] of Object.entries(schemas)) {
  // A schema with an id is generated as a reference to its own definition. Put it at the top instead.
  const { $schema, $ref, $defs = {}, ...rest } = z.toJSONSchema(schema, { target: 'draft-2020-12' });
  const own = $ref?.replace('#/$defs/', '');
  const { [own]: body = rest, ...others } = $defs;
  const text = `${JSON.stringify({ $schema, ...body, ...(Object.keys(others).length ? { $defs: others } : {}) }, null, 2)}\n`;
  const path = join(dir, `${name}.schema.json`);
  if (!process.argv.includes('--check')) writeFileSync(path, text);
  else {
    let current = '';
    try {
      current = readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
    } catch {}
    if (current !== text) {
      stale++;
      console.error(`contracts/${name}.schema.json is out of date. Run "node scripts/contracts.mjs".`);
    }
  }
}
process.exit(stale ? 1 : 0);
