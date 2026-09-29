# Scatterplot explicit font

The scatterplot wrapper passes this atlas through `<D3 font={scatterplotFont}>`.
Its ported Bostock function still has only the root-selection line changed.
D3's bundled default remains the original 203-glyph Roboto atlas.

This example-only atlas contains those same Roboto glyphs and U+2192 (→) from
Noto Sans Symbols Regular. The Noto arrow's baseline is aligned to Roboto's
baseline. Existing Roboto glyph metrics and atlas pixels are retained exactly;
the arrow is appended in a separate row. No runtime system font is required.

Roboto: copyright 2015 Google Inc., Apache 2.0. See `Roboto-LICENSE.txt` and
`packages/d3/test/fonts/README.md` for its source and pinned checksums.
Noto: copyright 2018 The Noto Project Authors, SIL Open Font License 1.1.
See `Noto-OFL.txt`. The source is
https://github.com/notofonts/noto-fonts/blob/main/hinted/ttf/NotoSansSymbols/NotoSansSymbols-Regular.ttf.
Source SHA-256: `8f02f31959bbdf6061547a188248e13f84dc5fdd940326ec494675f453f072bb`.
The two font parts retain their respective licenses.

Rebuild from the repo root:

```sh
node packages/d3/test/scatterplot-font/generate.mjs
```

The script uses the pinned source in `packages/d3/test/scatterplot-font`,
`msdf-bmfont-xml` 2.8.0, em size 64 and distance range 8, matching D11's generator.
It writes only these example assets. It never writes the bundled default.

After exporting the example web app, check the canonical scatter twin:

```sh
node packages/d3/test/scatterplot-font-gate.mjs
```

The gate also removes U+2192 from the served bundle and requires the actual
scatter chart to fail at its right-arrow label.
