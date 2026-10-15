# d3 compatibility data

Measured, never hand-written. Two files drive the compatibility claim: `modules.json` (this
directory, by d3 module) and, later, `coverage.json` (by gallery example).

## modules.json

One row per module of the pinned `d3@7.9.0` umbrella (30). Each row has:

- `class`: `pure` | `host` | `dom` | `events` | `canvas` | `network`, from a static scan of the module's
  own source (`inventory.mjs`). `flaggedFiles/totalFiles` says how much of the module earned the class.
- `platforms.web|ios|android`: `"not run"`, or `{ status, engine, cases }` where status is
  `equal` | `close` | `different` | `error` | `missing` against the Node golden, and `cases` lists only the
  cases that are not equal. `close` means last-bit float drift (relative size recorded, tolerance 1e-12).

Modules whose class needs a DOM, events or the network are `not run` until the gallery corpus runs them.

## Regenerate

From `packages/d3`:

```sh
pnpm compat:modules                 # rescan the 30 modules -> compat/modules.json (keeps platform columns)
pnpm compat:probes                  # rewrite probes/golden.json from this Node (review the diff!)
bash compat/run/web.sh              # run the probes in Chrome       -> probes/runs/web.json
bash compat/run/ios.sh              # ... on the iOS simulator       -> probes/runs/ios.json
bash compat/run/android.sh          # ... on the Android emulator    -> probes/runs/android.json
node compat/probes/record.mjs web   # fold a run into modules.json (also: ios, android)
```

The run scripts start a loopback collector (127.0.0.1:9412) and Metro (9411), open the example app's
`/d3-compat` route, wait for one result and stop everything they started. They never use ports 8080-8089.
Overrides: `CHROME`, `IOS_UDID`, `IOS_APP`, `AVD`, `ANDROID_APK`, `WAIT_LOOPS`. The iOS and Android scripts
need a Debug build of `apps/example` for this checkout (`expo run:ios` / `expo run:android`).
Android notes are in `run/android.sh`.

## Tests

`pnpm --filter @react-native-three/d3 exec vitest run compat` checks the scan rules, the golden file
(including under another time zone and locale), the comparator and the record step. `modules.json` must
equal a fresh scan, so a hand-edited class fails the suite.

## Known engine findings

- Hermes `Float64Array.from(iterable)` returns an empty array for any non-array iterable, so `d3.median`
  and `d3.quantile` return `undefined` on iOS and Android. Recorded in `modules.json` (d3-array: different).

## The gallery corpus (compat/corpus)

Hash-pinned copies of Observable notebooks. Ingest records the pins in `manifest.json`;
`verifyCorpus` enforces them in the tests (`ingest.test.ts`, `bundle.test.ts`), before bundle generation, both
during ingest (`corpus/ingest.mjs`) and when running `node compat/corpus/bundle.mjs`, and in
`pnpm compat:verify`, which checks the committed corpus. CI runs the tests and
`pnpm --filter @react-native-three/d3 compat:verify`. Nothing is re-checked at runtime or at app
start. The app never fetches notebooks; the bytes are bundled as source. Only `corpus/ingest.mjs`
talks to Observable, at build time.

- `notebooks.json` lists what to vendor. `node compat/corpus/ingest.mjs` fetches each notebook's API record
  and attachments, one request at a time at least 3 s apart, honouring `Retry-After`, caching every response
  in `corpus/.cache` (git-ignored) so a rerun asks for nothing.
- `--listing=<file>` adds the names in a saved listing (`notebooks[].name`; a path relative to `corpus/`, or
  absolute) to the names in `notebooks.json`. The two lists are merged, duplicates removed and sorted, so
  `notebooks.json` names are never dropped. `--listing=gallery-listing.json` ingests the whole saved gallery.
  A listing that is not JSON, has no `notebooks` array or has an entry without a string name exits 2 before any
  request. A string that is not a notebook name is listed under `rejected` and the run goes on.
- `--limit=<n>` ingests only the first n of the sorted names: a partial run, not a dry run. It makes the requests
  for those names and writes their notebooks, `manifest.json`, `NOTICE.md`, `requests.log` and the bundle. n must
  be a positive integer, else exit 2.
- A killed run resumes: ingest fetches everything before it writes anything, and the rerun gets what was already
  fetched from `.cache`, with no request. A cached 404 is replayed too: delete its `.cache` entry to ask again.
- Merge rule: a run replaces only the manifest entries for the names it processed. Each of those gets its new
  result, vendored or rejected. Every other entry, vendored or rejected, is kept, and so is its folder; kept
  entries count toward the 5 MB total. So a `--limit` partial run, or a run without `--listing` after a gallery run,
  never drops a notebook it did not look at. Removing a notebook from the corpus is a hand edit. Ingest stops
  before any request if it cannot read `manifest.json`.
- A notebook is kept only if its own record names a permissive license (isc, mit, bsd, apache-2.0, 0bsd).
  Anything else is listed under `rejected` in `manifest.json` and nothing is written.
  A notebook refused for `import(` also lists the notebooks it imports (names only).
- `manifest.json` has version, license, copyright, imports and the sha256 of every vendored byte;
  `verifyCorpus` fails if any file is edited, missing or unlisted. `NOTICE.md` is rendered from the manifest.
- `requests.log` is the evidence of the run that fetched: no URL twice, no unresolved 429. A run killed before it
  finished writes no log. The lines for such a run are rebuilt from `.cache` and end with `(from .cache: ...)`; only
  the final status of a rebuilt URL is known, so retries and 429s are not shown for it.
- Ingest scans each compiled module (`scanModule` in `corpus/integrity.mjs`, parsed with acorn) and refuses one that
  names fetch, XMLHttpRequest, WebSocket, eval, Function, globalThis, window, document or process, calls `import()`,
  statically imports or re-exports from another module, requires anything but the three d3 names, or does not parse.
  This is a tripwire, not a sandbox. The scan catches careless use of network, eval and dynamic import; it cannot stop
  a hostile author, because no denylist follows a computed name to a global. Trust rests on Observable's public
  listing, the pinned sha and this scan. Nobody reads every module by hand.
- Datasets travel with their notebook. Their upstream terms are **not** verified; `NOTICE.md` says so.

### Storage rule: what is committed

- Every `module.js` and the manifest are committed. The manifest records the size and sha256 of every file,
  and `committed: true|false` for each attachment.
- An attachment is committed only if it is at most **128 KB (131072 bytes)**, and all committed attachments
  together stay **under 5 MB (5242880 bytes)**. There are no exceptions and no per-file exception list.
  `MAX_COMMITTED_FILE_BYTES` and `MAX_COMMITTED_TOTAL_BYTES` in `corpus/integrity.mjs` hold the limits.
- A larger attachment is not committed. Ingest checks its size and sha256, then keeps it in the git-ignored,
  content-addressed store `corpus/.cache/files/<sha256>`. If the committed total would reach 5 MB, ingest stops
  with an error and writes nothing. It never drops a file to make room.
- `node compat/corpus/ingest.mjs --fetch-large` reads `manifest.json` and fetches each uncommitted file that is
  not in the store yet. It uses the same polite fetcher (3 s apart, URL host checked first) and checks size and
  sha256 before it stores anything. A file already in the store costs no request.
  Its requests are logged to the git-ignored `.cache/fetch-large.log`, never to `requests.log`, which records the
  run that ingested the corpus.
- Locally, `pnpm compat:verify` prints `skipped: data-missing: <notebook>/<file>` for a large file that is not in
  the store, and exits 0. A skip is not a pass. CI fetches first, then runs `compat:verify --require-large`
  (also on when `CI=true`), so a missing large file fails there.
- `corpus/bundle.generated.mjs` is not committed (it is git-ignored). Every build makes it: `pnpm compat:bundle`,
  the vitest global setup (`compat/bundle-setup.mjs`), and `apps/example/metro.config.js` (so `expo start`,
  `export`, `run:ios` and `run:android` all do). It embeds a large file from the store after checking its size and
  sha256, so it differs per machine by what the store holds. A large file the store lacks is left out and listed
  under `missing`; missing data never breaks the app build. A stored file with the wrong bytes does.
- The bundle embeds an attachment that is valid UTF-8 as text and any other attachment (an image, an archive) as
  base64, decoded by a few lines of plain JavaScript in the bundle (Hermes has no `Buffer`). The bytes come back
  exactly, a BOM included. Notebook code reads them through `FileAttachment`.

### Running a vendored notebook (compat/corpus/loader.mjs)

`runNotebook({ define, document, d3, files, observe })` runs a notebook's compiled module with
`@observablehq/runtime`. The cell code is never edited. The notebook gets: your `d3` with `create()` bound to
the GPU document you pass (no global `document`), a `width` you choose, a `md` that records its text, a
`FileAttachment` that reads only the vendored bytes by file name (the URL the notebook names is never used),
and a `require` that accepts only `d3`, `d3@7` and `d3@7.9.0`. The loader supplies these; it removes nothing, so the module still runs with the ambient globals of Node and the app (the app also runs notebooks, bundled as source, on web, iOS and Android). There is no fetch, XHR, eval or dynamic import
in the loader (a test greps for it). Cells you do not observe, and that no observed cell needs, never run.

## coverage.json: by gallery example

`node compat/corpus/coverage.mjs` combines recorded results into one row per vendored notebook with a
`web`, `ios` and `android` column. It measures nothing: a platform nobody ran says `"not run"`, never pass.

| column | how it is produced | statuses |
| --- | --- | --- |
| web | `bash compat/run/twin.sh --allow-failures --json=compat/corpus/results/twin-web.json`: the notebook run as browser SVG and through `<D3>`, scored with the frozen D13 thresholds | `pass`, `pixel-pass-text-fail`, `fail`, `error` |
| ios, android | `bash compat/run/native-notebooks.sh ios` (or `android`): a fresh app launch per notebook, status read from Metro's log (`native-verdict.mjs`); raw log windows kept in `results/native-logs/` | `rendered`, `render-error` (ran, then the renderer threw), `run-error`, `no-status` |

`score` is `renders` (did it draw) out of 3 platforms, and `correct` (the pixels pass the frozen D13 gate)
out of `correctOf`, which is 1: only web has a pixel gate. Mask caps count as failures:
a single label mask over 300 px or total masks over 2% of the canvas cannot pass. An empty
SVG reference also fails: no text bounds and no geometry ink, or text bounds with no measurable
ink under any label. A chart without text can pass if its geometry has ink: that is a deliberate difference from D13, whose
chart ink ratio is undefined (0/0) without text and would fail it. The scorer is also stricter than D13 on
pixels (0 differing, where D13 allows 32). A native `rendered` row means the notebook ran and the
log held no ERROR. It carries the platform's known defects from `known-defects.json` and never counts as correct,
even with no defect listed, until a native pixel gate exists. `missing` names
each feature that stood in the way, taken from the real messages (`classify` in `coverage.mjs`), with a
severity (`blocks`, `degrades`, `warns`) and the platforms it hit; an unrecognised message is `unknown`.

Native runs need the host GPU and 3 GB for the Android emulator (`EMU_GPU`, `EMU_MEMORY`): with the headless
SwiftShader mode Dawn's Vulkan adapter creation crashes the app as soon as a route has a Canvas.

