# Native verification: Canvas output + D3 (device run)

Why: Canvas now owns `present()` on every native Canvas (`claimPresent`, V3). The browser
gates use a stand-in `present`. Nothing has run this on a device. Run it on iOS. Run Android if handy.

Build the example app on a real device or simulator, as usual (`apps/example`). No Metro on 808X ports
if another project is using them; pass `--port <free port>` to `expo start`.

1. **Existing scene, no overlay.** Open any spike that animates and uses no D3 (for example the wind or water scene).
   Expect: it animates, no flicker, no blank frames.
2. **D3 chart with text.** Open the D3 bar, line and scatterplot routes.
   Expect: shapes and axis labels render. The scatterplot arrow label is present.
3. **Dispose and reclaim.** From a D3 route, navigate away, then back, twice.
   Expect: it renders again each time, no blank canvas, no red error screen.
4. **Failure surfaces.** (Optional) Temporarily add `"→"` to a D3 text on the bar chart route.
   Expect: an error screen or boundary message naming the missing glyph, not a silent blank chart.

Also look at the scatterplot y-axis title (`↑ Horsepower`). Known issue: it is clipped at the left edge on iOS.
Note whether it looks the same as before this branch. It is not part of pass or fail.

Record: device or simulator, OS, pass or fail per step, and a screenshot of step 2.
