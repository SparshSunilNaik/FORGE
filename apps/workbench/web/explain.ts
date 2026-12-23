// Plain words for what the engine reports. Only text, so that a test can hold it against the engine.

/** What a check looks at, and why it matters. */
const CHECKS: Record<string, readonly [looks: string, matters: string]> = {
  transaction: ['Whether a FORGE command was cut off while it changed files.', 'Files from two versions could be mixed until it is finished or undone.'],
  manifest: ['The record in .forge that says how the project was made.', 'Without it, FORGE cannot tell which files it maintains.'],
  version: ['Whether the project and this workbench use the same FORGE version.', 'An older project keeps working, but misses fixes until you upgrade it.'],
  files: ['Whether the files that FORGE maintains are there and as it wrote them.', 'The application needs them to start. Your own changes are allowed, and upgrades take care of them.'],
  packages: ['The FORGE packages in vendor/forge, and whether they are installed.', 'The application cannot start without them, and an altered package is not what was tested.'],
  lockfile: ['Whether package-lock.json fixes the versions, with the FORGE packages from this project.', 'Without it, another computer can install something else than you tested.'],
  'sign-in': ['Whether the project’s own code still keeps the sign-in in a cookie.', 'Browsers send cookies to every server on this computer, and any of them could act as you.'],
  configuration: ['Whether the settings can be read and are valid.', 'The application refuses to start with settings that it does not understand.'],
  instance: ['Whether the application is running now.', 'For your information. Both answers are fine.'],
  database: ['Whether the database is intact, private and not too new.', 'A damaged database can lose data.'],
  backups: ['How old the latest backup is.', 'Without a backup, a mistake or a broken disk is final.'],
  model: ['Whether something answers at the configured model address.', 'Without a model, the AI part of the application cannot answer.'],
  node: ['The version of Node.js.', 'FORGE and its applications run on it.'],
  npm: ['Whether npm works.', 'It installs the packages of a new application.'],
  git: ['Whether Git is installed.', 'Release checks compare with it. The rest works without it.'],
  ollama: ['Whether Ollama answers on this computer.', 'Applications that use a local model need it. Others do not.'],
  'release.git': ['Whether everything is committed to Git.', 'A release should be a state that you can find again.'],
  'release.version': ['Whether package.json has a valid version.', 'People need to know which release they have.'],
  documentation: ['Whether the README, changelog and security notes are there.', 'Others need them to use the release.'],
  secrets: ['Whether files that would be shared contain something like a password or key.', 'What is published once cannot be taken back.'],
  contents: ['Whether databases, logs or local settings would be shared.', 'They can hold private data.'],
  typecheck: ['Whether TypeScript finds mistakes in the code.', 'It catches many errors before anybody runs into them.'],
  tests: ['Whether the project’s own tests pass.', 'They say whether the application still does what it should.'],
  build: ['Whether the project compiles.', 'A release is made from the result.'],
  smoke: ['Whether the application starts and stops, with an empty data folder.', 'Code can compile and still not start.'],
  audit: ['Whether npm knows vulnerabilities in the installed packages.', 'They can put the people who use the application at risk.'],
};
export function checkHelp(id: string, kind: 'doctor' | 'release'): readonly [looks: string, matters: string] | undefined {
  return (kind === 'release' ? CHECKS[`release.${id}`] : undefined) ?? CHECKS[id.replace(/^project\./, '')];
}

const STATUSES: Record<string, readonly [word: string, meaning: string]> = {
  queued: ['Waiting to start', 'It starts when its time comes and a worker is free.'],
  running: ['Working', 'It is being worked on now.'],
  waiting: ['Waiting for a person', 'It goes on when somebody has decided about an approval.'],
  succeeded: ['Done', 'It ended without an error.'],
  failed: ['Failed', 'It ended with an error.'],
  dead: ['Gave up', 'Every attempt failed. It is kept until somebody tries it again.'],
  cancelled: ['Cancelled', 'It was stopped before it was finished.'],
  interrupted: ['Interrupted', 'The application stopped in the middle. Whether it took effect is not known.'],
  pending: ['Needs a decision', 'Nothing happens until a person approves or denies it.'],
  approved: ['Approved', 'A person allowed it. It has not been carried out yet.'],
  denied: ['Refused', 'It was not allowed, so it was not carried out.'],
  expired: ['Expired', 'The time ran out, so it was not carried out.'],
  executing: ['Being carried out', 'A person allowed it, and it is happening now.'],
  executed: ['Approved and done', 'A person allowed it, and it was carried out.'],
  success: ['Succeeded', 'It ended without an error.'],
  failure: ['Failed', 'It ended with an error.'],
};
/** A status that is not known here is shown as the application gave it. */
export const statusWord = (status: string) => STATUSES[status]?.[0] ?? status;
export const statusMeaning = (status: string) => STATUSES[status]?.[1];

const EVENTS: Record<string, string> = {
  'run.created': 'Run started', 'run.finished': 'Run ended', 'run.cancelled': 'Run cancelled', 'tool.invoke': 'Tool used',
  'approval.pending': 'Approval requested', 'approval.approved': 'Approval given', 'approval.denied': 'Approval refused', 'approval.expired': 'Approval expired', 'approval.cancelled': 'Approval no longer needed',
  'approval.executing': 'Approved step begun', 'approval.executed': 'Approved step carried out', 'approval.failed': 'Approved step failed', 'approval.interrupted': 'Approved step interrupted', 'approval.arguments_shown': 'Exact input looked at',
  'auth.user_created': 'Account created', 'auth.user_changed': 'Account changed', 'auth.login_succeeded': 'Signed in', 'auth.login_failed': 'Sign-in failed', 'auth.login_locked': 'Sign-in locked after wrong passwords', 'auth.logout': 'Signed out',
  'auth.sessions_revoked': 'All sessions of an account ended', 'auth.token_created': 'Access token created', 'auth.token_revoked': 'Access token revoked', 'auth.token_rotated': 'Access token replaced', 'audit.pruned': 'Old audit entries removed',
  'agent.run': 'Work on a run', 'agent.reconcile': 'Look for unfinished runs', 'maintenance.backup': 'Daily backup',
};
/** Names that the application's own code invented stay as they are. */
export const eventTitle = (name: string) => EVENTS[name] ?? (name.startsWith('tool:') ? `Use the tool ${name.slice(5)}` : name);
