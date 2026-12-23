import { lstat, mkdir, open, readdir, realpath, rename, rm, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { ForgeError } from '@forge-foundation/core';
import { z } from 'zod';
import { defineTool, type ToolDefinition } from './registry.ts';

const outside = () => new ForgeError('PATH_OUTSIDE_WORKSPACE', 'The path is outside the workspace.', { category: 'forbidden' });

/**
 * Resolve a relative path inside `root`, following symlinks before deciding. For a file that
 * does not exist yet, its nearest existing parent is what must be inside.
 */
export async function resolveInside(root: string, path: string): Promise<string> {
  if (path.includes('\0') || isAbsolute(path) || /^[a-zA-Z]:/.test(path) || path.startsWith('\\\\')) throw outside();
  const base = await realpath(root);
  const target = resolve(base, path);
  const inside = (candidate: string) => candidate === base || candidate.startsWith(base.endsWith(sep) ? base : base + sep);
  if (!inside(target)) throw outside();
  let existing = target;
  const missing: string[] = [];
  while (true) {
    try {
      const real = await realpath(existing);
      if (!inside(real)) throw outside();
      return join(real, ...missing);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      // A dangling symlink also reports ENOENT; writing through it could escape.
      if (await lstat(existing).then((s) => s.isSymbolicLink(), () => false)) throw outside();
      missing.unshift(existing.slice(dirname(existing).length).replace(/^[\\/]/, ''));
      existing = dirname(existing);
    }
  }
}

const Path = z.string().min(1).max(1024).describe('Path relative to the workspace, with forward slashes');

/** File tools confined to one directory. Reading is low risk; writing needs approval. */
export function workspaceTools(options: { root: string; maxBytes?: number }): ToolDefinition[] {
  const maxBytes = options.maxBytes ?? 256 * 1024;
  const portable = (path: string) => path.split(sep).join('/');
  const list = defineTool({
    id: 'workspace.list_files',
    description: 'List the files and folders in a workspace folder.',
    input: z.strictObject({ path: Path.default('.') }),
    output: z.object({ entries: z.array(z.object({ name: z.string(), type: z.enum(['file', 'folder', 'other']) })), truncated: z.boolean() }),
    permissions: ['workspace:read'],
    risk: 'low',
    timeoutMs: 5_000,
    cancellable: false,
    audit: { args: 'redacted', result: 'none' },
    async execute({ path }) {
      const items = await readdir(await resolveInside(options.root, path), { withFileTypes: true });
      const entries = items
        .map((item) => ({ name: item.name, type: item.isFile() ? ('file' as const) : item.isDirectory() ? ('folder' as const) : ('other' as const) }))
        .sort((a, b) => (a.name < b.name ? -1 : 1));
      return { entries: entries.slice(0, 500), truncated: entries.length > 500 };
    },
  });
  const read = defineTool({
    id: 'workspace.read_file',
    description: 'Read a UTF-8 text file from the workspace.',
    input: z.strictObject({ path: Path }),
    output: z.object({ path: z.string(), content: z.string(), bytes: z.number() }),
    permissions: ['workspace:read'],
    risk: 'low',
    timeoutMs: 5_000,
    cancellable: true,
    audit: { args: 'redacted', result: 'digest' },
    async execute({ path }, { signal }) {
      const target = await resolveInside(options.root, path);
      const info = await stat(target).catch(() => undefined);
      if (!info?.isFile()) throw new ForgeError('FILE_NOT_FOUND', 'There is no such file.', { category: 'not_found' });
      if (info.size > maxBytes) throw new ForgeError('FILE_TOO_LARGE', `The file is larger than ${maxBytes} bytes.`, { category: 'limit' });
      const handle = await open(target, 'r');
      try {
        const content = await handle.readFile({ signal });
        const text = new TextDecoder('utf-8', { fatal: true });
        try {
          return { path: portable(relative(await realpath(options.root), target)), content: text.decode(content), bytes: content.length };
        } catch {
          throw new ForgeError('FILE_NOT_TEXT', 'The file is not UTF-8 text.', { category: 'validation' });
        }
      } finally {
        await handle.close();
      }
    },
  });
  const write = defineTool({
    id: 'workspace.write_file',
    description: 'Create or replace a UTF-8 text file in the workspace. A person must approve it.',
    input: z.strictObject({ path: Path, content: z.string().max(maxBytes) }),
    output: z.object({ path: z.string(), bytes: z.number(), created: z.boolean() }),
    permissions: ['workspace:write'],
    risk: 'high',
    timeoutMs: 10_000,
    cancellable: true,
    audit: { args: 'digest', result: 'redacted' },
    resource: ({ path }) => `workspace:${path}`,
    async execute({ path, content }, { signal }) {
      const target = await resolveInside(options.root, path);
      const existing = await stat(target).catch(() => undefined);
      if (existing && !existing.isFile()) throw new ForgeError('NOT_A_FILE', 'The path is not a file.', { category: 'conflict' });
      await mkdir(dirname(target), { recursive: true });
      const temp = `${target}.${randomUUID().slice(0, 8)}.tmp`;
      const handle = await open(temp, 'wx', 0o600);
      try {
        await handle.writeFile(content, { encoding: 'utf8', signal });
        await handle.sync();
        await handle.close();
        await rename(temp, target);
      } catch (error) {
        await handle.close().catch(() => {});
        await rm(temp, { force: true });
        throw error;
      }
      return { path: portable(relative(await realpath(options.root), target)), bytes: Buffer.byteLength(content), created: !existing };
    },
  });
  return [list, read, write] as unknown as ToolDefinition[];
}
