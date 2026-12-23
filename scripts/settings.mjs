// Lists the settings that applications really have, by asking the schemas in the templates themselves.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { loadAssets, render } from '../packages/project/dist/index.js';

const root = join(import.meta.dirname, '..');
const camel = (id) => id.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());

/** The comment above each key, which explains the setting to people who read the source. */
const comments = (text) => new Map([...text.matchAll(/\/\*\*((?:(?!\*\/)[\s\S])*)\*\/\s*(\w+):/g)].map(([, comment, key]) => [key, comment.replace(/\s+/g, ' ').trim()]));

function allowed(schema) {
  if (schema.enum) return schema.enum.join(', ');
  if (schema.type === 'boolean') return 'true, false';
  const { minimum: low, exclusiveMinimum: above, maximum: high } = schema;
  const top = high !== undefined && high < Number.MAX_SAFE_INTEGER ? high : undefined;
  if (low !== undefined && low > Number.MIN_SAFE_INTEGER) return top === undefined ? `${low} or more` : `${low} to ${top}`;
  if (above !== undefined) return `more than ${above}`;
  return { integer: 'whole number', number: 'number', string: 'text', array: 'list', object: 'table' }[schema.type] ?? 'text';
}

function flatten(schema, values, prefix = '') {
  return Object.entries(schema.properties ?? {}).flatMap(([key, item]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    return item.properties ? flatten(item, values?.[key], path) : [{ path, allowed: allowed(item), default: values?.[key] ?? null }];
  });
}

/** For each capability and each blueprint: the name, accepted values and default of every setting. */
export async function describeSettings(assetsDir) {
  const assets = loadAssets(assetsDir);
  const all = [...assets.capabilities.keys()].filter((id) => id !== 'foundation');
  const work = join(root, '.tmp/settings');
  const notes = Object.fromEntries([...assets.capabilities.values()].filter((item) => item.module).map((item) => [camel(item.id), comments(readFileSync(join(item.dir, `${item.module}.ts`), 'utf8'))]));
  const read = async (name, blueprint, capabilities) => {
    const dir = join(work, name);
    const { files } = render(assets, { name: 'example', envPrefix: 'EXAMPLE_', blueprint, capabilities });
    for (const [path, { content }] of files) {
      if (path.startsWith('vendor/')) continue;
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), content);
    }
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
    const { settingsSchema } = await import(pathToFileURL(join(dir, 'src/forge/index.ts')).href);
    const { schemaVersion: _, ...given } = blueprint ? JSON.parse(files.get('config/default.json').content.toString('utf8')) : {};
    const own = comments(files.get('src/settings.ts').content.toString('utf8'));
    return flatten(z.toJSONSchema(settingsSchema, { io: 'input', unrepresentable: 'any' }), settingsSchema.parse(given)).map((item) => {
      const [group, key] = item.path.split('.');
      const text = (notes[group] ?? own).get(key);
      return { ...item, ...(text ? { description: text } : {}) };
    });
  };
  rmSync(work, { recursive: true, force: true });
  try {
    const every = await read('all', null, all);
    const capabilities = Object.fromEntries(['foundation', ...all].map((id) => [id, every.filter(({ path }) => (id === 'foundation' ? ['app', 'logging'] : [camel(id)]).includes(path.split('.')[0]))]));
    const blueprints = {};
    for (const item of assets.blueprints.values()) blueprints[item.id] = await read(item.id, item.id, item.capabilities);
    return { capabilities, blueprints };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
