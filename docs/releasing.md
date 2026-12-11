# Releasing

Publishing to npm cannot be undone: a version number can never be reused. A maintainer
with npm publish rights runs these steps by hand, from a clean `main`.

## Packages

All four publish together at the same version:

| Package | Folder |
| --- | --- |
| `@threegpu/fiber` | `packages/fiber` |
| `@threegpu/d3` | `packages/d3` |
| `@threegpu/decoders` | `packages/decoders` |
| `threegpu` | `packages/threegpu` (depends on `@threegpu/fiber` via `workspace:*`) |

Use `pnpm publish`, never `npm publish`. Only pnpm rewrites `workspace:*` to the real version.

## Steps

1. **Start clean.** `git switch main && git pull`. CI is green on the head commit.
2. **Check versions.** Each `packages/*/package.json` has the new version. `CHANGELOG.md`
   has `## <version> (<today's date>)`.
3. **Log in.** `npm login`, then `npm whoami`. For the first release, the `threegpu` org must
   exist on npmjs.com, and you must be an owner (`npm org ls threegpu`).
4. **Dry run.** `pnpm -r publish --dry-run --access public --no-git-checks`. Read the file
   list for each package. Look for test files, secrets, or missing assets.
5. **Publish.** `pnpm -r publish --access public`. pnpm publishes in dependency order, so
   `@threegpu/fiber` goes out before `threegpu`.
6. **Check the registry.** `npm view <name> version` for each of the four packages.
7. **Tag.** `git tag v<version> && git push origin v<version>`, then
   `gh release create v<version> --notes-file <the CHANGELOG section>`.

## Consumer smoke test (before step 5)

Run `pnpm pack` in each package folder. Install the tarballs into a blank Vite app with the
config in `packages/fiber/README.md` (Platform notes), then run `vite build`. For 0.1.0 this
built clean; a Vite app without that config does not build.
