// Shows website/dist as GitHub Pages would, under /FORGE/. For this computer only.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2', '.xml': 'application/xml', '.txt': 'text/plain; charset=utf-8' };
const dist = join(import.meta.dirname, 'dist');
const base = process.env.BASE ?? '/FORGE/';

export const server = createServer((request, response) => {
  const path = decodeURIComponent(new URL(request.url, 'http://x').pathname);
  if (path === '/' || path === base.slice(0, -1)) return response.writeHead(302, { location: base }).end();
  let file = path.startsWith(base) ? normalize(join(dist, path.slice(base.length))) : '';
  if (file && file !== dist && !file.startsWith(dist + sep)) file = '';
  if (file && existsSync(file) && statSync(file).isDirectory()) {
    if (!path.endsWith('/')) return response.writeHead(301, { location: `${path}/` }).end();
    file = join(file, 'index.html');
  }
  const found = file && existsSync(file);
  response.writeHead(found ? 200 : 404, { 'content-type': found ? (TYPES[extname(file)] ?? 'application/octet-stream') : TYPES['.html'], 'cache-control': 'no-cache' });
  response.end(readFileSync(found ? file : join(dist, '404.html')));
});
if (process.argv[1] === import.meta.filename) server.listen(Number(process.env.PORT ?? 4400), '127.0.0.1', () => console.log(`http://127.0.0.1:${server.address().port}${base}`));
