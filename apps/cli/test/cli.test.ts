import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { tempDir } from '@forge-foundation/testing';
import { COMMANDS, EXIT, VERSION, describeCommands } from '../dist/cli.js';
import { forge } from './helpers.ts';

test('help covers every command, and every example parses', async (t) => {
  const dir = tempDir(t);
  const { out, code } = await forge(dir, []);
  assert.equal(code, 0);
  for (const command of COMMANDS) {
    assert.ok(out.includes(command.name));
    const help = await forge(dir, ['help', command.name]);
    assert.match(help.out, new RegExp(`forge ${command.name}`));
    assert.equal((await forge(dir, [command.name, '--help'])).out, help.out);
    for (const [name, option] of Object.entries(command.options)) assert.ok(option.description.endsWith('.'), `${command.name} --${name}`);
    for (const example of command.examples) assert.ok(example.startsWith(`forge ${command.name}`), example);
  }
  assert.equal((await forge(dir, ['--version'])).out, `${VERSION}\n`);
  assert.equal((await forge(dir, ['help', '--json'])).json.data.length, describeCommands().length);
});

test('mistakes in usage give exit code 2 and say what to do', async (t) => {
  const dir = tempDir(t);
  for (const args of [['creat'], ['add'], ['doctor', 'extra'], ['doctor', '--nope'], ['create', 'x'], ['doctor', '--', 'x'], ['release', '--check', '--prepare', '--x']]) {
    const { code, err, out } = await forge(dir, args);
    assert.equal(code, EXIT.usage, args.join(' '));
    assert.match(err, /^Error: /);
    assert.equal(out, '');
    assert.doesNotMatch(err, /\n\s+at /, 'no stack trace for a user mistake');
  }
  assert.match((await forge(dir, ['creat'])).err, /Did you mean "forge create"/);
  const { json, code } = await forge(dir, ['nope', '--json']);
  assert.deepEqual([json.ok, json.error.code, code], [false, 'USAGE', 2]);
  const outside = await forge(dir, ['inspect', '--json']);
  assert.deepEqual([outside.json.error.code, outside.code], ['NOT_A_PROJECT', 1]);
});

test('create works in scripts, as a dry run, and by asking', async (t) => {
  const dir = tempDir(t);
  const dry = await forge(dir, ['create', 'one', '-b', 'minimal-service', '--dry-run', '--json']);
  assert.equal(dry.json.data.applied, false);
  assert.equal(existsSync(join(dir, 'one')), false);
  const made = await forge(dir, ['create', 'one', '-b', 'minimal-service', '--with', 'storage', '--git', '--no-install']);
  assert.equal(made.code, 0, made.err);
  assert.match(made.out, /cd one\n {2}npm install\n {2}npm start/);
  assert.ok(existsSync(join(dir, 'one/src/forge/storage.ts')) && existsSync(join(dir, 'one/.git')));
  assert.equal((await forge(dir, ['create', 'one', '-b', 'minimal-service'])).code, EXIT.conflict);
  const asked = await forge(dir, ['create', '--no-install'], { answers: ['two', '9', '3'] });
  assert.equal(asked.code, 0, asked.err);
  assert.match(asked.err, /Enter a number from 1 to 3/);
  assert.equal(JSON.parse(readFileSync(join(dir, 'two/.forge/manifest.json'), 'utf8')).blueprint.id, 'minimal-service');
});

test('changes need consent, and refusing them changes nothing', async (t) => {
  const dir = tempDir(t);
  await forge(dir, ['create', 'app', '-b', 'minimal-service', '--no-install']);
  const app = join(dir, 'app');
  assert.equal((await forge(app, ['add', 'storage', '--no-install'])).code, EXIT.usage);
  const dry = await forge(app, ['add', 'storage', '--dry-run']);
  assert.match(dry.out, /create +src\/migrations\.ts/);
  assert.equal((await forge(app, ['add', 'storage', '--no-install'], { answers: ['n'] })).code, EXIT.cancelled);
  assert.equal(existsSync(join(app, 'src/migrations.ts')), false);
  assert.equal((await forge(join(app, 'src'), ['add', 'storage', '--no-install'], { answers: ['y'] })).code, 0, 'works from a folder inside the project');
  assert.ok(existsSync(join(app, 'src/migrations.ts')));
  const { json } = await forge(app, ['list', '--json']);
  assert.equal(json.data.capabilities.find((item: { id: string }) => item.id === 'storage').present, true);
  assert.equal((await forge(app, ['remove', 'storage', '--yes', '--no-install'])).code, 0);
  assert.equal(existsSync(join(app, 'src/migrations.ts')), false);
  assert.equal((await forge(app, ['upgrade', '--rollback', '--yes', '--no-install'])).code, 0);
  assert.ok(existsSync(join(app, 'src/migrations.ts')), 'the removal was undone');
});

test('a conflict gives exit code 3 and explains how to settle it', async (t) => {
  const dir = tempDir(t);
  await forge(dir, ['create', 'app', '-b', 'minimal-service', '--no-install']);
  const app = join(dir, 'app');
  writeFileSync(join(app, 'src/forge/storage.ts'), '// mine\n');
  const { code, err, out } = await forge(app, ['add', 'storage', '--yes', '--no-install']);
  assert.equal(code, EXIT.conflict);
  assert.match(out, /CONFLICT +src\/forge\/storage\.ts/);
  assert.match(err, /Nothing was changed/);
  assert.equal((await forge(app, ['upgrade', '--resolve', 'nonsense'])).code, EXIT.usage);
  assert.equal((await forge(app, ['upgrade', '--recover'])).out, 'No change was interrupted.\n');
});

test('init adopts an existing project', async (t) => {
  const dir = tempDir(t);
  writeFileSync(join(dir, 'package.json'), '{ "name": "old", "type": "module" }');
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'src/index.ts'), 'export {};\n');
  const { code, err } = await forge(dir, ['init', '--with', 'storage', '--yes', '--no-install']);
  assert.equal(code, 0, err);
  assert.equal(readFileSync(join(dir, 'src/index.ts'), 'utf8'), 'export {};\n');
  assert.deepEqual(readdirSync(join(dir, 'src')).sort(), ['forge', 'index.ts', 'migrations.ts', 'settings.ts']);
});

test('inspect and doctor report without an installation', async (t) => {
  const dir = tempDir(t);
  await forge(dir, ['create', 'app', '-b', 'agent-harness', '--no-install']);
  const app = join(dir, 'app');
  const { version } = JSON.parse(readFileSync(join(import.meta.dirname, '../assets/blueprints/agent-harness/blueprint.json'), 'utf8')) as { version: string };
  const { out } = await forge(app, ['inspect']);
  assert.ok(out.includes(`agent-harness ${version}`), out);
  assert.match(out, /not installed/);
  assert.equal((await forge(app, ['inspect', 'tools', '--json'])).json.data.requires.includes('approvals'), true);
  const { code, json } = await forge(app, ['doctor', '--json']);
  assert.equal(code, EXIT.checksFailed);
  assert.equal(json.ok, false);
  assert.equal(json.data.project.checks.find((item: { id: string }) => item.id === 'packages').hint, 'Run "npm install".');
});

test('colour is used only where it is wanted', async (t) => {
  const dir = tempDir(t);
  assert.doesNotMatch((await forge(dir, [])).out, /\u001b/);
  assert.match((await forge(dir, [], { env: { FORCE_COLOR: '1' } })).out, /\u001b\[38;5;208m/);
  assert.doesNotMatch((await forge(dir, [], { env: { FORCE_COLOR: '1', NO_COLOR: '1' } })).out, /\u001b/);
});
