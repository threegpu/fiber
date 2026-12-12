import assert from "node:assert/strict";
import { paintedMarker, heldPixelMatch, decodedDifference } from "./site-proof.mjs";
import sharp from "sharp";

assert(paintedMarker(16, 1920, 120), "the measured real painted marker must pass");
assert(!paintedMarker(11, 1920, 120), "keep the exact marker pixel gate");
assert(!paintedMarker(16, 1000, 120), "keep the weighted evidence gate");
const exact = { width: 1440, height: 900, changedPixels: 0, maxChannelDifference: 0, nonEdgeChanges: 0 };
assert(heldPixelMatch(exact, [exact]).pass);
const reported = { ...exact, changedPixels: 570, maxChannelDifference: 31 };
assert(!heldPixelMatch(reported, [exact]).pass, "do not excuse the reported mismatch without measured jitter");
const edge = { ...exact, changedPixels: 8, maxChannelDifference: 2 };
assert(heldPixelMatch(edge, [edge, exact]).pass);
assert(!heldPixelMatch({ ...edge, nonEdgeChanges: 1 }, [edge]).pass, "only existing contrast edges can receive a jitter bound");
assert(!heldPixelMatch({ ...edge, changedPixels: 2000 }, [edge]).pass, "a pose shift must fail");
assert(!heldPixelMatch({ ...edge, maxChannelDifference: 33 }, [edge]).pass, "a changed light must fail");
assert(!heldPixelMatch({ ...edge, changedPixels: 1000 }, [{ ...edge, changedPixels: 2000 }]).pass, "large repeat variation never expands the cap");
const width = 640, height = 480;
const object = shift => {
  const data = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if ((x - 320 - shift) ** 2 + (y - 240) ** 2 < 100 ** 2) data.fill(160, (y * width + x) * 3, (y * width + x) * 3 + 3);
  return sharp(data, { raw: { width, height, channels: 3 } });
};
const original = await object(0).png({ compressionLevel: 1 }).toBuffer();
const encodedAgain = await object(0).png({ compressionLevel: 9 }).toBuffer();
assert(!original.equals(encodedAgain), "use genuinely different PNG encodings");
assert.equal((await decodedDifference(original, encodedAgain)).changedPixels, 0, "encoding differences are not pixel changes");
const shifted = await object(1).png().toBuffer();
assert(!heldPixelMatch(await decodedDifference(original, shifted), [{ width, height, changedPixels: 8, maxChannelDifference: 2 }]).pass, "a rendered one-pixel pose shift must fail");
console.log("PASS: measured marker, strict captures, calibrated edge bounds and pose/light negative controls");

// The same pixel gate used by the real browser must reject the reported colors
// on brown terrain and reject bright pixels beneath an otherwise dark label.
const { minimumTextContrast } = await import("./site-proof.mjs");
assert.equal(typeof minimumTextContrast, "function", "rendered label contrast gate must exist");
const brown = { data: Buffer.from([125, 113, 101, 255]), width: 1, height: 1 };
const dark = { data: Buffer.from([6, 8, 14, 255]), width: 1, height: 1 };
const white = { data: Buffer.from([255, 255, 255, 255]), width: 1, height: 1 };
const rects = [{ x: 0, y: 0, width: 1, height: 1 }];
assert(minimumTextContrast([94, 109, 136], brown, rects) < 4.5);
assert(minimumTextContrast([165, 177, 198], brown, rects) < 4.5);
assert(minimumTextContrast([185, 200, 223], dark, rects) >= 4.5);
assert(minimumTextContrast([185, 200, 223], white, rects) < 4.5);
assert.throws(() => minimumTextContrast([185, 200, 223], dark, []), /sample/);
console.log("PASS: rendered contrast gate rejects old brown-scene labels, bright backgrounds and empty samples");

const { assertFlockPixels, assertMovingBackground } = await import("./site-proof.mjs");
assert.equal(typeof assertFlockPixels, "function", "committed bird/shadow isolation gate must exist");
assert.throws(() => assertFlockPixels("shadows", [true, true], { changedPixels: 1 }, { changedPixels: 200 }), /before/);
assert.throws(() => assertFlockPixels("shadows", [true, true], { changedPixels: 0 }, { changedPixels: 0 }), /shadows/);
assert.throws(() => assertFlockPixels("flock", [true, true], { changedPixels: 0 }, { changedPixels: 200 }), /birds/);
assertFlockPixels("shadows", [true, true], { changedPixels: 0 }, { changedPixels: 200 });
assertFlockPixels("return-flight", [true, true], { changedPixels: 200 }, { changedPixels: 200 });
assert.equal(typeof assertMovingBackground, "function", "at-rest proof must inspect pixels");
assert.throws(() => assertMovingBackground({ changedPixels: 0 }), /background/);
assertMovingBackground({ changedPixels: 200 });
console.log("PASS: isolated bird/shadow and at-rest background pixel gates reject absent artwork");

const { meanFrameColour, assertMeanColourStep } = await import("./site-proof.mjs");
assert.equal(typeof meanFrameColour, "function", "transition proof must measure rendered frame means");
assert.equal(typeof assertMeanColourStep, "function");
const solid = rgb => sharp({ create: { width: 3, height: 2, channels: 3, background: { r: rgb[0], g: rgb[1], b: rgb[2] } } }).png().toBuffer();
assert.deepEqual(meanFrameColour(await solid([20, 78, 86])), [20, 78, 86]);
assert.throws(() => assertMeanColourStep([20, 78, 86], [93, 96, 86], "reported dive"), /8/);
assert.throws(() => assertMeanColourStep([10, 20, 30], [19, 20, 30], "sand pop"), /8/);
assertMeanColourStep([20, 78, 86], [28, 70, 94], "allowed neighbouring frame");
console.log("PASS: 8-level transition mean-colour gate rejects the reported water cut and a sand pop");



const { textContrastStats, transitionOffsets, DECORATIVE_TEXT } = await import("./site-proof.mjs");
assert.equal(typeof textContrastStats, "function", "whole-page contrast needs both line means and worst pixels");
// Half dark, half brown, and wide enough that the 3x3 average keeps both.
const mixedLine = { width: 12, height: 1, data: Buffer.from(Array.from({ length: 12 }, (_, x) => x < 6 ? [6, 8, 14, 255] : [125, 113, 101, 255]).flat()) };
const lineRects = [{ x: 0, y: 0, width: 12, height: 1 }];
const measured = textContrastStats([160, 175, 199], mixedLine, lineRects);
assert(measured.mean > measured.minimum && measured.samples === 12);
assert(textContrastStats([94, 109, 136], brown, rects).mean < 4.5, "the reported unreadable line must fail");
assert.deepEqual([...DECORATIVE_TEXT], ["·", "/", "×", "→", "↗", "←", "↑", "↓"]);
assert(!DECORATIVE_TEXT.has("."), "ordinary punctuation is still measured");
assert.deepEqual(transitionOffsets(2, 0.1), Array.from({ length: 41 }, (_, i) => (i - 20) / 10));
assert.deepEqual(transitionOffsets(15, 0.5), Array.from({ length: 61 }, (_, i) => (i - 30) / 2));
console.log("PASS: whole-line contrast statistics, explicit decorative list, and 41/61-frame transition windows");
await import("./site-transition-window.fixture.mjs");

const night = size => {
  const data = Buffer.alloc(40 * 20 * 4, 255);
  for (let y = 0; y < 20; y++) for (let x = 0; x < 40; x++) data.set(Math.abs(x - 20) < size / 2 && Math.abs(y - 10) < size / 2 ? [235, 240, 250] : [6, 8, 14], (y * 40 + x) * 4);
  return textContrastStats([169, 186, 212], { data, width: 40, height: 20 }, [{ x: 0, y: 0, width: 40, height: 20 }]);
};
assert(night(1).minimum >= 3, "a one-pixel star behind text is not a reading problem");
assert(night(5).minimum < 3, "a small bright disc behind text must fail");
console.log("PASS: the worst-pixel text gate ignores single stars and rejects a five-pixel disc");
