function _1(md){return(
md`<div style="color: grey; font: 13px/25.5px var(--sans-serif); text-transform: uppercase;"><h1 style="display: none;">Kernel density estimation</h1><a href="https://d3js.org/">D3</a> › <a href="/@d3/gallery">Gallery</a></div>

# Kernel density estimation

[KDE](https://en.wikipedia.org/wiki/Kernel_density_estimation) estimates the probability distribution of a random variable. The kernel’s *bandwidth* determines the estimate’s smoothness: if the bandwidth is too small, the estimate may include spurious bumps and wiggles; too large, and the estimate reveals little about the underlying distribution.

This example, based on [work by John Firebaugh](https://bl.ocks.org/jfirebaugh/900762), shows times between eruptions of [Old Faithful](https://en.wikipedia.org/wiki/Old_Faithful). See also a [two-dimensional density estimation](/@d3/density-contours) of this data.`
)}

function _bandwidth(Inputs){return(
Inputs.range([1, 20], {value: 7, step: 0.1, label: "Bandwidth"})
)}

function _chart(Plot,data,thresholds,density){return(
Plot.plot({
  width: 928,
  height: 500,
  x: {label: "Time between eruptions (min.)"},
  y: {label: null, tickFormat: "%", grid: true},
  marks: [
    Plot.rectY(data, Plot.binX({y: "proportion"}, {thresholds, fill: "#bbb"})),
    Plot.ruleY([0]),
    Plot.line(density, {curve: "basis"})
  ]
})
)}

function _thresholds(d3,data){return(
d3.ticks(...d3.nice(...d3.extent(data), 10), 40)
)}

function _kde(d3){return(
function kde(kernel, thresholds, data) {
  return thresholds.map(t => [t, d3.mean(data, d => kernel(t - d))]);
}
)}

function _epanechnikov(){return(
function epanechnikov(bandwidth) {
  return x => Math.abs(x /= bandwidth) <= 1 ? 0.75 * (1 - x * x) / bandwidth : 0;
}
)}

function _density(kde,epanechnikov,bandwidth,thresholds,data){return(
kde(epanechnikov(bandwidth), thresholds, data)
)}

function _data(FileAttachment){return(
FileAttachment("faithful.json").json()
)}

export default function define(runtime, observer) {
  const main = runtime.module();
  const fileAttachments = new Map([
    ["faithful.json", {url: "https://static.observableusercontent.com/files/0e03c99b37791436e0cb486d09934b5aa6b6e000947328a81817caba4c5abf1e06276e260f42d089b9067e3e5cdd1a88c441c7193bbadc8b3a07503fd14bd7d7", mimeType: "application/json"}]
  ]);
  main.builtin("FileAttachment", runtime.fileAttachments(name => fileAttachments.get(name)));
  main.variable(observer()).define(["md"], _1);
  main.variable(observer("viewof bandwidth")).define("viewof bandwidth", ["Inputs"], _bandwidth);
  main.variable(observer("bandwidth")).define("bandwidth", ["Generators", "viewof bandwidth"], (G, _) => G.input(_));
  main.variable(observer("chart")).define("chart", ["Plot","data","thresholds","density"], _chart);
  main.variable(observer("thresholds")).define("thresholds", ["d3","data"], _thresholds);
  main.variable(observer("kde")).define("kde", ["d3"], _kde);
  main.variable(observer("epanechnikov")).define("epanechnikov", _epanechnikov);
  main.variable(observer("density")).define("density", ["kde","epanechnikov","bandwidth","thresholds","data"], _density);
  main.variable(observer("data")).define("data", ["FileAttachment"], _data);
  return main;
}
