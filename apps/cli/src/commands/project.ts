import { isAbsolute, relative, resolve } from 'node:path';
import { ForgeError } from '@forge-foundation/core';
import {
  create as createProject, describeApp, fileStates, getCapability, installDependencies, pendingTransaction, planAdd, planCreate, planInit, planRemove, planUpgrade,
  readManifest, recover, resolveCapabilities, rollback, run, type Resolution,
} from '@forge-foundation/project';
import { EXIT, many, text, type CommandSpec } from '../command.ts';
import { PLAN_OPTIONS, carryOut, planData, showPlan } from '../show.ts';

export const create: CommandSpec = {
  name: 'create',
  args: '<folder>',
  arity: [0, 1],
  summary: 'Create an application from a blueprint',
  details: 'Asks for what is missing when a person is at the keyboard. In scripts, give the folder and --blueprint.',
  options: {
    blueprint: { short: 'b', value: 'id', description: 'Blueprint to start from. "forge list" shows them.' },
    with: { value: 'capability', multiple: true, description: 'Also add a capability. Can be repeated.' },
    name: { value: 'name', description: 'Name of the application, when it differs from the folder.' },
    git: { description: 'Start a Git repository. Does not commit.' },
    'dry-run': { description: 'Show the files and stop.' },
    'no-install': { description: 'Do not run npm install.' },
  },
  examples: ['forge create my-agent --blueprint agent-harness', 'forge create notes -b minimal-service --with storage --with backup'],
  async run({ args, flags, terminal, cwd, assets }) {
    const all = assets();
    let folder = args[0];
    let blueprint = text(flags['blueprint']);
    if (!terminal.interactive && (!folder || !blueprint)) {
      throw new ForgeError('USAGE', 'Give a folder and --blueprint.', { category: 'validation', hint: 'For example: forge create my-agent --blueprint agent-harness' });
    }
    folder ??= await terminal.ask('Folder for the new application?', 'my-app');
    blueprint ??= await terminal.choose('Which blueprint?', [...all.blueprints.values()].map((item) => ({ label: `${item.title}: ${item.description}`, value: item.id })));
    const creation = planCreate(all, { root: resolve(cwd, folder), blueprint, capabilities: many(flags['with']), ...(text(flags['name']) ? { name: text(flags['name'])! } : {}) });
    const { root, plan } = creation;
    const data = { root, name: plan.manifest.name, ...planData(plan) };
    if (flags['dry-run']) {
      showPlan(terminal, plan);
      terminal.print('\nThis was a dry run. Nothing was created.');
      return { data: { ...data, applied: false } };
    }
    createProject(creation);
    if (flags['git']) {
      const { code, stderr } = await run('git', ['init', '--quiet', '--initial-branch=main'], { cwd: root });
      if (code !== 0) throw new ForgeError('GIT_FAILED', `The project was created, but git init failed: ${stderr.trim()}`);
    }
    if (!flags['no-install']) {
      terminal.status('Installing dependencies');
      await installDependencies(root);
    }
    const shown = relative(cwd, root);
    terminal.print(`${terminal.good('Created')} ${terminal.bold(plan.manifest.name)} in ${root}\n`);
    terminal.print('Next:');
    terminal.print(`  cd ${shown && !shown.startsWith('..') && !isAbsolute(shown) ? shown : root}`);
    if (flags['no-install']) terminal.print('  npm install');
    if (plan.manifest.packageJson.scripts['admin']) terminal.print('  npm run admin -- create-user <name> --role admin');
    terminal.print('  npm start\n');
    terminal.print('README.md explains the rest.');
    return { data: { ...data, applied: true } };
  },
};

export const init: CommandSpec = {
  name: 'init',
  arity: [0, 0],
  summary: 'Start using FORGE in an existing Node.js project',
  details: 'Adds the chosen capabilities under src/forge and leaves all existing files as they are. The project must use ES modules.',
  options: { with: { value: 'capability', multiple: true, description: 'Capability to add. Can be repeated.' }, ...PLAN_OPTIONS },
  examples: ['forge init --with storage --with backup --dry-run'],
  async run(context) {
    const plan = planInit(context.assets(), { root: context.cwd, capabilities: many(context.flags['with']) });
    return carryOut(context, context.cwd, plan, 'Build your application with forgeCapabilities() from src/forge/index.ts.');
  },
};

export const add: CommandSpec = {
  name: 'add',
  args: '<capability...>',
  arity: [1, 20],
  summary: 'Add capabilities to this project',
  details: 'Also adds what they require. Your own files are never changed.',
  options: PLAN_OPTIONS,
  examples: ['forge add storage', 'forge add jobs audit --dry-run'],
  run: (context) => {
    const root = context.project();
    return carryOut(context, root, planAdd(context.assets(), root, context.args));
  },
};

export const remove: CommandSpec = {
  name: 'remove',
  args: '<capability...>',
  arity: [1, 20],
  summary: 'Remove capabilities from this project',
  details: 'Refuses while your code still imports them. Keeps files that you changed, and never deletes stored data.',
  options: PLAN_OPTIONS,
  examples: ['forge remove mcp --dry-run'],
  run: (context) => {
    const root = context.project();
    return carryOut(context, root, planRemove(context.assets(), root, context.args));
  },
};

export const list: CommandSpec = {
  name: 'list',
  arity: [0, 0],
  summary: 'List blueprints and capabilities',
  details: 'Inside a project, also marks the capabilities it has.',
  options: {},
  examples: ['forge list'],
  async run({ terminal, assets, project }) {
    const all = assets();
    let present = new Set<string>();
    try {
      present = new Set(resolveCapabilities(all, readManifest(project()).capabilities).map((item) => item.id));
    } catch (error) {
      if (!(error instanceof ForgeError) || error.code !== 'NOT_A_PROJECT') throw error;
    }
    const capabilities = [...all.capabilities.values()].filter((item) => item.id !== 'foundation');
    terminal.print(terminal.bold('Blueprints'));
    terminal.table([...all.blueprints.values()].map((item) => [item.id, terminal.dim(item.description)]));
    terminal.print(`\n${terminal.bold('Capabilities')}`);
    terminal.table(capabilities.map((item) => [item.id, terminal.dim(item.description), present.has(item.id) ? terminal.good('in this project') : '']));
    return {
      data: {
        version: all.version,
        blueprints: [...all.blueprints.values()].map(({ id, title, description, version, capabilities: includes }) => ({ id, title, description, version, capabilities: includes })),
        capabilities: capabilities.map(({ id, title, description, requires }) => ({ id, title, description, requires, present: present.has(id) })),
      },
    };
  },
};

export const inspect: CommandSpec = {
  name: 'inspect',
  args: '[capability]',
  arity: [0, 1],
  summary: 'Show what this project, or one capability, consists of',
  details: 'Settings are read from the application itself and show where each value comes from. Secrets appear only as references.',
  options: { settings: { description: 'Show every setting, not only those that were changed.' } },
  examples: ['forge inspect', 'forge inspect storage', 'forge inspect --settings --json'],
  async run({ args, flags, terminal, assets, project }) {
    if (args[0]) {
      const item = getCapability(assets(), args[0]);
      terminal.print(`${terminal.bold(item.title)}: ${item.description}`);
      terminal.table([['requires', item.requires.join(', ') || 'nothing'], ['packages', item.packages.join(', ')], ...item.files.map((file, i) => [i === 0 ? 'files' : '', `${file.to}  ${terminal.dim(file.owner === 'you' ? 'yours after it is created' : 'kept up to date by FORGE')}`])]);
      const { id, title, description, requires, packages, files } = item;
      return { data: { id, title, description, requires, packages, files } };
    }
    const root = project();
    const manifest = readManifest(root);
    const states = fileStates(root, manifest);
    const changed = states.filter((file) => file.owner === 'forge' && file.state !== 'unchanged');
    const facts = await describeApp(root).catch((error: Error) => ({ problem: error.message }));
    terminal.print(terminal.bold(manifest.name));
    terminal.table([
      ['folder', root],
      ['blueprint', manifest.blueprint ? `${manifest.blueprint.id} ${manifest.blueprint.version}` : 'none, adopted with forge init'],
      ['FORGE', manifest.forgeVersion],
      ['capabilities', manifest.capabilities.join(', ') || 'none'],
      ['files', `${states.length} from FORGE, of which ${states.filter((file) => file.owner === 'you').length} are yours`],
      ['changed by you', changed.map((file) => file.path).join(', ') || 'none of those that FORGE maintains'],
      ['history', manifest.history.slice(-3).map((item) => `${item.action} (${item.at.slice(0, 10)})`).join(', ')],
      ...('problem' in facts ? [['settings', terminal.ember(facts.problem)]] : [['data', facts.dataDir], ...(facts.database ? [['database', facts.database]] : [])]),
    ]);
    if (!('problem' in facts)) {
      const shown = facts.settings.filter((item) => flags['settings'] || item.source !== 'schema default');
      if (shown.length > 0) terminal.print(`\n${terminal.bold('Settings')}`);
      terminal.table(shown.map((item) => [item.path, JSON.stringify(item.value), terminal.dim(item.source)]));
    }
    return { data: { root, manifest, files: states, application: facts } };
  },
};

function resolutions(values: string[]): Record<string, Resolution> {
  return Object.fromEntries(
    values.map((value) => {
      const at = value.lastIndexOf('=');
      const choice = value.slice(at + 1);
      if (at < 1 || (choice !== 'mine' && choice !== 'theirs')) throw new ForgeError('USAGE', `"${value}" must look like path=mine or path=theirs.`, { category: 'validation' });
      return [value.slice(0, at).replaceAll('\\', '/'), choice];
    }),
  );
}

export const upgrade: CommandSpec = {
  name: 'upgrade',
  arity: [0, 0],
  summary: 'Bring this project up to the version of this CLI',
  details:
    'Replaces files you have not touched, merges your changes where they do not overlap, and stops when they do. All files change together or not at all. Database migrations run later, when the application starts, so make a backup first.',
  options: {
    ...PLAN_OPTIONS,
    diff: { description: 'Show the overlapping lines of conflicts.' },
    resolve: { value: 'path=mine|theirs', multiple: true, description: 'Settle a conflict by keeping your file or taking the new one.' },
    rollback: { description: 'Undo the latest change made by add, remove or upgrade.' },
    recover: { description: 'Undo a change that was interrupted.' },
  },
  examples: ['forge upgrade --dry-run', 'forge upgrade --resolve src/forge/http.ts=mine', 'forge upgrade --rollback'],
  async run(context) {
    const { flags, terminal } = context;
    const root = context.project();
    if (flags['recover'] || flags['rollback']) {
      if (flags['recover']) {
        const pending = pendingTransaction(root);
        if (!pending) {
          terminal.print('No change was interrupted.');
          return { data: { restored: false } };
        }
      } else if (!flags['yes']) {
        if (!terminal.interactive) throw new ForgeError('CONFIRMATION_NEEDED', 'Confirm the rollback with --yes.', { category: 'validation' });
        if (!(await terminal.confirm('Undo the latest change?'))) return { exitCode: EXIT.cancelled };
      }
      const { action } = flags['recover'] ? recover(root) : rollback(root);
      terminal.print(`${terminal.good('Undone:')} ${action}`);
      if (!flags['no-install']) {
        terminal.status('Installing dependencies');
        await installDependencies(root);
      }
      return { data: { restored: true, action } };
    }
    const plan = planUpgrade(context.assets(), root, resolutions(many(flags['resolve'])));
    if (plan.from !== plan.to) terminal.print(`${terminal.bold(plan.manifest.name)}: FORGE ${plan.from} to ${plan.to}\n`);
    return carryOut(context, root, plan, 'Run "forge test" next. "forge upgrade --rollback" undoes this.');
  },
};
