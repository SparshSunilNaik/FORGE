// Builds the workbench's web files. Exported, so that the bundle can list the licences of what went in.
import { build } from 'esbuild';
import { cpSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const web = join(root, 'apps/workbench/web');

export async function buildWeb(outdir) {
  rmSync(outdir, { recursive: true, force: true });
  const { metafile } = await build({
    absWorkingDir: root, entryPoints: [{ in: join(web, 'main.tsx'), out: 'main' }, { in: join(web, 'style.css'), out: 'main' }], outdir, bundle: true, minify: true, format: 'esm',
    target: ['chrome120', 'firefox121', 'safari17'], jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' }, loader: { '.woff2': 'file' }, assetNames: '[name]',
    metafile: true, legalComments: 'none', logLevel: 'warning',
  });
  for (const file of ['index.html', 'icon.svg']) cpSync(join(web, file), join(outdir, file));
  return metafile;
}
