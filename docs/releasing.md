# Releasing

Publishing to npm cannot be undone: a version number can never be reused. A maintainer
with npm publish rights runs these steps by hand, from a clean `main`.

## Packages

All three publish together at the same version:

| Package | Folder |
| --- | --- |
| `@threegpu/fiber` | `packages/fiber` |
| `@threegpu/d3` | `packages/d3` |
| `@threegpu/decoders` | `packages/decoders` |

Use `pnpm publish`, never `npm publish`.

## Steps

1. **Start clean.** `git switch main && git pull`. CI is green on the head commit.
2. **Check versions.** Each `packages/*/package.json` has the new version. `CHANGELOG.md`
   has `## <version> (<today's date>)`.
3. **Build native TypeScript outputs & verify packs.**
   `pnpm --filter @threegpu/decoders typescript && node scripts/verify-pack.mjs`.
4. **Log in.** `npm login`, then `npm whoami`. For the first release, the `threegpu` org must
   exist on npmjs.com, and you must be an owner (`npm org ls threegpu`).
5. **Dry run.** `pnpm -r publish --dry-run --access public --no-git-checks`. Read the file
   list for each package. Look for test files, secrets, or missing assets.
6. **Publish.** `pnpm -r publish --access public`.
7. **Check the registry.** `npm view <name> version` for each of the three packages.
8. **Tag.** `git tag v<version> && git push origin v<version>`, then
   `gh release create v<version> --notes-file <the CHANGELOG section>`.

## Consumer smoke test (before step 5)

Run `pnpm pack` in each package folder. Install the tarballs into a blank Vite app with the
config in `packages/fiber/README.md` (Platform notes), then run `vite build`. For 0.1.0 this
built clean; a Vite app without that config does not build.
