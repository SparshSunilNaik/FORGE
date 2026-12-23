// Builds the website into website/dist. Nothing is downloaded, and nothing outside that folder is written.
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const here = import.meta.dirname;
const root = join(here, '..');
const dist = join(here, 'dist');
rmSync(dist, { recursive: true, force: true });
mkdirSync(join(dist, 'assets'), { recursive: true });
const put = (path, data) => (mkdirSync(dirname(join(dist, path)), { recursive: true }), writeFileSync(join(dist, path), data));

const fonts = [];
for (const [name, file] of [['archivo', '@fontsource-variable/archivo/files/archivo-latin-wdth-normal.woff2'], ['martian-mono', '@fontsource-variable/martian-mono/files/martian-mono-latin-wdth-normal.woff2']]) {
  const data = readFileSync(join(root, 'node_modules', file));
  const path = `assets/${name}-${createHash('sha256').update(data).digest('hex').slice(0, 8)}.woff2`;
  put(path, data);
  fonts.push(path);
}

// For the browser: small, without source maps, which would carry paths of this computer.
const client = await build({
  entryPoints: { start: join(here, 'src/client/start.ts'), docs: join(here, 'src/client/docs.ts') }, outdir: join(dist, 'assets'), entryNames: '[name]-[hash]', chunkNames: 'part-[hash]',
  bundle: true, splitting: true, minify: true, format: 'esm', target: ['safari16.4', 'chrome111', 'firefox114'], metafile: true, legalComments: 'none', logLevel: 'warning',
});
const scripts = {};
for (const [path, output] of Object.entries(client.metafile.outputs)) if (output.entryPoint) scripts[output.entryPoint.split('/').pop().replace('.ts', '')] = `assets/${path.split('/').pop()}`;

const style = await build({ stdin: { contents: readFileSync(join(here, 'src/style.css'), 'utf8').replace('ARCHIVO', fonts[0].slice(7)).replace('MARTIAN', fonts[1].slice(7)), loader: 'css' }, minify: true, write: false, target: ['safari16.4', 'chrome111', 'firefox114'] });
const css = `assets/style-${createHash('sha256').update(style.outputFiles[0].contents).digest('hex').slice(0, 8)}.css`;
put(css, style.outputFiles[0].contents);

// The pages are written by a program that runs only now.
const maker = join(here, 'dist', '.pages.mjs');
await build({ stdin: { contents: "export * from './src/pages/start.ts'; export * from './src/pages/docs.ts'; export * from './src/pages/layout.ts';", resolveDir: here, loader: 'ts' }, outfile: maker, bundle: true, platform: 'node', format: 'esm', define: { 'import.meta.dirname': JSON.stringify(here), 'process.env.ROOT': '".."' } });
const pages = await import(`${pathToFileURL(maker)}?${Date.now()}`);
rmSync(maker);
Object.assign(pages.built, { css, scripts, fonts });

const service = JSON.parse(readFileSync(join(here, 'data/service.json'), 'utf8'));
const escape = (text) => text.replace(/[&<>]/g, (sign) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[sign]);
const written = [['', pages.startPage().replace('__SERVICE__', escape(service.text))], ...pages.docPages(), ['reference/', pages.referencePage()]];
for (const [path, html] of written) put(`${path}index.html`, html);
put('404.html', pages.missingPage());
put('search.json', JSON.stringify(pages.index));
put('sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${written.map(([path]) => `  <url><loc>${pages.SITE}${pages.BASE}${path}</loc></url>`).join('\n')}\n</urlset>\n`);
put('robots.txt', `User-agent: *\nAllow: /\nSitemap: ${pages.SITE}${pages.BASE}sitemap.xml\n`);
// Pages would otherwise put everything through Jekyll.
put('.nojekyll', '');
cpSync(join(root, 'docs/images'), join(dist, 'docs-images'), { recursive: true });
if (existsSync(join(here, 'public'))) cpSync(join(here, 'public'), dist, { recursive: true });
cpSync(join(root, 'LICENSE'), join(dist, 'LICENSE.txt'));

const size = (folder) => readdirSync(folder, { withFileTypes: true, recursive: true }).filter((entry) => entry.isFile()).length;
console.log(`website/dist: ${written.length + 1} pages, ${size(dist)} files, for ${pages.SITE}${pages.BASE}`);
