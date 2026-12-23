/// <reference lib="dom" />
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { chromium, type Browser, type Page } from 'playwright-core';

const axe = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');

/** Google Chrome, or nothing when this computer does not have it. CI does, so its absence there is a failure. */
export async function launchChrome(): Promise<Browser | undefined> {
  return chromium.launch({ channel: 'chrome' }).catch((error: Error) => {
    if (process.env['CI']) throw error;
    return undefined;
  });
}

/** No accessibility violations that axe can find, and no scrolling sideways. */
export async function audit(page: Page, name: string): Promise<void> {
  // Colours are only right once nothing fades any more.
  await page.evaluate(() => Promise.all(document.getAnimations().map((item) => item.finished.catch(() => undefined))));
  await page.evaluate(axe);
  const violations = await page.evaluate(async () => {
    const { violations: found } = await (globalThis as any).axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] });
    return found.map((item: any) => `${item.id}: ${item.nodes.map((node: any) => node.target.join(' ')).slice(0, 3).join(', ')}`);
  });
  assert.deepEqual(violations, [], name);
  const wide = await page.evaluate(() => {
    const room = document.documentElement.clientWidth;
    if (document.documentElement.scrollWidth <= room) return [];
    return [...document.querySelectorAll('body *')].filter((node) => node.getBoundingClientRect().right > room).map((node) => `${node.tagName.toLowerCase()}.${node.className} "${node.textContent!.slice(0, 40)}"`).slice(-4);
  });
  assert.deepEqual(wide, [], `${name} scrolls sideways`);
}
