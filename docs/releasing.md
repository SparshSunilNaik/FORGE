# Releasing

## A project

```sh
forge release --check
forge release --prepare
```

`--check` looks at the Git state, versions, changelog, secrets, files, types, tests, the build, a real
start and stop, and known vulnerabilities. `--prepare` also writes a source archive, its checksum and
the report to `release/`. Neither tags, pushes or publishes. That is your decision and your command.

## FORGE itself

1. Set the version with `node scripts/set-version.mjs <version>` and run `npm install`.
2. Describe the version in `CHANGELOG.md`, and bring `docs/PROGRESS.md` up to date.
3. Run what CI runs:

   ```sh
   npm run build
   npm run typecheck
   npm run check
   npm test
   npm run smoke
   npm run reference
   npm run upgrade-check
   npm audit --audit-level=high
   ```

4. Run the tests with a real model: `node scripts/test.mjs models --live`, and
   `FORGE_OLLAMA_URL=http://127.0.0.1:11434 npm run reference -- --evidence docs/evidence`.
5. Commit, push, and wait until CI passes on macOS, Linux and Windows. If GitHub Actions is switched off, say in
   `docs/PROGRESS.md` that the version was only verified locally.
6. With the owner's approval, tag the commit and attach `build/*.tgz` with its SHA-256 checksum.

FORGE is under the Apache License 2.0, and the owner has not decided to publish it to npm or PyPI. All packages are marked
private, which makes npm refuse to publish them.
