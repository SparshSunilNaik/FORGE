import { existsSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { capabilities, commands, packages, release } from '../data.ts';
import { title } from '../recipe.ts';
import { html, raw } from './html.ts';
import { BASE, file, page, REPO, to } from './layout.ts';
import { markdown, type Heading } from './markdown.ts';
import { signOf, users } from './parts.ts';

const root = join(import.meta.dirname, process.env['ROOT'] ?? '../../..');
export const GROUPS: Array<[title: string, text: string, pages: Array<[slug: string, file: string, title: string, text: string]>]> = [
  ['Getting started', 'From the download to an application that runs.', [
    ['getting-started', 'getting-started.md', 'Getting started', 'Install FORGE, create an application and start it'],
    ['workbench', 'workbench.md', 'The Workbench', 'The local web view, page by page'],
    ['blueprints', 'blueprints.md', 'Blueprints', 'The three applications to start from'],
  ]],
  ['Building with FORGE', 'Change what you got, and add to it.', [
    ['capabilities', 'capabilities.md', 'Capabilities', 'Add and remove parts, and write your own'],
    ['models', 'models.md', 'Models', 'Ollama and endpoints like OpenAI’s'],
    ['data', 'data.md', 'Data, jobs and backups', 'Storage, migrations, queues and copies'],
    ['access', 'access.md', 'Tools, access and approvals', 'Who may do what, and who decides'],
    ['python', 'python.md', 'Python client', 'Use an agent from Python'],
  ]],
  ['Maintaining applications', 'Keep it safe, current and running.', [
    ['upgrades', 'upgrades.md', 'Upgrades', 'Bring an application to a newer version'],
    ['security', 'security.md', 'Security', 'What FORGE defends against, and what it does not'],
    ['troubleshooting', 'troubleshooting.md', 'Troubleshooting', 'What a message means and what to do'],
  ]],
  ['Reference', 'Every command, type and decision.', [
    ['cli', 'cli.md', 'Command line', `All ${commands.length} commands with their options`],
    ['sdk', 'sdk.md', 'SDK', 'What every package exports'],
    ['architecture', 'architecture.md', 'Architecture', 'How the parts of the repository fit together'],
    ['progress', 'PROGRESS.md', 'What was verified', 'The record of tests, decisions and gaps'],
    ['releasing', 'releasing.md', 'Releasing FORGE', 'For the people who maintain it'],
  ]],
];
const all = GROUPS.flatMap(([group, , pages]) => pages.map(([slug, source, name, text]) => ({ group, slug, source, name, text })));

/** A link of a document, as a link of this website. What has no page here leads to the repository. */
const linkFrom = (source: string) => (target: string): string => {
  if (/^(https?:|mailto:|#)/.test(target)) return target;
  const [path, hash] = target.split('#') as [string, string | undefined];
  const full = posix.normalize(posix.join('docs', posix.dirname(source), path));
  if (!existsSync(join(root, full))) throw new Error(`docs/${source} links to ${full}, which does not exist`);
  const own = all.find((item) => `docs/${item.source}` === full);
  if (/\.(png|svg|webp)$/.test(full)) return to(`docs-images/${posix.basename(full)}`);
  if (full === 'docs/README.md') return to('docs/');
  return `${own ? to(`docs/${own.slug}/`) : full.endsWith('/') || !/\.\w+$/.test(full) && !/LICENSE|NOTICE/.test(full) ? `${REPO}/tree/main/${full}` : file(full)}${hash ? `#${hash}` : ''}`;
};

const side = (current: string) => {
  const list = html`${GROUPS.map(([group, , pages]) => html`<h2>${group}</h2>${pages.map(([slug, , name]) => html`<a href="${to(`docs/${slug}/`)}"${slug === current ? raw(' aria-current="page"') : ''}>${name}</a>`)}`)}<h2>Look up</h2><a href="${to('reference/')}">Capabilities and packages</a>`;
  return html`<nav class="side" aria-label="Documentation"><div class="on-wide">${list}</div><details class="on-narrow"><summary>All pages</summary>${list}</details></nav>`;
};
const searchBox = html`<div class="search"><label for="search">Search the documentation</label><input id="search" type="search" placeholder="For example: approval, backup, port" data-index="${to('search.json')}" autocomplete="off"><div id="found" role="status"></div></div>`;

export const index: Array<{ page: string; title: string; text: string; url: string }> = [];

export function docPages(): Array<[path: string, html: string]> {
  const made = all.map((item): [string, string] => {
    const text = readFileSync(join(root, 'docs', item.source), 'utf8');
    const { html: body, headings, plain } = markdown(text, linkFrom(item.source));
    for (const part of plain) index.push({ page: item.name, title: part.heading.level === 1 ? item.name : part.heading.text, text: part.text.trim().slice(0, 700), url: `${BASE}docs/${item.slug}/${part.heading.level === 1 ? '' : `#${part.heading.id}`}` });
    const inside = headings.filter((heading: Heading) => heading.level === 2);
    return [`docs/${item.slug}/`, page({
      title: `${item.name} | FORGE`, description: `${item.text}. Documentation of FORGE.`, path: `docs/${item.slug}/`, script: 'docs', tone: 'light doc',
      body: html`<div class="doc-frame">${side(item.slug)}<article class="prose">${raw(body)}<p class="source"><a href="${file(`docs/${item.source}`)}">This page on GitHub</a></p></article>${inside.length > 2 ? html`<nav class="toc" aria-label="On this page"><h2>On this page</h2>${inside.map((heading) => html`<a href="#${heading.id}">${heading.text}</a>`)}</nav>` : ''}</div>`,
    })];
  });
  made.unshift(['docs/', page({
    title: 'Documentation | FORGE', description: 'How to install FORGE, build with it and maintain the applications that you made.', path: 'docs/', script: 'docs', tone: 'light doc',
    body: html`<div class="doc-home"><h1>Documentation</h1>${searchBox}<div class="groups">${GROUPS.map(([group, text, pages]) => html`<section><h2>${group}</h2><p>${text}</p><ul>${pages.map(([slug, , name, about]) => html`<li><a href="${to(`docs/${slug}/`)}"><strong>${name}</strong><span>${about}</span></a></li>`)}${group === 'Reference' ? html`<li><a href="${to('reference/')}"><strong>Capabilities and packages</strong><span>Look up all ${capabilities.length} and ${packages.length}</span></a></li>` : ''}</ul></section>`)}</div></div>`,
  })]);
  return made;
}

export function referencePage(): string {
  const words = (...parts: string[]) => parts.join(' ').toLowerCase();
  return page({
    title: 'Capabilities and packages | FORGE', description: `All ${capabilities.length} capabilities and ${packages.length} packages of FORGE ${release.version}, with their needs, settings, files and exports.`, path: 'reference/', script: 'docs', tone: 'light doc',
    body: html`<div class="reference">
<header><h1>Capabilities and packages</h1><p>Made from the published version ${release.version}. A capability is what you choose for a project, and there are ${capabilities.length}. The ${packages.length} packages are the code behind them.</p>
<div class="search"><label for="filter">Look up</label><input id="filter" type="search" placeholder="For example: sqlite, token, retry" autocomplete="off"><p id="none" role="status"></p></div></header>
<section aria-labelledby="capabilities"><h2 id="capabilities">Capabilities</h2>
${capabilities.map((item) => html`<article id="${item.id}" data-entry="${words(item.id, item.title, item.description, item.guide.plain, item.guide.technical, ...item.guide.usefulFor, ...item.packages, ...item.settings.map((entry) => entry.path))}">
  <header>${signOf(item.id)}<h3><a href="#${item.id}">${item.title}</a></h3><code>${item.id}</code></header>
  <p>${item.guide.plain} ${item.guide.technical}</p>
  <dl><div><dt>Needs</dt><dd>${item.requires.length ? item.requires.map((id, i) => html`${i ? ', ' : ''}<a href="#${id}">${title(id)}</a>`) : item.id === 'foundation' ? 'Nothing' : html`<a href="#foundation">Foundation</a>`}</dd></div>
  <div><dt>Used by</dt><dd>${item.id === 'foundation' ? 'Every capability' : users(item.id).length ? users(item.id).map((id, i) => html`${i ? ', ' : ''}<a href="#${id}">${title(id)}</a>`) : 'No other capability'}</dd></div>
  <div><dt>Included in</dt><dd>${item.blueprints.length ? item.blueprints.map((id) => ({ 'agent-harness': 'AI agent', 'local-ai-web': 'Local AI assistant', 'minimal-service': 'Backend service' })[id]).join(', ') : 'No blueprint. Add it yourself'}</dd></div></dl>
  <details><summary>Settings, files and packages</summary>
    ${item.settings.length ? html`<div class="wide" tabindex="0" role="region" aria-label="Settings of ${item.title}"><table><thead><tr><th scope="col">Setting</th><th scope="col">Allowed</th><th scope="col">Default</th></tr></thead><tbody>${item.settings.map((entry) => html`<tr><td><code>${entry.path}</code>${entry.description ? html`<br>${entry.description}` : ''}</td><td>${entry.allowed}</td><td><code>${entry.default === undefined || entry.default === null ? 'none' : JSON.stringify(entry.default)}</code></td></tr>`)}</tbody></table></div>` : html`<p>It has no settings.</p>`}
    <p>Files: ${item.files.map((entry, i) => html`${i ? ', ' : ''}<code>${entry.path}</code>`)}</p>
    <p>Packages: ${item.packages.map((id, i) => html`${i ? ', ' : ''}<a href="#package-${id}"><code>${id}</code></a>`)}</p>
    ${item.id === 'foundation' ? '' : html`<div class="code"><pre tabindex="0" aria-label="Command that adds ${item.title}"><code>forge add ${item.id}</code></pre><button type="button" class="copy" data-copy>Copy<span class="hidden"> command</span></button></div>`}
  </details></article>`)}
</section>
<section aria-labelledby="packages"><h2 id="packages">Packages</h2><p>${packages.filter((item) => item.shipped).length} of ${packages.length} can be part of an application. The project engine works only inside the <code>forge</code> command.</p>
${packages.map((item) => html`<article id="package-${item.id}" data-entry="${words(item.name, item.description, ...item.external, ...item.exports.map((entry) => entry.name))}">
  <header><h3><a href="#package-${item.id}">${item.name}</a></h3></header><p>${item.description}${item.shipped ? '' : ' Only inside the forge command.'}</p>
  <dl><div><dt>Uses</dt><dd>${item.requires.length ? item.requires.map((id, i) => html`${i ? ', ' : ''}<a href="#package-${id}"><code>${id}</code></a>`) : 'No other FORGE package'}</dd></div><div><dt>From others</dt><dd>${item.external.length ? item.external.map((id, i) => html`${i ? ', ' : ''}<code>${id}</code>`) : 'Nothing'}</dd></div></dl>
  <details><summary>${item.exports.length} exports</summary><ul class="exports">${item.exports.map((entry) => html`<li><code>${entry.name}</code>${entry.purpose ? ` ${entry.purpose}` : ''}</li>`)}</ul></details></article>`)}
</section></div>`,
  });
}

export const missingPage = () => page({
  title: 'Page not found | FORGE', description: 'This address has no page.', path: '404.html', script: 'docs', tone: 'missing', index: false,
  body: html`<section class="lost"><h1>Nothing was forged here.</h1><p>The address has no page. It may have moved, or it was mistyped.</p><p class="actions"><a class="button" href="${to()}">To the start page</a><a class="button quiet" href="${to('docs/')}">To the documentation</a></p></section>`,
});
