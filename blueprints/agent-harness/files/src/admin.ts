import { AuditLog } from '@forge-foundation/audit';
import { AuthService } from '@forge-foundation/auth';
import { ForgeError, errorMessage, isForgeError } from '@forge-foundation/core';
import { openDatabase, migrate } from '@forge-foundation/storage';
import { createInterface } from 'node:readline';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import { describeApp, loadSettings, migrationSets } from './forge/index.ts';
import { policy } from './policy.ts';

const HELP = `Manage accounts. Works whether or not the application is running.

  npm run admin -- users
  npm run admin -- create-user <name> --role <role> [--role <role>]
  npm run admin -- set-roles <name> --role <role>
  npm run admin -- set-password <name>
  npm run admin -- disable-user <name>
  npm run admin -- enable-user <name>
  npm run admin -- tokens
  npm run admin -- create-token <name> --role <role> [--scope <permission>] [--days <n>]
  npm run admin -- revoke-token <id>

Passwords are asked for, or read from standard input. Roles are in src/policy.ts.
`;

/** Without echo on a terminal, and from standard input in scripts. Never from arguments, which others can see. */
async function readPassword(): Promise<string> {
  const { stdin, stderr } = process;
  if (!stdin.isTTY) {
    for await (const line of createInterface({ input: stdin })) return line;
    throw new ForgeError('PASSWORD_MISSING', 'No password was given on standard input.', { category: 'validation' });
  }
  stderr.write('New password: ');
  stdin.setRawMode(true);
  let typed = '';
  try {
    for await (const chunk of stdin.setEncoding('utf8') as unknown as AsyncIterable<string>) {
      for (const char of chunk) {
        if (char === '\r' || char === '\n') return typed;
        if (char === '\u0003') throw new ForgeError('CANCELLED', 'Cancelled.', { category: 'cancelled' });
        typed = char === '\u007f' || char === '\b' ? typed.slice(0, -1) : typed + char;
      }
    }
    return typed;
  } finally {
    stdin.setRawMode(false);
    stderr.write('\n');
  }
}

async function main(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv, allowPositionals: true,
    options: { role: { type: 'string', multiple: true, default: [] }, scope: { type: 'string', multiple: true, default: [] }, days: { type: 'string' }, help: { type: 'boolean', short: 'h', default: false } },
  });
  const [command, name] = positionals;
  if (!command || values.help) return void process.stdout.write(HELP);
  const { database } = describeApp(loadSettings().value);
  mkdirSync(dirname(database), { recursive: true, mode: 0o700 });
  const db = openDatabase({ path: database });
  try {
    migrate(db, migrationSets);
    const auth = new AuthService({ db, policy });
    const audit = new AuditLog({ db });
    auth.events.on('auth', ({ payload }) => {
      audit.record({
        actor: { id: 'system:admin-command', kind: 'system' }, action: payload.type, outcome: 'success',
        ...(payload.principalId ? { resource: { type: 'user', id: payload.principalId } } : payload.tokenId ? { resource: { type: 'token', id: payload.tokenId } } : {}),
      });
    });
    const need = () => {
      if (!name) throw new ForgeError('ARGUMENT_MISSING', `"${command}" needs a name.`, { category: 'validation' });
      return name;
    };
    const roles = () => {
      if (values.role.length === 0) throw new ForgeError('ARGUMENT_MISSING', 'Name at least one --role.', { category: 'validation' });
      return values.role;
    };
    const user = async () => {
      const found = (await auth.listUsers()).find((item) => item.username.toLowerCase() === need().toLowerCase());
      if (!found) throw new ForgeError('USER_NOT_FOUND', `There is no user "${name}".`, { category: 'not_found' });
      return found.id;
    };
    const print = (text: string) => void process.stdout.write(`${text}\n`);
    switch (command) {
      case 'users':
        for (const item of await auth.listUsers()) print(`${item.username}\t${item.roles.join(', ')}${item.disabled ? '\tdisabled' : ''}`);
        break;
      case 'create-user': {
        const input = { username: need(), roles: roles() };
        await auth.createUser({ ...input, password: await readPassword() });
        print(`Created ${name}.`);
        break;
      }
      case 'set-roles':
        await auth.updateUser(await user(), { roles: roles() });
        print(`Changed the roles of ${name} and ended their sessions.`);
        break;
      case 'set-password':
        await auth.updateUser(await user(), { password: await readPassword() });
        print(`Changed the password of ${name} and ended their sessions.`);
        break;
      case 'disable-user':
      case 'enable-user':
        await auth.updateUser(await user(), { disabled: command === 'disable-user' });
        print(`${command === 'disable-user' ? 'Disabled' : 'Enabled'} ${name}.`);
        break;
      case 'tokens':
        for (const token of await auth.listTokens()) print(`${token.id}\t${token.name}\t${token.roles.join(', ')}\t${token.revoked ? 'revoked' : (token.expiresAt ?? 'does not expire')}`);
        break;
      case 'create-token': {
        const days = values.days === undefined ? 90 : Number(values.days);
        const { token, info } = await auth.createToken({ name: need(), roles: roles(), ttlMs: days * 86_400_000, ...(values.scope.length ? { scope: values.scope } : {}) });
        process.stderr.write(`This is shown once. It expires at ${info.expiresAt}.\n`);
        print(token.reveal());
        break;
      }
      case 'revoke-token':
        await auth.revokeToken(need());
        print(`Revoked ${name}.`);
        break;
      default:
        throw new ForgeError('COMMAND_UNKNOWN', `There is no command "${command}".`, { category: 'validation', hint: 'Run "npm run admin" to see them.' });
    }
  } finally {
    db.close();
  }
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`${errorMessage(error)}\n${isForgeError(error) && error.hint ? `${error.hint}\n` : ''}`);
  process.exitCode = 1;
}
