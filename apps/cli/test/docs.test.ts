import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const dir = join(import.meta.dirname, '../../../docs/examples');
for (const file of globSync('*.ts', { cwd: dir })) {
  test(`the documented example ${file} prints what it says`, () => {
    const [, expected] = readFileSync(join(dir, file), 'utf8').replace(/\r\n/g, '\n').split('\n// Output:\n');
    assert.ok(expected, 'it states its output');
    const output = execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', join(dir, file)], { encoding: 'utf8' });
    assert.equal(output.replace(/\r\n/g, '\n'), expected.replace(/^\/\/ ?/gm, ''));
  });
}
