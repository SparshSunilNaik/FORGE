import { capabilities, packages, type Capability } from '../data.ts';
import { needsOf, usersOf } from '../../../apps/workbench/web/plan.ts';
import { recipe, title, withNeeds, type Recipe } from '../recipe.ts';
import { html, raw, type Html } from './html.ts';

const registry = capabilities as unknown as Parameters<typeof needsOf>[0];
export const needs = (id: string) => [...needsOf(registry, id)];
export const users = (id: string) => [...usersOf(registry, id)];
export const count = (number: number, one: string, many = `${one}s`) => `${number} ${number === 1 ? one : many}`;
export const signOf = (id: string) => raw(`<svg class="sign" viewBox="0 0 100 100" aria-hidden="true">${capabilities.find((item) => item.id === id)!.face}</svg>`);

/** What the explorer says about one capability. */
export function about(item: Capability): Html {
  const direct = item.requires;
  const indirect = needs(item.id).filter((id) => !direct.includes(id) && id !== 'foundation');
  const all = users(item.id);
  const jump = (id: string) => html`<button type="button" data-part="${id}">${title(id)}</button>`;
  return html`
<article class="about" id="part-${item.id}" data-about="${item.id}">
  <header>${signOf(item.id)}<h3>${item.title}</h3></header>
  <p class="plain">${item.guide.plain}</p>
  <dl>
    <div><dt>Needs</dt><dd>${item.id === 'foundation' ? 'Nothing. Everything else rests on it.' : direct.length ? html`${direct.map(jump)}${indirect.length ? html`<span class="also">and through ${direct.length === 1 ? 'it' : 'them'}</span>${indirect.map(jump)}` : ''}` : html`Only the ${jump('foundation')}`}</dd></div>
    <div><dt>Used by</dt><dd>${item.id === 'foundation' ? 'Every other capability' : all.length ? all.map(jump) : 'No other capability'}</dd></div>
    <div><dt>Useful for</dt><dd>${item.guide.usefulFor.join('. ')}.</dd></div>
    <div><dt>Leave it out when</dt><dd>${item.guide.skipWhen}</dd></div>
  </dl>
  <details>
    <summary>Technical details</summary>
    <p>${item.guide.technical}</p>
    <h4>${count(item.packages.length, 'package')} behind it</h4>
    <ul class="mono">${item.packages.map((id) => html`<li>${packages.find((entry) => entry.id === id)!.name}</li>`)}</ul>
    <h4>${count(item.files.length, 'file')} in your project</h4>
    <ul class="mono">${item.files.map((entry) => html`<li>${entry.path}</li>`)}</ul>
  </details>
</article>`;
}

/** The files of a project as a tree. Archives of one folder become one line. */
export function tree(files: Recipe['files']): Html {
  interface Folder { folders: Map<string, Folder>; files: Array<{ name: string; owner: string }> }
  const root: Folder = { folders: new Map(), files: [] };
  for (const { path, owner } of files) {
    const steps = path.split('/');
    const name = steps.pop()!;
    let at = root;
    for (const step of steps) {
      if (!at.folders.has(step)) at.folders.set(step, { folders: new Map(), files: [] });
      at = at.folders.get(step)!;
    }
    at.files.push({ name, owner });
  }
  const show = (folder: Folder, path: string): Html => html`<ul>${[...folder.folders].map(([name, inner]) => {
    const own = `${path}${name}/`;
    if (own === 'vendor/') return html`<li class="forge"><span>vendor/forge/</span> <small>${count(inner.folders.get('forge')!.files.length, 'FORGE package')}, so that it runs without FORGE</small></li>`;
    return html`<li${own === 'src/forge/' ? raw(' class="forge"') : ''}><span>${name}/</span>${own === 'src/forge/' ? html` <small>FORGE maintains this folder</small>` : ''}${show(inner, own)}</li>`;
  })}${folder.files.map(({ name, owner }) => html`<li${owner === 'forge' ? raw(' class="forge"') : ''}><span>${name}</span></li>`)}</ul>`;
  return show(root, '');
}

export function extras(id: string, chosen: readonly string[]): Html {
  const base = recipe(id, [], 'x').capabilities;
  const all = withNeeds([...base, ...chosen]);
  const own = capabilities.filter((item) => base.includes(item.id) || item.id === 'foundation');
  return html`${capabilities.filter((item) => !own.includes(item)).map((item) => {
    const picked = chosen.includes(item.id);
    const by = !picked && all.includes(item.id) ? chosen.find((other) => withNeeds([other]).includes(item.id)) : undefined;
    return html`<label class="extra">
      <input type="checkbox" name="with" value="${item.id}"${picked || by ? raw(' checked') : ''}${by ? raw(' disabled') : ''}>
      ${signOf(item.id)}<span><strong>${item.title}</strong><small>${by ? `Needed by ${title(by)}` : item.guide.plain}</small></span>
    </label>`;
  })}<p class="included-title">Already included</p><ul class="made-of">${own.map((item) => html`<li>${signOf(item.id)}${item.title}</li>`)}</ul>`;
}

/** The answer of the builder, apart from the drawing. */
export function answer(made: Recipe): Html {
  const forge = made.files.filter((entry) => entry.owner === 'forge').length;
  const needsList = [...made.blueprint.guide.needs];
  if (!made.blueprint.capabilities.includes('models') && made.capabilities.includes('models')) needsList.splice(0, needsList.length, 'Ollama, or an endpoint like OpenAI’s, with a model');
  return html`
<div class="made">
  <section><h3>What it needs to run</h3><ul class="plain-list"><li>Node.js 22.18 or newer</li>${needsList.filter((need) => !need.startsWith('Nothing')).map((need) => html`<li>${need}</li>`)}</ul>
  <h3>What it does not include</h3><ul class="plain-list">${made.blueprint.guide.notIncluded.filter((text) => !(text.startsWith('A database') && made.extra.length)).map((text) => html`<li>${text}</li>`)}</ul></section>
  <section class="files"><h3>${made.files.length} files</h3><p>${made.files.length - forge} are yours to change. FORGE keeps ${forge} up to date when you upgrade.</p><div class="tree" tabindex="0" role="region" aria-label="Files of the project">${tree(made.files)}</div></section>
</div>`;
}
