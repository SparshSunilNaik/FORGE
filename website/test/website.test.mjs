// Checks website/dist as visitors get it. Build it first. Needs Chrome on this computer, like the tests of the workbench.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, tmpdir, userInfo } from 'node:os';
import { delimiter, join } from 'node:path';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { build } from 'esbuild';
import { server } from '../preview.mjs';

const here = join(import.meta.dirname, '..');
const dist = join(here, 'dist');
const require = createRequire(join(here, '../apps/workbench/package.json'));
const axe = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
const files = readdirSync(dist, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));
const pages = files.filter((file) => file.endsWith('index.html')).map((file) => file.slice(dist.length + 1, -'index.html'.length));
const SITE = 'https://sparshsunilnaik.github.io/FORGE/';
const facts = JSON.parse(readFileSync(join(here, 'data/forge.json'), 'utf8'));
let browser;
let base;

before(async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  // WEBSITE=https://… looks at a published copy. It has to be the same build as website/dist.
  base = process.env.WEBSITE ?? `http://127.0.0.1:${server.address().port}/FORGE/`;
  browser = await require('playwright-core').chromium.launch({ channel: 'chrome', args: ['--enable-gpu', '--ignore-gpu-blocklist'] });
});
after(async () => {
  await browser?.close();
  server.close();
  server.closeAllConnections();
});

/** Opens a page and fails on every error, and on every request to somebody else. */
async function open(t, path = '', options = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...options });
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => ['error', 'warning'].includes(message.type()) && problems.push(message.text()));
  page.on('request', (request) => !/^(data|blob):/.test(request.url()) && !request.url().startsWith(base) && problems.push(`Request to ${request.url()}`));
  t.after(async () => {
    await context.close();
    assert.deepEqual(problems, []);
  });
  await page.goto(base + path);
  return page;
}

test('every link, picture and anchor inside the website exists', () => {
  const ids = new Map();
  const idsOf = (file) => ids.get(file) ?? ids.set(file, new Set([...readFileSync(file, 'utf8').matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]))).get(file);
  let checked = 0;
  for (const page of files.filter((file) => file.endsWith('.html'))) {
    for (const [, target] of readFileSync(page, 'utf8').matchAll(/\s(?:href|src|data-index)="([^"]+)"/g)) {
      if (/^(https:|data:|mailto:)/.test(target)) continue;
      const [path, hash] = target.split('#');
      assert.ok(target.startsWith('#') || path.startsWith('/FORGE/'), `${page}: ${target} leaves the base path`);
      let file = path ? join(dist, path.slice('/FORGE/'.length)) : page;
      if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
      assert.ok(existsSync(file), `${page}: ${target} does not exist`);
      if (hash) assert.ok(idsOf(file).has(hash), `${page}: ${target} has no such anchor`);
      checked++;
    }
  }
  assert.ok(checked > 500);
});

test('nothing private is in the files', () => {
  const { username } = userInfo();
  const own = [homedir(), username, tmpdir(), '/private/tmp', '/Users/runner'];
  for (const file of files) {
    // The public address of the website may contain the name of the account on this computer.
    const text = readFileSync(file, 'latin1').replaceAll(new URL(SITE).host, '');
    for (const word of own) assert.ok(!text.includes(word), `${file} contains ${word}`);
    assert.doesNotMatch(text, /fgt_[a-z0-9]{8}|[?&#/]access=\w{12}|gh[pousr]_\w{20}|-----BEGIN|Bearer [A-Za-z0-9_-]{20}/, file);
    assert.doesNotMatch(text, /sourceMappingURL/, file);
    if (/\.(webp|png)$/.test(file)) assert.doesNotMatch(text, /EXIF|XMP |tEXt|iTXt|eXIf/, `${file} has metadata`);
    assert.doesNotMatch(file, /\.(map|db|sqlite|env|log|ts)$/);
  }
  const emails = files.filter((file) => /\.(html|js|json|txt|xml)$/.test(file)).flatMap((file) => readFileSync(file, 'utf8').match(/[\w.+-]+@[\w-]+\.[a-z]{2,}/g) ?? []);
  assert.deepEqual([...new Set(emails)].filter((mail) => !/@(example\.com)$/.test(mail)), []);
});

test('the numbers on the page are those of the registry', () => {
  const start = readFileSync(join(dist, 'index.html'), 'utf8');
  assert.match(start, new RegExp(`<strong>${facts.capabilities.length} capabilities</strong>`));
  assert.match(start, new RegExp(`<strong>${facts.packages.length} packages</strong>`));
  assert.ok(start.includes(facts.release.sha256));
  const reference = readFileSync(join(dist, 'reference/index.html'), 'utf8');
  for (const { id } of facts.capabilities) assert.ok(start.includes(`data-about="${id}"`) && reference.includes(`<article id="${id}"`), id);
  for (const { id } of facts.packages) assert.ok(reference.includes(`<article id="package-${id}"`), id);
});

test('the builder says what the released command does', { timeout: 60_000 }, async (t) => {
  // FORGE_COMMAND names another one than the installed command.
  const forge = process.env.FORGE_COMMAND ?? 'forge';
  let version = '';
  // `npm run` puts the command of this repository first, which is newer than the released one.
  const env = { ...process.env, PATH: process.env.PATH.split(delimiter).filter((folder) => !folder.includes('node_modules')).join(delimiter) };
  try {
    version = execFileSync(forge, ['--version'], { encoding: 'utf8', env }).trim();
  } catch { /* Not installed. */ }
  if (version !== facts.release.version) return t.skip(`Needs forge ${facts.release.version} on this computer`);
  const folder = mkdtempSync(join(tmpdir(), 'forge-website-'));
  t.after(() => rmSync(folder, { recursive: true }));
  await build({ entryPoints: [join(here, 'src/recipe.ts')], outfile: join(folder, 'recipe.mjs'), bundle: true, format: 'esm' });
  const { recipe } = await import(pathToFileURL(join(folder, 'recipe.mjs')));
  const all = facts.capabilities.map(({ id }) => id).filter((id) => id !== 'foundation');
  const cases = facts.blueprints.flatMap(({ id, capabilities }) => [[], ...all.filter((extra) => !capabilities.includes(extra)).map((extra) => [extra]), all.filter((extra) => !capabilities.includes(extra))].map((extra) => [id, extra]));
  const next = cases.values();
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (const [blueprint, extra] of next) {
      const made = recipe(blueprint, extra, 'my-app');
      const { stdout } = await promisify(execFile)(forge, [...made.command.split(' ').slice(1), '--dry-run', '--json'], { cwd: folder, env });
      assert.deepEqual(made.files.map(({ path }) => path).sort(), JSON.parse(stdout).data.changes.map(({ path }) => path).sort(), made.command);
    }
  }));
  t.diagnostic(`${cases.length} combinations`);
});

for (const [width, height] of [[1440, 900], [390, 844]]) {
  test(`every page is accessible at ${width} pixels`, { timeout: 90_000 }, async (t) => {
    const next = [...pages, 'missing'].values();
    const all = [];
    await Promise.all(Array.from({ length: 4 }, async () => {
      for (const path of next) {
        const context = await browser.newContext({ viewport: { width, height }, bypassCSP: true });
        const page = await context.newPage();
        await page.goto(base + path);
        await page.waitForTimeout(path ? 150 : 2600);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${path} is wider than ${width}`);
        await page.addScriptTag({ content: axe });
        const found = await page.evaluate(() => axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] }).then(({ violations }) => violations.map(({ id, nodes }) => `${id}: ${nodes.slice(0, 3).map((node) => `${node.target} ${node.any[0]?.message ?? ''}`).join('; ')}`)));
        all.push(...found.map((text) => `/${path} ${text}`));
        await context.close();
      }
    }));
    assert.deepEqual(all, []);
    t.diagnostic(`${pages.length + 1} pages`);
  });
}

test('no size makes the start page scroll sideways', { timeout: 60_000 }, async () => {
  await Promise.all([[1470, 956], [1920, 1080], [1280, 800], [1024, 768], [900, 700], [768, 1024], [320, 640]].map(async ([width, height]) => {
    const context = await browser.newContext({ viewport: { width, height } });
    const page = await context.newPage();
    await page.goto(base);
    await page.waitForTimeout(1200);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    await context.close();
  }));
});

test('the explorer, with mouse and keyboard', { timeout: 60_000 }, async (t) => {
  const page = await open(t);
  const title = page.locator('#panel article:not([hidden]) h3');
  assert.equal(await title.innerText(), 'Approvals');
  await page.locator('#explorer-stage').scrollIntoViewIfNeeded();
  const name = page.locator('#explorer-stage .name', { hasText: 'Storage' });
  await name.waitFor({ state: 'visible' });
  await name.focus();
  await page.keyboard.press('Enter');
  assert.equal(await title.innerText(), 'Storage');
  assert.equal(await name.getAttribute('aria-pressed'), 'true');
  await page.locator('#panel article:not([hidden]) button', { hasText: 'Tools' }).click();
  assert.equal(await title.innerText(), 'Tools');
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Tools');
  // What an application does not have leaves the drawing, and the choice with it.
  await page.locator('[name=show][value=minimal-service]').focus();
  await page.keyboard.press('Space');
  assert.equal(await title.innerText(), 'Foundation');
  await page.waitForTimeout(900);
  assert.deepEqual(await page.locator('#explorer-stage .name.shown').allInnerTexts(), ['Foundation', 'HTTP server']);
  await page.getByRole('button', { name: 'Put together' }).click();
  assert.equal(await page.locator('#assemble').innerText(), 'Take apart');
  // A click on the drawing itself: the foundation is the lowest thing in its middle.
  await page.locator('[name=show][value=all]').check({ force: true });
  await page.getByRole('button', { name: 'Take apart' }).click();
  await page.waitForTimeout(1500);
  const box = await page.locator('#explorer-stage canvas').boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height * 0.86);
  assert.equal(await title.innerText(), 'Foundation');
});

test('the builder: choices, names and copying', { timeout: 60_000 }, async (t) => {
  const page = await open(t, '#builder', { permissions: ['clipboard-read', 'clipboard-write'] });
  const command = page.locator('#command code');
  assert.equal(await command.innerText(), 'forge create my-agent --blueprint agent-harness');
  await page.locator('[name=blueprint][value=minimal-service]').check({ force: true });
  assert.equal(await command.innerText(), 'forge create my-service --blueprint minimal-service');
  await page.locator('[name=with][value=tools]').check();
  assert.equal(await command.innerText(), 'forge create my-service --blueprint minimal-service --with tools');
  for (const id of ['approvals', 'audit', 'permissions', 'storage']) assert.ok(await page.locator(`[name=with][value=${id}]`).isDisabled(), id);
  assert.equal(await page.evaluate(() => document.activeElement.value), 'tools');
  assert.match(await page.locator('#summary').innerText(), /6 capabilities/);
  const field = page.getByLabel('Name of the project');
  for (const bad of ['', 'My App', '1st', 'app-', '../x', 'a"; rm -rf ~']) {
    await field.fill(bad);
    assert.equal(await field.getAttribute('aria-invalid'), 'true', bad);
    assert.ok(await page.locator('#command button').isDisabled());
    assert.ok(!bad || !(await command.innerText()).includes(bad));
  }
  await field.fill('field-notes');
  await page.locator('#command button').click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'forge create field-notes --blueprint minimal-service --with tools');
  assert.match(await page.locator('#command button').innerText(), /Copied/);
});

test('install commands can be copied as they are', { timeout: 60_000 }, async (t) => {
  const page = await open(t, '#start', { permissions: ['clipboard-read', 'clipboard-write'] });
  await page.locator('#tab-install-gh').focus();
  await page.keyboard.press('ArrowRight');
  assert.ok(await page.locator('#install-curl').isVisible());
  await page.locator('#install-curl [data-copy]').click();
  const text = await page.evaluate(() => navigator.clipboard.readText());
  assert.equal(text.split('\n').length, 4);
  assert.ok(text.endsWith(`npm install -g ./${facts.release.archive}`) && !text.includes('$'));
});

test('the menu of a phone, by keyboard', { timeout: 30_000 }, async (t) => {
  const page = await open(t, '', { viewport: { width: 390, height: 844 }, hasTouch: true });
  assert.ok(!(await page.locator('#nav').isVisible()));
  await page.locator('.menu').focus();
  await page.keyboard.press('Enter');
  assert.ok(await page.locator('#nav').isVisible());
  await page.keyboard.press('Escape');
  assert.ok(!(await page.locator('#nav').isVisible()));
  await page.locator('.menu').click();
  await page.locator('#nav a', { hasText: 'Workbench' }).click();
  assert.ok(!(await page.locator('#nav').isVisible()));
  assert.match(page.url(), /#workbench$/);
});

test('search and filter find things, and links open what they name', { timeout: 30_000 }, async (t) => {
  const page = await open(t, 'docs/');
  await page.getByLabel('Search the documentation').fill('restore backup');
  const first = page.locator('#found a').first();
  await first.waitFor();
  await first.click();
  assert.match(page.url(), /\/FORGE\/docs\/.+/);
  await page.goto(`${base}reference/#package-storage`);
  assert.ok(await page.locator('#package-storage details').evaluate((details) => details.open));
  await page.getByLabel('Look up').fill('zzz');
  assert.match(await page.locator('#none').innerText(), /Nothing fits/);
});

test('with less motion, everything is in its place at once', { timeout: 30_000 }, async (t) => {
  const page = await open(t, '', { reducedMotion: 'reduce' });
  await page.locator('#hero-stage.drawn').waitFor();
  await page.waitForTimeout(150);
  const shot = () => page.locator('#hero-stage canvas').evaluate((canvas) => canvas.toDataURL());
  const before = await shot();
  await page.waitForTimeout(700);
  assert.equal(await shot(), before);
});

test('the drawing comes to rest and then costs nothing', { timeout: 30_000 }, async (t) => {
  const page = await open(t);
  await page.waitForTimeout(7000);
  const frames = await page.evaluate(() => new Promise((resolve) => {
    let count = 0;
    const real = requestAnimationFrame;
    window.requestAnimationFrame = (act) => (count++, real(act));
    setTimeout(() => resolve(count), 1000);
  }));
  assert.equal(frames, 0);
});

test('without WebGL a picture takes the place of the drawing', { timeout: 30_000 }, async (t) => {
  const context = await browser.newContext();
  await context.addInitScript(() => {
    const real = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (kind, ...rest) { return kind === 'webgl2' ? null : real.call(this, kind, ...rest); };
  });
  t.after(() => context.close());
  const page = await context.newPage();
  await page.goto(base);
  await page.locator('#hero-stage.still img').waitFor({ state: 'visible' });
  await page.locator('#panel article:not([hidden]) button', { hasText: 'Tools' }).click();
  assert.equal(await page.locator('#panel article:not([hidden]) h3').innerText(), 'Tools');
});

test('without scripts everything can still be read', { timeout: 30_000 }, async (t) => {
  const page = await open(t, '', { javaScriptEnabled: false });
  assert.equal(await page.locator('#panel article').count(), facts.capabilities.length);
  assert.ok(await page.locator('#panel article').last().isVisible());
});

test('pages for sharing and for search engines', () => {
  const start = readFileSync(join(dist, 'index.html'), 'utf8');
  const site = SITE;
  assert.ok(start.includes(`<link rel="canonical" href="${site}">`) && start.includes(`<meta property="og:image" content="${site}social.png">`));
  const png = readFileSync(join(dist, 'social.png'));
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1200, 630]);
  const map = [...readFileSync(join(dist, 'sitemap.xml'), 'utf8').matchAll(/<loc>([^<]+)/g)].map((match) => match[1].slice(site.length));
  assert.deepEqual(map.sort(), [...pages].sort());
  const names = new Set();
  for (const page of pages) {
    const text = readFileSync(join(dist, page, 'index.html'), 'utf8');
    assert.equal(text.match(/<h1[\s>]/g)?.length, 1, page);
    names.add(/<title>([^<]+)/.exec(text)[1]);
  }
  assert.equal(names.size, pages.length);
});
