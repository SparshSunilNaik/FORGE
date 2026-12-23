# Website

The public website of FORGE: static files, made for `https://sparshsunilnaik.github.io/FORGE/`. It is not part of the
packages or the command line, and does not change them. [DESIGN.md](DESIGN.md) explains how it looks and why.

It is live there. Nothing publishes it by itself: see [Deployment](#deployment).

## Work on it

From the root of the repository, after `npm ci`:

```sh
npm run website          # builds website/dist
npm run website:preview  # shows it at http://127.0.0.1:4400/FORGE/
npm run website:test     # checks website/dist in Chrome
```

| Path | What it is |
| --- | --- |
| `data/forge.json` | The facts of the released version. `node website/data.mjs` reads them from the published archive |
| `src/pages/` | The pages, as functions that return HTML. The documentation comes from `docs/` |
| `src/client/` | What runs in the browser |
| `src/scene/` | The drawing |
| `src/recipe.ts` | What `forge create` would make of a choice. A test compares it with the real command |
| `public/` | Pictures. `node website/pictures.mjs` draws the stills, the icon and the image for shared links |
| `build.mjs`, `preview.mjs` | Build and local preview |

One test compares the builder with the released command. It needs that version as `forge`, or its path in `FORGE_COMMAND`,
and is skipped otherwise.

After a release: run `data.mjs`, update the results in `src/pages/start.ts` from `docs/PROGRESS.md`, take new pictures of the
workbench with projects made for that purpose, then build and test.

The pictures in `public/shots` show version 1.0.1 with demonstration projects and a local model. The path of the temporary folder
was replaced by `/Users/ada` in the page before the picture was taken. `node website/pictures.mjs name=file.png` turns a
picture into WebP without metadata.

## Deployment

GitHub Pages serves the branch `gh-pages`, which holds only built files. `main` never publishes anything. Each
publication costs one run of GitHub Actions, even
[from a branch](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site).
Standard runners are
[free for public repositories and for Pages](https://docs.github.com/en/billing/concepts/product-billing/github-actions),
and do not use up the included minutes. If the repository becomes private, look at this again first.

Actions are switched off between publications, and the test workflow is switched off by itself as well. The website stays online
without them. To publish a new version:

```sh
R=SparshSunilNaik/FORGE
npm run website && npm run website:test
gh workflow list --all -R $R          # "CI" has to be disabled_manually
gh api -X PUT repos/$R/actions/permissions -F enabled=true -f allowed_actions=selected
gh api -X PUT repos/$R/actions/permissions/selected-actions -F github_owned_allowed=true -F verified_allowed=false

cd website/dist
git init -q -b gh-pages && git add -A && git commit -qm "Website"
git push --force https://github.com/$R.git gh-pages
rm -rf .git && cd ../..

gh run list -R $R --limit 1           # wait for "pages build and deployment" to succeed
gh api -X PUT repos/$R/actions/permissions -F enabled=false
```

To run the tests on GitHub again, switch Actions on, with all actions allowed, and `gh workflow enable ci.yml`.

**Somewhere else:** any host of static files can serve `website/dist` under the path `/FORGE/`. For another path, build with
`BASE=/ npm run website`. Addresses for search engines and shared links are in `src/pages/layout.ts` (`SITE`).
