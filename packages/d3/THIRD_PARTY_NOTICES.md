# Third-party notices

## Bar chart, Mike Bostock

The chart drawing cell in `apps/example/src/lib/d3-examples-original/bar-chart.ts`
comes from https://observablehq.com/@d3/bar-chart/2. Copyright 2017–2023 Observable, Inc.
Licensed under ISC: https://observablehq.com/@d3/bar-chart/2/license.
The adjacent adapted chart function changes one line: SVG root creation becomes
root selection. Its return is retained. Imports and fixed synthetic data are
outside the published chart cell.

## Line chart, Mike Bostock

The chart drawing cell in `apps/example/src/lib/d3-examples-original/line-chart.ts`
comes from https://observablehq.com/@d3/line-chart/2. Copyright 2017–2020 Observable, Inc.
Licensed under ISC: https://observablehq.com/@d3/line-chart/2/license.
The adjacent adapted chart function changes one line: SVG root creation becomes
root selection. Its return is retained. Imports and fixed synthetic data are
outside the published chart cell.

## Scatterplot, Mike Bostock

The chart drawing cell in `apps/example/src/lib/d3-examples-original/scatterplot.ts`
comes from https://observablehq.com/@d3/scatterplot/2. Copyright 2017–2023 Observable, Inc.
Licensed under ISC: https://observablehq.com/@d3/scatterplot/2/license.
The adjacent adapted chart function changes one line: SVG root creation becomes
root selection. Its return is retained. Imports and fixed synthetic data are
outside the published chart cell. The custom font is set by the component
wrapper, outside this function. That example-only atlas adds U+2192 from Noto Sans Symbols
(SIL OFL 1.1); see `apps/example/src/lib/fonts/README.md` in the source repository.
It is not part of this package.

### ISC license for the three chart cells

Copyright 2017–2023 Observable, Inc. (bar chart and scatterplot).
Copyright 2017–2020 Observable, Inc. (line chart).

Permission to use, copy, modify, and/or distribute this software for any purpose
with or without fee is hereby granted, provided that the above copyright notice
and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY
AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM
LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE
OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
PERFORMANCE OF THIS SOFTWARE.

## Observable line chart

`test/clone-line-chart.js` preserves the chart function published at
https://observablehq.com/@d3/line-chart/2 by Mike Bostock. Its notebook
archive carries Copyright 2017–2020 Observable, Inc., under the ISC license.
The complete notice is included in the source fixture. It is reference code
for the stock d3-selection cloning proof; it is not bundled at runtime.

## Roboto Regular

The bundled `src/fonts/Roboto-msdf.png` atlas and
`src/fonts/Roboto-Regular.json` metrics were generated from Google's Roboto
Regular. Copyright 2015 Google Inc. All Rights Reserved. Licensed under the
Apache License, Version 2.0. See `Roboto-LICENSE.txt` for the full terms.

Size: atlas 428,833 bytes (375,489 gzip), metrics 114,768 bytes (7,894 gzip);
the packed tarball is about 444 kB. Both files are new in this package.

The source font is not included in this package. The atlas and metrics were
generated with `msdf-bmfont-xml` 2.8.0. Reproduction details and checksums
are in `test/fonts/README.md` in the source repository.
