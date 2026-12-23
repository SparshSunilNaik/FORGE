// Draws the pictures that are made from the assembly: stills, the image for shared links and the icon.
// Needs Chrome on this computer. Run it after a change to the scene, and look at the result.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { build } from 'esbuild';

const here = import.meta.dirname;
const out = join(here, 'public');
mkdirSync(join(out, 'stills'), { recursive: true });
const { outputFiles } = await build({
  stdin: { contents: "import { Stage } from './src/scene/stage.ts'; import { capabilities, blueprints } from './src/data.ts'; Object.assign(window, { Stage, capabilities, blueprints });", resolveDir: here, loader: 'ts' },
  bundle: true, write: false, format: 'iife',
});
const font = readFileSync(join(here, '../node_modules/@fontsource-variable/archivo/files/archivo-latin-wdth-normal.woff2')).toString('base64');
const layout = readFileSync(join(here, 'src/pages/layout.ts'), 'utf8');
const wordmark = /<svg class="wordmark"[^\n]*<\/svg>/.exec(layout)[0];
const html = `<!doctype html><meta charset="utf-8"><style>@font-face{font-family:Archivo;src:url(data:font/woff2;base64,${font});font-weight:100 900;font-stretch:62% 125%}*{margin:0;box-sizing:border-box}
#s{position:relative;width:100vw;height:100vh}canvas{position:absolute;inset:0;width:100%;height:100%}
.social{background:#141310;color:#ede8dc}.social #s{position:absolute;left:440px;top:0;width:760px;height:630px}
.social canvas{mask:linear-gradient(90deg,transparent,#000 25%)}.social .wordmark{position:absolute;left:56px;top:54px;height:44px;fill:#ede8dc}.hearth{fill:#f39a32}
.social h1{position:absolute;left:54px;bottom:54px;width:560px;font:640 53px/1 Archivo;font-stretch:125%;letter-spacing:-.04em}</style><body><div id="s"></div>`;
const server = createServer((_, response) => response.writeHead(200, { 'content-type': 'text/html' }).end(html)).listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const { chromium } = createRequire(join(here, '../apps/workbench/package.json'))('playwright-core');
const browser = await chromium.launch({ channel: 'chrome', args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] });
const open = async (width, height, scale) => {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: scale });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.addScriptTag({ content: outputFiles[0].text });
  return page;
};
const save = (path, url) => writeFileSync(join(out, path), Buffer.from(url.split(',')[1], 'base64'));

const views = { all: [45, 27], 'agent-harness': [40, 25], 'local-ai-web': [54, 24], 'minimal-service': [34, 26] };
await Promise.all(Object.entries(views).map(async ([id, [yaw, pitch]]) => {
  const page = await open(700, 600, 2);
  save(`stills/${id}.webp`, await page.evaluate(async ({ id, yaw, pitch }) => {
    const ids = id === 'all' ? capabilities.map((item) => item.id) : blueprints.find((item) => item.id === id).capabilities;
    new Stage(document.getElementById('s'), { capabilities, ids, yaw, pitch, lines: 0, room: () => [16, 16, 16, 16] });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    return document.querySelector('canvas').toDataURL('image/webp', 0.86);
  }, { id, yaw, pitch }));
}));

const social = await open(1200, 630, 1);
await social.evaluate(async (mark) => {
  document.body.className = 'social';
  document.body.insertAdjacentHTML('beforeend', `${mark}<h1>Build the foundation once.<br>Build better on top of it.</h1>`);
  new Stage(document.getElementById('s'), { capabilities, ids: blueprints[0].capabilities, room: () => [26, 10, 20, 170], pitch: 25 });
  await document.fonts.ready;
  await new Promise((resolve) => setTimeout(resolve, 1500));
}, wordmark);
await social.screenshot({ path: join(out, 'social.png') });
const icon = await open(180, 180, 1);
await icon.setContent(`<style>*{margin:0}body{background:#171614}svg{display:block;width:180px;height:180px}</style>${readFileSync(join(out, 'icon.svg'), 'utf8')}`);
await icon.screenshot({ path: join(out, 'icon-180.png') });

// Photographs of applications, given as name=path. They are made smaller and lose everything but their pixels.
mkdirSync(join(out, 'shots'), { recursive: true });
for (const argument of process.argv.slice(2)) {
  const [name, path, height] = argument.split('=');
  const page = await open(100, 100, 1);
  save(`shots/${name}.webp`, await page.evaluate(async ({ data, height }) => {
    const picture = new Image();
    picture.src = `data:image/png;base64,${data}`;
    await picture.decode();
    const canvas = document.createElement('canvas');
    const width = Math.min(2160, picture.width);
    canvas.width = width;
    canvas.height = Math.round((height ? picture.width * height : picture.height) * (width / picture.width));
    canvas.getContext('2d').drawImage(picture, 0, 0, width, picture.height * (width / picture.width));
    return canvas.toDataURL('image/webp', 0.84);
  }, { data: readFileSync(path).toString('base64'), height: Number(height) || 0 }));
}
await browser.close();
server.close();
