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
