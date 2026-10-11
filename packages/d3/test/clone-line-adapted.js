import { axisBottom, axisLeft } from "d3-axis";
import { extent, max } from "d3-array";
import { scaleLinear, scaleUtc } from "d3-scale";
import { create, select } from "d3-selection";
import { line } from "d3-shape";
import { _chart } from "./clone-line-chart.js";

const d3 = { axisBottom, axisLeft, extent, max, scaleLinear, scaleUtc, create, select, line };
const aapl = [
  { date: new Date("2020-01-01T00:00:00Z"), close: 40 },
  { date: new Date("2020-01-02T00:00:00Z"), close: 80 },
  { date: new Date("2020-01-03T00:00:00Z"), close: 20 },
  { date: new Date("2020-01-04T00:00:00Z"), close: 100 },
];
const original = _chart.toString();
const before = 'const svg = d3.create("svg")', after = 'const svg = d3.select(svgRoot)';
if (original.split(before).length !== 2) throw new Error("Published root-selection line changed");
export const adaptedSource = original.replace(before, after);
const draw = new Function("d3", "aapl", "svgRoot", `return (${adaptedSource})(d3, aapl);`);
// D3's draw callback may return cleanup; the chart's DOM return is unused.
export function drawCloneLine(svgRoot) { draw(d3, aapl, svgRoot); }
