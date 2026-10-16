function _1(md){return(
md`<div style="color: grey; font: 13px/25.5px var(--sans-serif); text-transform: uppercase;"><h1 style="display: none;">U.S. state choropleth</h1><a href="https://d3js.org/">D3</a> › <a href="/@d3/gallery">Gallery</a></div>

# U.S. state choropleth

Unemployment rate by state, July 2019. Data: [Bureau of Labor Statistics](http://www.bls.gov/lau/#tables)`
)}

function _chart(d3,unemployment,namemap,topojson,us,Legend)
{
  const color = d3.scaleQuantize([1, 10], d3.schemeBlues[9]);
  const path = d3.geoPath();
  const format = d => `${d}%`;
  const valuemap = new Map(unemployment.map(d => [namemap.get(d.name), d.rate]));

  // The counties feature collection is all U.S. counties, each with a
  // five-digit FIPS identifier. The statemap lets us lookup the name of 
  // the state that contains a given county; a state’s two-digit identifier
  // corresponds to the first two digits of its counties’ identifiers.
  const counties = topojson.feature(us, us.objects.counties);
  const states = topojson.feature(us, us.objects.states);
  const statemap = new Map(states.features.map(d => [d.id, d]));

  // The statemesh is just the internal borders between states, i.e.,
  // everything but the coastlines and country borders. This avoids an
  // additional stroke on the perimeter of the map, which would otherwise
  // mask intricate features such as islands and inlets. (Try removing
  // the last argument to topojson.mesh below to see the effect.)
  const statemesh = topojson.mesh(us, us.objects.states, (a, b) => a !== b);

  const svg = d3.create("svg")
      .attr("width", 975)
      .attr("height", 610)
      .attr("viewBox", [0, 0, 975, 610])
      .attr("style", "max-width: 100%; height: auto;");

  svg.append("g")
      .attr("transform", "translate(610,20)")
      .append(() => Legend(color, {title: "Unemployment rate (%)", width: 260}));

  svg.append("g")
    .selectAll("path")
    .data(topojson.feature(us, us.objects.states).features)
    .join("path")
      .attr("fill", d => color(valuemap.get(d.id)))
      .attr("d", path)
    .append("title")
      .text(d => `${d.properties.name}\n${valuemap.get(d.id)}%`);

  svg.append("path")
      .datum(topojson.mesh(us, us.objects.states, (a, b) => a !== b))
      .attr("fill", "none")
      .attr("stroke", "white")
      .attr("stroke-linejoin", "round")
      .attr("d", path);

  return svg.node();
}


function _unemployment(FileAttachment){return(
FileAttachment("unemployment201907.csv").csv({typed: true})
)}

function _4(md){return(
md`This dataset regrettably doesn’t include FIPS numeric identifiers for states; it only has state names. This map lets us look up the FIPS code for a state by name.`
)}

function _namemap(us){return(
new Map(us.objects.states.geometries.map(d => [d.properties.name, d.id]))
)}

function _6(md){return(
md`The TopoJSON file below contains shapes and properties for all U.S. States, pre-projected with the Albers USA to a bounding box of 975&times;610 pixels.`
)}

function _us(FileAttachment){return(
FileAttachment("counties-albers-10m.json").json()
)}

function _9(md){return(
md`Alternatively, use [Observable Plot](https://observablehq.com/plot)’s concise API to create [maps](https://observablehq.com/@observablehq/plot-mapping) with the [geo mark](https://observablehq.com/plot/marks/geo). Again, we index the data for faster access:`
)}

function _valuemap(unemployment){return(
new Map(unemployment.map(d => [d.name, d.rate]))
)}

function _11(Plot,topojson,us,valuemap){return(
Plot.plot({
  projection: "identity",
  width: 975,
  height: 610,
  color: {scheme: "Blues", type: "quantize", n: 9, domain: [1, 10], label: "Unemployment rate (%)", legend: true},
  marks: [
    Plot.geo(topojson.feature(us, us.objects.states), Plot.centroid({
      fill: d => valuemap.get(d.properties.name),
      title: d => `${d.properties.name}\n${valuemap.get(d.properties.name)}%`,
      tip: true
    })),
    Plot.geo(topojson.mesh(us, us.objects.states, (a, b) => a !== b), {stroke: "white"})
 ]
})
)}

export default function define(runtime, observer) {
  const main = runtime.module();
  main.define("module 1", async () => runtime.module((await import("/@d3/color-legend.js?v=4&resolutions=bcd6f3622b676363@341")).default));
  const fileAttachments = new Map([
    ["unemployment201907.csv", {url: "https://static.observableusercontent.com/files/cb5ff1d35f294eda2a2b76c78e4edafe5e2ceab0d3d01cfa812aef51b24723c12b1b2193e4efbe65e6297121616b18402dc806cdd8552bef6c680cb6b6b61055", mimeType: "text/csv"}],
    ["counties-albers-10m.json", {url: "https://static.observableusercontent.com/files/1ec3edc43ba66c0db419744c479d1b5118bb405587189f3ad739a10853f6f933d86824e809f4b4ad18053ab33fb5dc7c5f3d6bc601654c8ea976afd5b321f517", mimeType: "application/json"}]
  ]);
  main.builtin("FileAttachment", runtime.fileAttachments(name => fileAttachments.get(name)));
  main.variable(observer()).define(["md"], _1);
  main.variable(observer("chart")).define("chart", ["d3","unemployment","namemap","topojson","us","Legend"], _chart);
  main.variable(observer("unemployment")).define("unemployment", ["FileAttachment"], _unemployment);
  main.variable(observer()).define(["md"], _4);
  main.variable(observer("namemap")).define("namemap", ["us"], _namemap);
  main.variable(observer()).define(["md"], _6);
  main.variable(observer("us")).define("us", ["FileAttachment"], _us);
  main.define("Legend", ["module 1", "@variable"], (_, v) => v.import("Legend", _));
  main.variable(observer()).define(["md"], _9);
  main.variable(observer("valuemap")).define("valuemap", ["unemployment"], _valuemap);
  main.variable(observer()).define(["Plot","topojson","us","valuemap"], _11);
  return main;
}
