import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { sha256 } from '@forge-foundation/core';
import { applyPlan, conflicts, pendingTransaction, planUpgrade, readManifest, recover, rollback, writes } from '@forge-foundation/project';
import { tempDir } from '@forge-foundation/testing';
import { change, edit, makeAssets, newProject, put, snapshot } from './fixtures.ts';

const HTTP = 'src/forge/http.ts';

/** A project made with 1.0.0, and a 2.0.0 that changes one generated file at its top and one of your examples. */
function scenario(t: TestContext) {
  const old = makeAssets(t, '1.0.0');
  const next = makeAssets(t, '2.0.0', (dir) => {
    edit(join(dir, 'capabilities/http/http.ts'), 'export const settings', '/** New in 2.0.0. */\nexport const settings');
    edit(join(dir, 'blueprints/minimal-service/files/src/server.ts'), 'const startedAt', '// A better example.\nconst startedAt');
  });
  return { old, next, root: newProject(t, old) };
}

test('an untouched project upgrades completely, and your files stay as they were', (t) => {
  const { next, root } = scenario(t);
  const server = readFileSync(join(root, 'src/server.ts'), 'utf8');
  const plan = planUpgrade(next, root);
  assert.deepEqual(conflicts(plan), []);
  assert.equal(change(plan, HTTP)!.kind, 'update');
  assert.equal(change(plan, 'src/server.ts'), undefined);
  assert.ok(plan.notes.some((note) => note.startsWith('src/server.ts')));
  assert.equal(plan.needsInstall, true);
  applyPlan(root, plan);
  assert.match(readFileSync(join(root, HTTP), 'utf8'), /New in 2\.0\.0/);
  assert.equal(readFileSync(join(root, 'src/server.ts'), 'utf8'), server);
  assert.ok(existsSync(join(root, 'vendor/forge/forge-foundation-core-2.0.0.tgz')));
  assert.equal(existsSync(join(root, 'vendor/forge/forge-foundation-core-1.0.0.tgz')), false);
  const manifest = readManifest(root);
  assert.equal(manifest.forgeVersion, '2.0.0');
  assert.deepEqual(manifest.history.map(({ action, from, to }) => [action, from, to]), [['create', null, '1.0.0'], ['upgrade', '1.0.0', '2.0.0']]);
  assert.deepEqual(writes(planUpgrade(next, root)), [], 'a second upgrade has nothing to do');
});

test('planning changes nothing', (t) => {
  const { next, root } = scenario(t);
  const before = snapshot(root, /^$/);
  planUpgrade(next, root);
  assert.deepEqual(snapshot(root, /^$/), before);
});

test('edits in other places are merged, also with Windows line endings', (t) => {
  const { next, root } = scenario(t);
  const path = join(root, HTTP);
  writeFileSync(path, `${readFileSync(path, 'utf8')}\nexport const mine = 1;\n`.replace(/\n/g, '\r\n'));
  const plan = planUpgrade(next, root);
  assert.equal(change(plan, HTTP)!.kind, 'merge');
  applyPlan(root, plan);
  const merged = readFileSync(path, 'utf8');
  assert.match(merged, /New in 2\.0\.0/);
  assert.match(merged, /export const mine = 1;/);
  assert.equal(merged.replace(/\r\n/g, '').includes('\n'), false, 'line endings are still consistent');
});

test('line endings alone are not an edit', (t) => {
  const { next, root } = scenario(t);
  const path = join(root, HTTP);
  writeFileSync(path, readFileSync(path, 'utf8').replace(/\n/g, '\r\n'));
  assert.equal(change(planUpgrade(next, root), HTTP)!.kind, 'update');
});

test('overlapping edits stop the upgrade until you decide', (t) => {
  const { next, root } = scenario(t);
  edit(join(root, HTTP), 'export const settings', '// My comment.\nexport const settings');
  const before = snapshot(root, /^$/);
  const plan = planUpgrade(next, root);
  assert.equal(change(plan, HTTP)!.kind, 'conflict');
  assert.match(change(plan, HTTP)!.preview!, /<<<<<<< yours[\s\S]*My comment[\s\S]*=======[\s\S]*New in 2\.0\.0[\s\S]*>>>>>>> FORGE/);
  assert.throws(() => applyPlan(root, plan), { code: 'PLAN_HAS_CONFLICTS' });
  assert.deepEqual(snapshot(root, /^$/), before, 'nothing was written');

  applyPlan(root, planUpgrade(next, root, { [HTTP]: 'mine' }));
  assert.match(readFileSync(join(root, HTTP), 'utf8'), /My comment/);
  assert.equal(change(planUpgrade(next, root), HTTP)!.kind, 'keep', 'the decision is remembered');
});

test('choosing the new version replaces yours, and a rollback brings yours back', (t) => {
  const { next, root } = scenario(t);
  edit(join(root, HTTP), 'export const settings', '// My comment.\nexport const settings');
  const before = snapshot(root);
  applyPlan(root, planUpgrade(next, root, { [HTTP]: 'theirs' }));
  assert.doesNotMatch(readFileSync(join(root, HTTP), 'utf8'), /My comment/);
  assert.equal(rollback(root).action, 'upgrade');
  assert.deepEqual(snapshot(root), before);
});

test('a rollback refuses to lose edits made since', (t) => {
  const { next, root } = scenario(t);
  applyPlan(root, planUpgrade(next, root));
  edit(join(root, HTTP), 'New in 2.0.0', 'Edited since');
  assert.throws(() => rollback(root), { code: 'ROLLBACK_WOULD_LOSE_EDITS' });
  assert.match(readFileSync(join(root, HTTP), 'utf8'), /Edited since/);
});

test('a project that was only created cannot be rolled back into nothing', (t) => {
  assert.throws(() => rollback(newProject(t, makeAssets(t))), { code: 'NOTHING_TO_ROLL_BACK' });
});

test('package.json: your entries and changed scripts are kept', (t) => {
  const { next, root } = scenario(t);
  const path = join(root, 'package.json');
  const pkg = JSON.parse(readFileSync(path, 'utf8'));
  pkg.scripts.start = 'node --enable-source-maps src/main.ts';
  delete pkg.scripts.dev;
  pkg.scripts.mine = 'echo mine';
  pkg.dependencies['left-pad'] = '1.3.0';
  writeFileSync(path, JSON.stringify(pkg, null, 4));
  applyPlan(root, planUpgrade(next, root));
  const text = readFileSync(path, 'utf8');
  const after = JSON.parse(text);
  assert.equal(after.scripts.start, 'node --enable-source-maps src/main.ts');
  assert.equal(after.scripts.dev, undefined, 'a script you removed stays removed');
  assert.equal(after.scripts.mine, 'echo mine');
  assert.equal(after.dependencies['left-pad'], '1.3.0');
  assert.match(after.dependencies['@forge-foundation/core'], /core-2\.0\.0\.tgz$/);
  assert.match(text, /\n {4}"name"/, 'indentation is kept');
});

test('a FORGE dependency that you pinned elsewhere is a conflict, not an overwrite', (t) => {
  const { next, root } = scenario(t);
  const path = join(root, 'package.json');
  const pkg = JSON.parse(readFileSync(path, 'utf8'));
  pkg.dependencies['@forge-foundation/core'] = 'file:../my-fork';
  writeFileSync(path, JSON.stringify(pkg, null, 2));
  assert.equal(change(planUpgrade(next, root), 'package.json')!.kind, 'conflict');
});

test('a generated file that the new version drops is deleted only if you did not change it', (t) => {
  const old = makeAssets(t, '1.0.0', (dir) => {
    for (const name of ['a', 'b', 'c']) {
      writeFileSync(join(dir, `capabilities/http/${name}.ts`), `export const ${name} = 1;\n`);
      edit(join(dir, 'capabilities/http/capability.json'), '"files": [', `"files": [{ "from": "${name}.ts", "to": "src/forge/${name}.ts", "owner": "forge" },`);
    }
  });
  const root = newProject(t, old);
  edit(join(root, 'src/forge/b.ts'), '1', '2');
  put(root, 'src/uses-c.ts', "import { c } from './forge/c.ts';\nexport default c;\n");
  const next = makeAssets(t, '2.0.0');
  const plan = planUpgrade(next, root);
  assert.equal(change(plan, 'src/forge/a.ts')!.kind, 'delete');
  assert.equal(change(plan, 'src/forge/b.ts')!.kind, 'keep');
  assert.equal(change(plan, 'src/uses-c.ts')!.kind, 'conflict', 'your code still needs it');
  rmSync(join(root, 'src/uses-c.ts'));
  applyPlan(root, planUpgrade(next, root));
  assert.equal(existsSync(join(root, 'src/forge/a.ts')), false);
  assert.match(readFileSync(join(root, 'src/forge/b.ts'), 'utf8'), /2/);
});

test('a newer project is refused by an older CLI, and so is an unknown manifest', (t) => {
  const { old, next, root } = scenario(t);
  applyPlan(root, planUpgrade(next, root));
  assert.throws(() => planUpgrade(old, root), { code: 'DOWNGRADE' });
  edit(join(root, '.forge/manifest.json'), '"formatVersion": 1', '"formatVersion": 2');
  assert.throws(() => planUpgrade(next, root), { code: 'MANIFEST_TOO_NEW' });
});

test('an error part way through puts everything back', (t) => {
  const { next, root } = scenario(t);
  const before = snapshot(root, /^$/);
  const plan = planUpgrade(next, root);
  assert.throws(
    () => applyPlan(root, plan, { onStep: (i) => { if (i === 5) throw new Error('disk full'); } }),
    { code: 'APPLY_FAILED' },
  );
  assert.deepEqual(snapshot(root, /^$/), before);
});

for (const step of [0, 7, '.forge/manifest.json']) {
  test(`a crash before step ${step} is detected and undone`, (t) => {
    const { next, root } = scenario(t);
    const before = snapshot(root);
    const child = spawnSync(process.execPath, [join(import.meta.dirname, 'crash-apply.mjs'), next.dir, root, String(step)], { encoding: 'utf8' });
    assert.notEqual(child.status, 0, child.stderr);
    assert.equal(pendingTransaction(root)?.action, 'upgrade', child.stderr);
    assert.throws(() => planUpgrade(next, root), { code: 'TRANSACTION_PENDING' });
    assert.deepEqual(recover(root), { restored: true, action: 'upgrade' });
    assert.deepEqual(snapshot(root), before);
    applyPlan(root, planUpgrade(next, root));
    assert.equal(readManifest(root).forgeVersion, '2.0.0');
  });
}

test('writes never follow a link out of the project', { skip: process.platform === 'win32' && 'links need special rights on Windows' }, (t) => {
  const { next, root } = scenario(t);
  const outside = tempDir(t);
  rmSync(join(root, 'vendor'), { recursive: true });
  mkdirSync(join(outside, 'forge'));
  symlinkSync(outside, join(root, 'vendor'));
  assert.throws(() => applyPlan(root, planUpgrade(next, root)), { code: 'PATH_OUTSIDE_PROJECT' });
  assert.equal(pendingTransaction(root), undefined);
});

test('a journal that came with a project cannot reach outside it', { skip: process.platform === 'win32' && 'links need special rights on Windows' }, (t) => {
  const { root } = scenario(t);
  const outside = tempDir(t);
  symlinkSync(outside, join(root, 'link'));
  writeFileSync(join(outside, 'known.txt'), 'known');
  const plant = (dir: string, steps: unknown[]) => {
    rmSync(join(root, '.forge/transaction'), { recursive: true, force: true });
    mkdirSync(join(root, dir, 'before/link'), { recursive: true });
    writeFileSync(join(root, dir, 'before/link/new.txt'), 'planted');
    writeFileSync(join(root, dir, 'journal.json'), JSON.stringify({ id: 'chg_9', action: 'upgrade', steps }));
  };
  const manifest = { path: '.forge/manifest.json', before: sha256(readFileSync(join(root, '.forge/manifest.json'))), after: null };
  const create = { path: 'link/new.txt', before: sha256('planted'), after: null };
  const remove = { path: 'link/known.txt', before: null, after: sha256('known') };
  for (const step of [create, remove, { ...remove, path: '../x' }, { ...remove, path: join(outside, 'known.txt') }, { ...remove, path: 'C:/x' }, { ...remove, path: 'a\\..\\x' }]) {
    plant('.forge/transaction', [step]);
    assert.throws(() => recover(root), (error: { code: string }) => ['PATH_OUTSIDE_PROJECT', 'JOURNAL_INVALID'].includes(error.code), `recover ${step.path}`);
    rmSync(join(root, '.forge/transaction'), { recursive: true });
    plant('.forge/history/zzz', [manifest, step]);
    assert.throws(() => rollback(root), (error: { code: string }) => ['PATH_OUTSIDE_PROJECT', 'JOURNAL_INVALID'].includes(error.code), `rollback ${step.path}`);
  }
  assert.deepEqual(readdirSync(outside), ['known.txt']);
  rmSync(join(root, '.forge/history/zzz'), { recursive: true });
  plant('.forge/transaction', [{ path: 'src/new.ts', before: sha256('something else'), after: null }]);
  assert.throws(() => recover(root), { code: 'JOURNAL_INVALID' });
  assert.equal(existsSync(join(root, 'src/new.ts')), false);
  rmSync(join(root, '.forge/transaction'), { recursive: true });
  // The whole folder of FORGE can be a link too.
  renameSync(join(root, '.forge'), join(outside, 'forge'));
  symlinkSync(join(outside, 'forge'), join(root, '.forge'));
  assert.throws(() => recover(root), { code: 'PATH_OUTSIDE_PROJECT' });
});

test('a manifest cannot name files outside the folders it describes', (t) => {
  const { next, root } = scenario(t);
  mkdirSync(join(root, 'data'), { recursive: true });
  writeFileSync(join(root, 'data/app.db'), 'precious');
  const path = join(root, '.forge/manifest.json');
  const manifest = JSON.parse(readFileSync(path, 'utf8'));
  for (const key of ['../../data/app.db', '/etc/hosts', 'src/../data/app.db', './data/app.db', 'src//x']) {
    writeFileSync(path, JSON.stringify({ ...manifest, files: { ...manifest.files, [key]: { owner: 'forge', sha256: 'x' } } }));
    assert.throws(() => planUpgrade(next, root), { code: 'MANIFEST_INVALID' }, key);
  }
  assert.equal(readFileSync(join(root, 'data/app.db'), 'utf8'), 'precious');
});
