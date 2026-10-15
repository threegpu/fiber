function _1(md){return(
md`<div style="color: grey; font: 13px/25.5px var(--sans-serif); text-transform: uppercase;"><h1 style="display: none;">Spike map</h1><a href="https://d3js.org/">D3</a> › <a href="/@d3/gallery">Gallery</a></div>

# Spike map

Estimated population by county, 2016. Data: [American Community Survey](https://api.census.gov/data/2016/acs/acs5/cprofile/examples.html)`
)}

function _chart(population,countymap,statemap,d3,topojson,us,spike,centroid)
{

  // Join the geographic shapes and the population data.
  const data = population.map((d) => ({
    ...d,
    county: countymap.get(d.fips),
    state: statemap.get(d.state)
  }))
    .filter(d => d.county)
    .sort((a, b) => d3.descending(a.population, b.population));

  // Construct the length scale.
  const length = d3.scaleLinear([0, d3.max(data, d => d.population)], [0, 200]);

  // Construct a path generator.
  const path = d3.geoPath();

  // Create the SVG container. Its dimensions correspond to the bounding-box
  // of the pre-projected US shapefile. 
  const svg = d3.create("svg")
      .attr("width", 975)
      .attr("height", 610)
      .attr("viewBox", [0, 0, 975, 610])
      .attr("style", "width: 100%; height: auto; height: intrinsic;");

  // Create the cartographic background layers.
  svg.append("path")
      .datum(topojson.feature(us, us.objects.nation))
      .attr("fill", "#ddd")
      .attr("d", path);

  svg.append("path")
      .datum(topojson.mesh(us, us.objects.states, (a, b) => a !== b))
      .attr("fill", "none")
      .attr("stroke", "white")
      .attr("stroke-linejoin", "round")
      .attr("d", path);

  // Create the legend.
  const legend = svg.append("g")
      .attr("fill", "#777")
      .attr("transform", "translate(886,592)")
      .attr("text-anchor", "middle")
      .style("font", "10px sans-serif")
    .selectAll()
      .data(length.ticks(4).slice(1))
    .join("g")
      .attr("transform", (d, i) => `translate(${20 * i},0)`);

  legend.append("path")
      .attr("fill", "red")
      .attr("fill-opacity", 0.5)
      .attr("stroke", "red")
      .attr("stroke-width", 0.5)
      .attr("d", d => spike(length(d)));

  legend.append("text")
      .attr("dy", "1em")
      .text(length.tickFormat(4, "s"));

  // Add a spike for each county, with a title (tooltip).
  const format = d3.format(",.0f");
  svg.append("g")
      .attr("fill", "red")
      .attr("fill-opacity", 0.5)
      .attr("stroke", "red")
      .attr("stroke-width", 0.5)
    .selectAll()
    .data(data)
    .join("path")
      .attr("transform", d => `translate(${centroid(d.county)})`)
      .attr("d", d => spike(length(d.population)))
    .append("title")
      .text(d => `${d.county.properties.name}, ${d.state.properties.name}
${format(d.population)}`);

  return svg.node();
}


function _3(md){return(
md`This dataset comes from the U.S. Census API and contains three columns: the estimated population (as a string), the two-digit state FIPS code, and the three-digit county FIPS code.`
)}

function _population(FileAttachment){return(
FileAttachment("population.json").json()
  .then((data) =>
    data
      .slice(1) // removes a header line
      .map(([p, state, county]) => ({
        state,
        fips: `${state}${county}`,
        population: +p
      }))
  )
)}

function _5(md){return(
md`Since this dataset doesn’t include the positions of the counties, this _centroid_ helper method is used. It takes a (already projected) GeoJSON feature as input and returns the corresponding centroid.`
)}

function _centroid(d3)
{
  const path = d3.geoPath();
  return feature => path.centroid(feature);
}


function _7(md){return(
md`The geometries used in this example are from the [TopoJSON U.S. Atlas](https://github.com/topojson/us-atlas), which are derived from the U.S. Census Bureau shapefiles. (There’s also the [TopoJSON World Atlas](https://github.com/topojson/world-atlas), which is derived from [Natural Earth](https://www.naturalearthdata.com).) The *counties* feature collection is all U.S. counties, using the five-digit FIPS identifier. The *statemap* lets us lookup the name of the state that contains a given county; a state’s two-digit identifier corresponds to the first two digits of its counties’ identifiers. Similarly, the *countymap* lets us lookup the name and geometry of each county.`
)}

function _us(FileAttachment){return(
FileAttachment("counties-albers-10m.json").json()
)}

function _nation(topojson,us){return(
topojson.feature(us, us.objects.nation)
)}

function _statemap(topojson,us){return(
new Map(topojson.feature(us, us.objects.states).features.map(d => [d.id, d]))
)}

function _countymap(topojson,us){return(
new Map(topojson.feature(us, us.objects.counties).features.map(d => [d.id, d]))
)}

function _12(md){return(
md`The *statemesh* is just the internal borders between states, *i.e.*, everything but the coastlines and country borders. This avoids an additional stroke on the perimeter of the map, which would otherwise mask intricate features such as islands and inlets. (Try removing the last argument to topojson.mesh below to see the effect.)`
)}

function _statemesh(topojson,us){return(
topojson.mesh(us, us.objects.states, (a, b) => a !== b)
)}

function _14(md){return(
md`The spike function creates a triangular path of the given length (height) with a base width of 7 pixels.`
)}

function _spike(){return(
(length, width = 7) => `M${-width / 2},0L0,${-length}L${width / 2},0`
)}

function _16(md){return(
md`Using [Observable Plot](/plot/)’s concise API, a similar map can be produced with a few lines of code (see also the complete [Plot: U.S. spike map example](/@observablehq/plot-spike-map)).`
)}

function _17(Plot,nation,statemesh,population,countymap){return(
Plot.plot({
  width: 975,
  projection: "identity",
  length: {range: [0, 200]},
  marks: [
    Plot.geo(nation, { fill: "#eee" }),
    Plot.geo(statemesh, { stroke: "white" }),
    Plot.spike(population, Plot.centroid({length: "population", geometry: ({fips}) => countymap.get(fips)}))
  ]
})
)}

export default function define(runtime, observer) {
  const main = runtime.module();
  const fileAttachments = new Map([
    ["counties-albers-10m.json", {url: "https://static.observableusercontent.com/files/6b1776f5a0a0e76e6428805c0074a8f262e3f34b1b50944da27903e014b409958dc29b03a1c9cc331949d6a2a404c19dfd0d9d36d9c32274e6ffbc07c11350ee", mimeType: "application/json"}],
    ["population.json", {url: "https://static.observableusercontent.com/files/beb56a2d9534662123fa352ffff2db8472e481776fcc1608ee4adbd532ea9ccf2f1decc004d57adc76735478ee68c0fd18931ba01fc859ee4901deb1bee2ed1b", mimeType: "application/json"}]
  ]);
  main.builtin("FileAttachment", runtime.fileAttachments(name => fileAttachments.get(name)));
  main.variable(observer()).define(["md"], _1);
  main.variable(observer("chart")).define("chart", ["population","countymap","statemap","d3","topojson","us","spike","centroid"], _chart);
  main.variable(observer()).define(["md"], _3);
  main.variable(observer("population")).define("population", ["FileAttachment"], _population);
  main.variable(observer()).define(["md"], _5);
  main.variable(observer("centroid")).define("centroid", ["d3"], _centroid);
  main.variable(observer()).define(["md"], _7);
  main.variable(observer("us")).define("us", ["FileAttachment"], _us);
  main.variable(observer("nation")).define("nation", ["topojson","us"], _nation);
  main.variable(observer("statemap")).define("statemap", ["topojson","us"], _statemap);
  main.variable(observer("countymap")).define("countymap", ["topojson","us"], _countymap);
  main.variable(observer()).define(["md"], _12);
  main.variable(observer("statemesh")).define("statemesh", ["topojson","us"], _statemesh);
  main.variable(observer()).define(["md"], _14);
  main.variable(observer("spike")).define("spike", _spike);
  main.variable(observer()).define(["md"], _16);
  main.variable(observer()).define(["Plot","nation","statemesh","population","countymap"], _17);
  return main;
}
