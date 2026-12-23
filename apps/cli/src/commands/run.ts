import { ForgeError } from '@forge-foundation/core';
import { environmentChecks, npm, projectChecks, readManifest, releaseChecks, run, trackedFiles, type Check } from '@forge-foundation/project';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { EXIT, type CommandContext, type CommandResult, type CommandSpec } from '../command.ts';
import { showCheck, showChecks, summary } from '../show.ts';

/** Run one of the project's own npm scripts, with its output shown as it comes. */
async function script(context: CommandContext, name: string): Promise<CommandResult> {
  const root = context.project();
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { scripts?: Record<string, string> };
  if (!pkg.scripts?.[name]) throw new ForgeError('SCRIPT_MISSING', `package.json has no "${name}" script.`, { category: 'not_found' });
  if (!existsSync(join(root, 'node_modules'))) throw new ForgeError('NOT_INSTALLED', 'Dependencies are not installed.', { category: 'unavailable', hint: 'Run "npm install".' });
  // Ctrl+C reaches the program too. Wait for it to stop properly instead of leaving it behind.
  const ignore = () => {};
  process.on('SIGINT', ignore);
  try {
    const { code, stdout, stderr } = await npm(['run', '--silent', name, ...(context.rest.length ? ['--', ...context.rest] : [])], { cwd: root, inherit: !context.terminal.json });
    return { exitCode: code, data: { script: name, exitCode: code, ...(context.terminal.json ? { stdout, stderr } : {}) } };
  } finally {
    process.off('SIGINT', ignore);
  }
}

const wrapper = (name: string, summary: string, details: string, examples: string[]): CommandSpec => ({
  name, arity: [0, 0], summary, details, options: {}, examples, passthrough: true, run: (context) => script(context, name),
});

export const dev = wrapper('dev', 'Run this application and restart it when a file changes', 'Runs the "dev" script of the project.', ['forge dev']);
export const test = wrapper('test', 'Run the tests of this application', 'Runs the "test" script of the project. Arguments after -- go to it.', ['forge test', 'forge test -- --test-name-pattern=backup']);
export const build = wrapper('build', 'Compile this application to dist/', 'Runs the "build" script of the project.', ['forge build']);

export const doctor: CommandSpec = {
  name: 'doctor',
  arity: [0, 0],
  summary: 'Check this computer and, inside a project, the project',
  details: 'Only looks: it repairs nothing and downloads nothing. It loads the settings with the project’s own code, so run it in projects you trust.',
  options: { strict: { description: 'Also exit with an error for warnings.' } },
  examples: ['forge doctor', 'forge doctor --json'],
  async run({ terminal, flags, assets, project }) {
    const environment = await environmentChecks();
    terminal.print(terminal.bold('This computer'));
    showChecks(terminal, environment);
    let root: string | undefined;
    try {
      root = project();
    } catch (error) {
      if (!(error instanceof ForgeError) || error.code !== 'NOT_A_PROJECT') throw error;
    }
    let checks: Check[] = [];
    if (root) {
      terminal.print(`\n${terminal.bold('This project')}`);
      checks = await projectChecks(root, assets());
      showChecks(terminal, checks);
    }
    const { failed, warnings } = summary([...environment, ...checks]);
    terminal.print(`\n${failed ? terminal.bad(`${failed} ${failed === 1 ? 'problem' : 'problems'}`) : terminal.good('No problems')}${warnings ? `, ${warnings} ${warnings === 1 ? 'warning' : 'warnings'}` : ''}.`);
    return { exitCode: failed || (flags['strict'] && warnings) ? EXIT.checksFailed : EXIT.ok, data: { environment, project: root ? { root, checks } : null } };
  },
};

export const release: CommandSpec = {
  name: 'release',
  arity: [0, 0],
  summary: 'Check whether this application is ready to release',
  details:
    'Checks the Git state, version, changelog, secrets, files, types, tests, build, a real start and stop, and known vulnerabilities. It never tags, pushes or publishes: those stay your decision.',
  options: {
    check: { description: 'Only check. This is the default.' },
    prepare: { description: 'If all checks pass, write a source archive, its checksum and the report to release/.' },
  },
  examples: ['forge release --check', 'forge release --prepare'],
  async run({ terminal, flags, assets, project }) {
    if (flags['check'] && flags['prepare']) throw new ForgeError('USAGE', 'Choose either --check or --prepare.', { category: 'validation' });
    const root = project();
    terminal.print(`${terminal.bold(readManifest(root).name)}: release checks\n`);
    const report = await releaseChecks(root, { assets: assets(), onCheck: (item) => showCheck(terminal, item) });
    const { failed, warnings } = summary(report.checks);
    if (!report.ready) {
      terminal.print(`\n${terminal.bad('Not ready')}: ${failed} of ${report.checks.length} checks failed.`);
      return { exitCode: EXIT.checksFailed, data: report };
    }
    terminal.print(`\n${terminal.good('Ready')}: ${report.project} ${report.version}${warnings ? `, with ${warnings} warnings` : ''}.`);
    if (!flags['prepare']) return { data: report };
    const name = `${report.project}-${report.version}`;
    const out = join(root, 'release');
    if ((await run('git', ['check-ignore', '-q', 'release/x'], { cwd: root })).code !== 0) {
      throw new ForgeError('RELEASE_NOT_IGNORED', 'Git does not ignore release/, so the archive could be committed by accident.', { category: 'conflict', hint: 'Add "release/" to .gitignore and commit that.' });
    }
    mkdirSync(out, { recursive: true });
    const archive = join(out, `${name}.tar.gz`);
    // Made from the commit, so nothing outside Git can slip in.
    const { code, stderr } = await run('git', ['archive', '--format=tar.gz', `--prefix=${name}/`, '-o', archive, report.commit!], { cwd: root });
    if (code !== 0) throw new ForgeError('ARCHIVE_FAILED', `git archive failed: ${stderr.trim()}`);
    const sha256 = createHash('sha256').update(readFileSync(archive)).digest('hex');
    writeFileSync(`${archive}.sha256`, `${sha256}  ${name}.tar.gz\n`);
    writeFileSync(join(out, `${name}.report.json`), `${JSON.stringify({ ...report, archive: { file: `${name}.tar.gz`, sha256, files: (await trackedFiles(root)).length } }, null, 2)}\n`);
    terminal.print(`\nWrote ${relative(root, archive)}, its checksum and the report.`);
    terminal.print(`Nothing was tagged or published. To tag this commit yourself:\n  git tag -a v${report.version} -m "${report.project} ${report.version}"`);
    return { data: { ...report, archive, sha256 } };
  },
};
