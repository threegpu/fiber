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

Open the failed Release run in the Actions tab and choose **Re-run failed jobs**. This runs
the failed publish job again with the same tarballs; the pack job does not run, and it never
publishes. The publish job skips each package that is already on npm and uploads the rest.
The release-tag job leaves an existing GitHub release alone, and fails if the tag points at
another commit.

The release-tag job tags only when the run uploaded at least one package. If every package
was already on npm, for example because the first attempt uploaded them all and then failed,
no tag is made. Create the release by hand, as below.

Do not choose **Re-run all jobs** after a stable version is on npm. The pack job then finds
nothing missing, so it publishes a canary of the same commit, and no job tags the release.

If the packages are on npm but the GitHub release is missing, create it by hand. Save the
`## <version>` section of `CHANGELOG.md` to a file, then run:

```sh
gh release create v<V> --target <sha> --title "ThreeGPU <V>" --notes-file <section>
```

Add `--prerelease` for a prerelease version such as `0.2.0-alpha.1`.

A run can go red without a bad publish. The npm registry can take a minute to show a new
version, so a re-run soon after a publish may try the same version again and fail. Check
`npm view @threegpu/fiber@<V> version` before you do anything else.

## Try it without publishing

Run the workflow by hand: Actions, Release, Run workflow, with `dry_run` on. Set `canary`
to pack a canary when `packages/` did not change. A dry run uses the `npm-dry-run`
environment, which npm does not trust, and adds `--dry-run` to every publish.

## How it is protected

Hostile: a pull request author (a fork included), a compromised npm dependency, or the
vendored d3 notebook code that the corpus tests run. They must never get the npm publish
credential or the power to push tags or releases. Out of scope: anyone with write access to
`main`, or admin on the repository or the npm org. They can already edit the workflow or
publish directly.

- The test and pack jobs run dependency install scripts and vendored code. They hold no npm
  credential, and the publish job trusts nothing they make: not the pack job's outputs, and
  not any file in the artifact.
- The publish job holds the credential. It runs one repository script,
  `scripts/verify-release-artifact.mjs`, from a sparse checkout of the released commit. The
  script uses Node built-ins only. Node comes from that checkout's `.nvmrc`. Nothing is
  installed.
- Before any upload, the script checks:
  - the artifact holds only `SHA256SUMS`, the tarballs it lists, and `release.json` (which
    is never read);
  - `SHA256SUMS` matches the pack job's hash, and each tarball matches its line;
  - each tarball is one gzip member of plain POSIX tar, with no PAX headers;
  - every tarball entry is a plain file or folder under `package/`, with no links, no `..`,
    no duplicates, and one `package/package.json`;
  - each package name is one of the three in the released commit, at most once;
  - `publishConfig` is absent or names only the public npm registry;
  - the dist-tag is `latest`, `next` or `canary`. `latest` and `next` need the version in
    the released commit; `canary` needs `0.0.0-canary-<time>-<sha7>` of that commit.
- npm runs in a new empty folder, with the registry named and install scripts off, so no
  `.npmrc` from the artifact can reach it.
- Only the `npm` GitHub environment can publish. It accepts the `main` branch only.
- Only the release-tag job can write to the repository. It reads no pack job output. It takes
  the version from its own checkout, and it runs only when the publish job verified a
  `latest` or `next` version equal to it and uploaded at least one package.
- A manual run with `canary` on must publish on the `canary` dist-tag, or the publish job
  fails.
- One live publish runs at a time and is never cancelled. Tests on `main` are never
  cancelled either, so every merge gets its release.

## One-time setup (done)

For each package, a maintainer with npm 11 or later runs:

```sh
npm trust github @threegpu/<package> --repo threegpu/fiber --file release.yml --env npm --allow-publish
npm trust list @threegpu/<package>
```

On npmjs.com, each package's Publishing access is set to require two-factor authentication
and disallow tokens.
