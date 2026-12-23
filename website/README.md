# Website

The public website of FORGE: static files, made for `https://sparshsunilnaik.github.io/FORGE/`. It is not part of the
packages or the command line, and does not change them. [DESIGN.md](DESIGN.md) explains how it looks and why.

**It is not deployed yet.** See [Deployment](#deployment).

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

After a release: run `data.mjs`, update the results in `src/pages/start.ts` from `docs/PROGRESS.md`, take new pictures of the
workbench with projects made for that purpose, then build and test.

The pictures in `public/shots` show version 1.0.0 with demonstration projects and a local model. The path of the temporary folder
was replaced by `/Users/ada` in the page before the picture was taken. `node website/pictures.mjs name=file.png` turns a
picture into WebP without metadata.

## Deployment

GitHub Pages publishes through a run of GitHub Actions, even
[from a branch](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site).
Actions are switched off for this repository, so the website waits for the owner's decision. Each publication costs one run.
By GitHub's documentation, standard runners are free for public repositories and for Pages.

When Actions may run again:

1. Switch Actions on under Settings, Actions, General. To keep the workflow of this repository from running at each push,
   switch it off by itself:

   ```sh
   gh workflow disable ci.yml -R SparshSunilNaik/FORGE
   ```

2. Build, test and publish the folder as the branch `gh-pages`. This branch holds only built files, and each publication
   replaces it. `main` is not touched.

   ```sh
   npm run website && npm run website:test
   cd website/dist
   git init -b gh-pages
   git add -A
   git commit -m "Website"
   git push --force https://github.com/SparshSunilNaik/FORGE.git gh-pages
   ```

3. Under Settings, Pages, choose “Deploy from a branch”, `gh-pages` and `/ (root)`.
4. Open https://sparshsunilnaik.github.io/FORGE/, and then add the address to the README and to the description of the repository.

**Without Actions:** any host of static files can serve `website/dist` under the path `/FORGE/`. For another path, build with
`BASE=/ npm run website`. Addresses for search engines and shared links are in `src/pages/layout.ts` (`SITE`).
