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
Atlas SHA-256: `c67e0091b5d88338fec415cdba83d1a3cde63982549977cf5dabee06aabdb54a`.
Metrics SHA-256: `3be746f353a92f703be458b7374c253f0ab30b17899d7ac0a2989a664b9ba27e`.

To reproduce, create a charset file with ASCII code points 32–126 plus U+2212
(minus sign). Run:

```sh
npx msdf-bmfont-xml@2.8.0 -f json -o Roboto-msdf -i charset.txt -s 64 -r 8 -m 1024,1024 -d 6 Roboto-Regular.ttf
```

This atlas uses positive distance polarity (`negate: false`). Font size 64
measures the em square. The frozen browser proof uses at least 50% black ink
and allows at most 2 CSS pixels on each box edge at DPR 1 and 2. It does not
assert that browser hinted glyph rasterization equals MSDF pixels.
