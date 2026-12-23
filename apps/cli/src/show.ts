import { ForgeError } from '@forge-foundation/core';
import { applyPlan, conflicts, installDependencies, writes, type Check, type ChangeKind, type Plan } from '@forge-foundation/project';
import { EXIT, type CommandContext, type CommandResult, type OptionSpec } from './command.ts';
import type { Terminal } from './terminal.ts';

export const PLAN_OPTIONS = {
  'dry-run': { description: 'Show what would change and stop.' },
  yes: { short: 'y', description: 'Go ahead without asking. Conflicts still stop the command.' },
  'no-install': { description: 'Do not run npm install afterwards.' },
} satisfies Record<string, OptionSpec>;

const WORDS: Record<ChangeKind, string> = { create: 'create', update: 'update', merge: 'merge', delete: 'delete', keep: 'keep', conflict: 'CONFLICT' };

/** Plain data for --json: no file contents. */
export const planData = (plan: Plan) => ({
  action: plan.action, from: plan.from, to: plan.to, needsInstall: plan.needsInstall, notes: plan.notes,
  changes: plan.changes.map(({ path, kind, reason }) => ({ path, kind, reason })),
});

export function showPlan(terminal: Terminal, plan: Plan, options: { previews?: boolean } = {}): void {
  // Package archives come in sets, so one line says enough.
  const visible = plan.changes.filter((change) => !change.path.startsWith('vendor/') || change.kind === 'conflict' || change.kind === 'keep');
  const archives = plan.changes.length - visible.length;
  const paint = (kind: ChangeKind) => (kind === 'conflict' ? terminal.bad(WORDS[kind]) : kind === 'delete' || kind === 'merge' ? terminal.ember(WORDS[kind]) : WORDS[kind]);
  terminal.table(visible.map((change) => [paint(change.kind), change.path, terminal.dim(change.reason)]));
  if (archives > 0) terminal.print(`  ${terminal.dim(`and ${archives} changes to FORGE package archives in vendor/forge`)}`);
  if (options.previews) {
    for (const change of conflicts(plan)) if (change.preview) terminal.print(`\n${terminal.bold(change.path)}\n${change.preview}`);
  }
  if (plan.notes.length > 0) {
    terminal.print(`\n${terminal.bold('Notes')}`);
    for (const note of plan.notes) terminal.print(`  ${note}`);
  }
}

/** Show a plan, settle whether to go ahead, apply it and install what changed. */
export async function carryOut({ terminal, flags }: CommandContext, root: string, plan: Plan, next?: string): Promise<CommandResult> {
  const open = conflicts(plan);
  const data = planData(plan);
  if (writes(plan).length === 0 && open.length === 0) {
    // Record the version even when no file differs.
    if (!flags['dry-run'] && plan.from !== plan.to) applyPlan(root, plan);
    terminal.print('Nothing to change.');
    return { data: { ...data, applied: false } };
  }
  showPlan(terminal, plan, { previews: flags['diff'] === true });
  if (open.length > 0) {
    throw new ForgeError('PLAN_HAS_CONFLICTS', `${open.length} ${open.length === 1 ? 'file needs' : 'files need'} a decision. Nothing was changed.`, {
      category: 'conflict',
      details: data,
      hint: plan.action === 'upgrade' ? 'See the overlaps with --diff. Then edit the file, or choose with --resolve <path>=mine or --resolve <path>=theirs.' : 'Change, move or rename these files, then try again.',
    });
  }
  if (flags['dry-run']) {
    terminal.print('\nThis was a dry run. Nothing was changed.');
    return { data: { ...data, applied: false } };
  }
  if (!flags['yes']) {
    if (!terminal.interactive) throw new ForgeError('CONFIRMATION_NEEDED', 'Confirm the change with --yes, or look at it with --dry-run.', { category: 'validation' });
    if (!(await terminal.confirm('\nMake these changes?'))) return { exitCode: EXIT.cancelled, data: { ...data, applied: false } };
  }
  applyPlan(root, plan);
  if (plan.needsInstall && !flags['no-install']) {
    terminal.status('Installing dependencies');
    await installDependencies(root);
  }
  terminal.print(`\n${terminal.good('Done.')}${next ? ` ${next}` : ''}`);
  return { data: { ...data, applied: true } };
}

export function showChecks(terminal: Terminal, checks: Check[]): void {
  for (const item of checks) showCheck(terminal, item);
}

export function showCheck(terminal: Terminal, item: Check): void {
  const mark = { pass: terminal.good('ok  '), warn: terminal.ember('warn'), fail: terminal.bad('FAIL'), skip: terminal.dim('skip') }[item.status];
  terminal.print(`  ${mark}  ${item.title.padEnd(21)}  ${item.message}`);
  if (item.hint && item.status !== 'pass') terminal.print(`${' '.repeat(31)}${terminal.dim(item.hint)}`);
}

export function summary(checks: Check[]): { failed: number; warnings: number } {
  return { failed: checks.filter((item) => item.status === 'fail').length, warnings: checks.filter((item) => item.status === 'warn').length };
}
