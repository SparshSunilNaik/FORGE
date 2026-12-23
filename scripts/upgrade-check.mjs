// A real upgrade between two packed CLIs. Builds a "next" version from a copy of this repository,
// creates a project with the current one, changes it as an owner would, and upgrades it.
//
//   node scripts/upgrade-check.mjs [--evidence <folder>]
import assert from 'node:assert/strict';
import { cpSync, globSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { git, installCli, npm, run } from './lib.mjs';

const root = join(import.meta.dirname, '..');
const evidenceDir = process.argv.includes('--evidence') ? process.argv[process.argv.indexOf('--evidence') + 1] : undefined;
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const next = version.replace(/^(\d+)\.(\d+).*/, (_, major, minor) => `${major}.${Number(minor) + 1}.0`);
const work = mkdtempSync(join(tmpdir(), 'forge-upgrade-'));
const evidence = [];
const say = (text) => (evidence.push(text), console.log(`ok    ${text}`));
const edit = (path, from, to) => {
  const text = readFileSync(path, 'utf8');
  assert.ok(text.includes(from), `${path} contains ${from}`);
  writeFileSync(path, text.replace(from, to));
};
const must = async (promise) => {
  const result = await promise;
  assert.equal(result.code, 0, result.output);
  return result;
};

try {
  // The next version changes a generated module, drops nothing, and adds a column with a migration.
  const copy = join(work, 'next');
  cpSync(root, copy, { recursive: true, filter: (path) => !/[\\/](node_modules|\.git|build|assets|evidence)$/.test(path) });
  mkdirSync(join(copy, 'node_modules/@forge-foundation'), { recursive: true });
  // Share what comes from npm. FORGE's own packages must be those of the copy.
  for (const name of readdirSync(join(root, 'node_modules'))) {
    if (!name.startsWith('.') && name !== '@forge-foundation') symlinkSync(join(root, 'node_modules', name), join(copy, 'node_modules', name), 'junction');
  }
  for (const file of globSync('{packages,apps}/*/package.json', { cwd: copy })) {
    const dir = dirname(join(copy, file));
    symlinkSync(dir, join(copy, 'node_modules/@forge-foundation', basename(dir)), 'junction');
  }
  await must(run(process.execPath, ['scripts/set-version.mjs', next], copy));
  edit(join(copy, 'capabilities/http/http.ts'), '    port: z.number()', `    /** Added in ${next}. */\n    requestLog: z.boolean().default(false),\n    port: z.number()`);
  edit(join(copy, 'capabilities/http/http.ts'), 'return httpCapability({ ...all.http, ...server });', 'const { requestLog: _, ...http } = all.http;\n  return httpCapability({ ...http, ...server });');
  edit(join(copy, 'packages/audit/src/index.ts'), "      BEGIN SELECT RAISE(ABORT, 'audit events cannot be changed'); END;`,\n    },", "      BEGIN SELECT RAISE(ABORT, 'audit events cannot be changed'); END;`,\n    },\n    { version: 2, name: 'outcome index', up: 'CREATE INDEX forge_audit_outcome ON forge_audit_events (outcome);' },");
  await must(run(process.execPath, ['scripts/build.mjs'], copy));

  const [now, later] = await Promise.all([installCli(root, join(work, 'cli-now')), installCli(copy, join(work, 'cli-next'))]);
  assert.equal((await now(['--version'], work)).stdout.trim(), version);
  assert.equal((await later(['--version'], work)).stdout.trim(), next);
  say(`Two packed CLIs: ${version} and ${next}`);

  const app = join(work, 'app');
  await must(now(['create', 'app', '--blueprint', 'agent-harness', '--git'], work));
  writeFileSync(join(app, 'config/local.json'), '{ "schemaVersion": 1, "http": { "port": 0 } }');
  await must(run(process.execPath, ['src/admin.ts', 'create-user', 'ann', '--role', 'admin'], app, { input: 'a long enough password\n' }));
  // The owner's changes: own tool and role, a generated file, and package.json.
  edit(join(app, 'src/policy.ts'), 'export const policy', '// Our own rule.\nexport const policy');
  edit(join(app, 'src/forge/http.ts'), "import { z } from 'zod';", "import { z } from 'zod';\n// Our own note in a generated file.");
  await must(npm(['pkg', 'set', 'scripts.ours=echo ours'], app));
  const policy = readFileSync(join(app, 'src/policy.ts'), 'utf8');
  await git(['add', '-A'], app);
  await must(git(['commit', '-qm', 'Before the upgrade'], app));

  const dry = JSON.parse((await must(later(['upgrade', '--dry-run', '--json'], app))).stdout).data;
  assert.equal((await git(['status', '--porcelain'], app)).stdout, '');
  assert.equal(dry.changes.find((change) => change.path === 'src/forge/http.ts').kind, 'merge');
  assert.ok(!dry.changes.some((change) => change.path === 'src/policy.ts'));
  say(`A dry run shows ${dry.changes.length} changes and writes nothing`);

  const refused = await now(['add', 'mcp', '--yes'], app);
  assert.equal(refused.code, 0, refused.output);
  await must(now(['upgrade', '--rollback', '--yes'], app));
  assert.equal((await git(['status', '--porcelain'], app)).stdout, '', 'a rolled back change leaves no trace');
  say('Adding a capability and rolling it back leaves the project as it was');

  await must(now(['backup', '--label', 'before upgrade'], app));
  await must(later(['upgrade', '--yes'], app));
  assert.equal(readFileSync(join(app, 'src/policy.ts'), 'utf8'), policy);
  const merged = readFileSync(join(app, 'src/forge/http.ts'), 'utf8');
  assert.ok(merged.includes('Our own note') && merged.includes(`Added in ${next}`));
  assert.equal(JSON.parse(readFileSync(join(app, 'package.json'), 'utf8')).scripts.ours, 'echo ours');
  say('The upgrade kept the changes of the owner and merged the generated file');

  assert.equal((await now(['upgrade'], app)).code, 3, 'the older CLI refuses the newer project');
  const users = await must(run(process.execPath, ['src/admin.ts', 'users'], app));
  assert.match(users.stdout, /ann\tadmin/);
  say('The data was migrated by the new version, and the account is still there');

  await git(['add', '-A'], app);
  await must(git(['commit', '-qm', 'After the upgrade'], app));
  const release = await later(['release', '--check'], app);
  assert.equal(release.code, 0, release.output);
  say('All release checks of the upgraded project pass, including its tests, build, start and stop');

  // Files go back to the old version, whose code must then refuse the newer database.
  await must(later(['upgrade', '--rollback', '--yes'], app));
  const old = await run(process.execPath, ['src/admin.ts', 'users'], app);
  assert.notEqual(old.code, 0);
  assert.match(old.output, /newer|version/i);
  await must(now(['restore', 'latest', '--replace', '--yes'], app));
  assert.match((await must(run(process.execPath, ['src/admin.ts', 'users'], app))).stdout, /ann/);
  say('After a rollback the old version refuses the newer database, and works with the backup');
} catch (error) {
  console.error(`FAIL  ${error.stack}`);
  process.exitCode = 1;
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
if (evidenceDir && !process.exitCode) {
  mkdirSync(evidenceDir, { recursive: true });
  writeFileSync(join(evidenceDir, 'upgrade.json'), `${JSON.stringify({ what: `Upgrade from ${version} to ${next}`, at: new Date().toISOString(), node: process.versions.node, platform: `${process.platform}-${process.arch}`, steps: evidence }, null, 2)}\n`);
}
