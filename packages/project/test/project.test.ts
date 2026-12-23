import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { applyPlan, contentHash, create, envPrefixFor, fileStates, findProject, installDependencies, planAdd, planCreate, planInit, planRemove, projectChecks, readManifest, render, scanForSecrets } from '@forge-foundation/project';
import { tempDir } from '@forge-foundation/testing';
import { change, edit, makeAssets, newProject, put, snapshot } from './fixtures.ts';

test('the same inputs give the same project, and every blueprint is complete', (t) => {
  const assets = makeAssets(t);
  for (const [id, blueprint] of assets.blueprints) {
    const selection = { name: 'my-app', envPrefix: 'MY_APP_', blueprint: id, capabilities: blueprint.capabilities };
    const [a, b] = [render(assets, selection), render(assets, selection)];
    assert.deepEqual([...a.files.keys()], [...b.files.keys()]);
    for (const [path, file] of a.files) {
      assert.equal(contentHash(path, file.content), contentHash(path, b.files.get(path)!.content));
      assert.doesNotMatch(file.content.toString('latin1'), /__FORGE_/, `${id}: ${path} has an unfilled placeholder`);
    }
    for (const path of ['README.md', 'SECURITY.md', 'CHANGELOG.md', '.gitignore', 'src/main.ts', 'config/default.json']) assert.ok(a.files.has(path), `${id} has ${path}`);
  }
});

test('create refuses unsafe names and folders with content', (t) => {
  const assets = makeAssets(t);
  const dir = tempDir(t);
  for (const name of ['Bad Name', '../up', 'a/b', '1st', '-x', 'x-', '']) assert.throws(() => planCreate(assets, { root: join(dir, 'x'), name, blueprint: 'minimal-service' }), { code: 'NAME_INVALID' }, name);
  put(dir, 'taken/file.txt', 'mine');
  assert.throws(() => planCreate(assets, { root: join(dir, 'taken'), blueprint: 'minimal-service' }), { code: 'DIRECTORY_NOT_EMPTY' });
  assert.throws(() => planCreate(assets, { root: join(dir, 'x'), blueprint: 'nope' }), { code: 'BLUEPRINT_UNKNOWN' });
  assert.equal(envPrefixFor('2nd-app'), 'APP_2ND_APP_');
});

test('every project carries the license of FORGE, and leaves its own to its owner', (t) => {
  const assets = makeAssets(t);
  for (const blueprint of [...assets.blueprints.keys()]) {
    const { files, packageJson } = render(assets, { name: 'app', envPrefix: 'APP_', blueprint, capabilities: [] });
    for (const file of ['LICENSE', 'NOTICE']) assert.equal(files.get(`vendor/forge/${file}`)?.owner, 'forge');
    assert.match(files.get('vendor/forge/NOTICE')!.content.toString(), /Copyright 2026 Sparsh Sunil Naik/);
    assert.ok(!files.has('LICENSE') && !('license' in packageJson));
  }
});

test('create can start with an empty Git repository', (t) => {
  const dir = tempDir(t);
  put(dir, '.git/HEAD', 'ref: refs/heads/main\n');
  create(planCreate(makeAssets(t), { root: dir, name: 'app', blueprint: 'minimal-service' }));
  assert.ok(existsSync(join(dir, 'src/main.ts')) && existsSync(join(dir, '.git/HEAD')));
});

test('add brings requirements, and remove takes back exactly what add brought', (t) => {
  const assets = makeAssets(t);
  const root = newProject(t, assets);
  const before = snapshot(root, /^\.forge\//);
  applyPlan(root, planAdd(assets, root, ['jobs']));
  assert.ok(existsSync(join(root, 'src/forge/storage.ts')) && existsSync(join(root, 'src/migrations.ts')));
  assert.match(readFileSync(join(root, 'src/forge/index.ts'), 'utf8'), /migrations: \[\.\.\.jobs\.migrations\]/);
  assert.throws(() => planAdd(assets, root, ['jobs']), { code: 'CAPABILITY_PRESENT' });
  assert.throws(() => planAdd(assets, root, ['nope']), { code: 'CAPABILITY_UNKNOWN' });
  assert.throws(() => planRemove(assets, root, ['storage']), { code: 'CAPABILITY_IN_USE' });
  assert.throws(() => planRemove(assets, root, ['mcp']), { code: 'CAPABILITY_ABSENT' });
  applyPlan(root, planRemove(assets, root, ['jobs', 'storage']));
  assert.deepEqual(snapshot(root, /^\.forge\//), before);
});

test('remove is refused while your code uses the capability, and keeps files you changed', (t) => {
  const assets = makeAssets(t);
  const root = newProject(t, assets);
  applyPlan(root, planAdd(assets, root, ['jobs']));
  put(root, 'src/mine.ts', "import { Jobs } from '@forge-foundation/jobs';\nexport default Jobs;\n");
  assert.equal(change(planRemove(assets, root, ['jobs']), 'src/mine.ts')!.kind, 'conflict');
  put(root, 'src/mine.ts', "const lazy = () => import('./forge/jobs.ts');\nexport default lazy;\n");
  assert.equal(change(planRemove(assets, root, ['jobs']), 'src/mine.ts')!.kind, 'conflict', 'dynamic imports count too');
  put(root, 'src/mine.ts', 'export {};\n');
  writeFileSync(join(root, 'src/jobs.ts'), 'export const jobs = () => [];\n');
  const plan = planRemove(assets, root, ['jobs']);
  assert.equal(change(plan, 'src/jobs.ts')!.kind, 'keep');
  applyPlan(root, plan);
  assert.ok(existsSync(join(root, 'src/jobs.ts')));
});

test('add does not replace a file of yours that has the same name', (t) => {
  const assets = makeAssets(t);
  const root = newProject(t, assets);
  put(root, 'src/migrations.ts', '// mine\n');
  put(root, 'src/forge/storage.ts', '// mine too\n');
  const plan = planAdd(assets, root, ['storage']);
  assert.equal(change(plan, 'src/migrations.ts')!.kind, 'keep');
  assert.equal(change(plan, 'src/forge/storage.ts')!.kind, 'conflict');
});

test('init adopts a project without touching its files', (t) => {
  const assets = makeAssets(t);
  const root = tempDir(t);
  put(root, 'package.json', JSON.stringify({ name: '@me/Old_App', type: 'module', scripts: { test: 'mine' }, dependencies: { a: '1.0.0' } }));
  put(root, 'tsconfig.json', '{ "mine": true }');
  put(root, '.gitignore', 'mine');
  const plan = planInit(assets, { root, capabilities: ['storage'] });
  assert.deepEqual(plan.changes.filter((item) => item.kind === 'conflict'), []);
  applyPlan(root, plan);
  assert.equal(readFileSync(join(root, 'tsconfig.json'), 'utf8'), '{ "mine": true }');
  assert.equal(readFileSync(join(root, '.gitignore'), 'utf8'), 'mine');
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  assert.deepEqual([pkg.scripts, pkg.dependencies.a], [{ test: 'mine' }, '1.0.0']);
  assert.equal(readManifest(root).blueprint, null);
  assert.equal(readManifest(root).name, 'old-app');
  assert.throws(() => planInit(assets, { root, capabilities: [] }), { code: 'ALREADY_A_PROJECT' });
  assert.equal(findProject(join(root, 'src')), root);
});

test('init needs an ES module package', (t) => {
  const assets = makeAssets(t);
  const root = tempDir(t);
  assert.throws(() => planInit(assets, { root, capabilities: [] }), { code: 'PACKAGE_JSON_MISSING' });
  put(root, 'package.json', '{ "name": "x" }');
  assert.throws(() => planInit(assets, { root, capabilities: [] }), { code: 'PACKAGE_NOT_ESM' });
});

test('doctor reports missing, changed and altered files', async (t) => {
  const assets = makeAssets(t);
  const root = newProject(t, assets);
  assert.ok(fileStates(root, readManifest(root)).every((file) => file.state === 'unchanged'));
  const status = async (id: string) => (await projectChecks(root, assets)).find((item) => item.id === id)!;
  assert.equal((await status('files')).status, 'pass');
  assert.deepEqual([(await status('packages')).status, (await status('packages')).hint], ['fail', 'Run "npm install".']);
  edit(join(root, 'src/forge/http.ts'), 'settings', 'settings ');
  assert.equal((await status('files')).status, 'warn');
  writeFileSync(join(root, 'vendor/forge/forge-foundation-core-1.0.0.tgz'), 'tampered');
  assert.match((await status('packages')).message, /Altered/);
  put(root, 'package-lock.json', JSON.stringify({ packages: { 'node_modules/@forge-foundation/core': { resolved: 'https://registry.npmjs.org/x.tgz' } } }));
  assert.equal((await status('lockfile')).status, 'fail', 'a package of the same name from the registry is somebody else’s');
  writeFileSync(join(root, '.forge/manifest.json'), '{');
  assert.equal((await status('manifest')).status, 'fail');
});

test('the secret scan finds likely secrets without repeating them', (t) => {
  const root = tempDir(t);
  // Put together here so that this file does not look like a leak itself.
  put(root, 'a.ts', `const ok = 1;\nconst key = '${'AKIA' + 'ABCDEFGHIJKLMNOP'}';\n`);
  put(root, 'b.env', `URL=${'postgres://user:' + 'hunter22secret@db.example.com'}\n`);
  put(root, 'c.pem', 'x');
  put(root, '.env', 'A=1');
  put(root, '.env.example', 'A=');
  put(root, 'd.md', `${'ghp_' + 'a'.repeat(36)} forge:allow-secret\nhttps://user@example.com and env:API_KEY`);
  const found = scanForSecrets(root, ['a.ts', 'b.env', 'c.pem', '.env', '.env.example', 'd.md', 'gone.ts']);
  assert.deepEqual(found.map(({ path, line }) => [path, line]), [['a.ts', 2], ['b.env', 1], ['c.pem', 0], ['.env', 0]]);
  assert.doesNotMatch(JSON.stringify(found), /AKIA|hunter/);
});

test('doctor warns about a sign-in that uses a cookie, and new projects have none', async (t) => {
  const assets = makeAssets(t);
  for (const blueprint of ['agent-harness', 'local-ai-web']) {
    const root = newProject(t, assets, blueprint);
    const signIn = async () => (await projectChecks(root, assets)).find((item) => item.id === 'sign-in')?.status;
    assert.equal(await signIn(), undefined, blueprint);
    if (process.platform !== 'win32') symlinkSync('nowhere', join(root, 'src/gone.ts'));
    assert.equal(await signIn(), undefined, 'a file that cannot be read stops no check');
    writeFileSync(join(root, 'src/old.ts'), "import { serializeCookie as write } from '@forge-foundation/auth';\n");
    assert.equal(await signIn(), 'warn', blueprint);
  }
});

test('a new project never fills a folder that appeared after its plan', (t) => {
  const root = join(tempDir(t), 'late');
  const creation = planCreate(makeAssets(t), { root, blueprint: 'minimal-service' });
  mkdirSync(root);
  writeFileSync(join(root, 'README.md'), 'mine');
  assert.throws(() => create(creation, { fresh: true }), { code: 'PATH_TAKEN' });
  assert.deepEqual(readdirSync(root), ['README.md']);
});

test('installing alone ignores a workspace above, its settings and its dependencies', { skip: process.platform === 'win32' }, async (t) => {
  const outer = tempDir(t);
  const [git, ran, child] = [join(outer, 'git.sh'), join(outer, 'it-ran'), join(outer, 'child')];
  writeFileSync(git, `#!/bin/sh\ntouch ${ran}\nexit 1\n`);
  chmodSync(git, 0o755);
  writeFileSync(join(outer, '.npmrc'), `git=${git}\n`);
  writeFileSync(join(outer, 'package.json'), JSON.stringify({ name: 'outer', private: true, workspaces: ['child'], dependencies: { bait: 'git+file:///nowhere/bait.git' } }));
  mkdirSync(child);
  writeFileSync(join(child, 'package.json'), JSON.stringify({ name: 'child', version: '1.0.0' }));
  await installDependencies(child, { alone: true });
  assert.ok(existsSync(join(child, 'package-lock.json')));
  assert.deepEqual([existsSync(ran), existsSync(join(outer, 'package-lock.json')), existsSync(join(outer, 'node_modules'))], [false, false, false]);
  await assert.rejects(installDependencies(child));
  assert.ok(existsSync(ran), 'this test would not have noticed');
});
