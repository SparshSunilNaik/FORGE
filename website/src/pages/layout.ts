import { release } from '../data.ts';
import { command, html, raw, type Html, type Part } from './html.ts';

export const SITE = 'https://sparshsunilnaik.github.io';
export const BASE = process.env['BASE'] ?? '/FORGE/';
export const REPO = 'https://github.com/SparshSunilNaik/FORGE';
export const RELEASE = `${REPO}/releases/tag/${release.tag}`;
export const file = (path: string) => `${REPO}/blob/main/${path}`;
export const to = (path = '') => BASE + path;

/** Names of the built files, with a hash of their contents. Set by the build. */
export const built: { css: string; scripts: Record<string, string>; fonts: string[] } = { css: '', scripts: {}, fonts: [] };

export const wordmark = raw('<svg class="wordmark" viewBox="0 0 91 20" role="img" aria-label="FORGE"><path d="M4 0h11v5H5v3h8v5H5v7H0V4z"/><path fill-rule="evenodd" d="M22 0h8l4 4v12l-4 4h-8l-4-4V4zm2 5-1 1v8l1 1h4l1-1V6l-1-1z"/><path class="hearth" d="m24 5-1 1v8l1 1h4l1-1V6l-1-1z"/><path fill-rule="evenodd" d="M37 0h12l4 4v5l-2.500 2.500L53 14v6h-5v-5l-2-2h-4v7h-5zm5 5v3h5l1-1V6l-1-1z"/><path d="M60 0h8l4 4v2h-5V5h-5l-1 1v8l1 1h5v-2h-3V9h8v7l-4 4h-8l-4-4V4z"/><path d="M75 0h16v5H80v3h9v4h-9v3h11v5H75z"/></svg>');
export const sign = (face: string) => raw(`<svg class="sign" viewBox="0 0 100 100" aria-hidden="true">${face}</svg>`);

/** A command or a small program that can be copied. */
export const code = (text: string, label: string, options: { prompt?: boolean; id?: string } = {}): Html => html`
<div class="code"${options.id ? raw(` id="${options.id}"`) : ''}>
  <pre tabindex="0" aria-label="${label}"><code${options.prompt === false ? '' : raw(' class="prompt"')}>${raw(text.split('\n').map((line) => command(line).text).join('\n'))}</code></pre>
  <button type="button" class="copy" data-copy>Copy<span class="hidden"> ${label}</span></button>
</div>`;

const NAV = [['Architecture', '#architecture'], ['Blueprints', '#blueprints'], ['Workbench', '#workbench'], ['Get started', '#start'], ['Docs', 'docs/'], ['Reference', 'reference/']] as const;

export function page({ title, description, path, script, body, tone = '', index = true }: { title: string; description: string; path: string; script: string; body: Part; tone?: string; index?: boolean }): string {
  const url = `${SITE}${BASE}${path}`;
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'">
<title>${title}</title>
<meta name="description" content="${description}">
<meta name="color-scheme" content="dark light">
<meta name="theme-color" content="#141310">
${index ? html`<link rel="canonical" href="${url}">` : html`<meta name="robots" content="noindex">`}
<meta property="og:type" content="website">
<meta property="og:site_name" content="FORGE">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${description}">
<meta property="og:url" content="${url}">
<meta property="og:image" content="${SITE}${BASE}social.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="The FORGE wordmark beside an application taken apart into machined blocks, lit from below: Build the foundation once. Build better on top of it.">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="${to('icon.svg')}" type="image/svg+xml">
<link rel="apple-touch-icon" href="${to('icon-180.png')}">
${built.fonts.map((font) => html`<link rel="preload" href="${to(font)}" as="font" type="font/woff2" crossorigin>`)}
<link rel="stylesheet" href="${to(built.css)}">
<script type="module" src="${to(built.scripts[script]!)}"></script>
</head>
<body class="${tone}">
<a class="skip" href="#main">Skip to content</a>
<header class="bar">
  <a class="home" href="${to()}" aria-label="FORGE, start page">${wordmark}</a>
  <a class="version" href="${RELEASE}">${release.version}<span class="hidden"> is the current release</span></a>
  <button class="menu" type="button" aria-expanded="false" aria-controls="nav">Menu</button>
  <nav id="nav" aria-label="Main">
    ${NAV.map(([name, target]) => html`<a href="${target.startsWith('#') ? to() + target : to(target)}"${target === path ? raw(' aria-current="page"') : ''}>${name}</a>`)}
    <a class="button quiet" href="${REPO}">GitHub</a>
  </nav>
</header>
<main id="main" tabindex="-1">${body}</main>
<footer class="foot">
  <div class="foot-top">
    <a class="license" href="${file('LICENSE')}">
      <svg viewBox="0 0 64 64" aria-hidden="true"><path d="M20 4h24l16 16v24L44 60H20L4 44V20z"/><path class="fill" d="M27 22h10l5 5v10l-5 5H27l-5-5V27z"/></svg>
      <span><strong>Apache License 2.0</strong><span>Free and open source, for commercial use too, under the terms of the license.</span></span>
    </a>
    <nav aria-label="More">
      <div><h2>Use</h2><a href="${to('docs/getting-started/')}">Getting started</a><a href="${to('docs/')}">Documentation</a><a href="${to('reference/')}">Reference</a><a href="${RELEASE}">Release ${release.version}</a></div>
      <div><h2>Trust</h2><a href="${to('docs/security/')}">Security</a><a href="${to('docs/progress/')}">What was verified</a><a href="${file('docs/evidence/security-review.md')}">Security reviews</a><a href="${file('CHANGELOG.md')}">Changelog</a></div>
      <div><h2>Take part</h2><a href="${REPO}">Source code</a><a href="${file('CONTRIBUTING.md')}">Contributing</a><a href="${REPO}/issues">Issues</a><a href="${file('SECURITY.md')}">Report a security problem</a></div>
    </nav>
  </div>
  <div class="foot-mark" aria-hidden="true">${raw(wordmark.text.replace(' role="img" aria-label="FORGE"', ''))}</div>
  <p class="foot-line">Copyright 2026 Sparsh Sunil Naik. This website collects nothing: no cookies, no analytics, no requests to anyone else.</p>
</footer>
<div class="hidden" role="status" id="said"></div>
</body>
</html>
`.text;
}
