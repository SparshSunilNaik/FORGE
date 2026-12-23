import { blueprints, capabilities, packages, release } from '../data.ts';
import { recipe, title } from '../recipe.ts';
import { html, raw } from './html.ts';
import { code, file, page, RELEASE, REPO, to } from './layout.ts';
import { about, answer, count, extras, signOf } from './parts.ts';

const shipped = packages.filter((item) => item.shipped).length;
const day = new Date(release.date).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

const still = (id: string, alt: string) => html`<img class="fallback" src="${to(`stills/${id}.webp`)}" alt="${alt}" loading="lazy" width="1400" height="1200">`;
const tabs = (name: string, label: string, entries: Array<[id: string, title: string]>) => html`<div class="tabs" role="tablist" aria-label="${label}">${entries.map(([id, text], i) => html`<button type="button" role="tab" id="tab-${name}-${id}" aria-controls="${name}-${id}" aria-selected="${String(i === 0)}"${i ? raw(' tabindex="-1"') : ''}>${text}</button>`)}</div>`;

const hero = html`
<section class="hero" id="top">
  <h1><span class="ask">Great systems aren’t built from scratch.</span> <span class="reply">They’re forged.</span></h1>
  <div class="stage" id="hero-stage">${still('agent-harness', 'An AI agent made of ten machined blocks on a foundation, taken apart so that each block hovers over the blocks that it needs')}</div>
  <div class="lead">
    <p>A modular engineering foundation for building AI applications, autonomous agents and dependable backend services, without rebuilding the infrastructure every time.</p>
    <p class="actions"><a class="button" href="#start">Get started</a><a class="button quiet" href="${REPO}">View on GitHub</a></p>
    <p class="fine"><a href="${RELEASE}">Version ${release.version}</a>, released ${day}. Free and open source.</p>
  </div>
</section>`;

const architecture = html`
<section class="explorer" id="architecture" aria-labelledby="architecture-title">
  <header class="intro">
    <h2 id="architecture-title">Take it apart</h2>
    <p>Every block is a capability from FORGE’s own registry, and it stands on exactly the blocks that it needs. Choose one to see what it does, what it rests on and what would fall without it.</p>
  </header>
  <div class="bench">
    <div class="controls">
      <fieldset class="switch"><legend class="hidden">Show the parts of</legend>
        <label><input type="radio" name="show" value="all" checked><span>All ${capabilities.length}</span></label>
        ${blueprints.map((item) => html`<label><input type="radio" name="show" value="${item.id}"><span>${item.title}</span></label>`)}
      </fieldset>
      <button type="button" class="button quiet" id="assemble" aria-pressed="false">Put together</button>
    </div>
    <div class="stage" id="explorer-stage">${still('all', `All ${capabilities.length} capabilities of FORGE as blocks, each above the blocks that it needs`)}</div>
    <p class="hint">Drag to turn it.<span> Double-click to turn it back.</span></p>
    <div class="picker" id="picker" role="group" aria-label="Capabilities">${capabilities.map((item) => html`<button type="button" data-part="${item.id}">${signOf(item.id)}<span>${item.title}</span></button>`)}</div>
  </div>
  <div class="panel" id="panel" aria-live="polite">${capabilities.map(about)}</div>
  <aside class="difference">
    <p><strong>${capabilities.length} capabilities</strong> are what you choose: a feature with its settings, its files in your project and its rules.</p>
    <p><strong>${packages.length} packages</strong> are the code behind them. ${shipped} can be part of an application, and one, the project engine, works only inside the <code>forge</code> command.</p>
    <p><a href="${to('reference/')}">Look up every capability and package</a></p>
  </aside>
</section>`;

const kinds: Record<string, { result: string; alt: string; apps: string; line: string }> = {
  'agent-harness': { result: 'agent', line: 'It works. You decide.', alt: 'The console of a generated agent: a run has stopped and waits for a person to allow or refuse writing a file', apps: 'Document work, step-by-step research, your own agent with your own tools' },
  'local-ai-web': { result: 'assistant', line: 'A conversation that stays home.', alt: 'The page of a generated assistant with a conversation, answered by a model on the same computer', apps: 'Writing, questions, trying out local models' },
  'minimal-service': { result: 'service', line: 'Small, and complete.', alt: '', apps: 'An API for another application, an internal service, a clean start' },
};
const catalogue = html`
<section class="catalogue" id="blueprints" aria-labelledby="blueprints-title">
  <header class="intro"><h2 id="blueprints-title">Three ways to begin</h2><p>A blueprint is a working application, with its tests, that you make your own. Each one is ordinary TypeScript in your folder and runs without FORGE.</p></header>
  ${blueprints.map((item) => {
    const kind = kinds[item.id]!;
    return html`
  <article class="kind ${kind.result}" aria-labelledby="kind-${item.id}">
    <div class="kind-text">
      <h3 id="kind-${item.id}">${item.title}</h3>
      <p class="line">${kind.line}</p>
      <p>${item.guide.plain}</p>
      <dl>
        <div><dt>For you if</dt><dd>${item.guide.forWhom}</dd></div>
        <div><dt>Good for</dt><dd>${kind.apps}</dd></div>
        <div><dt>It needs</dt><dd>${item.guide.needs.join('. ')}.</dd></div>
        <div><dt>It is made of</dt><dd><ul class="made-of"><li>${signOf('foundation')}Foundation</li>${item.capabilities.map((id) => html`<li>${signOf(id)}${title(id)}</li>`)}</ul></dd></div>
      </dl>
      ${item.id === 'local-ai-web' ? html`<p class="defect"><strong>A known defect in ${release.version}.</strong> The page opens with an error and an empty menu of models, until you send a first message. To correct it, add the line <code>let session;</code> to <code>public/app.js</code> of your project, next to the other <code>let</code> lines.</p>` : ''}
      ${code(`forge create ${kind.result === 'agent' ? 'my-agent' : kind.result === 'assistant' ? 'my-assistant' : 'my-service'} --blueprint ${item.id}`, `command that creates the ${item.title}`)}
    </div>
    <div class="kind-view">
      <img class="render" src="${to(`stills/${item.id}.webp`)}" alt="The ${item.title} as ${count(item.capabilities.length + 1, 'block')}: ${['Foundation', ...item.capabilities.map(title)].join(', ')}" loading="lazy" width="1400" height="1200">
      ${kind.alt ? html`<figure class="result"><img src="${to(`shots/${kind.result}.webp`)}" alt="${kind.alt}" loading="lazy" width="1680" height="${kind.result === 'agent' ? 806 : 1050}"><figcaption>${kind.result === 'agent' ? 'What you get: its console, with a run that waits for a decision. Demonstration data.' : 'What you get: its page, with a local model. Demonstration data.'}</figcaption></figure>` : html`<figure class="result terminal"><pre tabindex="0" aria-label="Output of a running service"><code>__SERVICE__</code></pre><figcaption>What you get: its health check, asked with curl.</figcaption></figure>`}
    </div>
  </article>`;
  })}
</section>`;

const first = recipe('agent-harness', [], 'my-agent');
const builder = html`
<section class="builder" id="builder" aria-labelledby="builder-title">
  <header class="intro stack"><h2 id="builder-title">What will you forge?</h2><p>Put an application together and take the command with you. This page only plans: nothing is created until you run the command on your own computer.</p></header>
  <form id="plan" autocomplete="off">
    <fieldset class="start-from"><legend>Start from</legend>${blueprints.map((item, i) => html`<label><input type="radio" name="blueprint" value="${item.id}"${i ? '' : raw(' checked')}><span><strong>${item.title}</strong><small>${item.description}</small></span></label>`)}</fieldset>
    <label class="field"><span>Name of the project</span><input id="project-name" name="name" value="my-agent" maxlength="63" spellcheck="false" autocapitalize="none" aria-describedby="name-help"><small id="name-help">Small letters, digits and hyphens. It becomes the name of the folder.</small></label>
    <fieldset class="extras"><legend>Add capabilities</legend><div id="extras">${extras('agent-harness', [])}</div></fieldset>
  </form>
  <div class="outcome">
    <div class="stage" id="builder-stage">${still('agent-harness', 'The blocks of the application that you put together')}</div>
    <p id="summary" role="status"><strong>AI agent</strong> with ${count(first.capabilities.length, 'capability', 'capabilities')} on the foundation</p>
    ${code(first.command, 'command', { id: 'command' })}
    <div id="answer">${answer(first)}</div>
  </div>
</section>`;

export const SCREENS: Array<[id: string, title: string, text: string]> = [
  ['overview', 'Overview', 'What you have, what waits for you, and the parts of an application at a glance.'],
  ['create', 'Create', 'Four steps from an idea to a running project, with a preview of every file before anything is written.'],
  ['projects', 'Projects', 'Every application that you made or added, with the versions of its parts.'],
  ['blueprints', 'Blueprints', 'What each blueprint builds, whom it suits and what it leaves out.'],
  ['capabilities', 'Capabilities', 'The same assembly as on this page, for your own choice of parts.'],
  ['operations', 'Operations', 'Runs, approvals, jobs and the audit log of an agent, read from the running application.'],
  ['doctor', 'Doctor', 'What is wrong with this computer or a project, and what to do about it.'],
  ['release', 'Release readiness', 'Types, tests, secrets and packages, checked before you hand an application on.'],
];
const workbench = html`
<section class="workbench" id="workbench" aria-labelledby="workbench-title">
  <header class="intro"><h2 id="workbench-title">The Workbench</h2><p>All of this, on your own computer. <code>forge workbench</code> opens a local page that creates applications, explains their parts and checks them. It listens on your computer only.</p></header>
  <div class="screens">
    ${tabs('screen', 'Pages of the Workbench', SCREENS.map(([id, name]) => [id, name]))}
    ${SCREENS.map(([id, name, text], i) => html`<div role="tabpanel" id="screen-${id}" aria-labelledby="tab-screen-${id}"${i ? raw(' hidden') : ''}><figure><img src="${to(`shots/${id}.webp`)}" alt="The Workbench of FORGE ${release.version}: ${name}" width="1440" height="900" loading="lazy"><figcaption>${text}</figcaption></figure></div>`)}
  </div>
  <p class="fine">Pictures of version ${release.version}, with projects made for this page. The folder names are examples.</p>
</section>`;

const INFRA = ['storage', 'permissions', 'approvals', 'audit', 'jobs', 'backup'];
const why = html`
<section class="why light" id="why" aria-labelledby="why-title">
  <header class="intro"><h2 id="why-title">The idea is yours. The plumbing is always the same.</h2></header>
  <div class="essay">
    <p>An agent needs a place for its data, a rule for what it may touch, a person who can stop it, a queue that survives a crash and a record of what happened. So does the next one. And each time these parts are written again, a little differently, with the same mistakes.</p>
    <p>FORGE has them once, with their tests, and puts a copy into every application you make. Not a service that you depend on, and not a framework that you live inside: ordinary files in your folder, with a tool that can bring them up to date later.</p>
  </div>
  <div class="compare">
    <figure><div class="apps before" aria-hidden="true">${[0, 1, 2].map((app) => html`<div><b>Your idea</b>${INFRA.map((id, i) => html`<i style="--r:${String(((app * 7 + i * 5) % 9) - 4)}deg;--h:${String(1 + ((app * 3 + i * 2) % 4) * 0.22)}">${signOf(id)}</i>`)}</div>`)}</div><figcaption><strong>From scratch.</strong> Three applications, three storage layers, three ideas of a permission. A fix in one stays there.</figcaption></figure>
    <figure><div class="apps after" aria-hidden="true">${[0, 1, 2].map(() => html`<div><b>Your idea</b>${INFRA.map((id) => html`<i>${signOf(id)}</i>`)}</div>`)}</div><figcaption><strong>With FORGE.</strong> Three applications, each with its own copy of the same tested parts. <code>forge upgrade</code> brings a fix to each, and leaves your code alone.</figcaption></figure>
  </div>
</section>`;

const start = html`
<section class="start light" id="start" aria-labelledby="start-title">
  <header class="intro"><h2 id="start-title">From nothing to a running agent</h2><p>You need Node.js 22.18 or newer. FORGE is not on npm: it comes from its GitHub release.</p></header>
  <ol class="steps">
    <li><h3>Install the command</h3>
      ${tabs('install', 'Ways to install', [['gh', 'GitHub CLI'], ['curl', 'Direct download'], ['source', 'From source']])}
      <div role="tabpanel" id="install-gh" aria-labelledby="tab-install-gh">${code(`gh release download ${release.tag} -R SparshSunilNaik/FORGE\nnpm install -g ./${release.archive}`, 'commands for the GitHub CLI')}</div>
      <div role="tabpanel" id="install-curl" aria-labelledby="tab-install-curl" hidden>${code(`curl -fLO ${REPO}/releases/download/${release.tag}/${release.archive}\ncurl -fLO ${REPO}/releases/download/${release.tag}/${release.archive}.sha256\nshasum -a 256 -c ${release.archive}.sha256\nnpm install -g ./${release.archive}`, 'commands for a direct download')}<p class="fine">The third line compares the archive with its published checksum. On Linux it is <code>sha256sum -c</code> with the same file.</p></div>
      <div role="tabpanel" id="install-source" aria-labelledby="tab-install-source" hidden>${code(`git clone ${REPO}.git\ncd FORGE\nnpm ci\nnpm run build\nnpm install -g ./build/forge-foundation-cli-*.tgz`, 'commands to build it from source')}</div>
    </li>
    <li><h3>Create an application</h3>${code('forge create my-agent --blueprint agent-harness', 'command that creates an agent')}<p>Or do it in the browser, step by step:</p>${code('forge workbench', 'command that opens the Workbench')}</li>
    <li><h3>Follow what it prints</h3><p>The command ends with the next steps for your application: its first account, its model and how to start it. <a href="${to('docs/getting-started/')}">Getting started</a> goes on from here.</p></li>
  </ol>
  <div class="note">
    <p><strong>The archive and the license.</strong> Version ${release.version} was packed before FORGE took the Apache License 2.0, so its archive has no license text inside. The repository carries it from revision 1.0.1 on. If that matters to you, build from source.</p>
    <p class="mono small">${release.archive}, ${Math.round(release.bytes / 1000)} kB<br>SHA-256 ${release.sha256}</p>
    <p><a href="${RELEASE}">Release ${release.version} on GitHub</a></p>
  </div>
</section>`;

const proof: Array<[string, string, string]> = [
  ['Test suite', '230 passed', 'Packages, project engine, command line and Workbench'],
  ['Python client', '8 passed', 'With Python 3.10, 3.14 and 3.15'],
  ['Tests with a real model', '11 passed', 'Ollama with qwen3:4b, on the same computer'],
  ['Reference agent', '18 of 18 steps', 'Crashes, damage and recovery. Once with the real model, once with a scripted one'],
  ['Packed command', 'passed', 'Installed from its archive into an empty folder, where it created and ran every blueprint'],
  ['Upgrade of a changed project', 'passed', 'Between two packed versions. The changes of the owner stayed'],
  ['Tests inside a new agent', '23 passed', 'They come with the application and are yours'],
  ['Known vulnerabilities', '0', 'npm audit, on the day of the release'],
];
const evidence = html`
<section class="evidence light" id="evidence" aria-labelledby="evidence-title">
  <header class="intro stack"><h2 id="evidence-title">What was checked, and what was not</h2><p>All of this ran for version ${release.version} on one computer: macOS on Apple silicon, Node.js 26. Some checks cover the same code, so there is no grand total.</p></header>
  <div class="wide"><table class="proof"><thead><tr><th scope="col">Check</th><th scope="col">Result</th><th scope="col">What it means</th></tr></thead><tbody>${proof.map(([name, result, text]) => html`<tr><th scope="row">${name}</th><td class="result-cell">${result}</td><td>${text}</td></tr>`)}</tbody></table></div>
  <div class="open-points">
    <div><h3>Not verified for ${release.version}</h3><p>Linux, Windows, and Node.js 22 and 24. They last passed in CI for <a href="${REPO}/commit/27105bd4f1ce3f72d6237375e642c313145101a4">an earlier commit</a>, before the changes of this version. That run, number 51280292600, says nothing about them, and GitHub does not show it while Actions are switched off.</p></div>
    <div><h3>No human security review</h3><p>Three reviews were made by AI models. They found 28 problems, and all were fixed. No independent person has examined FORGE. <a href="${file('docs/evidence/security-review.md')}">Read the findings</a></p></div>
    <div><h3>Not tried at all</h3><p>Hosted model services, MCP servers over HTTP in real use, and power loss. <a href="${to('docs/progress/')}">The full record</a></p></div>
  </div>
</section>`;

const limits = html`
<section class="limits" id="security" aria-labelledby="security-title">
  <header class="intro stack"><h2 id="security-title">Know where it ends</h2><p>FORGE decides what an agent may ask for. It does not contain code that you do not trust.</p></header>
  <div class="two">
    <div><h3>What it does</h3><ul>
      <li><strong>Checks every tool call</strong> against the rights of the person the agent works for.</li>
      <li><strong>Waits for a person</strong> before risky steps. An approval holds for one exact operation, once.</li>
      <li><strong>Survives crashes.</strong> Jobs continue, and a tool call that was interrupted is marked as unknown, not repeated.</li>
      <li><strong>Keeps a record</strong> of who did what, with common kinds of secrets removed.</li>
      <li><strong>Stays local.</strong> It listens on your computer only, uses no cookies and never downloads a model.</li>
    </ul></div>
    <div><h3>What it does not do</h3><ul>
      <li><strong>No sandbox.</strong> Tools, your own code and local MCP servers run with all rights of your user account.</li>
      <li><strong>No encryption of data.</strong> Databases and backups are plain files. Use the encryption of your disk.</li>
      <li><strong>SQLite on one computer.</strong> No PostgreSQL, no cluster.</li>
      <li><strong>Ollama is the only provider tested live.</strong> Endpoints like OpenAI’s were tested against scripted servers.</li>
      <li><strong>Applications made with 0.9</strong> need changes to how people sign in. <code>forge doctor</code> warns about it.</li>
    </ul></div>
  </div>
  <p><a href="${to('docs/security/')}">Every defence, and every gap that we know</a></p>
</section>`;

const contribute = html`
<section class="contribute" id="contribute" aria-labelledby="contribute-title">
  <header class="intro"><h2 id="contribute-title">Open source. Look inside.</h2><p>FORGE is free under the Apache License 2.0: use it, change it and build products on it, under the terms of the license. Your application stays yours, with any license you like. Keep the license and notice files that come with FORGE’s parts.</p></header>
  <div class="work">
    <div>${code(`git clone ${REPO}.git\ncd FORGE\nnpm ci\nnpm run build\nnpm run typecheck\nnpm run check\nnpm test`, 'commands to set up and test FORGE')}<p class="fine">Remote checks are switched off, so run these on your computer and put the result into the pull request.</p></div>
    <dl class="folders">
      <div><dt>packages/</dt><dd>The libraries</dd></div><div><dt>capabilities/</dt><dd>What each capability adds to a project</dd></div><div><dt>blueprints/</dt><dd>The three applications</dd></div><div><dt>apps/</dt><dd>The command line and the Workbench</dd></div><div><dt>python/</dt><dd>A client for agents</dd></div><div><dt>website/</dt><dd>This page</dd></div>
    </dl>
    <p class="links"><a href="${file('CONTRIBUTING.md')}">Contributing</a><a href="${to('docs/architecture/')}">Architecture</a><a href="${REPO}/issues">Issues</a><a href="${file('SECURITY.md')}">Report a security problem</a></p>
  </div>
  <p class="fine">FORGE is in maintenance: defects and security problems get fixed, and no features are planned.</p>
</section>`;

export const startPage = () => page({
  title: 'FORGE: build the foundation once', path: '', script: 'start', tone: 'landing',
  description: 'A modular engineering foundation for building AI applications, agents, harnesses and backend services. Local-first, open source under Apache 2.0.',
  body: [hero, architecture, catalogue, builder, workbench, why, start, evidence, limits, contribute],
});
