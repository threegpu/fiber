# Releasing

A merge to `main` releases. Nobody publishes from a laptop, and no npm token exists.
The [Release workflow](../.github/workflows/release.yml) runs on every push to `main`.
It runs the CI suite, then publishes through npm Trusted Publishing, so every
package carries a provenance attestation.

Publishing to npm cannot be undone: a version number can never be reused.

## Packages

All three publish together at the same version:

| Package | Folder |
| --- | --- |
| `@threegpu/fiber` | `packages/fiber` |
| `@threegpu/d3` | `packages/d3` |
| `@threegpu/decoders` | `packages/decoders` |

## What a merge publishes

[`scripts/release-plan.mjs`](../scripts/release-plan.mjs) decides. It asks the npm registry,
not git.

| The merge... | Publishes | npm dist-tag | Git tag and GitHub release |
| --- | --- | --- | --- |
| sets a version that is not on npm yet | that version | `latest` (`next` for a prerelease such as `0.2.0-alpha.1`) | yes: `v<version>`, notes from `CHANGELOG.md` |
| changes anything under `packages/` | `0.0.0-canary-<UTC commit time>-<sha7>` | `canary` | no |
| changes nothing under `packages/` | nothing | | no |

## Cut a release

1. Open a pull request that sets the same new version in all three
   `packages/*/package.json`. The release fails if the versions differ.
2. If the version leaves a range another package uses, update that range. For example,
   `@threegpu/d3` has a peer dependency `"@threegpu/fiber": "^0.1.0"`. A `0.2.0` release
   must change it to `^0.2.0`, or the release fails.
3. Add `## <version> (<date>)` to `CHANGELOG.md`. Its text becomes the GitHub release notes.
   Without it, the release uses generated notes and the run shows a warning.
4. Merge. The Release run publishes the version, then tags `v<version>` and creates the
   GitHub release.
5. Check: `npm view @threegpu/fiber dist-tags`.

## If a release stops partway

Re-run the failed Release run from the Actions tab. It publishes only the packages that are
still missing, and it leaves an existing tag or GitHub release alone.

## Try it without publishing

Run the workflow by hand: Actions, Release, Run workflow, with `dry_run` on. Set `canary`
to pack a canary when `packages/` did not change. A dry run uses the `npm-dry-run`
environment, which npm does not trust, and adds `--dry-run` to every publish.

## How it is protected

- The jobs that run tests and dependency install scripts hold no npm credential.
- The publish job holds the credential. It runs no repository code and installs nothing.
  It publishes only tarballs whose sha256 matches what the pack job reported.
- Only the `npm` GitHub environment can publish. It accepts the `main` branch only.
- Only the release-tag job can write to the repository, and only after a stable publish.

## One-time setup (done)

For each package, a maintainer with npm 11 or later runs:

```sh
npm trust github @threegpu/<package> --repo threegpu/fiber --file release.yml --env npm --allow-publish
npm trust list @threegpu/<package>
```

On npmjs.com, each package's Publishing access is set to require two-factor authentication
and disallow tokens.
