# D11 paired font fixture

The atlas and metrics are also bundled under `src/fonts` as D3's default font.
Only this test directory keeps the TTF for SVG reference rendering.

`Roboto-Regular.ttf` is Google's Roboto Regular from
https://github.com/googlefonts/roboto-2/blob/main/src/hinted/Roboto-Regular.ttf.
Copyright 2015 Google Inc. All Rights Reserved. Apache License 2.0;
see `Roboto-LICENSE.txt`. This notice comes from the TTF name table.
The browser embeds these exact TTF bytes. `Roboto-Regular.json` and
`Roboto-msdf.png` were generated from those same bytes with
`msdf-bmfont-xml` 2.8.0 (MIT). No A-Frame atlas or system font is used.

Source SHA-256: `56a45233d29f11b4dfb86d248e921939d115778f87325e7ae8cc108383d6664d`.
Atlas SHA-256: `af2e69e5b3f9b15f0aa4a9e63cc61894ffda4a9db213eef832793d5f823b178d`.
Metrics SHA-256: `2e5166a9c9132d32f3250714e7367f129e70babe82c7d10c491335102b8c88a0`.

The default repertoire is 203 code points, in this generator order:

- U+0020–U+007E (printable ASCII).
- U+00A0–U+00FF (printable Latin-1, including nonbreaking space).
- U+2191, U+2193 (up and down arrows).
- U+2212, U+2013, U+2014 (minus, en dash, em dash).
- U+2018, U+2019, U+201C, U+201D (curly quotes).
- U+2026, U+20AC, U+2030 (ellipsis, euro, per-mille).

Every requested code point was checked against the pinned TTF's character map.
The source has no U+2190 or U+2192 (left and right arrows), so neither is emitted.
The atlas has no missing-glyph box. Space and nonbreaking space intentionally
have advances without bitmap ink. The atlas is one 634×662 page.

To reproduce from the repository, run this in `packages/d3`:

```sh
pnpm exec node test/fonts/generate.mjs
```

The script checks the source checksum, writes `repertoire.mjs`'s characters to
a temporary charset file, runs the pinned generator, checks every metrics
entry, and copies the same atlas and metrics to `test/fonts` and `src/fonts`.
It uses JSON output, MSDF, font size 64, distance range 8, maximum size 1024×1024,
padding 1, border 0, and six decimal places. Smart size is enabled; power-of-two,
square, rotation, right-to-left, and vector options are disabled. Only the
prebuilt atlas and metrics ship in the package. The TTF and generator are test
and build inputs.

This atlas uses positive distance polarity (`negate: false`). Font size 64
measures the em square. The frozen browser proof uses at least 50% black ink
and allows at most 2 CSS pixels on each box edge at DPR 1 and 2. It does not
assert that browser hinted glyph rasterization equals MSDF pixels.

`pnpm check:default-font` runs the published line-chart body with only its
root-selection line adapted. The default font must render its `↑` label.
Removing U+2191 from the runtime metrics must fail with that character and code
point in the error. `pnpm check:text` retains the frozen placement thresholds.
